package com.urbandevice.streamos

import android.annotation.SuppressLint
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.util.Log
import android.webkit.CookieManager
import androidx.tvprovider.media.tv.Channel
import androidx.tvprovider.media.tv.ChannelLogoUtils
import androidx.tvprovider.media.tv.PreviewProgram
import androidx.tvprovider.media.tv.TvContractCompat
import androidx.tvprovider.media.tv.WatchNextProgram
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.net.URLDecoder
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.TimeUnit

/**
 * Publishes StreamOS "On TV & Football • Live, Upcoming & Replays" preview channel
 * and Watch Next rows (in-progress Continue Watching, My List, and Trending Shows)
 * to the Android TV Launcher home screen, handles removal/dismissal broadcasts,
 * and validates launcher deep links.
 */
object TvLauncherManager {

    private const val TAG = "TvLauncherManager"
    private const val PREFS_NAME = "streamos_tv_prefs"
    private const val KEY_CHANNEL_ID = "tv_launcher_trending_channel_id"
    private const val KEY_DISMISSED_PREVIEW_IDS = "tv_launcher_dismissed_preview_ids"
    private const val KEY_DISMISSED_WATCH_NEXT_IDS = "tv_launcher_dismissed_watch_next_ids"
    private const val KEY_WATCHED_COMPLETED_IDS = "tv_launcher_watched_completed_ids"
    private const val KEY_LAST_SYNC_TS = "tv_launcher_last_sync_ts"
    private const val KEY_CARD_RENDER_VERSION = "tv_launcher_card_render_version"
    internal const val CARD_RENDER_SCHEMA_VERSION = 7
    private const val MAX_STORED_IDS = 200
    private const val MIN_THROTTLED_SYNC_MS = 15L * 60L * 1000L
    private const val CHANNEL_INTERNAL_PROVIDER_ID = "streamos_trending"
    const val CHANNEL_DISPLAY_NAME = "On TV & Football • Live, Upcoming & Replays"
    private const val CHANNEL_DESCRIPTION = "Live & Upcoming Football, Live TV Shows, Match Replays & Highlights"
    private const val WORK_PERIODIC_NAME = "streamos_tv_launcher_periodic"
    private const val WORK_IMMEDIATE_NAME = "streamos_tv_launcher_immediate"
    const val DEFAULT_PROD_STREAMOS_URL = "https://streamos.urbandevicecare.co.uk"

    data class LauncherCard(
        val id: String,
        val kind: String,
        val title: String,
        val subtitle: String,
        val description: String,
        val imageUrl: String,
        val deepLinkPath: String,
        val year: Int,
        val rating: String,
        val isLive: Boolean,
        val startTimeMs: Long = 0L,
        val endTimeMs: Long = 0L,
        val homeLogo: String = "",
        val awayLogo: String = "",
        val competitionLogo: String = "",
        val channelLogo: String = ""
    )

    data class LauncherFeedPayload(
        val channelTitle: String,
        val previewItems: List<LauncherCard>,
        val watchNextTrending: List<LauncherCard>,
        val watchNextMyList: List<LauncherCard>
    )

    internal fun buildDeepLinkUri(path: String): String {
        val cleanPath = if (path.startsWith("/") && !path.startsWith("//")) path else "/"
        val encoded = URLEncoder.encode(cleanPath, "UTF-8")
        return "streamos://open?path=$encoded"
    }

    internal fun extractDeepLinkPath(uriString: String?): String? {
        if (uriString.isNullOrBlank()) return null
        return try {
            val parsed = URI(uriString.trim())
            val schemeOk = "streamos".equals(parsed.scheme, ignoreCase = true)
            val hostOk = "open".equals(parsed.host, ignoreCase = true) ||
                "play".equals(parsed.host, ignoreCase = true)
            if (!schemeOk || !hostOk) {
                return null
            }
            val rawQuery = parsed.rawQuery ?: return "/"
            for (pair in rawQuery.split('&')) {
                val eq = pair.indexOf('=')
                if (eq <= 0) continue
                val key = URLDecoder.decode(pair.substring(0, eq), "UTF-8")
                if (key == "path") {
                    val decoded = URLDecoder.decode(pair.substring(eq + 1), "UTF-8").trim()
                    if (decoded.startsWith("/") && !decoded.startsWith("//") && !decoded.contains('\r') && !decoded.contains('\n')) {
                        return decoded
                    }
                    return null
                }
            }
            "/"
        } catch (_: Exception) {
            null
        }
    }

    private val UTC_CLOCK_RE = Regex("""\b\d{1,2}:\d{2}\s*UTC\b""", RegexOption.IGNORE_CASE)
    private val SCHEDULE_PART_RE = Regex(
        """(?i)(?:\bUTC\b|\bGMT\b|\b(?:today|tomorrow|mon|tue|wed|thu|fri|sat|sun)\b.*\d{1,2}:\d{2}|\b\d{1,2}:\d{2}(?:\s*[ap]m)?\b)"""
    )

    internal fun formatLocalizedScheduleLabel(
        startTimeMs: Long,
        isLive: Boolean,
        nowMs: Long = System.currentTimeMillis(),
        timeZone: TimeZone = TimeZone.getDefault(),
        locale: Locale = Locale.getDefault()
    ): String {
        if (isLive) return "LIVE"
        if (startTimeMs <= 0L) return ""
        val clockFmt = SimpleDateFormat("h:mm a", locale).apply { this.timeZone = timeZone }
        val localClock = clockFmt.format(Date(startTimeMs)).replace('\u202F', ' ').replace('\u00A0', ' ')
        val diffMins = ((startTimeMs - nowMs) / 60_000L).toInt()
        if (diffMins in 0..90) {
            return if (diffMins <= 2) "Starting • $localClock" else "In ${diffMins}m • $localClock"
        }
        val startCal = Calendar.getInstance(timeZone).apply { timeInMillis = startTimeMs }
        val nowCal = Calendar.getInstance(timeZone).apply { timeInMillis = nowMs }
        val sameDay = startCal.get(Calendar.YEAR) == nowCal.get(Calendar.YEAR) &&
            startCal.get(Calendar.DAY_OF_YEAR) == nowCal.get(Calendar.DAY_OF_YEAR)
        if (sameDay) return "Today • $localClock"

        val tomorrowCal = Calendar.getInstance(timeZone).apply {
            timeInMillis = nowMs
            add(Calendar.DAY_OF_YEAR, 1)
        }
        val isTomorrow = startCal.get(Calendar.YEAR) == tomorrowCal.get(Calendar.YEAR) &&
            startCal.get(Calendar.DAY_OF_YEAR) == tomorrowCal.get(Calendar.DAY_OF_YEAR)
        if (isTomorrow) return "Tomorrow • $localClock"

        val dayFmt = SimpleDateFormat("EEE", locale).apply { this.timeZone = timeZone }
        return "${dayFmt.format(Date(startTimeMs))} • $localClock"
    }

