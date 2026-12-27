package animeengine

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"streamflix-api/internal/cache"
)

const sampleAHChartHTML = `
<a href='anime.php?abc123'><img class='bannerimg' src='image.php?ban999'></a>
<div class='chart bc1'>
  <a href='anime.php?abc123'><img class='coverimg' src='image.php?cov1' alt='Solo Leveling'></a>
  <div class='chartepm'>1</div>
  <div class='chartep'>12</div>
  <div class='charttitle'><a href='anime.php?abc123'>Solo Leveling</a></div>
  <div class='charttimer'>2h ago</div>
</div>
`

const sampleLDHTML = `
<article class="bs">
  <a href="https://luciferdonghua.in/anime/renegade-immortal/" title="Renegade Immortal">
    <div class="typez">ONA</div>
    <span class="epx">Ep 64</span>
    <img src="https://cdn.example.com/renegade.jpg?resize=200,300">
    <h2 itemprop="headline">Renegade Immortal</h2>
  </a>
</article>
`

const sampleLDStreamHTML = `
<div id="pembed">
  <meta itemprop="duration" content="P1200S">
  <iframe src="https://player.example.com/embed/123"></iframe>
</div>
<div class="item video-nav"></div>
<option value="https://luciferdonghua.in/renegade-ep-64/v/2/">Mirror 2</option>
`

func TestParsersAndEngine(t *testing.T) {
	banners := ParseAnimeHeavenBanners(sampleAHChartHTML)
	if banners["abc123"] != AHBase+"image.php?ban999" {
		t.Fatalf("unexpected banner: %+v", banners)
	}

	ahItems := ParseAnimeHeavenChart(sampleAHChartHTML, true, banners)
	if len(ahItems) != 1 || ahItems[0].ID != "ah_abc123" || ahItems[0].CurrentEp != 12 {
		t.Fatalf("unexpected ah items: %+v", ahItems)
	}

	ldItems := ParseLuciferListings(sampleLDHTML, "series", true)
	if len(ldItems) != 1 || ldItems[0].ID != "ld_renegade-immortal" {
		t.Fatalf("unexpected ld items: %+v", ldItems)
	}
	if strings.Contains(ldItems[0].Poster, "resize=") {
		t.Fatalf("expected wp resize stripped, got %s", ldItems[0].Poster)
	}

	stream, mirrors := ParseLuciferEpisodeStream(sampleLDStreamHTML)
	if stream == nil || stream.StreamType != "iframe" || len(stream.URLs) != 1 || stream.DurationSec != 1200 {
		t.Fatalf("unexpected stream: %+v", stream)
	}
	if len(mirrors) != 1 {
		t.Fatalf("expected 1 mirror, got %d", len(mirrors))
	}

	gate := ParseAnimeHeavenGateStreams(`<!-- <source src='https://fake.com/video.mp4'> --><source src='https://cdn.ah/video.mp4'>`)
	if len(gate.URLs) != 1 || gate.URLs[0] != "https://cdn.ah/video.mp4" {
		t.Fatalf("unexpected gate urls: %+v", gate.URLs)
	}

	// Verify AnimeHeaven 3-second decoy clips are rejected even when uncommented
	decoyOnlyHTML := `<video><source src='https://ax.animeheaven.me/video.mp4?74073c8cd9cc129bd13fc7407fa81220&6162a8cdcd9b9c5d6162a8cdcd9b9c5d' type='video/mp4'></video>`
	decoyRes := ParseAnimeHeavenGateStreamsForKey(decoyOnlyHTML, "9edda4613ab62d8826c69dea923e7009")
	if len(decoyRes.URLs) != 0 {
		t.Fatalf("expected decoy-only gate HTML to return 0 URLs, got: %+v", decoyRes.URLs)
	}
	mixedGateHTML := decoyOnlyHTML + `<video id='vid'><source src='https://fi.animeheaven.me/video.mp4?9edda4613ab62d8826c69dea923e7009&b2ae1dfa3dec7d8825285b24857c148e' type='video/mp4'></video>`
	realRes := ParseAnimeHeavenGateStreamsForKey(mixedGateHTML, "9edda4613ab62d8826c69dea923e7009")
	if len(realRes.URLs) != 1 || !strings.Contains(realRes.URLs[0], "9edda4613ab62d8826c69dea923e7009") {
		t.Fatalf("expected only real episode stream matching key, got: %+v", realRes.URLs)
	}

	store := cache.NewMemoryStore()
	eng := NewEngine(store, func(ctx context.Context, targetURL string, headers map[string]string) (string, error) {
		if strings.Contains(targetURL, "animeheaven.me") {
			return sampleAHChartHTML, nil
		}
		if strings.Contains(targetURL, "animexin.dev") {
			return sampleAXListHTML, nil
		}
		return sampleLDHTML, nil
	})
	cat := eng.LoadCatalog(context.Background(), true)
	if !cat.Ok || len(cat.Series) < 2 {
		t.Fatalf("expected merged catalog series >= 2, got %+v", cat)
	}

	if y := ParseReleaseYear("Renegade Immortal: Battle of Gods – Movie (2005)"); y != 2005 {
		t.Fatalf("expected year 2005, got %d", y)
	}
	if y := ParseReleaseYear("No Year Here"); y != 0 {
		t.Fatalf("expected year 0, got %d", y)
	}

	sampleHome := `
<div class="releases"><h3>Popular Today</h3></div>
<article class="bs">
  <a href="https://luciferdonghua.in/renegade-immortal-xian-ni-episode-170-lucifer-donghua/" title="Renegade Immortal [Xian Ni] Episode 170 English Sub">
    <h2 itemprop="headline">Renegade Immortal [Xian Ni] Episode 170 English Sub</h2>
  </a>
</article>
<div class="releases"><h3>Latest Release</h3></div>
<article class="bs">
  <a href="https://luciferdonghua.in/tales-of-herding-gods-2024-episode-112-lucifer-donghua/" title="Tales of Herding Gods (2024) Episode 112 English Sub">
    <h2 itemprop="headline">Tales of Herding Gods (2024) Episode 112 English Sub</h2>
  </a>
</article>
`
	popHits, latestHits := ParseLuciferHomepageSections(sampleHome)
	if len(popHits) != 1 || popHits[0].EpisodeNum != 170 || popHits[0].NormalizedTitle != "renegade immortal xian ni" {
		t.Fatalf("unexpected popHits: %+v", popHits)
	}
	if len(latestHits) != 1 || latestHits[0].EpisodeNum != 112 {
		t.Fatalf("unexpected latestHits: %+v", latestHits)
	}

	activeSeries := CatalogItem{
		Type:         "series",
		PriorityTags: []string{"popular_today", "latest_release"},
	}
	oldMovie := CatalogItem{
		Type:         "movie",
		ReleaseYear:  2005,
		PriorityTags: []string{"top_movies"},
	}
	if ScoreCatalogItem(activeSeries, 0) <= ScoreCatalogItem(oldMovie, 0) {
		t.Fatalf("expected popular_today+latest_release series (%.1f) to outrank 2005 movie (%.1f)",
			ScoreCatalogItem(activeSeries, 0), ScoreCatalogItem(oldMovie, 0))
	}
}

