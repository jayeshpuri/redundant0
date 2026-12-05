"""Shared helpers for the Sepolia setup (live.py): paths, file IO, policy signing.

The wallet runs on live Sepolia only. Its default RPC is DEFAULT_SEPOLIA_RPC_URL
(mirrors packages/wallet/src/chains.ts); /networks in Pi, or RPC=<url> on `make demo`,
changes it.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import sys
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
PROJECT_MCP = ROOT / ".pi" / "mcp.json"

SEPOLIA_CHAIN_ID = 11155111
# Mirrors DEFAULT_SEPOLIA_RPC_URL in packages/wallet/src/chains.ts.
DEFAULT_SEPOLIA_RPC_URL = "https://eth-sepolia.g.alchemy.com/v2/alch_cI158Zx-1iDa-86liS-xT"
# Earlier team defaults that no longer serve requests (the Alchemy key hit its monthly
# capacity). A networks.json saved with one of these is moved to the current default.
RETIRED_SEPOLIA_RPC_URLS = frozenset({"https://eth-sepolia.g.alchemy.com/v2/qNkPWtpPRHTWTmsFdCvbQ"})
# Mirrors FALLBACK_SEPOLIA_RPC_URL in packages/wallet/src/chains.ts: the team endpoints back each other up.
FALLBACK_SEPOLIA_RPC_URL = "https://eth-sepolia.g.alchemy.com/v2/4YqhqXNGh2CODm5OqsS9L"
TEAM_SEPOLIA_RPC_URLS = (DEFAULT_SEPOLIA_RPC_URL, FALLBACK_SEPOLIA_RPC_URL)


def rpc_candidates(rpc: str) -> list[str]:
    """Mirrors rpcCandidates in chains.ts: a team endpoint fails over to the other team
    endpoints; a user's own RPC is used alone (falling back to ours would send their
    address to a provider they did not choose)."""
    rpc = rpc.strip()
    urls = [rpc, *TEAM_SEPOLIA_RPC_URLS] if rpc in TEAM_SEPOLIA_RPC_URLS or rpc in RETIRED_SEPOLIA_RPC_URLS else [rpc]
    return list(dict.fromkeys(url for url in urls if url and url not in RETIRED_SEPOLIA_RPC_URLS))
# Sepolia tokens Railgun and the wallet catalogs already pin (packages/wallet/src/shielded/tokens.ts,
# packages/wallet/src/mcp/catalogs.ts).
SEPOLIA_USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238"
SEPOLIA_WETH = "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14"


class DemoError(RuntimeError):
    pass


def log(message: str) -> None:
    print(message, flush=True)


def warn(message: str) -> None:
    print(f"warning: {message}", file=sys.stderr, flush=True)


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
