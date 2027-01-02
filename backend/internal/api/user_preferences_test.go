package api

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"testing"

	"streamflix-api/internal/auth"
)

func TestNormalizeUserPreferences(t *testing.T) {
	// Empty / invalid pages fall back to all 5 default pages.
	def := normalizeUserPreferences(UserPreferencesDTO{
		EnabledPages: []string{"unknown", "  ", "admin"},
	})
	if len(def.EnabledPages) != 5 {
		t.Fatalf("expected 5 default pages, got %v", def.EnabledPages)
	}

	// Deduplicates, filters allowlist, trims, and caps slice lengths.
	genres := make([]string, 0, 30)
	for i := 0; i < 30; i++ {
		genres = append(genres, "Genre-"+string(rune('A'+i)))
	}
	got := normalizeUserPreferences(UserPreferencesDTO{
		OnboardingCompleted: true,
		EnabledPages:        []string{" Movies ", "movies", "ANIME", "bogus", "sports"},
		PreferredGenres:     genres,
		FavoriteTeams:       []string{"Arsenal", " arsenal ", "Chelsea", ""},
		PinnedChannelIDs:    []string{"ch1", "ch1", "ch2"},
	})
	if !got.OnboardingCompleted {
		t.Fatalf("expected onboardingCompleted=true")
	}
	if len(got.EnabledPages) != 3 || got.EnabledPages[0] != "movies" || got.EnabledPages[1] != "anime" || got.EnabledPages[2] != "sports" {
		t.Fatalf("unexpected enabledPages: %v", got.EnabledPages)
	}
	if len(got.PreferredGenres) != 24 {
		t.Fatalf("expected genres capped at 24, got %d", len(got.PreferredGenres))
	}
	if len(got.FavoriteTeams) != 2 {
		t.Fatalf("expected 2 deduplicated teams, got %v", got.FavoriteTeams)
	}
	if len(got.PinnedChannelIDs) != 2 {
		t.Fatalf("expected 2 deduplicated channels, got %v", got.PinnedChannelIDs)
	}
	if got.Region != "auto" {
		t.Fatalf("expected empty region to default to auto, got %q", got.Region)
	}
	if got.IncludeLocalContent == nil || !*got.IncludeLocalContent {
		t.Fatalf("expected omitted includeLocalContent to default to true")
	}

	reg := normalizeUserPreferences(UserPreferencesDTO{
		Region:              " UK ",
		IncludeLocalContent: boolPtr(false),
	})
	if reg.Region != "uk" {
		t.Fatalf("expected normalized region uk, got %q", reg.Region)
	}
	if reg.IncludeLocalContent == nil || *reg.IncludeLocalContent {
		t.Fatalf("expected explicit includeLocalContent=false to be preserved")
	}
	badReg := normalizeUserPreferences(UserPreferencesDTO{Region: "mars"})
	if badReg.Region != "auto" {
		t.Fatalf("expected invalid region to fall back to auto, got %q", badReg.Region)
	}
}

func TestHandleSaveUserPreferencesInvalidJSON(t *testing.T) {
	s := &Server{}
	req := httptest.NewRequest(http.MethodPut, "/api/v1/user/preferences", bytes.NewBufferString("{bad-json"))
	ctx := auth.WithClaims(req.Context(), &auth.Claims{UserID: "00000000-0000-0000-0000-000000000001", Status: "approved"})
	req = req.WithContext(ctx)
	rr := httptest.NewRecorder()
	s.HandleSaveUserPreferences(rr, req)
	if rr.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid JSON, got %d: %s", rr.Code, rr.Body.String())
	}
}
