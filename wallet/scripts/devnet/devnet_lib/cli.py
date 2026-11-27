"""Command line interface for the demo: a local Sepolia fork with real Railgun ZK.

`make demo` and `make demo-private` both run `start`; demo-private adds Tor (DEMO_TOR=1).
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import signal
import sys
import time
from datetime import datetime

from .anvil import (
    discover_anvil_pid,
    ensure_anvil,
    pid_alive,
    rpc_chain_id,
    token_balance,
    token_code,
)
from .common import (
    ANVIL_ACCOUNT_0,
    ANVIL_ACCOUNT_1,
    ANVIL_ACCOUNT_2,
    ANVIL_ACCOUNT_3,
    ANVIL_ACCOUNT_4,
    ANVIL_KEY,
    DECIMALS,
    PROJECT_MCP,
    ROOT,
    DemoError,
    chain_id,
    ensure_dir,
    log,
    now,
    paths,
    port,
    read_state,
    require_tools,
    rotate_chain_logs,
    rpc_url,
    tor_enabled,
    tor_socks,
    upstream_rpc,
    write_state,
)
from .contracts import ensure_contracts, ensure_delegation, ensure_v3_market, ensure_x402, format_price, seed, stop_x402
from .mcp import ensure_mcp, probe, remove_mcp_entry
from .ourwallet import ensure_our_wallet, shielded_mode, wallet_mode, wallet_paths
from .policy import ensure_accounts, ensure_contacts, ensure_env_file, ensure_networks, ensure_policy, ensure_token_list
from .services import ensure_dev_poi, ensure_tor, stop_dev_poi, stop_tor


def archive_signer_for_new_fork(p: dict) -> None:
    """Railgun data (notes, merkletree) belongs to one fork; a new fork starts it over.
    The recovery phrase and keystore stay, so the wallet is re-imported with the same addresses."""
    signer = wallet_paths(p)["signer"]
    if signer.exists():
        target = signer.with_name(f"signer.old-fork.{datetime.now().strftime('%Y%m%d-%H%M%S')}")
        shutil.move(str(signer), str(target))
        log(f"New fork: archived the previous shielded wallet data to {target.name}")


def cmd_start(_args: argparse.Namespace) -> None:
    require_tools()
    # Validate the mode combination before starting anything.
    shielded_mode()
    p = paths()
    ensure_dir(p["base"])
    ensure_dir(p["wallet"])
    if tor_enabled():
        ensure_tor(p["tor"])
    state, fresh = ensure_anvil(p)
    # Persist the pid immediately so a failed deploy is still stoppable.
    write_state(p, state)
    if fresh:
        archive_signer_for_new_fork(p)

    contracts, changed = ensure_contracts(state)
    if not changed:
        log(f"Reusing demo contracts (LocalSwap router {contracts['router']})")
    elif not fresh:
        rotate_chain_logs(p)
    token_address = contracts["usdc"]
    state["token_address"] = token_address
    state["contracts"] = contracts
    write_state(p, state)
    seed(contracts)
    # Early, so the later setup steps mine blocks and the pools build TWAP history.
    state["v3"] = ensure_v3_market(state, contracts)
    write_state(p, state)
    state["x402"] = ensure_x402(state, contracts, p["base"] / "x402.log")
    # Record the sellers before the next fallible step (#16): otherwise a
    # failed delegation setup leaves them running with no pid on disk, so
    # demo-stop cannot find them and a retry starts a second pair.
    write_state(p, state)
    state["delegation"] = ensure_delegation(state)
    write_state(p, state)

    from .common import atomic_write

    mode = wallet_mode()
    if mode == "ours":
        state["dev_poi"] = ensure_dev_poi(state, p["poi_log"])
        write_state(p, state)
        ours = ensure_our_wallet(p, contracts)
        wallet_address = ours["address"]
        state["railgun_address"] = ours["railgunAddress"]
    else:
        atomic_write(p["key"], f"{ANVIL_KEY}\n", 0o600)
        wallet_paths(p)["env"].unlink(missing_ok=True)
        wallet_address = ANVIL_ACCOUNT_0
        state.pop("railgun_address", None)
    state["wallet_mode"] = mode
    ensure_networks(p)
    ensure_contacts(p)
    ensure_accounts(p)
    token_list_sha = ensure_token_list(p, state["v3"])
    _policy, hash_value = ensure_policy(
        p, token_address, contracts, state["x402"], state["delegation"], state["v3"], token_list_sha
    )
    ensure_env_file(p, state["x402"], state["v3"])
    ensure_mcp(p)

    state.update(
        {
            "port": port(),
            "chain_id": chain_id(),
            "rpc_url": rpc_url(),
            "wallet_address": wallet_address,
            "token_address": token_address,
            "policy_hash": hash_value,
            "tor": tor_enabled(),
            "updated_at": now(),
        }
    )
    write_state(p, state)

    log("")
    log(f"=== wallet demo: Sepolia fork, real Railgun ZK, {'Tor ON' if tor_enabled() else 'no Tor'} ===")
    log(f"Chain:   {rpc_url()} (local fork of Sepolia {chain_id()} at block {state.get('fork_block') or '?'}, upstream {upstream_rpc().split('?')[0]})")
    if tor_enabled():
        log(f"Tor:     {tor_socks()} (all wallet traffic and the fork's Sepolia reads go through Tor; fails closed without it)")
    else:
        log("Tor:     off (direct RPC). `make demo-private` is the same demo with Tor.")
    if mode == "ours":
        log(f"Wallet:  {wallet_address} (OUR wallet: encrypted HD keystore, seed in {wallet_paths(p)['recovery']})")
        log(f"Private: {state['railgun_address'][:24]}... (real Railgun wallet: real ZK proofs, fake local POI node)")
    else:
        log(f"Wallet:  {wallet_address} (Anvil test account #0; DEMO_WALLET=anvil, shielded tools off)")
    log(f"Token:   USDC {token_address} (Sepolia's Circle USDC; test funds minted on the fork)")
    log(f"Swap:    LocalSwap router {contracts['router']} (USDC/WETH pool, ~$2,000/ETH)")
    log(f"Earn:    MockVault {contracts['vault']}")
    log(f"V3:      Uniswap V3 router {state['v3']['router']} (MEME listed; TRAP honeypot {state['v3']['tokens']['TRAP']['address']}, TAX 10% buy tax {state['v3']['tokens']['TAX']['address']})")
    x402 = state["x402"]
    endpoints = x402.get("endpoints") or []
    if endpoints:
        for entry in endpoints:
            log(
                f"x402:    {entry['name']}: {entry['url']} "
                f"(legacy {entry['path']}, {format_price(entry.get('price'))} per request)"
            )
    else:
        blogs_url = x402.get("blogs_url") or x402["url"].replace("/weather", "/blogs")
        log(f"x402:    {x402['url']} + {blogs_url} (0.01 USDC per request)")
    log(f"7702:    EIP7702StatelessDeleGator {state['delegation']['statelessDeleGator']} (DelegationManager {state['delegation']['delegationManager']})")
    log(f"Policy:  {p['policy']} ({hash_value[:16]}...)")
    log(
        f"Contacts:{p['contacts']} "
        f"(Alice {ANVIL_ACCOUNT_1}, Bob {ANVIL_ACCOUNT_2}, "
        f"Carol {ANVIL_ACCOUNT_3}, Dave {ANVIL_ACCOUNT_4} — all confirmed)"
    )
    log(f"MCP:     {PROJECT_MCP}")
    log(f"Accounts:{p['accounts']}")
    log(f"Env:     {p['env']}")
    log("")
    probe(p, required=True)
    log("")
    log("Next:")
    log("  make demo-stop   # stop the fork, POI node, x402 seller and Tor")
    log(f"  source {p['env']} && pi -e {ROOT / 'index.ts'}")
    log("  send 20 USDC to Alice | shield 100 USDC | privately send 10 USDC to Alice Private")
    log("  swap 50 USDC to ETH | deposit 100 USDC into the vault | buy the weather or the Hacker News digest from the x402 demo")
    log("  what is MEME worth | buy 0.01 ETH of MEME | buy 0.01 ETH of $WALLET_DEMO_TRAP (refused: honeypot)")
    log("  advanced: python3 wallet/scripts/devnet/devnet.py {status|reset|logs|token|accounts}")


def cmd_stop(_args: argparse.Namespace) -> None:
    p = paths()
    state = read_state(p)
    if not state:
        log("No devnet state found.")
        return
    if state.get("x402"):
        stop_x402(state)
        write_state(p, state)
        log("Stopped the x402 demo seller.")
    if state.get("dev_poi"):
        stop_dev_poi(state)
        write_state(p, state)
    stop_tor(p["tor"])
    if not state.get("anvil_managed", True):
        log("Anvil was not started by this devnet; leaving it running.")
        return
    pid = state.get("anvil_pid")
    if not pid_alive(pid):
        pid = discover_anvil_pid()
    if not pid:
        log("Anvil already stopped.")
        state["anvil_pid"] = None
        state["stopped_at"] = now()
        write_state(p, state)
        return
    log(f"Stopping Anvil pid {pid}...")
    try:
        os.kill(pid, signal.SIGTERM)
        deadline = time.time() + 5
        while time.time() < deadline and pid_alive(pid):
            time.sleep(0.1)
        if pid_alive(pid):
            os.kill(pid, signal.SIGKILL)
    except OSError as error:
        log(f"warning: could not stop pid {pid}: {error}")
    state["anvil_pid"] = None
    state["stopped_at"] = now()
    write_state(p, state)
    log("Stopped.")


def cmd_status(_args: argparse.Namespace) -> None:
    p = paths()
    state = read_state(p)
    if not state:
        log("No devnet state. Run `make demo`.")
        return
    pid = state.get("anvil_pid")
    alive = pid_alive(pid)
    detected = rpc_chain_id()
    if not alive and detected == chain_id():
        discovered = discover_anvil_pid()
        if discovered:
            pid = discovered
            alive = True
            state["anvil_pid"] = pid
            write_state(p, state)
    token = state.get("token_address")
    code = token_code(token) if token else "0x"
    ledger_lines = 0
    if p["ledger"].exists():
        ledger_lines = sum(1 for line in p["ledger"].read_text().splitlines() if line.strip())
    managed = state.get("anvil_managed", True)
    log(f"State:    {p['state']}")
    log(f"Mode:     Sepolia fork + real Railgun ZK, {'Tor' if state.get('tor') else 'no Tor'} (fork block {state.get('fork_block') or '?'})")
    log(
        f"Anvil:    {'running' if alive else 'stopped'} pid={pid or '-'} "
        f"{'managed' if managed else 'external'} rpc={rpc_url()}"
    )
    log(f"RPC chain:{detected if detected is not None else 'unreachable'}")
    log(f"Wallet:   {state.get('wallet_address')}")
    log(f"Token:    {token or '-'} code={'yes' if code not in ('', '0x') else 'no'}")
    balance = token_balance(token, state.get("wallet_address")) if token and code not in ("", "0x") else None
    if balance is not None:
        log(f"Balance:  {balance / 10**DECIMALS:.6f} USDC")
    log(f"Policy:   {state.get('policy_hash', '-')[:16]}...")
    log(f"Ledger:   {ledger_lines} line(s)")
    log(f"MCP:      {PROJECT_MCP} ({'present' if PROJECT_MCP.exists() else 'missing'})")
    if alive and detected == chain_id():
        probe(p, required=False)


def cmd_reset(_args: argparse.Namespace) -> None:
    cmd_stop(_args)
    p = paths()
    if p["base"].exists():
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        target = p["base"].with_name(f"{p['base'].name}.bak.{stamp}")
        shutil.move(str(p["base"]), str(target))
        log(f"Archived {p['base']} to {target}")
    remove_mcp_entry()
    log("Reset. Run `make demo` for a fresh chain.")


def cmd_logs(args: argparse.Namespace) -> None:
    p = paths()
    if not p["anvil_log"].exists():
        log("No Anvil log yet.")
        return
    lines = p["anvil_log"].read_text(encoding="utf-8", errors="replace").splitlines()
    count = 200 if args.lines is None else args.lines
    for line in lines[-count:]:
        print(line)


def cmd_accounts(_args: argparse.Namespace) -> None:
    p = paths()
    if not p["accounts"].exists():
        ensure_accounts(p)
    accounts = json.loads(p["accounts"].read_text(encoding="utf-8"))
    log("Local Anvil accounts (public test keys; never use on a real network):")
    for account in accounts:
        log(
            f"  #{account['index']} {account['role']:<20} "
            f"{account['address']}  {account['privateKey']}"
        )
    log(f"File: {p['accounts']}")


def cmd_token(_args: argparse.Namespace) -> None:
    p = paths()
    state = read_state(p)
    if not state or not state.get("token_address"):
        log("No token yet. Run `make demo`.")
        return
    token = state["token_address"]
    wallet = state.get("wallet_address")
    log(f"USDC:     {token} (Sepolia Circle USDC on the fork)")
    if wallet:
        balance = token_balance(token, wallet)
        if balance is not None:
            log(f"Wallet:   {wallet}")
            log(f"Balance:  {balance / 10**DECIMALS:.6f} USDC")
    log("")
    log(f"cast call {token} \"balanceOf(address)(uint256)\" {wallet} --rpc-url {rpc_url()}")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="devnet.py",
        description="Sepolia fork + real Railgun ZK + demo contracts + signed policy + project MCP config (DEMO_TOR=1 adds Tor).",
    )
    sub = parser.add_subparsers(dest="command")
    sub.add_parser("start", help="start/reuse the Sepolia fork, deploy demo contracts, set up the wallet, policy and MCP config")
    sub.add_parser("stop", help="stop the fork, POI node, x402 seller and Tor started by this script")
    sub.add_parser("status", help="show devnet, token, policy, ledger, and MCP status")
    sub.add_parser("reset", help="stop, archive .demo, and remove the project MCP entry")
    logs = sub.add_parser("logs", help="show the Anvil log")
    logs.add_argument("--lines", type=int, default=None)
    sub.add_parser("accounts", help="show local Anvil addresses and private keys")
    sub.add_parser("token", help="show token address, balance, and cast commands")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    command = args.command or "start"
    handlers = {
        "start": cmd_start,
        "stop": cmd_stop,
        "status": cmd_status,
        "reset": cmd_reset,
        "logs": cmd_logs,
        "accounts": cmd_accounts,
        "token": cmd_token,
    }
    try:
        handlers[command](args)
        return 0
    except DemoError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("interrupted", file=sys.stderr)
        return 130
