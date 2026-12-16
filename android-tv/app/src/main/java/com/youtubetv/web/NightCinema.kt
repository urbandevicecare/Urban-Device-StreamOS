package com.youtubetv.web

/** Deadlines use elapsed realtime. A zero deadline means end of title. */
internal object NightCinema {
    const val DEFAULT_MINUTES = 30
    const val FADE_MS = 15000L
    fun deadline(now:Long, minutes:Int) = if (minutes > 0) now + minutes * 60000L else 0L
    fun gain(now:Long, deadline:Long, remaining:Long?, speed:Float):Float {
        val timer = if (deadline > 0) deadline-now else Long.MAX_VALUE
        val title = if (remaining != null && speed > 0) (remaining/speed).toLong() else Long.MAX_VALUE
        return (minOf(timer,title).toFloat()/FADE_MS).coerceIn(0f,1f)
    }
    fun resume(position:Long, rewind:Boolean) =
        if (rewind) (position-30000L).coerceAtLeast(0L) else PlaybackPolicy.smartResume(position)
}
