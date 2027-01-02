package com.urbandevice.streamos

import android.app.Application
import android.util.Log
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.URL
import java.util.concurrent.Executors

/**
 * Application class responsible for asynchronous network warmup and DNS pre-resolution
 * for fast startup on Android TV devices.
 */
class StreamOsApp : Application() {

    override fun onCreate() {
        super.onCreate()
        warmupConnection()
    }

    private fun warmupConnection() {
        Executors.newSingleThreadExecutor().execute {
            try {
                val baseUrl = TvLauncherManager.DEFAULT_PROD_STREAMOS_URL
                val host = URL(baseUrl).host
                if (!host.isNullOrBlank()) {
                    InetAddress.getAllByName(host)
                }
                val connection = URL(baseUrl).openConnection() as? HttpURLConnection
                connection?.apply {
                    connectTimeout = 3000
                    readTimeout = 3000
                    instanceFollowRedirects = false
                    requestMethod = "HEAD"
                    setRequestProperty("User-Agent", MainActivity.ANDROID_TV_USER_AGENT)
                    connect()
                    disconnect()
                }
                Log.d(TAG, "Connection warmup to StreamOS completed successfully.")
            } catch (e: Exception) {
                Log.w(TAG, "Pre-warmup best-effort notice: ${e.message}")
            }
        }
    }

    companion object {
        private const val TAG = "StreamOsApp"
    }
}