func TestResolveLuciferWithMirrorsCollectsAndPrioritizesWorkingMirrors(t *testing.T) {
	store := cache.NewMemoryStore()
	eng := NewEngine(store, func(ctx context.Context, targetURL string, headers map[string]string) (string, error) {
		if targetURL == "https://luciferdonghua.in/swallowed-ep-1/" {
			return `
<div id="pembed">
  <iframe src="https://filelions.online/v/dead404"></iframe>
</div>
<div class="item video-nav"></div>
<option value="https://luciferdonghua.in/swallowed-ep-1/v/1/">Mirror 1</option>
<option value="https://luciferdonghua.in/swallowed-ep-1/v/2/">Mirror 2</option>
`, nil
		}
		if targetURL == "https://luciferdonghua.in/swallowed-ep-1/v/2/" {
			return `
<div id="pembed">
  <meta itemprop="duration" content="P943S">
  <meta itemprop="embedUrl" content="https://geo.dailymotion.com/player/xbj0x.html?video=k5GhsaYewN5FWHzwjGG">
</div>
<div class="item video-nav"></div>
`, nil
		}
		return "", nil
	})
	eng.prober = func(ctx context.Context, targetURL string) bool {
		return !strings.Contains(targetURL, "dead404")
	}

	res, err := eng.ResolveEpisodeStream(context.Background(), ProviderLD, "https://luciferdonghua.in/swallowed-ep-1/", "https://luciferdonghua.in/anime/swallowed/")
	if err != nil {
		t.Fatalf("expected resolved stream, got error: %v", err)
	}
	if len(res.URLs) != 1 || !strings.Contains(res.URLs[0], "geo.dailymotion.com") {
		t.Fatalf("expected dead filelions dropped and dailymotion selected, got: %+v", res.URLs)
	}
	if res.DurationSec != 943 {
		t.Fatalf("expected mirror duration 943, got %d", res.DurationSec)
	}
}

func TestResolveLuciferUnpacksYurnDropsDeadLplaygoAndMisterDonghua(t *testing.T) {
	yurnHTML := `<script>eval(function(p,a,c,k,e,d){e=function(c){return c};if(!''.replace(/^/,String)){while(c--){d[c]=k[c]||c}k=[function(e){return d[e]}];e=function(){return'\\w+'};c=1};while(c--){if(k[c]){p=p.replace(new RegExp('\\b'+e(c)+'\\b','g'),k[c])}}return p}('0 1={"2":"3://4.5.6/7/8.9?t=ok"};',10,10,'var|links|hls2|https|cdn1|acek|com|hls2|good|m3u8'.split('|'),0,{}))</script>`
	deadLplaygoHTML := `<script>eval(function(p,a,c,k,e,d){e=function(c){return c};if(!''.replace(/^/,String)){while(c--){d[c]=k[c]||c}k=[function(e){return d[e]}];e=function(){return'\\w+'};c=1};while(c--){if(k[c]){p=p.replace(new RegExp('\\b'+e(c)+'\\b','g'),k[c])}}return p}('0("1").2({3:[{4:"5://6.7.8/9/a.b"}]});',12,12,'jwplayer|vplayer|setup|sources|file|https|edge|tnmr|org|hls2|dead|m3u8'.split('|'),0,{}))</script>`

	eng := NewEngine(cache.NewMemoryStore(), func(ctx context.Context, targetURL string, headers map[string]string) (string, error) {
		switch targetURL {
		case "https://luciferdonghua.in/soul-land-ep-182/":
			return `
<div id="pembed"><iframe src="https://geo.dailymotion.com/player/xdcdz.html?video=kfI1Fcko6kUClUNmxxM"></iframe></div>
<div class="item video-nav"></div>
<option value="https://luciferdonghua.in/soul-land-ep-182/v/2/">M2</option>
<option value="https://luciferdonghua.in/soul-land-ep-182/v/3/">M3</option>
<option value="https://luciferdonghua.in/soul-land-ep-182/v/4/">M4</option>
`, nil
		case "https://luciferdonghua.in/soul-land-ep-182/v/2/":
			return `<div id="pembed"><iframe src="https://yurn.online/embed/aj5ocswb2djm"></iframe></div>`, nil
		case "https://luciferdonghua.in/soul-land-ep-182/v/3/":
			return `<div id="pembed"><iframe src="https://lplaygo.com/e/h3g7pm9vhopj"></iframe></div>`, nil
		case "https://luciferdonghua.in/soul-land-ep-182/v/4/":
			return `<div id="pembed"><iframe src="https://misterdonghua.in/#dcztla"></iframe></div>`, nil
		case "https://yurn.online/embed/aj5ocswb2djm":
			return yurnHTML, nil
		case "https://cdn1.acek.com/hls2/good.m3u8?t=ok":
			return "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000\nseg.m3u8\n", nil
		case "https://lplaygo.com/e/h3g7pm9vhopj":
			return deadLplaygoHTML, nil
		case "https://edge.tnmr.org/hls2/dead.m3u8":
			return "", fmt.Errorf("HTTP 404")
		case "https://misterdonghua.in/api/public/resolve?file1=dcztla&host=misterdonghua.in":
			return "", fmt.Errorf("HTTP 404")
		default:
			return "", nil
		}
	})

	res, err := eng.ResolveEpisodeStreamWithSecret(context.Background(), ProviderLD, "https://luciferdonghua.in/soul-land-ep-182/", "https://luciferdonghua.in/anime/soul-land-2/", "test-secret")
	if err != nil {
		t.Fatalf("expected resolved episode stream, got err: %v", err)
	}
	if len(res.URLs) != 2 {
		t.Fatalf("expected 2 clean servers (Dailymotion + unpacked yurn HLS, dropping dead lplaygo & misterdonghua), got %d: %+v", len(res.URLs), res.URLs)
	}
	if !strings.Contains(res.URLs[0], "dailymotion.com") {
		t.Fatalf("expected Dailymotion first, got %q", res.URLs[0])
	}
	if !strings.HasPrefix(res.URLs[1], "/api/v1/sports/proxy?") || !strings.Contains(res.URLs[1], "cdn1.acek.com") {
		t.Fatalf("expected extracted ad-free proxied HLS for yurn.online, got %q", res.URLs[1])
	}
}

