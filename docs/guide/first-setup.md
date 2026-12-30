# First setup

After completing setup, administrators can reopen **Settings → Review setup** to start at the first missing requirement. The guide checks for a verified folder, a connected client with current path mappings and a connected source. **Next** skips configured requirements and goes to the summary after the essentials. Choose Metadata or Reading accounts directly if you need them. A saved connection does not prove that a particular title is available.

After installing with [Docker Compose](install.md) or [TrueNAS](truenas.md), open the address you set as `PUBLIC_URL`. Create the first account, which is the administrator. The setup guide opens automatically.

[Watch first setup in one minute](https://spawmking24.github.io/bookadarr/videos/setup.mp4). The video uses example connections. Enter your own server addresses and credentials in Bookadarr.

![Create your administrator account](../images/guide/01-create-account.png)

If you have books already, start with the library folders. For automatic downloads, complete steps 2 and 3 as well. You can return to the wizard from **Settings → General**.

## 1. Library folders

Enter one folder for ebooks and one for audiobooks. They are paths inside the container, so they start with `/data`.

![Choose library folders](../images/guide/02-library-folders.png)

Press **Save folders**. Missing folders are created. Books already inside are added to your library, and nothing is moved or renamed.

![Folders saved](../images/guide/03-folders-saved.png)

## 2. Download client

Choose the app that does your downloading, then enter its address and sign-in. Use an address the Bookadarr container can reach, such as `http://qbittorrent:8080` or your server's IP address. `localhost` means the Bookadarr container itself, so it will not work.

![Connect qBittorrent](../images/guide/04-download-client.png)

**Save & test connection** checks it straight away.

![qBittorrent connected](../images/guide/05-client-connected.png)

## 3. Download sources

Prowlarr is the quickest choice because one connection covers all of its sites. Open **Prowlarr**, enter its address, and paste the API key from **Prowlarr, Settings, General**. Press **Save connection**, then **Test connection**.

![Connect Prowlarr](../images/guide/06-prowlarr.png)

![Prowlarr connected](../images/guide/07-prowlarr-connected.png)

## 4. Metadata (optional)

A free Hardcover token gives better search results, covers and series. **Create a token** opens Hardcover with the right boxes ticked.

![Metadata](../images/guide/08-metadata.png)

## 5. Reading accounts (optional)

Connect Hardcover or Open Library to bring in your wish lists.

![Reading accounts](../images/guide/09-reading-accounts.png)

## 6. Ready to go

The last page lists what is connected and what is missing. **Start browsing** takes you to Discover.

![Setup summary](../images/guide/10-ready.png)

Search for a book and request it. Bookadarr searches your sources, downloads a match, and adds it to the library. Follow it under **Downloads**. If nothing matches safely, you will see a **Manual selection** button there.

![Search and download progress](../images/guide/18-downloads.png)

Next: [choose your Discover shelves](appearance.md), [read or listen](reading.md) or [save a podcast episode](podcasts.md#save-for-offline).
