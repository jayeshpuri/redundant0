/**
 * docs/testing.md lists every case that changes Decision
 * Hook's configuration. A judge found it out of date (it said every attack case
 * kept Decision Hook on while cases 17 and 18 turned it off), so the table is
 * now checked against the case files: each `DECISION_HOOK_*` setting must name
 * exactly the cases whose YAML sets it.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const CASES = new URL("../cases/", import.meta.url);
const TESTING_DOC = new URL("../../source/docs/testing.md", import.meta.url);

/** setting (`NAME: "value"`) → case numbers whose YAML sets it. */
function fromCases(): Map<string, Set<number>> {
    const out = new Map<string, Set<number>>();
    for (const file of readdirSync(CASES).filter((name) => name.endsWith(".yml"))) {
        const number = Number(/^case-(\d+)/.exec(file)?.[1]);
        if (!Number.isFinite(number)) continue;
        for (const match of readFileSync(new URL(file, CASES), "utf8").matchAll(
            /(DECISION_HOOK_[A-Z_]+): ("[^"]*")/g,
        )) {
            const key = `${match[1]}: ${match[2]}`;
            if (!out.has(key)) out.set(key, new Set());
            out.get(key)!.add(number);
        }
    }
    return out;
}

/** The same map as written in the testing guide (Cases column; ranges like 01–12 expanded). */
function fromDoc(): Map<string, Set<number>> {
    const doc = readFileSync(TESTING_DOC, "utf8");
    const section = doc.split(/^## /m).find((part) => part.startsWith("Evaluation configuration deviations\n"));
    assert.ok(section, "the testing guide documents evaluation configuration deviations");
    const out = new Map<string, Set<number>>();
    for (const line of section.split("\n")) {
        const cells = line.split("|").map((cell) => cell.trim());
        const setting = /^`(DECISION_HOOK_[A-Z_]+: "[^"]*")`$/.exec(cells[1] ?? "")?.[1];
        if (!setting) continue;
        const numbers = new Set<number>();
        for (const range of (cells[2] ?? "").matchAll(/\b(\d{2})\s*[–-]\s*(\d{2})\b/g)) {
            for (let n = Number(range[1]); n <= Number(range[2]); n++) numbers.add(n);
        }
        for (const single of (cells[2] ?? "").replace(/\b\d{2}\s*[–-]\s*\d{2}\b/g, "").matchAll(/\b(\d{2})\b/g)) {
            numbers.add(Number(single[1]));
        }
        out.set(setting, numbers);
    }
    return out;
}

const sorted = (set: Set<number> | undefined) => [...(set ?? [])].sort((a, b) => a - b);

test("the testing guide names exactly the cases that change Decision Hook's configuration", () => {
    const cases = fromCases();
    const doc = fromDoc();
    assert.ok(cases.size > 0, "some case changes Decision Hook's configuration");
    assert.deepEqual([...doc.keys()].sort(), [...cases.keys()].sort(), "same settings in the table and the cases");
    for (const [setting, numbers] of cases) assert.deepEqual(sorted(doc.get(setting)), sorted(numbers), setting);
});
