#!/usr/bin/env python3
"""Live Sepolia (11155111) setup: the wallet on the real test network, no fork.

    make live-setup      # asks for your Sepolia RPC URL, writes the files below
    source ~/.pi/wallet-sepolia/env.sh && pi-wallet init  # creates the wallet
    make live            # starts Pi on live Sepolia

Everything lives outside the repo, apart from the fork's demo state:
    ~/.pi/wallet-sepolia/          public wallet, signed policy, networks, contacts, env.sh
    ~/.pi/wallet-signer-sepolia/   shielded (Railgun) signer data

What differs from `make demo`: no Anvil and no funding cheats; swaps use the
official Uniswap V2/V3 deployments and prices the Chainlink ETH/USD feed; the
vault and 7702 Delegation Framework exist once `make live-deploy` put them on
Sepolia (deployments.json), and x402 while `make live-x402` runs a local seller
(x402.json); real POI nodes instead of the fake one; and Tor in front of the
signer's RPC (the RPC is not on localhost any more).
Test funds only: the signer passphrase sits in a 0600 file (WALLET_SIGNER_DEMO=1)
so Pi can unlock it.
"""

from __future__ import annotations

import argparse
import getpass
import hmac
import json
import os
import re
import secrets
import shlex
import socket
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "devnet"))

from devnet_lib.common import (  # noqa: E402
    PROJECT_MCP,
    ROOT,
    SEPOLIA_USDC,
    SEPOLIA_WETH,
    DemoError,
    atomic_write,
    backup,
    canonical_json,
    ensure_dir,
    log,
    policy_hash,
    read_policy_key,
    sign_policy,
    warn,
)

CHAIN_ID = 11155111
# Official deployments on Sepolia (checked with eth_getCode).
# Uniswap V2 Router02 (also pinned in wallet/src/shielded/tokens.ts).
UNISWAP_V2_ROUTER = "0xeE567Fe1712Faf6149d80dA1E6934E354124CfE3"
# Uniswap V3 SwapRouter02 and QuoterV2.
UNISWAP_V3_ROUTER = "0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E"
UNISWAP_V3_QUOTER = "0xEd1f6473345F45b75F8179591dd5bA1888cf2FB3"
# Chainlink ETH/USD aggregator (the signed `prices` entry is the fallback when stale).
CHAINLINK_ETH_USD = "0x694AA1769357215DE4FAC081bf1f309aDC325306"
ETH_PRICE_USD = "2000"
# Policies this script generated in earlier versions. A signed policy with one
# of these hashes was never edited by hand, so `live-setup` may replace it.
GENERATED_POLICY_HASHES_V1 = {"c160c85f0188366f93c023bfcc92110095768a2bb57e1f37fec8f0cfa1f87452"}
# The seller x402.ts spawns, and the account it pays (MERCHANT_LABEL in x402.ts).
SELLER_SCRIPT = ROOT / "apis" / "src" / "server.mjs"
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
        "password": wallet_dir / "password",
        "passphrase": wallet_dir / "signer.passphrase",
        "egress": wallet_dir / "egress.jsonl",
        # Hash of the policy this script last generated (see write_policy).
        "policy_generated": wallet_dir / "policy.generated.sha256",
        # Written by deploy.ts (vault, Delegation Framework) and x402.ts (local seller).
        "deployments": wallet_dir / "deployments.json",
        "x402": wallet_dir / "x402.json",
        # The wallet's public account list (wallet/src/mcp/agent/accounts.ts).
        "accounts": wallet_dir / "wallets.json",
    }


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
        return reject("the live x402 seller is not running (make live-x402 starts it)")
    if state.get("chainId") != CHAIN_ID:
        return reject(f"{p['x402']} is for chain {state.get('chainId')}, not Sepolia ({CHAIN_ID})")
    pay_to, url = state.get("payTo"), state.get("url")
    if not isinstance(pay_to, str) or not ADDRESS_RE.match(pay_to):
        return reject(f"{p['x402']} has no valid payTo address")
    if not isinstance(url, str) or not url.startswith(f"http://127.0.0.1:{state['port']}/"):
        return reject(f"{p['x402']} url is not the local seller on port {state['port']}")
    accounts, selected = wallet_accounts(p)
    merchant = next((a for a in accounts if a.get("label") == MERCHANT_LABEL and a.get("source") == "hd"), None)
    if merchant is None:
        return reject(f'no "{MERCHANT_LABEL}" account in {p["accounts"]} (make live-x402 creates it)')
    if merchant["address"].lower() != pay_to.lower():
        return reject(f'payTo {pay_to} is not this wallet\'s "{MERCHANT_LABEL}" account {merchant["address"]}')
    if selected and selected.lower() == pay_to.lower():
        return reject("payTo is the signing account; payer and payee must differ")
    return state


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


