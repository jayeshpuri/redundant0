# Sandbox for Pi

OS-level filesystem and network sandboxing for Pi tool calls, backed by
[`@carderne/sandbox-runtime`](https://www.npmjs.com/package/@carderne/sandbox-runtime).
It lives in `packages/sandbox/` (called Cybertron before, in `packages/cybertron/`);
its user-facing names (`sandbox.json`, the `/sandbox` commands) are unchanged.

The extension wraps bash and `!` commands, and gates `read`, `write`, `edit`,
`grep`, `find` and `ls` against the same policy. It accepts both `path` and
`file_path` target keys; a file tool with no recognizable target fails closed.
There is no wallet, RPC or signing functionality.

**Defence in depth:** Pi confines its file tools to the workdir and
`allowedRoots`; this extension governs which paths **inside** that project may
be read or written; the OS runtime governs bash. Bash is the only place where a
missed path is a runtime failure, not a policy bypass.

For **bash**, the project folder and configured allow paths are readable
(builds, tests and git need the project, and the OS runtime cannot prompt per
file); only `allowWrite` paths are writable. For the **file tools**
(`read`, `write`, `edit`, ...), reads and writes outside the allowlist prompt.
In both, the built-in secret patterns (and your `denyRead`/`denyWrite`) are
hard-denied: inside the project they are masked by exact path for bash.

## Requirements

The runtime uses native OS sandboxing primitives:

| Platform | Requirements |
| --- | --- |
| Linux | `bubblewrap` (`bwrap`) and `socat` on `PATH`, plus the ability to mount a private `/proc` |
| macOS | None — uses the built-in `sandbox-exec` (Seatbelt) |
| Windows (alpha) | None for the runtime — uses the bundled `srt-win.exe`; a one-time `windows-install` step is required. Pi's bash tool still needs Git Bash (or another bash on `PATH`). |

```bash
# Debian/Ubuntu
sudo apt install bubblewrap socat
# Fedora
sudo dnf install bubblewrap socat
```

If the dependencies are missing, or `bwrap` cannot mount a private `/proc`
(for example inside an unprivileged container), the sandbox **fails closed**:
bash and gated operations are blocked until the runtime works or the sandbox is
explicitly disabled.

### Missing dependencies prompt

At session start the extension probes the platform and its dependencies. If
something is missing, it shows a prompt with:

1. **Install dependencies now** — runs the fixed, platform-specific install
   command (with `sudo -n` on Linux, so it never hangs waiting for a password).
2. **Show the command** — prints the command and leaves the sandbox fail-closed.
3. **Disable the sandbox for this session**.

The install command is chosen from the detected package manager
(`apt-get`, `dnf`, `yum`, `pacman`, `zypper` or `apk`) and is never derived from
project files or model output. On Windows it is
`npx @carderne/sandbox-runtime windows-install` (self-elevating UAC prompt).

## Behaviour

- `bash` and user `!` commands run inside the sandbox.
- With `network.allowBashNetwork: false` (the default) the runtime starts a
  proxy with an **empty allowlist**, so sandboxed processes have no egress and
  no direct network either. If a command names a host (a literal URL, or a bare
  host for tools like `curl`, `ssh`, `scp`, `dig`, `ping`), the extension asks
  for permission instead of letting the command fail silently. Approving makes
  the domain usable **for the rest of the session only** and turns the proxy on
  for the session.
- With `network.allowBashNetwork: true`, traffic is proxied and filtered by
  `allowedDomains` / `deniedDomains`. Unknown hosts prompt; approval can be
  session-only or persisted to the global config. Hosts that cannot be
  discovered ahead of time are still enforced by the proxy at request time.
- The project (and configured allow paths) are readable; only `allowWrite`
  paths are writable. Reads and writes outside the allowlist prompt.
- A path denied by `denyRead`/`denyWrite` also prompts. Approving overrides the
  deny for the session only; the deny stays in the config for next time.
- Home directories are hidden inside the sandbox on Linux and macOS. On
  Windows the sandbox account has no rights on the user's home by default
  (NTFS ACL isolation), so the home deny list is not applied there.
- Credentials and key material are hard-denied on every platform and are
  **never** grantable:
  `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.azure`, `~/.kube`,
  `~/.docker/config.json`, `~/.config/gh/hosts.yml`, `~/.netrc`, `~/.npmrc`,
  `~/.pypirc`, plus `.env`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa`,
  `id_ed25519`, `id_ecdsa`, `credentials` and similar patterns.
- Whoever starts Pi can add hard denies with `SANDBOX_DENY_PATHS` (absolute
  paths separated by `:`; `;` on Windows). They behave like the built-in list:
  no prompt, no config can lift them, and a repository cannot set them. The
  E2E harness uses this to hide the repo checkout, `/tmp/claude-*` scratch
  copies and other test homes from test sessions (`tests/src/methods/sessions.ts`).
- Host environment variables are **not** forwarded. On Linux and macOS
  sandboxed commands get a minimal environment (`PATH`, `HOME=/tmp/agents/home`,
  `TMPDIR=/tmp/agents`, XDG vars, `LANG`) plus any `environment` entries from
  the global config. On Windows the runtime's two-hop launcher gives the child
  a fresh `srt-sandbox` profile environment instead.

### Blocked operations prompt

When an operation is blocked by policy, the extension asks instead of only
refusing. The prompt shows the kind of access (`read`, `write` or `network
host`), the exact target, and why it was blocked.

| Blocked operation | Prompt options |
| --- | --- |
| Read/write outside the allowlist | session, project (paths inside the project only), global, abort |
| Path denied by `denyRead`/`denyWrite` | session only, abort |
| Host while `allowBashNetwork` is true | session, global, abort |
| Host while `allowBashNetwork` is false | session only, abort (enables the session proxy) |
| Built-in secret path | no prompt — permanently blocked |

Choosing **Abort** leaves the operation blocked and the tool call returns an
error. Choosing a grant scope applies it immediately, so the same request is
not repeated. Grants made for the session are shown under `Session grants` in
`/sandbox` or the `sandbox_status` tool.

Sandbox *runtime* failures (missing `bubblewrap`, an unusable `/proc`, a
Windows setup that was never run) are different: a permission grant cannot fix
them, so they stay fail-closed. The first blocked bash call in such a session
re-opens the dependency prompt once (install / show the command / disable the
sandbox). Choosing **Disable the sandbox for this session** makes bash run
unsandboxed until the session ends or `/sandbox-enable` is used.

## Platform notes

### Linux

- Uses `bubblewrap` for filesystem binds plus a private PID namespace, and
  `socat` to bridge the proxy sockets. Both are required.
- The network namespace is removed entirely; egress can only go through the
  proxy's Unix socket.
- Unix socket access is restricted by the runtime's seccomp filter.
- Ubuntu 24.04+ enables an AppArmor restriction on unprivileged user
  namespaces. If bubblewrap is installed but cannot create namespaces, run
  `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0` or grant the
  container namespace privileges. The extension includes this hint in the
  dependency prompt.

### macOS

- Uses the built-in `sandbox-exec` with a generated Seatbelt profile. No
  package installation is needed, so the dependency prompt does not appear.
- Read access uses the deny-then-allow model: `/Users` is denied and the
  project is carved back in.
- Network access is limited to the runtime's localhost proxy port.
- Homebrew paths (`/opt/homebrew/bin`, `/opt/homebrew/sbin`) are added to the
  sandboxed `PATH`.

### Windows (alpha)

- Uses the runtime's bundled `srt-win.exe`; no external binaries are needed.
- A one-time elevated setup is required:

  ```powershell
  npx @carderne/sandbox-runtime windows-install
  ```

  It creates the `srt-sandbox` local account and a Windows Filtering Platform
  (WFP) egress fence, and self-elevates with a UAC prompt. No logout is
  required. The extension's dependency prompt offers this command directly.
- Commands run as the dedicated `srt-sandbox` account:
  - filesystem access is granted or denied with NTFS ACLs,
  - all outbound connections are blocked by the WFP fence except loopback to
    the proxy port range,
  - the child gets an isolated `%USERPROFILE%` and `%TEMP%`.
- Because the child runs under a different user account, tools and config
  stored under your own profile (for example user-level Python/Node installs)
  may not be visible. Install them machine-wide or add the relevant paths to
  `allowRead`.
- The shell is resolved with Pi's `getShellConfig`, so Git Bash is used when
  available (Pi's bash tool requires it on Windows).
- Independent sandbox sessions are only supported on macOS and Linux; on
  Windows the extension uses the runtime's process-wide `SandboxManager`.
- The POSIX `/tmp` write entry is ignored on Windows; the isolated profile's
  temp directory is used instead.
- Windows support is marked alpha by the runtime; expect API and behavior
  changes.

### WSL

WSL2 follows the Linux path. WSL1 is unsupported because bubblewrap cannot run
there.

## Configuration

Global config: `~/.pi/agent/sandbox.json`
Project config: `<project>/.pi/sandbox.json` (trusted projects only)

See [`packages/sandbox/sandbox.json`](../packages/sandbox/sandbox.json) for a documented example. Project config
may only add filesystem entries that stay inside the project; `enabled`,
network policy, `environment`, `sandboxUserShell` and
`enableAccessRequestTool` are global-only. Built-in deny paths and globs cannot
be removed by a project config.

```json
{
  "enabled": true,
  "promptTimeoutSeconds": 600,
  "sandboxUserShell": true,
  "enableAccessRequestTool": false,
  "network": {
    "allowBashNetwork": false,
    "torSocksEndpoint": "tor://127.0.0.1:9050",
    "allowedDomains": [],
    "deniedDomains": []
  },
  "filesystem": {
    "allowRead": [".pi/skills/ethereum-access-layer"],
    "denyRead": [],
    "allowWrite": [".pi/skills/ethereum-access-layer", "/tmp"],
    "denyWrite": [".env", ".env.*", "*.pem", "*.key"]
  },
  "environment": {}
}
```

`torSocksEndpoint` is optional and global-only. When configured, approved
`curl` and other proxied HTTP/HTTPS requests pass through the sandbox proxy,
then a loopback HTTP bridge, then the local Tor SOCKS5 listener. The bridge
sends destination names to Tor for resolution. Startup checks the SOCKS5
handshake; failed Tor connections return an error instead of using direct
egress. A working SOCKS handshake cannot prove Tor has a usable circuit, so
each destination connection still needs to succeed through Tor.

To start a temporary Tor client and pass its SOCKS address to the sandbox,
run `packages/sandbox/scripts/with-tor.sh -- pi` from the repository root (replace `pi`
with the command that starts your Pi session). The script waits for Tor to
bootstrap, exports `SANDBOX_TOR_SOCKS_ENDPOINT`, and stops Tor when the session
ends. An explicit global `torSocksEndpoint` takes precedence over that variable.
Tor must be installed and on `PATH`.

Glob deny patterns are expanded to concrete paths before the sandbox starts,
because the Linux runtime accepts literal paths rather than globs.

### How glob denies are expanded

`denyRead`/`denyWrite` globs and the built-in secret globs are expanded before
the runtime starts:

- The walk starts at the project root and at every non-glob `allowRead` /
  `allowWrite` entry.
- Symlinks are not followed. `.git`, `node_modules`, `.cache` and `target` are
  skipped.
- Recursion stops at depth 10.
- Each root gets a budget of 1,024 visited directory entries, and the whole
  scan stops after 1,024 matches.
- When a budget is exhausted the scan stops silently. Literal credential paths
  are still denied, but a glob-only secret beyond the budget may not be masked.
  Add it as a literal `denyRead` entry or keep the project root scoped.

The runtime's own glob expansion is not used on Linux because it is unbounded
and can walk an entire home directory.

#### What can be missed

The budget is a safety valve: it keeps a `~` project root from freezing the
session, but a secret covered only by a glob can be missed if the walk stops
before reaching it. Starting Pi in `~` and exhausting the budget in `~/.local`,
`~/.config`, or `~/Downloads`, for example, can leave these unmasked:

```text
~/work/legacy-app/.env
~/Downloads/backup-private.key
~/projects/acme/credentials.json
~/vendor/old-service/id_rsa
~/scratch/prod.p12
```

Whether a specific file is skipped depends on filesystem directory order and
where the budget runs out. It is **not** guaranteed to be missed.

Literal credential paths do not rely on the scan and remain denied:

```text
~/.ssh/id_rsa
~/.aws/credentials
~/.kube/config
~/.gnupg/...
~/.azure/...
~/.docker/config.json
~/.config/gh/hosts.yml
~/.netrc
~/.npmrc
~/.pypirc
```

To protect a glob-only secret explicitly, add it as a literal `denyRead`
entry:

```json
{
  "filesystem": {
    "denyRead": [
      "~/work/legacy-app/.env",
      "~/Downloads/backup-private.key"
    ]
  }
}
```

Alternatively, keep the project root scoped instead of starting Pi at `~`.

## Commands and shortcuts

| Command | Description |
| --- | --- |
| `/sandbox` | Show status and the effective policy |
| `/sandbox-enable` | Enable the sandbox for this session |
| `/sandbox-disable` | Disable the sandbox for this session |
| `/sandbox-allow <domain\|read\|write> <value>` | Prompt to grant access |

- `--no-sandbox` disables the sandbox for the session.
- `Alt+S` toggles the sandbox.
- `sandbox_status` tool reports active state, runtime, policy and session
  grants.
- `sandbox_request_access` (when `enableAccessRequestTool` is true) lets the
  model request a filesystem path or host; it never bypasses hard-denied paths.

## Try it locally

The sandbox is part of this repository's single Pi plugin. No build step is
needed: `pi -e` loads the TypeScript extension directly. Run `make setup` (or
`npm ci`) once at the repository root for `@carderne/sandbox-runtime`.

```bash
# Point this at your checkout of this repository.
REPO_DIR=/path/to/this/repo
SANDBOX_DIR="$REPO_DIR/sandbox"

# One-time dependency install (from the lockfile).
cd "$REPO_DIR" && npm ci

# Use a scratch project so the default policy is easy to observe. Keep it out
# of /tmp: the default allowWrite covers /tmp (and so reads there), which would
# let the file tools through without the prompts described below.
mkdir -p ~/sandbox-demo && cd ~/sandbox-demo
printf 'SECRET=1\n' > .env
printf 'hello\n' > secret.txt

# Load the whole plugin (contact book, notifications, approval window, Decision Hook,
# audit, wallet bridge, sandbox).
# To load only the sandbox, use "$SANDBOX_DIR/index.ts".
pi -e "$REPO_DIR/index.ts"
```

You should see `🔒 sandbox` in the status area. If the dependency prompt
appears instead, `bubblewrap`/`socat` are missing or the Windows setup has not
been run.

**What the default policy allows.** Only `.pi/skills/ethereum-access-layer` is
in `allowRead`, and `allowWrite` adds only `/tmp` (write paths imply read, so
anything under `/tmp` is readable and writable without a prompt). So the skill and its source map are readable
by the file tools without asking. Every other path the file tools touch,
including `notes.txt`, `secret.txt`, the rest of `.pi/`, and the rest of the
project, prompts the human for a session-only grant. Bash can read the project
(see above), except the hard-denied files. Since write paths imply read access, project writes prompt
too. Only the built-in patterns are hard-denied and can never be granted:
`.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa`,
`id_ed25519`, `id_ecdsa`, `.secret`, `credentials`, the wallet's files
(`policy.key`, `ledger.jsonl`, `audit.jsonl`, `keystore.json`,
`RECOVERY-PHRASE.txt`, `signer.db`, `.demo/accounts.json`, the `.demo` and
`.demo.bak.*` wallet and signer folders, `~/.pi/wallet*`), and the credential
directories under your home. The runtime masks them (for example `.env`
appears as `/dev/null`), so reading one returns no content.

### 1. Blocked network

With the default `allowBashNetwork: false`, ask:

> Run `curl -sS https://example.com`

The command does not fail silently. You get a prompt like:

```
Sandbox: allow domain access to this network host?
example.com
Reason: network access from a bash command
Bash network is disabled in the global config. Approving enables it for the rest of this session only.

  1. Allow for this session only
  2. Abort (keep blocked)
```

Choosing **Allow for this session only** enables the proxy for the rest of the
session and runs the command. `/sandbox` then shows `Bash network: proxied`
and the domain under `Session grants`. A different host prompts again.

### 2. Read outside the allowlist

Ask:

> Read `/etc/hostname`

The prompt offers session, global and abort. Session approval lets the read
through and is remembered for the session.

### 3. Write outside the allowlist

Ask it to write into your home directory, or anywhere in the project outside
`.pi/skills/ethereum-access-layer`. The default `allowWrite` is
`[".pi/skills/ethereum-access-layer", "/tmp"]`, so those paths prompt.

### 4. Configured deny override

Add a project config that denies a file inside the project:

```bash
mkdir -p ~/sandbox-demo/.pi
cat > ~/sandbox-demo/.pi/sandbox.json <<'EOF'
{
  "filesystem": {
    "denyRead": ["secret.txt"]
  }
}
EOF
```

Restart so the trusted project config is loaded:

```bash
cd ~/sandbox-demo
pi -e "$REPO_DIR/index.ts" --approve
```

Now ask it to read `secret.txt`. You should get a **session-only** prompt
explaining that the path is denied by configuration. Approving overrides the
deny for this session and leaves the config unchanged.

Without this config, `secret.txt` is just a normal file inside the project:
bash can read it, and the file tools ask for an ordinary grant. If the project is not trusted, the project config is ignored and
`/sandbox` reports a warning; restart with `--approve` (or trust the project)
to load it.

### 5. Hard-denied secrets

Ask it to read `.env`. It is blocked with “protected secret path and cannot be
granted” and **no prompt** is shown. Built-in credential and key paths behave
the same way.

### 6. Missing runtime

On a machine with `bubblewrap`, use the automated test, which hides
`bwrap`/`socat`:

```bash
cd "$REPO_DIR"
node --test packages/sandbox/tests/blocked-runtime.test.ts
```

It checks that the dependency prompt is re-offered once on the first blocked
bash call, is not repeated for every command, and that choosing **Disable the
sandbox for this session** lets bash run unsandboxed.

### 7. Run it without `-e`

To load the extension automatically in future sessions:

```bash
pi install "$REPO_DIR"
pi list
# Remove with:
pi remove "$REPO_DIR"
```

`pi install` may keep its own copy. Use
`pi -e "$REPO_DIR/index.ts"` when you want to be sure you
are running the latest checkout, or remove and reinstall after pulling changes.

### 8. Moving the extension

`pi -e` loads the extension at session start. If you move the checkout (for
example after converting it to a submodule), restart Pi with the new path.
A session started from the old path keeps using the old runtime location, so
on Linux its sandboxed commands fail with `exit 127` because the bundled
`apply-seccomp` helper is no longer there.

## Limitations

- Network filtering is proxy-based. Programs that ignore proxy environment
  variables cannot reach the network because the runtime also unshares the
  network namespace on Linux, but the allowlist itself is enforced at the
  proxy.
- Unix socket access is restricted by the runtime's seccomp policy by default.
- Reads outside the allowed paths are hidden by the runtime; files that are
  explicitly denied (such as `.env`) are covered with an empty file, so a read
  returns no content rather than a permission error.
- Bash commands are not parsed for filesystem paths. A `cat` or `rm` targeting
  a blocked path fails inside the sandbox without a prompt; only explicit
  `read`/`write`/`edit`/`grep`/`find`/`ls` tool calls and network hosts can be
  prompted for ahead of time.
- Deny-glob discovery is bounded to 1,024 directory entries per root, so
  opening a very large tree (for example your home directory) cannot hang the
  session. When the budget trips, the extension emits a warning (visible in
  `sandbox_status` and the session UI). Literal credential paths are always
  denied; in an extremely large tree, a glob-only secret (`*.pem`, `.env`)
  beyond the bound may not be masked. Keep the project root scoped, or list
  important secrets as literal `denyRead` entries.
- System paths outside the home roots (`/etc`, `/opt`, `/srv`, `/usr/local`,
  `/var`) remain readable inside bash by design. Do not store secrets there;
  add an exact `denyRead` entry if a specific system file must be blocked.
- Filesystem changes apply to commands started after the change; already
  running processes keep their existing mounts.

## Development

```bash
npm install
npm test          # node --test tests/*.test.ts
npm run typecheck # tsc --noEmit
```

The integration test requires `bubblewrap` and `socat`; it skips automatically
when they are unavailable.
