package auth

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
)

type ctxKey string

const claimsCtxKey ctxKey = "streamos_claims"

func ClaimsFromContext(ctx context.Context) (*Claims, bool) {
	c, ok := ctx.Value(claimsCtxKey).(*Claims)
	return c, ok && c != nil
}

func WithClaims(ctx context.Context, c *Claims) context.Context {
	return context.WithValue(ctx, claimsCtxKey, c)
}

func WriteJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func OptionalAuth(jwtSecret string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			token := ""
			if c, err := r.Cookie(SessionCookieName); err == nil && c.Value != "" {
				token = c.Value
			} else if hdr := r.Header.Get("Authorization"); strings.HasPrefix(hdr, "Bearer ") {
				token = strings.TrimSpace(strings.TrimPrefix(hdr, "Bearer "))
			}

			if token != "" {
				if claims, err := ParseSessionToken(jwtSecret, token); err == nil {
					r = r.WithContext(WithClaims(r.Context(), claims))
				}
			}
			next.ServeHTTP(w, r)
		})
	}
}

func RequireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, ok := ClaimsFromContext(r.Context()); !ok {
			WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "authentication_required"})
			return
		}
		next.ServeHTTP(w, r)
	})
}

func RequireApproved(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		claims, ok := ClaimsFromContext(r.Context())
		if !ok {
			WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "authentication_required"})
			return
		}
		if claims.Status != "approved" {
			WriteJSON(w, http.StatusForbidden, map[string]any{
				"ok":     false,
				"error":  "account_pending_approval",
				"status": claims.Status,
			})
			return
		}
		next.ServeHTTP(w, r)
	})
}

func RequireAdmin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		claims, ok := ClaimsFromContext(r.Context())
		if !ok {
			WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "authentication_required"})
			return
		}
		if claims.Role != "admin" || claims.Status != "approved" {
			WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "admin_required"})
			return
		}
		next.ServeHTTP(w, r)
	})
}

// CSRFProtect enforces double-submit CSRF validation on mutating cookie-authenticated requests.
func CSRFProtect(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
			next.ServeHTTP(w, r)
			return
		}
		// Skip CSRF check for initial login / logout / signed quick-approve endpoints or Bearer-token calls
		if strings.HasPrefix(r.URL.Path, "/api/v1/auth/otp/") ||
			r.URL.Path == "/api/v1/auth/supabase" ||
			r.URL.Path == "/api/v1/admin/users/quick-approve" ||
			strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ") {
			next.ServeHTTP(w, r)
			return
		}

		sessionCookie, err := r.Cookie(SessionCookieName)
		if err != nil || sessionCookie.Value == "" {
			next.ServeHTTP(w, r)
			return
		}

		csrfCookie, err := r.Cookie(CSRFCookieName)
		csrfHeader := r.Header.Get("X-CSRF-Token")
		if err != nil || csrfCookie.Value == "" || csrfHeader == "" || csrfCookie.Value != csrfHeader {
			WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "invalid_csrf_token"})
			return
		}
		next.ServeHTTP(w, r)
	})
}

func CORS(allowedOrigins []string) func(http.Handler) http.Handler {
	allowed := make(map[string]bool, len(allowedOrigins))
	for _, o := range allowedOrigins {
		allowed[o] = true
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := r.Header.Get("Origin")
			if origin != "" && allowed[origin] {
				w.Header().Set("Access-Control-Allow-Origin", origin)
				w.Header().Set("Vary", "Origin")
				w.Header().Set("Access-Control-Allow-Credentials", "true")
				w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-CSRF-Token")
				w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS")
			}
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
