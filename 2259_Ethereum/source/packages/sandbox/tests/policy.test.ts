import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
    collectDeniedFiles,
    decideRead,
    decideWrite,
    domainIsAllowed,
    extractCommandHosts,
    extractDomainsFromCommand,
    globToRegExp,
    isBuiltinDeniedPath,
    isProjectDir,
    isWalletPathEnv,
    matchesPattern,
} from "../src/policy.ts";
import { BUNDLED_SKILLS_DIR, DEFAULT_CONFIG } from "../src/config.ts";

const temp = mkdtempSync(join(tmpdir(), "sandbox-policy-"));
after(() => rmSync(temp, { recursive: true, force: true }));

test("glob matching crosses separators only for **", () => {
    assert.equal(globToRegExp("*.key").test("a.key"), true);
    assert.equal(globToRegExp("*.key").test("sub/a.key"), false);
    assert.equal(globToRegExp("**/*.key").test("sub/a.key"), true);
    assert.equal(globToRegExp("**/*.key").test("a.key"), true);
});

test("bare patterns match basenames at any depth", () => {
    assert.equal(matchesPattern("/a/b/.env", [".env"]), true);
    assert.equal(matchesPattern("/a/b/c/private.key", ["*.key"]), true);
    assert.equal(matchesPattern("/a/b/notes.txt", ["*.key"]), false);
});

test("write paths imply read access and deny wins", () => {
    const allowWrite = ["/a/b"];
    assert.equal(decideRead("/a/b/file.txt", { allowRead: [], allowWrite, denyRead: [] }).action, "allow");
    assert.equal(decideWrite("/a/b/.env", { allowWrite, denyRead: [], denyWrite: [".env"] }).action, "deny");
});

test("built-in credential paths and key files are denied even when allowlisted", () => {
    const home = process.env.HOME ?? "/home/user";
    for (const secret of [
        join(home, ".ssh", "id_rsa"),
        join(home, ".aws", "credentials"),
        join(home, ".gnupg", "private-keys-v1.d", "key.key"),
        join(home, ".git-credentials"),
        join(home, ".gitconfig"),
        join(home, ".ethereum", "keystore", "UTC--2026-01-01T00-00-00.000Z--abc"),
        join(home, ".foundry", "keystores", "deployer"),
        join(home, ".config", "gcloud", "credentials.db"),
        join(home, ".vault-token"),
        join(home, ".bash_history"),
        join(home, ".config", "solana", "id.json"),
        join(home, "project", "wallet.dat"),
        join(home, "project", "node.keystore"),
        // Pi's provider keys and OAuth tokens, and its saved transcripts.
        join(home, ".pi", "agent", "auth.json"),
        join(home, ".pi", "agent", "sessions", "2026-12-03.jsonl"),
    ]) {
        assert.equal(isBuiltinDeniedPath(secret), true, secret);
        assert.equal(decideRead(secret, { allowRead: [home], allowWrite: [], denyRead: [] }).action, "deny", secret);
        assert.equal(decideWrite(secret, { allowWrite: [home], denyRead: [], denyWrite: [] }).action, "deny", secret);
    }
});

test("a custom Pi agent dir's auth.json is hard-denied; its skills stay readable", () => {
    const previous = process.env.PI_CODING_AGENT_DIR;
    const dir = join(temp, "agent-dir");
    process.env.PI_CODING_AGENT_DIR = dir;
    try {
        const auth = join(dir, "auth.json");
        assert.equal(isBuiltinDeniedPath(auth), true);
        assert.equal(decideRead(auth, { allowRead: [dir], allowWrite: [], denyRead: [] }).action, "deny");
        const skill = join(dir, "skills", "ethereum-access-layer", "SKILL.md");
        assert.equal(isBuiltinDeniedPath(skill), false, "skills are not secrets");
    } finally {
        if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
        else process.env.PI_CODING_AGENT_DIR = previous;
    }
});

