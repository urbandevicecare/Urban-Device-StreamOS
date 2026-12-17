package api

import "testing"

func TestParseCineHDTMDBID(t *testing.T) {
	if fmtName, id, ok := parseCineHDTMDBID("tmdb_movie_278"); !ok || fmtName != "movie" || id != 278 {
		t.Fatalf("expected tmdb_movie_278 -> (movie, 278, true), got (%q, %d, %v)", fmtName, id, ok)
	}
	if fmtName, id, ok := parseCineHDTMDBID("tmdb_series_1396"); !ok || fmtName != "series" || id != 1396 {
		t.Fatalf("expected tmdb_series_1396 -> (series, 1396, true), got (%q, %d, %v)", fmtName, id, ok)
	}
	for _, invalid := range []string{"", "viu_movie_123", "tmdb_movie_0", "tmdb_movie_abc", "tmdb_anime_55"} {
		if _, _, ok := parseCineHDTMDBID(invalid); ok {
			t.Fatalf("expected %q to be rejected", invalid)
		}
	}
}

func TestApplyCineHDDeadTitleFilter(t *testing.T) {
	items := []MediaItemDTO{
		{ID: "tmdb_movie_10", TMDBID: 10, Title: "Healthy 1"},
		{ID: "tmdb_movie_20", TMDBID: 20, Title: "Demoted 1-strike"},
		{ID: "tmdb_movie_30", TMDBID: 30, Title: "Dead 2-strikes"},
		{ID: "tmdb_movie_40", TMDBID: 40, Title: "Healthy 2"},
		{ID: "tmdb_movie_50", TMDBID: 50, Title: "Dead 3-strikes"},
	}
	deadCounts := map[int]int{
		20: 1,
		30: 2,
		50: 3,
	}

	got := applyCineHDDeadTitleFilter(items, deadCounts)
	wantTitles := []string{"Healthy 1", "Healthy 2", "Demoted 1-strike"}
	if len(got) != len(wantTitles) {
		t.Fatalf("expected %d items after hide/demote, got %d (%+v)", len(wantTitles), len(got), got)
	}
	for i, want := range wantTitles {
		if got[i].Title != want {
			t.Fatalf("index %d: expected %q, got %q", i, want, got[i].Title)
		}
	}
}

func TestShouldRecordCineHDUnavailableReason(t *testing.T) {
	if shouldRecordCineHDUnavailableReason("buffering_stalled") {
		t.Fatal("buffering_stalled must not record a dead-title strike")
	}
	for _, reason := range []string{"no_playable_stream", "cinesrc_error", "playback_failed", "playback_timeout"} {
		if !shouldRecordCineHDUnavailableReason(reason) {
			t.Fatalf("expected %q to record a CineHD unavailable strike", reason)
		}
	}
}
