import { DEFAULT_CONFIG } from "../src/config.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createSandboxedBashOperations, initializeRuntime, probeRuntime, resetRuntime } from "../src/runtime.ts";

const endpoint = process.env.SANDBOX_TOR_SOCKS_ENDPOINT;
if (!endpoint) throw new Error("Run this through packages/cybertron/scripts/with-tor.sh");

const config = {
    ...DEFAULT_CONFIG,
    network: {
        ...DEFAULT_CONFIG.network,
        allowBashNetwork: true,
        allowedDomains: ["example.com", "check.torproject.org"],
        torSocksEndpoint: endpoint,
    },
};
const runtime = probeRuntime();
try {
    await initializeRuntime(runtime, config, process.cwd());
    const { stdout: bridgeResponse } = await promisify(execFile)(
        "curl",
        [
            "--proxy",
            runtime.torBridge.url,
            "--max-time",
            "20",
            "--silent",
            "--show-error",
            "https://check.torproject.org/api/ip",
        ],
        { encoding: "utf8", timeout: 25_000 },
    );
    if (JSON.parse(bridgeResponse).IsTor !== true) throw new Error("Tor bridge did not use Tor");
    console.log("Tor bridge reached Tor Project through Tor.");
    const { stdout: directExample } = await promisify(execFile)(
        "curl",
        ["--proxy", runtime.torBridge.url, "--max-time", "20", "--silent", "--show-error", "https://example.com/"],
        { encoding: "utf8", timeout: 25_000 },
    );
    if (!directExample.includes("Example Domain")) throw new Error("Tor bridge could not reach example.com");
    console.log("Tor bridge reached example.com through Tor.");
    const operations = createSandboxedBashOperations({
        runtime,
        config,
        cwd: process.cwd(),
        shellPath: "/bin/sh",
    });
    let output = "";
    const result = await operations.exec(
        "echo SANDBOX_STARTED; curl --http1.1 --max-time 90 --fail --silent --show-error https://example.com/; echo SANDBOX_DONE",
        process.cwd(),
        {
            timeout: 100,
            onData: (chunk) => {
                output += chunk.toString();
            },
        },
    );
    if (result.exitCode !== 0) {
        throw new Error(`Sandboxed curl failed: ${output}`);
    }
    if (!output.includes("Example Domain")) throw new Error("Sandboxed curl did not reach the destination");
    console.log("Sandboxed curl reached its destination through the Tor bridge.");
} finally {
    await resetRuntime(runtime);
}
