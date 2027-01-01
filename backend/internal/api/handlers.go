package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"streamflix-api/internal/animeengine"
	"streamflix-api/internal/auth"
	"streamflix-api/internal/cache"
	"streamflix-api/internal/config"
	"streamflix-api/internal/db"
	"streamflix-api/internal/iptv"
	"streamflix-api/internal/metadata"
	"streamflix-api/internal/sportsengine"
)

type Server struct {
	Cfg          config.Config
	Pool         *pgxpool.Pool
	Cache        cache.Store
	AnimeEngine  *animeengine.Engine
	SportsEngine *sportsengine.Engine

	traktMu           sync.RWMutex
	traktClientID     string
	traktClientSecret string
	traktSource       string
	traktCuratedList  string

	proxySecretOnce sync.Once
	proxySecretVal  string

	abrOnce sync.Once
	abrMgr  *ABRManager

	viuRefreshMu    sync.Mutex
	viuRefreshLocks map[string]*sync.Mutex
	viuMemCache     map[string]sharedViuState
}

var streamOSUsernameRe = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{1,30}[a-z0-9]$`)

// NormalizeStreamOSUsername trims, strips any leading '@', lowercases, and validates an optional StreamOS username.
func NormalizeStreamOSUsername(raw string) (string, error) {
	u := strings.ToLower(strings.TrimSpace(raw))
	u = strings.TrimPrefix(u, "@")
	u = strings.TrimSpace(u)
	if u == "" {
		return "", nil
	}
	if len(u) < 3 || len(u) > 32 || !streamOSUsernameRe.MatchString(u) {
		return "", fmt.Errorf("Username must be 3-32 characters (letters, numbers, ., _, -)")
	}
	return u, nil
}

type UserDTO struct {
	ID             string `json:"id"`
	Email          string `json:"email"`
	Username       string `json:"username"`
	DisplayName    string `json:"displayName"`
	AvatarURL      string `json:"avatarUrl"`
	AuthProvider   string `json:"authProvider"`
	Role           string `json:"role"`
	Status         string `json:"status"`
	TraktUsername  string `json:"traktUsername"`
	TraktConnected bool   `json:"traktConnected"`
	InvitedByEmail string `json:"invitedByEmail,omitempty"`
	CreatedAt      string `json:"createdAt"`
}

type MediaSourceDTO struct {
	ID           string `json:"id"`
	MediaItemID  string `json:"mediaItemId"`
	Season       int    `json:"season"`
	Episode      int    `json:"episode"`
	EpisodeTitle string `json:"episodeTitle"`
	Description  string `json:"description,omitempty"`
	SourceType   string `json:"sourceType"`
	URL          string `json:"url"`
	Label        string `json:"label"`
	Quality      string `json:"quality"`
	AirDate      string `json:"airDate,omitempty"`
	ComingSoon   bool   `json:"comingSoon,omitempty"`
}

type MediaItemDTO struct {
	ID                 string           `json:"id"`
	Title              string           `json:"title"`
	Type               string           `json:"type"`
	Category           string           `json:"category"`
	Format             string           `json:"format"`
	Origin             string           `json:"origin"`
	Provider           string           `json:"provider"`
	DetailURL          string           `json:"detailUrl,omitempty"`
	Badge              string           `json:"badge,omitempty"`
	Genres             []string         `json:"genres"`
	Rating             string           `json:"rating"`
	Year               int              `json:"year"`
	ReleaseDate        string           `json:"releaseDate,omitempty"`
	AvailabilityStatus string           `json:"availabilityStatus,omitempty"`
	IsComingSoon       bool             `json:"isComingSoon,omitempty"`
	SeasonsCount       int              `json:"seasonsCount"`
	EpisodesCount int              `json:"episodesCount"`
	Duration      string           `json:"duration,omitempty"`
	Studio        string           `json:"studio"`
	Quality       string           `json:"quality"`
	Desc          string           `json:"desc"`
	Poster        string           `json:"poster"`
	Backdrop      string           `json:"backdrop"`
	Ambient         string           `json:"ambient"`
	TrendingScore     float64          `json:"trendingScore"`
	PriorityTags      []string         `json:"priorityTags,omitempty"`
	LatestEpisode     int              `json:"latestEpisode,omitempty"`
	LatestReleaseAt   string           `json:"latestReleaseAt,omitempty"`
	TMDBID            int              `json:"tmdbId,omitempty"`
	IsAfrican         bool             `json:"isAfrican,omitempty"`
	IsLocalOrigin     bool             `json:"isLocalOrigin,omitempty"`
	OriginCountry     string           `json:"originCountry,omitempty"`
	IsNetflix         bool             `json:"isNetflix,omitempty"`
	IsNetflixTopRated bool             `json:"isNetflixTopRated,omitempty"`
	Sources         []MediaSourceDTO `json:"sources"`
}

func (s *Server) HandleHealth(w http.ResponseWriter, r *http.Request) {
	pgStatus := "ok"
	if err := s.Pool.Ping(r.Context()); err != nil {
		pgStatus = "error: " + err.Error()
	}
	var channelCount, mediaCount, hiddenEpisodesCount int
	_ = s.Pool.QueryRow(r.Context(), `SELECT COUNT(*) FROM live_channels WHERE is_alive = TRUE AND admin_disabled = FALSE`).Scan(&channelCount)
	_ = s.Pool.QueryRow(r.Context(), `SELECT COUNT(*) FROM media_items WHERE is_active = TRUE AND admin_disabled = FALSE`).Scan(&mediaCount)
	_ = s.Pool.QueryRow(r.Context(), `SELECT COUNT(*) FROM episode_health WHERE admin_disabled = FALSE AND (is_hidden = TRUE OR health_status IN ('offline', 'deleted') OR deleted_at IS NOT NULL)`).Scan(&hiddenEpisodesCount)

	traktID, _, _ := s.GetTraktCreds()

	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":                  pgStatus == "ok",
		"postgres":            pgStatus,
		"cache":               s.Cache.BackendName(),
		"liveChannelsLoaded":  channelCount,
		"mediaItemsCount":     mediaCount,
		"hiddenEpisodesCount": hiddenEpisodesCount,
		"supabaseEnabled":     s.Cfg.SupabaseURL != "" || s.Cfg.SupabaseJWTSecret != "",
		"tmdbEnabled":        s.Cfg.TMDBAPIKey != "",
		"traktEnabled":       traktID != "",
		"traktOAuthEnabled":  traktID != "",
		"smtpEnabled":        s.Cfg.SMTPEnabled(),
	})
}

func (s *Server) HandleOTPRequest(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Email string `json:"email"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_json"})
		return
	}
	code, err := auth.GenerateAndStoreOTP(r.Context(), s.Cache, body.Email)
	if err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	norm := strings.ToLower(strings.TrimSpace(body.Email))
	if s.Cfg.SMTPEnabled() {
		if err := auth.SendOTPEmail(r.Context(), s.Cfg, norm, code); err != nil {
			log.Printf("[auth/otp] smtp send failed for %s: %v", norm, err)
			s.Cache.Delete(r.Context(), "otp:"+norm)
			auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": "email_delivery_failed"})
			return
		}
	} else {
		log.Printf("[auth/otp] SMTP not configured; login code for %s: %s (valid 10m)", norm, code)
	}
	resp := map[string]any{"ok": true, "message": "Login code sent"}
	if !s.Cfg.IsProd() {
		resp["devCode"] = code
	}
	auth.WriteJSON(w, http.StatusOK, resp)
}

func (s *Server) HandleOTPVerify(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Email       string `json:"email"`
		Code        string `json:"code"`
		DisplayName string `json:"displayName"`
		InviteToken string `json:"inviteToken"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_json"})
		return
	}
	if !auth.VerifyOTP(r.Context(), s.Cache, body.Email, body.Code) {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "invalid_or_expired_code"})
		return
	}
	email := strings.ToLower(strings.TrimSpace(body.Email))
	name := strings.TrimSpace(body.DisplayName)
	if name == "" {
		name = strings.Split(email, "@")[0]
	}
	user, err := s.upsertUserAndIssueCookie(r.Context(), w, requestPublicOrigin(r), email, name, "", "otp", "", body.InviteToken)
	if err != nil {
		statusCode := http.StatusInternalServerError
		if strings.Contains(err.Error(), "invite") {
			statusCode = http.StatusForbidden
		}
		auth.WriteJSON(w, statusCode, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "user": user})
}

func (s *Server) HandleSupabaseAuth(w http.ResponseWriter, r *http.Request) {
	var body struct {
		AccessToken string `json:"accessToken"`
		InviteToken string `json:"inviteToken"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_json"})
		return
	}
	ident, err := auth.VerifySupabaseToken(r.Context(), s.Cfg, body.AccessToken)
	if err != nil {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	user, err := s.upsertUserAndIssueCookie(r.Context(), w, requestPublicOrigin(r), ident.Email, ident.DisplayName, ident.AvatarURL, ident.Provider, ident.Sub, body.InviteToken)
	if err != nil {
		statusCode := http.StatusInternalServerError
		if strings.Contains(err.Error(), "invite") {
			statusCode = http.StatusForbidden
		}
		auth.WriteJSON(w, statusCode, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "user": user})
}

func (s *Server) upsertUserAndIssueCookie(ctx context.Context, w http.ResponseWriter, publicOrigin, email, displayName, avatarURL, provider, sub, inviteToken string) (*UserDTO, error) {
	role := "user"
	status := "pending"
	var inviterParam any = nil
	matchedInviteID, matchedInviterID, invErr := s.resolvePendingInviteForLogin(ctx, email, inviteToken)
	if invErr != nil {
		return nil, invErr
	}
	if matchedInviterID != "" {
		inviterParam = matchedInviterID
		status = "approved"
	}
	if s.Cfg.MasterAdminEmail != "" && strings.EqualFold(email, s.Cfg.MasterAdminEmail) {
		role = "admin"
		status = "approved"
	}

	var u UserDTO
	var created time.Time
	var isNew bool
	err := s.Pool.QueryRow(ctx, `
		INSERT INTO users (email, display_name, avatar_url, auth_provider, external_sub, role, status, invited_by_user_id)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8::uuid)
		ON CONFLICT (email) DO UPDATE SET
			display_name = CASE WHEN users.display_name = '' THEN EXCLUDED.display_name ELSE users.display_name END,
			avatar_url = CASE WHEN EXCLUDED.avatar_url <> '' THEN EXCLUDED.avatar_url ELSE users.avatar_url END,
			auth_provider = EXCLUDED.auth_provider,
			external_sub = CASE WHEN EXCLUDED.external_sub <> '' THEN EXCLUDED.external_sub ELSE users.external_sub END,
			invited_by_user_id = COALESCE(users.invited_by_user_id, EXCLUDED.invited_by_user_id),
			role = CASE WHEN EXCLUDED.role = 'admin' THEN 'admin' ELSE users.role END,
			status = CASE WHEN EXCLUDED.role = 'admin' OR EXCLUDED.status = 'approved' THEN 'approved' ELSE users.status END,
			updated_at = NOW()
		RETURNING id::text, email, COALESCE(username, ''), display_name, avatar_url, auth_provider, role, status, trakt_username, (trakt_access_token <> ''), created_at, (xmax = 0)
	`, email, displayName, avatarURL, provider, sub, role, status, inviterParam).Scan(
		&u.ID, &u.Email, &u.Username, &u.DisplayName, &u.AvatarURL, &u.AuthProvider, &u.Role, &u.Status, &u.TraktUsername, &u.TraktConnected, &created, &isNew,
	)
	if err != nil {
		return nil, err
	}
	if matchedInviteID != "" {
		s.markInviteAccepted(ctx, matchedInviteID, u.ID)
	}
	if isNew && u.Status == "pending" {
		s.notifyNewPendingAccount(ctx, publicOrigin, u.ID, u.Email, u.DisplayName, provider)
	}
	u.CreatedAt = created.UTC().Format(time.RFC3339)

	tok, err := auth.IssueSessionToken(s.Cfg.JWTSecret, u.ID, u.Email, u.Role, u.Status)
	if err != nil {
		return nil, err
	}
	auth.SetSessionCookies(w, tok, s.Cfg.IsProd())
	return &u, nil
}

func buildPendingAccountApprovalEmail(email, displayName, provider, approveURL, rejectURL string) (subject, textBody, htmlBody string) {
	namePart := strings.TrimSpace(displayName)
	if namePart == "" {
		namePart = "(no display name)"
	}
	provPart := strings.TrimSpace(provider)
	if provPart == "" {
		provPart = "email"
	}
	subject = fmt.Sprintf("New account awaiting approval: %s", email)

	var tb strings.Builder
	tb.WriteString("A new StreamOS account signed up and is waiting for admin approval.\n\n")
	tb.WriteString(fmt.Sprintf("Email: %s\nName: %s\nProvider: %s\n", email, namePart, provPart))
	if approveURL != "" {
		tb.WriteString(fmt.Sprintf("\nApprove Account Instantly (No Sign-In Required):\n%s\n", approveURL))
	}
	if rejectURL != "" {
		tb.WriteString(fmt.Sprintf("\nReject Account:\n%s\n", rejectURL))
	}
	tb.WriteString("\nYou can also manage approvals anytime in StreamOS -> Account -> Admin -> Users.\n")
	textBody = tb.String()

	approveBtnHTML := ""
	if approveURL != "" {
		approveBtnHTML += fmt.Sprintf(
			`<a href="%s" style="display:inline-block;padding:12px 22px;border-radius:999px;background:#1ce783;color:#06130c;font-weight:700;font-size:14px;text-decoration:none;margin-right:10px;">Approve Account</a>`,
			html.EscapeString(approveURL),
		)
	}
	if rejectURL != "" {
		approveBtnHTML += fmt.Sprintf(
			`<a href="%s" style="display:inline-block;padding:11px 18px;border-radius:999px;background:#26181a;border:1px solid #f87171;color:#fca5a5;font-weight:700;font-size:13px;text-decoration:none;">Reject</a>`,
			html.EscapeString(rejectURL),
		)
	}

	htmlBody = fmt.Sprintf(`<!doctype html>
<html>
<body style="margin:0;padding:24px;background:#090a0d;color:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <div style="max-width:520px;margin:0 auto;padding:24px;border-radius:16px;background:#12141c;border:1px solid #262936;">
    <div style="font-size:11px;font-weight:800;letter-spacing:0.08em;color:#7dd3fc;margin-bottom:10px;">NEW STREAMOS SIGNUP</div>
    <h2 style="margin:0 0 12px;font-size:20px;color:#ffffff;">Account Awaiting Approval</h2>
    <p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#cbd5e1;">A new user signed up on StreamOS and needs approval before they can stream.</p>
    <div style="padding:14px 16px;border-radius:10px;background:#0d0f15;border:1px solid #1f2430;margin-bottom:20px;font-size:13.5px;line-height:1.7;color:#e2e8f0;">
      <div><strong style="color:#94a3b8;">Email:</strong> %s</div>
      <div><strong style="color:#94a3b8;">Name:</strong> %s</div>
      <div><strong style="color:#94a3b8;">Provider:</strong> %s</div>
    </div>
    <div style="margin-bottom:18px;">%s</div>
    <p style="margin:0;font-size:12px;color:#94a3b8;">Links above expire in 7 days and do not require signing in to the admin console.</p>
  </div>
</body>
</html>`,
		html.EscapeString(email),
		html.EscapeString(namePart),
		html.EscapeString(provPart),
		approveBtnHTML,
	)
	return subject, textBody, htmlBody
}

func (s *Server) notifyNewPendingAccount(ctx context.Context, publicOrigin, userID, email, displayName, provider string) {
	if s.Pool == nil || s.Cache == nil || email == "" {
		return
	}
	dedupKey := fmt.Sprintf("admin:notif:dedup:pending_user_approval:%s:0:0", userID)
	if _, seen := s.Cache.Get(ctx, dedupKey); seen {
		return
	}
	s.Cache.Set(ctx, dedupKey, "1", 6*time.Hour)

	exp := time.Now().UTC().Add(adminQuickApproveTTL)
	approveURL := ""
	rejectURL := ""
	if tok := GenerateAdminApprovalToken(s.Cfg.JWTSecret, userID, "approve", exp); tok != "" {
		approveURL = BuildAdminQuickApproveURL(publicOrigin, tok)
	}
	if tok := GenerateAdminApprovalToken(s.Cfg.JWTSecret, userID, "reject", exp); tok != "" {
		rejectURL = BuildAdminQuickApproveURL(publicOrigin, tok)
	}

	title, textBody, htmlBody := buildPendingAccountApprovalEmail(email, displayName, provider, approveURL, rejectURL)
	_, _ = s.Pool.Exec(ctx, `
		INSERT INTO admin_notifications (kind, severity, title, message, media_item_id, season, episode)
		VALUES ('pending_user_approval', 'info', $1, $2, $3, 0, 0)
	`, title, textBody, userID)

	if s.Cfg.SMTPEnabled() && s.Cfg.MasterAdminEmail != "" {
		cfgCopy := s.Cfg
		toEmail := s.Cfg.MasterAdminEmail
		subj := "[StreamOS] " + title
		go func() {
			sendCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			if err := auth.SendHTMLNotificationEmail(sendCtx, cfgCopy, toEmail, subj, textBody, htmlBody); err != nil {
				log.Printf("[signup-notify] admin email failed for %s: %v", email, err)
			}
		}()
	}
}

