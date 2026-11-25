/** Markdown table rendering for the audit blocks. */

import type { EgressEvent, OptimusDecisionRow, PiiPair } from "./types.ts";

const MAX_ROWS = 50;
const MAX_CELL = 90;

function cell(value: unknown): string {
  const text = String(value ?? "")
    .replace(/\s+/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
  if (text.length <= MAX_CELL) return text;
  return `${text.slice(0, MAX_CELL - 1)}…`;
}

export function table(title: string, header: string[], rows: string[][]): string {
  const shown = rows.slice(0, MAX_ROWS);
  const lines = [
    `**${title}**`,
    "",
    `| ${header.map(cell).join(" | ")} |`,
    `| ${header.map(() => "---").join(" | ")} |`,
    ...shown.map((row) => `| ${row.map(cell).join(" | ")} |`),
  ];
  if (rows.length > MAX_ROWS) {
    lines.push("", `…${rows.length - MAX_ROWS} more`);
  }
  return lines.join("\n");
}

export function renderEgress(rows: EgressEvent[]): string {
  return table(
    "Egress",
    ["dest", "purpose", "status", "bytes"],
    rows.map((row) => [
      row.dest,
      row.purpose,
      row.detail ? `${row.status ?? ""} (${row.detail})` : (row.status ?? ""),
      row.bytes !== undefined ? String(row.bytes) : "",
    ]),
  );
}

export function renderPii(rows: PiiPair[]): string {
  const body = table(
    "PII",
    ["surface", "user-facing", "redacted / public", "categories"],
    rows.map((row) => [
      row.surface,
      row.userText,
      row.redactedText,
      row.count > 0 ? `${row.categories.join(", ")} (${row.count})` : "—",
    ]),
  );
  return `${body}\n\n_Preview only — the PII guard is not enabled in this build._`;
}

export function renderOptimus(rows: OptimusDecisionRow[]): string {
  return table(
    "Jev (Optimus)",
    ["stage", "subject", "outcome", "reason"],
    rows.map((row) => [row.stage, row.subject, row.outcome, row.reason]),
  );
}
