package com.urbandevice.streamos

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.Executors

class AnimeCatalogEngineTest {

    private fun resolveAssetsDir(): File {
        val candidates = listOf(
            File("src/main/assets"),
            File("app/src/main/assets")
        )
        return candidates.firstOrNull { it.isDirectory }
            ?: error("Could not locate src/main/assets")
    }

    @Test
    fun parsesAnimeHeavenBannersAndChartFeeds() {
        val popularHtml = """
            <div id='slide' class='slide1 ani'>
              <a href='anime.php?0pqfl'><img class='bannerimg' src='image.php?g9lr9' alt='Black Clover'></a>
            </div>
            <div class='chart bc1'>
              <div class='chartimg'><a href='anime.php?0pqfl'><img class='coverimg' src='image.php?82gob' alt='Black Clover 2nd Season' loading='lazy'><div class='chartepm bc2 c1'>1</div></a></div>
              <div class='chartep c2'>1</div>
              <div class='chartinfo'><div class='charttitle c'><a href='anime.php?0pqfl' class='c'>Black Clover 2nd Season</a></div></div>
            </div>
        """.trimIndent()

        val banners = AnimeCatalogEngine.parseAnimeHeavenBanners(popularHtml)
        assertEquals("https://animeheaven.me/image.php?g9lr9", banners["0pqfl"])

        val popItems = AnimeCatalogEngine.parseAnimeHeavenChart(popularHtml, isRecentFeed = false, banners = banners)
        assertEquals(1, popItems.size)
        val pop = popItems[0]
        assertEquals("ah_0pqfl", pop.id)
        assertEquals("ah", pop.provider)
        assertEquals("series", pop.type)
        assertEquals("Black Clover 2nd Season", pop.title)
        assertEquals("Trending #1", pop.duration)
        assertEquals("★ Top 1", pop.rating)
        assertEquals("https://animeheaven.me/image.php?82gob", pop.poster)
        assertEquals("https://animeheaven.me/image.php?g9lr9", pop.banner)

        val newHtml = """
            <div class='chart bc1'>
              <div class='chartimg'><a href='anime.php?usmn1'><img class='coverimg' src='image.php?295vq' alt='Dreamland' loading='lazy'><div class='chartepm bc2 c1'>8</div></a></div>
              <div class='chartep c2'>8</div>
              <div class='chartinfo'><div class='charttitle c'><a href='anime.php?usmn1' class='c'>Dreamland</a></div><div class='charttimer c2'>6 h ago</div></div>
            </div>
        """.trimIndent()

        val newItems = AnimeCatalogEngine.parseAnimeHeavenChart(newHtml, isRecentFeed = true)
        assertEquals(1, newItems.size)
        assertEquals("Ep 8", newItems[0].duration)
        assertEquals(8, newItems[0].currentEp)
        assertTrue(newItems[0].desc.contains("6 h ago"))
    }

