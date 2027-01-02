package com.urbandevice.streamos

import android.content.Context
import androidx.work.Worker
import androidx.work.WorkerParameters

class TvChannelSyncWorker(
    appContext: Context,
    params: WorkerParameters
) : Worker(appContext, params) {

    override fun doWork(): Result {
        val prefs = applicationContext.getSharedPreferences("streamos_tv_prefs", Context.MODE_PRIVATE)
        val baseUrl = prefs.getString("streamos_hub_url", null)
            ?.trim()
            ?.takeIf { it.isNotEmpty() }
            ?: TvLauncherManager.DEFAULT_PROD_STREAMOS_URL
        TvLauncherManager.syncDefaultTrendingChannel(applicationContext, baseUrl)
        return Result.success()
    }
}
