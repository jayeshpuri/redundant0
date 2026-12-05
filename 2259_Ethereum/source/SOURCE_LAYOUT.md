# Source tree

This is the canonical application root: first-party implementation, manifests,
configuration and Pi skills live here. The sibling `../tests/` is the canonical
test tree, and `tests` in this directory is a relative link to it so the npm
commands and Makefile continue to work. The three required submission documents
live in `../docs/`; additional implementation notes live in `docs/` here.

Launch the app with [`make demo`](README.md#run-the-demo) from this directory.
For testing, run `make setup` and `npm test` with Node 22.18+ and Foundry
installed. E2E fixtures can be run with `npm run showcase:run -- <case-id>`.
Recorded E2E outcomes and failure artifacts live in `../tests/`. Keep the
relative `tests` link and the whole repository together; this directory alone
is not a standalone submission.

Upstream zkAPI source is included in `zkapi/`. The client build patches a
scratch copy; it does not edit the included source. No wallet keys,
environment files, local demo state or installed `node_modules` are included.
