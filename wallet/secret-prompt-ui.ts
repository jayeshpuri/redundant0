/**
 * Pi's masked secret prompt.
 *
 * Pi's extension UI has `select`, `confirm` and `input`, and `input` echoes
 * what is typed - it is not a password field. So the prompt is drawn with
 * `ctx.ui.custom`, the same mechanism `/networks` and `/wallets` already use
 * for their pickers: the component owns the keyboard, renders one bullet per
 * character, and returns the value through `done`.
 *
 * Nothing here logs, notifies, stores or returns the secret anywhere except
 * to the caller that asked for it.
 */
export interface MaskedPromptCtx {
  hasUI: boolean;
  mode: string;
  ui: {
    custom<T>(
      render: (
        tui: unknown,
        theme: unknown,
        keybindings: unknown,
        done: (value?: T) => void,
      ) => object,
      options?: unknown,
    ): Promise<T | undefined>;
    notify(message: string, type?: string): void;
    [key: string]: unknown;
  };
}

export interface MaskedPromptRequest {
  title: string;
  /** Context lines: which account, chain, amount and recipient this unlocks. */
  lines: string[];
  /** Ask twice and require a match (new passwords). */
  confirm?: boolean;
  timeoutMs?: number;
  validate?: (value: string) => { ok: boolean; reason?: string };
}

export type MaskedPromptOutcome =
  | { ok: true; secret: string }
  | { ok: false; reason: "cancelled" | "timeout" | "mismatch" | "unavailable" | "rejected"; detail?: string };

const MAX_SECRET_LENGTH = 1_000;

/** Enter / Esc / backspace handling that does not depend on key names. */
function classify(data: string, keys: { matches(input: string, binding: string): boolean } | undefined): "confirm" | "cancel" | "backspace" | "text" {
  if (data === "\r" || data === "\n") return "confirm";
  if (data === "\u001b" || data === "\u0003") return "cancel";
  if (data === "\u007f" || data === "\b") return "backspace";
  if (keys?.matches(data, "tui.select.confirm")) return "confirm";
  if (keys?.matches(data, "tui.select.cancel")) return "cancel";
  return "text";
}

/**
 * Draw the prompt and return what was typed. One component instance handles
 * both entries when `confirm` is set, so the secret never leaves this scope
 * between the two.
 */
export async function askMaskedSecret(
  ctx: MaskedPromptCtx,
  request: MaskedPromptRequest,
): Promise<MaskedPromptOutcome> {
  if (!ctx.hasUI || ctx.mode !== "tui") {
    return { ok: false, reason: "unavailable", detail: "Pi has no interactive TUI here" };
  }

  const outcome = await ctx.ui.custom<MaskedPromptOutcome>(
    (_tui: unknown, theme: unknown, keybindings: unknown, done: (value?: MaskedPromptOutcome) => void) => {
      const themeApi = theme as { fg?: (token: string, text: string) => string };
      const paint = (token: string, text: string) =>
        typeof themeApi.fg === "function" ? themeApi.fg(token, text) : text;
      const keys = keybindings as { matches(input: string, binding: string): boolean } | undefined;

      let stage: "first" | "again" = "first";
      let first = "";
      let current = "";
      let note = "";
      let finished = false;

      const timer =
        request.timeoutMs && request.timeoutMs > 0
          ? setTimeout(() => {
              if (finished) return;
              finished = true;
              first = "";
              current = "";
              done({ ok: false, reason: "timeout" });
            }, request.timeoutMs)
          : undefined;
      timer?.unref?.();

      const settle = (value: MaskedPromptOutcome) => {
        if (finished) return;
        finished = true;
        if (timer) clearTimeout(timer);
        // Drop the local copies before handing the value over.
        first = "";
        current = "";
        done(value);
      };

      return {
        dispose() {
          if (timer) clearTimeout(timer);
          first = "";
          current = "";
        },
        render(_width: number): string[] {
          return [
            paint("accent", `  ${request.title}`),
            ...request.lines.filter(Boolean).map((line) => `  ${line}`),
            "",
            `  ${stage === "again" ? "Repeat" : "Password"}: ${"•".repeat(current.length)}`,
            note ? paint("error", `  ${note}`) : "",
            paint("dim", "  Input is hidden. Enter confirms, Esc cancels. The model never sees this."),
          ].filter((line) => line !== "");
        },
        handleInput(raw: string): void {
          if (finished) return;
          // Pi enables bracketed paste: a paste arrives as ESC[200~...ESC[201~.
          // Drop the markers, or "[200~" and "[201~" end up inside the secret.
          const data = raw.replace(/\x1b\[20[01]~/g, "");
          if (!data) return;
          switch (classify(data, keys)) {
            case "cancel":
              settle({ ok: false, reason: "cancelled" });
              return;
            case "backspace":
              current = current.slice(0, -1);
              return;
            case "confirm": {
              if (!current) {
                note = "Nothing typed yet.";
                return;
              }
              if (stage === "first") {
                const verdict = request.validate?.(current) ?? { ok: true };
                if (!verdict.ok) {
                  note = verdict.reason ?? "That value is not acceptable.";
                  current = "";
                  return;
                }
                if (!request.confirm) {
                  settle({ ok: true, secret: current });
                  return;
                }
                first = current;
                current = "";
                note = "";
                stage = "again";
                return;
              }
              if (current !== first) {
                settle({ ok: false, reason: "mismatch" });
                return;
              }
              settle({ ok: true, secret: current });
              return;
            }
            case "text":
              // Printable characters only, so a bracketed paste or an escape
              // sequence cannot be absorbed into the secret.
              for (const char of data) {
                if (char >= " " && char !== "\u007f" && current.length < MAX_SECRET_LENGTH) {
                  current += char;
                }
              }
              return;
          }
        },
      };
    },
  );

  return outcome ?? { ok: false, reason: "cancelled" };
}
