package com.youtubetv.web

internal object PlaybackPolicy {
    fun resume(position: Long, duration: Long): Long =
        if (duration > 0 && position >= 5000 && duration - position > 5000 && position < duration * 0.97)
            position else 0L

    fun seek(position: Long, direction: Int, duration: Long): Long =
        (position + 10000L * direction).coerceIn(0L, (duration - 1000).coerceAtLeast(0))

    // Lower the automatic ceiling only when sustained frame loss is visible.
    fun ceiling(current: Int, height: Int, dropped: Int): Int {
        if (dropped < 20 || height <= 360) return current
        return minOf(current, when {
            height > 720 -> 720
            height > 540 -> 540
            else -> 360
        })
    }

    fun resolution(url: String, height: Int): String {
        if (height !in listOf(240, 480, 1080)) return url
        return url.replace(".480p.vp9.webm", ".${height}p.vp9.webm")
    }
}
