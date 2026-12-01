#!/usr/bin/env python3
"""Sepolia (11155111) setup for `make demo`: the wallet on the real test network.

    make demo            # setup (Tor by default; respects tor.json), then Pi

Everything lives outside the repo, in one directory:
    ~/.pi/wallet/          public wallet, signed policy, networks, contacts, env.sh
    ~/.pi/wallet/signer/   shielded (Railgun) signer data
Older layouts (~/.pi/wallet-sepolia, ~/.pi/wallet-signer-sepolia,
~/.pi/wallet-signer) are moved into it on the next run; nothing is deleted
(see migrate_legacy).

The RPC is DEFAULT_SEPOLIA_RPC_URL unless you change it: RPC=<url> on `make
demo`, or /networks in Pi ("edit RPC"), which this setup keeps on later runs.
Private sends (private transfer, unshield, private swap) go through a Railgun
broadcaster found over Waku by default, so your 0x is not on them; Waku peers
see your IP address (Waku cannot go through Tor). BROADCAST=public_wallet on
`make demo` self-signs instead, which links your 0x. Shield always comes from
your 0x.
On a terminal it first asks about the wallet (wallet.ts + onboarding.ts):
create a new one or import your recovery phrase, or later continue, switch
the signing account, add an account or import a different wallet. Then it starts the x402
paid-API sellers (x402.ts) and signs a policy with Uniswap V2/V3, the
Chainlink ETH/USD feed, the vault and 7702 Delegation Framework once `make
deploy` put them on Sepolia (deployments.json), and the running sellers' payee.
Fund the 0x address from a Sepolia faucet: nothing is minted.
The wallet password is yours: on the first run you choose it (10+ characters),
afterwards you type it to unlock the wallet for setup. It is never generated
and never written to disk: child scripts get it over a one-shot loopback
socket with a single-use token (never in argv/env/an inherited fd), and Pi asks
for it again at every signature. One password protects the public keystore and
the Railgun signer. A wallet from an
older setup, whose password Pi generated into ~/.pi/wallet/password, is moved
to ~/.pi/wallet/legacy/<time>/ (nothing deleted) and a fresh wallet is made.
"""

from __future__ import annotations

import argparse
import getpass
import hmac
import http.client
import json
import os
import re
import secrets
import shlex
import shutil
import socket
import ssl
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from live_lib import (  # noqa: E402
    DEFAULT_SEPOLIA_RPC_URL,
    PROJECT_MCP,
    ROOT,
    SEPOLIA_USDC,
    SEPOLIA_WETH,
    DemoError,
    atomic_write,
    backup,
    ensure_dir,
    log,
    policy_hash,
    read_policy_key,
    sign_policy,
    warn,
)

CHAIN_ID = 11155111
# Official deployments on Sepolia (checked with eth_getCode).
# Uniswap V2 Router02 (also pinned in packages/wallet/src/shielded/tokens.ts).
UNISWAP_V2_ROUTER = "0xeE567Fe1712Faf6149d80dA1E6934E354124CfE3"
# Uniswap V3 SwapRouter02 and QuoterV2.
UNISWAP_V3_ROUTER = "0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E"
UNISWAP_V3_QUOTER = "0xEd1f6473345F45b75F8179591dd5bA1888cf2FB3"
# Chainlink ETH/USD aggregator (the signed `prices` entry is the fallback when stale).
CHAINLINK_ETH_USD = "0x694AA1769357215DE4FAC081bf1f309aDC325306"
ETH_PRICE_USD = "2000"
# Policies this script generated in earlier versions. A signed policy with one
# of these hashes was never edited by hand, so setup may replace it.
GENERATED_POLICY_HASHES_V1 = {"c160c85f0188366f93c023bfcc92110095768a2bb57e1f37fec8f0cfa1f87452"}
# The seller x402.ts spawns, and the account it pays (MERCHANT_LABEL in x402.ts).
SELLER_SCRIPT = ROOT / "packages" / "apis" / "src" / "server.mjs"
MERCHANT_LABEL = "x402 merchant"
ADDRESS_RE = re.compile(r"^0x[0-9a-fA-F]{40}$")


def live_paths(wallet_dir: Path, signer_dir: Path) -> dict[str, Path]:
    return {
        "wallet": wallet_dir,
        "signer": signer_dir,
        "env": wallet_dir / "env.sh",
        "policy": wallet_dir / "policy.json",
        "policy_key": wallet_dir / "policy.key",
        "networks": wallet_dir / "networks.json",
        "ledger": wallet_dir / "ledger.jsonl",
        "audit": wallet_dir / "audit.jsonl",
        "contacts": wallet_dir / "contacts.json",
        # Written by older setups only (a password Pi generated); retire_generated_password moves them.
        "password": wallet_dir / "password",
        "passphrase": wallet_dir / "signer.passphrase",
        "egress": wallet_dir / "egress.jsonl",
        # Hash of the policy this script last generated (see write_policy).
        "policy_generated": wallet_dir / "policy.generated.sha256",
        # Written by deploy.ts (vault, Delegation Framework); x402.ts writes
        # one x402-<endpoint>.json per running seller (see x402_states).
        "deployments": wallet_dir / "deployments.json",
        # Legacy plaintext phrase file written by older versions only.
        "recovery": wallet_dir / "RECOVERY-PHRASE.txt",
        # The wallet's public account list (packages/wallet/src/mcp/agent/accounts.ts).
        "accounts": wallet_dir / "wallets.json",
    }


def lock_holder(directory: Path) -> int | None:
    """The live pid in `directory`/wallet.lock (Pi's wallet server or pi-wallet), else None."""
    pid = read_json(directory / "wallet.lock").get("pid") if (directory / "wallet.lock").exists() else None
    if not isinstance(pid, int) or pid <= 0 or pid == os.getpid():
        return None
    try:
        os.kill(pid, 0)
    except PermissionError:
        return pid
    except OSError:
        return None
    return pid


