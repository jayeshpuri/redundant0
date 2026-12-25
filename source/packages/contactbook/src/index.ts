/**
 * Pi contact book extension.
 * Commands: /contacts (pick or Manage → add/edit)
 * Local JSON persistence, no wallet connectivity or on-chain verification.
 * Every saved contact is trusted equally; there is no per-contact
 * verification tier to manage.
 *
 * Run: pi -e ./contactbook-alerts.ts
 */
import type { ExtensionAPI, KeybindingsManager, Theme, ThemeBg, ThemeColor } from "@earendil-works/pi-coding-agent";
import { type TUI, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { tryContactLock } from "./file-lock.ts";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * The slice of Pi's host context the contact flows and permission cards use.
 *
 * Deliberately narrower than `ExtensionContext`: the wallet CLI pickers and the
 * approval bridge hold their own minimal host objects, and every caller must be
 * able to pass one without a cast.
 */
export interface PermissionHost {
    mode?: string;
    hasUI?: boolean;
    ui: {
        notify(message: string, type?: "info" | "warning" | "error"): void;
        custom(
            render: (
                tui: TUI,
                theme: Theme,
                keybindings: KeybindingsManager,
                done: (value?: unknown) => void,
            ) => object,
            options?: unknown,
        ): Promise<unknown>;
    };
}

/** Contact edits also need the plain prompt widgets; approval cards do not. */
export interface ContactHost extends PermissionHost {
    ui: PermissionHost["ui"] & {
        select(title: string, options: string[]): Promise<string | undefined>;
        input(title: string, placeholder?: string): Promise<string | undefined>;
        confirm(title: string, message: string): Promise<boolean>;
    };
}

const DB_PATH = process.env.CONTACTBOOK_FILE ?? join(homedir(), ".pi", "contactbook", "contacts.json");
const EVM_RE = /^0x[0-9a-fA-F]{40}$/;
const ENS_RE = /^(?:[a-z0-9-]+\.)+eth$/i;
const RAILGUN_RE = /^0zk1[02-9ac-hj-np-z]{100,}$/;

interface Contact {
    id: string;
    name: string;
    address: string;
    chain: string;
    aliases: string[];
    notes: string;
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
    return [
        ...new Set(
            value
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean),
        ),
    ]
        .filter((s) => s.length <= 80 && !/[\r\n\x00-\x1f]/.test(s))
        .slice(0, 20);
}
function sanitizeText(value: string, max = 300): string {
    return value.replace(/[\x00-\x08\x0b-\x1f\x7f\x1b]/g, " ").slice(0, max);
}
function displayContact(c: Contact): string {
    const name = sanitizeText(c.name, 80);
    const address = shortAddress(sanitizeText(c.address, 100));
    return `${name} · ${address}`;
}

// Serialize operations so two command handlers cannot lose one another's writes.
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = queue.then(fn, fn);
    queue = next.then(
        () => undefined,
        () => undefined,
    );
    return next;
}

/**
 * Cross-process lock around every read-modify-write of the contact file.
 * Two processes sharing the file (two Pi sessions, a script) must not
 * interleave load→mutate→save cycles: the last rename would silently drop
 * the other's already-acknowledged addition. Fail closed with a clear error
 * after the wait; a stale lock is recovered only after its holder has exited.
 * A stranded .lock.recovery directory requires stopping all writers before
 * manual removal; it is never stolen while another recoverer may be active.
 */
