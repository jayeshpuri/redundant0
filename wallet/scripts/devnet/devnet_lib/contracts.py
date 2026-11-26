"""Demo contracts on the Sepolia fork, pool/vault seeding and the x402 demo seller.

Tokens are Sepolia's own USDC (Circle) and WETH, the ones Railgun and the wallet
catalogs pin, so public and private balances are the same tokens. The swap pool
(LocalSwap), the vault and the 7702 contracts are deployed onto the fork.
"""

from __future__ import annotations

import json
import os
import re
import signal
import socket
import subprocess
import time
from pathlib import Path

from .common import (
    ANVIL_KEY,
    ROOT,
    SEPOLIA_USDC,
    SEPOLIA_WETH,
    DemoError,
    log,
    rpc_url,
    run,
)

CONTRACTS_ROOT = ROOT / "wallet" / "contracts"

# Anvil test accounts used by the devnet (public keys; never use on a real network).
LP_KEY = "0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6"  # account #9
LP_ADDRESS = "0xa0Ee7A142d267C1f36714E4a8F75612F20a79720"
MERCHANT_ADDRESS = "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955"  # account #7 (x402 payTo)
FACILITATOR_KEY = "0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97"  # account #8 (0x23618e81...)

POOL_USDC = 200_000 * 10**6
POOL_ETH = 100 * 10**18  # $2,000 per ETH
VAULT_SEED = 10_000 * 10**6
VAULT_YIELD = 100 * 10**6
X402_PRICE = 10_000  # 0.01 USDC


def code_at(address: str | None) -> bool:
    if not address:
        return False
    result = run(["cast", "code", address, "--rpc-url", rpc_url()], timeout=10, check=False)
    return result.returncode == 0 and result.stdout.strip() not in ("", "0x")


def call(address: str, signature: str, *args: str) -> str:
    result = run(["cast", "call", address, signature, *args, "--rpc-url", rpc_url()], timeout=15, check=False)
    return result.stdout.strip() if result.returncode == 0 else ""


def send(key: str, address: str, signature: str, *args: str, value: str | None = None) -> None:
    command = ["cast", "send", address, signature, *args, "--rpc-url", rpc_url(), "--private-key", key]
    if value:
        command += ["--value", value]
    run(command, timeout=60)


def forge_create(contract: str, *constructor_args: str) -> str:
    command = [
        "forge", "create", contract,
        "--root", str(CONTRACTS_ROOT),
        "--broadcast",
        "--rpc-url", rpc_url(),
        "--private-key", ANVIL_KEY,
    ]
    if constructor_args:
        command += ["--constructor-args", *constructor_args]
    result = run(command, cwd=CONTRACTS_ROOT, timeout=300, check=False)
    output = re.sub(r"\x1b\[[0-9;]*m", "", (result.stdout or "") + (result.stderr or ""))
    match = re.search(r"Deployed to:\s*(0x[0-9a-fA-F]{40})", output)
    if result.returncode != 0 or not match:
        raise DemoError(f"forge create {contract} failed:\n{output.strip()}")
    address = match.group(1)
    if not code_at(address):
        raise DemoError(f"{contract} deployed to {address} but has no code")
    log(f"{contract.split(':')[-1]} deployed at {address}")
    return address


def mint_usdc(to: str, amount: int) -> None:
    """Mint test USDC on the fork only: act as Circle USDC's masterMinter, make
    it a minter, and mint. Circle USDC has no storage slot anvil can deal into."""
    master = call(SEPOLIA_USDC, "masterMinter()(address)")
    if not master:
        raise DemoError(f"cannot read USDC masterMinter on {rpc_url()}; is this the Sepolia fork?")
    rpc = ["--rpc-url", rpc_url()]
    run(["cast", "rpc", "anvil_setBalance", master, "0xDE0B6B3A7640000", *rpc], timeout=15)
    run(["cast", "rpc", "anvil_impersonateAccount", master, *rpc], timeout=15)
    try:
        run(["cast", "send", SEPOLIA_USDC, "configureMinter(address,uint256)", master, str(10**30), "--from", master, "--unlocked", *rpc], timeout=60)
        run(["cast", "send", SEPOLIA_USDC, "mint(address,uint256)", to, str(amount), "--from", master, "--unlocked", *rpc], timeout=60)
    finally:
        run(["cast", "rpc", "anvil_stopImpersonatingAccount", master, *rpc], timeout=15, check=False)


def ensure_contracts(state: dict) -> tuple[dict, bool]:
    """Pin Sepolia USDC/WETH and deploy (or reuse) the demo's own contracts on the fork."""
    contracts = dict(state.get("contracts") or {})
    changed = False
    for name, address in (("USDC", SEPOLIA_USDC), ("WETH", SEPOLIA_WETH)):
        if not code_at(address):
            raise DemoError(f"Sepolia {name} {address} has no code on {rpc_url()}; the demo needs a Sepolia fork")
    if contracts.get("usdc") != SEPOLIA_USDC or contracts.get("weth") != SEPOLIA_WETH:
        contracts = {"usdc": SEPOLIA_USDC, "weth": SEPOLIA_WETH}
        changed = True
    if not code_at(contracts.get("factory")):
        contracts["factory"] = forge_create("src/LocalSwap.sol:LocalSwapFactory")
        contracts.pop("router", None)
        changed = True
    if not code_at(contracts.get("router")):
        contracts["router"] = forge_create("src/LocalSwap.sol:LocalSwapRouter", contracts["factory"], contracts["weth"])
        changed = True
    if not code_at(contracts.get("vault")):
        contracts["vault"] = forge_create("src/MockVault.sol:MockVault", contracts["usdc"], "Mock Vault USDC", "mvUSDC")
        changed = True
    return contracts, changed


