"""Anvil process lifecycle, RPC helpers, and MockUSDC deployment."""

from __future__ import annotations

import os
import re
import socket
import subprocess
import time
from pathlib import Path

from .common import (
    ANVIL_KEY,
    DEFAULT_PORT,
    TOKEN_DEPLOY_AMOUNT,
    DemoError,
    atomic_write,
    chain_id,
    log,
    now,
    port,
    port_is_explicit,
    read_state,
    rotate_chain_logs,
    rpc_url,
    run,
    state_dir,
    use_port,
    warn,
)

MOCK_SOL = """\
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract MockUSDC {
    string public name = "Mock USDC";
    string public symbol = "USDC";
    uint8  public decimals = 6;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    constructor(uint256 initialSupply) {
        _mint(msg.sender, initialSupply * 10 ** uint256(decimals));
    }

    function transfer(address to, uint256 value) public returns (bool) {
        require(balanceOf[msg.sender] >= value, "balance");
        balanceOf[msg.sender] -= value;
        balanceOf[to] += value;
        emit Transfer(msg.sender, to, value);
        return true;
    }

    function approve(address spender, uint256 value) public returns (bool) {
        allowance[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }

    function transferFrom(address from, address to, uint256 value) public returns (bool) {
        require(balanceOf[from] >= value, "balance");
        require(allowance[from][msg.sender] >= value, "allowance");
        allowance[from][msg.sender] -= value;
        balanceOf[from] -= value;
        balanceOf[to] += value;
        emit Transfer(from, to, value);
        return true;
    }

    // Demo only: top up any address.
    function mint(address to, uint256 value) public {
        _mint(to, value);
    }

    function _mint(address to, uint256 value) internal {
        totalSupply += value;
        balanceOf[to] += value;
        emit Transfer(address(0), to, value);
    }
}
"""


def port_open() -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.3)
        return sock.connect_ex(("127.0.0.1", port())) == 0


def rpc_chain_id() -> int | None:
    result = run(["cast", "chain-id", "--rpc-url", rpc_url()], timeout=5, check=False)
    if result.returncode != 0:
        return None
    try:
        return int(result.stdout.strip(), 0)
    except ValueError:
        return None


def token_code(address: str) -> str:
    result = run(
        ["cast", "code", address, "--rpc-url", rpc_url()],
        timeout=10,
        check=False,
    )
    return result.stdout.strip() if result.returncode == 0 else "0x"


def token_balance(address: str, owner: str) -> int | None:
    result = run(
        [
            "cast",
            "call",
            address,
            "balanceOf(address)(uint256)",
            owner,
            "--rpc-url",
            rpc_url(),
        ],
        timeout=10,
        check=False,
    )
    if result.returncode != 0:
        return None
    try:
        return int(result.stdout.strip().split()[0])
    except (ValueError, IndexError):
        return None


def pid_alive(pid: int | None) -> bool:
    if not pid:
        return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def discover_anvil_pid() -> int | None:
    result = run(["ps", "-eo", "pid=,args="], timeout=5, check=False)
    for line in result.stdout.splitlines():
        match = re.match(r"\s*(\d+)\s+(.*)", line)
        if not match:
            continue
        pid = int(match.group(1))
        args = match.group(2)
        if (
            re.search(r"(^|/)anvil(?:\s|$)", args)
            and f"--port {port()}" in args
            and f"--chain-id {chain_id()}" in args
        ):
            return pid
    return None


def free_port(start: int, end: int) -> int | None:
    for candidate in range(start, end):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.settimeout(0.2)
            if sock.connect_ex(("127.0.0.1", candidate)) != 0:
                return candidate
    return None


