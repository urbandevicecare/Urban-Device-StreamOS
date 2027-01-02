package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"unicode"

	"streamflix-api/internal/auth"
)

type UserPreferencesDTO struct {
	OnboardingCompleted bool     `json:"onboardingCompleted"`
	OnboardingSkipped   bool     `json:"onboardingSkipped"`
	EnabledPages        []string `json:"enabledPages"`
	PreferredGenres     []string `json:"preferredGenres"`
	LikedTitleIDs       []string `json:"likedTitleIds"`
	PreferredSports     []string `json:"preferredSports"`
	PreferredLeagues    []string `json:"preferredLeagues"`
	FavoriteTeams       []string `json:"favoriteTeams"`
	PinnedChannelIDs    []string `json:"pinnedChannelIds"`
	ShowAnimeOnHome     bool     `json:"showAnimeOnHome"`
	Region              string   `json:"region"`
	IncludeLocalContent *bool    `json:"includeLocalContent,omitempty"`
}

var allowedRegionCodes = map[string]bool{
	"auto":   true,
	"ke_ea":  true,
	"za":     true,
	"ng_wa":  true,
	"uk":     true,
	"us":     true,
	"eu":     true,
	"in":     true,
	"asia":   true,
	"global": true,
}

func boolPtr(v bool) *bool {
	return &v
}

var defaultConfigurablePages = []string{"movies", "series", "anime", "channels", "sports"}

var allowedConfigurablePages = map[string]bool{
	"movies":   true,
	"series":   true,
	"anime":    true,
	"channels": true,
	"sports":   true,
}

func defaultUserPreferencesDTO() UserPreferencesDTO {
	pages := make([]string, len(defaultConfigurablePages))
	copy(pages, defaultConfigurablePages)
	return UserPreferencesDTO{
		EnabledPages:        pages,
		PreferredGenres:     []string{},
		LikedTitleIDs:       []string{},
		PreferredSports:     []string{},
		PreferredLeagues:    []string{},
		FavoriteTeams:       []string{},
		PinnedChannelIDs:    []string{},
		Region:              "auto",
		IncludeLocalContent: boolPtr(true),
	}
}

func normalizeStringSlice(in []string, max int, lower bool) []string {
	out := make([]string, 0, len(in))
	seen := make(map[string]bool, len(in))
	for _, raw := range in {
		val := strings.TrimSpace(raw)
		if lower {
			val = strings.ToLower(val)
		}
		if val == "" {
			continue
		}
		key := strings.ToLower(val)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, val)
		if max > 0 && len(out) >= max {
			break
		}
	}
	return out
}

func normalizeUserPreferences(in UserPreferencesDTO) UserPreferencesDTO {
	region := strings.ToLower(strings.TrimSpace(in.Region))
	if !allowedRegionCodes[region] {
		region = "auto"
	}
	includeLocal := true
	if in.IncludeLocalContent != nil {
		includeLocal = *in.IncludeLocalContent
	}
	out := UserPreferencesDTO{
		OnboardingCompleted: in.OnboardingCompleted,
		OnboardingSkipped:   in.OnboardingSkipped,
		PreferredGenres:     normalizeStringSlice(in.PreferredGenres, 24, false),
		LikedTitleIDs:       normalizeStringSlice(in.LikedTitleIDs, 30, false),
		PreferredSports:     normalizeStringSlice(in.PreferredSports, 12, false),
		PreferredLeagues:    normalizeStringSlice(in.PreferredLeagues, 16, false),
		FavoriteTeams:       normalizeStringSlice(in.FavoriteTeams, 20, false),
		PinnedChannelIDs:    normalizeStringSlice(in.PinnedChannelIDs, 30, false),
		ShowAnimeOnHome:     in.ShowAnimeOnHome,
		Region:              region,
		IncludeLocalContent: boolPtr(includeLocal),
	}

	rawPages := normalizeStringSlice(in.EnabledPages, len(defaultConfigurablePages), true)
	pages := make([]string, 0, len(rawPages))
	for _, p := range rawPages {
		if allowedConfigurablePages[p] {
			pages = append(pages, p)
		}
	}
	if len(pages) == 0 {
		pages = make([]string, len(defaultConfigurablePages))
		copy(pages, defaultConfigurablePages)
	}
	out.EnabledPages = pages
	return out
}

