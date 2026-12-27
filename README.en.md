# stashDiscover

**English** | [简体中文](https://github.com/k6cc/stashDiscover/blob/main/README.md)

A Stash plugin that finds scenes on your configured stash-box sources that your library does not own yet, for browsing, following, importing, backfill, and finding download sources.

## Main views

### Overview

Overview collects new releases from followed performers, latest releases, popular content, and upcoming titles, organized by the lookback window and gender preference. Subscribed and already-owned scenes are easy to tell apart, so you can focus on what is still missing.

![Overview](docs/screenshots/en/overview.jpg)

### Following

The follow list is grouped by performer and shows new releases and unread counts. Unread state follows the lookback window, release status, and preview policy. Follows, read marks, and ignored items are stored on the server, so another browser or device can restore them. Performers from library favorites can be imported into the follow list, and followed items support batch marking as read, ignored, subscribed, or imported.

![Following](docs/screenshots/en/follow.jpg)

### Latest and Trending

Latest lists source scenes by release date, separates published scenes from previews, and supports ordering by date, title, performer count, or unread state, with filtering by title, performer, studio, tag, source, and gender preference. Trending provides both recent trending and all-time popularity lists, keeps already-owned scenes, and supports viewing by original rank or date.

![Latest](docs/screenshots/en/latest.jpg)

![Trending](docs/screenshots/en/trending.jpg)

### Performers

Performers provides local updates, co-starred performers, and the trending performer list. Local updates come from new releases of followed performers within the lookback window. Co-starred performers collect people who appeared alongside performers in your library, with performer lists plus details such as age and nationality maintained by the server and reused locally. The trending performer list comes from the source's popular performers. Performers can be ordered by name, co-appearance count, latest release, or co-star count, and support batch marking as read, ignored, subscribed, or imported.

![Performers](docs/screenshots/en/performers.jpg)

### Studios

Studios collects favorited studios and their new releases, and updates the display when favorites change. Studios can be organized by unread state, release date, and performer count, and their scene lists support batch marking as read, ignored, subscribed, or imported.

![Studios](docs/screenshots/en/studios.jpg)

### Backfill

Backfill manages subscriptions, downloads, and history for scenes you want to fill: it searches candidates automatically, evaluates them with filter rules, pushes them to qBittorrent, Motrix, or Whisparr v3, and links them after download completes. It supports manually imported subscriptions, count and size quotas, and queries for failed, completed, and deleted records. Subscribed scenes that are not in the library yet are directly identifiable in Discover and Discover lists.

![Backfill](docs/screenshots/en/backfill.jpg)

### Narrow screens

Narrow screens keep the main browsing, filtering, and batch-processing capabilities, with all core views usable.

<table>
  <tr>
    <td><img src="docs/screenshots/en/narrow-overview.jpg" width="240" alt="Narrow overview"></td>
    <td><img src="docs/screenshots/en/narrow-follow.jpg" width="240" alt="Narrow following"></td>
    <td><img src="docs/screenshots/en/narrow-performers.jpg" width="240" alt="Narrow performers"></td>
  </tr>
</table>

## More capabilities

| Capability | What it does |
|---|---|
| Discover tabs on detail pages | Collects unowned scenes from all configured sources on performer and studio pages, merging multiple sources by scene code; performers or studios without a source ID can be looked up by name and linked |
| Import and ignore | Preview writable fields before importing and choose create, link, or skip for performers; ignored scenes and performers can be searched, restored, exported, and imported |
| Trailers and screenshots | Scene details provide trailers and screenshots, with optional server-side persistent cache, prefetch, and cache cleanup; cache stays in the plugin data directory across plugin upgrades or reinstalls |
| Find sources and push | Infers query terms from scene code, performers, and title, ranks candidates by match quality, and copies magnets or pushes to qBittorrent, Motrix, or Whisparr v3 |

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
