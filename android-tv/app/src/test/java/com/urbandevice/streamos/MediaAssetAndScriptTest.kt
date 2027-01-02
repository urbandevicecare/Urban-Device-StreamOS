package com.urbandevice.streamos

import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class MediaAssetAndScriptTest {

    private fun resolveAssetsDir(): File {
        val candidates = listOf(
            File("src/main/assets"),
            File("app/src/main/assets")
        )
        return candidates.firstOrNull { it.isDirectory }
            ?: error("Could not locate src/main/assets from ${File(".").absolutePath}")
    }

    /**
     * Reads exact (width, height) directly from PNG IHDR or JPEG SOF0/SOF1/SOF2 binary headers.
     */
    private fun readImageDimensions(file: File): Pair<Int, Int>? {
        val bytes = file.readBytes()
        if (bytes.size < 24) return null

        // PNG signature: 89 50 4E 47 0D 0A 1A 0A, IHDR width@16, height@20
        if (bytes[0] == 0x89.toByte() &&
            bytes[1] == 0x50.toByte() &&
            bytes[2] == 0x4E.toByte() &&
            bytes[3] == 0x47.toByte()
        ) {
            val width = readInt32BE(bytes, 16)
            val height = readInt32BE(bytes, 20)
            return Pair(width, height)
        }

        // JPEG SOI: FF D8
        if (bytes[0] == 0xFF.toByte() && bytes[1] == 0xD8.toByte()) {
            var i = 2
            while (i + 9 < bytes.size) {
                while (i < bytes.size && bytes[i] != 0xFF.toByte()) i++
                while (i < bytes.size && bytes[i] == 0xFF.toByte()) i++
                if (i >= bytes.size) break
                val marker = bytes[i].toInt() and 0xFF
                i++
                // Standalone markers without length
                if (marker == 0xD8 || marker == 0xD9 || marker == 0x01 || (marker in 0xD0..0xD7)) {
                    continue
                }
                if (i + 1 >= bytes.size) break
                val segLen = readUInt16BE(bytes, i)
                if (segLen < 2 || i + segLen > bytes.size) break
                // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
                val isSof = marker in listOf(
                    0xC0, 0xC1, 0xC2, 0xC3,
                    0xC5, 0xC6, 0xC7,
                    0xC9, 0xCA, 0xCB,
                    0xCD, 0xCE, 0xCF
                )
                if (isSof && i + 7 < bytes.size) {
                    val height = readUInt16BE(bytes, i + 3)
                    val width = readUInt16BE(bytes, i + 5)
                    return Pair(width, height)
                }
                i += segLen
            }
        }
        return null
    }

    private fun readUInt16BE(b: ByteArray, offset: Int): Int {
        return ((b[offset].toInt() and 0xFF) shl 8) or (b[offset + 1].toInt() and 0xFF)
    }

    private fun readInt32BE(b: ByteArray, offset: Int): Int {
        return ((b[offset].toInt() and 0xFF) shl 24) or
            ((b[offset + 1].toInt() and 0xFF) shl 16) or
            ((b[offset + 2].toInt() and 0xFF) shl 8) or
            (b[offset + 3].toInt() and 0xFF)
    }

    @Test
    fun allBundledPostersAreHighResolution() {
        val postersDir = File(resolveAssetsDir(), "posters")
        val posters = postersDir.listFiles { f -> f.isFile && !f.name.startsWith(".") }
            ?.sortedBy { it.name }
            .orEmpty()
        assertTrue("Expected bundled posters in ${postersDir.path}", posters.isNotEmpty())

        for (poster in posters) {
            val dims = readImageDimensions(poster)
            assertNotNull("Poster ${poster.name} must have readable PNG/JPEG dimensions", dims)
            val (w, h) = dims ?: Pair(0, 0)
            assertTrue(
                "Poster ${poster.name} is too small (${w}x${h}); expected >= 460x600",
                w >= 460 && h >= 600
            )
        }
    }

    @Test
    fun allBundledBannersAreWidescreenHd() {
        val bannersDir = File(resolveAssetsDir(), "banners")
        val banners = bannersDir.listFiles { f -> f.isFile && !f.name.startsWith(".") }
            ?.sortedBy { it.name }
            .orEmpty()
        assertTrue("Expected bundled banners in ${bannersDir.path}", banners.isNotEmpty())

        for (banner in banners) {
            val dims = readImageDimensions(banner)
            assertNotNull("Banner ${banner.name} must have readable PNG/JPEG dimensions", dims)
            val (w, h) = dims ?: Pair(0, 0)
            assertTrue(
                "Banner ${banner.name} is too small (${w}x${h}); expected width >= 1280 and landscape",
                w >= 1280 && w > h
            )
        }
    }

    @Test
    fun legacyNetflixHubIsRemovedAndIframeBridgeIsValid() {
        val assetsDir = resolveAssetsDir()
        assertFalse(
            "Legacy netflix_hub.html must be removed",
            File(assetsDir, "netflix_hub.html").exists()
        )

        val bridgeFile = File(assetsDir, "iframe_bridge.js")
        assertTrue("Expected iframe_bridge.js in assets", bridgeFile.isFile)
        val bridge = bridgeFile.readText()
        assertTrue(bridge.contains("__streamos_iframe_telemetry"))
        assertTrue(bridge.contains("__streamos_iframe_cmd"))
        assertTrue(bridge.contains("HTMLMediaElement.prototype"))
        assertTrue(bridge.contains("seekRelative"))
        assertTrue(bridge.contains("seekTo"))
        assertTrue(bridge.contains("window === window.top"))
        assertTrue(bridge.contains("autoStartActive"))
        assertTrue(bridge.contains("userMuted"))
        assertTrue(bridge.contains("tryClickStartOverlay"))
        assertTrue(bridge.contains("shadowRoots"))
        assertTrue(bridge.contains("stripSubframeAdsAndOverlays"))
        assertTrue(bridge.contains("ytp-ad-skip-button"))

        // Clean Stereo Guard must run on top-level non-YouTube StreamOS pages as well as subframes,
        // while excluding YouTube hosts (handled by adblock.js) and keeping YouTube /embed/ control bridge active
        val stereoGuardIdx = bridge.indexOf("SURROUND_RE")
        val mseIdx = bridge.indexOf("MediaSource.isTypeSupported")
        val topReturnIdx = bridge.indexOf("if (window === window.top) return;")
        assertTrue("Expected YouTube host exclusion in iframe_bridge.js", bridge.contains("youtube-nocookie.com"))
        assertTrue("Expected Clean Stereo Guard before subframe return", stereoGuardIdx in 0 until topReturnIdx)
        assertTrue("Expected MSE hook before subframe return", mseIdx in 0 until topReturnIdx)
        assertTrue("Expected YouTube /embed/ subframes inside StreamOS to retain bridge", bridge.contains("isHostedInsideYouTubeTv"))
        assertTrue("Expected subframe D-Pad key forwarding to parent HUD", bridge.contains("__streamos_iframe_key"))
        assertTrue("Expected hwSurround gating in iframe_bridge.js", bridge.contains("hwSurround"))
        assertTrue("Expected 500ms timeupdate telemetry throttle in iframe_bridge.js", bridge.contains("lastTimeUpdateTelemetryAt >= 500"))
        assertFalse(
            "iframe_bridge.js must not call ensureUnmuted inside volumechange",
            bridge.contains("evName === 'volumechange' || evName === 'play' || evName === 'playing'")
        )
    }

    @Test
    fun standaloneStreamOsBrandingAndNativeExoPlayerAreConfigured() {
        val assetsDir = resolveAssetsDir()
        assertFalse("adblock.js must be removed from standalone StreamOS", File(assetsDir, "adblock.js").exists())
        assertTrue("iframe_bridge.js must exist in assets", File(assetsDir, "iframe_bridge.js").isFile)

        val mainDir = assetsDir.parentFile
        val appDir = mainDir.parentFile.parentFile
        val mainActivityFile = File(mainDir, "java/com/urbandevice/streamos/MainActivity.kt")
        val src = mainActivityFile.readText()

        assertTrue("MainActivity must use StreamOSTV User-Agent", MainActivity.ANDROID_TV_USER_AGENT.contains("StreamOSTV/"))
        assertTrue("MainActivity must request media AudioFocus", src.contains("requestMediaAudioFocus"))
        assertTrue("MainActivity must use CONTENT_TYPE_MOVIE for media audio", src.contains("CONTENT_TYPE_MOVIE"))
        assertTrue("MainActivity must lock WebView hwVp9/hwAv1 off", src.contains("\"hwAv1\":false,\"hwVp9\":false"))
        assertTrue("MainActivity must lock WebView hwSurround off", src.contains("\"hwSurround\":false"))
        assertTrue("MainActivity must initialize native ExoPlayer", src.contains("initNativePlayer"))
        assertTrue("MainActivity must expose playNativeStream", src.contains("fun playNativeStream("))
        assertTrue("MainActivity must expose controlNativeStream", src.contains("fun controlNativeStream("))
        assertTrue("MainActivity must expose stopNativeStream", src.contains("fun stopNativeStream("))
        assertTrue("MainActivity must keep STREAM_MUSIC volume routing", src.contains("AudioManager.STREAM_MUSIC"))
        assertTrue("MainActivity must keep low-latency foreground Wi-Fi lock", src.contains("WIFI_MODE_FULL_LOW_LATENCY"))
        assertTrue("MainActivity must disable forced dark mode", src.contains("isForceDarkAllowed = false"))
        assertTrue("MainActivity must disable algorithmic darkening", src.contains("setAlgorithmicDarkeningAllowed(settings, false)"))
        assertTrue("MainActivity must set FORCE_DARK_OFF", src.contains("FORCE_DARK_OFF"))

        val resDir = File(mainDir, "res")
        val layoutText = File(resDir, "layout/activity_main.xml").readText()
        val playerIdx = layoutText.indexOf("nativePlayerView")
        val webViewIdx = layoutText.indexOf("com.urbandevice.streamos.TvWebView")
        assertTrue("PlayerView must exist in activity_main.xml", playerIdx >= 0)
        assertTrue("PlayerView must be layered underneath TvWebView", playerIdx in 0 until webViewIdx)

        // Ensure standalone StreamOS metadata/resources/assets have zero YouTube branding hints
        val brandingFiles = listOf(
            File(appDir, "build.gradle.kts"),
            File(mainDir, "AndroidManifest.xml"),
            File(resDir, "values/strings.xml"),
            File(resDir, "values/colors.xml"),
            File(resDir, "values/styles.xml"),
            File(resDir, "layout/activity_main.xml"),
            File(resDir, "drawable/banner.xml"),
            File(resDir, "drawable/ic_launcher_foreground.xml"),
            File(resDir, "drawable/ic_launcher_background.xml")
        )
        for (file in brandingFiles) {
            val content = file.readText()
            assertFalse(
                "Standalone StreamOS file ${file.name} must not mention YouTube",
                content.contains("youtube", ignoreCase = true)
            )
        }

        val keyHandlerSrc = File(mainDir, "java/com/urbandevice/streamos/KeyHandler.kt").readText()
        assertFalse("KeyHandler must not show double-Back Live TV switch toast", keyHandlerSrc.contains("Press Back again for Live TV"))
    }

    @Test
    fun iframeBridgeSeparatesAdStrippingFromControlHiding() {
        val assetsDir = resolveAssetsDir()
        val bridgeSrc = File(assetsDir, "iframe_bridge.js").readText()
        assertTrue(bridgeSrc.contains("const AD_ONLY_CSS ="))
        assertTrue(bridgeSrc.contains("const HIDE_CONTROLS_CSS ="))
        assertTrue(bridgeSrc.contains("function showEmbedChromeAgain()"))
        assertTrue(bridgeSrc.contains("cmdObj.hideNativeUi === false"))
        assertTrue(bridgeSrc.contains("__streamos_ad_only"))
        assertTrue(bridgeSrc.contains("function isAdVideoElement(el)"))
        assertTrue(bridgeSrc.contains("'button.button_play'"))
        assertTrue(bridgeSrc.contains("function isVideoUnloaded(v)"))
    }
}
