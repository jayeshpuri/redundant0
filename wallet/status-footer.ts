import { homedir } from "node:os";
import { isAbsolute, relative, sep } from "node:path";
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { z } from "zod";
import type { BalanceLine, WalletSnapshot, WalletStatusSource } from "./src/bridge.ts";

const balanceLine = z.object({ symbol: z.string(), amount: z.string().regex(/^\d+(?:\.\d+)?$/).nullable() });
const snapshotSchema = z.object({
  account: z.object({ address: z.string().regex(/^0x[0-9a-fA-F]{40}$/), chainId: z.int().positive(), network: z.string() }).nullable(),
  public: z.array(balanceLine),
  checkedAt: z.int().positive(),
  shielded: z.object({ chainId: z.int().positive(), state: z.enum(["locked", "unavailable", "ready"]), balances: z.array(balanceLine) }).optional(),
});

function clean(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim();
}

function formatSessionRow(width: number, cwd: string, branch: string | null, modelInfo: string): string {
  const fromHome = relative(homedir(), cwd);
  const path = fromHome === "" ? "~" :
    fromHome === ".." || fromHome.startsWith(`..${sep}`) || isAbsolute(fromHome) ? cwd : `~${sep}${fromHome}`;
  const location = clean(path) + (branch ? ` (${clean(branch)})` : "");
  const gap = 2;
  const rightWidth = Math.min(visibleWidth(modelInfo), width - gap - Math.min(visibleWidth(location), Math.floor(width / 2)));
  if (rightWidth <= 0) return truncateToWidth(location, width, "…");
  const right = truncateToWidth(modelInfo, rightWidth, "…");
  const left = truncateToWidth(location, width - gap - visibleWidth(right), "…");
  return left + " ".repeat(width - visibleWidth(left) - visibleWidth(right)) + right;
}

function balanceText({ amount, symbol }: BalanceLine, compact = false): string {
  let display = amount ?? "—";
  if (compact && amount !== null) {
    const [whole, fraction = ""] = amount.split(".");
    const digits = fraction.slice(0, 4).replace(/0+$/, "");
    display = digits ? `${whole}.${digits}` : whole;
    if (display === "0" && /[1-9]/.test(fraction)) display = "<0.0001";
  }
  return `${display} ${clean(symbol)}`;
}

export function formatStatusRow(
  width: number,
  security: Array<{ text: string; warning: boolean }>,
  wallet: WalletSnapshot | undefined,
  state: "loading" | "stale" | "ready",
  theme: Pick<Theme, "fg">,
): string {
  const left = (warningsOnly: boolean) => security
    .filter(({ warning }) => !warningsOnly || warning)
    .map(({ text, warning }) => theme.fg(warning ? "warning" : "dim", text))
    .join(" · ");
  const account = wallet?.account;
  const suffix = state === "stale" ? " · stale" : "";
  const native = wallet?.public[0] ? balanceText(wallet.public[0], true) : "";
  const format = (...pieces: string[]) => pieces.filter(Boolean).join(" · ") + suffix;
  const address = account?.address ?? "";
  const network = clean(account?.network ?? "");
  const short = `${address.slice(0, 6)}…${address.slice(-4)}`;
  const secondary = wallet?.public[1];
  const candidates = account ? [
    format(network, short, native, secondary ? balanceText(secondary, true) : ""),
    format(network, short, native),
    format(network, `0x…${address.slice(-4)}`, native),
  ] : [state === "loading" ? "Wallet …" : "Wallet unavailable"];

  for (const securityText of [left(false), left(true)]) {
    const leftWidth = visibleWidth(securityText);
    const right = candidates.find((candidate) => leftWidth + (leftWidth ? 2 : 0) + visibleWidth(candidate) <= width);
    if (right) return securityText + " ".repeat(width - leftWidth - visibleWidth(right)) + theme.fg("dim", right);
  }
  return truncateToWidth(left(true) || left(false) || candidates.at(-1)!, width, "…");
}

