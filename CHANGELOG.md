# Bookadarr build notes

## 1.1.5 · unreleased

- Build 122: Match the sidebar Downloads badge to the All total, including active magazine issues for administrators. Show only the version in the collapsed sidebar and include the build when expanded.

- Build 122: Use locally hosted Inter Variable for the interface, with clearer Downloads headings, larger author text and aligned numbers. Ebook reading preferences are unchanged.

- Build 122: Group series actions under the reading progress bar with consistent button sizes and remove the external View online link.

- Build 122: Remove the redundant request count above the Downloads table. Keep queue totals, filter controls and screen reader announcements.

- Build 121: Align ebooks, audiobooks, magazines and podcasts in Your mix. List rows use consistent thumbnails and text spacing, and the grid no longer stretches sparse results across wide screens.

- Build 120: Check now becomes Install when a newer build is ready for in-app installation. Confirm the restart separately.

- Build 119: Choose magazine and podcast folders in setup or Settings → Libraries. Magazine downloads and the reader use the selected shelf. Offline podcast saves can also keep a server copy. Changing only these folders leaves book connections alone.

- Build 118: Show a spinner and a persistent result for manual update checks, including recent results and a retry option when a check fails. The TrueNAS helper now creates its heartbeat and failure markers on fresh containers.

- Build 117: Download the TrueNAS helper and check its connection in Updates. After a confirmed install, the page reconnects and verifies the running build before reporting success.

- Build 117: Move Themes, Custom, Layout and Sidebar into Settings → Appearance. Serve illustrated previews from the packaged assets directory and verify all twenty images at build time. The compact version beside the logo opens Updates and highlights when a new release is available.

- Build 116: Use Bookadarr throughout the Docker runtime, including package metadata, log exports and generated paths. On older deployments, explicitly set DB_USER and DB_NAME to match the existing database before updating if they were omitted. Check custom proxy headers and search limits against the Docker and source guides. Finish outstanding Deluge transfers before switching folder conventions. Browser theme, reader and playback preferences may need to be selected again.

- Build 115: Twenty illustrated themes, a portable JSON template, editable sidebar icons and five visible mobile tabs. Setup reviews verified destinations, mapped clients and connected sources. Added fresh Compose preparation and refreshed the wiki, screenshots and product tours.
- Build 114: Compact Downloads, clickable queue counts across pages, magazine issue artwork and narrower filters.
- Build 113: Show build numbers and check for updates. Administrators can confirm installation with a configured host helper.
- Build 112: Reconcile held transfers, recognise series-qualified titles, retry stalled searches and recheck imports.
- Build 111: Reconnect resumed transfers after storage repairs for books and issues.
- Build 110: Recover overdue list requests independently of active search polling.
- Build 109: Process eligible Wanted results on arrival and recover interrupted searches.
- Build 108: Prioritise audiobook sources and exclude ebook-only results from audio requests.

- Build 107: Recheck rejected ebooks after catalogue merges. When the full title and authors agree, use the embedded edition language rather than a conflicting merged book default. Keep requested language and edition restrictions. Worker logs identify which stage blocked a recheck.

- Build 106: When matching rules improve, Bookadarr automatically rechecks eligible rejected downloads for open requests. It verifies the saved files before importing, without starting another transfer. Numbered series prefixes are recognised, and failed inspections now show the recorded reason.

- Build 105: Downloads shows the next retry and distinguishes rate limits, timeouts and unavailable sources. Searches skip resting indexers, space requests at least 15 seconds apart and default to a rolling budget of 25 searches per hour for background work. Abandoned selections can restart automatically before a download is submitted.

- Queued searches recover automatically after a pause. Bookadarr checks eligible book retries every minute, uses available alternatives when allowed and spaces out requests as a source comes back online. Paused magazine searches keep their issue order.

- Switch Discover between Mixed, Books only, Audiobooks only, Magazines only and Podcasts only. Custom restores your account layout.

- Every Discover shelf has its own layout, size, move and hide controls. Manage all sections from the top-right menu.

- Resize Discover boxes by dragging a corner or choosing a preset. Sizes are remembered on this device.

