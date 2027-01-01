package animeengine

import (
	"context"
	"encoding/base64"
	"strings"
	"testing"

	"streamflix-api/internal/cache"
)

const sampleAXListHTML = `
<article class="bs">
  <a href="https://animexin.dev/renegade-immortal/" title="Renegade Immortal">
    <div class="typez">ONA</div>
    <span class="epx">Ongoing</span>
    <img src="https://animexin.dev/wp-content/uploads/2023/09/Renegade-Immortal-Ascendant.jpg?resize=200,300">
    <h2 itemprop="headline">Renegade Immortal</h2>
  </a>
</article>
<article class="bs">
  <a href="https://animexin.dev/renegade-immortal-movie-battle-of-the-gods/" title="Renegade Immortal Movie: Battle Of The Gods">
    <div class="typez">Movie</div>
    <span class="epx">Completed</span>
    <img src="https://animexin.dev/wp-content/uploads/2025/05/ri-movie.jpg">
    <h2 itemprop="headline">Renegade Immortal Movie: Battle Of The Gods</h2>
  </a>
</article>
`

const sampleAXHomeHTML = `
<div class="releases"><h3>Popular Today</h3></div>
<article class="bs">
  <a href="https://animexin.dev/renegade-immortal-episode-173-indonesia-english-sub/" title="Renegade Immortal Episode 173 Indonesia, English Sub">
    <h2 itemprop="headline">Renegade Immortal Episode 173 Indonesia, English Sub</h2>
  </a>
</article>
<div class="releases"><h3>Latest Release</h3></div>
<article class="bs">
  <a href="https://animexin.dev/tales-of-herding-gods-episode-115-indonesia-english-sub/" title="Tales of Herding Gods Episode 115 Indonesia, English Sub">
    <h2 itemprop="headline">Tales of Herding Gods Episode 115 Indonesia, English Sub</h2>
  </a>
</article>
`

const sampleAXDetailsHTML = `
<h1>Renegade Immortal</h1>
<div class="thumb"><img src="https://animexin.dev/wp-content/uploads/2023/09/Renegade-Immortal-Ascendant-768x1077.jpg"></div>
<strong>Rating 8.5</strong>
<div class="genxed"><a href="#">Action</a><a href="#">Fantasy</a></div>
<div class="entry-content"><p>Wang Lin cultivates against immortality.</p></div>
<li data-index="0"><a href="https://animexin.dev/renegade-immortal-episode-173-indonesia-english-sub/"><div class="epl-num">173</div><div class="epl-title">Renegade Immortal Episode 173 Subtitle</div></a></li>
<li data-index="1"><a href="https://animexin.dev/renegade-immortal-episode-172-indonesia-english-sub/"><div class="epl-num">172</div><div class="epl-title">Renegade Immortal Episode 172 Subtitle</div></a></li>
`

func b64Embed(src string) string {
	return base64.StdEncoding.EncodeToString([]byte(`<iframe src="` + src + `" allowfullscreen></iframe>`))
}

