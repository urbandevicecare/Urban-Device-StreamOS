package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"streamflix-api/internal/cache"
	"streamflix-api/internal/sportsengine"
)

func TestComposeOnTvAndFootballFeedAndWatchNextTrending(t *testing.T) {
	fixtures := []TvLauncherItemDTO{
		{ID: "f1", Kind: "sports", Title: "Arsenal vs Chelsea", ImageURL: "https://img/1.jpg", IsLive: true, Rating: "LIVE FOOTBALL"},
		{ID: "f2", Kind: "sports", Title: "Real Madrid vs Barcelona", ImageURL: "https://img/2.jpg", Rating: "EPL"},
		{ID: "f3", Kind: "sports", Title: "Liverpool vs Man City", ImageURL: "https://img/3.jpg", Rating: "EPL"},
		{ID: "f4", Kind: "sports", Title: "Bayern vs Dortmund", ImageURL: "https://img/4.jpg", Rating: "UCL"},
		{ID: "f5", Kind: "sports", Title: "PSG vs Lyon", ImageURL: "https://img/5.jpg", Rating: "FOOTBALL"},
	}
	liveTv := []TvLauncherItemDTO{
		{ID: "l_dup", Kind: "live_tv", Title: "Arsenal vs Chelsea", ImageURL: "https://img/dup.jpg", DeepLinkPath: "/live-tv?autoplay=1&channelId=c1", IsLive: true},
		{ID: "l1", Kind: "live_tv", Title: "Severance Live", ImageURL: "https://img/l1.jpg", DeepLinkPath: "/live-tv?autoplay=1&channelId=c2", IsLive: true},
		{ID: "l2", Kind: "live_tv", Title: "Evening News Tonight", ImageURL: "https://img/l2.jpg", DeepLinkPath: "/live-tv?autoplay=1&channelId=c3"},
	}
	replays := []TvLauncherItemDTO{
		{ID: "r1", Kind: "sports", Title: "Man Utd vs Tottenham Replay", ImageURL: "https://img/r1.jpg", DeepLinkPath: "/sports?autoplay=1&replayId=r1", Rating: "MATCH REPLAY"},
	}
	highlights := []TvLauncherItemDTO{
		{ID: "h1", Kind: "sports", Title: "UCL Highlights", ImageURL: "https://img/h1.jpg", DeepLinkPath: "/sports?autoplay=1&highlightId=h1", Rating: "HIGHLIGHTS"},
	}

	got := composeOnTvAndFootballFeed(fixtures, liveTv, replays, highlights, 18)
	if len(got) < 8 {
		t.Fatalf("expected combined On TV & Football feed items, got %d", len(got))
	}
	for i := 0; i < 3; i++ {
		if got[i].Kind != "sports" {
			t.Fatalf("expected slot %d to prioritize football, got kind=%q (%s)", i, got[i].Kind, got[i].Title)
		}
	}
	foundLiveTv, foundReplay, foundHighlight := false, false, false
	for _, it := range got {
		if it.ID == "l_dup" {
			t.Fatalf("duplicate title Arsenal vs Chelsea from liveTv must be skipped")
		}
		if it.ID == "l1" {
			foundLiveTv = true
		}
		if it.ID == "r1" {
			foundReplay = true
		}
		if it.ID == "h1" {
			foundHighlight = true
		}
	}
	if !foundLiveTv || !foundReplay || !foundHighlight {
		t.Fatalf("expected liveTv=%v replay=%v highlight=%v in On TV & Football feed", foundLiveTv, foundReplay, foundHighlight)
	}

	// Verify Watch Next trending interleaves movies and series
	movies := []TvLauncherItemDTO{
		{ID: "m1", Kind: "movie", Title: "Movie 1", ImageURL: "https://img/m1.jpg"},
		{ID: "m2", Kind: "movie", Title: "Movie 2", ImageURL: "https://img/m2.jpg"},
	}
	series := []TvLauncherItemDTO{
		{ID: "s1", Kind: "series", Title: "Series 1", ImageURL: "https://img/s1.jpg"},
		{ID: "s2", Kind: "series", Title: "Series 2", ImageURL: "https://img/s2.jpg"},
	}
	wn := composeWatchNextTrendingFeed(movies, series, 10)
	if len(wn) != 4 || wn[0].ID != "m1" || wn[1].ID != "s1" || wn[2].ID != "m2" || wn[3].ID != "s2" {
		t.Fatalf("unexpected watchNextTrending order: %+v", wn)
	}

	// Verify direct-playback deep-link builders
	sp := buildSportsDeepLink("fixtureId", "fx 1", "Arsenal vs Chelsea")
	if !strings.HasPrefix(sp, "/sports?") || !strings.Contains(sp, "autoplay=1") || !strings.Contains(sp, "fixtureId=fx+1") {
		t.Fatalf("unexpected sports deep link: %s", sp)
	}
	lt := buildLiveTvDeepLink("ch_1", "Sky Sports", "Matchday")
	if !strings.HasPrefix(lt, "/live-tv?") || !strings.Contains(lt, "autoplay=1") || !strings.Contains(lt, "channelId=ch_1") {
		t.Fatalf("unexpected live-tv deep link: %s", lt)
	}
}

