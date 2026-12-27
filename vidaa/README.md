# StreamOS on Hisense VIDAA OS

StreamOS runs on Hisense VIDAA TVs as a **hosted HTML5 TV web app** using the dedicated fast `/vidaa` route (`https://streamos.urbandevicecare.co.uk/vidaa`).

## Install Options

### 1. Browser Debug Installer (Fastest, Personal / Testing)
1. Open the native **Browser** app on your Hisense VIDAA TV.
2. Type `hisense://debug` in the address bar and press **OK**.
3. Enter:
   - **App Name:** `StreamOS`
   - **App URL:** `https://streamos.urbandevicecare.co.uk/vidaa`
4. Click **Install**. Launch StreamOS fullscreen from **My Apps**.

### 2. VIDAA DevKit (If `hisense://debug` is disabled on newer firmware)
1. Open the **VIDAA Store** app and highlight the **Search** icon.
2. Enter `27753790` on your remote to install **VIDAA DevKit**.
3. Open **VIDAA DevKit** to view your TV's local web manager URL, then add `https://streamos.urbandevicecare.co.uk/vidaa` (or use `vidaa/config.json`) from a computer on the same LAN.

### 3. Official VIDAA Partner Portal (Store Distribution)
1. Register at `https://partner-doc.vidaa.com/`.
2. Submit a hosted app package referencing `vidaa/config.json` and your store artwork assets.

## How Updates Work
Unlike the Android TV APK, VIDAA loads the hosted web app directly from your server — **you never need to reinstall the app or rebuild a package for normal updates**:

- **Instant on every launch:** SSR HTML is served with `Cache-Control: no-store`, and JS/CSS bundles are hash-versioned (`<meta name="streamos-build">`). Deploying the frontend updates every VIDAA TV on its next open.
- **Automatic after TV standby:** When returning to the app after 10+ minutes hidden (and not actively playing video), `TvBrowseShell` checks `/api/v1/web-version` and reloads automatically if a newer build hash is live.
- **Manual Refresh button:** The left rail includes a **Refresh** button (shown in non-APK Smart TV browsers) that clears `streamos_tv_spa_cache_v1` and reloads immediately.

A re-submission via DevKit or the Partner Portal is only needed if you change the entry URL, app name, icons, or manifest permissions in `vidaa/config.json`.