def migrate_legacy(pi_home: Path, p: dict[str, Path]) -> list[str]:
    """Fold the older ~/.pi/wallet-* directories into the one wallet directory.

    - ~/.pi/wallet-sepolia + ~/.pi/wallet-signer-sepolia (the Sepolia demo
      before this layout) become ~/.pi/wallet + ~/.pi/wallet/signer. Whatever
      ~/.pi/wallet held before (an older wallet, with ~/.pi/wallet-signer) is
      archived in ~/.pi/wallet/legacy/<time>/.
    - Without a Sepolia demo directory, ~/.pi/wallet-signer belonged to
      ~/.pi/wallet, so it becomes ~/.pi/wallet/signer.
    Only renames: nothing is deleted or overwritten. Refuses while a wallet
    server or pi-wallet holds a signer lock. Returns "src -> dst" lines.
    """
    old_wallet, old_signer = pi_home / "wallet-sepolia", pi_home / "wallet-signer-sepolia"
    pre_signer = pi_home / "wallet-signer"
    if not any(path.exists() for path in (old_wallet, old_signer, pre_signer)):
        return []
    for directory in (old_signer, pre_signer, p["signer"]):
        pid = lock_holder(directory)
        if pid is not None:
            raise DemoError(
                f"{directory} is open in pid {pid} (Pi or pi-wallet). Quit it, then run this again: the wallet "
                f"directories are being merged into {p['wallet']} and must not change underneath a running wallet."
            )
    ensure_dir(p["wallet"])
    os.chmod(p["wallet"], 0o700)
    archive = p["wallet"] / "legacy" / time.strftime("%Y%m%d-%H%M%S")
    moves: list[str] = []

    def move(src: Path, dst: Path) -> None:
        if dst.exists():
            raise DemoError(f"cannot move {src} to {dst}: it already exists (nothing was overwritten)")
        dst.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        src.rename(dst)
        moves.append(f"{src} -> {dst}")

    if old_wallet.exists():
        # approval.json is the running Pi's bridge address, rewritten every start.
        for entry in sorted(p["wallet"].iterdir()):
            if entry.name not in ("legacy", "approval.json"):
                move(entry, archive / "wallet" / entry.name)
        if pre_signer.exists():
            move(pre_signer, archive / "wallet-signer")
        for entry in sorted(old_wallet.iterdir()):
            move(entry, p["wallet"] / entry.name)
        old_wallet.rmdir()
    elif pre_signer.exists():
        move(pre_signer, archive / "wallet-signer" if p["signer"].exists() else p["signer"])
    if old_signer.exists():
        if p["signer"].exists():
            move(p["signer"], archive / "signer")
        move(old_signer, p["signer"])
    return moves


def read_json(path: Path) -> dict:
    """A JSON object file, or {} when missing or malformed (with a warning)."""
    if not path.exists():
        return {}
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        warn(f"ignoring {path}: {error}")
        return {}
    if not isinstance(value, dict):
        warn(f"ignoring {path}: not a JSON object")
        return {}
    return value


def seller_command(pid: int) -> str | None:
    """The pid's command line: /proc on Linux, `ps` elsewhere (mirrors x402.ts).

    None when the identity cannot be established: fail closed, never signal or
    trust a pid whose command we cannot read.
    """
    try:
        return Path(f"/proc/{pid}/cmdline").read_bytes().replace(b"\0", b" ").decode(errors="replace")
    except OSError:
        pass
    try:
        out = subprocess.run(["ps", "-p", str(pid), "-o", "command="], capture_output=True, timeout=2, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if out.returncode != 0:
        return None
    text = out.stdout.decode(errors="replace").strip()
    return text or None


def is_our_seller(pid: int) -> bool:
    """The pid is still x402.ts's seller, not a reused pid (mirrors isOurSeller in x402.ts)."""
    command = seller_command(pid)
    if not command:
        return False
    script = {str(SELLER_SCRIPT), os.path.realpath(SELLER_SCRIPT)}
    return any(str(path) in command for path in script)


def x402_running(state: dict) -> bool:
    """The seller x402.ts started is still alive: pid alive, pid is the seller, port answers."""
    pid, port = state.get("pid"), state.get("port")
    if not isinstance(pid, int) or not isinstance(port, int):
        return False
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    if not is_our_seller(pid):
        return False
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=1):
            return True
    except OSError:
        return False


def wallet_accounts(p: dict[str, Path]) -> tuple[list[dict], str | None]:
    """The wallet's own public accounts (address, label, source) and the selected address."""
    data = read_json(p["accounts"])
    accounts = data.get("accounts")
    if not isinstance(accounts, list):
        return [], None
    valid = [a for a in accounts if isinstance(a, dict) and isinstance(a.get("address"), str) and ADDRESS_RE.match(a["address"])]
    selected = data.get("selected")
    return valid, selected if isinstance(selected, str) else None


def trusted_x402(p: dict[str, Path], state: dict) -> dict:
    """x402.json, only if it is provably this machine's live seller paying this wallet.

    Its payTo is signed into the policy's token-recipient allowlist and its url
    is exported to the agent, so a stale or planted file must not be trusted:
    the pid must still be the seller (cmdline), the url must be that seller's
    loopback port, and payTo must be this wallet's own "x402 merchant" account.
    """
    if not state:
        return {}

    def reject(reason: str) -> dict:
        warn(f"x402 stays off for this session: {reason}")
        return {}

    if not x402_running(state):
        return reject("the x402 seller is not running (make demo starts it)")
    name = state.get("endpoint", "weather")
    if state.get("chainId") != CHAIN_ID:
        return reject(f"the {name} seller is for chain {state.get('chainId')}, not Sepolia ({CHAIN_ID})")
    pay_to, url = state.get("payTo"), state.get("url")
    if not isinstance(pay_to, str) or not ADDRESS_RE.match(pay_to):
        return reject(f"the {name} seller has no valid payTo address")
    if not isinstance(url, str) or not url.startswith(f"http://127.0.0.1:{state['port']}/"):
        return reject(f"the {name} seller url is not the local seller on port {state['port']}")
    accounts, selected = wallet_accounts(p)
    merchant = next((a for a in accounts if a.get("label") == MERCHANT_LABEL and a.get("source") == "hd"), None)
    if merchant is None:
        return reject(f'no "{MERCHANT_LABEL}" account in {p["accounts"]} (make demo creates it)')
    if merchant["address"].lower() != pay_to.lower():
        return reject(f'payTo {pay_to} is not this wallet\'s "{MERCHANT_LABEL}" account {merchant["address"]}')
    if selected and selected.lower() == pay_to.lower():
        return reject("payTo is the signing account; payer and payee must differ")
    return state


def x402_states(p: dict[str, Path]) -> dict[str, dict]:
    """Every x402 seller state file x402.ts wrote (x402-<endpoint>.json), by endpoint name."""
    states: dict[str, dict] = {}
    for path in sorted(p["wallet"].glob("x402-*.json")):
        name = path.stem[len("x402-"):]
        if re.fullmatch(r"[a-z0-9-]+", name):
            state = read_json(path)
            if state:
                states[name] = {**state, "endpoint": name}
    return states


def trusted_sellers(p: dict[str, Path]) -> dict[str, dict]:
    """The running sellers trusted_x402 accepts, by endpoint; all must pay one merchant."""
    trusted = {name: state for name, state in x402_states(p).items() if trusted_x402(p, state)}
    payees = {state["payTo"].lower() for state in trusted.values()}
    if len(payees) > 1:
        warn("the x402 sellers pay different addresses; x402 stays off for this session")
        return {}
    return trusted


