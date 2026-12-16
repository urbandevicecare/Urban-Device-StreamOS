package com.youtubetv.web

import android.app.Application
import android.util.Log
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.URL
import java.util.concurrent.Executors

/**
 * Application class responsible for asynchronous network warmup and DNS pre-resolution
 * to guarantee near-instant page boot time on Android TV devices.
 */
class YoutubeTVApp : Application() {

    override fun onCreate() {
        super.onCreate()
        if (!packageName.endsWith(".standalone")) warmupConnection()
        val previous=Thread.getDefaultUncaughtExceptionHandler()
        if(previous!=null) Thread.setDefaultUncaughtExceptionHandler { thread,error ->
            runCatching {
                val prefs=getSharedPreferences("playback",MODE_PRIVATE)
                if(prefs.getBoolean("diagnostics",false)) prefs.edit().putString("lastFault",error.javaClass.simpleName).commit()
            }
            previous.uncaughtException(thread,error)
        }
    }

    private fun warmupConnection() {
        Executors.newSingleThreadExecutor().execute {
            try {
                // 1. Asynchronously pre-resolve DNS records
                InetAddress.getAllByName("www.youtube.com")
                InetAddress.getAllByName("youtube.com")

                // 2. Open lightweight HEAD request to prime TLS session cache & socket pool
                val url = URL(MainActivity.YOUTUBE_TV_URL)
                val connection = url.openConnection() as? HttpURLConnection
                connection?.apply {
                    connectTimeout = 3000
                    readTimeout = 3000
                    instanceFollowRedirects = false
                    requestMethod = "HEAD"
                    setRequestProperty("User-Agent", MainActivity.COBALT_USER_AGENT)
                    connect()
                    disconnect()
                }
                Log.d(TAG, "Connection warmup to YouTube TV completed successfully.")
            } catch (e: Exception) {
                // Warmup is best-effort and must never crash app startup
                Log.w(TAG, "Pre-warmup best-effort notice: ${e.message}")
            }
        }
    }

    companion object {
        private const val TAG = "YoutubeTVApp"
    }
}
