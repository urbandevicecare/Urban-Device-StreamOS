package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"streamflix-api/internal/auth"
	"streamflix-api/internal/config"
	"streamflix-api/internal/db"
	"streamflix-api/internal/metadata"
)

// LoadRuntimeSettings loads optional runtime overrides (such as Trakt API keys & curated list)
// from app_settings in Postgres, falling back to environment configuration.
func (s *Server) LoadRuntimeSettings(ctx context.Context) {
	id := strings.TrimSpace(s.Cfg.TraktClientID)
	sec := strings.TrimSpace(s.Cfg.TraktClientSecret)
	source := "none"
	if id != "" {
		source = "env"
	}
	curated := ""

	if s.Pool != nil {
		rows, err := s.Pool.Query(ctx, `
			SELECT key, value FROM app_settings
			WHERE key IN ('trakt_client_id', 'trakt_client_secret', 'trakt_curated_list')
		`)
		if err == nil {
			defer rows.Close()
			var dbID, dbSec string
			for rows.Next() {
				var k, v string
				if rows.Scan(&k, &v) == nil {
					switch k {
					case "trakt_client_id":
						dbID = strings.TrimSpace(v)
					case "trakt_client_secret":
						dbSec = strings.TrimSpace(v)
					case "trakt_curated_list":
						curated = strings.TrimSpace(v)
					}
				}
			}
			if dbID != "" {
				id = dbID
				source = "db"
			}
			if dbSec != "" {
				sec = dbSec
			}
		}
	}

	s.traktMu.Lock()
	s.traktClientID = id
	s.traktClientSecret = sec
	s.traktSource = source
	s.traktCuratedList = curated
	s.traktMu.Unlock()
}

// GetTraktCuratedList returns the configured pinned public Trakt list specifier.
func (s *Server) GetTraktCuratedList() string {
	s.traktMu.RLock()
	curated := s.traktCuratedList
	s.traktMu.RUnlock()
	return curated
}

// GetTraktCreds returns the currently active Trakt Client ID, Secret, and origin ("db"|"env"|"none").
func (s *Server) GetTraktCreds() (string, string, string) {
	s.traktMu.RLock()
	id, sec, src := s.traktClientID, s.traktClientSecret, s.traktSource
	s.traktMu.RUnlock()
	if id == "" && src == "" && s.Cfg.TraktClientID != "" {
		return s.Cfg.TraktClientID, s.Cfg.TraktClientSecret, "env"
	}
	if src == "" {
		src = "none"
	}
	return id, sec, src
}

// EffectiveConfig returns a Config copy populated with the latest runtime Trakt credentials.
func (s *Server) EffectiveConfig() config.Config {
	cfg := s.Cfg
	id, sec, _ := s.GetTraktCreds()
	cfg.TraktClientID = id
	cfg.TraktClientSecret = sec
	return cfg
}

func maskCredential(v string) string {
	v = strings.TrimSpace(v)
	if v == "" {
		return ""
	}
	if len(v) <= 8 {
		return strings.Repeat("•", len(v))
	}
	return v[:4] + "••••" + v[len(v)-4:]
}

func (s *Server) traktStatusPayload() map[string]any {
	id, sec, src := s.GetTraktCreds()
	return map[string]any{
		"ok":              true,
		"configured":      id != "",
		"oauthEnabled":    id != "",
		"clientIdMasked":  maskCredential(id),
		"clientSecretSet": sec != "",
		"source":          src,
		"curatedList":     s.GetTraktCuratedList(),
	}
}

func (s *Server) HandleAdminGetTraktSettings(w http.ResponseWriter, _ *http.Request) {
	auth.WriteJSON(w, http.StatusOK, s.traktStatusPayload())
}