func TestAnimeHeavenDecoyFallsBackToAnimeGG(t *testing.T) {
	decoyGate := `<video><source src='https://ax.animeheaven.me/video.mp4?74073c8cd9cc129bd13fc7407fa81220&6162a8cdcd9b9c5d6162a8cdcd9b9c5d' type='video/mp4'></video>`
	searchHTML := `
		<a href="/series/kusuriya-no-hitorigoto" class="mse"><h2>Kusuriya no Hitorigoto</h2><div>Episodes: 24</div><div>Alt Titles : The Apothecary Diaries</div></a>
		<a href="/series/the-apothecary-diaries-season-3" class="mse"><h2>Kusuriya no Hitorigoto 3rd Season</h2><div>Episodes: 10</div><div>Alt Titles : The Apothecary Diaries Season 3</div></a>
	`
	seriesHTML := `<li><a href="/the-apothecary-diaries-season-3-episode-11" class="anm_det_pop">Episode 11</a></li>`
	epHTML := `<iframe src="/embed/148432"></iframe>`
	embedHTML := `<script>var videoSources = [{file: "/play/558242/video.mp4?for=1", label: "480p"},{file: "/play/558244/video.mp4?for=2", label: "1080p"}];</script>`

	eng := NewEngine(cache.NewMemoryStore(), func(ctx context.Context, targetURL string, headers map[string]string) (string, error) {
		switch {
		case strings.Contains(targetURL, "animeheaven.me/gate.php"):
			return decoyGate, nil
		case strings.Contains(targetURL, "animegg.org/search/?q=Apothecary+Diaries"):
			return searchHTML, nil
		case targetURL == "https://www.animegg.org/series/the-apothecary-diaries-season-3":
			return seriesHTML, nil
		case targetURL == "https://www.animegg.org/the-apothecary-diaries-season-3-episode-11":
			return epHTML, nil
		case targetURL == "https://www.animegg.org/embed/148432":
			return embedHTML, nil
		default:
			return "", fmt.Errorf("unexpected URL: %s", targetURL)
		}
	})

	res, err := eng.ResolveEpisodeStreamDetailed(
		context.Background(),
		ProviderAH,
		"e912af5253d18d3406abb2e615f0a9bd",
		"https://animeheaven.me/anime.php?abc12",
		"The Apothecary Diaries 3rd Season",
		3,
		11,
		"Episode 11",
		"test-secret",
	)
	if err != nil {
		t.Fatalf("expected AnimeGG fallback to resolve stream, got error: %v", err)
	}
	if res.StreamType != "direct_url" {
		t.Fatalf("expected direct_url streamType for proxied AnimeGG MP4, got %q", res.StreamType)
	}
	if len(res.URLs) != 2 || !strings.HasPrefix(res.URLs[0], "/api/v1/sports/proxy?") || !strings.Contains(res.URLs[0], "558244") {
		t.Fatalf("expected 1080p proxied MP4 first, got %+v", res.URLs)
	}
}

