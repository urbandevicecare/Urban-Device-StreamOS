package com.youtubetv.web

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.net.Uri
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import android.util.Log
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Renders crisp 1280x720 (16:9 HD) composite JPEG cards for Android TV Home Launcher
 * and Play Next rows so users see show/match details, category badges, metadata,
 * synopsis text, and progress before selecting or hovering with the remote.
 */
object TvLauncherCardRenderer {

    private const val TAG = "TvLauncherCardRenderer"
    const val CARD_WIDTH = 1280
    const val CARD_HEIGHT = 720
    private const val JPEG_QUALITY = 92
    private const val MAX_CACHED_CARDS = 80
    private const val MIN_VALID_JPEG_BYTES = 1024L
    private const val HTTP_TIMEOUT_MS = 5000
    private const val MAX_IMAGE_DOWNLOAD_BYTES = 6 * 1024 * 1024
    private const val CACHE_KEY_PREFIX = "card_v4_"
    private const val FOOTBALL_FALLBACK_ASSET = "football-poster.jpg"

    fun clearLegacyCachedCards(context: Context) {
        try {
            val cardsDir = File(context.cacheDir, TvLauncherCardProvider.CARDS_DIR_NAME)
            val files = cardsDir.listFiles { file ->
                file.isFile && file.name.endsWith(".jpg") && !file.name.startsWith(CACHE_KEY_PREFIX)
            } ?: return
            for (file in files) {
                file.delete()
            }
        } catch (e: Exception) {
            Log.w(TAG, "Failed clearing legacy launcher cards: ${e.message}")
        }
    }

    private val TMDB_SIZE_REGEX = Regex("/t/p/(?:w92|w154|w185|w300|w342|w500|w780)/")
    private val YT_THUMB_REGEX = Regex(
        "^https?://(?:i|img)\\.ytimg\\.com/vi/([a-zA-Z0-9_-]{6,20})/(?:default|mqdefault|hqdefault|sddefault)\\.(?:jpg|webp)(?:\\?.*)?$",
        RegexOption.IGNORE_CASE
    )
    private val WHITESPACE_REGEX = Regex("\\s+")

    internal enum class ArtworkLayoutMode {
        LANDSCAPE_BLEED,
        PORTRAIT_POSTER,
        CONTAINED_BADGE
    }

    internal data class CardOverlayCopy(
        val badgeText: String,
        val yearRatingChip: String,
        val title: String,
        val metaLine: String,
        val synopsisLine: String
    )

    internal fun buildArtworkFallbackUrls(
        imageUrl: String,
        baseUrl: String = TvLauncherManager.DEFAULT_PROD_STREAMOS_URL
    ): List<String> {
        val trimmed = imageUrl.trim()
        if (trimmed.isEmpty()) return emptyList()
        val candidates = ArrayList<String>(3)
        candidates.add(trimmed)

        val uri = try {
            URI(trimmed)
        } catch (_: Exception) {
            null
        }
        val host = uri?.host?.lowercase()?.trimEnd('.')
        val rawPath = uri?.rawPath.orEmpty()
        if (host != null && (host == "luciferdonghua.in" || host.endsWith(".luciferdonghua.in")) && rawPath.isNotBlank()) {
            val photon = "https://i0.wp.com/$host$rawPath"
            if (!candidates.contains(photon)) {
                candidates.add(photon)
            }
        }
        val isHttp = trimmed.startsWith("http://", ignoreCase = true) || trimmed.startsWith("https://", ignoreCase = true)
        val alreadyProxied = trimmed.contains("/api/v1/image/proxy?", ignoreCase = true)
        if (isHttp && !alreadyProxied) {
            val cleanBase = baseUrl.trimEnd('/')
            if (cleanBase.isNotEmpty()) {
                val proxied = "$cleanBase/api/v1/image/proxy?url=${URLEncoder.encode(trimmed, "UTF-8")}"
                if (!candidates.contains(proxied)) {
                    candidates.add(proxied)
                }
            }
        }
        return candidates
    }

