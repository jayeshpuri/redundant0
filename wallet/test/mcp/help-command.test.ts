import assert from "node:assert/strict";
import { test } from "node:test";

import walletHelp from "../../help-command.ts";

type Command = {
  handler: (args: string, ctx: unknown) => Promise<void>;
  getArgumentCompletions?: (prefix: string) => Array<{ value: string }> | null;
};

function register() {
  const commands = new Map<string, Command>();
  walletHelp({ registerCommand: (name: string, command: Command) => commands.set(name, command) } as never);
  const notes: Array<{ text: string; level?: string }> = [];
  const ctx = { hasUI: true, ui: { notify: (text: string, level?: string) => notes.push({ text, level }) } };
  return { commands, notes, ctx };
}

test("/help and /wallet-help show the guide to the user only", async () => {
  const { commands, notes, ctx } = register();
  assert.deepEqual([...commands.keys()].sort(), ["help", "wallet-help"]);

  await commands.get("help")!.handler("", ctx);
  assert.match(notes.at(-1)!.text, /Wallet help/);
  assert.equal(notes.at(-1)!.level, "info");

  await commands.get("wallet-help")!.handler("wallet", ctx);
  assert.match(notes.at(-1)!.text, /import-key/);

  await commands.get("help")!.handler("import", ctx);
  assert.match(notes.at(-1)!.text, /^Usage: pi-wallet import/);

  await commands.get("help")!.handler("nope", ctx);
  assert.equal(notes.at(-1)!.level, "warning");

  // Without a UI (print/RPC mode) nothing is shown.
  const before = notes.length;
  await commands.get("help")!.handler("", { hasUI: false, ui: ctx.ui });
  assert.equal(notes.length, before);
});

test("/help completes topics and command names", () => {
  const { commands } = register();
  const complete = commands.get("help")!.getArgumentCompletions!;
  assert.deepEqual(complete("imp")!.map((item) => item.value), ["import", "import-key"]);
  assert.ok(complete("")!.some((item) => item.value === "start"));
  assert.equal(complete("zzz"), null);
});
