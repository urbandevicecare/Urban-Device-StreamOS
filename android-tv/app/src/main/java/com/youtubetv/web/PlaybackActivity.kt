package com.youtubetv.web

import android.app.Activity
import android.app.AlertDialog
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.widget.FrameLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.media3.common.*
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.exoplayer.upstream.DefaultBandwidthMeter
import java.io.File
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.SeekParameters
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.PlayerView
import org.json.JSONArray
import org.json.JSONObject

@androidx.media3.common.util.UnstableApi
class PlaybackActivity : Activity() {
    private companion object {
        private var cache: SimpleCache? = null
    }

    private var ceiling = 1080
    private var previousDrops = 0
    private var automatic = true
    private var lastCheck = 0L
    private lateinit var video: PlayerView
    private lateinit var poster: android.widget.ImageView
    private lateinit var bar: ProgressBar
    private lateinit var hud: TextView
    private lateinit var info: TextView
    private lateinit var shade: View
    private lateinit var titles: List<JSONObject>
    private var playNext = true
    private var autoQuality = true
    private var switchAt = 0L
    private var slowStalls = 0
    private var savingData = false
    private val variants get() = item.getString("stream").endsWith(".480p.vp9.webm")
    private val adaptive get() = live || item.getString("stream").substringBefore('?').endsWith(".m3u8")

    private fun episode(title: JSONObject) = PlaybackPolicy.Episode(
        title.getString("id"), title.optString("seriesId"), title.optInt("season"), title.optInt("episode")
    )

    private fun nextTitle(): JSONObject? {
        if (live || !item.has("seriesId")) return null
        val next = PlaybackPolicy.next(episode(item), titles.filterNot { it.getBoolean("live") }.map(::episode))
        return next?.let { result -> titles.firstOrNull { it.getString("id") == result.id } }
    }

    private fun media(title: JSONObject): MediaItem = MediaItem.Builder()
        .setMediaId(title.getString("id"))
        .setUri(PlaybackPolicy.resolution(title.getString("stream"), quality)).build()

    private fun updateQueue(p: ExoPlayer) {
        val next = nextTitle()
        if (playNext && next != null && !p.hasNextMediaItem()) p.addMediaItem(media(next))
        if (!playNext && p.hasNextMediaItem()) p.removeMediaItems(p.currentMediaItemIndex + 1, p.mediaItemCount)
    }

    private fun advance(p: ExoPlayer) {
        val next = nextTitle() ?: return
        save(p)
        if (!p.hasNextMediaItem()) p.addMediaItem(media(next))
        p.seekToNextMediaItem()
        p.play()
    }

    private lateinit var item: JSONObject
    private val viewer by lazy { Viewer(settings.getInt("viewer", 0)) }
    private val history by lazy { getSharedPreferences(viewer.progress, MODE_PRIVATE) }
    private val watched by lazy { getSharedPreferences(viewer.watched, MODE_PRIVATE) }
    private val clock = WatchClock()

    private fun recordTime(playing: Boolean) {
        val elapsed = clock.sample(now(), playing)
        if (elapsed > 0) watched.edit().putLong(id, watched.getLong(id, 0) + elapsed).apply()
    }