func (s *Server) HandleAuthMe(w http.ResponseWriter, r *http.Request) {
	traktID, _, _ := s.GetTraktCreds()
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":                true,
			"authenticated":     false,
			"user":              nil,
			"supabaseEnabled":   s.Cfg.SupabaseURL != "" || s.Cfg.SupabaseJWTSecret != "",
			"supabaseUrl":       s.Cfg.SupabaseURL,
			"supabaseAnonKey":   s.Cfg.SupabaseAnonKey,
			"traktEnabled":      traktID != "",
			"traktOAuthEnabled": traktID != "",
		})
		return
	}

	var u UserDTO
	var created time.Time
	err := s.Pool.QueryRow(r.Context(), `
		SELECT id::text, email, COALESCE(username, ''), display_name, avatar_url, auth_provider, role, status, trakt_username, (trakt_access_token <> ''), created_at
		FROM users WHERE id::text = $1
	`, claims.UserID).Scan(
		&u.ID, &u.Email, &u.Username, &u.DisplayName, &u.AvatarURL, &u.AuthProvider, &u.Role, &u.Status, &u.TraktUsername, &u.TraktConnected, &created,
	)
	if err != nil {
		auth.ClearSessionCookies(w, s.Cfg.IsProd())
		auth.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":                true,
			"authenticated":     false,
			"user":              nil,
			"traktEnabled":      traktID != "",
			"traktOAuthEnabled": traktID != "",
		})
		return
	}
	u.CreatedAt = created.UTC().Format(time.RFC3339)

	// Self-heal master admin role/status on active sessions so existing tabs promote cleanly without re-login.
	if s.Cfg.MasterAdminEmail != "" && strings.EqualFold(u.Email, s.Cfg.MasterAdminEmail) && (u.Role != "admin" || u.Status != "approved") {
		if _, uErr := s.Pool.Exec(r.Context(), `UPDATE users SET role = 'admin', status = 'approved', updated_at = NOW() WHERE id::text = $1`, u.ID); uErr == nil {
			u.Role = "admin"
			u.Status = "approved"
		}
	}

	// Refresh stateless JWT cookie if admin approved/changed role since token was issued,
	// or heal a missing CSRF cookie for an existing session.
	csrfToken := ""
	if c, cErr := r.Cookie(auth.CSRFCookieName); cErr == nil && strings.TrimSpace(c.Value) != "" {
		csrfToken = c.Value
	}
	if u.Status != claims.Status || u.Role != claims.Role {
		if tok, err := auth.IssueSessionToken(s.Cfg.JWTSecret, u.ID, u.Email, u.Role, u.Status); err == nil {
			auth.SetSessionCookies(w, tok, s.Cfg.IsProd())
			csrfToken = ""
		}
	}
	if csrfToken == "" {
		csrfToken = auth.RandomTokenHex(16)
		auth.SetCSRFCookie(w, csrfToken, s.Cfg.IsProd())
	}

	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":                true,
		"authenticated":     true,
		"user":              u,
		"csrfToken":         csrfToken,
		"supabaseEnabled":   s.Cfg.SupabaseURL != "" || s.Cfg.SupabaseJWTSecret != "",
		"supabaseUrl":       s.Cfg.SupabaseURL,
		"supabaseAnonKey":   s.Cfg.SupabaseAnonKey,
		"traktEnabled":      traktID != "",
		"traktOAuthEnabled": traktID != "",
	})
}

