"""Shared devnet constants, filesystem helpers, policy signing, and process IO.

`make demo` and `make demo-private` run the same local Anvil fork of Sepolia:
Railgun's real contracts, real ZK proofs, a fake local POI node, and this
demo's swap pool, vault, x402 seller and 7702 contracts deployed on the fork.
The only difference is Tor (DEMO_TOR=1, set by `make demo-private`).
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
DEFAULT_STATE_DIR = ROOT / ".demo"
PROJECT_MCP = ROOT / ".pi" / "mcp.json"

ANVIL_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
ANVIL_KEY_1 = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"
ANVIL_KEY_2 = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"
ANVIL_KEY_3 = "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6"
ANVIL_KEY_4 = "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a"
ANVIL_ACCOUNT_0 = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
ANVIL_ACCOUNT_1 = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
ANVIL_ACCOUNT_2 = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"
ANVIL_ACCOUNT_3 = "0x90F79bf6EB2c4f870365E785982E1f101E93b906"
ANVIL_ACCOUNT_4 = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65"
DECIMALS = 6
TOKEN_SYMBOL = "USDC"

# Sepolia tokens Railgun and the wallet catalogs already pin (wallet/src/shielded/tokens.ts,
# wallet/src/mcp/catalogs.ts). Test USDC is minted on the fork through Circle's masterMinter.
SEPOLIA_CHAIN_ID = 11155111
SEPOLIA_USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238"
SEPOLIA_WETH = "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14"
DEFAULT_UPSTREAM = "https://ethereum-sepolia-rpc.publicnode.com"
DEV_POI_PORT = int(os.environ.get("DEMO_POI_PORT", "8547"))


class DemoError(RuntimeError):
    pass


def log(message: str) -> None:
    print(message, flush=True)


def warn(message: str) -> None:
    print(f"warning: {message}", file=sys.stderr, flush=True)


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def state_dir() -> Path:
    return Path(os.environ.get("DEMO_DIR", str(DEFAULT_STATE_DIR))).resolve()


DEFAULT_PORT = 8545


def port_is_explicit() -> bool:
    return bool(os.environ.get("DEMO_PORT"))


def port() -> int:
    """DEMO_PORT if set, else the port this devnet last used, else 8545.

    Remembering the last port keeps `make demo` stable after it had to move
    off 8545 (for example while the Sepolia fork from chain.sh holds it).
    """
    explicit = os.environ.get("DEMO_PORT")
    if explicit:
        return int(explicit)
    try:
        saved = json.loads((state_dir() / "state.json").read_text(encoding="utf-8")).get("port")
        if isinstance(saved, int) and 0 < saved < 65536:
            return saved
    except (OSError, ValueError, AttributeError):
        pass
    return DEFAULT_PORT


def use_port(value: int) -> None:
    """Pin the port for the rest of this process (all helpers read port())."""
    os.environ["DEMO_PORT"] = str(value)


def chain_id() -> int:
    return SEPOLIA_CHAIN_ID


def upstream_rpc() -> str:
    """RPC the fork reads Sepolia from. An archive-capable one (Alchemy, Infura)
    is much faster and never goes stale; on publicnode a fork goes stale within
    about an hour, once its fork block is older than publicnode serves."""
    return os.environ.get("SEPOLIA_UPSTREAM_RPC", "").strip() or DEFAULT_UPSTREAM


def tor_enabled() -> bool:
    """`make demo-private` sets DEMO_TOR=1; that is the only difference from `make demo`."""
    return os.environ.get("DEMO_TOR", "0").strip().lower() in ("1", "true", "yes", "on")


def tor_socks() -> str:
    """Same default as wallet/scripts/tor.sh: 9150 with bridges, else 9050."""
    explicit = os.environ.get("WALLET_SIGNER_TOR_SOCKS", "").strip()
    if explicit:
        return explicit
    return "127.0.0.1:9150" if os.environ.get("TOR_BRIDGES_FILE") else "127.0.0.1:9050"


def dev_poi_url() -> str:
    return f"http://127.0.0.1:{DEV_POI_PORT}"


def rpc_url() -> str:
    return f"http://127.0.0.1:{port()}"


def paths() -> dict[str, Path]:
    base = state_dir()
    wallet = base / "wallet"
    return {
        "base": base,
        "wallet": wallet,
        "key": wallet / "key",
        "policy": wallet / "policy.json",
        "policy_key": wallet / "policy.key",
        "ledger": wallet / "ledger.jsonl",
        "audit": wallet / "audit.jsonl",
        "networks": wallet / "networks.json",
        "contacts": base / "contacts.json",
        "accounts": base / "accounts.json",
        "state": base / "state.json",
        "anvil_log": base / "anvil.log",
        "mcp": base / "mcp.json",
        "env": base / "env.sh",
        "poi_log": base / "poi.log",
        "tor": base / "tor",
    }


def ensure_dir(path: Path, mode: int = 0o700) -> None:
    path.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(path, mode)
    except OSError:
        pass


def atomic_write(path: Path, text: str, mode: int = 0o600) -> None:
    ensure_dir(path.parent)
    temp = path.with_name(f".{path.name}.{secrets.token_hex(4)}.tmp")
    temp.write_text(text, encoding="utf-8")
    os.chmod(temp, mode)
    temp.replace(path)
    try:
        os.chmod(path, mode)
    except OSError:
        pass


def parse_ether(value: str) -> int:
    return int(Decimal(value) * Decimal(10**18))


def canonical_json(value: object) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def policy_hash(policy: dict) -> str:
    return hashlib.sha256(canonical_json(policy).encode("utf-8")).hexdigest()


def sign_policy(policy: dict, key_hex: str) -> str:
    return hmac.new(
        bytes.fromhex(key_hex),
        canonical_json(policy).encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def read_policy_key(path: Path) -> str:
    if path.exists():
        value = path.read_text(encoding="utf-8").strip()
        if re.fullmatch(r"[0-9a-fA-F]{64}", value):
            return value.lower()
        backup(path, "invalid-policy-key")
    key = secrets.token_hex(32)
    atomic_write(path, f"{key}\n", 0o600)
    return key


def backup(path: Path, reason: str) -> Path | None:
    if not path.exists():
        return None
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    target = path.with_name(f"{path.name}.{reason}.{stamp}.bak")
    counter = 1
    while target.exists():
        target = path.with_name(f"{path.name}.{reason}.{stamp}-{counter}.bak")
        counter += 1
    shutil.move(str(path), str(target))
    warn(f"backed up {path} to {target}")
    return target


def rotate_chain_logs(p: dict[str, Path]) -> None:
    for key in ("ledger", "audit"):
        path = p[key]
        if path.exists() and path.stat().st_size > 0:
            stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
            target = path.with_name(f"{path.name}.{stamp}.bak")
            counter = 1
            while target.exists():
                target = path.with_name(f"{path.name}.{stamp}-{counter}.bak")
                counter += 1
            shutil.move(str(path), str(target))
            log(f"rotated {key} for a fresh chain: {target.name}")


def run(
    args: list[str],
    *,
    cwd: Path | None = None,
    timeout: int = 120,
    check: bool = True,
    env: dict[str, str] | None = None,
) -> subprocess.CompletedProcess[str]:
    try:
        result = subprocess.run(
            args,
            cwd=str(cwd) if cwd else None,
            capture_output=True,
            text=True,
            timeout=timeout,
            env=env,
            check=False,
        )
    except FileNotFoundError as error:
        raise DemoError(f"missing executable: {args[0]}") from error
    except subprocess.TimeoutExpired as error:
        raise DemoError(f"timed out after {timeout}s: {' '.join(args)}") from error
    if check and result.returncode != 0:
        detail = (result.stdout or "") + (result.stderr or "")
        raise DemoError(f"command failed ({result.returncode}): {' '.join(args)}\n{detail.strip()}")
    return result


def ensure_foundry_on_path() -> None:
    """Non-login shells (IDE tasks, cron, `make` from a GUI) often lack
    ~/.foundry/bin. Use Foundry's standard install location when needed."""
    if shutil.which("anvil"):
        return
    for candidate in (
        Path(os.environ.get("FOUNDRY_DIR", "")) / "bin" if os.environ.get("FOUNDRY_DIR") else None,
        Path.home() / ".foundry" / "bin",
    ):
        if candidate and (candidate / "anvil").exists():
            os.environ["PATH"] = f"{candidate}{os.pathsep}{os.environ.get('PATH', '')}"
            return