def trusted_deployments(p: dict[str, Path], deployments: dict) -> dict:
    """deployments.json, only if this wallet deployed it on Sepolia (deploy.ts records the deployer)."""
    if not deployments:
        return {}

    def reject(reason: str) -> dict:
        warn(f"ignoring {p['deployments']}: {reason}; the vault and Delegation Framework stay out of the policy")
        return {}

    if deployments.get("chainId") != CHAIN_ID:
        return reject(f"it is for chain {deployments.get('chainId')}, not Sepolia ({CHAIN_ID})")
    deployer = deployments.get("deployer")
    if not isinstance(deployer, str) or not ADDRESS_RE.match(deployer):
        return reject("it records no deployer address")
    accounts, _ = wallet_accounts(p)
    if deployer.lower() not in {a["address"].lower() for a in accounts}:
        return reject(f"deployer {deployer} is not one of this wallet's accounts")
    return deployments


def redact(url: str) -> str:
    """Host only: provider URLs carry the API key in the path or query."""
    parsed = urllib.parse.urlparse(url)
    if not parsed.hostname:
        return "<rpc>"
    port = f":{parsed.port}" if parsed.port else ""
    return f"{parsed.scheme}://{parsed.hostname}{port}/…"


def recv_exact(sock: socket.socket, size: int) -> bytes:
    data = b""
    while len(data) < size:
        chunk = sock.recv(size - len(data))
        if not chunk:
            raise DemoError("the Tor SOCKS proxy closed the connection")
        data += chunk
    return data


def socks_connect(socks: str, host: str, port: int, timeout: float) -> socket.socket:
    """A TCP connection to host:port through the SOCKS5 proxy `socks`, with the
    name resolved by Tor (SOCKS5h): no local DNS lookup leaks the RPC host."""
    proxy_host, _, proxy_port = socks.rpartition(":")
    try:
        sock = socket.create_connection((proxy_host.strip("[]") or "127.0.0.1", int(proxy_port)), timeout=timeout)
    except (OSError, ValueError) as error:
        raise DemoError(f"Tor SOCKS proxy {socks} is not reachable: {error}") from error
    try:
        sock.sendall(b"\x05\x01\x00")  # SOCKS5, one method: no authentication
        if recv_exact(sock, 2) != b"\x05\x00":
            raise DemoError(f"Tor SOCKS proxy {socks} refused the handshake")
        name = host.encode("idna")
        if not 0 < len(name) < 256:
            raise DemoError(f"cannot route {host!r} through Tor")
        sock.sendall(b"\x05\x01\x00\x03" + bytes([len(name)]) + name + port.to_bytes(2, "big"))
        reply = recv_exact(sock, 4)
        if reply[1] != 0:
            raise DemoError(f"Tor could not reach {host}:{port} (SOCKS error {reply[1]})")
        bound = {1: 4, 4: 16}.get(reply[3])
        recv_exact(sock, (recv_exact(sock, 1)[0] if bound is None else bound) + 2)
        return sock
    except BaseException:
        sock.close()
        raise


def post_via_tor(url: str, body: bytes, socks: str, timeout: float = 60) -> bytes:
    """POST `body` to `url` through Tor. Fails closed: never falls back to a direct connection."""
    parsed = urllib.parse.urlparse(url)
    host = parsed.hostname or ""
    secure = parsed.scheme == "https"
    port = parsed.port or (443 if secure else 80)
    sock = socks_connect(socks, host, port, timeout)
    if secure:
        sock = ssl.create_default_context().wrap_socket(sock, server_hostname=host)
    conn = http.client.HTTPConnection(host, port, timeout=timeout)
    conn.sock = sock  # already connected (and TLS-wrapped); http.client only frames the request
    try:
        path = (parsed.path or "/") + (f"?{parsed.query}" if parsed.query else "")
        conn.request("POST", path, body, {"content-type": "application/json", "user-agent": "pi-wallet-setup"})
        response = conn.getresponse()
        data = response.read()
        if response.status >= 400:
            raise DemoError(f"HTTP {response.status}")
        return data
    finally:
        conn.close()


def is_loopback(url: str) -> bool:
    return urllib.parse.urlparse(url).hostname in ("127.0.0.1", "localhost", "::1")


def rpc_call(url: str, method: str, params: list | None = None, socks: str | None = None) -> object:
    """One JSON-RPC call. With `socks` (make demo's Tor), through Tor; a local node stays direct."""
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params or []}).encode()
    try:
        if socks and not is_loopback(url):
            data = json.loads(post_via_tor(url, body, socks).decode())
        else:
            request = urllib.request.Request(
                url, data=body, headers={"content-type": "application/json", "user-agent": "pi-wallet-setup"}
            )
            with urllib.request.urlopen(request, timeout=15) as response:
                data = json.loads(response.read().decode())
    except (urllib.error.URLError, OSError, http.client.HTTPException, json.JSONDecodeError, DemoError) as error:
        via = " through Tor" if socks and not is_loopback(url) else ""
        hint = ""
        if via and str(error) in ("HTTP 401", "HTTP 403"):
            # Providers block some Tor exit nodes, and Tor reuses a circuit (one exit) for ~10 minutes.
            hint = (
                ". The RPC provider is refusing the Tor exit node in use. Restart Tor for new circuits "
                "(Linux: sudo systemctl restart tor; macOS: brew services restart tor) and run make demo again, "
                "or pick another RPC with RPC=<url> or /networks in Pi"
            )
        raise DemoError(f"RPC {redact(url)} did not answer {method}{via}: {error}{hint}") from error
    if not isinstance(data, dict) or "result" not in data:
        raise DemoError(f"RPC {redact(url)} returned an error for {method}: {data.get('error') if isinstance(data, dict) else data}")
    return data["result"]


def check_rpc(url: str, socks: str | None = None) -> None:
    parsed = urllib.parse.urlparse(url)
    local = parsed.hostname in ("127.0.0.1", "localhost", "::1")
    if parsed.scheme not in ("https", "http") or (parsed.scheme == "http" and not local):
        raise DemoError("the RPC URL must be https:// (or http://127.0.0.1 for your own node)")
    chain = int(str(rpc_call(url, "eth_chainId", socks=socks)), 16)
    if chain != CHAIN_ID:
        raise DemoError(f"RPC {redact(url)} is chain {chain}, not Sepolia ({CHAIN_ID})")
    block = int(str(rpc_call(url, "eth_blockNumber", socks=socks)), 16)
    log(f"RPC OK: {redact(url)} is Sepolia at block {block}{' (through Tor)' if socks else ''}")


def tor_up(socks: str) -> bool:
    host, _, port = socks.rpartition(":")
    try:
        with socket.create_connection((host or "127.0.0.1", int(port)), timeout=2):
            return True
    except (OSError, ValueError):
        return False


