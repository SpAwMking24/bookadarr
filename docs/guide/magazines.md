# Magazines

Open **Magazines** and choose a publication, or search by title, date or issue number. **Saved** shows the shared collection. **Missing** lists published issues from the two supported archives that are not saved under their expected filenames. It does not infer gaps in issue numbering.

Administrators can select **Save issue** to download a PDF to the server. **Read** opens a saved file in the browser or the device's PDF handler. The download icon saves a copy to your device. No separate magazine service is required.

## Storage and access

The dedicated shelf is shared with **every signed-in account**, including viewers. It does not inherit ebook folder grants. Do not place private or restricted files here. No existing book folders are scanned.

The container path is `/data/magazines/shared/<Publication>/<Issue>.pdf`. With the default Compose mount, create a folder such as `./data/magazines/shared/Local Journal/`, put your PDFs inside it, then refresh Magazines. One level of publication folders is supported. Hidden files and symbolic links are ignored. Use real directories, or mount storage directly. The app needs write access for downloads and read access for existing issues. Keep this folder outside scanned ebook libraries.

Use the original filenames for matching: `HackSpace/Issue 81.pdf` or `NASA Spinoff/2026.pdf`. Files are not automatically renamed or removed. Back up the shared directory alongside your library.

## Sources

Inspired by [Reading Discovery Manager](https://github.com/ItsNoted/RDM). Bookadarr reads the public [HackSpace archive](https://magazine.raspberrypi.com/hackspace/issues) and [NASA Spinoff archive](https://spinoff.nasa.gov/spinoff/archives) directly, caching listings for six hours. Covers load from publisher sites. Publisher terms apply. Saved files remain available when a publisher is unreachable.

Downloads run one at a time per server process, with a 250 MiB limit and a minimum of 500 MiB free space before starting. Wait for **Read** before leaving the page. This version does not automatically follow publications, queue bulk downloads or sync PDF page positions.