def require_tools() -> None:
    ensure_foundry_on_path()
    missing = [name for name in ("anvil", "forge", "cast", "node") if not shutil.which(name)]
    if missing:
        raise DemoError(
            "missing required tools: "
            + ", ".join(missing)
            + "\nInstall Foundry (anvil, forge, cast) and Node 22+."
        )
    node = run(["node", "--version"]).stdout.strip()
    # 22.18 is the first 22.x that runs the .ts entry points (the wallet MCP
    # server, the tests) without a flag: native type stripping (#26).
    match = re.match(r"v(\d+)\.(\d+)", node)
    if not match or (int(match.group(1)), int(match.group(2))) < (22, 18):
        raise DemoError(f"Node 22.18+ is required; found {node}. Run `nvm use` (the repo has .nvmrc) or install Node 22.")
    ensure_node_deps()
    if not (ROOT / "wallet" / "src" / "mcp" / "server.ts").exists():
        raise DemoError("wallet/src/mcp/server.ts is missing")


INSTALL_STAMP = ROOT / "node_modules" / ".install-stamp"


def node_deps_stale() -> bool:
    """True when node_modules is missing or older than package.json/lockfile."""
    if not (ROOT / "node_modules" / "@modelcontextprotocol" / "sdk").exists():
        return True
    if not INSTALL_STAMP.exists():
        return True
    stamp = INSTALL_STAMP.stat().st_mtime
    for name in ("package.json", "package-lock.json"):
        source = ROOT / name
        if source.exists() and source.stat().st_mtime > stamp:
            return True
    return False


