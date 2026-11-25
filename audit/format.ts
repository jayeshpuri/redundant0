/** Markdown tables and structured rows for the audit blocks. */

import type { EgressEvent, OptimusDecisionRow, PiiPair } from "./types.ts";

const MAX_ROWS = 50;
const MAX_CELL = 90;

export const EGRESS_HEADERS = ["dest", "purpose", "status", "bytes"];
export const PII_HEADERS = ["surface", "user-facing", "redacted / public", "engine", "categories"];
export const OPTIMUS_HEADERS = ["stage", "subject", "outcome", "reason"];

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

export function egressRows(rows: EgressEvent[]): string[][] {
  return rows.map((row) => [
    row.dest,
    row.purpose,
    row.detail ? `${row.status ?? ""} (${row.detail})` : (row.status ?? ""),
    row.bytes !== undefined ? String(row.bytes) : "",
  ]);
}

export function piiRows(rows: PiiPair[]): string[][] {
  return rows.map((row) => [
    row.surface,
    row.userText,
    row.redactedText,
    row.engine,
    row.count > 0 ? `${row.categories.join(", ")} (${row.count})` : "—",
  ]);
}

export function optimusRows(rows: OptimusDecisionRow[]): string[][] {
  return rows.map((row) => [row.stage, row.subject, row.outcome, row.reason]);
}

export function renderEgress(rows: EgressEvent[]): string {
  return table("Egress", EGRESS_HEADERS, egressRows(rows));
}

export function renderPii(rows: PiiPair[]): string {
  return table("PII", PII_HEADERS, piiRows(rows));
}

export function renderOptimus(rows: OptimusDecisionRow[]): string {
  return table("Jev (Optimus)", OPTIMUS_HEADERS, optimusRows(rows));
}
