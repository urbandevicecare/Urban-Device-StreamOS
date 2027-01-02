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

	entertainment := []TvLauncherItemDTO{
		{ID: "e1", Kind: "series", Title: "The Last of Us", ImageURL: "https://img/e1.jpg", DeepLinkPath: "/title/e1?autoplay=1"},
	}

	got := composeOnTvAndFootballFeed(fixtures, liveTv, entertainment, replays, highlights, 18)
	if len(got) < 9 {
		t.Fatalf("expected combined On TV & Football feed items, got %d", len(got))
	}
	for i := 0; i < 3; i++ {
		if got[i].Kind != "sports" {
			t.Fatalf("expected slot %d to prioritize football, got kind=%q (%s)", i, got[i].Kind, got[i].Title)
		}
	}
	liveIdx, entIdx, replayIdx, highlightIdx := -1, -1, -1, -1
	for i, it := range got {
		if it.ID == "l_dup" {
			t.Fatalf("duplicate title Arsenal vs Chelsea from liveTv must be skipped")
		}
		switch it.ID {
		case "l1":
			liveIdx = i
		case "e1":
			entIdx = i
		case "r1":
			replayIdx = i
		case "h1":
			highlightIdx = i
		}
	}
	if liveIdx < 0 || entIdx < 0 || replayIdx < 0 || highlightIdx < 0 {
		t.Fatalf("expected liveIdx=%d entIdx=%d replayIdx=%d highlightIdx=%d in feed", liveIdx, entIdx, replayIdx, highlightIdx)
	}
	if !(liveIdx < entIdx && entIdx < highlightIdx && highlightIdx < replayIdx) {
		t.Fatalf("expected Live TV (%d) and Entertainment (%d) before Highlights (%d) and Replays (%d)", liveIdx, entIdx, highlightIdx, replayIdx)
	}

	// When no live/upcoming games are available, lead with Live TV & entertainment before replays
	noGames := composeOnTvAndFootballFeed(nil, liveTv, entertainment, replays, highlights, 18)
	if len(noGames) != 6 || noGames[0].Kind != "live_tv" || noGames[3].ID != "e1" || noGames[4].ID != "h1" || noGames[5].ID != "r1" {
		t.Fatalf("expected no-games feed to lead with Live TV and entertainment and end with replays, got %+v", noGames)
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
				ID:          "upcoming_ok",
				Title:       "Arsenal vs Liverpool",
				Competition: "Premier League",
				StatusText:  "Today 20:00",
				KickoffISO:  now.Add(2 * time.Hour).Format(time.RFC3339),
				CoverURL:    "https://img/ars.jpg",
				IsEPL:       true,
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

func TestCollectSportsLauncherSlicesFiltersTwoDayOldReplaysAndHighlights(t *testing.T) {
	now := time.Now().UTC()
	rep := sportsengine.ReplaysResponse{
		Replays: []sportsengine.MatchReplay{
			{
				ID:        "rp_old_days",
				Title:     "Old Replay 2d",
				League:    "Premier League",
				MatchDate: now.Add(-48 * time.Hour).Format("2006-01-02"),
				DaysAgo:   2,
				CoverURL:  "https://img/rp_old.jpg",
			},
			{
				ID:        "rp_fresh",
				Title:     "Fresh Replay 1d",
				League:    "Premier League",
				MatchDate: now.Add(-12 * time.Hour).Format("2006-01-02"),
				DaysAgo:   0,
				CoverURL:  "https://img/rp_fresh.jpg",
			},
		},
		Highlights: []sportsengine.MatchHighlight{
			{
				ID:          "hl_old_ts",
				Title:       "Stale Highlight 50h",
				League:      "Premier League",
				PublishedAt: now.Add(-50 * time.Hour).Format(time.RFC3339),
				DaysAgo:     1,
				Thumbnail:   "https://img/hl_old.jpg",
			},
			{
				ID:          "hl_fresh_ts",
				Title:       "Fresh Highlight 10h",
				League:      "UEFA Champions League",
				PublishedAt: now.Add(-10 * time.Hour).Format(time.RFC3339),
				DaysAgo:     0,
				Thumbnail:   "https://img/hl_fresh.jpg",
			},
		},
	}

	_, replays, highlights := collectSportsLauncherSlices(rep)
	if len(replays) != 1 || replays[0].ID != "replay:rp_fresh" {
		t.Fatalf("expected only fresh replay, got %+v", replays)
	}
	if replays[0].EndTimeMs <= now.UnixMilli() {
		t.Fatalf("expected future EndTimeMs on fresh replay, got %d", replays[0].EndTimeMs)
	}
	if len(highlights) != 1 || highlights[0].ID != "hl:hl_fresh_ts" {
		t.Fatalf("expected only fresh highlight, got %+v", highlights)
	}
	if highlights[0].EndTimeMs <= now.UnixMilli() {
		t.Fatalf("expected future EndTimeMs on fresh highlight, got %d", highlights[0].EndTimeMs)
	}
}

func TestFilterLauncherByEnabledPages(t *testing.T) {
	items := []TvLauncherItemDTO{
		{ID: "s1", Kind: "sports", Title: "Arsenal vs Chelsea"},
		{ID: "l1", Kind: "live_tv", Title: "News Tonight"},
		{ID: "m1", Kind: "movie", Title: "Dune"},
	}
	watchNext := []TvLauncherItemDTO{
		{ID: "m1", Kind: "movie", Title: "Dune"},
		{ID: "ser1", Kind: "series", Title: "Severance"},
	}
	filteredItems, filteredWN := filterLauncherByEnabledPages(items, watchNext, []string{"movies"})
	if len(filteredItems) != 1 || filteredItems[0].ID != "m1" {
		t.Fatalf("expected only movie in launcher items, got %+v", filteredItems)
	}
	if len(filteredWN) != 1 || filteredWN[0].ID != "m1" {
		t.Fatalf("expected only movie in watchNext, got %+v", filteredWN)
	}
}

func TestCollectSportsLauncherSlicesRejectsChineseChampionsLeagueAndDedupesWatchNextByTitle(t *testing.T) {
	now := time.Now().UTC()
	rep := sportsengine.ReplaysResponse{
		Fixtures: []sportsengine.MatchFixture{
			{
				ID:            "fx_cn",
				Title:         "Gaozhou United vs Wuhua Huajing",
				Competition:   "Chinese Champions League",
				KickoffISO:    now.Add(10 * time.Minute).Format(time.RFC3339),
				IsLive:        true,
				IsUCL:         true,
				PriorityScore: 1400,
			},
			{
				ID:            "fx_epl",
				Title:         "Arsenal vs Liverpool",
				Competition:   "Premier League",
				KickoffISO:    now.Add(10 * time.Minute).Format(time.RFC3339),
				IsLive:        true,
				IsEPL:         true,
				PriorityScore: 1500,
			},
		},
	}

	fixtures, _, _ := collectSportsLauncherSlices(rep)
	if len(fixtures) != 1 || fixtures[0].ID != "sport:fx_epl" {
		t.Fatalf("expected only Premier League fixture, got %+v", fixtures)
	}

	myList := []TvLauncherItemDTO{
		{ID: "viu_series_1", Kind: "series", Title: "Solo Leveling", ImageURL: "https://img/1.jpg"},
	}
	trending := []TvLauncherItemDTO{
		{ID: "tmdb_series_99", Kind: "series", Title: "Solo Leveling", ImageURL: "https://img/2.jpg"},
		{ID: "tmdb_movie_42", Kind: "movie", Title: "Dune Part Two", ImageURL: "https://img/3.jpg"},
	}
	deduped := dedupeWatchNextAgainstMyList(trending, myList)
	if len(deduped) != 1 || deduped[0].ID != "tmdb_movie_42" {
		t.Fatalf("expected duplicate title to be removed from watchNextTrending, got %+v", deduped)
	}
}
