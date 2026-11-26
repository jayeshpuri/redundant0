/**
 * One help guide for every level: make targets, the `pi-wallet` terminal CLI,
 * Pi slash commands, and what to ask the agent. Rendered by `pi-wallet help`
 * and by the `/help` Pi command, so the two never drift apart.
 *
 * Plain data and string rendering only: no wallet state, no secrets.
 */

export type TopicId = "start" | "wallet" | "money" | "pi" | "ask" | "advanced";

interface Topic {
  id: TopicId;
  title: string;
  intro: string;
  rows: Array<[command: string, what: string]>;
}

export interface CommandHelp {
  usage: string;
  summary: string;
  details?: string[];
  examples?: string[];
}

const CLI = "pi-wallet";

export const TOPICS: Topic[] = [
  {
    id: "start",
    title: "1. Start and stop (terminal, repo root)",
    intro: "Run these first. `make demo` creates your wallet on the first run and opens Pi.",
    rows: [
      ["make setup", "Install dependencies (also run automatically by make demo)"],
      ["make demo", "Local Anvil chain + your own new wallet (funded with test tokens) + Pi"],
      ["make demo WALLET_PHRASE=<file>", "First run: use your own recovery phrase (0600 file) for the demo wallet"],
      ["make demo WALLET=anvil", "Same, but with Anvil test key #0 and shielded tools off"],
      ["make demo-private", "Real Railgun signer over Tor (fails closed without Tor)"],
      ["make demo-stop", "Stop the demo chain"],
      ["make demo-reset", "Stop and archive .demo; the next make demo starts a fresh wallet"],
      ["make help", "Make targets plus this guide"],
      ["source .demo/env.sh", `Point ${CLI} at the demo wallet before using the commands below`],
      ["npm test", "Run the full test suite"],
    ],
  },
  {
    id: "wallet",
    title: `2. Create or import a wallet (terminal: ${CLI} <command>)`,
    intro:
      "Secrets are typed or pasted here with hidden input, never into the Pi chat. " +
      "A recovery phrase sets up both your public 0x account and your shielded 0zk wallet.",
    rows: [
      ["init", "Create a new wallet: shielded signer + public account, one recovery phrase"],
      ["import", "Import an existing recovery phrase (paste it, or --file)"],
      ["import-key", "Import a public account from a private key (paste it, or --file)"],
      ["accounts", "List public accounts (* = the one that signs)"],
      ["accounts create [--label L]", "Add another account from your recovery phrase"],
      ["accounts select <0x...>", "Choose which public account signs"],
      ["status | whoami", "Shielded wallet state / your public and 0zk addresses"],
      ["export mnemonic", "Show the shielded recovery phrase again (terminal only)"],
      ["restore-guide", "How to restore this wallet elsewhere"],
    ],
  },
  {
    id: "money",
    title: `3. Move money from the terminal (${CLI} <command>)`,
    intro: "Every payment opens an approval prompt in this terminal. The same actions are available in Pi (topic: ask).",
    rows: [
      ["balance", "Public and shielded balances"],
      ["shield --token USDC --amount 100", "Public 0x -> your private 0zk balance"],
      ["send --to <0x|0zk|ens> --token USDC --amount 10", "Private send (0zk) or public send"],
      ["unshield --to <0x|ens> --token USDC --amount 5", "Private balance -> a public address"],
      ["swap --from USDC --to WETH --amount 20", "Private swap inside Railgun"],
      ["wrap --amount 0.1", "ETH -> WETH"],
      ["drafts [list|show|approve|decline] [id]", "Pending and past drafts"],
      ["policy [show|set ...|kill on|off]", "Shielded spending limits and the kill switch"],
      ["audit [tail] [--limit N]", "What the wallet signed and why"],
    ],
  },
  {
    id: "pi",
    title: "4. Pi slash commands (type these in Pi; the model cannot run them)",
    intro: "Commands for things only you should do: contacts, policy, sandbox grants.",
    rows: [
      ["/help [topic|command]", "This guide (alias: /wallet-help)"],
      ["/contactbook", "Pick a saved recipient"],
      ["/contact-add", "Save a 0x, 0zk or ENS recipient"],
      ["/contact-edit", "Edit a saved contact"],
      ["/contact-verify", "Check a contact's full address and mark it confirmed"],
      ["/policy [show|sign]", "Show or re-sign the public wallet policy"],
      ["/sandbox", "Sandbox status"],
      ["/sandbox-allow", "Allow a domain, read path or write path"],
      ["/sandbox-enable | /sandbox-disable", "Turn the sandbox on or off for this session"],
      ["/optimus | /optimus-reset | /optimus-connect", "Agent guard status, reset, API key"],
      ["/permission-test | /notify-test", "Preview the approval popup / a desktop alert"],
      ["/model /new /resume /compact /reload /quit", "Pi's own commands (/hotkeys lists shortcuts)"],
    ],
  },
  {
    id: "ask",
    title: "5. Ask the agent in Pi (plain English)",
    intro:
      "The agent prepares the transaction; you approve or decline in the popup and it reports the result " +
      "in the same reply.",
    rows: [
      ["send 20 USDC to Alice", "Public payment to a saved contact"],
      ["shield 100 USDC", "Move public funds into your private balance"],
      ["privately send 10 USDC to Bob", "Private (0zk) transfer"],
      ["unshield 5 USDC to 0x...", "Private balance -> public address"],
      ["privately swap 0.01 WETH to USDC", "Private swap"],
      ["what is my balance / my private balance", "Read balances"],
      ["create a new account called trading", "New public account (asks for approval)"],
      ["switch to account 0x...", "Change the signing account (asks for approval)"],
      ["show my wallet status", "Network, address, policy"],
    ],
  },
  {
    id: "advanced",
    title: `6. Advanced (${CLI} <command>)`,
    intro: "Diagnostics and power-user tools.",
    rows: [
      ["tor status", "Is the Tor transport up?"],
      ["poi", "Broadcast mode, Proof of Innocence mode, balances waiting on POI"],
      ["rescan", "Full shielded merkletree rescan (slow)"],
      ["artifacts fetch [--variants 1x2,2x2]", "Pre-download proving artifacts"],
      ["inspect [<id>|--last]", "Details of one draft"],
      ["agent [list | <tool> key=value ...]", "Call any agent-wallet tool from the terminal"],
      ["mcp", "Start the wallet MCP server"],
      ["shell", "Interactive shell; keys stay unlocked until `exit`"],
    ],
  },
];

