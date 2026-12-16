package com.youtubetv.web

/** Keep the original preference keys for the first viewer on an upgraded TV. */
internal class Viewer(val slot: Int) {
    init { require(slot in 0..4) }
    private val suffix = if (slot == 0) "" else "-$slot"
    val progress = "library-progress$suffix"
    val lastPlayed = "lastPlayed$suffix"
    val recent = "library-recent$suffix"
    val watched = "library-watched$suffix"
}

internal class WatchClock {
    private var since: Long? = null

    fun sample(now: Long, playing: Boolean): Long {
        val elapsed = since?.let { (now - it).coerceAtLeast(0) } ?: 0L
        since = if (playing) now else null
        return elapsed
    }
}
