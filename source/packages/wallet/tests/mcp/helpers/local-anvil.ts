import { spawn, type ChildProcess } from "node:child_process";
import { freePort } from "./harness.ts";
export {
    TEST_ADDR_0 as ANVIL_ADDR_0,
    TEST_ADDR_1 as ANVIL_ADDR_1,
    TEST_KEY_0 as ANVIL_KEY_0,
    connect,
    call,
    startFakeBridge,
    type FakeBridge,
} from "./harness.ts";
async function waitForRpc(url: string, timeoutMs = 15_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const response = await fetch(url, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
            });
            if (response.ok) return;
        } catch {
            // still starting
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("anvil did not become ready");
}

export async function startAnvil(chainId = 31337, extra: string[] = []): Promise<{ child: ChildProcess; url: string }> {
    const port = await freePort();
    const child = spawn(
        "anvil",
        ["--host", "127.0.0.1", "--port", String(port), "--chain-id", String(chainId), "--silent", ...extra],
        {
            stdio: ["ignore", "ignore", "pipe"],
        },
    );
    let stderr = "";
    child.stderr?.on("data", (chunk) => {
        stderr += chunk.toString();
    });
    const url = `http://127.0.0.1:${port}`;
    try {
        await waitForRpc(url);
    } catch (error) {
        child.kill("SIGKILL");
        throw new Error(`${error instanceof Error ? error.message : String(error)}\n${stderr}`);
    }
    return { child, url };
}

export async function stopAnvil(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null) return;
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));
}
