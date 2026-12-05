# Source tree

This is the canonical application root: first-party implementation, manifests,
configuration and Pi skills live here. The sibling `../tests/` is the canonical
test tree, and `tests` in this directory is a relative link to it so the npm
commands and Makefile continue to work. The three required submission documents
live in `../docs/`; additional implementation notes live in `docs/` here.

Run `npm ci` and `npm test` in this directory with Node 22.18+ and Foundry
installed. E2E fixtures can be run with `npm run showcase:run -- <case-id>`.
Recorded E2E outcomes and failure artifacts live in `../tests/`. Keep the
relative `tests` link and the whole repository together; this directory alone
is not a standalone submission.

The upstream zkAPI dependency is referenced by `.gitmodules` and pinned to
commit `6fb229af`; its source is not vendored. The demo's zkAPI operator setup
needs that submodule checked out in the original repository. No wallet keys,
environment files, local demo state or `node_modules` are included.
