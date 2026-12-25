/**
 * #20: after a real proof, the Railgun end-to-end test passed and then never
 * exited. snarkjs builds ffjavascript's multi-threaded bn128 curve (cached on
 * globalThis.curve_bn128, one worker thread per CPU) and never terminates it,
 * and those workers hold the event loop open. RailgunBackend.stop() must
 * release them.
 *
 * Offline: a child process builds the curve exactly as snarkjs' prover does,
 * then calls stop() on a backend that was never started (no RPC, no engine).
 * A control child that skips stop() shows the hang is real.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
const RAILGUN = pathToFileURL(fileURLToPath(new URL("../../src/shielded/wallet/railgun.ts", import.meta.url))).href;
// The exact ffjavascript snarkjs uses, resolved from the repo (the child runs from a temp dir).
const FFJAVASCRIPT = import.meta.resolve("ffjavascript");
const dir = mkdtempSync(join(tmpdir(), "prover-threads-"));
after(() => rmSync(dir, { recursive: true, force: true }));

function child(callStop: boolean): string {
    const file = join(dir, `child-${callStop ? "stop" : "control"}.mts`);
    writeFileSync(
        file,
        `
import { buildBn128 } from ${JSON.stringify(FFJAVASCRIPT)};
import { RailgunBackend } from ${JSON.stringify(RAILGUN)};
const curve = await buildBn128(); // what snarkjs' groth16 prover does
if (!(curve as { tm?: { workers?: unknown[] } }).tm?.workers?.length) throw new Error("expected a multi-threaded curve");
if (${callStop}) {
  const backend = new RailgunBackend({
    dir: ${JSON.stringify(dir)}, chainId: 11155111, rpcUrls: ["http://127.0.0.1:1"],
    poiNodes: [], poiMode: "off", broadcastMode: "public_wallet", debug: false,
  });
  await backend.stop();
}
console.log("finished");
`,
    );
    return file;
}

/** Resolves with the exit code, or "alive" if the child is still running after `ms`. */
function runFor(file: string, ms: number): Promise<{ result: number | "alive"; out: string }> {
    return new Promise((resolve) => {
        const proc = spawn(process.execPath, ["--import", "tsx", file], {
            cwd: ROOT,
            stdio: ["ignore", "pipe", "pipe"],
        });
        let out = "";
        proc.stdout.on("data", (chunk) => (out += chunk));
        proc.stderr.on("data", (chunk) => (out += chunk));
        const timer = setTimeout(() => {
            proc.kill("SIGKILL");
            resolve({ result: "alive", out });
        }, ms);
        proc.on("exit", (code) => {
            clearTimeout(timer);
            resolve({ result: code ?? -1, out });
        });
    });
}

test("without stop(), snarkjs' cached prover threads keep the process alive (the #20 hazard)", async () => {
    const { result, out } = await runFor(child(false), 20_000);
    assert.match(out, /finished/, out);
    assert.equal(result, "alive", "the control child should hang on the curve's worker threads");
});

test("RailgunBackend.stop() releases the prover threads so the process exits on its own (#20)", async () => {
    const { result, out } = await runFor(child(true), 30_000);
    assert.match(out, /finished/, out);
    assert.equal(result, 0, `the child should exit by itself after stop(); output:\n${out}`);
});
