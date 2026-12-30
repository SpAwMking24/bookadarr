# Library folders

For a new Compose installation the suggested folders are `/data/ebooks` and `/data/audiobooks`. Check both before saving. Downloads belong in `/data/downloads`, not inside a scanned book folder. If the client reports another path, map that path to its actual mount in Bookadarr.

Open **Settings, Libraries** to change your folders.

![Library folders](../images/guide/03-folders-saved.png)

- **Use paths from inside the container.** If your compose file maps `/mnt/tank/media:/data`, then `/mnt/tank/media/ebooks` is `/data/ebooks` in Bookadarr.
- **Name folders by author and title**, such as `Bram Stoker/Dracula/Dracula.epub`. Bookadarr uses those names when a file has no details of its own.
- **Ebooks and audiobooks of the same title** share one page, even when they live in different folders.
- **Keep downloads on the same drive as your library** when you can. Bookadarr then links the file instead of copying it, and torrents keep seeding.

If a folder shows as not writable, set `PUID` and `PGID` to the folder's owner and restart the container.
