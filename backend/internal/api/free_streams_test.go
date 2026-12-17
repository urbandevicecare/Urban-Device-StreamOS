package api

import (
	"net/http"
	"net/http/httptest"
	"encoding/json"
	"testing"
)

func TestBuildCineHDSourcesMovieAndSeries(t *testing.T) {
	movieSources := BuildCineHDSources("tmdb_movie_550", "movie", 550, 1, 1, "Fight Club", "Insomnia club.")
	if len(movieSources) != 9 {
		t.Fatalf("expected 9 CineHD movie sources, got %d", len(movieSources))
	}
	wantMovieURLs := []string{
		"https://cinesrc.st/embed/movie/550?prioritize=true&lastserver=flux",
		"https://cinesrc.st/embed/movie/550?prioritize=true&lastserver=light",
		"https://cinesrc.st/embed/movie/550?prioritize=true&lastserver=comet",
		"https://cinesrc.st/embed/movie/550?prioritize=true&lastserver=erebus",
		"https://vidfast.vc/movie/550",
		"https://vidcore.io/movie/550",
		"https://cinemaos.tech/player/550",
		"https://vidlink.pro/movie/550",
		"https://play.xpass.top/e/movie/550",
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
	if len(tvSources) != 9 {
		t.Fatalf("expected 9 CineHD series sources, got %d", len(tvSources))
	}
	wantSeriesURLs := []string{
		"https://cinesrc.st/embed/tv/1396?s=2&e=4&prioritize=true&lastserver=flux",
		"https://cinesrc.st/embed/tv/1396?s=2&e=4&prioritize=true&lastserver=light",
		"https://cinesrc.st/embed/tv/1396?s=2&e=4&prioritize=true&lastserver=comet",
		"https://cinesrc.st/embed/tv/1396?s=2&e=4&prioritize=true&lastserver=erebus",
		"https://vidfast.vc/tv/1396/2/4",
		"https://vidcore.io/tv/1396/2/4",
		"https://cinemaos.tech/player/1396/2/4",
		"https://vidlink.pro/tv/1396/2/4",
		"https://play.xpass.top/e/tv/1396/2/4",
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
	if len(payload.Sources) != 9 || payload.Sources[0].URL != "https://cinesrc.st/embed/tv/1396?s=3&e=7&prioritize=true&lastserver=flux" {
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
