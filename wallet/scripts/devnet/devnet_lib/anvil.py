"""Anvil lifecycle for the demo: a local fork of Sepolia (Railgun is deployed there)."""

from __future__ import annotations

import os
import re
import signal
import socket
import subprocess
import time
from pathlib import Path

from .common import (
    DEFAULT_PORT,
    DemoError,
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
    tor_enabled,
    tor_socks,
    upstream_rpc,
    use_port,
    warn,
)

# Anvil's ten public test accounts. On Sepolia some carry EIP-7702 delegations
# set by sweeper bots; the fork clears that code so they behave as plain EOAs.
TEST_ACCOUNTS = [
    "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
    "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
    "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
    "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
    "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65",
    "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc",
    "0x976EA74026E726554dB657fA54763abd0C3a0aa9",
    "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955",
    "0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f",
    "0xa0Ee7A142d267C1f36714E4a8F75612F20a79720",
]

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


def kill_pid(pid: int) -> None:
    try:
        os.kill(pid, signal.SIGTERM)
        deadline = time.time() + 5
        while time.time() < deadline and pid_alive(pid):
            time.sleep(0.1)
        if pid_alive(pid):
            os.kill(pid, signal.SIGKILL)
    except OSError:
        pass


def fork_is_stale() -> str | None:
    """A fork stops reading untouched state once its fork block falls out of
    the window a public RPC serves without a token ("Archive requests require a
    personal token"); on publicnode that is within about an hour, often less.
    The probe is a fresh random address each time: a fixed one (e.g. 0x…dEaD)
    is cached by the fork after its first read and would pass on a stale fork."""
    probe = "0x" + os.urandom(20).hex()
    result = run(["cast", "balance", probe, "--rpc-url", rpc_url()], timeout=30, check=False)
    if result.returncode == 0:
        return None
    lines = ((result.stdout or "") + (result.stderr or "")).strip().splitlines()
    return lines[-1] if lines else "no answer"


def clear_test_account_code() -> None:
    for address in TEST_ACCOUNTS:
        code = run(["cast", "code", address, "--rpc-url", rpc_url()], timeout=30, check=False).stdout.strip()
        if code not in ("", "0x"):
            run(["cast", "rpc", "anvil_setCode", address, "0x", "--rpc-url", rpc_url()], timeout=15)
            log(f"Cleared Sepolia code on test account {address} (fork only)")


def start_fork(p: dict[str, Path], state: dict) -> tuple[dict, bool]:
    if port_open():
        raise DemoError(
            f"port {port()} is in use but did not answer eth_chainId. "
            "Stop the other process or set DEMO_PORT."
        )
    state_dir().mkdir(parents=True, exist_ok=True)
    rotate_chain_logs(p)
    upstream = upstream_rpc()
    via_tor = tor_enabled()
    if via_tor:
        assert_anvil_honors_proxy(upstream)
    env = {**os.environ, **fork_proxy_env()} if via_tor else None
    log(
        f"Starting a local fork of Sepolia on {rpc_url()} (upstream {upstream.split('?')[0]}"
        f"{', through Tor ' + tor_socks() if via_tor else ''})..."
    )
    log_file = p["anvil_log"].open("a", encoding="utf-8")
    process = subprocess.Popen(
        # prague: EIP-7702 smart accounts and ERC-7821 batching.
        [
            "anvil", "--port", str(port()), "--chain-id", str(chain_id()), "--hardfork", "prague",
            "--fork-url", upstream,
        ],
        stdout=log_file,
        stderr=subprocess.STDOUT,
        start_new_session=True,
        text=True,
        env=env,
    )
    log_file.close()

    ready_s = 240 if via_tor else 90
    deadline = time.time() + ready_s
    while time.time() < deadline:
        if process.poll() is not None:
            raise DemoError(f"anvil exited with code {process.returncode}; see {p['anvil_log']}")
        if rpc_chain_id() == chain_id():
            block = run(["cast", "block-number", "--rpc-url", rpc_url()], timeout=30, check=False).stdout.strip()
            log(f"Sepolia fork started at block {block or '?'} (pid {process.pid})")
            clear_test_account_code()
            for key in ("contracts", "token_address", "delegation", "v3"):
                state.pop(key, None)
            return {
                **state,
                "anvil_pid": process.pid,
                "anvil_managed": True,
                "anvil_tor": via_tor,
                "started_at": now(),
                "fork_block": int(block) if block.isdigit() else None,
            }, True
        time.sleep(0.5)
    process.kill()
    hint = " (Tor is slower; check the Tor log, or set SEPOLIA_UPSTREAM_RPC to an RPC that accepts Tor exits)" if via_tor else ""
    raise DemoError(f"the Sepolia fork did not become ready in {ready_s}s{hint}; see {p['anvil_log']}")


