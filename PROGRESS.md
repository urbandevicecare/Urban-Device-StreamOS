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
