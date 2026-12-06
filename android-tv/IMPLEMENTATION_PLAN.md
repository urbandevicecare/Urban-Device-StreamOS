# Implementation Plan - Android TV YouTube Web Client

## 1. Overview
A lightweight, ad-free Android TV YouTube client in Kotlin that embeds `https://www.youtube.com/tv` in a hardware-accelerated Android `WebView`. The app is optimized for instant startup, low memory usage, native D-pad navigation, and comprehensive ad suppression without breaking playback.

---

## 2. Project Directory Structure
```
YoutubeTVWeb/
├── build.gradle.kts
├── settings.gradle.kts
├── gradle.properties
├── local.properties
├── gradlew
├── gradlew.bat
├── gradle/
│   └── wrapper/
│       ├── gradle-wrapper.jar
│       └── gradle-wrapper.properties
└── app/
    ├── build.gradle.kts
    └── src/
        └── main/
            ├── AndroidManifest.xml
            ├── assets/
            │   └── adblock.js
            ├── java/
            │   └── com/
            │       └── youtubetv/
            │           └── web/
            │               ├── YoutubeTVApp.kt
            │               ├── MainActivity.kt
            │               ├── KeyHandler.kt
            │               └── AdBlockEngine.kt
            └── res/
                ├── drawable/
                │   ├── ic_launcher_background.xml
                │   ├── ic_launcher_foreground.xml
                │   └── banner.xml
                ├── mipmap-anydpi-v26/
                │   ├── ic_launcher.xml
                │   └── ic_launcher_round.xml
                ├── layout/
                │   └── activity_main.xml
                └── values/
                    ├── colors.xml
                    ├── strings.xml
                    └── styles.xml
```

---

## 3. Ad-Blocking Strategy (`assets/adblock.js` & Network Interception)
A robust two-tier hybrid ad-blocking architecture:

### Layer 1: Client-Side Deep JSON Pruning & DOM Guard (`adblock.js`)
1. **JSON Hooks (`JSON.parse` & `Response.prototype.json`):**
   - Intercept `/youtubei/v1/player`, `/youtubei/v1/browse`, and `/youtubei/v1/next` JSON payloads.
   - Recursively prune ad metadata keys:
     - `adPlacements`
     - `playerAds`
     - `adSlots`
     - `adBreakHeartbeatParams`
     - `adBreakService`
   - Preserve all media streams, DASH/HLS manifests, and video metadata in `streamingData` to ensure playback starts instantly.
2. **XMLHttpRequest Interception:**
   - Intercept legacy XHR responses for `/youtubei/v1/` endpoints to sanitize response text before consumption by the player.
3. **DOM MutationObserver & Video Watchdog:**
   - Fallback observer that detects any residual ad video elements (`.ad-showing`, `.ad-interrupting`, `.video-ads`).
   - If an ad element is active and video is non-zero length, immediately seek `video.currentTime = video.duration` to trigger immediate completion.
   - Automatically click `.ytp-ad-skip-button`, `.ytp-ad-skip-button-modern`, and TV skip cues.
   - Inject CSS hiding overlay ad popups, banners, and flyouts.

### Layer 2: Android Network Interception (`AdBlockEngine.kt`)
- Implement `WebViewClient.shouldInterceptRequest(view, request)`:
  - Match request URLs against known ad networks and tracking endpoints:
    - `*doubleclick.net*`
    - `*googlesyndication.com*`
    - `*/api/stats/ads*`
    - `*/pagead/*`
    - `*googleads.g.doubleclick.net*`
  - Return empty dummy `WebResourceResponse("text/plain", "UTF-8", ByteArrayInputStream(ByteArray(0)))` for blocked requests.
  - Whitelist rule: **Never** block `googlevideo.com`, `i.ytimg.com`, or core `/youtubei/v1/` API routes.

---

## 4. Android TV Remote (D-Pad) Key Mapping (`KeyHandler.kt`)
Android TV remotes communicate through standard Android KeyEvents. To provide seamless control inside `youtube.com/tv`:

1. **Directional & Selection Keys:**
   - Forward `KEYCODE_DPAD_UP`, `KEYCODE_DPAD_DOWN`, `KEYCODE_DPAD_LEFT`, `KEYCODE_DPAD_RIGHT` directly to `WebView`.
   - Remap `KEYCODE_DPAD_CENTER` to `KEYCODE_ENTER` so selections trigger cleanly across all Leanback UI controls.
2. **Back Key Handling (`KEYCODE_BACK`):**
   - Intercept `KEYCODE_BACK`.
   - Dispatch synthetic JavaScript `Escape` keyboard events (`keydown` + `keyup`, keyCode 27, code 'Escape') into the WebView document.
   - On YouTube TV Leanback, `Escape` natively navigates back through side menus, searches, and exits the video player to the home screen.
   - Track consecutive back button presses: If Back is pressed twice within 2.0 seconds, gracefully exit the application (`finish()`). Display a subtle toast on the first press to inform the user.
3. **Media Control Keys:**
   - `KEYCODE_MEDIA_PLAY_PAUSE`, `KEYCODE_MEDIA_PLAY`, `KEYCODE_MEDIA_PAUSE`: Toggle play/pause on the active `<video>` element or send `MediaPlayPause` / `k` key events.
   - `KEYCODE_MEDIA_FAST_FORWARD`: Fast-forward 10 seconds or send `ArrowRight`.
   - `KEYCODE_MEDIA_REWIND`: Rewind 10 seconds or send `ArrowLeft`.

---

## 5. WebView & Startup Performance
1. **User-Agent Spoofing:**
   - Cobalt Leanback User-Agent: `Mozilla/5.0 (Linux; Android 12) Cobalt/22.2.3-gold (PS4)` to guarantee YouTube TV serves the pure leanback living room interface.
2. **Hardware Acceleration & Rendering:**
   - `android:hardwareAccelerated="true"` in Manifest.
   - `webView.setLayerType(View.LAYER_TYPE_HARDWARE, null)` for 60fps rendering.
   - `FLAG_KEEP_SCREEN_ON` on the Window so the TV display remains active during video playback.
   - Edge-to-edge immersive sticky system UI mode hiding all status/nav bars.
3. **Connection Warmup & Zero Overhead:**
   - In `YoutubeTVApp.onCreate()`, asynchronously pre-resolve DNS for `www.youtube.com` and warm up TLS connections.
   - No heavy dependencies: pure Kotlin + Android SDK + AndroidX Core.
