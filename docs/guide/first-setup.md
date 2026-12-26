# First setup

The setup guide opens after you create the first account. The first three steps are all you need to start downloading. You can stop at any point and return from **Settings, General**.

[Watch this as a video](https://github.com/SpAwMking24/bookadarr/releases/latest/download/bookadarr-setup.mp4).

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
