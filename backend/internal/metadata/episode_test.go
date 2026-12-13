package metadata

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestFetchTMDBAndTVMazeAndJikanAndTraktEpisodeMetadata(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasPrefix(r.URL.Path, "/tv/1396/season/2"):
			_, _ = w.Write([]byte(`{
				"episodes": [
					{"episode_number": 4, "name": "Down", "overview": "Jesse hits rock bottom after losing his RV.", "still_path": "/down.jpg", "air_date": "2009-03-29"},
					{"episode_number": 5, "name": "Breakage", "overview": "Hank deals with post-shootout trauma while Walt expands.", "still_path": "/break.jpg", "air_date": "2009-04-05"}
				]
			}`))
		case strings.HasPrefix(r.URL.Path, "/singlesearch/shows"):
			_, _ = w.Write([]byte(`{"id": 169}`))
		case strings.HasPrefix(r.URL.Path, "/shows/169/episodebynumber"):
			_, _ = w.Write([]byte(`{"name": "Down", "airdate": "2009-03-29", "summary": "<p>Jesse struggles to find shelter.</p>", "image": {"original": "https://img.example/ep4.jpg"}}`))
		case strings.HasPrefix(r.URL.Path, "/anime/999/episodes/7"):
			_, _ = w.Write([]byte(`{"data": {"title": "New Challenge", "synopsis": "Episode 7 synopsis.", "aired": "2026-01-12"}}`))
		case strings.HasPrefix(r.URL.Path, "/shows/555/seasons/1"):
			_, _ = w.Write([]byte(`[
				{"season": 1, "number": 1, "title": "Pilot", "overview": "First episode.", "first_aired": "2025-01-01"},
				{"season": 1, "number": 2, "title": "Aftermath", "overview": "Second episode.", "first_aired": "2025-01-08"}
			]`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	origTMDB, origMaze, origJikan, origTrakt := tmdbAPIBase, tvMazeAPIBase, jikanAPIBase, TraktAPIBase
	tmdbAPIBase = srv.URL
	tvMazeAPIBase = srv.URL
	jikanAPIBase = srv.URL
	TraktAPIBase = srv.URL
	defer func() {
		tmdbAPIBase = origTMDB
		tvMazeAPIBase = origMaze
		jikanAPIBase = origJikan
		TraktAPIBase = origTrakt
	}()

	seasonEps, err := FetchTMDBSeasonEpisodes(context.Background(), "tmdb-key", 1396, 2)
	if err != nil {
		t.Fatalf("FetchTMDBSeasonEpisodes err: %v", err)
	}
	ep4 := seasonEps[4]
	if ep4.EpisodeTitle != "Down" || !strings.Contains(ep4.EpisodeOverview, "rock bottom") || ep4.NextEpisode != 5 || ep4.NextTitle != "Breakage" {
		t.Fatalf("unexpected TMDB ep4 result: %+v", ep4)
	}

	mazeEp, mazeID, err := FetchTVMazeEpisodeDetails(context.Background(), 0, "Breaking Bad", 2, 4)
	if err != nil || mazeID != 169 || mazeEp == nil {
		t.Fatalf("FetchTVMazeEpisodeDetails failed: id=%d err=%v", mazeID, err)
	}
	if mazeEp.EpisodeOverview != "Jesse struggles to find shelter." || mazeEp.StillURL != "https://img.example/ep4.jpg" {
		t.Fatalf("unexpected TVMaze ep4: %+v", mazeEp)
	}

	jikanEp, err := FetchJikanEpisodeDetails(context.Background(), 999, 7)
	if err != nil || jikanEp == nil || jikanEp.EpisodeTitle != "New Challenge" || jikanEp.EpisodeOverview != "Episode 7 synopsis." {
		t.Fatalf("unexpected Jikan ep7: %+v err=%v", jikanEp, err)
	}

	traktEps, err := FetchTraktSeasonEpisodes(context.Background(), "trakt-cid", 555, 1)
	if err != nil || traktEps[1].NextEpisode != 2 || traktEps[1].NextTitle != "Aftermath" {
		t.Fatalf("unexpected Trakt season eps: %+v err=%v", traktEps, err)
	}
}
