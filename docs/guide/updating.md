# Update and back up

Open **Settings → Updates** to identify the installed build. **Check now** checks availability without restarting. When a newer build is available and the [TrueNAS helper](../updates.md) is connected, the same button changes to **Install Build …** for administrators. Back up the database and configuration first. Choose **Install and restart** to confirm or **Cancel** to leave the server running. Pinned images need a tag change in the container manager.

On desktop, click the version beside the Bookadarr logo to open Updates. The number after the divider is your installed build. When an update is available, the badge changes colour and shows an up arrow. The examples use demo numbers.

| Current | Update available |
| --- | --- |
| ![Current version beside the logo](../images/guide/version.png) | ![Highlighted version and arrow](../images/guide/available.png) |

![Updates and installed build](../images/guide/25-updates.png)

1. If you see **Connect TrueNAS for in-app updates**, open it and complete the one-time host setup. Choose **Check connection**.
2. When connected, choose **Install Build N**, then **Install and restart**. This interrupts active sessions.
3. Keep the tab open. Bookadarr reconnects and confirms the running build. If the requested build does not appear, check the host job before retrying.

## Which version to use

| Image tag | What you get |
| --- | --- |
| `latest` | The newest release. Best for most people |
| `v1.0.0` | One release that never changes |
| `main` | Every change as it is made |
| `build-117` | The numbered development build shown in this guide |

## Update by hand

```sh
docker compose pull && docker compose up -d
```

## Update automatically

Use only one update mechanism. Skip this section if you have enabled the administrator-confirmed TrueNAS helper. A pinned tag does not advance to the next build automatically.

Add this under `services:` in your compose file. It checks once a day and updates only Bookadarr. It can control Docker on your server, so leave it out if you would rather update by hand.

```yaml
  updates:
    image: nickfedor/watchtower
    command: --cleanup --label-enable --schedule "0 0 4 * * *"
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
    restart: unless-stopped
```

Then add this to the `bookadarr` service:

```yaml
    labels:
      com.centurylinklabs.watchtower.enable: "true"
```

## Back up

You need three things: the database, the `config` folder and your books. The key in `config` unlocks your saved passwords, so a database backup is not enough without it.

```sh
mkdir -p backups && docker compose exec -T postgres pg_dump -U bookadarr -d bookadarr -Fc > backups/bookadarr.dump && cp -R config backups/
```

To restore into a new, empty database, copy `config` back, start only the database, load the backup, then start the app:

```sh
docker compose up -d --wait postgres && docker compose exec -T postgres pg_restore -U bookadarr -d bookadarr --no-owner < backups/bookadarr.dump && docker compose up -d
```

Do not run `docker compose down -v`. It deletes the database.