    internal fun upgradeToHdArtworkUrl(
        rawUrl: String,
        baseUrl: String = TvLauncherManager.DEFAULT_PROD_STREAMOS_URL
    ): String {
        val trimmed = rawUrl.trim()
        if (trimmed.isEmpty()) return ""
        val absolute = if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
            baseUrl.trimEnd('/') + trimmed
        } else {
            trimmed
        }
        val ytMatch = YT_THUMB_REGEX.matchEntire(absolute)
        if (ytMatch != null) {
            val videoId = ytMatch.groupValues[1]
            return "https://i.ytimg.com/vi/$videoId/hq720.jpg"
        }
        return if (absolute.contains("image.tmdb.org/t/p/")) {
            TMDB_SIZE_REGEX.replace(absolute, "/t/p/w1280/")
        } else {
            absolute
        }
    }

    internal fun classifyArtworkLayout(srcWidth: Int, srcHeight: Int, kind: String): ArtworkLayoutMode {
        if (srcWidth <= 0 || srcHeight <= 0) return ArtworkLayoutMode.CONTAINED_BADGE
        val aspect = srcWidth.toFloat() / srcHeight.toFloat()
        val normalizedKind = kind.trim().lowercase()
        val isSmallSquareStationLogo =
            normalizedKind == "live_tv" && srcWidth < 400 && aspect in 0.75f..1.35f
        if (isSmallSquareStationLogo) {
            return ArtworkLayoutMode.CONTAINED_BADGE
        }
        if (srcWidth >= 300 && srcHeight >= 220) {
            return ArtworkLayoutMode.LANDSCAPE_BLEED
        }
        return ArtworkLayoutMode.CONTAINED_BADGE
    }

    internal fun buildCardOverlayCopy(
        title: String,
        subtitle: String,
        description: String,
        kind: String,
        rating: String,
        year: Int,
        isLive: Boolean,
        progressRatio: Float = 0f
    ): CardOverlayCopy {
        val normalizedKind = kind.trim().lowercase()
        val cleanTitle = collapseWhitespace(title)
        val cleanSub = collapseWhitespace(subtitle)
        val cleanDesc = collapseWhitespace(description)
        val cleanRating = collapseWhitespace(rating).uppercase()
        val isContinuing = progressRatio in 0.01f..0.95f

        val badgeUsedRating: Boolean
        val badgeText = when {
            isContinuing -> {
                badgeUsedRating = false
                "CONTINUE WATCHING"
            }
            isLive && normalizedKind == "sports" -> {
                badgeUsedRating = false
                "LIVE FOOTBALL"
            }
            isLive -> {
                badgeUsedRating = false
                "LIVE TV"
            }
            cleanRating.isNotEmpty() && cleanRating != "HD" -> {
                badgeUsedRating = true
                cleanRating.take(22)
            }
            normalizedKind == "sports" -> {
                badgeUsedRating = false
                "FOOTBALL"
            }
            normalizedKind == "live_tv" -> {
                badgeUsedRating = false
                "ON TV"
            }
            normalizedKind == "series" -> {
                badgeUsedRating = false
                "SERIES"
            }
            else -> {
                badgeUsedRating = false
                "MOVIE"
            }
        }

        val chipParts = ArrayList<String>(2)
        if (year > 1900) {
            chipParts.add(year.toString())
        }
        if (!badgeUsedRating && cleanRating.isNotEmpty() && cleanRating != "HD" && cleanRating != badgeText) {
            chipParts.add(cleanRating.take(16))
        }
        val yearRatingChip = chipParts.joinToString(" • ")

        val metaLine = if (cleanSub.isNotEmpty()) {
            val yearStr = if (year > 1900) year.toString() else ""
            if (yearStr.isNotEmpty() && !cleanSub.contains(yearStr)) {
                "$cleanSub • $yearStr"
            } else {
                cleanSub
            }
        } else if (year > 1900) {
            year.toString()
        } else {
            ""
        }

        val synopsisCandidate = if (
            cleanDesc.isNotEmpty() &&
            !cleanDesc.equals(cleanSub, ignoreCase = true) &&
            !cleanDesc.equals(cleanTitle, ignoreCase = true)
        ) {
            cleanDesc
        } else {
            ""
        }
        val synopsisLine = if (synopsisCandidate.length > 140) {
            synopsisCandidate.take(139).trimEnd() + "…"
        } else {
            synopsisCandidate
        }

        return CardOverlayCopy(
            badgeText = badgeText,
            yearRatingChip = yearRatingChip,
            title = cleanTitle,
            metaLine = metaLine,
            synopsisLine = synopsisLine
        )
    }

    fun renderCardUri(
        context: Context,
        cardId: String,
        rawImageUrl: String,
        title: String,
        subtitle: String,
        description: String,
        kind: String,
        rating: String,
        year: Int,
        isLive: Boolean,
        progressRatio: Float = 0f,
        baseUrl: String = TvLauncherManager.DEFAULT_PROD_STREAMOS_URL,
        homeLogo: String = "",
        awayLogo: String = "",
        competitionLogo: String = "",
        channelLogo: String = ""
    ): Uri {
        val hdUrl = upgradeToHdArtworkUrl(rawImageUrl, baseUrl)
        val hdHomeLogo = upgradeToHdArtworkUrl(homeLogo, baseUrl)
        val hdAwayLogo = upgradeToHdArtworkUrl(awayLogo, baseUrl)
        val hdCompLogo = upgradeToHdArtworkUrl(competitionLogo, baseUrl)
        val hdChannelLogo = upgradeToHdArtworkUrl(channelLogo, baseUrl)
        val copy = buildCardOverlayCopy(
            title = title,
            subtitle = subtitle,
            description = description,
            kind = kind,
            rating = rating,
            year = year,
            isLive = isLive,
            progressRatio = progressRatio
        )
        val progressBucket = (progressRatio.coerceIn(0f, 1f) * 20f).roundToInt()
        val keyMaterial = listOf(
            cardId,
            hdUrl,
            hdHomeLogo,
            hdAwayLogo,
            hdCompLogo,
            hdChannelLogo,
            copy.badgeText,
            copy.yearRatingChip,
            copy.title,
            copy.metaLine,
            copy.synopsisLine,
            kind.trim().lowercase(),
            isLive.toString(),
            progressBucket.toString()
        ).joinToString("|")
        val fileName = CACHE_KEY_PREFIX + sha256Prefix(keyMaterial, 24) + ".jpg"

        return try {
            val cardsDir = File(context.cacheDir, TvLauncherCardProvider.CARDS_DIR_NAME)
            if (!cardsDir.exists()) {
                cardsDir.mkdirs()
            }
            val outFile = File(cardsDir, fileName)
            if (outFile.isFile && outFile.length() > MIN_VALID_JPEG_BYTES) {
                return TvLauncherCardProvider.buildCardUri(context.packageName, fileName)
            }

            val normalizedKind = kind.trim().lowercase()
            val isSports = normalizedKind == "sports"
            val isLiveTv = normalizedKind == "live_tv"
            val coverIsSameAsChannelLogo = isLiveTv && hdChannelLogo.isNotEmpty() && hdUrl == hdChannelLogo
            var srcBitmap = if (hdUrl.startsWith("http") && !coverIsSameAsChannelLogo) downloadBitmap(hdUrl, baseUrl) else null
            if (isSports && (srcBitmap == null || srcBitmap.height <= 0 || srcBitmap.width.toFloat() / srcBitmap.height.toFloat() < 1.25f)) {
                val fallbackFootball = loadAssetBitmap(context, FOOTBALL_FALLBACK_ASSET)
                if (fallbackFootball != null) {
                    if (srcBitmap != null && !srcBitmap.isRecycled) srcBitmap.recycle()
                    srcBitmap = fallbackFootball
                }
            }
            val channelLogoBitmap = if (isLiveTv && hdChannelLogo.startsWith("http")) downloadBitmap(hdChannelLogo, baseUrl) else null
            val homeLogoBitmap = if (isSports && hdHomeLogo.startsWith("http")) downloadBitmap(hdHomeLogo, baseUrl) else null
            val awayLogoBitmap = if (isSports && hdAwayLogo.startsWith("http")) downloadBitmap(hdAwayLogo, baseUrl) else null
            val compLogoBitmap = if (isSports && homeLogoBitmap == null && awayLogoBitmap == null && hdCompLogo.startsWith("http")) {
                downloadBitmap(hdCompLogo, baseUrl)
            } else {
                null
            }
            val rendered = renderCompositeBitmap(
                srcBitmap = srcBitmap,
                copy = copy,
                kind = kind,
                isLive = isLive,
                progressRatio = progressRatio,
                homeLogoBitmap = homeLogoBitmap,
                awayLogoBitmap = awayLogoBitmap,
                compLogoBitmap = compLogoBitmap,
                channelLogoBitmap = channelLogoBitmap
            )
            try {
                val tmpFile = File(cardsDir, "$fileName.tmp")
                FileOutputStream(tmpFile).use { fos ->
                    rendered.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, fos)
                    fos.flush()
                }
                if (tmpFile.length() > MIN_VALID_JPEG_BYTES) {
                    if (outFile.exists()) outFile.delete()
                    val renamed = tmpFile.renameTo(outFile)
                    if (!renamed) {
                        tmpFile.copyTo(outFile, overwrite = true)
                        tmpFile.delete()
                    }
                } else {
                    tmpFile.delete()
                }
            } finally {
                rendered.recycle()
                if (srcBitmap != null && !srcBitmap.isRecycled) srcBitmap.recycle()
                if (channelLogoBitmap != null && !channelLogoBitmap.isRecycled) channelLogoBitmap.recycle()
                if (homeLogoBitmap != null && !homeLogoBitmap.isRecycled) homeLogoBitmap.recycle()
                if (awayLogoBitmap != null && !awayLogoBitmap.isRecycled) awayLogoBitmap.recycle()
                if (compLogoBitmap != null && !compLogoBitmap.isRecycled) compLogoBitmap.recycle()
            }

            if (outFile.isFile && outFile.length() > MIN_VALID_JPEG_BYTES) {
                pruneOldCards(cardsDir)
                TvLauncherCardProvider.buildCardUri(context.packageName, fileName)
            } else {
                fallbackUri(hdUrl)
            }
        } catch (e: Exception) {
            Log.w(TAG, "Card render failed for $cardId: ${e.message}")
            fallbackUri(hdUrl)
        }
    }

    private fun fallbackUri(hdUrl: String): Uri {
        return if (hdUrl.isNotBlank()) Uri.parse(hdUrl) else Uri.EMPTY
    }

    private fun renderCompositeBitmap(
        srcBitmap: Bitmap?,
        copy: CardOverlayCopy,
        kind: String,
        isLive: Boolean,
        progressRatio: Float,
        homeLogoBitmap: Bitmap? = null,
        awayLogoBitmap: Bitmap? = null,
        compLogoBitmap: Bitmap? = null,
        channelLogoBitmap: Bitmap? = null
    ): Bitmap {
        val out = Bitmap.createBitmap(CARD_WIDTH, CARD_HEIGHT, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(out)
        val normalizedKind = kind.trim().lowercase()
        val isSports = normalizedKind == "sports"

        if (srcBitmap != null && srcBitmap.width > 0 && srcBitmap.height > 0) {
            // Always cover the entire 1280x720 rectangular card edge-to-edge
            drawLandscapeBleed(canvas, srcBitmap)
        } else {
            drawContainedBadgeLayout(canvas, null, isSports)
        }

        val leftX = 52f
        val maxTextWidth = CARD_WIDTH - 104

        if (channelLogoBitmap != null) {
            drawTopLeftChannelLiveBadge(
                canvas = canvas,
                leftX = leftX,
                topY = 42f,
                channelLogoBitmap = channelLogoBitmap,
                isLive = isLive,
                badgeText = copy.badgeText
            )
        } else {
            drawTopBadges(
                canvas = canvas,
                leftX = leftX,
                topY = 42f,
                copy = copy,
                isLive = isLive,
                isContinuing = progressRatio in 0.01f..0.95f
            )
        }

        drawBottomCopy(
            canvas = canvas,
            leftX = leftX,
            bottomAnchorY = 674f,
            maxTextWidth = maxTextWidth,
            copy = copy,
            isSports = isSports,
            homeLogoBitmap = homeLogoBitmap,
            awayLogoBitmap = awayLogoBitmap,
            compLogoBitmap = compLogoBitmap
        )

        if (progressRatio in 0.01f..0.95f) {
            drawProgressBar(canvas, progressRatio)
        }

        return out
    }

    private fun drawLandscapeBleed(canvas: Canvas, src: Bitmap) {
        val aspect = if (src.height > 0) src.width.toFloat() / src.height.toFloat() else 1.77f
        val scale = max(CARD_WIDTH.toFloat() / src.width, CARD_HEIGHT.toFloat() / src.height)
        val drawW = src.width * scale
        val drawH = src.height * scale
        val left = (CARD_WIDTH - drawW) * 0.5f
        // Keep faces/characters framed when center-cropping portrait posters or wide stills
        val topBias = if (aspect < 1.38f) 0.22f else 0.35f
        val top = (CARD_HEIGHT - drawH) * topBias
        val dst = RectF(left, top, left + drawW, top + drawH)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
        canvas.drawBitmap(src, null, dst, paint)

        val bottomScrim = Paint().apply {
            shader = LinearGradient(
                0f, 150f, 0f, CARD_HEIGHT.toFloat(),
                intArrayOf(0x00080A10, 0x99080A10.toInt(), 0xF2080A10.toInt()),
                floatArrayOf(0f, 0.48f, 1f),
                Shader.TileMode.CLAMP
            )
        }
        canvas.drawRect(0f, 150f, CARD_WIDTH.toFloat(), CARD_HEIGHT.toFloat(), bottomScrim)

        val leftVignette = Paint().apply {
            shader = LinearGradient(
                0f, 0f, 920f, 0f,
                intArrayOf(0xD8080A10.toInt(), 0x66080A10, 0x00080A10),
                floatArrayOf(0f, 0.56f, 1f),
                Shader.TileMode.CLAMP
            )
        }
        canvas.drawRect(0f, 0f, 920f, CARD_HEIGHT.toFloat(), leftVignette)

        val topVignette = Paint().apply {
            shader = LinearGradient(
                0f, 0f, 0f, 150f,
                0x99080A10.toInt(),
                0x00080A10,
                Shader.TileMode.CLAMP
            )
        }
        canvas.drawRect(0f, 0f, CARD_WIDTH.toFloat(), 150f, topVignette)
    }

    private fun drawContainedBadgeLayout(canvas: Canvas, _unused: Bitmap?, isSports: Boolean) {
        val colors = if (isSports) {
            intArrayOf(
                Color.parseColor("#0A1E36"),
                Color.parseColor("#0B241E"),
                Color.parseColor("#06080D")
            )
        } else {
            intArrayOf(
                Color.parseColor("#16213B"),
                Color.parseColor("#0E1528"),
                Color.parseColor("#070A11")
            )
        }
        val bgPaint = Paint().apply {
            shader = LinearGradient(
                0f, 0f, CARD_WIDTH.toFloat(), CARD_HEIGHT.toFloat(),
                colors,
                floatArrayOf(0f, 0.52f, 1f),
                Shader.TileMode.CLAMP
            )
        }
        canvas.drawRect(0f, 0f, CARD_WIDTH.toFloat(), CARD_HEIGHT.toFloat(), bgPaint)

        val glowPaint = Paint().apply {
            shader = LinearGradient(
                640f, 0f, CARD_WIDTH.toFloat(), 540f,
                if (isSports) 0x4410B981 else 0x3E38BDF8,
                0x00000000,
                Shader.TileMode.CLAMP
            )
        }
        canvas.drawRect(640f, 0f, CARD_WIDTH.toFloat(), CARD_HEIGHT.toFloat(), glowPaint)
    }

    private fun drawTopLeftChannelLiveBadge(
        canvas: Canvas,
        leftX: Float,
        topY: Float,
        channelLogoBitmap: Bitmap,
        isLive: Boolean,
        badgeText: String
    ) {
        val pillH = 68f
        val padH = 18f
        val logoMaxW = 96f
        val logoMaxH = 44f
        val logoScale = min(logoMaxW / channelLogoBitmap.width.coerceAtLeast(1), logoMaxH / channelLogoBitmap.height.coerceAtLeast(1))
        val logoW = channelLogoBitmap.width * logoScale
        val logoH = channelLogoBitmap.height * logoScale

        val label = if (isLive) "LIVE" else badgeText.ifBlank { "TV" }.take(16)
        val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = if (isLive) Color.parseColor("#86EFAC") else 0xEEFFFFFF.toInt()
            textSize = 32f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            letterSpacing = 0.05f
        }
        val labelW = labelPaint.measureText(label)
        val dotSpace = if (isLive) 32f else 0f
        val pillW = padH + logoW + 18f + dotSpace + labelW + padH
        val pillRect = RectF(leftX, topY, leftX + pillW, topY + pillH)

        val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xCC0A0D14.toInt() }
        val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 2f
            color = 0x3DFFFFFF
        }
        canvas.drawRoundRect(pillRect, 18f, 18f, bgPaint)
        canvas.drawRoundRect(pillRect, 18f, 18f, borderPaint)

        val logoDst = RectF(
            leftX + padH,
            pillRect.centerY() - logoH * 0.5f,
            leftX + padH + logoW,
            pillRect.centerY() + logoH * 0.5f
        )
        val logoPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
        canvas.drawBitmap(channelLogoBitmap, null, logoDst, logoPaint)

        var cursorX = logoDst.right + 18f
        if (isLive) {
            val haloPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0x5522C55E }
            val dotPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.parseColor("#22C55E") }
            val dotCx = cursorX + 10f
            val dotCy = pillRect.centerY()
            canvas.drawCircle(dotCx, dotCy, 15f, haloPaint)
            canvas.drawCircle(dotCx, dotCy, 10f, dotPaint)
            cursorX += dotSpace
        }
        val fm = labelPaint.fontMetrics
        val baseline = pillRect.centerY() - (fm.ascent + fm.descent) * 0.5f
        canvas.drawText(label, cursorX, baseline, labelPaint)
    }

    private fun drawTopBadges(
        canvas: Canvas,
        leftX: Float,
        topY: Float,
        copy: CardOverlayCopy,
        isLive: Boolean,
        isContinuing: Boolean
    ) {
        val pillHeight = 60f
        val padH = 24f
        val badgeTextPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = 34f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            letterSpacing = 0.04f
        }
        val badgeTextW = badgeTextPaint.measureText(copy.badgeText)
        val badgeRect = RectF(leftX, topY, leftX + badgeTextW + padH * 2f, topY + pillHeight)

        val badgeBg = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = when {
                isLive -> Color.parseColor("#E50914")
                isContinuing -> Color.parseColor("#1D4ED8")
                else -> 0xCC161B26.toInt()
            }
        }
        canvas.drawRoundRect(badgeRect, 30f, 30f, badgeBg)

        if (!isLive && !isContinuing) {
            val border = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                strokeWidth = 2f
                color = 0x44FFFFFF
            }
            canvas.drawRoundRect(badgeRect, 30f, 30f, border)
        }

        val fm = badgeTextPaint.fontMetrics
        val baseline = badgeRect.centerY() - (fm.ascent + fm.descent) * 0.5f
        canvas.drawText(copy.badgeText, badgeRect.left + padH, baseline, badgeTextPaint)

        if (copy.yearRatingChip.isNotEmpty()) {
            val chipPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = 0xEEFFFFFF.toInt()
                textSize = 30f
                typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            }
            val chipW = chipPaint.measureText(copy.yearRatingChip)
            val chipLeft = badgeRect.right + 16f
            val chipRect = RectF(chipLeft, topY, chipLeft + chipW + 36f, topY + pillHeight)
            val chipBg = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xBB11151F.toInt() }
            val chipBorder = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                strokeWidth = 2f
                color = 0x38FFFFFF
            }
            canvas.drawRoundRect(chipRect, 30f, 30f, chipBg)
            canvas.drawRoundRect(chipRect, 30f, 30f, chipBorder)
            val cfm = chipPaint.fontMetrics
            val cBaseline = chipRect.centerY() - (cfm.ascent + cfm.descent) * 0.5f
            canvas.drawText(copy.yearRatingChip, chipRect.left + 18f, cBaseline, chipPaint)
        }
    }

    private fun drawCrestCircle(canvas: Canvas, bitmap: Bitmap, cx: Float, cy: Float, diameter: Float) {
        val radius = diameter * 0.5f
        val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0x990C1018.toInt() }
        val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 2.5f
            color = 0x55FFFFFF
        }
        canvas.drawCircle(cx, cy, radius, bgPaint)
        val innerMax = diameter * 0.72f
        val scale = min(innerMax / bitmap.width.coerceAtLeast(1), innerMax / bitmap.height.coerceAtLeast(1))
        val drawW = bitmap.width * scale
        val drawH = bitmap.height * scale
        val dst = RectF(cx - drawW * 0.5f, cy - drawH * 0.5f, cx + drawW * 0.5f, cy + drawH * 0.5f)
        val logoPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
        canvas.drawBitmap(bitmap, null, dst, logoPaint)
        canvas.drawCircle(cx, cy, radius, borderPaint)
    }

    private fun drawBottomCopy(
        canvas: Canvas,
        leftX: Float,
        bottomAnchorY: Float,
        maxTextWidth: Int,
        copy: CardOverlayCopy,
        isSports: Boolean,
        homeLogoBitmap: Bitmap? = null,
        awayLogoBitmap: Bitmap? = null,
        compLogoBitmap: Bitmap? = null
    ) {
        val synopsisLayout = if (copy.synopsisLine.isNotEmpty()) {
            val synopsisPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.parseColor("#F1F5F9")
                textSize = 38f
                typeface = Typeface.create(Typeface.DEFAULT, Typeface.NORMAL)
                setShadowLayer(8f, 0f, 2.5f, 0xEE000000.toInt())
            }
            buildStaticLayout(copy.synopsisLine, synopsisPaint, maxTextWidth, maxLines = 2, lineSpacingMult = 1.14f)
        } else {
            null
        }

        val metaLayout = if (copy.metaLine.isNotEmpty()) {
            val metaPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
                color = if (isSports) Color.parseColor("#6EE7B7") else Color.parseColor("#7DD3FC")
                textSize = 42f
                typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
                setShadowLayer(8f, 0f, 2.5f, 0xEE000000.toInt())
            }
            buildStaticLayout(copy.metaLine, metaPaint, maxTextWidth, maxLines = 1, lineSpacingMult = 1.08f)
        } else {
            null
        }

        val titlePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = 82f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            setShadowLayer(10f, 0f, 3f, 0xF5000000.toInt())
        }
        val titleLayout = buildStaticLayout(copy.title, titlePaint, maxTextWidth, maxLines = 2, lineSpacingMult = 1.04f)

        var cursorY = bottomAnchorY
        if (synopsisLayout != null) {
            cursorY -= synopsisLayout.height
            drawLayoutAt(canvas, synopsisLayout, leftX, cursorY)
            cursorY -= 14f
        }
        if (metaLayout != null) {
            cursorY -= metaLayout.height
            drawLayoutAt(canvas, metaLayout, leftX, cursorY)
            cursorY -= 12f
        }
        cursorY -= titleLayout.height
        drawLayoutAt(canvas, titleLayout, leftX, cursorY)

        if (isSports && (homeLogoBitmap != null || awayLogoBitmap != null || compLogoBitmap != null)) {
            val crestSize = 104f
            val cy = cursorY - 18f - crestSize * 0.5f
            if (homeLogoBitmap != null || awayLogoBitmap != null) {
                var cx = leftX + crestSize * 0.5f
                if (homeLogoBitmap != null) {
                    drawCrestCircle(canvas, homeLogoBitmap, cx, cy, crestSize)
                    cx += crestSize * 0.5f + 22f
                }
                if (homeLogoBitmap != null && awayLogoBitmap != null) {
                    val vsPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                        color = 0xF2FFFFFF.toInt()
                        textSize = 32f
                        typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
                        textAlign = Paint.Align.CENTER
                        setShadowLayer(6f, 0f, 2f, 0xDD000000.toInt())
                    }
                    val vfm = vsPaint.fontMetrics
                    val vBaseline = cy - (vfm.ascent + vfm.descent) * 0.5f
                    val vsW = vsPaint.measureText("VS")
                    canvas.drawText("VS", cx + vsW * 0.5f, vBaseline, vsPaint)
                    cx += vsW + 22f + crestSize * 0.5f
                } else if (homeLogoBitmap == null) {
                    cx = leftX + crestSize * 0.5f
                }
                if (awayLogoBitmap != null) {
                    drawCrestCircle(canvas, awayLogoBitmap, cx, cy, crestSize)
                }
            } else if (compLogoBitmap != null) {
                drawCrestCircle(canvas, compLogoBitmap, leftX + crestSize * 0.5f, cy, crestSize)
            }
        }
    }

    private fun loadAssetBitmap(context: Context, assetName: String): Bitmap? {
        return try {
            context.assets.open(assetName).use { input ->
                val opts = BitmapFactory.Options().apply {
                    inPreferredConfig = Bitmap.Config.ARGB_8888
                }
                BitmapFactory.decodeStream(input, null, opts)
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun buildStaticLayout(
        text: String,
        paint: TextPaint,
        width: Int,
        maxLines: Int,
        lineSpacingMult: Float
    ): StaticLayout {
        return StaticLayout.Builder.obtain(text, 0, text.length, paint, width)
            .setAlignment(Layout.Alignment.ALIGN_NORMAL)
            .setMaxLines(maxLines)
            .setEllipsize(TextUtils.TruncateAt.END)
            .setIncludePad(false)
            .setLineSpacing(0f, lineSpacingMult)
            .build()
    }

    private fun drawLayoutAt(canvas: Canvas, layout: StaticLayout, x: Float, y: Float) {
        canvas.save()
        canvas.translate(x, y)
        layout.draw(canvas)
        canvas.restore()
    }

    private fun drawProgressBar(canvas: Canvas, progressRatio: Float) {
        val ratio = progressRatio.coerceIn(0.01f, 0.99f)
        val top = 710f
        val bottom = CARD_HEIGHT.toFloat()
        val trackPaint = Paint().apply { color = 0x55FFFFFF }
        val fillPaint = Paint().apply { color = Color.parseColor("#E50914") }
        canvas.drawRect(0f, top, CARD_WIDTH.toFloat(), bottom, trackPaint)
        canvas.drawRect(0f, top, CARD_WIDTH * ratio, bottom, fillPaint)
    }

    private fun downloadBitmap(
        imageUrl: String,
        baseUrl: String = TvLauncherManager.DEFAULT_PROD_STREAMOS_URL
    ): Bitmap? {
        for (candidate in buildArtworkFallbackUrls(imageUrl, baseUrl)) {
            val bmp = downloadBitmapOnce(candidate)
            if (bmp != null) return bmp
        }
        return null
    }

    private fun downloadBitmapOnce(imageUrl: String): Bitmap? {
        return try {
            val conn = (URL(imageUrl).openConnection() as? HttpURLConnection) ?: return null
            conn.requestMethod = "GET"
            conn.connectTimeout = HTTP_TIMEOUT_MS
            conn.readTimeout = HTTP_TIMEOUT_MS
            conn.instanceFollowRedirects = true
            conn.setRequestProperty("Accept", "image/jpeg,image/png,*/*")
            conn.setRequestProperty("User-Agent", MainActivity.ANDROID_TV_USER_AGENT)
            try {
                val parsed = URI(imageUrl)
                val scheme = parsed.scheme
                val host = parsed.host
                if (!scheme.isNullOrBlank() && !host.isNullOrBlank()) {
                    conn.setRequestProperty("Referer", "$scheme://$host/")
                }
            } catch (_: Exception) {
            }
            try {
                if (conn.responseCode !in 200..299) return null
                val bytes = ByteArrayOutputStream()
                val buf = ByteArray(8192)
                var total = 0
                conn.inputStream.use { input ->
                    while (true) {
                        val read = input.read(buf)
                        if (read <= 0) break
                        total += read
                        if (total > MAX_IMAGE_DOWNLOAD_BYTES) return null
                        bytes.write(buf, 0, read)
                    }
                }
                val raw = bytes.toByteArray()
                if (raw.isEmpty()) return null
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(raw, 0, raw.size, bounds)
                if (bounds.outWidth <= 1 || bounds.outHeight <= 1) return null
                var sampleSize = 1
                while (bounds.outWidth / sampleSize > 1920 || bounds.outHeight / sampleSize > 1920) {
                    sampleSize *= 2
                }
                val decodeOpts = BitmapFactory.Options().apply {
                    inSampleSize = sampleSize
                    inPreferredConfig = Bitmap.Config.ARGB_8888
                }
                val decoded = BitmapFactory.decodeByteArray(raw, 0, raw.size, decodeOpts)
                if (decoded != null && (decoded.width <= 1 || decoded.height <= 1)) {
                    decoded.recycle()
                    null
                } else {
                    decoded
                }
            } finally {
                conn.disconnect()
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun pruneOldCards(cardsDir: File) {
        val files = cardsDir.listFiles { file ->
            file.isFile && file.name.endsWith(".jpg")
        } ?: return
        if (files.size <= MAX_CACHED_CARDS) return
        val sorted = files.sortedBy { it.lastModified() }
        val toDelete = sorted.size - MAX_CACHED_CARDS
        for (i in 0 until toDelete) {
            sorted[i].delete()
        }
    }

    private fun collapseWhitespace(text: String): String {
        return text.trim().replace(WHITESPACE_REGEX, " ")
    }

    private fun sha256Prefix(input: String, hexLen: Int): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
        val sb = StringBuilder(digest.size * 2)
        for (b in digest) {
            val v = b.toInt() and 0xff
            sb.append("0123456789abcdef"[v ushr 4])
            sb.append("0123456789abcdef"[v and 0x0f])
        }
        return sb.substring(0, min(hexLen, sb.length))
    }
}
