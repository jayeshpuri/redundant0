"""Project MCP configuration and the wallet/src/mcp health probe."""

from __future__ import annotations

import json
import os
from pathlib import Path

from .common import (
    PROJECT_MCP,
    ROOT,
    DemoError,
    atomic_write,
    backup,
    chain_id,
    ensure_dir,
    log,
    run,
    rpc_url,
    tor_enabled,
    tor_socks,
    warn,
)


def mcp_entry(p: dict[str, Path]) -> dict:
    from .ourwallet import wallet_env

    extra = wallet_env(p)
    return {
        "command": "node",
        "args": [str(ROOT / "wallet" / "src" / "mcp" / "server.ts")],
        "timeout": 180,
        "env": {
            "WALLET_DIR": str(p["wallet"]),
            "WALLET_POLICY_FILE": str(p["policy"]),
            "WALLET_POLICY_KEY_FILE": str(p["policy_key"]),
            "WALLET_NETWORKS_FILE": str(p["networks"]),
            "WALLET_LEDGER_FILE": str(p["ledger"]),
            "WALLET_AUDIT_FILE": str(p["audit"]),
            "CONTACTBOOK_FILE": str(p["contacts"]),
            "EVM_RPC_URL": rpc_url(),
            "EVM_CHAIN_ID": str(chain_id()),
            "WALLET_APPROVAL_MODE": "auto",
            "WALLET_NOTIFICATIONS": "0",
            # Shielded tools: on in our-wallet mode, on the real Railgun engine
            # (Sepolia fork, real ZK proofs, fake local POI node). Tor only with
            # `make demo-private`. Off with WALLET=anvil.
            "WALLET_SIGNER_ENABLED": "1" if extra else "0",
            "WALLET_SIGNER_CHAIN_ID": str(chain_id()),
            "EGRESS_ENABLED": "1",
            "EGRESS_LOG_FILE": str(p["base"] / "egress.jsonl"),
            # demo-private: public RPC, Uniswap, x402 and POI traffic go through Tor too.
            **({"WALLET_TOR": "1", "WALLET_TOR_SOCKS": tor_socks()} if tor_enabled() else {}),
            **extra,
        },
    }


def _read_project_mcp() -> dict | None:
    """The project MCP config as a dict, {} if absent, None (after a backup) if unusable."""
    if not PROJECT_MCP.exists():
        return {}
    try:
        existing = json.loads(PROJECT_MCP.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        backup(PROJECT_MCP, "invalid-mcp")
        return None
    if not isinstance(existing, dict) or (
        "mcpServers" in existing and not isinstance(existing["mcpServers"], dict)
    ):
        backup(PROJECT_MCP, "invalid-mcp")
        return None
    return existing


def ensure_mcp(p: dict[str, Path]) -> None:
    entry = mcp_entry(p)
    snippet = {"mcpServers": {"pi-wallet": entry}}
    atomic_write(p["mcp"], f"{json.dumps(snippet, indent=2)}\n", 0o600)

    ensure_dir(PROJECT_MCP.parent)
    # Change only mcpServers["pi-wallet"]; every other top-level key and
    # server entry the user has in this file is kept as is (#15).
    config = _read_project_mcp() or {}
    servers = dict(config.get("mcpServers") or {})
    servers["pi-wallet"] = entry
    config["mcpServers"] = servers
    atomic_write(PROJECT_MCP, f"{json.dumps(config, indent=2)}\n", 0o600)


def remove_mcp_entry() -> None:
    if not PROJECT_MCP.exists():
        return
    config = _read_project_mcp()
    if not config:
        return
    servers = config.get("mcpServers")
    if not isinstance(servers, dict) or "pi-wallet" not in servers:
        return
    servers = {name: value for name, value in servers.items() if name != "pi-wallet"}
    if servers:
        config["mcpServers"] = servers
    else:
        config.pop("mcpServers", None)
    try:
        if config:
            # Unrelated content remains: keep the file, minus our entry (#15).
            atomic_write(PROJECT_MCP, f"{json.dumps(config, indent=2)}\n", 0o600)
        else:
            # Nothing but the generated pi-wallet entry was in it.
            PROJECT_MCP.unlink()
    except OSError:
        backup(PROJECT_MCP, "invalid-mcp")


def probe(p: dict[str, Path], *, required: bool) -> bool:
    log("Probing MCP server (wallet_status + token catalog)...")
    env = {**os.environ, **mcp_entry(p)["env"]}
    result = run(
        ["node", str(ROOT / "wallet" / "scripts" / "mcp" / "probe.mjs")],
        cwd=ROOT,
        timeout=45,
        check=False,
        env=env,
    )
    if result.returncode != 0:
        detail = ((result.stdout or "") + (result.stderr or "")).strip()
        if required:
            raise DemoError(f"MCP probe failed:\n{detail}")
        warn(f"MCP probe failed:\n{detail}")
        return False
    try:
        data = json.loads(result.stdout)
    except json.JSONDecodeError:
        if required:
            raise DemoError(f"MCP probe returned non-JSON:\n{result.stdout}")
        warn("MCP probe returned non-JSON")
        return False
    status = data.get("status") or {}
    usdc = data.get("usdc") or {}
    if not status.get("connected"):
        if required:
            raise DemoError("MCP server is not connected to the demo fork RPC")
        warn("MCP server is not connected")
        return False
    if not (usdc.get("inPolicy") and usdc.get("enabled")):
        if required:
            raise DemoError("USDC is not enabled in the signed policy")
        warn("USDC is not enabled in the signed policy")
        return False
    log(
        f"MCP OK: {status.get('address')} connected to chain {status.get('chainId')}; "
        f"USDC enabled"
    )
    return True