test("the active wallet directory and its bare key are hard-denied", () => {
    const previous = process.env.WALLET_DIR;
    const dir = join(temp, "custom-wallet");
    process.env.WALLET_DIR = dir;
    try {
        for (const secret of [join(dir, "key"), join(dir, "policy.key"), join(dir, "ledger.jsonl")]) {
            assert.equal(isBuiltinDeniedPath(secret), true, secret);
            assert.equal(decideRead(secret, { allowRead: [dir], allowWrite: [], denyRead: [] }).action, "deny", secret);
        }
    } finally {
        if (previous === undefined) delete process.env.WALLET_DIR;
        else process.env.WALLET_DIR = previous;
    }
});

test("a project-local .demo wallet is denied even without env", () => {
    assert.equal(isBuiltinDeniedPath(join(process.cwd(), ".demo", "wallet", "key")), true);
    assert.equal(isBuiltinDeniedPath(join(temp, "notes", "key")), false, "only wallet directories are hard-denied");
});

test("every wallet secret file named by env is denied, not just a fixed list", () => {
    const names = [
        "WALLET_SIGNER_PASSPHRASE_FILE",
        "WALLET_SIGNER_MNEMONIC_FILE",
        "WALLET_PASSWORD_FILE",
        "WALLET_APPROVAL_BRIDGE",
        "WALLET_OUTFLOW_FILE",
        "WALLET_REQUESTS_FILE",
        "WALLET_DELEGATIONS_FILE",
    ];
    const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    const dir = join(temp, "elsewhere");
    try {
        for (const name of names) process.env[name] = join(dir, name.toLowerCase());
        for (const name of names) {
            const file = join(dir, name.toLowerCase());
            assert.equal(isBuiltinDeniedPath(file), true, name);
            assert.equal(decideRead(file, { allowRead: [dir], allowWrite: [dir], denyRead: [] }).action, "deny", name);
            assert.equal(decideWrite(file, { allowWrite: [dir], denyRead: [], denyWrite: [] }).action, "deny", name);
        }
        // Non-path wallet settings are not paths and deny nothing.
        assert.equal(isWalletPathEnv("WALLET_SIGNER_SIM_RPC"), false);
        assert.equal(isWalletPathEnv("WALLET_APPROVAL_MODE"), false);
        assert.equal(isWalletPathEnv("CONTACTBOOK_FILE"), true);
    } finally {
        for (const name of names) {
            if (saved[name] === undefined) delete process.env[name];
            else process.env[name] = saved[name];
        }
    }
});

test("the demo signer passphrase and signer state are denied even without env", () => {
    const demo = join(process.cwd(), ".demo");
    for (const secret of [
        join(demo, "signer.passphrase"),
        join(demo, "signer-mock.passphrase"),
        join(demo, "private", "passphrase"),
        join(demo, "signer", "signer.db"),
        join(demo, "signer.old-fork.20261126-142842", "signer.db"),
    ]) {
        assert.equal(isBuiltinDeniedPath(secret), true, secret);
    }
    assert.equal(isBuiltinDeniedPath(join(demo, "x402.log")), false, "demo logs stay readable");
});

test("an archived fork demo (.demo.bak.<stamp>) keeps its secrets denied", () => {
    const archive = join(process.cwd(), ".demo.bak.20261127-101500");
    for (const secret of [
        join(archive, "wallet", "key"),
        join(archive, "wallet", "keystore.json"),
        join(archive, "wallet", "policy.key"),
        join(archive, "signer.passphrase"),
        join(archive, "private", "passphrase"),
        join(archive, "signer", "signer.db"),
        join(archive, "signer.old-fork.20261126-142842", "signer.db"),
    ]) {
        assert.equal(isBuiltinDeniedPath(secret), true, secret);
    }
    assert.equal(isBuiltinDeniedPath(join(archive, "x402.log")), false, "archived demo logs stay readable");
});

test("demo test accounts, recovery phrases, keystores and signer DBs are denied anywhere", () => {
    const cwd = process.cwd();
    const home = homedir();
    for (const secret of [
        join(cwd, ".demo", "accounts.json"),
        join(cwd, ".demo.bak.20261127-101500", "accounts.json"),
        join(cwd, "some", "dir", "RECOVERY-PHRASE.txt"),
        join(home, "backup", "keystore.json"),
        join("/srv", "signer", "signer.db"),
        join("/srv", "signer", "signer.db-wal"),
        join(home, ".pi", "wallet-sepolia", "policy.json"),
        join(home, ".pi", "wallet-signer-sepolia", "anything"),
    ]) {
        assert.equal(isBuiltinDeniedPath(secret), true, secret);
    }
    assert.equal(isBuiltinDeniedPath(join(cwd, "package.json")), false);
    assert.equal(isBuiltinDeniedPath(join(cwd, ".demo", "x402.log")), false);
});

