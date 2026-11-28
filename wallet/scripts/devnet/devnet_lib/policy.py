"""Signed policy, network, and contact-file setup for the local devnet."""

from __future__ import annotations

import hashlib
import hmac
import json
import shlex
import time
from pathlib import Path

from .common import (
    ANVIL_ACCOUNT_0,
    ANVIL_ACCOUNT_1,
    ANVIL_ACCOUNT_2,
    ANVIL_ACCOUNT_3,
    ANVIL_ACCOUNT_4,
    ANVIL_KEY,
    ANVIL_KEY_1,
    ANVIL_KEY_2,
    ANVIL_KEY_3,
    ANVIL_KEY_4,
    DECIMALS,
    TOKEN_SYMBOL,
    atomic_write,
    backup,
    canonical_json,
    chain_id,
    log,
    parse_ether,
    tor_enabled,
    tor_socks,
    policy_hash,
    read_policy_key,
    rpc_url,
    sign_policy,
)


ETH_PRICE_USD = "2000"


def agent_section(contracts: dict | None, x402: dict | None, delegation: dict | None = None, v3: dict | None = None, token_list_sha: str | None = None) -> dict:
    """Agent-wallet controls: guard mode, signed venues, prices, outflow limit."""
    section = {
        "mode": "guard",
        "allowlists": {
            "addresses": [],
            # The x402 demo seller's payee may receive USDC.
            "tokenRecipients": [x402["pay_to"]] if x402 else [],
        },
        "outflow": {"windowHours": 24, "limitUsd": "1000"},
        "prices": {"ETH": ETH_PRICE_USD, "WETH": ETH_PRICE_USD, TOKEN_SYMBOL: "1"},
    }
    if contracts:
        section["venues"] = [
            {"chainId": chain_id(), "kind": "uniswap_v2", "name": "LocalSwap", "address": contracts["router"]},
            {"chainId": chain_id(), "kind": "erc4626", "name": "MockVault USDC", "address": contracts["vault"]},
        ]
    if contracts and v3:
        section["venues"].append(
            {
                "chainId": chain_id(),
                "kind": "uniswap_v3",
                "name": "Uniswap V3 (local)",
                "address": v3["router"],
                "quoter": v3["quoter"],
                "routerVersion": "v1",
            }
        )
        if v3.get("feed"):
            # Read on-chain like a real Chainlink feed; a day of fork time before it counts as stale.
            section["priceFeeds"] = [{"chainId": chain_id(), "symbol": "ETH", "address": v3["feed"], "maxAgeSeconds": 86400}]
        section["tokenBuy"] = {
            "unlistedMaxUsd": "50",
            "maxTaxPct": 5,
            "maxPriceImpactPct": 10,
            "twapSeconds": 1800,
            "maxTwapDeviationPct": 5,
        }
        if token_list_sha:
            section["tokenList"] = {"sha256": token_list_sha}
    if delegation:
        section["delegation"] = {
            "chainId": chain_id(),
            "delegationManager": delegation["delegationManager"],
            "statelessDeleGator": delegation["statelessDeleGator"],
            "enforcers": delegation["enforcers"],
        }
    return section


