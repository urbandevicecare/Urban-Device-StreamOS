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