func (s *Server) HandleLogout(w http.ResponseWriter, r *http.Request) {
	auth.ClearSessionCookies(w, s.Cfg.IsProd())
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) HandleProfileUpdate(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	var body struct {
		DisplayName   string  `json:"displayName"`
		TraktUsername string  `json:"traktUsername"`
		Username      *string `json:"username"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_json"})
		return
	}
	updateUsername := false
	cleanUsername := ""
	if body.Username != nil {
		normUser, uErr := NormalizeStreamOSUsername(*body.Username)
		if uErr != nil {
			auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": uErr.Error()})
			return
		}
		updateUsername = true
		cleanUsername = normUser
	}
	var u UserDTO
	var created time.Time
	err := s.Pool.QueryRow(r.Context(), `
		UPDATE users SET
			display_name = CASE WHEN $2 <> '' THEN $2 ELSE display_name END,
			trakt_username = $3,
			username = CASE WHEN $4 THEN $5 ELSE username END,
			updated_at = NOW()
		WHERE id::text = $1
		RETURNING id::text, email, COALESCE(username, ''), display_name, avatar_url, auth_provider, role, status, trakt_username, (trakt_access_token <> ''), created_at
	`, claims.UserID, strings.TrimSpace(body.DisplayName), strings.TrimSpace(body.TraktUsername), updateUsername, cleanUsername).Scan(
		&u.ID, &u.Email, &u.Username, &u.DisplayName, &u.AvatarURL, &u.AuthProvider, &u.Role, &u.Status, &u.TraktUsername, &u.TraktConnected, &created,
	)
	if err != nil {
		errLow := strings.ToLower(err.Error())
		if strings.Contains(errLow, "idx_users_username_lower") || strings.Contains(errLow, "23505") || strings.Contains(errLow, "duplicate key") {
			auth.WriteJSON(w, http.StatusConflict, map[string]any{"ok": false, "error": "That StreamOS username is already taken."})
			return
		}
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	u.CreatedAt = created.UTC().Format(time.RFC3339)
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "user": u})
}

func (s *Server) HandleCatalog(w http.ResponseWriter, r *http.Request) {
	cat := strings.TrimSpace(r.URL.Query().Get("category"))
	origin := strings.TrimSpace(r.URL.Query().Get("origin"))
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	playableOnly := r.URL.Query().Get("playableOnly") != "false"

	cacheKey := "catalog:v3:" + cat + ":" + origin + ":" + q + ":" + strconv.FormatBool(playableOnly)
	if raw, ok := s.Cache.Get(r.Context(), cacheKey); ok {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(raw))
		return
	}

	items, err := s.queryCatalog(r.Context(), cat, origin, q, playableOnly)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	payload, _ := json.Marshal(map[string]any{"ok": true, "items": items})
	s.Cache.Set(r.Context(), cacheKey, string(payload), 2*time.Minute)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}

func compactSearchToken(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(s)) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func (s *Server) queryCatalog(ctx context.Context, cat, origin, q string, playableOnly bool) ([]MediaItemDTO, error) {
	normQ := compactSearchToken(q)
	rows, err := s.Pool.Query(ctx, `
		SELECT m.id, m.title, m.type, m.category, m.format, m.origin, m.provider, m.detail_url,
		       m.badge, m.genres, m.rating, m.year, m.seasons_count, m.episodes_count, m.duration,
		       m.studio, m.quality, m.description, m.poster_url, m.backdrop_url, m.ambient_color,
		       m.trending_score, m.priority_tags, COALESCE(m.latest_episode, 0), m.latest_release_at, COALESCE(m.tmdb_id, 0),
		       COALESCE(m.is_african, FALSE), COALESCE(m.is_local_origin, FALSE), COALESCE(m.origin_country, ''),
		       COALESCE(m.is_netflix, FALSE), COALESCE(m.is_netflix_top_rated, FALSE),
		       COALESCE(m.release_date, ''), COALESCE(m.availability_status, 'available')
		FROM media_items m
		WHERE m.is_active = TRUE
		  AND m.admin_disabled = FALSE
		  AND ($1 = '' OR LOWER(m.category) = LOWER($1))
		  AND ($2 = '' OR LOWER(m.origin) = LOWER($2))
		  AND (
		    $3 = ''
		    OR m.title ILIKE '%' || $3 || '%'
		    OR array_to_string(m.genres, ',') ILIKE '%' || $3 || '%'
		    OR m.studio ILIKE '%' || $3 || '%'
		    OR m.badge ILIKE '%' || $3 || '%'
		    OR ($5 <> '' AND regexp_replace(LOWER(m.title), '[^a-z0-9]+', '', 'g') LIKE '%' || $5 || '%')
		  )
		  AND ($4 = FALSE OR m.availability_status = 'coming_soon' OR m.detail_url <> '' OR EXISTS (SELECT 1 FROM media_sources s WHERE s.media_item_id = m.id AND s.is_active = TRUE))
		ORDER BY m.trending_score DESC, m.latest_release_at DESC NULLS LAST, m.updated_at DESC, m.title ASC
		LIMIT 600
	`, cat, origin, q, playableOnly, normQ)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	nowUTC := time.Now().UTC()
	var items []MediaItemDTO
	itemIndex := make(map[string]int)
	itemIDs := make([]string, 0, 128)
	for rows.Next() {
		var it MediaItemDTO
		var relAt *time.Time
		if err := rows.Scan(
			&it.ID, &it.Title, &it.Type, &it.Category, &it.Format, &it.Origin, &it.Provider, &it.DetailURL,
			&it.Badge, &it.Genres, &it.Rating, &it.Year, &it.SeasonsCount, &it.EpisodesCount, &it.Duration,
			&it.Studio, &it.Quality, &it.Desc, &it.Poster, &it.Backdrop, &it.Ambient, &it.TrendingScore,
			&it.PriorityTags, &it.LatestEpisode, &relAt, &it.TMDBID,
			&it.IsAfrican, &it.IsLocalOrigin, &it.OriginCountry, &it.IsNetflix, &it.IsNetflixTopRated,
			&it.ReleaseDate, &it.AvailabilityStatus,
		); err != nil {
			continue
		}
		if relAt != nil {
			it.LatestReleaseAt = relAt.UTC().Format(time.RFC3339)
		}
		it.IsComingSoon = it.AvailabilityStatus == "coming_soon" || IsDateUnreleased(it.ReleaseDate, nowUTC)
		if it.IsComingSoon {
			it.AvailabilityStatus = "coming_soon"
			it.Badge = "COMING SOON"
		}
		it.Sources = []MediaSourceDTO{}
		itemIndex[it.ID] = len(items)
		itemIDs = append(itemIDs, it.ID)
		items = append(items, it)
	}

	if len(items) > 0 {
		srcRows, err := s.Pool.Query(ctx, `
			SELECT id::text, media_item_id, season, episode, episode_title, source_type, url, label, quality
			FROM media_sources
			WHERE is_active = TRUE AND media_item_id = ANY($1)
			ORDER BY season ASC, episode ASC, created_at ASC
		`, itemIDs)
		if err == nil {
			defer srcRows.Close()
			for srcRows.Next() {
				var src MediaSourceDTO
				if err := srcRows.Scan(&src.ID, &src.MediaItemID, &src.Season, &src.Episode, &src.EpisodeTitle, &src.SourceType, &src.URL, &src.Label, &src.Quality); err == nil {
					if idx, ok := itemIndex[src.MediaItemID]; ok {
						items[idx].Sources = append(items[idx].Sources, src)
					}
				}
			}
		}
	}
	items = ConsolidateCatalogSeries(items)
	if q == "" {
		items = BalanceAnimeProviders(items)
	}
	return items, nil
}

func animeProviderBucket(it MediaItemDTO) string {
	switch strings.ToLower(strings.TrimSpace(it.Provider)) {
	case "ah", "ha":
		return "ah"
	case "ld", "ax":
		return "ld"
	}
	switch strings.ToLower(strings.TrimSpace(it.Studio)) {
	case "animeheaven", "hianime":
		return "ah"
	case "luciferdonghua", "animexin":
		return "ld"
	}
	return ""
}

// BalanceAnimeProviders enforces a 75/25 (3:1 AnimeHeaven / LuciferDonghua) cadence across anime positions
// while preserving each provider's internal ranking and keeping non-provider titles in place.
func BalanceAnimeProviders(items []MediaItemDTO) []MediaItemDTO {
	if len(items) <= 1 {
		return items
	}
	var ahQueue, ldQueue []MediaItemDTO
	for _, it := range items {
		switch animeProviderBucket(it) {
		case "ah":
			ahQueue = append(ahQueue, it)
		case "ld":
			ldQueue = append(ldQueue, it)
		}
	}
	if len(ahQueue) == 0 || len(ldQueue) == 0 {
		return items
	}

	pattern := [4]string{"ah", "ah", "ah", "ld"}
	ahIdx, ldIdx, patIdx := 0, 0, 0
	out := make([]MediaItemDTO, len(items))
	for i, it := range items {
		if animeProviderBucket(it) == "" {
			out[i] = it
			continue
		}
		want := pattern[patIdx%len(pattern)]
		patIdx++
		if want == "ah" {
			if ahIdx < len(ahQueue) {
				out[i] = ahQueue[ahIdx]
				ahIdx++
			} else if ldIdx < len(ldQueue) {
				out[i] = ldQueue[ldIdx]
				ldIdx++
			}
		} else {
			if ldIdx < len(ldQueue) {
				out[i] = ldQueue[ldIdx]
				ldIdx++
			} else if ahIdx < len(ahQueue) {
				out[i] = ahQueue[ahIdx]
				ahIdx++
			}
		}
	}
	return out
}

func mergeFallbackMetadataIntoPrivate(priv *MediaItemDTO, fallback MediaItemDTO) {
	if priv == nil {
		return
	}
	if strings.TrimSpace(priv.Poster) == "" && strings.TrimSpace(fallback.Poster) != "" {
		priv.Poster = fallback.Poster
	}
	if strings.TrimSpace(priv.Backdrop) == "" && strings.TrimSpace(fallback.Backdrop) != "" {
		priv.Backdrop = fallback.Backdrop
	}
	if strings.TrimSpace(priv.Desc) == "" && strings.TrimSpace(fallback.Desc) != "" {
		priv.Desc = fallback.Desc
	}
	if len(priv.Genres) == 0 && len(fallback.Genres) > 0 {
		priv.Genres = fallback.Genres
	}
	if priv.Year <= 0 && fallback.Year > 0 {
		priv.Year = fallback.Year
	}
	if priv.TMDBID <= 0 && fallback.TMDBID > 0 {
		priv.TMDBID = fallback.TMDBID
	}
}

func (s *Server) tryRespondPrivateCatalogMatch(
	w http.ResponseWriter,
	r *http.Request,
	userID string,
	lookupTitle string,
	lookupFormat string,
	allowDirect bool,
	fallbackMeta *MediaItemDTO,
) bool {
	if userID == "" || strings.TrimSpace(lookupTitle) == "" {
		return false
	}
	matched, found := s.resolveUserPrivateVODMatch(r.Context(), userID, lookupTitle, lookupFormat, allowDirect)
	if !found || matched == nil || matched.ID == "" {
		return false
	}
	privItem, privSeasons, privPool, tmdbHint, pOk := s.loadPrivateCatalogDetail(r.Context(), userID, matched.ID, allowDirect)
	if !pOk {
		return false
	}
	if fallbackMeta != nil {
		mergeFallbackMetadataIntoPrivate(&privItem, *fallbackMeta)
		if tmdbHint <= 0 && fallbackMeta.TMDBID > 0 {
			tmdbHint = fallbackMeta.TMDBID
		}
	}
	resp := map[string]any{"ok": true, "item": privItem}
	if len(privSeasons) > 0 {
		resp["seasons"] = privSeasons
	}
	allActive := s.loadActiveCatalogItemsForFranchise(r.Context())
	relMovies, mergedRelated, nextEp := s.buildPersonalizedDetailRelations(
		r.Context(), userID, privItem, 0, tmdbHint, map[string]bool{privItem.ID: true}, nil, append(privPool, allActive...),
	)
	if len(relMovies) > 0 {
		resp["relatedMovies"] = relMovies
	}
	if len(mergedRelated) > 0 {
		resp["relatedItems"] = mergedRelated
	}
	if nextEp != nil {
		resp["nextEpisode"] = nextEp
	}
	auth.WriteJSON(w, http.StatusOK, resp)
	return true
}

func (s *Server) HandleCatalogDetail(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	claims, ok := auth.ClaimsFromContext(r.Context())
	isAdmin := ok && claims.Role == "admin" && claims.Status == "approved"
	var it MediaItemDTO
	var relAt *time.Time
	var traktID int
	err := s.Pool.QueryRow(r.Context(), `
		SELECT id, title, type, category, format, origin, provider, detail_url,
		       badge, genres, rating, year, seasons_count, episodes_count, duration,
		       studio, quality, description, poster_url, backdrop_url, ambient_color, trending_score,
		       priority_tags, COALESCE(latest_episode, 0), latest_release_at, COALESCE(trakt_id, 0), COALESCE(tmdb_id, 0),
		       COALESCE(is_african, FALSE), COALESCE(is_local_origin, FALSE), COALESCE(origin_country, ''),
		       COALESCE(is_netflix, FALSE), COALESCE(is_netflix_top_rated, FALSE),
		       COALESCE(release_date, ''), COALESCE(availability_status, 'available')
		FROM media_items
		WHERE id = $1
		  AND ($2 = TRUE OR (is_active = TRUE AND admin_disabled = FALSE))
	`, id, isAdmin).Scan(
		&it.ID, &it.Title, &it.Type, &it.Category, &it.Format, &it.Origin, &it.Provider, &it.DetailURL,
		&it.Badge, &it.Genres, &it.Rating, &it.Year, &it.SeasonsCount, &it.EpisodesCount, &it.Duration,
		&it.Studio, &it.Quality, &it.Desc, &it.Poster, &it.Backdrop, &it.Ambient, &it.TrendingScore,
		&it.PriorityTags, &it.LatestEpisode, &relAt, &traktID, &it.TMDBID,
		&it.IsAfrican, &it.IsLocalOrigin, &it.OriginCountry, &it.IsNetflix, &it.IsNetflixTopRated,
		&it.ReleaseDate, &it.AvailabilityStatus,
	)
	if err != nil {
		var resolved bool
		if !isAdmin && s.AnimeEngine != nil {
			if prov, detailURL, validID := animeengine.DetailURLFromMediaID(id); validID {
				detCtx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
				details, dErr := s.AnimeEngine.LoadShowDetails(detCtx, prov, detailURL)
				cancel()
				if dErr == nil && details != nil && len(details.Episodes) > 0 {
					isMov := animeengine.LooksLikeMovieTitle(details.Title) || strings.Contains(strings.ToLower(details.Genre), "movie")
					itemType := "series"
					if isMov {
						itemType = "movie"
						if mk := animeengine.MovieMatchKey(details.Title); mk != "" {
							if canonical, dup := s.loadActiveMoviesMap(r.Context())[mk]; dup && canonical.ID != "" {
								it = canonical
								resolved = true
							}
						}
					}
					if !resolved {
						upserted, uErr := s.upsertVerifiedAnimeShow(r.Context(), animeengine.CatalogItem{
							ID:        id,
							Provider:  prov,
							Type:      itemType,
							Title:     details.Title,
							Genre:     details.Genre,
							Rating:    details.Rating,
							Desc:      details.Desc,
							Poster:    details.Poster,
							Banner:    details.Banner,
							DetailURL: detailURL,
						}, details)
						if uErr == nil {
							it = upserted
							resolved = true
						}
					}
				}
			}
		}
		if !resolved && ok && claims.UserID != "" && (strings.HasPrefix(id, "viu_") || strings.HasPrefix(id, "iptv_")) {
			allowDirect := r.URL.Query().Get("direct") == "1" || strings.Contains(strings.ToLower(r.UserAgent()), "streamos")
			if privItem, privSeasons, privPool, tmdbHint, pOk := s.loadPrivateCatalogDetail(r.Context(), claims.UserID, id, allowDirect); pOk {
				resp := map[string]any{"ok": true, "item": privItem}
				if len(privSeasons) > 0 {
					resp["seasons"] = privSeasons
				}
				allActive := s.loadActiveCatalogItemsForFranchise(r.Context())
				relMovies, mergedRelated, nextEp := s.buildPersonalizedDetailRelations(
					r.Context(), claims.UserID, privItem, 0, tmdbHint, map[string]bool{privItem.ID: true}, nil, append(privPool, allActive...),
				)
				if len(relMovies) > 0 {
					resp["relatedMovies"] = relMovies
				}
				if len(mergedRelated) > 0 {
					resp["relatedItems"] = mergedRelated
				}
				if nextEp != nil {
					resp["nextEpisode"] = nextEp
				}
				auth.WriteJSON(w, http.StatusOK, resp)
				return
			}
		}
		if !resolved && (strings.HasPrefix(id, "tmdb_") || strings.HasPrefix(id, "trakt_")) {
			titleHint := strings.TrimSpace(r.URL.Query().Get("title"))
			formatHint := strings.TrimSpace(r.URL.Query().Get("format"))
			tmdbHint, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("tmdbId")))
			allowDirect := r.URL.Query().Get("direct") == "1" || strings.Contains(strings.ToLower(r.UserAgent()), "streamos")

			var freeItem MediaItemDTO
			var freeSeasons []SeasonGroupDTO
			var freeRelated []MediaItemDTO
			var freeLoaded bool

			if ok && claims.UserID != "" {
				lookupTitle := titleHint
				lookupFormat := formatHint
				if lookupTitle == "" {
					freeItem, freeSeasons, freeRelated, freeLoaded = s.loadFreeCatalogDetail(r.Context(), id, titleHint, formatHint, tmdbHint)
					if freeLoaded {
						lookupTitle = freeItem.Title
						lookupFormat = freeItem.Format
					}
				}
				var metaPtr *MediaItemDTO
				if freeLoaded {
					metaPtr = &freeItem
				}
				if s.tryRespondPrivateCatalogMatch(w, r, claims.UserID, lookupTitle, lookupFormat, allowDirect, metaPtr) {
					return
				}
			}

			if !freeLoaded {
				freeItem, freeSeasons, freeRelated, freeLoaded = s.loadFreeCatalogDetail(r.Context(), id, titleHint, formatHint, tmdbHint)
			}
			if freeLoaded {
				if animeMatch, aOk := s.resolveAnimeCatalogFallback(r.Context(), freeItem); aOk {
					it = animeMatch
					resolved = true
				} else {
					resp := map[string]any{"ok": true, "item": freeItem}
					if len(freeSeasons) > 0 {
						resp["seasons"] = freeSeasons
					}
					if len(freeRelated) > 0 {
						resp["relatedItems"] = freeRelated
					}
					auth.WriteJSON(w, http.StatusOK, resp)
					return
				}
			}
		}
		if !resolved {
			auth.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "not_found"})
			return
		}
	}
	if ok && claims.UserID != "" && (strings.EqualFold(it.Provider, "cinehd") || strings.EqualFold(it.Provider, "trakt_preview")) {
		allowDirect := r.URL.Query().Get("direct") == "1" || strings.Contains(strings.ToLower(r.UserAgent()), "streamos")
		if s.tryRespondPrivateCatalogMatch(w, r, claims.UserID, it.Title, it.Format, allowDirect, &it) {
			return
		}
	}
	if strings.EqualFold(it.Provider, "cinehd") || strings.EqualFold(it.Provider, "trakt_preview") {
		if animeMatch, aOk := s.resolveAnimeCatalogFallback(r.Context(), it); aOk {
			it = animeMatch
		}
	}
	if relAt != nil {
		it.LatestReleaseAt = relAt.UTC().Format(time.RFC3339)
	}
	it.IsComingSoon = it.AvailabilityStatus == "coming_soon" || IsDateUnreleased(it.ReleaseDate, time.Now().UTC())
	if it.IsComingSoon {
		it.AvailabilityStatus = "coming_soon"
		it.Badge = "COMING SOON"
	}
	if it.Format != "movie" && animeengine.LooksLikeMovieTitle(it.Title) {
		it = normalizeMovieItem(it)
	}
	it.Sources = []MediaSourceDTO{}
	srcRows, err := s.Pool.Query(r.Context(), `
		SELECT id::text, media_item_id, season, episode, episode_title, source_type, url, label, quality
		FROM media_sources
		WHERE media_item_id = $1 AND is_active = TRUE
		ORDER BY season ASC, episode ASC
	`, it.ID)
	if err == nil {
		defer srcRows.Close()
		for srcRows.Next() {
			var src MediaSourceDTO
			if err := srcRows.Scan(&src.ID, &src.MediaItemID, &src.Season, &src.Episode, &src.EpisodeTitle, &src.SourceType, &src.URL, &src.Label, &src.Quality); err == nil {
				it.Sources = append(it.Sources, src)
			}
		}
	}

	go func(item MediaItemDTO) {
		bgCtx, bgCancel := context.WithTimeout(context.Background(), 6*time.Second)
		defer bgCancel()
		s.ensureFranchiseSiblingsIndexed(bgCtx, item)
	}(it)

	resp := map[string]any{"ok": true, "item": it}
	seasonMemberIDs := map[string]bool{it.ID: true}
	seasons, hiddenEps := s.buildSeasonGroupsAndHidden(r.Context(), it)
	if len(seasons) == 0 && it.Provider == "cinehd" && it.Format != "movie" && it.TMDBID > 0 {
		if tKey := strings.TrimSpace(s.Cfg.TMDBAPIKey); tKey != "" {
			detCtx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
			det, dErr := metadata.FetchTMDBDetails(detCtx, tKey, "series", it.TMDBID)
			cancel()
			if dErr == nil && det != nil {
				seasons = s.buildTMDBSeasonGroups(r.Context(), it.ID, det)
			}
		}
	}
	for _, sg := range seasons {
		if sg.MediaItemID != "" {
			seasonMemberIDs[sg.MediaItemID] = true
		}
	}
	if len(seasons) > 0 {
		resp["seasons"] = seasons
	}
	if len(hiddenEps) > 0 {
		resp["hiddenEpisodes"] = hiddenEps
		filteredSources := make([]MediaSourceDTO, 0, len(it.Sources))
		hiddenSet := make(map[string]bool, len(hiddenEps))
		for _, h := range hiddenEps {
			if h.MediaItemID == it.ID {
				hiddenSet[fmt.Sprintf("%d:%d", h.Season, h.Episode)] = true
			}
		}
		for _, src := range it.Sources {
			if !hiddenSet[fmt.Sprintf("%d:%d", max(1, src.Season), src.Episode)] {
				filteredSources = append(filteredSources, src)
			}
		}
		it.Sources = filteredSources
	}

	if strings.TrimSpace(it.Desc) == "" {
		ovCtx, ovCancel := context.WithTimeout(r.Context(), 1500*time.Millisecond)
		ov, still, ovYear := s.resolveVodOverview(ovCtx, resolvedMediaRefs{
			MediaID: it.ID,
			Title:   it.Title,
			Format:  it.Format,
			Origin:  it.Origin,
			Year:    it.Year,
			TraktID: traktID,
		})
		ovCancel()
		if ov != "" {
			it.Desc = ov
			if strings.TrimSpace(it.Backdrop) == "" && still != "" {
				it.Backdrop = still
			}
			if it.Year <= 0 && ovYear > 0 {
				it.Year = ovYear
			}
			if s.Pool != nil {
				_, _ = s.Pool.Exec(r.Context(), `UPDATE media_items SET description = $2 WHERE id = $1 AND COALESCE(description, '') = ''`, it.ID, ov)
			}
		}
	}

	allActive := s.loadActiveCatalogItemsForFranchise(r.Context())
	relatedMovies, sisterTitles := BuildFranchiseRelations(it, seasonMemberIDs, allActive)
	userID := ""
	if ok {
		userID = claims.UserID
	}
	relCtx, relCancel := context.WithTimeout(r.Context(), 1500*time.Millisecond)
	relMovies, mergedRelated, nextEp := s.buildPersonalizedDetailRelations(
		relCtx, userID, it, traktID, 0, seasonMemberIDs, sisterTitles, allActive,
	)
	relCancel()
	if len(relatedMovies) == 0 && len(relMovies) > 0 {
		relatedMovies = relMovies
	}
	if len(relatedMovies) > 0 {
		resp["relatedMovies"] = relatedMovies
	}
	if len(mergedRelated) > 0 {
		resp["relatedItems"] = mergedRelated
	}
	if nextEp != nil {
		resp["nextEpisode"] = nextEp
	}

	if it.Format != "movie" && !animeengine.IsSpecialTitle(it.Title) {
		if len(seasons) > 1 || animeengine.InferSeasonInfo(it.Title, "", 1).Season > 1 {
			if cleanName := animeengine.CanonicalSeriesTitle(it.Title); cleanName != "" {
				it.Title = cleanName
			}
		}
		if len(seasons) > it.SeasonsCount {
			it.SeasonsCount = len(seasons)
		}
	}
	resp["item"] = it
	auth.WriteJSON(w, http.StatusOK, resp)
}

func (s *Server) HandleAnimeCatalog(w http.ResponseWriter, r *http.Request) {
	force := r.URL.Query().Get("refresh") == "1"
	res := s.AnimeEngine.LoadCatalog(r.Context(), force)
	status := http.StatusOK
	if !res.Ok {
		status = http.StatusBadGateway
	}
	auth.WriteJSON(w, status, res)
}

func (s *Server) HandleAnimeSearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("q")
	res := s.AnimeEngine.SearchCatalog(r.Context(), q)
	if res.Ok && len(res.Items) > 0 {
		res.Items = s.VerifyAndCleanAnimeSearch(r.Context(), res.Items)
	}
	auth.WriteJSON(w, http.StatusOK, res)
}

func (s *Server) HandleAnimeDetails(w http.ResponseWriter, r *http.Request) {
	provider := r.URL.Query().Get("provider")
	detailURL := r.URL.Query().Get("url")
	details, err := s.AnimeEngine.LoadShowDetails(r.Context(), provider, detailURL)
	if err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	s.filterVisibleAnimeDetails(r.Context(), details)
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "details": details})
}

func (s *Server) HandleAnimeStream(w http.ResponseWriter, r *http.Request) {
	provider := r.URL.Query().Get("provider")
	target := r.URL.Query().Get("target")
	referer := r.URL.Query().Get("referer")
	mediaID := strings.TrimSpace(r.URL.Query().Get("mediaId"))
	seasonNum, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("season")))
	epNum, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("episode")))
	epTitle := strings.TrimSpace(r.URL.Query().Get("episodeTitle"))
	showTitle := strings.TrimSpace(r.URL.Query().Get("showTitle"))

	if (mediaID == "" || showTitle == "" || s.Pool != nil) && (mediaID != "" || referer != "") && s.Pool != nil {
		var dbID, dbTitle string
		_ = s.Pool.QueryRow(r.Context(), `
			SELECT id, title FROM media_items
			WHERE ($1 <> '' AND id = $1) OR ($2 <> '' AND detail_url = $2)
			LIMIT 1
		`, mediaID, referer).Scan(&dbID, &dbTitle)
		if mediaID == "" {
			mediaID = dbID
		}
		if dbTitle != "" {
			if showTitle == "" || (animeengine.BaseSeriesKey(showTitle) == animeengine.BaseSeriesKey(dbTitle) && len(dbTitle) > len(showTitle)) {
				showTitle = dbTitle
			}
		}
	}
	if epNum > 0 && seasonNum <= 0 {
		seasonNum = animeengine.InferSeasonInfo(showTitle, epTitle, 1).Season
	}

	stream, err := s.AnimeEngine.ResolveEpisodeStreamDetailed(r.Context(), provider, target, referer, showTitle, seasonNum, epNum, epTitle, s.sportsProxySecret())
	if err != nil {
		// Single user stream failures/timeouts must not hide or strike an episode for all users.
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	if mediaID != "" && epNum > 0 {
		s.recordEpisodeOnline(r.Context(), mediaID, seasonNum, epNum)
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "stream": stream})
}

func (s *Server) ensureSportsEngine() *sportsengine.Engine {
	if s.SportsEngine != nil {
		return s.SportsEngine
	}
	return sportsengine.NewEngine(s.Cache, nil)
}

func (s *Server) HandleSportsReplays(w http.ResponseWriter, r *http.Request) {
	force := r.URL.Query().Get("refresh") == "1"
	if force && s.Cache != nil {
		if _, cool := s.Cache.Get(r.Context(), "sports:replays:refresh_cooldown"); cool {
			force = false
		} else {
			s.Cache.Set(r.Context(), "sports:replays:refresh_cooldown", "1", 90*time.Second)
		}
	}
	league := r.URL.Query().Get("league")
	q := r.URL.Query().Get("q")
	limit, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("limit")))
	if limit <= 0 || limit > 120 {
		limit = 60
	}

	res := s.ensureSportsEngine().LoadReplays(r.Context(), force)
	filtered := sportsengine.FilterReplays(res, league, q, limit)
	if len(filtered.Fixtures) > 0 || len(filtered.UpcomingFixtures) > 0 {
		allowNativeDirect := r.URL.Query().Get("direct") == "1" || strings.Contains(strings.ToLower(r.UserAgent()), "streamos")
		availChannels := s.loadUserOrPublicLiveChannels(r.Context(), allowNativeDirect)
		if len(availChannels) > 0 {
			for i := range filtered.Fixtures {
				filtered.Fixtures[i].MatchedChannels = MatchFixtureToBroadcastChannels(filtered.Fixtures[i], availChannels)
			}
			for i := range filtered.UpcomingFixtures {
				filtered.UpcomingFixtures[i].MatchedChannels = MatchFixtureToBroadcastChannels(filtered.UpcomingFixtures[i], availChannels)
			}
		}
	}
	status := http.StatusOK
	if !filtered.Ok {
		status = http.StatusBadGateway
	}
	auth.WriteJSON(w, status, filtered)
}

func (s *Server) HandleSportsHighlights(w http.ResponseWriter, r *http.Request) {
	force := r.URL.Query().Get("refresh") == "1"
	if force && s.Cache != nil {
		if _, cool := s.Cache.Get(r.Context(), "sports:replays:refresh_cooldown"); cool {
			force = false
		} else {
			s.Cache.Set(r.Context(), "sports:replays:refresh_cooldown", "1", 90*time.Second)
		}
	}
	league := r.URL.Query().Get("league")
	q := r.URL.Query().Get("q")
	limit, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("limit")))
	if limit <= 0 || limit > 60 {
		limit = 30
	}

	res := s.ensureSportsEngine().LoadReplays(r.Context(), force)
	filtered := sportsengine.FilterReplays(res, league, q, limit)
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":         filtered.Ok,
		"highlights": filtered.Highlights,
		"leagues":    filtered.Leagues,
		"updatedAt":  filtered.UpdatedAt,
		"error":      filtered.Error,
	})
}

func (s *Server) sportsProxySecret() string {
	if s.Cfg.JWTSecret != "" {
		return s.Cfg.JWTSecret
	}
	s.proxySecretOnce.Do(func() {
		buf := make([]byte, 32)
		_, _ = rand.Read(buf)
		s.proxySecretVal = hex.EncodeToString(buf)
	})
	return s.proxySecretVal
}

func (s *Server) HandleSportsReplayStream(w http.ResponseWriter, r *http.Request) {
	targetURL := strings.TrimSpace(r.URL.Query().Get("url"))
	if targetURL == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "missing_url"})
		return
	}
	res := s.ensureSportsEngine().ResolveReplayStream(r.Context(), targetURL, s.sportsProxySecret())
	auth.WriteJSON(w, http.StatusOK, res)
}

func (s *Server) HandleSportsHighlightStream(w http.ResponseWriter, r *http.Request) {
	videoID := strings.TrimSpace(r.URL.Query().Get("videoId"))
	if videoID == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "missing_video_id"})
		return
	}
	res := s.ensureSportsEngine().ResolveHighlightStream(r.Context(), videoID, s.sportsProxySecret())
	auth.WriteJSON(w, http.StatusOK, res)
}

func (s *Server) HandleHistoryProgress(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	var body struct {
		MediaItemID     string `json:"mediaItemId"`
		ChannelID       string `json:"channelId"`
		Season          int    `json:"season"`
		Episode         int    `json:"episode"`
		ProgressSeconds int    `json:"progressSeconds"`
		DurationSeconds int    `json:"durationSeconds"`
		ProgressPct     int    `json:"progressPct"`
		Action          string `json:"action"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_json"})
		return
	}
	if body.ChannelID != "" {
		_, _ = s.Pool.Exec(r.Context(), `
			INSERT INTO channel_watch_history (user_id, channel_id, watch_count, last_watched_at)
			VALUES ($1::uuid, $2, 1, NOW())
			ON CONFLICT (user_id, channel_id) DO UPDATE SET
				watch_count = channel_watch_history.watch_count + 1,
				last_watched_at = NOW()
		`, claims.UserID, body.ChannelID)
	}
	if body.MediaItemID != "" {
		if body.Season <= 0 {
			body.Season = 1
		}
		if body.Episode <= 0 {
			body.Episode = 1
		}
		completed := body.ProgressPct >= 95
		_, err := s.Pool.Exec(r.Context(), `
			INSERT INTO watch_history (
				user_id, media_item_id, channel_id, season, episode,
				progress_seconds, duration_seconds, progress_pct, completed, watch_count, last_watched_at
			) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, 1, NOW())
			ON CONFLICT (user_id, media_item_id, season, episode) DO UPDATE SET
				progress_seconds = EXCLUDED.progress_seconds,
				duration_seconds = GREATEST(watch_history.duration_seconds, EXCLUDED.duration_seconds),
				progress_pct = EXCLUDED.progress_pct,
				completed = EXCLUDED.completed,
				watch_count = watch_history.watch_count + 1,
				last_watched_at = NOW()
		`, claims.UserID, body.MediaItemID, body.ChannelID, body.Season, body.Episode,
			body.ProgressSeconds, body.DurationSeconds, body.ProgressPct, completed)
		if err != nil {
			auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		scrobbleAction := body.Action
		if scrobbleAction == "" {
			if body.ProgressPct >= 90 {
				scrobbleAction = "stop"
			} else {
				scrobbleAction = "start"
			}
		}
		s.asyncScrobbleUser(claims.UserID, body.MediaItemID, scrobbleAction, body.Season, body.Episode, float64(body.ProgressPct))
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) HandleHistoryContinue(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	rows, err := s.Pool.Query(r.Context(), `
		SELECT h.media_item_id, COALESCE(m.title, ''), h.season, h.episode, h.progress_pct
		FROM watch_history h
		LEFT JOIN media_items m ON m.id = h.media_item_id
		WHERE h.user_id::text = $1 AND h.progress_pct > 0 AND h.progress_pct < 100
		  AND (m.id IS NULL OR (m.is_active = TRUE AND m.admin_disabled = FALSE))
		ORDER BY h.last_watched_at DESC
		LIMIT 15
	`, claims.UserID)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	defer rows.Close()

	type rawCW struct {
		id     string
		title  string
		season int
		ep     int
		pct    int
	}
	var rawRows []rawCW
	needPrivateLookup := false
	for rows.Next() {
		var item rawCW
		if err := rows.Scan(&item.id, &item.title, &item.season, &item.ep, &item.pct); err == nil {
			if item.title == "" && (strings.HasPrefix(item.id, "viu_") || strings.HasPrefix(item.id, "iptv_")) {
				needPrivateLookup = true
			}
			rawRows = append(rawRows, item)
		}
	}

	privateByID := make(map[string]PrivateIPTVItemDTO)
	if needPrivateLookup {
		if _, allVod, _, _, pErr := s.buildConsolidatedUserIPTVPlaylist(r.Context(), claims.UserID, false); pErr == nil {
			for _, v := range allVod {
				if v.ID != "" {
					privateByID[v.ID] = v
				}
			}
		}
	}

	type cwDTO struct {
		ID        string `json:"id"`
		Label     string `json:"label"`
		Remaining string `json:"remaining"`
		Progress  int    `json:"progress"`
	}
	out := make([]cwDTO, 0, len(rawRows))
	for _, item := range rawRows {
		title := item.title
		if title == "" {
			if pv, ok := privateByID[item.id]; ok {
				title = privateItemToMediaDTO(pv).Title
			}
		}
		if title == "" {
			continue
		}
		out = append(out, cwDTO{
			ID:        item.id,
			Label:     title + " • S" + strconv.Itoa(item.season) + " Ep " + strconv.Itoa(item.ep),
			Remaining: strconv.Itoa(100-item.pct) + "% left",
			Progress:  item.pct,
		})
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "items": out})
}

func (s *Server) HandleHistoryDelete(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	mediaID := r.PathValue("mediaId")
	_, err := s.Pool.Exec(r.Context(), `DELETE FROM watch_history WHERE user_id::text = $1 AND media_item_id = $2`, claims.UserID, mediaID)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) loadUserLists(ctx context.Context, userID string, includeItems bool) ([]string, []string, []MediaItemDTO, error) {
	rows, err := s.Pool.Query(ctx, `SELECT media_item_id, list_type FROM user_lists WHERE user_id::text = $1 ORDER BY created_at DESC`, userID)
	if err != nil {
		return nil, nil, nil, err
	}
	defer rows.Close()
	myList, favorites := []string{}, []string{}
	seenIDs := make(map[string]bool)
	var allIDs []string
	for rows.Next() {
		var id, lt string
		if err := rows.Scan(&id, &lt); err == nil {
			if lt == "mylist" {
				myList = append(myList, id)
			} else if lt == "favorite" {
				favorites = append(favorites, id)
			}
			if !seenIDs[id] {
				seenIDs[id] = true
				allIDs = append(allIDs, id)
			}
		}
	}
	items := []MediaItemDTO{}
	if includeItems && len(allIDs) > 0 {
		itemRows, qErr := s.Pool.Query(ctx, `
			SELECT m.id, m.title, m.type, m.category, m.format, m.origin, m.provider, m.detail_url,
			       m.badge, m.genres, m.rating, m.year, m.seasons_count, m.episodes_count, m.duration,
			       m.studio, m.quality, m.description, m.poster_url, m.backdrop_url, m.ambient_color,
			       m.trending_score, m.priority_tags, COALESCE(m.latest_episode, 0), m.latest_release_at, COALESCE(m.tmdb_id, 0),
		       COALESCE(m.is_african, FALSE), COALESCE(m.is_local_origin, FALSE), COALESCE(m.origin_country, ''),
		       COALESCE(m.is_netflix, FALSE), COALESCE(m.is_netflix_top_rated, FALSE)
			FROM media_items m
			WHERE m.id = ANY($1)
			  AND m.is_active = TRUE
			  AND m.admin_disabled = FALSE
		`, allIDs)
		if qErr == nil {
			defer itemRows.Close()
			byID := make(map[string]MediaItemDTO, len(allIDs))
			for itemRows.Next() {
				var it MediaItemDTO
				var relAt *time.Time
				if err := itemRows.Scan(
					&it.ID, &it.Title, &it.Type, &it.Category, &it.Format, &it.Origin, &it.Provider, &it.DetailURL,
					&it.Badge, &it.Genres, &it.Rating, &it.Year, &it.SeasonsCount, &it.EpisodesCount, &it.Duration,
					&it.Studio, &it.Quality, &it.Desc, &it.Poster, &it.Backdrop, &it.Ambient, &it.TrendingScore,
					&it.PriorityTags, &it.LatestEpisode, &relAt, &it.TMDBID,
			&it.IsAfrican, &it.IsLocalOrigin, &it.OriginCountry, &it.IsNetflix, &it.IsNetflixTopRated,
				); err == nil {
					if relAt != nil {
						it.LatestReleaseAt = relAt.UTC().Format(time.RFC3339)
					}
					it.Sources = []MediaSourceDTO{}
					byID[it.ID] = it
				}
			}
			srcRows, sErr := s.Pool.Query(ctx, `
				SELECT id::text, media_item_id, season, episode, episode_title, source_type, url, label, quality
				FROM media_sources
				WHERE is_active = TRUE AND media_item_id = ANY($1)
				ORDER BY season ASC, episode ASC, created_at ASC
			`, allIDs)
			if sErr == nil {
				defer srcRows.Close()
				for srcRows.Next() {
					var src MediaSourceDTO
					if srcRows.Scan(&src.ID, &src.MediaItemID, &src.Season, &src.Episode, &src.EpisodeTitle, &src.SourceType, &src.URL, &src.Label, &src.Quality) == nil {
						if it, ok := byID[src.MediaItemID]; ok {
							it.Sources = append(it.Sources, src)
							byID[src.MediaItemID] = it
						}
					}
				}
			}
			for _, id := range allIDs {
				if it, ok := byID[id]; ok {
					items = append(items, it)
				}
			}
			var missingPrivate bool
			for _, id := range allIDs {
				if _, ok := byID[id]; !ok && (strings.HasPrefix(id, "viu_") || strings.HasPrefix(id, "iptv_")) {
					missingPrivate = true
					break
				}
			}
			if missingPrivate {
				if _, allVod, _, _, pErr := s.buildConsolidatedUserIPTVPlaylist(ctx, userID, false); pErr == nil {
					for _, id := range allIDs {
						if _, ok := byID[id]; ok {
							continue
						}
						if matched := findPrivateItemByID(allVod, id); matched != nil {
							items = append(items, privateItemToMediaDTO(*matched))
						} else if cached := s.loadCachedUserIPTVItem(ctx, userID, id); cached != nil {
							items = append(items, privateItemToMediaDTO(*cached))
						}
					}
				}
			}
		}
	}
	return myList, favorites, items, nil
}

func (s *Server) HandleListsGet(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	myList, favorites, items, err := s.loadUserLists(r.Context(), claims.UserID, true)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "myList": myList, "favorites": favorites, "items": items})
}

