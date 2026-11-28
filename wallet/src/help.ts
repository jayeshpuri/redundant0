/**
 * One help guide for every level: make targets, the `pi-wallet` terminal CLI,
 * Pi slash commands, and what to ask the agent. Rendered by `pi-wallet help`
 * and by Wallet help in the `/wallets` menu.
 *
 * Plain data and string rendering only: no wallet state, no secrets.
 */

export type TopicId = "start" | "wallet" | "money" | "pi" | "ask" | "advanced" | "settings";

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

const SHELL_COMMAND_NAMES =
  "status whoami balance shield send unshield drafts policy audit inspect export restore-guide help exit";

export const TOPICS: Topic[] = [
  {
    id: "start",
    title: "1. Start and stop (terminal, repo root)",
    intro:
      "Run these first. Everything runs on live Sepolia with real Railgun ZK proofs and Tor. " +
      "`make demo` creates your wallet on the first run (fund it from a Sepolia faucet) and opens Pi.",
    rows: [
      ["nvm use", "Switch this terminal to Node 22 (.nvmrc); `nvm alias default 22` makes it permanent"],
      ["npm link", `Once: put \`${CLI}\` on your PATH (otherwise: npx ${CLI} ... or npm run wallet -- ...)`],
      ["make setup", "Install dependencies (also run automatically by make demo)"],
      ["make demo", "Live Sepolia through Tor: your wallet + real Railgun ZK + x402 paid APIs + Pi. Asks first: create, import or switch your wallet"],
      ["make demo RPC=<url>", "Use your own Sepolia RPC (saved to networks.json; /networks in Pi edits it too)"],
      ["make demo WALLET_PHRASE=<file>", "First run: build the demo vault from your own recovery phrase (0600 file) instead of a new one"],
      ["make demo NO_LOCKOUT=1", "Testing: a wallet this run creates is test-funds-only and wrong passwords are not rate-limited"],
      ["make demo-stop", "Stop the x402 paid-API sellers"],
      ["source ~/.pi/wallet/env.sh", `Give ${CLI} the demo's settings (RPC, Tor, signer); the wallet itself is always ~/.pi/wallet`],
      ["bash wallet/scripts/tor.sh status", "The Tor client (TOR_BRIDGES_FILE for blocked networks)"],
      ["npm test", "Run the full offline test suite"],
      ["npm run test:sepolia", "Live Sepolia checks (SEPOLIA_TEST_KEY_FILE=<funded key> adds spending steps)"],
    ],
  },

  {
    id: "wallet",
    title: `2. Create, restore, and switch wallets (terminal: ${CLI} <command>)`,
    intro:
      "Every key lives in one encrypted vault (<WALLET_DIR>/vault.json). The wallet PASSWORD unlocks it on this " +
      "device and is asked for every time something is signed; the RECOVERY PHRASE restores the wallet anywhere " +
      "and is never asked for to approve a payment. Secrets are typed with hidden input only: never as arguments, " +
      "files, or Pi chat.",
    rows: [
      ["init [--label NAME]", "Create a new vault: choose a password, back up the recovery phrase shown once; also sets up the shielded 0zk wallet"],
      ["init --public-only", "Create only the public 0x vault (add the shielded side later: restore --shielded)"],
      ["restore", "Restore from your recovery phrase into a new vault with a new password: public 0x + shielded 0zk"],
      ["restore --public-only | --shielded", "Restore only the public vault / only the shielded wallet"],
      ["restore --replace", "Replace an existing vault (the old one is kept as vault.json.replaced-<time>)"],
      ["import-key [--label NAME]", "Add a public 0x account from a private key (hidden input); it becomes the signer"],
      ["password", "Change the wallet password (re-encrypts the whole vault; addresses unchanged)"],
      ["export-phrase", "Show the recovery phrase for an offline backup (terminal only; type 'show' + password)"],
      ["accounts | accounts list", "List public accounts (* = the one that signs); no password needed"],
      ["accounts create [--label L]", "Add the next account from your recovery phrase (asks for the password)"],
      ["accounts select <0x...>", "Switch the signing account (no password needed)"],
      ["accounts remove <0x...>", "Stop offering an account; an imported key is deleted (password, irreversible)"],
      ["accounts rebuild", "Rebuild the public account list (wallets.json) from the vault (asks for the password)"],
      ["import", "Replaced: use restore (recovery phrase) or import-key (private key)"],
      ["networks | networks list", "List configured networks (* active, ⚠ mainnet)"],
      ["networks use <chainId>", "Switch the active network (mainnet asks to confirm)"],
      ["whoami", "Your public 0x and private 0zk addresses"],
      ["status", "Shielded wallet state: directory, chain, locked or not, transport"],
      ["export mnemonic", "Show the shielded wallet's recovery phrase (terminal only, asks for the password)"],
      ["restore-guide", "How to restore this wallet in another Railgun wallet"],
    ],
  },
  {
    id: "money",
    title: `3. Move money from the terminal (${CLI} <command>)`,
    intro:
      "Every payment opens an approval prompt in this terminal, then asks for the wallet password (hidden) and signs " +
      "exactly what you approved. The same actions are available in Pi (topic: ask).",
    rows: [
      ["balance [--token SYM]", "Public, shielded, spendable and clearing balances"],
      ["shield --token USDC --amount 100", "Public 0x -> your private 0zk balance"],
      ["shield --token USDC --amount 100 --to 0zk...", "Shield straight into someone else's 0zk"],
      ["send --to <0x|0zk|ens> --token USDC --amount 10", "Private send to a 0zk; public send to a 0x/ENS"],
      ["unshield --to <0x|ens> --token USDC --amount 5", "Private balance -> a public address"],
      ["swap --from USDC --to WETH --amount 20 [--slippage 0.5]", "Private swap inside Railgun (slippage in %)"],
      ["wrap --amount 0.1", "ETH -> WETH"],
      ["drafts | drafts list [--limit N]", "Recent drafts (pending and past)"],
      ["drafts show <id>", "One draft"],
      ["drafts approve <id> | drafts decline <id>", "Approve or decline a pending draft (e.g. one made with --json)"],
      ["policy | policy show", "Shielded spending limits"],
      ["policy set --token SYM [--per-tx N] [--daily N] [--auto N]", "Change limits (every send still shows an approval and asks for the password)"],
      ["policy kill on | policy kill off", "Kill switch: block every send / allow again"],
      ["audit [--limit N]", "What the wallet signed and why"],
      ["inspect [<id> | --last]", "Full details of one draft, incl. transport and broadcast mode"],
    ],
  },
  {
    id: "pi",
    title: "4. Pi slash commands (type these in Pi; the model cannot run them)",
    intro: "Commands for things only you should do: contacts, policy, sandbox grants.",
    rows: [
      ["/networks", "Switch network or add a known one (approval per switch; ⚠ mainnets)"],
      ["/wallets", "Create/restore the vault, manage accounts, change the password, view balances, Wallet help"],
      ["/contacts", "Pick a recipient, or Manage contacts to add/edit one"],
      ["/policy [show|sign]", "Show or re-sign the public wallet policy (~/.pi/wallet/policy.json)"],
      ["/sandbox", "Sandbox status"],
      ["/sandbox-allow <domain|read|write> <value>", "Allow a domain, read path or write path"],
      ["/sandbox-enable | /sandbox-disable", "Turn the sandbox on or off for this session"],
      ["/optimus", "Agent guard status, reset, OpenRouter API key"],
      ["/permission-test | /notify-test", "Preview the approval popup / a desktop alert"],
      ["/model /new /resume /compact /reload /quit", "Pi's own commands (/hotkeys lists shortcuts)"],
    ],
  },
  {
    id: "ask",
    title: "5. Ask the agent in Pi (plain English)",
    intro:
      "The agent prepares the transaction; you approve or decline in the popup, type the wallet password in the " +
      "masked prompt that follows (the model never sees it), and it reports the result in the same reply.",
    rows: [
      ["send 20 USDC to Alice", "Public payment to a saved contact"],
      ["unlock my private wallet", "privacy_unlock: approve, then type the wallet password; the shielded signer stays open until idle"],
      ["shield 100 USDC", "Move public funds into your private balance"],
      ["privately send 10 USDC to Bob", "Private (0zk) transfer"],
      ["unshield 5 USDC to 0x...", "Private balance -> public address"],
      ["privately swap 0.01 WETH to USDC", "Private swap"],
      ["swap 10 USDC to WETH", "Public swap (shows a quote first)"],
      ["what is my balance / my private balance", "Read balances"],
      ["show my recent transactions", "Transaction history"],
      ["what is the price of ETH", "Token price"],
      ["create a new account called trading", "New public account (asks for approval)"],
      ["list my accounts / switch to account 0x...", "List or change the signing account (asks for approval)"],
      ["switch network to base sepolia", "Change network (lists the supported ones; /networks and /wallets are the manual pickers)"],
      ["list my contacts", "Saved recipients"],
      ["show my wallet status / run wallet doctor", "Network, address, policy / diagnose problems"],
    ],
  },
  {
    id: "advanced",
    title: `6. Advanced (${CLI} <command>)`,
    intro: "Diagnostics and power-user tools. Global flags work with every command.",
    rows: [
      ["--dir <path>", "Use this shielded signer directory instead of the default"],
      ["--chain <id>", "Use this chain id"],
      ["--json", "Machine-readable output (payments return a pending draft instead of prompting)"],
      ["--debug", "Print stack traces on errors"],
      ["<command> --help | -h", "Usage for one command"],
      ["tor status", "Is the Tor transport up?"],
      ["poi", "Broadcast mode, Proof of Innocence mode, balances waiting on POI"],
      ["rescan", "Full shielded merkletree rescan (slow)"],
      ["artifacts fetch [--variants 1x2,2x2]", "Pre-download ZK proving artifacts (first private send is faster)"],
      ["agent list", "List agent-wallet tools"],
      ["agent <tool> key=value ...", "Call one agent-wallet tool from the terminal"],
      ["mcp", "Start the wallet MCP server on stdio"],
      ["shell", "Interactive shell; the shielded signer stays unlocked until `exit` or the idle lock"],
      ["  (inside shell)", SHELL_COMMAND_NAMES],
      ["exit codes", "0 ok, 1 error, 2 usage, 3 locked, 4 denied, 5 transport, 6 declined, 7 insufficient, 8 busy, 9 unknown, 10 send failed"],
    ],
  },
  {
    id: "settings",
    title: "7. Settings (environment variables; set before starting Pi or the CLI)",
    intro:
      "make demo sets these for you (see ~/.pi/wallet/env.sh). Privacy modes are off by default. " +
      "No variable holds a password, recovery phrase or key: the wallet asks a human every time.",
    rows: [
      ["WALLET_DIR", "Public wallet state, including the encrypted vault.json (default ~/.pi/wallet)"],
      ["WALLET_VAULT_FILE / WALLET_LOCKOUT_FILE", "Override the vault / failed-password counter location (default: in WALLET_DIR)"],
      ["WALLET_SECRET_SOCKET", "Where Pi answers password prompts (default <WALLET_DIR>/secret.sock, 0600)"],
      ["WALLET_SIGNER_DIR", "Shielded signer state (default ~/.pi/wallet/signer)"],
      ["WALLET_SIGNER_CHAIN_ID", "Chain the signer is pinned to (default 11155111, Sepolia)"],
      ["EVM_RPC_URL / WALLET_SIGNER_RPC_URLS", "Sepolia RPC for the public wallet / the signer (default: the built-in Sepolia RPC; /networks edits the public one)"],
      ["WALLET_SIGNER_BROADCAST=waku", "Send private txs through a Railgun broadcaster (default: public_wallet, linkable)"],
      ["WALLET_SIGNER_WAKU_FEE_SIGNER", "Trusted broadcaster fee signer 0zk address(es); required for waku"],
      ["WALLET_SIGNER_POI=real|off", "Proof of Innocence: real POI nodes (default) / none"],
      ["WALLET_SIGNER_TOR_MODE / _TOR_SOCKS", "system|docker|external / SOCKS5 host:port (default 127.0.0.1:9050)"],
      ["WALLET_TOR=1 / WALLET_TOR_SOCKS", "Route ALL wallet traffic (public RPC, Uniswap, x402, Railgun POI) through Tor; on by default with the Railgun signer"],
      ["WALLET_SIGNER_IDLE_LOCK_MS", "Re-lock the shielded signer after this much idle time (default 15 min; privacy_unlock opens it again)"],
      ["WALLET_SIGNER_RAILGUN_DEBUG=1", "Show Railgun SDK logs and merkletree scan progress"],
      ["WALLET_SHIELDED_BACKEND", "railgun (real; both demos) | mock (tests)"],
      ["WALLET_APPROVAL_MODE", "auto (Pi popup, else terminal) | tty (terminal)"],
      ["OPENROUTER_API_KEY", "Key for the Optimus agent guard (or connect from /optimus)"],
      ["OPTIMUS_ENABLED=0", "Turn off the Optimus agent guard (nothing is sent to OpenRouter)"],

    ],
  },
];

