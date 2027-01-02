package com.youtubetv.web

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
    fun mainActivityConfiguresMediaAudioFocusHardwareCapsAndNativeExoPlayer() {
        val mainActivityCandidates = listOf(
            File("src/main/java/com/youtubetv/web/MainActivity.kt"),
            File("app/src/main/java/com/youtubetv/web/MainActivity.kt")
        )
        val mainActivityFile = mainActivityCandidates.firstOrNull { it.isFile }
            ?: error("Could not locate MainActivity.kt")
        val src = mainActivityFile.readText()

        assertTrue("MainActivity must use Chrome/126 User-Agent", src.contains("Chrome/126.0.0.0"))
        assertTrue(
            "COBALT_USER_AGENT must advertise SHIELD Android TV Chrome/126 for interactive TVHTML5 UI & audio",
            MainActivity.COBALT_USER_AGENT.contains("SHIELD Android TV") &&
                MainActivity.COBALT_USER_AGENT.contains("Chrome/126.0.0.0")
        )
        assertFalse(
            "COBALT_USER_AGENT must not contain CrKey (triggers Cast Receiver 'Ready to cast' mode)",
            MainActivity.COBALT_USER_AGENT.contains("CrKey", ignoreCase = true)
        )
        assertTrue("MainActivity must request media AudioFocus", src.contains("requestMediaAudioFocus"))
        assertTrue("MainActivity must use CONTENT_TYPE_MOVIE for media audio", src.contains("CONTENT_TYPE_MOVIE"))
        assertTrue("MainActivity must query VP9 hardware decoder", src.contains("video/x-vnd.on2.vp9"))
        assertTrue("MainActivity must query AV1 hardware decoder", src.contains("video/av01"))
        assertTrue("MainActivity must lock WebView hwVp9/hwAv1 off to prevent dropped-frame audio underruns", src.contains("\"hwAv1\":false,\"hwVp9\":false"))
        assertTrue("MainActivity must detect surround output encodings", src.contains("ENCODING_E_AC3"))
        assertTrue("MainActivity must lock WebView hwSurround off to keep MSE stereo", src.contains("\"hwSurround\":false"))
        assertTrue("MainActivity must grant RESOURCE_PROTECTED_MEDIA_ID for Premium DRM audio", src.contains("RESOURCE_PROTECTED_MEDIA_ID"))
        assertTrue("MainActivity must maintain dual persistent WebViews for instant switching", src.contains("streamos_web_view"))
        val keyHandlerSrc = File(File(resolveAssetsDir().parentFile, "java/com/youtubetv/web"), "KeyHandler.kt").readText()
        assertFalse("KeyHandler must not show double-Back Live TV switch toast", keyHandlerSrc.contains("Press Back again for Live TV"))
        assertTrue("MainActivity must initialize native ExoPlayer", src.contains("initNativePlayer"))
        assertTrue("MainActivity must expose playNativeStream", src.contains("fun playNativeStream("))
        assertTrue("MainActivity must expose controlNativeStream", src.contains("fun controlNativeStream("))
        assertTrue("MainActivity must expose stopNativeStream", src.contains("fun stopNativeStream("))
        assertTrue("MainActivity must keep STREAM_MUSIC volume routing", src.contains("AudioManager.STREAM_MUSIC"))
        assertTrue("MainActivity must keep low-latency foreground Wi-Fi lock", src.contains("WIFI_MODE_FULL_LOW_LATENCY"))

        val resDir = File(resolveAssetsDir().parentFile, "res")
        val layoutText = File(resDir, "layout/activity_main.xml").readText()
        val playerIdx = layoutText.indexOf("nativePlayerView")
        val webViewIdx = layoutText.indexOf("com.youtubetv.web.TvWebView")
        assertTrue("PlayerView must exist in activity_main.xml", playerIdx >= 0)
        assertTrue("PlayerView must be layered underneath TvWebView", playerIdx in 0 until webViewIdx)
    }

    @Test
    fun adblockScriptContainsSabrSafeAudioFixAndHighResThumbnailUpgrades() {
        val script = File(resolveAssetsDir(), "adblock.js").readText()

        // Volume tug-of-war and Web Audio overrides must be removed so Leanback loudness normalizer runs cleanly
        assertFalse("adblock.js must not override HTMLMediaElement.prototype.volume", script.contains("enforceUnityVolume"))
        assertFalse("adblock.js must not delete createMediaElementSource", script.contains("delete proto.createMediaElementSource"))
        assertFalse("adblock.js must not wrap createDynamicsCompressor", script.contains("createDynamicsCompressor"))
        assertFalse("adblock.js must not delete cfg.loudnessDb", script.contains("delete cfg.loudnessDb"))
        assertFalse("adblock.js must not strip samplerate from MSE MIME strings", script.contains("min_bitrate|max_bitrate|samplerate"))

        // Clean codec gating, SABR bypass, and observer childList handling
        assertTrue(script.contains("ec-3"))
        assertTrue(script.contains("ac-3"))
        assertTrue(script.contains("mp4a.40.5"))
        assertTrue(script.contains("mp4a.40.42"))
        assertTrue(script.contains("(opus|vorbis|flac|alac"))
        assertTrue(script.contains("HW_CAPS.hwVp9"))
        assertTrue(script.contains("HW_CAPS.hwSurround"))
        assertTrue(script.contains("serverAbrStreamingUrl"))
        assertTrue(script.contains("isCleanStereoAacFormat"))
        assertTrue(script.contains("isHighClarityStereoFormat"))
        assertTrue(script.contains("native48kBonus"))
        assertTrue(script.contains("canPlayType"))
        assertTrue(script.contains("sanitizeStreamingAudio"))
        assertTrue(script.contains("spatialRendering"))
        assertTrue(script.contains("fallbackAllowedAudioCodecs"))
        assertTrue(script.contains("isDrcAudioFormat"))
        assertTrue(script.contains("hasDrcXtagsToken"))
        assertTrue(script.contains("signatureCipher"))
        assertTrue(script.contains("selectStabilizedAudioFormats"))
        assertTrue(script.contains("disableOutgoingDrcFlag"))
        assertTrue(script.contains("SURROUND_AUDIO_ITAGS"))
        assertFalse("itag 774 (Premium 256k stereo Opus) must not be classified as surround", script.contains("380, 774"))
        assertTrue(script.contains("sanitizeAudioConfig"))
        assertTrue(script.contains("createPlaybackAudioContextProxy"))
        assertTrue(script.contains("latencyHint: 'playback'"))
        assertTrue(script.contains("const AUDIO_TAMPER = false"))
        assertTrue(script.contains("streamos_no_webaudio"))
        assertTrue(script.contains("const NO_WEBAUDIO ="))
        assertTrue(script.contains("streamos_allow_opus"))
        assertTrue(script.contains("Direct Audio (No WebAudio)"))
        assertTrue(script.contains("Allow Opus 48 kHz Audio"))
        assertTrue(script.contains("detectAudioFallbackNeed"))
        assertTrue(script.contains("lastAdSeekAt"))
        assertTrue(script.contains("AUDIO_TAMPER || isPlayerEndpoint"))
        assertTrue(script.contains("childList: true"))

        // High-res thumbnail & cover upgrades across <img>, setAttribute, CSS background/background-image, and JSON
        assertTrue(script.contains("YT_THUMB_HQ720_SQP_RE"))
        assertTrue(script.contains("YT_THUMB_HQ720_CLEAN_RE"))
        assertTrue(script.contains("YT_THUMB_LOW_RE"))
        assertTrue(script.contains("YT_THUMB_HQ720_SQP_RE.test(url) || YT_THUMB_LOW_RE.test(url)"))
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
        // Top-level sidebar must have 3 clean items: Music, Live TV & Entertainment, StreamOS Settings
        val guideBlockStart = script.indexOf("const STREAMOS_GUIDE_ITEMS = [")
        val guideBlockEnd = script.indexOf("];", guideBlockStart)
        assertTrue("Expected STREAMOS_GUIDE_ITEMS array", guideBlockStart >= 0 && guideBlockEnd > guideBlockStart)
        val guideBlock = script.substring(guideBlockStart, guideBlockEnd)
        assertFalse("Top-level sidebar must not inject or hijack native YouTube TV Music", guideBlock.contains("'Music'"))
        assertFalse("matchStreamOsGuideLabel must not hijack YouTube TV Music", script.contains("if (text === 'Music') return 'music';"))
        assertTrue(guideBlock.contains("'Live TV & Entertainment'"))
        assertTrue(guideBlock.contains("'StreamOS Settings'"))
        assertFalse("Top-level sidebar must not include Audio Only", guideBlock.contains("Audio Only"))
        assertFalse("Top-level sidebar must not include Background Play", guideBlock.contains("Background Play"))
        assertFalse("Top-level sidebar must not include StreamOS Server URL", guideBlock.contains("StreamOS Server URL"))

        // Multi-level Settings overlay + Music-only scoping + Music D-Pad hooks
        assertTrue(script.contains("StreamOS Server URL"))
        assertTrue(script.contains("Background Play"))
        assertTrue(script.contains("Music Only"))
        assertTrue(script.contains("Update App"))
        assertTrue(script.contains("switchToYouTubeMusic"))
        assertTrue(script.contains("switchToLiveTv"))
        assertTrue(script.contains("configureStreamOsUrl"))
        assertTrue(script.contains("toggleBackgroundPlay"))
        assertTrue(script.contains("toggleAudioOnly"))
        assertTrue(script.contains("checkForUpdates"))
        assertTrue(script.contains("isYouTubeMusicPage"))
        assertTrue(script.contains("isEffectiveBgPlay"))
        assertTrue(script.contains("isEffectiveAudioOnly"))
        assertTrue(script.contains("__yt_openStreamOsSettings"))
        assertTrue(script.contains("data-streamos-settings-detail"))
        assertTrue(script.contains("background:#0f0f0f;color:#f1f1f1;font-family:Roboto,Arial,sans-serif;"))
        assertTrue(script.contains("forced-color-adjust"))
        assertTrue(script.contains("CONTRAST_MEDIA_RE"))
        assertTrue(script.contains("applyAdoptedNoForcedColorsSheet"))
        assertTrue(script.contains("attachShadow"))
        assertFalse(
            "YouTube+ settings must use native YouTube TV 2-column layout instead of glass popup",
            script.contains("backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);' +\n            'border:1px solid rgba(255,255,255,0.16);border-radius:14px;")
        )
        assertTrue(script.contains("__ytm_dpad"))
        assertTrue(script.contains("__ytm_activate"))
        assertTrue(script.contains("__yt_openSidebar"))

        val mainActivityCandidates = listOf(
            File("src/main/java/com/youtubetv/web/MainActivity.kt"),
            File("app/src/main/java/com/youtubetv/web/MainActivity.kt")
        )
        val mainSrc = mainActivityCandidates.firstOrNull { it.isFile }?.readText()
            ?: error("Could not locate MainActivity.kt")
        assertTrue(mainSrc.contains("https://music.youtube.com"))
        assertTrue(mainSrc.contains("YOUTUBE_MUSIC_USER_AGENT"))
        assertTrue(mainSrc.contains("fun switchToYouTubeMusic()"))
        assertTrue(mainSrc.contains("fun openYouTubeMusicInternal()"))
        assertFalse("openYouTubeMusicInternal must not load music.youtube.com", mainSrc.contains("webView.loadUrl(YOUTUBE_MUSIC_URL)"))
        assertTrue(mainSrc.contains("isYouTubeMusicUrl(webView.url)"))
        assertTrue(mainSrc.contains("isForceDarkAllowed = false"))
        assertTrue(mainSrc.contains("setAlgorithmicDarkeningAllowed(settings, false)"))
        assertTrue(mainSrc.contains("FORCE_DARK_OFF"))

        val resDir = File(assetsDir.parentFile, "res")
        val layoutText = File(resDir, "layout/activity_main.xml").readText()
        assertFalse(
            "Native tv_drawer must be removed in favor of YouTube sidebar injection",
            layoutText.contains("tv_drawer")
        )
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
