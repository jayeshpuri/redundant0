"""Side services for the demo fork: the fake local POI node and (demo-private) Tor."""

from __future__ import annotations

import json
import os
import signal
import subprocess
import time
import urllib.request
from pathlib import Path

from .common import DEV_POI_PORT, ROOT, DemoError, dev_poi_url, log, run, tor_socks


def _pid_alive(pid: int | None) -> bool:
    if not pid:
        return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def _is_dev_poi() -> bool:
    """wallet/scripts/dev-poi.ts answers its own `dev_poi_stub` method with true."""
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "dev_poi_stub", "params": []}).encode()
    request = urllib.request.Request(dev_poi_url(), data=body, headers={"content-type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=2) as response:
            return json.loads(response.read()).get("result") is True
    except (OSError, ValueError):
        return False


def ensure_dev_poi(state: dict, log_file: Path) -> dict:
    """Start (or reuse) the fake POI node. It approves everything, so the Railgun
    signer accepts it only while every chain RPC is a local Anvil node."""
    current = state.get("dev_poi") or {}
    if _is_dev_poi():
        if not _pid_alive(current.get("pid")):
            current = {"pid": None, "url": dev_poi_url(), "managed": False}
        log(f"Reusing the fake POI node on {dev_poi_url()}")
        return current
    tsx = ROOT / "node_modules" / ".bin" / "tsx"
    handle = log_file.open("a", encoding="utf-8")
    process = subprocess.Popen(
        [str(tsx), str(ROOT / "wallet" / "scripts" / "dev-poi.ts")],
        cwd=str(ROOT),
        env={**os.environ, "DEV_POI_PORT": str(DEV_POI_PORT)},
        stdout=handle,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    handle.close()
    deadline = time.time() + 30
    while time.time() < deadline:
        if process.poll() is not None:
            raise DemoError(f"the fake POI node exited with code {process.returncode}; see {log_file}")
        if _is_dev_poi():
            log(f"Fake POI node on {dev_poi_url()} (approves every shield; local fork only)")
            return {"pid": process.pid, "url": dev_poi_url(), "managed": True}
        time.sleep(0.3)
    process.kill()
    raise DemoError(f"the fake POI node did not start; see {log_file}")


def stop_dev_poi(state: dict) -> None:
    current = state.pop("dev_poi", None) or {}
    pid = current.get("pid")
    if current.get("managed") and _pid_alive(pid):
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass
        log("Stopped the fake POI node.")


def _tor_env(tor_dir: Path) -> dict[str, str]:
    return {**os.environ, "TOR_STATE_DIR": str(tor_dir), "WALLET_SIGNER_TOR_SOCKS": tor_socks()}


def ensure_tor(tor_dir: Path) -> None:
    """Start the system tor client (or reuse a SOCKS proxy) and confirm a real Tor exit."""
    log(f"Starting Tor on {tor_socks()} (the first start can take a minute)...")
    result = subprocess.run(
        ["bash", str(ROOT / "wallet" / "scripts" / "tor.sh"), "up"],
        cwd=str(ROOT), env=_tor_env(tor_dir), check=False,
    )
    if result.returncode != 0:
        raise DemoError(
            "Tor is not ready, and make demo-private fails closed without it. "
            f"See {tor_dir / 'tor.log'}; behind a firewall set TOR_BRIDGES_FILE. "
            "`make demo` runs the same demo without Tor."
        )


def stop_tor(tor_dir: Path) -> None:
    if not (tor_dir / "tor.pid").exists():
        return
    run(["bash", str(ROOT / "wallet" / "scripts" / "tor.sh"), "down"], cwd=ROOT, env=_tor_env(tor_dir), check=False, timeout=30)
    log("Stopped Tor.")