- Settings → General lets you style the desktop side menu, move it left or right, position icons and reorder shortcuts on desktop and mobile.

- Discover opens with movable genre, list and series tiles, trending books, podcasts and UK magazine bestsellers. The layout stacks on phones.

- Library shelves use the same colourful cover tiles as Discover, with a swipeable row on smaller screens.

- Magazine and podcast genres now show overlapping covers from each category, matching the book tiles.

- For you mixes ebooks, audiobooks, magazines and podcasts in one shelf. Genre tiles open magazine and podcast categories directly.

- Search cards show only their own format icon and download action. Podcast downloads remain per episode.

- Missing or broken book artwork on cards and previews now falls back to a title-and-author match from Google Books without replacing stored covers.

- Magazine searches continue to the next four eligible indexers when no title matches all search words and exact issue numbers. Searches stop after the first matching group, on cooldown or when the list is exhausted.

- Searches show gently glowing placeholder covers while loading. Partial results stay visible without source warnings or retry prompts.

- Unified search uses the ebook cover grid for audiobooks, magazines and podcasts, keeping recording downloads on the cards.

- Downloads has combinable filters in the Book, Format, Date added and Status headers, with one action to clear them.

- Book previews and full details show readable descriptions instead of raw HTML tags and encoded punctuation.

- Discover searches ebooks, audiobooks, magazines and podcasts together. The filter beside Search remembers your default formats on this device. Browse groups books, magazines and podcasts, and Calendar now lives in Library. Old calendar links still work.

- Discover now includes Magazines alongside Podcasts. Library has separate Ebooks, Audiobooks, Magazines and Podcasts shelves, plus All books, Authors and Series. Existing magazine and podcast bookmarks still work.
- Saved magazine cards show the issue on disk, not a failed search for another issue. Queued requests check for an existing copy before searching again.
- The opening logo shows Ebook, Audiobook, Podcast and Magazine in turn, then reveals Bookadarr.

## 1.1.4 · 29 December 2026

- Magazine pages turn like ebooks: swipe to slide, or Paper curl showing the next page.
- The paper curl no longer stays on screen when reduced motion is on.
- Magazines open in the Android app instead of showing 'No app can open this link'. The updated app fixes the same for the built-in readers.
- Magazines in Downloads sit in the same table as books, with the same columns, date added and cancel button.
- Downloads uses the same status words for magazines as for ebooks, no longer lists anything already in the library, and no longer names the service a download comes from.
- Magazine issues in PDF, CBZ, CBR, EPUB, MOBI and similar formats, from any source, open in the built-in reader.
- Queued issues show the same animation as ebooks and are listed in Downloads with the type Magazine.
- Missing issue covers use page 1 of your copy, or of a matching Internet Archive scan.
- Magazine searches that find nothing wait 30 minutes to a day before retrying and use fewer lookups, leaving more of the hourly allowance for books.
- Issue covers on a magazine page are clickable: they download the issue, then open it.
- The search box searches every source on its own and files results under genres.

## 1.1.3 · 29 December 2026

- Magazine search shows only titles containing every search word, as the same cover cards used on the shelves. The same issue from several sources appears once.
- Every magazine has the ebook-style button on its cover: it downloads the issue, then opens it in the built-in reader. A second button jumps to back issues.
- Back issues are listed by year from the Internet Archive and Google Books.
- The Downloads count shows the real number of pending requests, beside the word when the sidebar is expanded. The sidebar wordmark is gone and the expand button is two arrows.
- Scheduled book searches take the longest-waiting titles first, so queued books are no longer passed over.

## 1.1.2 · 29 December 2026

- The desktop sidebar starts with icons only. Expand it below the logo or in Settings → Display to keep navigation labels visible on this device.

- Browse Google Books and Internet Archive magazines alongside existing genre picks without searching. Titles, issue listings and on-demand thumbnails are cached locally across restarts.

- The opening logo cycles through Ebook, Audio, Podcast and Magazines. Tap to skip or disable it in Display settings.
- The Downloads count sits in a circular badge on the icon. Settings is at the bottom of the desktop sidebar.

- Open saved magazines and comics in the built-in ebook reader. Choose Fit page or Fit width, jump to a page and resume in the same browser.

