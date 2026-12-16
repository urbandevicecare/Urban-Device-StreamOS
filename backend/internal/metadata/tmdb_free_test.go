package metadata

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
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
			page := r.URL.Query().Get("page")
			switch page {
			case "3":
				_, _ = w.Write([]byte(`{
					"total_pages": 4,
					"total_results": 80,
					"results": [
						{
							"id": 315635,
							"media_type": "movie",
							"title": "Spider-Man: Homecoming",
							"overview": "Peter balances high school and hero work.",
							"poster_path": "/hc.jpg",
							"release_date": "2017-07-05",
							"vote_average": 7.3,
							"genre_ids": [28, 12]
						}
					]
				}`))
			case "4":
				_, _ = w.Write([]byte(`{"total_pages": 4, "total_results": 80, "results": []}`))
			default:
				_, _ = w.Write([]byte(`{
					"total_pages": 4,
					"total_results": 80,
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
			}
		case "/movie/top_rated":
			_, _ = w.Write([]byte(`{
				"total_pages": 2,
				"total_results": 40,
				"results": [
					{
						"id": 278,
						"title": "The Shawshank Redemption",
						"overview": "Hope in prison.",
						"poster_path": "/shawshank.jpg",
						"release_date": "1994-09-23",
						"vote_average": 8.7,
						"genre_ids": [18, 80]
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

	paged2, err := SearchTMDBCatalogPaged(context.Background(), "test-key", "spider", "", 2, 10)
	if err != nil {
		t.Fatalf("SearchTMDBCatalogPaged err: %v", err)
	}
	if paged2.Page != 2 || paged2.TotalPages != 2 || paged2.TotalResults != 80 || len(paged2.Items) != 1 || paged2.Items[0].TMDBID != 315635 {
		t.Fatalf("unexpected SearchTMDBCatalogPaged page 2 result: %+v", paged2)
	}

	disc, err := DiscoverTMDBCatalog(context.Background(), "test-key", "movie", "top_rated", 1, 10)
	if err != nil {
		t.Fatalf("DiscoverTMDBCatalog err: %v", err)
	}
	if len(disc.Items) != 1 || disc.Items[0].TMDBID != 278 || disc.Items[0].Genres[0] != "Drama" {
		t.Fatalf("unexpected DiscoverTMDBCatalog result: %+v", disc)
	}
}

func TestFetchTMDBMovieHasVODRelease(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/movie/101/release_dates":
			// Only theatrical (type 3), digital (type 4) is still in future
			_, _ = w.Write([]byte(`{
				"results": [{
					"iso_3166_1": "US",
					"release_dates": [
						{"type": 3, "release_date": "2026-12-01T00:00:00.000Z"},
						{"type": 4, "release_date": "2027-01-15T00:00:00.000Z"}
					]
				}]
			}`))
		case "/movie/102/release_dates":
			// Digital release (type 4) already out
			_, _ = w.Write([]byte(`{
				"results": [{
					"iso_3166_1": "US",
					"release_dates": [
						{"type": 3, "release_date": "2026-11-01T00:00:00.000Z"},
						{"type": 4, "release_date": "2026-12-10T00:00:00.000Z"}
					]
				}]
			}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	origBase := tmdbAPIBase
	tmdbAPIBase = srv.URL
	defer func() { tmdbAPIBase = origBase }()

	now := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)

	hasVOD101, date101, err := FetchTMDBMovieHasVODRelease(context.Background(), "key", 101, now)
	if err != nil {
		t.Fatalf("FetchTMDBMovieHasVODRelease(101) err: %v", err)
	}
	if hasVOD101 || date101 != "2026-12-01" {
		t.Fatalf("expected theatrical-only 101 to return hasVOD=false with theatrical anchor, got hasVOD=%v date=%q", hasVOD101, date101)
	}

	hasVOD102, date102, err := FetchTMDBMovieHasVODRelease(context.Background(), "key", 102, now)
	if err != nil {
		t.Fatalf("FetchTMDBMovieHasVODRelease(102) err: %v", err)
	}
	if !hasVOD102 || date102 != "2026-12-10" {
		t.Fatalf("expected digital-released 102 to return hasVOD=true & date=2026-12-10, got hasVOD=%v date=%q", hasVOD102, date102)
	}
}