func TestInferSeasonInfoAndBaseSeriesKey(t *testing.T) {
	cases := []struct {
		title     string
		epTitle   string
		wantSeas  int
		wantPart  int
		wantLabel string
		wantKey   string
	}{
		{
			title:     "Solo Leveling Season 2: Arise from the Shadow",
			epTitle:   "Solo Leveling Season 2: Arise from the Shadow - Episode 1",
			wantSeas:  2,
			wantLabel: "Season 2",
			wantKey:   "solo leveling",
		},
		{
			title:     "The Apothecary Diaries 3rd Season",
			wantSeas:  3,
			wantLabel: "Season 3",
			wantKey:   "the apothecary diaries",
		},
		{
			title:     "Attack on Titan 3rd Season: Part II",
			wantSeas:  3,
			wantPart:  2,
			wantLabel: "Season 3 • Part 2",
			wantKey:   "attack on titan",
		},
		{
			title:     "Attack on Titan The Final Season: Part II",
			wantSeas:  4,
			wantPart:  2,
			wantLabel: "Final Season • Part 2",
			wantKey:   "attack on titan",
		},
		{
			title:     "Swallowed Star Season 4 (2023)",
			epTitle:   "Swallowed Star Season 4 Episode 168 [253] English Sub",
			wantSeas:  4,
			wantLabel: "Season 4",
			wantKey:   "swallowed star",
		},
	}

	for _, tc := range cases {
		info := InferSeasonInfo(tc.title, tc.epTitle, 1)
		if info.Season != tc.wantSeas || info.Part != tc.wantPart || info.Label != tc.wantLabel {
			t.Fatalf("InferSeasonInfo(%q) = %+v, want season=%d part=%d label=%q",
				tc.title, info, tc.wantSeas, tc.wantPart, tc.wantLabel)
		}
		if gotKey := BaseSeriesKey(tc.title); gotKey != tc.wantKey {
			t.Fatalf("BaseSeriesKey(%q) = %q, want %q", tc.title, gotKey, tc.wantKey)
		}
	}
}

func TestParseLuciferDetailsFixesCumulativeNumbersAndCombinedSeasons(t *testing.T) {
	s4HTML := `
<h1>Swallowed Star Season 4 (2023)</h1>
<ul>
  <li data-index="0">
    <a href="https://luciferdonghua.in/swallowed-ep-169/">
      <div class="epl-num">169</div>
      <div class="epl-title">Swallowed Star Season 4 Episode 169 [254] English Sub</div>
    </a>
  </li>
  <li data-index="1">
    <a href="https://luciferdonghua.in/swallowed-ep-168/">
      <div class="epl-num">253</div>
      <div class="epl-title">Swallowed Star Season 4 Episode 168 [253] English Sub</div>
    </a>
  </li>
  <li data-index="2">
    <a href="https://luciferdonghua.in/swallowed-star-season-4-episode-59-144/">
      <div class="epl-num">58</div>
      <div class="epl-title">Swallowed Star Season 4 Episode 58 [143] English Sub</div>
    </a>
  </li>
</ul>`
	det4 := ParseLuciferDetails("https://luciferdonghua.in/anime/swallowed-star-season-4-new/", s4HTML)
	if det4.SeasonsCount != 4 || det4.TotalEps != 169 || len(det4.Episodes) != 3 {
		t.Fatalf("unexpected s4 details: %+v", det4)
	}
	if det4.Episodes[1].NumericNum != 168 || det4.Episodes[1].Season != 4 {
		t.Fatalf("expected cumulative [253] normalized to ep 168 season 4, got %+v", det4.Episodes[1])
	}
	if det4.Episodes[2].NumericNum != 59 {
		t.Fatalf("expected slug episode-59 typo fixed from 58 to 59, got %+v", det4.Episodes[2])
	}

	s23HTML := `
<h1>Swallowed Star Season 2 & 3</h1>
<ul>
  <li data-index="0">
    <a href="https://luciferdonghua.in/ss-27/">
      <div class="epl-num">27</div>
      <div class="epl-title">Swallowed Star Season 2 Episode 27 [53] English Sub</div>
    </a>
  </li>
  <li data-index="1">
    <a href="https://luciferdonghua.in/ss-26/">
      <div class="epl-num">26</div>
      <div class="epl-title">Swallowed Star Season 2 Episode 26 [52] English Sub</div>
    </a>
  </li>
</ul>`
	det23 := ParseLuciferDetails("https://luciferdonghua.in/anime/swallowed-star-season-2/", s23HTML)
	if det23.SeasonsCount != 3 || det23.Episodes[0].Season != 3 || det23.Episodes[1].Season != 2 {
		t.Fatalf("expected combined S2&3 split cleanly into S3 (>26) and S2 (<=26), got %+v", det23.Episodes)
	}
}

func TestScoreCatalogItemUsesProviderOrSectionRankNotGlobalIndex(t *testing.T) {
	ldTop := CatalogItem{
		ID:           "ld_swallowed-star-season-4-new",
		Provider:     ProviderLD,
		Type:         "series",
		Title:        "Swallowed Star Season 4 (2023)",
		PriorityTags: []string{"popular_today", "latest_release"},
		SectionRank:  1,
	}
	score := ScoreCatalogItem(ldTop, ldTop.SectionRank-1)
	if score < 150.0 {
		t.Fatalf("expected homepage #1 LD release to score >= 150.0 (not clamped 35), got %.1f", score)
	}
}

