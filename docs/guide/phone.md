# Phone apps

## Android

1. [Download bookadarr-android.apk](https://github.com/SpAwMking24/bookadarr/releases/latest/download/bookadarr-android.apk) on your phone.
2. Open it. Android asks you to allow installs from your browser the first time.
3. Enter your Bookadarr address, such as `https://books.example.com` or `192.168.1.20:8000`.

The app needs Android 8 or newer. It connects only to the server you enter. Audiobooks keep playing with the screen off, and the lock screen has back, pause and forward buttons. To use another server, open **Settings, General, Change server address**.

A new version installs over the old one, and you stay signed in. Most changes arrive with your server update, so you will rarely need a new APK.

## iPhone and iPad

Open Bookadarr in Safari, tap **Share**, then **Add to Home Screen**. It opens full screen like an app.

## Away from home

Your phone must be able to reach your server. Use a VPN such as Tailscale or WireGuard, or put Bookadarr behind an [HTTPS reverse proxy](../DOCKER.md#https--reverse-proxy).
