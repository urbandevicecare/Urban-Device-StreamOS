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
import android.media.AudioManager
import android.media.MediaCodecList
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
import android.webkit.JavascriptInterface
import android.webkit.JsResult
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
import androidx.core.content.ContextCompat
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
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
    private lateinit var webView: TvWebView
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
    private var lastWideViewPortApplied: Boolean? = null
    private lateinit var hwCapsJson: String
    private var lastFailedUrl: String = YOUTUBE_TV_URL
    private var mainFrameLoadHadError: Boolean = false
    @Volatile
    private var backgroundPlayEnabled: Boolean = false
    @Volatile
    private var audioOnlyEnabled: Boolean = false
    private var isExitingApp: Boolean = false
    private var bgAudioReceiverRegistered: Boolean = false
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
            when (intent.getStringExtra(BackgroundAudioService.EXTRA_CMD)) {
                BackgroundAudioService.CMD_TOGGLE_PLAY -> {
                    webView.evaluateJavascript(
                        "(function(){var v=document.querySelector('video');if(v){if(v.paused)v.play();else v.pause();}})();",
                        null
                    )
                }
                BackgroundAudioService.CMD_STOP -> {
                    webView.evaluateJavascript(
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

        mainContainer = findViewById(R.id.main_container)
        webView = findViewById(R.id.web_view)
        fullscreenContainer = findViewById(R.id.fullscreen_custom_content)

        offlineOverlay = findViewById(R.id.offline_overlay)
        offlineTitle = findViewById(R.id.offline_title)
        offlineSubtitle = findViewById(R.id.offline_subtitle)
        btnOfflineRetry = findViewById(R.id.btn_offline_retry)
        btnOfflineAnime = findViewById(R.id.btn_offline_anime)

        preventInsetOffset(mainContainer)

        backgroundPlayEnabled = prefs.getBoolean(KEY_BACKGROUND_PLAY, false)
        audioOnlyEnabled = prefs.getBoolean(KEY_AUDIO_ONLY, false)
        webView.allowBackgroundPlayback = backgroundPlayEnabled

        ContextCompat.registerReceiver(
            this,
            bgAudioControlReceiver,
            IntentFilter(BackgroundAudioService.ACTION_CONTROL_BROADCAST),
            ContextCompat.RECEIVER_NOT_EXPORTED
        )
        bgAudioReceiverRegistered = true

        hwCapsJson = detectHardwareVideoCapabilities()
        adBlockEngine = AdBlockEngine(applicationContext)
        keyHandler = KeyHandler(this, webView)

        setupKeyHandler()
        setupOfflineOverlay()
        configureWebView()

        if (family.managed) {
            webView.visibility=View.INVISIBLE
            family.startup {
                webView.visibility=View.VISIBLE
                switchToAnimeHub(forceReload=true)
            }
        } else if (savedInstanceState == null) {
            switchToAnimeHub(forceReload = true)
        } else {
            webView.restoreState(savedInstanceState)
            if (isAnimeHubUrl(webView.url)) {
                webView.settings.userAgentString = ANDROID_TV_USER_AGENT
            }
            updateScrollLock(webView.url)
        }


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
        // In Android WebView, MediaCodecList often reports VP9/AV1 hardware decoders that
        // Chromium's internal GPU driver bug list either falls back to CPU libvpx/dav1d for
        // or cannot composite smoothly at 60fps, causing ~75% dropped frames and 2s stalls.
        // Verify baseline H.264 + AAC decoder availability via MediaCodecList while capping
        // WebView MSE to hardware-safe H.264 <=1080p@30fps and clean stereo AAC-LC audio.
        val hasBaselineAac = hasMediaCodecDecoder("audio/mp4a-latm")
        val hasBaselineAvc = hasMediaCodecDecoder("video/avc")
        val (rawW, rawH) = getDisplayDimensions()
        displayMaxWidth = min(rawW, 1920)
        displayMaxHeight = min(rawH, 1080)
        val caps = buildHwCapsJson()
        Log.d(TAG, "Configured WebView caps (avc=$hasBaselineAvc, aac=$hasBaselineAac): $caps")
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

    private fun buildHwCapsJson(): String {
        return """{"hwAv1":false,"hwVp9":false,"hwHevc":false,"maxWidth":$displayMaxWidth,"maxHeight":$displayMaxHeight,"maxFps":30,"backgroundPlay":$backgroundPlayEnabled,"audioOnly":$audioOnlyEnabled}"""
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
                switchToYouTube()
            } else if (!toggle) {
                switchToAnimeHub()
            } else {
                openYouTubeSidebar(true)
            }
        }
        keyHandler.isOfflineOverlayOpen = { offlineOverlay.visibility == View.VISIBLE }
        keyHandler.isStreamOsActive = { isAnimeHubUrl(webView.url) }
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
        if (!backgroundPlayEnabled || isExitingApp || isAnimeHubUrl(webView.url)) return
        val pageTitle = webView.title
            ?.takeIf { it.isNotBlank() && !it.equals("YouTube", ignoreCase = true) }
        BackgroundAudioService.start(this, pageTitle, audioOnlyEnabled)
    }

    private fun setupOfflineOverlay() {
        btnOfflineRetry.setOnClickListener {
            hideOfflineOverlay()
            webView.settings.userAgentString = if (isAnimeHubUrl(lastFailedUrl)) {
                ANDROID_TV_USER_AGENT
            } else {
                COBALT_USER_AGENT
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
        if (family.child) return LIBRARY_URL
        val saved = prefs.getString(KEY_STREAMOS_URL, null)?.trim()
        if (!saved.isNullOrEmpty()) {
            return saved
        }
        return defaultStreamOsUrl()
    }

    private fun defaultStreamOsUrl(): String {
        val debug = applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0
        return if (debug && intent.getBooleanExtra("open_streamos", false)) {
            DEFAULT_EMULATOR_STREAMOS_URL
        } else {
            LIBRARY_URL
        }
    }

    private fun isAnimeHubUrl(url: String?): Boolean {
        return isStreamOsHubUrl(url, resolveStreamOsUrl())
    }

    private fun showStreamOsUrlDialog() {
        if (family.child) return
        val input = EditText(this).apply {
            setText(prefs.getString(KEY_STREAMOS_URL, ""))
            setTextColor(Color.WHITE)
            setHintTextColor(Color.GRAY)
            hint = "https://your-server.example"
            setSingleLine(true)
            setPadding(40, 28, 40, 28)
        }
        AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
            .setTitle("StreamOS Live TV & Entertainment URL")
            .setMessage("Use only your own trusted StreamOS HTTPS server. Reset restores Open cinema.")
            .setView(input)
            .setPositiveButton("Save & Open") { _, _ ->
                var nextUrl = input.text?.toString()?.trim().orEmpty()
                if (nextUrl.isNotEmpty() && !nextUrl.startsWith("http://") && !nextUrl.startsWith("https://")) {
                    nextUrl = "https://$nextUrl"
                }
                val uri = android.net.Uri.parse(nextUrl)
                if (uri.scheme == "https" && !uri.host.isNullOrBlank() && uri.userInfo == null) {
                    prefs.edit().putString(KEY_STREAMOS_URL, nextUrl.trimEnd('/')).apply()
                    switchToAnimeHub(forceReload = true)
                } else {
                    android.widget.Toast.makeText(this, "Enter a valid HTTPS server address", android.widget.Toast.LENGTH_LONG).show()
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
        val origin=getSharedPreferences("playback",MODE_PRIVATE).getString("companion","").orEmpty()
        appUpdateManager.checkForUpdate(currentVersion,packageName.endsWith(".standalone"),origin) { release, err ->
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

    private val family by lazy { Family(this) }
    private val libraryTitles by lazy { TvStorage.catalog(applicationContext) }
    private fun sendLibraryProgress(storageOnly:Boolean=false) {
        val prefs = getSharedPreferences("playback", MODE_PRIVATE)
        val viewer = Viewer(prefs.getInt("viewer", 0))
        val data = org.json.JSONObject()
        getSharedPreferences(viewer.progress, MODE_PRIVATE).all.forEach { (id, raw) ->
            if (raw is String) data.put(id, org.json.JSONObject(raw))
        }
        val watched = org.json.JSONObject()
        getSharedPreferences(viewer.watched, MODE_PRIVATE).all.forEach { (id, ms) ->
            if (ms is Long) watched.put(id, ms)
        }
        val last = org.json.JSONObject.quote(prefs.getString(viewer.lastPlayed, ""))
        val permitted=libraryTitles.filter { family.allowed(it) }
        val status=TvStorage.status(applicationContext).put("child",family.child)
            .put("allowed",org.json.JSONArray(permitted.map { it.getString("id") }))
            .put("blocked",family.blocked()).put("autoplay",family.autoplay)
            .put("managed",family.managed)
            .put("updates",prefs.getBoolean("autoUpdates",false))
            .put("recent",org.json.JSONObject(getSharedPreferences(viewer.recent,MODE_PRIVATE).all))
        webView.evaluateJavascript("window.updateProgress && window.updateProgress($data, $last, ${viewer.slot}, $watched, $status, $storageOnly)", null)
    }

    private fun openYoutubeStore() {
        if (family.child) return
        val store = Intent(Intent.ACTION_VIEW, android.net.Uri.parse("market://details?id=com.google.android.youtube.tv"))
            .setPackage("com.android.vending")
        runCatching { startActivity(store) }.onFailure {
            android.widget.Toast.makeText(this, "Play Store unavailable", android.widget.Toast.LENGTH_LONG).show()
        }
    }

    private fun switchToYouTube() {
        if (family.child) return
        keyHandler.cancelPending()
        val youtube = "com.google.android.youtube.tv"
        val launch = packageManager.getLeanbackLaunchIntentForPackage(youtube)
            ?: packageManager.getLaunchIntentForPackage(youtube)
        if (launch != null && runCatching { startActivity(launch) }.isSuccess) return
        AlertDialog.Builder(this)
            .setTitle("YouTube for Android TV")
            .setMessage("Install or update the official YouTube app on a supported TV.")
            .setPositiveButton("Play Store") { _, _ ->
                openYoutubeStore()
            }
            .setNegativeButton("Back", null)
            .show()
    }

    private fun switchToAnimeHub(forceReload: Boolean = false) {
        keyHandler.cancelPending()
        hideOfflineOverlay()
        val targetUrl = resolveStreamOsUrl()
        val currentUrl = webView.url ?: ""
        if (forceReload || !isAnimeHubUrl(currentUrl)) {
            webView.settings.userAgentString = ANDROID_TV_USER_AGENT
            updateScrollLock(targetUrl)
            webView.loadUrl(targetUrl)
        }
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

    private var launchingPlayer = false

    inner class AndroidHubInterface {
        @JavascriptInterface
        fun libraryAction(action:String,id:String) {
            runOnUiThread {
                if (webView.url != LIBRARY_URL || launchingPlayer || isFinishing) return@runOnUiThread
                val item=libraryTitles.firstOrNull { it.getString("id")==id }
                val playback=getSharedPreferences("playback",MODE_PRIVATE)
                val viewer=Viewer(family.slot)
                when(action) {
                    "family" -> {
                        val labels=runCatching { org.json.JSONArray(id) }.getOrNull() ?: return@runOnUiThread
                        if (labels.length() !in 1..5) return@runOnUiThread
                        family.manage(List(labels.length()){ labels.optString(it).take(24) },libraryTitles) {
                            sendLibraryProgress()
                        }
                    }
                    "settings" -> if(!family.child) family.parent {
                        if(webView.url==LIBRARY_URL) webView.evaluateJavascript("tvSettings()",null)
                    }
                    "limits" -> if(family.child) {
                        val reason=org.json.JSONObject.quote(family.blocked())
                        webView.evaluateJavascript("window.checkKidsTime($reason)",null)
                    }
                    "forget","clear" -> {
                        if (family.child) return@runOnUiThread
                        for (key in listOf(viewer.progress,viewer.watched,viewer.recent)) {
                            val edit=getSharedPreferences(key,MODE_PRIVATE).edit()
                            if(action=="clear") edit.clear() else edit.remove(id)
                            edit.apply()
                        }
                        if(action=="clear" || playback.getString(viewer.lastPlayed,null)==id)
                            playback.edit().remove(viewer.lastPlayed).apply()
                        sendLibraryProgress()
                    }
                    "companion" -> if(!family.child) {
                        val input=android.widget.EditText(this@MainActivity).apply {
                            hint="https://your-server.example"
                            setSingleLine()
                            setText(playback.getString("companion",""))
                        }
                        AlertDialog.Builder(this@MainActivity).setTitle("Companion server").setView(input)
                            .setMessage("Optional. Use your trusted HTTPS origin for phone control, guide and releases. Clear to disconnect.")
                            .setPositiveButton("Save") { _,_ ->
                                val value=input.text.toString().trim().trimEnd('/')
                                val uri=runCatching { java.net.URI(value) }.getOrNull()
                                if(value.isEmpty() || (uri?.scheme=="https" && uri.host!=null && uri.userInfo==null &&
                                    uri.path.isNullOrEmpty() && uri.query==null && uri.fragment==null)) {
                                    playback.edit().putString("companion",value).remove("checked").apply()
                                    webView.evaluateJavascript("window.receiveGuide && window.receiveGuide([])",null)
                                } else Toast.makeText(this@MainActivity,"Enter a valid HTTPS origin",Toast.LENGTH_SHORT).show()
                            }.setNegativeButton("Cancel",null).show()
                    }
                    "guide" -> if(!family.child) {
                        val origin=playback.getString("companion","").orEmpty()
                        if (origin.isNotEmpty()) TvStorage.guide(origin) { data ->
                            runOnUiThread {
                                if (!isDestroyed && webView.url==LIBRARY_URL && !family.child)
                                    webView.evaluateJavascript("window.receiveGuide && window.receiveGuide($data)",null)
                            }
                        }
                    }
                    "diagnostics" -> if (!family.child) {
                        val enabled=playback.getBoolean("diagnostics",false)
                        val message=if(enabled) "Local only · Last crash · "+playback.getString("lastFault","None")+
                            "\nFirst frame · "+playback.getLong("lastFrame",0)+" ms · Stalls · "+playback.getInt("lastStalls",0)
                            else "Optional. Save the last exception type, time to first frame and stall count on this TV. No uploads."
                        AlertDialog.Builder(this@MainActivity).setTitle("Local diagnostics").setMessage(message)
                            .setPositiveButton(if(enabled) "Disable & erase" else "Enable"){ _,_ ->
                                playback.edit().putBoolean("diagnostics",!enabled).remove("lastFault")
                                    .remove("lastFrame").remove("lastStalls").apply()
                            }.setNegativeButton("Close",null).show()
                    }
                    "warm" -> if (!launchingPlayer) TvStorage.warm(applicationContext,item?.takeIf { family.allowed(it) && family.blocked().isEmpty() })
                    "updates" -> if(!family.child) {
                        playback.edit().putBoolean("autoUpdates",!playback.getBoolean("autoUpdates",false)).apply()
                        sendLibraryProgress()
                    }
                    "download","speed","remove" -> {
                        if (item==null || family.child) return@runOnUiThread
                        TvStorage.transfer(applicationContext,item,action) { result ->
                            runOnUiThread {
                                if (!isDestroyed && webView.url==LIBRARY_URL) {
                                    Toast.makeText(this@MainActivity,result,Toast.LENGTH_LONG).show()
                                    sendLibraryProgress(true)
                                }
                            }
                        }
                        sendLibraryProgress(true)
                    }
                }
            }
        }

        @JavascriptInterface
        fun chooseViewer(slot: Int) {
            runOnUiThread {
                if (webView.url != LIBRARY_URL || launchingPlayer || slot !in 0..4) return@runOnUiThread
                val switch = {
                    getSharedPreferences("playback", MODE_PRIVATE).edit().putInt("viewer", slot).apply()
                    sendLibraryProgress()
                }
                if (slot!=family.slot) family.enter(slot,done=switch) else switch()
            }
        }

        @JavascriptInterface
        fun playLibraryItem(id: String, restart: Boolean, rewind:Boolean) {
            runOnUiThread {
                if (webView.url != LIBRARY_URL || launchingPlayer || isFinishing) return@runOnUiThread
                if (libraryTitles.none { it.getString("id")==id && family.allowed(it) }) return@runOnUiThread
                val blocked=family.blocked()
                if(blocked.isNotEmpty()) {
                    Toast.makeText(this@MainActivity,blocked,Toast.LENGTH_LONG).show()
                    sendLibraryProgress()
                    return@runOnUiThread
                }
                TvStorage.warm(applicationContext,null)
                launchingPlayer = true
                startActivity(Intent(this@MainActivity, PlaybackActivity::class.java)
                    .putExtra("id", id).putExtra("restart", restart).putExtra("rewind",rewind))
            }
        }

        @JavascriptInterface
        fun libraryBack() {
            runOnUiThread {
                if (webView.url == LIBRARY_URL) finish()
            }
        }

        @JavascriptInterface
        fun searchYoutube(query: String) {
            runOnUiThread {
                if (webView.url != LIBRARY_URL) return@runOnUiThread
                if (family.child) return@runOnUiThread
                if (query.isBlank()) {
                    switchToYouTube()
                    return@runOnUiThread
                }
                val url = android.net.Uri.parse("https://www.youtube.com/results").buildUpon()
                    .appendQueryParameter("search_query", query.take(32)).build()
                val search = Intent(Intent.ACTION_VIEW, url).setPackage("com.google.android.youtube.tv")
                runCatching { startActivity(search) }.onFailure { switchToYouTube() }
            }
        }

        @JavascriptInterface
        fun youtubeStore() {
            runOnUiThread {
                if (webView.url == LIBRARY_URL) openYoutubeStore()
            }
        }

        @JavascriptInterface
        fun switchToYouTubeTV() {
            runOnUiThread {
                switchToYouTube()
            }
        }

        @JavascriptInterface
        fun switchToLiveTv() {
            runOnUiThread {
                switchToAnimeHub()
            }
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
        fun toggleBackgroundPlay(): Boolean {
            backgroundPlayEnabled = !backgroundPlayEnabled
            prefs.edit().putBoolean(KEY_BACKGROUND_PLAY, backgroundPlayEnabled).apply()
            val next = backgroundPlayEnabled
            runOnUiThread {
                webView.allowBackgroundPlayback = next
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
            runOnUiThread {
                if (!isAnimeHubUrl(webView.url)) return@runOnUiThread
                val cx = webView.width / 2f
                val cy = webView.height / 2f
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
    private fun configureWebView() {
        // Use LAYER_TYPE_NONE (default Window hardware acceleration) so Chromium composites
        // video frames directly via hardware surface/overlay without an offscreen FBO copy,
        // preventing choppy playback and audio/video desync.
        webView.setLayerType(View.LAYER_TYPE_NONE, null)
        webView.setBackgroundColor(Color.BLACK)
        webView.overScrollMode = View.OVER_SCROLL_NEVER
        webView.isVerticalScrollBarEnabled = false
        webView.isHorizontalScrollBarEnabled = false
        webView.isFocusable = true
        webView.isFocusableInTouchMode = true
        webView.requestFocus()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        }

        val cookieManager = android.webkit.CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(webView, true)

        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.cacheMode = WebSettings.LOAD_DEFAULT
        settings.useWideViewPort = false
        settings.loadWithOverviewMode = false
        settings.javaScriptCanOpenWindowsAutomatically = false
        settings.setSupportMultipleWindows(true)

        settings.offscreenPreRaster = false
        if (WebViewFeature.isFeatureSupported(WebViewFeature.SAFE_BROWSING_ENABLE)) {
            WebSettingsCompat.setSafeBrowsingEnabled(settings, false)
        }

        // User-Agent Spoofing: Cobalt Living Room / PS4 Leanback
        settings.userAgentString = COBALT_USER_AGENT

        // Mixed-content allowed for cross-origin avatars and streaming auth tokens
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
        settings.allowFileAccess = false
        settings.allowContentAccess = false

        webView.addJavascriptInterface(AndroidHubInterface(), "AndroidHub")

        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            adBlockEngine.buildInjectionScript(hwCapsJson)?.let { script ->
                WebViewCompat.addDocumentStartJavaScript(
                    webView,
                    script,
                    setOf(
                        "https://www.youtube.com",
                        "https://youtube.com",
                        "https://m.youtube.com",
                        "https://www.youtube-nocookie.com",
                        "https://youtube-nocookie.com",
                        "https://m.youtube-nocookie.com"
                    )
                )
                hasDocumentStartScript = true
            }
            adBlockEngine.getIframeBridgeScript()?.let { bridgeScript ->
                WebViewCompat.addDocumentStartJavaScript(
                    webView,
                    bridgeScript,
                    setOf("*")
                )
            }
        }

        // Custom WebChromeClient for clean video poster, fullscreen handling, and console logging
        webView.webChromeClient = object : WebChromeClient() {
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
        webView.webViewClient = object : WebViewClient() {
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
                if (url == LIBRARY_URL) {
                    sendLibraryProgress()
                    val playback=getSharedPreferences("playback",MODE_PRIVATE)
                    if (!family.child && playback.getBoolean("autoUpdates",false) &&
                        System.currentTimeMillis()-playback.getLong("checked",0)>86400000L) {
                        playback.edit().putLong("checked",System.currentTimeMillis()).apply()
                        checkAppUpdates(false)
                    }
                }
                updateScrollLock(url)
                if (!hasDocumentStartScript && url != null && (url.contains("youtube.com") || url.contains("youtube-nocookie.com"))) {
                    view?.let { adBlockEngine.inject(it, hwCapsJson) }
                }
                pushPlaybackModesToWebView()
                if (!mainFrameLoadHadError) {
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
                        mainFrameLoadHadError = true
                        runOnUiThread { showOfflineOverlay(failedUrl) }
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
                        mainFrameLoadHadError = true
                        runOnUiThread { showOfflineOverlay(failedUrl) }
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
                val lastUrl = view?.url ?: YOUTUBE_TV_URL
                Log.e(TAG, "WebView renderer process gone (didCrash=$didCrash); recreating WebView for $lastUrl")
                runOnUiThread { recreateWebViewAndLoad(lastUrl) }
                return true
            }
        }
    }

    private fun recreateWebViewAndLoad(targetUrl: String) {
        if (customView != null) {
            hideCustomView()
        }
        hideOfflineOverlay()

        val oldWebView = webView
        mainContainer.removeView(oldWebView)
        oldWebView.stopLoading()
        oldWebView.destroy()

        val freshWebView = TvWebView(this).apply {
            id = R.id.web_view
            overScrollMode = View.OVER_SCROLL_NEVER
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false
            isFocusable = true
            isFocusableInTouchMode = true
        }
        mainContainer.addView(
            freshWebView,
            0,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
        webView = freshWebView
        webView.allowBackgroundPlayback = backgroundPlayEnabled
        hwCapsJson = buildHwCapsJson()
        hasDocumentStartScript = false
        lastWideViewPortApplied = null
        keyHandler.updateWebView(freshWebView)
        configureWebView()

        if (isAnimeHubUrl(targetUrl)) {
            webView.settings.userAgentString = ANDROID_TV_USER_AGENT
        }
        updateScrollLock(targetUrl)
        webView.loadUrl(targetUrl)
    }

    private fun updateScrollLock(url: String?) {
        val isYouTubeTv = url?.contains("youtube.com/tv") == true
        webView.lockScrollToOrigin = isYouTubeTv
        val wantWideViewPort = !isYouTubeTv
        if (lastWideViewPortApplied != wantWideViewPort) {
            lastWideViewPortApplied = wantWideViewPort
            webView.settings.useWideViewPort = wantWideViewPort
            webView.settings.loadWithOverviewMode = wantWideViewPort
            webView.settings.offscreenPreRaster = wantWideViewPort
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

    override fun onStop() {
        super.onStop()
        // Returning from another app requires a new profile selection.
        if (family.managed && !launchingPlayer && !isChangingConfigurations) finish()
    }

    override fun onResume() {
        super.onResume()
        isExitingApp = false
        setupImmersiveMode()
        webView.allowBackgroundPlayback = backgroundPlayEnabled
        webView.onResume()
        launchingPlayer = false
        if (webView.url == LIBRARY_URL) {
            sendLibraryProgress()
            val prefs=getSharedPreferences("playback",MODE_PRIVATE)
            if (prefs.getBoolean("returnAfterNight",false)) {
                prefs.edit().remove("returnAfterNight").apply()
                webView.evaluateJavascript("if (typeof browse === 'function') { cancelSpotlight(); browse('Home',active?.id); stopPreview() }",null)
            }
        }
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
        TvStorage.warm(applicationContext,null)
        keyHandler.cancelPending()
        android.webkit.CookieManager.getInstance().flush()
        if (backgroundPlayEnabled && !isFinishing && !isExitingApp && !isAnimeHubUrl(webView.url)) {
            webView.allowBackgroundPlayback = true
            webView.resumeTimers()
            startBackgroundAudioServiceIfNeeded()
        } else {
            webView.onPause()
        }
        super.onPause()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onDestroy() {
        mainHandler.removeCallbacksAndMessages(null)
        appUpdateManager.shutdown()
        BackgroundAudioService.stop(this)
        catalogExecutor.shutdownNow()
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
        webView.destroy()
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
        const val APP_ASSETS_HOST = "appassets.androidplatform.net"
        const val DEFAULT_EMULATOR_STREAMOS_URL = "http://10.0.2.2:8787"
        const val LIBRARY_URL = "https://appassets.androidplatform.net/assets/library/index.html"
        private val CALLBACK_ID_RE = Regex("^[a-zA-Z0-9_]{1,64}$")

        /**
         * Cobalt Living Room User-Agent string.
         * Instructs YouTube servers to deliver the official Leanback TV living room application.
         */
        const val COBALT_USER_AGENT =
            "Mozilla/5.0 (Linux; Android 12) Cobalt/22.2.3-gold (PS4)"

        const val ANDROID_TV_USER_AGENT =
            "Mozilla/5.0 (Linux; Android 13; Android TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 StreamOSTV/1.0"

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
