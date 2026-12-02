# Packages

First-party Pi extensions, local services, and operational tooling. Each package
keeps its implementation and regression tests together; the root
[`package.json`](../package.json) and [`Makefile`](../Makefile) provide the shared
install, test, and demo commands.

| Package | Responsibility |
|---|---|
| [`apis/`](apis/README.md) | Local x402 paywalled HTTP APIs used by the demo |
| [`audit/`](audit/index.ts) | Egress and Optimus audit blocks, filtered from model context |
| [`automations/`](automations/README.md) | Durable schedules and human-signed deferred payments |
| [`contactbook/`](contactbook/src/index.ts) | Contacts and the modal permission card |
| [`cybertron/`](cybertron/README.md) | Filesystem and network sandbox |
| [`notifications/`](notifications/src/index.ts) | Native desktop notifications |
| [`optimus/`](optimus/README.md) | Jev-backed agent guardrail |
| [`wallet/`](wallet/README.md) | Public EVM MCP server, human CLI, Railgun signer, and contracts |
| [`zkapi/`](zkapi/README.md) | Private paid AI extension, provider, and operator tooling |

Cross-package integration tests and the E2E security showcase live in the root
[`tests/`](../tests/README.md) directory. Upstream zkAPI source remains in the
root [`bumblebee/`](../bumblebee/) git submodule (ethereum/zkapi pinned at
`6fb229af`) and is never modified.
