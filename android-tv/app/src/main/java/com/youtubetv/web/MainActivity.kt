package com.youtubetv.web

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ApplicationInfo
import android.graphics.Bitmap
import android.graphics.Color
import android.media.AudioAttributes as PlatformAudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.MediaCodecList
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.SystemClock
import android.util.DisplayMetrics
import android.util.Log
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.TextView
import android.widget.Toast
import androidx.annotation.OptIn
import androidx.core.content.ContextCompat
import androidx.media3.common.AudioAttributes as Media3AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import androidx.media3.ui.PlayerView
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import kotlin.math.max
import kotlin.math.min

/**
 * MainActivity hosting the full-screen hardware-accelerated WebView
 * for YouTube TV Living Room interface and Anime & Donghua Hub.
 */
class MainActivity : Activity() {

    private lateinit var mainContainer: FrameLayout
    private lateinit var nativePlayerView: PlayerView
    private lateinit var youtubeWebView: TvWebView
    private lateinit var streamOsWebView: TvWebView
    private lateinit var webView: TvWebView
    private var streamOsLoadedOnce = false
    private var streamOsPrewarmScheduled = false
    private lateinit var fullscreenContainer: FrameLayout
    private lateinit var adBlockEngine: AdBlockEngine
    private lateinit var keyHandler: KeyHandler

