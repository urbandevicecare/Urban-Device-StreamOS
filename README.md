# Urban Device StreamOS

[![Download Android TV APK](https://img.shields.io/github/v/release/urbandevicecare/Urban-Device-StreamOS?label=Download%20Android%20TV%20APK&color=22c55e&style=for-the-badge)](https://github.com/urbandevicecare/Urban-Device-StreamOS/releases/latest)
[![Releases Page](https://img.shields.io/badge/GitHub%20Releases-Android%20TV%20APK-blue?style=for-the-badge)](https://github.com/urbandevicecare/Urban-Device-StreamOS/releases)

**Urban Device StreamOS** is a unified, TV-first streaming ecosystem combining three tightly integrated projects in one monorepo:

1. **[`android-tv/`](#-android-tv-app-android-tv--center-stage)** — Hardware-accelerated Android TV Leanback Kotlin WebView client (**YouTube+** + built-in **Live TV & Entertainment** portal + cross-origin iframe remote bridge).
2. **[`frontend/`](#-frontend-web--cloudflare-workers-frontend)** — Edge-rendered **HonoX + Vite + Cloudflare Workers** streaming web app (Home, Live TV 6-hour EPG Timeline, Sports, Anime & Donghua, Series, Movies, Protected My List, Account & Master Admin Console).
3. **[`backend/`](#%EF%B8%8F-backend-api-go--postgres--redis-backend)** — High-concurrency **Go (`net/http`) + PostgreSQL + optional Redis** API server handling IPTV verification, XMLTV EPG parsing, hourly Anime/Donghua & Trending catalog harvesting, adaptive recommendations, optional Trakt.tv OAuth sync, and passwordless auth.

---

## 📱 Download & Install on Android TV (Center Stage)

> **Ready to install on Google TV / Android TV?**
> Head straight to the **[Releases Page](https://github.com/urbandevicecare/Urban-Device-StreamOS/releases/latest)** to download the latest signed **`StreamOS-AndroidTV-v*.apk`**.

### Option 1 — Install Directly on Your TV (Downloader App / USB)
1. Download the `.apk` from **[GitHub Releases → Latest](https://github.com/urbandevicecare/Urban-Device-StreamOS/releases/latest)**.
2. Open the APK on your Android TV (via a file manager, USB drive, or the Downloader app) and allow installations from unknown sources when prompted.
3. Launch **YouTube+** from your Android TV home screen.

### Option 2 — Sideload Over Wi-Fi via ADB
```bash
adb connect <YOUR_TV_IP>:5555
adb install -r StreamOS-AndroidTV-v1.1.0.apk
```

### Using the Android TV Remote
- **Open the Switcher Drawer:** Double-press **`BACK`** (within 2s) or long-press **`BACK`**, or press `MENU` / `INFO` / `GUIDE`.
- **Switch to StreamOS:** Choose **Live TV & Entertainment** from the drawer (or click **`⇄ YouTube TV`** in the top bar while inside StreamOS to switch back).
- **Set Your Server URL Anytime:** Open **StreamOS Server URL** in the drawer to point the TV app to your Cloudflare URL (`https://...`), LAN server (`http://192.168.1.2:8787`), or Android Emulator (`http://10.0.2.2:8787`) — zero APK rebuild required.
- **Native TV Remote Playback Controls (Including Embedded Iframes):** Play/Pause, Rewind (`-10s`), Fast-Forward (`+10s`), D-Pad scrubbing, and Mute sync directly to both native `<video>`/HLS streams and third-party cross-origin iframe embeds.

---

## 🏗 System Architecture

```mermaid
flowchart LR
    TV["Android TV App (android-tv/)\nKotlin + WebView + iframe_bridge.js"] -->|"HTTPS / LAN HTTP"| CF["HonoX SSR UI (frontend/)\nCloudflare Workers + Vite"]
    Browser["Desktop / Mobile Browser"] -->|"HTTPS"| CF
    CF -->|"First-party SSR & /api/v1/* Proxy"| API["Go API Server (backend/)\nnet/http + Background Workers"]
    API --> PG[("PostgreSQL\nCatalog, EPG, Users, Trakt")]
    API -.->|"Optional Cache & OTP"| RD[("Redis / Memory Cache")]
    TV -.->|"Direct Video / HLS / Iframe Streams\n(Zero VPS Media Bandwidth)"| CDN["Upstream CDNs & Embeds"]
    Browser -.->|"Direct Streams"| CDN
```

---

## 📂 Monorepo Structure

```text
Urban Device StreamOS/
├── android-tv/                  # Android TV Kotlin + WebView app (YouTubeTVWeb)
│   ├── app/src/main/java/com/youtubetv/web/
│   │   ├── MainActivity.kt      # Hardware WebView host, drawer switcher, StreamOS URL dialog
│   │   ├── AdBlockEngine.kt     # Network ad filtering + script/iframe_bridge injection
│   │   ├── KeyHandler.kt        # D-Pad, double-BACK drawer, media keys -> WebView transport
│   │   ├── TvWebView.kt         # Custom TV WebView & background playback lifecycle
│   │   └── BackgroundAudioService.kt
│   └── app/src/main/assets/
│       ├── adblock.js           # YouTube TV ad pruning & H.264/AAC codec cap
│       └── iframe_bridge.js     # Cross-origin Shadow-DOM/nested-iframe media control bridge
│
├── frontend/                    # HonoX SSR + Vite + Cloudflare Workers edge web app
│   ├── app/
│   │   ├── server.ts            # Cloudflare Worker entrypoint & /api/v1/* proxy to Go API
│   │   ├── routes/              # SSR pages: /, /live-tv, /sports, /anime, /series, /movies, /my-list, /account, /title/[id]
│   │   ├── islands/
│   │   │   ├── BrowseApp.tsx    # App shell, dynamic Hero, search, nav & personalization
│   │   │   ├── DetailApp.tsx    # Title details, episode watched checkmarks, 1-10 ratings
│   │   │   ├── WatchPlayerView.tsx # Cinema theater view, 6h EPG timeline, admin channel actions
│   │   │   ├── MediaPlayerStage.tsx # HLS.js / HTML5 / synced TV iframe HUD controller
│   │   │   └── views/           # LiveTvView, AnimeView, SeriesView, MoviesView, SportsView, MyListView, AccountView
│   │   └── data/                # Typed ApiClient, iframeBridge, EPG geometry, personalization
│   └── public/static/styles.css # Unified dark cinema & TV D-Pad theme
│
├── backend/                     # Go 1.24 backend API & background schedulers
│   ├── cmd/
│   │   ├── server/main.go       # HTTP server, playlist/catalog warmup, 30m/1h/4h monitors
│   │   └── iptv-sync/           # Standalone M3U IPTV validator CLI
│   ├── internal/
│   │   ├── animeengine/         # Multi-page AnimeHeaven & LuciferDonghua harvester & freshness scorer
│   │   ├── iptv/                # Deep HLS/CORS/H.264 stream validator & XMLTV EPG matcher
│   │   ├── metadata/            # AniList, Jikan, TVMaze, TMDB artwork & full optional Trakt.tv client
│   │   ├── api/                 # REST routers, auth/admin handlers, Trakt settings & OAuth Device flow
│   │   ├── auth/                # JWT cookies, double-submit CSRF, OTP & Supabase verification
│   │   ├── cache/               # Unified Redis / in-memory TTL store
│   │   └── db/                  # Postgres migrations & seed data
│   └── migrations/001_init.sql
│
└── .github/workflows/
    ├── ci.yml                   # Automated Go, HonoX, and Android TV CI checks
    └── release-apk.yml          # Builds signed Release APK & creates GitHub Releases on v* tags
```

---

## ✨ Detailed Features by Project

### 1. 📱 Android TV Client (`android-tv/`)
- **Live TV & Entertainment Integration:** Native TV side-drawer links **YouTube TV** (`Cobalt` living-room profile) and **StreamOS** side by side with a runtime-editable Server URL dialog.
- **Synced Cross-Origin Iframe Bridge (`iframe_bridge.js`):** Injected at `document_start` into subframes. Hooks `HTMLMediaElement.prototype` and open/closed Shadow DOM roots so **Play/Pause**, **-10s / +10s Seek**, **Timeline Scrubber**, and **Mute** work reliably inside Dailymotion, Rumble, Video.js, JWPlayer, Plyr, and nested iframes on TV—while desktop/laptop browsers keep native iframe controls untouched.
- **Hardware Video Hygiene & Ad Suppression:** Enforces clean stereo AAC-LC audio and hardware-accelerated H.264 ≤1080p@30fps in YouTube TV WebView, preventing codec stalls and ad telemetry leaks.
- **Living Room Controls:** Double-`BACK` / long-`BACK` drawer trigger, ` DPAD_RIGHT` drawer close, media remote key forwarding, crash-safe `onRenderProcessGone` WebView recovery, background audio service, and audio-only mode.

### 2. 🌐 Edge Frontend (`frontend/`)
- **Cinema-Grade HonoX SSR:** Instant server-rendered pages backed by Go API fetches with cookie/CSRF passthrough for Cloudflare Workers (`wrangler.jsonc`).
- **Live TV 6-Hour EPG & Cinema Player:** Real XMLTV schedule grid (`ON NOW` progress bars, channel filtering, live 90s rollovers) and integrated 6-hour timeline inside the cinema player. Admin users can hide or permanently remove broken channels directly from the player bar.
- **Auth-Protected Personal Features:** Guests can browse Home, Live TV, Sports, Anime, Series, and Movies cleanly; personal routes (`/my-list`) and controls (`+ MY LIST`, `♡ Favorite`, `Continue Watching`, `My Favorites`, `Not Interested`, `1–10 Ratings`) are gated behind authentication with `?next=` redirect-after-login.
- **Dynamic Spotlight & Personalization:** Homepage hero and Anime spotlight dynamically prioritize active `popular_today` and `latest_release` ongoing series over older movies, combined with user watch-history genre weights and Trakt signals.

### 3. ⚙️ Go Backend (`backend/`)
- **Automated Hourly Freshness & Source Harvester:** Scrapes and scores paginated popular/latest/movie catalogs from multiple sources, detects newly released episodes, decays stale boosts on refresh, and auto-upserts playable episode mirrors into `media_sources`.
- **Deep IPTV & XMLTV EPG Pipeline:** Validates `.m3u8` master/variant playlists, checks segment reachability, rejects DRM/HEVC-only/broken CORS streams, matches channels to XMLTV program schedules, and auto-deactivates streams failing repeatedly during playback.
- **Optional 3-Tier Trakt.tv Integration:**
  - **Disabled (Default):** Runs completely without Trakt keys.
  - **Public API (`TRAKT_CLIENT_ID`):** Multi-endpoint trending/anticipated sync, Cross-ID bridge (`tmdb`/`imdb`/`tvdb` + TMDB artwork backfill), detail page `Related Titles` & `Next Episode`, public watchlist boosts, and admin-pinned **Curated Spotlight** lists.
  - **Full OAuth 2.0 Device Flow (`TRAKT_CLIENT_ID` + `TRAKT_CLIENT_SECRET`):** Link TV/Web accounts via `trakt.tv/activate`, real-time playback scrobbling, two-way Watchlist/Favorites/Episode-Watched sync, `1–10` ratings sync, custom Trakt lists, recommendation dismissal, lifetime stats, personal airing calendar, and `paused_at` conflict resolution.
  - **Zero-Restart Runtime Keys UI:** Master Admins can paste, test, update, or clear Trakt credentials and curated list slugs directly inside `/account`.

---

## 🚀 Quick Start (Local Development)

### Prerequisites
- **Go 1.24+**
- **PostgreSQL 16+** running locally (e.g. database `streamflix`)
- **Node.js 22+** & npm
- **Java 17 & Android SDK 34** (for building the Android TV APK locally)

### 1. Start the Go API (`backend/`)
```bash
cd backend
cp .env.example .env
# Edit DATABASE_URL, JWT_SECRET, MASTER_ADMIN_EMAIL in .env if needed
go mod download
go run ./cmd/server
# Listens on http://127.0.0.1:8080
```

### 2. Start the HonoX Frontend (`frontend/`)
```bash
cd frontend
npm install
npm run build
npm run preview
# Listens on http://0.0.0.0:8787 (LAN accessible for TV testing)
```

### 3. Build the Android TV APK (`android-tv/`)
```bash
cd android-tv
# Ensure local.properties points to your Android SDK (e.g. sdk.dir=/Users/<you>/Library/Android/sdk)
./gradlew testReleaseUnitTest lintRelease assembleRelease
# Output: android-tv/app/build/outputs/apk/release/app-release.apk
```

---

## ☁️ Production Deployment (VPS + Cloudflare Workers)

1. **VPS (`backend/`):**
   - Build binary: `cd backend && go build -o bin/streamflix-api ./cmd/server`
   - Configure `backend/.env`:
     ```env
     PORT=8080
     APP_ENV=production
     DATABASE_URL=postgres://user:pass@127.0.0.1:5432/streamflix?sslmode=require
     JWT_SECRET=<strong-random-64-char-secret>
     MASTER_ADMIN_EMAIL=you@yourdomain.com
     ALLOWED_ORIGINS=https://streamos.yourdomain.com
     ```
   - Put `127.0.0.1:8080` behind **Cloudflare Tunnel (`cloudflared`)**, **Caddy**, or **Nginx** with HTTPS (e.g. `https://api.yourdomain.com`). *Note: VOD/Anime/Live TV video streams go directly from clients to upstream CDNs, so VPS bandwidth stays minimal (~10–20 GB/month).*
2. **Cloudflare Workers (`frontend/`):**
   - Set `GO_API_URL` in `frontend/wrangler.jsonc` (or via `npx wrangler secret put GO_API_URL`) to `https://api.yourdomain.com`.
   - Deploy: `cd frontend && npm run deploy`.
3. **Android TV App (`android-tv/`):**
   - Open **YouTube+** → Double-press **`BACK`** → **StreamOS Server URL** → enter `https://streamos.yourdomain.com`.

---

## 📦 Creating a New Android TV APK Release on GitHub

GitHub Actions automatically builds the release APK, runs tests/lint, and publishes a downloadable `.apk` asset on the **Releases** page whenever you push a version tag:

```bash
git tag v1.2.0
git push origin v1.2.0
```
The compiled **`StreamOS-AndroidTV-v1.2.0.apk`** will appear within ~2 minutes under **[Releases](https://github.com/urbandevicecare/Urban-Device-StreamOS/releases)**.

---

## Attribution & Privacy

- Urban Device StreamOS uses Trakt but is not endorsed or certified by Trakt.
- Privacy Policy: https://streamos.urbandevicecare.co.uk/privacy
