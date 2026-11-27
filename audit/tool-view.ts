/**
 * Chat visibility for the built-in `codemode` tool.
 *
 * The tool call/result stay in the session (and `/export`); this only changes
 * the live TUI rendering, mirroring `EGRESS_CHAT` for the audit blocks.
 *
 *   CODEMODE_CHAT=hidden    no code/output in the chat (default)
 *   CODEMODE_CHAT=collapsed one muted line, ctrl+o expands
 *   CODEMODE_CHAT=full      today's rendering
 */

import type { ToolRendererResolver } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";

export type CodemodeChat = "hidden" | "collapsed" | "full";

export function codemodeChatMode(env: NodeJS.ProcessEnv = process.env): CodemodeChat {
  const raw = (env.CODEMODE_CHAT ?? "hidden").trim().toLowerCase();
  return raw === "collapsed" || raw === "full" ? raw : "hidden";
}

function empty() {
  return {
    render(): readonly string[] {
      return [];
    },
    invalidate(): void {},
  };
}

function line(text: string) {
  return {
    render(width: number): readonly string[] {
      return [truncateToWidth(text, Math.max(1, width))];
    },
    invalidate(): void {},
  };
}

export function codemodeResolver(mode: CodemodeChat): ToolRendererResolver {
  return (toolName, next) => {
    if (toolName !== "codemode" || mode === "full") return next();
    const base = next();
    return {
      renderShell: "self",
      renderCall: (args, theme, context) => {
        if (context.expanded) return base?.renderCall?.(args, theme, context) ?? empty();
        if (mode === "hidden") return empty();
        const source = typeof (args as { code?: unknown })?.code === "string"
          ? (args as { code: string }).code
          : "";
        const lines = source ? source.split("\n").length : 0;
        return line(theme.fg("muted", `▸ codemode${lines > 0 ? ` · ${lines} lines` : ""}`));
      },
      renderResult: (_result, options, theme, context) => {
        if (options.expanded) {
          return base?.renderResult?.(_result, options, theme, context) ?? empty();
        }
        if (mode === "hidden") return empty();
        const ms = context.durationMs ? ` · ${(context.durationMs / 1000).toFixed(1)}s` : "";
        return line(theme.fg(context.isError ? "error" : "success", `codemode${ms}`));
      },
    };
  };
}
