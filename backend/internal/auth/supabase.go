package auth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"streamflix-api/internal/config"
)

type ExternalIdentity struct {
	Sub         string
	Email       string
	DisplayName string
	AvatarURL   string
	Provider    string
}

type supabaseUserResp struct {
	ID           string `json:"id"`
	Email        string `json:"email"`
	AppMetadata  struct {
		Provider string `json:"provider"`
	} `json:"app_metadata"`
	UserMetadata struct {
		FullName  string `json:"full_name"`
		Name      string `json:"name"`
		AvatarURL string `json:"avatar_url"`
	} `json:"user_metadata"`
}

// VerifySupabaseToken validates a Supabase access_token either via Supabase Auth API or local HS256 JWT secret.
func VerifySupabaseToken(ctx context.Context, cfg config.Config, accessToken string) (*ExternalIdentity, error) {
	tok := strings.TrimSpace(accessToken)
	if tok == "" {
		return nil, errors.New("missing supabase access token")
	}

	if cfg.SupabaseURL != "" {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, cfg.SupabaseURL+"/auth/v1/user", nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Bearer "+tok)
		if cfg.SupabaseAnonKey != "" {
			req.Header.Set("apikey", cfg.SupabaseAnonKey)
		}
		client := &http.Client{Timeout: 8 * time.Second}
		resp, err := client.Do(req)
		if err != nil {
			return nil, fmt.Errorf("supabase auth request failed: %w", err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("supabase rejected token with status %d", resp.StatusCode)
		}
		var u supabaseUserResp
		if err := json.NewDecoder(resp.Body).Decode(&u); err != nil {
			return nil, err
		}
		if strings.TrimSpace(u.Email) == "" {
			return nil, errors.New("supabase user has no verified email")
		}
		name := u.UserMetadata.FullName
		if name == "" {
			name = u.UserMetadata.Name
		}
		if name == "" {
			name = strings.Split(u.Email, "@")[0]
		}
		provider := u.AppMetadata.Provider
		if provider == "" {
			provider = "supabase"
		}
		return &ExternalIdentity{
			Sub:         u.ID,
			Email:       strings.ToLower(strings.TrimSpace(u.Email)),
			DisplayName: name,
			AvatarURL:   u.UserMetadata.AvatarURL,
			Provider:    "supabase:" + provider,
		}, nil
	}

	if cfg.SupabaseJWTSecret != "" {
		parsed, err := jwt.Parse(tok, func(t *jwt.Token) (any, error) {
			if _, ok := t.Method.(*jwt.SigningMethodHMAC); !ok {
				return nil, errors.New("unexpected supabase jwt signing method")
			}
			return []byte(cfg.SupabaseJWTSecret), nil
		})
		if err != nil || !parsed.Valid {
			return nil, errors.New("invalid supabase jwt")
		}
		mc, ok := parsed.Claims.(jwt.MapClaims)
		if !ok {
			return nil, errors.New("invalid supabase claims")
		}
		email, _ := mc["email"].(string)
		sub, _ := mc["sub"].(string)
		if strings.TrimSpace(email) == "" {
			return nil, errors.New("supabase jwt missing email")
		}
		return &ExternalIdentity{
			Sub:         sub,
			Email:       strings.ToLower(strings.TrimSpace(email)),
			DisplayName: strings.Split(email, "@")[0],
			Provider:    "supabase",
		}, nil
	}

	return nil, errors.New("supabase is not configured on this server")
}