func (s *Server) HandleListsToggle(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	if claims != nil && claims.Status == "rejected" {
		auth.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "account_rejected"})
		return
	}
	var body struct {
		MediaItemID string `json:"mediaItemId"`
		ListType    string `json:"listType"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_json"})
		return
	}
	body.MediaItemID = strings.TrimSpace(body.MediaItemID)
	if body.MediaItemID == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "missing_media_item_id"})
		return
	}
	if body.ListType == "" {
		body.ListType = "mylist"
	}
	if body.ListType != "mylist" && body.ListType != "favorite" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_list_type"})
		return
	}
	var exists bool
	if err := s.Pool.QueryRow(r.Context(), `
		SELECT EXISTS(SELECT 1 FROM user_lists WHERE user_id::text = $1 AND media_item_id = $2 AND list_type = $3)
	`, claims.UserID, body.MediaItemID, body.ListType).Scan(&exists); err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}

	if exists {
		if _, err := s.Pool.Exec(r.Context(), `DELETE FROM user_lists WHERE user_id::text = $1 AND media_item_id = $2 AND list_type = $3`,
			claims.UserID, body.MediaItemID, body.ListType); err != nil {
			log.Printf("[lists/toggle] delete failed user=%s media=%s type=%s: %v", claims.UserID, body.MediaItemID, body.ListType, err)
			auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
			return
		}
	} else {
		if _, err := s.Pool.Exec(r.Context(), `INSERT INTO user_lists (user_id, media_item_id, list_type) VALUES ($1::uuid, $2, $3) ON CONFLICT DO NOTHING`,
			claims.UserID, body.MediaItemID, body.ListType); err != nil {
			log.Printf("[lists/toggle] insert failed user=%s media=%s type=%s: %v", claims.UserID, body.MediaItemID, body.ListType, err)
			auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return
		}
	}
	s.asyncPushUserListChange(claims.UserID, body.MediaItemID, body.ListType, !exists)
	myList, favorites, _, listErr := s.loadUserLists(r.Context(), claims.UserID, false)
	if listErr != nil {
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "added": !exists})
		return
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "added": !exists, "myList": myList, "favorites": favorites})
}

type userTasteSignals struct {
	GenreWeights   map[string]int
	TopGenres      []string
	TraktSet       map[string]bool
	TraktRecSet    map[string]bool
	CompletedSet   map[string]bool
	DismissedSet   map[string]bool
	LikedGenres    map[string]bool
	DislikedGenres map[string]bool
}

var genericDetailGenreStopwords = map[string]bool{
	"iptv": true, "viu": true, "skycast": true, "series": true, "movie": true, "movies": true,
	"vod": true, "live": true, "hd": true, "fhd": true, "uhd": true, "4k": true,
	"uk": true, "us": true, "usa": true, "en": true, "eng": true, "all": true,
	"private iptv": true, "viu movies": true, "viu series": true, "my iptv": true,
}

func extractMeaningfulGenreTokens(genres []string, badge string) map[string]bool {
	tokens := make(map[string]bool)
	addRaw := func(raw string) {
		for _, part := range strings.FieldsFunc(raw, func(r rune) bool {
			return r == ',' || r == '•' || r == '|' || r == '/' || r == '&' || r == '-'
		}) {
			t := strings.ToLower(strings.TrimSpace(part))
			if len(t) < 2 || genericDetailGenreStopwords[t] {
				continue
			}
			tokens[t] = true
		}
	}
	for _, g := range genres {
		addRaw(g)
	}
	if badge != "" {
		addRaw(badge)
	}
	return tokens
}

func (s *Server) loadUserTasteSignals(ctx context.Context, userID string) userTasteSignals {
	sig := userTasteSignals{
		GenreWeights:   make(map[string]int),
		TraktSet:       make(map[string]bool),
		TraktRecSet:    make(map[string]bool),
		CompletedSet:   make(map[string]bool),
		DismissedSet:   make(map[string]bool),
		LikedGenres:    make(map[string]bool),
		DislikedGenres: make(map[string]bool),
	}
	if strings.TrimSpace(userID) == "" || s.Pool == nil {
		return sig
	}

	if rows, err := s.Pool.Query(ctx, `
		SELECT m.genres, h.watch_count
		FROM watch_history h
		JOIN media_items m ON m.id = h.media_item_id
		WHERE h.user_id::text = $1
	`, userID); err == nil {
		for rows.Next() {
			var gs []string
			var wc int
			if rows.Scan(&gs, &wc) == nil {
				for _, g := range gs {
					for tok := range extractMeaningfulGenreTokens([]string{g}, "") {
						sig.GenreWeights[tok] += max(1, wc)
					}
					sig.GenreWeights[g] += max(1, wc)
				}
			}
		}
		rows.Close()
	}

	if listRows, lErr := s.Pool.Query(ctx, `
		SELECT m.genres
		FROM user_lists l
		JOIN media_items m ON m.id = l.media_item_id
		WHERE l.user_id::text = $1
	`, userID); lErr == nil {
		for listRows.Next() {
			var gs []string
			if listRows.Scan(&gs) == nil {
				for _, g := range gs {
					sig.GenreWeights[g] += 2
					for tok := range extractMeaningfulGenreTokens([]string{g}, "") {
						sig.GenreWeights[tok] += 2
					}
				}
			}
		}
		listRows.Close()
	}

	traktID, _, _ := s.GetTraktCreds()
	var traktUser string
	_ = s.Pool.QueryRow(ctx, `SELECT COALESCE(trakt_username, '') FROM users WHERE id::text = $1`, userID).Scan(&traktUser)
	if traktID != "" {
		if accessTok, _, connected := s.getUserTraktToken(ctx, userID); connected {
			recsNorm, wlNorm := s.fetchCachedTraktPersonalSignals(ctx, traktID, accessTok, userID)
			for k := range recsNorm {
				sig.TraktRecSet[k] = true
			}
			for k := range wlNorm {
				sig.TraktSet[k] = true
			}
		} else if traktUser != "" {
			for _, t := range s.fetchCachedTraktPublicWatchlist(ctx, traktID, traktUser) {
				sig.TraktSet[t] = true
			}
		}
	}

	if compRows, cErr := s.Pool.Query(ctx, `
		SELECT media_item_id FROM watch_history WHERE user_id::text = $1 AND completed = TRUE
	`, userID); cErr == nil {
		for compRows.Next() {
			var mid string
			if compRows.Scan(&mid) == nil {
				sig.CompletedSet[mid] = true
			}
		}
		compRows.Close()
	}

	if disRows, dErr := s.Pool.Query(ctx, `
		SELECT media_item_id FROM user_dismissed_recs WHERE user_id::text = $1
	`, userID); dErr == nil {
		for disRows.Next() {
			var mid string
			if disRows.Scan(&mid) == nil {
				sig.DismissedSet[mid] = true
			}
		}
		disRows.Close()
	}

	if ratRows, rErr := s.Pool.Query(ctx, `
		SELECT r.rating, m.genres
		FROM user_ratings r
		JOIN media_items m ON m.id = r.media_item_id
		WHERE r.user_id::text = $1
	`, userID); rErr == nil {
		for ratRows.Next() {
			var rating int
			var gs []string
			if ratRows.Scan(&rating, &gs) == nil {
				for _, g := range gs {
					if rating >= 8 {
						sig.LikedGenres[g] = true
						sig.LikedGenres[strings.ToLower(strings.TrimSpace(g))] = true
					} else if rating <= 4 {
						sig.DislikedGenres[g] = true
						sig.DislikedGenres[strings.ToLower(strings.TrimSpace(g))] = true
					}
				}
			}
		}
		ratRows.Close()
	}

	for g := range sig.GenreWeights {
		if len(sig.TopGenres) >= 4 {
			break
		}
		sig.TopGenres = append(sig.TopGenres, g)
	}
	return sig
}

func scorePersonalCandidateBonus(it MediaItemDTO, sig userTasteSignals) float64 {
	bonus := 0.0
	seenTokens := make(map[string]bool)
	for _, g := range it.Genres {
		if w := sig.GenreWeights[g]; w > 0 {
			bonus += float64(w) * 4.0
		}
		for tok := range extractMeaningfulGenreTokens([]string{g}, "") {
			if !seenTokens[tok] {
				seenTokens[tok] = true
				if w := sig.GenreWeights[tok]; w > 0 {
					bonus += float64(w) * 3.0
				}
			}
		}
	}
	likedHit, dislikedHit := false, false
	for _, g := range it.Genres {
		if sig.LikedGenres[g] || sig.LikedGenres[strings.ToLower(strings.TrimSpace(g))] {
			likedHit = true
		}
		if sig.DislikedGenres[g] || sig.DislikedGenres[strings.ToLower(strings.TrimSpace(g))] {
			dislikedHit = true
		}
	}
	if likedHit {
		bonus += 12.0
	}
	if dislikedHit {
		bonus -= 6.0
	}
	for _, tag := range it.PriorityTags {
		switch tag {
		case "popular_today":
			bonus += 18.0
		case "latest_release":
			bonus += 16.0
		case "new_series":
			bonus += 8.0
		}
	}
	normTitle := db.NormalizeTitle(it.Title)
	if cleanTitle, _ := metadata.CleanSearchTitleAndYear(it.Title); cleanTitle != "" {
		normClean := metadata.NormalizeTitle(cleanTitle)
		if sig.TraktRecSet[normClean] || sig.TraktRecSet[normTitle] {
			bonus += 28.0
		} else if sig.TraktSet[normClean] || sig.TraktSet[normTitle] {
			bonus += 25.0
		}
	} else if sig.TraktRecSet[normTitle] {
		bonus += 28.0
	} else if sig.TraktSet[normTitle] {
		bonus += 25.0
	}
	return bonus
}

// rankSimilarCandidates scores a pool of catalog/VOD items against a target item using
// Trakt real-world relations, shared genres/format/origin, franchise ties, and user taste.
func rankSimilarCandidates(
	target MediaItemDTO,
	seasonMemberIDs map[string]bool,
	sisterIDs map[string]bool,
	traktRankByNorm map[string]int,
	pool []MediaItemDTO,
	taste userTasteSignals,
	limit int,
) []MediaItemDTO {
	if limit <= 0 {
		limit = 12
	}
	targetGenres := extractMeaningfulGenreTokens(target.Genres, target.Badge)
	targetClean, _ := metadata.CleanSearchTitleAndYear(target.Title)
	targetNorm := metadata.NormalizeTitle(targetClean)
	if targetNorm == "" {
		targetNorm = metadata.NormalizeTitle(target.Title)
	}

	type scoredItem struct {
		item  MediaItemDTO
		score float64
	}
	dedup := make(map[string]bool, len(pool))
	seenTitle := make(map[string]bool, len(pool))
	if targetNorm != "" {
		seenTitle[targetNorm] = true
	}

	scored := make([]scoredItem, 0, len(pool))
	for _, cand := range pool {
		if cand.ID == "" || cand.ID == target.ID || seasonMemberIDs[cand.ID] || dedup[cand.ID] {
			continue
		}
		if taste.DismissedSet[cand.ID] || (cand.Format == "movie" && taste.CompletedSet[cand.ID]) {
			continue
		}
		candClean, _ := metadata.CleanSearchTitleAndYear(cand.Title)
		candNorm := metadata.NormalizeTitle(candClean)
		if candNorm == "" {
			candNorm = metadata.NormalizeTitle(cand.Title)
		}
		if candNorm != "" && seenTitle[candNorm] {
			continue
		}

		score := 0.0
		isSister := sisterIDs[cand.ID]
		rankIdx, isTraktHit := traktRankByNorm[candNorm]
		if isSister {
			score += 220.0
		}
		if isTraktHit {
			score += float64(150 - rankIdx*6)
		}

		candGenres := extractMeaningfulGenreTokens(cand.Genres, cand.Badge)
		genreOverlap := 0
		for tok := range candGenres {
			if targetGenres[tok] {
				genreOverlap++
			}
		}
		score += float64(genreOverlap) * 28.0

		sameFormat := target.Format != "" && cand.Format == target.Format
		sameOrigin := target.Origin != "" && cand.Origin == target.Origin
		hasDirectSignal := isSister || isTraktHit || genreOverlap > 0 || (len(targetGenres) == 0 && sameFormat && sameOrigin)
		if !hasDirectSignal {
			continue
		}

		if sameOrigin {
			score += 18.0
		} else if target.Origin == "anime" && cand.Origin != "anime" {
			score -= 30.0
		}
		if sameFormat {
			score += 20.0
		}

		if tasteBoost := scorePersonalCandidateBonus(cand, taste); tasteBoost != 0 {
			score += minFloat(tasteBoost, 110.0)
		}
		if cand.TrendingScore > 0 {
			score += minFloat(cand.TrendingScore*0.08, 16.0)
		}
		if score <= 10.0 {
			continue
		}
		dedup[cand.ID] = true
		if candNorm != "" {
			seenTitle[candNorm] = true
		}
		scored = append(scored, scoredItem{item: cand, score: score})
	}

	sort.SliceStable(scored, func(i, j int) bool {
		return scored[i].score > scored[j].score
	})
	if len(scored) > limit {
		scored = scored[:limit]
	}
	out := make([]MediaItemDTO, len(scored))
	for i, s := range scored {
		out[i] = s.item
	}
	return out
}

func minFloat(a, b float64) float64 {
	if a < b {
		return a
	}
	return b
}

func (s *Server) buildPersonalizedDetailRelations(
	ctx context.Context,
	userID string,
	it MediaItemDTO,
	traktID int,
	tmdbID int,
	seasonMemberIDs map[string]bool,
	sisterTitles []MediaItemDTO,
	candidatePool []MediaItemDTO,
) ([]MediaItemDTO, []MediaItemDTO, *metadata.TraktNextEpisode) {
	refs := resolvedMediaRefs{
		MediaID: it.ID,
		Title:   it.Title,
		Format:  it.Format,
		Origin:  it.Origin,
		Year:    it.Year,
		TraktID: traktID,
		TMDBID:  tmdbID,
	}
	if refs.TraktID <= 0 {
		refs = s.resolveMediaRefs(ctx, it.ID, it.Title, it.Format, it.Origin, 1, false, true)
	}

	var nextEp *metadata.TraktNextEpisode
	traktRankByNorm := make(map[string]int)
	clientID, _, _ := s.GetTraktCreds()
	if clientID != "" && refs.TraktID > 0 {
		relCacheKey := fmt.Sprintf("trakt:related:v2:%s:%d", it.Format, refs.TraktID)
		var refsList []metadata.TraktRef
		var cached bool
		if s.Cache != nil {
			if raw, ok := s.Cache.Get(ctx, relCacheKey); ok && raw != "" {
				if json.Unmarshal([]byte(raw), &refsList) == nil {
					cached = true
				}
			}
		}
		if !cached {
			tCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
			if fetched, err := metadata.FetchTraktRelated(tCtx, clientID, it.Format, refs.TraktID); err == nil {
				refsList = fetched
				if s.Cache != nil {
					if raw, mErr := json.Marshal(fetched); mErr == nil {
						s.Cache.Set(ctx, relCacheKey, string(raw), 6*time.Hour)
					}
				}
			}
			cancel()
		}
		for idx, ref := range refsList {
			if ref.NormTitle != "" {
				traktRankByNorm[ref.NormTitle] = idx
			}
		}
		if it.Format != "movie" {
			_, nextEp = s.fetchCachedDetailTraktExtras(ctx, it.ID, it.Format, refs.TraktID)
		}
	}

	sisterIDs := make(map[string]bool, len(sisterTitles))
	combinedPool := make([]MediaItemDTO, 0, len(sisterTitles)+len(candidatePool))
	for _, st := range sisterTitles {
		sisterIDs[st.ID] = true
		combinedPool = append(combinedPool, st)
	}
	combinedPool = append(combinedPool, candidatePool...)

	taste := s.loadUserTasteSignals(ctx, userID)
	ranked := rankSimilarCandidates(it, seasonMemberIDs, sisterIDs, traktRankByNorm, combinedPool, taste, 12)
	return nil, ranked, nextEp
}

func (s *Server) HandleRecommendations(w http.ResponseWriter, r *http.Request) {
	items, err := s.queryCatalog(r.Context(), "", "", "", true)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	topGenres := []string{}
	if claims, ok := auth.ClaimsFromContext(r.Context()); ok {
		taste := s.loadUserTasteSignals(r.Context(), claims.UserID)
		topGenres = taste.TopGenres

		filtered := make([]MediaItemDTO, 0, len(items))
		for _, it := range items {
			if (taste.CompletedSet[it.ID] && it.Format == "movie") || taste.DismissedSet[it.ID] {
				continue
			}
			it.TrendingScore += scorePersonalCandidateBonus(it, taste)
			filtered = append(filtered, it)
		}
		items = filtered
		for i := 1; i < len(items); i++ {
			for j := i; j > 0 && items[j].TrendingScore > items[j-1].TrendingScore; j-- {
				items[j], items[j-1] = items[j-1], items[j]
			}
		}
	}
	if len(items) > 18 {
		items = items[:18]
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "topGenres": topGenres, "items": items})
}

func (s *Server) signPublicHTTPChannels(channels []iptv.LiveChannelDTO, allowNativeDirect bool) {
	if allowNativeDirect || len(channels) == 0 {
		return
	}
	secret := s.sportsProxySecret()
	for i := range channels {
		u := strings.TrimSpace(channels[i].StreamURL)
		if strings.HasPrefix(strings.ToLower(u), "http://") {
			channels[i].StreamURL = signUserIPTVProxyURL(secret, u)
		}
	}
}

func (s *Server) HandleLiveTVChannels(w http.ResponseWriter, r *http.Request) {
	userID := ""
	if claims, ok := auth.ClaimsFromContext(r.Context()); ok {
		userID = claims.UserID
	}
	cat := strings.TrimSpace(r.URL.Query().Get("category"))
	if strings.EqualFold(cat, "All") {
		cat = ""
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))

	channels, err := iptv.ListChannelsWithSearch(r.Context(), s.Pool, userID, cat, q, limit, offset)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	// Enrich public channels with tracked metadata/logos and merge free local Kenyan/African streams when missing
	if offset == 0 {
		channels = enrichAndInjectPublicTrackedChannels(channels, cat, q)
	}
	allowNativeDirect := r.URL.Query().Get("direct") == "1" || strings.Contains(strings.ToLower(r.UserAgent()), "streamos")
	s.signPublicHTTPChannels(channels, allowNativeDirect)
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "channels": channels})
}

func (s *Server) HandleLiveTVEPG(w http.ResponseWriter, r *http.Request) {
	allowNativeDirect := r.URL.Query().Get("direct") == "1" || strings.Contains(strings.ToLower(r.UserAgent()), "streamos")
	if rawBatch := strings.TrimSpace(r.URL.Query().Get("channelIds")); rawBatch != "" {
		ids := strings.Split(rawBatch, ",")
		rows := iptv.BuildEPGForChannelIDs(r.Context(), s.Pool, ids)
		if !allowNativeDirect {
			secret := s.sportsProxySecret()
			for i := range rows {
				u := strings.TrimSpace(rows[i].Channel.StreamURL)
				if strings.HasPrefix(strings.ToLower(u), "http://") {
					rows[i].Channel.StreamURL = signUserIPTVProxyURL(secret, u)
				}
			}
		}
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "rows": rows})
		return
	}
	if channelID := strings.TrimSpace(r.URL.Query().Get("channelId")); channelID != "" {
		if strings.HasPrefix(channelID, "iptv_ch_") || strings.HasPrefix(channelID, "viu_ch_") {
			auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "row": nil})
			return
		}
		row, err := iptv.BuildChannelEPG(r.Context(), s.Pool, channelID)
		if err != nil {
			auth.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "channel_not_found"})
			return
		}
		if row != nil && !allowNativeDirect && strings.HasPrefix(strings.ToLower(strings.TrimSpace(row.Channel.StreamURL)), "http://") {
			row.Channel.StreamURL = signUserIPTVProxyURL(s.sportsProxySecret(), row.Channel.StreamURL)
		}
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "row": row})
		return
	}
	userID := ""
	if claims, ok := auth.ClaimsFromContext(r.Context()); ok {
		userID = claims.UserID
	}
	rows, err := iptv.BuildEPG(r.Context(), s.Pool, userID)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	if !allowNativeDirect {
		secret := s.sportsProxySecret()
		for i := range rows {
			u := strings.TrimSpace(rows[i].Channel.StreamURL)
			if strings.HasPrefix(strings.ToLower(u), "http://") {
				rows[i].Channel.StreamURL = signUserIPTVProxyURL(secret, u)
			}
		}
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "rows": rows})
}

// --- Master Admin Handlers ---

func (s *Server) HandleAdminListUsers(w http.ResponseWriter, r *http.Request) {
	rows, err := s.Pool.Query(r.Context(), `
		SELECT u.id::text, u.email, COALESCE(u.username, ''), u.display_name, u.avatar_url, u.auth_provider, u.role, u.status,
		       u.trakt_username, (u.trakt_access_token <> ''), COALESCE(inv.email, ''), u.created_at
		FROM users u
		LEFT JOIN users inv ON inv.id = u.invited_by_user_id
		ORDER BY CASE u.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, u.created_at DESC
	`)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	defer rows.Close()
	users := []UserDTO{}
	for rows.Next() {
		var u UserDTO
		var created time.Time
		if err := rows.Scan(&u.ID, &u.Email, &u.Username, &u.DisplayName, &u.AvatarURL, &u.AuthProvider, &u.Role, &u.Status, &u.TraktUsername, &u.TraktConnected, &u.InvitedByEmail, &created); err == nil {
			u.CreatedAt = created.UTC().Format(time.RFC3339)
			users = append(users, u)
		}
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "users": users})
}

func (s *Server) HandleAdminUpdateUser(w http.ResponseWriter, r *http.Request) {
	targetID := r.PathValue("id")
	var body struct {
		Status string `json:"status"`
		Role   string `json:"role"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_json"})
		return
	}
	_, err := s.Pool.Exec(r.Context(), `
		UPDATE users SET
			status = CASE WHEN $2 IN ('pending','approved','rejected') THEN $2 ELSE status END,
			role = CASE WHEN $3 IN ('user','admin') THEN $3 ELSE role END,
			updated_at = NOW()
		WHERE id::text = $1
	`, targetID, body.Status, body.Role)
	if err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) HandleAdminDeleteUser(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	targetID := r.PathValue("id")
	if targetID == claims.UserID {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "cannot_delete_master_admin_self"})
		return
	}
	_, err := s.Pool.Exec(r.Context(), `DELETE FROM users WHERE id::text = $1`, targetID)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) HandleAdminUpsertMedia(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID       string   `json:"id"`
		Title    string   `json:"title"`
		Type     string   `json:"type"`
		Category string   `json:"category"`
		Format   string   `json:"format"`
		Origin   string   `json:"origin"`
		Genres   []string `json:"genres"`
		Year     int      `json:"year"`
		Poster   string   `json:"poster"`
		Backdrop string   `json:"backdrop"`
		Desc     string   `json:"desc"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || strings.TrimSpace(body.Title) == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "title_required"})
		return
	}
	if body.ID == "" {
		body.ID = strings.ReplaceAll(db.NormalizeTitle(body.Title), " ", "_")
	}
	if body.Category == "" {
		body.Category = "movies"
	}
	if body.Format == "" {
		body.Format = "movie"
	}
	if body.Origin == "" {
		body.Origin = "real"
	}
	if body.Type == "" {
		body.Type = "Movie"
	}
	if len(body.Genres) == 0 {
		body.Genres = []string{"Drama"}
	}
	if body.Year == 0 {
		body.Year = 2025
	}
	_, err := s.Pool.Exec(r.Context(), `
		INSERT INTO media_items (
			id, title, normalized_title, type, category, format, origin, provider,
			genres, year, poster_url, backdrop_url, description, trending_score
		) VALUES ($1,$2,$3,$4,$5,$6,$7,'local',$8,$9,$10,$11,$12,80)
		ON CONFLICT (id) DO UPDATE SET
			title = EXCLUDED.title,
			poster_url = CASE WHEN EXCLUDED.poster_url <> '' THEN EXCLUDED.poster_url ELSE media_items.poster_url END,
			backdrop_url = CASE WHEN EXCLUDED.backdrop_url <> '' THEN EXCLUDED.backdrop_url ELSE media_items.backdrop_url END,
			description = CASE WHEN EXCLUDED.description <> '' THEN EXCLUDED.description ELSE media_items.description END,
			updated_at = NOW()
	`, body.ID, body.Title, db.NormalizeTitle(body.Title), body.Type, body.Category, body.Format, body.Origin,
		body.Genres, body.Year, body.Poster, body.Backdrop, body.Desc)
	if err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	s.Cache.DeletePrefix(r.Context(), "catalog:")
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": body.ID})
}

func (s *Server) HandleAdminAddSource(w http.ResponseWriter, r *http.Request) {
	claims, _ := auth.ClaimsFromContext(r.Context())
	var body struct {
		MediaItemID  string `json:"mediaItemId"`
		Season       int    `json:"season"`
		Episode      int    `json:"episode"`
		EpisodeTitle string `json:"episodeTitle"`
		SourceType   string `json:"sourceType"`
		URL          string `json:"url"`
		Label        string `json:"label"`
		Quality      string `json:"quality"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_json"})
		return
	}
	if !metadata.ValidateMediaURL(body.URL) {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_http_url"})
		return
	}
	if body.Season <= 0 {
		body.Season = 1
	}
	if body.Episode <= 0 {
		body.Episode = 1
	}
	if body.SourceType == "" {
		body.SourceType = "iframe"
	}
	if body.Quality == "" {
		body.Quality = "HD"
	}
	var srcID string
	err := s.Pool.QueryRow(r.Context(), `
		INSERT INTO media_sources (media_item_id, season, episode, episode_title, source_type, url, label, quality, created_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::uuid)
		ON CONFLICT (media_item_id, season, episode, url) DO UPDATE SET is_active = TRUE, label = EXCLUDED.label
		RETURNING id::text
	`, body.MediaItemID, body.Season, body.Episode, body.EpisodeTitle, body.SourceType, body.URL, body.Label, body.Quality, claims.UserID).Scan(&srcID)
	if err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	s.Cache.DeletePrefix(r.Context(), "catalog:")
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": srcID})
}

