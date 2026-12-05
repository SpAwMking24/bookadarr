<p align="center"><img src="apps/web/public/assets/bookadarr.png" width="96" alt="Bookadarr logo"></p>
<h1 align="center">Bookadarr</h1>
<p align="center">A self-hosted home for your ebooks and audiobooks: find them, download them, import them, and read or listen in the same app.</p>

<p align="center">
  <img src="docs/images/library.png" alt="Bookadarr library on desktop with book covers" width="760">
</p>

<p align="center">
  <img src="docs/images/book-detail.png" alt="Bookadarr book page with frosted synopsis box and overhanging cover" width="760">
</p>

### Built-in ebook reader and audiobook player

<p align="center">
  <img src="docs/images/ebook-reader.png" alt="Bookadarr built-in ebook reader on desktop" width="760">
</p>

<p align="center">
  <img src="docs/images/audiobook-player.png" alt="Bookadarr built-in audiobook player with chapters on desktop" width="760">
</p>

### Phone layout

<p align="center">
  <img src="docs/images/library-mobile.png" alt="Bookadarr library on a phone" width="230">
  <img src="docs/images/ebook-reader-mobile.png" alt="Bookadarr ebook reader on a phone" width="230">
  <img src="docs/images/audiobook-player-mobile.png" alt="Bookadarr audiobook player on a phone" width="230">
</p>

Screenshots use demo data and generated illustrated covers, not a real library.

## What it does

Bookadarr connects the pieces of a self-hosted book setup so you do not have to. Tell it which books you want, and it searches your sources, picks a release, sends it to your download client, imports the result into your library, and makes it readable and playable straight away.

### Reading and listening
- **Built-in MIT ebook reader** with two-page desktop layout, font and theme controls, chapter navigation and saved progress, so there is no separate reading server to run.
- **Built-in audiobook player** with a full-screen player sheet, chapter list, playback speed, sleep timer, skip controls and saved progress.
- **Chapterized M4B** merging, which turns a multi-file MP3 download into one audiobook with a chapter per file before import.
- **Installable on phones** as a full-screen app on Android and iOS, with a layout built around a bottom tab bar.

### Finding books
- **Discover** shelves for collections, awards, trending books, new releases and recommendations based on the lists you follow.
- **Author and series follows** that watch for future books, with reviewed back-catalogue selection and release-day requests.
- **Library views** by book, author or series, with a compact grid and filters kept out of the way until you ask for them.

### Reading accounts
- **Hardcover guided setup:** paste one API token, then choose which status shelves to track (Want to Read, Currently Reading, Read, Paused, Did Not Finish). Your own Hardcover lists can be followed too.
- **Open Library:** enter a username and pick from the public reading-log shelves.
- **Coming from Goodreads or StoryGraph?** Goodreads closed its feeds and StoryGraph has no public API. Export from either, upload the file to Hardcover, and Bookadarr follows it from there.

### Downloads
- **Automatic acquisition:** eligible releases are chosen by your source and format priorities and sent on without manual review. Automatic downloads are off until you turn them on.
- **Sources:** Prowlarr, MyAnonamouse, AudiobookBay and Soulseek (slskd). **Download client:** qBittorrent.
- **Paced requests,** with cooldowns so indexers do not rate-limit you, and author and list downloads run in small blocks.
- **Import reliability tools** for downloads that stop at the library check, with recovery screens.

### Household and operations
- Individual accounts, permissions and request quotas.
- Sign-in with OpenID Connect (Authentik, Pocket ID, Authelia) or Plex.
- Notifications through Discord, ntfy, Apprise and JSON webhooks.
- PostgreSQL storage, with migrations and background jobs handled by the container.

## Install

You need Docker and a folder for your configuration and books. Bookadarr runs as two containers: the app and PostgreSQL. No Git, Python or `.env` file is required.

The image is published as `ghcr.io/spawmking24/bookadarr`. Use `latest` for the newest stable release, `vX.Y.Z` to pin a specific release, or `main` to follow the latest build from the main branch. The `dev` tag is reserved for development builds.

### Docker Compose (recommended)

Save this as `compose.yaml`. This example is compatible with TrueNAS Compose app validation (no top-level project `name`). Change both passwords to the same value, set `PUBLIC_URL` to the address you will use in your browser, and adjust `PUID`, `PGID` and the folders to suit your server.