def rpc_call(url: str, method: str) -> object:
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": []}).encode()
    request = urllib.request.Request(
        url, data=body, headers={"content-type": "application/json", "user-agent": "pi-wallet-live-setup"}
    )
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            data = json.loads(response.read().decode())
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as error:
        raise DemoError(f"RPC {redact(url)} did not answer {method}: {error}") from error
    if not isinstance(data, dict) or "result" not in data:
        raise DemoError(f"RPC {redact(url)} returned an error for {method}: {data.get('error') if isinstance(data, dict) else data}")
    return data["result"]


def check_rpc(url: str) -> None:
    parsed = urllib.parse.urlparse(url)
    local = parsed.hostname in ("127.0.0.1", "localhost", "::1")
    if parsed.scheme not in ("https", "http") or (parsed.scheme == "http" and not local):
        raise DemoError("the RPC URL must be https:// (or http://127.0.0.1 for your own node)")
    chain = int(str(rpc_call(url, "eth_chainId")), 16)
    if chain != CHAIN_ID:
        raise DemoError(f"RPC {redact(url)} is chain {chain}, not Sepolia ({CHAIN_ID})")
    client = str(rpc_call(url, "web3_clientVersion") if local else "")
    if client.lower().startswith("anvil"):
        raise DemoError(f"{redact(url)} is the Anvil fork, not live Sepolia. Use `make demo` for the fork.")
    block = int(str(rpc_call(url, "eth_blockNumber")), 16)
    log(f"RPC OK: {redact(url)} is Sepolia at block {block}")


def tor_up(socks: str) -> bool:
    host, _, port = socks.rpartition(":")
    try:
        with socket.create_connection((host or "127.0.0.1", int(port)), timeout=2):
            return True
    except (OSError, ValueError):
        return False


