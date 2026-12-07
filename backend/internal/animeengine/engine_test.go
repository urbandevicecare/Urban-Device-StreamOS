package animeengine

import (
	"context"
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

	store := cache.NewMemoryStore()
	eng := NewEngine(store, func(ctx context.Context, targetURL string, headers map[string]string) (string, error) {
		if strings.Contains(targetURL, "animeheaven.me") {
			return sampleAHChartHTML, nil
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
