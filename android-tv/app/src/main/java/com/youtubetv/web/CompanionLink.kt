package com.youtubetv.web

import android.app.Activity
import android.app.AlertDialog
import android.content.SharedPreferences
import android.graphics.BitmapFactory
import android.os.SystemClock
import android.text.InputType
import android.util.Base64
import android.widget.EditText
import android.widget.ImageView
import android.widget.Toast
import androidx.media3.common.Player
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/** Opt-in, playback-only remote. A viewer code never grants transport control. */
internal class CompanionLink(
    private val activity: Activity,
    private val prefs: SharedPreferences,
    private val choose: (String) -> Boolean,
    private val syncSeek: (Long) -> Unit
) {
    private val worker = Executors.newSingleThreadExecutor()
    private var epoch = 0
    private var busy = false
    private var code = ""
    private var host = ""
    private var title = ""
    private var next = 0L
    private var failures = 0
    private var qr: android.graphics.Bitmap? = null
    private var dialog: AlertDialog? = null
    private val server get() = prefs.getString("companion","").orEmpty()
    private fun toast(message:String) = Toast.makeText(activity,message,Toast.LENGTH_SHORT).show()

    private var serial = 0L
    private fun display(response:JSONObject) {
        val event=response.optJSONObject("event") ?: return
        if(event.optLong("serial")<=serial) return
        serial=event.getLong("serial")
        toast(event.optString("message").take(120))
    }
    private fun postMessage() {
        val input=EditText(activity).apply { hint="Short message or reaction" }
        dialog=AlertDialog.Builder(activity).setTitle("Watch Party").setView(input)
            .setNegativeButton("Cancel",null).setPositiveButton("Send") { _,_ ->
                val msg=input.text.toString().trim().take(45)
                if(msg.isNotEmpty()) {
                    val body=JSONObject().put("code",code).put("key",host).put("title",title).put("message",msg)
                    val endpoint=server+"/say"
                    worker.execute { runCatching { post(endpoint,body) } }
                }
            }.show()
    }
    fun options(player: Player, item: String, live: Boolean) {
        if (live) { toast("Choose an on-demand title to pair"); return }
        if (busy && code.isEmpty()) { toast("Connecting…"); return }
        if (code.isNotEmpty()) {
            if (host.isNotEmpty()) share() else {
                dialog = AlertDialog.Builder(activity).setTitle("Following room $code")
                    .setNeutralButton("Chat") { _,_->postMessage() }.setPositiveButton("Leave") { _,_ -> stop() }.setNegativeButton("Stay",null).show()
            }
            return
        }
        if (server.isBlank()) { configure();return }
        dialog = AlertDialog.Builder(activity).setTitle("Watch Together")
            .setItems(arrayOf("Host room & pair phone","Join a friend","Continue on another TV","Resume from code","Change companion server")) { _,i ->
                when (i) {
                    0 -> {
                        title = item
                        val films=org.json.JSONArray()
                        TvStorage.catalog(activity).filterNot { it.optBoolean("live") }.take(150).forEach {
                            films.put(JSONObject().put("name",it.getString("title")).put("id",it.getString("id")))
                        }
                        call("/create", snapshot(player).put("titles",films)) {
                            host = it.getString("key")
                            code = it.getString("code")
                            val bytes = Base64.decode(it.getString("qr"),Base64.DEFAULT)
                            qr = BitmapFactory.decodeByteArray(bytes,0,bytes.size)
                            share()
                        }
                    }
                    1 -> {
                        val input = EditText(activity).apply {
                            inputType = InputType.TYPE_CLASS_NUMBER
                            hint = "10-digit room code"
                        }
                        dialog = AlertDialog.Builder(activity).setTitle("Join on the same title").setView(input)
                            .setPositiveButton("Join") { _,_ ->
                                val value = input.text.toString().trim()
                                if (value.matches(Regex("[0-9]{10}"))) {
                                    title = item
                                    code = value
                                    next = 0
                                } else toast("Use the ten digits on the host TV")
                            }.setNegativeButton("Cancel",null).show()
                    }
                    2 -> {
                        if (!player.isCurrentMediaItemSeekable || player.currentPosition<=0) {
                            toast("Start the film first")
                        } else {
                            player.pause()
                            val body=JSONObject().put("title",item).put("position",player.currentPosition)
                            call("/handoff",body) {
                                dialog=AlertDialog.Builder(activity).setTitle("Continue on another TV")
                                    .setMessage("Open this title on the other TV and choose Resume from code. This code works once within 3 minutes.\n\n"+it.getString("code"))
                                    .setPositiveButton("Done",null).show()
                            }
                        }
                    }
                    3 -> {
                        val input=EditText(activity).apply { inputType=InputType.TYPE_CLASS_NUMBER; hint="10-digit transfer code" }
                        dialog=AlertDialog.Builder(activity).setTitle("Resume this title").setView(input)
                            .setNegativeButton("Cancel",null).setPositiveButton("Resume") { _,_ ->
                                val value=input.text.toString().trim()
                                if (!value.matches(Regex("[0-9]{10}")) || !player.isCurrentMediaItemSeekable) {
                                    toast("Load the title and enter ten digits")
                                } else {
                                    call("/resume",JSONObject().put("title",item).put("code",value)) {
                                        val target=it.getLong("position")
                                        if (player.currentMediaItem?.mediaId==item && target in 1L until player.duration) {
                                            syncSeek(target)
                                            player.play()
                                        } else toast("Position unavailable for this title")
                                    }
                                }
                            }.show()
                    }
                    else -> configure()
                }
            }.show()
    }

    private fun configure() {
        val input = EditText(activity).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            hint = "https://your-companion-server"
            setText(server)
        }
        dialog = AlertDialog.Builder(activity).setTitle("Companion server")
            .setMessage("Optional. Both TVs must use the same server. Pairing shares the title ID and playback state.")
            .setView(input).setNegativeButton("Cancel",null)
            .setPositiveButton("Save") { _,_ ->
                val origin = input.text.toString().trim().trimEnd('/')
                val uri = runCatching { java.net.URI(origin) }.getOrNull()
                if (origin.isEmpty() || origin=="http://127.0.0.1:8791" ||
                    (uri?.scheme=="https" && uri.host!=null && uri.userInfo==null &&
                     uri.path.isNullOrEmpty() && uri.query==null && uri.fragment==null)) {
                    prefs.edit().putString("companion",origin).apply()
                    toast("Settings saved")
                } else toast("Enter a dedicated HTTPS origin")
            }.show()
    }

    private fun share() {
        val image = ImageView(activity).apply {
            setImageBitmap(qr)
            adjustViewBounds = true
            maxHeight = activity.resources.displayMetrics.heightPixels / 2
        }
        dialog = AlertDialog.Builder(activity).setTitle("Room $code")
            .setMessage("Share only the number with friends. Scan the QR privately for phone control.")
            .setView(image).setNeutralButton("Chat") { _,_->postMessage() }.setPositiveButton("Done",null)
            .setNegativeButton("End room") { _,_ -> stop() }.show()
    }

    private fun snapshot(p: Player) = JSONObject().put("title",title)
        .put("position",p.currentPosition.coerceAtLeast(0)).put("playing",p.isPlaying)
        .put("speed",p.playbackParameters.speed.toDouble())

    fun tick(p: Player, item: String) {
        if (code.isEmpty() || busy) return
        if (title != item) { stop();return }
        val now = SystemClock.elapsedRealtime()
        if (now < next) return
        next = now + 500
        if (host.isNotEmpty()) {
            call("/poll",snapshot(p).put("key",host).put("code",code)) {
                display(it)
                val cmd=it.optString("command")
                if(cmd.startsWith("title:") && choose(cmd.substringAfter(":"))) title=cmd.substringAfter(":")
                when (cmd) {
                    "play" -> p.play()
                    "pause" -> p.pause()
                    "forward","rewind" -> if (p.isCurrentMediaItemSeekable && p.duration > 0)
                        p.seekTo(PlaybackPolicy.seek(p.currentPosition, if (it.getString("command")=="forward") 1 else -1,p.duration))
                }
            }
        } else {
            call("/watch",JSONObject().put("code",code).put("title",title)) {
                display(it)
                val playing = it.getBoolean("playing")
                val speed = it.getDouble("speed").toFloat().coerceIn(.5f,2f)
                val transit = (SystemClock.elapsedRealtime()-now).coerceIn(0L,2000L)/2
                val target = it.getLong("position") + if (playing) (transit*speed).toLong() else 0L
                if (p.isCurrentMediaItemSeekable && p.playbackState == Player.STATE_READY &&
                    kotlin.math.abs(target-p.currentPosition)>900L) syncSeek(target)
                if (p.playbackParameters.speed!=speed) p.setPlaybackSpeed(speed)
                if (playing!=p.playWhenReady) p.playWhenReady=playing
            }
        }
    }

    private fun post(endpoint:String, body:JSONObject):JSONObject {
        val c = URL(endpoint).openConnection() as HttpURLConnection
        try {
            c.connectTimeout=4000
            c.readTimeout=4000
            c.instanceFollowRedirects=false
            c.requestMethod="POST"
            c.doOutput=true
            c.setRequestProperty("Content-Type","application/json")
            c.outputStream.use { it.write(body.toString().toByteArray()) }
            check(c.responseCode==200)
            if (endpoint.endsWith("/close")) return JSONObject()
            return JSONObject(c.inputStream.bufferedReader().use { it.readText() })
        } finally { c.disconnect() }
    }

    private fun call(path:String,body:JSONObject,done:(JSONObject)->Unit) {
        val current = epoch
        busy = true
        val endpoint = server+path
        worker.execute {
            val result = runCatching { post(endpoint,body) }
            activity.runOnUiThread {
                if (epoch!=current) return@runOnUiThread
                busy = false
                if (result.mapCatching(done).isSuccess) failures = 0
                else if (code.isEmpty() || ++failures >= 3) {
                    toast("Room unavailable. Check the server, title and code.")
                    stop()
                }
            }
        }
    }

    fun stop() {
        epoch++
        serial=0
        dialog?.dismiss()
        if (host.isNotEmpty()) {
            val body = JSONObject().put("code",code).put("key",host)
            val endpoint = server+"/close"
            worker.execute { runCatching { post(endpoint,body) } }
        }
        code = ""
        host = ""
        busy = false
        failures = 0
        qr = null
    }

    fun release() { stop(); worker.shutdown() }
}
