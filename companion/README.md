# StreamOS companion

Optional relay for the standalone Android player. The APK works without this service.
The relay receives the on-demand catalogue ID, position, speed and play state. It never carries media. Each TV needs its own access to the same title.

## Local test

Run `STREAMOS_PUBLIC_URL=http://127.0.0.1:8791 go run .` in this directory with Go 1.24 or newer.
For an emulator on this Mac, use `adb -s EMULATOR_SERIAL reverse tcp:8791 tcp:8791`. Set the companion server to `http://127.0.0.1:8791` and open the QR link on the Mac. A physical phone cannot reach the Mac through its own loopback address. Remove the mapping with `adb -s EMULATOR_SERIAL reverse --remove tcp:8791` after testing. Run `go test ./...` for the room tests.

## Using two devices

For a private trial, run one relay process behind an HTTPS reverse proxy on a dedicated origin. Set STREAMOS_PUBLIC_URL to that public HTTPS origin without a path. The process listens on loopback port 8791. Keep request bodies out of logs and apply proxy rate limits to room creation and joining. The app does not include a hosted relay. This is a prototype without user accounts, suitable for trusted testers only.

1. During playback press Down, then choose Phone remote & Watch Together. Save the same companion origin on both TVs.
2. Open the menu again and choose Host room & pair phone. Scan the QR privately to control play, pause and ten-second skips. The QR grants control for this session. Do not share a screenshot of it. Rescan after refreshing the phone page.
3. Send only the ten-digit number to a friend. On their TV, open the same title, then Join a friend. The guest follows the host, correcting drift over 900 ms. The guest cannot control the host with the number.
4. Leave playback or choose End room to end the session. Sessions also end on title change, 45 seconds after losing host contact, or after four hours. Restarting the relay clears rooms.

## Library features

The local catalogue supplies thumbnails as 8-column sheets of 176 × 100 frames taken at 10-second intervals. Intro and credits markers are milliseconds. postCreditsMs preserves mid-credit scenes. Recheck these values when changing cuts. Set moods to editorial labels for search. Select Notify me in a series detail screen to follow it. When the installed catalogue gains a newer episode, the profile sees a Home alert until it opens the episode. There are no background push notifications.

## Standalone 1.5

Pair only with an operator you trust. The relay also receives up to 150 on-demand title IDs and names for phone browsing. Use the paired phone to search that list or choose another film. Changing films ends the current room. Re-pair on the new title. Short messages and reactions share the latest event in memory. Participants may miss messages sent in quick succession.

To move between TVs without an account, configure the same relay on both. In the player's Watch Together menu choose **Continue on another TV**. On the second TV load the same film and choose **Resume from code**. The transfer code works once for that title within three minutes. The relay holds at most 128 pending positions in memory and prunes expired entries on subsequent transfer requests. Rate-limit both transfer routes at the proxy. This is manual handoff. Account-based history remains in the separate Hub.

### Publishing inputs for a private test

Open studio.html locally in a modern browser. Export only material you have permission to distribute. Keep the editor on your computer. It exports files and cannot publish them.

- Set STREAMOS_GUIDE to the absolute path of an exported guide JSON array (maximum 256 KiB). Channel IDs must match the TV catalogue. Replace the file atomically when schedules or scores change. The open guide polls once a minute. Five-minute reminders run while the library is visible. Without a feed the guide stays empty.
- For optional update checks, set STREAMOS_MANIFEST to the exported release.json and STREAMOS_APK to the matching standalone APK. Both files are publicly readable by anyone with access to that server. Use a dedicated HTTPS origin. Use a higher version and the same signing certificate as the installed app. The TV checks the digest and package before Android asks the user to approve installation. Studio does not sign APKs. Keep debug builds private.
- The local diagnostics switch stores playback measurements and the last exception type on that TV. No reports are uploaded.

### Device limits

Hold OK on a title for quick actions. Downloads are device-wide for three approved films. They are separate from the disposable video cache. Family Mode filters the local catalogue to entries marked family and gates exit with a local PIN. This is an in-app filter, not parental control for the whole device. Review those flags whenever adding content.

Night mode processes decoded 16-bit PCM. Audio passthrough, HDR, picture-in-picture and simultaneous playback depend on the device and source. Channel stepping and dual view need at least two live entries. The bundled catalogue currently has one.
