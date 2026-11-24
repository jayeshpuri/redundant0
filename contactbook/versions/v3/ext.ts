/**
 * Pi contact book extension.
 * Commands: /contactbook, /contact-add, /contact-edit, /contact-verify
 * Local JSON persistence, no wallet connectivity or on-chain verification.
 *
 * Run: pi -e ./contactbook.ts
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile, chmod } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const DB_PATH = join(homedir(), ".pi", "contactbook", "contacts.json");
const EVM_RE = /^0x[0-9a-fA-F]{40}$/;
const ENS_RE = /^(?:[a-z0-9-]+\.)+eth$/i;

type Verification = "unverified" | "user_confirmed";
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
  return EVM_RE.test(value) || ENS_RE.test(value);
}
function shortAddress(value: string): string {
  if (!EVM_RE.test(value)) return value;
  return `${value.slice(0, 8)}…${value.slice(-6)}`;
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
function displayContact(c: Contact): string {
  const status = c.verification === "user_confirmed" ? "✓ confirmed" : "? unverified";
  return `${c.name} · ${shortAddress(c.address)} · ${status}`;
}

// Serialize operations so two command handlers cannot lose one another's writes.
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.then(() => undefined, () => undefined);
  return next;
}
async function loadContacts(): Promise<Contact[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(DB_PATH, "utf8"));
    if (!Array.isArray(parsed)) throw new Error("Invalid contact database format");
    // Validate essential fields before using a persisted record.
    return parsed.filter((c): c is Contact =>
      !!c && typeof c === "object" &&
      typeof c.id === "string" && typeof c.name === "string" &&
      typeof c.address === "string" && isValidAddress(c.address) &&
      typeof c.chain === "string" && Array.isArray(c.aliases) &&
      typeof c.notes === "string" &&
      (c.verification === "unverified" || c.verification === "user_confirmed")
    );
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
    await unlink(temp).catch(() => {});
    throw error;
  }
}
/**
 * Floating Pi contact selector. Implemented inline in this extension;
 * no separate ContactBookComponent file is required.
 */
async function chooseContact(
  ctx: any,
  title: string,
): Promise<Contact | undefined> {
  const contacts = (await loadContacts()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  if (contacts.length === 0) return undefined;
  if (ctx.mode !== "tui") return undefined;

  const id = await ctx.ui.custom(
    (tui: any, theme: any, keybindings: any, done: (id?: string) => void) => {
      let selected = 0;
      let scroll = 0;
      const visibleCount = 8;
      let cacheWidth: number | undefined;
      let cacheLines: string[] | undefined;

      const invalidate = () => {
        cacheWidth = undefined;
        cacheLines = undefined;
      };

      return {
        render(width: number): string[] {
          if (cacheLines && width === cacheWidth) return cacheLines;
          const start = scroll;
          const end = Math.min(contacts.length, start + visibleCount);
          const visible = contacts.slice(start, end);
          const lines = [
            theme.fg("accent", `  ${title}`),
            theme.fg("dim", `  ${contacts.length} contacts  |  ↑↓ navigate  Enter select  Esc cancel`),
            "",
            ...visible.map((c: Contact, i: number) => {
              const absoluteIndex = start + i;
              const isSelected = absoluteIndex === selected;
              const name = c.name.replace(/[\r\n]/g, " ");
              const status = c.verification === "user_confirmed" ? "[confirmed]" : "[unverified]";
              const line = `${isSelected ? ">" : " "} ${name}  ${shortAddress(c.address)}  ${status}`;
              return isSelected ? theme.fg("accent", line) : line;
            }),
            "",
            theme.fg("dim", `  Showing ${start + 1}-${end} of ${contacts.length}`),
          ];
          cacheWidth = width;
          cacheLines = lines.map(line => truncateToWidth(line, width));
          return cacheLines;
        },
        handleInput(data: string): void {
          if (keybindings.matches(data, "tui.select.up")) {
            selected = (selected - 1 + contacts.length) % contacts.length;
          } else if (keybindings.matches(data, "tui.select.down")) {
            selected = (selected + 1) % contacts.length;
          } else if (keybindings.matches(data, "tui.select.confirm")) {
            done(contacts[selected].id);
            return;
          } else if (keybindings.matches(data, "tui.select.cancel")) {
            done(undefined);
            return;
          } else {
            return;
          }
          if (selected < scroll) scroll = selected;
          if (selected >= scroll + visibleCount) scroll = selected - visibleCount + 1;
          invalidate();
          tui.requestRender();
        },
        invalidate,
      };
    },
    {
      overlay: true,
      overlayOptions: {
        anchor: "center",
        width: "70%",
        minWidth: 42,
        margin: 2,
      },
      blocked: { kind: "question", message: "Choose a contact" },
    },
  ) as string | undefined;
  return id ? contacts.find(c => c.id === id) : undefined;
}

function fullDetails(c: Contact): string {
  return [
    `Contact: ${c.name}`,
    `Recipient: ${c.address}`,
    `Chain: ${c.chain}`,
    `Aliases: ${c.aliases.join(", ") || "(none)"}`,
    `Notes: ${c.notes || "(none)"}`,
    `Status: ${c.verification === "user_confirmed" ? "User-confirmed (NOT ownership verified)" : "Unverified"}`,
    `Confirmed at: ${c.verifiedAt ?? "never"}`,
  ].join("\n");
}

export default function (pi: ExtensionAPI) {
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
    description: "Add an EVM address or ENS name to the contact book",
    handler: async (_args, ctx) => {
      if (!ctx.hasUI) return;
      try {
        const name = validateLabel((await ctx.ui.input("Contact name", "e.g. Alice")) ?? "");
        if (!name) return;
        const address = (await ctx.ui.input("EVM address (0x…) or .eth name", "0x… / alice.eth"))?.trim();
        if (address === undefined) return;
        if (!isValidAddress(address)) {
          ctx.ui.notify("Invalid address: expected 0x + 40 hex characters, or a .eth name", "error");
          return;
        }
        const chainInput = await ctx.ui.input("Chain ID (CAIP-2)", "eip155:1");
        if (chainInput === undefined) return;
        const chain = chainInput.trim() || "eip155:1";
        if (!/^eip155:\d+$/.test(chain)) {
          ctx.ui.notify("Expected an EVM CAIP-2 chain, such as eip155:1", "error");
          return;
        }
        const aliasesInput = await ctx.ui.input("Aliases (comma-separated, optional)", "");
        if (aliasesInput === undefined) return;
        const notesInput = await ctx.ui.input("Notes (optional)", "");
        if (notesInput === undefined) return;
        const notes = notesInput.trim().slice(0, 300);

        const existing = (await loadContacts()).find(c =>
          c.chain === chain && normalizeAddress(c.address) === normalizeAddress(address)
        );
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
        if (field === "Chain" && !/^eip155:\d+$/.test(edited)) {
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
          else if (field === "Notes") c.notes = edited.slice(0, 300);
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
