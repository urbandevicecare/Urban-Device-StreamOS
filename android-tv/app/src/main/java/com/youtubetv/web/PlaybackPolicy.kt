package com.youtubetv.web

internal object PlaybackPolicy {
    data class Episode(val id: String, val series: String, val season: Int, val number: Int)

    fun next(current: Episode, titles: List<Episode>): Episode? {
        if (current.series.isBlank() || current.number < 1 || current.season < 1) return null
        return titles.singleOrNull {
            it.series == current.series && it.season == current.season &&
                it.number == current.number + 1 && it.id != current.id
        }
    }

    fun smartResume(position: Long) = (position - 5000L).coerceAtLeast(0L)

    fun recover(height: Int, stableMs: Long, bufferedMs: Long, bitsPerSecond: Long, cap: Int): Int {
        if (stableMs < 45000 || bufferedMs < 12000 || bitsPerSecond < 2500000 || height >= cap) return height
        val target = when {
            height < 480 -> 480
            height < 720 && bitsPerSecond >= 4000000 -> 720
            bitsPerSecond >= 7500000 -> 1080
            else -> height
        }
        return minOf(cap,target)
    }

    fun countdown(remaining: Long, speed: Float): Int? =
        if (remaining in 1L..(12000 * speed).toLong() && speed > 0)
            kotlin.math.ceil(remaining / (1000.0 * speed)).toInt() else null

    fun thumbnail(position: Long, count: Int) =
        (position.coerceAtLeast(0L) / 10000).toInt().coerceAtMost((count - 1).coerceAtLeast(0))

    fun lowerQuality(height: Int, stalls: Int, waitMs: Long): Int {
        if (stalls < 2 && waitMs < 3500) return height
        return when (height) {
            1080 -> 480
            480 -> 240
            else -> height
        }
    }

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
