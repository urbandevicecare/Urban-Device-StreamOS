package auth

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"streamflix-api/internal/cache"
)

func TestJWTRoundTripAndOTP(t *testing.T) {
	secret := "test-secret-123"
	tok, err := IssueSessionToken(secret, "u-1", "admin@streamos.local", "admin", "approved")
	if err != nil {
		t.Fatalf("IssueSessionToken error: %v", err)
	}
	claims, err := ParseSessionToken(secret, tok)
	if err != nil {
		t.Fatalf("ParseSessionToken error: %v", err)
	}
	if claims.UserID != "u-1" || claims.Role != "admin" || claims.Status != "approved" {
		t.Fatalf("unexpected claims: %+v", claims)
	}
	if _, err := ParseSessionToken("wrong-secret", tok); err == nil {
		t.Fatal("expected error with wrong secret")
	}

	ctx := context.Background()
	store := cache.NewMemoryStore()
	code, err := GenerateAndStoreOTP(ctx, store, "user@example.com")
	if err != nil {
		t.Fatalf("GenerateAndStoreOTP error: %v", err)
	}
	if !VerifyOTP(ctx, store, "user@example.com", code) {
		t.Fatal("expected OTP to verify")
	}
	if VerifyOTP(ctx, store, "user@example.com", code) {
		t.Fatal("expected OTP to be single-use")
	}
}

func TestSessionCookiesAndMiddleware(t *testing.T) {
	secret := "cookie-secret"
	tok, _ := IssueSessionToken(secret, "u-2", "pending@example.com", "user", "pending")
	rec := httptest.NewRecorder()
	SetSessionCookies(rec, tok, false)

	cookies := rec.Result().Cookies()
	if len(cookies) != 2 {
		t.Fatalf("expected 2 cookies, got %d", len(cookies))
	}

	var sessCookie, csrfCookie *http.Cookie
	for _, c := range cookies {
		if c.Name == SessionCookieName {
			sessCookie = c
		} else if c.Name == CSRFCookieName {
			csrfCookie = c
		}
	}
	if sessCookie == nil || !sessCookie.HttpOnly {
		t.Fatal("expected HttpOnly session cookie")
	}
	if csrfCookie == nil || csrfCookie.HttpOnly {
		t.Fatal("expected JS-readable CSRF cookie")
	}

	handler := OptionalAuth(secret)(CSRFProtect(RequireApproved(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))))

	// Pending user should get 403 account_pending_approval when CSRF matches
	req := httptest.NewRequest(http.MethodPost, "/api/v1/history/progress", nil)
	req.AddCookie(sessCookie)
	req.AddCookie(csrfCookie)
	req.Header.Set("X-CSRF-Token", csrfCookie.Value)
	res := httptest.NewRecorder()
	handler.ServeHTTP(res, req)
	if res.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for pending user, got %d", res.Code)
	}
}
