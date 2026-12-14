package metadata

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestFetchTMDBDetailsAndSearchTMDBCatalog(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/tv/1396":
			_, _ = w.Write([]byte(`{
				"id": 1396,
				"name": "Breaking Bad",
				"overview": "Chemistry teacher turned manufacturer.",
				"poster_path": "/bb.jpg",
				"backdrop_path": "/bb-bg.jpg",
				"first_air_date": "2008-01-20",
				"episode_run_time": [47],
				"vote_average": 8.9,
				"origin_country": ["US"],
				"genres": [{"name": "Drama"}, {"name": "Crime"}],
				"networks": [{"name": "AMC"}],
				"seasons": [
					{"season_number": 0, "name": "Specials", "episode_count": 5},
					{"season_number": 1, "name": "Season 1", "episode_count": 7},
					{"season_number": 2, "name": "Season 2", "episode_count": 13}
				]
			}`))
		case "/search/multi":
			_, _ = w.Write([]byte(`{
				"total_pages": 1,
				"results": [
					{
						"id": 634649,
						"media_type": "movie",
						"title": "Spider-Man: No Way Home",
						"overview": "Multiverse mayhem.",
						"poster_path": "/spidey.jpg",
						"release_date": "2021-12-15",
						"vote_average": 8.0,
						"genre_ids": [28, 12]
					}
				]
			}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	origBase := tmdbAPIBase
	tmdbAPIBase = srv.URL
	defer func() { tmdbAPIBase = origBase }()

	det, err := FetchTMDBDetails(context.Background(), "test-key", "series", 1396)
	if err != nil {
		t.Fatalf("FetchTMDBDetails err: %v", err)
	}
	if det.Title != "Breaking Bad" || det.Year != 2008 || len(det.Seasons) != 2 || det.Seasons[1].EpisodeCount != 13 {
		t.Fatalf("unexpected FetchTMDBDetails result: %+v", det)
	}

	items, err := SearchTMDBCatalog(context.Background(), "test-key", "spider", "", 10)
	if err != nil {
		t.Fatalf("SearchTMDBCatalog err: %v", err)
	}
	if len(items) != 1 || items[0].TMDBID != 634649 || items[0].Format != "movie" || items[0].Genres[0] != "Action" {
		t.Fatalf("unexpected SearchTMDBCatalog result: %+v", items)
	}
}
