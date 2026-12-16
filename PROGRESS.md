# StreamOS progress

## Android TV preview · 15 December 2026

The starting point is 2733346, Android version 1.2.17. The preview uses a separate debug package. The entertainment interface is served by the web frontend, so the APK alone does not contain the redesigned catalogue.

| Commit | Change | What was checked |
| --- | --- | --- |
| d355f89 | Debug launch into the hub and updated labels | Cold launch on Android TV 14 alongside the original package |
| 788afb2 | Playlist retries, stream-switch cleanup and buffering timers | Recovery decisions and playback configuration in unit tests |
| 97ba9cf | Four landscape banners from the supplied project | Anime spotlight with sample content |
| 928a0e9 | Higher-resolution featured artwork | URL tests for local art, thumbnails and signed URLs |
| 26fa4e4 | Home branding, TV focus and category backdrops | Home, Movies, Series, Anime and Live TV in Chrome. Play → My List → series row on the emulator |

### Local verification

- Frontend — 86 tests passed. Run `npm test`, `npm run typecheck` and `npm run build` from `frontend`.
- Android — 26 tests passed. Run `sh gradlew :app:assembleDebug :app:testDebugUnitTest` from `android-tv`. The local build used a temporary Maven Central mirror after the default endpoint returned 403.
- The Mac preview launcher, sample server, screenshots and APK are local artifacts. No production connection was required for the catalogue checks.

### Next checks

1. Measure time to first frame and rebuffer duration on a permitted HLS test stream under repeatable network conditions. Check rapid title changes.
2. Evaluate YouTube playback and album artwork separately from the StreamOS player. Neither improvement has been verified for YouTube.
3. Verify live channel availability with an authorized source and test on physical Android TV hardware.
4. Review inherited workflows and destinations before enabling Actions. The new private repository has Actions disabled.

### Recording future changes

Keep one change per commit. Explain the reason, observable effect, tests and outstanding limits. Update this log for each milestone and use a review branch before integrating changes. Keep keys, environment files and generated packages out of Git.

## Android TV remote test · 15 December 2026

Tested fe5a916 on Android TV 14 at 1920 × 1080 with the 1.2.17 debug app and local static sample server. No live provider or production account was used.

| Priority | Reproduction | Observed result | Next check |
|---|---|---|---|
| High | Cold launch → Play on Severance → Back | GET /title/severance?autoplay=1 returned 404. One Back press left the raw error visible. | Serve title routes in the preview and provide a recovery path independent of page scripts. |
| High | Anime → add Chainsaw Man to My List | POST /api/v1/lists/toggle returned 501 on the static server. The button reverted without a visible error. | Test list persistence with a local backend and show save failures. |
| Medium | Open Live TV with an empty catalogue | Loading persisted for over a minute with 0 of 0 channels. LiveTvView treats an empty array as loading. | Render separate pending, empty and failure states. |
| Medium | Cold launch → Left from Play → OK | Movies took focus while Home remained marked as current. OK opened Movies. | Focus the current section when entering the rail and increase the opacity behind labels. |

Movies, Series, Anime, My List and the demo profile rendered. Search for “severance” returned one matching card. Android Home and resume retained the query. Five cold activity launches took 1.62–3.13 seconds and one hot resume took 218 ms. These Android timings exclude catalogue readiness. No crash or ANR appeared in the debug package exit history at the check.

The static sample server has no title handler or list write endpoint. Its failures do not establish production API behavior. Playback never reached a first frame, so seeking, buffering, picture quality and stream recovery remain unverified.

## Backend-connected TV test · 15 December 2026

Tested the built frontend and Android debug app on a 1080p API 34 emulator. A local test entry point ran the Go router with an isolated PostgreSQL cluster, an approved sample viewer, development OTP and no background provider sync. The test server exposed a single generated station and a 100-second 720p HLS test pattern in place of external media. The local launcher, binaries, video and screenshots stay outside Git.