def agent_section(deployments: dict, x402: dict) -> dict:
    """Agent controls for live Sepolia: official Uniswap V2/V3, Chainlink ETH/USD,
    plus the vault, Delegation Framework and x402 payee once they exist.
    Mirrors agent_section() in wallet/scripts/devnet/devnet_lib/policy.py."""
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
        "outflow": {"windowHours": 24, "limitUsd": "500"},
        "prices": {"ETH": ETH_PRICE_USD, "WETH": ETH_PRICE_USD, "USDC": "1"},
        "venues": venues,
        # Sepolia's feed updates about hourly; older than 2h falls back to `prices`.
        "priceFeeds": [{"chainId": CHAIN_ID, "symbol": "ETH", "address": CHAINLINK_ETH_USD, "maxAgeSeconds": 7200}],
        # Same limits as the fork demo. Testnet pools are not priced like the feed,
        # so the impact/TWAP checks may refuse trades: that is the guard working.
        "tokenBuy": {
            "unlistedMaxUsd": "50",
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
    """Small caps for live test funds; every payment asks for approval."""
    return {
        "version": 1,
        "chains": [CHAIN_ID],
        "perTxCapWei": str(5 * 10**16),  # 0.05 ETH
        "dailyCapWei": str(2 * 10**17),  # 0.2 ETH
        "feeCapWei": str(5 * 10**15),  # 0.005 ETH
        "tokens": [
            {
                "chainId": CHAIN_ID,
                "address": SEPOLIA_USDC,
                "symbol": "USDC",
                "decimals": 6,
                "maxPerTx": str(100 * 10**6),
                "maxDaily": str(500 * 10**6),
            },
            {
                "chainId": CHAIN_ID,
                "address": SEPOLIA_WETH,
                "symbol": "WETH",
                "decimals": 18,
                "maxPerTx": str(5 * 10**16),
                "maxDaily": str(2 * 10**17),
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
    after `make live-deploy`. A validly signed policy with any other hash was edited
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


def secret_file(path: Path) -> None:
    if not path.exists():
        atomic_write(path, f"{secrets.token_hex(24)}\n", 0o600)


def env_values(p: dict[str, Path], rpc: str, tor: bool, socks: str) -> dict[str, str]:
    values = {
        "WALLET_DIR": str(p["wallet"]),
        "WALLET_POLICY_FILE": str(p["policy"]),
        "WALLET_POLICY_KEY_FILE": str(p["policy_key"]),
        "WALLET_NETWORKS_FILE": str(p["networks"]),
        "WALLET_LEDGER_FILE": str(p["ledger"]),
        "WALLET_AUDIT_FILE": str(p["audit"]),
        "CONTACTBOOK_FILE": str(p["contacts"]),
        "WALLET_PASSWORD_FILE": str(p["password"]),
        "EVM_RPC_URL": rpc,
        "EVM_CHAIN_ID": str(CHAIN_ID),
        "WALLET_APPROVAL_MODE": "auto",
        "WALLET_NOTIFICATIONS": "0",
        "EGRESS_ENABLED": "1",
        "EGRESS_LOG_FILE": str(p["egress"]),
        # Shielded signer on the real Railgun deployment on Sepolia.
        "WALLET_SIGNER_ENABLED": "1",
        "WALLET_SHIELDED_BACKEND": "railgun",
        "WALLET_SIGNER_DIR": str(p["signer"]),
        "WALLET_SIGNER_PASSPHRASE_FILE": str(p["passphrase"]),
        "WALLET_SIGNER_DEMO": "1",  # passphrase file = test funds only
        "WALLET_SIGNER_CHAIN_ID": str(CHAIN_ID),
        "WALLET_SIGNER_RPC_URLS": rpc,
        "WALLET_SIGNER_SIM_RPC": "",
        "WALLET_SIGNER_BROADCAST": "public_wallet",  # self-signed: links your 0x (waku is untested)
        "WALLET_SIGNER_POI": "real",  # real POI nodes; the fake dev node is refused off Anvil
    }
    if tor:
        values.update({
            "WALLET_SIGNER_TOR_MODE": "system",
            "WALLET_SIGNER_TOR_SOCKS": socks,
            # Public RPC, Uniswap, x402 and POI requests go through Tor too.
            "WALLET_TOR": "1",
            "WALLET_TOR_SOCKS": socks,
        })
    else:
        values["WALLET_SIGNER_TOR_BREAKGLASS"] = "1"
    return values


def write_env(p: dict[str, Path], values: dict[str, str]) -> None:
    lines = ["# Generated by wallet/scripts/live/live.py (live Sepolia). Contains your RPC URL: keep private.", "set -a"]
    lines.extend(f"export {key}={shlex.quote(value)}" for key, value in values.items())
    # Variables only the fork demo uses; unset so a shell that sourced .demo/env.sh is clean.
    lines.append("unset WALLET_SIGNER_POI_NODES WALLET_SIGNER_SWAP_ROUTER WALLET_KEYSTORE_SCRYPT_N")
    if "WALLET_X402_DEMO_URL" not in values:
        lines.append("unset WALLET_X402_DEMO_URL")
    if "WALLET_SIGNER_TOR_BREAKGLASS" not in values:
        lines.append("unset WALLET_SIGNER_TOR_BREAKGLASS")
    lines.append("set +a")
    atomic_write(p["env"], "\n".join(lines) + "\n", 0o600)


def write_mcp(values: dict[str, str]) -> None:
    """Point Pi's project MCP entry `pi-wallet` at live Sepolia. `make demo` writes it back to the fork."""
    entry = {
        "command": "node",
        "args": [str(ROOT / "wallet" / "src" / "mcp" / "server.ts")],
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


def cmd_setup(args: argparse.Namespace) -> None:
    p = live_paths(Path(args.wallet_dir).expanduser(), Path(args.signer_dir).expanduser())
    rpc = (args.rpc or os.environ.get("LIVE_RPC_URL") or "").strip()
    if not rpc and p["env"].exists():
        rpc = read_env(p["env"]).get("EVM_RPC_URL", "")
        if rpc:
            log(f"Reusing the RPC from {p['env']} ({redact(rpc)}). Pass RPC=... to change it.")
    if not rpc:
        rpc = getpass.getpass("Sepolia RPC URL (input hidden, e.g. https://lb.drpc.org/sepolia/<key>): ").strip()
    if not rpc:
        raise DemoError("no RPC URL given")
    check_rpc(rpc)

    tor = not args.no_tor
    if tor and not tor_up(args.tor_socks):
        raise DemoError(
            f"Tor is not listening on {args.tor_socks}. The signer sends its RPC traffic through Tor "
            "and fails closed without it. Start it (Linux: sudo apt install tor && sudo systemctl start tor; "
            "macOS: brew install tor && brew services start tor), or run with NO_TOR=1 (developer break-glass, "
            "your IP is visible to the RPC provider)."
        )
    if not tor:
        warn("NO_TOR=1: the signer talks to the RPC directly (break-glass). The provider sees your IP.")

    ensure_dir(p["wallet"])
    os.chmod(p["wallet"], 0o700)
    secret_file(p["password"])
    secret_file(p["passphrase"])
    networks = {
        "activeChainId": CHAIN_ID,
        "networks": [{"name": "Sepolia", "chainId": CHAIN_ID, "rpcUrl": rpc, "nativeSymbol": "ETH"}],
    }
    atomic_write(p["networks"], f"{json.dumps(networks, indent=2)}\n", 0o600)
    if not p["contacts"].exists():
        atomic_write(p["contacts"], "[]\n", 0o600)
    deployments = trusted_deployments(p, read_json(p["deployments"]))
    x402 = trusted_x402(p, read_json(p["x402"]))
    seller = bool(x402)
    policy_id = write_policy(p, live_policy(deployments, x402), refresh=args.refresh_policy)
    values = env_values(p, rpc, tor, args.tor_socks)
    if seller and isinstance(x402.get("url"), str):
        values["WALLET_X402_DEMO_URL"] = x402["url"]
    write_env(p, values)
    write_mcp(values)

    log("")
    log("=== live Sepolia wallet setup ===")
    log(f"RPC:      {redact(rpc)} (chain {CHAIN_ID})")
    log(f"Tor:      {'on, ' + args.tor_socks if tor else 'OFF (break-glass)'}")
    log(f"Wallet:   {p['wallet']}")
    log(f"Signer:   {p['signer']}")
    log(f"Policy:   {p['policy']} (sha256 {policy_id[:12]}…)")
    log(f"Venues:   Uniswap V2 + V3{', MockVault' if deployments.get('vault') else ''}; Chainlink ETH/USD feed")
    manager = (deployments.get("delegation") or {}).get("delegationManager") if isinstance(deployments.get("delegation"), dict) else None
    log(f"7702:     {'Delegation Framework ' + manager if isinstance(manager, str) else 'not deployed (make live-deploy)'}")
    log(f"x402:     {x402['url'] if seller else 'off (make live-x402)'}")
    log(f"Pi MCP:   {PROJECT_MCP} now points at live Sepolia (`make demo` switches it back)")
    log("")
    log("Next:")
    live_env = shlex.quote(str(p["env"]))
    log(f"  source {live_env} && pi-wallet init   # first time only; back up the recovery phrase")
    log("  fund the 0x address from a Sepolia faucet (ETH) and faucet.circle.com (USDC, Ethereum Sepolia)")
    log(f"  source {live_env} && pi-wallet balance")
    log("  make live-deploy      optional: vault + 7702 Delegation Framework on Sepolia (asks first)")
    log("  make live-x402        optional: x402 seller on this machine")
    log("  make live             start Pi on live Sepolia")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    setup = sub.add_parser("setup", help="write the live Sepolia env, networks, signed policy and Pi MCP entry")
    setup.add_argument("--rpc", help="Sepolia RPC URL (default: $LIVE_RPC_URL, the previous one, or a hidden prompt)")
    setup.add_argument("--wallet-dir", default="~/.pi/wallet-sepolia")
    setup.add_argument("--signer-dir", default="~/.pi/wallet-signer-sepolia")
    setup.add_argument("--no-tor", action="store_true", help="developer break-glass: signer RPC without Tor")
    setup.add_argument("--tor-socks", default="127.0.0.1:9050")
    setup.add_argument(
        "--refresh-policy", action="store_true",
        help="replace a hand-edited signed policy with the generated one (a backup is kept)",
    )
    args = parser.parse_args()
    try:
        if args.command == "setup":
            cmd_setup(args)
    except DemoError as error:
        print(f"error: {error}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