func (s *Server) HandleAdminSaveTraktSettings(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ClientID       string  `json:"clientId"`
		ClientSecret   string  `json:"clientSecret"`
		CuratedList    *string `json:"curatedList"`
		Clear          bool    `json:"clear"`
		TestConnection bool    `json:"testConnection"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_json"})
		return
	}

	if body.Clear {
		_, err := s.Pool.Exec(r.Context(), `
			DELETE FROM app_settings WHERE key IN ('trakt_client_id', 'trakt_client_secret', 'trakt_curated_list')
		`)
		if err != nil {
			auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		s.LoadRuntimeSettings(r.Context())
		if s.Cache != nil {
			s.Cache.DeletePrefix(r.Context(), "trakt:")
			s.Cache.DeletePrefix(r.Context(), "catalog:")
		}
		auth.WriteJSON(w, http.StatusOK, s.traktStatusPayload())
		return
	}

	existingID, existingSec, _ := s.GetTraktCreds()
	newID := strings.TrimSpace(body.ClientID)
	if newID == "" {
		newID = existingID
	}
	newSec := strings.TrimSpace(body.ClientSecret)
	if newSec == "" {
		newSec = existingSec
	}
	if newID == "" && body.CuratedList == nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Trakt Client ID is required (or click Clear to disable)"})
		return
	}

	if body.TestConnection && newID != "" {
		if err := metadata.TestTraktClientID(r.Context(), newID); err != nil {
			auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Trakt connection test failed: " + err.Error()})
			return
		}
	}

	if strings.TrimSpace(body.ClientID) != "" {
		if _, err := s.Pool.Exec(r.Context(), `
			INSERT INTO app_settings (key, value, updated_at)
			VALUES ('trakt_client_id', $1, NOW())
			ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
		`, newID); err != nil {
			auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
			return
		}
	}
	if strings.TrimSpace(body.ClientSecret) != "" {
		if _, err := s.Pool.Exec(r.Context(), `
			INSERT INTO app_settings (key, value, updated_at)
			VALUES ('trakt_client_secret', $1, NOW())
			ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
		`, newSec); err != nil {
			auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
			return
		}
	}
	if body.CuratedList != nil {
		cl := strings.TrimSpace(*body.CuratedList)
		if cl == "" {
			_, _ = s.Pool.Exec(r.Context(), `DELETE FROM app_settings WHERE key = 'trakt_curated_list'`)
		} else {
			_, _ = s.Pool.Exec(r.Context(), `
				INSERT INTO app_settings (key, value, updated_at)
				VALUES ('trakt_curated_list', $1, NOW())
				ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
			`, cl)
		}
	}

	s.LoadRuntimeSettings(r.Context())
	if s.Cache != nil {
		s.Cache.DeletePrefix(r.Context(), "trakt:")
		s.Cache.DeletePrefix(r.Context(), "catalog:")
	}
	auth.WriteJSON(w, http.StatusOK, s.traktStatusPayload())
}

// getUserTraktToken retrieves a valid Trakt OAuth token for the user, refreshing automatically if within 24h of expiry.
func (s *Server) getUserTraktToken(ctx context.Context, userID string) (string, string, bool) {
	clientID, clientSecret, _ := s.GetTraktCreds()
	if clientID == "" || strings.TrimSpace(userID) == "" {
		return "", "", false
	}
	var accessTok, refreshTok, username string
	var expiresAt *time.Time
	err := s.Pool.QueryRow(ctx, `
		SELECT COALESCE(trakt_access_token, ''), COALESCE(trakt_refresh_token, ''),
		       trakt_token_expires_at, COALESCE(trakt_username, '')
		FROM users WHERE id::text = $1
	`, userID).Scan(&accessTok, &refreshTok, &expiresAt, &username)
	if err != nil || strings.TrimSpace(accessTok) == "" {
		return "", username, false
	}
	if expiresAt != nil && time.Until(*expiresAt) < 24*time.Hour && refreshTok != "" {
		if refreshed, err := metadata.RefreshTraktToken(ctx, clientID, clientSecret, refreshTok); err == nil && refreshed.AccessToken != "" {
			accessTok = refreshed.AccessToken
			newExp := time.Now().UTC().Add(time.Duration(max(3600, refreshed.ExpiresIn)) * time.Second)
			_, _ = s.Pool.Exec(ctx, `
				UPDATE users SET trakt_access_token = $2, trakt_refresh_token = $3,
				                 trakt_token_expires_at = $4, updated_at = NOW()
				WHERE id::text = $1
			`, userID, refreshed.AccessToken, refreshed.RefreshToken, newExp)
		}
	}
	return accessTok, username, true
}

func (s *Server) ensureMediaTraktID(ctx context.Context, clientID, mediaID string) (int, string, string) {
	if s.Pool == nil || strings.TrimSpace(mediaID) == "" {
		return 0, "series", ""
	}
	var traktID, year int
	var format, title string
	if err := s.Pool.QueryRow(ctx, `
		SELECT COALESCE(trakt_id, 0), format, title, year
		FROM media_items WHERE id = $1
	`, mediaID).Scan(&traktID, &format, &title, &year); err != nil {
		return 0, "series", ""
	}
	if traktID == 0 && clientID != "" && title != "" {
		if ids, err := metadata.ResolveTraktMediaByTitle(ctx, clientID, format, title, year); err == nil && ids != nil && ids.Trakt > 0 {
			traktID = ids.Trakt
			var newPoster, newBackdrop, newDesc string
			if s.Cfg.TMDBAPIKey != "" && ids.TMDB > 0 {
				if p, b, o, tErr := metadata.FetchTMDBArtworkByID(ctx, s.Cfg.TMDBAPIKey, format, ids.TMDB); tErr == nil {
					newPoster, newBackdrop, newDesc = p, b, o
				}
			}
			_, _ = s.Pool.Exec(ctx, `
				UPDATE media_items SET
					trakt_id = CASE WHEN $2 > 0 THEN $2 ELSE trakt_id END,
					tmdb_id = CASE WHEN $3 > 0 THEN $3 ELSE tmdb_id END,
					tvdb_id = CASE WHEN $4 > 0 THEN $4 ELSE tvdb_id END,
					imdb_id = CASE WHEN $5 <> '' THEN $5 ELSE imdb_id END,
					poster_url = CASE WHEN poster_url = '' AND $6 <> '' THEN $6 ELSE poster_url END,
					backdrop_url = CASE WHEN backdrop_url = '' AND $7 <> '' THEN $7 ELSE backdrop_url END,
					description = CASE WHEN description = '' AND $8 <> '' THEN $8 ELSE description END,
					updated_at = NOW()
				WHERE id = $1
			`, mediaID, ids.Trakt, ids.TMDB, ids.TVDB, ids.IMDB, newPoster, newBackdrop, newDesc)
		}
	}
	return traktID, format, title
}

func (s *Server) asyncScrobbleUser(userID, mediaID, action string, season, episode int, progressPct float64) {
	if userID == "" || mediaID == "" {
		return
	}
	clientID, _, _ := s.GetTraktCreds()
	if clientID == "" {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
		defer cancel()
		accessTok, _, ok := s.getUserTraktToken(ctx, userID)
		if !ok {
			return
		}
		traktID, format, title := s.ensureMediaTraktID(ctx, clientID, mediaID)
		if title == "" && traktID == 0 {
			return
		}
		_ = metadata.ScrobbleTrakt(ctx, clientID, accessTok, action, format, traktID, title, season, episode, progressPct)
	}()
}

func (s *Server) asyncPushUserListChange(userID, mediaID, listType string, add bool) {
	if userID == "" || mediaID == "" {
		return
	}
	clientID, _, _ := s.GetTraktCreds()
	if clientID == "" {
		return
	}
	listKind := "watchlist"
	if listType == "favorite" {
		listKind = "favorites"
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
		defer cancel()
		accessTok, _, ok := s.getUserTraktToken(ctx, userID)
		if !ok {
			return
		}
		traktID, format, title := s.ensureMediaTraktID(ctx, clientID, mediaID)
		if title == "" && traktID == 0 {
			return
		}
		_ = metadata.PushTraktListChange(ctx, clientID, accessTok, listKind, add, format, traktID, title)
		if s.Cache != nil {
			s.Cache.DeletePrefix(ctx, "trakt:user:"+userID)
		}
	}()
}

type traktSyncSummary struct {
	ImportedWatchlist int
	ImportedFavorites int
	ImportedProgress  int
	TraktUsername     string
}

func (s *Server) loadPlayableMediaLookup(ctx context.Context) (byTrakt map[int]string, byNorm map[string]string) {
	byTrakt = make(map[int]string)
	byNorm = make(map[string]string)
	rows, err := s.Pool.Query(ctx, `
		SELECT id, normalized_title, COALESCE(trakt_id, 0)
		FROM media_items
		WHERE is_active = TRUE AND admin_disabled = FALSE
		  AND (detail_url <> '' OR EXISTS (SELECT 1 FROM media_sources ms WHERE ms.media_item_id = media_items.id AND ms.is_active = TRUE))
	`)
	if err != nil {
		return
	}
	defer rows.Close()
	for rows.Next() {
		var id, norm string
		var tid int
		if rows.Scan(&id, &norm, &tid) == nil {
			if tid > 0 {
				byTrakt[tid] = id
			}
			if norm != "" && byNorm[norm] == "" {
				byNorm[norm] = id
			}
		}
	}
	return
}

func (s *Server) syncUserTraktData(ctx context.Context, userID string) (*traktSyncSummary, error) {
	clientID, _, _ := s.GetTraktCreds()
	if clientID == "" {
		return nil, nil
	}
	accessTok, username, ok := s.getUserTraktToken(ctx, userID)
	if !ok {
		return nil, nil
	}
	byTrakt, byNorm := s.loadPlayableMediaLookup(ctx)
	res := &traktSyncSummary{TraktUsername: username}

	matchMedia := func(tid int, norm string) string {
		if tid > 0 && byTrakt[tid] != "" {
			return byTrakt[tid]
		}
		return byNorm[norm]
	}

	if wl, err := metadata.FetchTraktAuthList(ctx, clientID, accessTok, "watchlist"); err == nil {
		for _, item := range wl {
			mid := matchMedia(item.TraktID, item.NormTitle)
			if mid == "" {
				continue
			}
			if tag, err := s.Pool.Exec(ctx, `
				INSERT INTO user_lists (user_id, media_item_id, list_type)
				VALUES ($1::uuid, $2, 'mylist') ON CONFLICT DO NOTHING
			`, userID, mid); err == nil && tag.RowsAffected() > 0 {
				res.ImportedWatchlist++
			}
		}
	}

	if favs, err := metadata.FetchTraktAuthList(ctx, clientID, accessTok, "favorites"); err == nil {
		for _, item := range favs {
			mid := matchMedia(item.TraktID, item.NormTitle)
			if mid == "" {
				continue
			}
			if tag, err := s.Pool.Exec(ctx, `
				INSERT INTO user_lists (user_id, media_item_id, list_type)
				VALUES ($1::uuid, $2, 'favorite') ON CONFLICT DO NOTHING
			`, userID, mid); err == nil && tag.RowsAffected() > 0 {
				res.ImportedFavorites++
			}
		}
	}

	if pb, err := metadata.FetchTraktPlaybackProgress(ctx, clientID, accessTok); err == nil {
		for _, item := range pb {
			mid := matchMedia(item.TraktID, item.NormTitle)
			if mid == "" {
				continue
			}
			pct := int(item.ProgressPct)
			if pct < 1 {
				pct = 1
			}
			if pct > 100 {
				pct = 100
			}
			season := max(1, item.Season)
			ep := max(1, item.Episode)
			pausedAt := time.Now().UTC()
			if item.PausedAt != "" {
				if parsed, pErr := time.Parse(time.RFC3339, item.PausedAt); pErr == nil {
					pausedAt = parsed.UTC()
				}
			}
			if tag, err := s.Pool.Exec(ctx, `
				INSERT INTO watch_history (user_id, media_item_id, channel_id, season, episode, progress_pct, completed, watch_count, last_watched_at)
				VALUES ($1::uuid, $2, '', $3, $4, $5, $6, 1, $7)
				ON CONFLICT (user_id, media_item_id, season, episode) DO UPDATE SET
					progress_pct = CASE WHEN EXCLUDED.last_watched_at > watch_history.last_watched_at THEN EXCLUDED.progress_pct ELSE watch_history.progress_pct END,
					completed = CASE WHEN EXCLUDED.last_watched_at > watch_history.last_watched_at THEN EXCLUDED.completed ELSE watch_history.completed END,
					last_watched_at = GREATEST(watch_history.last_watched_at, EXCLUDED.last_watched_at)
			`, userID, mid, season, ep, pct, pct >= 95, pausedAt); err == nil && tag.RowsAffected() > 0 {
				res.ImportedProgress++
			}
		}
	}

	if s.Cache != nil {
		s.Cache.DeletePrefix(ctx, "trakt:user:"+userID)
		s.Cache.DeletePrefix(ctx, "trakt:profile:"+userID)
	}
	return res, nil
}

func (s *Server) HandleTraktDeviceCode(w http.ResponseWriter, r *http.Request) {
	clientID, clientSecret, _ := s.GetTraktCreds()
	if clientID == "" || clientSecret == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "trakt_oauth_not_configured",
		})
		return
	}
	dc, err := metadata.RequestTraktDeviceCode(r.Context(), clientID)
	if err != nil {
		auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":               true,
		"device_code":      dc.DeviceCode,
		"user_code":        dc.UserCode,
		"verification_url": dc.VerificationURL,
		"expires_in":       dc.ExpiresIn,
		"interval":         dc.Interval,
	})
}

func (s *Server) HandleTraktDevicePoll(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	clientID, clientSecret, _ := s.GetTraktCreds()
	if clientID == "" || clientSecret == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "trakt_oauth_not_configured"})
		return
	}
	var body struct {
		DeviceCode string `json:"deviceCode"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || strings.TrimSpace(body.DeviceCode) == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "missing_device_code"})
		return
	}

	tok, status, err := metadata.PollTraktDeviceToken(r.Context(), clientID, clientSecret, body.DeviceCode)
	if err != nil {
		auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "status": status, "error": err.Error()})
		return
	}
	if status != "connected" || tok == nil {
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "status": status})
		return
	}

	username, err := s.saveUserTraktTokens(r.Context(), claims.UserID, clientID, tok)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}

	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"status":        "connected",
		"traktUsername": username,
	})
}