func (s *Server) HandleAdminDeleteSource(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	_, err := s.Pool.Exec(r.Context(), `DELETE FROM media_sources WHERE id::text = $1`, id)
	if err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	s.Cache.DeletePrefix(r.Context(), "catalog:")
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) HandleAdminSyncTrending(w http.ResponseWriter, r *http.Request) {
	report, err := metadata.SyncTrendingCatalog(r.Context(), s.Pool, s.Cache, s.AnimeEngine, s.EffectiveConfig())
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "report": report})
}

func (s *Server) HandleAdminSyncAnime(w http.ResponseWriter, r *http.Request) {
	res, err := s.AnimeEngine.SyncCatalogDeep(r.Context(), s.Pool, true)
	if err != nil {
		auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	s.Cache.DeletePrefix(r.Context(), "catalog:")
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"syncedCount": res.TotalSynced,
		"result":      res,
	})
}

func (s *Server) HandleAdminSyncIPTV(w http.ResponseWriter, r *http.Request) {
	outPath := filepath.Join(s.Cfg.PlaylistsDir, "live_verified.m3u")
	valSummary, err := iptv.SyncVerifiedPlaylist(r.Context(), iptv.DefaultIPTVSourceURL, outPath, 75)
	if err != nil {
		auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	loadReport, err := iptv.LoadLocalPlaylists(r.Context(), s.Cfg.PlaylistsDir, s.Pool)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	reverify, _ := iptv.ReverifyExistingChannels(r.Context(), s.Pool, s.Cfg.PlaylistsDir, requestOrigin(r), 3)
	epgReport, _ := iptv.SyncXMLTVEPG(r.Context(), s.Pool)
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"validation": valSummary,
		"loaded":     loadReport,
		"reverify":   reverify,
		"epg":        epgReport,
	})
}

