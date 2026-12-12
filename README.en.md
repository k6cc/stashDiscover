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

P0 (engineering base) through P9 (find sources and push) are done:
`pnpm build` produces the installable four-file plugin, `pnpm test` gates
lint/format/typecheck/build/unit/python, and `pnpm dev:install` installs it into
a local Stash and waits for the reported version. The nav entry, the Discover
page with six views on real data (overview, latest incl. previews, trending with
rank badges and popularity ranges, performer drill-down, studio groups, and a
follow view grouped by performer with unread-first ordering and mark-all-read),
and the Discover tabs on performer/studio pages are in place, in Chinese and
English. Follow lists and read marks live in shared plugin metadata, so a new
browser rebuilds them from the server; the nav badge checks at most once every
six hours, and unread scenes from followed performers get a red outline. Scenes
can be added to the library (field preview, performer/tag/studio tri-state, dedupe
by code or stash-box id) or ignored (instant, undoable, with an ignored-items page
that supports search, restore, and JSON export/import); owned and ignored entries
are dropped from the discover lists automatically. "Find sources" infers a query
from code / studio+performer / date+performer / title, re-ranks and folds weak
matches, copies magnets, and pushes to qBittorrent, Motrix, or (stashdb only)
Whisparr — every indexer and downloader request goes through the plugin backend.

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

> Reverse-proxy timeout: Jackett aggregate searches often exceed 60s on a slow
> indexer. Raise the proxy read timeout to **180s or more**, otherwise long
> searches are cut off before the plugin can answer.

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
