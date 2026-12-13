package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"streamflix-api/internal/auth"
)

func TestBalanceAnimeProviders7525RatioAndPreservesNonAnimePositions(t *testing.T) {
	items := []MediaItemDTO{
		{ID: "tmdb_1", Origin: "real", Provider: "tmdb"},
		{ID: "ld_1", Origin: "anime", Provider: "ld"},
		{ID: "ld_2", Origin: "anime", Provider: "ld"},
		{ID: "ld_3", Origin: "anime", Provider: "ld"},
		{ID: "tmdb_2", Origin: "real", Provider: "tmdb"},
		{ID: "ah_1", Origin: "anime", Provider: "ah"},
		{ID: "ah_2", Origin: "anime", Provider: "ah"},
		{ID: "ah_3", Origin: "anime", Provider: "ah"},
		{ID: "ah_4", Origin: "anime", Provider: "ah"},
		{ID: "ah_5", Origin: "anime", Provider: "ah"},
		{ID: "ah_6", Origin: "anime", Provider: "ah"},
		{ID: "ah_7", Origin: "anime", Provider: "ah"},
		{ID: "ah_8", Origin: "anime", Provider: "ah"},
		{ID: "ah_9", Origin: "anime", Provider: "ah"},
	}

	balanced := BalanceAnimeProviders(items)
	if len(balanced) != len(items) {
		t.Fatalf("expected length %d, got %d", len(items), len(balanced))
	}
	if balanced[0].ID != "tmdb_1" || balanced[4].ID != "tmdb_2" {
		t.Fatalf("expected non-anime positions preserved, got index0=%s index4=%s", balanced[0].ID, balanced[4].ID)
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
	if ahCount != 9 || ldCount != 3 {
		t.Fatalf("expected 9 ah and 3 ld items preserved, got ah=%d ld=%d", ahCount, ldCount)
	}

	wantOrder := []string{
		"ah_1", "ah_2", "ah_3", "ld_1",
		"ah_4", "ah_5", "ah_6", "ld_2",
		"ah_7", "ah_8", "ah_9", "ld_3",
	}
	if strings.Join(animeOrder, ",") != strings.Join(wantOrder, ",") {
		t.Fatalf("expected 75/25 order %v, got %v", wantOrder, animeOrder)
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

func TestSetCSRFCookieMatchesCSRFProtect(t *testing.T) {
	rec := httptest.NewRecorder()
	auth.SetCSRFCookie(rec, "csrf-test-token-123", false)
	cookies := rec.Result().Cookies()
	var csrfCookie *http.Cookie
	for _, c := range cookies {
		if c.Name == auth.CSRFCookieName {
			csrfCookie = c
		}
	}
	if csrfCookie == nil || csrfCookie.Value != "csrf-test-token-123" || csrfCookie.HttpOnly {
		t.Fatalf("expected non-HttpOnly streamos_csrf cookie, got %+v", csrfCookie)
	}

	called := false
	protected := auth.CSRFProtect(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = true
		w.WriteHeader(http.StatusOK)
	}))

	req := httptest.NewRequest(http.MethodPost, "/api/v1/lists/toggle", strings.NewReader(`{}`))
	req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: "session-jwt"})
	req.AddCookie(csrfCookie)
	req.Header.Set("X-CSRF-Token", csrfCookie.Value)
	out := httptest.NewRecorder()
	protected.ServeHTTP(out, req)
	if out.Code != http.StatusOK || !called {
		t.Fatalf("expected CSRFProtect to pass with matching cookie+header, got %d (called=%v)", out.Code, called)
	}
}

func TestHandleListsToggleAllowsPendingAndBlocksRejected(t *testing.T) {
	srv := &Server{}

	reqRejected := httptest.NewRequest(http.MethodPost, "/api/v1/lists/toggle", strings.NewReader(`{"mediaItemId":"ah_1","listType":"mylist"}`))
	reqRejected = reqRejected.WithContext(auth.WithClaims(reqRejected.Context(), &auth.Claims{
		UserID: "00000000-0000-0000-0000-000000000001",
		Status: "rejected",
	}))
	recRejected := httptest.NewRecorder()
	srv.HandleListsToggle(recRejected, reqRejected)
	if recRejected.Code != http.StatusForbidden {
		t.Fatalf("expected 403 account_rejected for rejected user, got %d", recRejected.Code)
	}

	// Pending user reaches validation instead of 403 account_pending_approval
	reqPending := httptest.NewRequest(http.MethodPost, "/api/v1/lists/toggle", strings.NewReader(`{"mediaItemId":"","listType":"mylist"}`))
	reqPending = reqPending.WithContext(auth.WithClaims(reqPending.Context(), &auth.Claims{
		UserID: "00000000-0000-0000-0000-000000000001",
		Status: "pending",
	}))
	recPending := httptest.NewRecorder()
	srv.HandleListsToggle(recPending, reqPending)
	if recPending.Code != http.StatusBadRequest {
		t.Fatalf("expected pending user to reach validation (400), got %d", recPending.Code)
	}
}