func TestParseHiAnimeHomeCatalogAndDetails(t *testing.T) {
	homeJSON := `{
		"featured": [{"anime": {"_id": "abc1", "title": "Solo Show", "mal_id": 55001, "Type": "TV", "totalEpisodes": "12", "totalSubbed": 8, "episodes": {"sub": 8, "dub": 2}, "slug": "solo-show-xyz"}}],
		"latestEpisodes": {"episodes": [{"episodeNumber": 9, "anime_info": {"_id": "abc2", "title": "Latest Hit", "mal_id": 55003, "Type": "TV", "slug": "latest-hit-123"}}]},
		"popular": {"animes": [{"_id": "mov1", "title": "Cool Anime Movie", "mal_id": 55002, "Type": "Movie", "totalEpisodes": "1", "slug": "cool-movie-abc"}]}
	}`
	series, movies := ParseHiAnimeHomeCatalog(homeJSON)
	if len(series) != 2 || series[0].ID != "ha_latest-hit-123" || series[0].CurrentEp != 9 || series[1].ID != "ha_solo-show-xyz" {
		t.Fatalf("unexpected HiAnime series parse: %+v", series)
	}
	if len(movies) != 1 || movies[0].ID != "ha_cool-movie-abc" || movies[0].Type != "movie" {
		t.Fatalf("unexpected HiAnime movies parse: %+v", movies)
	}
	if !IsValidDetailURL(ProviderHA, series[1].DetailURL) {
		t.Fatalf("expected valid HiAnime detail URL, got %q", series[1].DetailURL)
	}

	detailJSON := `{"anime": {"_id": "abc1", "title": "Solo Show", "mal_id": 55001, "Type": "TV", "totalEpisodes": "12", "totalSubbed": 8, "episodes": [{"_id": "ep1"}], "slug": "solo-show-xyz"}}`
	epPageJSON := `{"total": 2, "episodes": [
		{"_id": "ep1", "episodeNumber": 1, "title": "Start", "slugs": ["solo-show-ep-1", null]},
		{"_id": "ep2", "episodeNumber": 2, "title": "Next", "slug": "solo-show-ep-2"}
	]}`
	details, err := ParseHiAnimeDetails(detailJSON, []string{epPageJSON}, series[1].DetailURL)
	if err != nil {
		t.Fatalf("ParseHiAnimeDetails error: %v", err)
	}
	if len(details.Episodes) != 2 || details.Episodes[0].NumericNum != 2 {
		t.Fatalf("expected 2 sorted episodes, got %+v", details.Episodes)
	}
	if !IsValidEpisodeTarget(ProviderHA, details.Episodes[0].Target) {
		t.Fatalf("expected valid HiAnime episode target, got %q", details.Episodes[0].Target)
	}
}

func TestEngineHiAnimeSearchDetailsAndStream(t *testing.T) {
	eng := NewEngine(cache.NewMemoryStore(), func(ctx context.Context, targetURL string, headers map[string]string) (string, error) {
		switch {
		case strings.Contains(targetURL, "animehot.cc/api/search"):
			return `[{"_id": "tr1", "title": "Tokyo Revengers", "mal_id": 42249, "Type": "TV", "totalEpisodes": "24", "totalSubbed": 24, "slug": "tokyo-revengers-ma6xjv"}]`, nil
		case strings.Contains(targetURL, "animehot.cc/api/anime/tokyo-revengers-ma6xjv"):
			return `{"anime": {"_id": "tr1", "title": "Tokyo Revengers", "mal_id": 42249, "Type": "TV", "totalEpisodes": "24", "totalSubbed": 24, "episodes": [{"_id": "trep1"}], "slug": "tokyo-revengers-ma6xjv"}}`, nil
		case strings.Contains(targetURL, "animehot.cc/api/episodes/tr1"):
			return `{"total": 1, "episodes": [{"_id": "trep1", "episodeNumber": 1, "title": "Reborn", "slug": "tokyo-revengers-ep-1"}]}`, nil
		case strings.Contains(targetURL, "animehot.cc/api/episode/tokyo-revengers-ep-1"):
			return `{"anime": {"_id": "tr1", "title": "Tokyo Revengers", "mal_id": 42249}, "episode": {"_id": "trep1", "episodeNumber": 1, "link": {"sub": ["https://zokoanime.video/stream/mal/42249/1/sub?color=35d5bf"]}}}`, nil
		case strings.Contains(targetURL, "megaplay.buzz/stream/mal/42249/1/sub"):
			return `<div id="megaplay-player" data-id="98765"></div>`, nil
		case strings.Contains(targetURL, "megaplay.buzz/stream/getSources?id=98765"):
			return `{"enc":"encryptedPayload","tracks":[{"file":"https://cdn.example/eng.vtt"}]}`, nil
		default:
			return "", nil
		}
	})

	search := eng.SearchCatalog(context.Background(), "Tokyo Revengers")
	if !search.Ok || len(search.Items) != 1 || search.Items[0].Provider != ProviderHA {
		t.Fatalf("expected HiAnime search item, got %+v", search)
	}

	details, err := eng.LoadShowDetails(context.Background(), ProviderHA, "https://hianimes.se/anime/tokyo-revengers-ma6xjv")
	if err != nil || len(details.Episodes) != 1 {
		t.Fatalf("expected 1 HiAnime episode, got details=%+v err=%v", details, err)
	}

	stream, err := eng.ResolveEpisodeStreamDetailed(context.Background(), ProviderHA, details.Episodes[0].Target, details.DetailURL, "", 1, 1, "", "")
	if err != nil || stream.StreamType != "iframe" || len(stream.URLs) != 1 {
		t.Fatalf("expected MegaPlay iframe stream, got stream=%+v err=%v", stream, err)
	}
	if !strings.HasPrefix(stream.URLs[0], "https://megaplay.buzz/stream/mal/42249/1/sub") {
		t.Fatalf("unexpected MegaPlay URL: %s", stream.URLs[0])
	}
}