export default function walletStatusFooter(pi: ExtensionAPI): (source: WalletStatusSource) => void {
  let source: WalletStatusSource | undefined;
  let wallet: WalletSnapshot | undefined;
  let state: "loading" | "stale" | "ready" = "loading";
  let requestRender: (() => void) | undefined;
  let controller = new AbortController();
  let activeRefresh: Promise<void> | undefined;
  let refreshAgain = false;
  let poll: ReturnType<typeof setInterval> | undefined;

  async function read(current: WalletStatusSource, route: "status" | "details", signal: AbortSignal): Promise<WalletSnapshot> {
    const response = await fetch(`http://127.0.0.1:${current.port}/${route}`, {
      headers: { authorization: `Bearer ${current.token}` },
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(route === "details" ? 20_000 : 5_000)]),
    });
    if (!response.ok) throw new Error("Wallet unavailable");
    return snapshotSchema.parse(await response.json());
  }

  function refresh(): void {
    if (!source) return;
    if (activeRefresh) {
      refreshAgain = true;
      return;
    }
    const current = source;
    const { signal } = controller;
    activeRefresh = read(current, "status", signal).then((result) => {
      if (!signal.aborted && source === current) {
        if (result.account && result.public[0]?.amount === null) {
          const sameAccount = wallet?.account?.address === result.account.address &&
            wallet.account.chainId === result.account.chainId;
          if (!sameAccount) wallet = result;
          state = "stale";
          return;
        }
        wallet = result;
        state = "ready";
      }
    }, () => {
      if (!signal.aborted && source === current) state = "stale";
    }).finally(() => {
      activeRefresh = undefined;
      requestRender?.();
      if (refreshAgain) {
        refreshAgain = false;
        refresh();
      }
    });
  }

  const reset = () => {
    clearInterval(poll);
    controller.abort();
    controller = new AbortController();
    refreshAgain = false;
    requestRender = undefined;
    source = undefined;
    wallet = undefined;
    state = "loading";
  };

  pi.on("session_start", (_event, ctx) => {
    reset();
    if (!ctx.hasUI) return;
    ctx.ui.setFooter((tui, theme, footerData) => {
      requestRender = () => tui.requestRender();
      const off = footerData.onBranchChange(requestRender);
      return {
        invalidate() {},
        dispose() { off(); requestRender = undefined; },
        render(width) {
          const statuses = footerData.getExtensionStatuses();
          const security = ["sandbox", "optimus"].flatMap((key) => {
            const text = statuses.get(key);
            return text ? [{ text, warning: !text.endsWith("✓") && text !== "Optimus …" }] : [];
          });
          const other = [...statuses].filter(([key]) => key !== "sandbox" && key !== "optimus")
            .map(([, value]) => clean(value)).filter(Boolean);
          const branch = footerData.getGitBranch();
          const context = ctx.getContextUsage();
          const percent = context?.percent;
          const model = clean(ctx.model?.id ?? "no-model");
          const usage = percent == null ? "? context" : `${percent.toFixed(1)}% context`;
          return [
            theme.fg("dim", formatSessionRow(width, ctx.cwd, branch, `${usage} · ${model}`)),
            ...other.map((line) => truncateToWidth(theme.fg("dim", line), width, "…")),
            formatStatusRow(width, security, wallet, source ? state : "stale", theme),
          ];
        },
      };
    });
    poll = setInterval(refresh, 20_000).unref();
  });
  pi.on("session_shutdown", reset);
  pi.on("tool_result", (event) => {
    if (/(?:^|_)(?:wallet_|private_|x402_|(?:shield|unshield|prepare_payment|draft_status)$)/.test(event.toolName)) refresh();
  });

  pi.registerCommand("wallet", {
    description: "Show your public address and balances",
    handler: async (_args, ctx) => {
      if (!source) {
        ctx.ui.notify("Wallet unavailable. Connect the pi-wallet MCP server and try again.", "warning");
        return;
      }
      const current = source;
      const { signal } = controller;
      refresh();
      try {
        const details = await read(current, "details", signal);
        if (signal.aborted || current !== source) return;
        const lines = details.account ? [
          `Public wallet on ${clean(details.account.network)} (chain ${details.account.chainId})`,
          details.account.address,
          ...details.public.map((balance) => balanceText(balance)),
        ] : ["Public wallet unavailable"];
        if (details.shielded) {
          const { chainId, state, balances } = details.shielded;
          lines.push("", `Shielded spendable balances (chain ${chainId})`,
            ...(state === "ready" ? balances.map((balance) => balanceText(balance)) : [state]));
        }
        lines.push("", `Checked ${new Date(details.checkedAt).toLocaleTimeString()}`);
        ctx.ui.notify(lines.join("\n"), "info");
      } catch {
        if (!signal.aborted && source === current) ctx.ui.notify("Could not refresh wallet details. Try /wallet again.", "warning");
      }
    },
  });

  return (next) => {
    if (!poll) return;
    source = next;
    wallet = undefined;
    state = "loading";
    requestRender?.();
    refresh();
  };
}