const PHRASE_FILE_NOTE = "--file must be readable only by you (chmod 600).";

export const COMMANDS: Record<string, CommandHelp> = {
  init: {
    usage: `${CLI} init [--shielded-only]`,
    summary: "Create a new wallet and show its recovery phrase once.",
    details: [
      "Creates the shielded signer (asks for a signer passphrase, 10+ characters).",
      "Puts the same recovery phrase into the public account keystore, so your public 0x is the same on both sides.",
      "If the public keystore has no password file yet, asks for a wallet password (8+ characters) and saves it 0600.",
      "--shielded-only skips the public account.",
    ],
    examples: [`${CLI} init`],
  },
  import: {
    usage: `${CLI} import [--file <phrase-file>] [--public | --shielded] [--replace] [--label NAME]`,
    summary: "Import an existing recovery phrase (12-24 words).",
    details: [
      "Without --file it asks you to paste the phrase; input is hidden.",
      "Default: sets up both the public account and the shielded wallet. --public or --shielded does one side.",
      "--replace swaps an existing public keystore (the old file is kept as a backup).",
      "The shielded side refuses if a shielded wallet already exists in that directory (use --dir for a new one).",
      PHRASE_FILE_NOTE,
    ],
    examples: [`${CLI} import`, `${CLI} import --public --replace`, `${CLI} import --file ~/phrase.txt`],
  },
  "import-key": {
    usage: `${CLI} import-key [--file <key-file>] [--label NAME]`,
    summary: "Import a public account from a private key and make it the signing account.",
    details: [
      "Without --file it asks you to paste the key (64 hex characters, 0x optional); input is hidden.",
      "The key is stored encrypted under your wallet password, never in plain text.",
      "A private key only gives a public account. Shielded (0zk) wallets need a recovery phrase.",
      PHRASE_FILE_NOTE,
    ],
    examples: [`${CLI} import-key --label hardware-backup`],
  },
  accounts: {
    usage: `${CLI} accounts [list | create [--label L] | select <0x...> | import-phrase | import-key]`,
    summary: "Manage public 0x accounts.",
    details: [
      "list (default): all accounts; * marks the signing account.",
      "create: derive the next account from your recovery phrase.",
      "select: choose the signing account. Restart Pi so the wallet server picks it up.",
      `import-phrase / import-key: same as \`${CLI} import --public\` / \`${CLI} import-key\`.`,
    ],
    examples: [`${CLI} accounts`, `${CLI} accounts create --label trading`, `${CLI} accounts select 0xabc...`],
  },
  status: { usage: `${CLI} status`, summary: "Shielded wallet state: directory, chain, locked or not, transport." },
  whoami: { usage: `${CLI} whoami`, summary: "Your public 0x and private 0zk addresses." },
  balance: { usage: `${CLI} balance`, summary: "Public and shielded balances per token." },
  wrap: { usage: `${CLI} wrap --amount N`, summary: "Wrap native ETH into WETH." },
  shield: {
    usage: `${CLI} shield --token SYM --amount N [--to self|0zk...]`,
    summary: "Move public funds into the shielded pool (default: your own 0zk).",
    examples: [`${CLI} shield --token USDC --amount 100`],
  },
  send: {
    usage: `${CLI} send --to <0x|0zk|ens> --token SYM --amount N`,
    summary: "Send funds: private if the recipient is a 0zk address.",
    examples: [`${CLI} send --to 0zk1... --token USDC --amount 10`],
  },
  unshield: {
    usage: `${CLI} unshield --to <0x|ens> --token SYM --amount N`,
    summary: "Move shielded funds to a public address (amount and recipient become public).",
  },
  swap: {
    usage: `${CLI} swap --from SYM --to SYM --amount N [--slippage PCT]`,
    summary: "Swap inside Railgun without leaving the shielded pool.",
  },
  drafts: { usage: `${CLI} drafts [list | show <id> | approve <id> | decline <id>]`, summary: "Pending and past drafts." },
  policy: {
    usage: `${CLI} policy [show | set --token SYM [--per-tx N] [--daily N] [--auto N] | kill on|off]`,
    summary: "Shielded spending limits; `kill on` blocks every send.",
  },
  audit: { usage: `${CLI} audit [tail] [--limit N]`, summary: "The signer's audit log." },
  inspect: { usage: `${CLI} inspect [<id> | --last]`, summary: "Full details of one draft." },
  tor: { usage: `${CLI} tor status`, summary: "Check the Tor transport." },
  poi: { usage: `${CLI} poi`, summary: "Broadcast mode, POI mode, and balances waiting on Proof of Innocence." },
  rescan: { usage: `${CLI} rescan`, summary: "Full shielded merkletree rescan (slow)." },
  artifacts: { usage: `${CLI} artifacts fetch [--variants 1x2,2x2]`, summary: "Pre-download ZK proving artifacts." },
  "restore-guide": { usage: `${CLI} restore-guide`, summary: "How to restore this wallet in another Railgun wallet." },
  export: { usage: `${CLI} export mnemonic`, summary: "Show the shielded recovery phrase (interactive terminal only)." },
  mcp: { usage: `${CLI} mcp`, summary: "Start the wallet MCP server on stdio." },
  agent: {
    usage: `${CLI} agent [list | <tool> key=value ...]`,
    summary: "Call agent-wallet tools from the terminal; approvals prompt here.",
    examples: [`${CLI} agent list`, `${CLI} agent wallet_status`],
  },
  shell: { usage: `${CLI} shell`, summary: "Interactive shell that keeps the wallet unlocked until `exit`." },
  help: {
    usage: `${CLI} help [topic | command | all]`,
    summary: "This guide.",
    details: [`Topics: ${TOPICS.map((topic) => topic.id).join(", ")}.`, `Any command also accepts --help.`],
  },
};