func TestEngineAnimeHeavenFallsBackToHiAnimeWhenAnimeGGMisses(t *testing.T) {
	decoyGate := `<video id='vid'><source src='https://na4.animeheaven.me/video.mp4?74073c8cd9cc129bd13fc7407fa81220&6162a8cdcd9b9c5d6162a8cdcd9b9c5d' type='video/mp4'></video>`
	eng := NewEngine(cache.NewMemoryStore(), func(ctx context.Context, targetURL string, headers map[string]string) (string, error) {
		switch {
		case strings.Contains(targetURL, "animeheaven.me/gate.php"):
			return decoyGate, nil
		case strings.Contains(targetURL, "animegg.org/search"):
			return `<html><body>No results</body></html>`, nil
		case strings.Contains(targetURL, "animehot.cc/api/search"):
			return `[{"_id": "ha99", "title": "Hidden Gem Anime", "mal_id": 60123, "Type": "TV", "totalEpisodes": "12", "totalSubbed": 5, "slug": "hidden-gem-anime"}]`, nil
		case strings.Contains(targetURL, "megaplay.buzz/stream/mal/60123/3/sub"):
			return `<div data-id="55443"></div>`, nil
		case strings.Contains(targetURL, "megaplay.buzz/stream/getSources?id=55443"):
			return `{"enc":"okStream"}`, nil
		default:
			return "", nil
		}
	})

	stream, err := eng.ResolveEpisodeStreamDetailed(context.Background(), ProviderAH, "a1b2c3d4e5f60718", "https://animeheaven.me/anime.php?test", "Hidden Gem Anime", 1, 3, "", "")
	if err != nil {
		t.Fatalf("expected HiAnime fallback to succeed, got err=%v", err)
	}
	if stream.StreamType != "iframe" || len(stream.URLs) == 0 || !strings.Contains(stream.URLs[0], "/stream/mal/60123/3/sub") {
		t.Fatalf("unexpected fallback stream: %+v", stream)
	}
}

func TestEngineHiAnimeJPIndexResolvesDifferentlyTranslatedTitleToAnimeGG(t *testing.T) {
	decoyGate := `<video id='vid'><source src='https://na4.animeheaven.me/video.mp4?74073c8cd9cc129bd13fc7407fa81220&6162a8cdcd9b9c5d6162a8cdcd9b9c5d' type='video/mp4'></video>`
	eng := NewEngine(cache.NewMemoryStore(), func(ctx context.Context, targetURL string, headers map[string]string) (string, error) {
		switch {
		case strings.Contains(targetURL, "animehot.cc/api/home"):
			return `{"trending":{"animes":[{"_id":"bros1","title":"Please Excuse My Younger Brothers","English":"Please Excuse My Younger Brothers","Japanese":"Uchi no Otouto-domo ga Sumimasen","mal_id":63061,"Type":"TV","totalEpisodes":24,"totalSubbed":24,"slug":"please-excuse-my-younger-brothers-c9chjx"}]}}`, nil
		case strings.Contains(targetURL, "animeheaven.me/anime.php?ldpso"):
			return `<div class='infotitle'>Sorry About My Little Brothers</div><div class='infotitlejp'>Uchi no Otouto-domo ga Sumimasen</div><a id='a1b2c3d4e5f60718' href='gate.php'><div class='watch2'>23</div></a>`, nil
		case strings.Contains(targetURL, "animeheaven.me/gate.php"):
			return decoyGate, nil
		case strings.Contains(targetURL, "animegg.org/search/?q=Please+Excuse+My+Younger+Brothers"):
			return `<a href="/series/please-excuse-my-younger-brothers" class="mse"><h2>Please Excuse My Younger Brothers</h2><div>Episodes: 24</div></a>`, nil
		case strings.Contains(targetURL, "animegg.org/series/please-excuse-my-younger-brothers"):
			return `<a href="/please-excuse-my-younger-brothers-episode-23">23</a>`, nil
		case strings.Contains(targetURL, "animegg.org/please-excuse-my-younger-brothers-episode-23"):
			return `<iframe src="/embed/146282"></iframe>`, nil
		case strings.Contains(targetURL, "animegg.org/embed/146282"):
			return `var videoSources = [{file:"/play/999001/video.mp4",label:"1080p"}];`, nil
		default:
			return "", nil
		}
	})

	_ = eng.LoadCatalog(context.Background(), true)
	stream, err := eng.ResolveEpisodeStreamDetailed(context.Background(), ProviderAH, "a1b2c3d4e5f60718", "https://animeheaven.me/anime.php?ldpso", "Sorry About My Little Brothers", 1, 23, "", "test-secret")
	if err != nil {
		t.Fatalf("expected JP cross-title resolution to succeed, got err=%v", err)
	}
	if stream.StreamType != "direct_url" || len(stream.URLs) == 0 || !strings.Contains(stream.URLs[0], "999001") {
		t.Fatalf("expected proxied AnimeGG 1080p MP4 via HiAnime JP index, got %+v", stream)
	}
}

func TestInferSeasonInfoTrailingRomanNumeral(t *testing.T) {
	s2 := InferSeasonInfo("The Iceblade Sorcerer Shall Rule the World II", "", 1)
	if s2.Season != 2 {
		t.Fatalf("expected Season=2 for trailing II, got %+v", s2)
	}
	part2 := InferSeasonInfo("Attack on Titan Season 3 Part II", "", 1)
	if part2.Season != 3 || part2.Part != 2 {
		t.Fatalf("expected Season=3 Part=2 without trailing Roman override, got %+v", part2)
	}
}

func TestEngineHiAnimeSearchDropsNullIDFixed(t *testing.T) {
	decoyGate := `<video id='vid'><source src='https://na4.animeheaven.me/video.mp4?74073c8cd9cc129bd13fc7407fa81220&6162a8cdcd9b9c5d6162a8cdcd9b9c5d' type='video/mp4'></video>`
	eng := NewEngine(cache.NewMemoryStore(), func(ctx context.Context, targetURL string, headers map[string]string) (string, error) {
		switch {
		case strings.Contains(targetURL, "animeheaven.me/gate.php"):
			return decoyGate, nil
		case strings.Contains(targetURL, "animehot.cc/api/search"):
			return `[{"title":"The Iceblade Sorcerer Shall Rule the World II","mal_id":64254,"totalSubbed":10,"slugs":["the-iceblade-sorcerer-shall-rule-the-world-ii"]}]`, nil
		case strings.Contains(targetURL, "megaplay.buzz/stream/mal/64254/10/sub"):
			return `<div data-id="190387"></div>`, nil
		case strings.Contains(targetURL, "megaplay.buzz/stream/getSources?id=190387"):
			return `{"enc":"okIceblade"}`, nil
		default:
			return "", nil
		}
	})

	stream, err := eng.ResolveEpisodeStreamDetailed(context.Background(), ProviderAH, "b1b2c3d4e5f60718", "https://animeheaven.me/anime.php?pnz3r", "The Iceblade Sorcerer Shall Rule the World II", 2, 10, "", "")
	if err != nil {
		t.Fatalf("expected HiAnime candidate with null _id to resolve via mal_id/slugs, got err=%v", err)
	}
	if stream.StreamType != "iframe" || len(stream.URLs) == 0 || !strings.Contains(stream.URLs[0], "/stream/mal/64254/10/sub") {
		t.Fatalf("unexpected stream: %+v", stream)
	}
}