- Browse 23 magazine genres, with up to ten cover picks per shelf. View all expands a single genre without clearing your filters. Open a cover for available back issues or follow the publication.

## 1.1.1 · 29 December 2026

- Filter magazine shelves by genre and country. Open the latest cover for issue history. UK Comics includes Beano, 2000 AD and Phoenix Weekly.
- Follow a publication with a choice of latest, future or all available issues. Use free publisher archives and configured ebook download clients, including SABnzbd and NZBGet. Read imported CBZ comics as PDFs.
- New author follows default to automatic ebook and audiobook requests for new releases, including already announced titles. Backlist downloads are optional. Existing follows retain their settings.

- Browse Technology and Science magazines by category. Paged Out!, Core, CERN Courier and The Earth Observer join the catalogue. Show all issues to explore a publication's archive.

- Subscribe to HackSpace, NASA Spinoff or PCLinuxOS Magazine to automatically save the latest issue and future publisher PDFs. Unsubscribing keeps saved copies.

- Search Google Books and Internet Archive for magazine issues and available samples. Administrators can search Prowlarr and Soulseek for releases separately from book requests.

- Browse HackSpace and NASA Spinoff in Magazines, filter saved and missing issues, and read shared PDFs. Administrators can save individual issues. See [storage and permissions](docs/guide/magazines.md).

- Settings uses consistent headings, spacing and compact controls on desktop and mobile. Search by terms like Kindle or qBittorrent, or use Add client to choose a downloader.
- Administrators can delete unused accounts directly from Users & access after confirming the username. Disable accounts with history to preserve their data.

- Choose from 24 profile icons or upload a JPG, PNG or WebP. Preview the square crop before saving. Remove the picture to return to your initial.
- Administrators can choose a picture during account setup or in Account details. Members can change their own picture in Settings.
- Podcasts now appears alongside Audiobooks and Ebooks when assigning access. Existing accounts keep access. New non-admin accounts need an explicit grant. Administrators always have access.
- Calendar days show cover artwork, creator names and format indicators. Catalogue lookups can fall back to publication dates when edition data is unavailable.

## 1.1.0 · 28 December 2026

Bookadarr 1.1.0 adds a release calendar, personal watchlists and guided author downloads. The calendar tracks releases without requesting them, while author lists can automatically download the formats you choose.

### Discover and follow

- See separate ebook and audiobook dates and episodes from followed podcast feeds in Calendar. Switch between month and agenda views, or save a personal watchlist by author, title, genre, podcast show or keyword.
- Search for podcasts, follow shows, resume playback and save episodes for offline listening.
- Preview books as you type. Check the cover, synopsis, series and available formats before adding anything.
- Follow an author in three steps: choose books, set download preferences and review the list. Skip formats already in your library and keep watching for new books.

### Downloads and imports

- See percentage and ETA inside the transfer bar, followed by conversion and import progress when measurable. Compact rows omit requester names on desktop and mobile.
- Book pages now show the status of each requested format, including requests from followed lists. Select a status to open Downloads.
- Bulk lists can queue more books while earlier searches wait for a source. A busy source no longer blocks other results.
- Bookadarr can recognise audiobooks split across Soulseek folders and retry previously seen matches.
- Completed downloads can be checked again after a library path changes. Stalled transfers are labelled instead of appearing complete.

### Reading and navigation

- Use the same search and Customise controls across sections. On phones, swipe the larger navigation buttons sideways to reach Downloads and Settings.
- Filter your library by ebook or audiobook. The Android app now avoids reserving space twice beneath the navigation bar.
- Choose Kindle, E-Ink, Sepia, Sage or Midnight colours for the app and EPUB reader.
- Open books faster with cached card details while the full record loads. Download status refreshes separately.
- Enjoy a shorter path through search results, clearer confirmation dialogs and a skippable opening animation.

### Build identification

Development images now show the version, build number and short commit ID instead of just `main`. Stable images show the release tag.

## 1.0.0 · 26 December 2026

The first stable release included the Android app, guided setup, book samples and custom library layouts. See the [original release notes](https://github.com/SpAwMking24/bookadarr/releases/tag/v1.0.0).