def ensure_node_deps() -> None:
    """Install Node dependencies when missing or stale (same rule as `make deps`)."""
    if not node_deps_stale():
        return
    npm = shutil.which("npm")
    if not npm:
        raise DemoError("npm was not found on PATH; install Node 22.18+ (it ships npm)")
    lockfile = ROOT / "package-lock.json"
    args = [npm, "ci"] if lockfile.exists() else [npm, "install"]
    log(f"Installing Node dependencies ({' '.join(args[1:])}) in {ROOT} ...")
    try:
        # Stream output so a slow first install is visibly progressing.
        result = subprocess.run(args, cwd=str(ROOT), timeout=1800, check=False)
    except subprocess.TimeoutExpired as error:
        raise DemoError("npm install timed out after 30 minutes") from error
    if result.returncode != 0:
        raise DemoError(
            f"`npm {args[1]}` failed with exit code {result.returncode} in {ROOT}; "
            "fix the error above and re-run `make demo`"
        )
    if not (ROOT / "node_modules" / "@modelcontextprotocol" / "sdk").exists():
        raise DemoError(f"npm finished but @modelcontextprotocol/sdk is still missing in {ROOT}/node_modules")
    INSTALL_STAMP.touch()


def read_state(p: dict[str, Path]) -> dict | None:
    if not p["state"].exists():
        return None
    try:
        value = json.loads(p["state"].read_text(encoding="utf-8"))
        return value if isinstance(value, dict) else None
    except (OSError, json.JSONDecodeError):
        backup(p["state"], "invalid-state")
        return None


def write_state(p: dict[str, Path], state: dict) -> None:
    atomic_write(p["state"], f"{json.dumps(state, indent=2)}\n", 0o600)