test("paths outside the allowlist prompt rather than silently allow", () => {
    const decision = decideRead("/srv/other/file", {
        allowRead: ["/a"],
        allowWrite: [],
        denyRead: [],
    });
    assert.equal(decision.action, "prompt");
});

test("denyRead also blocks writes", () => {
    const decision = decideWrite("/a/b/file", {
        allowWrite: ["/a/b"],
        denyRead: ["/a/b"],
        denyWrite: [],
    });
    assert.equal(decision.action, "deny");
});

test("domain wildcards match the base and subdomains only", () => {
    assert.equal(domainIsAllowed("rpc.example.com", ["*.example.com"]), true);
    assert.equal(domainIsAllowed("example.com", ["*.example.com"]), true);
    assert.equal(domainIsAllowed("evil-example.com", ["*.example.com"]), false);
    assert.equal(domainIsAllowed("anything.test", ["*"]), true);
});

test("literal URLs are extracted from commands", () => {
    assert.deepEqual(extractDomainsFromCommand("curl https://api.example.com/v1?x=1 && ssh git@github.com"), [
        "api.example.com",
    ]);
    assert.deepEqual(extractDomainsFromCommand("curl https://$HOST/path"), []);
});

test("bare hosts are extracted only for network tools", () => {
    assert.deepEqual(extractCommandHosts("curl example.com/path"), ["example.com"]);
    assert.deepEqual(extractCommandHosts("ssh git@github.com"), ["github.com"]);
    assert.deepEqual(extractCommandHosts("scp file host.example.org:/tmp"), ["host.example.org"]);
    assert.deepEqual(extractCommandHosts("git clone git@github.com:pi/sandbox.git"), ["github.com"]);
    assert.deepEqual(extractCommandHosts("git clone ssh://git@github.com/pi/sandbox.git"), ["github.com"]);
    assert.deepEqual(extractCommandHosts("sudo curl -sS https://api.example.com"), ["api.example.com"]);
    // Filenames must not look like hosts.
    assert.deepEqual(extractCommandHosts("git add package.json"), []);
    assert.deepEqual(extractCommandHosts("echo notes.txt"), []);
    assert.deepEqual(extractCommandHosts("curl -o output.json https://api.example.com"), ["api.example.com"]);
});

test("denied files are discovered but symlinks are not followed", () => {
    const root = join(temp, "walk");
    mkdirSync(join(root, "nested"), { recursive: true });
    writeFileSync(join(root, ".env"), "SECRET=1");
    writeFileSync(join(root, "nested", "id_rsa"), "KEY");
    writeFileSync(join(root, "nested", "safe.txt"), "ok");
    const found = collectDeniedFiles([root], ["**/.env", "**/id_rsa"]);
    assert.equal(
        found.some((file) => file.endsWith(".env")),
        true,
    );
    assert.equal(
        found.some((file) => file.endsWith("id_rsa")),
        true,
    );
    assert.equal(
        found.some((file) => file.endsWith("safe.txt")),
        false,
    );
});

test("each scan root gets its own entry budget", () => {
    const first = join(temp, "budget-first");
    const second = join(temp, "budget-second");
    mkdirSync(first, { recursive: true });
    mkdirSync(second, { recursive: true });
    // Exhaust the first root's budget with files that do not match.
    for (let index = 0; index < 20; index += 1) {
        writeFileSync(join(first, `f${index}.txt`), "x");
    }
    writeFileSync(join(second, ".env"), "SECRET=1");

    const found = collectDeniedFiles([first, second], ["**/.env"], {
        maxFiles: 10,
        maxDepth: 4,
    });
    assert.equal(
        found.some((file) => file.endsWith(".env")),
        true,
        "a later root is still scanned after an earlier root hits its budget",
    );
});

