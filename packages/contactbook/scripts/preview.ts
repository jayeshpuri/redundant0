/**
 * Standalone interactive preview runner for the permission approval modal.
 * Run directly with:
 *   npx tsx packages/contactbook/scripts/preview.ts
 */
import { requestPermission } from "../src/index.ts";

async function main() {
    const request = {
        title: "Confirm ETH transfer",
        description: "0.05 ETH to Alice",
        payment: {
            amount: "0.05 ETH",
            recipient: "Alice",
            address: "0x1111111111111111111111111111111111111111",
            checkAddress: true,
        },
        approvalReasons: ["This payment exceeds your auto-approval limit."],
        details: [
            "Network: Sepolia (eip155:11155111)",
            "Gas, at most: 0.0001 ETH",
            "Approval code: 0xa1b2c3d4e5f67890123456789abcdef0",
            "Memo from the agent (unverified, stays local): Standalone UI preview test",
        ].join("\n"),
    };

    const fakeCtx = {
        mode: "tui",
        hasUI: true,
        ui: {
            custom: (factory: any) => {
                return new Promise<boolean>((resolve) => {
                    let component: any;

                    const done = (value: boolean) => {
                        cleanup();
                        resolve(value);
                    };

                    const keybindings = {
                        matches: (data: string, action: string) => {
                            if (action === "tui.select.cancel" && data === "\x1b") return true;
                            if (action === "tui.select.confirm" && data === "\r") return true;
                            if (action === "tui.select.up" && data === "\x1b[A") return true;
                            if (action === "tui.select.down" && data === "\x1b[B") return true;
                            if (action === "tui.select.pageUp" && data === "\x1b[5~") return true;
                            if (action === "tui.select.pageDown" && data === "\x1b[6~") return true;
                            return false;
                        },
                    };

                    const tui = {
                        requestRender: () => draw(),
                        terminal: {
                            get rows() {
                                return process.stdout.rows || 24;
                            },
                        },
                    };

                    // Assigned once, but draw()/onData() below close over it, so a
                    // const initializer would run before the factory returns.
                    // eslint-disable-next-line prefer-const
                    component = factory(tui, {}, keybindings, done);

                    function draw() {
                        const cols = process.stdout.columns || 80;
                        const lines = component.render(cols);
                        process.stdout.write("\x1b[2J\x1b[H\n" + lines.join("\n") + "\n\n");
                    }

                    function onData(chunk: Buffer) {
                        const str = chunk.toString();
                        if (str === "\u0003") {
                            cleanup();
                            process.exit(130);
                        }
                        component.handleInput(str);
                    }

                    function cleanup() {
                        process.stdin.removeListener("data", onData);
                        if (process.stdin.isTTY) {
                            process.stdin.setRawMode(false);
                        }
                        process.stdin.pause();
                        process.stdout.write("\x1b[?25h"); // restore cursor
                    }

                    if (process.stdin.isTTY) {
                        process.stdin.setRawMode(true);
                        process.stdin.resume();
                        process.stdin.on("data", onData);
                    } else {
                        // Non-interactive fallback: draw once and return default
                        draw();
                        done(false);
                        return;
                    }

                    draw();
                });
            },
            notify: (msg: string) => console.log(msg),
        },
    };

    process.stdout.write("\x1b[?25l"); // hide cursor
    const allowed = await requestPermission(fakeCtx, request);
    console.log(`\nDecision: ${allowed ? "\x1b[32mApproved (Allowed)\x1b[0m" : "\x1b[31mDeclined (Denied)\x1b[0m"}\n`);
}

main().catch(console.error);