func (s *Server) HandleAdminSyncEPG(w http.ResponseWriter, r *http.Request) {
	report, err := iptv.SyncXMLTVEPG(r.Context(), s.Pool)
	if err != nil {
		auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "report": report})
}

// HandleAdminAuditEPG reports EPG mapping provenance, tracked-key collisions, and any genre mismatches across live channels.
func (s *Server) HandleAdminAuditEPG(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	var auditInputs []iptv.EPGAuditChannelInput
	if claims, ok := auth.ClaimsFromContext(ctx); ok && s.Pool != nil {
		if payload, err := s.getConsolidatedUserIPTVCached(ctx, claims.UserID, true, false); err == nil && len(payload.Live) > 0 {
			slotsByID := make(map[string][]iptv.EPGSlotDTO, len(payload.EpgRows))
			for _, row := range payload.EpgRows {
				slotsByID[row.Channel.ID] = row.Slots
			}
			for _, ch := range payload.Live {
				sp, hasTracked := iptv.MatchTrackedChannel(ch.Name, ch.ID)
				src := "none"
				if len(slotsByID[ch.ID]) > 0 {
					src = "epg_slots"
				} else if ch.NowPlaying != "" {
					src = "now_playing"
				}
				in := iptv.EPGAuditChannelInput{
					ChannelID:     ch.ID,
					ChannelName:   ch.Name,
					Category:      ch.GroupTitle,
					TrackGroup:    ch.TrackGroup,
					ProviderEPGID: ch.EPGChannelID,
					MatchSource:   src,
					Slots:         slotsByID[ch.ID],
				}
				if hasTracked {
					in.MatchedTracked = sp.Name
					in.EPGIDHint = sp.EPGIDHint
				}
				auditInputs = append(auditInputs, in)
			}
		}
	}

	if len(auditInputs) == 0 && s.Pool != nil {
		if chs, err := iptv.ListChannelsWithSearch(ctx, s.Pool, "", "", "", 150, 0); err == nil {
			chs = enrichAndInjectPublicTrackedChannels(chs, "", "")
			epgRows, _ := iptv.BuildEPG(ctx, s.Pool, "")
			slotsByID := make(map[string][]iptv.EPGSlotDTO, len(epgRows))
			for _, row := range epgRows {
				slotsByID[row.Channel.ID] = row.Slots
			}
			for _, ch := range chs {
				sp, hasTracked := iptv.MatchTrackedChannel(ch.Name, ch.ID)
				src := "none"
				if len(slotsByID[ch.ID]) > 0 {
					src = "db_or_xmltv"
				}
				in := iptv.EPGAuditChannelInput{
					ChannelID:   ch.ID,
					ChannelName: ch.Name,
					Category:    ch.Category,
					TrackGroup:  ch.TrackGroup,
					MatchSource: src,
					Slots:       slotsByID[ch.ID],
				}
				if hasTracked {
					in.MatchedTracked = sp.Name
					in.EPGIDHint = sp.EPGIDHint
				}
				auditInputs = append(auditInputs, in)
			}
		}
	}

	rep := iptv.BuildEPGAuditReport(auditInputs)
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "audit": rep})
}

func (s *Server) HandleAdminSyncSports(w http.ResponseWriter, r *http.Request) {
	res := s.ensureSportsEngine().LoadReplays(r.Context(), true)
	if !res.Ok {
		auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": res.Error})
		return
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":              true,
		"replaysCount":    len(res.Replays),
		"highlightsCount": len(res.Highlights),
		"source":          res.Source,
		"updatedAt":       res.UpdatedAt,
	})
}

func requestOrigin(r *http.Request) string {
	if orig := strings.TrimSpace(r.Header.Get("Origin")); orig != "" {
		return orig
	}
	return iptv.DefaultBrowserOrigin
}

func isBrowserUnplayableReason(reason string) bool {
	lower := strings.ToLower(reason)
	for _, needle := range []string{
		"manifestloaderror", "levelloaderror", "fragloaderror",
		"media_err_src_not_supported", "media_err_network", "media_err_decode",
		"cors", "playback_timeout", "hls_fatal",
	} {
		if strings.Contains(lower, needle) {
			return true
		}
	}
	return false
}

func isMediaBrokenReason(reason string) bool {
	lower := strings.ToLower(reason)
	if isTransientPlaybackReason(lower) {
		return false
	}
	for _, needle := range []string{
		"no_episodes", "no_playable_stream", "resolve_failed",
		"all_mirrors_failed",
	} {
		if strings.Contains(lower, needle) {
			return true
		}
	}
	return false
}

func (s *Server) exportPlaylistAsync() {
	outPath := filepath.Join(s.Cfg.PlaylistsDir, "live_verified.m3u")
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_, _ = iptv.ExportActivePlaylist(ctx, s.Pool, outPath)
	}()
}

