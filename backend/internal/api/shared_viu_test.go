package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"streamflix-api/migrations"
)

func TestInitMigrationIncludesSharedViuAndUsername(t *testing.T) {
	for _, stmt := range []string{
		"ADD COLUMN IF NOT EXISTS username TEXT NOT NULL DEFAULT ''",
		"idx_users_username_lower",
		"CREATE TABLE IF NOT EXISTS shared_viu_accounts",
		"idx_user_iptv_sources_viu_norm_user",
	} {
		if !strings.Contains(migrations.InitSQL, stmt) {
			t.Fatalf("expected InitSQL to contain %q", stmt)
		}
	}
}

func TestNormalizeStreamOSUsername(t *testing.T) {
	cases := []struct {
		in      string
		want    string
		wantErr bool
	}{
		{in: "", want: ""},
		{in: "   ", want: ""},
		{in: "@", want: ""},
		{in: "@Alex_01", want: "alex_01"},
		{in: "  user.name-2 ", want: "user.name-2"},
		{in: "ab", wantErr: true},
		{in: "bad user", wantErr: true},
		{in: "-leading", wantErr: true},
		{in: "trailing.", wantErr: true},
		{in: "invalid!char", wantErr: true},
	}

	for _, tc := range cases {
		got, err := NormalizeStreamOSUsername(tc.in)
		if tc.wantErr {
			if err == nil {
				t.Fatalf("NormalizeStreamOSUsername(%q) expected error, got %q", tc.in, got)
			}
			continue
		}
		if err != nil {
			t.Fatalf("NormalizeStreamOSUsername(%q) unexpected error: %v", tc.in, err)
		}
		if got != tc.want {
			t.Fatalf("NormalizeStreamOSUsername(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestNormalizeViuUsernameAndSortLinkedAccounts(t *testing.T) {
	if got := NormalizeViuUsername("  User@Example.COM "); got != "user@example.com" {
		t.Fatalf("expected normalized viu username, got %q", got)
	}

	accounts := []LinkedViuAccountDTO{
		{UserID: "u3", Email: "zoe@example.com", Username: "zoe", DisplayName: "Zoe"},
		{UserID: "u1", Email: "alpha@example.com", DisplayName: "Alpha"},
		{UserID: "u2", Email: "me@example.com", Username: "nelly", IsCurrent: true},
		{UserID: "u4", Email: "bravo@example.com"},
	}
	SortLinkedViuAccounts(accounts)

	if accounts[0].UserID != "u2" || !accounts[0].IsCurrent {
		t.Fatalf("expected current user first, got %+v", accounts[0])
	}
	if accounts[1].UserID != "u1" || accounts[2].UserID != "u4" || accounts[3].UserID != "u3" {
		t.Fatalf("unexpected deterministic order: %+v", accounts)
	}
}

func TestRefreshSharedViuTokenCoalescesConcurrentLogins(t *testing.T) {
	var authCalls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/4/authenticate" {
			n := authCalls.Add(1)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"error":0,"token":"fresh_tok_` + strings.Repeat("x", int(n)) + `"}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()

	origBase := viuAPIBase
	viuAPIBase = srv.URL
	defer func() { viuAPIBase = origBase }()

	s := &Server{
		viuMemCache: map[string]sharedViuState{
			"shared@example.com": {
				username: "Shared@Example.com",
				password: "secret",
				token:    "expired_tok",
			},
		},
	}

	const workers = 6
	var wg sync.WaitGroup
	results := make([]string, workers)
	errs := make([]error, workers)
	start := make(chan struct{})

	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-start
			results[idx], errs[idx] = s.refreshSharedViuToken(context.Background(), "Shared@Example.com", "expired_tok", "secret")
		}(i)
	}
	close(start)
	wg.Wait()

	if got := authCalls.Load(); got != 1 {
		t.Fatalf("expected exactly 1 upstream authenticate call across concurrent callers, got %d", got)
	}
	for i := 0; i < workers; i++ {
		if errs[i] != nil {
			t.Fatalf("worker %d unexpected error: %v", i, errs[i])
		}
		if results[i] != "fresh_tok_x" {
			t.Fatalf("worker %d got token %q, want %q", i, results[i], "fresh_tok_x")
		}
	}
}
