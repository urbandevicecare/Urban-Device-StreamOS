package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"streamflix-api/internal/cache"
	"streamflix-api/internal/config"
)

func TestBuildCineHDSourcesMovieAndSeries(t *testing.T) {
	movieSources := BuildCineHDSources("tmdb_movie_550", "movie", 550, 1, 1, "Fight Club", "Insomnia club.")
	if len(movieSources) != 5 {
		t.Fatalf("expected 5 CineHD movie sources, got %d", len(movieSources))
	}
	wantMovieURLs := []string{
		"https://cinesrc.st/embed/movie/550",
		"https://cinesrc.st/embed/movie/550?prioritize=true&lastserver=tempest",
		"https://vidcore.io/movie/550",
		"https://cinemaos.tech/player/550",
		"https://vidlink.pro/movie/550",
	}
	for i, want := range wantMovieURLs {
		if movieSources[i].URL != want {
			t.Errorf("movie source[%d] URL = %q, want %q", i, movieSources[i].URL, want)
		}
		if movieSources[i].SourceType != "iframe" {
			t.Errorf("movie source[%d] SourceType = %q, want iframe", i, movieSources[i].SourceType)
		}
	}

	tvSources := BuildCineHDSources("trakt_series_1388", "series", 1396, 2, 4, "Down", "Walt episode")
	if len(tvSources) != 5 {
		t.Fatalf("expected 5 CineHD series sources, got %d", len(tvSources))
	}
	wantSeriesURLs := []string{
		"https://cinesrc.st/embed/tv/1396?s=2&e=4",
		"https://cinesrc.st/embed/tv/1396?s=2&e=4&prioritize=true&lastserver=tempest",
		"https://vidcore.io/tv/1396/2/4",
		"https://cinemaos.tech/player/1396/2/4",
		"https://vidlink.pro/tv/1396/2/4",
	}
	for i, want := range wantSeriesURLs {
		if tvSources[i].URL != want {
			t.Errorf("tv source[%d] URL = %q, want %q", i, tvSources[i].URL, want)
		}
		if tvSources[i].Season != 2 || tvSources[i].Episode != 4 {
			t.Errorf("tv source[%d] season/ep = %d/%d, want 2/4", i, tvSources[i].Season, tvSources[i].Episode)
		}
	}

	if empty := BuildCineHDSources("tmdb_movie_0", "movie", 0, 1, 1, "", ""); len(empty) != 0 {
		t.Fatalf("expected 0 sources when tmdbID <= 0, got %d", len(empty))
	}
}

func TestHandleFreeStreamSourcesHTTP(t *testing.T) {
	srv := &Server{}
	req := httptest.NewRequest(http.MethodGet, "/api/v1/free-streams/sources?mediaId=tmdb_series_1396&tmdbId=1396&format=series&season=3&episode=7&title=One+Minute", nil)
	rec := httptest.NewRecorder()

	srv.HandleFreeStreamSources(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}

	var payload struct {
		OK       bool             `json:"ok"`
		TMDBID   int              `json:"tmdbId"`
		Format   string           `json:"format"`
		Season   int              `json:"season"`
		Episode  int              `json:"episode"`
		Provider string           `json:"provider"`
		Sources  []MediaSourceDTO `json:"sources"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if !payload.OK || payload.TMDBID != 1396 || payload.Season != 3 || payload.Episode != 7 || payload.Provider != "cinehd" {
		t.Fatalf("unexpected payload header: %+v", payload)
	}
	if len(payload.Sources) != 5 || payload.Sources[0].URL != "https://cinesrc.st/embed/tv/1396?s=3&e=7" {
		t.Fatalf("unexpected sources: %+v", payload.Sources)
	}
}

func TestHandleFreeStreamDiscoverEmptyKeyGraceful(t *testing.T) {
	srv := &Server{}
	req := httptest.NewRequest(http.MethodGet, "/api/v1/free-streams/discover?format=movie&preset=top_rated&page=2", nil)
	rec := httptest.NewRecorder()

	srv.HandleFreeStreamDiscover(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		OK      bool           `json:"ok"`
		Page    int            `json:"page"`
		HasMore bool           `json:"hasMore"`
		Items   []MediaItemDTO `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if !payload.OK || payload.Page != 2 || payload.HasMore || len(payload.Items) != 0 {
		t.Fatalf("unexpected discover response without key: %+v", payload)
	}
}

func TestLoadFreeCatalogDetailCacheHit(t *testing.T) {
	mem := cache.NewMemoryStore()
	payload, err := json.Marshal(cachedFreeDetailPayload{
		Item: MediaItemDTO{
			ID:     "tmdb_movie_550",
			Title:  "Fight Club",
			Format: "movie",
			TMDBID: 550,
		},
		Related: []MediaItemDTO{
			{ID: "tmdb_movie_807", Title: "Se7en", Format: "movie", TMDBID: 807},
		},
	})
	if err != nil {
		t.Fatalf("marshal cachedFreeDetailPayload: %v", err)
	}
	mem.Set(context.Background(), "free:detail:v1:movie:550", string(payload), 5*time.Minute)

	srv := &Server{
		Cfg:   config.Config{TMDBAPIKey: "fake-key"},
		Cache: mem,
	}
	item, _, related, ok := srv.loadFreeCatalogDetail(context.Background(), "tmdb_movie_550", "Fight Club", "movie", 550)
	if !ok || item.Title != "Fight Club" || len(related) != 1 || related[0].Title != "Se7en" {
		t.Fatalf("expected cache hit without network calls, got ok=%v item=%+v related=%+v", ok, item, related)
	}
}
