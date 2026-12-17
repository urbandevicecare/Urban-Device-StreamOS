package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"streamflix-api/internal/cache"
)

func TestComposeTvLauncherFeedPrioritizesFootballAndLiveUpcoming(t *testing.T) {
	football := []TvLauncherItemDTO{
		{ID: "f1", Kind: "sports", Title: "Arsenal vs Chelsea", ImageURL: "https://img/1.jpg", IsLive: true, Rating: "LIVE FOOTBALL"},
		{ID: "f2", Kind: "sports", Title: "Real Madrid vs Barcelona", ImageURL: "https://img/2.jpg", Rating: "EPL"},
		{ID: "f3", Kind: "sports", Title: "Liverpool vs Man City", ImageURL: "https://img/3.jpg", Rating: "EPL"},
		{ID: "f4", Kind: "sports", Title: "Bayern vs Dortmund", ImageURL: "https://img/4.jpg", Rating: "UCL"},
		{ID: "f5", Kind: "sports", Title: "PSG vs Lyon", ImageURL: "https://img/5.jpg", Rating: "FOOTBALL"},
	}
	liveTv := []TvLauncherItemDTO{
		{ID: "l_dup", Kind: "live_tv", Title: "Arsenal vs Chelsea", ImageURL: "https://img/dup.jpg", DeepLinkPath: "/live-tv", IsLive: true},
		{ID: "l1", Kind: "live_tv", Title: "Severance Live", ImageURL: "https://img/l1.jpg", DeepLinkPath: "/live-tv", IsLive: true},
		{ID: "l2", Kind: "live_tv", Title: "Evening News Tonight", ImageURL: "https://img/l2.jpg", DeepLinkPath: "/live-tv"},
	}
	movies := []TvLauncherItemDTO{
		{ID: "m1", Kind: "movie", Title: "Movie 1", ImageURL: "https://img/m1.jpg"},
		{ID: "m2", Kind: "movie", Title: "Movie 2", ImageURL: "https://img/m2.jpg"},
	}
	series := []TvLauncherItemDTO{
		{ID: "s1", Kind: "series", Title: "Series 1", ImageURL: "https://img/s1.jpg"},
		{ID: "s2", Kind: "series", Title: "Series 2", ImageURL: "https://img/s2.jpg"},
	}

	got := composeTvLauncherFeed(football, liveTv, movies, series, 18)
	if len(got) < 9 {
		t.Fatalf("expected combined feed items, got %d", len(got))
	}
	for i := 0; i < 3; i++ {
		if got[i].Kind != "sports" {
			t.Fatalf("expected slot %d to prioritize football, got kind=%q (%s)", i, got[i].Kind, got[i].Title)
		}
	}
	foundLiveTv := false
	for _, it := range got {
		if it.ID == "l_dup" {
			t.Fatalf("duplicate title Arsenal vs Chelsea from liveTv must be skipped")
		}
		if it.ID == "l1" {
			foundLiveTv = true
		}
	}
	if !foundLiveTv {
		t.Fatalf("expected non-duplicate Live & Upcoming Today item in launcher feed")
	}

	// Verify 2 football items both stay up front before liveTv/movie/series interleave
	gotTwo := composeTvLauncherFeed(football[:2], liveTv[1:], movies, series, 18)
	if gotTwo[0].ID != "f1" || gotTwo[1].ID != "f2" || gotTwo[2].ID != "l1" || gotTwo[3].ID != "m1" || gotTwo[4].ID != "s1" {
		t.Fatalf("unexpected 2-football feed ordering: %+v", gotTwo)
	}

	// Verify graceful interleave when no football exists
	gotNoFootball := composeTvLauncherFeed(nil, liveTv[1:], movies, series, 18)
	if len(gotNoFootball) != 6 || gotNoFootball[0].ID != "l1" || gotNoFootball[1].ID != "m1" || gotNoFootball[2].ID != "s1" {
		t.Fatalf("unexpected no-football ordering: %+v", gotNoFootball)
	}
}

func TestHandleTvLauncherTrendingCachedAndEmptyHTTP(t *testing.T) {
	mem := cache.NewMemoryStore()
	mem.Set(context.Background(), tvLauncherCacheKey, `{"ok":true,"channelTitle":"Trending on StreamOS","items":[{"id":"sport:1","kind":"sports","title":"Arsenal vs Chelsea","imageUrl":"https://img/1.jpg","deepLinkPath":"/sports","isLive":true}]}`, 5*time.Minute)

	srv := &Server{Cache: mem}
	req := httptest.NewRequest(http.MethodGet, "/api/v1/tv-launcher/trending", nil)
	rec := httptest.NewRecorder()
	srv.HandleTvLauncherTrending(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d", rec.Code)
	}
	var payload struct {
		OK           bool                `json:"ok"`
		ChannelTitle string              `json:"channelTitle"`
		Items        []TvLauncherItemDTO `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode failed: %v", err)
	}
	if !payload.OK || payload.ChannelTitle != "Trending on StreamOS" || len(payload.Items) != 1 || payload.Items[0].DeepLinkPath != "/sports" {
		t.Fatalf("unexpected cached response: %+v", payload)
	}

	emptySrv := &Server{}
	emptyRec := httptest.NewRecorder()
	emptySrv.HandleTvLauncherTrending(emptyRec, httptest.NewRequest(http.MethodGet, "/api/v1/tv-launcher/trending", nil))
	if emptyRec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK on empty server, got %d", emptyRec.Code)
	}
}
