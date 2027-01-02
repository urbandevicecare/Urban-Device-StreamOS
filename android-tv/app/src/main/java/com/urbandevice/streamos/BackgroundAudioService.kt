package com.urbandevice.streamos

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.content.ContextCompat
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * Keeps StreamOS audio playback alive via a foreground mediaPlayback service with MediaSession,
 * live artwork/title/channel MediaStyle notification controls, and CPU/Wi-Fi locks.
 */
class BackgroundAudioService : Service() {

    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var isForegroundStarted = false
    private var mediaSession: MediaSession? = null

    private var currentTitle: String = ""
    private var currentSubtitle: String = ""
    private var currentArtworkUrl: String = ""
    private var currentArtworkBitmap: Bitmap? = null
    private var currentAudioOnly: Boolean = false
    private var currentIsPlaying: Boolean = true

    private val artworkExecutor = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                sendControlBroadcast(CMD_STOP)
                stopForegroundCompat()
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_TOGGLE_PLAY -> {
                val cmd = if (currentIsPlaying) CMD_PAUSE else CMD_PLAY
                currentIsPlaying = !currentIsPlaying
                sendControlBroadcast(cmd)
                if (isForegroundStarted) {
                    refreshSessionAndNotification()
                }
                return START_STICKY
            }
            ACTION_UPDATE -> {
                if (!isForegroundStarted) {
                    return START_NOT_STICKY
                }
                applyIntentMetadata(intent)
                refreshSessionAndNotification()
                return START_STICKY
            }
            else -> {
                applyIntentMetadata(intent)
                ensureChannel()
                ensureMediaSession()
                updateMediaSessionState()
                val notification = buildNotification()
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    startForeground(
                        NOTIFICATION_ID,
                        notification,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                    )
                } else {
                    startForeground(NOTIFICATION_ID, notification)
                }
                isForegroundStarted = true
                acquireLocks()
                return START_STICKY
            }
        }
    }

    override fun onDestroy() {
        mainHandler.removeCallbacksAndMessages(null)
        artworkExecutor.shutdownNow()
        releaseMediaSession()
        currentArtworkBitmap = null
        releaseLocks()
        isForegroundStarted = false
        super.onDestroy()
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        stopForegroundCompat()
        stopSelf()
        super.onTaskRemoved(rootIntent)
    }

    private fun applyIntentMetadata(intent: Intent?) {
        val nextTitle = intent?.getStringExtra(EXTRA_TITLE)?.trim().orEmpty()
        currentTitle = nextTitle.ifBlank { currentTitle.ifBlank { getString(R.string.bg_audio_title) } }
        if (intent?.hasExtra(EXTRA_SUBTITLE) == true) {
            currentSubtitle = intent.getStringExtra(EXTRA_SUBTITLE)?.trim().orEmpty()
        }
        if (intent?.hasExtra(EXTRA_AUDIO_ONLY) == true) {
            currentAudioOnly = intent.getBooleanExtra(EXTRA_AUDIO_ONLY, false)
        }
        if (intent?.hasExtra(EXTRA_IS_PLAYING) == true) {
            currentIsPlaying = intent.getBooleanExtra(EXTRA_IS_PLAYING, true)
        }
        val nextArtUrl = intent?.getStringExtra(EXTRA_ARTWORK_URL)?.trim().orEmpty()
        if (nextArtUrl != currentArtworkUrl) {
            currentArtworkUrl = nextArtUrl
            currentArtworkBitmap = null
            if (nextArtUrl.startsWith("http://") || nextArtUrl.startsWith("https://")) {
                loadArtworkAsync(nextArtUrl)
            }
        }
    }

    private fun loadArtworkAsync(artUrl: String) {
        try {
            artworkExecutor.execute {
                val bmp = fetchArtworkBitmap(artUrl) ?: return@execute
                mainHandler.post {
                    if (!isForegroundStarted || currentArtworkUrl != artUrl) return@post
                    currentArtworkBitmap = bmp
                    refreshSessionAndNotification()
                }
            }
        } catch (_: Exception) {
        }
    }

    private fun fetchArtworkBitmap(artUrl: String): Bitmap? {
        return try {
            val conn = (URL(artUrl).openConnection() as? HttpURLConnection) ?: return null
            conn.requestMethod = "GET"
            conn.connectTimeout = 4000
            conn.readTimeout = 4000
            conn.instanceFollowRedirects = true
            conn.setRequestProperty("Accept", "image/jpeg,image/png,*/*")
            conn.setRequestProperty("User-Agent", MainActivity.ANDROID_TV_USER_AGENT)
            try {
                if (conn.responseCode !in 200..299) return null
                val out = ByteArrayOutputStream()
                val buf = ByteArray(8192)
                var total = 0
                conn.inputStream.use { input ->
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        total += n
                        if (total > 2 * 1024 * 1024) return null
                        out.write(buf, 0, n)
                    }
                }
                val raw = out.toByteArray()
                if (raw.isEmpty()) return null
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(raw, 0, raw.size, bounds)
                if (bounds.outWidth <= 1 || bounds.outHeight <= 1) return null
                var sample = 1
                while (bounds.outWidth / sample > 256 || bounds.outHeight / sample > 256) {
                    sample *= 2
                }
                val decodeOpts = BitmapFactory.Options().apply {
                    inSampleSize = sample
                    inPreferredConfig = Bitmap.Config.ARGB_8888
                }
                BitmapFactory.decodeByteArray(raw, 0, raw.size, decodeOpts)
            } finally {
                conn.disconnect()
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun ensureMediaSession() {
        if (mediaSession != null) return
        mediaSession = MediaSession(this, "StreamOSBgAudio").apply {
            setCallback(object : MediaSession.Callback() {
                override fun onPlay() {
                    currentIsPlaying = true
                    sendControlBroadcast(CMD_PLAY)
                    refreshSessionAndNotification()
                }

                override fun onPause() {
                    currentIsPlaying = false
                    sendControlBroadcast(CMD_PAUSE)
                    refreshSessionAndNotification()
                }

                override fun onStop() {
                    currentIsPlaying = false
                    sendControlBroadcast(CMD_STOP)
                    stopForegroundCompat()
                    stopSelf()
                }
            })
            isActive = true
        }
    }

    private fun releaseMediaSession() {
        try {
            mediaSession?.isActive = false
            mediaSession?.release()
        } catch (_: Exception) {
        }
        mediaSession = null
    }

    private fun updateMediaSessionState() {
        val session = mediaSession ?: return
        val subtitleText = resolveNotificationSubtitle()
        val metaBuilder = MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, currentTitle.ifBlank { getString(R.string.bg_audio_title) })
            .putString(MediaMetadata.METADATA_KEY_ARTIST, subtitleText)
        currentArtworkBitmap?.let { bmp ->
            metaBuilder.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, bmp)
        }
        session.setMetadata(metaBuilder.build())

        val actions = PlaybackState.ACTION_PLAY or
            PlaybackState.ACTION_PAUSE or
            PlaybackState.ACTION_PLAY_PAUSE or
            PlaybackState.ACTION_STOP
        val state = if (currentIsPlaying) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED
        session.setPlaybackState(
            PlaybackState.Builder()
                .setActions(actions)
                .setState(state, PlaybackState.PLAYBACK_POSITION_UNKNOWN, if (currentIsPlaying) 1f else 0f)
                .build()
        )
    }

    private fun refreshSessionAndNotification() {
        ensureMediaSession()
        updateMediaSessionState()
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        nm.notify(NOTIFICATION_ID, buildNotification())
    }

    private fun resolveNotificationSubtitle(): String {
        if (!currentIsPlaying) {
            return getString(R.string.bg_audio_sub_paused)
        }
        if (currentSubtitle.isNotBlank()) {
            return currentSubtitle
        }
        return if (currentAudioOnly) {
            getString(R.string.bg_audio_sub_audio_only)
        } else {
            getString(R.string.bg_audio_sub_normal)
        }
    }

    private fun sendControlBroadcast(command: String) {
        val controlIntent = Intent(ACTION_CONTROL_BROADCAST).apply {
            setPackage(packageName)
            putExtra(EXTRA_CMD, command)
        }
        sendBroadcast(controlIntent)
    }

    private fun stopForegroundCompat() {
        if (!isForegroundStarted) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
            @Suppress("DEPRECATION")
            stopForeground(true)
        }
        isForegroundStarted = false
    }

    private fun acquireLocks() {
        if (wakeLock == null) {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
            wakeLock = pm?.newWakeLock(
                PowerManager.PARTIAL_WAKE_LOCK,
                "StreamOS:BackgroundAudioWake"
            )?.apply { setReferenceCounted(false) }
        }
        if (wakeLock?.isHeld == false) {
            wakeLock?.acquire(4 * 60 * 60 * 1000L) // 4h safety cap
        }

        if (wifiLock == null) {
            val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                WifiManager.WIFI_MODE_FULL_LOW_LATENCY
            } else {
                @Suppress("DEPRECATION")
                WifiManager.WIFI_MODE_FULL_HIGH_PERF
            }
            wifiLock = wm?.createWifiLock(mode, "StreamOS:BackgroundAudioWifi")
                ?.apply { setReferenceCounted(false) }
        }
        if (wifiLock?.isHeld == false) {
            wifiLock?.acquire()
        }
    }

    private fun releaseLocks() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Exception) {
        }
        wakeLock = null

        try {
            if (wifiLock?.isHeld == true) wifiLock?.release()
        } catch (_: Exception) {
        }
        wifiLock = null
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(NotificationManager::class.java) ?: return
            if (nm.getNotificationChannel(CHANNEL_ID) == null) {
                val channel = NotificationChannel(
                    CHANNEL_ID,
                    getString(R.string.bg_audio_channel_name),
                    NotificationManager.IMPORTANCE_LOW
                ).apply {
                    description = getString(R.string.bg_audio_channel_desc)
                    setShowBadge(false)
                }
                nm.createNotificationChannel(channel)
            }
        }
    }

    private fun buildNotification(): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val openPending = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val toggleIntent = Intent(this, BackgroundAudioService::class.java).apply {
            action = ACTION_TOGGLE_PLAY
        }
        val togglePending = PendingIntent.getService(
            this,
            1,
            toggleIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val stopIntent = Intent(this, BackgroundAudioService::class.java).apply {
            action = ACTION_STOP
        }
        val stopPending = PendingIntent.getService(
            this,
            2,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val toggleLabel = getString(
            if (currentIsPlaying) R.string.bg_audio_action_pause else R.string.bg_audio_action_play
        )
        val toggleAction = Notification.Action.Builder(
            0,
            toggleLabel,
            togglePending
        ).build()
        val stopAction = Notification.Action.Builder(
            0,
            getString(R.string.bg_audio_action_stop),
            stopPending
        ).build()

        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }

        val mediaStyle = Notification.MediaStyle()
            .setShowActionsInCompactView(0, 1)
        mediaSession?.sessionToken?.let { token ->
            mediaStyle.setMediaSession(token)
        }

        builder
            .setSmallIcon(R.drawable.ic_music_note)
            .setContentTitle(currentTitle.ifBlank { getString(R.string.bg_audio_title) })
            .setContentText(resolveNotificationSubtitle())
            .setContentIntent(openPending)
            .setOngoing(currentIsPlaying)
            .setOnlyAlertOnce(true)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .addAction(toggleAction)
            .addAction(stopAction)
            .setStyle(mediaStyle)

        currentArtworkBitmap?.let { bmp ->
            builder.setLargeIcon(bmp)
        }

        return builder.build()
    }

    companion object {
        private const val CHANNEL_ID = "streamos_bg_audio"
        private const val NOTIFICATION_ID = 2042

        const val ACTION_START = "com.urbandevice.streamos.action.BG_AUDIO_START"
        const val ACTION_UPDATE = "com.urbandevice.streamos.action.BG_AUDIO_UPDATE"
        const val ACTION_STOP = "com.urbandevice.streamos.action.BG_AUDIO_STOP"
        const val ACTION_TOGGLE_PLAY = "com.urbandevice.streamos.action.BG_AUDIO_TOGGLE"
        const val ACTION_CONTROL_BROADCAST = "com.urbandevice.streamos.BG_AUDIO_CONTROL"
        const val EXTRA_TITLE = "extra_title"
        const val EXTRA_SUBTITLE = "extra_subtitle"
        const val EXTRA_ARTWORK_URL = "extra_artwork_url"
        const val EXTRA_AUDIO_ONLY = "extra_audio_only"
        const val EXTRA_IS_PLAYING = "extra_is_playing"
        const val EXTRA_CMD = "extra_cmd"
        const val CMD_PLAY = "play"
        const val CMD_PAUSE = "pause"
        const val CMD_TOGGLE_PLAY = "toggle"
        const val CMD_STOP = "stop"

        fun start(
            context: Context,
            title: String? = null,
            subtitle: String? = null,
            artworkUrl: String? = null,
            audioOnly: Boolean = false,
            isPlaying: Boolean = true
        ) {
            val intent = Intent(context, BackgroundAudioService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_SUBTITLE, subtitle)
                putExtra(EXTRA_ARTWORK_URL, artworkUrl)
                putExtra(EXTRA_AUDIO_ONLY, audioOnly)
                putExtra(EXTRA_IS_PLAYING, isPlaying)
            }
            ContextCompat.startForegroundService(context, intent)
        }

        fun update(
            context: Context,
            title: String? = null,
            subtitle: String? = null,
            artworkUrl: String? = null,
            audioOnly: Boolean = false,
            isPlaying: Boolean = true
        ) {
            val intent = Intent(context, BackgroundAudioService::class.java).apply {
                action = ACTION_UPDATE
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_SUBTITLE, subtitle)
                putExtra(EXTRA_ARTWORK_URL, artworkUrl)
                putExtra(EXTRA_AUDIO_ONLY, audioOnly)
                putExtra(EXTRA_IS_PLAYING, isPlaying)
            }
            try {
                context.startService(intent)
            } catch (_: Exception) {
            }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, BackgroundAudioService::class.java))
        }
    }
}