    @Test
    fun parsesAnimeHeavenGridDetailsAndGateStreams() {
        val movieHtml = """
            <div class='similarimg'><div class='p1'><a href='anime.php?hdkv6'><img class='coverimg' src='image.php?u63vk' alt='Slime Movie: Scarlet Bond' width='480' height='270'></a><div class='similarname c'><a href='anime.php?hdkv6' class='c'>Slime Movie: Scarlet Bond</a></div></div></div>
        """.trimIndent()
        val movies = AnimeCatalogEngine.parseAnimeHeavenGrid(movieHtml, itemType = "movie")
        assertEquals(1, movies.size)
        assertEquals("movie", movies[0].type)
        assertEquals("ah_hdkv6", movies[0].id)

        val detailHtml = """
            <div class='info bc1'>
              <div class='infoimg'><img class='posterimg' src='https://animeheaven.me/image.php?xnpn4' alt='Poster'></div>
              <div class='infodiv'>
                <div class='infotitle c'>Black Clover &amp; Friends</div>
                <div class='infodes c'>Magic knights in a world of <b>grimoires</b>.</div>
                <div class='infotags c'>Tags: <a href='#'><div class='boxitem bc2 c1'>Action</div></a><a href='#'><div class='boxitem bc2 c1'>Fantasy</div></a></div>
                <div class='infoyear c'>Episodes: <div class='inline c2'>10+</div> Year: <div class='inline c2'>2026</div> Score: <div class='inline c2'>8.9</div></div>
                <div class='infobook c'></div>
              </div>
            </div>
            <div class='linetitle2 c2'>
              <a class='c' id ="fe4726a7b2701f8318bbfd84e2f6cd39" onclick='gatea("fe4726a7b2701f8318bbfd84e2f6cd39")' href= 'gate.php'>
                <div class='trackep0 watch bc2'><div class='trackep watchb bc'><div class='watch1 bc c'>Episode</div><div class=' watch2 bc '>10</div><div class='watch1 bc c'>12 h ago</div></div></div>
              </a>
              <a class='c' id ="b3a0016b69736eb35f1a17bfd7e9c5cb" onclick='gatea("b3a0016b69736eb35f1a17bfd7e9c5cb")' href= 'gate.php'>
                <div class='trackep0 watch bc2'><div class='trackep watchb bc'><div class='watch1 bc c'>Episode</div><div class=' watch2 bc '>9</div><div class='watch1 bc c'>7 d ago</div></div></div>
              </a>
            </div>
        """.trimIndent()
        val details = AnimeCatalogEngine.parseAnimeHeavenDetails("https://animeheaven.me/anime.php?0pqfl", detailHtml)
        assertEquals("Black Clover & Friends", details.title)
        assertEquals("Anime • Action, Fantasy", details.genre)
        assertEquals("★ 8.9", details.rating)
        assertEquals(2, details.episodes.size)
        assertEquals("10", details.episodes[0].number)
        assertEquals("fe4726a7b2701f8318bbfd84e2f6cd39", details.episodes[0].target)
        assertEquals("12 h ago", details.episodes[0].timeAgo)

        val gateHtml = """
            <!-- <video><source src='https://dead.animeheaven.me/video.mp4?old' type='video/mp4'></video> -->
            <video id='vid' controls autoplay>
              <source src='https://cv.animeheaven.me/video.mp4?fe4726a7b2701f8318bbfd84e2f6cd39&amp;abc' type='video/mp4'>
              <source src='https://ct.animeheaven.me/video.mp4?fe4726a7b2701f8318bbfd84e2f6cd39&amp;abc&amp;error' type='video/mp4'>
              <source src='https://ck.animeheaven.me/video.mp4?fe4726a7b2701f8318bbfd84e2f6cd39&amp;abc&amp;error2' type='video/mp4'>
            </video>
        """.trimIndent()
        val stream = AnimeCatalogEngine.parseAnimeHeavenGateStreams(gateHtml)
        assertEquals("video", stream.streamType)
        assertEquals(3, stream.urls.size)
        assertTrue(stream.urls.none { it.contains("dead.animeheaven.me") })
        assertEquals("https://cv.animeheaven.me/video.mp4?fe4726a7b2701f8318bbfd84e2f6cd39&abc", stream.urls[0])

        val decoyGateHtml = """
            <video><source src='https://ax.animeheaven.me/video.mp4?74073c8cd9cc129bd13fc7407fa81220&amp;6162a8cdcd9b9c5d6162a8cdcd9b9c5d' type='video/mp4'></video>
        """.trimIndent()
        val decoyOnly = AnimeCatalogEngine.parseAnimeHeavenGateStreamsForKey(decoyGateHtml, "fe4726a7b2701f8318bbfd84e2f6cd39")
        assertTrue(decoyOnly.urls.isEmpty())
        val realStream = AnimeCatalogEngine.parseAnimeHeavenGateStreamsForKey(
            decoyGateHtml + gateHtml,
            "fe4726a7b2701f8318bbfd84e2f6cd39"
        )
        assertEquals(3, realStream.urls.size)
        assertTrue(realStream.urls.none { it.contains("74073c8cd9cc129bd13fc7407fa81220") })
    }

