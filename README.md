<p align="center"><img src="apps/web/public/assets/bookadarr.png" width="96" alt="Bookadarr logo"></p>
<h1 align="center">Bookadarr</h1>
<p align="center">A self-hosted home for ebooks, audiobooks and podcasts. Find them, download them, and read or listen in the same app.</p>
<p align="center">
  <a href="https://github.com/SpAwMking24/bookadarr/releases/latest">Latest release</a> ·
  <a href="https://spawmking24.github.io/bookadarr/">Setup guides</a> ·
  <a href="https://github.com/SpAwMking24/bookadarr/releases/latest/download/bookadarr-setup.mp4">Setup video</a> ·
  <a href="https://github.com/SpAwMking24/bookadarr/releases/latest/download/bookadarr-android.apk">Android app</a>
</p>

<p align="center"><img src="docs/images/library.png" alt="Bookadarr library with book covers" width="820"></p>

## What it does

- **Finds and downloads books.** Ask for a book and Bookadarr searches your sources, picks a match, downloads it and adds it to your library.
- **Reads and plays them.** An ebook reader and an audiobook player are built in, with your place saved on every device and offline saving on your phone.
- **Keeps both formats together.** The ebook and audiobook of a title share one page.
- **Helps you find the next one.** Browse trending books, awards and new releases, follow authors and series, and try ebook and audio samples.
- **Plays podcasts.** Browse popular shows by category, follow the ones you like, save episodes for offline and carry on where you stopped.
- **Goes where you read.** Send books to a Kindle, download them in another format, or open your library in KOReader and other OPDS apps.
- **Upgrades quietly.** Optionally fetches your preferred format when one turns up for a book you own.
- **Follows your wish lists** from Hardcover, Open Library and CSV files.
- **Works for a household.** Separate accounts, library access, request limits, and sign-in with OpenID Connect or Plex.

| Works with | |
| --- | --- |
| Sources | Prowlarr, MyAnonamouse, Soulseek (slskd), AudiobookBay |
| Download clients | qBittorrent, Transmission, Deluge, SABnzbd, NZBGet, slskd |
| Book details | Hardcover, Open Library, Google Books, Audible |
| Podcasts | Apple's public directory and charts, or any feed address |
| Notifications | Discord, ntfy, Apprise, webhooks |

<p align="center">
  <img src="docs/images/ebook-reader.png" alt="Built-in ebook reader" width="410">
  <img src="docs/images/audiobook-player.png" alt="Built-in audiobook player" width="410">
  <img src="docs/images/podcast-discover.png" alt="Podcast discovery" width="410">
  <img src="docs/images/guide/18-downloads.png" alt="Downloads with progress" width="410">
</p>
<p align="center">
  <img src="docs/images/library-mobile.png" alt="Library on a phone" width="230">
  <img src="docs/images/ebook-reader-mobile.png" alt="Ebook reader on a phone" width="230">
  <img src="docs/images/audiobook-player-mobile.png" alt="Audiobook player on a phone" width="230">
</p>

Screenshots use demo books and podcasts with generated artwork.

## Install

You need Docker. Save this as `compose.yaml`, then change both passwords, `PUBLIC_URL`, the user ID and the `./data` folder.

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
mkdir -p config data && docker compose up -d
```

Open the address you set and create the first account. A setup guide takes you through the rest.

[![Watch the setup video](docs/images/guide/setup-preview.gif)](https://github.com/SpAwMking24/bookadarr/releases/latest/download/bookadarr-setup.mp4)

On TrueNAS? Follow the [TrueNAS guide](docs/guide/truenas.md).

## Guides

- [Install](docs/guide/install.md) · [TrueNAS](docs/guide/truenas.md) · [First setup](docs/guide/first-setup.md) · [Phone apps](docs/guide/phone.md)
- [Library folders](docs/guide/folders.md) · [Download clients](docs/DOWNLOAD-CLIENTS.md) · [Sources](docs/guide/sources.md) · [Reading accounts](docs/guide/reading-accounts.md)
- [Read and listen](docs/guide/reading.md) · [Podcasts](docs/guide/podcasts.md) · [Reading apps and Kindle](docs/guide/reading-apps.md) · [Layouts](docs/guide/appearance.md) · [Family accounts](docs/guide/accounts.md)
- [Update and back up](docs/guide/updating.md) · [Fix problems](docs/guide/troubleshooting.md) · [Server settings](docs/DOCKER.md) · [Development](docs/DEVELOPMENT.md)

## Origins and thanks

Bookadarr began as a fork of [logabell/dewarr](https://github.com/logabell/dewarr) and keeps its MIT licence and history. Thanks to the original author and contributors, and to [@Porthorion](https://github.com/Porthorion) for the AudiobookBay fixes that were adapted upstream.

## License

[MIT](LICENSE). Third-party libraries and assets retain their own licenses; see [notices](docs/notices/).
