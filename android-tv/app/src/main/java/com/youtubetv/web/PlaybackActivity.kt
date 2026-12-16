package com.youtubetv.web

import android.app.Activity
import android.app.Dialog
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
import androidx.media3.exoplayer.upstream.DefaultBandwidthMeter
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.SeekParameters
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.PlayerView
import org.json.JSONArray
import org.json.JSONObject

@androidx.media3.common.util.UnstableApi
class PlaybackActivity : Activity() {
    private lateinit var advisory:TextView
    private var announced=""
    private fun announce() {
        if(announced==id) return
        announced=id
        advisory.text=family.warning(item)
        advisory.animate().cancel()
        advisory.alpha=1f
        advisory.animate().alpha(0f).setStartDelay(5800).setDuration(500).start()
    }
    private val family by lazy { Family(this) }
    private val audio by lazy { TvAudio(this).apply {
        offset=settings.getInt("audioOffset",0)
        night=settings.getBoolean("night",false)
    } }
    private var reconnects=0
    private var retryAt=0L
    private var noted=""
    private var downloaded=false
    private var second:ExoPlayer?=null
    private lateinit var inset:PlayerView
    private val channels get()=titles.filter { it.optBoolean("live") }
    private fun changeChannel(p:ExoPlayer,direction:Int) {
        val list=channels
        val i=TvPolicy.channel(list.indexOf(item),direction,list.size) ?: return
        val next=list[i]
        if (second!=null) closeInset()
        p.setMediaItem(media(next))
        p.prepare()
        p.play()
        overlayUntil=now()+3000
    }
    private fun closeInset() {
        inset.player=null
        second?.release()
        second=null
        inset.visibility=View.GONE
    }
    private fun openInset(other:JSONObject) {
        closeInset()
        val p=ExoPlayer.Builder(this).build()
        second=p
        inset.player=p
        inset.visibility=View.VISIBLE
        p.trackSelectionParameters=p.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO,true).setMaxVideoSize(854,480).build()
        p.addListener(object:Player.Listener {
            override fun onPlayerError(error:PlaybackException) {
                handler.post { if(second===p) {
                    closeInset()
                    android.widget.Toast.makeText(this@PlaybackActivity,"Second stream unavailable",android.widget.Toast.LENGTH_SHORT).show()
                } }
            }
        })
        p.setMediaItem(media(other))
        p.prepare()
        p.play()
    }
    private val bandwidth by lazy { DefaultBandwidthMeter.Builder(this).setInitialBitrateEstimate(1400000L).build() }
    private var stableSince = 0L
    private var dataSaver = false
    private var cinema = false
    private var bedtime = false
    private var ending = false
    private lateinit var dimmer: View

    private fun nightLabel(): String = when {
        !bedtime -> "Off"
        sleepAt == 0L -> "Until end"
        else -> "${maxOf(1L,(sleepAt-now()+59999)/60000)} min left"
    }

    private fun nightOptions(p:ExoPlayer) {
        if (!bedtime) {
            setNight(p, true, if (sleepAt>now()) sleepAt else NightCinema.deadline(now(),NightCinema.DEFAULT_MINUTES))
            return
        }
        val minutes = listOf(15,30,45,60)
        val choices = minutes.map { "$it minutes" } +
            (if (live) emptyList() else listOf(if (item.has("seriesId")) "End of episode" else "End of film")) +
            "Turn off Night Cinema"
        menu("Night Cinema",choices) { i ->
            setNight(p,i!=choices.lastIndex,NightCinema.deadline(now(),minutes.getOrNull(i) ?: 0))
        }
    }

    private fun setNight(p:ExoPlayer, enabled:Boolean, deadline:Long) {
        bedtime=enabled
        sleepAt=deadline
        audio.night=enabled || settings.getBoolean("night",false)
        dimmer.animate().alpha(if(enabled) .32f else 0f).setDuration(600).start()
        if (!enabled) p.volume=1f
        updateQueue(p)
        val message=if(enabled) "Night Cinema   ·   ${nightLabel()}   ·   Autoplay paused" else "Night Cinema off"
        android.widget.Toast.makeText(this,message,android.widget.Toast.LENGTH_SHORT).show()
    }

    private fun goodnight(p:ExoPlayer) {
        if (ending) return
        ending=true
        handler.removeCallbacksAndMessages(null)
        dialog?.dismiss()
        sync.stop()
        p.volume=0f
        p.pause()
        save(p)
        settings.edit().putBoolean("returnAfterNight",true).apply()
        val screen = android.widget.LinearLayout(this).apply {
            orientation=android.widget.LinearLayout.VERTICAL
            gravity=Gravity.CENTER
            background=GradientDrawable(GradientDrawable.Orientation.TL_BR,
                intArrayOf(0xff29184a.toInt(),0xff100c22.toInt(),0xff050611.toInt()))
        }
        val logo=android.widget.LinearLayout(this).apply {
            gravity=Gravity.CENTER
            addView(object:View(this@PlaybackActivity) {
                val paint=android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply { color=0xffff244e.toInt() }
                override fun onDraw(canvas:android.graphics.Canvas) {
                    canvas.translate(width*.32f,0f)
                    canvas.skew(-.45f,0f)
                    for (i in 0..2) canvas.drawRect(0f,i*height*.37f,width*(.68f-i*.15f),height*(.26f+i*.37f),paint)
                }
            },dp(51),dp(36))
            addView(TextView(context).apply {
                text="StreamOS"
                textSize=42f
                letterSpacing=-.045f
                typeface=android.graphics.Typeface.DEFAULT_BOLD
                setTextColor(Color.WHITE)
            })
        }
        screen.addView(logo)
        screen.addView(TextView(this).apply {
            text="Goodnight"
            gravity=Gravity.CENTER
            textSize=18f
            letterSpacing=.12f
            setPadding(0,dp(12),0,0)
            setTextColor(0xffd5c6ff.toInt())
        })
        addContentView(screen,FrameLayout.LayoutParams(-1,-1))
        logo.alpha=0f
        logo.translationY=dp(10).toFloat()
        logo.animate().alpha(1f).translationY(0f).setDuration(700).start()
        handler.postDelayed({ finish() },2800)
    }

    private var sleepAt = 0L
    private var thumbId = ""
    private var sheet: android.graphics.Bitmap? = null
    private lateinit var thumb: android.widget.ImageView
    private var thumbUntil = 0L
    private var speed = 1f
    private val sync by lazy { CompanionLink(this, settings,::chooseFilm) { target -> player?.let { preciseSeek(it,target) } } }

    private fun chooseFilm(key:String):Boolean {
        val p=player ?: return false
        val next=titles.firstOrNull { it.getString("id")==key && !it.optBoolean("live") } ?: return false
        if (family.child || live) return false
        if (key!=id) {
            save(p)
            recordTime(false)
            item=next
            noted=""
            settings.edit().putString(viewer.lastPlayed,key).apply()
            position=PlaybackPolicy.smartResume(JSONObject(history.getString(id,"{}")!!).optLong("position"))
            thumbUntil=0
            autoPlay=true
            open(p)
        } else p.play()
        return true
    }

    private fun preciseSeek(p: ExoPlayer, target: Long) {
        handler.removeCallbacks(seek)
        pending = null
        seeking = true
        p.setSeekParameters(SeekParameters.EXACT)
        p.seekTo(target)
        p.setSeekParameters(SeekParameters.CLOSEST_SYNC)
        if (p.playbackState == Player.STATE_READY) seeking = false
    }

    private fun showThumbnail(target: Long) {
        if (family.child || !item.has("thumbnails")) return
        if (thumbId != id) {
            thumbId = id
            sheet = runCatching {
                assets.open("library/" + item.getString("thumbnails")).use { android.graphics.BitmapFactory.decodeStream(it) }
            }.getOrNull()
        }
        val image = sheet ?: return
        val index = PlaybackPolicy.thumbnail(target, (item.optInt("durationSeconds") + 9)/10)
        thumb.setImageBitmap(android.graphics.Bitmap.createBitmap(image,index%8*176,index/8*100,176,100))
        thumb.visibility = View.VISIBLE
        thumbUntil = now() + 1350
    }

    private fun captionStyle() {
        val size = listOf(.042f,.055f,.075f)[settings.getInt("captionSize",1)]
        val color = listOf(Color.WHITE,Color.YELLOW,Color.CYAN)[settings.getInt("captionColor",0)]
        val bg = listOf(Color.TRANSPARENT,0xa0000000.toInt(),Color.BLACK)[settings.getInt("captionBg",1)]
        video.subtitleView?.apply {
            setApplyEmbeddedStyles(false)
            setFractionalTextSize(size)
            setStyle(androidx.media3.ui.CaptionStyleCompat(color,bg,Color.TRANSPARENT,
                androidx.media3.ui.CaptionStyleCompat.EDGE_TYPE_OUTLINE,Color.BLACK,null))
        }
    }

    private fun captions() {
        val prefs = listOf("captionSize","captionColor","captionBg")
        val names = listOf("Size","Colour","Background")
        val values = listOf(listOf("Small","Medium","Large"),listOf("White","Yellow","Cyan"),listOf("Clear","Dim","Black"))
        menu("Subtitle style",names.mapIndexed { i,name ->
            name+"   ·   "+values[i][settings.getInt(prefs[i],if (i==1) 0 else 1)]
        }) { i ->
            menu(names[i],values[i],settings.getInt(prefs[i],if (i==1) 0 else 1)) { j ->
                settings.edit().putInt(prefs[i],j).apply()
                captionStyle()
            }
        }
    }

    private fun skipAction(p: ExoPlayer): Pair<String,()->Unit>? {
        if (live || !p.isCurrentMediaItemSeekable) return null
        val pos = p.currentPosition
        val end = item.optLong("introEndMs")
        if (pos in item.optLong("introStartMs") until end && end < p.duration)
            return "Skip intro" to { if (p.currentPosition < end) preciseSeek(p,end) }
        val credits = item.optLong("creditsMs")
        val after = item.optLong("postCreditsMs")
        if (credits > 0 && pos >= credits && pos < p.duration && (after == 0L || pos < after)) {
            return "Skip credits" to {
                if (after in 1L until p.duration) preciseSeek(p,after)
                else if (bedtime) { history.edit().remove(id).apply(); firstFrame=0; goodnight(p) }
                else if (nextTitle() != null) advance(p)
                else { history.edit().remove(id).apply(); firstFrame = 0; finish() }
            }
        }
        return null
    }

    private fun adapt(p: ExoPlayer) {
        if (!p.isPlaying || seeking) { stableSince = 0L; return }
        if (stableSince == 0L) stableSince = now()
        if (dataSaver || downloaded || now() < switchAt || now()-stableSince < 45000) return
        val buffer = p.totalBufferedDuration
        val rate = bandwidth.bitrateEstimate
        if (variants && autoQuality && quality < 480 && p.duration-p.currentPosition > 60000 &&
            PlaybackPolicy.recover(quality,now()-stableSince,buffer,rate,480) > quality) {
            position = p.currentPosition
            quality = 480
            savingData = false
            autoPlay = true
            switchAt = now()+20000
            open(p)
        } else if (automatic && adaptive && ceiling < 1080) {
            val next = PlaybackPolicy.recover(ceiling,now()-stableSince,buffer,rate,1080)
            if (next > ceiling) {
                ceiling = next
                stableSince = now()
                p.trackSelectionParameters = p.trackSelectionParameters.buildUpon().setMaxVideoSize(1920,ceiling).build()
            }
        }
    }

    private fun extraOptions(p: ExoPlayer, actions: LinkedHashMap<String, () -> Unit>) {
        if (!live) actions["Speed   ·   ${speed}×"] = {
            val speeds = listOf(.5f,.75f,1f,1.25f,1.5f,1.75f,2f)
            menu("Playback speed",speeds.map { "$it×" },speeds.indexOf(speed)) {
                speed = speeds[it]
                p.setPlaybackSpeed(speed)
            }
        }
        if (variants || adaptive) actions["Data Saver   ·   "+if (dataSaver) "On" else "Off"] = {
            dataSaver = !dataSaver
            settings.edit().putBoolean("saver",dataSaver).apply()
            if (variants) {
                autoQuality = !dataSaver && settings.getBoolean("adaptiveFiles",!settings.contains("quality"))
                val target = if (dataSaver) 240 else if (autoQuality) 480 else settings.getInt("quality",480)
                if (target != quality) {
                    quality = target
                    position = p.currentPosition
                    autoPlay = p.playWhenReady
                    recovering = false
                    open(p)
                }
            } else {
                automatic = true
                ceiling = if (dataSaver) 360 else 1080
                p.trackSelectionParameters = p.trackSelectionParameters.buildUpon()
                    .clearOverridesOfType(C.TRACK_TYPE_VIDEO).setMaxVideoSize(1920,ceiling).build()
            }
        }
        actions["Cinema mode   ·   "+if (cinema) "On" else "Off"] = {
            cinema = !cinema
            settings.edit().putBoolean("cinema",cinema).apply()
            details = false
            overlayUntil = now()+1200
        }
        actions["Sound   ·   ${audio.offset} ms"+if(audio.night) "   ·   Night" else ""] = {
            val offsets=listOf(-500,-250,-150,-100,-50,0,50,100,150,250,500)
            menu("Sound",listOf(if(audio.night) "Turn off Night mode" else "Night mode   ·   PCM audio","Audio sync   ·   ${audio.offset} ms")) {
                if(it==0 && bedtime) {
                    android.widget.Toast.makeText(this,"Night Cinema is managing night audio",android.widget.Toast.LENGTH_SHORT).show()
                } else if(it==0) {
                    audio.night=!audio.night
                    settings.edit().putBoolean("night",audio.night).apply()
                } else menu("Audio delay",offsets.map { "$it ms" },offsets.indexOf(audio.offset)) { i ->
                    audio.offset=offsets[i]
                    settings.edit().putInt("audioOffset",audio.offset).apply()
                }
            }
        }
        if (packageManager.hasSystemFeature("android.software.picture_in_picture") && second==null)
            actions["Picture in picture"] = { runCatching { enterPictureInPictureMode() }; Unit }
        if (live && channels.size>1 && !dataSaver && !getSystemService(android.app.ActivityManager::class.java).isLowRamDevice) {
            actions[if(second==null) "Multi-view" else "Close second channel"] = {
                if (second!=null) closeInset() else {
                    val others=channels.filter { it!=item }
                    menu("Second channel",others.map { it.getString("title") }) { openInset(others[it]) }
                }
            }
        }
        actions["Subtitle style"] = { captions() }
        val left = if (sleepAt > 0) "${(sleepAt-now()+59999)/60000} min left" else "Off"
        if (!bedtime) actions["Sleep timer   ·   $left"] = {
            val minutes = listOf(0,15,30,45,60,90)
            menu("Stop playback after",minutes.map { if (it==0) "Off" else "$it minutes" }) {
                sleepAt = if (it==0) 0L else now()+minutes[it]*60000L
            }
        }
        if (!live && !family.child) actions["Phone remote & Watch Together"] = {
            sync.options(p, id, live)
        }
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
    private val variants get() = !downloaded && item.getString("stream").endsWith(".480p.vp9.webm")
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
        .setUri(TvStorage.local(this,title.getString("id"))?.let { android.net.Uri.fromFile(it) }
            ?: android.net.Uri.parse(PlaybackPolicy.resolution(title.getString("stream"),quality))).build()

    private fun updateQueue(p: ExoPlayer) {
        val next = nextTitle()
        if (!bedtime && playNext && next != null && !p.hasNextMediaItem()) p.addMediaItem(media(next))
        if ((bedtime || !playNext) && p.hasNextMediaItem()) p.removeMediaItems(p.currentMediaItemIndex + 1, p.mediaItemCount)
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
        family.count(elapsed)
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
    private var dialog: PlaybackPanel? = null
    private val live get() = item.getBoolean("live")
    private val id get() = item.getString("id")
    private fun now() = SystemClock.elapsedRealtime()
    private fun dp(n: Int) = (n * resources.displayMetrics.density).toInt()

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val catalog = JSONArray(assets.open("library/catalog.json").bufferedReader().use { it.readText() })
        titles = (0 until catalog.length()).map { catalog.getJSONObject(it) }.filter { family.allowed(it) }
        val selected = state?.getString("episode") ?: intent.getStringExtra("id")
        item = titles.firstOrNull { it.getString("id") == selected } ?: return finish()
        settings.edit().putString(viewer.lastPlayed, id).apply()
        playNext = if(family.child) family.autoplay else settings.getBoolean("playNext", true)
        autoQuality = settings.getBoolean("adaptiveFiles", !settings.contains("quality"))
        quality = if (autoQuality) 480 else settings.getInt("quality", 480)
        if (!live && !intent.getBooleanExtra("restart", false)) {
            position = JSONObject(history.getString(id, "{}")!!).optLong("position")
        }
        cinema = settings.getBoolean("cinema",false)
        sleepAt = state?.getLong("sleepAt") ?: 0L
        bedtime = state?.getBoolean("bedtime") == true
        if (bedtime) audio.night=true
        speed = state?.getFloat("speed") ?: 1f
        dataSaver = settings.getBoolean("saver",false)
        downloaded=TvStorage.local(this,id)!=null
        if (dataSaver && variants) { quality = 240; autoQuality = false }
        position = state?.getLong("position") ?: NightCinema.resume(position,intent.getBooleanExtra("rewind",false))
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
            if (!live && (!family.child || item.optBoolean("kidsArtwork"))) {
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
            textSize = 16f
            background=GradientDrawable().apply {
                cornerRadius=dp(16).toFloat()
                setColor(0xd913151e.toInt())
                setStroke(dp(1),0x34ffffff)
            }
            setTextColor(Color.WHITE)
            setPadding(dp(22), dp(12), dp(22), dp(23))
            setLineSpacing(dp(6).toFloat(), 1f)
        }
        root.addView(hud, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM).apply {
            setMargins(dp(32),0,dp(32),dp(22))
        })
        bar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 1000
            progressTintList = android.content.res.ColorStateList.valueOf(Color.rgb(255, 45, 75))
        }
        root.addView(bar, FrameLayout.LayoutParams(-1, dp(8), Gravity.BOTTOM).apply {
            setMargins(dp(54),0,dp(54),dp(31))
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
        thumb = android.widget.ImageView(this).apply {
            visibility = View.GONE
            setPadding(dp(2),dp(2),dp(2),dp(2))
            setBackgroundColor(Color.WHITE)
        }
        root.addView(thumb,FrameLayout.LayoutParams(dp(180),dp(104),Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply {
            bottomMargin = dp(112)
        })
        inset=PlayerView(this).apply { useController=false; visibility=View.GONE }
        root.addView(inset, FrameLayout.LayoutParams(dp(280),dp(158),Gravity.TOP or Gravity.END).apply {
            setMargins(0,dp(24),dp(32),0)
        })
        advisory=TextView(this).apply {
            alpha=0f
            setTextColor(Color.WHITE)
            setBackgroundColor(0xe6111220.toInt())
            textSize=17f
            maxWidth=resources.displayMetrics.widthPixels*3/5
            setPadding(dp(14),dp(9),dp(14),dp(9))
            typeface=android.graphics.Typeface.DEFAULT_BOLD
        }
        root.addView(advisory,FrameLayout.LayoutParams(-2,-2,Gravity.TOP or Gravity.START).apply {
            setMargins(dp(40),dp(32),0,0)
        })
        dimmer=View(this).apply {
            setBackgroundColor(0xff09041b.toInt())
            alpha=if (bedtime) .32f else 0f
        }
        root.addView(dimmer,FrameLayout.LayoutParams(-1,-1))
        captionStyle()
        setContentView(root)
    }

    override fun onStart() {
        super.onStart()
        if (!::item.isInitialized) return
        if (!family.allowed(item) || family.blocked().isNotEmpty()) return finish()
        if (ending || (bedtime && sleepAt>0 && now()>=sleepAt)) return finish()
        val slow = settings.getBoolean("slow", false)
        val load = DefaultLoadControl.Builder()
            .setBufferDurationsMs(if (live) 18000 else if (slow) 40000 else 25000,
                if (live) 35000 else if (slow) 70000 else 55000,
                if (slow) 2200 else 1500, if (slow) 7500 else 5000)
            .setBackBuffer(12000, true).build()
        val http = DefaultHttpDataSource.Factory().setConnectTimeoutMs(12000).setReadTimeoutMs(15000)
        // Never write live playlists or broadcasts to the on-demand cache.
        val source=if(live) http else androidx.media3.datasource.DefaultDataSource.Factory(this,TvStorage.source(applicationContext,http))
        val p = ExoPlayer.Builder(this,audio).setLoadControl(load)
            .setBandwidthMeter(bandwidth)
            .setMediaSourceFactory(DefaultMediaSourceFactory(source)).build()
        player = p
        if (adaptive) {
            val capable=android.os.Build.VERSION.SDK_INT>=24 && (windowManager.defaultDisplay.hdrCapabilities?.supportedHdrTypes?.isNotEmpty()==true)
            ceiling = if (dataSaver) 360 else if (capable && windowManager.defaultDisplay.supportedModes.any { it.physicalHeight>=2160 }) 2160 else 1080
            automatic = true
            previousDrops = 0
            lastCheck = now()
            p.trackSelectionParameters = p.trackSelectionParameters.buildUpon()
                .setMaxVideoSize(if (ceiling>1080) 3840 else 1920, ceiling).build()
        }
        p.setPlaybackSpeed(speed)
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
                downloaded=TvStorage.local(this@PlaybackActivity,id)!=null
                noted = ""
                reconnects=0
                retryAt=0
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
                announce()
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
                if (state == Player.STATE_ENDED && player === p) {
                    firstFrame=0
                    if (bedtime) {
                        history.edit().remove(id).apply()
                        goodnight(p)
                        return
                    }
                    history.edit().remove(id).apply()
                    finish()
                }
            }
            override fun onPlayerError(error: PlaybackException) {
                if (ending || player !== p || isFinishing) return
                if (error.errorCode == PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW) {
                    p.seekToDefaultPosition()
                    p.prepare()
                    return
                }
                val status = generateSequence<Throwable>(error) { it.cause }
                    .filterIsInstance<HttpDataSource.InvalidResponseCodeException>().firstOrNull()?.responseCode
                val delay=TvPolicy.retryDelay(reconnects)
                if (delay!=null && !downloaded && (status==null || status in 500..599) &&
                    (error.errorCode in 2001..2002 || status in 500..599 || error.errorCode==2000)) {
                    position=p.currentPosition.coerceAtLeast(0L)
                    autoPlay=p.playWhenReady
                    retryAt=now()+delay
                    reconnects++
                    return
                }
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
        downloaded=TvStorage.local(this,id)!=null
        retryAt=0
        handler.removeCallbacks(seek)
        pending = null
        stableSince = 0L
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
            .put("night",ending && bedtime).put("duration", p.duration).put("updated", System.currentTimeMillis()).toString())
        edit.apply()
    }

    override fun onSaveInstanceState(out: Bundle) {
        out.putBoolean("bedtime",bedtime)
        out.putLong("sleepAt", sleepAt)
        out.putFloat("speed", speed)
        out.putString("episode", id)
        out.putLong("position", player?.currentPosition ?: position)
        super.onSaveInstanceState(out)
    }

    override fun onDestroy() {
        sync.release()
        super.onDestroy()
    }

    override fun onStop() {
        if (::inset.isInitialized) closeInset()
        retryAt=0
        sync.stop()
        handler.removeCallbacksAndMessages(null)
        dialog?.dismiss()
        player?.let { p ->
            if(settings.getBoolean("diagnostics",false)) settings.edit()
                .putLong("lastFrame",initialFrame).putInt("lastStalls",stalls).apply()
            if (stalls >= 2 || stallMs > 3500) settings.edit().putBoolean("slow",true).apply()
            else if (stableSince > 0 && now()-stableSince > 60000) settings.edit().putBoolean("slow",false).apply()
            recordTime(false)
            autoPlay = p.playWhenReady
            save(p)
            video.player = null
            player = null
            p.release()
        }
        if (family.managed && !isFinishing && !isChangingConfigurations) finishAffinity()
        super.onStop()
    }

    private fun time(ms: Long): String {
        val s = ms.coerceAtLeast(0) / 1000
        return "${s / 60}:" + (s % 60).toString().padStart(2, '0')
    }

    private val tick = object : Runnable {
        override fun run() {
            val p = player ?: return
            if (ending) return
            if (family.child) {
                recordTime(p.isPlaying)
                val blocked=family.blocked()
                if(blocked.isNotEmpty()) {
                    p.pause()
                    android.widget.Toast.makeText(this@PlaybackActivity,blocked,android.widget.Toast.LENGTH_LONG).show()
                    finish()
                    return
                }
            }
            if (bedtime) {
                val remaining = if (!live && p.duration>0) p.duration-p.currentPosition else null
                p.volume=NightCinema.gain(now(),sleepAt,remaining,p.playbackParameters.speed)
                if (sleepAt>0 && now()>=sleepAt) {
                    goodnight(p)
                    return
                }
            }
            if (retryAt>0 && now()>=retryAt) open(p)
            if (p.isPlaying && stableSince>0 && now()-stableSince>15000) reconnects=0
            if (p.isPlaying && firstFrame>0 && noted!=id) {
                noted=id
                getSharedPreferences(viewer.recent,MODE_PRIVATE).edit().putLong(id,System.currentTimeMillis()).apply()
            }
            sync.tick(p,id)
            if (!bedtime && sleepAt > 0 && now() >= sleepAt) {
                p.pause()
                finish()
                return
            }
            if (now() >= thumbUntil) thumb.visibility = View.GONE
            adapt(p)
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
                    stableSince = now()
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
        val countdown = PlaybackPolicy.countdown(remaining,p.playbackParameters.speed)
        val next = if (p.hasNextMediaItem() && countdown != null && p.duration > 0) nextTitle() else null
        val skipNow = skipAction(p)
        val show = dialog?.isShowing != true && !isInPictureInPictureMode && (skipNow != null || next != null || firstFrame == 0L || now() < overlayUntil || !p.isPlaying)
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
                retryAt>0 -> "Reconnecting in ${(retryAt-now()+999)/1000}s     Back to cancel"
                firstFrame == 0L && p.playWhenReady -> if (savingData) "Switching to ${quality}p…" else waiting
                next != null -> "Up next in ${countdown}s  •  ${next.getString("title")}     ↓  Options"
                skipNow != null -> "↓  ${skipNow.first}"
                else -> "OK  $action$skip      ↓  Playback options"
            }
            hud.text = if (retryAt==0L && cinema && firstFrame > 0 && next == null && skipNow == null) stamp else item.getString("title") + "     " + stamp + "\n" + hint
            if (duration > 0) {
                bar.progress = (1000 * pos / duration).toInt()
                bar.secondaryProgress = (1000 * p.bufferedPosition / duration).toInt()
            }
        }
        info.visibility = if (details && dialog?.isShowing != true) View.VISIBLE else View.GONE
        if (details) {
            val height = p.videoFormat?.height ?: 0
            val dropped = p.videoDecoderCounters?.droppedBufferCount ?: 0
            val elapsedStalls = stallMs + if (bufferingSince > 0) now() - bufferingSince else 0L
            val frame = if (initialFrame == 0L) "Starting…" else "First frame ${initialFrame} ms"
            val size = if (height > 0) "${height}p" else "Auto"
            val hdr=when(p.videoFormat?.colorInfo?.colorTransfer) {
                C.COLOR_TRANSFER_ST2084 -> "HDR10"
                C.COLOR_TRANSFER_HLG -> "HLG"
                else -> ""
            }
            val sound=p.audioFormat?.channelCount?.takeIf { it>0 }?.let { "$it ch source" }.orEmpty()
            info.text = "$size  $hdr  $sound    •    $frame    •    Buffer ${p.totalBufferedDuration / 1000}s\n" +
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
        if (ending) return super.dispatchKeyEvent(event)
        val key = event.keyCode
        if (event.action != KeyEvent.ACTION_DOWN) return super.dispatchKeyEvent(event)
        overlayUntil = now() + 3500
        when (key) {
            KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT,
            KeyEvent.KEYCODE_MEDIA_FAST_FORWARD, KeyEvent.KEYCODE_MEDIA_REWIND -> {
                if(live && event.repeatCount==0) changeChannel(p,if(key==KeyEvent.KEYCODE_DPAD_RIGHT || key==KeyEvent.KEYCODE_MEDIA_FAST_FORWARD) 1 else -1)
                if (!live && p.isCurrentMediaItemSeekable && p.duration > 0) {
                    val forward = key == KeyEvent.KEYCODE_DPAD_RIGHT || key == KeyEvent.KEYCODE_MEDIA_FAST_FORWARD
                    pending = PlaybackPolicy.seek(pending ?: p.currentPosition, if (forward) 1 else -1, p.duration)
                    showThumbnail(pending!!)
                    handler.removeCallbacks(seek)
                    handler.postDelayed(seek, 180)
                }
            }
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE ->
                if (event.repeatCount == 0) p.playWhenReady = !p.playWhenReady
            KeyEvent.KEYCODE_CHANNEL_UP,KeyEvent.KEYCODE_CHANNEL_DOWN ->
                if(live && event.repeatCount==0) changeChannel(p,if(key==KeyEvent.KEYCODE_CHANNEL_UP) 1 else -1)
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

    private fun menu(title:String, rows:List<String>, initial:Int=0, select:(Int)->Unit):Dialog {
        val panel = dialog?.takeIf { it.isShowing } ?: PlaybackPanel(this,item.getString("title"),bedtime)
        dialog = panel
        panel.push(title,rows,initial,select)
        return panel
    }

    private fun options(p: ExoPlayer) {
        val actions = linkedMapOf<String, () -> Unit>()
        actions["Night Cinema   ·   "+nightLabel()] = { nightOptions(p) }
        skipAction(p)?.let { actions[it.first] = it.second }
        if (nextTitle() != null) {
            actions["Next episode"] = { advance(p) }
            if (!bedtime && !family.child) actions[if (playNext) "Turn off autoplay" else "Turn on autoplay"] = {
                playNext = !playNext
                settings.edit().putBoolean("playNext", playNext).apply()
                updateQueue(p)
            }
        }
        if (!live) {
            if (!family.child && variants && !dataSaver) actions["Quality   ·   " + (if (autoQuality) "Auto · " else "") + "${quality}p"] = {
                val levels = listOf(480, 480, 1080, 240)
                menu("Video quality", listOf("Auto   Adapt to slow connections", "480p   Balanced", "1080p   HD", "240p   Data saver"),if(autoQuality) 0 else levels.lastIndexOf(quality)) {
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
        if (!family.child) extraOptions(p,actions)

        for (type in listOf(C.TRACK_TYPE_AUDIO, C.TRACK_TYPE_TEXT, C.TRACK_TYPE_VIDEO)) {
            if (type == C.TRACK_TYPE_VIDEO && (!adaptive || dataSaver)) continue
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
