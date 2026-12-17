package com.youtubetv.web

import android.annotation.SuppressLint
import android.content.ContentUris
import android.content.Context
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.util.Log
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
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.net.URLDecoder
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

/**
 * Publishes StreamOS "Trending on StreamOS" (with Football and Live & Upcoming Today prioritized)
 * and Play Next cards to the Android TV Launcher home screen, and validates launcher deep links.
 */
object TvLauncherManager {

    private const val TAG = "TvLauncherManager"
    private const val PREFS_NAME = "youtube_tv_prefs"
    private const val KEY_CHANNEL_ID = "tv_launcher_trending_channel_id"
    private const val CHANNEL_INTERNAL_PROVIDER_ID = "streamos_trending"
    private const val CHANNEL_DISPLAY_NAME = "Trending on StreamOS"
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
        val isLive: Boolean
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
            if (!"streamos".equals(parsed.scheme, ignoreCase = true) ||
                !"open".equals(parsed.host, ignoreCase = true)
            ) {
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

    internal fun parseTrendingFeedJson(rawJson: String): List<LauncherCard> {
        if (rawJson.isBlank()) return emptyList()
        return try {
            val root = JSONObject(rawJson)
            if (!root.optBoolean("ok", false)) return emptyList()
            val arr = root.optJSONArray("items") ?: return emptyList()
            val list = ArrayList<LauncherCard>(arr.length())
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val id = obj.optString("id", "").trim()
                val title = obj.optString("title", "").trim()
                val imageUrl = obj.optString("imageUrl", "").trim()
                if (id.isEmpty() || title.isEmpty() || !imageUrl.startsWith("http")) continue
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
                        isLive = obj.optBoolean("isLive", false)
                    )
                )
            }
            list
        } catch (_: Exception) {
            emptyList()
        }
    }

    fun schedulePeriodicSync(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()
        val request = PeriodicWorkRequestBuilder<TvChannelSyncWorker>(4, TimeUnit.HOURS)
            .setConstraints(constraints)
            .build()
        WorkManager.getInstance(context.applicationContext).enqueueUniquePeriodicWork(
            WORK_PERIODIC_NAME,
            ExistingPeriodicWorkPolicy.KEEP,
            request
        )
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
        val rawBody = fetchTrendingFeed(configuredBaseUrl)
            ?: if (!configuredBaseUrl.equals(DEFAULT_PROD_STREAMOS_URL, ignoreCase = true)) {
                fetchTrendingFeed(DEFAULT_PROD_STREAMOS_URL)
            } else {
                null
            }
        val cards = parseTrendingFeedJson(rawBody.orEmpty())
        if (cards.isEmpty()) return 0

        val channelId = getOrCreateDefaultChannel(context)
        if (channelId <= 0L) return 0

        return try {
            val channelProgramsUri = TvContractCompat.buildPreviewProgramsUriForChannel(channelId)
            context.contentResolver.delete(channelProgramsUri, null, null)

            var inserted = 0
            val total = cards.size
            cards.forEachIndexed { idx, card ->
                val programType = when (card.kind) {
                    "sports", "live_tv" -> TvContractCompat.PreviewPrograms.TYPE_EVENT
                    "series" -> TvContractCompat.PreviewPrograms.TYPE_TV_SERIES
                    else -> TvContractCompat.PreviewPrograms.TYPE_MOVIE
                }
                val desc = card.subtitle.ifBlank { card.description }
                val builder = PreviewProgram.Builder()
                    .setChannelId(channelId)
                    .setType(programType)
                    .setTitle(card.title)
                    .setPosterArtUri(Uri.parse(card.imageUrl))
                    .setPosterArtAspectRatio(TvContractCompat.PreviewPrograms.ASPECT_RATIO_16_9)
                    .setIntentUri(Uri.parse(buildDeepLinkUri(card.deepLinkPath)))
                    .setInternalProviderId(card.id)
                    .setWeight(total - idx)
                    .setLive(card.isLive)

                if (desc.isNotBlank()) {
                    builder.setDescription(desc.take(180))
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
                if (insertedUri != null) inserted++
            }
            inserted
        } catch (e: Exception) {
            Log.w(TAG, "Failed to update Android TV preview programs: ${e.message}")
            0
        }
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
                if (existingRowId > 0L) {
                    resolver.delete(TvContractCompat.buildWatchNextProgramUri(existingRowId), null, null)
                }
                return
            }

            val progType = if (kind == "movie") {
                TvContractCompat.WatchNextPrograms.TYPE_MOVIE
            } else {
                TvContractCompat.WatchNextPrograms.TYPE_TV_EPISODE
            }
            val safePath = if (deepLinkPath.startsWith("/") && !deepLinkPath.startsWith("//")) deepLinkPath else "/"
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

            if (subtitle.isNotBlank()) {
                builder.setDescription(subtitle.take(160))
            }
            if (imageUrl.startsWith("http")) {
                builder.setPosterArtUri(Uri.parse(imageUrl))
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

    @SuppressLint("RestrictedApi")
    private fun getOrCreateDefaultChannel(context: Context): Long {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val savedId = prefs.getLong(KEY_CHANNEL_ID, -1L)
        if (savedId > 0L && channelExists(context, savedId)) {
            return savedId
        }
        val existingId = findChannelIdByProviderId(context, CHANNEL_INTERNAL_PROVIDER_ID)
        if (existingId > 0L) {
            prefs.edit().putLong(KEY_CHANNEL_ID, existingId).apply()
            return existingId
        }
        return try {
            val channel = Channel.Builder()
                .setType(TvContractCompat.Channels.TYPE_PREVIEW)
                .setDisplayName(CHANNEL_DISPLAY_NAME)
                .setDescription("Live Football, Live & Upcoming TV, and Trending Movies & Series")
                .setAppLinkIntentUri(Uri.parse(buildDeepLinkUri("/")))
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
            val conn = URL("$cleanBase/api/v1/tv-launcher/trending").openConnection() as? HttpURLConnection
                ?: return null
            conn.requestMethod = "GET"
            conn.connectTimeout = 6000
            conn.readTimeout = 6000
            conn.setRequestProperty("Accept", "application/json")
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