    internal fun localizeLauncherCard(
        card: LauncherCard,
        nowMs: Long = System.currentTimeMillis(),
        timeZone: TimeZone = TimeZone.getDefault(),
        locale: Locale = Locale.getDefault()
    ): LauncherCard {
        if (card.startTimeMs <= 0L) return card
        val localLabel = formatLocalizedScheduleLabel(card.startTimeMs, card.isLive, nowMs, timeZone, locale)
        if (localLabel.isBlank()) return card

        val clockFmt = SimpleDateFormat("h:mm a", locale).apply { this.timeZone = timeZone }
        val localClock = clockFmt.format(Date(card.startTimeMs)).replace('\u202F', ' ').replace('\u00A0', ' ')

        val keptParts = card.subtitle
            .split("•")
            .map { it.trim() }
            .filter { it.isNotEmpty() && !SCHEDULE_PART_RE.containsMatchIn(it) }
        val localizedSubtitle = if (keptParts.isNotEmpty()) {
            "${keptParts.joinToString(" • ")} • $localLabel"
        } else {
            localLabel
        }

        val localizedDesc = when {
            card.description.isBlank() -> ""
            card.description.trim().equals(card.subtitle.trim(), ignoreCase = true) -> localizedSubtitle
            UTC_CLOCK_RE.containsMatchIn(card.description) ->
                UTC_CLOCK_RE.replace(card.description, localClock).replace("UTC", "").trim()
            else -> card.description
        }

        return card.copy(subtitle = localizedSubtitle, description = localizedDesc)
    }

    internal fun filterVisibleCards(
        cards: List<LauncherCard>,
        dismissedIds: Set<String>,
        watchedIds: Set<String>,
        nowMs: Long = System.currentTimeMillis()
    ): List<LauncherCard> {
        if (cards.isEmpty()) return cards
        return cards.filter { card ->
            card.id !in dismissedIds &&
                card.id !in watchedIds &&
                (card.endTimeMs <= 0L || card.endTimeMs > nowMs)
        }
    }