func TestHandleTvLauncherTrendingCachedAndEmptyHTTP(t *testing.T) {
	mem := cache.NewMemoryStore()
	cached, _ := json.Marshal(tvLauncherPublicCachePayload{
		Items: []TvLauncherItemDTO{
			{ID: "sport:1", Kind: "sports", Title: "Arsenal vs Chelsea", ImageURL: "https://img/1.jpg", DeepLinkPath: "/sports?autoplay=1&fixtureId=1", IsLive: true},
		},
		WatchNextTrending: []TvLauncherItemDTO{
			{ID: "tmdb_movie_278", Kind: "movie", Title: "The Shawshank Redemption", ImageURL: "https://img/shaw.jpg", DeepLinkPath: "/title/tmdb_movie_278?autoplay=1"},
		},
	})
	mem.Set(context.Background(), tvLauncherCacheKey, string(cached), 5*time.Minute)

	srv := &Server{Cache: mem}
	req := httptest.NewRequest(http.MethodGet, "/api/v1/tv-launcher/trending", nil)
	rec := httptest.NewRecorder()
	srv.HandleTvLauncherTrending(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d", rec.Code)
	}
	var payload struct {
		OK                bool                `json:"ok"`
		ChannelTitle      string              `json:"channelTitle"`
		Items             []TvLauncherItemDTO `json:"items"`
		WatchNextTrending []TvLauncherItemDTO `json:"watchNextTrending"`
		WatchNextMyList   []TvLauncherItemDTO `json:"watchNextMyList"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode failed: %v", err)
	}
	if !payload.OK || payload.ChannelTitle != tvLauncherChannelTitle || len(payload.Items) != 1 || len(payload.WatchNextTrending) != 1 {
		t.Fatalf("unexpected cached response: %+v", payload)
	}
	if payload.WatchNextMyList == nil {
		t.Fatalf("expected watchNextMyList slice in JSON response")
	}

	emptySrv := &Server{}
	emptyRec := httptest.NewRecorder()
	emptySrv.HandleTvLauncherTrending(emptyRec, httptest.NewRequest(http.MethodGet, "/api/v1/tv-launcher/trending", nil))
	if emptyRec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK on empty server, got %d", emptyRec.Code)
	}
}

func TestCollectSportsLauncherSlicesFiltersEndedFixturesAndSetsTimestamps(t *testing.T) {
	now := time.Now().UTC()
	rep := sportsengine.ReplaysResponse{
		Fixtures: []sportsengine.MatchFixture{
			{
				ID:         "ended_ft",
				Title:      "Old Game FT",
				StatusText: "FT",
				KickoffISO: now.Add(-1 * time.Hour).Format(time.RFC3339),
				CoverURL:   "https://img/old.jpg",
			},
			{
				ID:         "ended_time",
				Title:      "Past Game",
				StatusText: "Final",
				KickoffISO: now.Add(-4 * time.Hour).Format(time.RFC3339),
				CoverURL:   "https://img/past.jpg",
			},
			{
				ID:         "upcoming_ok",
				Title:      "Arsenal vs Liverpool",
				StatusText: "Today 20:00",
				KickoffISO: now.Add(2 * time.Hour).Format(time.RFC3339),
				CoverURL:   "https://img/ars.jpg",
				IsEPL:      true,
			},
		},
	}
	fixtures, _, _ := collectSportsLauncherSlices(rep)
	if len(fixtures) != 1 || fixtures[0].ID != "sport:upcoming_ok" {
		t.Fatalf("expected only upcoming_ok fixture, got %+v", fixtures)
	}
	if fixtures[0].StartTimeMs <= 0 || fixtures[0].EndTimeMs <= fixtures[0].StartTimeMs {
		t.Fatalf("expected populated startTimeMs/endTimeMs, got %+v", fixtures[0])
	}
}
