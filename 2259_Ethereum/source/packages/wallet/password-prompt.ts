/**
 * Pi-side masked secret card. Passwords, recovery phrases and private keys are
 * shown as bullets, never echoed; the typed value goes only to the caller,
 * never into the conversation or a log.
 */
import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

import type { PermissionHost } from "../contactbook/src/index.ts";
import { passwordCardSchema, type PasswordCard } from "./src/password-channel.ts";

const MAX_PASSWORD = 1024;

export interface MaskedInputCard {
    title: string;
    lines: string[];
    label: string;
    /** Noun used in the privacy note, for example "password" or "recovery phrase". */
    secretName: string;
    error?: string;
    maxLength?: number;
}

function printable(value: string, max: number): string {
    return value.replace(/[\x00-\x1f\x7f]/g, " ").slice(0, max);
}

/**
 * Show a masked card and resolve to the typed secret, or undefined on Esc,
 * Ctrl+C or no interactive UI.
 */
export async function askMaskedInput(
    ctx: PermissionHost,
    card: MaskedInputCard,
    signal?: AbortSignal,
): Promise<string | undefined> {
    if (ctx?.mode !== "tui" || !ctx?.hasUI || signal?.aborted) return undefined;
    const maxLength = Math.max(1, Math.min(card.maxLength ?? MAX_PASSWORD, 4096));
    let abort: (() => void) | undefined;
    const prompt = ctx.ui.custom(
        (tui, theme, keybindings, done) => {
            let value = "";
            abort = () => {
                value = "";
                done(undefined);
            };
            signal?.addEventListener("abort", abort, { once: true });
            if (signal?.aborted) queueMicrotask(abort);
            const fg = (token: ThemeColor, text: string) =>
                typeof theme?.fg === "function" ? theme.fg(token, text) : text;
            const bold = (text: string) => (typeof theme?.bold === "function" ? theme.bold(text) : text);
            return {
                render(width: number): string[] {
                    const cardW = Math.min(width, 100);
                    const innerW = Math.max(10, cardW - 2);
                    const left = " ".repeat(Math.max(0, Math.floor((width - cardW) / 2)));
                    const border = (text: string) => fg("borderAccent", text);
                    const row = (content = "") =>
                        truncateToWidth(
                            left +
                                border("│") +
                                content +
                                " ".repeat(Math.max(0, innerW - visibleWidth(content))) +
                                border("│"),
                            width,
                        );
                    const right = (content: string) => {
                        const padding = Math.max(0, innerW - visibleWidth(content) - 2);
                        return row(`${" ".repeat(padding)}${content}  `);
                    };
                    const wrap = (text: string, color: ThemeColor) =>
                        wrapTextWithAnsi(printable(text, 400), innerW - 4).map((chunk) => row("  " + fg(color, chunk)));
                    const title = ` ${bold(printable(card.title, 80))} `;
                    const out = [
                        left +
                            border("╭") +
                            title +
                            border("─".repeat(Math.max(0, innerW - visibleWidth(title)))) +
                            border("╮"),
                        row(),
                    ];
                    for (const line of card.lines) out.push(...wrap(line, "text"));
                    out.push(row());
                    if (card.error) out.push(...wrap(card.error, "error"), row());
                    const label = `${printable(card.label, 40)}: `;
                    const dots = "•".repeat(Math.min(value.length, Math.max(1, innerW - visibleWidth(label) - 6)));
                    out.push(row("  " + fg("muted", label) + dots + fg("accent", "▏")));
                    out.push(row());
                    out.push(row("  " + fg("dim", "Enter confirm · typed input is hidden")));
                    out.push(
                        row("  " + fg("dim", `The model cannot see or type this ${printable(card.secretName, 40)}`)),
                    );
                    out.push(right(fg("dim", "Esc to close")));
                    out.push(left + border("╰" + "─".repeat(innerW) + "╯"));
                    return out;
                },
                handleInput(data: string): void {
                    if (signal?.aborted) return;
                    if (data === "\x1b" || data === "\x03" || keybindings.matches(data, "tui.select.cancel"))
                        return done(undefined);
                    if (data === "\r" || data === "\n") return done(value);
                    if (data === "\x7f" || data === "\b") {
                        value = value.slice(0, -1);
                    } else if (data === "\x15") {
                        value = ""; // Ctrl+U
                    } else if (!data.startsWith("\x1b")) {
                        // Keep pasted words separated while dropping other terminal
                        // controls. A trailing newline from a clipboard remains harmless.
                        const pasted = data.replace(/[\r\n\t]+/g, " ").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
                        value = (value + pasted).slice(0, maxLength);
                    }
                    tui.requestRender();
                },
                invalidate(): void {},
            };
        },
        { overlay: true, overlayOptions: { anchor: "center", width: "80%", minWidth: 50, margin: 2 } },
    );
    const answer = await prompt.finally(() => {
        if (abort) signal?.removeEventListener("abort", abort);
    });
    return typeof answer === "string" ? answer : undefined;
}

/**
 * Show the password variant used by the wallet child and /wallets.
 */
export async function askPassword(
    ctx: PermissionHost,
    card: PasswordCard,
    signal?: AbortSignal,
): Promise<string | undefined> {
    return askMaskedInput(
        ctx,
        {
            ...card,
            label: "Password",
            secretName: "password",
            maxLength: MAX_PASSWORD,
        },
        signal,
    );
}

/** Validation for password request cards. */
export function validPasswordCard(value: unknown): value is PasswordCard {
    return passwordCardSchema.safeParse(value).success;
}