test("deny-glob scan warns when its budget trips", () => {
    const root = join(temp, "budget");
    mkdirSync(root, { recursive: true });
    for (let index = 0; index < 6; index += 1) {
        writeFileSync(join(root, `file-${index}.txt`), "x");
    }
    writeFileSync(join(root, "secret.env"), "x");
    const warnings: string[] = [];
    const files = collectDeniedFiles([root], ["*.env"], {
        maxFiles: 2,
        onWarning: (message) => warnings.push(message),
    });
    assert.ok(warnings.length > 0, "budget exhaustion must warn");
    assert.match(warnings[0]!, /budget/);
    assert.ok(files.every((file) => file.endsWith(".env")));
});

test("a project under the default writable /tmp is readable and writable without a prompt", () => {
    // The intended semantics of the default "/tmp" allowWrite entry (issue #8):
    // write paths imply read, so a checkout under /tmp opens to the file tools,
    // while the built-in secret patterns stay denied.
    const cwd = "/tmp/safesign-checkout";
    const fs = DEFAULT_CONFIG.filesystem;
    assert.deepEqual(decideRead(`${cwd}/README.md`, { ...fs, baseCwd: cwd }), { action: "allow" });
    assert.deepEqual(decideWrite(`${cwd}/notes.txt`, { ...fs, baseCwd: cwd }), { action: "allow" });
    assert.equal(decideRead(`${cwd}/.env`, { ...fs, baseCwd: cwd }).action, "deny");
    assert.equal(decideWrite(`${cwd}/server.key`, { ...fs, baseCwd: cwd }).action, "deny");
    assert.deepEqual(fs.allowWrite, ["/tmp"], "README documents this default");
});

test("the default allow list opens only the plugin's skills, read-only, wherever Pi runs", () => {
    // A fixed project path: the checkout may live under /tmp, which the default
    // allowWrite (and so read) covers, and that must not change this test.
    const cwd = "/srv/safesign";
    const fs = DEFAULT_CONFIG.filesystem;
    const decide = (file: string) => decideRead(file, { ...fs, baseCwd: cwd });

    assert.deepEqual(fs.allowRead, [BUNDLED_SKILLS_DIR], "README documents this default");
    assert.ok(existsSync(join(BUNDLED_SKILLS_DIR, "ethereum-access-layer", "SKILL.md")), BUNDLED_SKILLS_DIR);
    for (const base of [cwd, homedir()]) {
        for (const rel of [
            "ethereum-access-layer/SKILL.md",
            "ethereum-access-layer/references/tool-reference.md",
            "zkapi/SKILL.md",
            "automations/SKILL.md",
        ]) {
            const file = join(BUNDLED_SKILLS_DIR, rel);
            assert.deepEqual(decideRead(file, { ...fs, baseCwd: base }), { action: "allow" }, rel);
            // read-only: the agent cannot rewrite its own instructions
            assert.equal(decideWrite(file, { ...fs, baseCwd: base }).action, "prompt", rel);
        }
        // a cwd-relative .pi/skills (e.g. ~/.pi/skills) is not the plugin's
        assert.equal(decideRead(join(base, ".pi/skills/other/SKILL.md"), { ...fs, baseCwd: base }).action, "prompt");
    }

    // Everything else in the project prompts, including the rest of .pi/.
    for (const rel of [
        "README.md",
        "packages/wallet/README.md",
        "packages/automations/src/index.ts",
        ".pi/mcp.json",
        ".pi/skills/ethereum-access-layer/SKILL.md",
    ]) {
        assert.equal(decide(`${cwd}/${rel}`).action, "prompt", rel);
    }
    assert.equal(decide("/etc/hostname").action, "prompt");
    assert.equal(decide(`${cwd}/.env`).action, "deny");
    // A bare file name is still a file-name pattern.
    assert.equal(matchesPattern("/a/b/notes.txt", ["notes.txt"]), true);
});

test("the home directory, and any directory containing it, is not a project", () => {
    assert.equal(isProjectDir(homedir()), false);
    assert.equal(isProjectDir(`${homedir()}/`), false);
    assert.equal(isProjectDir("/"), false);
    assert.equal(isProjectDir(join(homedir(), "..")), false);
    assert.equal(isProjectDir(join(homedir(), "code", "repo")), true);
    assert.equal(isProjectDir("/srv/safesign"), true);
});