def move_off_busy_port(reason: str) -> None:
    """Pick a free port when the default one is taken by another node.

    An explicit DEMO_PORT is respected and reported as an error instead.
    """
    if port_is_explicit():
        raise DemoError(f"{reason}. Choose another DEMO_PORT or stop the other node.")
    busy = port()
    # 8547 (dev POI node) and 8555/8556 (Sepolia fork) belong to the private demo.
    replacement = free_port(DEFAULT_PORT + 20, DEFAULT_PORT + 100)
    if replacement is None:
        raise DemoError(f"{reason}, and no free port was found in {DEFAULT_PORT + 20}-{DEFAULT_PORT + 99}")
    warn(f"{reason}; using port {replacement} for the local devnet instead of {busy}")
    use_port(replacement)


def ensure_anvil(p: dict[str, Path]) -> tuple[dict, bool]:
    state = read_state(p) or {}
    existing_pid = state.get("anvil_pid")
    detected = rpc_chain_id()

    if detected is not None and detected != chain_id():
        move_off_busy_port(f"port {port()} is serving chain {detected}, expected {chain_id()}")
        detected = rpc_chain_id()
    elif detected is None and port_open():
        move_off_busy_port(f"port {port()} is in use but did not answer eth_chainId")
        detected = rpc_chain_id()

    if detected is not None:
        if detected != chain_id():
            raise DemoError(f"port {port()} is serving chain {detected}, expected {chain_id()}.")
        if pid_alive(existing_pid):
            pid = existing_pid
            managed = state.get("anvil_managed", True)
        else:
            pid = discover_anvil_pid()
            managed = False
        log(f"Anvil already responding at {rpc_url()} (chain {chain_id()})")
        return {**state, "anvil_pid": pid, "anvil_managed": managed}, False

    if port_open():
        raise DemoError(
            f"port {port()} is in use but did not answer eth_chainId. "
            "Stop the other process or set DEMO_PORT."
        )

    state_dir().mkdir(parents=True, exist_ok=True)
    rotate_chain_logs(p)
    log_file = p["anvil_log"].open("a", encoding="utf-8")
    process = subprocess.Popen(
        # prague: EIP-7702 smart accounts and ERC-7821 batching.
        ["anvil", "--port", str(port()), "--chain-id", str(chain_id()), "--hardfork", "prague"],
        stdout=log_file,
        stderr=subprocess.STDOUT,
        start_new_session=True,
        text=True,
    )
    log_file.close()

    deadline = time.time() + 20
    while time.time() < deadline:
        if process.poll() is not None:
            raise DemoError(f"anvil exited with code {process.returncode}; see {p['anvil_log']}")
        if rpc_chain_id() == chain_id():
            log(f"Anvil started on {rpc_url()} (pid {process.pid})")
            return {
                **state,
                "anvil_pid": process.pid,
                "anvil_managed": True,
                "started_at": now(),
            }, True
        time.sleep(0.25)
    raise DemoError(f"anvil did not become ready; see {p['anvil_log']}")


def deploy_token(p: dict[str, Path]) -> str:
    atomic_write(p["solidity"], MOCK_SOL, 0o600)
    log("Deploying MockUSDC...")
    result = run(
        [
            "forge",
            "create",
            "MockUSDC.sol:MockUSDC",
            "--root",
            str(p["base"]),
            "--broadcast",
            "--rpc-url",
            rpc_url(),
            "--private-key",
            ANVIL_KEY,
            "--constructor-args",
            TOKEN_DEPLOY_AMOUNT,
        ],
        cwd=p["base"],
        timeout=240,
        check=False,
    )
    output = (result.stdout or "") + (result.stderr or "")
    clean = re.sub(r"\x1b\[[0-9;]*m", "", output)
    match = re.search(r"Deployed to:\s*(0x[0-9a-fA-F]{40})", clean)
    if result.returncode != 0 or not match:
        raise DemoError(f"forge create failed:\n{clean.strip()}")
    address = match.group(1)
    if token_code(address) in ("", "0x"):
        raise DemoError(f"deployed address has no code: {address}")
    log(f"MockUSDC deployed at {address}")
    return address
