# stashDiscover 3.0

**English** | [简体中文](README.md)

A Stash plugin that finds scenes on your stash-box sources that your library does
not own yet, and brings them into reach.

- **Discover page** with seven tabs: Overview, Follow, Latest, Trending, Discover performers,
  Studios, and Settings.
- **Discover tabs** on performer and studio pages: scan every configured stash-box for
  scenes you do not own, merge multiple sources by scene code.
- **Scene cards** with owned / rank / preview badges and unread outlines; detail dialog,
  find-sources, import, ignore, and multi-select batch actions.
- **Follow and badge**: follow list grouped by performer, unread first; the nav badge
  checks at most once every six hours. Follow lists and read marks live in shared
  plugin metadata, so a new browser can rebuild them from the server.
- Every stash-box, indexer, and downloader request goes through the plugin backend;
  the browser only talks to your local Stash.

- Plugin id stays **`stashDiscover`** — same settings keys, routes, and
  `plugin-data/stashDiscover/` directory as the shipped plugin. No data migration.
- Licensed **AGPL-3.0-only** (see `LICENSE`, provenance in `NOTICE`).

> The version lives in `src/plugin/stashDiscover.yml` only; the build injects it into
> the JS banner and the Python backend.

## Contents

- [Features](#features)
- [Install](#install)
- [Settings](#settings)
- [Using the UI](#using-the-ui)
- [Data and storage](#data-and-storage)
- [Architecture and layout](#architecture-and-layout)
- [Commands](#commands)
- [Development and testing](#development-and-testing)
- [Compatibility and upgrades](#compatibility-and-upgrades)
- [Troubleshooting](#troubleshooting)
- [Known limitations](#known-limitations)
- [Docs](#docs)
- [License](#license)

## Features

### Discover page

| Tab | What it shows |
|---|---|
| Overview | Six modules: performers with new releases, latest, trending, upcoming, new studio releases, discover performers. Toggle, reorder, set rows; trending and upcoming can sit side by side |
| Follow | Grouped by followed performer, unread groups first, unread scenes first inside a group; expand and mark all read |
| Latest | Published / preview sub-tabs with counts; date ascending by default |
| Trending | Recent trending and all-time popularity; ranges: last week / month / year / all time / since a date, plus the update time |
| Discover performers | Local updates / co-stars / trending performers; gender preference filter; drill into a performer's scenes |
| Studios | Multi-source merge by studio id, including sub-studios and box parent studios; filter and drill down |
| Settings | Overview modules, notifications and preview policy, query source, lookback window, five display caps, badge position, import defaults, ignored items, local mirror maintenance |

The header shows total counts and status text (loading / refreshed / failed). The filter
row has search, tags, sort, per-page 24/48/96, grid/list, card size, and source; all of it
is stored as device preferences and restored next time.

### Scenes and performers

- Scene card: cover, duration, studio, performers, tags, owned / rank / preview badges,
  unread outline.
- Detail dialog: full metadata, performers, tags, open on source, import state, find sources.
- Multi-select: batch import, batch ignore, batch mark read, batch follow performers of the
  selected scenes; the toolbar turns into a batch action bar in place.
- Performer popover: jump to a performer and come back to the same view, page, and scroll offset.
- Find sources: infer a query from code → studio+performer → date+performer → title, re-rank
  results by match, fold weak matches, copy magnets, push to qBittorrent / Motrix, and
  (stashdb sources only) Whisparr v3.
- Import: field preview, performer tri-state (create / link / skip), tags looked up or created
  by name, dedupe by stash-box id or scene code.
- Ignore: instant and undoable; the ignored-items page supports search, restore, and JSON
  export / import.

### Discover tabs on detail pages

- Injected on performer and studio pages; content loads lazily.
- Scans all configured boxes for scenes you do not own; `preferredBox` can pin one source.
- Window uses `recentDays` / `previewDays`; previews get their own block. At most 50 pages,
  15 s per page, 45 s total budget. Hitting the budget is not an error — what was fetched is
  shown and the status line says so.
- If a performer has no stash_id, look them up by name and write the id back after confirmation.
- Failure copy distinguishes unsupported source / not on that source / network / auth / rate limit.

### Follow, unread, badge

- Follow lists and read marks are shared server metadata, so another browser rebuilds them.
- Unread = followed performer + published (or previews counted) + not read + inside the lookback window.
- The nav badge sums per performer group (legacy rule: a scene with two followed performers counts
  twice); card outlines are deduplicated by scene.
- Any page checks once, and at most one real fetch every six hours. Turning notifications off
  hides the badge and stops polling, but read marks are still written.

## Install

### Requirements

- A current Stash release.
- Python 3 available to the Stash process (the backend is Python).
- At least one stash-box source configured in Stash.
- Jackett and a downloader only if you want find-sources / push.

### Option 1: zip

```bash
pnpm install
pnpm build:release
pnpm zip        # flat stashDiscover-vX.Y.Z.zip
```

Install that zip from Stash → Settings → Plugins (or unzip it into a `stashDiscover/`
folder inside the plugin directory), then reload plugins.

### Option 2: build and push to a local instance

```bash
pnpm install
pnpm dev:install --url http://localhost:9999/graphql --api-key <ApiKey> \
                --plugin-dir E:/stashAPP/plugins/k6cc
```

Build → copy the four artifacts → `reloadPlugins` → poll `plugins { id version }` until it
matches. You can also put the config in the git-ignored `tools/local.json`:

```json
{ "url": "http://localhost:9999/graphql", "apiKey": "...", "pluginDir": "E:/stashAPP/plugins/k6cc" }
```

### Manual

1. Copy `stashDiscover.{yml,js,css,py}` from `dist/` into `<plugin dir>/stashDiscover/`.
2. **Overwrite files, do not delete the directory** — deleting it counts as an uninstall.
3. Send `mutation { reloadPlugins }` over GraphQL (with the `ApiKey` header).
4. Reload the page and make sure "Discover" is ticked in Settings → Interface → Menu Items.

## Settings

Stash → Settings → Plugins → stashDiscover.

| Setting | Default | Notes |
|---|---|---|
| Recent Window (days) | empty = 180 | Detail-page tab lookback; 0 = unlimited |
| Preview Window (days) | empty = 7 | Future dates are previews; -1 hides, 0 = all future, N = within N days |
| Jackett API URL | empty | Jackett base or Torznab endpoint, e.g. `http://127.0.0.1:9117`; use the host IP in Docker |
| Jackett API Key | empty | Top-right of the Jackett dashboard |
| Jackett Timeout (seconds) | empty = 120 | Raise it for slow indexers, max 600 |
| Downloader (qb / motrix) | empty = qb | `qb` or `motrix` |
| Downloader URL | empty | qB Web UI `http://host:8080`; Motrix RPC or Server 2.4+ Web |
| Downloader Username | empty | qB login; can be empty for Motrix and API-key mode |
| Downloader Password / RPC Secret | empty | qB password / qB 5.2+ `qbt_` API key / Motrix RPC secret |
| Downloader Category | empty | qB only; the connection test checks it exists |
| Whisparr URL | empty | Hides the Whisparr button when empty; v3 base URL |
| Whisparr API Key | empty | Whisparr → Settings → General |
| Preferred stash-box | empty | Endpoint substring for detail-page tabs; empty = query all |
| Scene code dedupe | off | When on, equal scene codes count as the same scene; refresh to apply |
| Discover page | on | Master switch: off means no nav entry, no page, no polling; performer/studio tabs are unaffected |

> Some Stash versions return booleans as `"true"/"false"`; both are accepted. Settings you
> never touched read back as `undefined` and fall back to the defaults above.

## Using the UI

- **Entry**: "Discover" in the left nav (route `/plugins/stashDiscover`, optional `?view=`).
  The nav item shows an unread badge. Default themes put it top-left; the Sticky theme moves
  it top-right through its own rules.
- **Discover page**: header (counts / status / refresh) + top tabs + filter row + content + pager.
- **Performer / studio pages**: the extra "Discover" tab fetches only when opened; the status
  line shows scan progress, the 45 s budget, and source errors.
- **Scene card**: click to open the dialog; import, find sources, ignore from there. Batch
  actions start with the checkbox in the card corner.
- **Settings tab**: display preferences apply immediately; the lookback window is written after
  confirmation; "initialize plugin" and "rebuild this source's mirror" both ask twice.

## Data and storage

| Data | Location | Notes |
|---|---|---|
| Shared meta | server `plugin-data/stashDiscover/meta-{follow,ignore,gender,read,prefs}.json` | authoritative, merged incrementally; 8 MB per file |
| Source mirror | server `plugin-data/stashDiscover/sync/<host>/{catalog.json,chunk-*.json,studios/}` | server writes, the browser reads by fingerprint |
| Browser mirror | IndexedDB `ssdDiscoverSync` (`chunks` / `meta`) | used first when the server is unreachable |
| Device prefs | `localStorage` `SSD:dp:prefs` | sort, per page, view, source, window, caps, ... |
| Read marks | `SSD:dp:read.v1` + server `meta-read.json` | key `<endpoint>:<sceneId>` |
| Ignore | `SSD:dp:ignore.v3` (ids) + server `meta-ignore.json` (snapshots) | local holds keys only; the admin page reads the server |
| Poll state | `SSD:dp:poll.v1` | `lastAt / genAt / host` |
| Badge cache | `SSD:dp:unread.v1` | carries the counting version; recomputed after an upgrade |

Upgrades and rollbacks need no migration: plugin id, routes, directory names, DB names, and
keys are unchanged. The source dataset cache reuses the original `ssdDiscoverCache` DB
(7-day read TTL; expired and malformed records are deleted on read, with a startup sweep and an
hourly throttled sweep on write). "Initialize plugin" clears the whole DB.

## Architecture and layout

TypeScript is bundled into one file; the Python backend makes every external request. The
layering is a hard rule:

```text
ui → domain → store / api → core
```

- `domain/` is pure logic and never touches DOM, storage, or network. Anything that computes
  belongs there with a unit test.
- `store/` and `api/` never import each other; each capability has one exit (reading the mirror
  only in `store/mirror.ts`).
- Modules do not export singletons; `entry/` assembles them once and passes them down.
- i18n goes through `tc(zh, en)`; colors use theme tokens only (badge background is a legacy exception).

| Path | What it is |
|---|---|
| `src/plugin/stashDiscover.yml` | Manifest, single version source; CSP and asset mapping live here |
| `src/entry/index.ts` | The only script the manifest declares: routes, nav item, two panel injections |
| `src/core/` | Timeout tiers, rate-limit backoff, i18n, logging, error kinds, theme tokens, URL |
| `src/api/` | Stash GraphQL, stash-box, TPDB, Jackett, downloaders, Whisparr, `runPluginOperation` |
| `src/store/` | Mirror (IndexedDB), device prefs, follow / ignore / read / poll |
| `src/domain/` | Windows, unread, sorting and paging, dedupe, import plans, query terms, tag rules |
| `src/ui/` | Page shell, six views, cards, dialogs, toolbar, settings, detail-page tabs |
| `src/css/` | Style sources, concatenated in a fixed order by the build |
| `backend/stashDiscover.py` | Raw-plugin backend: mirror writes, meta, Jackett, push, maintenance |
| `build.mjs` | Five-step build plus artifact self-checks |
| `tools/` | `dev-install.mjs`, `diff-parity.mjs`, `zip.mjs`, `verify/` (V3 reusable headless/real-instance verification scripts, see `tools/verify/README.md`) |
| `tests/` | `unit/` (vitest), `python/` (unittest) |
| `docs/` | Handover, behavior, changelog, lessons; `docs/dev/` is local-only notes (long-lived `architecture.md` plus the current checklist only) |

## Commands

| Command | What it does |
|---|---|
| `pnpm build` | `src/` + `backend/` → `dist/stashDiscover.{yml,js,css,py}` |
| `pnpm build:release` | Same, minified |
| `pnpm test` | biome lint + format check → `tsc --noEmit` → build → vitest → ruff + unittest |
| `pnpm test:unit` / `pnpm test:py` | Run only one side |
| `pnpm dev:install` | Build, copy into the local plugin dir, `reloadPlugins`, poll the version |
| `pnpm zip` | Flat `stashDiscover-vX.Y.Z.zip` |
| `node tools/diff-parity.mjs` | Differential parity run against the original implementation |
| `node tools/verify/verify-backfill-ui.mjs` | Backfill UI headless regression with page-level mocks (deploy current build to 9999 first; see `tools/verify/README.md`) |

`pnpm dev:install` reads `STASH_URL` / `STASH_API_KEY` / `STASH_PLUGIN_DIR`, or a git-ignored
`tools/local.json` (`{"url": ..., "apiKey": ..., "pluginDir": ...}`).

## Development and testing

```bash
pnpm install
pnpm test          # lint / format / typecheck / build / vitest / ruff + unittest
pnpm dev:install   # install into the local instance and verify the version
```

- Unit tests cover all of `domain/`, chunking and pruning in `store/`, and formatting / timeout
  decisions in `core/`. Backend tests cover op inputs and outputs, mirror writes, ignore
  eviction, and push parameter assembly against fake HTTP.
- Any change to fetching or caching needs a unit test. UI changes need at least three
  screenshots: default theme, Sticky, and 390 px width.
- Parity runs use two instances: the new build on 9999, the original v2.10.1 on 9998. Compare
  copy, counts, and order page by page at the same viewport.
- Use DevTools `emulate` for viewports (`resize_page` is unreliable in some environments) and
  read `innerWidth` back to confirm.

## Compatibility and upgrades

- **Data**: paths, DB names, and keys match the shipped plugin exactly; no migration script.
- **Routes**: `/plugins/stashDiscover`; the nav item id and menu toggle are unchanged.
- **Settings**: yml keys unchanged; legacy `capPerActor` / `capPerStudio` are read-only fallbacks.
- **CSP**: a new source domain must also be added to `csp.connect-src` in
  `src/plugin/stashDiscover.yml`, or the browser blocks it.
- **Reverse proxy**: Jackett aggregate searches often exceed 60 s on slow indexers; raise the
  proxy read timeout to **180 s or more**.
- **Docker**: do not use `localhost` for Jackett or the downloader; use the host IP or
  `host.docker.internal`.

## Troubleshooting

**No "Discover" entry after installing?**
Check the `Discover page` master switch, then Settings → Interface → Menu Items, and finally
confirm `plugins { id version }` reports the new version after `reloadPlugins`.

**The page renders but has no cards?**
You need a configured stash-box and performers / studios already linked to source records;
otherwise the mirror has nothing to show. The "local mirror" block count in Settings tells you
whether any data was fetched.

**Code changes do not show up?**
Look for a second yml with the same id (Stash may load that one instead), and check the reported
version. `pnpm dev:install` warns about the first and verifies the second.

**Badge does not update?**
It fetches at most once every six hours. Importing follows or a counting-version change bypasses
the throttle; you can also refresh the Discover page manually.

**Mojibake in Chinese / Japanese titles?**
The backend forces UTF-8 on all three std streams. If it still happens, make sure Stash runs the
plugin with Python 3.

**Everything is slow after a rate limit?**
A source that returned 429 enters a five-minute penalty with a one-second request gap. Wait it
out or switch sources.

**Find-sources is slow or gets cut off?**
Check the Jackett timeout (default 120 s) and make sure the reverse-proxy read timeout is at
least 180 s.

## Known limitations

1. TPDB truncation protection uses a row-count-ratio heuristic (`SYNC_TRUNC_RATIO = 0.5`) that
   remains conservative. A `full` fetch that truncates without crossing the threshold may still
   treat old chunks outside the truncated window as removed. Shelved until real truncation samples
   are available.
2. Device-local display preferences (sort order, page size, grid/list mode, card size, badge
   position, overview layout, and caps) stay on this device by design. Cross-device sync covers the
   `meta-prefs` whitelist plus gender / follow / ignore / read data and the server-side mirror.
3. Read marks are persisted to `localStorage` immediately but merged to the server in 1.5 s batches
   (flushed on `pagehide` / tab hide). A browser crash inside that window can lose the latest batch
   (≤1.5 s) of server sync; after reload the server mirror can roll those scenes back to unread.
4. Only Chrome/Chromium-based browsers are supported (Safari is untested; no test environment,
   shelved).

## Docs

| Doc | Content |
|---|---|
| [Behavior](docs/BEHAVIOR.md) | All decision rules: windows, unread, sorting, cache, timeouts, push |
| [Changelog](docs/CHANGELOG.md) | Version line, phase table, and recent round summaries |

Architecture/handover and lessons docs are kept locally (`docs/dev/architecture.md`, `docs/LESSONS.md`) and are
not committed.

Development notes (`AGENTS.md`, `docs/dev/`) are kept locally and are not committed.

V3 keeps its own sediment rules (`AGENTS.md`「经验与脚本沉淀」): reusable lessons in `docs/LESSONS.md` / `docs/BEHAVIOR.md` / `docs/CHANGELOG.md`, reusable scripts in `tools/verify/` (index: `tools/verify/README.md`). The old repo's `stash-jav-tools/stash-testkit` belongs to v2 and is not used for V3.

## License

AGPL-3.0-only. See [LICENSE](LICENSE); provenance and attribution in [NOTICE](NOTICE).
