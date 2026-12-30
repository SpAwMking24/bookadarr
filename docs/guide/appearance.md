# Layouts and appearance

Open **Settings → Appearance**. On a phone, tap Appearance in the settings list. Use **Themes** to choose from seven classic palettes and twenty illustrated styles. The active theme is marked above the gallery.

![Theme gallery](../images/guide/themes.png)

- **Custom:** edit colours, artwork and the five navigation icons, or exchange themes as JSON.
- **Layout:** choose cover styles and the view for each page. [Preview Layout](../images/guide/layout.png).
- **Sidebar:** change placement, labels and shortcut order. [Preview Sidebar](../images/guide/sidebar.png).

[Watch Discover and read · 45 seconds](https://spawmking24.github.io/bookadarr/videos/discover.mp4)

## Find your way around Discover

![Discover navigation and shelves](../images/guide/19-discover.png)

**For you** contains your shelves. Choose **Browse** for books, magazines and podcasts. **Lists & series** groups Collections, Awards, Your lists and Your series. Open **Library → Calendar** for upcoming releases and watch rules.

Search Discover once to see ebooks, audiobooks, magazines and podcasts together. Use the filter to the right of the search field to choose which formats to include. Bookadarr remembers your choices for this account on this device.

In **Library**, **All books** keeps both formats together. Choose **Ebooks**, **Audiobooks**, **Magazines** or **Podcasts** for a single format, or browse books by **Authors** and **Series**.

## Choose your shelves

1. Open **Discover → For you**. Tap the grid button at the top right to open **Discover sections**.
2. Choose a layout and cover style, or select **Choose shelves** to change the rows.

![Customise view with Choose shelves](../images/guide/20-view.png)

3. Tick the rows you want, including **Podcasts**. Drag a row or use the arrows to move it.
4. Select **Save layout**. Hiding a shelf does not remove any books or unfollow shows.

![Shelf visibility, order and Save layout](../images/guide/21-shelves.png)

## General settings

![General settings](../images/guide/15-general.png)

Open **Settings** and choose **General** in the side menu. On a phone, Settings opens as a list; tap a page to open it and **Settings** at the top to go back.

- **Setup guide:** review folders, downloads and accounts without resetting your settings.
- **Opening logo:** turn the short animation on or off.

Layout and cover styles are saved on each device, so your phone and computer can look different.

## Create and share a theme

![Custom colours and navigation icons](../images/guide/custom.png)

1. Pick a starting style in **Themes**, then open **Custom**. **Edit colours & icons** opens a preview of your colours and icons. The five selectors control Discover, Library, Favourites, Downloads and Settings. Keep each text and accent colour at least 4.5:1 against both background and panel.
2. **Export theme** saves the active style. Bookadarr keeps one custom slot on this device, so export your previous design before replacing it.
3. Use **Download template** for an editable [JSON example](https://raw.githubusercontent.com/SpAwMking24/bookadarr/main/docs/bookadarr-theme.json). Use six-digit hex colours. Scene numbers are zero-based in gallery order, from 0 (Anime) to 19 (Synthwave); use -1 to omit the artwork. Icon names match the dropdowns exactly. Light or dark mode is inferred from the colours.
4. Choose **Import JSON**, review the draft, then **Save theme**. Files must be at most 16 KB. Imported files cannot load external artwork or execute scripts.

[Phone preview](../images/guide/themes-phone.png)