function lockWaitMs(): number {
    const override = Number(process.env.CONTACTBOOK_LOCK_WAIT_MS);
    return Number.isFinite(override) && override >= 0 ? override : 10_000;
}
async function acquireFileLock(): Promise<() => Promise<void>> {
    const lockPath = `${DB_PATH}.lock`;
    const deadline = Date.now() + lockWaitMs();
    for (;;) {
        const release = tryContactLock(lockPath);
        if (release) {
            return async () => {
                const releaseDeadline = Date.now() + lockWaitMs();
                while (!release()) {
                    if (Date.now() >= releaseDeadline)
                        throw new Error(
                            "contact lock recovery is busy; stop writers before removing the recovery directory",
                        );
                    await new Promise((resolve) => setTimeout(resolve, 50));
                }
            };
        } else {
            if (Date.now() > deadline) {
                throw new Error("the contact book is locked by another process; try again in a moment");
            }
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
    }
}
async function withContactLock<T>(fn: () => Promise<T>): Promise<T> {
    return exclusive(async () => {
        const release = await acquireFileLock();
        try {
            return await fn();
        } finally {
            await release();
        }
    });
}

let loadWarning: string | undefined;
function noteContactWarning(ctx: PermissionHost): void {
    if (!loadWarning) return;
    ctx.ui.notify(loadWarning, "warning");
    loadWarning = undefined;
}

function isContact(value: unknown): value is Contact {
    return (
        !!value &&
        typeof value === "object" &&
        typeof (value as Contact).id === "string" &&
        typeof (value as Contact).name === "string" &&
        typeof (value as Contact).address === "string" &&
        isValidAddress((value as Contact).address) &&
        typeof (value as Contact).chain === "string" &&
        Array.isArray((value as Contact).aliases) &&
        typeof (value as Contact).notes === "string"
    );
}

/** Valid records plus the malformed ones, kept verbatim so a save never destroys them. */
async function loadAll(): Promise<{ contacts: Contact[]; kept: unknown[] }> {
    try {
        const parsed: unknown = JSON.parse(await readFile(DB_PATH, "utf8"));
        if (!Array.isArray(parsed)) throw new Error("Invalid contact database format");
        // Validate essential fields before using a persisted record; anything
        // malformed is reported and preserved untouched on disk, never rewritten
        // away by the next save.
        const contacts: Contact[] = [];
        const kept: unknown[] = [];
        for (const record of parsed) {
            if (isContact(record)) contacts.push(record);
            else kept.push(record);
        }
        if (kept.length > 0) {
            loadWarning =
                `Contact book: ${kept.length} malformed record${kept.length === 1 ? "" : "s"} kept untouched on disk. ` +
                "Fix or remove them from the JSON file.";
        }
        return { contacts, kept };
    } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return { contacts: [], kept: [] };
        throw error;
    }
}
async function loadContacts(): Promise<Contact[]> {
    return (await loadAll()).contacts;
}
async function saveContacts(contacts: Array<Contact | unknown>): Promise<void> {
    await mkdir(dirname(DB_PATH), { recursive: true, mode: 0o700 });
    const temp = `${DB_PATH}.${randomUUID()}.tmp`;
    try {
        await writeFile(temp, JSON.stringify(contacts, null, 2) + "\n", { mode: 0o600, flag: "wx" });
        await rename(temp, DB_PATH);
        await chmod(DB_PATH, 0o600);
    } catch (error) {
        // Avoid leaving temporary files on unexpected write errors.
        await unlink(temp).catch(() => {});
        throw error;
    }
}
const MANAGE_CONTACTS = "⚙ Manage contacts…";

/** Simple native list selection: /contacts does NOT open an overlay. */
async function chooseContact(
    ctx: ContactHost,
    title: string,
    options: { manage?: boolean } = {},
): Promise<Contact | undefined> {
    while (true) {
        const contacts = (await loadContacts()).sort((a, b) => a.name.localeCompare(b.name));
        if (!ctx.hasUI) return undefined;
        noteContactWarning(ctx);
        const labels = contacts.map(
            (c, i) => `${String(i + 1).padStart(2, "0")} | ${displayContact(c)} | ${c.id.slice(0, 8)}`,
        );
        if (options.manage) labels.push(MANAGE_CONTACTS);
        if (labels.length === 0) return undefined;
        const selected = await ctx.ui.select(title, labels);
        if (!selected) return undefined;
        if (options.manage && selected === MANAGE_CONTACTS) {
            const action = await ctx.ui.select("Manage contacts", ["＋ Add new contact", "✎ Edit a contact"]);
            if (action === "＋ Add new contact") await addContactFlow(ctx);
            else if (action === "✎ Edit a contact") await editContactFlow(ctx);
            else return undefined;
            // Reopen the picker so a newly added contact can be selected.
            continue;
        }
        const index = labels.indexOf(selected);
        return index >= 0 && index < contacts.length ? contacts[index] : undefined;
    }
}

