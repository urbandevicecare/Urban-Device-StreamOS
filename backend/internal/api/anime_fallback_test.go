package api

import (
	"testing"

	"streamflix-api/internal/animeengine"
)

func TestFindBestAnimeCatalogMatch(t *testing.T) {
	pool := []MediaItemDTO{
		{
			ID:        "ax_soul-land-movie-sword-dao-chen-xin",
			Title:     "Soul Land Movie: Sword Dao Chen Xin",
			Format:    "movie",
			Origin:    "anime",
			Provider:  animeengine.ProviderAX,
			DetailURL: "https://animexin.dev/soul-land-movie-sword-dao-chen-xin/",
			Desc:      "Full-length donghua movie available in HD.",
			Poster:    "https://animexin.dev/wp-content/uploads/2025/07/sl-1-movie.jpg",
		},
		{
			ID:        "ax_soul-land-2-the-peerless-tang-clan",
			Title:     "Soul Land 2: The Peerless Tang Sect",
			Format:    "series",
			Origin:    "anime",
			Provider:  animeengine.ProviderAX,
			DetailURL: "https://animexin.dev/soul-land-2-the-peerless-tang-clan/",
		},
		{
			ID:        "ax_soul-land-movie-battle-of-the-gods-remake",
			Title:     "Soul Land Movie: Battle of The Gods Remake",
			Format:    "movie",
			Origin:    "anime",
			Provider:  animeengine.ProviderAX,
			DetailURL: "https://animexin.dev/soul-land-movie-battle-of-the-gods-remake/",
			Desc:      "Full-length donghua movie available in HD.",
			Poster:    "https://animexin.dev/wp-content/uploads/2023/06/sl-movie-new-768x1077.jpeg",
			Backdrop:  "https://animexin.dev/wp-content/uploads/2023/06/sl-movie-new-768x1077.jpeg",
		},
	}

	got, ok := findBestAnimeCatalogMatch("Soul Land Movie: The Battle of Two Gods", "movie", pool)
	if !ok {
		t.Fatalf("expected Soul Land Movie match, got none")
	}
	if got.ID != "ax_soul-land-movie-battle-of-the-gods-remake" {
		t.Fatalf("expected ax_soul-land-movie-battle-of-the-gods-remake, got %s", got.ID)
	}

	for _, unrelated := range []string{"Battle of the Bulge", "Gods of Egypt", "Soul Land 2: The Peerless Tang Sect"} {
		if m, matched := findBestAnimeCatalogMatch(unrelated, "movie", pool); matched {
			t.Fatalf("expected no movie match for %q, got %s", unrelated, m.ID)
		}
	}

	tmdbFallback := MediaItemDTO{
		ID:       "tmdb_movie_1171923",
		Title:    "Soul Land Movie: The Battle of Two Gods",
		Format:   "movie",
		Provider: "cinehd",
		TMDBID:   1171923,
		Year:     2023,
		Desc:     "Tang San faces a divine battle.",
		Poster:   "https://image.tmdb.org/t/p/w500/xCiDWXrnokfpfPw3K6G8hxZXdia.jpg",
		Backdrop: "https://image.tmdb.org/t/p/w1280/yJtpSOlxggSPCMPB21Hzbt4iQOl.jpg",
		Genres:   []string{"Action", "Animation", "Fantasy"},
	}
	mergeTMDBMetadataIntoAnime(&got, tmdbFallback)
	if got.ID != "ax_soul-land-movie-battle-of-the-gods-remake" || got.Provider != animeengine.ProviderAX {
		t.Fatalf("expected anime identity preserved, got id=%s provider=%s", got.ID, got.Provider)
	}
	if got.DetailURL != "https://animexin.dev/soul-land-movie-battle-of-the-gods-remake/" {
		t.Fatalf("expected anime detailUrl preserved, got %s", got.DetailURL)
	}
	if got.Backdrop != tmdbFallback.Backdrop {
		t.Fatalf("expected TMDB HD backdrop upgraded, got %s", got.Backdrop)
	}
	if got.Desc != tmdbFallback.Desc {
		t.Fatalf("expected TMDB description merged over generic donghua placeholder, got %s", got.Desc)
	}
	if got.TMDBID != 1171923 || got.Year != 2023 {
		t.Fatalf("expected TMDB metadata merged, got tmdbId=%d year=%d", got.TMDBID, got.Year)
	}
}
