#!/usr/bin/env node
/**
 * Preflight for `npm test` / `npm run typecheck` / `make setup`: fail with a
 * readable fix instead of a cryptic error deep inside a test.
 *
 *   node packages/wallet/scripts/check-env.mjs          Node 22.18+, dev dependencies, Foundry (npm test)
 *   node packages/wallet/scripts/check-env.mjs --deps   dev dependencies only (typecheck, make setup)
 *
 * Plain JavaScript on purpose, so it also runs (and explains itself) on an
 * older Node, where the TypeScript test files would fail to load at all.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const depsOnly = process.argv.includes("--deps");
const require = createRequire(new URL("../../../package.json", import.meta.url));
const problems = [];

if (!depsOnly) {
    const [major, minor] = process.versions.node.split(".").map(Number);
    if (major < 22 || (major === 22 && minor < 18)) {
        problems.push(
            `Node ${process.versions.node} is too old: the tests need Node 22.18+ (see .nvmrc; they run TypeScript directly).\n` +
                "    fix: nvm install && nvm use   (or: bash packages/wallet/scripts/with-node22.sh npm test)",
        );
    }
}

// Canonical Uniswap V3 bytecode the trading tests and `make demo` deploy.
const artifacts = [
    "@uniswap/v3-core/artifacts/contracts/UniswapV3Factory.sol/UniswapV3Factory.json",
    "@uniswap/v3-periphery/artifacts/contracts/SwapRouter.sol/SwapRouter.json",
    "@uniswap/v3-periphery/artifacts/contracts/lens/QuoterV2.sol/QuoterV2.json",
];
const missing = artifacts.filter((artifact) => {
    try {
        require.resolve(artifact);
        return false;
    } catch {
        return true;
    }
});
if (missing.length) {
    problems.push(
        `missing dev dependencies (${missing.map((m) => m.split("/artifacts/")[0]).join(", ")}).\n` +
            "    fix: make setup   (runs npm ci from the lockfile; do not use --omit=dev or NODE_ENV=production)",
    );
}

if (!depsOnly) {
    const absent = ["forge"].filter((tool) => {
        try {
            execFileSync(tool, ["--version"], { stdio: "ignore" });
            return false;
        } catch {
            return true;
        }
    });
    if (absent.length) {
        problems.push(
            `${absent.join(" and ")} (Foundry) not on PATH: the contract tests need it.\n` +
                "    fix: curl -L https://foundry.paradigm.xyz | bash && foundryup   (or: bash packages/wallet/scripts/with-node22.sh npm test)",
        );
    }
}

if (problems.length) {
    console.error(`environment check failed:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    process.exit(1);
}