type traktPKCEState struct {
	UserID      string `json:"userId"`
	Verifier    string `json:"verifier"`
	RedirectURI string `json:"redirectUri"`
}

func (s *Server) validateTraktRedirectURI(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	u, err := url.Parse(trimmed)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", false
	}
	origin := strings.ToLower(u.Scheme + "://" + u.Host)
	for _, allowed := range s.Cfg.AllowedOrigins {
		if strings.EqualFold(strings.TrimRight(strings.TrimSpace(allowed), "/"), origin) {
			return trimmed, true
		}
	}
	return "", false
}

func (s *Server) saveUserTraktTokens(ctx context.Context, userID, clientID string, tok *metadata.TraktTokenResp) (string, error) {
	exp := time.Now().UTC().Add(time.Duration(max(3600, tok.ExpiresIn)) * time.Second)
	username, _ := metadata.FetchTraktUserSettings(ctx, clientID, tok.AccessToken)
	_, err := s.Pool.Exec(ctx, `
		UPDATE users SET
			trakt_access_token = $2,
			trakt_refresh_token = $3,
			trakt_token_expires_at = $4,
			trakt_connected_at = NOW(),
			trakt_username = CASE WHEN $5 <> '' THEN $5 ELSE trakt_username END,
			updated_at = NOW()
		WHERE id::text = $1
	`, userID, tok.AccessToken, tok.RefreshToken, exp, username)
	if err != nil {
		return "", err
	}
	go func(uid string) {
		syncCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		_, _ = s.syncUserTraktData(syncCtx, uid)
	}(userID)
	return username, nil
}

func (s *Server) HandleTraktOAuthStart(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	clientID, _, _ := s.GetTraktCreds()
	if clientID == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "trakt_not_configured"})
		return
	}
	if s.Cache == nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "cache_unavailable"})
		return
	}
	var body struct {
		RedirectURI string `json:"redirectUri"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_json"})
		return
	}
	redirectURI, ok := s.validateTraktRedirectURI(body.RedirectURI)
	if !ok {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_redirect_uri"})
		return
	}
	verifier, challenge, state, err := metadata.GeneratePKCE()
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	payload, _ := json.Marshal(traktPKCEState{
		UserID:      claims.UserID,
		Verifier:    verifier,
		RedirectURI: redirectURI,
	})
	s.Cache.Set(r.Context(), "trakt:pkce:"+state, string(payload), 10*time.Minute)

	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"authorizeUrl": metadata.BuildTraktAuthorizeURL(clientID, redirectURI, state, challenge),
	})
}

func (s *Server) HandleTraktOAuthExchange(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	clientID, clientSecret, _ := s.GetTraktCreds()
	if clientID == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "trakt_not_configured"})
		return
	}
	if s.Cache == nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "cache_unavailable"})
		return
	}
	var body struct {
		Code  string `json:"code"`
		State string `json:"state"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || strings.TrimSpace(body.Code) == "" || strings.TrimSpace(body.State) == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "missing_code_or_state"})
		return
	}
	cacheKey := "trakt:pkce:" + strings.TrimSpace(body.State)
	rawState, ok := s.Cache.Get(r.Context(), cacheKey)
	s.Cache.Delete(r.Context(), cacheKey)
	if !ok || rawState == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_or_expired_state"})
		return
	}
	var stored traktPKCEState
	if err := json.Unmarshal([]byte(rawState), &stored); err != nil || stored.UserID != claims.UserID {
		auth.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "state_user_mismatch"})
		return
	}

	tok, err := metadata.ExchangeTraktAuthCode(r.Context(), clientID, clientSecret, body.Code, stored.RedirectURI, stored.Verifier)
	if err != nil {
		auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	username, err := s.saveUserTraktTokens(r.Context(), claims.UserID, clientID, tok)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"status":        "connected",
		"traktUsername": username,
	})
}

