package sportsengine

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"streamflix-api/internal/cache"
)

func TestParsePrimaryCSVAndRankNewestFirst(t *testing.T) {
	now := time.Date(2026, 12, 11, 9, 0, 0, 0, time.UTC)
	csvData := strings.Join([]string{
		"Tarih,Kategori,Baslik,Aciklama,en,de,fr,tr,es,it,ru,ar,nl",
		"06.05.2025,UEFA CHAMPIONS LEAGUE,Inter vs Barcelona,,,,,,DoodStream https://playmogo.com/d/yj0xrlvzse5i,,,,",
		"08.12.2026,UEFA CHAMPIONS LEAGUE,Barcelona vs Manchester City,,StreamRuby https://streamruby.com/uscy6u4s959x.html,,,,DoodStream https://my3cloud.com/d/bzdkxou2w1qu,,,,",
		"09.12.2026,PREMIER LEAGUE,Arsenal vs Real Madrid,,StreamRuby https://streamruby.com/ofevtokejzpa.html,Vidara https://vidara.to/f/WorFND5,DoodStream https://my3cloud.com/f/tlgaorxfkw,,,,,,",
		"09.12.2026,SERIE A,Milan vs Inter,,,,,,,DoodStream https://my3cloud.com/d/itonly123,,,",
	}, "\n")

	items := ParsePrimaryCSV(csvData, now)
	if len(items) != 4 {
		t.Fatalf("expected 4 parsed items, got %d", len(items))
	}

	ranked := MergeAndRankReplays(items, nil)
	if ranked[0].Title != "Arsenal vs Real Madrid" {
		t.Fatalf("expected newest match with EN first, got %q", ranked[0].Title)
	}
	if ranked[0].League != "Premier League" {
		t.Fatalf("expected normalized league 'Premier League', got %q", ranked[0].League)
	}
	if ranked[0].DaysAgo != 2 {
		t.Fatalf("expected daysAgo=2, got %d", ranked[0].DaysAgo)
	}
	if ranked[3].Title != "Inter vs Barcelona" {
		t.Fatalf("expected oldest 2025 match last, got %q", ranked[3].Title)
	}

	// Verify EN mirrors sorted before non-EN, and Dood/Vidara before StreamRuby inside same language
	barca := ranked[2]
	if barca.Title != "Barcelona vs Manchester City" {
		t.Fatalf("unexpected match at index 2: %q", barca.Title)
	}
	if barca.Mirrors[0].Language != "en" {
		t.Fatalf("expected English mirror first, got %q", barca.Mirrors[0].Language)
	}
	if !strings.Contains(barca.Mirrors[1].EmbedURL, "/e/bzdkxou2w1qu") {
		t.Fatalf("expected /d/ rewritten to /e/ embed URL, got %q", barca.Mirrors[1].EmbedURL)
	}
}

