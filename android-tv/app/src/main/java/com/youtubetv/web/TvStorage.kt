package com.youtubetv.web

import android.content.Context
import android.net.ConnectivityManager
import android.net.Uri
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.*
import androidx.media3.datasource.cache.*
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject

internal object TvPolicy {
    const val MB = 1048576L
    fun cacheLimit(free: Long) = ((free - 256*MB)/10).coerceIn(0L,96*MB)
    fun retryDelay(attempt: Int) = listOf(1500L,3000L,6000L,12000L,20000L).getOrNull(attempt)
    fun channel(index:Int, delta:Int, size:Int) = if (size<2) null else (index+delta+size)%size
    fun delayUs(ms:Int) = ms.coerceIn(-500,500)*1000L
    fun tier(mbps:Double) = when {
        mbps >= 12 -> "1080p"
        mbps >= 5 -> "720p"
        mbps >= 2 -> "480p"
        else -> "Data Saver"
    }
}

@androidx.media3.common.util.UnstableApi
internal object TvStorage {
    private var cache: SimpleCache? = null
    private val queue = Executors.newSingleThreadExecutor()
    private val downloads = Executors.newSingleThreadExecutor()
    @Volatile private var focus = ""
    @Volatile private var downloading = ""
    @Volatile private var active: CacheWriter? = null
    private val allowed = setOf("bunny","llamigos","morevna")
    private fun folder(ctx: Context) = File(ctx.filesDir,"offline").apply { mkdirs() }
    fun local(ctx:Context,id:String):File? = if (id in allowed)
        File(folder(ctx),"$id.webm").takeIf { it.isFile && it.length()>0 } else null

    @Synchronized fun source(ctx:Context, http:DefaultHttpDataSource.Factory):DataSource.Factory {
        val limit = TvPolicy.cacheLimit(ctx.cacheDir.usableSpace)
        if (limit<8*TvPolicy.MB) return http
        val storage = cache ?: runCatching {
            SimpleCache(File(ctx.cacheDir,"on-demand"),LeastRecentlyUsedCacheEvictor(limit),
                StandaloneDatabaseProvider(ctx.applicationContext))
        }.getOrNull()?.also { cache = it } ?: return http
        return CacheDataSource.Factory().setCache(storage).setUpstreamDataSourceFactory(http)
            .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
    }

    fun guide(origin:String, reply:(JSONArray)->Unit) {
        queue.execute {
            val events=runCatching {
                val c=URL("$origin/guide").openConnection() as HttpURLConnection
                c.connectTimeout=4000
                c.readTimeout=4000
                c.instanceFollowRedirects=false
                try {
                    val buffer=ByteArray(256*1024)
                    var length=0
                    c.inputStream.use { stream ->
                        while(length<buffer.size) {
                            val n=stream.read(buffer,length,buffer.size-length)
                            if(n<0)break
                            length+=n
                        }
                    }
                    JSONArray(String(buffer,0,length,Charsets.UTF_8))
                } finally {c.disconnect()}
            }.getOrElse { JSONArray() }
            reply(events)
        }
    }

    fun catalog(ctx:Context):List<JSONObject> {
        val data=JSONArray(ctx.assets.open("library/catalog.json").bufferedReader().use { it.readText() })
        return List(data.length()) { data.getJSONObject(it) }
    }

    fun warm(ctx: Context,item:JSONObject?) {
        val id=item?.getString("id").orEmpty()
        if (id == focus) return
        focus = id
        active?.cancel()
        if (id !in allowed || item==null || local(ctx,id)!=null) return
        val network=ctx.getSystemService(ConnectivityManager::class.java)
        val prefs=ctx.getSharedPreferences("playback",0)
        if (network.isActiveNetworkMetered || prefs.getBoolean("saver",false) || prefs.getBoolean("slow",false)) return
        queue.execute {
            if (focus!=id || downloading.isNotEmpty()) return@execute
            runCatching {
                val factory=source(ctx,DefaultHttpDataSource.Factory().setConnectTimeoutMs(4500).setReadTimeoutMs(4500))
                    as? CacheDataSource.Factory ?: return@execute
                val uri=Uri.parse(item.getString("stream"))
                val request=DataSpec.Builder().setUri(uri).setLength(384*1024L).build()
                val writer=CacheWriter(factory.createDataSource(),request,null,null)
                active=writer
                if (focus==id) writer.cache()
            }
            active=null
        }
    }

    fun status(ctx:Context) = JSONObject().put("offline",JSONArray(allowed.filter {local(ctx,it)!=null}))
        .put("busy",downloading).put("free",ctx.filesDir.usableSpace/TvPolicy.MB)
        .put("cache",(cache?.cacheSpace ?: 0L)/TvPolicy.MB)

    @Synchronized fun transfer(ctx:Context,item:JSONObject,mode:String,reply:(String)->Unit) {
        val id=item.getString("id")
        if (id !in allowed) return
        if (mode=="remove") {
            reply(if (local(ctx,id)?.delete()==true) "Download removed" else "Nothing to remove")
            return
        }
        if (downloading.isNotEmpty()) { reply("A transfer is in progress");return }
        val test=mode=="speed"
        downloading=id
        warm(ctx,null)
        downloads.execute {
            val part=File(folder(ctx),"$id.part")
            val message=runCatching {
                val c=URL(item.getString("stream")).openConnection() as HttpURLConnection
                c.connectTimeout=8000
                c.readTimeout=12000
                if (test) c.setRequestProperty("Range","bytes=0-2097151")
                try {
                    val start=android.os.SystemClock.elapsedRealtime()
                    var total=0L
                    val expected=c.contentLengthLong
                    if (!test) {
                        check(c.responseCode==200 && expected in 1..(256*TvPolicy.MB))
                        check(ctx.filesDir.usableSpace > expected+320*TvPolicy.MB)
                    }
                    c.inputStream.use { stream ->
                        val out=if(test) null else part.outputStream()
                        out.use {
                            val buf=ByteArray(32768)
                            while(true) {
                                val read=stream.read(buf)
                                if(read<0) break
                                total+=read
                                if (!test) {
                                    check(total<=expected && ctx.filesDir.usableSpace>300*TvPolicy.MB)
                                    out?.write(buf,0,read)
                                } else if(total>=2*TvPolicy.MB) break
                            }
                        }
                    }
                    if(test) {
                        check(total>0)
                        val mbps=total*.008/(android.os.SystemClock.elapsedRealtime()-start).coerceAtLeast(1L)
                        "%.1f Mbps   ·   Try %s".format(mbps,TvPolicy.tier(mbps))
                    } else {
                        check(total==expected && part.renameTo(File(folder(ctx),"$id.webm")))
                        "Available offline on this TV"
                    }
                } finally { c.disconnect() }
            }.getOrElse { if(test) "Speed test unavailable" else "Download stopped. Check connection and free space." }
            part.delete()
            downloading=""
            reply(message)
        }
    }
}
