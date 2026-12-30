# Download sources

Start with one connected source. Bookadarr paces searches separately and retries eligible requests after cooldown. Audiobook searches avoid ebook-only results. Avoid repeatedly submitting the same request while it is waiting.

Open **Settings, Download sources**. You need at least one.

| Source | What you need |
| --- | --- |
| Prowlarr | Its address and API key. Searches every site you added to Prowlarr |
| MyAnonamouse | Your `mam_id` session. See the [proxy guide](../MAM-PROXY.md) if you use a VPN |
| Soulseek | A running slskd server and its API key. It both searches and downloads |
| AudiobookBay | Nothing by default. Audiobooks only |

![Prowlarr connected](../images/guide/07-prowlarr-connected.png)

Under **Settings, Download preferences**, drag the sources into the order you want and choose your preferred formats and language.

## Search limits

Some sites block you for searching too often, so Bookadarr takes its time:

- Requests to Prowlarr are at least 5 seconds apart.
- Background searching stops at 60 site searches an hour. Searches you start yourself are never held back by this.
- If a site reports a limit, it is left alone for 5 minutes, then longer each time, up to an hour.
- A book with no match is tried again after 1 hour, 6 hours, then once a day.

A long wish list can take a few days to work through. If your sites allow more or less, set these in your Docker settings and recreate the container:

| Setting | Default | What it does |
| --- | --- | --- |
| `DEWARR_PROWLARR_INTERVAL` | `5` | Seconds between Prowlarr requests |
| `DEWARR_PROWLARR_HOURLY_SEARCHES` | `60` | Background site searches an hour |
