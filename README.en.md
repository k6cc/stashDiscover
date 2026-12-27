# stashDiscover

**English** | [简体中文](https://github.com/k6cc/stashDiscover/blob/main/README.md)

A Stash plugin that finds scenes on your configured stash-box sources that your library does not own yet, for browsing, following, importing, backfill, and finding download sources.

## Features

| Feature | What it does |
|---|---|
| Discover page | Overview, Follow, Latest, Trending, Discover performers, Studios, and Settings; supports search, tag filtering, sorting, paging, grid / list views, and multi-select |
| Discover tabs | Adds a Discover tab to performer and studio pages, scanning all configured stash-box sources for unowned scenes and merging sources by scene code; performers or studios without a source ID can be looked up by name and linked |
| Follow and unread | Follow lists are grouped by performer with unread first; follows and read marks are stored as shared server data, so another browser can restore them; unread counts follow the lookback and preview settings |
| Import and ignore | Preview fields before importing and choose create / link / skip for performers; ignored items can be searched, restored, exported, and imported |
| Backfill | Subscribe to scenes you want to fill, search candidates automatically, push them to a downloader, and link them after download; supports filter rules, quotas, and history |
| Find sources and push | Infers query terms from scene code, performers, and title, ranks results by match quality, and copies magnets or pushes to qBittorrent, Motrix, or Whisparr v3 |
| Trailers and screenshots | Scene details can show trailers and screenshots, with optional server-side persistent cache, prefetch, and cache cleanup |
| Storage | Follows, ignored items, read marks, gender preference, and shared settings live on the server; when offline, the most recent local data is shown first |

## Requirements

- Stash (a recent version recommended)
- Python 3 available to the Stash process
- At least one stash-box configured in Stash
- Optional: Jackett / Prowlarr, qBittorrent / Motrix, Whisparr v3 (needed for find-sources, pushing, and backfill)

## Install

### From a release

1. Download the latest `stashDiscover-vX.Y.Z.zip`.
2. Install the zip via Stash → Settings → Plugins, or unzip it into `<Stash plugin directory>/stashDiscover/`.
3. Reload plugins and refresh the page.

When overwriting files, do not delete the plugin directory — Stash treats a deleted directory as an uninstall.

### Build from source

```bash
pnpm install
pnpm build:release
pnpm zip          # creates stashDiscover-vX.Y.Z.zip
```

### Docker / Linux

- The official `stashapp/stash` production image includes Python 3; custom images must make `python3` available to the Stash process.
- Set `init: true` in Compose so the container reaps background processes started by the plugin.
- The plugin directory must be writable and support symlinks; a read-only plugin directory or a share without symlink support prevents local trailer / screenshot caching.
- Inside the Stash container, `localhost` refers to the container itself; use the host IP or `host.docker.internal` for the indexer, downloader, Whisparr, and proxy.
- When the downloader / Whisparr and Stash see different mount paths, fill in the save path / Stash path or the Whisparr root mapping.

## Configuration

### Plugin settings

Configure under Stash → Settings → Plugins → stashDiscover:

| Group | What it covers |
|---|---|
| Sources and windows | Detail-tab lookback window, preview window, preferred stash-box |
| Indexer | Jackett / Prowlarr URL, API key, and timeout |
| Downloader | Downloader type, URL, credentials, save path, and Stash-side path mapping |
| Whisparr | v3 URL, API key, and root-folder mapping; an alternative to the built-in downloader flow |
| Backfill | Whether to pre-create a metadata-only scene when subscribing |
| Trailers and screenshots | Independent switches for querying trailers and screenshots |
| Discover page | Master switch: off disables the Discover page and follow alerts; performer and studio Discover tabs stay available |

### Discover page settings

The Settings tab on the Discover page provides overview modules, alert and preview policy, query sources, lookback window, display caps, default badge, default import fields, gender preference, ignored-item management, and local mirror maintenance.

## Data and compatibility

- Plugin id, routes, settings keys, and the data directory match the original plugin; upgrades and rollbacks need no migration.
- Follows, ignored items, read marks, gender preference, and shared settings are stored on the server; display preferences such as sorting, page size, and view mode stay on the current device.
- Source data is reused and cached; when offline or the server is unreachable, the latest local cache is shown first.
- "Initialize plugin" clears plugin data and caches — back up first.

## Known limitations

- Only Chrome / Chromium-based browsers are supported; Safari is untested.
- Display preferences do not sync across devices; cross-device sync covers follows, ignored items, read marks, gender preference, and shared settings only.
- If TPDB data is truncated, old scenes outside the window can be treated as removed in extreme cases; waiting for real truncation samples to calibrate.
- Closing the page very quickly can leave the latest small batch of read marks unsynced; after reopening, those scenes may appear unread again.

## Docs

| Doc | Content |
|---|---|
| [Behavior](docs/BEHAVIOR.md) | Full rules for windows, unread state, sorting, caching, and pushing |
| [Changelog](docs/CHANGELOG.md) | Version line and feature summary |

## License

AGPL-3.0-only. See [LICENSE](LICENSE); provenance and attribution are in [NOTICE](NOTICE).
