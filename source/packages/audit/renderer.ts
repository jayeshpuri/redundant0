/**
 * Collapsed rendering for the audit blocks.
 *
 * Expanded (ctrl+o) falls through to Pi's default renderer, which shows the full
 * markdown table. Collapsed shows the block name, a one-line summary, the first
 * two rows, and an expand hint.
 */

import type { MessageRenderer } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";

export type AuditKind = "egress" | "decision-hook";

export interface AuditDetails {
    kind: AuditKind;
    headers: string[];
    rows: string[][];
}

const COLLAPSED_ROWS = 2;
const MAX_GROUPS = 3;

function counts(rows: string[][], column: number): string {
    const map = new Map<string, number>();
    for (const row of rows) {
        const key = (row[column] ?? "").trim() || "unknown";
        map.set(key, (map.get(key) ?? 0) + 1);
    }
    return [...map.entries()]
        .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
        .slice(0, MAX_GROUPS)
        .map(([key, count]) => `${key} ${count}`)
        .join(" · ");
}

function rowLine(kind: AuditKind, row: string[]): string {
    return [row[0], row[1], row[2]].filter(Boolean).join(" · ");
}

/**
 * Empty rendering for `EGRESS_CHAT=hidden`.
 *
 * The message is still `display: true` so `/export` renders the full table by
 * default (Pi only hides `display: false` entries behind its toggle). In the
 * TUI the component draws nothing; `ctrl+o` expands to the default full table.
 */
export function createHiddenRenderer(): MessageRenderer<AuditDetails> {
    return (_message, options) => {
        if (options.expanded) return undefined;
        return {
            render(): readonly string[] {
                return [];
            },
            invalidate(): void {
                // Static content; nothing is cached.
            },
        };
    };
}

export function createAuditRenderer(kind: AuditKind): MessageRenderer<AuditDetails> {
    return (message, options, theme) => {
        if (!message.details || options.expanded) {
            // Let the default renderer show the full markdown table.
            return undefined;
        }

        const rows = message.details.rows;
        const remaining = Math.max(0, rows.length - COLLAPSED_ROWS);
        const label = theme.fg("customMessageLabel", theme.bold(`[${kind}]`));
        const summary = theme.fg("muted", `${rows.length} ${rows.length === 1 ? "row" : "rows"} · ${counts(rows, 0)}`);
        const hint =
            theme.fg("dim", remaining > 0 ? `…${remaining} more (` : "(") +
            options.keyHint("app.tools.expand", "to expand") +
            theme.fg("dim", ")");

        const lines = [`${label} ${summary}`];
        for (const row of rows.slice(0, COLLAPSED_ROWS)) {
            lines.push(`  ${rowLine(kind, row)}`);
        }
        lines.push(`  ${hint}`);

        return {
            render(width: number): readonly string[] {
                return lines.map((line) => truncateToWidth(line, Math.max(1, width)));
            },
            invalidate(): void {
                // Static content; nothing is cached.
            },
        };
    };
}
