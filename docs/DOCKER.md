# Server settings

New here? Start with the [install guide](guide/install.md). This page lists every setting for the container, and covers network drives, HTTPS and an existing database.

## Settings

| Setting | Default | Purpose |
| --- | --- | --- |
| `PUID` | `1000` | User ID that owns your config and media folders. Find it with `id -u` |
| `PGID` | `1000` | Group ID for those folders. Find it with `id -g` |
| `UMASK` | `002` | Permissions for new files. Use `022` to make them read-only for the group |
| `TZ` | `Etc/UTC` | Your time zone, such as `Europe/London` |
| `PUBLIC_URL` | `http://localhost:8000` | The exact address in your browser, including the port |
| `DB_HOST` | `postgres` | Database address the container can reach |
| `DB_PORT` | `5432` | Database port |
| `DB_NAME` | `bookadarr` | Database name. The supplied compose file sets `bookadarr` |
| `DB_USER` | `bookadarr` | Database user. The supplied compose file sets `bookadarr` |
| `DB_PASSWORD` | Required | The same password as `POSTGRES_PASSWORD` |
| `BOOK_DOWNLOAD_DISPATCH_ENABLED` | `true` | Set to `false` to stop all downloads on this server |

To use another port, change `8000:8000` to, for example, `8085:8000`, and set `PUBLIC_URL` to match. Everything else, including API keys, is set inside the app.

## Folders

| Mount | What it stores |
| --- | --- |
| `./config:/config` | The encryption key and import records. Back it up with the database |
| `./data:/data` | Downloads and library files |
| `postgres:/var/lib/postgresql` | The database |

Bookadarr runs as `PUID:PGID` and needs to read and write your library folders. It never changes the owner or permissions of files you already have. Imports keep the original download, so torrents can carry on seeding.

If downloads and books are on the same drive, Bookadarr links the file. If they are on different drives, it makes a copy.

If a download client sees a different path from Bookadarr, map it under **Settings, Download clients**. A mapping translates a path. It cannot make a folder appear that is not mounted.

### Network shares (NFS and SMB)

Network libraries use the same simple access checks as local folders. Staging stays on the library mount. Recovery locks live in application storage for new routes and are acquired during imports, not tested as a library connection requirement. Real imports still refuse to overwrite an existing book and report failures at the operation that needs the filesystem capability.

For a Linux VM mounting Unraid over NFS, pass the VM's mounted media tree into
Bookadarr as a Docker bind mount. NFS can map the container's uid to a server-side
owner: a worker running as uid `1000` can legitimately see its staging folder and
new files owned by `99:100`. Bookadarr accepts this mapping and verifies actual file
operations. You do not need to change `PUID` just to match the reported NFS owner.
Legacy lock files must belong to the same server-side owner as their journal folder. New routes keep locks in protected app storage.
If access is denied, check the NFS export's permissions and identity mapping;
the `uid` and `dir_mode` options below apply to SMB/CIFS, not NFS.

For SMB/CIFS, use the share’s normal permissions:

- Bookadarr needs read/write access to the share. Where Unix ownership is not provided by the server, `uid=<PUID>,gid=<PGID>` can make the mount accessible to the container user. Bookadarr validates operations rather than requiring that the reported uid equal `PUID`.
- New routes allow ordinary shared media permissions, including synthetic `dir_mode`/`file_mode` settings. Their journals live in `/config/import-journals`; do not impose `dir_mode=0700` on the whole media share for Bookadarr. Legacy routes with journals on the share still need private journal-folder permissions.
- `serverino` (the default): Bookadarr tracks files by inode number. With `noserverino` those numbers can change between checks. The route test warns when it sees this.
- Import locks use the journal filesystem. A lock failure during an import concerns `/config` for new routes, not the SMB media mount.

Shares without hardlink support, such as many NAS SMB exports, fall back to copying.

### mergerfs and pooled storage

Mount the pooled parent once, such as `/mnt/user/data:/data`, and choose library and download
folders below `/data` for efficient hardlinks. Separate download and library mounts are supported
with copy fallback, but cannot guarantee hardlinks. Do not mix a mergerfs pool path with one of its underlying branch paths. A single
shared view lets mergerfs place hardlinks on the same branch and matches the path layout recommended
for Sonarr and Radarr.