/** Run from /contacts → Manage → Add new contact. */
export async function addContactFlow(ctx: ContactHost): Promise<Contact | undefined> {
    if (!ctx.hasUI) return undefined;
    try {
        const name = validateLabel((await ctx.ui.input("Contact name", "e.g. Alice")) ?? "");
        if (!name) return undefined;
        const address = (
            await ctx.ui.input("0x address, 0zk private address, or .eth name", "0x… / 0zk1… / alice.eth")
        )?.trim();
        if (address === undefined) return undefined;
        if (!isValidAddress(address)) {
            ctx.ui.notify("Invalid recipient: expected 0x, 0zk1…, or a .eth name", "error");
            return undefined;
        }
        const chainInput = await ctx.ui.input("Chain ID (CAIP-2, * = any EVM chain)", "eip155:*");
        if (chainInput === undefined) return undefined;
        const chain = chainInput.trim() || "eip155:*";
        if (!/^eip155:(?:\d+|\*)$/.test(chain)) {
            ctx.ui.notify("Expected an EVM CAIP-2 chain, such as eip155:1 or eip155:*", "error");
            return undefined;
        }
        const aliasesInput = await ctx.ui.input("Aliases (comma-separated, optional)", "");
        if (aliasesInput === undefined) return undefined;
        const notesInput = await ctx.ui.input("Notes (optional)", "");
        if (notesInput === undefined) return undefined;
        const notes = sanitizeText(notesInput.trim(), 300);

        const existing = (await loadContacts()).find(
            (c) => c.chain === chain && normalizeAddress(c.address) === normalizeAddress(address),
        );
        noteContactWarning(ctx);
        if (existing) {
            ctx.ui.notify(`Already saved as ${existing.name} on ${chain}`, "warning");
            return undefined;
        }
        // This is a human-readable check, NOT proof of wallet ownership.
        const confirmed = await ctx.ui.confirm(
            "Review new recipient",
            `Name: ${name}\nChain: ${chain}\nFull address/name:\n${address}\n\nSave this entry?`,
        );
        if (!confirmed) return undefined;
        const now = new Date().toISOString();
        const contact: Contact = {
            id: randomUUID(),
            name,
            address,
            chain,
            aliases: parseAliases(aliasesInput),
            notes,
            createdAt: now,
            updatedAt: now,
        };
        await withContactLock(async () => {
            const { contacts: all, kept } = await loadAll();
            if (all.some((c) => c.chain === chain && normalizeAddress(c.address) === normalizeAddress(address))) {
                throw new Error("Address was already added");
            }
            all.push(contact);
            // The malformed records stay on disk, untouched by this save.
            await saveContacts([...all, ...kept]);
        });
        ctx.ui.notify(`Added ${name}`, "info");
        return contact;
    } catch (error) {
        ctx.ui.notify(`Contact add failed: ${String(error)}`, "error");
        return undefined;
    }
}

/** Run from /contacts → Manage → Edit a contact. */
export async function editContactFlow(ctx: ContactHost): Promise<boolean> {
    if (!ctx.hasUI) return false;
    try {
        const selected = await chooseContact(ctx, "Edit which contact?", { manage: false });
        if (!selected) return false;
        const field = await ctx.ui.select("Choose field to edit", ["Name", "Aliases", "Notes", "Address", "Chain"]);
        if (!field) return false;
        const initial =
            field === "Name"
                ? selected.name
                : field === "Aliases"
                  ? selected.aliases.join(", ")
                  : field === "Notes"
                    ? selected.notes
                    : field === "Address"
                      ? selected.address
                      : selected.chain;
        const value = await ctx.ui.input(`New ${field.toLowerCase()} (current: ${initial})`, initial);
        if (value === undefined) return false;
        const edited = value.trim();
        if (field === "Name" && !validateLabel(edited)) {
            ctx.ui.notify("Invalid contact name", "error");
            return false;
        }
        if (field === "Address" && !isValidAddress(edited)) {
            ctx.ui.notify("Invalid address or ENS name", "error");
            return false;
        }
        if (field === "Chain" && !/^eip155:(?:\d+|\*)$/.test(edited)) {
            ctx.ui.notify("Invalid CAIP-2 chain", "error");
            return false;
        }
        if ((field === "Address" || field === "Chain") && edited !== initial) {
            const ok = await ctx.ui.confirm(
                "Sensitive change",
                `Changing ${field.toLowerCase()}:\nOld: ${initial}\nNew: ${edited}\nContinue?`,
            );
            if (!ok) return false;
        }
        await withContactLock(async () => {
            const { contacts, kept } = await loadAll();
            const c = contacts.find((x) => x.id === selected.id);
            if (!c) throw new Error("Contact no longer exists");
            if (c.updatedAt !== selected.updatedAt) throw new Error("Contact changed; reopen editor");
            if (field === "Name") c.name = edited;
            else if (field === "Aliases") c.aliases = parseAliases(edited);
            else if (field === "Notes") c.notes = sanitizeText(edited, 300);
            else if (field === "Address") c.address = edited;
            else if (field === "Chain") c.chain = edited;
            if (
                contacts.some(
                    (x) =>
                        x.id !== c.id &&
                        x.chain === c.chain &&
                        normalizeAddress(x.address) === normalizeAddress(c.address),
                )
            ) {
                throw new Error("Another contact already has that address on this chain");
            }
            c.updatedAt = new Date().toISOString();
            // The malformed records stay on disk, untouched by this save.
            await saveContacts([...contacts, ...kept]);
        });
        ctx.ui.notify("Contact updated", "info");
        return true;
    } catch (error) {
        ctx.ui.notify(`Contact edit failed: ${String(error)}`, "error");
        return false;
    }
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
        } catch {
            /* fall through */
        }
    }
    terminalBell();
}