def seed(contracts: dict) -> None:
    """USDC/WETH pool from account #9 and a vault with a little yield, once."""
    pair = call(contracts["factory"], "getPair(address,address)(address)", contracts["usdc"], contracts["weth"])
    has_pool = pair and int(pair, 16) != 0 and int(call(contracts["weth"], "balanceOf(address)(uint256)", pair).split()[0] or "0") > 0
    if not has_pool:
        log("Seeding the USDC/WETH pool (200,000 USDC + 100 ETH from account #9)...")
        mint_usdc(LP_ADDRESS, POOL_USDC + VAULT_SEED + VAULT_YIELD)
        send(LP_KEY, contracts["weth"], "deposit()", value=str(POOL_ETH))
        send(LP_KEY, contracts["usdc"], "approve(address,uint256)", contracts["router"], str(POOL_USDC))
        send(LP_KEY, contracts["weth"], "approve(address,uint256)", contracts["router"], str(POOL_ETH))
        send(
            LP_KEY, contracts["router"],
            "addLiquidity(address,address,uint256,uint256,uint256,uint256,address,uint256)",
            contracts["usdc"], contracts["weth"], str(POOL_USDC), str(POOL_ETH), "0", "0", LP_ADDRESS, "99999999999",
        )
    shares = call(contracts["vault"], "totalSupply()(uint256)").split()
    if not shares or shares[0] == "0":
        log("Seeding the vault (10,000 USDC + 100 USDC yield)...")
        mint_usdc(LP_ADDRESS, VAULT_SEED + VAULT_YIELD)
        send(LP_KEY, contracts["usdc"], "approve(address,uint256)", contracts["vault"], str(VAULT_SEED + VAULT_YIELD))
        send(LP_KEY, contracts["vault"], "deposit(uint256,address)", str(VAULT_SEED), LP_ADDRESS)
        send(LP_KEY, contracts["vault"], "addYield(uint256)", str(VAULT_YIELD))


# ---------- MetaMask Delegation Framework ----------

DELEGATION_DEPLOYER_KEY = "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e"  # account #6


def ensure_delegation(state: dict) -> dict:
    """Deploy (or reuse) DelegationManager, EIP7702StatelessDeleGator and enforcers."""
    current = state.get("delegation") or {}
    addresses = [current.get("delegationManager"), current.get("statelessDeleGator"), *(current.get("enforcers") or {}).values()]
    if current and all(code_at(address) for address in addresses):
        log(f"Reusing Delegation Framework (DelegationManager {current['delegationManager']})")
        return current
    log("Deploying MetaMask Delegation Framework (from @metamask/delegation-abis)...")
    result = run(
        ["node", str(ROOT / "wallet" / "scripts" / "devnet" / "deploy-delegation.mjs")],
        cwd=ROOT,
        timeout=300,
        env={**os.environ, "DELEGATION_RPC_URL": rpc_url(), "DELEGATION_DEPLOYER_KEY": DELEGATION_DEPLOYER_KEY},
    )

    deployed = json.loads(result.stdout.strip().splitlines()[-1])

    return deployed


# ---------- x402 demo seller ----------

def _pid_alive(pid: int | None) -> bool:
    if not pid:
        return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def _free_port(start: int = 4021, end: int = 4121) -> int:
    for candidate in range(start, end):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.settimeout(0.2)
            if sock.connect_ex(("127.0.0.1", candidate)) != 0:
                return candidate
    raise DemoError("no free port for the x402 demo seller in 4021-4120")


def _healthy(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.5):
            return True
    except OSError:
        return False


def ensure_x402(state: dict, contracts: dict, log_file: Path) -> dict:
    """Start (or keep) the local x402 seller/facilitator; returns its state."""
    current = state.get("x402") or {}
    if (
        _pid_alive(current.get("pid"))
        and current.get("usdc") == contracts["usdc"]
        and current.get("rpc_url") == rpc_url()
        and _healthy(int(current.get("port", 0)))
    ):
        log(f"Reusing x402 demo seller on {current['url']}")
        return current
    stop_x402(state)
    port = _free_port()
    env = {
        **os.environ,
        "X402_RPC_URL": rpc_url(),
        "X402_USDC": contracts["usdc"],
        "X402_PAY_TO": MERCHANT_ADDRESS,
        "X402_FACILITATOR_KEY": FACILITATOR_KEY,
        "X402_PORT": str(port),
        "X402_PRICE": str(X402_PRICE),
        "X402_NETWORK": "sepolia",
    }
    handle = log_file.open("a", encoding="utf-8")
    process = subprocess.Popen(
        ["node", str(ROOT / "apis" / "src" / "server.mjs")],
        cwd=str(ROOT), env=env, stdout=handle, stderr=subprocess.STDOUT, start_new_session=True,
    )
    handle.close()
    deadline = time.time() + 15
    while time.time() < deadline:
        if process.poll() is not None:
            raise DemoError(f"x402 demo seller exited with code {process.returncode}; see {log_file}")
        if _healthy(port):
            url = f"http://127.0.0.1:{port}/weather"
            blogs_url = f"http://127.0.0.1:{port}/blogs"
            log(f"x402 paid APIs on http://127.0.0.1:{port} (/weather, /blogs; 0.01 USDC per request)")
            return {"pid": process.pid, "port": port, "url": url, "blogs_url": blogs_url, "usdc": contracts["usdc"], "rpc_url": rpc_url(), "pay_to": MERCHANT_ADDRESS}
        time.sleep(0.2)
    process.kill()
    raise DemoError(f"x402 demo seller did not start; see {log_file}")


def stop_x402(state: dict) -> None:
    pid = (state.get("x402") or {}).get("pid")
    if _pid_alive(pid):
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass
    state.pop("x402", None)
