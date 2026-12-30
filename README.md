<p align="center"><img src="apps/web/public/assets/bookadarr.png" width="84" alt="Bookadarr logo"></p>
<h1 align="center">Bookadarr</h1>
<p align="center">A self-hosted library for ebooks, audiobooks, magazines and podcasts.</p>
<p align="center">
  <a href="#get-started">Install</a> ·
  <a href="#video-guides">Video guides</a> ·
  <a href="https://github.com/SpAwMking24/bookadarr/wiki">Wiki</a> ·
  <a href="CHANGELOG.md">Build notes</a> ·
  <a href="https://github.com/SpAwMking24/bookadarr/releases/latest/download/bookadarr-android.apk">Stable Android APK</a> ·
  <a href="https://github.com/SpAwMking24/bookadarr/releases/latest">Latest release</a>
</p>

[![Discover with recent books, genres and the five main tabs](docs/images/guide/19-discover.png)](https://github.com/SpAwMking24/bookadarr/wiki/Layouts)

Search for a title, choose ebook or audio, and Bookadarr finds a matching release, downloads it and adds it to your library. Read, listen or save a copy for a journey. Each person in the household has their own shelves and progress.

## Development build 117

Start with the [guided Compose installer](docs/guide/install.md) or [TrueNAS instructions](docs/guide/truenas.md). Existing installations can check their build in **Settings → Updates**. See the [settings guide](docs/guide/settings.md) for what is required, what runs automatically and what can wait.

Open [Settings → Appearance](docs/guide/appearance.md) for seven classic themes, twenty illustrated themes, custom icons, page layouts and sidebar controls. The [compact Downloads queue](docs/guide/reading.md) includes issue covers and clickable counts. These changes are in the numbered development builds, not the older stable release.

## What's new in 1.1.4

Magazine issues open inside the Android app. Swipe to turn pages, or choose **Appearance → Page turn → Paper curl** and drag from an edge to reveal the next page. Magazine downloads now share the book queue and leave it when they reach your library.

**Magazines** groups titles by genre and country. Open a cover for issue history, follow a magazine or comic, or save one issue. All signed-in users can read the shared shelf. See [magazine titles, subscriptions, storage and access](docs/guide/magazines.md).

Choose **Settings → Profile picture** to select one of 24 icons or upload a photo. On desktop, you can also click your picture in the top bar.

In **Settings → Users & access**, administrators can grant Podcasts separately from Audiobooks and Ebooks. Existing users keep their podcast access. Calendar days now show cover art and creator names. See the [build notes](CHANGELOG.md) for details.

## 1.1.0

See the [1.1.0 release](https://github.com/SpAwMking24/bookadarr/releases/tag/v1.1.0) for the Android APK and release notes. For Docker or TrueNAS, use `ghcr.io/spawmking24/bookadarr:v1.1.0` to stay on this version.

- **Release calendar:** Open **Discover → Calendar** for separate ebook and audiobook dates and episodes from followed podcasts. Choose **Customise view → Agenda** for a chronological list.
- **Personal watchlists:** Choose **Manage watchlist**, select author, book title, genre, podcast show or keyword, then **Add watch**. Turn on **Watchlist only** to see matches. Watching a release does not request a download.
- **Automatic downloads:** Follow an author, choose the books and formats you want, then review the list. Bookadarr skips formats you already own.
- **Download progress:** See percentage and ETA in the transfer bar, followed by conversion and import progress when available. On phones, swipe the bottom navigation sideways to reach Downloads and Settings.

See the [full build notes](CHANGELOG.md) or check the [Android development builds](https://github.com/SpAwMking24/bookadarr/actions/workflows/android.yml) for the latest signed test APK.

## Get started

| Where are you installing? | Start here |
| --- | --- |
| Docker Compose | [Download compose.yaml](https://raw.githubusercontent.com/SpAwMking24/bookadarr/main/compose.yaml) and follow the [Docker guide](https://github.com/SpAwMking24/bookadarr/wiki/Install). |
| TrueNAS | Use [Install via YAML](https://github.com/SpAwMking24/bookadarr/wiki/TrueNAS) with your own dataset paths and permissions. |
| Already running Bookadarr? | [Back up and update](https://github.com/SpAwMking24/bookadarr/wiki/Update-and-back-up), or [set up automatic updates](https://github.com/SpAwMking24/bookadarr/wiki/Update-and-back-up#update-automatically). |

**Which image?** Use `ghcr.io/spawmking24/bookadarr:latest` for stable releases or `ghcr.io/spawmking24/bookadarr:main` for the newest development build. See the [build notes](CHANGELOG.md) for changes since the last release.

After installation, [create your first account](https://github.com/SpAwMking24/bookadarr/wiki/First-setup), choose your [library folders](https://github.com/SpAwMking24/bookadarr/wiki/Library-folders), then connect a [download client](https://github.com/SpAwMking24/bookadarr/wiki/Download-clients) and [source](https://github.com/SpAwMking24/bookadarr/wiki/Download-sources). If you only want to read books you already own, you can skip the download connections.

## Video guides

Choose a preview to play a short MP4. Each step is captioned, so you can follow along without sound.

| [First setup · 1:00](https://spawmking24.github.io/bookadarr/videos/setup.mp4) | [Discover and read · 0:45](https://spawmking24.github.io/bookadarr/videos/discover.mp4) | [Offline podcasts · 0:45](https://spawmking24.github.io/bookadarr/videos/podcasts.mp4) |
| --- | --- | --- |
| [![First setup video](docs/images/guide/02-library-folders.png)](https://spawmking24.github.io/bookadarr/videos/setup.mp4) | [![Customise Discover video](docs/images/guide/20-view.png)](https://spawmking24.github.io/bookadarr/videos/discover.mp4) | [![Offline podcast video](docs/images/guide/23-saved.png)](https://spawmking24.github.io/bookadarr/videos/podcasts.mp4) |
| Create an account, choose folders and test connections. | Arrange shelves, open a book and use the player. | Find a show, save an episode and listen offline. |

## Inside Bookadarr

### One book, both formats

Open a title to switch between its ebook and audiobook. Try available samples, change the reader’s type size or set a sleep timer in the player.

[![Book page with reading, listening and offline controls](docs/images/book-detail.png)](https://github.com/SpAwMking24/bookadarr/wiki/Read-and-listen)

<p align="center">
  <a href="https://github.com/SpAwMking24/bookadarr/wiki/Read-and-listen#ebooks"><img src="docs/images/ebook-reader.png" alt="Two-page ebook reader" width="47%"></a>
  <a href="https://github.com/SpAwMking24/bookadarr/wiki/Read-and-listen#audiobooks"><img src="docs/images/audiobook-player.png" alt="Audiobook player and chapters" width="47%"></a>
</p>

### Make the library yours

In **Discover → For you**, open **Customise view → Choose shelves** to move or hide rows. **Lists & series** brings together Collections, Awards, Your lists and Your series.

[![Library with ebook and audiobook availability on the covers](docs/images/library.png)](https://github.com/SpAwMking24/bookadarr/wiki/Layouts)

### Follow shows and listen offline

Find shows by category, search by name or paste an RSS feed. Tap the cloud beside an episode over HTTPS, then look in **Podcasts → On this device**. Your listening position syncs when you reconnect.

<p align="center">
  <a href="https://github.com/SpAwMking24/bookadarr/wiki/Podcasts"><img src="docs/images/podcast-discover-mobile.png" width="29%" alt="Find podcasts by category"></a>
  <a href="https://github.com/SpAwMking24/bookadarr/wiki/Podcasts#save-for-offline"><img src="docs/images/offline-mobile.png" width="29%" alt="A saved episode ready to play without a connection"></a>
  <a href="https://github.com/SpAwMking24/bookadarr/wiki/Read-and-listen"><img src="docs/images/audiobook-player-mobile.png" width="29%" alt="Audiobook controls on a phone"></a>
</p>

Screenshots use demo books, podcast episodes and generated artwork. The setup demonstrations use example connections.

## Guides and integrations

| I want to… | Guide |
| --- | --- |
| Check a request | [Downloads and manual selection](https://github.com/SpAwMking24/bookadarr/wiki/Read-and-listen#follow-your-downloads) · [Failed downloads](https://github.com/SpAwMking24/bookadarr/wiki/Failed-downloads) |
| Read on another device | [Android, iPhone and iPad](https://github.com/SpAwMking24/bookadarr/wiki/Phone-apps) · [Kindle, OPDS, conversion and upgrades](https://github.com/SpAwMking24/bookadarr/wiki/Reading-apps-and-Kindle) |
| Bring in wish lists | [Hardcover, Open Library and CSV](https://github.com/SpAwMking24/bookadarr/wiki/Reading-accounts) |
| Share a library | [Family accounts](https://github.com/SpAwMking24/bookadarr/wiki/Family-accounts) · [Request limits](https://github.com/SpAwMking24/bookadarr/wiki/Request-limits) · [OpenID Connect](https://github.com/SpAwMking24/bookadarr/wiki/OpenID-Connect) · [Plex](https://github.com/SpAwMking24/bookadarr/wiki/Plex-sign-in) |
| Connect services | [Prowlarr, MyAnonamouse, Soulseek and AudiobookBay](https://github.com/SpAwMking24/bookadarr/wiki/Download-sources) · [Supported download clients](https://github.com/SpAwMking24/bookadarr/wiki/Download-clients) · [Notifications](https://github.com/SpAwMking24/bookadarr/wiki/Notifications) |
| Maintain the server | [Server settings](https://github.com/SpAwMking24/bookadarr/wiki/Server-settings) · [Connection health](https://github.com/SpAwMking24/bookadarr/wiki/Connection-health) · [Troubleshooting](https://github.com/SpAwMking24/bookadarr/wiki/Fix-problems) · [Development](docs/DEVELOPMENT.md) |

[Browse the full wiki](https://github.com/SpAwMking24/bookadarr/wiki) · [Read the guides on GitHub Pages](https://spawmking24.github.io/bookadarr/) · [Report a problem](https://github.com/SpAwMking24/bookadarr/issues)

## Origins and thanks

Bookadarr began as a fork of [logabell/dewarr](https://github.com/logabell/dewarr) and keeps its MIT licence and history. Thanks to the original author and contributors, and to [@Porthorion](https://github.com/Porthorion) for the AudiobookBay fixes that were adapted upstream.

## License

[MIT](LICENSE). Third-party libraries and assets retain their own licenses; see [notices](docs/notices/).
