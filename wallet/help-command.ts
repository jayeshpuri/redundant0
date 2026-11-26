/**
 * `/help [topic|command]` in Pi: the same guide as `pi-wallet help`. Shown
 * with ctx.ui.notify, so it is for the user only and never reaches the model.
 * `/wallet-help` is an alias in case Pi ever ships its own `/help`.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { COMMANDS, TOPICS, renderHelp } from "./src/help.ts";

const COMPLETIONS = [
  ...TOPICS.map((topic) => ({ value: topic.id, label: topic.id, description: topic.title.replace(/^\d+\.\s*/, "") })),
  { value: "all", label: "all", description: "Everything on one page" },
  ...Object.entries(COMMANDS).map(([name, help]) => ({ value: name, label: name, description: help.summary })),
];

export default function walletHelp(pi: ExtensionAPI): void {
  const command = {
    description: "Show every command: start the demo, create/import a wallet, payments, Pi commands, what to ask",
    getArgumentCompletions: (prefix: string) => {
      const needle = prefix.trim().toLowerCase();
      const matches = COMPLETIONS.filter((item) => item.value.startsWith(needle));
      return matches.length ? matches : null;
    },
    handler: async (args: string, ctx: { hasUI: boolean; ui: { notify(message: string, type?: "info" | "warning" | "error"): void } }) => {
      if (!ctx.hasUI) return;
      const { text, known } = renderHelp(args);
      ctx.ui.notify(text, known ? "info" : "warning");
    },
  };
  pi.registerCommand("help", command);
  pi.registerCommand("wallet-help", command);
}
