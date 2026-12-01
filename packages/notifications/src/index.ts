/**
 * Native desktop notifications (node-notifier).
 *
 * Loaded by the root `index.ts` plugin entry point; `/notify-test` sends one
 * alert so you can check OS notification settings. Notification actions are
 * diagnostic only and never authorize anything.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function notifications(pi: ExtensionAPI): void {
    pi.registerCommand("notify-test", {
        description: "Send a native desktop alert using node-notifier",
        handler: async (_args, ctx) => {
            try {
                // Dynamic loading prevents dependency errors from breaking extension loading.
                const mod = await import("node-notifier");
                const notifier = mod.default;
                notifier.notify(
                    {
                        title: "Pi Agent · Permission required",
                        message: "TEST ONLY: The agent requests permission to update a contact.",
                        sound: true,
                        // Notification actions are supported on some platforms; their
                        // presence, delivery, and callback semantics are NOT guaranteed.
                        actions: ["Review", "Dismiss"],
                        timeout: 10,
                    },
                    (error: Error | null, response: unknown, metadata: unknown) => {
                        if (error) {
                            ctx.ui.notify(`Notification error: ${error.message}`, "error");
                            return;
                        }
                        // Feedback only. NEVER authorize an operation from this callback.
                        ctx.ui.notify(
                            `Notification response (diagnostic): ${JSON.stringify({ response, metadata }).slice(0, 160)}`,
                            "info",
                        );
                    },
                );
                ctx.ui.notify("Native notification requested; check OS notification settings.", "info");
            } catch (error) {
                ctx.ui.notify(`node-notifier failed: ${String(error)}`, "error");
            }
        },
    });
}
