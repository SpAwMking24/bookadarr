# Install on TrueNAS

For the interface shown here, use `ghcr.io/spawmking24/bookadarr:build-117` to pin this build, or `:main` to follow development. Keep existing configuration, database and data mounts on upgrades. Do not run the fresh-install helper against an existing app. See [in-app updates](../updates.md) for the optional main-channel host helper.

This works on TrueNAS versions that run apps with Docker Compose.

The example uses the stable `:latest` image. For the new Discover tabs and offline podcasts shown in the screenshots, change the Bookadarr image to `ghcr.io/spawmking24/bookadarr:main`. Leave the PostgreSQL image unchanged.

1. Create a dataset for books and one for Bookadarr's configuration, for example `/mnt/tank/media` and `/mnt/tank/apps/bookadarr`.
2. Open **Apps**, **Discover Apps**, the three-dot menu, then **Install via YAML**.
3. Name the app `bookadarr` and paste the text below. Change `tank`, both passwords, the address and the user ID.

```yaml
services:
  bookadarr:
    image: ghcr.io/spawmking24/bookadarr:latest
    environment:
      PUID: 568
      PGID: 568
      TZ: Europe/London
      PUBLIC_URL: http://truenas.local:8000
      DB_HOST: postgres
      DB_NAME: bookadarr
      DB_USER: bookadarr
      DB_PASSWORD: change-me
    volumes:
      - /mnt/tank/apps/bookadarr/config:/config
      - /mnt/tank/media:/data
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

`568` is the TrueNAS `apps` user. Give that user write access to the media dataset, or use the ID that already owns it.

If you already run qBittorrent, mount the same media dataset in it as `/data` too. Both apps then agree on where a download is.

Next: [first setup](first-setup.md).
