import assert from "node:assert/strict";
import { test } from "node:test";

import { askMaskedSecret, type MaskedPromptCtx } from "../../secret-prompt-ui.ts";

/** A TUI that feeds `inputs` to the prompt component, one chunk per call. */
function ctxFeeding(inputs: string[]): MaskedPromptCtx {
  return {
    hasUI: true,
    mode: "tui",
    ui: {
      notify: () => {},
      custom: <T,>(render: (tui: unknown, theme: unknown, keys: unknown, done: (value?: T) => void) => object) =>
        new Promise<T | undefined>((resolve) => {
          const component = render({}, {}, { matches: () => false }, resolve) as { handleInput(data: string): void };
          for (const input of inputs) component.handleInput(input);
        }),
    },
  };
}

test("a pasted password is taken without the bracketed-paste markers", async () => {
  // Pi turns on bracketed paste, so a paste arrives wrapped in ESC[200~ / ESC[201~.
  const outcome = await askMaskedSecret(ctxFeeding(["\x1b[200~paste-me-1234\x1b[201~", "\r"]), {
    title: "Wallet password",
    lines: [],
  });
  assert.deepEqual(outcome, { ok: true, secret: "paste-me-1234" });
});

test("typed characters and a typed-then-pasted mix are kept exactly", async () => {
  const outcome = await askMaskedSecret(ctxFeeding(["t", "e", "\x1b[200~st-paste-42\x1b[201~", "\r"]), {
    title: "Wallet password",
    lines: [],
  });
  assert.deepEqual(outcome, { ok: true, secret: "test-paste-42" });
});