func normalizePrefTeamKey(name string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(name)) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func (s *Server) HandleGetUserPreferences(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "Authentication required"})
		return
	}

	prefs := defaultUserPreferencesDTO()
	var completed, skipped bool
	var rawJSON []byte
	err := s.Pool.QueryRow(r.Context(), `
		SELECT onboarding_completed, onboarding_skipped, prefs_json
		FROM user_preferences
		WHERE user_id = $1::uuid
	`, claims.UserID).Scan(&completed, &skipped, &rawJSON)
	if err == nil {
		if len(rawJSON) > 0 {
			_ = json.Unmarshal(rawJSON, &prefs)
		}
		prefs.OnboardingCompleted = completed
		prefs.OnboardingSkipped = skipped
		prefs = normalizeUserPreferences(prefs)
	}

	if len(prefs.FavoriteTeams) == 0 {
		rows, qErr := s.Pool.Query(r.Context(), `
			SELECT team_name FROM user_favorite_teams
			WHERE user_id = $1::uuid
			ORDER BY created_at ASC
			LIMIT 20
		`, claims.UserID)
		if qErr == nil {
			defer rows.Close()
			var teams []string
			for rows.Next() {
				var name string
				if sErr := rows.Scan(&name); sErr == nil && strings.TrimSpace(name) != "" {
					teams = append(teams, strings.TrimSpace(name))
				}
			}
			if len(teams) > 0 {
				prefs.FavoriteTeams = normalizeStringSlice(teams, 20, false)
			}
		}
	}

	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"preferences": prefs,
	})
}

func (s *Server) HandleSaveUserPreferences(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "Authentication required"})
		return
	}

	var req UserPreferencesDTO
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid preferences payload"})
		return
	}

	prefs := normalizeUserPreferences(req)
	payloadBytes, err := json.Marshal(prefs)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to serialize preferences"})
		return
	}

	if _, err := s.Pool.Exec(r.Context(), `
		INSERT INTO user_preferences (user_id, onboarding_completed, onboarding_skipped, prefs_json, updated_at)
		VALUES ($1::uuid, $2, $3, $4::jsonb, NOW())
		ON CONFLICT (user_id) DO UPDATE SET
			onboarding_completed = EXCLUDED.onboarding_completed,
			onboarding_skipped = EXCLUDED.onboarding_skipped,
			prefs_json = EXCLUDED.prefs_json,
			updated_at = NOW()
	`, claims.UserID, prefs.OnboardingCompleted, prefs.OnboardingSkipped, string(payloadBytes)); err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to save preferences"})
		return
	}

	for _, teamName := range prefs.FavoriteTeams {
		teamKey := normalizePrefTeamKey(teamName)
		if teamKey == "" {
			continue
		}
		_, _ = s.Pool.Exec(r.Context(), `
			INSERT INTO user_favorite_teams (user_id, team_key, team_name, team_logo)
			VALUES ($1::uuid, $2, $3, '')
			ON CONFLICT (user_id, team_key) DO NOTHING
		`, claims.UserID, teamKey, teamName)
	}

	if len(prefs.LikedTitleIDs) > 0 {
		_, _ = s.Pool.Exec(r.Context(), `
			INSERT INTO user_lists (user_id, media_item_id, list_type)
			SELECT $1::uuid, m.id, 'favorite'
			FROM media_items m
			WHERE m.id = ANY($2::text[])
			ON CONFLICT (user_id, media_item_id, list_type) DO NOTHING
		`, claims.UserID, prefs.LikedTitleIDs)
	}

	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"preferences": prefs,
	})
}
