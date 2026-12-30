# Fix common problems

Check **Settings → Updates** for the build number and **Settings → Review setup** for missing connections. If a download reaches 100% but stays in the queue, verify the shared mount, free space, permissions and import message before retrying. A transfer finishing is not the same as a successful import.

Start with **Settings, Logs**, or run `docker compose logs --tail=100 bookadarr`.

| What you see | What to do |
| --- | --- |
| "The request origin is not allowed" | Set `PUBLIC_URL` to the exact address in your browser, with the port, and run `docker compose up -d` again |
| Sign-in works but you are sent back to the sign-in page | `PUBLIC_URL` starts with `https` but you opened the page over `http`. Use the HTTPS address |
| Database password rejected | The password was changed after the database was created. Put the original one back |
| "Bookadarr cannot write to" a folder | Set `PUID` and `PGID` to the folder's owner, then recreate the container |
| "No library folder is ready" | Open **Settings, Libraries** and press **Check folders again**. The message there says which check failed |
| A download client will not connect | Use its container name or the server's IP address, not `localhost` |
| Downloads finish but are not added | The download client and Bookadarr must see the same folder. Map the client's path under **Settings, Download clients** |
| A book is missing from the library | Check the file is inside the right library folder, then press **Check folders again** in **Settings, Libraries** |
| No search results | Check **Settings, Download sources** and use **Retry** on the book page |
| Prowlarr reports a search limit | Nothing to do. Bookadarr rests that site and tries again later. See [search limits](sources.md#search-limits) |
| A book shows **Manual selection** | No release was a safe match. Open it and choose one |
| Podcast suggestions do not load | The server cannot reach `itunes.apple.com`. Search and suggestions both use it; podcasts you follow still work |
| No cloud button beside an episode | Check that your build supports offline podcasts and open your HTTPS address in a browser that supports offline storage |
| A saved episode is missing | Open **Podcasts → On this device** in the browser or app you saved it in. Signing out or clearing site data removes local copies |
| A download stops while saving offline | Check that the device has enough free space, reconnect and try saving the episode again |

Still stuck? [Open an issue](https://github.com/SpAwMking24/bookadarr/issues) with the message you see and the version from Settings. Remove passwords and keys from logs first.
