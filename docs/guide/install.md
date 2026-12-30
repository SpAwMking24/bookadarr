# Install with Docker Compose

For a fresh Linux or macOS install, download the [repository archive](https://github.com/SpAwMking24/bookadarr/archive/refs/heads/main.zip) and unpack it. From its root, as the non-root user who owns the data, run the following instead of the manual instructions. You need Python 3 and Docker Compose. Replace the URL with your browser address. Use `--image latest` for stable instead of the numbered preview.

```sh
python3 scripts/new_install.py ../bookadarr-home --url http://localhost:8000 --image build-117 &&
cd ../bookadarr-home &&
docker compose config --quiet && docker compose up -d
```

The helper refuses existing directories and generates one random database password for both services. Keep the resulting Compose file private. It creates config, ebook, audiobook and download folders and uses your local user and group IDs. The Docker command starts the containers on port 8000. For an existing server, follow [Updates](updating.md) instead.

You need Docker, and a folder for your books. Bookadarr runs as two containers: the app and its database.

## 1. Save the file

[Download compose.yaml](https://raw.githubusercontent.com/SpAwMking24/bookadarr/main/compose.yaml) and save it in a new folder. Run the commands below from that folder.

The file uses `ghcr.io/spawmking24/bookadarr:latest`, the stable release. For the interface and offline podcasts shown in these guides, use `ghcr.io/spawmking24/bookadarr:main` instead. This follows ongoing development. See [updates and backups](updating.md) before switching an existing installation.

Change these before you start:

| Setting | What to put there |
| --- | --- |
| `DB_PASSWORD` and `POSTGRES_PASSWORD` | The same long password in both places |
| `PUBLIC_URL` | The address you will type in your browser, such as `http://192.168.1.20:8000` |
| `PUID` and `PGID` | The owner of your books folder. Run `id` to see yours |
| `./data` | The folder that holds your books and downloads |

Keep downloads and books under one folder where you can. Bookadarr can then add a book without using twice the space.

```text
data/
  downloads/
  ebooks/
  audiobooks/
```

## 2. Start it

```sh
mkdir -p config data && docker compose up -d
```

Open the address you chose. The first start takes about a minute.

![Create the first account](../images/guide/01-create-account.png)

The first account is the administrator. Next: [first setup](first-setup.md).
