# Urban Device StreamOS — BYOP IPTV & Media Player

[![Download Android TV APK](https://img.shields.io/github/v/release/urbandevicecare/StreamOS?label=Download%20StreamOS%20APK&color=2563eb&style=for-the-badge)](https://github.com/urbandevicecare/StreamOS/releases/latest)
[![Releases Page](https://img.shields.io/badge/All%20Releases-Android%20TV%20APK-0f172a?style=for-the-badge)](https://github.com/urbandevicecare/StreamOS/releases)

**Urban Device StreamOS** is a fast, lightweight **Bring Your Own Playlist (BYOP) IPTV & Media Player** built for **Android TV, Google TV, Hisense VIDAA, and desktop/mobile browsers**. Connect your own Xtream Codes / SkyCast server, M3U/M3U8 playlist, or VOD account and enjoy a clean living-room interface with a 6-hour XMLTV EPG guide, native hardware-accelerated **ExoPlayer** playback, **Android TV Home Screen Play Next cards**, and **in-app updates**.

> **Bring Your Own Media:** StreamOS is a standalone media player client. This repository does **not** include, host, sell, or distribute IPTV playlists, channels, streams, or copyrighted content.

---

## Download & Install StreamOS on Android TV

> **Get the latest signed release APK (`v1.3.0` and newer):**
> **[Download from GitHub Releases → Latest](https://github.com/urbandevicecare/StreamOS/releases/latest)**
>
> *Note: `v1.3.0` uses the standalone package ID `com.urbandevice.streamos`. If upgrading from an older pre-`v1.3.0` build, install `v1.3.0` as a fresh app — subsequent releases update in-place automatically.*

### Option 1 — Install Directly on Your TV (Downloader App / USB)
1. Download **`StreamOS-AndroidTV-v*.apk`** from **[GitHub Releases → Latest](https://github.com/urbandevicecare/StreamOS/releases/latest)**.
2. Open the `.apk` using the **Downloader** app, a TV file manager, or a USB drive, and enable **Install unknown apps** when prompted.
3. Open **StreamOS** from your Android TV / Google TV app row.

### Option 2 — Sideload Over Wi-Fi via ADB
```bash
adb connect <YOUR_TV_IP>:5555
adb install -r StreamOS-AndroidTV-v1.3.0.apk
```

### Automatic Updates
**StreamOS** checks GitHub Releases for newer signed builds and prompts you directly inside the TV app when an update is available.

---

## Key Features

- **Bring Your Own Playlist (BYOP):** Plug in private **Xtream Codes / SkyCast** servers, **M3U / M3U8** playlist URLs, or personal VOD sources — credentials and streams remain private to your account.
- **Native ExoPlayer Playback on Android TV:** Direct HLS/MP4 playback powered by AndroidX Media3/ExoPlayer for smooth hardware-decoded video, selectable audio/subtitle tracks, and low buffering.
- **Living-Room TV Interface (`/tv` & `/vidaa`):** Floating rounded-pill icons-only side menu (labels reveal on focus), rotating hero carousel, horizontal discovery shelves, and fast deterministic D-Pad navigation (`tvSpatialNav.ts`).
- **Live TV & 6-Hour XMLTV EPG Guide:** Deduplicated channel variants with selectable mirrors, green `● LIVE` badges, show artwork enrichment, and upcoming schedule reminders converted to local time.
- **Sports Matchday & Replays:** Europe's Big 5 leagues & UEFA competitions spotlight with live scores, broadcast channel matching, and fresh matchday highlights.
- **Android TV Home Screen & Play Next Integration:** Full-bleed `1280×720` HD unfiltered artwork cards for Live TV, Movies, Series, and Watch Next with real synopses and automatic duplicate cleanup.
- **Custom Server URL Support:** Point the Android TV APK to your own Cloudflare Worker URL (`https://...`), LAN server (`http://192.168.1.2:8787`), or emulator (`http://10.0.2.2:8787`) at runtime — no rebuild required.

---

## Screenshots

| StreamOS TV Home & Channels Strip | Vertical Pill Icons-Only TV Menu |
| :---: | :---: |
| ![StreamOS TV Home](docs/screenshots/tv-home.png) | ![StreamOS TV Vertical Pill Menu](docs/screenshots/tv-menu.png) |

| StreamOS Live TV & Sports Discovery | Desktop / Web Interface |
| :---: | :---: |
| ![StreamOS TV Live TV](docs/screenshots/tv-live-tv.png) | ![StreamOS Desktop Home](docs/screenshots/desktop-home.png) |

---

## How to Connect Your Playlist

1. Open **StreamOS** on your Android TV, VIDAA TV, or web browser and sign in.
2. Navigate to **Account → Connections** (**Private IPTV & VOD Accounts**).
3. Select **Xtream / SkyCast** or **M3U URL** (or a supported personal VOD connection), enter your credentials, and save.
4. Your channels, EPG schedule, movies, and series populate across **Home**, **Live TV**, **Sports**, **Movies**, and **Series** automatically.

---

## Using the Remote on Android TV

- **Navigate:** Standard D-Pad (`Up`/`Down`/`Left`/`Right`) and `OK` / `BACK`.
- **Playback Keys:** Hardware `Play/Pause`, `Rewind (-10s)`, and `Fast-Forward (+10s)` keys work natively across ExoPlayer and embedded players.
- **Side Menu:** Press `BACK` from a browse page root or press `MENU` (or long-press `BACK`) to open the side navigation rail.
- **Server Settings:** Configure your custom StreamOS Server URL anytime from the offline overlay or app settings dialog.

---

## Ecosystem Overview

| Directory | Role | Stack |
| --- | --- | --- |
| **`android-tv/`** | **Standalone StreamOS IPTV Player APK** (`com.urbandevice.streamos`, ExoPlayer, Play Next launcher, in-app updates) | Kotlin, AndroidX, Media3/ExoPlayer, WebView, Java 17, Gradle |
| **`frontend/`** | **StreamOS** web & TV UI (fast TV shell at `/tv`, desktop app, and `/vidaa`) | HonoX, Vite, TypeScript, Cloudflare Workers |
| **`backend/`** | **StreamOS** API server (IPTV/XMLTV EPG, catalog metadata, auth, optional Trakt sync) | Go 1.24 (`net/http`), PostgreSQL, optional Redis |
| **`vidaa/`** | Hisense VIDAA Smart TV web-app setup & guide | See [`vidaa/README.md`](vidaa/README.md) |

```mermaid
flowchart LR
    TV["StreamOS Android TV APK (android-tv/)\nStandalone BYOP IPTV Player + ExoPlayer + Play Next"] -->|"HTTPS"| CF["StreamOS TV Web Shell (frontend/)\nCloudflare Workers + HonoX"]
    Browser["Desktop / Mobile / VIDAA TV"] -->|"HTTPS"| CF
    CF -->|"SSR & /api/v1/* Proxy"| API["Go API Server (backend/)\nnet/http + Background Workers"]
    API --> PG[("PostgreSQL\nCatalog, EPG, Users, Trakt")]
    API -.->|"Optional Cache & OTP"| RD[("Redis / Memory Cache")]
    TV -.->|"Direct HLS / MP4 / IPTV"| CDN["User-Configured Streams"]
```

---

## Monorepo Structure

```text
Urban Device StreamOS/
├── android-tv/                        # Standalone StreamOS Android TV IPTV Player APK
│   ├── app/src/main/java/com/urbandevice/streamos/
│   │   ├── StreamOsApp.kt             # Startup warmup
│   │   ├── MainActivity.kt            # WebView + ExoPlayer host, URL dialog, updates
│   │   ├── AdBlockEngine.kt           # Embed ad/popup filtering & iframe_bridge.js loader
│   │   ├── KeyHandler.kt              # Fast D-Pad, media keys & spatial-nav routing
│   │   ├── TvWebView.kt               # TV-tuned WebView wrapper
│   │   ├── BackgroundAudioService.kt  # Optional foreground audio playback service
│   │   ├── TvLauncherManager.kt       # Android TV Home & Play Next channel sync
│   │   ├── TvLauncherCardRenderer.kt  # Full-bleed 1280×720 HD unfiltered card renderer
│   │   └── AppUpdateManager.kt        # In-app GitHub Releases updater
│   └── app/src/main/assets/
│       └── iframe_bridge.js           # Cross-origin media remote bridge for embedded players
│
├── frontend/                          # StreamOS web & TV UI (Cloudflare Workers)
│   ├── app/islands/
│   │   ├── TvBrowseShell.tsx          # Lightweight TV shell (/tv & /vidaa)
│   │   ├── BrowseApp.tsx              # Desktop / mobile browse shell
│   │   ├── DetailApp.tsx              # Title details, seasons & episode picker
│   │   ├── WatchPlayerView.tsx        # Cinema player + 6h EPG timeline
│   │   └── MediaPlayerStage.tsx       # HLS.js / HTML5 / ExoPlayer / TV HUD
│   └── public/static/styles.css       # Unified dark cinema & TV D-Pad theme
│
├── backend/                           # Go 1.24 API & catalog services
│   ├── cmd/server/main.go             # HTTP server, warmup & scheduled monitors
│   └── internal/
│       ├── iptv/                      # Stream validation, XMLTV EPG & artwork enrichment
│       ├── sportsengine/              # Big 5 & UEFA fixtures, replays & highlights
│       ├── metadata/                  # AniList, Jikan, TVMaze, TMDB & optional Trakt.tv client
│       ├── api/                       # REST routes, TV launcher feed, auth & admin handlers
│       ├── auth/                      # JWT cookies, CSRF, OTP & Supabase verification
│       ├── cache/                     # Redis / in-memory TTL store
│       └── db/                        # Postgres migrations & seeds
│
├── vidaa/                             # Hisense VIDAA Smart TV packaging & install guide
└── .github/workflows/
    ├── ci.yml                         # Automated Android TV, HonoX & Go checks
    ├── deploy.yml                     # Frontend & Backend deployment workflow
    └── release-apk.yml                # Signed release APK build & GitHub Release publishing
```

---

## Building from Source

### Prerequisites
- **Java 17 & Android SDK 34** (for the Android TV APK)
- **Node.js 22+ & npm** (for `frontend/`)
- **Go 1.24+ & PostgreSQL 16+** (for `backend/`)

### 1. Build the StreamOS Android TV APK (`android-tv/`)
```bash
cd android-tv
./gradlew testReleaseUnitTest lintRelease assembleRelease
# Output: android-tv/app/build/outputs/apk/release/app-release.apk
```

### 2. Run the Frontend (`frontend/`)
```bash
cd frontend
npm install
npm run typecheck && npm test && npm run build
npm run preview
# Listens on http://0.0.0.0:8787
```

### 3. Run the Go Backend (`backend/`)
```bash
cd backend
cp .env.example .env
# Edit DATABASE_URL, JWT_SECRET, MASTER_ADMIN_EMAIL as needed
go mod download
go run ./cmd/server
# Listens on http://127.0.0.1:8080
```

---

## Publishing a New APK Release

Push a `v*` tag to trigger `.github/workflows/release-apk.yml`, which runs unit tests, lint, assembles the signed release APK, and publishes **`StreamOS-AndroidTV-<tag>.apk`** to GitHub Releases:

```bash
git tag -a v1.3.0 -m "StreamOS Android TV v1.3.0"
git push origin v1.3.0
```

---

## Attribution & Privacy

- StreamOS is an independent BYOP IPTV & media player client and does not host or distribute media streams.
- Urban Device StreamOS uses Trakt but is not endorsed or certified by Trakt.
- Privacy Policy: https://streamos.urbandevicecare.co.uk/privacy
