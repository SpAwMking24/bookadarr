# Magazines

**Downloads → Format → Magazine** shows individual issues. New requests keep the cover when available. Older ones look up the matching publication and issue before falling back to a scan. An issue without artwork may still have a placeholder. When imported, it leaves Downloads and appears in **Library → Magazines**.

![Compact queue with sample issue covers](../images/guide/issues.png)

Use **Discover → Browse → Magazines** to find new titles, follow publications and download issues. **Library → Magazines** searches only your saved copies. Select a publication there to see its saved issues, or choose **Find more** to browse the catalogue.

Browse shows up to ten publications per genre. **View all** expands one shelf and **Show less** collapses it. The count is the number of matching publications, not issues. Search and country filters apply before the ten-title limit. Unknown countries appear under **Unclassified**.

Bookadarr prioritises titles from the [Newsstand bestseller list](https://www.newsstand.co.uk/bestsellers/), then built-in, saved and followed titles, then the remaining [genre listings](https://www.newsstand.co.uk/). This is not a sales chart for each genre. Listings are cached for six hours. If the directory is unavailable, saved titles and the built-in archives still work.

Open a cover to browse available issue covers. These are previews, not full copies. Administrators can follow a title to check configured sources. **Saved** and **Missing** compare known downloadable issues against the shared shelf, not cover-only listings.

## Read a saved issue

Select **Read** to open a saved magazine or converted comic in the built-in ebook reader. Use the arrows, page list or progress slider to move through the issue. Under **Appearance**, choose **Fit page** to see the whole page or **Fit width** for larger text. Magazine layouts preserve the printed design, so font changes are not available.

Bookadarr renders one page at a time on the server. Reading positions are saved separately for each account in this browser when local storage is available. They do not sync across devices. **Back** returns to the publication. The download icon still saves the PDF.

## Publication sources

- **Technology:** [HackSpace](https://magazine.raspberrypi.com/hackspace/issues), [PCLinuxOS Magazine](https://www.pclosmag.com/pdf.html), [Paged Out!](https://pagedout.institute/?page=issues.php) and the Computer History Museum's [Core](https://computerhistory.org/past-core-issues/).
- **Science:** [NASA Spinoff](https://spinoff.nasa.gov/spinoff/archives), [CERN Courier](https://cerncourier.com/p/magazine/) and NASA's [The Earth Observer](https://science.nasa.gov/earth-science/the-earth-observer/archives/).
- **Comics:** Newsstand provides issue dates or numbers and cover images for [Beano](https://www.newsstand.co.uk/106-general-magazines/60-subscribe-to-beano-magazine-subscription.aspx), [2000 AD](https://www.newsstand.co.uk/554-teenage-boys-magazines/29-subscribe-to-2000-ad-wkly-magazine-subscription.aspx) and [Phoenix Weekly](https://www.newsstand.co.uk/106-General-Magazines/19351-Subscribe-to-PHOENIX-WEEKLY-Magazine-Subscription.aspx). Listings are not full copies or a guarantee of availability.

## Follow a publication

1. As an administrator, select **Follow** on a publication or **Follow magazine** to enter a title, genre and country. Include any edition in the title, but leave out the issue number and date.
2. Choose **Latest and future issues**, **Future issues only**, **All available and future issues**, or **Latest issue only**. Review and confirm. For one older issue, open the history and choose **Add issue**.
3. Look for status on the shelf. Use **Read** to open a saved PDF. **Unfollow** stops checks and keeps saved copies. Transfers already sent to a client can still finish.

The seven Technology and Science archives use free publisher PDFs first. For indexed titles and publisher outages, configure your search service under **Settings → Download sources** and test your ebook download defaults under **Settings → Downloaders**. For Usenet, use SABnzbd or NZBGet with a completed folder mapped into the worker. Only use sources you have permission to download from.

Automatic downloads must be enabled and the worker running. Publisher checks run roughly hourly and indexed checks about every 30 minutes. Coverage depends on matching titles, dates or issue numbers and the results returned by your sources. Supported single-issue files include PDF and CBZ. Bookadarr converts verified CBZ pages to PDF for reading and keeps the original download intact.

## Find other magazines

Browse automatically adds Google Books and Internet Archive magazines to genre shelves. Open a title for the catalogue issues found, newest first. View all expands the shelf. These are selected results, not a complete archive. Manual searches return up to 20 results per catalogue.

Bookadarr stores public titles and issue listings in its local database for six hours and can reuse the last successful listing for up to seven more days during outages. Thumbnails are cached locally as you browse, for up to a year. They survive container updates with the database and do not require a writable magazine download folder. Cached previews are not saved issues.

Typing filters the shelf without sending searches elsewhere. Enter at least two characters and press Enter or choose **Search catalogues** to look up issues in [Google Books](https://developers.google.com/books/docs/v1/using) and the [Internet Archive Magazine Rack](https://archive.org/details/magazine_rack). Each service receives the submitted search text. Covers, dates, descriptions and previews depend on the issue and on regional availability. **Read sample** opens an eligible Google preview inside Bookadarr. **View issue** opens the provider page. A catalogue entry does not imply a downloadable file.

Google Books uses the existing key under **Settings → Metadata** when configured. The Internet Archive search works independently if Google is unavailable or over quota.

Administrators can select **Search download sources** for the typed text or **Find releases** for a catalogue title and year. Configure these services under **Settings → Download sources**. Searches check up to four eligible indexers. Soulseek lists matching PDF filenames, not peer names or private folder paths. Results can include unrelated files. These searches do not start downloads, import files or change the book request queue.

## Storage and access

The dedicated shelf is shared with **every signed-in account**, including viewers. It does not inherit ebook folder grants. Do not place private or restricted files here. No existing book folders are scanned.

The default container path is `/data/magazines/shared/<Publication>/<Issue>.pdf`. Change the shelf in **Settings → Libraries → Magazines folder**. With the default Compose mount, create a folder such as `./data/magazines/shared/Local Journal/`, put your PDFs inside it, then refresh Magazines. One level of publication folders is supported. Hidden files and symbolic links are ignored. Use real directories, or mount storage directly. The app needs write access for downloads and read access for existing issues. Keep this folder outside scanned ebook libraries.

Use the original filenames for matching: `HackSpace/Issue 81.pdf` or `NASA Spinoff/2026.pdf`. Files are not automatically renamed or removed. Back up the shared directory alongside your library.

## Sources

Inspired by [Reading Discovery Manager](https://github.com/ItsNoted/RDM). Bookadarr reads the public publisher archives directly. Browsing uses a six-hour cache; subscription checks request fresh listings. Covers load from publisher sites. Publisher terms apply. Saved files remain available when a publisher is unreachable.

Downloads have a 250 MiB limit and require 500 MiB free space. For manual publisher saves, wait for **Read** before leaving the page. The reader supports PDFs up to 250 MiB and 5,000 pages. For larger local files, use the download icon.