const SECRET_INPUT_NOTE =
  "Secrets are typed or pasted with hidden input only; they are never accepted as arguments or from files.";

export const COMMANDS: Record<string, CommandHelp> = {
  init: {
    usage: `${CLI} init [--public-only] [--label NAME]`,
    summary: "Create a new encrypted wallet vault and show its recovery phrase once.",
    details: [
      "Asks you to choose a wallet password (typed twice, hidden): 8+ characters with mixed types, or 10+ varied characters.",
      "The password encrypts the vault (<WALLET_DIR>/vault.json) on this device and is asked for every time something is signed. It is NOT the recovery phrase.",
      "Generates the recovery phrase locally, encrypts it, then shows it once: write it down offline. It restores the wallet anywhere.",
      "Then gives the shielded (0zk) signer the same recovery phrase and the same password, so one phrase restores both and one password unlocks both.",
      "--public-only skips the shielded side (add it later with `restore --shielded`).",
      "Refuses if a vault already exists: use `password` to change its password or `restore --replace` to replace it.",
      SECRET_INPUT_NOTE,
    ],
    examples: [`${CLI} init`, `${CLI} init --public-only --label main`],
  },
  restore: {
    usage: `${CLI} restore [--replace] [--public-only | --shielded] [--label NAME]`,
    summary: "Restore a wallet from its recovery phrase (12-24 words) into a new vault with a new password.",
    details: [
      "Asks you to paste the recovery phrase (hidden), then to choose a wallet password for the restored vault.",
      "Forgot your password? This is the way back: the recovery phrase re-creates the same addresses under a new password.",
      "Default: restores the public vault and the shielded wallet. --public-only or --shielded does one side.",
      "--replace is required when a vault already exists. The old vault is kept next to it as vault.json.replaced-<time>, still encrypted under its OLD password and 0600; delete it once you no longer need it.",
      "Accounts imported from private keys are not part of a recovery phrase: import them again with `import-key`.",
      SECRET_INPUT_NOTE,
    ],
    examples: [`${CLI} restore`, `${CLI} restore --replace`, `${CLI} restore --shielded`],
  },
  import: {
    usage: `${CLI} import`,
    summary: "Replaced: use `restore` for a recovery phrase or `import-key` for one private key.",
    details: ["Kept only so the old name explains itself; it changes nothing."],
    examples: [`${CLI} restore`, `${CLI} import-key`],
  },
  "import-key": {
    usage: `${CLI} import-key [--label NAME]`,
    summary: "Import a public account from a private key into the vault and make it the signing account.",
    details: [
      "Asks you to paste the key (64 hex characters, 0x optional; hidden), then for the wallet password.",
      "The key is encrypted into the vault under your wallet password, never stored in plain text.",
      "An imported key is NOT derived from your recovery phrase: back it up separately or it cannot be restored.",
      "A private key only gives a public account. Shielded (0zk) wallets need a recovery phrase.",
      "Needs an existing vault (`init` or `restore` first).",
      SECRET_INPUT_NOTE,
    ],
    examples: [`${CLI} import-key --label hardware-backup`],
  },
  password: {
    usage: `${CLI} password`,
    summary: "Change the wallet password.",
    details: [
      "Asks for the current password, then the new one (typed twice).",
      "Re-encrypts the whole vault in one atomic write: every address stays the same and nothing is broadcast.",
      "The recovery phrase does not change.",
      "The shielded (0zk) wallet follows automatically: its key is held inside the vault, so the new password unlocks it and the old one no longer does.",
      SECRET_INPUT_NOTE,
    ],
    examples: [`${CLI} password`],
  },
  "export-phrase": {
    usage: `${CLI} export-phrase`,
    summary: "Show the vault's recovery phrase for an offline backup.",
    details: [
      "Interactive terminal only; refuses --json.",
      "You type 'show', then the wallet password. The phrase is printed once to this terminal.",
      "Never paste it into a chat, a model, or a screenshot: anyone with it controls the wallet.",
    ],
    examples: [`${CLI} export-phrase`],
  },
  accounts: {
    usage: `${CLI} accounts [list | create [--label L] | select <0x...> | remove <0x...> | rebuild]`,
    summary: "Manage public 0x accounts in the vault.",
    details: [
      "list (default): all accounts; * marks the signing account. Works while the wallet is locked.",
      "create: derive the next account from your recovery phrase (asks for the wallet password).",
      "select: choose the signing account (no password). The wallet server picks it up within seconds.",
      "remove: stop offering an account. A recovery-phrase account stays derivable; an imported key is deleted from the vault (asks for the password; irreversible without your own backup). On-chain funds are unaffected.",
      "rebuild: rebuild wallets.json (the public account list) from the vault's keyrings (asks for the password; labels reset).",
    ],
    examples: [
      `${CLI} accounts`,
      `${CLI} accounts create --label trading`,
      `${CLI} accounts select 0xabc...`,
      `${CLI} accounts remove 0xabc...`,
      `${CLI} accounts rebuild`,
    ],
  },
  networks: {
    usage: `${CLI} networks [list | use <chainId>]`,
    summary: "Switch the public wallet between known networks (Sepolia and other testnets, mainnets).",
    details: [
      "list (default): configured networks; * marks the active one, ⚠ marks mainnets.",
      "use: switch the active network. Mainnets ask for a typed confirmation.",
      "add: any chain ID with any RPC URL; the RPC is verified to really serve the chain (unreachable asks for typed consent).",
      "rpc: swap an existing chain's endpoint after a typed confirm.",
      "The wallet server adopts switches within seconds (restart only if the footer stays stale).",
    ],
    examples: [`${CLI} networks`, `${CLI} networks use 84532`, `${CLI} networks use 1`],
  },
  status: { usage: `${CLI} status`, summary: "Shielded wallet state: directory, chain, locked or not, transport." },
  whoami: { usage: `${CLI} whoami`, summary: "Your public 0x and private 0zk addresses." },
  balance: {
    usage: `${CLI} balance [--token SYM]`,
    summary: "Public, shielded, spendable and clearing balances per token.",
    examples: [`${CLI} balance`, `${CLI} balance --token USDC`],
  },
  wrap: { usage: `${CLI} wrap --amount N`, summary: "Wrap native ETH into WETH.", examples: [`${CLI} wrap --amount 0.1`] },
  shield: {
    usage: `${CLI} shield --token SYM --amount N [--to self|0zk...]`,
    summary: "Move public funds into the shielded pool (default: your own 0zk).",
    examples: [`${CLI} shield --token USDC --amount 100`, `${CLI} shield --token ETH --amount 0.1`],
  },
  send: {
    usage: `${CLI} send --to <0x|0zk|ens> --token SYM --amount N`,
    summary: "Send funds: private if the recipient is a 0zk address, public for a 0x or ENS name.",
    examples: [`${CLI} send --to 0zk1... --token USDC --amount 10`, `${CLI} send --to alice.eth --token USDC --amount 5`],
  },
  unshield: {
    usage: `${CLI} unshield --to <0x|ens> --token SYM --amount N`,
    summary: "Move shielded funds to a public address (amount and recipient become public).",
    examples: [`${CLI} unshield --to 0xabc... --token USDC --amount 5`],
  },
  swap: {
    usage: `${CLI} swap --from SYM --to SYM --amount N [--slippage PCT]`,
    summary: "Swap inside Railgun without leaving the shielded pool.",
    details: ["--slippage is a percentage (default 0.5)."],
    examples: [`${CLI} swap --from USDC --to WETH --amount 20`, `${CLI} swap --from WETH --to USDC --amount 0.01 --slippage 1`],
  },
  drafts: {
    usage: `${CLI} drafts [list [--limit N] | show <id> | approve <id> | decline <id>]`,
    summary: "Pending and past drafts (default: list the last 20).",
    details: ["approve/decline act on a pending draft, e.g. one returned by a --json payment."],
    examples: [`${CLI} drafts`, `${CLI} drafts show <id>`, `${CLI} drafts approve <id>`],
  },
  policy: {
    usage: `${CLI} policy [show | set --token SYM [--per-tx N] [--daily N] [--auto N] | kill on|off]`,
    summary: "Shielded spending limits; `kill on` blocks every send.",
    details: [
      "show (default): current limits and kill switch.",
      "set: --per-tx and --daily cap sends; --auto approves without asking up to that amount. Asks to confirm.",
      "kill on|off: block or allow every send.",
    ],
    examples: [`${CLI} policy`, `${CLI} policy set --token USDC --per-tx 50 --daily 200`, `${CLI} policy kill on`],
  },
  audit: { usage: `${CLI} audit [--limit N]`, summary: "The signer's audit log (default: last 20 entries)." },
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
  shell: {
    usage: `${CLI} shell`,
    summary: "Interactive shell that keeps the shielded signer unlocked until `exit` (or the idle lock).",
    details: [`Commands inside: ${SHELL_COMMAND_NAMES}.`, "Needs the chain transport (Tor) to be ready, like payments."],
  },
  help: {
    usage: `${CLI} help [topic | command | all]`,
    summary: "This guide.",
    details: [
      `Topics: ${TOPICS.map((topic) => topic.id).join(", ")}.`,
      "Any command also accepts --help or -h.",
      `Global flags: --dir <path>, --chain <id>, --json, --debug (help advanced).`,
    ],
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
    `Terminal CLI: ${CLI} <command>   (needs Node 22: nvm use; not on PATH? npm link, or npx ${CLI} <command>)`,
    `More detail:  ${CLI} help <topic>   ${CLI} help <command>   ${CLI} help all`,
    "In Pi:        /wallets → Wallet help",
    "",
    ...TOPICS.map((topic) => `  ${topic.id.padEnd(9)} ${topic.title.replace(/^\d+\.\s*/, "")}`),
    "",
    "Quick start:",
    "  make demo                      start everything (creates your wallet the first time)",
    "  then in Pi: shield 100 USDC    and approve the popup",
    `  have a wallet already? ${CLI} restore   (recovery phrase) or ${CLI} import-key   (private key)`,
    "  password vs phrase:     the password unlocks this device's vault for each signature; the recovery phrase restores it anywhere",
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
