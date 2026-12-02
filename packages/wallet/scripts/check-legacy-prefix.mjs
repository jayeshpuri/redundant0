#!/usr/bin/env node
/** Fail if the legacy project prefix leaks into the shipped integration tree. */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = new URL("../../..", import.meta.url).pathname;
const SELF = relative(ROOT, new URL(import.meta.url).pathname);
const LEGACY = "pro" + "jekt";
const TEXT = new Set([".ts", ".mjs", ".js", ".json", ".md", ".sh", ".yaml", ".yml"]);
const SKIP = new Set(["node_modules", ".git", ".demo", "test-results", "__pycache__"]);

function walk(dir) {
    const out = [];
    for (const name of readdirSync(dir)) {
        if (SKIP.has(name)) continue;
        const path = join(dir, name);
        const stat = statSync(path);
        if (stat.isDirectory()) out.push(...walk(path));
        else out.push(path);
    }
    return out;
}

const targets = [
    join(ROOT, "packages", "wallet"),
    join(ROOT, "index.ts"),
    join(ROOT, "policy-command.ts"),
    join(ROOT, "Makefile"),
    join(ROOT, "README.md"),
    join(ROOT, "docs", "wallet.md"),
].filter((path) => {
    try {
        statSync(path);
        return true;
    } catch {
        return false;
    }
});

const hits = [];
for (const target of targets) {
    const files = statSync(target).isDirectory() ? walk(target) : [target];
    for (const path of files) {
        const rel = relative(ROOT, path);
        if (rel === SELF || !TEXT.has(path.slice(path.lastIndexOf(".")))) continue;
        const lines = readFileSync(path, "utf8").split("\n");
        for (let i = 0; i < lines.length; i++) {
            if (lines[i].toLowerCase().includes(LEGACY)) {
                hits.push(`${rel}:${i + 1}: ${lines[i].trim()}`);
            }
        }
    }
}

if (hits.length) {
    console.error(`legacy prefix found:\n${hits.join("\n")}`);
    process.exit(1);
}
console.log("legacy prefix check: none found");