    private fun parseCardArray(arr: JSONArray?): List<LauncherCard> {
        if (arr == null || arr.length() == 0) return emptyList()
        val list = ArrayList<LauncherCard>(arr.length())
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            val id = obj.optString("id", "").trim()
            val title = obj.optString("title", "").trim()
            val rawImage = obj.optString("imageUrl", "").ifBlank { obj.optString("posterUrl", "") }.trim()
            val imageUrl = TvLauncherCardRenderer.upgradeToHdArtworkUrl(rawImage)
            if (id.isEmpty() || title.isEmpty() || !imageUrl.startsWith("http")) continue
            val rawHomeLogo = obj.optString("homeLogo", "").trim()
            val rawAwayLogo = obj.optString("awayLogo", "").trim()
            val rawCompLogo = obj.optString("competitionLogo", "").trim()
            val rawChannelLogo = obj.optString("channelLogo", "").trim()
            val rawPath = obj.optString("deepLinkPath", "/").trim()
            val safePath = if (rawPath.startsWith("/") && !rawPath.startsWith("//")) rawPath else "/"
            list.add(
                LauncherCard(
                    id = id,
                    kind = obj.optString("kind", "movie").trim(),
                    title = title,
                    subtitle = obj.optString("subtitle", "").trim(),
                    description = obj.optString("description", "").trim(),
                    imageUrl = imageUrl,
                    deepLinkPath = safePath,
                    year = obj.optInt("year", 0),
                    rating = obj.optString("rating", "").trim(),
                    isLive = obj.optBoolean("isLive", false),
                    startTimeMs = obj.optLong("startTimeMs", 0L),
                    endTimeMs = obj.optLong("endTimeMs", 0L),
                    homeLogo = TvLauncherCardRenderer.upgradeToHdArtworkUrl(rawHomeLogo),
                    awayLogo = TvLauncherCardRenderer.upgradeToHdArtworkUrl(rawAwayLogo),
                    competitionLogo = TvLauncherCardRenderer.upgradeToHdArtworkUrl(rawCompLogo),
                    channelLogo = TvLauncherCardRenderer.upgradeToHdArtworkUrl(rawChannelLogo)
                )
            )
        }
        return list
    }

    internal fun parseLauncherFeedJson(rawJson: String): LauncherFeedPayload {
        if (rawJson.isBlank()) {
            return LauncherFeedPayload(CHANNEL_DISPLAY_NAME, emptyList(), emptyList(), emptyList())
        }
        return try {
            val root = JSONObject(rawJson)
            if (!root.optBoolean("ok", false)) {
                return LauncherFeedPayload(CHANNEL_DISPLAY_NAME, emptyList(), emptyList(), emptyList())
            }
            val title = root.optString("channelTitle", CHANNEL_DISPLAY_NAME).trim()
                .ifBlank { CHANNEL_DISPLAY_NAME }
            LauncherFeedPayload(
                channelTitle = title,
                previewItems = parseCardArray(root.optJSONArray("items")),
                watchNextTrending = parseCardArray(root.optJSONArray("watchNextTrending")),
                watchNextMyList = parseCardArray(root.optJSONArray("watchNextMyList"))
            )
        } catch (_: Exception) {
            LauncherFeedPayload(CHANNEL_DISPLAY_NAME, emptyList(), emptyList(), emptyList())
        }
    }

    internal fun parseTrendingFeedJson(rawJson: String): List<LauncherCard> {
        return parseLauncherFeedJson(rawJson).previewItems
    }

    private fun readIdSet(context: Context, key: String): MutableSet<String> {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getStringSet(key, null) ?: return LinkedHashSet()
        return LinkedHashSet(raw)
    }

    private fun saveIdSet(context: Context, key: String, ids: Set<String>) {
        val capped = if (ids.size > MAX_STORED_IDS) {
            ids.toList().takeLast(MAX_STORED_IDS).toSet()
        } else {
            HashSet(ids)
        }
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putStringSet(key, capped)
            .apply()
    }

    fun recordDismissedPreviewId(context: Context, internalId: String) {
        if (internalId.isBlank()) return
        val set = readIdSet(context, KEY_DISMISSED_PREVIEW_IDS)
        set.add(internalId)
        saveIdSet(context, KEY_DISMISSED_PREVIEW_IDS, set)
    }

    fun recordDismissedWatchNextId(context: Context, internalId: String) {
        if (internalId.isBlank()) return
        val set = readIdSet(context, KEY_DISMISSED_WATCH_NEXT_IDS)
        set.add(internalId)
        saveIdSet(context, KEY_DISMISSED_WATCH_NEXT_IDS, set)
    }

    fun clearDismissedWatchNextId(context: Context, internalId: String) {
        if (internalId.isBlank()) return
        val set = readIdSet(context, KEY_DISMISSED_WATCH_NEXT_IDS)
        if (set.remove(internalId)) {
            saveIdSet(context, KEY_DISMISSED_WATCH_NEXT_IDS, set)
        }
    }

    fun recordWatchedCompletedId(context: Context, internalId: String) {
        if (internalId.isBlank()) return
        val set = readIdSet(context, KEY_WATCHED_COMPLETED_IDS)
        set.add(internalId)
        saveIdSet(context, KEY_WATCHED_COMPLETED_IDS, set)
    }

    fun clearWatchedCompletedId(context: Context, internalId: String) {
        if (internalId.isBlank()) return
        val set = readIdSet(context, KEY_WATCHED_COMPLETED_IDS)
        if (set.remove(internalId)) {
            saveIdSet(context, KEY_WATCHED_COMPLETED_IDS, set)
        }
    }

    @SuppressLint("RestrictedApi")
    fun handlePreviewProgramDisabled(context: Context, programId: Long) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || programId <= 0L) return
        try {
            val uri = TvContractCompat.buildPreviewProgramUri(programId)
            val internalId = queryInternalProviderId(context, uri, TvContractCompat.PreviewPrograms.COLUMN_INTERNAL_PROVIDER_ID)
            if (!internalId.isNullOrBlank()) {
                recordDismissedPreviewId(context, internalId)
            }
            context.contentResolver.delete(uri, null, null)
        } catch (e: Exception) {
            Log.w(TAG, "Failed handling preview program dismissal: ${e.message}")
        }
    }

    @SuppressLint("RestrictedApi")
    fun handleWatchNextProgramDisabled(context: Context, programId: Long) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || programId <= 0L) return
        try {
            val uri = TvContractCompat.buildWatchNextProgramUri(programId)
            val internalId = queryInternalProviderId(context, uri, TvContractCompat.WatchNextPrograms.COLUMN_INTERNAL_PROVIDER_ID)
            if (!internalId.isNullOrBlank()) {
                recordDismissedWatchNextId(context, internalId)
            }
            context.contentResolver.delete(uri, null, null)
        } catch (e: Exception) {
            Log.w(TAG, "Failed handling watch next dismissal: ${e.message}")
        }
    }

    @SuppressLint("RestrictedApi")
    fun handlePreviewProgramAddedToWatchNext(context: Context, previewProgramId: Long, watchNextProgramId: Long) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        try {
            val internalId = if (watchNextProgramId > 0L) {
                queryInternalProviderId(
                    context,
                    TvContractCompat.buildWatchNextProgramUri(watchNextProgramId),
                    TvContractCompat.WatchNextPrograms.COLUMN_INTERNAL_PROVIDER_ID
                )
            } else {
                null
            } ?: if (previewProgramId > 0L) {
                queryInternalProviderId(
                    context,
                    TvContractCompat.buildPreviewProgramUri(previewProgramId),
                    TvContractCompat.PreviewPrograms.COLUMN_INTERNAL_PROVIDER_ID
                )
            } else {
                null
            }
            if (!internalId.isNullOrBlank()) {
                clearDismissedWatchNextId(context, internalId)
            }
        } catch (e: Exception) {
            Log.w(TAG, "Failed handling add-to-watch-next broadcast: ${e.message}")
        }
    }

    fun schedulePeriodicSync(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()
        val request = PeriodicWorkRequestBuilder<TvChannelSyncWorker>(30, TimeUnit.MINUTES)
            .setConstraints(constraints)
            .build()
        WorkManager.getInstance(context.applicationContext).enqueueUniquePeriodicWork(
            WORK_PERIODIC_NAME,
            ExistingPeriodicWorkPolicy.UPDATE,
            request
        )
    }

    private val TITLE_TAG_RE = Regex("""\([^)]*\)|\[[^\]]*]""")
    private val NON_ALNUM_RE = Regex("""[^a-z0-9]+""")

    internal fun normalizeLauncherTitleKey(title: String): String {
        val cleaned = TITLE_TAG_RE.replace(title, " ").lowercase(Locale.ROOT)
        return NON_ALNUM_RE.replace(cleaned, " ").trim()
    }

    internal fun deduplicateLauncherCards(
        cards: List<LauncherCard>,
        reservedIds: Set<String> = emptySet(),
        reservedTitleKeys: Set<String> = emptySet()
    ): List<LauncherCard> {
        if (cards.isEmpty()) return emptyList()
        val seenIds = HashSet<String>(reservedIds)
        val seenTitles = HashSet<String>(reservedTitleKeys)
        val out = ArrayList<LauncherCard>(cards.size)
        for (card in cards) {
            if (card.id.isBlank() || card.id in seenIds) continue
            val tKey = normalizeLauncherTitleKey(card.title)
            if (tKey.isNotEmpty() && tKey in seenTitles) continue
            seenIds.add(card.id)
            if (tKey.isNotEmpty()) seenTitles.add(tKey)
            out.add(card)
        }
        return out
    }

    internal fun buildFocusedDescription(card: LauncherCard): String {
        val sub = card.subtitle.trim()
        val desc = card.description.trim()
        val combined = when {
            sub.isNotEmpty() && desc.isNotEmpty() && !sub.equals(desc, ignoreCase = true) -> {
                if (desc.startsWith(sub, ignoreCase = true)) desc else "$sub — $desc"
            }
            desc.isNotEmpty() -> desc
            sub.isNotEmpty() -> sub
            else -> {
                val kindLabel = when (card.kind.lowercase(Locale.ROOT)) {
                    "movie" -> "Movie"
                    "sports" -> "Sports"
                    "live_tv" -> "Live TV"
                    else -> "Series"
                }
                val parts = ArrayList<String>(3)
                parts.add(kindLabel)
                if (card.year > 1900) parts.add(card.year.toString())
                if (card.rating.isNotBlank() && !card.rating.equals("MY LIST", ignoreCase = true)) {
                    parts.add(card.rating.trim())
                }
                parts.joinToString(" • ")
            }
        }
        return combined.take(200)
    }

    fun triggerThrottledSync(context: Context, minIntervalMs: Long = MIN_THROTTLED_SYNC_MS) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val renderVersion = prefs.getInt(KEY_CARD_RENDER_VERSION, 0)
        val lastSync = prefs.getLong(KEY_LAST_SYNC_TS, 0L)
        if (renderVersion < CARD_RENDER_SCHEMA_VERSION || System.currentTimeMillis() - lastSync >= minIntervalMs) {
            triggerImmediateSync(context)
        }
    }

    fun triggerImmediateSync(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()
        val request = OneTimeWorkRequestBuilder<TvChannelSyncWorker>()
            .setConstraints(constraints)
            .build()
        WorkManager.getInstance(context.applicationContext).enqueueUniqueWork(
            WORK_IMMEDIATE_NAME,
            ExistingWorkPolicy.REPLACE,
            request
        )
    }

    @SuppressLint("RestrictedApi")
    fun syncDefaultTrendingChannel(context: Context, configuredBaseUrl: String): Int {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return 0
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val renderVersion = prefs.getInt(KEY_CARD_RENDER_VERSION, 0)
        val forceReRender = renderVersion < CARD_RENDER_SCHEMA_VERSION
        if (forceReRender) {
            TvLauncherCardRenderer.clearLegacyCachedCards(context)
        }

        val rawBody = fetchTrendingFeed(configuredBaseUrl)
            ?: if (!configuredBaseUrl.equals(DEFAULT_PROD_STREAMOS_URL, ignoreCase = true)) {
                fetchTrendingFeed(DEFAULT_PROD_STREAMOS_URL)
            } else {
                null
            }
        val payload = parseLauncherFeedJson(rawBody.orEmpty())
        val dismissedPreview = readIdSet(context, KEY_DISMISSED_PREVIEW_IDS)
        val watchedIds = readIdSet(context, KEY_WATCHED_COMPLETED_IDS)
        val previewCards = deduplicateLauncherCards(
            filterVisibleCards(payload.previewItems, dismissedPreview, watchedIds)
        )

        var inserted = 0
        if (previewCards.isNotEmpty()) {
            val channelId = getOrCreateDefaultChannel(context)
            if (channelId > 0L) {
                inserted = try {
                    val channelProgramsUri = TvContractCompat.buildPreviewProgramsUriForChannel(channelId)
                    context.contentResolver.delete(channelProgramsUri, null, null)

                    var count = 0
                    val total = previewCards.size
                    previewCards.forEachIndexed { idx, rawCard ->
                        val card = localizeLauncherCard(rawCard)
                        val programType = when (card.kind) {
                            "sports", "live_tv" -> TvContractCompat.PreviewPrograms.TYPE_EVENT
                            "series" -> TvContractCompat.PreviewPrograms.TYPE_TV_SERIES
                            else -> TvContractCompat.PreviewPrograms.TYPE_MOVIE
                        }
                        val desc = buildFocusedDescription(card)
                        val posterUri = TvLauncherCardRenderer.renderCardUri(
                            context = context,
                            cardId = card.id,
                            rawImageUrl = card.imageUrl,
                            title = card.title,
                            subtitle = card.subtitle,
                            description = card.description,
                            kind = card.kind,
                            rating = card.rating,
                            year = card.year,
                            isLive = card.isLive,
                            homeLogo = card.homeLogo,
                            awayLogo = card.awayLogo,
                            competitionLogo = card.competitionLogo,
                            channelLogo = card.channelLogo
                        )
                        val builder = PreviewProgram.Builder()
                            .setChannelId(channelId)
                            .setType(programType)
                            .setTitle(card.title)
                            .setPosterArtUri(posterUri)
                            .setPosterArtAspectRatio(TvContractCompat.PreviewPrograms.ASPECT_RATIO_16_9)
                            .setIntentUri(Uri.parse(buildDeepLinkUri(card.deepLinkPath)))
                            .setInternalProviderId(card.id)
                            .setWeight(total - idx)
                            .setLive(card.isLive)

                        if (desc.isNotBlank()) {
                            builder.setDescription(desc)
                            builder.setLongDescription(desc)
                        }
                        if (card.kind == "sports") {
                            builder.setGenre("Football")
                        } else if (card.kind == "live_tv") {
                            builder.setGenre("Live TV")
                        }
                        if (card.year > 1900) {
                            builder.setReleaseDate(card.year.toString())
                        }
                        val insertedUri = context.contentResolver.insert(
                            TvContractCompat.PreviewPrograms.CONTENT_URI,
                            builder.build().toContentValues()
                        )
                        if (insertedUri != null) count++
                    }
                    count
                } catch (e: Exception) {
                    Log.w(TAG, "Failed to update Android TV preview programs: ${e.message}")
                    0
                }
            }
        }

        // Also keep Watch Next populated with My List + Trending Shows
        syncWatchNextFeed(context, payload.watchNextMyList, payload.watchNextTrending, forceReRender)
        prefs.edit()
            .putLong(KEY_LAST_SYNC_TS, System.currentTimeMillis())
            .putInt(KEY_CARD_RENDER_VERSION, CARD_RENDER_SCHEMA_VERSION)
            .apply()
        return inserted
    }

    @SuppressLint("RestrictedApi")
    private fun syncWatchNextFeed(
        context: Context,
        myListCards: List<LauncherCard>,
        trendingCards: List<LauncherCard>,
        forceReRender: Boolean = false
    ) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val dismissedWatchNext = readIdSet(context, KEY_DISMISSED_WATCH_NEXT_IDS)
        val watchedIds = readIdSet(context, KEY_WATCHED_COMPLETED_IDS)

        val visibleMyList = deduplicateLauncherCards(
            filterVisibleCards(myListCards, dismissedWatchNext, watchedIds)
        )
        val myListIdSet = visibleMyList.map { it.id }.toSet()
        val myListTitleKeys = visibleMyList.map { normalizeLauncherTitleKey(it.title) }.filter { it.isNotEmpty() }.toSet()
        val visibleTrending = deduplicateLauncherCards(
            filterVisibleCards(trendingCards, dismissedWatchNext, watchedIds),
            reservedIds = myListIdSet,
            reservedTitleKeys = myListTitleKeys
        ).take(6)

        val desiredIds = LinkedHashSet<String>()
        val desiredTitleKeys = LinkedHashSet<String>()
        visibleMyList.forEach {
            desiredIds.add(it.id)
            val tKey = normalizeLauncherTitleKey(it.title)
            if (tKey.isNotEmpty()) desiredTitleKeys.add(tKey)
        }
        visibleTrending.forEach {
            desiredIds.add(it.id)
            val tKey = normalizeLauncherTitleKey(it.title)
            if (tKey.isNotEmpty()) desiredTitleKeys.add(tKey)
        }

        val existing = queryAllWatchNextRows(context)
        val existingByTitle = HashMap<String, Pair<String, ExistingWatchNextRow>>(existing.size)
        for ((provId, row) in existing) {
            if (row.titleKey.isNotEmpty()) {
                val prev = existingByTitle[row.titleKey]
                if (prev == null || watchNextTypePriority(row.watchNextType) > watchNextTypePriority(prev.second.watchNextType)) {
                    existingByTitle[row.titleKey] = provId to row
                }
            }
        }
        val now = System.currentTimeMillis()
        val resolver = context.contentResolver

        try {
            // Upsert My List cards (WATCH_NEXT_TYPE_NEXT to avoid Android TV's hardcoded "Added to Play Next" caption)
            visibleMyList.forEachIndexed { idx, card ->
                val tKey = normalizeLauncherTitleKey(card.title)
                val row = existing[card.id] ?: if (tKey.isNotEmpty()) existingByTitle[tKey]?.second else null
                if (row != null && row.watchNextType == TvContractCompat.WatchNextPrograms.WATCH_NEXT_TYPE_CONTINUE) {
                    return@forEachIndexed
                }
                val values = buildWatchNextCardValues(
                    context = context,
                    card = card,
                    watchNextType = TvContractCompat.WatchNextPrograms.WATCH_NEXT_TYPE_NEXT,
                    engagementTimeMs = now - (idx * 1000L)
                )
                if (row != null) {
                    if (forceReRender || row.watchNextType == TvContractCompat.WatchNextPrograms.WATCH_NEXT_TYPE_WATCHLIST) {
                        resolver.delete(TvContractCompat.buildWatchNextProgramUri(row.rowId), null, null)
                        resolver.insert(TvContractCompat.WatchNextPrograms.CONTENT_URI, values)
                    } else {
                        resolver.update(TvContractCompat.buildWatchNextProgramUri(row.rowId), values, null, null)
                    }
                } else {
                    resolver.insert(TvContractCompat.WatchNextPrograms.CONTENT_URI, values)
                }
            }

            // Upsert Trending cards (WATCH_NEXT_TYPE_NEW) without clobbering Continue Watching or My List
            val trendingBaseTime = now - (visibleMyList.size + 10) * 1000L
            visibleTrending.forEachIndexed { idx, card ->
                val tKey = normalizeLauncherTitleKey(card.title)
                val row = existing[card.id] ?: if (tKey.isNotEmpty()) existingByTitle[tKey]?.second else null
                if (row != null && row.watchNextType == TvContractCompat.WatchNextPrograms.WATCH_NEXT_TYPE_CONTINUE) {
                    return@forEachIndexed
                }
                val values = buildWatchNextCardValues(
                    context = context,
                    card = card,
                    watchNextType = TvContractCompat.WatchNextPrograms.WATCH_NEXT_TYPE_NEW,
                    engagementTimeMs = trendingBaseTime - (idx * 1000L)
                )
                if (row != null) {
                    if (forceReRender) {
                        resolver.delete(TvContractCompat.buildWatchNextProgramUri(row.rowId), null, null)
                        resolver.insert(TvContractCompat.WatchNextPrograms.CONTENT_URI, values)
                    } else {
                        resolver.update(TvContractCompat.buildWatchNextProgramUri(row.rowId), values, null, null)
                    }
                } else {
                    resolver.insert(TvContractCompat.WatchNextPrograms.CONTENT_URI, values)
                }
            }

            // Remove stale/dismissed/completed non-CONTINUE rows (including legacy WATCH_NEXT_TYPE_WATCHLIST rows)
            for ((internalId, row) in existing) {
                val isAutoRow = row.watchNextType == TvContractCompat.WatchNextPrograms.WATCH_NEXT_TYPE_NEW ||
                    row.watchNextType == TvContractCompat.WatchNextPrograms.WATCH_NEXT_TYPE_NEXT ||
                    row.watchNextType == TvContractCompat.WatchNextPrograms.WATCH_NEXT_TYPE_WATCHLIST
                if (!isAutoRow) continue
                val inDesired = internalId in desiredIds || (row.titleKey.isNotEmpty() && row.titleKey in desiredTitleKeys)
                val shouldPrune = internalId in dismissedWatchNext ||
                    internalId in watchedIds ||
                    (desiredIds.isNotEmpty() && !inDesired)
                if (shouldPrune) {
                    resolver.delete(TvContractCompat.buildWatchNextProgramUri(row.rowId), null, null)
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "WatchNext feed sync skipped: ${e.message}")
        }
    }

    @SuppressLint("RestrictedApi")
    fun syncMyListToWatchNext(context: Context, itemsJson: String) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || itemsJson.isBlank()) return
        val cards = try {
            parseCardArray(JSONArray(itemsJson))
        } catch (_: Exception) {
            return
        }
        val dismissedWatchNext = readIdSet(context, KEY_DISMISSED_WATCH_NEXT_IDS)
        val watchedIds = readIdSet(context, KEY_WATCHED_COMPLETED_IDS)
        val visible = deduplicateLauncherCards(
            filterVisibleCards(cards, dismissedWatchNext, watchedIds)
        )
        val desiredIds = visible.map { it.id }.toSet()
        val desiredTitleKeys = visible.map { normalizeLauncherTitleKey(it.title) }.filter { it.isNotEmpty() }.toSet()
        val existing = queryAllWatchNextRows(context)
        val existingByTitle = HashMap<String, ExistingWatchNextRow>(existing.size)
        for ((_, row) in existing) {
            if (row.titleKey.isNotEmpty()) {
                val prev = existingByTitle[row.titleKey]
                if (prev == null || watchNextTypePriority(row.watchNextType) > watchNextTypePriority(prev.watchNextType)) {
                    existingByTitle[row.titleKey] = row
                }
            }
        }
        val now = System.currentTimeMillis()
        val resolver = context.contentResolver

        try {
            visible.forEachIndexed { idx, card ->
                val tKey = normalizeLauncherTitleKey(card.title)
                val row = existing[card.id] ?: if (tKey.isNotEmpty()) existingByTitle[tKey] else null
                if (row != null && row.watchNextType == TvContractCompat.WatchNextPrograms.WATCH_NEXT_TYPE_CONTINUE) {
                    return@forEachIndexed
                }
                val values = buildWatchNextCardValues(
                    context = context,
                    card = card,
                    watchNextType = TvContractCompat.WatchNextPrograms.WATCH_NEXT_TYPE_NEXT,
                    engagementTimeMs = now - (idx * 1000L)
                )
                if (row != null) {
                    if (row.watchNextType == TvContractCompat.WatchNextPrograms.WATCH_NEXT_TYPE_WATCHLIST) {
                        resolver.delete(TvContractCompat.buildWatchNextProgramUri(row.rowId), null, null)
                        resolver.insert(TvContractCompat.WatchNextPrograms.CONTENT_URI, values)
                    } else {
                        resolver.update(TvContractCompat.buildWatchNextProgramUri(row.rowId), values, null, null)
                    }
                } else {
                    resolver.insert(TvContractCompat.WatchNextPrograms.CONTENT_URI, values)
                }
            }
            for ((internalId, row) in existing) {
                val isMyListType = row.watchNextType == TvContractCompat.WatchNextPrograms.WATCH_NEXT_TYPE_NEXT ||
                    row.watchNextType == TvContractCompat.WatchNextPrograms.WATCH_NEXT_TYPE_WATCHLIST
                val inDesired = internalId in desiredIds || (row.titleKey.isNotEmpty() && row.titleKey in desiredTitleKeys)
                if (isMyListType && !inDesired) {
                    resolver.delete(TvContractCompat.buildWatchNextProgramUri(row.rowId), null, null)
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "syncMyListToWatchNext skipped: ${e.message}")
        }
    }

    @SuppressLint("RestrictedApi")
    fun removeWatchNextItem(context: Context, internalId: String) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || internalId.isBlank()) return
        try {
            val existingRowId = findWatchNextRowId(context, internalId)
            if (existingRowId > 0L) {
                context.contentResolver.delete(TvContractCompat.buildWatchNextProgramUri(existingRowId), null, null)
            }
        } catch (e: Exception) {
            Log.w(TAG, "removeWatchNextItem skipped: ${e.message}")
        }
    }

    @SuppressLint("RestrictedApi")
    private fun buildWatchNextCardValues(
        context: Context,
        card: LauncherCard,
        watchNextType: Int,
        engagementTimeMs: Long
    ): ContentValues {
        val localized = localizeLauncherCard(card)
        val progType = if (localized.kind == "movie") {
            TvContractCompat.WatchNextPrograms.TYPE_MOVIE
        } else {
            TvContractCompat.WatchNextPrograms.TYPE_TV_SERIES
        }
        val posterUri = TvLauncherCardRenderer.renderCardUri(
            context = context,
            cardId = localized.id,
            rawImageUrl = localized.imageUrl,
            title = localized.title,
            subtitle = localized.subtitle,
            description = localized.description,
            kind = localized.kind,
            rating = localized.rating,
            year = localized.year,
            isLive = localized.isLive,
            homeLogo = localized.homeLogo,
            awayLogo = localized.awayLogo,
            competitionLogo = localized.competitionLogo,
            channelLogo = localized.channelLogo
        )
        val builder = WatchNextProgram.Builder()
            .setType(progType)
            .setWatchNextType(watchNextType)
            .setLastEngagementTimeUtcMillis(engagementTimeMs)
            .setTitle(localized.title)
            .setPosterArtUri(posterUri)
            .setPosterArtAspectRatio(TvContractCompat.WatchNextPrograms.ASPECT_RATIO_16_9)
            .setIntentUri(Uri.parse(buildDeepLinkUri(localized.deepLinkPath)))
            .setInternalProviderId(localized.id)
        val desc = buildFocusedDescription(localized)
        if (desc.isNotBlank()) {
            builder.setDescription(desc)
            builder.setLongDescription(desc)
        }
        if (localized.year > 1900) {
            builder.setReleaseDate(localized.year.toString())
        }
        return builder.build().toContentValues()
    }

    @SuppressLint("RestrictedApi")
    fun updateWatchNext(
        context: Context,
        internalId: String,
        title: String,
        subtitle: String,
        imageUrl: String,
        deepLinkPath: String,
        kind: String,
        positionMs: Long,
        durationMs: Long
    ) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        if (internalId.isBlank() || title.isBlank() || durationMs <= 0L) return

        val resolver = context.contentResolver
        try {
            val existingRowId = findWatchNextRowId(context, internalId)
            val completed = positionMs >= (durationMs * 0.95).toLong()
            if (completed) {
                recordWatchedCompletedId(context, internalId)
                if (existingRowId > 0L) {
                    resolver.delete(TvContractCompat.buildWatchNextProgramUri(existingRowId), null, null)
                }
                return
            }

            // Actively watching clears prior dismissal/watched state so resume stays visible
            clearDismissedWatchNextId(context, internalId)
            clearWatchedCompletedId(context, internalId)

            val progType = if (kind == "movie") {
                TvContractCompat.WatchNextPrograms.TYPE_MOVIE
            } else {
                TvContractCompat.WatchNextPrograms.TYPE_TV_EPISODE
            }
            val safePath = if (deepLinkPath.startsWith("/") && !deepLinkPath.startsWith("//")) deepLinkPath else "/"
            val progressRatio = (positionMs.toFloat() / durationMs.coerceAtLeast(1L).toFloat()).coerceIn(0f, 1f)
            val minsLeft = if (durationMs >= 60_000L) {
                ((durationMs - positionMs).coerceAtLeast(0L) / 60_000L).coerceAtLeast(1L)
            } else {
                0L
            }
            val cleanSub = subtitle.trim()
            val enrichedSubtitle = if (minsLeft > 0L) {
                if (cleanSub.isNotEmpty()) "$cleanSub • ${minsLeft}m left" else "${minsLeft}m left"
            } else {
                cleanSub
            }
            val builder = WatchNextProgram.Builder()
                .setType(progType)
                .setWatchNextType(TvContractCompat.WatchNextPrograms.WATCH_NEXT_TYPE_CONTINUE)
                .setLastEngagementTimeUtcMillis(System.currentTimeMillis())
                .setLastPlaybackPositionMillis(positionMs.coerceIn(0L, durationMs).toInt())
                .setDurationMillis(durationMs.coerceAtLeast(1L).toInt())
                .setTitle(title)
                .setPosterArtAspectRatio(TvContractCompat.WatchNextPrograms.ASPECT_RATIO_16_9)
                .setIntentUri(Uri.parse(buildDeepLinkUri(safePath)))
                .setInternalProviderId(internalId)

            if (enrichedSubtitle.isNotBlank()) {
                val safeDesc = enrichedSubtitle.take(200)
                builder.setDescription(safeDesc)
                builder.setLongDescription(safeDesc)
            }
            if (imageUrl.isNotBlank() || title.isNotBlank()) {
                val posterUri = TvLauncherCardRenderer.renderCardUri(
                    context = context,
                    cardId = internalId,
                    rawImageUrl = imageUrl,
                    title = title,
                    subtitle = enrichedSubtitle,
                    description = "",
                    kind = kind,
                    rating = "",
                    year = 0,
                    isLive = false,
                    progressRatio = progressRatio
                )
                if (posterUri != Uri.EMPTY) {
                    builder.setPosterArtUri(posterUri)
                }
            }
            val values = builder.build().toContentValues()
            if (existingRowId > 0L) {
                resolver.update(TvContractCompat.buildWatchNextProgramUri(existingRowId), values, null, null)
            } else {
                resolver.insert(TvContractCompat.WatchNextPrograms.CONTENT_URI, values)
            }
        } catch (e: Exception) {
            Log.w(TAG, "WatchNext update skipped: ${e.message}")
        }
    }

    private data class ExistingWatchNextRow(
        val rowId: Long,
        val watchNextType: Int,
        val titleKey: String
    )

    private fun watchNextTypePriority(type: Int): Int {
        return when (type) {
            TvContractCompat.WatchNextPrograms.WATCH_NEXT_TYPE_CONTINUE -> 4
            TvContractCompat.WatchNextPrograms.WATCH_NEXT_TYPE_NEXT -> 3
            TvContractCompat.WatchNextPrograms.WATCH_NEXT_TYPE_NEW -> 2
            TvContractCompat.WatchNextPrograms.WATCH_NEXT_TYPE_WATCHLIST -> 1
            else -> 0
        }
    }

    @SuppressLint("RestrictedApi")
    private fun queryAllWatchNextRows(context: Context): Map<String, ExistingWatchNextRow> {
        val map = LinkedHashMap<String, ExistingWatchNextRow>()
        val titleToProv = HashMap<String, String>()
        val resolver = context.contentResolver
        try {
            resolver.query(
                TvContractCompat.WatchNextPrograms.CONTENT_URI,
                arrayOf(
                    TvContractCompat.WatchNextPrograms._ID,
                    TvContractCompat.WatchNextPrograms.COLUMN_INTERNAL_PROVIDER_ID,
                    TvContractCompat.WatchNextPrograms.COLUMN_WATCH_NEXT_TYPE,
                    TvContractCompat.WatchNextPrograms.COLUMN_TITLE
                ),
                null,
                null,
                null
            )?.use { cursor ->
                val idCol = cursor.getColumnIndex(TvContractCompat.WatchNextPrograms._ID)
                val provCol = cursor.getColumnIndex(TvContractCompat.WatchNextPrograms.COLUMN_INTERNAL_PROVIDER_ID)
                val typeCol = cursor.getColumnIndex(TvContractCompat.WatchNextPrograms.COLUMN_WATCH_NEXT_TYPE)
                val titleCol = cursor.getColumnIndex(TvContractCompat.WatchNextPrograms.COLUMN_TITLE)
                while (cursor.moveToNext()) {
                    if (idCol < 0 || provCol < 0 || typeCol < 0) continue
                    val prov = cursor.getString(provCol) ?: continue
                    if (prov.isBlank()) continue
                    val rowId = cursor.getLong(idCol)
                    val rowType = cursor.getInt(typeCol)
                    val rawTitle = if (titleCol >= 0) cursor.getString(titleCol).orEmpty() else ""
                    val titleKey = normalizeLauncherTitleKey(rawTitle)
                    val candidate = ExistingWatchNextRow(rowId, rowType, titleKey)

                    val dupById = map[prov]
                    if (dupById != null) {
                        if (watchNextTypePriority(rowType) > watchNextTypePriority(dupById.watchNextType)) {
                            resolver.delete(TvContractCompat.buildWatchNextProgramUri(dupById.rowId), null, null)
                            map[prov] = candidate
                            if (titleKey.isNotEmpty()) titleToProv[titleKey] = prov
                        } else {
                            resolver.delete(TvContractCompat.buildWatchNextProgramUri(rowId), null, null)
                        }
                        continue
                    }

                    if (titleKey.isNotEmpty()) {
                        val existingProvForTitle = titleToProv[titleKey]
                        val dupByTitle = if (existingProvForTitle != null) map[existingProvForTitle] else null
                        if (dupByTitle != null && existingProvForTitle != null) {
                            if (watchNextTypePriority(rowType) > watchNextTypePriority(dupByTitle.watchNextType)) {
                                resolver.delete(TvContractCompat.buildWatchNextProgramUri(dupByTitle.rowId), null, null)
                                map.remove(existingProvForTitle)
                                map[prov] = candidate
                                titleToProv[titleKey] = prov
                            } else {
                                resolver.delete(TvContractCompat.buildWatchNextProgramUri(rowId), null, null)
                            }
                            continue
                        }
                    }

                    map[prov] = candidate
                    if (titleKey.isNotEmpty()) titleToProv[titleKey] = prov
                }
            }
        } catch (_: Exception) {
        }
        return map
    }

    private fun queryInternalProviderId(context: Context, uri: Uri, colName: String): String? {
        return try {
            context.contentResolver.query(uri, arrayOf(colName), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val idx = cursor.getColumnIndex(colName)
                    if (idx >= 0) cursor.getString(idx) else null
                } else {
                    null
                }
            }
        } catch (_: Exception) {
            null
        }
    }

    @SuppressLint("RestrictedApi")
    private fun getOrCreateDefaultChannel(context: Context): Long {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val savedId = prefs.getLong(KEY_CHANNEL_ID, -1L)
        if (savedId > 0L && channelExists(context, savedId)) {
            updateChannelMetadata(context, savedId)
            return savedId
        }
        val existingId = findChannelIdByProviderId(context, CHANNEL_INTERNAL_PROVIDER_ID)
        if (existingId > 0L) {
            prefs.edit().putLong(KEY_CHANNEL_ID, existingId).apply()
            updateChannelMetadata(context, existingId)
            return existingId
        }
        return try {
            val channel = Channel.Builder()
                .setType(TvContractCompat.Channels.TYPE_PREVIEW)
                .setDisplayName(CHANNEL_DISPLAY_NAME)
                .setDescription(CHANNEL_DESCRIPTION)
                .setAppLinkIntentUri(Uri.parse(buildDeepLinkUri("/live-tv")))
                .setInternalProviderId(CHANNEL_INTERNAL_PROVIDER_ID)
                .build()
            val channelUri = context.contentResolver.insert(
                TvContractCompat.Channels.CONTENT_URI,
                channel.toContentValues()
            ) ?: return -1L
            val channelId = ContentUris.parseId(channelUri)
            if (channelId <= 0L) return -1L
            prefs.edit().putLong(KEY_CHANNEL_ID, channelId).apply()
            val logo = BitmapFactory.decodeResource(context.resources, R.mipmap.ic_launcher)
            if (logo != null) {
                ChannelLogoUtils.storeChannelLogo(context, channelId, logo)
            }
            TvContractCompat.requestChannelBrowsable(context, channelId)
            channelId
        } catch (e: Exception) {
            Log.w(TAG, "Failed to create Android TV channel: ${e.message}")
            -1L
        }
    }

    @SuppressLint("RestrictedApi")
    private fun updateChannelMetadata(context: Context, channelId: Long) {
        try {
            val values = ContentValues().apply {
                put(TvContractCompat.Channels.COLUMN_DISPLAY_NAME, CHANNEL_DISPLAY_NAME)
                put(TvContractCompat.Channels.COLUMN_DESCRIPTION, CHANNEL_DESCRIPTION)
                put(TvContractCompat.Channels.COLUMN_APP_LINK_INTENT_URI, buildDeepLinkUri("/live-tv"))
            }
            context.contentResolver.update(TvContractCompat.buildChannelUri(channelId), values, null, null)
        } catch (_: Exception) {
        }
    }

    private fun channelExists(context: Context, channelId: Long): Boolean {
        return try {
            context.contentResolver.query(
                TvContractCompat.buildChannelUri(channelId),
                arrayOf(TvContractCompat.Channels._ID),
                null,
                null,
                null
            )?.use { cursor -> cursor.moveToFirst() } == true
        } catch (_: Exception) {
            false
        }
    }

    private fun findChannelIdByProviderId(context: Context, providerId: String): Long {
        return try {
            context.contentResolver.query(
                TvContractCompat.Channels.CONTENT_URI,
                arrayOf(
                    TvContractCompat.Channels._ID,
                    TvContractCompat.Channels.COLUMN_INTERNAL_PROVIDER_ID
                ),
                null,
                null,
                null
            )?.use { cursor ->
                val idCol = cursor.getColumnIndex(TvContractCompat.Channels._ID)
                val provCol = cursor.getColumnIndex(TvContractCompat.Channels.COLUMN_INTERNAL_PROVIDER_ID)
                while (cursor.moveToNext()) {
                    if (idCol >= 0 && provCol >= 0 && cursor.getString(provCol) == providerId) {
                        return cursor.getLong(idCol)
                    }
                }
                -1L
            } ?: -1L
        } catch (_: Exception) {
            -1L
        }
    }

    @SuppressLint("RestrictedApi")
    private fun findWatchNextRowId(context: Context, internalId: String): Long {
        return try {
            context.contentResolver.query(
                TvContractCompat.WatchNextPrograms.CONTENT_URI,
                arrayOf(
                    TvContractCompat.WatchNextPrograms._ID,
                    TvContractCompat.WatchNextPrograms.COLUMN_INTERNAL_PROVIDER_ID
                ),
                null,
                null,
                null
            )?.use { cursor ->
                val idCol = cursor.getColumnIndex(TvContractCompat.WatchNextPrograms._ID)
                val provCol = cursor.getColumnIndex(TvContractCompat.WatchNextPrograms.COLUMN_INTERNAL_PROVIDER_ID)
                while (cursor.moveToNext()) {
                    if (idCol >= 0 && provCol >= 0 && cursor.getString(provCol) == internalId) {
                        return cursor.getLong(idCol)
                    }
                }
                -1L
            } ?: -1L
        } catch (_: Exception) {
            -1L
        }
    }

    private fun fetchTrendingFeed(baseUrl: String): String? {
        val cleanBase = baseUrl.trim().trimEnd('/')
        if (cleanBase.isEmpty()) return null
        return try {
            val endpoint = "$cleanBase/api/v1/tv-launcher/trending"
            val conn = URL(endpoint).openConnection() as? HttpURLConnection ?: return null
            conn.requestMethod = "GET"
            conn.connectTimeout = 6000
            conn.readTimeout = 6000
            conn.setRequestProperty("Accept", "application/json")
            try {
                val cookie = CookieManager.getInstance().getCookie(cleanBase)
                if (!cookie.isNullOrBlank()) {
                    conn.setRequestProperty("Cookie", cookie)
                }
            } catch (_: Exception) {
            }
            try {
                if (conn.responseCode !in 200..299) return null
                conn.inputStream.bufferedReader().use { it.readText() }
            } finally {
                conn.disconnect()
            }
        } catch (_: Exception) {
            null
        }
    }
}