func (s *Server) HandleTraktDisconnect(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	clientID, clientSecret, _ := s.GetTraktCreds()
	var accessTok string
	_ = s.Pool.QueryRow(r.Context(), `SELECT COALESCE(trakt_access_token, '') FROM users WHERE id::text = $1`, claims.UserID).Scan(&accessTok)
	if accessTok != "" && clientID != "" {
		go func(cid, sec, tok string) {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_ = metadata.RevokeTraktToken(ctx, cid, sec, tok)
		}(clientID, clientSecret, accessTok)
	}
	_, err := s.Pool.Exec(r.Context(), `
		UPDATE users SET
			trakt_access_token = '',
			trakt_refresh_token = '',
			trakt_token_expires_at = NULL,
			trakt_connected_at = NULL,
			updated_at = NOW()
		WHERE id::text = $1
	`, claims.UserID)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	if s.Cache != nil {
		s.Cache.DeletePrefix(r.Context(), "trakt:user:"+claims.UserID)
		s.Cache.DeletePrefix(r.Context(), "trakt:profile:"+claims.UserID)
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) HandleTraktSyncNow(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	res, err := s.syncUserTraktData(r.Context(), claims.UserID)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	if res == nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "trakt_not_connected"})
		return
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":                true,
		"importedWatchlist": res.ImportedWatchlist,
		"importedFavorites": res.ImportedFavorites,
		"importedProgress":  res.ImportedProgress,
		"traktUsername":     res.TraktUsername,
	})
}