func TestEngineAniListFallbackResolvesClickMeAllOverAndDemonsCrest(t *testing.T) {
	decoyGate := `<video id='vid'><source src='https://na4.animeheaven.me/video.mp4?74073c8cd9cc129bd13fc7407fa81220&6162a8cdcd9b9c5d6162a8cdcd9b9c5d' type='video/mp4'></video>`
	eng := NewEngine(cache.NewMemoryStore(), func(ctx context.Context, targetURL string, headers map[string]string) (string, error) {
		switch {
		case strings.Contains(targetURL, "animeheaven.me/gate.php"):
			return decoyGate, nil
		case strings.Contains(targetURL, "animeheaven.me/anime.php?seeqp"):
			return `<div class='infotitle'>Click Me All Over</div><div class='infotitlejp'>Mouse Cursor de Genjitsu wo Sousa Dekiru you ni Natta node, Onnanoko wo Ippai Click Shimasu</div><a id='c4bb34eb4dd63038a4bc02a51c61598b' href='gate.php'><div class='watch2'>1</div></a>`, nil
		case strings.Contains(targetURL, "graphql.anilist.co") && strings.Contains(targetURL, "Mouse"):
			return `{"data":{"Page":{"media":[{"id":199999,"idMal":63381,"title":{"romaji":"Mouse Cursor de Genjitsu wo Sousa Dekiru You ni Natta node, Onnanoko wo Ippai Click Shimasu","english":"Now That I Can Control Reality With A Mouse Cursor, I'm Gonna Click Away On The Girls!"},"synonyms":["Click Me All Over"],"episodes":8}]}}}`, nil
		case strings.Contains(targetURL, "graphql.anilist.co") && strings.Contains(targetURL, "Demons"):
			return `{"data":{"Page":{"media":[{"id":188888,"idMal":63045,"title":{"romaji":"Demons' Crest","english":"Devils' Crest"},"synonyms":[],"episodes":12}]}}}`, nil
		case strings.Contains(targetURL, "megaplay.buzz/stream/mal/63381/1/sub"):
			return `<div data-id="180169"></div>`, nil
		case strings.Contains(targetURL, "megaplay.buzz/stream/getSources?id=180169"):
			return `{"enc":"okSeeqp"}`, nil
		case strings.Contains(targetURL, "megaplay.buzz/stream/mal/63045/7/sub"):
			return `<div data-id="183388"></div>`, nil
		case strings.Contains(targetURL, "megaplay.buzz/stream/getSources?id=183388"):
			return `{"enc":"okDemonsCrest"}`, nil
		default:
			return "", nil
		}
	})

	stream1, err := eng.ResolveEpisodeStreamDetailed(context.Background(), ProviderAH, "c4bb34eb4dd63038a4bc02a51c61598b", "https://animeheaven.me/anime.php?seeqp", "Click Me All Over", 1, 1, "", "")
	if err != nil || stream1.StreamType != "iframe" || !strings.Contains(stream1.URLs[0], "/stream/mal/63381/1/sub") {
		t.Fatalf("expected ah_seeqp to resolve via AniList->MegaPlay, got stream=%+v err=%v", stream1, err)
	}

	stream2, err := eng.ResolveEpisodeStreamDetailed(context.Background(), ProviderAH, "d4bb34eb4dd63038a4bc02a51c61598b", "https://animeheaven.me/anime.php?949d8", "Demons' Crest", 1, 7, "", "")
	if err != nil || stream2.StreamType != "iframe" || !strings.Contains(stream2.URLs[0], "/stream/mal/63045/7/sub") {
		t.Fatalf("expected ah_949d8 to resolve via AniList->MegaPlay, got stream=%+v err=%v", stream2, err)
	}
}

