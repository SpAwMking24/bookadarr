# Update and back up

## Which version to use

| Image tag | What you get |
| --- | --- |
| `latest` | The newest release. Best for most people |
| `v1.0.0` | One release that never changes |
| `main` | Every change as it is made |

## Update by hand

```sh
docker compose pull && docker compose up -d
```

## Update automatically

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
