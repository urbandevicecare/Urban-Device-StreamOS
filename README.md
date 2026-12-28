# YouTube+ for Android TV — SmartTube Alternative (Urban Device StreamOS)

[![Download Android TV APK](https://img.shields.io/github/v/release/urbandevicecare/YouTube-Premium?label=Download%20YouTube%2B%20APK&color=ef4444&style=for-the-badge)](https://github.com/urbandevicecare/YouTube-Premium/releases/latest)
[![Releases Page](https://img.shields.io/badge/All%20Releases-Android%20TV%20APK-2563eb?style=for-the-badge)](https://github.com/urbandevicecare/YouTube-Premium/releases)

**YouTube+** is a fast, lightweight **SmartTube alternative** built for **Android TV and Google TV** that brings an **ad-free, YouTube Premium-style living-room experience** straight to your TV — complete with **background audio**, **audio-only mode**, **YouTube Music**, **smooth hardware-safe audio/video playback**, **in-app updates**, and **Android TV Home Screen Play Next cards**.

It also ships with **Urban Device StreamOS** built right in — an optional companion **Live TV, Sports, Anime & Donghua, Series, and Movies** portal accessible straight from the app's side navigation links, powered by the HonoX/Cloudflare edge frontend and Go backend in this monorepo.

---

## Download & Install YouTube+ on Android TV

> **Get the latest signed release APK (`v1.2.39` and newer):**
> **[Download from GitHub Releases → Latest](https://github.com/urbandevicecare/YouTube-Premium/releases/latest)**

### Option 1 — Install Directly on Your TV (Downloader App / USB)
1. Download **`StreamOS-AndroidTV-v*.apk`** from **[GitHub Releases → Latest](https://github.com/urbandevicecare/YouTube-Premium/releases/latest)**.
2. Open the `.apk` using the **Downloader** app, a TV file manager, or a USB drive, and enable **Install unknown apps** when prompted.
3. Open **YouTube+** from your Android TV / Google TV app row.

### Option 2 — Sideload Over Wi-Fi via ADB
```bash
adb connect <YOUR_TV_IP>:5555
adb install -r StreamOS-AndroidTV-v1.2.39.apk
```

### Automatic Updates
**YouTube+** checks GitHub Releases for newer signed builds and prompts you directly inside the TV app when an update is available — no manual sideloading required after first install.

---

## Why YouTube+ (SmartTube Alternative for Premium YouTube on TV)

- **Ad-Free Living-Room YouTube TV UI:** Uses the official Leanback `youtube.com/tv` interface with network-level and script-level ad pruning (`adblock.js`) — clean, familiar navigation with your remote.
- **Smooth, TV-Safe Audio & Video Playback:** Enforces hardware-friendly H.264 video (up to 1080p@30fps) and clean stereo AAC-LC audio to prevent stuttering, pauses, and audio crackling on low-power TV chipsets.
- **Background Audio & Audio-Only Mode:** Keep music and podcasts playing when leaving the screen via a foreground `BackgroundAudioService`, or toggle Audio-Only mode to save bandwidth and power.
- **YouTube Music Mode:** Switch straight into YouTube Music inside the same TV app without installing a second client.
- **Android TV Home Screen & Play Next Integration:** Publishes rich full-bleed `1280×720` HD cards to your TV launcher with large readable titles, descriptions, team crests for live sports, and live green channel badges.
- **Fast, Deterministic Remote Navigation:** Snappy D-Pad response with scroll-locked YouTube TV viewport, key-down activation, media key forwarding (`Play/Pause`, `Rewind -10s`, `Fast-Forward +10s`), and crash-safe WebView recovery (`onRenderProcessGone`).
- **Built-In Live TV & Entertainment Companion (Optional):** Jump instantaneously between **YouTube+** and **StreamOS** (Live TV, Sports, Movies, Series, Anime & Donghua) using the dedicated **Live TV** / **YouTube** switch links on each side — plus cross-origin `iframe_bridge.js` remote controls for embedded video players.

---

## Screenshots

> Inside the APK, **YouTube+** opens directly into the ad-free living-room `youtube.com/tv` experience (with **YouTube Music** built in), plus one-click switching to the companion **StreamOS** views shown below.

| YouTube TV Home (Ad-Free) | YouTube Music on TV (Ad-Free) |
| :---: | :---: |
| ![YouTube TV Home Ad-Free](docs/screenshots/youtube-tv-home.png) | ![YouTube Music on TV Ad-Free](docs/screenshots/youtube-tv-music.png) |

| StreamOS TV Home & Channels Strip | Vertical Pill Icons-Only TV Menu |
| :---: | :---: |
| ![StreamOS TV Home](docs/screenshots/tv-home.png) | ![StreamOS TV Vertical Pill Menu](docs/screenshots/tv-menu.png) |

| StreamOS Live TV & Sports Discovery | Desktop / Web Interface |
| :---: | :---: |
| ![StreamOS TV Live TV](docs/screenshots/tv-live-tv.png) | ![StreamOS Desktop Home](docs/screenshots/desktop-home.png) |

---

## BYOP — Bring Your Own Playlist

Urban Device StreamOS supports **BYOP (Bring Your Own Playlist)** so you can plug in your own private IPTV, VOD, or Live TV provider directly inside the companion app — **your streams stay private to your account only** and are never shared with other users.

### Supported Sources
- **Xtream Codes / SkyCast:** Connect with your server host URL, username, and password to automatically pull Live TV channels, movies, and series.
- **M3U / M3U8 Playlist URLs:** Paste any valid remote M3U/SkyCast playlist URL for custom live channels and VOD rows.
- **Viu Accounts:** Link a personal Viu account to unlock Viu Spotlight / Noteworthy shelves and real VOD libraries scoped to your profile (with optional proxy fallback for Smart TV browsers where needed).

### How to Connect Your Playlist
1. Open the companion **StreamOS** view (from **YouTube+** via the **Live TV** link, or in any browser).
2. Go to **Account → Connections** (**Private IPTV & Viu Accounts**).
3. Choose **Xtream / SkyCast**, **M3U URL**, or **Viu**, enter your provider details (and an optional custom label), and save.
4. Your channels and VOD libraries immediately appear across **Home**, **Live TV**, **Sports**, **Movies**, and **Series** with automatic EPG & show-cover matching where available.

> **Bring your own media:** This repository does not include or distribute copyrighted playlists or paid IPTV credentials. Streams are played directly between your device and your configured provider wherever supported.

---

## Using the Remote Inside YouTube+

- **Browse YouTube TV:** Opens straight into the full interactive living-room YouTube TV UI with your standard D-Pad and `OK` / `BACK` buttons.
- **Playback Keys:** Hardware `Play/Pause`, `Rewind (-10s)`, and `Fast-Forward (+10s)` keys work natively across YouTube TV, YouTube Music, and StreamOS players.
- **Switch Between YouTube & Live TV:** Use the **Live TV** and **YouTube** links in each view's navigation to flip back and forth instantly.
- **Custom StreamOS Server URL:** Point the companion Live TV portal to your own Cloudflare Worker URL (`https://...`), LAN server (`http://192.168.1.2:8787`), or emulator (`http://10.0.2.2:8787`) at runtime — no APK rebuild needed.

---

## Ecosystem Overview

**YouTube+ (`android-tv/`)** is the entry point of this monorepo, supported by three companion components:

| Directory | Role | Stack |
| --- | --- | --- |
| **`android-tv/`** | **Centerpiece — YouTube+ APK** (SmartTube alternative + Play Next launcher + companion StreamOS shell) | Kotlin, AndroidX, WebView, Java 17, Gradle |
| **`frontend/`** | Companion **StreamOS** web UI (dedicated fast TV shell at `/tv`, desktop app, and `/vidaa`) | HonoX, Vite, TypeScript, Cloudflare Workers |
| **`backend/`** | Companion API server (IPTV/XMLTV EPG, AnimeXin/AnimeHeaven/HiAnime engine, auth, optional Trakt sync) | Go 1.24 (`net/http`), PostgreSQL, optional Redis |
| **`vidaa/`** | Hisense VIDAA Smart TV web-app setup & guide | See [`vidaa/README.md`](vidaa/README.md) |

```mermaid
flowchart LR
    TV["YouTube+ Android TV APK (android-tv/)\nSmartTube Alternative + Play Next + StreamOS Shell"] -->|"Ad-Free Living-Room UI"| YT["YouTube TV & YouTube Music"]
    TV -->|"Built-in Switch Link"| CF["StreamOS TV Web Shell (frontend/)\nCloudflare Workers + HonoX"]
    Browser["Desktop / Mobile / VIDAA TV"] -->|"HTTPS"| CF
    CF -->|"SSR & /api/v1/* Proxy"| API["Go API Server (backend/)\nnet/http + Background Workers"]
    API --> PG[("PostgreSQL\nCatalog, EPG, Users, Trakt")]
    API -.->|"Optional Cache & OTP"| RD[("Redis / Memory Cache")]
    TV -.->|"Direct Video / HLS / Embeds"| CDN["Upstream CDNs & Embeds"]
```

---

## Monorepo Structure

```text
Urban Device StreamOS/
├── android-tv/                        # YouTube+ Android TV APK (primary project)
│   ├── app/src/main/java/com/youtubetv/web/
│   │   ├── MainActivity.kt            # Dual WebView host (YouTube+ & StreamOS), URL dialog, updates
│   │   ├── AdBlockEngine.kt           # Ad filtering + adblock.js & iframe_bridge.js injection
│   │   ├── KeyHandler.kt              # Fast D-Pad, media keys & spatial-nav routing
│   │   ├── TvWebView.kt               # Scroll-locked TV WebView & background playback lifecycle
│   │   ├── BackgroundAudioService.kt  # Foreground service for background & audio-only playback
│   │   ├── TvLauncherManager.kt       # Android TV Home / Play Next channel sync
│   │   ├── TvLauncherCardRenderer.kt  # Full-bleed 1280×720 HD launcher card renderer
│   │   └── AppUpdateManager.kt        # In-app GitHub Releases updater
│   └── app/src/main/assets/
│       ├── adblock.js                 # YouTube TV ad pruning & H.264/AAC codec guard
│       └── iframe_bridge.js           # Cross-origin media remote bridge for embedded players
│
├── frontend/                          # Companion StreamOS web & TV UI (Cloudflare Workers)
│   ├── app/islands/
│   │   ├── TvBrowseShell.tsx          # Lightweight TV shell (/tv & /vidaa) + vertical pill menu
│   │   ├── BrowseApp.tsx              # Desktop / mobile browse shell
│   │   ├── DetailApp.tsx              # Title details, seasons & episode picker
│   │   ├── WatchPlayerView.tsx        # Cinema player + 6h EPG timeline
│   │   └── MediaPlayerStage.tsx       # HLS.js / HTML5 / synced TV iframe HUD
│   └── public/static/styles.css       # Unified dark cinema & TV D-Pad theme
│
├── backend/                           # Companion Go 1.24 API & catalog harvesters
│   ├── cmd/server/main.go             # HTTP server, warmup & scheduled monitors
│   └── internal/
│       ├── animeengine/               # AnimeXin (primary donghua), AnimeHeaven, HiAnime & LuciferDonghua fallback
│       ├── iptv/                      # Stream validation, XMLTV EPG & show artwork enrichment
│       ├── metadata/                  # AniList, Jikan, TVMaze, TMDB & optional Trakt.tv client
│       ├── api/                       # REST routes, TV launcher feed, auth & admin handlers
│       ├── auth/                      # JWT cookies, CSRF, OTP & Supabase verification
│       ├── cache/                     # Redis / in-memory TTL store
│       └── db/                        # Postgres migrations & seeds
│
├── vidaa/                             # Hisense VIDAA Smart TV packaging & install guide
└── .github/workflows/
    ├── ci.yml                         # Automated Android TV, HonoX & Go checks
    └── release-apk.yml                # Signed release APK build & GitHub Release publishing
```

---

## Companion Platform Highlights

### StreamOS TV & Web UI (`frontend/`)
- **Dedicated TV Shell (`/tv`, `/vidaa`):** Floating rounded-pill icons-only side menu (labels reveal on focus), CSS-only rotating hero carousel, full-width horizontal shelves, and deterministic D-Pad spatial navigation (`tvSpatialNav.ts`).
- **Live TV, Sports, VOD & My List:** 6-hour XMLTV EPG timeline, live & upcoming sports cards with real show artwork and green `● LIVE` channel badges, Viu-curated and deduplicated VOD shelves, and auth-protected My List / Favorites / Continue Watching.

### Go API Backend (`backend/`)
- **Multi-Source Anime & Donghua Engine:** AnimeXin (primary donghua with English Dailymotion/Odysee/Ok.ru/Rumble priority), AnimeHeaven, HiAnime, and LuciferDonghua fallback with exact-episode cross-search matching.
- **TV Launcher Feed & Artwork Enrichment:** `/api/v1/tv-launcher/trending` prioritizes live/upcoming entertainment and matches enriched with TMDB/TVMaze artwork for Android TV Home Screen cards.
- **Optional 3-Tier Trakt.tv Sync:** Disabled by default; supports Public API trending/cross-ID enrichment or full OAuth 2.0 Device Flow (`trakt.tv/activate`) for two-way watchlists, scrobbling, and ratings.

---

## Building from Source

### Prerequisites
- **Java 17 & Android SDK 34** (for the YouTube+ Android TV APK)
- **Node.js 22+ & npm** (for `frontend/`)
- **Go 1.24+ & PostgreSQL 16+** (for `backend/`)

### 1. Build the YouTube+ Android TV APK (`android-tv/`)
```bash
cd android-tv
# Ensure local.properties points to your Android SDK (e.g. sdk.dir=/path/to/Android/sdk)
./gradlew testReleaseUnitTest lintRelease assembleRelease
# Output: android-tv/app/build/outputs/apk/release/app-release.apk
```

### 2. Run the Companion Frontend (`frontend/`)
```bash
cd frontend
npm install
npm run typecheck && npm test && npm run build
npm run preview
# Listens on http://0.0.0.0:8787
```

### 3. Run the Companion Go Backend (`backend/`)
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
git tag -a v1.2.40 -m "Release v1.2.40"
git push origin v1.2.40
```

---

## Production Deployment (Companion Backend & Frontend)

1. **Go Backend (`backend/`):** Build with `go build -o bin/streamflix-api ./cmd/server`, configure `backend/.env`, and expose behind **Cloudflare Tunnel**, **Caddy**, or **Nginx** over HTTPS.
2. **Cloudflare Workers (`frontend/`):** Set `GO_API_URL` in `frontend/wrangler.jsonc` (or via `npx wrangler secret put GO_API_URL`) and run `cd frontend && npm run deploy`.

---

## Attribution & Privacy

- YouTube+ is an independent Android TV client and is not affiliated with, endorsed by, or certified by YouTube, Google, or SmartTube.
- Urban Device StreamOS uses Trakt but is not endorsed or certified by Trakt.
- Privacy Policy: https://streamos.urbandevicecare.co.uk/privacy
