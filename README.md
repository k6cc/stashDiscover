# stashDiscover (rewrite)

A Stash plugin that finds scenes on your stash-box sources that your library
does not own yet, and brings them into reach.

This repository is a **from-scratch reimplementation of the existing
`stashDiscover` plugin** (previously shipped from the `stash-jav-tools`
monorepo). The goal is feature parity with the shipped plugin, on an
architecture that can keep growing: TypeScript modules bundled into one file,
a layered core/domain/api/store/ui split, and a test suite behind it.

- Plugin id stays **`stashDiscover`** — same settings, same routes, same
  `plugin-data/stashDiscover/` directory as the shipped plugin.
- Not published to any plugin source yet. Build from source and install the
  zip, or serve a local index.
- Licensed **AGPL-3.0-only** (see `LICENSE`, provenance in `NOTICE`).

## Status

Planning. Nothing installable yet — the implementation is split into phases
under [`docs/plan/`](docs/plan/); each phase carries its own build checklist
and acceptance criteria, and the last phase closes on parity with the shipped
plugin.

## Where to look

| File | What it is |
|---|---|
| `docs/plan/00-overview.md` | Phase table, feature matrix (every shipped feature → the phase that rebuilds it), overall acceptance rules |
| `docs/plan/NN-*.md` | One phase: scope, checklist, acceptance |
| `docs/architecture.md` | Layer map, module boundaries, build/ship shape, data locations, hard rules |
| `AGENTS.md` | Working conventions for this repo (build, version, tests, commits) |

## Requirements (target)

- A current Stash release.
- Python 3 available to the Stash process (the backend is Python, same as the
  shipped plugin).
- At least one stash-box source configured in Stash.
- For development: Node.js ≥ 20 with `pnpm`.
