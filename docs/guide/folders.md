# Library folders

For a new Compose installation the suggested folders are `/data/ebooks` and `/data/audiobooks`. Check both before saving. Downloads belong in `/data/downloads`, not inside a scanned book folder. If the client reports another path, map that path to its actual mount in Bookadarr.

Open **Settings → Libraries** or the first setup step. Use **Browse** or enter a path, then select **Save folders**. Bookadarr creates missing folders but never moves files between locations.

- **Magazines** defaults to `/data/magazines/shared`. Select the parent of your publication folders. For example, with `/data/issues` selected, use `/data/issues/Local Journal/January.pdf`. Changing the shelf changes which issues appear. Switch back to see the original files.
- **Podcasts** is optional. Leave it blank for device-only offline saves or set a separate path such as `/data/podcasts`. When someone chooses **Save offline**, Bookadarr can also keep a complete episode on the server and use it for future playback. Streaming alone does not save a copy. This does not import loose audio files or copy earlier device downloads.

Server copies require a known size of up to 1 GiB and at least 256 MiB of free space left over. Removing a device download or clearing the folder setting does not delete server files.

![Library folders](../images/guide/03-folders-saved.png)

- **Use paths from inside the container.** If your compose file maps `/mnt/tank/media:/data`, then `/mnt/tank/media/ebooks` is `/data/ebooks` in Bookadarr.
- **Name folders by author and title**, such as `Bram Stoker/Dracula/Dracula.epub`. Bookadarr uses those names when a file has no details of its own.
- **Ebooks and audiobooks of the same title** share one page, even when they live in different folders.
- **Keep downloads on the same drive as your library** when you can. Bookadarr then links the file instead of copying it, and torrents keep seeding.

If a folder shows as not writable, set `PUID` and `PGID` to the folder's owner and restart the container.
