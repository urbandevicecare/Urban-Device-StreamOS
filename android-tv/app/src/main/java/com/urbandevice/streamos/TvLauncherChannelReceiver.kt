package com.urbandevice.streamos

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.tvprovider.media.tv.TvContractCompat

class TvLauncherChannelReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
        val appCtx = context?.applicationContext ?: return
        val action = intent?.action ?: return
        val pendingResult = goAsync()
        Thread {
            try {
                when (action) {
                    TvContractCompat.ACTION_INITIALIZE_PROGRAMS,
                    Intent.ACTION_BOOT_COMPLETED -> {
                        TvLauncherManager.schedulePeriodicSync(appCtx)
                        TvLauncherManager.triggerImmediateSync(appCtx)
                    }
                    TvContractCompat.ACTION_PREVIEW_PROGRAM_BROWSABLE_DISABLED -> {
                        val programId = intent.getLongExtra(TvContractCompat.EXTRA_PREVIEW_PROGRAM_ID, -1L)
                        if (programId > 0L) {
                            TvLauncherManager.handlePreviewProgramDisabled(appCtx, programId)
                        }
                    }
                    TvContractCompat.ACTION_WATCH_NEXT_PROGRAM_BROWSABLE_DISABLED -> {
                        val programId = intent.getLongExtra(TvContractCompat.EXTRA_WATCH_NEXT_PROGRAM_ID, -1L)
                        if (programId > 0L) {
                            TvLauncherManager.handleWatchNextProgramDisabled(appCtx, programId)
                        }
                    }
                    TvContractCompat.ACTION_PREVIEW_PROGRAM_ADDED_TO_WATCH_NEXT -> {
                        val previewId = intent.getLongExtra(TvContractCompat.EXTRA_PREVIEW_PROGRAM_ID, -1L)
                        val watchNextId = intent.getLongExtra(TvContractCompat.EXTRA_WATCH_NEXT_PROGRAM_ID, -1L)
                        TvLauncherManager.handlePreviewProgramAddedToWatchNext(appCtx, previewId, watchNextId)
                    }
                }
            } finally {
                pendingResult.finish()
            }
        }.start()
    }
}