func (s *Server) HandleTraktScrobble(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	var body struct {
		Action      string  `json:"action"`
		MediaItemID string  `json:"mediaItemId"`
		Season      int     `json:"season"`
		Episode     int     `json:"episode"`
		ProgressPct float64 `json:"progressPct"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_json"})
		return
	}
	s.asyncScrobbleUser(claims.UserID, body.MediaItemID, body.Action, body.Season, body.Episode, body.ProgressPct)
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) HandleTraktProfile(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	cacheKey := "trakt:profile:" + claims.UserID
	if s.Cache != nil {
		if cached, ok := s.Cache.Get(r.Context(), cacheKey); ok && cached != "" {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(cached))
			return
		}
	}

	clientID, _, _ := s.GetTraktCreds()
	if clientID == "" {
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "connected": false, "traktUsername": "", "stats": nil, "upcoming": []any{}})
		return
	}
	accessTok, username, connected := s.getUserTraktToken(r.Context(), claims.UserID)
	if !connected {
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "connected": false, "traktUsername": username, "stats": nil, "upcoming": []any{}})
		return
	}

	stats, _ := metadata.FetchTraktUserStats(r.Context(), clientID, accessTok)
	upcoming, _ := metadata.FetchTraktMyCalendar(r.Context(), clientID, accessTok, 7)
	if upcoming == nil {
		upcoming = []metadata.TraktCalendarEntry{}
	}
	if len(upcoming) > 0 {
		byTrakt, byNorm := s.loadPlayableMediaLookup(r.Context())
		for i := range upcoming {
			if upcoming[i].ShowTraktID > 0 && byTrakt[upcoming[i].ShowTraktID] != "" {
				upcoming[i].MediaItemID = byTrakt[upcoming[i].ShowTraktID]
			} else if byNorm[upcoming[i].NormTitle] != "" {
				upcoming[i].MediaItemID = byNorm[upcoming[i].NormTitle]
			}
		}
	}

	payload, _ := json.Marshal(map[string]any{
		"ok":            true,
		"connected":     true,
		"traktUsername": username,
		"stats":         stats,
		"upcoming":      upcoming,
	})
	if s.Cache != nil {
		s.Cache.Set(r.Context(), cacheKey, string(payload), 10*time.Minute)
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}

func (s *Server) fetchCachedDetailTraktExtras(ctx context.Context, mediaID, format string, traktID int) ([]MediaItemDTO, *metadata.TraktNextEpisode) {
	clientID, _, _ := s.GetTraktCreds()
	if clientID == "" || traktID <= 0 {
		return nil, nil
	}

	cacheKey := "trakt:detail:" + mediaID
	type detailCache struct {
		RelatedIDs []string                   `json:"relatedIds"`
		NextEp     *metadata.TraktNextEpisode `json:"nextEp,omitempty"`
	}
	var dc detailCache
	var hit bool
	if s.Cache != nil {
		if raw, ok := s.Cache.Get(ctx, cacheKey); ok && raw != "" {
			if json.Unmarshal([]byte(raw), &dc) == nil {
				hit = true
			}
		}
	}

	if !hit {
		byTrakt, byNorm := s.loadPlayableMediaLookup(ctx)
		if rel, err := metadata.FetchTraktRelated(ctx, clientID, format, traktID); err == nil {
			seen := map[string]bool{mediaID: true}
			for _, r := range rel {
				mid := ""
				if r.TraktID > 0 && byTrakt[r.TraktID] != "" {
					mid = byTrakt[r.TraktID]
				} else if byNorm[r.NormTitle] != "" {
					mid = byNorm[r.NormTitle]
				}
				if mid != "" && !seen[mid] {
					seen[mid] = true
					dc.RelatedIDs = append(dc.RelatedIDs, mid)
				}
			}
		}
		if format != "movie" {
			if nxt, err := metadata.FetchTraktShowNextEpisode(ctx, clientID, traktID); err == nil {
				dc.NextEp = nxt
			}
		}
		if s.Cache != nil {
			if raw, err := json.Marshal(dc); err == nil {
				s.Cache.Set(ctx, cacheKey, string(raw), 6*time.Hour)
			}
		}
	}

	var related []MediaItemDTO
	if len(dc.RelatedIDs) > 0 {
		if catalog, err := s.queryCatalog(ctx, "", "", "", true); err == nil {
			byID := make(map[string]MediaItemDTO, len(catalog))
			for _, it := range catalog {
				byID[it.ID] = it
			}
			for _, rid := range dc.RelatedIDs {
				if it, ok := byID[rid]; ok {
					related = append(related, it)
					if len(related) >= 8 {
						break
					}
				}
			}
		}
	}
	return related, dc.NextEp
}

func (s *Server) fetchCachedTraktPublicWatchlist(ctx context.Context, clientID, username string) []string {
	if clientID == "" || strings.TrimSpace(username) == "" {
		return nil
	}
	key := "trakt:pubwl:" + strings.ToLower(strings.TrimSpace(username))
	if s.Cache != nil {
		if raw, ok := s.Cache.Get(ctx, key); ok && raw != "" {
			var titles []string
			if json.Unmarshal([]byte(raw), &titles) == nil {
				return titles
			}
		}
	}
	titles, err := metadata.FetchTraktUserWatchlist(ctx, clientID, username)
	if err != nil {
		return nil
	}
	if s.Cache != nil {
		if raw, err := json.Marshal(titles); err == nil {
			s.Cache.Set(ctx, key, string(raw), 15*time.Minute)
		}
	}
	return titles
}

func (s *Server) fetchCachedTraktPersonalSignals(ctx context.Context, clientID, accessTok, userID string) (recsNorm map[string]bool, wlNorm map[string]bool) {
	recsNorm = make(map[string]bool)
	wlNorm = make(map[string]bool)
	if clientID == "" || accessTok == "" {
		return
	}
	key := "trakt:user:" + userID + ":signals"
	type sigCache struct {
		Recs      []string `json:"recs"`
		Watchlist []string `json:"wl"`
	}
	var sc sigCache
	var hit bool
	if s.Cache != nil {
		if raw, ok := s.Cache.Get(ctx, key); ok && raw != "" {
			if json.Unmarshal([]byte(raw), &sc) == nil {
				hit = true
			}
		}
	}
	if !hit {
		if recs, err := metadata.FetchTraktPersonalRecs(ctx, clientID, accessTok); err == nil {
			for _, r := range recs {
				if r.NormTitle != "" {
					sc.Recs = append(sc.Recs, r.NormTitle)
				}
			}
		}
		if wl, err := metadata.FetchTraktAuthList(ctx, clientID, accessTok, "watchlist"); err == nil {
			for _, w := range wl {
				if w.NormTitle != "" {
					sc.Watchlist = append(sc.Watchlist, w.NormTitle)
				}
			}
		}
		if s.Cache != nil {
			if raw, err := json.Marshal(sc); err == nil {
				s.Cache.Set(ctx, key, string(raw), 30*time.Minute)
			}
		}
	}
	for _, t := range sc.Recs {
		recsNorm[db.NormalizeTitle(t)] = true
	}
	for _, t := range sc.Watchlist {
		wlNorm[db.NormalizeTitle(t)] = true
	}
	return
}

// HandleShowProgress returns per-episode completion merged with Trakt watched progress + next unwatched episode.
func (s *Server) HandleShowProgress(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	mediaID := r.PathValue("mediaId")
	if strings.TrimSpace(mediaID) == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "missing_media_id"})
		return
	}

	type epProg struct {
		Season          int  `json:"season"`
		Episode         int  `json:"episode"`
		ProgressSeconds int  `json:"progressSeconds"`
		DurationSeconds int  `json:"durationSeconds"`
		ProgressPct     int  `json:"progressPct"`
		Completed       bool `json:"completed"`
	}
	epMap := make(map[string]epProg)

	rows, err := s.Pool.Query(r.Context(), `
		SELECT season, episode, COALESCE(progress_seconds, 0), COALESCE(duration_seconds, 0), progress_pct, completed
		FROM watch_history
		WHERE user_id::text = $1 AND media_item_id = $2
	`, claims.UserID, mediaID)
	if err == nil {
		for rows.Next() {
			var p epProg
			if rows.Scan(&p.Season, &p.Episode, &p.ProgressSeconds, &p.DurationSeconds, &p.ProgressPct, &p.Completed) == nil {
				epMap[fmt.Sprintf("%d-%d", p.Season, p.Episode)] = p
			}
		}
		rows.Close()
	}

	traktSynced := false
	type nextUnwatchedDTO struct {
		Season  int    `json:"season"`
		Episode int    `json:"episode"`
		Title   string `json:"title,omitempty"`
	}
	var nextUnwatched *nextUnwatchedDTO

	clientID, _, _ := s.GetTraktCreds()
	if clientID != "" {
		if accessTok, _, connected := s.getUserTraktToken(r.Context(), claims.UserID); connected {
			traktID, format, _ := s.ensureMediaTraktID(r.Context(), clientID, mediaID)
			if format != "movie" && traktID > 0 {
				ck := "trakt:showprog:" + claims.UserID + ":" + mediaID
				var prog *metadata.TraktShowProgress
				if s.Cache != nil {
					if raw, ok := s.Cache.Get(r.Context(), ck); ok && raw != "" {
						var parsed metadata.TraktShowProgress
						if json.Unmarshal([]byte(raw), &parsed) == nil {
							prog = &parsed
						}
					}
				}
				if prog == nil {
					if fetched, fErr := metadata.FetchTraktShowProgress(r.Context(), clientID, accessTok, traktID); fErr == nil && fetched != nil {
						prog = fetched
						if s.Cache != nil {
							if raw, mErr := json.Marshal(fetched); mErr == nil {
								s.Cache.Set(r.Context(), ck, string(raw), 5*time.Minute)
							}
						}
					}
				}
				if prog != nil {
					traktSynced = true
					for _, k := range prog.WatchedKeys {
						parts := strings.SplitN(k, "-", 2)
						if len(parts) == 2 {
							var sn, en int
							_, _ = fmt.Sscanf(k, "%d-%d", &sn, &en)
							if sn > 0 && en > 0 {
								epMap[k] = epProg{Season: sn, Episode: en, ProgressPct: 100, Completed: true}
							}
						}
					}
					if prog.NextEpisode > 0 {
						nextUnwatched = &nextUnwatchedDTO{
							Season:  max(1, prog.NextSeason),
							Episode: prog.NextEpisode,
							Title:   prog.NextTitle,
						}
					}
				}
			}
		}
	}

	if nextUnwatched == nil && len(epMap) > 0 {
		// Find in-progress episode first, else episode right after highest completed episode
		var bestInProg *epProg
		maxCompSeason, maxCompEp := 1, 0
		for _, p := range epMap {
			if !p.Completed && p.ProgressPct > 0 {
				if bestInProg == nil || p.Season < bestInProg.Season || (p.Season == bestInProg.Season && p.Episode < bestInProg.Episode) {
					cp := p
					bestInProg = &cp
				}
			}
			if p.Completed && (p.Season > maxCompSeason || (p.Season == maxCompSeason && p.Episode > maxCompEp)) {
				maxCompSeason = p.Season
				maxCompEp = p.Episode
			}
		}
		if bestInProg != nil {
			nextUnwatched = &nextUnwatchedDTO{Season: bestInProg.Season, Episode: bestInProg.Episode}
		} else if maxCompEp > 0 {
			nextUnwatched = &nextUnwatchedDTO{Season: maxCompSeason, Episode: maxCompEp + 1}
		}
	}

	episodes := make([]epProg, 0, len(epMap))
	for _, p := range epMap {
		episodes = append(episodes, p)
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"episodes":      episodes,
		"nextUnwatched": nextUnwatched,
		"traktSynced":   traktSynced,
	})
}

// HandleSetEpisodeWatched toggles episode watched completion locally and on connected Trakt.
func (s *Server) HandleSetEpisodeWatched(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	var body struct {
		MediaItemID string `json:"mediaItemId"`
		Season      int    `json:"season"`
		Episode     int    `json:"episode"`
		Watched     bool   `json:"watched"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || strings.TrimSpace(body.MediaItemID) == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_payload"})
		return
	}
	if body.Season <= 0 {
		body.Season = 1
	}
	if body.Episode <= 0 {
		body.Episode = 1
	}
	pct := 0
	if body.Watched {
		pct = 100
	}
	if _, err := s.Pool.Exec(r.Context(), `
		INSERT INTO watch_history (user_id, media_item_id, channel_id, season, episode, progress_pct, completed, watch_count, last_watched_at)
		VALUES ($1::uuid, $2, '', $3, $4, $5, $6, 1, NOW())
		ON CONFLICT (user_id, media_item_id, season, episode) DO UPDATE SET
			progress_pct = EXCLUDED.progress_pct,
			completed = EXCLUDED.completed,
			last_watched_at = NOW()
	`, claims.UserID, body.MediaItemID, body.Season, body.Episode, pct, body.Watched); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	if s.Cache != nil {
		s.Cache.Delete(r.Context(), "trakt:showprog:"+claims.UserID+":"+body.MediaItemID)
	}
	clientID, _, _ := s.GetTraktCreds()
	if clientID != "" {
		go func(uid, mid string, season, ep int, watched bool) {
			ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
			defer cancel()
			if accessTok, _, ok := s.getUserTraktToken(ctx, uid); ok {
				traktID, _, title := s.ensureMediaTraktID(ctx, clientID, mid)
				_ = metadata.PushTraktEpisodeWatched(ctx, clientID, accessTok, watched, traktID, title, season, ep)
			}
		}(claims.UserID, body.MediaItemID, body.Season, body.Episode, body.Watched)
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "watched": body.Watched})
}