def agent_section(deployments: dict, x402: dict) -> dict:
    """Agent controls for Sepolia: official Uniswap V2/V3, Chainlink ETH/USD,
    plus the vault, Delegation Framework and x402 payee once they exist."""
    venues = [
        {"chainId": CHAIN_ID, "kind": "uniswap_v2", "name": "Uniswap V2", "address": UNISWAP_V2_ROUTER},
        {
            "chainId": CHAIN_ID,
            "kind": "uniswap_v3",
            "name": "Uniswap V3",
            "address": UNISWAP_V3_ROUTER,
            "quoter": UNISWAP_V3_QUOTER,
            "routerVersion": "02",
        },
    ]
    vault = deployments.get("vault")
    if isinstance(vault, str):
        venues.append({"chainId": CHAIN_ID, "kind": "erc4626", "name": "MockVault USDC", "address": vault})
    pay_to = x402.get("payTo")
    section: dict = {
        "mode": "guard",
        "allowlists": {"addresses": [], "tokenRecipients": [pay_to] if isinstance(pay_to, str) else []},
        # Covers the daily caps below (5 ETH + 5 WETH at $2000, 50k USDC).
        "outflow": {"windowHours": 24, "limitUsd": "70000"},
        "prices": {"ETH": ETH_PRICE_USD, "WETH": ETH_PRICE_USD, "USDC": "1"},
        "venues": venues,
        # Sepolia's feed updates about hourly; older than 2h falls back to `prices`.
        "priceFeeds": [{"chainId": CHAIN_ID, "symbol": "ETH", "address": CHAINLINK_ETH_USD, "maxAgeSeconds": 7200}],
        # Testnet pools are not priced like the feed, so the impact/TWAP checks
        # may refuse trades: that is the guard working.
        "tokenBuy": {
            "unlistedMaxUsd": "1000",
            "maxTaxPct": 5,
            "maxPriceImpactPct": 10,
            "twapSeconds": 1800,
            "maxTwapDeviationPct": 5,
        },
    }
    delegation = deployments.get("delegation")
    if isinstance(delegation, dict) and all(
        isinstance(delegation.get(key), str) for key in ("delegationManager", "statelessDeleGator")
    ) and isinstance(delegation.get("enforcers"), dict):
        section["delegation"] = {
            "chainId": CHAIN_ID,
            "delegationManager": delegation["delegationManager"],
            "statelessDeleGator": delegation["statelessDeleGator"],
            "enforcers": delegation["enforcers"],
        }
    return section


def live_policy(deployments: dict | None = None, x402: dict | None = None) -> dict:
    """Roomy caps for live Sepolia test funds (they bound a mistake, not normal use);
    every payment still asks for human approval (autoApproveBelowWei is 0)."""
    return {
        "version": 1,
        "chains": [CHAIN_ID],
        "perTxCapWei": str(10**18),  # 1 ETH (the wallet's built-in default)
        "dailyCapWei": str(5 * 10**18),  # 5 ETH
        "feeCapWei": str(5 * 10**16),  # 0.05 ETH: Sepolia gas spikes, Railgun shield/unshield
        "tokens": [
            {
                "chainId": CHAIN_ID,
                "address": SEPOLIA_USDC,
                "symbol": "USDC",
                "decimals": 6,
                "maxPerTx": str(10_000 * 10**6),  # 10,000 USDC
                "maxDaily": str(50_000 * 10**6),  # 50,000 USDC
            },
            {
                "chainId": CHAIN_ID,
                "address": SEPOLIA_WETH,
                "symbol": "WETH",
                "decimals": 18,
                "maxPerTx": str(10**18),  # 1 WETH
                "maxDaily": str(5 * 10**18),  # 5 WETH
            },
        ],
        "autoApproveBelowWei": "0",
        "sessions": [],
        "disclosure": {
            "showBalanceToModel": True,
            "showHistoryToModel": True,
            "maskAddressesInToolOutput": False,
            "fetchAvatars": False,
        },
        "agent": agent_section(deployments or {}, x402 or {}),
    }


def write_policy(p: dict[str, Path], policy: dict, refresh: bool = False) -> str:
    """Sign and write `policy`, unless the existing signed policy was edited by hand.

    A policy this script generated (its hash is in policy.generated.sha256, or in
    GENERATED_POLICY_HASHES_V1) is replaced when the generated content changes, e.g.
    after running the deployment helper. A validly signed policy with any other hash was edited
    by the user and is kept, with a warning, unless `refresh` (REFRESH_POLICY=1):
    then it is backed up and replaced.
    """
    key_hex = read_policy_key(p["policy_key"])
    new_hash = policy_hash(policy)
    if p["policy"].exists():
        try:
            wrapper = json.loads(p["policy"].read_text(encoding="utf-8"))
            existing, mac = wrapper.get("policy"), wrapper.get("mac")
            signed = (
                isinstance(existing, dict)
                and isinstance(mac, str)
                and hmac.compare_digest(mac, sign_policy(existing, key_hex))
            )
        except (OSError, json.JSONDecodeError, AttributeError):
            existing, signed = None, False
        if signed:
            current = policy_hash(existing)
            if current == new_hash:
                log("Policy already current; keeping the existing signed file.")
                atomic_write(p["policy_generated"], f"{new_hash}\n", 0o600)
                return current
            stamp = p["policy_generated"].read_text(encoding="utf-8").strip() if p["policy_generated"].exists() else ""
            generated = current == stamp or current in GENERATED_POLICY_HASHES_V1
            if not generated and not refresh:
                warn(
                    f"{p['policy']} was edited by hand, so it was kept as is (new venues, feeds or deployments "
                    "are not in it). Run with REFRESH_POLICY=1 to replace it (a backup is kept)."
                )
                return current
        backup(p["policy"], "replaced-by-live-setup")
    mac = sign_policy(policy, key_hex)
    atomic_write(p["policy"], f"{json.dumps({'mac': mac, 'policy': policy}, indent=2)}\n", 0o600)
    atomic_write(p["policy_generated"], f"{new_hash}\n", 0o600)
    log(f"Signed a new live policy ({new_hash[:12]}…).")
    return new_hash


MIN_PASSWORD_LENGTH = 10
PASSWORD_ATTEMPTS = 3
# wallet.ts exits with this when the password does not decrypt the wallet.
WRONG_PASSWORD_EXIT = 3
# The wallet a generated password protected: moved aside together with it.
GENERATED_WALLET_FILES = (
    "password", "signer.passphrase", "keystore.json", "wallets.json", "imported", "key",
    "RECOVERY-PHRASE.txt", "signer",
)