    private lateinit var offlineOverlay: View
    private lateinit var offlineTitle: TextView
    private lateinit var offlineSubtitle: TextView
    private lateinit var btnOfflineRetry: View
    private lateinit var btnOfflineAnime: Button

    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null
    private var hasDocumentStartScript = false
    private var displayMaxWidth = 1920
    private var displayMaxHeight = 1080
    private var hwVp9Supported = false
    private var hwAv1Supported = false
    private var hwSurroundSupported = false
    private var lastWideViewPortApplied: Boolean? = null
    private lateinit var hwCapsJson: String
    private var exoPlayer: ExoPlayer? = null
    private var nativeHttpDataSourceFactory: DefaultHttpDataSource.Factory? = null
    private var nativeStreamActive = false
    private var nativeStreamIsLive = false
    @Volatile
    private var iframePassthroughActive = false
    private var nativeVideoWidth = 0
    private var nativeVideoHeight = 0
    private var nativeLastError: String? = null
    private var audioFocusRequest: AudioFocusRequest? = null
    private val audioFocusChangeListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
        if (focusChange == AudioManager.AUDIOFOCUS_LOSS ||
            focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT
        ) {
            runOnUiThread {
                if (::youtubeWebView.isInitialized) {
                    pauseWebViewMedia(youtubeWebView)
                }
                exoPlayer?.pause()
                nowPlayingIsPlaying = false
                BackgroundAudioService.stop(this@MainActivity)
            }
        }
    }
    private val nativeTelemetryRunnable = object : Runnable {
        override fun run() {
            if (isDestroyed || isFinishing || !nativeStreamActive) return
            pushNativePlayerTelemetry()
            if (exoPlayer?.isPlaying == true) {
                mainHandler.postDelayed(this, 500L)
            }
        }
    }
    private var lastFailedUrl: String = YOUTUBE_TV_URL
    private var mainFrameLoadHadError: Boolean = false
    @Volatile
    private var backgroundPlayEnabled: Boolean = true
    @Volatile
    private var audioOnlyEnabled: Boolean = false
    @Volatile
    private var isActivityPaused: Boolean = false
    @Volatile
    private var nowPlayingTitle: String = ""
    @Volatile
    private var nowPlayingSubtitle: String = ""
    @Volatile
    private var nowPlayingArtworkUrl: String = ""
    @Volatile
    private var nowPlayingIsPlaying: Boolean = false
    private var isExitingApp: Boolean = false
    private var bgAudioReceiverRegistered: Boolean = false
    private var foregroundWifiLock: WifiManager.WifiLock? = null
    private val animeCatalogEngine = AnimeCatalogEngine()
    private val catalogExecutor: ExecutorService = Executors.newFixedThreadPool(6)
    private val mainHandler = Handler(Looper.getMainLooper())
    private val appUpdateManager = AppUpdateManager()
    private var pendingUpdateApk: File? = null
    private var isCheckingUpdate: Boolean = false
    private var updateDialogShown: Boolean = false

    private val prefs by lazy {
        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    }

    private val bgAudioControlReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action != BackgroundAudioService.ACTION_CONTROL_BROADCAST) return
            if (!::youtubeWebView.isInitialized) return
            when (intent.getStringExtra(BackgroundAudioService.EXTRA_CMD)) {
                BackgroundAudioService.CMD_PLAY -> {
                    nowPlayingIsPlaying = true
                    requestMediaAudioFocus()
                    youtubeWebView.evaluateJavascript(
                        "(function(){var v=document.querySelector('video');if(v&&v.paused)v.play();})();",
                        null
                    )
                }
                BackgroundAudioService.CMD_PAUSE -> {
                    nowPlayingIsPlaying = false
                    youtubeWebView.evaluateJavascript(
                        "(function(){var v=document.querySelector('video');if(v&&!v.paused)v.pause();})();",
                        null
                    )
                }
                BackgroundAudioService.CMD_TOGGLE_PLAY -> {
                    youtubeWebView.evaluateJavascript(
                        "(function(){var v=document.querySelector('video');if(v){if(v.paused)v.play();else v.pause();}})();",
                        null
                    )
                }
                BackgroundAudioService.CMD_STOP -> {
                    nowPlayingIsPlaying = false
                    youtubeWebView.evaluateJavascript(
                        "(function(){var v=document.querySelector('video');if(v&&!v.paused)v.pause();})();",
                        null
                    )
                    BackgroundAudioService.stop(this@MainActivity)
                }
            }
        }
    }

    private val assetLoader: WebViewAssetLoader by lazy {
        WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(applicationContext))
            .build()
    }

    private val emptyVideoPoster: Bitmap by lazy {
        Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888).apply {
            eraseColor(Color.TRANSPARENT)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        if ((applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true)
        }

        // Keep default RGBA_8888 window format so Chromium can promote <video> to a
        // SurfaceControl hardware underlay plane without GPU texture readback/copies.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val lp = window.attributes
            lp.layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            window.attributes = lp
        }
        setContentView(R.layout.activity_main)
        setupImmersiveMode()

        // Keep TV display active during video playback and route volume keys to media audio
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        volumeControlStream = AudioManager.STREAM_MUSIC
        acquireForegroundWifiLock()

        mainContainer = findViewById(R.id.main_container)
        nativePlayerView = findViewById(R.id.nativePlayerView)
        youtubeWebView = findViewById(R.id.web_view)
        streamOsWebView = findViewById(R.id.streamos_web_view)
        webView = youtubeWebView
        fullscreenContainer = findViewById(R.id.fullscreen_custom_content)

        offlineOverlay = findViewById(R.id.offline_overlay)
        offlineTitle = findViewById(R.id.offline_title)
        offlineSubtitle = findViewById(R.id.offline_subtitle)
        btnOfflineRetry = findViewById(R.id.btn_offline_retry)
        btnOfflineAnime = findViewById(R.id.btn_offline_anime)

        preventInsetOffset(mainContainer)

        backgroundPlayEnabled = prefs.getBoolean(KEY_BACKGROUND_PLAY, true)
        audioOnlyEnabled = prefs.getBoolean(KEY_AUDIO_ONLY, false)
        webView.allowBackgroundPlayback = false

        ContextCompat.registerReceiver(
            this,
            bgAudioControlReceiver,
            IntentFilter(BackgroundAudioService.ACTION_CONTROL_BROADCAST),
            ContextCompat.RECEIVER_NOT_EXPORTED
        )
        bgAudioReceiverRegistered = true

        hwCapsJson = detectHardwareVideoCapabilities()
        initNativePlayer()
        adBlockEngine = AdBlockEngine(applicationContext)
        keyHandler = KeyHandler(this, webView)

        setupKeyHandler()
        setupOfflineOverlay()
        configureWebView(youtubeWebView, isStreamOsView = false)
        configureWebView(streamOsWebView, isStreamOsView = true)

        // Load deep-linked StreamOS title/sports route when launched from Android TV Home, else YouTube TV
        val deepLinkUrl = resolveDeepLinkTargetUrl(intent)
        if (savedInstanceState == null) {
            if (deepLinkUrl != null) {
                streamOsLoadedOnce = true
                youtubeWebView.visibility = View.GONE
                streamOsWebView.visibility = View.VISIBLE
                webView = streamOsWebView
                keyHandler.updateWebView(streamOsWebView)
                streamOsWebView.settings.userAgentString = ANDROID_TV_USER_AGENT
                updateScrollLock(deepLinkUrl)
                streamOsWebView.loadUrl(deepLinkUrl)
                streamOsWebView.requestFocus()
            } else {
                streamOsWebView.visibility = View.GONE
                youtubeWebView.visibility = View.VISIBLE
                webView = youtubeWebView
                keyHandler.updateWebView(youtubeWebView)
                updateScrollLock(YOUTUBE_TV_URL)
                youtubeWebView.loadUrl(YOUTUBE_TV_URL)
                youtubeWebView.requestFocus()
            }
        } else {
            youtubeWebView.restoreState(savedInstanceState)
            if (deepLinkUrl != null) {
                streamOsLoadedOnce = true
                youtubeWebView.visibility = View.GONE
                streamOsWebView.visibility = View.VISIBLE
                webView = streamOsWebView
                keyHandler.updateWebView(streamOsWebView)
                streamOsWebView.settings.userAgentString = ANDROID_TV_USER_AGENT
                updateScrollLock(deepLinkUrl)
                streamOsWebView.loadUrl(deepLinkUrl)
                streamOsWebView.requestFocus()
            } else {
                when {
                    isAnimeHubUrl(youtubeWebView.url) -> youtubeWebView.settings.userAgentString = ANDROID_TV_USER_AGENT
                    isYouTubeMusicUrl(youtubeWebView.url) -> youtubeWebView.settings.userAgentString = YOUTUBE_MUSIC_USER_AGENT
                    else -> youtubeWebView.settings.userAgentString = COBALT_USER_AGENT
                }
                updateScrollLock(youtubeWebView.url)
            }
        }

        mainHandler.postDelayed({ checkAppUpdates(manual = false) }, 4000L)
        TvLauncherManager.schedulePeriodicSync(applicationContext)
        mainHandler.postDelayed({ TvLauncherManager.triggerImmediateSync(applicationContext) }, 6000L)
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        setIntent(intent)
        val deepLinkUrl = resolveDeepLinkTargetUrl(intent) ?: return
        keyHandler.cancelPending()
        hideOfflineOverlay()
        webView.settings.userAgentString = ANDROID_TV_USER_AGENT
        updateScrollLock(deepLinkUrl)
        webView.loadUrl(deepLinkUrl)
    }

    private fun resolveDeepLinkTargetUrl(intent: Intent?): String? {
        val path = TvLauncherManager.extractDeepLinkPath(intent?.dataString) ?: return null
        val saved = prefs.getString(KEY_STREAMOS_URL, null)?.trim()
        val baseUrl = if (!saved.isNullOrEmpty()) saved else TvLauncherManager.DEFAULT_PROD_STREAMOS_URL
        return baseUrl.trimEnd('/') + path
    }

    private fun preventInsetOffset(root: View) {
        val contentRoot = window.findViewById<View>(android.R.id.content)
        val listener = View.OnApplyWindowInsetsListener { view, insets ->
            view.setPadding(0, 0, 0, 0)
            view.translationX = 0f
            view.translationY = 0f
            if (view === contentRoot) {
                return@OnApplyWindowInsetsListener insets
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                WindowInsets.CONSUMED
            } else {
                @Suppress("DEPRECATION")
                insets.consumeSystemWindowInsets()
            }
        }
        contentRoot?.setOnApplyWindowInsetsListener(listener)
        root.setOnApplyWindowInsetsListener(listener)
        root.requestApplyInsets()
    }

    private fun detectHardwareVideoCapabilities(): String {
        val hasBaselineAac = hasMediaCodecDecoder("audio/mp4a-latm")
        val hasBaselineAvc = hasMediaCodecDecoder("video/avc")
        hwVp9Supported = hasHardwareMediaCodecDecoder("video/x-vnd.on2.vp9")
        hwAv1Supported = hasHardwareMediaCodecDecoder("video/av01")
        hwSurroundSupported = detectHardwareSurroundSupport()
        val (rawW, rawH) = getDisplayDimensions()
        displayMaxWidth = min(rawW, 1920)
        displayMaxHeight = min(rawH, 1080)
        val caps = buildHwCapsJson()
        Log.d(
            TAG,
            "Configured WebView caps (avc=$hasBaselineAvc, aac=$hasBaselineAac, vp9=$hwVp9Supported, av1=$hwAv1Supported, surround=$hwSurroundSupported): $caps"
        )
        return caps
    }

    private fun hasMediaCodecDecoder(mimeType: String): Boolean {
        return try {
            MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.any { info ->
                !info.isEncoder && info.supportedTypes.any { it.equals(mimeType, ignoreCase = true) }
            }
        } catch (e: Exception) {
            Log.w(TAG, "MediaCodecList query failed for $mimeType: ${e.message}")
            true
        }
    }

    private fun hasHardwareMediaCodecDecoder(mimeType: String): Boolean {
        return try {
            MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos.any { info ->
                if (info.isEncoder) return@any false
                if (!info.supportedTypes.any { it.equals(mimeType, ignoreCase = true) }) {
                    return@any false
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    info.isHardwareAccelerated && !info.isSoftwareOnly
                } else {
                    val lower = info.name.lowercase()
                    !lower.startsWith("omx.google.") &&
                        !lower.startsWith("c2.android.") &&
                        !lower.contains(".sw.")
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "Hardware MediaCodecList query failed for $mimeType: ${e.message}")
            false
        }
    }

    private fun detectHardwareSurroundSupport(): Boolean {
        return try {
            val audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return false
            val outputs = audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
            outputs.any { device ->
                val encodings = device.encodings
                encodings.any { enc ->
                    enc == AudioFormat.ENCODING_E_AC3 || enc == AudioFormat.ENCODING_AC3
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "Audio output surround query failed: ${e.message}")
            false
        }
    }

    private fun requestMediaAudioFocus() {
        try {
            val audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val req = audioFocusRequest ?: AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(
                        PlatformAudioAttributes.Builder()
                            .setUsage(PlatformAudioAttributes.USAGE_MEDIA)
                            .setContentType(PlatformAudioAttributes.CONTENT_TYPE_MOVIE)
                            .build()
                    )
                    .setAcceptsDelayedFocusGain(true)
                    .setOnAudioFocusChangeListener(audioFocusChangeListener)
                    .build()
                    .also { audioFocusRequest = it }
                audioManager.requestAudioFocus(req)
            } else {
                @Suppress("DEPRECATION")
                audioManager.requestAudioFocus(
                    audioFocusChangeListener,
                    AudioManager.STREAM_MUSIC,
                    AudioManager.AUDIOFOCUS_GAIN
                )
            }
        } catch (e: Exception) {
            Log.w(TAG, "AudioFocus request skipped: ${e.message}")
        }
    }

    private fun abandonMediaAudioFocus() {
        try {
            val audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                audioFocusRequest?.let { audioManager.abandonAudioFocusRequest(it) }
            } else {
                @Suppress("DEPRECATION")
                audioManager.abandonAudioFocus(audioFocusChangeListener)
            }
        } catch (e: Exception) {
            Log.w(TAG, "AudioFocus abandon skipped: ${e.message}")
        }
    }

    private fun buildHwCapsJson(): String {
        // Android TV MediaCodecList commonly advertises VP9/AV1 decoders that Chromium WebView
        // drops ~50% of frames on (causing A/V sync stalls and audio underrun crackles).
        // Keep WebView MSE on hardware H.264 (avc1 <=1080p@30fps); ExoPlayer uses MediaCodec directly.
        // WebView MSE has no passthrough: advertising surround makes YouTube serve 5.1/E-AC-3
        // that gets decoded and downmixed in software (level swings, crackle). Keep it stereo;
        // ExoPlayer still uses hwSurroundSupported directly.
        return """{"hwAv1":false,"hwVp9":false,"hwHevc":false,"hwSurround":false,"maxWidth":$displayMaxWidth,"maxHeight":$displayMaxHeight,"maxFps":30,"backgroundPlay":$backgroundPlayEnabled,"audioOnly":$audioOnlyEnabled}"""
    }

    @OptIn(UnstableApi::class)
    private fun initNativePlayer() {
        val renderersFactory = DefaultRenderersFactory(this)
            .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_PREFER)
        val httpFactory = DefaultHttpDataSource.Factory()
            .setAllowCrossProtocolRedirects(true)
            .setUserAgent(ANDROID_TV_USER_AGENT)
        nativeHttpDataSourceFactory = httpFactory
        val mediaSourceFactory = DefaultMediaSourceFactory(httpFactory)
        val trackSelector = DefaultTrackSelector(this).apply {
            val paramsBuilder = buildUponParameters()
            if (!hwSurroundSupported) {
                paramsBuilder.setMaxAudioChannelCount(2)
            }
            setParameters(paramsBuilder)
        }
        val player = ExoPlayer.Builder(this, renderersFactory)
            .setMediaSourceFactory(mediaSourceFactory)
            .setTrackSelector(trackSelector)
            .build()
        val media3Attrs = Media3AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
            .build()
        player.setAudioAttributes(media3Attrs, true)
        player.addListener(object : Player.Listener {
            override fun onIsPlayingChanged(isPlaying: Boolean) {
                if (!nativeStreamActive) return
                pushNativePlayerTelemetry()
                mainHandler.removeCallbacks(nativeTelemetryRunnable)
                if (isPlaying) {
                    mainHandler.postDelayed(nativeTelemetryRunnable, 500L)
                }
            }

            override fun onPlaybackStateChanged(playbackState: Int) {
                if (!nativeStreamActive) return
                if (playbackState == Player.STATE_READY) {
                    nativeLastError = null
                }
                pushNativePlayerTelemetry()
            }

            override fun onTracksChanged(tracks: Tracks) {
                if (!nativeStreamActive) return
                pushNativePlayerTelemetry()
            }

            override fun onVideoSizeChanged(videoSize: VideoSize) {
                nativeVideoWidth = videoSize.width
                nativeVideoHeight = videoSize.height
                if (nativeStreamActive) {
                    pushNativePlayerTelemetry()
                }
            }

            override fun onPlayerError(error: PlaybackException) {
                nativeLastError = error.errorCodeName + (error.message?.let { ": $it" } ?: "")
                Log.w(TAG, "Native ExoPlayer error: $nativeLastError")
                if (nativeStreamActive) {
                    pushNativePlayerTelemetry()
                }
            }
        })
        exoPlayer = player
        nativePlayerView.player = player
        nativePlayerView.subtitleView?.visibility = View.VISIBLE
    }

    @OptIn(UnstableApi::class)
    private fun startNativeStreamInternal(
        url: String,
        headersJson: String,
        startPositionMs: Long,
        isLive: Boolean
    ) {
        if (isDestroyed || isFinishing || !isAnimeHubUrl(webView.url)) return
        val player = exoPlayer ?: return
        val trimmedUrl = url.trim()
        if (trimmedUrl.isEmpty()) return

        requestMediaAudioFocus()
        val headers = mutableMapOf<String, String>()
        if (headersJson.isNotBlank()) {
            try {
                val obj = JSONObject(headersJson)
                val keys = obj.keys()
                while (keys.hasNext()) {
                    val key = keys.next()
                    val value = obj.optString(key, "")
                    if (key.isNotBlank() && value.isNotEmpty()) {
                        headers[key] = value
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "Failed to parse native stream headersJson: ${e.message}")
            }
        }
        val hasCookieHeader = headers.keys.any { it.equals("Cookie", ignoreCase = true) }
        if (!hasCookieHeader) {
            val cookie = CookieManager.getInstance().getCookie(trimmedUrl)
            if (!cookie.isNullOrBlank()) {
                headers["Cookie"] = cookie
            }
        }
        nativeHttpDataSourceFactory?.setDefaultRequestProperties(headers)

        nativeStreamActive = true
        nativeStreamIsLive = isLive
        nativeVideoWidth = 0
        nativeVideoHeight = 0
        nativeLastError = null

        nativePlayerView.visibility = View.VISIBLE
        webView.setBackgroundColor(Color.TRANSPARENT)

        val mediaItem = MediaItem.fromUri(trimmedUrl)
        player.setMediaItem(mediaItem)
        player.prepare()
        if (startPositionMs > 0L && !isLive) {
            player.seekTo(startPositionMs)
        }
        player.play()
        pushNativePlayerTelemetry()
        mainHandler.removeCallbacks(nativeTelemetryRunnable)
        mainHandler.postDelayed(nativeTelemetryRunnable, 500L)
    }

    private fun controlNativeStreamInternal(action: String, value: Double) {
        val player = exoPlayer ?: return
        when (action) {
            "play" -> {
                requestMediaAudioFocus()
                player.play()
            }
            "pause" -> player.pause()
            "seek" -> {
                val targetMs = (value * 1000.0).toLong().coerceAtLeast(0L)
                player.seekTo(targetMs)
            }
            "setVolume" -> {
                player.volume = value.toFloat().coerceIn(0f, 1f)
            }
            "setAudioTrack" -> {
                val requestedIdx = value.toInt()
                selectNativeAudioTrack(player, requestedIdx)
            }
            "setSubtitleTrack" -> {
                val requestedIdx = value.toInt()
                selectNativeSubtitleTrack(player, requestedIdx)
            }
            "stop" -> {
                stopNativeStreamInternal()
                return
            }
        }
        if (nativeStreamActive) {
            pushNativePlayerTelemetry()
        }
    }

    private fun selectNativeAudioTrack(player: ExoPlayer, targetIndex: Int) {
        if (targetIndex < 0) return
        var flatIdx = 0
        for (group in player.currentTracks.groups) {
            if (group.type != C.TRACK_TYPE_AUDIO) continue
            for (i in 0 until group.length) {
                if (flatIdx == targetIndex) {
                    val override = TrackSelectionOverride(group.mediaTrackGroup, i)
                    val params = player.trackSelectionParameters
                        .buildUpon()
                        .clearOverridesOfType(C.TRACK_TYPE_AUDIO)
                        .addOverride(override)
                        .build()
                    player.trackSelectionParameters = params
                    return
                }
                flatIdx += 1
            }
        }
    }

    private fun selectNativeSubtitleTrack(player: ExoPlayer, targetIndex: Int) {
        if (targetIndex < 0) {
            val params = player.trackSelectionParameters
                .buildUpon()
                .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
                .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                .build()
            player.trackSelectionParameters = params
            return
        }
        var flatIdx = 0
        for (group in player.currentTracks.groups) {
            if (group.type != C.TRACK_TYPE_TEXT) continue
            for (i in 0 until group.length) {
                if (flatIdx == targetIndex) {
                    val override = TrackSelectionOverride(group.mediaTrackGroup, i)
                    val params = player.trackSelectionParameters
                        .buildUpon()
                        .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                        .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                        .addOverride(override)
                        .build()
                    player.trackSelectionParameters = params
                    return
                }
                flatIdx += 1
            }
        }
    }

    private fun stopNativeStreamInternal() {
        mainHandler.removeCallbacks(nativeTelemetryRunnable)
        val wasActive = nativeStreamActive
        nativeStreamActive = false
        nativeStreamIsLive = false
        nativeVideoWidth = 0
        nativeVideoHeight = 0
        nativeLastError = null
        exoPlayer?.let { player ->
            player.stop()
            player.clearMediaItems()
        }
        if (::nativePlayerView.isInitialized) {
            nativePlayerView.visibility = View.GONE
        }
        if (::webView.isInitialized) {
            webView.setBackgroundColor(Color.BLACK)
        }
        if (wasActive) {
            Log.d(TAG, "Stopped native ExoPlayer stream")
        }
    }

    private fun pushNativePlayerTelemetry() {
        if (isDestroyed || isFinishing || !nativeStreamActive) return
        val player = exoPlayer ?: return
        val currentTimeSec = (player.currentPosition.coerceAtLeast(0L)) / 1000.0
        val rawDur = player.duration
        val durationSec = if (!nativeStreamIsLive && rawDur != C.TIME_UNSET && rawDur > 0L) {
            rawDur / 1000.0
        } else {
            0.0
        }
        val bufferedSec = (player.bufferedPosition.coerceAtLeast(0L)) / 1000.0
        val isPlaying = player.isPlaying
        val playbackState = player.playbackState
        val isReady = playbackState == Player.STATE_READY || playbackState == Player.STATE_ENDED
        val audioTracksJson = JSONArray()
        var flatIdx = 0
        for (group in player.currentTracks.groups) {
            if (group.type != C.TRACK_TYPE_AUDIO) continue
            for (i in 0 until group.length) {
                val fmt = group.getTrackFormat(i)
                val lang = fmt.language.orEmpty()
                val rawLabel = fmt.label.orEmpty()
                val label = when {
                    rawLabel.isNotBlank() -> rawLabel
                    lang.isNotBlank() -> lang.uppercase()
                    else -> "Track ${flatIdx + 1}"
                }
                val item = JSONObject().apply {
                    put("index", flatIdx)
                    put("label", label)
                    put("language", lang)
                    put("channels", if (fmt.channelCount > 0) fmt.channelCount else 2)
                    put("selected", group.isTrackSelected(i))
                }
                audioTracksJson.put(item)
                flatIdx += 1
            }
        }
        val subtitleTracksJson = JSONArray()
        var subIdx = 0
        for (group in player.currentTracks.groups) {
            if (group.type != C.TRACK_TYPE_TEXT) continue
            for (i in 0 until group.length) {
                val fmt = group.getTrackFormat(i)
                val lang = fmt.language.orEmpty()
                val rawLabel = fmt.label.orEmpty()
                val label = when {
                    rawLabel.isNotBlank() -> rawLabel
                    lang.isNotBlank() -> lang.uppercase()
                    else -> "CC ${subIdx + 1}"
                }
                val item = JSONObject().apply {
                    put("index", subIdx)
                    put("label", label)
                    put("language", lang)
                    put("selected", group.isTrackSelected(i))
                }
                subtitleTracksJson.put(item)
                subIdx += 1
            }
        }
        val isPaused = !player.playWhenReady
        val effectivePlaying = isPlaying || (player.playWhenReady && playbackState == Player.STATE_READY)
        val payload = JSONObject().apply {
            put("currentTime", currentTimeSec)
            put("duration", durationSec)
            put("buffered", bufferedSec)
            put("isPlaying", effectivePlaying)
            put("paused", isPaused)
            put("ended", playbackState == Player.STATE_ENDED)
            put("ready", isReady)
            put("isLive", nativeStreamIsLive || player.isCurrentMediaItemLive)
            put("muted", player.volume <= 0.001f)
            put("volume", player.volume.toDouble())
            put("audioTracks", audioTracksJson)
            put("subtitleTracks", subtitleTracksJson)
            put("videoWidth", nativeVideoWidth)
            put("videoHeight", nativeVideoHeight)
            put("error", nativeLastError ?: JSONObject.NULL)
        }
        val js = "window.__onNativePlayerState && window.__onNativePlayerState($payload);"
        webView.evaluateJavascript(js, null)
    }

    private fun getDisplayDimensions(): Pair<Int, Int> {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val bounds = windowManager.currentWindowMetrics.bounds
            Pair(max(bounds.width(), bounds.height()), min(bounds.width(), bounds.height()))
        } else {
            val dm = DisplayMetrics()
            @Suppress("DEPRECATION")
            windowManager.defaultDisplay.getRealMetrics(dm)
            Pair(max(dm.widthPixels, dm.heightPixels), min(dm.widthPixels, dm.heightPixels))
        }
    }

    private fun setupKeyHandler() {
        hwCapsJson = buildHwCapsJson()

        keyHandler.onOpenSidebar = { toggle ->
            if (!isYouTubeHostUrl(webView.url)) {
                if (toggle) {
                    webView.evaluateJavascript(
                        "window.__streamos_toggleTvMenu && window.__streamos_toggleTvMenu();",
                        null
                    )
                } else {
                    switchToYouTube()
                }
            } else if (isYouTubeMusicUrl(webView.url)) {
                if (toggle) {
                    webView.evaluateJavascript(
                        "window.__yt_openStreamOsSettings && window.__yt_openStreamOsSettings(true);",
                        null
                    )
                } else {
                    switchToYouTube()
                }
            } else if (!toggle) {
                switchToAnimeHub()
            } else {
                openYouTubeSidebar(true)
            }
        }
        keyHandler.isOfflineOverlayOpen = { offlineOverlay.visibility == View.VISIBLE }
        keyHandler.isStreamOsActive = { isAnimeHubUrl(webView.url) }
        keyHandler.isIframePassthroughActive = { iframePassthroughActive }
        keyHandler.isMusicModeActive = { isYouTubeMusicUrl(webView.url) }
        keyHandler.onExitApp = {
            isExitingApp = true
            finish()
        }
        keyHandler.onBackIntercept = {
            if (customView != null) {
                hideCustomView()
                true
            } else {
                false
            }
        }
    }

    private fun openYouTubeSidebar(toggle: Boolean) {
        val url = webView.url ?: return
        if (!url.contains("youtube.com")) return
        val js = "window.__yt_openSidebar && window.__yt_openSidebar($toggle);"
        webView.evaluateJavascript(js, null)
    }

    private fun updateHwCapsAndModes() {
        hwCapsJson = buildHwCapsJson()
        pushPlaybackModesToWebView()
    }

    private fun pushPlaybackModesToWebView() {
        val url = webView.url ?: return
        if (!url.contains("youtube.com")) return
        val js = "window.__yt_setPlaybackModes && window.__yt_setPlaybackModes({backgroundPlay:$backgroundPlayEnabled,audioOnly:$audioOnlyEnabled});"
        webView.evaluateJavascript(js, null)
    }

    private fun startBackgroundAudioServiceIfNeeded() {
        if (!backgroundPlayEnabled || isExitingApp || !isYouTubeHostUrl(youtubeWebView.url)) return
        val pageTitle = youtubeWebView.title
            ?.takeIf { it.isNotBlank() && !it.equals("YouTube", ignoreCase = true) && !it.equals("YouTube Music", ignoreCase = true) }
        val resolvedTitle = nowPlayingTitle.ifBlank { pageTitle }
        BackgroundAudioService.start(
            context = this,
            title = resolvedTitle,
            subtitle = nowPlayingSubtitle.ifBlank { null },
            artworkUrl = nowPlayingArtworkUrl.ifBlank { null },
            audioOnly = audioOnlyEnabled,
            isPlaying = nowPlayingIsPlaying
        )
    }

    private fun setupOfflineOverlay() {
        btnOfflineRetry.setOnClickListener {
            hideOfflineOverlay()
            webView.settings.userAgentString = when {
                isAnimeHubUrl(lastFailedUrl) -> ANDROID_TV_USER_AGENT
                isYouTubeMusicUrl(lastFailedUrl) -> YOUTUBE_MUSIC_USER_AGENT
                else -> COBALT_USER_AGENT
            }
            updateScrollLock(lastFailedUrl)
            webView.loadUrl(lastFailedUrl)
        }
        btnOfflineAnime.setOnClickListener {
            if (isAnimeHubUrl(lastFailedUrl)) {
                showStreamOsUrlDialog()
            } else {
                hideOfflineOverlay()
                switchToAnimeHub()
            }
        }
    }

    private fun showOfflineOverlay(failedUrl: String) {
        lastFailedUrl = failedUrl.ifBlank { YOUTUBE_TV_URL }
        if (isAnimeHubUrl(lastFailedUrl)) {
            offlineTitle.text = "Live TV & Entertainment Unavailable"
            offlineSubtitle.text = "This page is currently unavailable. Press Refresh to try again."
            btnOfflineAnime.text = "Set Server URL"
        } else {
            offlineTitle.text = "Connection Unavailable"
            offlineSubtitle.text = "Could not reach YouTube TV. Check your TV Wi-Fi or jump to Live TV & Entertainment."
            btnOfflineAnime.text = "Live TV & Entertainment"
        }
        webView.descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
        webView.isFocusable = false
        offlineOverlay.visibility = View.VISIBLE
        btnOfflineRetry.requestFocus()
    }

    private fun hideOfflineOverlay() {
        if (offlineOverlay.visibility != View.VISIBLE) return
        offlineOverlay.visibility = View.GONE
        webView.descendantFocusability = ViewGroup.FOCUS_AFTER_DESCENDANTS
        webView.isFocusable = true
        webView.requestFocus()
    }

    private fun resolveStreamOsUrl(): String {
        val saved = prefs.getString(KEY_STREAMOS_URL, null)?.trim()
        if (!saved.isNullOrEmpty()) {
            return saved
        }
        return defaultStreamOsUrl()
    }

    private fun defaultStreamOsUrl(): String {
        return if (isRunningOnEmulator()) {
            DEFAULT_EMULATOR_STREAMOS_URL
        } else {
            DEFAULT_LAN_STREAMOS_URL
        }
    }

    private fun isRunningOnEmulator(): Boolean {
        val fp = Build.FINGERPRINT.lowercase()
        val model = Build.MODEL.lowercase()
        val hw = Build.HARDWARE.lowercase()
        val prod = Build.PRODUCT.lowercase()
        return fp.contains("generic") ||
            fp.contains("emulator") ||
            model.contains("sdk") ||
            model.contains("emulator") ||
            hw.contains("ranchu") ||
            hw.contains("goldfish") ||
            prod.contains("sdk")
    }

    private fun isAnimeHubUrl(url: String?): Boolean {
        return isStreamOsHubUrl(url, resolveStreamOsUrl())
    }

    private fun showStreamOsUrlDialog() {
        val input = EditText(this).apply {
            setText(resolveStreamOsUrl())
            setTextColor(Color.WHITE)
            setHintTextColor(Color.GRAY)
            hint = "http://192.168.1.2:8787"
            setSingleLine(true)
            setPadding(40, 28, 40, 28)
        }
        AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
            .setTitle("StreamOS Live TV & Entertainment URL")
            .setMessage("Enter your StreamOS server URL (e.g. http://192.168.1.2:8787 on Wi-Fi, http://10.0.2.2:8787 on Emulator, or https://...):")
            .setView(input)
            .setPositiveButton("Save & Open") { _, _ ->
                var nextUrl = input.text?.toString()?.trim().orEmpty()
                if (nextUrl.isNotEmpty() && !nextUrl.startsWith("http://") && !nextUrl.startsWith("https://")) {
                    nextUrl = "http://$nextUrl"
                }
                if (nextUrl.isNotEmpty()) {
                    prefs.edit().putString(KEY_STREAMOS_URL, nextUrl.trimEnd('/')).apply()
                    switchToAnimeHub(forceReload = true)
                }
            }
            .setNeutralButton("Reset Default") { _, _ ->
                prefs.edit().remove(KEY_STREAMOS_URL).apply()
                switchToAnimeHub(forceReload = true)
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun currentAppVersionName(): String {
        return try {
            packageManager.getPackageInfo(packageName, 0).versionName ?: "1.0.0"
        } catch (_: Exception) {
            "1.0.0"
        }
    }

    private fun checkAppUpdates(manual: Boolean) {
        if (isCheckingUpdate || isFinishing || isDestroyed) return
        isCheckingUpdate = true
        val currentVersion = currentAppVersionName()
        appUpdateManager.checkForUpdate(currentVersion) { release, err ->
            isCheckingUpdate = false
            if (isFinishing || isDestroyed) return@checkForUpdate
            if (err != null) {
                if (manual) {
                    Toast.makeText(this, err, Toast.LENGTH_LONG).show()
                }
                return@checkForUpdate
            }
            if (release == null) {
                if (manual) {
                    Toast.makeText(this, "You are on the latest version (v$currentVersion).", Toast.LENGTH_SHORT).show()
                }
                return@checkForUpdate
            }
            if (!manual) {
                val skipped = prefs.getString(KEY_SKIPPED_UPDATE_VERSION, "") ?: ""
                if (skipped == release.version || updateDialogShown) {
                    return@checkForUpdate
                }
            }
            showUpdateDialog(release, manual)
        }
    }

    private fun showUpdateDialog(release: AppUpdateManager.ReleaseInfo, manual: Boolean) {
        if (isFinishing || isDestroyed) return
        updateDialogShown = true
        val notes = release.releaseNotes.take(400).ifBlank {
            "A new version of StreamOS Android TV is ready to install."
        }
        AlertDialog.Builder(this)
            .setTitle("Update Available (v${release.version})")
            .setMessage(notes)
            .setCancelable(true)
            .setPositiveButton("Update Now") { _, _ ->
                startUpdateDownload(release)
            }
            .setNegativeButton("Later") { _, _ ->
                if (!manual) {
                    prefs.edit().putString(KEY_SKIPPED_UPDATE_VERSION, release.version).apply()
                }
            }
            .setOnDismissListener {
                updateDialogShown = false
            }
            .show()
    }

    private fun startUpdateDownload(release: AppUpdateManager.ReleaseInfo) {
        val progressDialog = AlertDialog.Builder(this)
            .setTitle("Downloading v${release.version}")
            .setMessage("Preparing download…")
            .setCancelable(false)
            .show()

        appUpdateManager.downloadApk(
            context = applicationContext,
            release = release,
            onProgress = { pct ->
                if (progressDialog.isShowing) {
                    progressDialog.setMessage("Downloading update… $pct%")
                }
            },
            onComplete = { apkFile, err ->
                if (progressDialog.isShowing) {
                    progressDialog.dismiss()
                }
                if (isFinishing || isDestroyed) return@downloadApk
                if (err != null || apkFile == null) {
                    Toast.makeText(this, err ?: "Download failed", Toast.LENGTH_LONG).show()
                    return@downloadApk
                }
                val launched = appUpdateManager.installApk(this, apkFile)
                if (!launched) {
                    pendingUpdateApk = apkFile
                }
            }
        )
    }

    private fun prewarmStreamOsWebView() {
        if (isDestroyed || isFinishing || streamOsLoadedOnce) return
        val targetUrl = resolveStreamOsUrl()
        streamOsLoadedOnce = true
        streamOsWebView.settings.userAgentString = ANDROID_TV_USER_AGENT
        streamOsWebView.lockScrollToOrigin = false
        streamOsWebView.loadUrl(targetUrl)
    }

    private fun pauseWebViewMedia(target: TvWebView) {
        try {
            target.evaluateJavascript(
                "document.querySelectorAll('video,audio').forEach(function(m){try{m.pause()}catch(e){}});",
                null
            )
        } catch (_: Exception) {
        }
    }

    private fun switchToYouTube() {
        keyHandler.cancelPending()
        iframePassthroughActive = false
        stopNativeStreamInternal()
        val wasOffline = offlineOverlay.visibility == View.VISIBLE
        hideOfflineOverlay()
        if (webView !== youtubeWebView) {
            pauseWebViewMedia(streamOsWebView)
            streamOsWebView.visibility = View.GONE
            youtubeWebView.visibility = View.VISIBLE
            webView = youtubeWebView
            keyHandler.updateWebView(youtubeWebView)
            youtubeWebView.onResume()
        }
        youtubeWebView.allowBackgroundPlayback = false
        val currentUrl = youtubeWebView.url.orEmpty()
        if (currentUrl.isBlank() || currentUrl == "about:blank" || wasOffline) {
            youtubeWebView.settings.userAgentString = COBALT_USER_AGENT
            updateScrollLock(YOUTUBE_TV_URL)
            youtubeWebView.loadUrl(YOUTUBE_TV_URL)
        } else {
            updateScrollLock(currentUrl)
        }
        youtubeWebView.requestFocus()
    }

    private fun openYouTubeMusicInternal() {
        switchToYouTube()
    }

    private fun switchToAnimeHub(forceReload: Boolean = false) {
        keyHandler.cancelPending()
        iframePassthroughActive = false
        hideOfflineOverlay()
        val targetUrl = resolveStreamOsUrl()
        if (webView !== streamOsWebView) {
            pauseWebViewMedia(youtubeWebView)
            nowPlayingIsPlaying = false
            youtubeWebView.allowBackgroundPlayback = false
            BackgroundAudioService.stop(this)
            youtubeWebView.visibility = View.GONE
            streamOsWebView.visibility = View.VISIBLE
            webView = streamOsWebView
            keyHandler.updateWebView(streamOsWebView)
            streamOsWebView.onResume()
        }
        streamOsWebView.settings.userAgentString = ANDROID_TV_USER_AGENT
        val currentUrl = streamOsWebView.url.orEmpty()
        if (forceReload || !streamOsLoadedOnce || currentUrl.isBlank() || currentUrl == "about:blank") {
            streamOsLoadedOnce = true
            updateScrollLock(targetUrl)
            streamOsWebView.loadUrl(targetUrl)
        } else {
            updateScrollLock(currentUrl)
        }
        streamOsWebView.requestFocus()
    }

    private fun hideCustomView() {
        val view = customView ?: return
        fullscreenContainer.removeView(view)
        fullscreenContainer.visibility = View.GONE
        webView.visibility = View.VISIBLE
        customViewCallback?.onCustomViewHidden()
        customView = null
        customViewCallback = null
        webView.requestFocus()
    }

    inner class AndroidHubInterface {
        @JavascriptInterface
        fun switchToYouTubeTV() {
            runOnUiThread {
                switchToYouTube()
            }
        }

        @JavascriptInterface
        fun exitApp() {
            runOnUiThread {
                isExitingApp = true
                finish()
            }
        }

        @JavascriptInterface
        fun switchToYouTubeMusic() {
            runOnUiThread {
                openYouTubeMusicInternal()
            }
        }

        @JavascriptInterface
        fun switchToLiveTv() {
            runOnUiThread {
                switchToAnimeHub()
            }
        }

        @JavascriptInterface
        fun setIframePassthrough(enabled: Boolean) {
            iframePassthroughActive = enabled
        }

        @JavascriptInterface
        fun openSwitcher() {
            runOnUiThread {
                if (!isYouTubeHostUrl(webView.url)) {
                    switchToYouTube()
                } else {
                    openYouTubeSidebar(false)
                }
            }
        }

        @JavascriptInterface
        fun updateNowPlaying(
            title: String?,
            subtitle: String?,
            artworkUrl: String?,
            isPlaying: Boolean
        ) {
            val cleanTitle = title?.trim().orEmpty()
            val cleanSub = subtitle?.trim().orEmpty()
            val cleanArt = artworkUrl?.trim().orEmpty()
            nowPlayingTitle = cleanTitle
            nowPlayingSubtitle = cleanSub
            nowPlayingArtworkUrl = cleanArt
            nowPlayingIsPlaying = isPlaying
            if (isActivityPaused && backgroundPlayEnabled && !isExitingApp &&
                ::youtubeWebView.isInitialized && isYouTubeHostUrl(youtubeWebView.url)
            ) {
                runOnUiThread {
                    val pageTitle = youtubeWebView.title
                        ?.takeIf {
                            it.isNotBlank() &&
                                !it.equals("YouTube", ignoreCase = true) &&
                                !it.equals("YouTube Music", ignoreCase = true)
                        }
                    val resolvedTitle = cleanTitle.ifBlank { pageTitle }
                    if (isPlaying) {
                        BackgroundAudioService.update(
                            context = this@MainActivity,
                            title = resolvedTitle,
                            subtitle = cleanSub.ifBlank { null },
                            artworkUrl = cleanArt.ifBlank { null },
                            audioOnly = audioOnlyEnabled,
                            isPlaying = true
                        )
                    } else {
                        BackgroundAudioService.update(
                            context = this@MainActivity,
                            title = resolvedTitle,
                            subtitle = cleanSub.ifBlank { null },
                            artworkUrl = cleanArt.ifBlank { null },
                            audioOnly = audioOnlyEnabled,
                            isPlaying = false
                        )
                    }
                }
            }
        }

        @JavascriptInterface
        fun toggleBackgroundPlay(): Boolean {
            backgroundPlayEnabled = !backgroundPlayEnabled
            prefs.edit().putBoolean(KEY_BACKGROUND_PLAY, backgroundPlayEnabled).apply()
            val next = backgroundPlayEnabled
            runOnUiThread {
                webView.allowBackgroundPlayback = next && isYouTubeHostUrl(webView.url)
                updateHwCapsAndModes()
                if (!next) {
                    BackgroundAudioService.stop(this@MainActivity)
                }
            }
            return next
        }

        @JavascriptInterface
        fun toggleAudioOnly(): Boolean {
            audioOnlyEnabled = !audioOnlyEnabled
            prefs.edit().putBoolean(KEY_AUDIO_ONLY, audioOnlyEnabled).apply()
            val next = audioOnlyEnabled
            runOnUiThread {
                updateHwCapsAndModes()
            }
            return next
        }

        @JavascriptInterface
        fun getPlaybackModesJson(): String {
            return """{"backgroundPlay":$backgroundPlayEnabled,"audioOnly":$audioOnlyEnabled}"""
        }

        @JavascriptInterface
        fun checkForUpdates() {
            runOnUiThread {
                Toast.makeText(this@MainActivity, "Checking for updates…", Toast.LENGTH_SHORT).show()
                checkAppUpdates(manual = true)
            }
        }

        @JavascriptInterface
        fun getStreamOsUrl(): String {
            return resolveStreamOsUrl()
        }

        @JavascriptInterface
        fun configureStreamOsUrl() {
            runOnUiThread {
                showStreamOsUrlDialog()
            }
        }

        @JavascriptInterface
        fun tapPlayerCenter() {
            tapPlayerAt(0.5f, 0.5f)
        }

        @JavascriptInterface
        fun tapPlayerAt(xRatio: Float, yRatio: Float) {
            runOnUiThread {
                if (!isAnimeHubUrl(webView.url)) return@runOnUiThread
                val safeX = xRatio.takeIf { it.isFinite() }?.coerceIn(0.05f, 0.95f) ?: 0.5f
                val safeY = yRatio.takeIf { it.isFinite() }?.coerceIn(0.05f, 0.95f) ?: 0.5f
                val cx = webView.width * safeX
                val cy = webView.height * safeY
                if (cx <= 0f || cy <= 0f) return@runOnUiThread
                val now = SystemClock.uptimeMillis()
                val down = MotionEvent.obtain(now, now, MotionEvent.ACTION_DOWN, cx, cy, 0)
                val up = MotionEvent.obtain(now, now + 45L, MotionEvent.ACTION_UP, cx, cy, 0)
                webView.dispatchTouchEvent(down)
                webView.dispatchTouchEvent(up)
                down.recycle()
                up.recycle()
            }
        }

        @JavascriptInterface
        fun loadCatalog(callbackId: String, forceRefresh: Boolean) {
            if (!CALLBACK_ID_RE.matches(callbackId)) return
            runOnUiThread {
                if (isDestroyed || isFinishing || !isAnimeHubUrl(webView.url)) return@runOnUiThread
                catalogExecutor.execute {
                    val json = try {
                        animeCatalogEngine.loadCatalog(catalogExecutor, forceRefresh)
                    } catch (e: Exception) {
                        Log.w(TAG, "loadCatalog failed: ${e.message}")
                        AnimeCatalogEngine.errorJson("Unable to load catalog")
                    }
                    deliverHubCallback(callbackId, json)
                }
            }
        }

        @JavascriptInterface
        fun loadShowDetails(callbackId: String, provider: String, detailUrl: String) {
            if (!CALLBACK_ID_RE.matches(callbackId)) return
            runOnUiThread {
                if (isDestroyed || isFinishing || !isAnimeHubUrl(webView.url)) return@runOnUiThread
                catalogExecutor.execute {
                    val json = try {
                        animeCatalogEngine.loadShowDetails(provider, detailUrl)
                    } catch (e: Exception) {
                        Log.w(TAG, "loadShowDetails failed: ${e.message}")
                        AnimeCatalogEngine.errorJson("Unable to load show details")
                    }
                    deliverHubCallback(callbackId, json)
                }
            }
        }

        @JavascriptInterface
        fun resolveEpisodeStream(callbackId: String, provider: String, episodeTarget: String, refererUrl: String) {
            if (!CALLBACK_ID_RE.matches(callbackId)) return
            runOnUiThread {
                if (isDestroyed || isFinishing || !isAnimeHubUrl(webView.url)) return@runOnUiThread
                catalogExecutor.execute {
                    val json = try {
                        animeCatalogEngine.resolveEpisodeStream(provider, episodeTarget, refererUrl)
                    } catch (e: Exception) {
                        Log.w(TAG, "resolveEpisodeStream failed: ${e.message}")
                        AnimeCatalogEngine.errorJson("Unable to resolve episode stream")
                    }
                    deliverHubCallback(callbackId, json)
                }
            }
        }

        @JavascriptInterface
        fun searchCatalog(callbackId: String, query: String) {
            if (!CALLBACK_ID_RE.matches(callbackId)) return
            runOnUiThread {
                if (isDestroyed || isFinishing || !isAnimeHubUrl(webView.url)) return@runOnUiThread
                catalogExecutor.execute {
                    val json = try {
                        animeCatalogEngine.searchCatalog(query, catalogExecutor)
                    } catch (e: Exception) {
                        Log.w(TAG, "searchCatalog failed: ${e.message}")
                        AnimeCatalogEngine.errorJson("Search failed")
                    }
                    deliverHubCallback(callbackId, json)
                }
            }
        }

        @JavascriptInterface
        fun resolveSportsReplayStream(rawUrl: String): String {
            return SportsStreamResolver.resolve(rawUrl)
        }

        @JavascriptInterface
        fun playNativeStream(
            url: String,
            headersJson: String,
            startPositionMs: Long,
            isLive: Boolean
        ) {
            runOnUiThread {
                startNativeStreamInternal(url, headersJson, startPositionMs, isLive)
            }
        }

        @JavascriptInterface
        fun controlNativeStream(action: String, value: Double) {
            runOnUiThread {
                controlNativeStreamInternal(action, value)
            }
        }

        @JavascriptInterface
        fun stopNativeStream() {
            runOnUiThread {
                stopNativeStreamInternal()
            }
        }

        @JavascriptInterface
        fun updateWatchNext(
            id: String,
            title: String,
            subtitle: String,
            imageUrl: String,
            deepLinkPath: String,
            kind: String,
            positionMs: Long,
            durationMs: Long
        ) {
            catalogExecutor.execute {
                TvLauncherManager.updateWatchNext(
                    applicationContext,
                    id,
                    title,
                    subtitle,
                    imageUrl,
                    deepLinkPath,
                    kind,
                    positionMs,
                    durationMs
                )
            }
        }

        @JavascriptInterface
        fun syncWatchNextMyList(itemsJson: String) {
            catalogExecutor.execute {
                TvLauncherManager.syncMyListToWatchNext(applicationContext, itemsJson)
            }
        }

        @JavascriptInterface
        fun removeWatchNextItem(internalId: String) {
            catalogExecutor.execute {
                TvLauncherManager.removeWatchNextItem(applicationContext, internalId)
            }
        }
    }

    private fun deliverHubCallback(callbackId: String, jsonPayload: String) {
        if (!CALLBACK_ID_RE.matches(callbackId)) return
        runOnUiThread {
            if (!isDestroyed && !isFinishing && isAnimeHubUrl(webView.url)) {
                webView.evaluateJavascript(
                    "window.__onAndroidHubResult && window.__onAndroidHubResult('$callbackId', $jsonPayload);",
                    null
                )
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView(targetView: TvWebView, isStreamOsView: Boolean) {
        // Use LAYER_TYPE_NONE (default Window hardware acceleration) so Chromium composites
        // video frames directly via hardware surface/overlay without an offscreen FBO copy,
        // preventing choppy playback and audio/video desync.
        targetView.setLayerType(View.LAYER_TYPE_NONE, null)
        targetView.setBackgroundColor(Color.BLACK)
        targetView.overScrollMode = View.OVER_SCROLL_NEVER
        targetView.isVerticalScrollBarEnabled = false
        targetView.isHorizontalScrollBarEnabled = false
        targetView.isFocusable = true
        targetView.isFocusableInTouchMode = true

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            targetView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        }

        val cookieManager = android.webkit.CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(targetView, true)

        val settings = targetView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.cacheMode = WebSettings.LOAD_DEFAULT
        settings.useWideViewPort = isStreamOsView
        settings.loadWithOverviewMode = isStreamOsView
        settings.javaScriptCanOpenWindowsAutomatically = false
        settings.setSupportMultipleWindows(true)

        settings.offscreenPreRaster = false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            targetView.isForceDarkAllowed = false
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
            WebSettingsCompat.setAlgorithmicDarkeningAllowed(settings, false)
        }
        @Suppress("DEPRECATION")
        if (WebViewFeature.isFeatureSupported(WebViewFeature.FORCE_DARK)) {
            WebSettingsCompat.setForceDark(settings, WebSettingsCompat.FORCE_DARK_OFF)
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.SAFE_BROWSING_ENABLE)) {
            WebSettingsCompat.setSafeBrowsingEnabled(settings, false)
        }

        settings.userAgentString = if (isStreamOsView) ANDROID_TV_USER_AGENT else COBALT_USER_AGENT

        // Mixed-content allowed for cross-origin avatars and streaming auth tokens
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
        settings.allowFileAccess = false
        settings.allowContentAccess = false

        targetView.addJavascriptInterface(AndroidHubInterface(), "AndroidHub")

        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            adBlockEngine.buildInjectionScript(hwCapsJson)?.let { script ->
                WebViewCompat.addDocumentStartJavaScript(
                    targetView,
                    script,
                    setOf(
                        "https://www.youtube.com",
                        "https://youtube.com",
                        "https://music.youtube.com",
                        "https://m.youtube.com",
                        "https://www.youtube-nocookie.com",
                        "https://youtube-nocookie.com",
                        "https://m.youtube-nocookie.com"
                    )
                )
                hasDocumentStartScript = true
            }
            adBlockEngine.buildIframeBridgeScript(hwCapsJson)?.let { bridgeScript ->
                WebViewCompat.addDocumentStartJavaScript(
                    targetView,
                    bridgeScript,
                    setOf("*")
                )
            }
        }

        // Custom WebChromeClient for clean video poster, Widevine EME DRM, fullscreen handling, and console logging
        targetView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest?) {
                if (request == null) return
                val origin = request.origin?.toString().orEmpty()
                val trustedHttps = origin.startsWith("https://", ignoreCase = true) &&
                    (isYouTubeHostUrl(origin) || isAnimeHubUrl(origin))
                val wantsProtectedMedia = request.resources?.contains(PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID) == true
                if (trustedHttps && wantsProtectedMedia) {
                    request.grant(arrayOf(PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID))
                } else {
                    request.deny()
                }
            }

            override fun getDefaultVideoPoster(): Bitmap {
                // Return 1x1 transparent bitmap so Chromium never shows its giant grey
                // default play icon placeholder while videos load or buffer.
                return emptyVideoPoster
            }

            override fun getVideoLoadingProgressView(): View {
                return View(this@MainActivity).apply {
                    setBackgroundColor(Color.BLACK)
                }
            }

            override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                if (customView != null) {
                    callback?.onCustomViewHidden()
                    return
                }
                customView = view
                customViewCallback = callback
                webView.visibility = View.GONE
                fullscreenContainer.visibility = View.VISIBLE
                fullscreenContainer.addView(
                    view,
                    ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                )
            }

            override fun onHideCustomView() {
                hideCustomView()
            }

            override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean {
                if ((applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
                    consoleMessage?.let {
                        Log.d(TAG, "[Console] ${it.message()} -- From line ${it.lineNumber()} of ${it.sourceId()}")
                    }
                }
                return true
            }

            override fun onCreateWindow(
                view: WebView?,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message?
            ): Boolean {
                val targetUrl = view?.hitTestResult?.extra.orEmpty()
                Log.d(TAG, "Blocked popup / new-tab window request (gesture=$isUserGesture): $targetUrl")
                return false
            }

            override fun onJsAlert(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean {
                result?.confirm()
                return true
            }
        }

        // Custom WebViewClient for asset serving, early adblock injection, viewport lock, and network filtering
        targetView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                val uri = request?.url
                if (uri != null && uri.host == APP_ASSETS_HOST) {
                    return assetLoader.shouldInterceptRequest(uri)
                }
                if (request != null) {
                    val blocked = adBlockEngine.shouldInterceptRequest(request)
                    if (blocked != null) return blocked
                }
                return super.shouldInterceptRequest(view, request)
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                if (url != null && !url.startsWith("data:") && url != "about:blank") {
                    mainFrameLoadHadError = false
                    if (!isAnimeHubUrl(url)) {
                        stopNativeStreamInternal()
                    }
                }
                updateScrollLock(url)
                if (!hasDocumentStartScript && url != null && (url.contains("youtube.com") || url.contains("youtube-nocookie.com"))) {
                    view?.let { adBlockEngine.inject(it, hwCapsJson) }
                }
            }

            override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
                super.doUpdateVisitedHistory(view, url, isReload)
                updateScrollLock(url)
            }

            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val targetUri = request?.url
                if (AdBlockEngine.isBlockedNavigationScheme(targetUri?.scheme)) {
                    Log.d(TAG, "Blocked non-web scheme navigation: $targetUri")
                    return true
                }
                val host = targetUri?.host?.lowercase().orEmpty()
                val path = targetUri?.path?.lowercase().orEmpty()
                if (AdBlockEngine.isBlockedAdUrl(host, path)) {
                    Log.d(TAG, "Blocked ad navigation target: $targetUri")
                    return true
                }
                if (request?.isForMainFrame == true && isAnimeHubUrl(view?.url)) {
                    val targetStr = targetUri?.toString().orEmpty()
                    val isAllowedMainNav = isAnimeHubUrl(targetStr) ||
                        host == APP_ASSETS_HOST ||
                        host == "youtube.com" || host.endsWith(".youtube.com") ||
                        host == "youtu.be" ||
                        host == "accounts.google.com" ||
                        host == "myaccount.google.com" ||
                        host == "gds.google.com" ||
                        host == "trakt.tv" || host.endsWith(".trakt.tv") ||
                        host == "github.com" ||
                        host.endsWith(".supabase.co")
                    if (!isAllowedMainNav) {
                        Log.d(TAG, "Blocked external main-frame ad redirect from StreamOS hub: $targetUri")
                        return true
                    }
                }
                // Keep all YouTube and Google Auth navigations inside the WebView
                return false
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (view === webView) {
                    updateScrollLock(url)
                }
                if (!hasDocumentStartScript && url != null && (url.contains("youtube.com") || url.contains("youtube-nocookie.com"))) {
                    view?.let { adBlockEngine.inject(it, hwCapsJson) }
                }
                if (!isStreamOsView) {
                    pushPlaybackModesToWebView()
                    if (!streamOsPrewarmScheduled && !streamOsLoadedOnce) {
                        streamOsPrewarmScheduled = true
                        mainHandler.postDelayed({ prewarmStreamOsWebView() }, 2500L)
                    }
                }
                if (view === webView && !mainFrameLoadHadError) {
                    hideOfflineOverlay()
                }
                // Persist authentication and preference cookies
                android.webkit.CookieManager.getInstance().flush()
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame == true) {
                    val failedUrl = request.url?.toString() ?: ""
                    if (failedUrl.isNotBlank() && failedUrl != "about:blank") {
                        if (view === webView) {
                            mainFrameLoadHadError = true
                            runOnUiThread { showOfflineOverlay(failedUrl) }
                        } else if (isStreamOsView) {
                            streamOsLoadedOnce = false
                        }
                    }
                }
            }

            override fun onReceivedHttpError(
                view: WebView?,
                request: WebResourceRequest?,
                errorResponse: WebResourceResponse?
            ) {
                super.onReceivedHttpError(view, request, errorResponse)
                val statusCode = errorResponse?.statusCode ?: 0
                if (request?.isForMainFrame == true && shouldShowErrorForHttpStatus(statusCode)) {
                    val failedUrl = request.url?.toString() ?: ""
                    if (failedUrl.isNotBlank() && failedUrl != "about:blank") {
                        if (view === webView) {
                            mainFrameLoadHadError = true
                            runOnUiThread { showOfflineOverlay(failedUrl) }
                        } else if (isStreamOsView) {
                            streamOsLoadedOnce = false
                        }
                    }
                }
            }

            override fun onRenderProcessGone(
                view: WebView?,
                detail: RenderProcessGoneDetail?
            ): Boolean {
                val didCrash = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    detail?.didCrash()
                } else {
                    null
                }
                val crashedStreamOs = view === streamOsWebView
                val lastUrl = view?.url ?: if (crashedStreamOs) resolveStreamOsUrl() else YOUTUBE_TV_URL
                Log.e(TAG, "WebView renderer process gone (streamOs=$crashedStreamOs, didCrash=$didCrash); recreating for $lastUrl")
                runOnUiThread { recreateWebViewAndLoad(lastUrl, crashedStreamOs) }
                return true
            }
        }
    }

    private fun recreateWebViewAndLoad(targetUrl: String, isStreamOsView: Boolean) {
        if (customView != null) {
            hideCustomView()
        }
        hideOfflineOverlay()

        val wasActive = if (isStreamOsView) webView === streamOsWebView else webView === youtubeWebView
        val oldWebView = if (isStreamOsView) streamOsWebView else youtubeWebView
        mainContainer.removeView(oldWebView)
        oldWebView.stopLoading()
        oldWebView.destroy()

        val freshWebView = TvWebView(this).apply {
            id = if (isStreamOsView) R.id.streamos_web_view else R.id.web_view
            visibility = if (wasActive) View.VISIBLE else View.GONE
            overScrollMode = View.OVER_SCROLL_NEVER
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false
            isFocusable = true
            isFocusableInTouchMode = true
        }
        val insertIndex = (mainContainer.indexOfChild(nativePlayerView) + if (isStreamOsView) 2 else 1)
            .coerceIn(0, mainContainer.childCount)
        mainContainer.addView(
            freshWebView,
            insertIndex,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
        if (isStreamOsView) {
            streamOsWebView = freshWebView
            streamOsLoadedOnce = true
        } else {
            youtubeWebView = freshWebView
        }
        if (wasActive) {
            webView = freshWebView
            keyHandler.updateWebView(freshWebView)
        }
        freshWebView.allowBackgroundPlayback = !isStreamOsView && backgroundPlayEnabled && isYouTubeHostUrl(targetUrl)
        hwCapsJson = buildHwCapsJson()
        hasDocumentStartScript = false
        lastWideViewPortApplied = null
        configureWebView(freshWebView, isStreamOsView)

        when {
            isStreamOsView || isAnimeHubUrl(targetUrl) -> freshWebView.settings.userAgentString = ANDROID_TV_USER_AGENT
            isYouTubeMusicUrl(targetUrl) -> freshWebView.settings.userAgentString = YOUTUBE_MUSIC_USER_AGENT
        }
        if (wasActive) {
            updateScrollLock(targetUrl)
            freshWebView.requestFocus()
        }
        freshWebView.loadUrl(targetUrl)
    }

    private fun acquireForegroundWifiLock() {
        try {
            if (foregroundWifiLock == null) {
                val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
                val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                } else {
                    @Suppress("DEPRECATION")
                    WifiManager.WIFI_MODE_FULL_HIGH_PERF
                }
                foregroundWifiLock = wm?.createWifiLock(mode, "YoutubeTVWeb:ForegroundStreamWifi")
                    ?.apply { setReferenceCounted(false) }
            }
            if (foregroundWifiLock?.isHeld == false) {
                foregroundWifiLock?.acquire()
            }
        } catch (e: Exception) {
            Log.w(TAG, "Foreground WifiLock acquire skipped: ${e.message}")
        }
    }

    private fun releaseForegroundWifiLock() {
        try {
            if (foregroundWifiLock?.isHeld == true) {
                foregroundWifiLock?.release()
            }
        } catch (_: Exception) {
        }
    }

    private fun updateScrollLock(url: String?) {
        val isYouTubeTv = url?.contains("youtube.com/tv") == true
        webView.allowBackgroundPlayback = backgroundPlayEnabled && isYouTubeHostUrl(url)
        webView.lockScrollToOrigin = isYouTubeTv
        val wantWideViewPort = !isYouTubeTv
        if (lastWideViewPortApplied != wantWideViewPort) {
            lastWideViewPortApplied = wantWideViewPort
            webView.settings.useWideViewPort = wantWideViewPort
            webView.settings.loadWithOverviewMode = wantWideViewPort
            webView.settings.offscreenPreRaster = false
        }
    }

    private fun setupImmersiveMode() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(false)
            val controller = window.insetsController
            if (controller != null) {
                controller.hide(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
                controller.systemBarsBehavior =
                    WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = (
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    or View.SYSTEM_UI_FLAG_FULLSCREEN
                )
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            setupImmersiveMode()
        }
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        // Intercept Android TV remote inputs first
        if (keyHandler.handleKeyEvent(event)) {
            return true
        }
        return super.dispatchKeyEvent(event)
    }

    override fun onResume() {
        super.onResume()
        isActivityPaused = false
        isExitingApp = false
        setupImmersiveMode()
        acquireForegroundWifiLock()
        requestMediaAudioFocus()
        webView.allowBackgroundPlayback = backgroundPlayEnabled && isYouTubeHostUrl(webView.url)
        webView.onResume()
        webView.resumeTimers()
        BackgroundAudioService.stop(this)

        val pendingApk = pendingUpdateApk
        if (pendingApk != null && pendingApk.isFile &&
            (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || packageManager.canRequestPackageInstalls())
        ) {
            pendingUpdateApk = null
            appUpdateManager.installApk(this, pendingApk)
        }
    }

    override fun onPause() {
        isActivityPaused = true
        keyHandler.cancelPending()
        android.webkit.CookieManager.getInstance().flush()
        if (backgroundPlayEnabled && !isFinishing && !isExitingApp &&
            webView === youtubeWebView && isYouTubeHostUrl(youtubeWebView.url)
        ) {
            youtubeWebView.allowBackgroundPlayback = true
            youtubeWebView.resumeTimers()
            releaseForegroundWifiLock()
            startBackgroundAudioServiceIfNeeded()
        } else {
            webView.allowBackgroundPlayback = false
            releaseForegroundWifiLock()
            abandonMediaAudioFocus()
            if (::youtubeWebView.isInitialized) youtubeWebView.onPause()
            if (::streamOsWebView.isInitialized) streamOsWebView.onPause()
        }
        super.onPause()
    }

    override fun onStop() {
        CookieManager.getInstance().flush()
        exoPlayer?.pause()
        mainHandler.removeCallbacks(nativeTelemetryRunnable)
        TvLauncherManager.triggerThrottledSync(applicationContext)
        super.onStop()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onDestroy() {
        mainHandler.removeCallbacksAndMessages(null)
        abandonMediaAudioFocus()
        releaseForegroundWifiLock()
        appUpdateManager.shutdown()
        BackgroundAudioService.stop(this)
        catalogExecutor.shutdownNow()
        iframePassthroughActive = false
        nativeStreamActive = false
        exoPlayer?.release()
        exoPlayer = null
        if (::nativePlayerView.isInitialized) {
            nativePlayerView.player = null
        }
        if (bgAudioReceiverRegistered) {
            try {
                unregisterReceiver(bgAudioControlReceiver)
            } catch (_: Exception) {
            }
            bgAudioReceiverRegistered = false
        }
        keyHandler.cancelPending()
        if (customView != null) {
            fullscreenContainer.removeView(customView)
            customView = null
        }
        if (::youtubeWebView.isInitialized) {
            youtubeWebView.destroy()
        }
        if (::streamOsWebView.isInitialized) {
            streamOsWebView.destroy()
        }
        super.onDestroy()
    }

    companion object {
        private const val TAG = "YoutubeTVMainActivity"
        private const val PREFS_NAME = "youtube_tv_prefs"
        private const val KEY_BACKGROUND_PLAY = "background_play"
        private const val KEY_AUDIO_ONLY = "audio_only"
        private const val KEY_STREAMOS_URL = "streamos_hub_url"
        private const val KEY_SKIPPED_UPDATE_VERSION = "skipped_update_version"
        const val YOUTUBE_TV_URL = "https://www.youtube.com/tv"
        const val YOUTUBE_MUSIC_URL = "https://music.youtube.com"
        const val APP_ASSETS_HOST = "appassets.androidplatform.net"
        const val DEFAULT_EMULATOR_STREAMOS_URL = "http://10.0.2.2:8787"
        const val DEFAULT_LAN_STREAMOS_URL = "http://192.168.1.2:8787"
        private val CALLBACK_ID_RE = Regex("^[a-zA-Z0-9_]{1,64}$")

        /**
         * Android TV Chrome User-Agent string (without CrKey/ Cast Receiver token).
         * Instructs YouTube servers to deliver the full interactive TVHTML5 living room UI
         * with modern Chrome/126 audio/codec support instead of TVHTML5_CAST ("Ready to cast").
         */
        const val COBALT_USER_AGENT =
            "Mozilla/5.0 (Linux; Android 13; SHIELD Android TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"

        const val YOUTUBE_MUSIC_USER_AGENT =
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"

        const val ANDROID_TV_USER_AGENT =
            "Mozilla/5.0 (Linux; Android 13; Android TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 StreamOSTV/1.0"

        internal fun shouldShowErrorForHttpStatus(statusCode: Int): Boolean = statusCode >= 400

        private val HOST_PORT_RE = Regex("^https?://([^/?#:]+)(?::(\\d+))?", RegexOption.IGNORE_CASE)
        private val PRIVATE_IPV4_RE = Regex(
            "^(?:192\\.168\\.\\d{1,3}\\.\\d{1,3}|10\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}|172\\.(?:1[6-9]|2\\d|3[0-1])\\.\\d{1,3}\\.\\d{1,3})$"
        )

        internal fun extractHostAndPort(url: String?): Pair<String, Int>? {
            if (url.isNullOrBlank()) return null
            val trimmed = url.trim()
            try {
                val uri = java.net.URI(trimmed)
                val h = uri.host?.lowercase()?.trimEnd('.')
                if (!h.isNullOrBlank()) {
                    return Pair(h, uri.port)
                }
            } catch (_: Exception) {
            }
            val match = HOST_PORT_RE.find(trimmed) ?: return null
            val host = match.groupValues[1].lowercase().trimEnd('.')
            val port = match.groupValues[2].toIntOrNull() ?: -1
            return if (host.isNotBlank()) Pair(host, port) else null
        }

        internal fun isYouTubeHostUrl(url: String?): Boolean {
            val host = extractHostAndPort(url)?.first ?: return false
            return host == "youtube.com" || host.endsWith(".youtube.com") || host == "youtu.be"
        }

        internal fun isYouTubeMusicUrl(url: String?): Boolean {
            val host = extractHostAndPort(url)?.first ?: return false
            return host == "music.youtube.com"
        }

        internal fun isYouTubeTvUrl(url: String?): Boolean {
            return isYouTubeHostUrl(url) && !isYouTubeMusicUrl(url)
        }

        internal fun isStreamOsHubUrl(url: String?, configuredUrl: String?): Boolean {
            val (host, port) = extractHostAndPort(url) ?: return false
            if (host == "youtube.com" || host.endsWith(".youtube.com") || host == "youtu.be") {
                return false
            }
            if (host == "accounts.google.com" ||
                host == "myaccount.google.com" ||
                host == "gds.google.com" ||
                host == "trakt.tv" || host.endsWith(".trakt.tv") ||
                host == "github.com" ||
                host.endsWith(".supabase.co")
            ) {
                return false
            }
            val configuredHost = extractHostAndPort(configuredUrl)?.first
            if (!configuredHost.isNullOrBlank()) {
                val normHost = host.removePrefix("www.")
                val normConfigured = configuredHost.removePrefix("www.")
                if (normHost == normConfigured ||
                    normHost.endsWith(".$normConfigured") ||
                    normConfigured.endsWith(".$normHost")
                ) {
                    return true
                }
            }
            if (host == "streamos.urbandevicecare.co.uk" || host.endsWith(".streamos.urbandevicecare.co.uk")) {
                return true
            }
            val isDevPort = port == 8787 || port == 5173
            if (!isDevPort) return false
            return host == "localhost" ||
                host == "127.0.0.1" ||
                host == "10.0.2.2" ||
                PRIVATE_IPV4_RE.matches(host)
        }
    }
}
