package com.urbandevice.streamos

import android.util.Log
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.concurrent.Callable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.TimeUnit

/**
 * Unified dual-source anime & donghua catalog engine (`animeheaven.me` + `luciferdonghua.in`).
 * Produces seamless, source-agnostic metadata, real episode lists, live search, and playable stream URLs.
 */
class AnimeCatalogEngine(
    private val fetcher: (url: String, headers: Map<String, String>) -> String = ::defaultHttpGet,
    private val clockMs: () -> Long = System::currentTimeMillis
) {

    data class CatalogItem(
        val id: String,
        val provider: String,
        val type: String,
        val title: String,
        val genre: String,
        val rating: String,
        val duration: String,
        val desc: String,
        val poster: String,
        val banner: String,
        val detailUrl: String,
        val currentEp: Int,
        val totalEps: Int,
        val badge: String
    )

    data class EpisodeItem(
        val number: String,
        val numericNum: Int,
        val title: String,
        val target: String,
        val timeAgo: String
    )

    data class ShowDetails(
        val id: String,
        val provider: String,
        val detailUrl: String,
        val title: String,
        val desc: String,
        val genre: String,
        val rating: String,
        val year: String,
        val poster: String,
        val banner: String,
        val totalEps: Int,
        val episodes: List<EpisodeItem>
    )

    data class StreamResolution(
        val streamType: String,
        val urls: List<String>,
        val durationSec: Int
    )

    private data class CacheEntry<T>(val value: T, val timestampMs: Long)

    @Volatile
    private var catalogCache: CacheEntry<String>? = null
    private val catalogLock = Any()
    private val detailsCache = ConcurrentHashMap<String, CacheEntry<String>>()
    private val streamCache = ConcurrentHashMap<String, CacheEntry<String>>()

    fun loadCatalog(executor: ExecutorService, forceRefresh: Boolean = false): String {
        val now = clockMs()
        val existing = catalogCache
        if (!forceRefresh && existing != null && (now - existing.timestampMs) < CATALOG_TTL_MS) {
            return existing.value
        }

        synchronized(catalogLock) {
            val recheck = catalogCache
            val nowLocked = clockMs()
            if (!forceRefresh && recheck != null && (nowLocked - recheck.timestampMs) < CATALOG_TTL_MS) {
                return recheck.value
            }

            val ahPopularFuture = executor.submit(Callable {
                safeFetch("https://animeheaven.me/popular.php")
            })
            val ahNewFuture = executor.submit(Callable {
                safeFetch("https://animeheaven.me/new.php")
            })
            val ahMoviesFuture = executor.submit(Callable {
                safeFetch("https://animeheaven.me/tags.php?tag=Movie")
            })
            val ldRecentFuture = executor.submit(Callable {
                safeFetch("https://luciferdonghua.in/anime/?status=&type=&order=update")
            })
            val ldPopularFuture = executor.submit(Callable {
                safeFetch("https://luciferdonghua.in/anime/?status=&type=&order=popular")
            })
            val ldMoviesFuture = executor.submit(Callable {
                safeFetch("https://luciferdonghua.in/anime/?status=&type=Movie&order=popular")
            })

            val ahPopularHtml = awaitFuture(ahPopularFuture)
            val ahNewHtml = awaitFuture(ahNewFuture)
            val ahMoviesHtml = awaitFuture(ahMoviesFuture)
            val ldRecentHtml = awaitFuture(ldRecentFuture)
            val ldPopularHtml = awaitFuture(ldPopularFuture)
            val ldMoviesHtml = awaitFuture(ldMoviesFuture)

            val ahBanners = HashMap<String, String>()
            if (ahPopularHtml != null) ahBanners.putAll(parseAnimeHeavenBanners(ahPopularHtml))
            if (ahNewHtml != null) ahBanners.putAll(parseAnimeHeavenBanners(ahNewHtml))

            val ahRecentList = ahNewHtml?.let { parseAnimeHeavenChart(it, isRecentFeed = true, banners = ahBanners) }.orEmpty()
            val ahPopularList = ahPopularHtml?.let { parseAnimeHeavenChart(it, isRecentFeed = false, banners = ahBanners) }.orEmpty()
            val ahCombined = dedupeById(interleaveTwo(ahPopularList, ahRecentList))

            val ldRecentList = ldRecentHtml?.let { parseLuciferListings(it, defaultType = "series", isPopular = false) }.orEmpty()
            val ldPopularList = ldPopularHtml?.let { parseLuciferListings(it, defaultType = "series", isPopular = true) }.orEmpty()
            val ldCombined = dedupeById(interleaveTwo(ldRecentList, ldPopularList))

            val series = mergeAndInterleave(ahCombined, ldCombined, maxSize = 40)

            val ahMovies = ahMoviesHtml?.let { parseAnimeHeavenGrid(it, itemType = "movie") }.orEmpty()
            val ldMovies = ldMoviesHtml?.let { parseLuciferListings(it, defaultType = "movie", isPopular = true) }.orEmpty()
            val movies = mergeAndInterleave(ahMovies, ldMovies, maxSize = 30)

            if (series.isEmpty() && movies.isEmpty()) {
                return recheck?.value ?: errorJson("Unable to reach live catalog")
            }

            val json = buildString {
                append("""{"ok":true,"series":""")
                appendCatalogArray(this, series)
                append(""","movies":""")
                appendCatalogArray(this, movies)
                append("}")
            }
            catalogCache = CacheEntry(json, clockMs())
            return json
        }
    }

    fun searchCatalog(query: String, executor: ExecutorService): String {
        val trimmed = query.trim()
        if (trimmed.length < 2) {
            return """{"ok":true,"query":${jsonString(trimmed)},"items":[]}"""
        }
        val encoded = URLEncoder.encode(trimmed, "UTF-8")

        val ahFuture = executor.submit(Callable {
            safeFetch("https://animeheaven.me/search.php?s=$encoded")
                ?.let { parseAnimeHeavenGrid(it, itemType = null) }
                .orEmpty()
        })
        val ldFuture = executor.submit(Callable {
            safeFetch("https://luciferdonghua.in/?s=$encoded")
                ?.let { parseLuciferListings(it, defaultType = "auto", isPopular = false) }
                .orEmpty()
        })

        val ahItems = awaitFuture(ahFuture).orEmpty()
        val ldItems = awaitFuture(ldFuture).orEmpty()
        val merged = mergeAndInterleave(ahItems, ldItems, maxSize = 30)

        return buildString {
            append("""{"ok":true,"query":""")
            append(jsonString(trimmed))
            append(""","items":""")
            appendCatalogArray(this, merged)
            append("}")
        }
    }

    fun loadShowDetails(provider: String, detailUrl: String): String {
        if (!isValidDetailUrl(provider, detailUrl)) {
            return errorJson("Invalid show detail URL")
        }
        val cacheKey = "$provider|$detailUrl"
        val cached = detailsCache[cacheKey]
        val now = clockMs()
        if (cached != null && (now - cached.timestampMs) < DETAILS_TTL_MS) {
            return cached.value
        }

        val html = safeFetch(detailUrl) ?: return cached?.value ?: errorJson("Failed to load show details")
        val details = when (provider) {
            PROVIDER_AH -> parseAnimeHeavenDetails(detailUrl, html)
            PROVIDER_LD -> parseLuciferDetails(detailUrl, html)
            else -> return errorJson("Unsupported provider")
        }
        val json = buildString {
            append("""{"ok":true,"details":""")
            appendShowDetails(this, details)
            append("}")
        }
        detailsCache[cacheKey] = CacheEntry(json, clockMs())
        return json
    }

    fun resolveEpisodeStream(provider: String, episodeTarget: String, refererUrl: String): String {
        if (!isValidEpisodeTarget(provider, episodeTarget)) {
            return errorJson("Invalid episode target")
        }
        val cacheKey = "$provider|$episodeTarget"
        val cached = streamCache[cacheKey]
        val now = clockMs()
        if (cached != null && (now - cached.timestampMs) < STREAM_TTL_MS) {
            return cached.value
        }

        val resolution: StreamResolution? = when (provider) {
            PROVIDER_AH -> {
                val safeReferer = if (isValidDetailUrl(PROVIDER_AH, refererUrl)) {
                    refererUrl
                } else {
                    "https://animeheaven.me/"
                }
                val html = safeFetch(
                    "https://animeheaven.me/gate.php",
                    headers = mapOf(
                        "Cookie" to "key=$episodeTarget",
                        "Referer" to safeReferer
                    )
                )
                html?.let { parseAnimeHeavenGateStreamsForKey(it, episodeTarget) }?.takeIf { it.urls.isNotEmpty() }
            }
            PROVIDER_LD -> resolveLuciferStreamWithMirrors(episodeTarget)
            else -> null
        }

        if (resolution == null || resolution.urls.isEmpty()) {
            return errorJson("No playable stream found for episode")
        }

        val json = buildString {
            append("""{"ok":true,"stream":""")
            appendStreamResolution(this, resolution)
            append("}")
        }
        streamCache[cacheKey] = CacheEntry(json, clockMs())
        return json
    }

    private fun resolveLuciferStreamWithMirrors(episodeUrl: String): StreamResolution? {
        val primaryHtml = safeFetch(episodeUrl, headers = mapOf("Referer" to "https://luciferdonghua.in/")) ?: return null
        val (primaryStream, mirrors) = parseLuciferEpisodeStream(primaryHtml)
        if (primaryStream != null && primaryStream.urls.isNotEmpty()) {
            return primaryStream
        }
        for (mirrorUrl in mirrors.take(2)) {
            if (!isValidEpisodeTarget(PROVIDER_LD, mirrorUrl)) continue
            val mirrorHtml = safeFetch(mirrorUrl, headers = mapOf("Referer" to episodeUrl)) ?: continue
            val (mirrorStream, _) = parseLuciferEpisodeStream(mirrorHtml)
            if (mirrorStream != null && mirrorStream.urls.isNotEmpty()) {
                return mirrorStream
            }
        }
        return null
    }

    private fun safeFetch(url: String, headers: Map<String, String> = emptyMap()): String? {
        return try {
            fetcher(url, headers)
        } catch (e: Exception) {
            Log.w(TAG, "Fetch failed for $url: ${e.message}")
            null
        }
    }

    private fun <T> awaitFuture(future: java.util.concurrent.Future<T>): T? {
        return try {
            future.get(12, TimeUnit.SECONDS)
        } catch (e: Exception) {
            Log.w(TAG, "Async catalog task failed: ${e.message}")
            null
        }
    }

    companion object {
        private const val TAG = "AnimeCatalogEngine"
        const val PROVIDER_AH = "ah"
        const val PROVIDER_LD = "ld"
        private const val AH_BASE = "https://animeheaven.me/"
        private const val LD_BASE = "https://luciferdonghua.in/"

        private const val CATALOG_TTL_MS = 5L * 60L * 1000L
        private const val DETAILS_TTL_MS = 15L * 60L * 1000L
        private const val STREAM_TTL_MS = 2L * 60L * 1000L

        private const val USER_AGENT =
            "Mozilla/5.0 (Linux; Android 13; Android TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"

        private val AH_BANNER_RE = Regex(
            """<a\s+href=['"]anime\.php\?([a-zA-Z0-9]+)['"][^>]*>\s*<img[^>]+class=['"][^'"]*bannerimg[^'"]*['"][^>]+src=['"](image\.php\?[a-zA-Z0-9]+)['"]""",
            setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL)
        )
        private val AH_CHART_BLOCK_START_RE = Regex("""<div\s+class=['"]chart\s+bc1['"]>""", RegexOption.IGNORE_CASE)
        private val AH_SHOW_LINK_RE = Regex("""anime\.php\?([a-zA-Z0-9]+)""", RegexOption.IGNORE_CASE)
        private val AH_COVER_IMG_RE = Regex(
            """<img[^>]+class=['"][^'"]*coverimg[^'"]*['"][^>]*>""",
            RegexOption.IGNORE_CASE
        )
        private val AH_ATTR_SRC_RE = Regex("""src=(?:'([^']*)'|"([^"]*)")""", RegexOption.IGNORE_CASE)
        private val AH_ATTR_ALT_RE = Regex("""alt=(?:'([^']*)'|"([^"]*)")""", RegexOption.IGNORE_CASE)
        private val AH_CHARTEPM_RE = Regex("""<div\s+class=['"]chartepm[^'"]*['"][^>]*>([^<]+)</div>""", RegexOption.IGNORE_CASE)
        private val AH_CHARTEP_RE = Regex("""<div\s+class=['"]chartep[^'"]*['"][^>]*>([^<]+)</div>""", RegexOption.IGNORE_CASE)
        private val AH_CHARTTITLE_RE = Regex(
            """<div\s+class=['"]charttitle[^'"]*['"][^>]*>\s*<a[^>]*>([^<]+)</a>""",
            setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL)
        )
        private val AH_CHARTTIMER_RE = Regex("""<div\s+class=['"]charttimer[^'"]*['"][^>]*>([^<]+)</div>""", RegexOption.IGNORE_CASE)

        private val AH_GRID_BLOCK_RE = Regex(
            """<div\s+class=['"]similarimg['"]>.*?<a\s+href=['"]anime\.php\?([a-zA-Z0-9]+)['"][^>]*>\s*(<img[^>]+>)""",
            setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL)
        )
        private val AH_SIMILAR_NAME_RE = Regex(
            """<div\s+class=['"]similarname[^'"]*['"][^>]*>\s*<a[^>]*>([^<]+)</a>""",
            setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL)
        )

        private val AH_POSTER_IMG_RE = Regex(
            """<img[^>]+class=['"][^'"]*posterimg[^'"]*['"][^>]+src=['"]([^'"]+)['"]""",
            RegexOption.IGNORE_CASE
        )
        private val AH_INFO_TITLE_RE = Regex("""<div\s+class=['"]infotitle[^'"]*['"][^>]*>(.*?)</div>""", setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))
        private val AH_INFO_DESC_RE = Regex("""<div\s+class=['"]infodes[^'"]*['"][^>]*>(.*?)</div>""", setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))
        private val AH_INFO_TAGS_BLOCK_RE = Regex("""<div\s+class=['"]infotags[^'"]*['"][^>]*>(.*?)</div>\s*<div\s+class=['"]infoyear""", setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))
        private val AH_BOXITEM_RE = Regex("""<div\s+class=['"]boxitem[^'"]*['"][^>]*>([^<]+)</div>""", RegexOption.IGNORE_CASE)
        private val AH_INFO_YEAR_BLOCK_RE = Regex("""<div\s+class=['"]infoyear[^'"]*['"][^>]*>(.*?)</div>\s*<div\s+class=['"]infobook""", setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))
        private val AH_EPISODE_RE = Regex(
            """<a[^>]*id\s*=\s*["']([a-fA-F0-9]{16,64})["'][^>]*href\s*=\s*['"]gate\.php['"][^>]*>.*?class\s*=\s*['"][^'"]*watch2[^'"]*['"][^>]*>\s*([^<]+?)\s*</div>(?:\s*<div\s+class=['"]watch1[^'"]*['"][^>]*>([^<]*)</div>)?""",
            setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL)
        )

        private val AH_VIDEO_VID_BLOCK_RE = Regex(
            """<video\b[^>]*\bid\s*=\s*['"]vid['"][^>]*>([\s\S]*?)</video>""",
            RegexOption.IGNORE_CASE
        )
        private val HTML_COMMENT_RE = Regex("""<!--[\s\S]*?-->""")
        private val AH_VIDEO_SOURCE_RE = Regex(
            """<source[^>]+src=['"](https://[^'"]+video\.mp4[^'"]*)['"]""",
            RegexOption.IGNORE_CASE
        )
        private const val AH_DECOY_SUFFIX = "3c8cd9cc129bd13fc7407fa81220"

        private val LD_ARTICLE_RE = Regex(
            """<article\s+class=["']bs["'][^>]*>([\s\S]*?)</article>""",
            RegexOption.IGNORE_CASE
        )
        private val LD_HREF_RE = Regex("""<a[^>]+href=["'](https://luciferdonghua\.in/[^"']+)["']""", RegexOption.IGNORE_CASE)
        private val LD_TITLE_ATTR_RE = Regex("""title=["']([^"']+)["']""", RegexOption.IGNORE_CASE)
        private val LD_HEADLINE_RE = Regex("""<h2[^>]*itemprop=["']headline["'][^>]*>(.*?)</h2>""", setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))
        private val LD_TYPEZ_RE = Regex("""<div\s+class=["']typez[^"']*["'][^>]*>([^<]+)</div>""", RegexOption.IGNORE_CASE)
        private val LD_EPX_RE = Regex("""<span\s+class=["']epx["'][^>]*>([^<]+)</span>""", RegexOption.IGNORE_CASE)
        private val LD_IMG_SRC_RE = Regex("""<img[^>]+src=["']([^"']+)["']""", RegexOption.IGNORE_CASE)

        private val LD_H1_RE = Regex("""<h1[^>]*>(.*?)</h1>""", setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))
        private val LD_THUMB_IMG_RE = Regex(
            """<div\s+class=["']thumb["'][^>]*>[\s\S]*?<img[^>]+src=["']([^"']+)["']""",
            RegexOption.IGNORE_CASE
        )
        private val LD_RATING_RE = Regex("""<strong>Rating\s*([0-9.]+)</strong>""", RegexOption.IGNORE_CASE)
        private val LD_GENXED_RE = Regex("""<div\s+class=["']genxed["'][^>]*>([\s\S]*?)</div>""", RegexOption.IGNORE_CASE)
        private val LD_GENRE_LINK_RE = Regex("""<a[^>]*>([^<]+)</a>""", RegexOption.IGNORE_CASE)
        private val LD_ENTRY_CONTENT_RE = Regex("""<div\s+class=["']entry-content["'][^>]*>([\s\S]*?)</div>""", RegexOption.IGNORE_CASE)
        private val LD_P_TAG_RE = Regex("""<p>([\s\S]*?)</p>""", RegexOption.IGNORE_CASE)
        private val LD_EPLIST_ITEM_RE = Regex(
            """<li[^>]*data-index=["']\d+["'][^>]*>[\s\S]*?<a[^>]+href=["'](https://luciferdonghua\.in/[^"']+)["'][^>]*>[\s\S]*?<div\s+class=["']epl-num["'][^>]*>([^<]+)</div>[\s\S]*?<div\s+class=["']epl-title["'][^>]*>([^<]+)</div>""",
            RegexOption.IGNORE_CASE
        )

        private val LD_META_EMBED_RE = Regex("""<meta\s+itemprop=["']embedUrl["']\s+content=["'](https?://[^"']+)["']""", RegexOption.IGNORE_CASE)
        private val LD_IFRAME_SRC_RE = Regex("""<iframe[^>]+src=["'](https?://[^"']+)["']""", RegexOption.IGNORE_CASE)
        private val LD_DM_SCRIPT_RE = Regex(
            """<script[^>]+src=["']https://geo\.dailymotion\.com/player/([a-zA-Z0-9]+)\.js["'][^>]+data-video=["']([a-zA-Z0-9]+)["']""",
            RegexOption.IGNORE_CASE
        )
        private val LD_DURATION_META_RE = Regex("""<meta\s+itemprop=["']duration["']\s+content=["']P(\d+)S["']""", RegexOption.IGNORE_CASE)
        private val LD_MIRROR_OPT_RE = Regex(
            """<option[^>]+value=["'](https://luciferdonghua\.in/[^"']+/v/\d+/?)["']""",
            RegexOption.IGNORE_CASE
        )

        private val AH_HASH_RE = Regex("""^[a-fA-F0-9]{16,64}$""")
        private val NUMERIC_ENTITY_RE = Regex("""&#(x?[0-9a-fA-F]+);""")
        private val HTML_TAG_RE = Regex("""<[^>]+>""")
        private val MULTI_SPACE_RE = Regex("""\s+""")
        private val LEADING_DIGITS_RE = Regex("""(\d+)""")
        private val WP_RESIZE_RE = Regex("""([?&])resize=[^&]+&?""")
        private val TITLE_NORM_RE = Regex("""[^a-z0-9]+""")

        fun isValidDetailUrl(provider: String, url: String): Boolean {
            return when (provider) {
                PROVIDER_AH -> url.startsWith(AH_BASE) && url.contains("anime.php?")
                PROVIDER_LD -> url.startsWith("${LD_BASE}anime/")
                else -> false
            }
        }

        fun isValidEpisodeTarget(provider: String, target: String): Boolean {
            return when (provider) {
                PROVIDER_AH -> AH_HASH_RE.matches(target)
                PROVIDER_LD -> target.startsWith(LD_BASE) && !target.contains(" ")
                else -> false
            }
        }

        fun stripWpResize(url: String): String {
            var cleaned = WP_RESIZE_RE.replace(url, "$1")
            if (cleaned.endsWith("?") || cleaned.endsWith("&")) {
                cleaned = cleaned.dropLast(1)
            }
            return cleaned
        }

        fun parseAnimeHeavenBanners(html: String): Map<String, String> {
            val map = LinkedHashMap<String, String>()
            for (m in AH_BANNER_RE.findAll(html)) {
                val showId = m.groupValues[1]
                val imgRel = m.groupValues[2]
                if (showId.isNotBlank() && imgRel.isNotBlank()) {
                    map[showId] = AH_BASE + imgRel
                }
            }
            return map
        }

        fun parseAnimeHeavenChart(
            html: String,
            isRecentFeed: Boolean,
            banners: Map<String, String> = emptyMap()
        ): List<CatalogItem> {
            val starts = AH_CHART_BLOCK_START_RE.findAll(html).map { it.range.first }.toList()
            if (starts.isEmpty()) return emptyList()

            val items = ArrayList<CatalogItem>(starts.size)
            for (idx in starts.indices) {
                val start = starts[idx]
                val end = if (idx + 1 < starts.size) starts[idx + 1] else html.length
                val block = html.substring(start, end)

                val showId = AH_SHOW_LINK_RE.find(block)?.groupValues?.get(1) ?: continue
                val imgTag = AH_COVER_IMG_RE.find(block)?.value ?: continue
                val imgRel = AH_ATTR_SRC_RE.find(imgTag)?.let { it.groupValues[1].ifEmpty { it.groupValues[2] } } ?: continue
                val posterUrl = resolveAhUrl(imgRel)

                val altTitle = AH_ATTR_ALT_RE.find(imgTag)?.let { it.groupValues[1].ifEmpty { it.groupValues[2] } }.orEmpty()
                val linkTitle = AH_CHARTTITLE_RE.find(block)?.groupValues?.get(1).orEmpty()
                val title = decodeHtmlEntities((linkTitle.ifBlank { altTitle })).trim()
                if (title.isBlank()) continue

                val epmText = AH_CHARTEPM_RE.find(block)?.groupValues?.get(1)?.trim().orEmpty()
                val epText = AH_CHARTEP_RE.find(block)?.groupValues?.get(1)?.trim().orEmpty()
                val timerText = AH_CHARTTIMER_RE.find(block)?.groupValues?.get(1)?.trim().orEmpty()

                val epNum = if (isRecentFeed) {
                    parseFirstInt(epText.ifBlank { epmText }, 1)
                } else {
                    1
                }
                val rankNum = if (!isRecentFeed) parseFirstInt(epmText, idx + 1) else (idx + 1)

                val duration = if (isRecentFeed) {
                    val label = epText.ifBlank { epmText }.ifBlank { epNum.toString() }
                    "Ep $label"
                } else {
                    "Trending #$rankNum"
                }

                val desc = if (isRecentFeed) {
                    if (timerText.isNotBlank()) "Latest episode $epNum released $timerText." else "Latest episode $epNum available now."
                } else {
                    "Currently #$rankNum in trending anime."
                }

                items.add(
                    CatalogItem(
                        id = "ah_$showId",
                        provider = PROVIDER_AH,
                        type = "series",
                        title = title,
                        genre = if (isRecentFeed) "Anime • Latest Release" else "Anime • Popular",
                        rating = if (isRecentFeed) "★ New" else "★ Top $rankNum",
                        duration = duration,
                        desc = desc,
                        poster = posterUrl,
                        banner = banners[showId] ?: posterUrl,
                        detailUrl = "${AH_BASE}anime.php?$showId",
                        currentEp = epNum,
                        totalEps = epNum,
                        badge = if (isRecentFeed) "New • HD" else "Popular • HD"
                    )
                )
            }
            return dedupeById(items)
        }

        fun parseAnimeHeavenGrid(html: String, itemType: String?): List<CatalogItem> {
            val matches = AH_GRID_BLOCK_RE.findAll(html).toList()
            if (matches.isEmpty()) return emptyList()

            val items = ArrayList<CatalogItem>(matches.size)
            for (i in matches.indices) {
                val m = matches[i]
                val showId = m.groupValues[1]
                val imgTag = m.groupValues[2]
                val imgRel = AH_ATTR_SRC_RE.find(imgTag)?.let { it.groupValues[1].ifEmpty { it.groupValues[2] } } ?: continue
                val posterUrl = resolveAhUrl(imgRel)
                val altTitle = AH_ATTR_ALT_RE.find(imgTag)?.let { it.groupValues[1].ifEmpty { it.groupValues[2] } }.orEmpty()

                val tailStart = m.range.last + 1
                val tailEnd = if (i + 1 < matches.size) matches[i + 1].range.first else minOf(html.length, tailStart + 400)
                val tail = html.substring(tailStart, tailEnd)
                val nameTitle = AH_SIMILAR_NAME_RE.find(tail)?.groupValues?.get(1).orEmpty()

                val title = decodeHtmlEntities(nameTitle.ifBlank { altTitle }).trim()
                if (title.isBlank()) continue

                val resolvedType = itemType ?: if (looksLikeMovieTitle(title)) "movie" else "series"
                val isMovie = resolvedType == "movie"

                items.add(
                    CatalogItem(
                        id = "ah_$showId",
                        provider = PROVIDER_AH,
                        type = resolvedType,
                        title = title,
                        genre = if (isMovie) "Anime Movie" else "Anime • Series",
                        rating = "★ HD",
                        duration = if (isMovie) "Movie" else "Series",
                        desc = if (isMovie) "Feature-length anime movie in HD." else "Full anime series available to stream.",
                        poster = posterUrl,
                        banner = posterUrl,
                        detailUrl = "${AH_BASE}anime.php?$showId",
                        currentEp = 1,
                        totalEps = 1,
                        badge = if (isMovie) "Movie • HD" else "HD • Sub"
                    )
                )
            }
            return dedupeById(items)
        }

        fun parseAnimeHeavenDetails(detailUrl: String, html: String): ShowDetails {
            val showId = AH_SHOW_LINK_RE.find(detailUrl)?.groupValues?.get(1) ?: detailUrl.hashCode().toString()
            val poster = AH_POSTER_IMG_RE.find(html)?.groupValues?.get(1)?.let(::resolveAhUrl).orEmpty()
            val title = decodeHtmlEntities(AH_INFO_TITLE_RE.find(html)?.groupValues?.get(1).orEmpty()).trim()
            val rawDesc = AH_INFO_DESC_RE.find(html)?.groupValues?.get(1).orEmpty()
            val desc = cleanText(rawDesc)

            val tagsBlock = AH_INFO_TAGS_BLOCK_RE.find(html)?.groupValues?.get(1).orEmpty()
            val tags = AH_BOXITEM_RE.findAll(tagsBlock)
                .map { decodeHtmlEntities(it.groupValues[1]).trim() }
                .filter { it.isNotBlank() }
                .take(3)
                .toList()
            val genre = if (tags.isNotEmpty()) "Anime • ${tags.joinToString(", ")}" else "Anime • Sub"

            val yearBlock = AH_INFO_YEAR_BLOCK_RE.find(html)?.groupValues?.get(1).orEmpty()
            val year = Regex("""Year:\s*<div[^>]*>([^<]+)</div>""", RegexOption.IGNORE_CASE)
                .find(yearBlock)?.groupValues?.get(1)?.trim().orEmpty()
            val rawScore = Regex("""Score:\s*<div[^>]*>([^<]+)</div>""", RegexOption.IGNORE_CASE)
                .find(yearBlock)?.groupValues?.get(1)?.trim().orEmpty()
            val rating = if (rawScore.isNotBlank() && rawScore != "?") "★ $rawScore" else "★ HD"

            val episodes = AH_EPISODE_RE.findAll(html).map { m ->
                val hash = m.groupValues[1]
                val epLabel = decodeHtmlEntities(m.groupValues[2]).trim()
                val timeAgo = decodeHtmlEntities(m.groupValues[3]).trim()
                val num = parseFirstInt(epLabel, 1)
                EpisodeItem(
                    number = epLabel,
                    numericNum = num,
                    title = if (title.isNotBlank()) "$title - Episode $epLabel" else "Episode $epLabel",
                    target = hash,
                    timeAgo = timeAgo
                )
            }.toList()

            val maxEp = episodes.maxOfOrNull { it.numericNum } ?: episodes.size.coerceAtLeast(1)

            return ShowDetails(
                id = "ah_$showId",
                provider = PROVIDER_AH,
                detailUrl = detailUrl,
                title = title,
                desc = desc.ifBlank { "Stream in HD with English subtitles." },
                genre = genre,
                rating = rating,
                year = year,
                poster = poster,
                banner = poster,
                totalEps = maxEp,
                episodes = episodes
            )
        }

        fun isAnimeHeavenDecoyUrl(rawUrl: String, expectedKey: String = ""): Boolean {
            val qIdx = rawUrl.indexOf('?')
            if (qIdx < 0 || qIdx + 1 >= rawUrl.length) return false
            val parts = rawUrl.substring(qIdx + 1).split('&')
            val first = parts[0].trim().lowercase()
            if (first.endsWith(AH_DECOY_SUFFIX)) return true
            val want = expectedKey.trim().lowercase()
            if (want.isNotEmpty() && first.isNotEmpty() && first != want) return true
            if (parts.size >= 2) {
                val tok = parts[1].trim()
                if (tok.length == 32 && tok.substring(0, 16) == tok.substring(16)) {
                    return true
                }
            }
            return false
        }

        fun parseAnimeHeavenGateStreams(html: String): StreamResolution =
            parseAnimeHeavenGateStreamsForKey(html, "")

        fun parseAnimeHeavenGateStreamsForKey(html: String, expectedKey: String): StreamResolution {
            val withoutComments = HTML_COMMENT_RE.replace(html, "")
            val urls = LinkedHashSet<String>()
            fun collect(chunk: String) {
                for (m in AH_VIDEO_SOURCE_RE.findAll(chunk)) {
                    val url = decodeHtmlEntities(m.groupValues[1]).trim()
                    if (url.startsWith("https://") && !isAnimeHeavenDecoyUrl(url, expectedKey)) {
                        urls.add(url)
                    }
                }
            }
            AH_VIDEO_VID_BLOCK_RE.find(withoutComments)?.groupValues?.getOrNull(1)?.let { collect(it) }
            collect(withoutComments)
            return StreamResolution(
                streamType = "video",
                urls = urls.toList(),
                durationSec = 0
            )
        }

        fun parseLuciferListings(html: String, defaultType: String, isPopular: Boolean): List<CatalogItem> {
            val items = ArrayList<CatalogItem>()
            for (m in LD_ARTICLE_RE.findAll(html)) {
                val block = m.groupValues[1]
                val href = LD_HREF_RE.find(block)?.groupValues?.get(1)?.trim() ?: continue
                if (!href.startsWith("${LD_BASE}anime/")) continue

                val slug = href.removePrefix("${LD_BASE}anime/").trimEnd('/')
                if (slug.isBlank()) continue

                val typeBadge = LD_TYPEZ_RE.find(block)?.groupValues?.get(1)?.trim().orEmpty()
                val epxBadge = LD_EPX_RE.find(block)?.groupValues?.get(1)?.trim().orEmpty()
                val isMovie = typeBadge.equals("Movie", ignoreCase = true) || defaultType == "movie"

                if (defaultType == "series" && typeBadge.equals("Movie", ignoreCase = true)) {
                    continue
                }

                val rawHeadline = LD_HEADLINE_RE.find(block)?.groupValues?.get(1).orEmpty()
                val rawAttrTitle = LD_TITLE_ATTR_RE.find(block)?.groupValues?.get(1).orEmpty()
                val title = cleanText(rawHeadline.ifBlank { rawAttrTitle })
                if (title.isBlank()) continue

                val imgRaw = LD_IMG_SRC_RE.find(block)?.groupValues?.get(1).orEmpty()
                val poster = if (imgRaw.isNotBlank()) stripWpResize(imgRaw) else ""
                if (poster.isBlank()) continue

                val itemType = if (isMovie) "movie" else "series"
                val statusLabel = epxBadge.ifBlank { if (isMovie) "Movie" else "Series" }

                items.add(
                    CatalogItem(
                        id = "ld_$slug",
                        provider = PROVIDER_LD,
                        type = itemType,
                        title = title,
                        genre = when {
                            isMovie -> "Donghua Movie"
                            isPopular -> "Donghua • Popular"
                            else -> "Donghua • Latest"
                        },
                        rating = if (isPopular) "★ Popular" else "★ Updated",
                        duration = statusLabel,
                        desc = if (isMovie) "Full-length donghua movie available in HD." else "Watch all episodes in HD with subtitles.",
                        poster = poster,
                        banner = poster,
                        detailUrl = href,
                        currentEp = 1,
                        totalEps = 1,
                        badge = if (isMovie) "Movie • HD" else "HD • Sub"
                    )
                )
            }
            return dedupeById(items)
        }

        fun parseLuciferDetails(detailUrl: String, html: String): ShowDetails {
            val slug = detailUrl.removePrefix("${LD_BASE}anime/").trimEnd('/')
            val title = cleanText(LD_H1_RE.find(html)?.groupValues?.get(1).orEmpty())
            val posterRaw = LD_THUMB_IMG_RE.find(html)?.groupValues?.get(1).orEmpty()
            val poster = if (posterRaw.isNotBlank()) stripWpResize(posterRaw) else ""

            val rawRating = LD_RATING_RE.find(html)?.groupValues?.get(1)?.trim().orEmpty()
            val rating = if (rawRating.isNotBlank()) "★ $rawRating" else "★ HD"

            val genresBlock = LD_GENXED_RE.find(html)?.groupValues?.get(1).orEmpty()
            val genres = LD_GENRE_LINK_RE.findAll(genresBlock)
                .map { cleanText(it.groupValues[1]) }
                .filter { it.isNotBlank() }
                .take(3)
                .toList()
            val genre = if (genres.isNotEmpty()) "Donghua • ${genres.joinToString(", ")}" else "Donghua • Sub"

            val contentBlock = LD_ENTRY_CONTENT_RE.find(html)?.groupValues?.get(1).orEmpty()
            val desc = LD_P_TAG_RE.findAll(contentBlock)
                .map { cleanText(it.groupValues[1]) }
                .filter { it.isNotBlank() && !it.startsWith("Watch online", ignoreCase = true) }
                .joinToString(" ")

            val episodes = LD_EPLIST_ITEM_RE.findAll(html).map { m ->
                val epUrl = m.groupValues[1].trim()
                val epNumRaw = cleanText(m.groupValues[2])
                val epTitle = cleanText(m.groupValues[3])
                val cleanNumLabel = epNumRaw.replace(Regex("""\[.*?\]"""), "").trim().ifBlank { epNumRaw }
                val numeric = parseFirstInt(cleanNumLabel, 1)
                EpisodeItem(
                    number = cleanNumLabel,
                    numericNum = numeric,
                    title = epTitle.ifBlank { "Episode $cleanNumLabel" },
                    target = epUrl,
                    timeAgo = ""
                )
            }.toList()

            val maxEp = episodes.maxOfOrNull { it.numericNum } ?: episodes.size.coerceAtLeast(1)

            return ShowDetails(
                id = "ld_$slug",
                provider = PROVIDER_LD,
                detailUrl = detailUrl,
                title = title,
                desc = desc.ifBlank { "Watch in HD with English subtitles." },
                genre = genre,
                rating = rating,
                year = "",
                poster = poster,
                banner = poster,
                totalEps = maxEp,
                episodes = episodes
            )
        }

        fun parseLuciferEpisodeStream(html: String): Pair<StreamResolution?, List<String>> {
            val mirrors = LD_MIRROR_OPT_RE.findAll(html)
                .map { it.groupValues[1].trim() }
                .distinct()
                .toList()

            val pembedStart = html.indexOf("id=\"pembed\"").let {
                if (it >= 0) it else html.indexOf("id='pembed'")
            }
            if (pembedStart < 0) {
                return Pair(null, mirrors)
            }

            val navIndex = html.indexOf("class=\"item video-nav\"", pembedStart).let {
                if (it >= 0) it else html.indexOf("class=\"mobius\"", pembedStart)
            }
            val pembedEnd = if (navIndex > pembedStart) navIndex else minOf(html.length, pembedStart + 4000)
            val pembedHtml = html.substring(pembedStart, pembedEnd)

            val durationSec = LD_DURATION_META_RE.find(pembedHtml)?.groupValues?.get(1)?.toIntOrNull() ?: 0
            val urls = LinkedHashSet<String>()

            LD_META_EMBED_RE.findAll(pembedHtml).forEach { m ->
                val url = decodeHtmlEntities(m.groupValues[1]).trim()
                if (isAllowedEmbedHost(url)) urls.add(url)
            }
            LD_IFRAME_SRC_RE.findAll(pembedHtml).forEach { m ->
                val url = decodeHtmlEntities(m.groupValues[1]).trim()
                if (isAllowedEmbedHost(url)) urls.add(url)
            }
            LD_DM_SCRIPT_RE.findAll(pembedHtml).forEach { m ->
                val playerId = m.groupValues[1]
                val videoId = m.groupValues[2]
                urls.add("https://geo.dailymotion.com/player/$playerId.html?video=$videoId")
            }

            val stream = if (urls.isNotEmpty()) {
                StreamResolution(streamType = "iframe", urls = urls.toList(), durationSec = durationSec)
            } else {
                null
            }
            return Pair(stream, mirrors)
        }

        fun mergeAndInterleave(
            primaryA: List<CatalogItem>,
            primaryB: List<CatalogItem>,
            maxSize: Int
        ): List<CatalogItem> {
            val result = ArrayList<CatalogItem>(minOf(maxSize, primaryA.size + primaryB.size))
            val seenIds = HashSet<String>()
            val seenTitles = HashSet<String>()

            var idxA = 0
            var idxB = 0
            var pickA = true

            while (result.size < maxSize && (idxA < primaryA.size || idxB < primaryB.size)) {
                val fromA = pickA && idxA < primaryA.size || idxB >= primaryB.size
                val candidate = if (fromA) primaryA[idxA++] else primaryB[idxB++]

                if (!seenIds.add(candidate.id)) continue
                val normTitle = normalizeTitle(candidate.title)
                if (normTitle.isNotBlank() && !seenTitles.add(normTitle)) continue
                result.add(candidate)
                pickA = !fromA
            }
            return result
        }

        fun decodeHtmlEntities(input: String): String {
            if (!input.contains('&')) return input
            var text = input
                .replace("&amp;", "&")
                .replace("&quot;", "\"")
                .replace("&#039;", "'")
                .replace("&#39;", "'")
                .replace("&apos;", "'")
                .replace("&lt;", "<")
                .replace("&gt;", ">")
                .replace("&nbsp;", " ")
                .replace("&#8211;", "–")
                .replace("&#8212;", "—")
                .replace("&#8217;", "’")
                .replace("&#8216;", "‘")
                .replace("&#8220;", "“")
                .replace("&#8221;", "”")
                .replace("&#038;", "&")

            text = NUMERIC_ENTITY_RE.replace(text) { m ->
                val raw = m.groupValues[1]
                val code = if (raw.startsWith("x", ignoreCase = true)) {
                    raw.substring(1).toIntOrNull(16)
                } else {
                    raw.toIntOrNull(10)
                }
                if (code != null && code in 1..0x10FFFF) {
                    String(Character.toChars(code))
                } else {
                    m.value
                }
            }
            return text
        }

        private fun isAllowedEmbedHost(url: String): Boolean {
            val lower = url.lowercase()
            if (!lower.startsWith("https://") && !lower.startsWith("http://")) return false
            val blocked = listOf(
                "luciferdonghua.in",
                "t.co/",
                "blogspot.com",
                "doubleclick.net",
                "googlesyndication.com",
                "googleadservices.com"
            )
            return blocked.none { lower.contains(it) }
        }

        private fun resolveAhUrl(relOrAbs: String): String {
            return when {
                relOrAbs.startsWith("http://") || relOrAbs.startsWith("https://") -> relOrAbs
                relOrAbs.startsWith("/") -> "https://animeheaven.me$relOrAbs"
                else -> "$AH_BASE$relOrAbs"
            }
        }

        private fun interleaveTwo(first: List<CatalogItem>, second: List<CatalogItem>): List<CatalogItem> {
            val out = ArrayList<CatalogItem>(first.size + second.size)
            val max = maxOf(first.size, second.size)
            for (i in 0 until max) {
                if (i < first.size) out.add(first[i])
                if (i < second.size) out.add(second[i])
            }
            return out
        }

        private fun dedupeById(items: List<CatalogItem>): List<CatalogItem> {
            val seen = HashSet<String>(items.size)
            val out = ArrayList<CatalogItem>(items.size)
            for (item in items) {
                if (seen.add(item.id)) out.add(item)
            }
            return out
        }

        private fun normalizeTitle(title: String): String {
            return TITLE_NORM_RE.replace(title.lowercase(), " ").trim()
        }

        private fun looksLikeMovieTitle(title: String): Boolean {
            val lower = title.lowercase()
            return lower.contains("movie") || lower.contains(" film") || lower.endsWith("film")
        }

        private fun cleanText(raw: String): String {
            val noTags = HTML_TAG_RE.replace(raw, " ")
            return MULTI_SPACE_RE.replace(decodeHtmlEntities(noTags), " ").trim()
        }

        private fun parseFirstInt(text: String, fallback: Int): Int {
            return LEADING_DIGITS_RE.find(text)?.groupValues?.get(1)?.toIntOrNull() ?: fallback
        }

        private fun defaultHttpGet(url: String, headers: Map<String, String>): String {
            val conn = (URL(url).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                instanceFollowRedirects = true
                connectTimeout = 8000
                readTimeout = 10000
                setRequestProperty("User-Agent", USER_AGENT)
                setRequestProperty("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
                setRequestProperty("Accept-Language", "en-US,en;q=0.9")
                for ((k, v) in headers) {
                    setRequestProperty(k, v)
                }
            }
            try {
                val code = conn.responseCode
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                if (stream == null || code !in 200..299) {
                    throw IllegalStateException("HTTP $code for $url")
                }
                BufferedReader(InputStreamReader(stream, StandardCharsets.UTF_8)).use { reader ->
                    val sb = StringBuilder()
                    val buf = CharArray(8192)
                    while (true) {
                        val read = reader.read(buf)
                        if (read < 0) break
                        sb.append(buf, 0, read)
                    }
                    return sb.toString()
                }
            } finally {
                conn.disconnect()
            }
        }

        fun errorJson(message: String): String {
            return """{"ok":false,"error":${jsonString(message)}}"""
        }

        fun jsonString(value: String): String {
            val sb = StringBuilder(value.length + 8)
            sb.append('"')
            for (ch in value) {
                when (ch) {
                    '"' -> sb.append("\\\"")
                    '\\' -> sb.append("\\\\")
                    '\b' -> sb.append("\\b")
                    '\u000C' -> sb.append("\\f")
                    '\n' -> sb.append("\\n")
                    '\r' -> sb.append("\\r")
                    '\t' -> sb.append("\\t")
                    '<' -> sb.append("\\u003C")
                    '>' -> sb.append("\\u003E")
                    else -> {
                        if (ch.code < 0x20) {
                            sb.append("\\u").append(ch.code.toString(16).padStart(4, '0'))
                        } else {
                            sb.append(ch)
                        }
                    }
                }
            }
            sb.append('"')
            return sb.toString()
        }

        private fun appendCatalogArray(sb: StringBuilder, items: List<CatalogItem>) {
            sb.append('[')
            items.forEachIndexed { idx, item ->
                if (idx > 0) sb.append(',')
                sb.append('{')
                sb.append("\"id\":").append(jsonString(item.id)).append(',')
                sb.append("\"provider\":").append(jsonString(item.provider)).append(',')
                sb.append("\"type\":").append(jsonString(item.type)).append(',')
                sb.append("\"title\":").append(jsonString(item.title)).append(',')
                sb.append("\"genre\":").append(jsonString(item.genre)).append(',')
                sb.append("\"rating\":").append(jsonString(item.rating)).append(',')
                sb.append("\"duration\":").append(jsonString(item.duration)).append(',')
                sb.append("\"desc\":").append(jsonString(item.desc)).append(',')
                sb.append("\"poster\":").append(jsonString(item.poster)).append(',')
                sb.append("\"banner\":").append(jsonString(item.banner)).append(',')
                sb.append("\"detailUrl\":").append(jsonString(item.detailUrl)).append(',')
                sb.append("\"currentEp\":").append(item.currentEp).append(',')
                sb.append("\"totalEps\":").append(item.totalEps).append(',')
                sb.append("\"badge\":").append(jsonString(item.badge))
                sb.append('}')
            }
            sb.append(']')
        }

        private fun appendShowDetails(sb: StringBuilder, details: ShowDetails) {
            sb.append('{')
            sb.append("\"id\":").append(jsonString(details.id)).append(',')
            sb.append("\"provider\":").append(jsonString(details.provider)).append(',')
            sb.append("\"detailUrl\":").append(jsonString(details.detailUrl)).append(',')
            sb.append("\"title\":").append(jsonString(details.title)).append(',')
            sb.append("\"desc\":").append(jsonString(details.desc)).append(',')
            sb.append("\"genre\":").append(jsonString(details.genre)).append(',')
            sb.append("\"rating\":").append(jsonString(details.rating)).append(',')
            sb.append("\"year\":").append(jsonString(details.year)).append(',')
            sb.append("\"poster\":").append(jsonString(details.poster)).append(',')
            sb.append("\"banner\":").append(jsonString(details.banner)).append(',')
            sb.append("\"totalEps\":").append(details.totalEps).append(',')
            sb.append("\"episodes\":[")
            details.episodes.forEachIndexed { idx, ep ->
                if (idx > 0) sb.append(',')
                sb.append('{')
                sb.append("\"number\":").append(jsonString(ep.number)).append(',')
                sb.append("\"numericNum\":").append(ep.numericNum).append(',')
                sb.append("\"title\":").append(jsonString(ep.title)).append(',')
                sb.append("\"target\":").append(jsonString(ep.target)).append(',')
                sb.append("\"timeAgo\":").append(jsonString(ep.timeAgo))
                sb.append('}')
            }
            sb.append("]}")
        }

        private fun appendStreamResolution(sb: StringBuilder, stream: StreamResolution) {
            sb.append('{')
            sb.append("\"streamType\":").append(jsonString(stream.streamType)).append(',')
            sb.append("\"durationSec\":").append(stream.durationSec).append(',')
            sb.append("\"urls\":[")
            stream.urls.forEachIndexed { idx, u ->
                if (idx > 0) sb.append(',')
                sb.append(jsonString(u))
            }
            sb.append("]}")
        }
    }
}