def retire_generated_password(p: dict[str, Path]) -> list[str]:
    """Older setups generated the wallet password (and the Railgun passphrase)
    into 0600 files, so the user never chose it. Start fresh: move that wallet
    and its password files into <wallet>/legacy/<time>/ (nothing is deleted;
    the old test funds stay recoverable from there). Returns "src -> dst" lines.
    """
    if not p["password"].exists() and not p["passphrase"].exists():
        return []
    for directory in (p["signer"], p["wallet"]):
        pid = lock_holder(directory)
        if pid is not None:
            raise DemoError(
                f"{directory} is open in pid {pid} (Pi or pi-wallet). Quit it, then run this again: the wallet "
                "with the generated password is being moved aside."
            )
    archive = p["wallet"] / "legacy" / time.strftime("%Y%m%d-%H%M%S")
    moves: list[str] = []
    names = {name: p["wallet"] / name for name in GENERATED_WALLET_FILES}
    names["signer"] = p["signer"]
    for name, src in names.items():
        for path in sorted(src.parent.glob(src.name + "*")) if name == "keystore.json" else [src]:
            if not path.exists():
                continue
            dst = archive / ("signer" if name == "signer" else path.name)
            if dst.exists():
                raise DemoError(f"cannot move {path} to {dst}: it already exists (nothing was overwritten)")
            dst.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            path.rename(dst)
            moves.append(f"{path} -> {dst}")
    return moves


def wallet_exists(p: dict[str, Path]) -> bool:
    """Is there an encrypted wallet already (so the user types, not chooses, the password)?"""
    return p["wallet"].joinpath("keystore.json").exists() or p["wallet"].joinpath("imported").exists()


def ask_password(p: dict[str, Path], error: str | None = None) -> str:
    """The user's wallet password from the terminal (hidden). Never stored."""
    if not (sys.stdin.isatty() and sys.stderr.isatty()):
        raise DemoError(
            "make demo needs a terminal: it asks you for your wallet password (it is never generated or stored)."
        )
    if error:
        warn(error)
    if wallet_exists(p):
        return getpass.getpass("Wallet password: ", stream=sys.stderr)
    log("Choose a wallet password. It protects your wallet and your private (Railgun) signer;")
    log("Pi asks for it at every payment or signature. It is not stored anywhere: do not lose it.")
    for _ in range(PASSWORD_ATTEMPTS):
        password = getpass.getpass(f"New wallet password ({MIN_PASSWORD_LENGTH}+ characters): ", stream=sys.stderr)
        if len(password) < MIN_PASSWORD_LENGTH:
            warn(f"the password must be at least {MIN_PASSWORD_LENGTH} characters")
            continue
        if getpass.getpass("Repeat the password: ", stream=sys.stderr) != password:
            warn("the passwords did not match")
            continue
        return password
    raise DemoError("no wallet password chosen")


def saved_tor_preference(wallet_dir: Path) -> bool | None:
    """The shared TypeScript/Pi Tor preference, or None before the user chooses."""
    path = wallet_dir / "tor.json"
    if not path.exists():
        return None
    if os.name != "nt" and path.stat().st_mode & 0o077:
        raise DemoError(f"{path} must be private; run chmod 600 {path}")
    value = read_json(path)
    if value.get("version") != 1 or not isinstance(value.get("enabled"), bool):
        raise DemoError(f"{path} is not a valid Tor preference file")
    return value["enabled"]


BROADCAST_MODES = ("waku", "public_wallet")


def env_values(p: dict[str, Path], rpc: str, tor: bool, socks: str, broadcast: str = "waku") -> dict[str, str]:
    if broadcast not in BROADCAST_MODES:
        raise DemoError(f"BROADCAST must be one of {', '.join(BROADCAST_MODES)}, not {broadcast!r}")
    values = {
        "WALLET_DIR": str(p["wallet"]),
        "WALLET_POLICY_FILE": str(p["policy"]),
        "WALLET_POLICY_KEY_FILE": str(p["policy_key"]),
        "WALLET_NETWORKS_FILE": str(p["networks"]),
        "WALLET_LEDGER_FILE": str(p["ledger"]),
        "WALLET_AUDIT_FILE": str(p["audit"]),
        "CONTACTBOOK_FILE": str(p["contacts"]),
        "EVM_RPC_URL": rpc,
        "EVM_CHAIN_ID": str(CHAIN_ID),
        "WALLET_APPROVAL_MODE": "auto",
        "WALLET_NOTIFICATIONS": "0",
        "EGRESS_ENABLED": "1",
        "EGRESS_LOG_FILE": str(p["egress"]),
        # Pi writes the approval bridge address here and the wallet server reads it.
        "WALLET_APPROVAL_BRIDGE": str(p["wallet"] / "approval.json"),
        # Shielded signer on the real Railgun deployment on Sepolia.
        # The signer remains configured so turning Tor back on only needs a
        # restart. WALLET_TOR=0 makes every shielded entry point fail closed.
        "WALLET_SIGNER_ENABLED": "1",
        "WALLET_SHIELDED_BACKEND": "railgun",
        "WALLET_SIGNER_DIR": str(p["signer"]),
        # No password or passphrase file: Pi asks the user for their password.
        "WALLET_SIGNER_CHAIN_ID": str(CHAIN_ID),
        "WALLET_SIGNER_RPC_URLS": rpc,
        # waku: a Railgun broadcaster signs private sends (no fallback to self-signing).
        # public_wallet: your 0x signs and pays gas, which links it to them.
        "WALLET_SIGNER_BROADCAST": broadcast,
        "WALLET_SIGNER_POI": "real",  # real POI nodes
    }
    if tor:
        values.update({
            "WALLET_SIGNER_TOR_MODE": "system",
            "WALLET_SIGNER_TOR_SOCKS": socks,
            # Public RPC, Uniswap, x402 and POI requests go through Tor too.
            "WALLET_TOR": "1",
            "WALLET_TOR_SOCKS": socks,
            # The agent's sandboxed network access goes through Tor as well.
            "SANDBOX_TOR_SOCKS_ENDPOINT": f"tor://{socks}",
        })
        if broadcast == "waku":
            # Waku is raw libp2p and cannot go through Tor: allow it next to Tor,
            # knowing Waku peers see your IP address (not your 0x).
            values["WALLET_SIGNER_WAKU_DIRECT"] = "1"
    else:
        # Public-wallet direct mode. Shielded operations stay disabled rather
        # than using the old developer break-glass direct path.
        values["WALLET_TOR"] = "0"
    return values


