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
