"""Demo contracts on the Sepolia fork, pool/vault seeding, the Uniswap V3 buy-any-token
market and the x402 demo seller.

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


# ---------- Uniswap V3 market for buy-any-token ----------

V3_MAKER_KEY = "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba"  # account #5
V3_MAKER_ADDRESS = "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc"
V3_MAKER_USDC = 250_000 * 10**6  # 200,000 for the USDC/WETH pool plus rounding room


def ensure_v3_market(state: dict, contracts: dict) -> dict:
    """Deploy (or reuse) Uniswap V3 (canonical bytecode), the MEME/TRAP/TAX demo
    tokens with WETH pools, a USDC/WETH pool and a mock ETH/USD feed."""
    current = state.get("v3") or {}
    tokens = (current.get("tokens") or {}).values()
    addresses = [current.get("router"), current.get("quoter"), current.get("feed"), *(t.get("address") for t in tokens)]
    if current and all(code_at(address) for address in addresses):
        log(f"Reusing the Uniswap V3 demo market (router {current['router']})")
        return current
    log("Deploying a local Uniswap V3 market (from @uniswap/v3-core and v3-periphery) with MEME / TRAP / TAX...")
    mint_usdc(V3_MAKER_ADDRESS, V3_MAKER_USDC)
    result = run(
        ["node", str(ROOT / "wallet" / "scripts" / "devnet" / "deploy-v3-market.mjs")],
        cwd=ROOT,
        timeout=300,
        env={
            **os.environ,
            "V3_RPC_URL": rpc_url(),
            "V3_DEPLOYER_KEY": V3_MAKER_KEY,
            "V3_WETH": contracts["weth"],
            "V3_USDC": contracts["usdc"],
            "V3_FEED": "1",
        },
    )
    return json.loads(result.stdout.strip().splitlines()[-1])


# ---------- x402 demo seller ----------

SELLER_SCRIPT = ROOT / "apis" / "src" / "server.mjs"


def _pid_alive(pid: int | None) -> bool:
    if not pid:
        return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def _command_of(pid: int | None) -> str:
    """The pid's command line: /proc on Linux, `ps` elsewhere (mirrors live.py).

    Empty when the identity cannot be established: fail closed, never signal
    or reuse a pid whose command we cannot read.
    """
    if not pid:
        return ""
    try:
        return Path(f"/proc/{pid}/cmdline").read_bytes().replace(b"\0", b" ").decode(errors="replace")
    except OSError:
        pass
    try:
        out = subprocess.run(["ps", "-p", str(pid), "-o", "command="], capture_output=True, timeout=2, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return ""
    if out.returncode != 0:
        return ""
    return out.stdout.decode(errors="replace").strip()


def _is_our_seller(pid: int | None) -> bool:
    """Only trust a pid that still runs the demo seller script (pids get reused)."""
    command = _command_of(pid)
    if not command:
        return False
    return str(SELLER_SCRIPT) in command or str(SELLER_SCRIPT.resolve()) in command


def _kill_seller(pid: int | None) -> None:
    """SIGTERM a recorded seller pid only when its command line still is the seller."""
    if _is_our_seller(pid):
        try:
            os.kill(int(pid), signal.SIGTERM)
        except OSError:
            pass


X402_RANGE_START = 4021
X402_RANGE_END = 4121


def _port_free(candidate: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.2)
        return sock.connect_ex(("127.0.0.1", candidate)) != 0


def _free_port(preferred: int = X402_RANGE_START) -> int:
    """A free port in the documented fallback range X402_RANGE_START..END-1.

    The scan starts at `preferred` and wraps around to the start of the range,
    so a busy preference near the top (or above it) still finds a free
    lower-numbered port; exhaustion is reported only when the whole range is
    taken (#6).
    """
    start, end = X402_RANGE_START, X402_RANGE_END
    if start <= preferred < end:
        candidates = [*range(preferred, end), *range(start, preferred)]
    else:
        candidates = list(range(start, end))
    for candidate in candidates:
        if _port_free(candidate):
            return candidate
    raise DemoError(f"no free port for the x402 APIs in {start}-{end - 1}")


def _healthy(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.5):
            return True
    except OSError:
        return False


def _port_env(name: str) -> str:
    return f"X402_PORT_{re.sub(r'[^A-Za-z0-9]', '_', name).upper()}"


def x402_manifest() -> list[dict]:
    """The endpoint list from apis/src/registry.mjs (one source of truth)."""
    result = run(["node", str(ROOT / "apis" / "src" / "list.mjs")], timeout=15, check=False)
    if result.returncode != 0:
        raise DemoError(f"cannot read the x402 endpoint list: {result.stderr.strip()}")
    try:
        endpoints = json.loads(result.stdout)
    except json.JSONDecodeError as error:
        raise DemoError(f"x402 endpoint list was not JSON: {result.stdout}") from error
    if not isinstance(endpoints, list) or not endpoints:
        raise DemoError("x402 endpoint list is empty")
    return endpoints


def _preferred_port(entry: dict) -> int:
    """X402_PORT_<NAME> if set, else the registry's default port."""
    return int(os.environ.get(_port_env(str(entry["name"]))) or entry.get("port") or X402_RANGE_START)


def _price(entry: dict) -> str:
    """The price the seller will charge: its env override (X402_PRICE_<NAME>) or the registry default."""
    price = entry.get("price") or {}
    env_name = price.get("env")
    return str((os.environ.get(env_name) if env_name else None) or price.get("default") or "")


def format_price(base_units: str | int | None) -> str:
    """USDC base units (6 decimals) as a human amount, e.g. 10000 -> '0.01 USDC'."""
    try:
        value = int(str(base_units))
    except (TypeError, ValueError):
        return "? USDC"
    whole, frac = divmod(value, 10**6)
    text = f"{whole}.{frac:06d}".rstrip("0").rstrip(".")
    return f"{text} USDC"


def _reusable(cached: dict, entry: dict) -> bool:
    """A running seller is kept only if it is ours, answers, and was started
    with the port preference and price that are configured now (#11)."""
    return (
        _is_our_seller(cached.get("pid"))
        and _healthy(int(cached.get("port", 0) or 0))
        and cached.get("preferred_port") == _preferred_port(entry)
        and cached.get("price") == _price(entry)
    )


def ensure_x402(state: dict, contracts: dict, log_file: Path) -> dict:
    """Start (or keep) one seller per paid API, each on its own port."""
    manifest = x402_manifest()
    current = state.get("x402") or {}
    cached = {
        entry.get("name"): entry
        for entry in current.get("endpoints", [])
        if isinstance(entry, dict)
    }
    if (
        current.get("usdc") == contracts["usdc"]
        and current.get("rpc_url") == rpc_url()
        and len(cached) == len(manifest)
        and all(_reusable(cached.get(entry["name"], {}), entry) for entry in manifest)
    ):
        log(
            "Reusing x402 sellers: "
            + ", ".join(f"{entry['name']} {cached[entry['name']]['url']}" for entry in manifest)
        )
        return current

    stop_x402(state)
    started: list[dict] = []
    try:
        for entry in manifest:
            name = str(entry["name"])
            preferred = _preferred_port(entry)
            price = _price(entry)
            port = preferred if _port_free(preferred) else _free_port(preferred)
            env = {
                **os.environ,
                "X402_RPC_URL": rpc_url(),
                "X402_USDC": contracts["usdc"],
                "X402_PAY_TO": MERCHANT_ADDRESS,
                "X402_FACILITATOR_KEY": FACILITATOR_KEY,
                "X402_ENDPOINT": name,
                "X402_PORT": str(port),
                "X402_NETWORK": "sepolia",
            }
            price_env = (entry.get("price") or {}).get("env")
            if price_env and price:
                env[price_env] = price
            handle = log_file.open("a", encoding="utf-8")
            process = subprocess.Popen(
                ["node", str(ROOT / "apis" / "src" / "server.mjs")],
                cwd=str(ROOT), env=env, stdout=handle, stderr=subprocess.STDOUT,
                start_new_session=True,
            )
            handle.close()
            deadline = time.time() + 15
            while time.time() < deadline:
                if process.poll() is not None:
                    raise DemoError(
                        f"x402 {name} exited with code {process.returncode}; see {log_file}"
                    )
                if _healthy(port):
                    break
                time.sleep(0.2)
            else:
                process.kill()
                raise DemoError(f"x402 {name} did not start; see {log_file}")
            url = f"http://127.0.0.1:{port}/"
            started.append(
                {
                    "name": name,
                    "path": entry.get("path"),
                    "port": port,
                    "url": url,
                    "pid": process.pid,
                    # What this seller was started with, so a later setup
                    # notices a changed port preference or price (#11).
                    "preferred_port": preferred,
                    "price": price,
                }
            )
            log(
                f"x402 {name}: {url} "
                f"({format_price(price)} per request = {price} base units; "
                f"legacy {entry.get('path')})"
            )
    except Exception:
        for entry in started:
            _kill_seller(entry.get("pid"))
        raise

    by_name = {entry["name"]: entry for entry in started}
    primary = by_name.get("weather") or started[0]
    blogs = by_name.get("blogs")
    return {
        "endpoints": started,
        "pids": [entry["pid"] for entry in started],
        # Backward-compatible fields (the weather API used to be the only one).
        "pid": primary["pid"],
        "port": primary["port"],
        "url": primary["url"],
        "blogs_url": blogs["url"] if blogs else None,
        "usdc": contracts["usdc"],
        "rpc_url": rpc_url(),
        "pay_to": MERCHANT_ADDRESS,
    }


def stop_x402(state: dict) -> None:
    current = state.get("x402") or {}
    pids = current.get("pids")
    if not isinstance(pids, list):
        pids = [current.get("pid")]
    for pid in pids:
        # Identity-checked: a reused pid never gets signalled (issue #12).
        _kill_seller(pid)
    state.pop("x402", None)
