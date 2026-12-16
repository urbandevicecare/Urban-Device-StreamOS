package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"streamflix-api/internal/metadata"
	"streamflix-api/migrations"
)

func TestInitMigrationIncludesAvailabilityColumns(t *testing.T) {
	for _, stmt := range []string{
		"ADD COLUMN IF NOT EXISTS release_date TEXT NOT NULL DEFAULT ''",
		"ADD COLUMN IF NOT EXISTS availability_status TEXT NOT NULL DEFAULT 'available'",
		"ADD COLUMN IF NOT EXISTS availability_checked_at TIMESTAMPTZ",
		"ADD COLUMN IF NOT EXISTS availability_expired_at TIMESTAMPTZ",
		"idx_media_items_availability",
	} {
		if !strings.Contains(migrations.InitSQL, stmt) {
			t.Fatalf("expected InitSQL to include %q", stmt)
		}
	}
}

func TestIsDateUnreleasedAndPastAvailabilityWindow(t *testing.T) {
	now := time.Date(2026, 12, 16, 15, 30, 0, 0, time.UTC)

	if !IsDateUnreleased("2026-12-17", now) {
		t.Fatal("expected tomorrow date to be unreleased")
	}
	if IsDateUnreleased("2026-12-16", now) {
		t.Fatal("expected today date not to be unreleased")
	}
	if IsDateUnreleased("2026-12-01", now) {
		t.Fatal("expected past date not to be unreleased")
	}
	if IsDateUnreleased("", now) {
		t.Fatal("expected empty date not to be unreleased")
	}

	// Exactly 30 days ago (1 month) should still remain within grace window.
	exactly30DaysAgo := now.AddDate(0, 0, -30).Format("2006-01-02")
	if IsPastAvailabilityWindow(exactly30DaysAgo, time.Time{}, now, UpcomingAvailabilityMaxAgeDays) {
		t.Fatalf("expected %s (30 days ago) to still be within 1-month window", exactly30DaysAgo)
	}

	// 31 days ago is strictly past 1 month and should be expired.
	thirtyOneDaysAgo := now.AddDate(0, 0, -31).Format("2006-01-02")
	if !IsPastAvailabilityWindow(thirtyOneDaysAgo, time.Time{}, now, UpcomingAvailabilityMaxAgeDays) {
		t.Fatalf("expected %s (31 days ago) to be past 1-month window", thirtyOneDaysAgo)
	}

	// Falls back to createdAt when releaseDate is empty.
	if !IsPastAvailabilityWindow("", now.AddDate(0, 0, -35), now, UpcomingAvailabilityMaxAgeDays) {
		t.Fatal("expected fallback createdAt 35 days ago to be past 1-month window")
	}
}

func TestLooksLikeUnavailableEmbedBodyAndProbe(t *testing.T) {
	if !LooksLikeUnavailableEmbedBody("<html><body>Media Not Found</body></html>") {
		t.Fatal("expected Media Not Found page to be flagged unavailable")
	}
	if LooksLikeUnavailableEmbedBody("<html><div id='player'></div></html>") {
		t.Fatal("expected normal player page not to be flagged unavailable")
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/ok":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("<html><script>initPlayer()</script></html>"))
		case "/coming-soon":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("<html><h1>Coming Soon</h1></html>"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	if !checkEmbedURLAvailable(context.Background(), srv.Client(), srv.URL+"/ok") {
		t.Fatal("expected /ok embed probe to succeed")
	}
	if checkEmbedURLAvailable(context.Background(), srv.Client(), srv.URL+"/coming-soon") {
		t.Fatal("expected /coming-soon embed probe to fail")
	}
	if checkEmbedURLAvailable(context.Background(), srv.Client(), srv.URL+"/missing") {
		t.Fatal("expected 404 embed probe to fail")
	}
}

func TestTMDBDetailsToMediaItemMarksComingSoonAndStripsSources(t *testing.T) {
	futureDate := time.Now().UTC().AddDate(0, 0, 20).Format("2006-01-02")
	upcoming := tmdbDetailsToMediaItem("tmdb_movie_999", &metadata.TMDBMediaDetails{
		TMDBID:      999,
		Format:      "movie",
		Title:       "Future Blockbuster",
		Overview:    "Arriving soon.",
		PosterURL:   "https://img.example/p.jpg",
		Year:        2027,
		ReleaseDate: futureDate,
	}, nil)

	if !upcoming.IsComingSoon || upcoming.AvailabilityStatus != "coming_soon" || upcoming.Badge != "COMING SOON" {
		t.Fatalf("expected coming soon flags & badge, got %+v", upcoming)
	}
	if len(upcoming.Sources) != 0 {
		t.Fatalf("expected 0 playable sources for unreleased title, got %d", len(upcoming.Sources))
	}

	released := tmdbDetailsToMediaItem("tmdb_movie_1000", &metadata.TMDBMediaDetails{
		TMDBID:      1000,
		Format:      "movie",
		Title:       "Released Hit",
		Overview:    "Out now.",
		PosterURL:   "https://img.example/r.jpg",
		Year:        2025,
		ReleaseDate: "2025-05-01",
	}, nil)
	if released.IsComingSoon || released.AvailabilityStatus != "available" || len(released.Sources) == 0 {
		t.Fatalf("expected released title to carry CineHD sources, got %+v", released)
	}
}

func TestTrendingPreviewV8CacheKeyLookup(t *testing.T) {
	s := &Server{}
	if got := s.findInCachedTraktPreview(context.Background(), "trakt_movie_1"); got != nil {
		t.Fatalf("expected nil with nil cache, got %+v", got)
	}
}
