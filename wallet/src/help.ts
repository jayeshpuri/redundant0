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
      "Run these first. Both demos fork Sepolia with real Railgun ZK proofs; demo-private only adds Tor. " +
      "`make demo` creates your wallet on the first run and opens Pi.",
    rows: [
      ["nvm use", "Switch this terminal to Node 22 (.nvmrc); `nvm alias default 22` makes it permanent"],
      ["npm link", `Once: put \`${CLI}\` on your PATH (otherwise: npx ${CLI} ... or npm run wallet -- ...)`],
      ["make setup", "Install dependencies (also run automatically by make demo)"],
      ["make demo", "Local Sepolia fork + real Railgun ZK + your own new wallet (test funds) + Pi; no Tor"],
      ["make demo WALLET_PHRASE=<file>", "First run: use your own recovery phrase (0600 file) for the demo wallet"],
      ["make demo WALLET=anvil", "Same, but with Anvil test key #0 and shielded tools off"],
      ["make demo-private", "The same demo with the signer behind Tor (fails closed without Tor)"],
      ["make simple", "Reuse the last demo env and start Pi only (opencode/hy4-flash-free; SIMPLE_MODEL= to change)"],
      ["make demo-start [TOR=1]", "Set the demo up without opening Pi"],
      ["make demo-stop", "Stop the fork, fake POI node, x402 seller and Tor"],
      ["make demo-reset", "Stop and archive .demo; the next make demo starts a fresh wallet"],
      ["make live-setup [RPC=<url>]", "Live Sepolia, no fork: env, networks, signed policy in ~/.pi/wallet-sepolia"],
      ["make live-init", "First time only: create the live Sepolia wallet (recovery phrase shown once)"],
      ["make live-deploy", "Deploy the vault and 7702 Delegation Framework to Sepolia from your wallet (asks first)"],
      ["make live-x402", "Run the x402 seller on this machine against live Sepolia"],
      ["make live-stop", "Stop the live x402 seller"],
      ["make live", "Start Pi on live Sepolia (make demo switches Pi back to the fork)"],
      ["make help", "Make targets plus this guide"],
      ["source .demo/env.sh", `Point ${CLI} at the demo wallet (without it: your real wallet in ~/.pi)`],
      ["python3 wallet/scripts/devnet/devnet.py status|logs|accounts", "Demo state, fork log, test accounts"],
      ["TOR_STATE_DIR=.demo/tor bash wallet/scripts/tor.sh status", "The demo's Tor client (TOR_BRIDGES_FILE for blocked networks)"],
      ["npm test", "Run the full test suite"],
    ],
  },
  {
    id: "wallet",
    title: `2. Create, import, and switch wallets (terminal: ${CLI} <command>)`,
    intro:
      "Secrets are typed or pasted here with hidden input, never into the Pi chat. " +
      "A recovery phrase sets up both your public 0x account and your shielded 0zk wallet.",
    rows: [
      ["init", "Create a new wallet: shielded signer + public account, one recovery phrase"],
      ["init --shielded-only", "Create only the shielded (0zk) wallet"],
      ["import", "Import a recovery phrase (paste it; hidden): public 0x + shielded 0zk"],
      ["import --file <phrase-file>", "Same, read from a chmod 600 file"],
      ["import --public | --shielded", "Import only the public side / only the shielded side"],
      ["import --public --replace", "Replace the existing public keystore (old file kept as a backup)"],
      ["import --label NAME", "Name the imported public account"],
      ["import-key [--file <key-file>] [--label NAME]", "Add a public 0x account from a private key; it becomes the signer"],
      ["accounts | accounts list", "List public accounts (* = the one that signs)"],
      ["accounts create [--label L]", "Add the next account from your recovery phrase"],
      ["accounts select <0x...>", "Switch the signing account (restart Pi afterwards)"],
      ["accounts remove <0x...>", "Stop offering an account for signing (funds unaffected)"],
      ["accounts import-phrase | import-key", `Same as \`import --public\` / \`import-key\``],
      ["networks | networks list", "List configured networks (* active, ⚠ mainnet)"],
      ["networks use <chainId>", "Switch the active network (mainnet asks to confirm)"],
      ["whoami", "Your public 0x and private 0zk addresses"],
      ["status", "Shielded wallet state: directory, chain, locked or not, transport"],
      ["export mnemonic", "Show the shielded recovery phrase again (terminal only)"],
      ["restore-guide", "How to restore this wallet in another Railgun wallet"],
    ],
  },
  {
    id: "money",
    title: `3. Move money from the terminal (${CLI} <command>)`,
    intro: "Every payment opens an approval prompt in this terminal. The same actions are available in Pi (topic: ask).",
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
      ["policy set --token SYM [--per-tx N] [--daily N] [--auto N]", "Change limits (--auto = approve without asking up to N)"],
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
      ["/wallets", "Manage accounts, view live balances, or open Wallet help"],
      ["/contacts", "Pick a recipient, or Manage contacts to add/edit one"],
      ["/policy [show|sign]", "Show or re-sign the public wallet policy (~/.pi/wallet/policy.json)"],
      ["/sandbox", "Sandbox status"],
      ["/sandbox-allow <domain|read|write> <value>", "Allow a domain, read path or write path"],
      ["/sandbox-enable | /sandbox-disable", "Turn the sandbox on or off for this session"],
      ["/pii-status | /pii-clear", "PII guard status / forget this session's PII placeholders"],
      ["/optimus | /optimus-reset | /optimus-connect", "Agent guard status, reset, OpenRouter API key"],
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
      ["shell", "Interactive shell; keys stay unlocked until `exit`"],
      ["  (inside shell)", SHELL_COMMAND_NAMES],
      ["exit codes", "0 ok, 1 error, 2 usage, 3 locked, 4 denied, 5 transport, 6 declined, 7 insufficient, 8 busy, 9 unknown, 10 send failed"],
    ],
  },
  {
    id: "settings",
    title: "7. Settings (environment variables; set before starting Pi or the CLI)",
    intro: "The demos set these for you (see .demo/env.sh). Privacy modes are off by default.",
    rows: [
      ["WALLET_DIR", "Public wallet state (default ~/.pi/wallet)"],
      ["WALLET_SIGNER_DIR", "Shielded signer state (default ~/.pi/wallet-signer)"],
      ["WALLET_SIGNER_CHAIN_ID", "Chain the signer is pinned to (default 11155111, Sepolia)"],
      ["WALLET_SIGNER_RPC_URLS", "Chain RPC(s), comma-separated (default http://127.0.0.1:8545)"],
      ["WALLET_SIGNER_BROADCAST=waku", "Send private txs through a Railgun broadcaster (default: public_wallet, linkable)"],
      ["WALLET_SIGNER_WAKU_FEE_SIGNER", "Trusted broadcaster fee signer 0zk address(es); required for waku"],
      ["WALLET_SIGNER_POI=real|dev|off", "Proof of Innocence: real nodes / local fake node (default) / none"],
      ["WALLET_SIGNER_TOR_MODE / _TOR_SOCKS", "system|docker|external / SOCKS5 host:port (default 127.0.0.1:9050)"],
      ["WALLET_TOR=1 / WALLET_TOR_SOCKS", "Route ALL wallet traffic (public RPC, Uniswap, x402, Railgun POI) through Tor; on by default with the Railgun signer"],
      ["WALLET_SIGNER_IDLE_LOCK_MS", "Lock the signer after this much idle time (default 15 min)"],
      ["WALLET_SIGNER_RAILGUN_DEBUG=1", "Show Railgun SDK logs and merkletree scan progress"],
      ["WALLET_SHIELDED_BACKEND", "railgun (real; both demos) | mock (tests) | devnet (legacy offline simulation)"],
      ["WALLET_APPROVAL_MODE", "auto (Pi popup, else terminal) | tty (terminal)"],
      ["SEPOLIA_UPSTREAM_RPC", "RPC both demos fork Sepolia from (an archive RPC is much faster, never goes stale)"],
      ["DEMO_PORT / DEMO_POI_PORT", "Demo fork port (default 8545) / fake POI node port (default 8547)"],
      ["OPENROUTER_API_KEY", "Key for the Optimus agent guard (or /optimus-connect)"],
      ["OPTIMUS_ENABLED=0", "Turn off the Optimus agent guard (nothing is sent to OpenRouter)"],
      ["PI_PII_ENABLED=0", "Turn off the PII guard"],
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
    usage: `${CLI} accounts [list | create [--label L] | select <0x...> | remove <0x...> | import-phrase | import-key]`,
    summary: "Manage public 0x accounts.",
    details: [
      "list (default): all accounts; * marks the signing account.",
      "create: derive the next account from your recovery phrase.",
      "select: choose the signing account. Restart Pi so the wallet server picks it up.",
      "remove: stop offering an account for signing (on-chain funds are unaffected; imported key files are deleted).",
      `import-phrase / import-key: same as \`${CLI} import --public\` / \`${CLI} import-key\`.`,
    ],
    examples: [`${CLI} accounts`, `${CLI} accounts create --label trading`, `${CLI} accounts select 0xabc...`, `${CLI} accounts remove 0xabc...`],
  },
  networks: {
    usage: `${CLI} networks [list | use <chainId>]`,
    summary: "Switch the public wallet between known networks (local, testnets, mainnets).",
    details: [
      "list (default): configured networks; * marks the active one, ⚠ marks mainnets.",
      "use: switch the active network. Mainnets ask for a typed confirmation.",
      "add: any chain ID with any RPC URL; the RPC is verified to really serve the chain (unreachable asks for typed consent).",
      "rpc: swap an existing chain's endpoint after a typed confirm.",
      "The wallet server adopts switches within seconds (restart only if the footer stays stale).",
    ],
    examples: [`${CLI} networks`, `${CLI} networks use 31337`, `${CLI} networks use 1`],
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
    summary: "Interactive shell that keeps the wallet unlocked until `exit`.",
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