def assert_anvil_honors_proxy(upstream: str) -> None:
    """demo-private fails closed unless this anvil build really sends its
    --fork-url traffic through the proxy variables. Probe: point the proxy at a
    dead port; an anvil that honors it cannot fetch the fork and exits, one
    that ignores it (no SOCKS support) starts anyway and would leak your IP."""
    probe_port = free_port(port() + 100, port() + 200)
    if probe_port is None:
        raise DemoError("no free port to check that anvil honors the Tor proxy")
    dead = {
        **os.environ,
        "HTTPS_PROXY": "socks5h://127.0.0.1:1",
        "HTTP_PROXY": "socks5h://127.0.0.1:1",
        "ALL_PROXY": "socks5h://127.0.0.1:1",
        "NO_PROXY": "localhost,127.0.0.1,::1",
    }
    probe = subprocess.Popen(
        ["anvil", "--port", str(probe_port), "--fork-url", upstream, "--no-storage-caching"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
        env=dead,
    )
    leaked = False
    try:
        deadline = time.time() + 20
        while time.time() < deadline:
            if probe.poll() is not None:
                return  # could not reach the upstream through the dead proxy: honored
            result = run(["cast", "chain-id", "--rpc-url", f"http://127.0.0.1:{probe_port}"], timeout=5, check=False)
            if result.returncode == 0 and result.stdout.strip():
                leaked = True
                break
            time.sleep(0.5)
    finally:
        if probe.poll() is None:
            probe.kill()
            probe.wait(timeout=10)
    if leaked:
        raise DemoError(
            "this anvil build ignores HTTPS_PROXY/ALL_PROXY, so the Sepolia fork would reach "
            "the upstream RPC directly and reveal your IP. demo-private refuses to start. "
            "Install a Foundry build with SOCKS proxy support, or use `make demo` (no Tor)."
        )


def fork_proxy_env() -> dict[str, str]:
    """demo-private: Anvil reads Sepolia state through Tor (its HTTP client
    honors these; socks5h resolves the upstream hostname inside Tor too)."""
    proxy = f"socks5h://{tor_socks()}"
    return {
        "HTTPS_PROXY": proxy,
        "HTTP_PROXY": proxy,
        "ALL_PROXY": proxy,
        "NO_PROXY": "localhost,127.0.0.1,::1",
    }


def ensure_anvil(p: dict[str, Path]) -> tuple[dict, bool]:
    """Start or reuse the Sepolia fork. Returns (state, fresh): fresh means a new
    fork, so every contract and the shielded wallet's Railgun data start over."""
    state = read_state(p) or {}
    existing_pid = state.get("anvil_pid")
    managed = state.get("anvil_managed", True)
    detected = rpc_chain_id()

    # Our own earlier `make demo` (a plain local chain, 31337): replace it on the same port.
    if detected is not None and detected != chain_id() and managed and pid_alive(existing_pid):
        log(f"Stopping the previous local devnet (chain {detected}, pid {existing_pid}); the demo now forks Sepolia.")
        kill_pid(existing_pid)
        detected = rpc_chain_id()

    if detected is not None and detected != chain_id():
        move_off_busy_port(f"port {port()} is serving chain {detected}, expected the Sepolia fork ({chain_id()})")
        detected = rpc_chain_id()
    elif detected is None and port_open():
        move_off_busy_port(f"port {port()} is in use but did not answer eth_chainId")
        detected = rpc_chain_id()

    if detected is not None:
        if detected != chain_id():
            raise DemoError(f"port {port()} is serving chain {detected}, expected {chain_id()}.")
        ours = pid_alive(existing_pid) and managed
        pid = existing_pid if pid_alive(existing_pid) else discover_anvil_pid()
        stale = fork_is_stale()
        if stale:
            if not ours:
                raise DemoError(
                    f"the Sepolia fork on {rpc_url()} is stale ({stale}) and was not started by this demo. "
                    "Stop it, or set SEPOLIA_UPSTREAM_RPC to an archive-capable RPC."
                )
            warn(f"the Sepolia fork is stale ({stale}); starting a fresh one (demo state on the old fork is lost)")
            kill_pid(pid)
            return start_fork(p, state)
        if tor_enabled() and not state.get("anvil_tor"):
            if ours:
                warn("the running Sepolia fork reads Sepolia without Tor; restarting it through Tor (demo state on the old fork is lost)")
                kill_pid(pid)
                return start_fork(p, state)
            warn(f"the Sepolia fork on {rpc_url()} was not started by this demo and may read Sepolia without Tor")
        log(f"Reusing the Sepolia fork at {rpc_url()} (block {state.get('fork_block') or '?'})")
        return {**state, "anvil_pid": pid, "anvil_managed": ours}, False

    return start_fork(p, state)
