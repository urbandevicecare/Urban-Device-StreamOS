package com.youtubetv.web

import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class MediaAssetAndScriptTest {

    @Test
    fun bundledLibraryHasAllArtworkAndRemoteControls() {
        val library = resolveAssetsDir().resolve("library")
        val script = library.resolve("library.js").readText()
        for (asset in listOf("index.html", "library.css", "Big.jpg", "Morevna.jpg", "series.jpg")) {
            assertTrue(asset, library.resolve(asset).length() > 0)
        }
        for (hook in listOf("__streamos_dpad", "__streamos_activate", "handleBack")) {
            assertTrue(hook, script.contains("window.$hook"))
        }
        assertFalse(script.contains("http://"))
    }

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
    }

    @Test
    fun adblockScriptContainsAudioNoiseGuardAndHighResThumbnailUpgrades() {
        val script = File(resolveAssetsDir(), "adblock.js").readText()

        // Clean stereo AAC-LC audio guard (blocks surround/Dolby/SBR/xHE-AAC/Opus/DRC distortion sources
        // while keeping stereo fallback playable in MSE/canPlayType/decodingInfo)
        assertTrue(script.contains("ec-3"))
        assertTrue(script.contains("ac-3"))
        assertTrue(script.contains("mp4a.40.5"))
        assertTrue(script.contains("mp4a.40.42"))
        assertTrue(script.contains("opus"))
        assertTrue(script.contains("canPlayType"))
        assertTrue(script.contains("sanitizeStreamingAudio"))
        assertTrue(script.contains("spatialRendering"))
        assertTrue(script.contains("fallbackAllowedAudioCodecs"))
        assertTrue(script.contains("isDrcAudioFormat"))
        assertTrue(script.contains("hasDrcXtagsToken"))
        assertTrue(script.contains("signatureCipher"))
        assertTrue(script.contains("selectStabilizedAudioFormats"))
        assertTrue(script.contains("disableOutgoingDrcFlag"))
        assertTrue(script.contains("createMediaElementSource"))
        assertTrue(script.contains("createDynamicsCompressor"))
        assertTrue(script.contains("SURROUND_AUDIO_ITAGS"))
        assertTrue(script.contains("sanitizeAudioConfig"))
        assertTrue(script.contains("enablePerFormatLoudness"))
        assertTrue(script.contains("delete cfg.perceptualLoudnessDb"))
        assertTrue(script.contains("delete cfg.loudnessDb"))
        assertTrue(script.contains("HTMLMediaElement.prototype"))

        // High-res thumbnail & cover upgrades across <img>, setAttribute, CSS background/background-image, and JSON
        assertTrue(script.contains("YT_THUMB_HQ720_SQP_RE"))
        assertTrue(script.contains("YT_THUMB_HQ720_CLEAN_RE"))
        assertTrue(script.contains("YT_THUMB_LOW_RE"))
        assertTrue(script.contains("YT_COVER_WH_RE"))
        assertTrue(script.contains("strippedThumbFallbackMap"))
        assertTrue(script.contains("backgroundImage"))
        assertTrue(script.contains("setAttribute"))
        assertTrue(script.contains("upgradeThumbnailsInObject"))
        assertTrue(script.contains("sanitizedXhrTexts"))
    }

    @Test
    fun adblockScriptInjectsYouTubeSidebarEntriesAndAppDrawerIsRemoved() {
        val assetsDir = resolveAssetsDir()
        val script = File(assetsDir, "adblock.js").readText()

        assertTrue(script.contains("injectStreamOsGuideItems"))
        assertTrue(script.contains("GUIDE_ENTRY_RENDERER_DIVIDER_STYLE_PADDED_BAR"))
        assertTrue(script.contains("Live TV & Entertainment"))
        assertTrue(script.contains("StreamOS Server URL"))
        assertTrue(script.contains("Background Play:"))
        assertTrue(script.contains("Audio Only:"))
        assertTrue(script.contains("Update App"))
        assertTrue(script.contains("switchToLiveTv"))
        assertTrue(script.contains("configureStreamOsUrl"))
        assertTrue(script.contains("toggleBackgroundPlay"))
        assertTrue(script.contains("toggleAudioOnly"))
        assertTrue(script.contains("checkForUpdates"))
        assertTrue(script.contains("__yt_openSidebar"))

        val resDir = File(assetsDir.parentFile, "res")
        val layoutText = File(resDir, "layout/activity_main.xml").readText()
        assertFalse(
            "Native tv_drawer must be removed in favor of YouTube sidebar injection",
            layoutText.contains("tv_drawer")
        )
    }
}