func (s *Server) HandleGetRating(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	mediaID := r.PathValue("mediaId")
	var rating int
	_ = s.Pool.QueryRow(r.Context(), `
		SELECT rating FROM user_ratings WHERE user_id::text = $1 AND media_item_id = $2
	`, claims.UserID, mediaID).Scan(&rating)
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "rating": rating})
}

func (s *Server) HandleSetRating(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	var body struct {
		MediaItemID string `json:"mediaItemId"`
		Rating      int    `json:"rating"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || strings.TrimSpace(body.MediaItemID) == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_payload"})
		return
	}
	if body.Rating < 0 || body.Rating > 10 {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "rating_must_be_0_to_10"})
		return
	}
	if body.Rating == 0 {
		_, err := s.Pool.Exec(r.Context(), `DELETE FROM user_ratings WHERE user_id::text = $1 AND media_item_id = $2`, claims.UserID, body.MediaItemID)
		if err != nil {
			auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return
		}
	} else {
		_, err := s.Pool.Exec(r.Context(), `
			INSERT INTO user_ratings (user_id, media_item_id, rating, updated_at)
			VALUES ($1::uuid, $2, $3, NOW())
			ON CONFLICT (user_id, media_item_id) DO UPDATE SET rating = EXCLUDED.rating, updated_at = NOW()
		`, claims.UserID, body.MediaItemID, body.Rating)
		if err != nil {
			auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return
		}
	}
	clientID, _, _ := s.GetTraktCreds()
	if clientID != "" {
		go func(uid, mid string, rating int) {
			ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
			defer cancel()
			if accessTok, _, ok := s.getUserTraktToken(ctx, uid); ok {
				traktID, format, title := s.ensureMediaTraktID(ctx, clientID, mid)
				_ = metadata.PushTraktRating(ctx, clientID, accessTok, rating, format, traktID, title)
			}
		}(claims.UserID, body.MediaItemID, body.Rating)
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "rating": body.Rating})
}

func (s *Server) HandleDismissRecommendation(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	var body struct {
		MediaItemID string `json:"mediaItemId"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || strings.TrimSpace(body.MediaItemID) == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "missing_media_id"})
		return
	}
	if _, err := s.Pool.Exec(r.Context(), `
		INSERT INTO user_dismissed_recs (user_id, media_item_id)
		VALUES ($1::uuid, $2) ON CONFLICT DO NOTHING
	`, claims.UserID, body.MediaItemID); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	if s.Cache != nil {
		s.Cache.DeletePrefix(r.Context(), "trakt:user:"+claims.UserID)
	}
	clientID, _, _ := s.GetTraktCreds()
	if clientID != "" {
		go func(uid, mid string) {
			ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
			defer cancel()
			if accessTok, _, ok := s.getUserTraktToken(ctx, uid); ok {
				traktID, format, _ := s.ensureMediaTraktID(ctx, clientID, mid)
				if traktID > 0 {
					_ = metadata.DismissTraktRecommendation(ctx, clientID, accessTok, format, traktID)
				}
			}
		}(claims.UserID, body.MediaItemID)
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) matchTraktRefsToCatalog(ctx context.Context, refs []metadata.TraktRef) []MediaItemDTO {
	if len(refs) == 0 {
		return []MediaItemDTO{}
	}
	catalog, err := s.queryCatalog(ctx, "", "", "", true)
	if err != nil {
		return []MediaItemDTO{}
	}
	byTrakt, byNorm := s.loadPlayableMediaLookup(ctx)
	byID := make(map[string]MediaItemDTO, len(catalog))
	for _, it := range catalog {
		byID[it.ID] = it
	}
	seen := make(map[string]bool)
	out := make([]MediaItemDTO, 0, len(refs))
	for _, r := range refs {
		mid := ""
		if r.TraktID > 0 && byTrakt[r.TraktID] != "" {
			mid = byTrakt[r.TraktID]
		} else if byNorm[r.NormTitle] != "" {
			mid = byNorm[r.NormTitle]
		}
		if mid != "" && !seen[mid] {
			if it, ok := byID[mid]; ok {
				seen[mid] = true
				out = append(out, it)
			}
		}
	}
	return out
}

func (s *Server) HandleTraktCustomLists(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	clientID, _, _ := s.GetTraktCreds()
	if clientID == "" {
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "lists": []any{}})
		return
	}
	cacheKey := "trakt:user:" + claims.UserID + ":lists"
	if s.Cache != nil {
		if raw, ok := s.Cache.Get(r.Context(), cacheKey); ok && raw != "" {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(raw))
			return
		}
	}
	accessTok, _, connected := s.getUserTraktToken(r.Context(), claims.UserID)
	if !connected {
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "lists": []any{}})
		return
	}
	customLists, err := metadata.FetchTraktUserCustomLists(r.Context(), clientID, accessTok)
	if err != nil {
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "lists": []any{}})
		return
	}
	type listDTO struct {
		Name        string         `json:"name"`
		Slug        string         `json:"slug"`
		Description string         `json:"description,omitempty"`
		Items       []MediaItemDTO `json:"items"`
	}
	out := make([]listDTO, 0, len(customLists))
	for _, l := range customLists {
		matched := s.matchTraktRefsToCatalog(r.Context(), l.Items)
		if len(matched) > 0 {
			out = append(out, listDTO{
				Name:        l.Name,
				Slug:        l.Slug,
				Description: l.Description,
				Items:       matched,
			})
		}
	}
	payload, _ := json.Marshal(map[string]any{"ok": true, "lists": out})
	if s.Cache != nil {
		s.Cache.Set(r.Context(), cacheKey, string(payload), 15*time.Minute)
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}