| Scenario | Result |
|---|---|
| Home → My List → Play → cold restart | List toggle and watch progress returned HTTP 200. Home retained In My List and Continue Watching. |
| Pause → Right → Play | The paused clock moved from 0:05 to 0:15. Playback advanced past 0:20. |
| Simulated HTTP 404 on a title | One Back press restored Home. |
| Left from the first Home action | Home received focus. The expanded menu obscured the underlying text so the labels stayed readable. |
| Empty guide | A settled empty message and Refresh channels appeared. |
| Rolling HLS station | Returned one synthetic HTTP 503 for a segment. The player retried the same segment, fetched subsequent segments and displayed moving frames. |
| Build verification | 88 frontend tests, TypeScript, production frontend build, 26 Android tests and debug APK build passed. No crash or ANR in the debug exit history at the final check. |

The static preview remains separate. Use the local TV Lab launcher for backend-connected checks. Do not infer real-provider quality from loopback playback. Audio output, sustained network impairment, YouTube behavior, provider accounts and physical TV playback remain unverified.

## StreamOS TV redesign · 15 December 2026

The TV browser now uses top navigation. Press Up from the first row or Back from browsing to reach the current section. Move horizontally, press OK to select a section and Down to enter content. Continue Watching cards expand on focus. The redesign is served by the frontend. The Android package and player were unchanged.

