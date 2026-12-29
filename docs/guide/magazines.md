# Magazines

Open **Magazines** and choose a publication, or search by title, date or issue number. **Saved** shows the shared collection. **Missing** lists published issues from the supported archives that are not saved under their expected filenames. It does not infer gaps in issue numbering.

Administrators can select **Save issue** to download a PDF to the server. **Read** opens a saved file in the browser or the device's PDF handler. The download icon saves a copy to your device. No separate magazine service is required.

## Technology and Science

Use **All categories** to switch between Technology and Science. Choose **Show all issues** or select one publication to browse its full archive. The overview shows up to four issues per publication; searching includes older issues too. Use **All categories** to include your own uncategorised PDF folders.

- **Technology:** [HackSpace](https://magazine.raspberrypi.com/hackspace/issues), [PCLinuxOS Magazine](https://www.pclosmag.com/pdf.html), [Paged Out!](https://pagedout.institute/?page=issues.php) and the Computer History Museum's [Core](https://computerhistory.org/past-core-issues/).
- **Science:** [NASA Spinoff](https://spinoff.nasa.gov/spinoff/archives), [CERN Courier](https://cerncourier.com/p/magazine/) and NASA's [The Earth Observer](https://science.nasa.gov/earth-science/the-earth-observer/archives/).

All seven titles support subscriptions. Historical collections only receive new downloads if the publisher adds a newer issue. The Earth Observer uses a date card instead of a publisher cover.

## Subscribe to a publication

As an administrator, select **Magazines → Browse**, choose a publication and press **Subscribe**. The subscription applies to the shared server shelf, not just your account. The background worker queues the latest PDF immediately and checks for newer issues roughly hourly, even with the browser closed. It does not download the back catalogue. To add an older issue, use **Save issue**.

The worker skips existing filenames, processes missed issues in order and retries a failed transfer after about 15 minutes. The publication heading shows the last check or error. The worker must be running and automatic downloads enabled. **Unsubscribe** stops future checks and retains saved files. A transfer already in progress may finish.

The ordinary **Subscribe** button uses publisher PDFs only. For [PCLinuxOS Magazine](https://www.pclosmag.com/pdf.html), monthly PDFs use names such as `PCLinuxOS Magazine/2026-12.pdf`.

## Subscribe via Prowlarr

1. Enable Prowlarr under **Settings → Download sources** and test a shared qBittorrent client under **Settings → Downloaders**. Map its download folder so the worker can read completed files. Use only sources authorised for downloading and sharing on your server.
2. Open **Magazines → Subscribe via Prowlarr** as an administrator. Enter the exact publication name, including an edition such as UK where relevant, without a date or issue number. Select the client and press **Subscribe**. To change sources for an existing subscription, unsubscribe first.
3. Look under **Browse → All categories** for status and progress. The first search targets the latest matching issue. Subsequent searches run roughly every 30 minutes within the shared Prowlarr budget. The worker polls pending transfers on its five-minute schedule.

Bookadarr checks up to four eligible torrent indexers in category 7010. Both the release and its single PDF must identify the same title and issue, for example `Example Monthly December 2025`, `Example Monthly 2025-12-20` or `Example Monthly Issue 42`. The subscription keeps the first date-based or numbered sequence. Packs, unrecognised names, known zero-seed results, direct magnet-only listings and PDFs over 250 MiB are skipped. Coverage depends on your indexers.

The worker verifies the qBittorrent tag, torrent identity, folder, category and complete file before copying the PDF to the shelf. If submission is uncertain, it checks for the original transfer rather than sending another. Check the client if confirmation stays pending. Unsubscribing stops monitoring and future imports, not an already submitted torrent. Original files and seeding are left alone. Soulseek is still search-only.

## Find other magazines

Typing filters the shelf without sending searches elsewhere. Enter at least two characters and press Enter or choose **Search catalogues** to look up issues in [Google Books](https://developers.google.com/books/docs/v1/using) and the [Internet Archive Magazine Rack](https://archive.org/details/magazine_rack). Each service receives the submitted search text. Covers, dates, descriptions and previews depend on the issue and on regional availability. **Read sample** opens an eligible Google preview inside Bookadarr. **View issue** opens the provider page. A catalogue entry does not imply a downloadable file.

Google Books uses the existing key under **Settings → Metadata** when configured. The Internet Archive search works independently if Google is unavailable or over quota.

Administrators can select **Search Prowlarr & Soulseek** for the typed text or **Find releases** for a catalogue title and year. Configure these services under **Settings → Download sources**. Searches run independently. Prowlarr checks up to four enabled, non-excluded indexers using the [Books/Mags category](https://github.com/Prowlarr/Indexers/blob/master/scripts/newznabcats.txt). Soulseek lists matching PDF filenames, not peer names or private folder paths. Results can include unrelated files. These searches do not start downloads, import files or change the book request queue.

## Storage and access

The dedicated shelf is shared with **every signed-in account**, including viewers. It does not inherit ebook folder grants. Do not place private or restricted files here. No existing book folders are scanned.

The container path is `/data/magazines/shared/<Publication>/<Issue>.pdf`. With the default Compose mount, create a folder such as `./data/magazines/shared/Local Journal/`, put your PDFs inside it, then refresh Magazines. One level of publication folders is supported. Hidden files and symbolic links are ignored. Use real directories, or mount storage directly. The app needs write access for downloads and read access for existing issues. Keep this folder outside scanned ebook libraries.

Use the original filenames for matching: `HackSpace/Issue 81.pdf` or `NASA Spinoff/2026.pdf`. Files are not automatically renamed or removed. Back up the shared directory alongside your library.

## Sources

Inspired by [Reading Discovery Manager](https://github.com/ItsNoted/RDM). Bookadarr reads the public publisher archives directly. Browsing uses a six-hour cache; subscription checks request fresh listings. Covers load from publisher sites. Publisher terms apply. Saved files remain available when a publisher is unreachable.

Downloads run one at a time per server process, with a 250 MiB limit and a minimum of 500 MiB free space before starting. For manual saves wait for **Read** before leaving the page. This version does not queue bulk downloads or sync PDF page positions.