```yaml
services:
  bookadarr:
    image: ghcr.io/spawmking24/bookadarr:latest
    environment:
      PUID: 1000
      PGID: 1000
      TZ: Europe/London
      PUBLIC_URL: http://localhost:8000
      DB_HOST: postgres
      DB_NAME: bookadarr
      DB_USER: bookadarr
      DB_PASSWORD: change-me
    volumes:
      - ./config:/config
      - ./data:/data
    ports:
      - "8000:8000"
    depends_on:
      postgres:
        condition: service_healthy
    restart: unless-stopped
    stop_grace_period: 35s

  postgres:
    image: postgres:18
    environment:
      POSTGRES_DB: bookadarr
      POSTGRES_USER: bookadarr
      POSTGRES_PASSWORD: change-me
    volumes:
      - postgres:/var/lib/postgresql
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U bookadarr -d bookadarr"]
      interval: 5s
      timeout: 5s
      retries: 12
    restart: unless-stopped

volumes:
  postgres:
```

```sh
mkdir -p config data
docker compose up -d
```

Open `http://localhost:8000` (or your server's address) and create the first account.

### TrueNAS and other app managers

Create two apps from the same images: PostgreSQL 18, and `ghcr.io/spawmking24/bookadarr` with the environment variables above. Map `/config` and `/data` to persistent datasets, and publish port 8000. Pull a specific tag with `sudo docker pull ghcr.io/spawmking24/bookadarr:<tag>` and set the same tag in the app's image settings.

### First setup

Optional: set `BOOK_GOOGLE_BOOKS_API_KEY` in the Bookadarr app environment to authenticate Google Books metadata requests and use the quota attached to your Google Cloud project. Keep the key in your deployment's secret/environment settings, not in the repository.

1. **Settings, Libraries:** add the folders where finished ebooks and audiobooks should live.
2. **Settings, Download sources and clients:** connect Prowlarr (or MyAnonamouse, AudiobookBay, slskd) and qBittorrent.
3. **Settings, Metadata:** add a Hardcover token. When creating it, enable `read:catalog`, `read:me:content`, `read:lists`, `read:library:public`, `read:users`, and `write:lists`. If status-shelf sync is refused, also enable `read:library`. [Create a token with those scopes selected](https://hardcover.app/account/api/keys/new?scope=read:catalog+read:me:content+read:lists+read:library:public+read:users+write:lists).
4. **Settings, Reading accounts:** connect Hardcover or Open Library and choose the shelves to track.
5. Optional: switch on automatic downloads once you are happy with your source priorities.

### Install it as a phone app

Open Bookadarr in your phone's browser over HTTPS. On Android (Chrome), open the menu and choose Install app. On iOS (Safari), tap Share and then Add to Home Screen. It opens full screen without the browser's address bar. Bookadarr does not cache the library offline, so it needs a connection.

### Keeping safe and updating

Bookadarr creates its encryption key in `/config` on first start. Keep that folder and the PostgreSQL volume safe, and back them up before upgrading.

```sh
docker compose pull
docker compose up -d
```

## Documentation

[Settings, folders, backups and upgrades](docs/DOCKER.md) · [Reading accounts](docs/READING-ACCOUNTS.md) · [Metadata and discovery sources](docs/METADATA-SOURCES.md) · [Download clients](docs/DOWNLOAD-CLIENTS.md) · [MAM proxy setup](docs/MAM-PROXY.md) · [Request quotas](docs/REQUEST-QUOTAS.md) · [Notifications](docs/NOTIFICATIONS.md) · [OpenID Connect](docs/OIDC.md) · [Plex sign-in](docs/PLEX.md) · [Development](docs/DEVELOPMENT.md)

## Status

Early release, run by one person for a personal setup. Expect rough edges. Stable container images are published to GHCR when a version tag (for example, `v0.1.0`) is pushed. Builds from `main` are published separately as `main`. Some pages in `docs/` still describe features inherited from the original project and are being reviewed.

## Origins and thanks

Bookadarr began as a fork of [logabell/dewarr](https://github.com/logabell/dewarr) and keeps its MIT licence and history. Thanks to the original author and contributors, and to [@Porthorion](https://github.com/Porthorion) for the AudiobookBay fixes that were adapted upstream.

## License

[MIT](LICENSE). Third-party libraries and assets retain their own licenses; see [notices](docs/notices/).