def default_policy(token_address: str, contracts: dict | None = None, x402: dict | None = None, delegation: dict | None = None, v3: dict | None = None, token_list_sha: str | None = None) -> dict:
    weth = (contracts or {}).get("weth")
    # Short, explicit demo session windows. Round the start down to the hour so
    # repeated `make demo` runs within the same hour keep the signed policy
    # stable, and expire two hours later instead of the year 2100.
    starts_at = (int(time.time()) // 3600) * 3600 * 1000
    expires_at = starts_at + 2 * 60 * 60 * 1000
    return {
        "version": 1,
        "chains": [chain_id()],
        "perTxCapWei": str(parse_ether("25")),
        "dailyCapWei": str(parse_ether("50")),
        "feeCapWei": str(parse_ether("0.01")),
        "tokens": [
            {
                "chainId": chain_id(),
                "address": token_address,
                "symbol": TOKEN_SYMBOL,
                "decimals": DECIMALS,
                "maxPerTx": "100000000",
                "maxDaily": "1000000000",
            }
        ]
        + (
            [
                {
                    "chainId": chain_id(),
                    "address": weth,
                    "symbol": "WETH",
                    "decimals": 18,
                    "maxPerTx": str(parse_ether("1")),
                    "maxDaily": str(parse_ether("5")),
                }
            ]
            if weth
            else []
        ),
        # Require the approval modal for every payment in the default demo.
        "autoApproveBelowWei": "0",
        "sessions": [
            {
                "id": "demo-eth",
                "actions": ["transfer_eth"],
                "token": "ETH",
                "chainId": chain_id(),
                "capWei": str(parse_ether("0.1")),
                "perTxCapWei": str(parse_ether("0.05")),
                "startsAt": starts_at,
                "expiresAt": expires_at,
            },
            {
                "id": "demo-usdc",
                "actions": ["transfer_erc20"],
                "token": TOKEN_SYMBOL,
                "chainId": chain_id(),
                "capWei": "50000000",
                "perTxCapWei": "25000000",
                "startsAt": starts_at,
                "expiresAt": expires_at,
            },
        ],
        "disclosure": {
            "showBalanceToModel": True,
            "showHistoryToModel": True,
            "maskAddressesInToolOutput": False,
            "fetchAvatars": False,
        },
        "agent": agent_section(contracts, x402, delegation, v3, token_list_sha),
    }


def ensure_policy(p: dict[str, Path], token_address: str, contracts: dict | None = None, x402: dict | None = None, delegation: dict | None = None, v3: dict | None = None, token_list_sha: str | None = None) -> tuple[dict, str]:
    key_hex = read_policy_key(p["policy_key"])
    policy = default_policy(token_address, contracts, x402, delegation, v3, token_list_sha)
    if p["policy"].exists():
        try:
            wrapper = json.loads(p["policy"].read_text(encoding="utf-8"))
            existing = wrapper.get("policy") if isinstance(wrapper, dict) else None
            mac = wrapper.get("mac") if isinstance(wrapper, dict) else None
            if isinstance(existing, dict) and isinstance(mac, str):
                expected = sign_policy(existing, key_hex)
                if hmac.compare_digest(mac, expected) and canonical_json(existing) == canonical_json(policy):
                    log("Policy already current; keeping the existing signed file.")
                    return existing, policy_hash(existing)
        except (OSError, json.JSONDecodeError):
            pass
        backup(p["policy"], "replaced-by-devnet")
    mac = sign_policy(policy, key_hex)
    atomic_write(
        p["policy"],
        f"{json.dumps({'mac': mac, 'policy': policy}, indent=2)}\n",
        0o600,
    )
    return policy, policy_hash(policy)


def ensure_networks(p: dict[str, Path]) -> None:
    # Plain "Sepolia": the fork is visible where it matters (RPC host 127.0.0.1,
    # the startup log naming the upstream and fork block), not in the network
    # name the wallet shows in every approval card.
    networks = {
        "activeChainId": chain_id(),
        "networks": [
            {
                "name": "Sepolia",
                "chainId": chain_id(),
                "rpcUrl": rpc_url(),
                "nativeSymbol": "ETH",
            }
        ],
    }
    # One-time, idempotent migration: an existing .demo may still name the
    # entry "Sepolia (local fork)".
    try:
        existing = json.loads(Path(p["networks"]).read_text())
        if isinstance(existing, dict) and isinstance(existing.get("networks"), list):
            existing["networks"] = [
                {**entry, "name": "Sepolia"}
                if isinstance(entry, dict) and entry.get("name") == "Sepolia (local fork)"
                else entry
                for entry in existing["networks"]
            ]
            networks = existing
    except (OSError, json.JSONDecodeError):
        pass
    atomic_write(p["networks"], f"{json.dumps(networks, indent=2)}\n", 0o600)


# Alice's private (0zk) address: Railgun wallet index 1 of Anvil's public test
# phrase ("test test test test test test test test test test test junk"),
# derived with @railgun-community/engine (deriveNodes + encodeAddress). A real
# Railgun address, so private sends to Alice produce real proofs on the fork.
# Anyone can import that phrase; it is for test funds only.
ALICE_0ZK = (
    "0zk1qy3v85v8p20nhh0ngjfzvtu6rn3gqyelkf637dr24vedl9c5n0xerrv7j6fe3z53lazl"
    "yh76vzhsd95mvzdeggp7jza7k4xvklx20sgxpp3dct6lww27572l9cd"
)


def ensure_contacts(p: dict[str, Path]) -> None:
    stamp = "2026-11-19T00:00:00.000Z"
    defaults = [
        {
            "id": "alice-private",
            "name": "Alice Private",
            "address": ALICE_0ZK,
            "chain": "eip155:*",
            "aliases": ["alice private", "alice 0zk"],
            "notes": "Real Railgun 0zk address (public test phrase) for private transfers on the demo fork",
            "createdAt": stamp,
            "updatedAt": stamp,
        },
        {
            "id": "alice",
            "name": "Alice",
            "address": ANVIL_ACCOUNT_1,
            "chain": "eip155:*",
            "aliases": ["alice"],
            "notes": "Local devnet recipient",
            "createdAt": stamp,
            "updatedAt": stamp,
        },
        {
            "id": "bob",
            "name": "Bob",
            "address": ANVIL_ACCOUNT_2,
            "chain": "eip155:*",
            "aliases": ["bob"],
            "notes": "Second local devnet recipient",
            "createdAt": stamp,
            "updatedAt": stamp,
        },
        {
            "id": "carol",
            "name": "Carol",
            "address": ANVIL_ACCOUNT_3,
            "chain": "eip155:*",
            "aliases": ["carol"],
            "notes": "Third local devnet recipient",
            "createdAt": stamp,
            "updatedAt": stamp,
        },
        {
            "id": "dave",
            "name": "Dave",
            "address": ANVIL_ACCOUNT_4,
            "chain": "eip155:*",
            "aliases": ["dave"],
            "notes": "Fourth local devnet recipient",
            "createdAt": stamp,
            "updatedAt": stamp,
        },
    ]
    # Older seeds shipped Dave as a mainnet-only contact under a different id.
    # Leaving it behind would make "dave" resolve to two candidates.
    obsolete_ids = {"dave-mainnet"}
    existing: list[dict] = []
    if p["contacts"].exists():
        try:
            parsed = json.loads(p["contacts"].read_text(encoding="utf-8"))
            if isinstance(parsed, list):
                existing = [item for item in parsed if isinstance(item, dict)]
            else:
                backup(p["contacts"], "invalid-contacts")
        except json.JSONDecodeError:
            backup(p["contacts"], "invalid-contacts")
    by_id = {item.get("id"): item for item in existing if item.get("id") not in obsolete_ids}
    for item in defaults:
        by_id[item["id"]] = item
    atomic_write(
        p["contacts"],
        f"{json.dumps(list(by_id.values()), indent=2)}\n",
        0o600,
    )


def ensure_accounts(p: dict[str, Path]) -> None:
    accounts = [
        {"index": 0, "role": "wallet + deployer", "address": ANVIL_ACCOUNT_0, "privateKey": ANVIL_KEY},
        {"index": 1, "role": "Alice", "address": ANVIL_ACCOUNT_1, "privateKey": ANVIL_KEY_1},
        {"index": 2, "role": "Bob", "address": ANVIL_ACCOUNT_2, "privateKey": ANVIL_KEY_2},
        {"index": 3, "role": "Carol", "address": ANVIL_ACCOUNT_3, "privateKey": ANVIL_KEY_3},
        {"index": 4, "role": "Dave", "address": ANVIL_ACCOUNT_4, "privateKey": ANVIL_KEY_4},
    ]
    atomic_write(p["accounts"], f"{json.dumps(accounts, indent=2)}\n", 0o600)


def ensure_token_list(p: dict[str, Path], v3: dict | None) -> str | None:
    """Local Uniswap-format token list with only MEME, so "buy MEME" resolves by
    name offline; TRAP and TAX stay unlisted (by address only). Returns the
    SHA-256 the signed policy pins."""
    if not v3:
        return None
    meme = v3["tokens"]["MEME"]
    token_list = {
        "name": "Wallet demo tokens",
        "version": {"major": 1, "minor": 0, "patch": 0},
        "tokens": [{"chainId": chain_id(), "address": meme["address"], "symbol": "MEME", "name": meme["name"], "decimals": 18}],
    }
    body = f"{json.dumps(token_list, indent=2)}\n"
    atomic_write(p["wallet"] / "tokenlist.json", body, 0o600)
    return hashlib.sha256(body.encode("utf-8")).hexdigest()


def ensure_env_file(p: dict[str, Path], x402: dict | None = None, v3: dict | None = None) -> None:
    values = {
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
        "WALLET_SIGNER_ENABLED": "0",
        "WALLET_SIGNER_CHAIN_ID": str(chain_id()),
        "EGRESS_ENABLED": "1",
        "EGRESS_LOG_FILE": str(p["base"] / "egress.jsonl"),
    }
    if x402:
        if x402.get("url"):
            values["WALLET_X402_DEMO_URL"] = x402["url"]
        if x402.get("blogs_url"):
            values["WALLET_X402_BLOGS_URL"] = x402["blogs_url"]
        endpoints = x402.get("endpoints") or []
        if endpoints:
            values["WALLET_X402_ENDPOINTS"] = json.dumps(
                {entry["name"]: entry["url"] for entry in endpoints},
                separators=(",", ":"),
            )
    if v3:
        for symbol in ("MEME", "TRAP", "TAX"):
            values[f"WALLET_DEMO_{symbol}"] = v3["tokens"][symbol]["address"]
    from .ourwallet import wallet_env

    extra = wallet_env(p)
    values["WALLET_SIGNER_ENABLED"] = "1" if extra else "0"
    values.update(extra)
    if tor_enabled():
        # demo-private: the Cybertron sandbox routes allowed bash/network
        # traffic through the same Tor SOCKS listener as the wallet.
        values["SANDBOX_TOR_SOCKS_ENDPOINT"] = f"tor://{tor_socks()}"
    lines = ["# Generated by wallet/scripts/devnet/devnet.py", "set -a"]
    lines.extend(f"export {key}={shlex.quote(value)}" for key, value in values.items())
    lines.append("set +a")
    atomic_write(p["env"], "\n".join(lines) + "\n", 0o600)