# Variables older setups (the retired Anvil fork demo) exported; a shell that
# sourced one of those env files is cleaned up by this one.
STALE_VARS = (
    "WALLET_SIGNER_POI_NODES WALLET_SIGNER_SWAP_ROUTER WALLET_SIGNER_SIM_RPC WALLET_KEYSTORE_SCRYPT_N "
    "WALLET_SIGNER_DEVNET_ESCROW_KEY WALLET_SIGNER_DEVNET_CONTRACTS WALLET_KEY_FILE WALLET_POLICY_KEY "
    "WALLET_DEMO_MEME WALLET_DEMO_TRAP WALLET_DEMO_TAX WALLET_PASS WALLET_SIGNER_PASS WALLET_KEY "
    # Generated-password files of older setups: the user's password is asked for instead.
    "WALLET_PASSWORD_FILE WALLET_SIGNER_PASSPHRASE_FILE WALLET_SIGNER_DEMO"
)
OPTIONAL_VARS = (
    "WALLET_X402_DEMO_URL", "WALLET_X402_BLOGS_URL", "WALLET_X402_ENDPOINTS",
    "WALLET_SIGNER_TOR_BREAKGLASS", "WALLET_SIGNER_TOR_MODE", "WALLET_SIGNER_TOR_SOCKS",
    "WALLET_TOR", "WALLET_TOR_SOCKS", "SANDBOX_TOR_SOCKS_ENDPOINT", "WALLET_SIGNER_WAKU_DIRECT",
)


def write_env(p: dict[str, Path], values: dict[str, str]) -> None:
    lines = ["# Generated by packages/wallet/scripts/live/live.py (Sepolia). Contains your RPC URL: keep private.", "set -a"]
    lines.extend(f"export {key}={shlex.quote(value)}" for key, value in values.items())
    lines.append(f"unset {STALE_VARS}")
    missing = [key for key in OPTIONAL_VARS if key not in values]
    if missing:
        lines.append(f"unset {' '.join(missing)}")
    lines.append("set +a")
    atomic_write(p["env"], "\n".join(lines) + "\n", 0o600)


def zkapi_mcp_entry(zkapi_home: Path) -> dict | None:
    """Pi's `zkapi` MCP entry (zkapi-clientd's own stdio adapter), or None without a built client profile.

    The adapter attaches to the running `zkapi-clientd serve` (started by packages/zkapi/scripts/operator.mjs up);
    it never starts, funds or configures it. 660 s: a delegation is bounded at 10 minutes, the adapter at 11.
    """
    binary = zkapi_home / "bin" / "zkapi-clientd"
    client = zkapi_home / "client"
    if not binary.is_file() or not (client / "config.json").is_file():
        return None
    return {"command": str(binary), "args": ["--config-dir", str(client), "mcp"], "timeout": 660}


def zkapi_summary(zkapi_home: Path) -> str:
    """One banner line: the note balance from the client's read-only status, or what is missing."""
    binary = zkapi_home / "bin" / "zkapi-clientd"
    if not (zkapi_home / "operator" / "deployment.json").is_file():
        return "not deployed (make zkapi-deploy)"
    if zkapi_mcp_entry(zkapi_home) is None:
        return "client not configured (make zkapi-build, make zkapi-client-config)"
    try:
        out = subprocess.run(
            [str(binary), "--config-dir", str(zkapi_home / "client"), "withdraw", "--allow-expensive-gas=false"],
            capture_output=True, text=True, timeout=90, check=False,
        ).stdout
    except (OSError, subprocess.TimeoutExpired):
        out = ""
    balance = re.search(r"^Private balance: ([0-9.]+) ETH$", out, re.M)
    budget = os.environ.get("ZKAPI_SESSION_BUDGET_USD", "1")
    note = f"note balance {balance.group(1)} ETH" if balance else "note balance unknown (is zkapi-clientd serve running?)"
    return f"{note}; session budget ${budget} (/zkapi budget); fund with /zkapi fund <eth>"


def write_mcp(values: dict[str, str], zkapi: dict | None = None) -> None:
    """Point Pi's project MCP entry `pi-wallet` at the Sepolia wallet; add or remove the `zkapi` entry."""
    entry = {
        "command": "node",
        "args": [str(ROOT / "packages" / "wallet" / "src" / "mcp" / "server.ts")],
        "timeout": 180,
        "env": values,
    }
    servers: dict = {}
    if PROJECT_MCP.exists():
        try:
            existing = json.loads(PROJECT_MCP.read_text(encoding="utf-8"))
            if isinstance(existing, dict) and isinstance(existing.get("mcpServers"), dict):
                servers = dict(existing["mcpServers"])
        except json.JSONDecodeError:
            backup(PROJECT_MCP, "invalid-mcp")
    servers["pi-wallet"] = entry
    if zkapi is not None:
        servers["zkapi"] = zkapi
    else:
        # Without --zkapi (make demo ZKAPI=0) the paid tool is removed again.
        servers.pop("zkapi", None)
    ensure_dir(PROJECT_MCP.parent)
    atomic_write(PROJECT_MCP, f"{json.dumps({'mcpServers': servers}, indent=2)}\n", 0o600)


