"""Command line interface for the local wallet devnet."""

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
    TOKEN_DEPLOY_AMOUNT,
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
    write_state,
)
from .contracts import ensure_contracts, ensure_delegation, ensure_x402, seed, stop_x402
from .mcp import ensure_mcp, probe, remove_mcp_entry
from .ourwallet import ensure_our_wallet, shielded_mode, wallet_mode, wallet_paths
from .policy import ensure_accounts, ensure_contacts, ensure_env_file, ensure_networks, ensure_policy


def cmd_start(_args: argparse.Namespace) -> None:
    require_tools()
    # Validate the mode combination before starting anything.
    shielded_mode()
    p = paths()
    ensure_dir(p["base"])
    ensure_dir(p["wallet"])
    state, fresh = ensure_anvil(p)
    # Persist the pid immediately so a failed deploy is still stoppable.
    write_state(p, state)

    contracts, changed = ensure_contracts(state)
    if not changed:
        log(f"Reusing devnet contracts (MockUSDC {contracts['usdc']})")
    elif not fresh:
        rotate_chain_logs(p)
    token_address = contracts["usdc"]
    state["token_address"] = token_address
    state["contracts"] = contracts
    write_state(p, state)
    seed(contracts)
    state["x402"] = ensure_x402(state, contracts, p["base"] / "x402.log")
    state["delegation"] = ensure_delegation(state)
    write_state(p, state)

    from .common import atomic_write

    mode = wallet_mode()
    if mode == "ours":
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
    _policy, hash_value = ensure_policy(p, token_address, contracts, state["x402"], state["delegation"])
    ensure_env_file(p, state["x402"]["url"])
    ensure_mcp(p)

    state.update(
        {
            "port": port(),
            "chain_id": chain_id(),
            "rpc_url": rpc_url(),
            "wallet_address": wallet_address,
            "token_address": token_address,
            "policy_hash": hash_value,
            "updated_at": now(),
        }
    )
    write_state(p, state)

    log("")
    log("=== local wallet devnet ===")
    log(f"Anvil:   {rpc_url()} (chain {chain_id()})")
    if mode == "ours":
        log(f"Wallet:  {wallet_address} (OUR wallet: encrypted HD keystore, seed in {wallet_paths(p)['recovery']})")
        log(f"Private: {state['railgun_address'][:24]}... (shielded wallet, devnet simulation: real Anvil moves, no ZK proofs)")
    else:
        log(f"Wallet:  {wallet_address} (Anvil test account #0; DEMO_WALLET=anvil)")
    log(f"Token:   MockUSDC {token_address} ({TOKEN_DEPLOY_AMOUNT} USDC)")
    log(f"Swap:    LocalSwap router {contracts['router']} (USDC/WETH pool, ~$2,000/ETH)")
    log(f"Earn:    MockVault {contracts['vault']}")
    log(f"x402:    {state['x402']['url']} (0.01 USDC per request)")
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
    log("  make demo-stop   # stop Anvil")
    log(f"  source {p['env']} && pi -e {ROOT / 'index.ts'}")
    log("  send 20 USDC to Alice")
    log("  swap 50 USDC to ETH | deposit 100 USDC into the vault | buy the weather from the x402 demo")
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
    log(f"MockUSDC: {token}")
    if wallet:
        balance = token_balance(token, wallet)
        if balance is not None:
            log(f"Wallet:   {wallet}")
            log(f"Balance:  {balance / 10**DECIMALS:.6f} USDC")
    log("")
    log(f"cast call {token} \"balanceOf(address)(uint256)\" {wallet} --rpc-url {rpc_url()}")
    log(
        f"cast send {token} \"transfer(address,uint256)\" {ANVIL_ACCOUNT_1} 20000000 "
        f"--rpc-url {rpc_url()} --private-key {ANVIL_KEY}"
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="devnet.py",
        description="Local Anvil + MockUSDC + signed policy + project MCP config.",
    )
    sub = parser.add_subparsers(dest="command")
    sub.add_parser("start", help="start/reuse Anvil, deploy token, write policy and MCP config")
    sub.add_parser("stop", help="stop the Anvil process started by this script")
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