Design references included [Netflix’s TV experience announcement](https://about.netflix.com/en/news/unveiling-our-innovative-new-tv-experience), [Norigin spatial navigation](https://github.com/NoriginMedia/Norigin-Spatial-Navigation) and [Android TV samples](https://github.com/android/tv-samples). StreamOS retains its own identity and navigation implementation. No new library was added.

- 89 frontend tests passed. TypeScript and the production frontend build passed.
- Checked Home, Continue Watching, Anime, Series, Movies, My List, Search and Back with remote inputs on the Android TV 14 emulator. Saved a 31-second silent walkthrough and screenshots locally.
- Search returned unrelated suggestions alongside the exact title in the lab. A separate browser test blocked all images and confirmed the Severance title remained visible in Search. The emulator also showed a YouTube unsupported-device screen between takes. External playback and physical TVs were outside this design check.

## Playback branch · 1.2.18

- 979567c ranks combined search results. On the lab snapshot, Severance returned one title instead of 14.
- d0fe88a and 507e3b6 add HLS audio selection to the full hub. On a two-tone test signal Down, Right ×3 and OK selected High (2/2) from Low (1/2). The previous focus reset caused accidental seeks. The sample playlist was restored.
- c4cc924 adds Open cinema. A fresh launch on the Android TV 14 review emulator displayed the built-in page. Big Buck Bunny, Llamigos, Morevna and DW Live displayed changing frames over the internet. The first two resumed after seeking. Llamigos took over ten seconds on one seek. These are short checks, not continuous playback measurements. Artwork credits are in android-tv/app/src/main/assets/library/CREDITS.txt.
- The YouTube button opened the official Android TV app. The app refused this emulator. YouTube playback, artwork and buffering remain unverified. Sound quality, sync and hardware decoding need a physical TV.

### Build and test

Run npm test, npm run typecheck and npm run build in frontend. Run go test ./... and go vet ./... in backend. In android-tv run sh gradlew :app:assembleDebug :app:assembleStandalone :app:assembleRelease :app:testDebugUnitTest. This pass had 91 frontend, 98 top-level Go and 27 Android tests passing. Gradle used a temporary Maven Central mirror on the test Mac.

The standalone APK has the .standalone suffix and a local debug signature for testing. Use that file for a fresh TV test. The release build uses the original application ID. Without owner signing settings it produces an unsigned file. Use a private release keystore with KEYSTORE_PATH, KEYSTORE_PASSWORD, KEY_ALIAS and KEY_PASSWORD via a secure build environment. Never commit keys. A differently signed original installation cannot be updated in place.

### Optional private hub

The four Open cinema links require internet only. Full accounts, provider search and HLS audio controls belong to the hosted hub. The Mac lab still uses the debug launch flag and test data.

1. For a **fresh** installation only, use deploy/private.compose.yml with a new database. Supply DB_PASSWORD (hexadecimal), JWT_SECRET (independent random value), STREAMOS_OWNER_EMAIL, TV_ORIGIN (HTTPS origin), SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and SMTP_FROM outside git. Never rely on the legacy owner default. Changing email does not revoke previous administrators.
2. Check docker compose -f deploy/private.compose.yml config --quiet. The private API targets 127.0.0.1:18080 behind your own HTTPS reverse proxy. Its health endpoint is /api/v1/health. Scheduled provider jobs are disabled. Existing on-demand integrations still need provider rights and review before use.
3. Build frontend, use a separate local copy of frontend/wrangler.private.jsonc in that directory, supply your own HTTPS GO_API_URL and configure a private frontend hostname. The template has no public routes. Avoid the original deployment configuration. Check the resulting worker with wrangler deploy --dry-run --config followed by the local config filename.
4. Once privately hosted, choose Connect server on the TV and enter only your own trusted HTTPS frontend URL. Reset Default returns a standalone installation to Open cinema.

Only configuration validation and a local worker dry run were performed. No hosted service, production credentials or channel subscription were provisioned.

## Standalone 1.2.19 · 16 December 2026

949780b adds the native Media3 player. 6375368 adds the standalone home, shelves, local search and TV keyboard, saved titles, progress and higher-resolution artwork. The existing hosted Hub keeps its own player. No new sources were added.

### Controls and media

- Select a card to play. Up from the first row reaches the title actions. Details includes Start over for an unfinished title. My List and progress stay on this TV.
- During playback OK pauses or resumes. Left and Right seek by ten seconds on seekable titles. Down opens options, Up toggles statistics and Back returns to the library.
- Live HLS starts conservatively, uses adaptive quality and can lower its automatic resolution limit under decoder pressure. Options depend on the available tracks. Film quality defaults to 480p. The existing Wikimedia variants also offer 240p and 1080p. The on-demand cache evicts older data at 96 MiB and excludes live streams.
- The official YouTube TV app handles YouTube playback and search links. Its version on the review emulator reports unsupported hardware. Google Play required sign-in, so YouTube playback, search results and artwork remain unverified.

### Partner integration

The shared catalogue is android-tv/app/src/main/assets/library/catalog.json. Keep each id stable and unique across builds. Use a direct authorized HTTPS stream with a local art filename, section, category, summary and credit. Record artwork licences in CREDITS.txt. The current three film resolution choices rely on the Wikimedia VP9 naming pattern. Extend the format for other variant sets before adding new providers. Never place credentials, private playlist URLs or expiring tokens in the APK. The standalone library has no account sync.

### Verification

On the Android TV 14 review emulator, all 31 Android unit tests passed in debug and standalone variants. Standalone and unsigned release builds succeeded. The test APK upgraded the previous standalone package, preserving saved items. Verified search, shelf focus, pause, seek, resume, quality menu and live track options.

Single observations, subject to network and emulator load. Morevna showed a first frame in 15.589 seconds on initial playback and 1.308 seconds on cached resume. DW Live showed a first frame in 9.002 seconds before tuning and 3.442 seconds in the final short run. That run showed one 2.801-second rebuffer and 26 dropped frames on the displayed decoder. The film host returned HTTP 429 on an earlier Big Buck Bunny request. The app reports this and avoids immediately retrying. Physical TV, audio sync and sustained playback still need testing.

## Standalone 1.2.20 · 16 December 2026

The library includes three silent 10-second local preview montages. See the bundled CREDITS.txt for source timings and licences. After focus settles for 1.75 seconds the hero can play once. Settings controls automatic previews. Reduced motion disables automatic playback. Preview opens the larger view, OK launches the title and Back closes the preview.

For an episodic entry in android-tv/app/src/main/assets/library/catalog.json use a stable id, a shared nonempty seriesId and positive integer season and episode fields. The next item must be the only matching episode numbered exactly one higher in the same season. Live channels, gaps and duplicate choices do not autoplay. The player queues via Media3, shows Up next in the last 12 seconds and offers Next episode and autoplay control under Down. Add a local preview filename with the optional preview field and document rights for the clip.

Auto starts existing multi-resolution VP9 files at 480p and can step down after a prolonged stall or two rebuffer events. Explicit quality choices remain fixed during slowdowns. HLS keeps its own adaptive selection. This does not modify the external YouTube app.

The 33 Android tests passed under debug and standalone. The Android TV review emulator played local previews and the full-screen preview. An isolated debug-only fixture served two 23-second silent samples with a bandwidth drop. The last run used cached segments, stepped down to 240p and recorded one 5.020-second stall. Playback continued into episode two without another recorded stall. The regular APKs were checked against the four-entry catalogue afterwards. No adjacent real episodes are bundled. Physical TV performance, audio continuity and real provider handovers remain unverified.
