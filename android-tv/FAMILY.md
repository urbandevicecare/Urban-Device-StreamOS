# StreamOS 1.6 • Family & Discovery

## Set up on a shared TV

1. Open the avatar on Home and add a second profile. Profile one stays an adult.
2. Open the avatar again and select Family settings. Create and confirm a parent PIN with 4–8 digits. Keep it safe. There is no email recovery.
3. Select a profile and choose Make a Kids profile. Choose a ceiling, daily video time, local bedtime and wake hours, and autoplay. GE and autoplay off are the defaults. Approved exceptions allow specific rated films above the ceiling. They never permit NR or live channels.
4. Set a separate entry PIN for a profile if desired. Adult profiles without individual PINs use the parent PIN. Never give a child the PIN of an adult profile. Converting a profile clears its entry PIN. Reset it after conversion.
5. Select the parent profile to return to the regular catalogue. The parent PIN protects Family settings and main app settings after setup.

Profiles and viewing budgets live on this TV. The daily counter measures video playback, excludes pause time, and resets by the device calendar. Bedtime also hides learning activities. Autoplay applies to the next eligible episode. Trailers, remote rooms, external YouTube, live TV and the hosted Hub are unavailable in Kids. The in-app controls do not cover other apps, the Fire TV launcher, system time changes, or clearing application data. This APK has no checkout, billing or purchase API. Require a fresh parent check and purchase authorization in any future checkout.

## Preparing a catalogue

Use the bundled library/catalog.json schema. Ship only licensed data for the exact edition and market. A reviewer must verify metadata before packaging. The application does not consult a classification service or infer ratings from titles, age guesses or tags.

- rating is an object with system (KE for the Kenyan labels), code (original classification), source (provider reference), verified (boolean) and tier (one of GE, PG, 16 or 18). KE requires matching code and tier. International classifications require an explicitly reviewed tier mapping. Do not infer a Kenyan classification from an international label. Missing or invalid classifications display NR. Current films are unrated in this catalogue.
- warnings is a list of short editorial content notes, separate from age classification. The short warning on Big Buck Bunny is an editorial summary. Do not treat absence of notes as an all-clear.
- year is the release year of the selected edition. directors, cast, languages, subtitles, formats and education are arrays of strings. Only list tracks and formats actually available from the provider. Do not use device support as evidence about a title. Set kidsArtwork to true only after separate review of the poster.
- scores is keyed by IMDb or TMDB. Each object requires authorized set to true, a source reference and a numeric value out of ten. Supply only licensed scores. Do not ship credentials in the catalogue.
- Preserve unique title IDs and never reuse them. Exceptions, viewing progress and downloads are keyed by ID. Verify artwork, approvals and classification again for any new cut.

## Sources

- [Blender Open Projects](https://archive.blender.org/www/features-gallery/blender-open-projects/index.html) for Big Buck Bunny, the year, director and synopsis.
- [Blender Studio](https://studio.blender.org/blog/caminandes-3-watch-the-trailer/) for Llamigos and its director and release year.
- [Morevna Project](https://morevnaproject.org/2017/11/10/morevna-episode-3-0-2-released-english/) for the English edition, release year and voice cast.
- The existing bundled media credits are in app/src/main/assets/library/CREDITS.txt.

Run node --test android-tv/*.test.cjs from the repository root and ./gradlew :app:testStandaloneUnitTest from android-tv.