func (s *Server) HandleCuratedCatalog(w http.ResponseWriter, r *http.Request) {
	clientID, _, _ := s.GetTraktCreds()
	spec := s.GetTraktCuratedList()
	if clientID == "" || spec == "" {
		auth.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"enabled": false,
			"title":   "",
			"items":   []any{},
		})
		return
	}
	cacheKey := "trakt:curated:" + strings.ToLower(spec)
	if s.Cache != nil {
		if raw, ok := s.Cache.Get(r.Context(), cacheKey); ok && raw != "" {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(raw))
			return
		}
	}
	title, refs, err := metadata.FetchTraktPublicListItems(r.Context(), clientID, spec)
	if err != nil {
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "enabled": false, "title": "", "items": []any{}})
		return
	}
	matched := s.matchTraktRefsToCatalog(r.Context(), refs)
	payload, _ := json.Marshal(map[string]any{
		"ok":      true,
		"enabled": len(matched) > 0,
		"title":   title,
		"items":   matched,
	})
	if s.Cache != nil {
		s.Cache.Set(r.Context(), cacheKey, string(payload), 30*time.Minute)
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}

func (s *Server) HandleTraktTrendingPreview(w http.ResponseWriter, r *http.Request) {
	const cacheKey = "trakt:trending:preview:v8"
	if s.Cache != nil {
		if raw, ok := s.Cache.Get(r.Context(), cacheKey); ok && raw != "" {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(raw))
			return
		}
	}

	cfg := s.EffectiveConfig()
	var (
		mu             sync.Mutex
		combinedInput  []metadata.TrendingCandidate
		fetchWG        sync.WaitGroup
	)
	addFetch := func(fn func() ([]metadata.TrendingCandidate, error)) {
		fetchWG.Add(1)
		go func() {
			defer fetchWG.Done()
			if list, err := fn(); err == nil && len(list) > 0 {
				mu.Lock()
				combinedInput = append(combinedInput, list...)
				mu.Unlock()
			}
		}()
	}
	if cfg.TraktClientID != "" {
		addFetch(func() ([]metadata.TrendingCandidate, error) {
			return metadata.FetchTraktTrending(r.Context(), cfg.TraktClientID)
		})
		addFetch(func() ([]metadata.TrendingCandidate, error) {
			return metadata.FetchTraktRegionalTrending(r.Context(), cfg.TraktClientID, "ke,za,ng,gh")
		})
	}
	if cfg.TMDBAPIKey != "" {
		addFetch(func() ([]metadata.TrendingCandidate, error) {
			return metadata.FetchTMDBTrending(r.Context(), cfg.TMDBAPIKey)
		})
		addFetch(func() ([]metadata.TrendingCandidate, error) {
			return metadata.FetchTMDBAfricanTrending(r.Context(), cfg.TMDBAPIKey)
		})
		addFetch(func() ([]metadata.TrendingCandidate, error) {
			return metadata.FetchTMDBNetflix(r.Context(), cfg.TMDBAPIKey)
		})
	}
	fetchWG.Wait()

	allMerged := metadata.RankConsensusCandidates(combinedInput)

	// Identify Global Top 5 movies and series so regional watch_region hits never duplicate them back-to-back.
	globalTop5 := make(map[string]bool, 10)
	topM, topS := 0, 0
	for _, c := range allMerged {
		if c.IsLocalOrigin {
			continue
		}
		norm := metadata.NormalizeTitle(c.Title)
		if norm == "" {
			continue
		}
		if c.Category == "movies" && topM < 5 {
			globalTop5["movies:"+norm] = true
			topM++
		} else if c.Category == "series" && topS < 5 {
			globalTop5["series:"+norm] = true
			topS++
		}
		if topM >= 5 && topS >= 5 {
			break
		}
	}

	// Enrich a slightly wider pool per bucket BEFORE dropping empty posters so quotas backfill cleanly.
	var picked []metadata.TrendingCandidate
	globalMovieCnt, globalSeriesCnt := 0, 0
	originMovieCnt, originSeriesCnt := 0, 0
	watchMovieCnt, watchSeriesCnt := 0, 0
	netflixMovieCnt, netflixSeriesCnt := 0, 0
	for _, c := range allMerged {
		key := c.Category + ":" + metadata.NormalizeTitle(c.Title)
		added := false
		if c.IsRegionalAfrican {
			if c.IsLocalOrigin {
				if c.Category == "movies" && originMovieCnt < 16 {
					originMovieCnt++
					added = true
				} else if c.Category == "series" && originSeriesCnt < 16 {
					originSeriesCnt++
					added = true
				}
			} else if !globalTop5[key] {
				if c.Category == "movies" && watchMovieCnt < 10 {
					watchMovieCnt++
					added = true
				} else if c.Category == "series" && watchSeriesCnt < 10 {
					watchSeriesCnt++
					added = true
				}
			}
		}
		if c.IsNetflixTopRated {
			if c.Category == "movies" && netflixMovieCnt < 14 {
				netflixMovieCnt++
				added = true
			} else if c.Category == "series" && netflixSeriesCnt < 14 {
				netflixSeriesCnt++
				added = true
			}
		}
		if c.Category == "movies" && !c.IsLocalOrigin && globalMovieCnt < 22 {
			globalMovieCnt++
			added = true
		} else if c.Category == "series" && !c.IsLocalOrigin && globalSeriesCnt < 22 {
			globalSeriesCnt++
			added = true
		}
		if added {
			picked = append(picked, c)
		}
	}

	type enrichedItem struct {
		cand     metadata.TrendingCandidate
		poster   string
		backdrop string
		desc     string
		noVodYet bool
	}
	nowUTC := time.Now().UTC()
	results := make([]enrichedItem, len(picked))
	sem := make(chan struct{}, 6)
	var wg sync.WaitGroup
	for i, c := range picked {
		wg.Add(1)
		go func(idx int, cand metadata.TrendingCandidate) {
			defer wg.Done()
			poster := strings.TrimSpace(cand.PosterURL)
			backdrop := strings.TrimSpace(cand.BackdropURL)
			desc := strings.TrimSpace(cand.Overview)
			releaseDate := strings.TrimSpace(cand.ReleaseDate)
			hasVODRelease := true

			format := "series"
			if cand.Category == "movies" {
				format = "movie"
			}
			if cand.TMDBID == 0 && cfg.TMDBAPIKey != "" {
				sem <- struct{}{}
				if resolvedID, rErr := metadata.ResolveTMDBID(r.Context(), cfg.TMDBAPIKey, format, cand.Title, 0); rErr == nil && resolvedID > 0 {
					cand.TMDBID = resolvedID
				}
				<-sem
			}
			if cfg.TMDBAPIKey != "" && cand.TMDBID > 0 {
				if releaseDate == "" {
					sem <- struct{}{}
					if det, dErr := metadata.FetchTMDBDetails(r.Context(), cfg.TMDBAPIKey, format, cand.TMDBID); dErr == nil && det != nil {
						if releaseDate == "" {
							releaseDate = strings.TrimSpace(det.ReleaseDate)
						}
						if poster == "" {
							poster = det.PosterURL
						}
						if backdrop == "" {
							backdrop = det.BackdropURL
						}
						if desc == "" {
							desc = det.Overview
						}
					}
					<-sem
				} else if poster == "" || backdrop == "" || desc == "" {
					sem <- struct{}{}
					p, b, ov, aErr := metadata.FetchTMDBArtworkByID(r.Context(), cfg.TMDBAPIKey, format, cand.TMDBID)
					<-sem
					if aErr == nil {
						if poster == "" {
							poster = p
						}
						if backdrop == "" {
							backdrop = b
						}
						if desc == "" {
							desc = ov
						}
					}
				}
				if format == "movie" && releaseDate != "" && !IsDateUnreleased(releaseDate, nowUTC) && !IsPastAvailabilityWindow(releaseDate, time.Time{}, nowUTC, 45) {
					sem <- struct{}{}
					okVOD, _, vErr := metadata.FetchTMDBMovieHasVODRelease(r.Context(), cfg.TMDBAPIKey, cand.TMDBID, nowUTC)
					<-sem
					if vErr == nil && !okVOD {
						hasVODRelease = false
					}
				}
			}
			cand.ReleaseDate = releaseDate
			results[idx] = enrichedItem{
				cand:     cand,
				poster:   poster,
				backdrop: backdrop,
				desc:     desc,
				noVodYet: !hasVODRelease,
			}
		}(i, c)
	}
	wg.Wait()

	hasAnyPoster := false
	for _, res := range results {
		if res.poster != "" {
			hasAnyPoster = true
			break
		}
	}

	curYear := time.Now().UTC().Year()
	out := make([]map[string]any, 0, len(results))
	outGlobalM, outGlobalS := 0, 0
	outOriginM, outOriginS := 0, 0
	outWatchM, outWatchS := 0, 0
	outNetflixM, outNetflixS := 0, 0
	seenOut := make(map[string]bool, len(results))
	for i, res := range results {
		if hasAnyPoster && res.poster == "" {
			continue
		}
		c := res.cand
		bucketRole := "global"
		key := c.Category + ":" + metadata.NormalizeTitle(c.Title)
		if c.IsRegionalAfrican && c.IsLocalOrigin {
			if c.Category == "movies" && outOriginM < 10 {
				outOriginM++
				bucketRole = "local"
			} else if c.Category == "series" && outOriginS < 10 {
				outOriginS++
				bucketRole = "local"
			} else {
				continue
			}
		} else if c.IsRegionalAfrican && !c.IsLocalOrigin && !globalTop5[key] {
			// Allocate ~30% (4 of 14) of Local slots to regional KE/ZA watch trends excluded from Global Top 5.
			if c.Category == "movies" && outWatchM < 4 && (outOriginM+outWatchM) < 14 {
				outWatchM++
				bucketRole = "local"
			} else if c.Category == "series" && outWatchS < 4 && (outOriginS+outWatchS) < 14 {
				outWatchS++
				bucketRole = "local"
			} else if c.Category == "movies" && outGlobalM < 14 {
				outGlobalM++
			} else if c.Category == "series" && outGlobalS < 14 {
				outGlobalS++
			} else if c.IsNetflixTopRated && c.Category == "movies" && outNetflixM < 10 {
				outNetflixM++
				bucketRole = "netflix"
			} else if c.IsNetflixTopRated && c.Category == "series" && outNetflixS < 10 {
				outNetflixS++
				bucketRole = "netflix"
			} else {
				continue
			}
		} else {
			if c.Category == "movies" && outGlobalM < 14 {
				outGlobalM++
			} else if c.Category == "series" && outGlobalS < 14 {
				outGlobalS++
			} else if c.IsNetflixTopRated && c.Category == "movies" && outNetflixM < 10 {
				outNetflixM++
				bucketRole = "netflix"
			} else if c.IsNetflixTopRated && c.Category == "series" && outNetflixS < 10 {
				outNetflixS++
				bucketRole = "netflix"
			} else {
				continue
			}
		}
		outKey := bucketRole + ":" + key
		if seenOut[outKey] {
			continue
		}
		seenOut[outKey] = true
		format := "series"
		typeLabel := "Series"
		cat := "series"
		duration := "Series"
		genres := []string{"Trending", "Drama", "Action"}
		if c.Category == "movies" {
			format = "movie"
			typeLabel = "Movie"
			cat = "movies"
			duration = "Feature Film"
			genres = []string{"Trending", "Action", "Thriller"}
		}
		badge := "TRENDING ON TRAKT"
		studio := "Trakt Trending"
		if bucketRole == "local" {
			regionLabel := "Kenya & SA"
			if c.OriginCountry != "" && c.OriginCountry != "KE/ZA" {
				regionLabel = c.OriginCountry + " • Africa"
			}
			badge = "POPULAR LOCALLY"
			studio = "Local Spotlight • " + regionLabel
			if c.Category == "movies" {
				genres = []string{"African", "Popular Locally", "Drama", "Trending"}
			} else {
				genres = []string{"African", "Popular Locally", "Series", "Trending"}
			}
		} else if c.IsNetflixTopRated || bucketRole == "netflix" {
			badge = "NETFLIX TOP RATED"
			studio = "Netflix Top Rated"
			if !strings.Contains(strings.Join(genres, " "), "Netflix") {
				genres = append([]string{"Netflix"}, genres...)
			}
		} else if c.IsNetflix {
			genres = append([]string{"Netflix"}, genres...)
		}
		idNum := c.TraktID
		if idNum <= 0 {
			idNum = c.TMDBID
		}
		if idNum <= 0 {
			idNum = i + 1
		}
		desc := strings.TrimSpace(res.desc)
		if desc == "" {
			desc = fmt.Sprintf("Trending %s on Trakt — connect Viu or SkyCast to unlock instant playback.", strings.ToLower(typeLabel))
		}
		backdrop := res.backdrop
		if backdrop == "" {
			backdrop = res.poster
		}
		comingSoon := IsDateUnreleased(c.ReleaseDate, nowUTC) || res.noVodYet
		availStatus := "available"
		if comingSoon {
			badge = "COMING SOON"
			availStatus = "coming_soon"
		}
		out = append(out, map[string]any{
			"id":                 fmt.Sprintf("trakt_%s_%d", format, idNum),
			"title":              strings.TrimSpace(c.Title),
			"type":               typeLabel,
			"category":           cat,
			"format":             format,
			"origin":             "real",
			"provider":           "trakt_preview",
			"badge":              badge,
			"genres":             genres,
			"rating":             "HD",
			"year":               curYear,
			"releaseDate":        c.ReleaseDate,
			"availabilityStatus": availStatus,
			"isComingSoon":       comingSoon,
			"seasonsCount":       1,
			"episodesCount":      1,
			"duration":           duration,
			"studio":             studio,
			"quality":            "4K",
			"desc":               desc,
			"poster":             res.poster,
			"backdrop":           backdrop,
			"ambient":            "rgba(229, 9, 20, 0.28)",
			"trendingScore":      c.Score,
			"tmdbId":             c.TMDBID,
			"isAfrican":          bucketRole == "local",
			"isLocalOrigin":      c.IsLocalOrigin,
			"originCountry":      c.OriginCountry,
			"isNetflix":          c.IsNetflix,
			"isNetflixTopRated":  c.IsNetflixTopRated,
			"sources":            []any{},
		})
	}

	payload, _ := json.Marshal(map[string]any{
		"ok":    true,
		"items": out,
	})
	if s.Cache != nil && len(out) > 0 {
		s.Cache.Set(r.Context(), cacheKey, string(payload), 30*time.Minute)
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}
