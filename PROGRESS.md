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
