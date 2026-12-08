package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"streamflix-api/internal/auth"
)

func TestBalanceAnimeProviders6040RatioAndPreservesNonAnimePositions(t *testing.T) {
	items := []MediaItemDTO{
		{ID: "tmdb_1", Origin: "real", Provider: "tmdb"},
		{ID: "ld_1", Origin: "anime", Provider: "ld"},
		{ID: "ld_2", Origin: "anime", Provider: "ld"},
		{ID: "ld_3", Origin: "anime", Provider: "ld"},
		{ID: "ld_4", Origin: "anime", Provider: "ld"},
		{ID: "tmdb_2", Origin: "real", Provider: "tmdb"},
		{ID: "ah_1", Origin: "anime", Provider: "ah"},
		{ID: "ah_2", Origin: "anime", Provider: "ah"},
		{ID: "ah_3", Origin: "anime", Provider: "ah"},
		{ID: "ah_4", Origin: "anime", Provider: "ah"},
		{ID: "ah_5", Origin: "anime", Provider: "ah"},
		{ID: "ah_6", Origin: "anime", Provider: "ah"},
	}

	balanced := BalanceAnimeProviders(items)
	if len(balanced) != len(items) {
		t.Fatalf("expected length %d, got %d", len(items), len(balanced))
	}
	if balanced[0].ID != "tmdb_1" || balanced[5].ID != "tmdb_2" {
		t.Fatalf("expected non-anime positions preserved, got index0=%s index5=%s", balanced[0].ID, balanced[5].ID)
	}

	var animeOrder []string
	ahCount, ldCount := 0, 0
	for _, it := range balanced {
		if it.Provider == "ah" {
			animeOrder = append(animeOrder, it.ID)
			ahCount++
		} else if it.Provider == "ld" {
			animeOrder = append(animeOrder, it.ID)
			ldCount++
		}
	}
	if ahCount != 6 || ldCount != 4 {
		t.Fatalf("expected 6 ah and 4 ld items preserved, got ah=%d ld=%d", ahCount, ldCount)
	}

	wantOrder := []string{
		"ah_1", "ah_2", "ld_1", "ah_3", "ld_2",
		"ah_4", "ah_5", "ld_3", "ah_6", "ld_4",
	}
	if strings.Join(animeOrder, ",") != strings.Join(wantOrder, ",") {
		t.Fatalf("expected 60/40 order %v, got %v", wantOrder, animeOrder)
	}
}

func TestHandleListsToggleValidation(t *testing.T) {
	srv := &Server{}

	reqEmpty := httptest.NewRequest(http.MethodPost, "/api/v1/lists/toggle", strings.NewReader(`{"mediaItemId":"","listType":"mylist"}`))
	reqEmpty = reqEmpty.WithContext(auth.WithClaims(reqEmpty.Context(), &auth.Claims{UserID: "00000000-0000-0000-0000-000000000001"}))
	recEmpty := httptest.NewRecorder()
	srv.HandleListsToggle(recEmpty, reqEmpty)
	if recEmpty.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for empty mediaItemId, got %d", recEmpty.Code)
	}

	reqBadType := httptest.NewRequest(http.MethodPost, "/api/v1/lists/toggle", strings.NewReader(`{"mediaItemId":"ah_1","listType":"bogus"}`))
	reqBadType = reqBadType.WithContext(auth.WithClaims(reqBadType.Context(), &auth.Claims{UserID: "00000000-0000-0000-0000-000000000001"}))
	recBadType := httptest.NewRecorder()
	srv.HandleListsToggle(recBadType, reqBadType)
	if recBadType.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid listType, got %d", recBadType.Code)
	}
}