    @Test
    fun parsesLuciferListingsDetailsAndScopedStreams() {
        val listHtml = """
            <article class="bs" itemscope="itemscope">
              <div class="bsx">
                <a href="https://luciferdonghua.in/anime/renegade-immortal-xian-ni/" title="Renegade Immortal">
                  <div class="limit">
                    <div class="typez TV">DONGHUA</div>
                    <div class="bt"><span class="epx">Ongoing</span></div>
                    <img src="https://i1.wp.com/luciferdonghua.in/wp-content/uploads/2026/01/ri.webp?resize=247,350"/>
                  </div>
                  <div class="tt"><h2 itemprop="headline">Renegade Immortal &#8211; Xian Ni</h2></div>
                </a>
              </div>
            </article>
            <article class="bs" itemscope="itemscope">
              <div class="bsx">
                <a href="https://luciferdonghua.in/anime/into-the-mortal-world-movie/" title="Into The Mortal World">
                  <div class="limit">
                    <div class="typez Movie">Movie</div>
                    <div class="bt"><span class="epx">Completed</span></div>
                    <img src="https://i1.wp.com/luciferdonghua.in/wp-content/uploads/2025/01/itmw.webp?resize=247,350&ssl=1"/>
                  </div>
                  <div class="tt"><h2 itemprop="headline">Into The Mortal World</h2></div>
                </a>
              </div>
            </article>
        """.trimIndent()

        val seriesOnly = AnimeCatalogEngine.parseLuciferListings(listHtml, defaultType = "series", isPopular = true)
        assertEquals(1, seriesOnly.size)
        assertEquals("ld_renegade-immortal-xian-ni", seriesOnly[0].id)
        assertEquals("https://i1.wp.com/luciferdonghua.in/wp-content/uploads/2026/01/ri.webp", seriesOnly[0].poster)
        assertEquals("Renegade Immortal – Xian Ni", seriesOnly[0].title)

        val movies = AnimeCatalogEngine.parseLuciferListings(listHtml, defaultType = "movie", isPopular = true)
        assertEquals(2, movies.size)
        assertEquals("https://i1.wp.com/luciferdonghua.in/wp-content/uploads/2025/01/itmw.webp?ssl=1", movies[1].poster)

        val detailHtml = """
            <h1>Renegade Immortal</h1>
            <div class="thumb"><img src="https://i1.wp.com/luciferdonghua.in/wp-content/uploads/2026/01/ri.webp?resize=247,350"/></div>
            <strong>Rating 8.5</strong>
            <div class="genxed"><a href="#">Action</a><a href="#">Cultivation</a></div>
            <div class="entry-content">
              <p>Wang Lin seeks immortality.</p>
              <p>Watch online full on some seo line</p>
            </div>
            <li data-index="0"><a href="https://luciferdonghua.in/ri-ep-169/"><div class="epl-num">169 [4K]</div><div class="epl-title">Episode 169</div></a></li>
        """.trimIndent()
        val details = AnimeCatalogEngine.parseLuciferDetails("https://luciferdonghua.in/anime/renegade-immortal-xian-ni/", detailHtml)
        assertEquals("★ 8.5", details.rating)
        assertEquals("Donghua • Action, Cultivation", details.genre)
        assertEquals("Wang Lin seeks immortality.", details.desc)
        assertEquals(1, details.episodes.size)
        assertEquals(169, details.episodes[0].numericNum)

        val epHtml = """
            <iframe src="https://luciferdonghua.in/bitcoin-price-prediction-2025.html"></iframe>
            <iframe src="https://t.co/adlink"></iframe>
            <div id="pembed">
              <meta itemprop="duration" content="P1260S">
              <meta itemprop="embedUrl" content="https://geo.dailymotion.com/player/xdcdz.html?video=abc123">
            </div>
            <div class="item video-nav">
              <select class="mirror">
                <option value="https://luciferdonghua.in/ri-ep-169/v/1/">DM</option>
                <option value="https://luciferdonghua.in/ri-ep-169/v/2/">Rumble</option>
              </select>
            </div>
        """.trimIndent()
        val (stream, mirrors) = AnimeCatalogEngine.parseLuciferEpisodeStream(epHtml)
        assertNotNull(stream)
        assertEquals("iframe", stream?.streamType)
        assertEquals(1260, stream?.durationSec)
        assertEquals(listOf("https://geo.dailymotion.com/player/xdcdz.html?video=abc123"), stream?.urls)
        assertEquals(2, mirrors.size)
    }

