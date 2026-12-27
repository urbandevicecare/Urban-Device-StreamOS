package com.youtubetv.web

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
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
import java.net.URL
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
    private const val CACHE_KEY_PREFIX = "card_v1_"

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
        if (srcWidth >= 480 && aspect >= 1.38f) {
            return ArtworkLayoutMode.LANDSCAPE_BLEED
        }
        val normalizedKind = kind.trim().lowercase()
        val isSquareishBroadcastArt =
            (normalizedKind == "sports" || normalizedKind == "live_tv") && aspect in 0.72f..1.37f
        if (srcWidth < 420 || srcHeight < 300 || isSquareishBroadcastArt) {
            return ArtworkLayoutMode.CONTAINED_BADGE
        }
        return ArtworkLayoutMode.PORTRAIT_POSTER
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
        val synopsisLine = if (synopsisCandidate.length > 130) {
            synopsisCandidate.take(129).trimEnd() + "…"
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
        baseUrl: String = TvLauncherManager.DEFAULT_PROD_STREAMOS_URL
    ): Uri {
        val hdUrl = upgradeToHdArtworkUrl(rawImageUrl, baseUrl)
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

            val srcBitmap = if (hdUrl.startsWith("http")) downloadBitmap(hdUrl) else null
            val rendered = renderCompositeBitmap(
                srcBitmap = srcBitmap,
                copy = copy,
                kind = kind,
                isLive = isLive,
                progressRatio = progressRatio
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
                if (srcBitmap != null && !srcBitmap.isRecycled) {
                    srcBitmap.recycle()
                }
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
        progressRatio: Float
    ): Bitmap {
        val out = Bitmap.createBitmap(CARD_WIDTH, CARD_HEIGHT, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(out)
        val normalizedKind = kind.trim().lowercase()
        val isSports = normalizedKind == "sports"
        val layoutMode = if (srcBitmap != null) {
            classifyArtworkLayout(srcBitmap.width, srcBitmap.height, normalizedKind)
        } else {
            ArtworkLayoutMode.CONTAINED_BADGE
        }

        when (layoutMode) {
            ArtworkLayoutMode.LANDSCAPE_BLEED -> {
                if (srcBitmap != null) {
                    drawLandscapeBleed(canvas, srcBitmap)
                }
            }
            ArtworkLayoutMode.PORTRAIT_POSTER -> {
                if (srcBitmap != null) {
                    drawPortraitPosterLayout(canvas, srcBitmap)
                }
            }
            ArtworkLayoutMode.CONTAINED_BADGE -> {
                drawContainedBadgeLayout(canvas, srcBitmap, isSports)
            }
        }

        val leftX = 56f
        val maxTextWidth = if (layoutMode == ArtworkLayoutMode.LANDSCAPE_BLEED) 1120 else 840

        drawTopBadges(
            canvas = canvas,
            leftX = leftX,
            topY = 48f,
            copy = copy,
            isLive = isLive,
            isContinuing = progressRatio in 0.01f..0.95f
        )

        drawBottomCopy(
            canvas = canvas,
            leftX = leftX,
            bottomAnchorY = 666f,
            maxTextWidth = maxTextWidth,
            copy = copy,
            isSports = isSports
        )

        if (progressRatio in 0.01f..0.95f) {
            drawProgressBar(canvas, progressRatio)
        }

        return out
    }

    private fun drawLandscapeBleed(canvas: Canvas, src: Bitmap) {
        val scale = max(CARD_WIDTH.toFloat() / src.width, CARD_HEIGHT.toFloat() / src.height)
        val drawW = src.width * scale
        val drawH = src.height * scale
        val left = (CARD_WIDTH - drawW) * 0.5f
        // Slight top bias keeps faces/heads visible on landscape stills
        val top = (CARD_HEIGHT - drawH) * 0.35f
        val dst = RectF(left, top, left + drawW, top + drawH)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
        canvas.drawBitmap(src, null, dst, paint)

        val bottomScrim = Paint().apply {
            shader = LinearGradient(
                0f, 180f, 0f, CARD_HEIGHT.toFloat(),
                intArrayOf(0x00080A10, 0x88080A10.toInt(), 0xEE080A10.toInt()),
                floatArrayOf(0f, 0.52f, 1f),
                Shader.TileMode.CLAMP
            )
        }
        canvas.drawRect(0f, 180f, CARD_WIDTH.toFloat(), CARD_HEIGHT.toFloat(), bottomScrim)

        val leftVignette = Paint().apply {
            shader = LinearGradient(
                0f, 0f, 820f, 0f,
                intArrayOf(0xCC080A10.toInt(), 0x44080A10, 0x00080A10),
                floatArrayOf(0f, 0.55f, 1f),
                Shader.TileMode.CLAMP
            )
        }
        canvas.drawRect(0f, 0f, 820f, CARD_HEIGHT.toFloat(), leftVignette)

        val topVignette = Paint().apply {
            shader = LinearGradient(
                0f, 0f, 0f, 140f,
                0x88080A10.toInt(),
                0x00080A10,
                Shader.TileMode.CLAMP
            )
        }
        canvas.drawRect(0f, 0f, CARD_WIDTH.toFloat(), 140f, topVignette)
    }

    private fun drawPortraitPosterLayout(canvas: Canvas, src: Bitmap) {
        // Soft ambient blur approximation by downscaling then bilinearly upscaling
        val tiny = Bitmap.createScaledBitmap(src, 64, 36, true)
        val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { isFilterBitmap = true }
        canvas.drawBitmap(
            tiny,
            Rect(0, 0, tiny.width, tiny.height),
            RectF(0f, 0f, CARD_WIDTH.toFloat(), CARD_HEIGHT.toFloat()),
            bgPaint
        )
        if (tiny !== src && !tiny.isRecycled) {
            tiny.recycle()
        }
        canvas.drawColor(0xBF090C14.toInt())

        // Soft directional darkening behind left-aligned typography
        val scrim = Paint().apply {
            shader = LinearGradient(
                0f, 0f, 940f, 0f,
                intArrayOf(0xDC080A10.toInt(), 0xAA080A10.toInt(), 0x22080A10),
                floatArrayOf(0f, 0.65f, 1f),
                Shader.TileMode.CLAMP
            )
        }
        canvas.drawRect(0f, 0f, CARD_WIDTH.toFloat(), CARD_HEIGHT.toFloat(), scrim)

        val posterTop = 48f
        val posterBottom = 672f
        val posterRight = 1216f
        val maxPosterH = posterBottom - posterTop
        val maxPosterW = 460f
        val aspect = src.width.toFloat() / src.height.toFloat()
        var drawW = maxPosterH * aspect
        var drawH = maxPosterH
        if (drawW > maxPosterW) {
            drawW = maxPosterW
            drawH = drawW / aspect
        }
        val posterLeft = posterRight - drawW
        val adjustedTop = posterTop + (maxPosterH - drawH) * 0.5f
        val posterRect = RectF(posterLeft, adjustedTop, posterRight, adjustedTop + drawH)
        val radius = 20f

        val shadowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = 0x66000000
        }
        val shadowRect = RectF(posterRect).apply { offset(0f, 8f) }
        canvas.drawRoundRect(shadowRect, radius, radius, shadowPaint)

        canvas.save()
        val clipPath = Path().apply {
            addRoundRect(posterRect, radius, radius, Path.Direction.CW)
        }
        canvas.clipPath(clipPath)
        val posterPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
        canvas.drawBitmap(src, null, posterRect, posterPaint)
        canvas.restore()

        val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 2f
            color = 0x33FFFFFF
        }
        canvas.drawRoundRect(posterRect, radius, radius, borderPaint)
    }

    private fun drawContainedBadgeLayout(canvas: Canvas, src: Bitmap?, isSports: Boolean) {
        val colors = if (isSports) {
            intArrayOf(
                Color.parseColor("#0A192F"),
                Color.parseColor("#09201B"),
                Color.parseColor("#07090E")
            )
        } else {
            intArrayOf(
                Color.parseColor("#10172A"),
                Color.parseColor("#0C1220"),
                Color.parseColor("#090B12")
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

        // Subtle studio diagonal glow
        val glowPaint = Paint().apply {
            shader = LinearGradient(
                760f, 0f, CARD_WIDTH.toFloat(), 500f,
                if (isSports) 0x3310B981 else 0x2E38BDF8,
                0x00000000,
                Shader.TileMode.CLAMP
            )
        }
        canvas.drawRect(760f, 0f, CARD_WIDTH.toFloat(), CARD_HEIGHT.toFloat(), glowPaint)

        val glassRect = RectF(940f, 150f, 1210f, 420f)
        val glassFill = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0x22FFFFFF }
        val glassStroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 2f
            color = 0x38FFFFFF
        }
        canvas.drawRoundRect(glassRect, 28f, 28f, glassFill)
        canvas.drawRoundRect(glassRect, 28f, 28f, glassStroke)

        if (src != null && src.width > 0 && src.height > 0) {
            val maxLogo = 230f
            val scale = min(maxLogo / src.width, maxLogo / src.height)
            val drawW = src.width * scale
            val drawH = src.height * scale
            val cx = glassRect.centerX()
            val cy = glassRect.centerY()
            val dst = RectF(cx - drawW * 0.5f, cy - drawH * 0.5f, cx + drawW * 0.5f, cy + drawH * 0.5f)
            val logoPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
            canvas.drawBitmap(src, null, dst, logoPaint)
        } else {
            val fallbackLabel = if (isSports) "LIVE" else "TV"
            val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = 0xCCFFFFFF.toInt()
                textSize = 54f
                typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
                textAlign = Paint.Align.CENTER
            }
            val fm = labelPaint.fontMetrics
            val baseline = glassRect.centerY() - (fm.ascent + fm.descent) * 0.5f
            canvas.drawText(fallbackLabel, glassRect.centerX(), baseline, labelPaint)
        }
    }

    private fun drawTopBadges(
        canvas: Canvas,
        leftX: Float,
        topY: Float,
        copy: CardOverlayCopy,
        isLive: Boolean,
        isContinuing: Boolean
    ) {
        val pillHeight = 42f
        val padH = 18f
        val badgeTextPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = 21f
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
        canvas.drawRoundRect(badgeRect, 21f, 21f, badgeBg)

        if (!isLive && !isContinuing) {
            val border = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                strokeWidth = 1.5f
                color = 0x44FFFFFF
            }
            canvas.drawRoundRect(badgeRect, 21f, 21f, border)
        }

        val fm = badgeTextPaint.fontMetrics
        val baseline = badgeRect.centerY() - (fm.ascent + fm.descent) * 0.5f
        canvas.drawText(copy.badgeText, badgeRect.left + padH, baseline, badgeTextPaint)

        if (copy.yearRatingChip.isNotEmpty()) {
            val chipPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = 0xE6FFFFFF.toInt()
                textSize = 20f
                typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            }
            val chipW = chipPaint.measureText(copy.yearRatingChip)
            val chipLeft = badgeRect.right + 12f
            val chipRect = RectF(chipLeft, topY, chipLeft + chipW + 28f, topY + pillHeight)
            val chipBg = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xAA11151F.toInt() }
            val chipBorder = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                strokeWidth = 1.5f
                color = 0x33FFFFFF
            }
            canvas.drawRoundRect(chipRect, 21f, 21f, chipBg)
            canvas.drawRoundRect(chipRect, 21f, 21f, chipBorder)
            val cfm = chipPaint.fontMetrics
            val cBaseline = chipRect.centerY() - (cfm.ascent + cfm.descent) * 0.5f
            canvas.drawText(copy.yearRatingChip, chipRect.left + 14f, cBaseline, chipPaint)
        }
    }

    private fun drawBottomCopy(
        canvas: Canvas,
        leftX: Float,
        bottomAnchorY: Float,
        maxTextWidth: Int,
        copy: CardOverlayCopy,
        isSports: Boolean
    ) {
        val synopsisLayout = if (copy.synopsisLine.isNotEmpty()) {
            val synopsisPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
                color = Color.parseColor("#D8E0EC")
                textSize = 21f
                typeface = Typeface.create(Typeface.DEFAULT, Typeface.NORMAL)
                setShadowLayer(4f, 0f, 1.5f, 0xCC000000.toInt())
            }
            buildStaticLayout(copy.synopsisLine, synopsisPaint, maxTextWidth, maxLines = 2, lineSpacingMult = 1.22f)
        } else {
            null
        }

        val metaLayout = if (copy.metaLine.isNotEmpty()) {
            val metaPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
                color = if (isSports) Color.parseColor("#6EE7B7") else Color.parseColor("#7DD3FC")
                textSize = 25f
                typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
                setShadowLayer(4f, 0f, 1.5f, 0xCC000000.toInt())
            }
            buildStaticLayout(copy.metaLine, metaPaint, maxTextWidth, maxLines = 1, lineSpacingMult = 1.15f)
        } else {
            null
        }

        val titlePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = 44f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            setShadowLayer(6f, 0f, 2f, 0xDD000000.toInt())
        }
        val titleLayout = buildStaticLayout(copy.title, titlePaint, maxTextWidth, maxLines = 2, lineSpacingMult = 1.08f)

        var cursorY = bottomAnchorY
        if (synopsisLayout != null) {
            cursorY -= synopsisLayout.height
            drawLayoutAt(canvas, synopsisLayout, leftX, cursorY)
            cursorY -= 12f
        }
        if (metaLayout != null) {
            cursorY -= metaLayout.height
            drawLayoutAt(canvas, metaLayout, leftX, cursorY)
            cursorY -= 10f
        }
        cursorY -= titleLayout.height
        drawLayoutAt(canvas, titleLayout, leftX, cursorY)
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

    private fun downloadBitmap(imageUrl: String): Bitmap? {
        return try {
            val conn = (URL(imageUrl).openConnection() as? HttpURLConnection) ?: return null
            conn.requestMethod = "GET"
            conn.connectTimeout = HTTP_TIMEOUT_MS
            conn.readTimeout = HTTP_TIMEOUT_MS
            conn.instanceFollowRedirects = true
            conn.setRequestProperty("Accept", "image/jpeg,image/png,image/webp,*/*")
            conn.setRequestProperty("User-Agent", "StreamOS-AndroidTV/1.0")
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
                var sampleSize = 1
                while (bounds.outWidth / sampleSize > 1920 || bounds.outHeight / sampleSize > 1920) {
                    sampleSize *= 2
                }
                val decodeOpts = BitmapFactory.Options().apply {
                    inSampleSize = sampleSize
                    inPreferredConfig = Bitmap.Config.ARGB_8888
                }
                BitmapFactory.decodeByteArray(raw, 0, raw.size, decodeOpts)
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