func TestNormalizeReplayEmbedURL(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"https://my3cloud.com/d/0nlq8np2kbgp", "https://my3cloud.com/e/0nlq8np2kbgp"},
		{"https://my3cloud.com/f/tlgaorxfkw", "https://my3cloud.com/e/tlgaorxfkw"},
		{"https://playmogo.com/d/ge68qzq7budy", "https://playmogo.com/e/ge68qzq7budy"},
		{"https://mixdrop.top/f/mkkx8rzeinqjxn", "https://mixdrop.top/e/mkkx8rzeinqjxn"},
		{"https://vidara.to/f/WorFND5", "https://vidara.to/f/WorFND5"},
	}
	for _, tc := range cases {
		got := NormalizeReplayEmbedURL(tc.in)
		if got != tc.want {
			t.Errorf("NormalizeReplayEmbedURL(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestLoadReplaysMergesBackupAndFallsBackWhenPrimaryDown(t *testing.T) {
	catsJSON := `[{"id":42,"name":"Europa League","slug":"europa-league"}]`
	postsJSON := `[{
		"id":55342,
		"date":"2026-12-10T16:32:09",
		"link":"https://fullmatchshows.com/milan-vs-sunderland-replay-match-10-dec-2026/",
		"categories":[42],
		"title":{"rendered":"Milan vs Sunderland Replay Match 10 Dec 2026"},
		"content":{"rendered":"<p>Watch <a href=\"https://fullmatchshows.com\">live</a></p><a class=\"myButton\" href=\"https://my3cloud.com/d/x8hyj937d1oq\">Full Match in en</a><a class=\"myButton\" href=\"https://my3cloud.com/d/x8hyj937d1oq\">Full Match in en</a><a class=\"myButton\" href=\"https://mixdrop.top/f/mkkx8rzeinqjxn\">Full Match in ru</a><span class=\"kofi-locked-link\">EXTENDED in En</span>"}
	}]`
	ytXML := `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
  <title>Serie A</title>
  <entry>
    <yt:videoId>abc123XYZ</yt:videoId>
    <title>LAZIO-ATALANTA 2-2 | EXTENDED HIGHLIGHTS | SERIE A 2026/27</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=abc123XYZ"/>
    <published>2026-12-10T22:00:00Z</published>
    <media:group>
      <media:thumbnail url="https://i.ytimg.com/vi/abc123XYZ/hqdefault.jpg"/>
      <media:description>Serie A Extended Highlights</media:description>
    </media:group>
  </entry>
  <entry>
    <yt:videoId>skipTalk99</yt:videoId>
    <title>Top 5 Saves of the Week</title>
    <published>2026-12-10T20:00:00Z</published>
  </entry>
</feed>`

	eng := NewEngine(cache.NewMemoryStore(), func(ctx context.Context, targetURL string, headers map[string]string) (string, error) {
		switch targetURL {
		case PrimaryCSVURL:
			return "", fmt.Errorf("primary timeout")
		case BackupCategoriesURL:
			return catsJSON, nil
		case BackupPostsAPIURL:
			return postsJSON, nil
		case YouTubeFeedURL("UCBJeMCIeLQos7wacox4hmLQ"):
			return ytXML, nil
		default:
			return "", fmt.Errorf("unused feed")
		}
	})

	res := eng.LoadReplays(context.Background(), true)
	if !res.Ok {
		t.Fatalf("expected backup fallback to succeed, got error: %s", res.Error)
	}
	if res.Source != ProviderBackup {
		t.Fatalf("expected source=%q, got %q", ProviderBackup, res.Source)
	}
	if len(res.Replays) != 1 {
		t.Fatalf("expected 1 backup replay, got %d", len(res.Replays))
	}
	if res.Replays[0].Title != "Milan vs Sunderland" {
		t.Fatalf("expected cleaned title 'Milan vs Sunderland', got %q", res.Replays[0].Title)
	}
	if res.Replays[0].League != "Europa League" {
		t.Fatalf("expected category league 'Europa League', got %q", res.Replays[0].League)
	}
	// Duplicate URL deduplicated -> 2 unique mirrors (my3cloud /e/ + mixdrop /e/)
	if len(res.Replays[0].Mirrors) != 2 {
		t.Fatalf("expected 2 deduplicated mirrors, got %d", len(res.Replays[0].Mirrors))
	}
	if res.Replays[0].Mirrors[0].EmbedURL != "https://my3cloud.com/e/x8hyj937d1oq" {
		t.Fatalf("expected EN my3cloud /e/ embed first, got %q", res.Replays[0].Mirrors[0].EmbedURL)
	}

	if len(res.Highlights) != 1 || !res.Highlights[0].IsExtended {
		t.Fatalf("expected 1 extended highlight from Serie A RSS, got %+v", res.Highlights)
	}
	if !strings.Contains(res.Highlights[0].EmbedURL, "youtube-nocookie.com/embed/abc123XYZ") {
		t.Fatalf("unexpected highlight embed URL: %q", res.Highlights[0].EmbedURL)
	}
}