    @Test
    fun mergeAndInterleaveDeduplicatesAndValidatorsBlockBadTargets() {
        val a = listOf(
            AnimeCatalogEngine.CatalogItem("ah_1", "ah", "series", "Solo Leveling", "Anime", "★ 1", "Ep 1", "", "p1", "b1", "https://animeheaven.me/anime.php?1", 1, 1, "HD"),
            AnimeCatalogEngine.CatalogItem("ah_2", "ah", "series", "Frieren", "Anime", "★ 2", "Ep 1", "", "p2", "b2", "https://animeheaven.me/anime.php?2", 1, 1, "HD")
        )
        val b = listOf(
            AnimeCatalogEngine.CatalogItem("ld_1", "ld", "series", "Solo Leveling!", "Donghua", "★ Popular", "Ongoing", "", "p3", "b3", "https://luciferdonghua.in/anime/sl/", 1, 1, "HD"),
            AnimeCatalogEngine.CatalogItem("ld_2", "ld", "series", "Renegade Immortal", "Donghua", "★ Popular", "Ongoing", "", "p4", "b4", "https://luciferdonghua.in/anime/ri/", 1, 1, "HD")
        )
        val merged = AnimeCatalogEngine.mergeAndInterleave(a, b, maxSize = 10)
        assertEquals(listOf("ah_1", "ld_2", "ah_2"), merged.map { it.id })

        assertTrue(AnimeCatalogEngine.isValidDetailUrl("ah", "https://animeheaven.me/anime.php?0pqfl"))
        assertFalse(AnimeCatalogEngine.isValidDetailUrl("ah", "https://evil.example/anime.php?0pqfl"))
        assertTrue(AnimeCatalogEngine.isValidDetailUrl("ld", "https://luciferdonghua.in/anime/renegade/"))
        assertFalse(AnimeCatalogEngine.isValidDetailUrl("ld", "javascript:alert(1)"))

        assertTrue(AnimeCatalogEngine.isValidEpisodeTarget("ah", "fe4726a7b2701f8318bbfd84e2f6cd39"))
        assertFalse(AnimeCatalogEngine.isValidEpisodeTarget("ah", "https://animeheaven.me/gate.php"))
        assertTrue(AnimeCatalogEngine.isValidEpisodeTarget("ld", "https://luciferdonghua.in/ep-1/"))
        assertFalse(AnimeCatalogEngine.isValidEpisodeTarget("ld", "https://evil.com/ep-1/"))
    }

    @Test
    fun loadCatalogAggregatesInParallelAndEscapesJson() {
        val engine = AnimeCatalogEngine(fetcher = { url, _ ->
            when {
                url.contains("animeheaven.me/popular.php") -> """
                    <div class='chart bc1'><div class='chartimg'><a href='anime.php?a1'><img class='coverimg' src='image.php?i1' alt='Show "Alpha"'></a></div><div class='chartepm'>1</div></div>
                """.trimIndent()
                url.contains("luciferdonghua.in/anime/?status=&type=&order=update") -> """
                    <article class="bs"><div class="bsx"><a href="https://luciferdonghua.in/anime/beta-show/"><div class="typez TV">DONGHUA</div><span class="epx">Ongoing</span><img src="https://i1.wp.com/luciferdonghua.in/b.webp?resize=247,350"/><h2 itemprop="headline">Beta\Show</h2></a></div></article>
                """.trimIndent()
                else -> ""
            }
        })
        val executor = Executors.newFixedThreadPool(4)
        try {
            val json = engine.loadCatalog(executor, forceRefresh = true)
            assertTrue(json.startsWith("""{"ok":true,"series":["""))
            assertTrue(json.contains("""Show \"Alpha\""""))
            assertTrue(json.contains("""Beta\\Show"""))
            assertTrue(json.contains("ah_a1"))
            assertTrue(json.contains("ld_beta-show"))
        } finally {
            executor.shutdownNow()
        }
    }

    @Test
    fun legacyNetflixHubRemovedAndBridgeExposesNoHardcodedVideoUrl() {
        val assetsDir = resolveAssetsDir()
        assertFalse(File(assetsDir, "netflix_hub.html").exists())
        val bridge = File(assetsDir, "iframe_bridge.js").readText()
        assertFalse(bridge.contains("k6hsHGnP9ZKm8nNdxcq"))
    }
}
