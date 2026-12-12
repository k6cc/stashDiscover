# stashDiscover (rewrite)

**English** | [简体中文](README.md)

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

P0 (engineering base) and P1 (skeleton) are done: `pnpm build` produces the
installable four-file plugin, `pnpm test` gates
lint/format/typecheck/build/unit/python, and `pnpm dev:install` installs it into a
local Stash and waits for the reported version. The nav entry, the Discover page
shell (six tabs) and the Discover tabs on performer and studio pages are in place,
in Chinese and English — but there are no data sources yet, so every view is an
empty state. Data arrives in P2/P3, cards from P5.

## Commands

| Command | What it does |
|---|---|
| `pnpm build` | `src/` + `backend/` → `dist/stashDiscover.{yml,js,css,py}` |
| `pnpm build:release` | same, minified |
| `pnpm test` | biome lint + format check → `tsc --noEmit` → build → vitest → ruff + unittest |
| `pnpm test:unit` / `pnpm test:py` | run only one side |
| `pnpm dev:install` | build, copy into the local Stash plugin dir, `reloadPlugins`, poll the version |
| `pnpm zip` | flat `stashDiscover-vX.Y.Z.zip` for installing |

`pnpm dev:install` reads `STASH_URL` / `STASH_API_KEY` / `STASH_PLUGIN_DIR`, or a
git-ignored `tools/local.json` (`{"url": ..., "apiKey": ..., "pluginDir": ...}`).

## Layout

| Path | What it is |
|---|---|
| `src/plugin/stashDiscover.yml` | Plugin manifest — the single source of the version |
| `src/entry/index.ts` | The one script the manifest declares; bundles to `dist/stashDiscover.js` |
| `src/css/*.css` | Style sources, concatenated in a fixed order by `build.mjs` |
| `backend/stashDiscover.py` | Python backend; the version is injected at build time |
| `build.mjs` | The five-step build pipeline plus artifact self-checks |
| `tools/` | `dev-install.mjs`, `zip.mjs` |
| `tests/` | `unit/` (vitest), `python/` (unittest) |

## Requirements

- A current Stash release.
- Python 3 available to the Stash process (the backend is Python, same as the
  shipped plugin).
- At least one stash-box source configured in Stash.
- For development: Node.js ≥ 20 with `pnpm`.

Development notes (`AGENTS.md`, `docs/dev/`) are kept locally and are not
committed to this repository.
