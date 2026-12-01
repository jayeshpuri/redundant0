/**
 * Entry #2 of the paid-APIs folder: a Hacker News "blogs" digest behind the
 * x402 paywall.
 *
 * Upstream is the Algolia HN API (no key, stable JSON). The handler caches a
 * successful scrape for X402_HN_TTL_MS (default 60s) so the seller keeps
 * serving through brief upstream outages with `"stale": true`, and throws
 * UnavailableError only when there is nothing to serve - the server then
 * refuses the payment with 503 instead of charging for an empty response.
 * "Nothing to serve" includes a well-formed but empty digest: an empty
 * `stories` array is never served as billable data and never cached.
 *
 * X402_HN_FIXTURE points at a JSON file used instead of the network (Algolia
 * response shape), which keeps tests and offline demos hermetic.
 */
const ALGOLIA_URL = "https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30";
const FETCH_TIMEOUT_MS = 5_000;

export class UnavailableError extends Error {}

let cache; // { at, stories }

/** Test hook: forget the cached digest. */
export function resetCache() {
    cache = undefined;
}

/**
 * Map an Algolia search payload to the served digest (pure, offline-testable).
 * Only usable stories survive: an object with a non-empty title and a link
 * (its own URL or the HN item page). `null`, `{}` and title-less entries are
 * dropped rather than served as an "Untitled" placeholder, so a payload of
 * nothing but junk normalizes to [] and is refused like an empty one.
 */
export function normalizeHits(hits) {
    const list = Array.isArray(hits) ? hits : [];
    const stories = [];
    for (const hit of list) {
        if (!hit || typeof hit !== "object" || Array.isArray(hit)) continue;
        const title = typeof hit.title === "string" ? hit.title.trim() : "";
        const id = hit.objectID === undefined || hit.objectID === null ? "" : String(hit.objectID).trim();
        const url =
            typeof hit.url === "string" && hit.url.trim()
                ? hit.url.trim()
                : id
                  ? `https://news.ycombinator.com/item?id=${encodeURIComponent(id)}`
                  : "";
        if (!title || !url) continue;
        stories.push({
            rank: stories.length + 1,
            title,
            url,
            points: Number(hit.points ?? 0) || 0,
            comments: Number(hit.num_comments ?? 0) || 0,
            author: String(hit.author ?? ""),
        });
    }
    return stories;
}

async function loadFixture(path) {
    const { readFile } = await import("node:fs/promises");
    const parsed = JSON.parse(await readFile(path, "utf8"));
    return normalizeHits(Array.isArray(parsed) ? parsed : parsed.hits);
}

export const hackernews = {
    name: "blogs",
    path: "/blogs",
    // Subdomain-style default port; the launcher moves it if the port is busy.
    port: 4022,
    description: "Top Hacker News stories (Algolia front page)",
    price: { env: "X402_PRICE_BLOGS", default: "10000" },
    mimeType: "application/json",
    async handler(env = process.env, fetchImpl = globalThis.fetch) {
        const ttl = Number(env.X402_HN_TTL_MS ?? 60_000);
        if (cache && ttl > 0 && Date.now() - cache.at < ttl) {
            return { stories: cache.stories, fetchedAt: new Date(cache.at).toISOString(), stale: false };
        }
        try {
            let stories;
            if (env.X402_HN_FIXTURE) {
                stories = await loadFixture(env.X402_HN_FIXTURE);
            } else {
                const response = await fetchImpl(ALGOLIA_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
                if (!response.ok) throw new UnavailableError(`HN upstream answered ${response.status}`);
                stories = normalizeHits((await response.json()).hits);
            }
            // An empty digest is "no data": refuse rather than bill for it, and
            // never let it into the cache.
            if (stories.length === 0) throw new UnavailableError("HN upstream returned no stories");
            cache = { at: Date.now(), stories };
            return { stories, fetchedAt: new Date().toISOString(), stale: false };
        } catch (error) {
            if (cache) return { stories: cache.stories, fetchedAt: new Date(cache.at).toISOString(), stale: true };
            throw error instanceof UnavailableError
                ? error
                : new UnavailableError(`HN upstream unreachable: ${error.message}`);
        }
    },
};
