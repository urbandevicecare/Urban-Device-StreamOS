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
