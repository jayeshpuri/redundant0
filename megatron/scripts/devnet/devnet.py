#!/usr/bin/env python3
"""Local Anvil + MockUSDC + policy + MCP setup for megatron/src/mcp.

Run `python3 megatron/scripts/devnet/devnet.py --help` or use the Makefile:
  make demo
  make demo-stop
  python3 megatron/scripts/devnet/devnet.py status|reset|logs|token|accounts
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from devnet_lib.cli import main

if __name__ == "__main__":
    raise SystemExit(main())