// HandleReportPlaybackHealth receives live player telemetry (ok/failed) and auto-deactivates or deletes dead streams.
func (s *Server) HandleReportPlaybackHealth(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Kind         string `json:"kind"`
		ID           string `json:"id"`
		StreamURL    string `json:"streamUrl"`
		Status       string `json:"status"`
		Reason       string `json:"reason"`
		Season       int    `json:"season"`
		Episode      int    `json:"episode"`
		EpisodeTitle string `json:"episodeTitle"`
		Target       string `json:"target"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_json"})
		return
	}
	kind := strings.ToLower(strings.TrimSpace(body.Kind))
	id := strings.TrimSpace(body.ID)
	status := strings.ToLower(strings.TrimSpace(body.Status))
	if (kind != "channel" && kind != "media") || id == "" || (status != "ok" && status != "failed") {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_health_payload"})
		return
	}

	if status == "ok" {
		if kind == "channel" {
			_, _ = s.Pool.Exec(r.Context(), `
				UPDATE live_channels
				SET is_alive = TRUE, health_status = 'online', fail_count = 0, last_error = '', last_played_ok_at = NOW(), last_checked_at = NOW()
				WHERE id = $1 AND admin_disabled = FALSE
			`, id)
		} else {
			s.reactivateDiscoveredCineHDItem(r.Context(), id)
			s.clearCineHDUnavailable(r.Context(), id)
			if body.Episode > 0 {
				s.recordEpisodeOnline(r.Context(), id, body.Season, body.Episode)
			}
			s.Cache.DeletePrefix(r.Context(), "catalog:")
		}
		auth.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":           true,
			"deactivated":  false,
			"deleted":      false,
			"healthStatus": "online",
		})
		return
	}

	// Deduplicate repeated failure reports per (kind, id, season, episode) for 20s
	dedupKey := fmt.Sprintf("health:fail:%s:%s:%d:%d", kind, id, body.Season, body.Episode)
	if _, seen := s.Cache.Get(r.Context(), dedupKey); seen {
		auth.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":           true,
			"deactivated":  false,
			"deleted":      false,
			"healthStatus": "deduplicated",
		})
		return
	}
	s.Cache.Set(r.Context(), dedupKey, "1", 20*time.Second)

	reason := strings.TrimSpace(body.Reason)
	if reason == "" {
		reason = "playback_failed"
	}
	if strings.EqualFold(reason, "buffering_stalled") {
		auth.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":           true,
			"deactivated":  false,
			"deleted":      false,
			"healthStatus": "buffering",
		})
		return
	}

	if kind == "channel" {
		var chName, streamURL string
		var adminDisabled bool
		err := s.Pool.QueryRow(r.Context(), `SELECT name, stream_url, admin_disabled FROM live_channels WHERE id = $1`, id).Scan(&chName, &streamURL, &adminDisabled)
		if err != nil {
			auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "deactivated": false, "deleted": false, "healthStatus": "not_found"})
			return
		}
		if adminDisabled {
			auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "deactivated": true, "deleted": false, "healthStatus": "disabled"})
			return
		}

		probeRes := iptv.ProbeStreamDeep(r.Context(), &http.Client{Timeout: 5 * time.Second}, streamURL, requestOrigin(r))
		// A server-side probe that succeeds means the channel is alive; slow/buffering client reports never count as strikes.
		if probeRes.OK && (isTransientPlaybackReason(reason) || !isBrowserUnplayableReason(reason)) {
			auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "deactivated": false, "deleted": false, "healthStatus": "online"})
			return
		}

		errText := reason
		if !probeRes.OK && probeRes.Reason != "" {
			errText = reason + " (" + probeRes.Reason + ")"
		}
		var newFail int
		err = s.Pool.QueryRow(r.Context(), `
			UPDATE live_channels
			SET is_alive = FALSE,
			    health_status = 'offline',
			    fail_count = fail_count + 1,
			    last_error = $2,
			    last_checked_at = NOW()
			WHERE id = $1
			RETURNING fail_count
		`, id, errText).Scan(&newFail)
		// Client reports alone never hard-delete a channel; only the server-side monitor may remove dead channels.
		deleted := false
		if deleted {
			s.notifyAdmin(r.Context(), "channel_deleted", "critical",
				fmt.Sprintf("Deleted dead Live TV channel: %s", chName),
				fmt.Sprintf("Live channel %s failed %d checks (%s) and was removed.", chName, newFail, errText),
				id, 0, 0)
		} else {
			s.notifyAdmin(r.Context(), "channel_offline", "warning",
				fmt.Sprintf("Live TV channel hidden offline: %s", chName),
				fmt.Sprintf("Live channel %s failed check (%s), strike %d/3.", chName, errText, newFail),
				id, 0, 0)
		}
		s.exportPlaylistAsync()
		auth.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":           true,
			"deactivated":  true,
			"deleted":      deleted,
			"healthStatus": "offline",
		})
		return
	}

	// kind == "media"
	cineHDFailCount, cineHDHidden := s.recordCineHDUnavailable(r.Context(), id, reason)
	if body.StreamURL != "" && !isTransientPlaybackReason(reason) {
		_, _ = s.Pool.Exec(r.Context(), `
			UPDATE media_sources
			SET is_active = FALSE, fail_count = fail_count + 1, last_error = $3, last_checked_at = NOW()
			WHERE media_item_id = $1 AND url = $2
		`, id, body.StreamURL, reason)
	}

	var activeSources int
	_ = s.Pool.QueryRow(r.Context(), `SELECT COUNT(*) FROM media_sources WHERE media_item_id = $1 AND is_active = TRUE`, id).Scan(&activeSources)

	var detailURL, format, title string
	var epCount int
	var adminDisabled bool
	err := s.Pool.QueryRow(r.Context(), `SELECT title, detail_url, format, episodes_count, admin_disabled FROM media_items WHERE id = $1`, id).Scan(&title, &detailURL, &format, &epCount, &adminDisabled)
	if err != nil {
		if _, _, isCineHD := parseCineHDTMDBID(id); isCineHD && cineHDFailCount > 0 {
			statusLabel := "demoted"
			if cineHDHidden {
				statusLabel = "unavailable"
			}
			auth.WriteJSON(w, http.StatusOK, map[string]any{
				"ok":           true,
				"deactivated":  cineHDHidden,
				"deleted":      false,
				"healthStatus": statusLabel,
			})
			return
		}
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "deactivated": false, "deleted": false, "healthStatus": "not_found"})
		return
	}
	if adminDisabled {
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "deactivated": true, "deleted": false, "healthStatus": "disabled"})
		return
	}

	epHidden := false
	epDeleted := false
	healthStatus := "online"
	if body.Episode > 0 && format != "movie" && shouldTreatReasonAsMissing(reason) {
		// Never trust a single client report: re-resolve on the server first and only hide if it truly cannot be resolved.
		if s.episodeStillResolves(r.Context(), id, max(1, body.Season), body.Episode, body.EpisodeTitle, body.Target) {
			s.recordEpisodeOnline(r.Context(), id, max(1, body.Season), body.Episode)
		} else {
			epHidden, epDeleted, healthStatus = s.recordEpisodeFailure(
				r.Context(),
				id,
				max(1, body.Season),
				body.Episode,
				body.EpisodeTitle,
				body.Target,
				body.StreamURL,
				reason,
			)
		}
	}

	deactivated := false
	deleted := false
	shouldHideShow := (format == "movie" || epCount <= 1) && activeSources == 0 && !isTransientPlaybackReason(reason) && (detailURL == "" || isMediaBrokenReason(reason))
	if shouldHideShow {
		var newFail int
		err = s.Pool.QueryRow(r.Context(), `
			UPDATE media_items
			SET is_active = FALSE,
			    health_status = 'offline',
			    fail_count = fail_count + 1,
			    last_error = $2,
			    last_checked_at = NOW()
			WHERE id = $1
			RETURNING fail_count
		`, id, reason).Scan(&newFail)
		deactivated = true
		healthStatus = "offline"
		s.notifyAdmin(r.Context(), "media_offline", "warning",
			fmt.Sprintf("Hidden broken title: %s", title),
			fmt.Sprintf("Title %s failed playback (%s) with no active sources (strike %d).", title, reason, newFail),
			id, body.Season, body.Episode)
		s.Cache.DeletePrefix(r.Context(), "catalog:")
	}

	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"deactivated":    deactivated,
		"deleted":        deleted,
		"episodeHidden":  epHidden,
		"episodeDeleted": epDeleted,
		"healthStatus":   healthStatus,
	})
}

func (s *Server) HandleAdminListChannels(w http.ResponseWriter, r *http.Request) {
	channels, err := iptv.ListAllChannelsForAdmin(r.Context(), s.Pool)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	var online, offline, disabled int
	for _, ch := range channels {
		if ch.AdminDisabled || ch.HealthStatus == "disabled" {
			disabled++
		} else if ch.IsAlive && ch.HealthStatus == "online" {
			online++
		} else {
			offline++
		}
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"channels": channels,
		"summary": map[string]int{
			"total":    len(channels),
			"online":   online,
			"offline":  offline,
			"disabled": disabled,
		},
	})
}

func (s *Server) HandleAdminUpdateChannel(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Active bool `json:"active"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_json"})
		return
	}
	if body.Active {
		_, err := s.Pool.Exec(r.Context(), `
			UPDATE live_channels
			SET admin_disabled = FALSE, is_alive = TRUE, health_status = 'online', fail_count = 0, last_error = '', last_checked_at = NOW()
			WHERE id = $1
		`, id)
		if err != nil {
			auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return
		}
	} else {
		_, err := s.Pool.Exec(r.Context(), `
			UPDATE live_channels
			SET admin_disabled = TRUE, is_alive = FALSE, health_status = 'disabled', last_checked_at = NOW()
			WHERE id = $1
		`, id)
		if err != nil {
			auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return
		}
	}
	s.exportPlaylistAsync()
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) HandleAdminProbeChannel(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var streamURL string
	var adminDisabled bool
	err := s.Pool.QueryRow(r.Context(), `SELECT stream_url, admin_disabled FROM live_channels WHERE id = $1`, id).Scan(&streamURL, &adminDisabled)
	if err != nil {
		auth.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "channel_not_found"})
		return
	}

	res := iptv.ProbeStreamDeep(r.Context(), &http.Client{Timeout: 6 * time.Second}, streamURL, requestOrigin(r))
	if res.OK {
		if !adminDisabled {
			_, _ = s.Pool.Exec(r.Context(), `
				UPDATE live_channels
				SET is_alive = TRUE, health_status = 'online', fail_count = 0, last_error = '', latency_ms = $2, last_checked_at = NOW()
				WHERE id = $1
			`, id, res.LatencyMs)
		}
	} else {
		_, _ = s.Pool.Exec(r.Context(), `
			UPDATE live_channels
			SET is_alive = FALSE,
			    health_status = CASE WHEN admin_disabled THEN 'disabled' ELSE 'offline' END,
			    fail_count = fail_count + 1,
			    last_error = $2,
			    last_checked_at = NOW()
			WHERE id = $1
		`, id, res.Reason)
	}
	s.exportPlaylistAsync()
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":     true,
		"probe":  res,
		"status": map[bool]string{true: "online", false: "offline"}[res.OK],
	})
}

func (s *Server) HandleAdminDeleteChannel(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if _, err := s.Pool.Exec(r.Context(), `DELETE FROM live_channels WHERE id = $1`, id); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	s.exportPlaylistAsync()
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) HandleAdminVerifyAllChannels(w http.ResponseWriter, r *http.Request) {
	summary, err := iptv.ReverifyExistingChannels(r.Context(), s.Pool, s.Cfg.PlaylistsDir, requestOrigin(r), 3)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "summary": summary})
}

func (s *Server) HandleAdminPurgeOfflineChannels(w http.ResponseWriter, r *http.Request) {
	tag, err := s.Pool.Exec(r.Context(), `DELETE FROM live_channels WHERE is_alive = FALSE OR health_status = 'offline'`)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	s.exportPlaylistAsync()
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "deletedCount": tag.RowsAffected()})
}

type AdminMediaHealthDTO struct {
	ID                string `json:"id"`
	Title             string `json:"title"`
	Category          string `json:"category"`
	Provider          string `json:"provider"`
	IsActive          bool   `json:"isActive"`
	AdminDisabled     bool   `json:"adminDisabled"`
	HealthStatus      string `json:"healthStatus"`
	FailCount         int    `json:"failCount"`
	LastError         string `json:"lastError"`
	ActiveSourceCount int    `json:"activeSourceCount"`
	LastCheckedAt     string `json:"lastCheckedAt"`
}

func (s *Server) HandleAdminListMediaHealth(w http.ResponseWriter, r *http.Request) {
	rows, err := s.Pool.Query(r.Context(), `
		SELECT m.id, m.title, m.category, m.provider, m.is_active, m.admin_disabled,
		       m.health_status, m.fail_count, m.last_error, m.last_checked_at,
		       (SELECT COUNT(*) FROM media_sources s WHERE s.media_item_id = m.id AND s.is_active = TRUE) AS active_sources
		FROM media_items m
		ORDER BY m.is_active ASC, m.fail_count DESC, m.updated_at DESC
		LIMIT 200
	`)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	defer rows.Close()

	items := []AdminMediaHealthDTO{}
	for rows.Next() {
		var dto AdminMediaHealthDTO
		var checked time.Time
		if err := rows.Scan(
			&dto.ID, &dto.Title, &dto.Category, &dto.Provider, &dto.IsActive, &dto.AdminDisabled,
			&dto.HealthStatus, &dto.FailCount, &dto.LastError, &checked, &dto.ActiveSourceCount,
		); err == nil {
			dto.LastCheckedAt = checked.UTC().Format(time.RFC3339)
			items = append(items, dto)
		}
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "items": items})
}

