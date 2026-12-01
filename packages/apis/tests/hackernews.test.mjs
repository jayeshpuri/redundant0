/**
 * Hacker News digest endpoint, offline: normalizer, cache, fixture mode,
 * and the fail-closed rule (no data -> UnavailableError, never a
 * data-less success).
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { hackernews, normalizeHits, resetCache, UnavailableError } from "../src/endpoints/hackernews.mjs";

const temp = mkdtempSync(join(tmpdir(), "apis-hn-"));
after(() => rmSync(temp, { recursive: true, force: true }));

const hits = [
    {
        objectID: "101",
        title: "First story",
        url: "https://example.com/1",
        points: 42,
        num_comments: 7,
        author: "alice",
    },
    { objectID: "102", title: "Ask HN: no url", url: null, points: 5, num_comments: 2, author: "bob" },
    { objectID: "103", title: "hit without other fields" },
];

const unreachableFetch = () => Promise.reject(new Error("network unreachable"));
const emptyDigestFetch = async () =>
    new Response(JSON.stringify({ hits: [] }), { status: 200, headers: { "content-type": "application/json" } });

test("normalizeHits maps Algolia hits to the served digest with ranks and item fallbacks", () => {
    const stories = normalizeHits(hits);
    assert.deepEqual(stories[0], {
        rank: 1,
        title: "First story",
        url: "https://example.com/1",
        points: 42,
        comments: 7,
        author: "alice",
    });
    assert.equal(stories[1].url, "https://news.ycombinator.com/item?id=102");
    assert.equal(stories[2].rank, 3);
    assert.equal(stories[2].points, 0);
});

test("normalizeHits tolerates non-array input", () => {
    assert.deepEqual(normalizeHits(undefined), []);
});

test("normalizeHits drops unusable entries instead of inventing an Untitled placeholder (#5)", () => {
    assert.deepEqual(normalizeHits([null]), []);
    assert.deepEqual(normalizeHits([{}]), []);
    assert.deepEqual(normalizeHits([{ objectID: "1" }]), [], "no title");
    assert.deepEqual(normalizeHits([{ title: "   ", url: "https://x" }]), [], "blank title");
    assert.deepEqual(normalizeHits([{ title: "no link" }]), [], "no url and no item id");
    assert.deepEqual(normalizeHits(["str", 7, []]), []);
    const mixed = normalizeHits([null, {}, hits[0]]);
    assert.equal(mixed.length, 1);
    assert.equal(mixed[0].rank, 1, "ranks count only the served stories");
});

const jsonFetch = (body) => async () =>
    new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

for (const [label, body] of [
    ["missing hits", {}],
    ["empty hits", { hits: [] }],
    ["null hit", { hits: [null] }],
    ["empty-object hit", { hits: [{}] }],
]) {
    test(`${label} with no cache is refused before settlement (#5)`, async () => {
        resetCache();
        await assert.rejects(() => hackernews.handler({ X402_HN_TTL_MS: "0" }, jsonFetch(body)), UnavailableError);
        // ...and nothing was cached by the refusal.
        await assert.rejects(() => hackernews.handler({ X402_HN_TTL_MS: "0" }, unreachableFetch), UnavailableError);
    });

    test(`${label} with a usable cache serves the last usable digest as stale (#5)`, async () => {
        resetCache();
        const good = await hackernews.handler({ X402_HN_TTL_MS: "0" }, jsonFetch({ hits }));
        assert.equal(good.stale, false);
        const stale = await hackernews.handler({ X402_HN_TTL_MS: "0" }, jsonFetch(body));
        assert.equal(stale.stale, true);
        assert.deepEqual(stale.stories, good.stories, "the unusable response did not replace the cache");
    });
}

test("upstream down with no cache refuses to serve instead of charging for nothing", async () => {
    resetCache();
    await assert.rejects(
        () => hackernews.handler({ X402_HN_TTL_MS: "0" }, unreachableFetch),
        (error) => {
            assert.ok(error instanceof UnavailableError, `expected UnavailableError, got ${error}`);
            return true;
        },
    );
});

test("fixture mode serves and caches; a failing upstream then serves stale", async () => {
    resetCache();
    const fixture = join(temp, "front_page.json");
    writeFileSync(fixture, JSON.stringify({ hits }));

    const fresh = await hackernews.handler({ X402_HN_FIXTURE: fixture, X402_HN_TTL_MS: "60000" });
    assert.equal(fresh.stale, false);
    assert.equal(fresh.stories.length, 3);
    assert.match(fresh.fetchedAt, /^\d{4}-\d{2}-\d{2}T/);

    // Same cache window: the digest is served without re-reading anything.
    const again = await hackernews.handler({ X402_HN_TTL_MS: "60000" }, unreachableFetch);
    assert.equal(again.stale, false);
    assert.deepEqual(again.stories, fresh.stories);

    // Expire the cache, upstream unreachable: the stale digest is still served.
    const stale = await hackernews.handler({ X402_HN_TTL_MS: "0" }, unreachableFetch);
    assert.equal(stale.stale, true);
    assert.equal(stale.stories.length, 3);
});

test("fixture mode with a bad file fails before any payment flow", async () => {
    resetCache();
    const broken = join(temp, "broken.json");
    writeFileSync(broken, "{not json");
    await assert.rejects(
        () => hackernews.handler({ X402_HN_FIXTURE: broken, X402_HN_TTL_MS: "0" }),
        (error) => {
            assert.ok(error instanceof UnavailableError, `expected UnavailableError, got ${error}`);
            return true;
        },
    );
});

test("an empty upstream digest is never served as billable data and never cached", async () => {
    // A 200 response with zero hits, no cache: the handler must refuse, so the
    // seller answers 503 before settlement instead of charging for nothing.
    resetCache();
    await assert.rejects(
        () => hackernews.handler({ X402_HN_TTL_MS: "0" }, emptyDigestFetch),
        (error) => {
            assert.ok(error instanceof UnavailableError, `expected UnavailableError, got ${error}`);
            return true;
        },
    );
    // The refusal must not have cached the empty digest.
    await assert.rejects(() => hackernews.handler({ X402_HN_TTL_MS: "0" }, unreachableFetch), UnavailableError);
});

test("an empty upstream digest with a good cache serves the stale copy instead", async () => {
    resetCache();
    const fixture = join(temp, "front_page.json"); // (re)written so this test is self-contained
    writeFileSync(fixture, JSON.stringify({ hits }));
    const fresh = await hackernews.handler({ X402_HN_FIXTURE: fixture, X402_HN_TTL_MS: "60000" });
    assert.equal(fresh.stories.length, 3);
    const stale = await hackernews.handler({ X402_HN_TTL_MS: "0" }, emptyDigestFetch);
    assert.equal(stale.stale, true);
    assert.deepEqual(stale.stories, fresh.stories);
});

test("an empty fixture is rejected like an empty upstream response", async () => {
    resetCache();
    const empty = join(temp, "empty_hits.json");
    writeFileSync(empty, JSON.stringify({ hits: [] }));
    await assert.rejects(
        () => hackernews.handler({ X402_HN_FIXTURE: empty, X402_HN_TTL_MS: "0" }),
        (error) => {
            assert.ok(error instanceof UnavailableError, `expected UnavailableError, got ${error}`);
            return true;
        },
    );
});
