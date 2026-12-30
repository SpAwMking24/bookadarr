# Phone apps

The bottom bar fits Discover, Library, Favourites, Downloads and Settings. Open **Settings → Appearance → Custom** to change the icons. Export your theme as JSON on one device, then use **Import JSON** and **Save theme** on the other.

## Android

1. [Download bookadarr-android.apk](https://github.com/SpAwMking24/bookadarr/releases/latest/download/bookadarr-android.apk) on your phone.
2. Open it. Android asks you to allow installs from your browser the first time.
3. Enter your Bookadarr address, such as `https://books.example.com` or `192.168.1.20:8000`.

The app needs Android 8 or newer. It connects only to the server you enter. Audiobooks keep playing with the screen off, and the lock screen has back, pause and forward buttons. To use another server, open **Settings, General, Change server address**.

A new version installs over the old one, and you stay signed in. Most changes arrive with your server update, so you will rarely need a new APK.

## iPhone and iPad

Open Bookadarr in Safari, tap **Share**, then **Add to Home Screen**. It opens full screen like an app.

## Before going offline

Open your HTTPS address on the device you will use. Save a book from its details page or tap the cloud beside a podcast episode. Check **Podcasts → On this device** before leaving Wi-Fi. Stay signed in and use the same browser or app: saved files are local to it.

![A saved episode on a phone without a connection](../images/offline-mobile.png)

## Away from home

Your phone must be able to reach your server. Use a VPN such as Tailscale or WireGuard, or put Bookadarr behind an [HTTPS reverse proxy](../DOCKER.md#https--reverse-proxy).