func (s *Server) HandleAdminUpdateMediaHealth(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Active bool `json:"active"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_json"})
		return
	}
	if body.Active {
		_, err := s.Pool.Exec(r.Context(), `
			UPDATE media_items
			SET admin_disabled = FALSE, is_active = TRUE, health_status = 'online', fail_count = 0, last_error = '', last_checked_at = NOW()
			WHERE id = $1
		`, id)
		if err != nil {
			auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		_, _ = s.Pool.Exec(r.Context(), `UPDATE media_sources SET is_active = TRUE, fail_count = 0, last_error = '' WHERE media_item_id = $1`, id)
	} else {
		_, err := s.Pool.Exec(r.Context(), `
			UPDATE media_items
			SET admin_disabled = TRUE, is_active = FALSE, health_status = 'disabled', last_checked_at = NOW()
			WHERE id = $1
		`, id)
		if err != nil {
			auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return
		}
	}
	s.Cache.DeletePrefix(r.Context(), "catalog:")
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) HandleAdminDeleteMedia(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if _, err := s.Pool.Exec(r.Context(), `DELETE FROM media_items WHERE id = $1`, id); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	s.Cache.DeletePrefix(r.Context(), "catalog:")
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) HandleAdminPurgeOfflineMedia(w http.ResponseWriter, r *http.Request) {
	tag, err := s.Pool.Exec(r.Context(), `DELETE FROM media_items WHERE is_active = FALSE OR health_status = 'offline'`)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	s.Cache.DeletePrefix(r.Context(), "catalog:")
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "deletedCount": tag.RowsAffected()})
}

var (
	streamProxyHostRe = regexp.MustCompile(`^[a-z0-9-]+\.animeheaven\.me$`)
	streamProxyClient = &http.Client{
		Transport: &http.Transport{
			Proxy: http.ProxyFromEnvironment,
			DialContext: func(ctx context.Context, _ string, addr string) (net.Conn, error) {
				// Lock proxy traffic to IPv4 so IP-bound CDN tokens extracted over IPv4 match.
				return (&net.Dialer{
					Timeout:   10 * time.Second,
					KeepAlive: 30 * time.Second,
				}).DialContext(ctx, "tcp4", addr)
			},
			TLSHandshakeTimeout:   10 * time.Second,
			ResponseHeaderTimeout: 15 * time.Second,
			IdleConnTimeout:       60 * time.Second,
		},
	}
	streamProxyResponseHeaders = []string{
		"Content-Type",
		"Content-Length",
		"Content-Range",
		"Accept-Ranges",
		"ETag",
		"Last-Modified",
		"Cache-Control",
	}
)

func isAllowedStreamProxyURL(rawURL string) bool {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return false
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return false
	}
	if !strings.EqualFold(parsed.Scheme, "https") {
		return false
	}
	if parsed.User != nil || parsed.Port() != "" {
		return false
	}
	host := strings.ToLower(parsed.Hostname())
	if !streamProxyHostRe.MatchString(host) {
		return false
	}
	return parsed.Path == "/video.mp4"
}

func (s *Server) HandleStreamProxy(w http.ResponseWriter, r *http.Request) {
	rawURL := r.URL.Query().Get("url")
	if !isAllowedStreamProxyURL(rawURL) {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_stream_url"})
		return
	}

	req, err := http.NewRequestWithContext(r.Context(), r.Method, strings.TrimSpace(rawURL), nil)
	if err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_stream_url"})
		return
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Linux; Android 13; Android TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
	req.Header.Set("Accept", "*/*")
	req.Header.Set("Referer", "https://animeheaven.me/gate.php")
	req.Header.Set("Sec-Fetch-Site", "same-site")
	if rng := r.Header.Get("Range"); rng != "" {
		req.Header.Set("Range", rng)
	}
	if ifRng := r.Header.Get("If-Range"); ifRng != "" {
		req.Header.Set("If-Range", ifRng)
	}

	resp, err := streamProxyClient.Do(req)
	if err != nil {
		auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": "upstream_stream_error"})
		return
	}
	defer resp.Body.Close()

	for _, hdr := range streamProxyResponseHeaders {
		if val := resp.Header.Get(hdr); val != "" {
			w.Header().Set(hdr, val)
		}
	}
	if w.Header().Get("Accept-Ranges") == "" {
		w.Header().Set("Accept-Ranges", "bytes")
	}

	w.WriteHeader(resp.StatusCode)
	if r.Method != http.MethodHead {
		_, _ = io.Copy(w, resp.Body)
	}
}

func (s *Server) HandleSportsProxy(w http.ResponseWriter, r *http.Request) {
	upstreamURL := strings.TrimSpace(r.URL.Query().Get("url"))
	referer := strings.TrimSpace(r.URL.Query().Get("ref"))
	expStr := strings.TrimSpace(r.URL.Query().Get("exp"))
	sig := strings.TrimSpace(r.URL.Query().Get("sig"))

	if !sportsengine.VerifySportsProxySignature(s.sportsProxySecret(), upstreamURL, referer, expStr, sig) {
		auth.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "invalid_proxy_signature"})
		return
	}

	req, err := http.NewRequestWithContext(r.Context(), r.Method, upstreamURL, nil)
	if err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_stream_url"})
		return
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Linux; Android 13; Android TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
	req.Header.Set("Accept", "*/*")
	req.Header.Set("Accept-Language", "en-US,en;q=0.9")
	if referer != "" {
		req.Header.Set("Referer", referer)
		if !strings.Contains(strings.ToLower(upstreamURL), "streamruby") && !strings.Contains(strings.ToLower(referer), "streamruby") {
			if refParsed, pErr := url.Parse(referer); pErr == nil && refParsed.Host != "" {
				req.Header.Set("Origin", refParsed.Scheme+"://"+refParsed.Host)
			}
		}
	}
	if rng := r.Header.Get("Range"); rng != "" {
		req.Header.Set("Range", rng)
	}
	if ifRng := r.Header.Get("If-Range"); ifRng != "" {
		req.Header.Set("If-Range", ifRng)
	}

	resp, err := streamProxyClient.Do(req)
	if err != nil {
		auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": "upstream_stream_error"})
		return
	}
	defer resp.Body.Close()

	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	isHLS := strings.Contains(ct, "mpegurl") || strings.Contains(strings.ToLower(upstreamURL), ".m3u8")
	if isHLS && resp.StatusCode >= 200 && resp.StatusCode < 300 && r.Method != http.MethodHead {
		rawPlaylist, rErr := io.ReadAll(io.LimitReader(resp.Body, 2*1024*1024))
		if rErr != nil {
			auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": "playlist_read_error"})
			return
		}
		finalBase := upstreamURL
		if resp.Request != nil && resp.Request.URL != nil {
			finalBase = resp.Request.URL.String()
		}
		rewritten := sportsengine.RewriteHLSPlaylist(string(rawPlaylist), finalBase, referer, s.sportsProxySecret())
		w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, rewritten)
		return
	}

	for _, hdr := range streamProxyResponseHeaders {
		if val := resp.Header.Get(hdr); val != "" {
			w.Header().Set(hdr, val)
		}
	}
	if w.Header().Get("Accept-Ranges") == "" {
		w.Header().Set("Accept-Ranges", "bytes")
	}

	w.WriteHeader(resp.StatusCode)
	if r.Method != http.MethodHead {
		_, _ = io.Copy(w, resp.Body)
	}
}

// 1x1 transparent PNG returned on failed/404 upstream image fetches to avoid console 404 spam while letting UI hide blank artwork.
var transparentFallbackPNG = []byte{
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
	0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
	0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
	0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
	0x42, 0x60, 0x82,
}

var imageProxyClient = &http.Client{
	Timeout: 7 * time.Second,
}

func writeFallbackImage(w http.ResponseWriter, headOnly bool) {
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("Cache-Control", "public, max-age=1800")
	w.Header().Set("X-Image-Fallback", "1")
	w.WriteHeader(http.StatusOK)
	if !headOnly {
		_, _ = w.Write(transparentFallbackPNG)
	}
}

func fetchImageOnce(ctx context.Context, targetURL, referer, accept string) ([]byte, string, bool) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, "", false
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
	req.Header.Set("Accept", accept)
	if referer != "" {
		req.Header.Set("Referer", referer)
	}
	resp, err := imageProxyClient.Do(req)
	if err != nil {
		return nil, "", false
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, "", false
	}
	ct := strings.TrimSpace(resp.Header.Get("Content-Type"))
	if !strings.HasPrefix(strings.ToLower(ct), "image/") {
		return nil, "", false
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
	if err != nil || len(body) == 0 {
		return nil, "", false
	}
	return body, ct, true
}

func (s *Server) HandleImageProxy(w http.ResponseWriter, r *http.Request) {
	rawURL := strings.TrimSpace(r.URL.Query().Get("url"))
	if !IsSafePublicIPTVURL(rawURL) {
		writeFallbackImage(w, r.Method == http.MethodHead)
		return
	}

	reqCtx, cancel := context.WithTimeout(r.Context(), 6*time.Second)
	defer cancel()

	referer := ""
	hostLow := ""
	rawPath := ""
	if parsed, pErr := url.Parse(rawURL); pErr == nil && parsed.Host != "" && parsed.Scheme != "" {
		referer = parsed.Scheme + "://" + parsed.Host + "/"
		hostLow = strings.ToLower(strings.TrimSuffix(parsed.Hostname(), "."))
		rawPath = parsed.EscapedPath()
	}

	body, ct, ok := fetchImageOnce(reqCtx, rawURL, referer, "image/jpeg,image/png,image/webp,*/*")
	if !ok && rawPath != "" && (hostLow == "luciferdonghua.in" || strings.HasSuffix(hostLow, ".luciferdonghua.in") || hostLow == "animexin.dev" || strings.HasSuffix(hostLow, ".animexin.dev")) {
		photonURL := "https://i0.wp.com/" + hostLow + rawPath
		body, ct, ok = fetchImageOnce(reqCtx, photonURL, "", "image/jpeg,image/png,*/*")
	}
	if !ok {
		writeFallbackImage(w, r.Method == http.MethodHead)
		return
	}

	w.Header().Set("Content-Type", ct)
	w.Header().Set("Cache-Control", "public, max-age=3600")
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(body)
	}
}

func enrichAndInjectPublicTrackedChannels(channels []iptv.LiveChannelDTO, catFilter, query string) []iptv.LiveChannelDTO {
	seenKey := make(map[string]bool, len(channels)*2)
	for i := range channels {
		ch := &channels[i]
		nk := iptv.NormalizeChannelEPGKey(ch.Name)
		if nk != "" {
			seenKey[nk] = true
		}
		if sp, ok := iptv.MatchTrackedChannel(ch.Name, ch.ID); ok {
			ch.Tracked = true
			ch.TrackGroup = sp.PartGroup
			ch.SportCategory = sp.SportCategory
			ch.Region = sp.Region
			if sp.UICategory != "" {
				ch.Category = sp.UICategory
			}
			if ch.Description == "" {
				ch.Description = sp.Description
			}
			if ch.NowDescription == "" {
				ch.NowDescription = sp.Description
			}
			if ch.LogoURL == "" && sp.LogoURL != "" {
				ch.LogoURL = sp.LogoURL
			}
			if sp.CanonicalKey != "" {
				seenKey[sp.CanonicalKey] = true
			}
			if ch.PopularityScore < 200-sp.PriorityRank {
				ch.PopularityScore = maxInt(110, 220-sp.PriorityRank)
			}
			ch.Popular = true
		}
	}

	qLow := strings.ToLower(strings.TrimSpace(query))
	now := time.Now().UTC()
	for idx, src := range iptv.ListFreeLocalChannelSources() {
		if seenKey[src.Canonical] {
			continue
		}
		if catFilter != "" && !strings.EqualFold(catFilter, src.Category) {
			continue
		}
		if qLow != "" && !strings.Contains(strings.ToLower(src.Name), qLow) && !strings.Contains(strings.ToLower(src.Region), qLow) {
			continue
		}
		dto := iptv.LiveChannelDTO{
			ID:              src.ID,
			Name:            src.Name,
			LogoText:        strings.ToUpper(src.Name[:min(3, len(src.Name))]),
			LogoURL:         src.LogoURL,
			LogoClass:       "ch-ps1",
			Dot:             "green",
			Active:          true,
			Category:        src.Category,
			Popular:         true,
			Tracked:         true,
			TrackGroup:      "Kenya_Local_And_PayTV",
			Region:          src.Region,
			Description:     src.Description,
			NowDescription:  src.Description,
			Number:          901 + idx,
			StreamURL:       src.Primary.StreamURL,
			SourceType:      src.Primary.SourceType,
			PopularityScore: 210,
		}
		if slots := iptv.LookupPopularOnlineEPG(context.Background(), src.ID, src.Name, src.Category, src.LogoURL, now); len(slots) > 0 {
			dto.HasLiveEpg = true
			dto.NowPlaying = slots[0].Title
			if slots[0].Description != "" {
				dto.NowDescription = slots[0].Description
			}
			dto.NowEnd = slots[0].EndTime
			dto.NowProgressPct = slots[0].ProgressPct
			dto.NowIcon = slots[0].Backdrop
			if len(slots) > 1 {
				dto.NextUp = slots[1].Title
			}
		}
		channels = append(channels, dto)
	}
	return channels
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

// HandleLiveTVPopularUpcoming returns popular BARB Top 50, Nielsen Top 10, TVMaze Networks airings,
// and major European Football / F1 / Boxing / Fights / Tennis / Wrestling events matched strictly
// against the user's available playable channels.
func (s *Server) HandleLiveTVPopularUpcoming(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	allowNativeDirect := r.URL.Query().Get("direct") == "1" || strings.Contains(strings.ToLower(r.UserAgent()), "streamos")
	var candidates []iptv.ChannelMatchCandidate

	// 1. Prefer connected user's Viu / SkyCast / IPTV curated live channels when signed in
	if claims, ok := auth.ClaimsFromContext(ctx); ok && s.Pool != nil {
		if payload, err := s.getConsolidatedUserIPTVCached(ctx, claims.UserID, allowNativeDirect, false); err == nil && len(payload.Live) > 0 {
			slotsByID := make(map[string][]iptv.EPGSlotDTO, len(payload.EpgRows))
			for _, row := range payload.EpgRows {
				slotsByID[row.Channel.ID] = row.Slots
			}
			for _, ch := range payload.Live {
				slots := slotsByID[ch.ID]
				if len(slots) == 0 {
					slots = iptv.LookupPopularOnlineEPG(ctx, ch.ID, ch.Name, ch.GroupTitle, ch.LogoURL, time.Now().UTC())
				}
				candidates = append(candidates, iptv.ChannelMatchCandidate{
					ID:              ch.ID,
					Name:            ch.Name,
					Category:        ch.GroupTitle,
					Provider:        ch.Provider,
					LogoURL:         ch.LogoURL,
					StreamURL:       ch.StreamURL,
					SourceType:      ch.SourceType,
					NowPlaying:      ch.NowPlaying,
					Tracked:         ch.Tracked,
					PopularityScore: ch.PopularityScore,
					TrackGroup:      ch.TrackGroup,
					Slots:           slots,
				})
			}
		}
	}

	// 2. Fallback to public DB channels + free local stations if user isn't connected to private IPTV
	if len(candidates) == 0 && s.Pool != nil {
		if chs, err := iptv.ListChannelsWithSearch(ctx, s.Pool, "", "", "", 150, 0); err == nil {
			chs = enrichAndInjectPublicTrackedChannels(chs, "", "")
			s.signPublicHTTPChannels(chs, allowNativeDirect)
			epgRows, _ := iptv.BuildEPG(ctx, s.Pool, "")
			slotsByID := make(map[string][]iptv.EPGSlotDTO, len(epgRows))
			for _, row := range epgRows {
				slotsByID[row.Channel.ID] = row.Slots
			}
			for _, ch := range chs {
				slots := slotsByID[ch.ID]
				if len(slots) == 0 {
					slots = iptv.LookupPopularOnlineEPG(ctx, ch.ID, ch.Name, ch.Category, ch.LogoURL, time.Now().UTC())
				}
				candidates = append(candidates, iptv.ChannelMatchCandidate{
					ID:              ch.ID,
					Name:            ch.Name,
					Category:        ch.Category,
					Provider:        ch.SourceType,
					LogoURL:         ch.LogoURL,
					StreamURL:       ch.StreamURL,
					SourceType:      ch.SourceType,
					NowPlaying:      ch.NowPlaying,
					Tracked:         ch.Tracked,
					PopularityScore: ch.PopularityScore,
					TrackGroup:      ch.TrackGroup,
					Slots:           slots,
				})
			}
		}
	}

	// Collect upcoming major European football fixtures (next 72h) alongside charts/OpenF1/TSDB
	var extraSports []iptv.SportsUpcomingEntry
	if s.SportsEngine != nil {
		rep := s.SportsEngine.LoadReplays(ctx, false)
		allFx := append([]sportsengine.MatchFixture(nil), rep.Fixtures...)
		seenFx := make(map[string]bool, len(allFx))
		for _, fx := range allFx {
			seenFx[fx.ID] = true
		}
		for _, fx := range rep.UpcomingFixtures {
			if !seenFx[fx.ID] {
				seenFx[fx.ID] = true
				allFx = append(allFx, fx)
			}
		}
		for _, fx := range allFx {
			prefKeys := fx.BroadcasterKeys
			if len(prefKeys) == 0 {
				prefKeys = preferredBroadcasterKeysForCompetition(fx.Competition)
			}
			badge := "FOOTBALL"
			if fx.IsEPL {
				badge = "EPL"
			} else if fx.IsUCL {
				badge = "UCL"
			}
			score := 132
			if fx.IsLive {
				score = 160
			} else if fx.IsEPL || fx.IsUCL {
				score = 144
			}
			extraSports = append(extraSports, iptv.SportsUpcomingEntry{
				ID:            fx.ID,
				Title:         fx.Title,
				SportKind:     "European Football",
				Competition:   fx.Competition,
				Badge:         badge,
				StartTime:     fx.KickoffISO,
				TimeLabel:     fx.StatusText,
				IsLiveNow:     fx.IsLive,
				Description:   fmt.Sprintf("%s • %s", fx.Competition, fx.StatusText),
				PosterURL:     firstNonEmptyString(fx.CoverURL, fx.HomeLogo, fx.CompetitionLogo),
				PreferredKeys: prefKeys,
				Score:         score,
			})
		}
	}

	snap := iptv.GetChartsAndSportsSnapshot(ctx)
	items := iptv.MatchChartsAndSportsToChannels(candidates, snap, extraSports, time.Now().UTC())
	iptv.EnrichPopularUpcomingArtwork(ctx, items, s.Cfg.TMDBAPIKey)
	if items == nil {
		items = []iptv.LivePopularUpcomingDTO{}
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "items": items})
}

// HandleLiveTVProgramMeta resolves cover/poster artwork and synopsis on demand for any highlighted live/upcoming EPG show.
func (s *Server) HandleLiveTVProgramMeta(w http.ResponseWriter, r *http.Request) {
	title := strings.TrimSpace(r.URL.Query().Get("title"))
	if title == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "missing title"})
		return
	}
	cat := strings.TrimSpace(r.URL.Query().Get("category"))
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()

	res := iptv.LookupShowArtworkAndDesc(ctx, title, cat, s.Cfg.TMDBAPIKey)
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"title":       res.Title,
		"description": res.Description,
		"posterUrl":   res.PosterURL,
		"backdropUrl": res.BackdropURL,
		"source":      res.Source,
	})
}

func preferredBroadcasterKeysForCompetition(comp string) []string {
	low := strings.ToLower(comp)
	switch {
	case strings.Contains(low, "premier league"):
		return []string{"supersportpremierleague", "skysportspremierleague", "skysportsmainevent", "tntsports1", "nbc", "usanetwork", "supersportgrandstand", "canalplusfoot", "optussport1"}
	case strings.Contains(low, "champions league") || strings.Contains(low, "europa"):
		return []string{"tntsports1", "tntsports2", "supersportfootballplus", "supersportpremierleague", "cbssportsnetwork", "tudn", "movistarligadecampeones", "beinsports1", "canalplus"}
	case strings.Contains(low, "la liga"):
		return []string{"supersportlaliga", "espn", "espn2", "espnplus", "movistarlaliga", "premiersports1", "beinsports1", "dazn1"}
	case strings.Contains(low, "bundesliga"):
		return []string{"skysportbundesliga", "espn", "espn2", "skysportsfootball", "supersportfootball", "dazn1", "sat1", "beinsports1"}
	case strings.Contains(low, "serie a"):
		return []string{"tntsports1", "skysportcalcio", "cbssportsnetwork", "supersportfootball", "dazn1", "beinsports1"}
	case strings.Contains(low, "ligue 1"):
		return []string{"beinsports", "beinsports1", "tntsports2", "canalplusfoot", "supersportfootball"}
	default:
		return []string{"supersportfootball", "skysportsfootball", "tntsports1", "espn", "fs1", "beinsports1"}
	}
}

func (s *Server) HandleAdminListTrackedChannels(w http.ResponseWriter, r *http.Request) {
	list, err := iptv.ListTrackedChannelsDB(r.Context(), s.Pool)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "channels": list})
}

func (s *Server) HandleAdminUpsertTrackedChannel(w http.ResponseWriter, r *http.Request) {
	var spec iptv.TrackedChannelSpec
	if err := json.NewDecoder(r.Body).Decode(&spec); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_json"})
		return
	}
	if strings.TrimSpace(spec.Name) == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "missing_name"})
		return
	}
	saved, err := iptv.UpsertTrackedChannelDB(r.Context(), s.Pool, spec)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "channel": saved})
}

func (s *Server) HandleAdminDeleteTrackedChannel(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "missing_id"})
		return
	}
	if s.Pool != nil {
		_, _ = s.Pool.Exec(r.Context(), `DELETE FROM tracked_channels WHERE id = $1`, id)
		if list, err := iptv.ListTrackedChannelsDB(r.Context(), s.Pool); err == nil {
			iptv.RefreshTrackedRegistryInMemory(list)
		}
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}
