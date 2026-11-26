/**
 * Pi contact book extension.
 * Commands: /contactbook, /contact-add, /contact-edit, /contact-verify
 * Local JSON persistence, no wallet connectivity or on-chain verification.
 *
 * Run: pi -e ./contactbook-alerts.ts
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile, chmod } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import figlet from "figlet";


const DB_PATH =
  process.env.CONTACTBOOK_FILE ?? join(homedir(), ".pi", "contactbook", "contacts.json");
const EVM_RE = /^0x[0-9a-fA-F]{40}$/;
const ENS_RE = /^(?:[a-z0-9-]+\.)+eth$/i;
const RAILGUN_RE = /^0zk1[02-9ac-hj-np-z]{100,}$/;

export type Verification = "unverified" | "user_confirmed";

/** Accept the canonical value plus the legacy `user-confirmed` spelling. */
export function normalizeVerification(value: string): Verification {
  return value.trim().toLowerCase().replace(/[-\s]+/g, "_") === "user_confirmed"
    ? "user_confirmed"
    : "unverified";
}
interface Contact {
  id: string;
  name: string;
  address: string;
  chain: string;
  aliases: string[];
  notes: string;
  verification: Verification;
  verifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function normalizeAddress(value: string): string {
  const trimmed = value.trim();
  if (EVM_RE.test(trimmed)) return trimmed.toLowerCase();
  return trimmed.toLowerCase();
}
function isValidAddress(value: string): boolean {
  return EVM_RE.test(value) || ENS_RE.test(value) || RAILGUN_RE.test(value);
}
function shortAddress(value: string): string {
  if (EVM_RE.test(value) || RAILGUN_RE.test(value)) {
    return `${value.slice(0, 8)}…${value.slice(-6)}`;
  }
  return value;
}
function validateLabel(value: string): string | null {
  const name = value.trim();
  if (!name || name.length > 80 || /[\r\n\x00-\x1f]/.test(name)) return null;
  return name;
}
function parseAliases(value: string): string[] {
  return [...new Set(value.split(",").map(s => s.trim()).filter(Boolean))]
    .filter(s => s.length <= 80 && !/[\r\n\x00-\x1f]/.test(s)).slice(0, 20);
}
function sanitizeText(value: string, max = 300): string {
  return value.replace(/[\x00-\x08\x0b-\x1f\x7f\x1b]/g, " ").slice(0, max);
}
function displayContact(c: Contact): string {
  const status = c.verification === "user_confirmed" ? "✓ confirmed" : "? unverified";
  const name = sanitizeText(c.name, 80);
  const address = shortAddress(sanitizeText(c.address, 100));
  return `${name} · ${address} · ${status}`;
}

// Serialize operations so two command handlers cannot lose one another's writes.
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.then(() => undefined, () => undefined);
  return next;
}
let loadWarning: string | undefined;
function noteContactWarning(ctx: any): void {
  if (!loadWarning) return;
  ctx.ui.notify(loadWarning, "warning");
  loadWarning = undefined;
}
async function loadContacts(): Promise<Contact[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(DB_PATH, "utf8"));
    if (!Array.isArray(parsed)) throw new Error("Invalid contact database format");
    // Validate essential fields before using a persisted record.
    const valid = parsed.filter((c): c is Contact =>
      !!c && typeof c === "object" &&
      typeof c.id === "string" && typeof c.name === "string" &&
      typeof c.address === "string" && isValidAddress(c.address) &&
      typeof c.chain === "string" && Array.isArray(c.aliases) &&
      typeof c.notes === "string" &&
      (c.verification === "unverified" || c.verification === "user_confirmed")
    );
    const dropped = parsed.length - valid.length;
    if (dropped > 0) {
      loadWarning =
        `Contact book: ignored ${dropped} malformed record${dropped === 1 ? "" : "s"}. ` +
        "Fix or remove them from the JSON file.";
    }
    return valid;
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}
async function saveContacts(contacts: Contact[]): Promise<void> {
  await mkdir(dirname(DB_PATH), { recursive: true, mode: 0o700 });
  const temp = `${DB_PATH}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(contacts, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    await rename(temp, DB_PATH);
    await chmod(DB_PATH, 0o600);
  } catch (error) {
    // Avoid leaving temporary files on unexpected write errors.
    const { unlink } = await import("node:fs/promises");
    await unlink(temp).catch(() => { });
    throw error;
  }
}
/** Simple native list selection: /contactbook does NOT open an overlay. */
async function chooseContact(ctx: any, title: string): Promise<Contact | undefined> {
  const contacts = (await loadContacts()).sort((a, b) =>
    a.name.localeCompare(b.name));
  if (contacts.length === 0 || !ctx.hasUI) return undefined;
  noteContactWarning(ctx);
  const options = contacts.map((c, i) => ({
    label: `${String(i + 1).padStart(2, "0")} | ${displayContact(c)} | ${c.id.slice(0, 8)}`,
    contact: c,
  }));
  const selected = await ctx.ui.select(title, options.map((option) => option.label));
  return options.find((option) => option.label === selected)?.contact;
}

/**
 * Try to play an audible notification on macOS; fall back to terminal BEL.
 * On other platforms, the terminal decides whether BEL is audible.
 */
function ping(): void {
  const terminalBell = () => {
    if (process.stdout.isTTY) process.stdout.write("\x07");
  };
  const macPing = "/System/Library/Sounds/Ping.aiff";
  if (process.platform === "darwin" && existsSync(macPing)) {
    try {
      const player = spawn("afplay", [macPing], { stdio: "ignore" });
      player.on("error", terminalBell);
      player.unref();
      return;
    } catch { /* fall through */ }
  }
  terminalBell();
}

export interface PermissionRequest {
  title: string;
  description: string;
  /** Context and risk information for the user's decision. */
  details?: string;
}

/**
 * Show an audible, modal permission request in Pi's TUI.
 * Fail closed on Esc, errors, or non-TUI sessions.
 * IMPORTANT: caller must actually enforce the returned decision.
 */
export async function requestPermission(
  ctx: any,
  request: PermissionRequest,
): Promise<boolean> {
  if (ctx.mode !== "tui" || !ctx.hasUI) return false;

  const printable = (value: string, max = 1000) =>
    value.replace(/[\x00-\x08\x0b-\x1f\x7f\x1b]/g, " ").slice(0, max);
  ping();

  try {
    const answer = await ctx.ui.custom(
      (tui: any, _theme: any, keybindings: any, done: (value: boolean) => void) => {
        // Always start with Deny selected.
        let allowSelected = false;
        return {
          render(width: number): string[] {
            const red = "\x1b[1;31m";
            const reset = "\x1b[0m";

            const outerW = Math.max(44, Math.min(width - 2, 82));
            const leftMargin = Math.max(0, Math.floor((width - outerW) / 2));
            const innerW = outerW - 2;

            function row(content = ""): string {
              const v = visibleWidth(content);
              const pad = Math.max(0, innerW - v);
              return truncateToWidth(
                " ".repeat(leftMargin) + red + "│" + reset + content + " ".repeat(pad) + red + "│" + reset,
                width,
              );
            }

            function center(text: string, style = ""): string {
              const v = visibleWidth(text);
              const left = Math.max(0, Math.floor((innerW - v) / 2));
              const right = Math.max(0, innerW - v - left);
              return truncateToWidth(
                " ".repeat(leftMargin) + red + "│" + reset + " ".repeat(left) + style + text + reset + " ".repeat(right) + red + "│" + reset,
                width,
              );
            }

            function wrapText(text: string, maxLen: number): string[] {
              if (text.length <= maxLen) return [text];
              const words = text.split(" ");
              const lines: string[] = [];
              let cur = "";
              for (const w of words) {
                if (!cur) {
                  if (w.length > maxLen) {
                    for (let i = 0; i < w.length; i += maxLen) lines.push(w.slice(i, i + maxLen));
                  } else {
                    cur = w;
                  }
                } else if (cur.length + 1 + w.length <= maxLen) {
                  cur += " " + w;
                } else {
                  lines.push(cur);
                  if (w.length > maxLen) {
                    for (let i = 0; i < w.length; i += maxLen) {
                      if (i + maxLen < w.length) lines.push(w.slice(i, i + maxLen));
                      else cur = w.slice(i);
                    }
                  } else {
                    cur = w;
                  }
                }
              }
              if (cur) lines.push(cur);
              return lines;
            }

            // Parse details and extract hero fields if this is a transfer/payment request
            const rawLines = request.details
              ? printable(request.details).split("\n").map(s => s.trim()).filter(Boolean)
              : [];

            let amount = "";
            let recipient = "";
            let verification = "";
            let ref = "";

            const descMatch = (request.description || "").match(/^([\d.]+\s+[A-Za-z0-9]+)\s+to\s+(.+)$/i);
            if (descMatch) {
              amount = descMatch[1];
            }

            const tableRows: Array<{ key: string; val: string }> = [];

            for (const line of rawLines) {
              const colon = line.indexOf(":");
              if (colon <= 0 || colon >= 25) {
                // Ignore boilerplate legal/technical notes
                if (!line.includes("The model cannot approve") && !line.includes("The wallet does not verify")) {
                  tableRows.push({ key: "Details", val: line });
                }
                continue;
              }
              const rawKey = line.slice(0, colon).trim();
              let val = line.slice(colon + 1).trim();

              if (/^Recipient$/i.test(rawKey)) {
                const addrMatch = val.match(/<([^>]+)>/);
                const nameMatch = val.match(/^([^(<]+)/);
                const name = nameMatch ? nameMatch[1].trim() : "";
                if (addrMatch) {
                  const addr = addrMatch[1];
                  const shortAddr = addr.length > 14 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr;
                  recipient = name ? `${name} (${shortAddr})` : shortAddr;
                } else {
                  recipient = val;
                }
                continue;
              }

              if (/^Verification$/i.test(rawKey)) {
                verification = normalizeVerification(val);
                continue;
              }

              if (/^(Approval code|Payload hash|Digest)$/i.test(rawKey)) {
                ref = val.length > 16 ? `${val.slice(0, 6)}…${val.slice(-4)}` : val;
                continue;
              }

              if (/^Gas, at most$/i.test(rawKey)) {
                tableRows.push({ key: "Max Fee (Gas)", val });
                continue;
              }

              if (/^Why you are asked$/i.test(rawKey)) {
                tableRows.push({ key: "Trigger", val });
                continue;
              }

              if (/^Memo(\s*\(stays local\))?$/i.test(rawKey)) {
                tableRows.push({ key: "Memo", val });
                continue;
              }

              if (/^Network$/i.test(rawKey)) {
                val = val.replace(/eip155:(\d+)/, "$1");
                tableRows.push({ key: "Network", val });
                continue;
              }

              tableRows.push({ key: rawKey, val });
            }

            const isHero = Boolean(amount && recipient);

            if (!isHero) {
              if (request.title) tableRows.unshift({ key: "Action", val: printable(request.title, 100) });
              if (request.description) tableRows.splice(1, 0, { key: "Summary", val: printable(request.description, 200) });
            }

            const lines: string[] = [];
            lines.push(" ".repeat(leftMargin) + red + "┌" + "─".repeat(innerW) + "┐" + reset);
            lines.push(row());

            // Much smaller Figlet font (Straight: 3 lines, 61 cols) with previous red background badge (\x1b[1;97;41m)
            lines.push(center("\x1b[0m╔═══════════════════════════════════════╗\x1b[0m"));
            lines.push(center("\x1b[0m║          PERMISSION REQUIRED          ║\x1b[0m"));
            lines.push(center("\x1b[0m╚═══════════════════════════════════════╝\x1b[0m"));
            lines.push(row());

            if (isHero) {
              let verBadge = "";
              if (verification) {
                verBadge = verification === "user_confirmed"
                  ? "  \x1b[1;32m[✔ Verified]\x1b[0m"
                  : "  \x1b[1;33m[⚠ Unverified]\x1b[0m";
              }

              // Clean colored labels: Gold for Amount, Cyan for To
              const amountLabel = "\x1b[1;33mAmount :\x1b[0m";
              const toLabel = "\x1b[1;36m    To :\x1b[0m";

              const l1Visible = `Amount :  ${amount}`;
              const l2Visible = `    To :  ${recipient}${verBadge}`;
              const maxHeroW = Math.max(visibleWidth(l1Visible), visibleWidth(l2Visible));
              const heroLeft = Math.max(2, Math.floor((innerW - maxHeroW) / 2));

              lines.push(row(" ".repeat(heroLeft) + amountLabel + "  \x1b[1;97m" + amount + reset));
              lines.push(row(" ".repeat(heroLeft) + toLabel + "  \x1b[1;97m" + recipient + reset + verBadge));
              lines.push(row());
            }

            const tBorder = "\x1b[37m";
            const keyStyle = "\x1b[1;33m";
            const valStyle = "\x1b[37m";

            if (tableRows.length > 0) {
              const tableW = Math.max(36, Math.min(innerW - 4, 70));
              const tableLeft = Math.max(1, Math.floor((innerW - tableW) / 2));
              const maxKey = Math.min(18, Math.max(8, ...tableRows.map(r => visibleWidth(r.key))));
              const col1Width = maxKey + 2;
              const col2Width = Math.max(16, tableW - col1Width - 3);

              lines.push(row(" ".repeat(tableLeft) + tBorder + "┌" + "─".repeat(col1Width) + "┬" + "─".repeat(col2Width) + "┐" + reset));

              for (let i = 0; i < tableRows.length; i++) {
                const r = tableRows[i];
                const valChunks = wrapText(r.val, col2Width - 2);
                for (let c = 0; c < valChunks.length; c++) {
                  const k = c === 0 ? r.key : "";
                  const kPadded = " " + k.padEnd(col1Width - 2) + " ";
                  const vPadded = " " + valChunks[c].padEnd(col2Width - 2) + " ";
                  lines.push(row(" ".repeat(tableLeft) + tBorder + "│" + reset + keyStyle + kPadded + reset + tBorder + "│" + reset + valStyle + vPadded + reset + tBorder + "│" + reset));
                }
                if (i < tableRows.length - 1) {
                  lines.push(row(" ".repeat(tableLeft) + tBorder + "├" + "─".repeat(col1Width) + "┼" + "─".repeat(col2Width) + "┤" + reset));
                }
              }
              lines.push(row(" ".repeat(tableLeft) + tBorder + "└" + "─".repeat(col1Width) + "┴" + "─".repeat(col2Width) + "┘" + reset));
              lines.push(row());
            }

            // Centered Accept and Deny buttons
            const denyBtn = !allowSelected
              ? "\x1b[1;97;41m  [ Deny ]  \x1b[0m"
              : "\x1b[1;31m    Deny    \x1b[0m";
            const acceptBtn = allowSelected
              ? "\x1b[1;97;42m [ Accept ] \x1b[0m"
              : "\x1b[1;32m   Accept   \x1b[0m";
            const buttons = `${denyBtn}      ${acceptBtn}`;
            lines.push(center(buttons));

            lines.push(row());
            const hint = "← → or Tab to choose · Enter confirm · Esc deny";
            lines.push(center(hint, "\x1b[2;37m"));
            if (ref) {
              lines.push(center(`Ref: ${ref}`, "\x1b[2;37m"));
            }
            lines.push(row());
            lines.push(" ".repeat(leftMargin) + red + "└" + "─".repeat(innerW) + "┘" + reset);

            return lines;
          },
          handleInput(data: string): void {
            if (data === "\x1b" || keybindings.matches(data, "tui.select.cancel")) {
              done(false);
            } else if (data === "\r" || keybindings.matches(data, "tui.select.confirm")) {
              done(allowSelected);
            } else if (data === "\t" || data === "\x1b[D" || data === "\x1b[C" ||
              keybindings.matches(data, "tui.select.up") || keybindings.matches(data, "tui.select.down")) {
              allowSelected = !allowSelected;
              tui.requestRender();
            }
          },
          invalidate(): void { },
        };
      },
      {
        overlay: true,
        overlayOptions: { anchor: "center", width: "65%", minWidth: 48, margin: 2 },
      },
    );
    return answer === true;
  } catch (error) {
    ctx.ui.notify(`Permission prompt failed: ${String(error)}`, "error");
    return false;
  }
}

function fullDetails(c: Contact): string {
  return [
    `Contact: ${sanitizeText(c.name, 80)}`,
    `Recipient: ${sanitizeText(c.address, 100)}`,
    `Chain: ${sanitizeText(c.chain, 40)}`,
    `Aliases: ${c.aliases.map(a => sanitizeText(a, 80)).join(", ") || "(none)"}`,
    `Notes: ${sanitizeText(c.notes, 300) || "(none)"}`,
    `Status: ${c.verification === "user_confirmed" ? "User-confirmed (NOT ownership verified)" : "Unverified"}`,
    `Confirmed at: ${c.verifiedAt ?? "never"}`,
  ].join("\n");
}

export default function (pi: ExtensionAPI) {
  pi.registerCommand("permission-test", {
    description: "Preview an audible permission popup (no action performed)",
    handler: async (_args, ctx) => {
      const allowed = await requestPermission(ctx, {
        title: "Test task approval",
        description: "Allow this example task?",
        details: "This demonstration does not execute any operation.",
      });
      if (ctx.hasUI) ctx.ui.notify(allowed ? "Test: allowed" : "Test: denied", allowed ? "info" : "warning");
    },
  });

  pi.registerCommand("contactbook", {
    description: "Pick a saved recipient and insert its opaque reference into the editor",
    handler: async (_args, ctx) => {
      if (!ctx.hasUI) return;
      try {
        const c = await chooseContact(ctx, "Choose a recipient (↑/↓, Enter, Esc)");
        if (!c) {
          if (!(await loadContacts()).length) ctx.ui.notify("No contacts. Run /contact-add", "info");
          return;
        }
        // Deliberately never place a raw recipient address into model-bound text.
        // The reference is a selector, NOT authorization to execute a payment.
        const ref = `contact:${c.id}`;
        const current = ctx.ui.getEditorText();
        ctx.ui.setEditorText(current ? `${current.trimEnd()} ${ref}` : ref);
        ctx.ui.notify(`Selected ${c.name} (${shortAddress(c.address)})`, "info");
      } catch (error) {
        ctx.ui.notify(`Contact book error: ${String(error)}`, "error");
      }
    },
  });

  pi.registerCommand("contact-add", {
    description: "Add a 0x, 0zk, or ENS recipient to the contact book",
    handler: async (_args, ctx) => {
      if (!ctx.hasUI) return;
      try {
        const name = validateLabel((await ctx.ui.input("Contact name", "e.g. Alice")) ?? "");
        if (!name) return;
        const address = (await ctx.ui.input("0x address, 0zk private address, or .eth name", "0x… / 0zk1… / alice.eth"))?.trim();
        if (address === undefined) return;
        if (!isValidAddress(address)) {
          ctx.ui.notify("Invalid recipient: expected 0x, 0zk1…, or a .eth name", "error");
          return;
        }
        const chainInput = await ctx.ui.input("Chain ID (CAIP-2, * = any EVM chain)", "eip155:*");
        if (chainInput === undefined) return;
        const chain = chainInput.trim() || "eip155:*";
        if (!/^eip155:(?:\d+|\*)$/.test(chain)) {
          ctx.ui.notify("Expected an EVM CAIP-2 chain, such as eip155:1 or eip155:*", "error");
          return;
        }
        const aliasesInput = await ctx.ui.input("Aliases (comma-separated, optional)", "");
        if (aliasesInput === undefined) return;
        const notesInput = await ctx.ui.input("Notes (optional)", "");
        if (notesInput === undefined) return;
        const notes = sanitizeText(notesInput.trim(), 300);

        const existing = (await loadContacts()).find(c =>
          c.chain === chain && normalizeAddress(c.address) === normalizeAddress(address)
        );
        noteContactWarning(ctx);
        if (existing) {
          ctx.ui.notify(`Already saved as ${existing.name} on ${chain}`, "warning");
          return;
        }
        // This is a human-readable check, NOT proof of wallet ownership.
        const confirmed = await ctx.ui.confirm(
          "Review new recipient",
          `Name: ${name}\nChain: ${chain}\nFull address/name:\n${address}\n\nSave this entry?`
        );
        if (!confirmed) return;
        const now = new Date().toISOString();
        const contact: Contact = {
          id: randomUUID(), name, address, chain,
          aliases: parseAliases(aliasesInput), notes,
          verification: "unverified", verifiedAt: null,
          createdAt: now, updatedAt: now,
        };
        await exclusive(async () => {
          const all = await loadContacts();
          if (all.some(c => c.chain === chain && normalizeAddress(c.address) === normalizeAddress(address))) {
            throw new Error("Address was already added");
          }
          all.push(contact);
          await saveContacts(all);
        });
        ctx.ui.notify(`Added ${name} as unverified. Use /contact-verify to review.`, "info");
      } catch (error) {
        ctx.ui.notify(`Contact add failed: ${String(error)}`, "error");
      }
    },
  });

  pi.registerCommand("contact-edit", {
    description: "Edit a saved contact's name, aliases, notes, address, or chain",
    handler: async (_args, ctx) => {
      if (!ctx.hasUI) return;
      try {
        const selected = await chooseContact(ctx, "Edit which contact?");
        if (!selected) return;
        const field = await ctx.ui.select("Choose field to edit", [
          "Name", "Aliases", "Notes", "Address", "Chain"
        ]);
        if (!field) return;
        const initial = field === "Name" ? selected.name :
          field === "Aliases" ? selected.aliases.join(", ") :
            field === "Notes" ? selected.notes :
              field === "Address" ? selected.address : selected.chain;
        const value = await ctx.ui.input(`New ${field.toLowerCase()} (current: ${initial})`, initial);
        if (value === undefined) return;
        const edited = value.trim();
        if (field === "Name" && !validateLabel(edited)) {
          ctx.ui.notify("Invalid contact name", "error"); return;
        }
        if (field === "Address" && !isValidAddress(edited)) {
          ctx.ui.notify("Invalid address or ENS name", "error"); return;
        }
        if (field === "Chain" && !/^eip155:(?:\d+|\*)$/.test(edited)) {
          ctx.ui.notify("Invalid CAIP-2 chain", "error"); return;
        }
        if ((field === "Address" || field === "Chain") && edited !== initial) {
          const ok = await ctx.ui.confirm("Sensitive change",
            `Changing ${field.toLowerCase()} resets confirmation status.\nOld: ${initial}\nNew: ${edited}\nContinue?`);
          if (!ok) return;
        }
        await exclusive(async () => {
          const contacts = await loadContacts();
          const c = contacts.find(x => x.id === selected.id);
          if (!c) throw new Error("Contact no longer exists");
          if (c.updatedAt !== selected.updatedAt) throw new Error("Contact changed; reopen editor");
          if (field === "Name") c.name = edited;
          else if (field === "Aliases") c.aliases = parseAliases(edited);
          else if (field === "Notes") c.notes = sanitizeText(edited, 300);
          else if (field === "Address") c.address = edited;
          else if (field === "Chain") c.chain = edited;
          if (contacts.some(x => x.id !== c.id && x.chain === c.chain &&
            normalizeAddress(x.address) === normalizeAddress(c.address))) {
            throw new Error("Another contact already has that address on this chain");
          }
          if ((field === "Address" || field === "Chain") && edited !== initial) {
            c.verification = "unverified";
            c.verifiedAt = null;
          }
          c.updatedAt = new Date().toISOString();
          await saveContacts(contacts);
        });
        ctx.ui.notify("Contact updated", "info");
      } catch (error) {
        ctx.ui.notify(`Contact edit failed: ${String(error)}`, "error");
      }
    },
  });

  pi.registerCommand("contact-verify", {
    description: "Inspect full recipient details and record manual confirmation",
    handler: async (_args, ctx) => {
      if (!ctx.hasUI) return;
      try {
        const selected = await chooseContact(ctx, "Inspect which contact?");
        if (!selected) return;
        const choice = await ctx.ui.select(fullDetails(selected) + "\n\nChoose an action", [
          "Close (inspect only)",
          "Mark user-confirmed (checked against an independent trusted source)",
          "Reset to unverified",
        ]);
        if (!choice || choice.startsWith("Close")) return;
        if (choice.startsWith("Mark")) {
          const ok = await ctx.ui.confirm(
            "Confirm full recipient",
            `I independently verified the following destination with the intended recipient:\n\n${selected.address}\nChain: ${selected.chain}\n\nThis records YOUR confirmation, not cryptographic proof of ownership.`
          );
          if (!ok) return;
        }
        await exclusive(async () => {
          const all = await loadContacts();
          const c = all.find(x => x.id === selected.id);
          if (!c) throw new Error("Contact no longer exists");
          if (c.updatedAt !== selected.updatedAt) throw new Error("Contact changed; verify again");
          c.verification = choice.startsWith("Mark") ? "user_confirmed" : "unverified";
          c.verifiedAt = choice.startsWith("Mark") ? new Date().toISOString() : null;
          c.updatedAt = new Date().toISOString();
          await saveContacts(all);
        });
        ctx.ui.notify(choice.startsWith("Mark") ? "Manual confirmation recorded" : "Confirmation reset", "info");
      } catch (error) {
        ctx.ui.notify(`Contact verification failed: ${String(error)}`, "error");
      }
    },
  });
}