func TestNormalizationFranchiseAndMovieHelpers(t *testing.T) {
	if !LooksLikeMovieTitle("Soul Land: Sword Dao [Movie] – Douluo Dalu: Jiandao Chen Xin") {
		t.Fatalf("expected Soul Land movie title detected")
	}
	if !LooksLikeMovieTitle("Demon Slayer: Kimetsu no Yaiba Movie - Infinity Castle") {
		t.Fatalf("expected Demon Slayer movie title detected")
	}
	if LooksLikeMovieTitle("Blue Lock vs. U-20 Japan") {
		t.Fatalf("expected series arc not detected as movie")
	}

	if got := CanonicalSeriesTitle("Martial Universe [Wu Dong Qian Kun] Season 7 (2026)"); got != "Martial Universe" {
		t.Fatalf("CanonicalSeriesTitle = %q, want Martial Universe", got)
	}
	if got := CanonicalSeriesTitle("Soul Land (Douluo Dalu) Season 2"); got != "Soul Land" {
		t.Fatalf("CanonicalSeriesTitle = %q, want Soul Land", got)
	}
	if got := CanonicalSeriesTitle("The Daily Life of the Immortal King 5"); got != "The Daily Life of the Immortal King" {
		t.Fatalf("CanonicalSeriesTitle = %q, want The Daily Life of the Immortal King", got)
	}
	if got := CanonicalSeriesTitle("Battle Through The Heavens Season 5"); got != "Battle Through The Heavens" {
		t.Fatalf("CanonicalSeriesTitle = %q, want Battle Through The Heavens", got)
	}

	if InferSeasonInfo("The Squid Girl 2", "", 1).Season != 2 {
		t.Fatalf("expected Season 2 for The Squid Girl 2")
	}
	if InferSeasonInfo("A Wild Last Boss Appeared! 2", "", 1).Season != 2 {
		t.Fatalf("expected Season 2 for A Wild Last Boss Appeared! 2")
	}
	if InferSeasonInfo("Soul Land 2: The Peerless Tang Sect (2023)", "", 1).Season != 1 {
		t.Fatalf("expected sequel colon series Soul Land 2 to stay Season 1")
	}

	for _, title := range []string{
		"Blue Lock",
		"Blue Lock Season 2",
		"Blue Lock vs. U-20 Japan",
		"Blue Lock Movie: EPISODE Nagi",
	} {
		if fk := FranchiseKey(title); fk != "bluelock" {
			t.Fatalf("FranchiseKey(%q) = %q, want bluelock", title, fk)
		}
	}

	for _, title := range []string{
		"Soul Land (Douluo Dalu) Season 2",
		"Soul Land 2: The Peerless Tang Sect (2023)",
		"Soul Land: Sword Dao [Movie] – Douluo Dalu: Jiandao Chen Xin",
	} {
		if fk := FranchiseKey(title); fk != "soulland" {
			t.Fatalf("FranchiseKey(%q) = %q, want soulland", title, fk)
		}
	}

	for _, title := range []string{
		"Battle Through The Heavens Season 5",
		"Battle Through the Heavens: The Battle of Two Emperors [Movie]",
		"Battle Through the Heavens Specials 2: Song of Desert",
	} {
		if fk := FranchiseKey(title); fk != "battlethroughtheheavens" {
			t.Fatalf("FranchiseKey(%q) = %q, want battlethroughtheheavens", title, fk)
		}
	}

	if FranchiseKey("Re:Zero - Starting Life in Another World") != "rezero" {
		t.Fatalf("expected Re:Zero franchise key 'rezero', got %q", FranchiseKey("Re:Zero - Starting Life in Another World"))
	}
	if FranchiseKey("My Hero") == "my" {
		t.Fatalf("expected short prefix not to collapse to stopword")
	}

	if mk1, mk2 := MovieMatchKey("Blue Lock Movie: EPISODE Nagi"), MovieMatchKey("Blue Lock: Episode Nagi"); mk1 != mk2 || mk1 != "bluelockepisodenagi" {
		t.Fatalf("MovieMatchKey mismatch: %q vs %q", mk1, mk2)
	}

	if prov, url, ok := DetailURLFromMediaID("ha_blue-lock-season-2-jkfxhs"); !ok || prov != ProviderHA || url != "https://hianimes.se/anime/blue-lock-season-2-jkfxhs" {
		t.Fatalf("DetailURLFromMediaID ha failed: %v %s %s", ok, prov, url)
	}
	if prov, url, ok := DetailURLFromMediaID("ah_mv1ee"); !ok || prov != ProviderAH || url != "https://animeheaven.me/anime.php?mv1ee" {
		t.Fatalf("DetailURLFromMediaID ah failed: %v %s %s", ok, prov, url)
	}
	if prov, url, ok := DetailURLFromMediaID("ld_battle-through-the-heavens-season-1"); !ok || prov != ProviderLD || url != "https://luciferdonghua.in/anime/battle-through-the-heavens-season-1/" {
		t.Fatalf("DetailURLFromMediaID ld failed: %v %s %s", ok, prov, url)
	}
}

func TestStrictEmbedHostAndPlayableHTMLValidation(t *testing.T) {
	for _, blocked := range []string{
		"https://embedsb.com/e/m8zctr2zehg3.html",
		"https://streamsb.net/e/abc.html",
		"https://doodstream.com/e/xyz",
		"https://lulustream.com/e/123",
		"https://fembed.com/v/123",
	} {
		if IsAllowedEmbedHost(blocked) {
			t.Fatalf("expected dead/ad host %q to be blocked", blocked)
		}
	}
	if !IsAllowedEmbedHost("https://geo.dailymotion.com/player/xbj0x.html?video=abc") {
		t.Fatalf("expected dailymotion embed host allowed")
	}

	if IsEmbedHTMLPlayable(403, "text/html", "", "", "<html>Forbidden</html>") {
		t.Fatalf("expected 403 rejected")
	}
	if IsEmbedHTMLPlayable(200, "text/html", "SAMEORIGIN", "", "<video src='a.mp4'></video>") {
		t.Fatalf("expected X-Frame-Options SAMEORIGIN rejected")
	}
	if IsEmbedHTMLPlayable(200, "text/html", "", "", `<!doctype html><html><head><title>Redirecting...</title></head><body></body></html>`) {
		t.Fatalf("expected redirecting/parked HTML rejected")
	}
	if IsEmbedHTMLPlayable(200, "text/html", "", "", `<html><body><div>Pornhub Live 18+</div></body></html>`) {
		t.Fatalf("expected adult spam HTML rejected")
	}
	if IsEmbedHTMLPlayable(200, "text/html", "", "", `<html><body><h1>Welcome to nginx</h1><p>Just a landing page</p></body></html>`) {
		t.Fatalf("expected non-video HTML page rejected")
	}
	if !IsEmbedHTMLPlayable(200, "text/html", "", "", `<html><body><script>jwplayer("v").setup({sources:[{file:"https://cdn.example.com/v.m3u8"}]});</script></body></html>`) {
		t.Fatalf("expected HTML with jwplayer and m3u8 source accepted")
	}
}
