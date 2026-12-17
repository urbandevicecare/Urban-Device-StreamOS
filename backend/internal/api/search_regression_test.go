package api

import "testing"

func TestFindPrivateItemByIDUsesExactBoundaryMatching(t *testing.T) {
	items := []PrivateIPTVItemDTO{
		{
			ID:     "viu_movie_39752",
			Name:   "Wrong Long Movie",
			Format: "movie",
			Mirrors: []PrivateIPTVMirrorDTO{
				{StreamURL: "/api/v1/user/viu/play?code=39752"},
			},
		},
		{
			ID:     "viu_movie_39_alias",
			Name:   "Exact Short Movie",
			Format: "movie",
			Mirrors: []PrivateIPTVMirrorDTO{
				{StreamURL: "/api/v1/user/viu/play?code=39"},
			},
		},
	}

	got := findPrivateItemByID(items, "viu_movie_39")
	if got == nil || got.ID != "viu_movie_39_alias" {
		t.Fatalf("expected exact code=39 match, got %+v", got)
	}

	missing := findPrivateItemByID(items, "viu_movie_397")
	if missing != nil {
		t.Fatalf("expected prefix viu_movie_397 not to match code=39752, got %+v", missing)
	}
}

func TestMatchesSearchQueryStrictRejectsUnrelatedViuHits(t *testing.T) {
	if !matchesSearchQueryStrict("Dune: Part Two", "Sci-Fi", "", "dune", "duneparttwo", "duneparttwo", []string{"dune"}) {
		t.Fatalf("expected Dune: Part Two to match query dune")
	}
	if matchesSearchQueryStrict("Random Kenyan Drama", "Drama", "", "dune", "duneparttwo", "duneparttwo", []string{"dune"}) {
		t.Fatalf("expected unrelated title not to match query dune")
	}
}

func TestBestPrivateVODMatchForTitleRejectsSequelsAndWrongFormats(t *testing.T) {
	pool := []PrivateIPTVItemDTO{
		{ID: "viu_movie_101", Name: "Avatar: The Way of Water (2022)", Kind: "vod", Format: "movie", Provider: "viu"},
		{ID: "viu_series_102", Name: "Avatar (2009)", Kind: "vod", Format: "series", Provider: "viu"},
	}
	if got := bestPrivateVODMatchForTitle("Avatar", "movie", pool); got != nil {
		t.Fatalf("expected sequel/series not to mismatch Avatar movie, got %+v", got)
	}
	pool = append(pool, PrivateIPTVItemDTO{ID: "viu_movie_103", Name: "Avatar (2009)", Kind: "vod", Format: "movie", Provider: "viu"})
	if got := bestPrivateVODMatchForTitle("Avatar", "movie", pool); got == nil || got.ID != "viu_movie_103" {
		t.Fatalf("expected exact movie match viu_movie_103, got %+v", got)
	}
}
