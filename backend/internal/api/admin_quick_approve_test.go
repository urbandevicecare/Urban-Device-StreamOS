package api

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"streamflix-api/internal/config"
)

func TestAdminApprovalTokenRoundTripAndSecurity(t *testing.T) {
	secret := "test-jwt-signing-secret"
	now := time.Date(2026, 12, 16, 10, 0, 0, 0, time.UTC)

	approveTok := GenerateAdminApprovalToken(secret, "user-123", "approve", now.Add(24*time.Hour))
	if approveTok == "" {
		t.Fatal("expected non-empty approve token")
	}
	uid, act, err := VerifyAdminApprovalToken(secret, approveTok, now)
	if err != nil || uid != "user-123" || act != "approve" {
		t.Fatalf("expected (user-123, approve, nil), got (%q, %q, %v)", uid, act, err)
	}

	rejectTok := GenerateAdminApprovalToken(secret, "user-123", "reject", now.Add(24*time.Hour))
	uid, act, err = VerifyAdminApprovalToken(secret, rejectTok, now)
	if err != nil || uid != "user-123" || act != "reject" {
		t.Fatalf("expected (user-123, reject, nil), got (%q, %q, %v)", uid, act, err)
	}

	if _, _, err := VerifyAdminApprovalToken("wrong-secret", approveTok, now); err == nil {
		t.Fatal("expected wrong secret to fail verification")
	}

	tampered := approveTok[:len(approveTok)-4] + "0000"
	if _, _, err := VerifyAdminApprovalToken(secret, tampered, now); err == nil {
		t.Fatal("expected tampered signature to fail verification")
	}

	expiredTok := GenerateAdminApprovalToken(secret, "user-123", "approve", now.Add(-1*time.Minute))
	if _, _, err := VerifyAdminApprovalToken(secret, expiredTok, now); err == nil {
		t.Fatal("expected expired token to fail verification")
	}
}

func TestBuildPendingAccountApprovalEmailIncludesQuickApproveLinks(t *testing.T) {
	approveURL := BuildAdminQuickApproveURL("https://streamos.urbandevicecare.co.uk", "tok-approve")
	rejectURL := BuildAdminQuickApproveURL("https://streamos.urbandevicecare.co.uk", "tok-reject")

	subj, textBody, htmlBody := buildPendingAccountApprovalEmail(
		"newuser@example.com",
		"<Alex>",
		"google",
		approveURL,
		rejectURL,
	)

	if !strings.Contains(subj, "newuser@example.com") {
		t.Fatalf("unexpected subject: %q", subj)
	}
	for _, want := range []string{approveURL, rejectURL, "newuser@example.com", "google"} {
		if !strings.Contains(textBody, want) {
			t.Fatalf("textBody missing %q:\n%s", want, textBody)
		}
	}
	for _, want := range []string{
		"Approve Account",
		approveURL,
		rejectURL,
		"&lt;Alex&gt;",
	} {
		if !strings.Contains(htmlBody, want) {
			t.Fatalf("htmlBody missing %q:\n%s", want, htmlBody)
		}
	}
}

func TestAdminQuickApproveRejectsInvalidToken(t *testing.T) {
	srv := &Server{
		Cfg: config.Config{JWTSecret: "secret-abc"},
	}

	getReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/users/quick-approve?token=bad.token", nil)
	getRec := httptest.NewRecorder()
	srv.HandleAdminQuickApprove(getRec, getReq)
	if getRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on GET invalid token, got %d", getRec.Code)
	}
	if !strings.Contains(getRec.Body.String(), "Invalid or Expired Link") {
		t.Fatalf("expected HTML error message on GET, got:\n%s", getRec.Body.String())
	}

	form := url.Values{}
	form.Set("token", "bad.token")
	postReq := httptest.NewRequest(http.MethodPost, "/api/v1/admin/users/quick-approve", strings.NewReader(form.Encode()))
	postReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	postRec := httptest.NewRecorder()
	srv.HandleAdminQuickApprove(postRec, postReq)
	if postRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on POST invalid token, got %d", postRec.Code)
	}
}