export interface PermissionRequest {
    title: string;
    description: string;
    payment?: {
        amount: string;
        recipient: string;
        address: string;
        checkAddress: boolean;
    };
    approvalReasons?: string[];
    /** Context and risk information for the user's decision. */
    details?: string;
}

/**
 * Show an audible, modal permission request in Pi's TUI.
 * Fail closed on Esc, errors, or non-TUI sessions.
 * IMPORTANT: caller must actually enforce the returned decision.
 */
export async function requestPermission(
    ctx: PermissionHost,
    request: PermissionRequest,
    signal?: AbortSignal,
): Promise<boolean> {
    if (ctx.mode !== "tui" || !ctx.hasUI || signal?.aborted) return false;

    const printable = (value: string, max = 1000) => value.replace(/[\x00-\x08\x0b-\x1f\x7f\x1b]/g, " ").slice(0, max);
    ping();

    let abort: (() => void) | undefined;
    try {
        const answer = await ctx.ui.custom(
            (tui, _theme, keybindings, done) => {
                abort = () => done(false);
                signal?.addEventListener("abort", abort, { once: true });
                if (signal?.aborted) queueMicrotask(abort);
                // Always start with Deny selected.
                let allowSelected = false;
                let page = 0;
                let pageCount = 1;
                let canDisplay = false;
                // Follow the active Pi theme (the slot reserves _theme for that purpose).
                const fg = (token: ThemeColor, text: string) =>
                    typeof _theme?.fg === "function" ? _theme.fg(token, text) : text;
                const bg = (token: ThemeBg, text: string) =>
                    typeof _theme?.bg === "function" ? _theme.bg(token, text) : text;
                const bold = (text: string) => (typeof _theme?.bold === "function" ? _theme.bold(text) : text);
                return {
                    render(width: number): string[] {
                        const height = (tui.terminal?.rows ?? Infinity) - 4;
                        canDisplay = width >= 30 && height >= 10;
                        if (!canDisplay)
                            return wrapTextWithAnsi(
                                "Resize the terminal to review, or press Esc to deny.",
                                Math.max(1, width),
                            );
                        const cardW = Math.min(width, 120);
                        const innerW = cardW - 2;
                        const leftMargin = Math.max(0, Math.floor((width - cardW) / 2));
                        const border = (text: string) => fg("borderAccent", text);

                        function row(content = ""): string {
                            const v = visibleWidth(content);
                            const pad = Math.max(0, innerW - v);
                            return truncateToWidth(
                                " ".repeat(leftMargin) + border("│") + content + " ".repeat(pad) + border("│"),
                                width,
                            );
                        }

                        function center(text: string): string {
                            const v = visibleWidth(text);
                            const left = Math.max(0, Math.floor((innerW - v) / 2));
                            const right = Math.max(0, innerW - v - left);
                            return truncateToWidth(
                                " ".repeat(leftMargin) +
                                    border("│") +
                                    " ".repeat(left) +
                                    text +
                                    " ".repeat(right) +
                                    border("│"),
                                width,
                            );
                        }

                        function right(text: string): string {
                            const pad = Math.max(0, innerW - visibleWidth(text) - 2);
                            return row(" ".repeat(pad) + text + "  ");
                        }

                        const rawLines = request.details
                            ? printable(request.details, 32_768)
                                  .split("\n")
                                  .map((s) => s.trim())
                                  .filter(Boolean)
                            : [];
                        let ref = "";
                        const tableRows: Array<{ key: string; val: string }> = [];

                        for (const line of rawLines) {
                            const colon = line.indexOf(":");
                            if (colon <= 0 || colon >= 25) {
                                if (line !== "The model cannot approve this. Deny on Esc or close.") {
                                    tableRows.push({ key: "Details", val: line });
                                }
                                continue;
                            }
                            const rawKey = line.slice(0, colon).trim();
                            let val = line.slice(colon + 1).trim();

                            if (/^(Approval code|Payload hash|Digest)$/i.test(rawKey)) {
                                ref = val.length > 16 ? `${val.slice(0, 6)}…${val.slice(-4)}` : val;
                                continue;
                            }

                            if (/^Gas, at most$/i.test(rawKey)) {
                                tableRows.push({ key: "Max Fee (Gas)", val });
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

                        const payment = request.payment;
                        if (!payment) {
                            if (request.title) tableRows.unshift({ key: "Action", val: printable(request.title, 100) });
                            if (request.description)
                                tableRows.splice(1, 0, { key: "Summary", val: printable(request.description, 200) });
                        }
                        // Warnings first: they are what the user most needs to see, and the
                        // first rows are the ones visible without paging.
                        const warningRows = tableRows.filter((r) => /^Warnings?$/i.test(r.key));
                        if (warningRows.length) {
                            const rest = tableRows.filter((r) => !/^Warnings?$/i.test(r.key));
                            tableRows.splice(
                                0,
                                tableRows.length,
                                ...warningRows.map((r) => ({ key: "⚠ Warning", val: r.val })),
                                ...rest,
                            );
                        }

                        const lines: string[] = [];
                        const title = payment ? "Approve payment" : "Permission required";
                        const titleText = ` ${bold(title)} `;
                        const fill = Math.max(0, innerW - visibleWidth(titleText));
                        lines.push(
                            " ".repeat(leftMargin) + border("╭") + titleText + border("─".repeat(fill)) + border("╮"),
                        );
                        lines.push(row(""));

                        const fullWidth = (text: string, color: ThemeColor) => {
                            for (const chunk of wrapTextWithAnsi(printable(text), innerW - 4)) {
                                lines.push(row("  " + fg(color, chunk)));
                            }
                        };
                        if (payment) {
                            fullWidth(`${payment.amount} → ${payment.recipient}`, "text");
                            fullWidth("Destination address", "muted");
                            fullWidth(payment.address, "text");
                            if (payment.checkAddress) {
                                fullWidth("Check the destination address before accepting.", "muted");
                            }
                            lines.push(row(""));
                        }
                        if (request.approvalReasons?.length) {
                            fullWidth("Why approval is needed", "muted");
                            for (const reason of request.approvalReasons) fullWidth(reason, "text");
                            lines.push(row(""));
                        }

                        const visibleRows = tableRows;
                        if (visibleRows.length > 0) {
                            const fit = (text: string, width: number) =>
                                text + " ".repeat(Math.max(0, width - visibleWidth(text)));
                            if (visibleRows.length > 1 && innerW >= 76) {
                                // Two columns so a wide dialog is not half empty.
                                const colW = Math.floor((innerW - 6) / 2);
                                const keyW = Math.min(16, Math.max(8, ...visibleRows.map((r) => visibleWidth(r.key))));
                                for (let index = 0; index < visibleRows.length; index += 2) {
                                    const cells = [visibleRows[index], visibleRows[index + 1]]
                                        .filter((row): row is { key: string; val: string } => row !== undefined)
                                        .map((row) => {
                                            const chunks = wrapTextWithAnsi(row.val, Math.max(8, colW - keyW - 2));
                                            return chunks.map(
                                                (chunk, chunkIndex) =>
                                                    `${chunkIndex === 0 ? fg("muted", row.key.padEnd(keyW)) : " ".repeat(keyW)}  ${fg("text", chunk)}`,
                                            );
                                        });
                                    const height = Math.max(...cells.map((cell) => cell.length));
                                    for (let lineIndex = 0; lineIndex < height; lineIndex += 1) {
                                        const left = cells[0]?.[lineIndex] ?? "";
                                        const right = cells[1]?.[lineIndex] ?? "";
                                        lines.push(row(`  ${fit(left, colW)}  ${right}`));
                                    }
                                }
                            } else {
                                const keyW = Math.min(16, Math.max(8, ...visibleRows.map((r) => visibleWidth(r.key))));
                                for (const r of visibleRows) {
                                    const chunks = wrapTextWithAnsi(r.val, Math.max(8, innerW - keyW - 6));
                                    chunks.forEach((chunk, chunkIndex) => {
                                        const key =
                                            chunkIndex === 0 ? fg("muted", r.key.padEnd(keyW)) : " ".repeat(keyW);
                                        lines.push(row(`  ${key}    ${fg("text", chunk)}`));
                                    });
                                }
                            }
                            lines.push(row(""));
                        }

                        if (lines.length + 6 + Number(Boolean(ref)) > height) {
                            // Keep the decision controls visible while the user pages through the details.
                            const pageSize = height - 8 - Number(Boolean(ref));
                            const body = lines.splice(1);
                            pageCount = Math.ceil(body.length / pageSize);
                            page = Math.min(page, pageCount - 1);
                            lines.push(...body.slice(page * pageSize, (page + 1) * pageSize));
                            lines.push(center(fg("muted", `PgUp/PgDn · ${page + 1}/${pageCount}`)));
                        } else {
                            page = 0;
                            pageCount = 1;
                        }
                        const pill = (label: string, selected: boolean, color: "error" | "success") =>
                            selected ? bg("selectedBg", bold(` ▸ ${label} `)) : fg(color, `   ${label}   `);
                        const buttonGap = innerW < 36 ? "   " : "       ";
                        lines.push(
                            center(
                                `${pill("Deny", !allowSelected, "error")}${buttonGap}${pill("Accept", allowSelected, "success")}`,
                            ),
                        );
                        lines.push(center(fg("dim", innerW < 36 ? "←/→ · Enter" : "←/→ choose · Enter confirm")));
                        // Said on the card itself, so the user knows the agent cannot answer it.
                        lines.push(
                            center(fg("dim", innerW < 44 ? "Only you can approve" : "The model cannot approve this")),
                        );
                        if (ref) lines.push(center(fg("dim", `Ref ${ref}`)));
                        lines.push(row(""));
                        lines.push(right(fg("dim", "Esc to close")));
                        lines.push(" ".repeat(leftMargin) + border("╰" + "─".repeat(innerW) + "╯"));

                        return lines;
                    },
                    handleInput(data: string): void {
                        if (signal?.aborted) return;
                        if (data === "\x1b" || keybindings.matches(data, "tui.select.cancel")) {
                            done(false);
                        } else if (data === "\r" || keybindings.matches(data, "tui.select.confirm")) {
                            done(canDisplay && allowSelected);
                        } else if (
                            keybindings.matches(data, "tui.select.pageUp") ||
                            keybindings.matches(data, "tui.select.pageDown")
                        ) {
                            const change = keybindings.matches(data, "tui.select.pageUp") ? -1 : 1;
                            page = Math.max(0, Math.min(pageCount - 1, page + change));
                            tui.requestRender();
                        } else if (
                            data === "\t" ||
                            data === "\x1b[D" ||
                            data === "\x1b[C" ||
                            keybindings.matches(data, "tui.select.up") ||
                            keybindings.matches(data, "tui.select.down")
                        ) {
                            allowSelected = !allowSelected;
                            tui.requestRender();
                        }
                    },
                    invalidate(): void {},
                };
            },
            {
                overlay: true,
                overlayOptions: { anchor: "center", width: "92%", minWidth: 60, margin: 2 },
            },
        );
        return answer === true && !signal?.aborted;
    } catch (error) {
        ctx.ui.notify(`Permission prompt failed: ${String(error)}`, "error");
        return false;
    } finally {
        if (abort) signal?.removeEventListener("abort", abort);
    }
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

    pi.registerCommand("contacts", {
        description: "Pick a saved recipient and insert its opaque reference into the editor",
        handler: async (_args, ctx) => {
            if (!ctx.hasUI) return;
            try {
                const c = await chooseContact(ctx, "Choose a recipient (↑/↓, Enter, Esc)", {
                    manage: true,
                });
                if (!c) return;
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
}