mergerfs can report a different directory inode after a rename because its default `hybrid-hash`
mode derives directory identities from their paths. Connection checks do not rename directories or require stable directory identities. Actual imports recognize their staged contents after a move and retain their recovery record. See the
[mergerfs inode calculation documentation](https://github.com/trapexit/mergerfs/blob/master/mkdocs/docs/config/inodecalc.md)
for the available policies and their tradeoffs.

## HTTPS / reverse proxy

Proxy to port 8000 and set `PUBLIC_URL=https://books.example.com`. Secure cookies are enabled automatically for HTTPS. Keep the browser's original Host header. A proxy on the Compose network can use `http://bookadarr:8000` as its upstream.

Form submissions accept the request's own origin (scheme, hostname and port) or the configured `PUBLIC_URL`. Origin validation also accepts direct LAN addresses. However, an HTTPS public URL enables Secure cookies, so use HTTPS for sign-in: ordinary HTTP LAN access cannot retain those cookies. For a proxy that terminates HTTPS or rewrites the Host header, set `PUBLIC_URL` to the external browser address and recreate the container. Forwarded host/protocol headers do not authorize additional origins. `PUBLIC_URL` also remains the canonical address for identity-provider redirects and automatic secure-cookie configuration.

For client-IP attribution, set `BOOK_PROXY_TOKEN` to a long random value. The proxy must send that value in `X-Bookadarr-Proxy-Token`, set `X-Real-IP` to the connecting client, and append that client to `X-Forwarded-For`. When a header is repeated, the last value is the one that counts. Sign-in limits use that client when those two addresses agree, or when only one is present. If they disagree, Bookadarr keeps the connection's own address, so a visitor-supplied address cannot replace the one the proxy appended. Requests without the token keep that connection address too, including visitors who open port 8000 directly.

```nginx
proxy_set_header Host $host;
proxy_set_header X-Bookadarr-Proxy-Token your-long-random-token;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
```

### Proxy identity and sign-in limits

HTTPS termination does not require forwarded-protocol headers. Bookadarr accepts the
configured public origin even when the upstream request is HTTP. Keep Uvicorn's
`--no-proxy-headers` setting so Bookadarr can identify the actual connection peer;
this also applies to native installations using the options below.

Without trusted client-IP configuration, everyone behind the same proxy shares
its 15-attempt/10-minute password sign-in budget. Successful attempts also count.
A 429 response includes `Retry-After`; a 403 origin rejection is a different problem.

If your proxy cannot inject `X-Bookadarr-Proxy-Token`, explicitly trust only its
connection address (or a dedicated proxy network):

```yaml
environment:
  PUBLIC_URL: https://books.example.com
  BOOK_TRUSTED_PROXY_IPS: '["192.168.2.1/32"]'
```

Use the proxy's address as seen by the container, which may differ from its public
address due to Docker networking. The value is a JSON list. Trust is disabled by
default; wildcards and all-address networks are rejected. Avoid a shared Docker
subnet containing unrelated containers. Firewall direct access as appropriate.

The trusted proxy must append its connecting client to `X-Forwarded-For`, or
replace the header with an accurate chain. Bookadarr walks that chain from right to
left, stopping at the first untrusted address. Malformed chains fall back to the
connection peer. When `X-Forwarded-For` is absent, one `X-Real-IP` is accepted from
the trusted peer; that header must be overwritten by the proxy. Forwarded host
and scheme never authorize additional origins. If `BOOK_PROXY_TOKEN` is also
configured, token mode takes precedence, including rejection of an invalid token.
This setting cannot recover a client address the proxy does not provide.

### Authentication diagnostics

Use one public URL setting. `BOOK_PUBLIC_URL` takes precedence over `PUBLIC_URL`,
including in Docker. A host `.env` entry has no effect unless Compose passes it
to the container. After changing settings:

```sh
docker compose up -d --no-deps --force-recreate bookadarr
```

`docker compose restart` does not apply environment changes. For an image upgrade,
pull the intended release as well. Native installations require a process restart.

This operator-only command applies the same Docker aliases
as startup and prints selected configuration without passwords, cookies or tokens:

```sh
docker compose exec -T bookadarr python -m app.diagnostics --container
```

Native installations use `uv run python -m app.diagnostics`. A new `docker exec`
process does not inherit environment changes made inside the entrypoint, so simply
calling `get_settings()` without applying those aliases can give misleading output.
The diagnostic reflects the current container configuration; recreate the container
when the desired Compose settings differ. Do not share a full environment dump.

Origin failures log a reason (`missing`, `duplicate`, `malformed`, or `mismatch`),
normalized origins and the response's `X-Request-ID`. Logs are sampled to one event
per minute per reason per process; raw malformed headers, cookies and tokens are
omitted. A reverse proxy should preserve exactly one browser Origin header.
If login succeeds but `/api/auth/me` returns 401, check cookie transport and HTTPS
rather than changing the origin allowlist. HTTPS with explicitly disabled Secure
cookies emits an operator warning.

## Existing PostgreSQL

Remove the `postgres` service and the `depends_on` section, then point the `DB_` settings at your database. Create the user and database first. The user must be able to create tables and schemas.

## Move from an older install

Keep your existing database, database name, user, password and `config` folder. Changing `POSTGRES_PASSWORD` later does not change the password of a database that already exists, and a new encryption key cannot read your saved passwords.

## Updates and backups

See [update and back up](guide/updating.md), and [recovery](RECOVERY.md) before you restore an old database.
