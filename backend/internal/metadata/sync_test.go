package metadata

import (
	"context"
	"testing"

	"streamflix-api/internal/cache"
)

func TestComputeTrendingBoostScore(t *testing.T) {
	if got := ComputeTrendingBoostScore(99); got != 109 {
		t.Fatalf("expected 109, got %v", got)
	}
	if got := ComputeTrendingBoostScore(0); got != 0 {
		t.Fatalf("expected 0 for non-positive score, got %v", got)
	}
}

func TestComputeConsensusTrendingScoreAndRankConsensus(t *testing.T) {
	// Single provider keeps base score + 10
	if got := ComputeConsensusTrendingScore(95, 1, 0); got != 105 {
		t.Fatalf("expected 105, got %v", got)
	}
	// Multi-provider consensus (+8 per corroborating provider up to +24) + engagement bonus (+1.5/play up to +18)
	if got := ComputeConsensusTrendingScore(95, 3, 4); got != 127 {
		t.Fatalf("expected 127 (105 + 16 + 6), got %v", got)
	}
	// Engagement cap and provider cap check
	if got := ComputeConsensusTrendingScore(90, 6, 50); got != 142 {
		t.Fatalf("expected 142 (100 + 24 + 18), got %v", got)
	}

	ranked := RankConsensusCandidates([]TrendingCandidate{
		{Title: "Single Source Hit", Category: "series", Score: 98, Provider: "trakt"},
		{Title: "Consensus Hit", Category: "series", Score: 93, Provider: "tmdb", OriginCountry: "US"},
		{Title: "Consensus Hit", Category: "series", Score: 91, Provider: "trakt", IsRegionalAfrican: true, OriginCountry: "KE"},
		{Title: "Consensus Hit", Category: "series", Score: 92, Provider: "tvmaze", PosterURL: "https://img/hit.jpg"},
	})
	if len(ranked) != 2 {
		t.Fatalf("expected 2 merged candidates, got %d", len(ranked))
	}
	if ranked[0].Title != "Consensus Hit" {
		t.Fatalf("expected multi-provider consensus title first, got %q", ranked[0].Title)
	}
	if !ranked[0].IsRegionalAfrican || ranked[0].OriginCountry != "KE" || ranked[0].PosterURL != "https://img/hit.jpg" {
		t.Fatalf("expected regional flag, KE tag, and poster merged: %+v", ranked[0])
	}
}

func TestShouldDecayTrendingScoresCooldownAndGuard(t *testing.T) {
	ctx := context.Background()
	store := cache.NewStore(ctx, "")

	// Never decay when zero trending matches succeeded (protects catalog if APIs are unreachable)
	if ShouldDecayTrendingScores(ctx, store, 0) {
		t.Fatal("expected no decay when matchedCount == 0")
	}

	// First valid sync decays and sets the 6h cooldown
	if !ShouldDecayTrendingScores(ctx, store, 12) {
		t.Fatal("expected initial decay to trigger when matchedCount > 0")
	}

	// Subsequent hourly sync inside cooldown skips decay
	if ShouldDecayTrendingScores(ctx, store, 12) {
		t.Fatal("expected cooldown to skip consecutive decay")
	}
}