def read_env(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("export ") and "=" in line:
            key, _, raw = line[len("export "):].partition("=")
            parsed = shlex.split(raw)
            values[key] = parsed[0] if parsed else ""
    return values


def networks_rpc(p: dict[str, Path]) -> str:
    """The Sepolia RPC in networks.json (where /networks "edit RPC" writes), or ""."""
    networks = read_json(p["networks"]).get("networks")
    if not isinstance(networks, list):
        return ""
    for entry in networks:
        if isinstance(entry, dict) and entry.get("chainId") == CHAIN_ID and isinstance(entry.get("rpcUrl"), str):
            return entry["rpcUrl"].strip()
    return ""


def resolve_rpc(p: dict[str, Path], explicit: str | None) -> tuple[str, str]:
    """(rpc, source): RPC=<url>, else the networks.json Sepolia entry, else the default."""
    if explicit and explicit.strip():
        return explicit.strip(), "RPC="
    configured = networks_rpc(p)
    if configured:
        return configured, f"{p['networks']} (/networks)"
    return DEFAULT_SEPOLIA_RPC_URL, "default"


def write_networks(p: dict[str, Path], rpc: str) -> None:
    """Create networks.json, or set its Sepolia RPC; other networks and the active choice are kept."""
    data = read_json(p["networks"])
    networks = data.get("networks") if isinstance(data.get("networks"), list) else []
    entries = [entry for entry in networks if isinstance(entry, dict)]
    sepolia = next((entry for entry in entries if entry.get("chainId") == CHAIN_ID), None)
    if sepolia is None:
        entries.insert(0, {"name": "Sepolia", "chainId": CHAIN_ID, "rpcUrl": rpc, "nativeSymbol": "ETH"})
    else:
        sepolia["rpcUrl"] = rpc
    active = data.get("activeChainId")
    if not isinstance(active, int) or not any(entry.get("chainId") == active for entry in entries):
        active = CHAIN_ID
    atomic_write(p["networks"], f"{json.dumps({'activeChainId': active, 'networks': entries}, indent=2)}\n", 0o600)


def _serve_password(listener: socket.socket, password: str, token: str) -> None:
    """Answer one authenticated request from the Node child, then close the socket.

    A stray local connection with the wrong token is ignored so it cannot deny
    the real child the password; only a matching token gets it."""
    deadline = time.monotonic() + 120
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return
        listener.settimeout(remaining)
        try:
            conn, _ = listener.accept()
        except (socket.timeout, OSError):
            return
        with conn:
            conn.settimeout(15)
            try:
                offered = b""
                while b"\n" not in offered and len(offered) < 256:
                    part = conn.recv(256 - len(offered))
                    if not part:
                        break
                    offered += part
                if hmac.compare_digest(offered.decode("utf-8", "replace").strip(), token):
                    conn.sendall(password.encode("utf-8"))
                    return
            except OSError:
                return


def run_node_script(
    script: str, args: list[str], env: dict[str, str], timeout: int, terminal: bool = False,
    password: str | None = None,
) -> subprocess.CompletedProcess[str]:
    """Runs a live script; stdout is captured. `terminal`: stderr (and stdin) stay
    on this terminal, so the script can ask questions. `password`: handed to the
    child over a one-shot loopback socket. The password itself is never in argv,
    an env var, an inherited fd or a file; only a random single-use token is in
    the env. Unlike inherited fds, this works on Windows too."""
    if not (ROOT / "node_modules" / "tsx").exists():
        raise DemoError("node_modules is missing; run `make setup` first")
    node = shutil.which("node")
    if not node:
        raise DemoError("node is not on PATH; run `nvm use` (Node 22.18+)")
    stale = {"WALLET_PASSWORD_FD", "WALLET_PASSWORD_ADDR", "WALLET_PASSWORD_TOKEN"}
    env = {key: value for key, value in env.items() if key not in stale}
    listener = None
    server = None
    if password is not None:
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        token = secrets.token_hex(16)
        env["WALLET_PASSWORD_ADDR"] = f"127.0.0.1:{listener.getsockname()[1]}"
        env["WALLET_PASSWORD_TOKEN"] = token
        server = threading.Thread(target=_serve_password, args=(listener, password, token), daemon=True)
        server.start()
    try:
        # Node with the tsx loader directly: no extra wrapper process.
        return subprocess.run(
            [node, "--import", "tsx", str(ROOT / "packages" / "wallet" / "scripts" / "live" / script), *args],
            cwd=str(ROOT), env=env, stdout=subprocess.PIPE, stderr=None if terminal else subprocess.PIPE,
            text=True, timeout=timeout, check=False,
        )
    except subprocess.TimeoutExpired as error:
        raise DemoError(f"{script} timed out after {timeout}s") from error
    finally:
        if server is not None:
            server.join(timeout=2)
        if listener is not None:
            listener.close()


def ensure_wallet(values: dict[str, str], phrase_file: str | None, p: dict[str, Path]) -> tuple[dict, str]:
    """Create, import or reuse the wallet (wallet.ts; on a terminal it asks which)
    under the password the user types here. Returns (result, password)."""
    env = {**os.environ, **values}
    if phrase_file:
        env["WALLET_PHRASE_FILE"] = phrase_file
    error = None
    for _ in range(PASSWORD_ATTEMPTS):
        password = ask_password(p, error)
        result = run_node_script("wallet.ts", [], env, timeout=1800, terminal=True, password=password)
        if result.returncode != WRONG_PASSWORD_EXIT:
            break
        error = "wrong wallet password"
    else:
        raise DemoError(f"wrong wallet password {PASSWORD_ATTEMPTS} times")
    if result.returncode != 0:
        raise DemoError(f"creating the wallet failed (exit {result.returncode})")
    try:
        return json.loads(result.stdout.strip().splitlines()[-1]), password
    except (IndexError, json.JSONDecodeError) as error:
        raise DemoError(f"wallet.ts printed no result: {result.stdout.strip()}") from error


def start_sellers(values: dict[str, str], password: str) -> None:
    """Start the x402 paid-API sellers; a failure only turns x402 off for the session.
    The merchant account's key is decrypted with the user's password (loopback socket, not file)."""
    result = run_node_script("x402.ts", ["start"], {**os.environ, **values}, timeout=120, password=password)
    for line in (result.stdout + result.stderr).strip().splitlines():
        log(f"  {line}")
    if result.returncode != 0:
        warn("the x402 sellers did not start; x402 stays off for this session")


def hex_balance(rpc: str, method: str, params: list, socks: str | None = None) -> int | None:
    try:
        value = rpc_call(rpc, method, params, socks)
        return int(str(value), 16) if isinstance(value, str) and value not in ("", "0x") else 0
    except (DemoError, ValueError):
        return None


def balances(rpc: str, address: str, socks: str | None = None) -> tuple[int | None, int | None]:
    eth = hex_balance(rpc, "eth_getBalance", [address, "latest"], socks)
    data = "0x70a08231" + address[2:].lower().rjust(64, "0")
    usdc = hex_balance(rpc, "eth_call", [{"to": SEPOLIA_USDC, "data": data}, "latest"], socks)
    return eth, usdc


def cmd_setup(args: argparse.Namespace) -> None:
    wallet_dir = Path(args.wallet_dir).expanduser()
    p = live_paths(wallet_dir, Path(args.signer_dir).expanduser() if args.signer_dir else wallet_dir / "signer")
    rpc, source = resolve_rpc(p, args.rpc)

    # Tor first: even the RPC check and the balance lookup (which name your
    # address) go through it, so nothing reaches the RPC before Tor is up.
    tor = not args.no_tor
    saved_tor = saved_tor_preference(wallet_dir)
    if not args.no_tor and saved_tor is not None:
        tor = saved_tor
    if tor and not tor_up(args.tor_socks):
        raise DemoError(
            f"Tor is not listening on {args.tor_socks}. `make demo` sends the signer's and the wallet's "
            "traffic through Tor and fails closed without it. Start it (Linux: sudo apt install tor && "
            "sudo systemctl start tor; macOS: brew install tor && brew services start tor; or "
            "`bash packages/wallet/scripts/tor.sh up`)."
        )
    socks = args.tor_socks if tor else None
    check_rpc(rpc, socks)

    # Only the default layout has older siblings to fold in; a custom --wallet-dir is left alone.
    if args.migrate and p["wallet"] == Path.home() / ".pi" / "wallet":
        moves = migrate_legacy(p["wallet"].parent, p)
        if moves:
            log(f"Moved the older wallet directories into {p['wallet']} (nothing deleted):")
            for line in moves:
                log(f"  {line}")
    ensure_dir(p["wallet"])
    os.chmod(p["wallet"], 0o700)
    retired = retire_generated_password(p)
    if retired:
        # The old sellers settle with the retired merchant key: stop them (no password needed).
        run_node_script("x402.ts", ["stop"], {**os.environ, **env_values(p, rpc, tor, args.tor_socks, args.broadcast)}, timeout=60)
        log("Your wallet was protected by a password Pi generated, not one you chose. It was moved aside")
        log("(nothing deleted; the old test funds stay recoverable from there) and a fresh wallet is made:")
        for line in retired:
            log(f"  {line}")
    if source != f"{p['networks']} (/networks)" or not p["networks"].exists():
        write_networks(p, rpc)
    if not p["contacts"].exists():
        atomic_write(p["contacts"], "[]\n", 0o600)

    values = env_values(p, rpc, tor, args.tor_socks, args.broadcast)
    # The wallet and seller scripts read the env file's values.
    write_env(p, values)
    wallet, password = ensure_wallet(values, args.wallet_phrase, p)
    if not args.no_x402:
        start_sellers(values, password)
    del password

    deployments = trusted_deployments(p, read_json(p["deployments"]))
    sellers = trusted_sellers(p)
    payee = next(iter(sellers.values()))["payTo"] if sellers else None
    policy_id = write_policy(p, live_policy(deployments, {"payTo": payee} if payee else {}), refresh=args.refresh_policy)
    if sellers:
        urls = {name: state["url"] for name, state in sellers.items()}
        values["WALLET_X402_ENDPOINTS"] = json.dumps(urls, separators=(",", ":"))
        if "weather" in urls:
            values["WALLET_X402_DEMO_URL"] = urls["weather"]
        if "blogs" in urls:
            values["WALLET_X402_BLOGS_URL"] = urls["blogs"]
    write_env(p, values)
    zkapi_home = Path(args.zkapi_home).expanduser() if args.zkapi else None
    zkapi_entry = zkapi_mcp_entry(zkapi_home) if zkapi_home else None
    write_mcp(values, zkapi_entry)

    address = wallet.get("signing") or wallet.get("address", "")
    eth, usdc = balances(rpc, address, socks) if address else (None, None)
    log("")
    log(f"=== Sepolia wallet ({'Tor ON' if tor else 'no Tor'}) ===")
    log(f"RPC:      {redact(rpc)} (chain {CHAIN_ID}; from {source}; change it with /networks in Pi)")
    log(f"Tor:      {'on, ' + args.tor_socks if tor else 'off (direct script invocation only)'}")
    if not tor:
        log("Broadcast: none (private Railgun sends are off without Tor)")
    elif args.broadcast == "waku":
        log("Broadcast: waku (a Railgun broadcaster sends private transfers, unshields and swaps: your 0x is not on")
        log("           them; the fee is paid in the sent token, so shield some WETH or USDC first. Waku peers see")
        log("           your IP address, not your 0x: Waku cannot go through Tor. No broadcaster = the send fails,")
        log("           never self-signed. Shield is always from your 0x. BROADCAST=public_wallet to self-sign.)")
    else:
        log("Broadcast: public_wallet (self-signed: your 0x pays gas and is linked to private sends)")
    state = " (imported)" if wallet.get("imported") else " (new)" if wallet.get("created") else ""
    log(f"Wallet:   {address}{state} (signing; switch it with /wallets in Pi or on the next make demo)")
    if wallet.get("railgunAddress"):
        log(f"Private:  {wallet['railgunAddress'][:24]}... (Railgun, real ZK proofs)")
    if wallet.get("created") and not wallet.get("imported"):
        log("Phrase:   encrypted only; export it from /wallets and keep an offline backup")
    log(f"Balance:  {format_units(eth, 18)} ETH, {format_units(usdc, 6)} USDC")
    log(f"Policy:   {p['policy']} (sha256 {policy_id[:12]}…)")
    log(f"Venues:   Uniswap V2 + V3{', MockVault' if deployments.get('vault') else ''}; Chainlink ETH/USD feed")
    delegation = deployments.get("delegation")
    manager = delegation.get("delegationManager") if isinstance(delegation, dict) else None
    log(f"7702:     {'Delegation Framework ' + manager if isinstance(manager, str) else 'not deployed (optional deployment helper)'}")
    if sellers:
        for name, state in sellers.items():
            log(f"x402:     {name}: {state['url']} (0.01 USDC per request, paid to {state['payTo']})")
    else:
        log("x402:     off")
    if zkapi_home:
        log(f"zkAPI:    {zkapi_summary(zkapi_home)}")
        if zkapi_entry is None:
            log("          (the zkapi MCP server is not added until the client is configured)")
    log(f"Pi MCP:   {PROJECT_MCP}")
    log(f"Env:      {p['env']}")
    if address and (not eth or not usdc):
        log("")
        log("Fund the wallet (test funds):")
        if not eth:
            log(f"  ETH:  a Sepolia faucet, e.g. https://cloud.google.com/application/web3/faucet/ethereum/sepolia -> {address}")
        if not usdc:
            log(f"  USDC: https://faucet.circle.com (Ethereum Sepolia) -> {address}")
    log("")
    log("Optional: npx tsx packages/wallet/scripts/live/deploy.ts (vault + 7702 Delegation Framework, asks first)")


def format_units(value: int | None, decimals: int) -> str:
    if value is None:
        return "?"
    whole, frac = divmod(value, 10**decimals)
    text = f"{whole}.{str(frac).rjust(decimals, '0')[:6]}".rstrip("0").rstrip(".")
    return text or "0"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    setup = sub.add_parser("setup", help="create the wallet, start x402, write the env, networks, signed policy and Pi MCP entry")
    setup.add_argument("--rpc", help="Sepolia RPC URL (default: the networks.json Sepolia entry, else the built-in default)")
    setup.add_argument("--wallet-dir", default="~/.pi/wallet")
    setup.add_argument("--signer-dir", help="shielded signer data (default: <wallet-dir>/signer)")
    setup.add_argument(
        "--no-migrate", dest="migrate", action="store_false",
        help="leave older ~/.pi/wallet-sepolia, wallet-signer-sepolia and wallet-signer directories alone",
    )
    setup.add_argument("--no-tor", action="store_true", help="direct RPC for internal testing; without it Tor is required")
    setup.add_argument("--tor-socks", default="127.0.0.1:9050")
    setup.add_argument(
        "--broadcast", choices=BROADCAST_MODES, default="waku",
        help="how private sends leave: waku (a Railgun broadcaster; Waku peers see your IP) or public_wallet (self-signed; links your 0x)",
    )
    setup.add_argument("--wallet-phrase", help="first run only: import this recovery phrase (0600 file) instead of generating one")
    setup.add_argument("--no-x402", action="store_true", help="do not start the x402 paid-API sellers")
    setup.add_argument(
        "--refresh-policy", action="store_true",
        help="replace a hand-edited signed policy with the generated one (a backup is kept)",
    )
    setup.add_argument("--zkapi", action="store_true", help="add the zkapi-clientd MCP server (zkapi_delegate) to Pi's MCP config")
    setup.add_argument("--zkapi-home", default="~/.pi/wallet/zkapi", help="zkAPI state directory (bin/, client/, operator/)")
    args = parser.parse_args()
    try:
        if args.command == "setup":
            cmd_setup(args)
    except DemoError as error:
        print(f"error: {error}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
