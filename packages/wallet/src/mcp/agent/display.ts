/**
 * Approval-window display helpers. Pure (no wallet runtime), so the
 * no-truncation rules can be unit tested.
 */

/** What the approval window can show (Pi bridge and TTY both cap at 30 x 300). */
export const MAX_WINDOW_LINES = 30;
export const MAX_WINDOW_LINE = 300;

/** Split text into display lines of at most `size` characters. */
export function chunk(text: string, size = 280): string[] {
    const out: string[] = [];
    for (let index = 0; index < text.length; index += size) out.push(text.slice(index, index + size));
    return out.length ? out : [""];
}

/**
 * Make hidden or direction-changing Unicode visible so a message cannot show
 * one thing and sign another (bidi overrides, zero-width and BOM characters).
 */
export function revealInvisible(text: string): string {
    return text.replace(
        /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g,
        (char) => `\\u{${char.codePointAt(0)!.toString(16)}}`,
    );
}

/** Wrap every line to the window width; never cut content off. */
export function windowLines(lines: string[]): string[] {
    return lines.flatMap((line) => (line.length <= MAX_WINDOW_LINE ? [line] : chunk(line, MAX_WINDOW_LINE)));
}

export function fitsWindow(lines: string[]): boolean {
    return windowLines(lines).length <= MAX_WINDOW_LINES;
}
