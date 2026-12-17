package com.youtubetv.web

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.tvprovider.media.tv.TvContractCompat

class TvLauncherChannelReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
        val appCtx = context?.applicationContext ?: return
        if (intent?.action == TvContractCompat.ACTION_INITIALIZE_PROGRAMS) {
            TvLauncherManager.schedulePeriodicSync(appCtx)
            TvLauncherManager.triggerImmediateSync(appCtx)
        }
    }
}