    private val settings by lazy { getSharedPreferences("playback", MODE_PRIVATE) }
    private val handler = Handler(Looper.getMainLooper())
    private var player: ExoPlayer? = null
    private var position = 0L
    private var quality = 480
    private var pending: Long? = null
    private var overlayUntil = 0L
    private var started = 0L
    private var firstFrame = 0L
    private var initialFrame = 0L
    private var stalls = 0
    private var bufferingSince = 0L
    private var stallMs = 0L
    private var lastSave = 0L
    private var details = false
    private var recovering = false
    private var autoPlay = true
    private var seeking = false
    private var dialog: AlertDialog? = null
    private val live get() = item.getBoolean("live")
    private val id get() = item.getString("id")
    private fun now() = SystemClock.elapsedRealtime()
    private fun dp(n: Int) = (n * resources.displayMetrics.density).toInt()

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val catalog = JSONArray(assets.open("library/catalog.json").bufferedReader().use { it.readText() })
        titles = (0 until catalog.length()).map { catalog.getJSONObject(it) }
        val selected = state?.getString("episode") ?: intent.getStringExtra("id")
        item = titles.firstOrNull { it.getString("id") == selected } ?: return finish()
        settings.edit().putString(viewer.lastPlayed, id).apply()
        playNext = settings.getBoolean("playNext", true)
        autoQuality = settings.getBoolean("adaptiveFiles", !settings.contains("quality"))
        quality = if (autoQuality) 480 else settings.getInt("quality", 480)
        if (!live && !intent.getBooleanExtra("restart", false)) {
            position = JSONObject(history.getString(id, "{}")!!).optLong("position")
        }
        position = state?.getLong("position") ?: position
        val root = FrameLayout(this)
        root.setBackgroundColor(Color.BLACK)
        video = PlayerView(this).apply {
            useController = false
            setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING)
        }
        root.addView(video)
        poster = android.widget.ImageView(this).apply {
            scaleType = android.widget.ImageView.ScaleType.CENTER_CROP
            alpha = 0.36f
            if (!live) {
                val art = item.getString("art")
                val opts = android.graphics.BitmapFactory.Options().apply { inSampleSize = 2 }
                assets.open("library/$art").use { setImageBitmap(android.graphics.BitmapFactory.decodeStream(it, null, opts)) }
            }
        }
        root.addView(poster, FrameLayout.LayoutParams(-1, -1))
        shade = View(this).apply {
            background = GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, intArrayOf(0, Color.BLACK))
        }
        root.addView(shade, FrameLayout.LayoutParams(-1, dp(160), Gravity.BOTTOM))
        hud = TextView(this).apply {
            textSize = 17f
            setTextColor(Color.WHITE)
            setPadding(dp(44), 0, dp(44), dp(31))
            setLineSpacing(dp(6).toFloat(), 1f)
        }
        root.addView(hud, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM))
        bar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 1000
            progressTintList = android.content.res.ColorStateList.valueOf(Color.rgb(255, 45, 75))
        }
        root.addView(bar, FrameLayout.LayoutParams(-1, dp(8), Gravity.BOTTOM).apply {
            setMargins(dp(44), 0, dp(44), dp(16))
        })
        info = TextView(this).apply {
            textSize = 14f
            setTextColor(Color.WHITE)
            setBackgroundColor(0xc0000000.toInt())
            setPadding(dp(12), dp(8), dp(12), dp(8))
        }
        root.addView(info, FrameLayout.LayoutParams(-2, -2, Gravity.TOP or Gravity.END).apply {
            setMargins(0, dp(24), dp(32), 0)
        })
        setContentView(root)
    }

    override fun onStart() {
        super.onStart()
        if (!::item.isInitialized) return
        val load = DefaultLoadControl.Builder()
            .setBufferDurationsMs(if (live) 18000 else 25000, if (live) 35000 else 55000, 1500, 5000)
            .setBackBuffer(12000, true).build()
        val http = DefaultHttpDataSource.Factory().setConnectTimeoutMs(12000).setReadTimeoutMs(15000)
        // Never write live playlists or broadcasts to the on-demand cache.
        val source = if (live) http else {
            val storage = cache ?: SimpleCache(
                File(cacheDir, "on-demand"), LeastRecentlyUsedCacheEvictor(96L * 1024 * 1024),
                StandaloneDatabaseProvider(applicationContext)
            ).also { cache = it }
            CacheDataSource.Factory().setCache(storage).setUpstreamDataSourceFactory(http)
                .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
        }
        val p = ExoPlayer.Builder(this).setLoadControl(load)
            .setBandwidthMeter(DefaultBandwidthMeter.Builder(this).setInitialBitrateEstimate(1400000L).build())
            .setMediaSourceFactory(DefaultMediaSourceFactory(source)).build()
        player = p
        if (adaptive) {
            ceiling = 1080
            automatic = true
            previousDrops = 0
            lastCheck = now()
            p.trackSelectionParameters = p.trackSelectionParameters.buildUpon()
                .setMaxVideoSize(1920, ceiling).build()
        }
        video.player = p
        video.setKeepContentOnPlayerReset(true)
        p.setAudioAttributes(AudioAttributes.DEFAULT, true)
        p.setHandleAudioBecomingNoisy(true)
        p.setSeekParameters(SeekParameters.CLOSEST_SYNC)
        p.addListener(object : Player.Listener {
            override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                if (mediaItem == null || mediaItem.mediaId == id || player !== p) return
                val selected = titles.firstOrNull { it.getString("id") == mediaItem.mediaId } ?: return
                if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO) history.edit().remove(id).apply()
                // Close any open menu and discard delayed seeks belonging to the old episode.
                recordTime(p.isPlaying)
                item = selected
                settings.edit().putString(viewer.lastPlayed, id).apply()
                handler.removeCallbacks(seek)
                pending = null
                dialog?.dismiss()
                position = 0
                slowStalls = 0
                seeking = false
                if (bufferingSince > 0) stallMs += now() - bufferingSince
                bufferingSince = 0
                overlayUntil = now() + 3000
                handler.post { if (player === p) updateQueue(p) }
            }

            override fun onRenderedFirstFrame() {
                if (firstFrame == 0L) {
                    firstFrame = now() - started
                    if (initialFrame == 0L) initialFrame = firstFrame
                    poster.animate().alpha(0f).setDuration(170).start()
                }
            }
            override fun onIsPlayingChanged(isPlaying: Boolean) {
                if (player !== p) return
                recordTime(isPlaying)
                video.keepScreenOn = isPlaying
            }
            override fun onPlaybackStateChanged(state: Int) {
                if (state == Player.STATE_BUFFERING && firstFrame > 0 && !seeking && p.playWhenReady && bufferingSince == 0L) {
                    stalls++
                    slowStalls++
                    bufferingSince = now()
                }
                if (state == Player.STATE_READY || state == Player.STATE_IDLE) {
                    if (bufferingSince > 0) stallMs += now() - bufferingSince
                    bufferingSince = 0
                    seeking = false
                }
                if (state == Player.STATE_ENDED) {
                    history.edit().remove(id).apply()
                    finish()
                }
            }
            override fun onPlayerError(error: PlaybackException) {
                if (player !== p || isFinishing) return
                if (error.errorCode == PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW) {
                    p.seekToDefaultPosition()
                    p.prepare()
                    return
                }
                val status = generateSequence<Throwable>(error) { it.cause }
                    .filterIsInstance<HttpDataSource.InvalidResponseCodeException>().firstOrNull()?.responseCode
                if (status == 429) {
                    dialog?.dismiss()
                    menu("The provider is busy. Please try again later.", listOf("Return to library")) { finish() }
                        .setOnCancelListener { finish() }
                    return
                }
                if (variants && quality > 480 && !recovering) {
                    position = p.currentPosition
                    quality = 480
                    recovering = true
                    handler.post { if (player === p) open(p) }
                } else {
                    dialog?.dismiss()
                    menu("Stream unavailable", listOf("Retry", "Return to library")) {
                        if (it == 0) {
                            position = p.currentPosition
                            open(p)
                        } else finish()
                    }.setOnCancelListener { finish() }
                }
            }
        })
        open(p)
        handler.post(tick)
    }

    private fun open(p: ExoPlayer) {
        handler.removeCallbacks(seek)
        pending = null
        started = now()
        firstFrame = 0
        poster.animate().cancel()
        poster.alpha = if (initialFrame == 0L) 0.36f else 0f
        seeking = false
        slowStalls = 0
        p.setMediaItem(media(item), if (live) C.TIME_UNSET else position)
        updateQueue(p)
        p.prepare()
        p.playWhenReady = autoPlay
        overlayUntil = now() + 4000
    }

    private fun save(p: ExoPlayer) {
        if (live || firstFrame == 0L || p.duration <= 0 || p.playbackState == Player.STATE_IDLE) return
        position = PlaybackPolicy.resume(p.currentPosition, p.duration)
        val edit = history.edit()
        if (position == 0L) edit.remove(id)
        else edit.putString(id, JSONObject().put("position", position)
            .put("duration", p.duration).put("updated", System.currentTimeMillis()).toString())
        edit.apply()
    }

    override fun onSaveInstanceState(out: Bundle) {
        out.putString("episode", id)
        out.putLong("position", player?.currentPosition ?: position)
        super.onSaveInstanceState(out)
    }

    override fun onStop() {
        handler.removeCallbacksAndMessages(null)
        dialog?.dismiss()
        player?.let { p ->
            recordTime(false)
            autoPlay = p.playWhenReady
            save(p)
            video.player = null
            player = null
            p.release()
        }
        super.onStop()
    }

    private fun time(ms: Long): String {
        val s = ms.coerceAtLeast(0) / 1000
        return "${s / 60}:" + (s % 60).toString().padStart(2, '0')
    }

    private val tick = object : Runnable {
        override fun run() {
            val p = player ?: return
            if (now() - lastSave >= 5000) {
                recordTime(p.isPlaying)
                save(p)
                lastSave = now()
            }
            if (autoQuality && variants && p.playWhenReady && !seeking && !recovering &&
                p.playbackState == Player.STATE_BUFFERING && now() >= switchAt && bufferingSince > 0) {
                val lower = PlaybackPolicy.lowerQuality(quality, slowStalls, now() - bufferingSince)
                if (lower < quality) {
                    position = p.currentPosition
                    autoPlay = true
                    quality = lower
                    savingData = true
                    switchAt = now() + 20000
                    open(p)
                }
            }
            if (adaptive && automatic && p.isPlaying && now() - lastCheck >= 5000) {
                val dropped = p.videoDecoderCounters?.droppedBufferCount ?: 0
                val limit = PlaybackPolicy.ceiling(ceiling, p.videoFormat?.height ?: 0, dropped - previousDrops)
                if (limit < ceiling) {
                    ceiling = limit
                    p.trackSelectionParameters = p.trackSelectionParameters.buildUpon()
                        .setMaxVideoSize(Int.MAX_VALUE, limit).build()
                }
                lastCheck = now()
                previousDrops = dropped
            }
            render(p)
            handler.postDelayed(this, 500)
        }
    }

    private fun render(p: ExoPlayer) {
        val remaining = p.duration - p.currentPosition
        val next = if (p.hasNextMediaItem() && remaining in 1..12000 && p.duration > 0) nextTitle() else null
        val show = next != null || firstFrame == 0L || now() < overlayUntil || !p.isPlaying
        hud.visibility = if (show) View.VISIBLE else View.GONE
        shade.visibility = hud.visibility
        bar.visibility = if (show && !live) View.VISIBLE else View.GONE
        if (show) {
            val pos = pending ?: p.currentPosition
            val duration = p.duration
            val stamp = if (live) "LIVE" else time(pos) + if (duration > 0) "  /  " + time(duration) else ""
            val action = if (p.playWhenReady) "Pause" else "Play"
            val waiting = if (now() - started > 6500) "Still connecting…    Back to cancel" else "Opening stream…"
            val skip = if (live) "" else "      ◀ ▶  10s"
            val hint = when {
                firstFrame == 0L && p.playWhenReady -> if (savingData) "Switching to ${quality}p…" else waiting
                next != null -> "Up next in ${(remaining + 999) / 1000}s  •  ${next.getString("title")}     ↓  Options"
                else -> "OK  $action$skip      ↓  Playback options"
            }
            hud.text = item.getString("title") + "     " + stamp + "\n" + hint
            if (duration > 0) {
                bar.progress = (1000 * pos / duration).toInt()
                bar.secondaryProgress = (1000 * p.bufferedPosition / duration).toInt()
            }
        }
        info.visibility = if (details) View.VISIBLE else View.GONE
        if (details) {
            val height = p.videoFormat?.height ?: 0
            val dropped = p.videoDecoderCounters?.droppedBufferCount ?: 0
            val elapsedStalls = stallMs + if (bufferingSince > 0) now() - bufferingSince else 0L
            val frame = if (initialFrame == 0L) "Starting…" else "First frame ${initialFrame} ms"
            val size = if (height > 0) "${height}p" else "Auto"
            info.text = "$size    •    $frame    •    Buffer ${p.totalBufferedDuration / 1000}s\n" +
                "Rebuffers $stalls    •    ${elapsedStalls} ms    •    Decoder drops $dropped"
        }
    }

    private val seek = Runnable {
        val p = player ?: return@Runnable
        val target = pending ?: return@Runnable
        pending = null
        seeking = true
        p.seekTo(target)
        if (p.playbackState == Player.STATE_READY) seeking = false
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val p = player ?: return super.dispatchKeyEvent(event)
        val key = event.keyCode
        if (event.action != KeyEvent.ACTION_DOWN) return super.dispatchKeyEvent(event)
        overlayUntil = now() + 3500
        when (key) {
            KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT,
            KeyEvent.KEYCODE_MEDIA_FAST_FORWARD, KeyEvent.KEYCODE_MEDIA_REWIND -> {
                if (!live && p.isCurrentMediaItemSeekable && p.duration > 0) {
                    val forward = key == KeyEvent.KEYCODE_DPAD_RIGHT || key == KeyEvent.KEYCODE_MEDIA_FAST_FORWARD
                    pending = PlaybackPolicy.seek(pending ?: p.currentPosition, if (forward) 1 else -1, p.duration)
                    handler.removeCallbacks(seek)
                    handler.postDelayed(seek, 220)
                }
            }
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE ->
                if (event.repeatCount == 0) p.playWhenReady = !p.playWhenReady
            KeyEvent.KEYCODE_MEDIA_NEXT -> if (event.repeatCount == 0) advance(p)
            KeyEvent.KEYCODE_MEDIA_PLAY -> p.play()
            KeyEvent.KEYCODE_MEDIA_PAUSE -> p.pause()
            KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_MENU -> options(p)
            KeyEvent.KEYCODE_INFO, KeyEvent.KEYCODE_DPAD_UP -> if (event.repeatCount == 0) details = !details
            else -> return super.dispatchKeyEvent(event)
        }
        render(p)
        return true
    }

    private fun menu(title: String, rows: List<String>, select: (Int) -> Unit): AlertDialog {
        val d = AlertDialog.Builder(this).setTitle(title)
            .setItems(rows.toTypedArray()) { _, index -> select(index) }.show()
        d.window?.setBackgroundDrawable(GradientDrawable().apply {
            setColor(Color.rgb(24, 25, 31))
            cornerRadius = dp(14).toFloat()
        })
        d.listView.selector = GradientDrawable().apply {
            setColor(Color.rgb(167, 17, 51))
            cornerRadius = dp(8).toFloat()
        }
        d.listView.setPadding(dp(12), dp(6), dp(12), dp(12))
        dialog = d
        return d
    }

    private fun options(p: ExoPlayer) {
        val actions = linkedMapOf<String, () -> Unit>()
        if (nextTitle() != null) {
            actions["Next episode"] = { advance(p) }
            actions[if (playNext) "Turn off autoplay" else "Turn on autoplay"] = {
                playNext = !playNext
                settings.edit().putBoolean("playNext", playNext).apply()
                updateQueue(p)
            }
        }
        if (!live) {
            if (variants) actions["Quality   ·   " + (if (autoQuality) "Auto · " else "") + "${quality}p"] = {
                val levels = listOf(480, 480, 1080, 240)
                menu("Video quality", listOf("Auto   Adapt to slow connections", "480p   Balanced", "1080p   HD", "240p   Data saver")) {
                    autoQuality = it == 0
                    settings.edit().putBoolean("adaptiveFiles", autoQuality).putInt("quality", levels[it]).apply()
                    if (quality == levels[it]) return@menu
                    quality = levels[it]
                    savingData = false
                    position = p.currentPosition
                    autoPlay = p.playWhenReady
                    recovering = false
                    open(p)
                }
            }
            actions["Start over"] = { p.seekTo(0) }
        } else actions["Jump to live"] = { p.seekToDefaultPosition() }
        for (type in listOf(C.TRACK_TYPE_AUDIO, C.TRACK_TYPE_TEXT, C.TRACK_TYPE_VIDEO)) {
            if (type == C.TRACK_TYPE_VIDEO && !adaptive) continue
            val choices = p.currentTracks.groups.filter { it.type == type }.flatMap { group ->
                (0 until group.length).filter { group.isTrackSupported(it) }.map { group to it }
            }
            if (choices.isEmpty() || (choices.size == 1 && type != C.TRACK_TYPE_TEXT)) continue
            val name = when (type) {
                C.TRACK_TYPE_TEXT -> "Subtitles"
                C.TRACK_TYPE_AUDIO -> "Audio"
                else -> if (live) "Live quality" else "Video quality"
            }
            actions[name] = {
                val off = type == C.TRACK_TYPE_TEXT
                val labels = listOf(if (off) "Off" else "Auto") + choices.map { (group, index) ->
                    val f = group.getTrackFormat(index)
                    if (type == C.TRACK_TYPE_VIDEO) "${f.height}p" else f.label ?: f.language ?: "Track ${index + 1}"
                }
                menu(name, labels) { i ->
                    val params = p.trackSelectionParameters.buildUpon().clearOverridesOfType(type)
                        .setTrackTypeDisabled(type, off && i == 0)
                    if (type == C.TRACK_TYPE_VIDEO) {
                        automatic = i == 0
                        ceiling = 1080
                        params.setMaxVideoSize(Int.MAX_VALUE, if (automatic) ceiling else Int.MAX_VALUE)
                        previousDrops = p.videoDecoderCounters?.droppedBufferCount ?: 0
                        lastCheck = now()
                    }
                    if (i > 0) {
                        val (group, index) = choices[i - 1]
                        params.setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, index))
                    }
                    p.trackSelectionParameters = params.build()
                }
            }
        }
        actions["Playback statistics"] = { details = !details }
        menu("Playback options", actions.keys.toList()) { actions.values.elementAt(it)() }
    }
}