const TOPIC_IDS = new Set<string>(TOPICS.map((topic) => topic.id));

function table(rows: Array<[string, string]>): string[] {
  const width = Math.min(48, Math.max(...rows.map(([command]) => command.length)));
  return rows.map(([command, what]) =>
    command.length > width ? `  ${command}\n  ${" ".repeat(width)}  ${what}` : `  ${command.padEnd(width)}  ${what}`,
  );
}

export function renderTopic(id: TopicId): string {
  const topic = TOPICS.find((entry) => entry.id === id)!;
  return [topic.title, topic.intro, ...table(topic.rows)].join("\n");
}

export function renderCommand(name: string): string | undefined {
  const help = COMMANDS[name];
  if (!help) return undefined;
  return [
    `Usage: ${help.usage}`,
    "",
    help.summary,
    ...(help.details?.length ? ["", ...help.details.map((line) => `  - ${line}`)] : []),
    ...(help.examples?.length ? ["", "Examples:", ...help.examples.map((line) => `  ${line}`)] : []),
  ].join("\n");
}

export function renderOverview(): string {
  return [
    "Wallet help: what to run, and where",
    "",
    `Terminal CLI: npm run wallet -- <command>   (or: npx ${CLI} <command>)`,
    `More detail:  ${CLI} help <topic>   ${CLI} help <command>   ${CLI} help all`,
    `In Pi:        /help [topic]`,
    "",
    ...TOPICS.map((topic) => `  ${topic.id.padEnd(9)} ${topic.title.replace(/^\d+\.\s*/, "")}`),
    "",
    "Quick start:",
    "  make demo                      start everything (creates your wallet the first time)",
    "  then in Pi: shield 100 USDC    and approve the popup",
    `  have a wallet already? ${CLI} import   (recovery phrase) or ${CLI} import-key   (private key)`,
  ].join("\n");
}

export function renderAll(): string {
  return [renderOverview(), ...TOPICS.map((topic) => renderTopic(topic.id))].join("\n\n");
}

/** `help`, `help <topic>`, `help <command>`, `help all`; unknown input lists the options. */
export function renderHelp(arg?: string): { text: string; known: boolean } {
  const key = (arg ?? "").trim().toLowerCase().replace(/^\//, "");
  if (!key) return { text: renderOverview(), known: true };
  if (key === "all") return { text: renderAll(), known: true };
  if (TOPIC_IDS.has(key)) return { text: renderTopic(key as TopicId), known: true };
  const command = renderCommand(key);
  if (command) return { text: command, known: true };
  return {
    text: [
      `No help for "${arg}".`,
      `Topics: ${[...TOPIC_IDS].join(", ")}, all`,
      `Commands: ${Object.keys(COMMANDS).join(", ")}`,
    ].join("\n"),
    known: false,
  };
}