func TestAnimeXinParsersAndPriority(t *testing.T) {
	series := ParseAnimeXinListings(sampleAXListHTML, "series", true)
	if len(series) != 1 || series[0].ID != "ax_renegade-immortal" || series[0].Provider != ProviderAX {
		t.Fatalf("expected 1 ax series, got %+v", series)
	}
	if strings.Contains(series[0].Poster, "resize=") {
		t.Fatalf("expected wp resize stripped, got %s", series[0].Poster)
	}

	pop, latest := ParseAnimeXinHomepageSections(sampleAXHomeHTML)
	if len(pop) != 1 || pop[0].NormalizedTitle != "renegade immortal" || pop[0].EpisodeNum != 173 {
		t.Fatalf("unexpected popular hits: %+v", pop)
	}
	if len(latest) != 1 || latest[0].NormalizedTitle != "tales of herding gods" || latest[0].EpisodeNum != 115 {
		t.Fatalf("unexpected latest hits: %+v", latest)
	}

	det := ParseAnimeXinDetails("https://animexin.dev/renegade-immortal/", sampleAXDetailsHTML)
	if det.ID != "ax_renegade-immortal" || det.Provider != ProviderAX || len(det.Episodes) != 2 || det.Episodes[0].NumericNum != 173 {
		t.Fatalf("unexpected details: %+v", det)
	}

	epHTML := `<select>` +
		`<option value="` + b64Embed("https://geo.dailymotion.com/player/xhojl.html?video=indo123") + `">Hardsub Indonesia Dailymotion AX</option>` +
		`<option value="` + b64Embed("//ok.ru/videoembed/17000603978292?nochat=1") + `">Hardsub English Ok.ru AX</option>` +
		`<option value="` + b64Embed("https://rumble.com/embed/v7ig3ui/?pub=4qfz5q") + `">Hardsub English Rumble AX</option>` +
		`<option value="` + b64Embed("https://geo.dailymotion.com/player/xhojl.html?video=allsub456") + `">All Sub Player Dailymotion AX</option>` +
		`<option value="` + b64Embed("https://geo.dailymotion.com/player/xhojl.html?video=k4TlVio3niW2SrO6lhQ") + `">Hardsub English Dailymotion AX</option>` +
		`</select>`

	res := ParseAnimeXinEpisodeStream(epHTML)
	if res == nil || len(res.URLs) != 4 {
		t.Fatalf("expected 4 allowed mirrors (excluding indo-only), got %+v", res)
	}
	if res.URLs[0] != "https://geo.dailymotion.com/player/xhojl.html?video=k4TlVio3niW2SrO6lhQ" {
		t.Fatalf("expected English Dailymotion first, got %s", res.URLs[0])
	}
	if res.URLs[1] != "https://geo.dailymotion.com/player/xhojl.html?video=allsub456" {
		t.Fatalf("expected All Sub Dailymotion second, got %s", res.URLs[1])
	}
	foundOK := false
	for _, u := range res.URLs {
		if u == "https://ok.ru/videoembed/17000603978292?nochat=1" {
			foundOK = true
		}
		if strings.Contains(u, "indo123") {
			t.Fatalf("expected Indonesian-only mirror excluded, got %+v", res.URLs)
		}
	}
	if !foundOK {
		t.Fatalf("expected protocol-relative ok.ru URL normalized to https, got %+v", res.URLs)
	}

	legacyHTML := `<select>` +
		`<option value="` + b64Embed("https://www.dailymotion.com/embed/video/k3THya19aNOP9YOh0lk") + `">Hardsub English Dailymotion AX</option>` +
		`<option value="` + b64Embed("https://geo.dailymotion.com/player.html?video=k2tR72zPslR9LOOgYhE") + `">All Sub Player Dailymotion AX</option>` +
		`</select>`
	legacyRes := ParseAnimeXinEpisodeStream(legacyHTML)
	if legacyRes == nil || len(legacyRes.URLs) != 2 {
		t.Fatalf("expected 2 normalized Dailymotion mirrors, got %+v", legacyRes)
	}
	if legacyRes.URLs[0] != "https://geo.dailymotion.com/player/xhojl.html?video=k3THya19aNOP9YOh0lk" {
		t.Fatalf("expected legacy embed rewritten to xhojl player, got %s", legacyRes.URLs[0])
	}
	if legacyRes.URLs[1] != "https://geo.dailymotion.com/player/xhojl.html?video=k2tR72zPslR9LOOgYhE" {
		t.Fatalf("expected player-ID-less geo URL rewritten to xhojl player, got %s", legacyRes.URLs[1])
	}
}

func TestCrossSearchRequiresExactEpisodeMatch(t *testing.T) {
	ep173HTML := `<select><option value="` + b64Embed("https://geo.dailymotion.com/player/xhojl.html?video=k4TlVio3niW2SrO6lhQ") + `">Hardsub English Dailymotion AX</option></select>`

	eng := NewEngine(cache.NewMemoryStore(), func(ctx context.Context, targetURL string, headers map[string]string) (string, error) {
		switch {
		case strings.Contains(targetURL, "animexin.dev/?s="):
			return sampleAXListHTML, nil
		case targetURL == "https://animexin.dev/renegade-immortal/":
			return sampleAXDetailsHTML, nil
		case targetURL == "https://animexin.dev/renegade-immortal-episode-173-indonesia-english-sub/":
			return ep173HTML, nil
		case strings.Contains(targetURL, "luciferdonghua.in/?s="):
			return sampleLDHTML, nil
		case targetURL == "https://luciferdonghua.in/anime/renegade-immortal/":
			return `<li data-index="0"><a href="https://luciferdonghua.in/ri-ep-172/"><div class="epl-num">172</div><div class="epl-title">Episode 172</div></a></li>`, nil
		default:
			return "", nil
		}
	})
	eng.prober = func(ctx context.Context, targetURL string) bool { return true }

	got173 := eng.resolveAnimeXinCrossSearch(context.Background(), "Renegade Immortal", 173, "")
	if got173 == nil || len(got173.URLs) == 0 || !strings.Contains(got173.URLs[0], "k4TlVio3niW2SrO6lhQ") {
		t.Fatalf("expected exact ep 173 stream from AnimeXin, got %+v", got173)
	}

	if gotMissing := eng.resolveAnimeXinCrossSearch(context.Background(), "Renegade Immortal", 174, ""); gotMissing != nil {
		t.Fatalf("expected nil when ep 174 is missing from AnimeXin, got %+v", gotMissing)
	}

	if gotLDMissing := eng.resolveLuciferCrossSearch(context.Background(), "Renegade Immortal", 173, ""); gotLDMissing != nil {
		t.Fatalf("expected nil when ep 173 is missing from LuciferDonghua instead of repeating ep 172, got %+v", gotLDMissing)
	}
}
