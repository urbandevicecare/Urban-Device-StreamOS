package api

import (
	"context"
	"encoding/json"
	"fmt"
	"html"
	"log"
	"net/http"
	"sort"
	"strings"
	"time"

	"streamflix-api/internal/auth"
	"streamflix-api/internal/iptv"
	"streamflix-api/internal/sportsengine"
)

type FavoriteTeamDTO struct {
	TeamKey   string `json:"teamKey"`
	TeamName  string `json:"teamName"`
	TeamLogo  string `json:"teamLogo,omitempty"`
	CreatedAt string `json:"createdAt,omitempty"`
}

type MatchReminderDTO struct {
	FixtureID    string `json:"fixtureId"`
	MatchTitle   string `json:"matchTitle"`
	Competition  string `json:"competition,omitempty"`
	HomeTeam     string `json:"homeTeam,omitempty"`
	AwayTeam     string `json:"awayTeam,omitempty"`
	ChannelID    string `json:"channelId,omitempty"`
	ChannelName  string `json:"channelName,omitempty"`
	KickoffISO   string `json:"kickoffIso"`
	EmailEnabled bool   `json:"emailEnabled"`
	CreatedAt    string `json:"createdAt,omitempty"`
}

type DueMatchAlertDTO struct {
	ID              string                            `json:"id"`
	FixtureID       string                            `json:"fixtureId"`
	MatchTitle      string                            `json:"matchTitle"`
	Competition     string                            `json:"competition"`
	KickoffISO      string                            `json:"kickoffIso"`
	MinutesToKick   int                               `json:"minutesToKick"`
	IsLive          bool                              `json:"isLive"`
	Reason          string                            `json:"reason"` // "favorite_team" | "reminder"
	ChannelID       string                            `json:"channelId,omitempty"`
	ChannelName     string                            `json:"channelName,omitempty"`
	Provider        string                            `json:"provider,omitempty"`
	StreamURL       string                            `json:"streamUrl,omitempty"`
	SourceType      string                            `json:"sourceType,omitempty"`
	MatchedChannels []sportsengine.MatchedBroadcastChannel `json:"matchedChannels,omitempty"`
}

var teamKeyAliases = map[string]string{
	"man utd":                  "manchesterunited",
	"man united":               "manchesterunited",
	"manchester united":        "manchesterunited",
	"man city":                 "manchestercity",
	"manchester city":          "manchestercity",
	"spurs":                    "tottenhamhotspur",
	"tottenham":                "tottenhamhotspur",
	"tottenham hotspur":        "tottenhamhotspur",
	"wolves":                   "wolverhamptonwanderers",
	"wolverhampton":            "wolverhamptonwanderers",
	"nottm forest":             "nottinghamforest",
	"nottingham forest":        "nottinghamforest",
	"psg":                      "parissaintgermain",
	"paris sg":                 "parissaintgermain",
	"paris saint germain":      "parissaintgermain",
	"barca":                    "barcelona",
	"fc barcelona":             "barcelona",
	"atleti":                   "atleticomadrid",
	"atletico":                 "atleticomadrid",
	"atletico madrid":          "atleticomadrid",
	"bayern":                   "bayernmunich",
	"bayern munich":            "bayernmunich",
	"inter":                    "intermilan",
	"inter milan":              "intermilan",
	"internazionale":           "intermilan",
	"ac milan":                 "milan",
	"juve":                     "juventus",
	"newcastle":                "newcastleunited",
	"west ham":                 "westhamunited",
	"brighton":                 "brightonhovealbion",
	"brighton and hove albion": "brightonhovealbion",
}

// NormalizeTeamKey canonicalizes football club names and common nicknames/abbreviations for matching.
func NormalizeTeamKey(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	s = strings.NewReplacer(
		"&amp;", " and ",
		"é", "e", "è", "e", "á", "a", "ó", "o", "ú", "u", "í", "i", "ñ", "n",
		"-", " ", "'", "", ".", " ",
	).Replace(s)
	words := strings.Fields(s)
	kept := make([]string, 0, len(words))
	for _, w := range words {
		switch w {
		case "fc", "cf", "afc", "sc", "ac", "fk", "the", "and":
			continue
		}
		kept = append(kept, w)
	}
	spaceJoined := strings.Join(kept, " ")
	if alias, ok := teamKeyAliases[spaceJoined]; ok {
		return alias
	}
	if alias, ok := teamKeyAliases[strings.TrimSpace(s)]; ok {
		return alias
	}
	var b strings.Builder
	for i := 0; i < len(spaceJoined); i++ {
		c := spaceJoined[i]
		if (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') {
			b.WriteByte(c)
		}
	}
	return b.String()
}

func (s *Server) loadUserOrPublicLiveChannels(ctx context.Context, allowNativeDirect bool) []PrivateIPTVItemDTO {
	var privateChannels []PrivateIPTVItemDTO
	seen := make(map[string]bool)
	if claims, ok := auth.ClaimsFromContext(ctx); ok && s.Pool != nil {
		if payload, err := s.getConsolidatedUserIPTVCached(ctx, claims.UserID, allowNativeDirect, false); err == nil && len(payload.Live) > 0 {
			privateChannels = make([]PrivateIPTVItemDTO, 0, len(payload.Live))
			for _, ch := range payload.Live {
				if ch.ID != "" {
					seen[ch.ID] = true
				}
				privateChannels = append(privateChannels, ch)
			}
		}
	}
	if s.Pool == nil {
		return privateChannels
	}
	chs, err := iptv.ListChannelsWithSearch(ctx, s.Pool, "", "", "", 150, 0)
	if err != nil || len(chs) == 0 {
		return privateChannels
	}
	chs = enrichAndInjectPublicTrackedChannels(chs, "", "")
	s.signPublicHTTPChannels(chs, allowNativeDirect)
	out := make([]PrivateIPTVItemDTO, 0, len(privateChannels)+len(chs))
	out = append(out, privateChannels...)
	for _, ch := range chs {
		if ch.ID != "" && seen[ch.ID] {
			continue
		}
		seen[ch.ID] = true
		out = append(out, PrivateIPTVItemDTO{
			ID:              ch.ID,
			Name:            ch.Name,
			GroupTitle:      ch.Category,
			LogoURL:         ch.LogoURL,
			StreamURL:       ch.StreamURL,
			SourceType:      ch.SourceType,
			Kind:            "live",
			Provider:        "free",
			Popular:         ch.Popular,
			PopularityScore: ch.PopularityScore,
			Tracked:         ch.Tracked,
			TrackGroup:      ch.TrackGroup,
			NowPlaying:      ch.NowPlaying,
		})
	}
	return out
}

func BuildDueMatchAlerts(
	favorites []FavoriteTeamDTO,
	reminders []MatchReminderDTO,
	fixtures []sportsengine.MatchFixture,
	channels []PrivateIPTVItemDTO,
	now time.Time,
) []DueMatchAlertDTO {
	favKeys := make(map[string]bool, len(favorites))
	for _, f := range favorites {
		if k := NormalizeTeamKey(f.TeamName); k != "" {
			favKeys[k] = true
		} else if f.TeamKey != "" {
			favKeys[f.TeamKey] = true
		}
	}
	remByFixture := make(map[string]MatchReminderDTO, len(reminders))
	remByTitle := make(map[string]MatchReminderDTO, len(reminders))
	for _, rem := range reminders {
		if rem.FixtureID != "" {
			remByFixture[rem.FixtureID] = rem
		}
		if t := strings.ToLower(strings.TrimSpace(rem.MatchTitle)); t != "" {
			remByTitle[t] = rem
		}
	}

	seen := make(map[string]bool)
	alerts := make([]DueMatchAlertDTO, 0, 8)
	for _, fx := range fixtures {
		kickoff, err := time.Parse(time.RFC3339, strings.TrimSpace(fx.KickoffISO))
		if err != nil && fx.MatchTimeUnix > 0 {
			kickoff = time.Unix(fx.MatchTimeUnix, 0).UTC()
		}
		if kickoff.IsZero() {
			continue
		}
		mins := int(kickoff.Sub(now).Minutes())
		isDueWindow := fx.IsLive || (mins <= 20 && mins >= -95)
		if !isDueWindow {
			continue
		}

		homeKey := NormalizeTeamKey(fx.HomeTeam)
		awayKey := NormalizeTeamKey(fx.AwayTeam)
		isFav := (homeKey != "" && favKeys[homeKey]) || (awayKey != "" && favKeys[awayKey])
		rem, hasRem := remByFixture[fx.ID]
		if !hasRem {
			rem, hasRem = remByTitle[strings.ToLower(strings.TrimSpace(fx.Title))]
		}
		if !isFav && !hasRem {
			continue
		}

		dedupKey := strings.ToLower(strings.TrimSpace(fx.Title))
		if dedupKey == "" {
			dedupKey = fx.ID
		}
		if seen[dedupKey] {
			continue
		}
		seen[dedupKey] = true

		matched := fx.MatchedChannels
		if len(matched) == 0 && len(channels) > 0 {
			matched = MatchFixtureToBroadcastChannels(fx, channels)
		}

		chID, chName, prov, streamURL, srcType := "", "", "", "", ""
		if len(matched) > 0 {
			chID = matched[0].ChannelID
			chName = matched[0].ChannelName
			prov = matched[0].Provider
			streamURL = matched[0].StreamURL
			srcType = matched[0].SourceType
		} else if hasRem && rem.ChannelName != "" {
			chID = rem.ChannelID
			chName = rem.ChannelName
		}

		reason := "favorite_team"
		if hasRem {
			reason = "reminder"
		}
		alerts = append(alerts, DueMatchAlertDTO{
			ID:              "alert-" + fx.ID,
			FixtureID:       fx.ID,
			MatchTitle:      fx.Title,
			Competition:     fx.Competition,
			KickoffISO:      kickoff.UTC().Format(time.RFC3339),
			MinutesToKick:   mins,
			IsLive:          fx.IsLive || mins <= 0,
			Reason:          reason,
			ChannelID:       chID,
			ChannelName:     chName,
			Provider:        prov,
			StreamURL:       streamURL,
			SourceType:      srcType,
			MatchedChannels: matched,
		})
	}

	sort.SliceStable(alerts, func(i, j int) bool {
		if alerts[i].IsLive != alerts[j].IsLive {
			return alerts[i].IsLive
		}
		return alerts[i].MinutesToKick < alerts[j].MinutesToKick
	})
	return alerts
}

func (s *Server) listUserSportsPreferences(ctx context.Context, userID string) ([]FavoriteTeamDTO, []MatchReminderDTO) {
	if s.Pool == nil || strings.TrimSpace(userID) == "" {
		return []FavoriteTeamDTO{}, []MatchReminderDTO{}
	}
	teams := make([]FavoriteTeamDTO, 0, 12)
	if rows, err := s.Pool.Query(ctx, `
		SELECT team_key, team_name, team_logo, created_at
		FROM user_favorite_teams
		WHERE user_id = $1::uuid
		ORDER BY created_at DESC
	`, userID); err == nil {
		defer rows.Close()
		for rows.Next() {
			var it FavoriteTeamDTO
			var ts time.Time
			if rows.Scan(&it.TeamKey, &it.TeamName, &it.TeamLogo, &ts) == nil {
				it.CreatedAt = ts.UTC().Format(time.RFC3339)
				teams = append(teams, it)
			}
		}
	}

	reminders := make([]MatchReminderDTO, 0, 16)
	if rows, err := s.Pool.Query(ctx, `
		SELECT fixture_id, match_title, competition, home_team, away_team, channel_id, channel_name, kickoff_at, email_enabled, created_at
		FROM user_match_reminders
		WHERE user_id = $1::uuid AND kickoff_at > NOW() - INTERVAL '3 hours'
		ORDER BY kickoff_at ASC
	`, userID); err == nil {
		defer rows.Close()
		for rows.Next() {
			var it MatchReminderDTO
			var kick, created time.Time
			if rows.Scan(&it.FixtureID, &it.MatchTitle, &it.Competition, &it.HomeTeam, &it.AwayTeam, &it.ChannelID, &it.ChannelName, &kick, &it.EmailEnabled, &created) == nil {
				it.KickoffISO = kick.UTC().Format(time.RFC3339)
				it.CreatedAt = created.UTC().Format(time.RFC3339)
				reminders = append(reminders, it)
			}
		}
	}
	return teams, reminders
}

// HandleGetSportsPreferences returns the signed-in user's favourited teams, match reminders, and due kickoff alerts.
func (s *Server) HandleGetSportsPreferences(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}
	teams, reminders := s.listUserSportsPreferences(r.Context(), claims.UserID)

	allowNativeDirect := r.URL.Query().Get("direct") == "1" || strings.Contains(strings.ToLower(r.UserAgent()), "streamos")
	channels := s.loadUserOrPublicLiveChannels(r.Context(), allowNativeDirect)
	var allFixtures []sportsengine.MatchFixture
	if s.SportsEngine != nil {
		rep := s.SportsEngine.LoadReplays(r.Context(), false)
		allFixtures = append(allFixtures, rep.Fixtures...)
		allFixtures = append(allFixtures, rep.UpcomingFixtures...)
	}
	alerts := BuildDueMatchAlerts(teams, reminders, allFixtures, channels, time.Now().UTC())
	if alerts == nil {
		alerts = []DueMatchAlertDTO{}
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"favoriteTeams": teams,
		"reminders":     reminders,
		"dueAlerts":     alerts,
	})
}

// HandleToggleFavoriteTeam adds or removes a favourited football club for the signed-in user.
func (s *Server) HandleToggleFavoriteTeam(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}
	if s.Pool == nil {
		auth.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "db_unavailable"})
		return
	}
	var body struct {
		TeamName string `json:"teamName"`
		TeamLogo string `json:"teamLogo"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || strings.TrimSpace(body.TeamName) == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "missing_team_name"})
		return
	}
	teamName := strings.TrimSpace(body.TeamName)
	teamKey := NormalizeTeamKey(teamName)
	if teamKey == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_team_name"})
		return
	}

	var exists bool
	_ = s.Pool.QueryRow(r.Context(), `
		SELECT EXISTS(SELECT 1 FROM user_favorite_teams WHERE user_id = $1::uuid AND team_key = $2)
	`, claims.UserID, teamKey).Scan(&exists)

	added := false
	if exists {
		_, _ = s.Pool.Exec(r.Context(), `
			DELETE FROM user_favorite_teams WHERE user_id = $1::uuid AND team_key = $2
		`, claims.UserID, teamKey)
	} else {
		_, err := s.Pool.Exec(r.Context(), `
			INSERT INTO user_favorite_teams (user_id, team_key, team_name, team_logo)
			VALUES ($1::uuid, $2, $3, $4)
			ON CONFLICT (user_id, team_key) DO UPDATE SET
				team_name = EXCLUDED.team_name,
				team_logo = CASE WHEN EXCLUDED.team_logo <> '' THEN EXCLUDED.team_logo ELSE user_favorite_teams.team_logo END
		`, claims.UserID, teamKey, teamName, strings.TrimSpace(body.TeamLogo))
		if err != nil {
			auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		added = true
	}

	teams, _ := s.listUserSportsPreferences(r.Context(), claims.UserID)
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"added":         added,
		"teamKey":       teamKey,
		"favoriteTeams": teams,
	})
}

// HandleToggleMatchReminder toggles a pre-kickoff match reminder for a fixture.
func (s *Server) HandleToggleMatchReminder(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}
	if s.Pool == nil {
		auth.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "db_unavailable"})
		return
	}
	var body struct {
		FixtureID    string `json:"fixtureId"`
		MatchTitle   string `json:"matchTitle"`
		Competition  string `json:"competition"`
		HomeTeam     string `json:"homeTeam"`
		AwayTeam     string `json:"awayTeam"`
		ChannelID    string `json:"channelId"`
		ChannelName  string `json:"channelName"`
		KickoffISO   string `json:"kickoffIso"`
		EmailEnabled *bool  `json:"emailEnabled"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || strings.TrimSpace(body.FixtureID) == "" || strings.TrimSpace(body.MatchTitle) == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "missing_fixture_details"})
		return
	}

	fixtureID := strings.TrimSpace(body.FixtureID)
	var exists bool
	_ = s.Pool.QueryRow(r.Context(), `
		SELECT EXISTS(SELECT 1 FROM user_match_reminders WHERE user_id = $1::uuid AND fixture_id = $2)
	`, claims.UserID, fixtureID).Scan(&exists)

	added := false
	if exists {
		_, _ = s.Pool.Exec(r.Context(), `
			DELETE FROM user_match_reminders WHERE user_id = $1::uuid AND fixture_id = $2
		`, claims.UserID, fixtureID)
	} else {
		kickoffAt, err := time.Parse(time.RFC3339, strings.TrimSpace(body.KickoffISO))
		if err != nil {
			kickoffAt = time.Now().UTC().Add(30 * time.Minute)
		}
		emailEnabled := true
		if body.EmailEnabled != nil {
			emailEnabled = *body.EmailEnabled
		}
		_, insErr := s.Pool.Exec(r.Context(), `
			INSERT INTO user_match_reminders (
				user_id, fixture_id, match_title, competition, home_team, away_team, channel_id, channel_name, kickoff_at, email_enabled
			) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10)
			ON CONFLICT (user_id, fixture_id) DO UPDATE SET
				channel_id = EXCLUDED.channel_id,
				channel_name = EXCLUDED.channel_name,
				kickoff_at = EXCLUDED.kickoff_at,
				email_enabled = EXCLUDED.email_enabled
		`, claims.UserID, fixtureID, strings.TrimSpace(body.MatchTitle), strings.TrimSpace(body.Competition),
			strings.TrimSpace(body.HomeTeam), strings.TrimSpace(body.AwayTeam),
			strings.TrimSpace(body.ChannelID), strings.TrimSpace(body.ChannelName), kickoffAt.UTC(), emailEnabled)
		if insErr != nil {
			auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": insErr.Error()})
			return
		}
		added = true
	}

	_, reminders := s.listUserSportsPreferences(r.Context(), claims.UserID)
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"added":     added,
		"reminders": reminders,
	})
}

// BuildMatchReminderEmail formats a clean plain-text + HTML kickoff alert email with a 1-click Watch Live link.
func BuildMatchReminderEmail(matchTitle, competition, channelName, kickoffLabel, appURL string) (subject, textBody, htmlBody string) {
	cleanURL := strings.TrimRight(strings.TrimSpace(appURL), "/")
	if cleanURL == "" {
		cleanURL = "https://streamos.urbandevicecare.co.uk"
	}
	watchURL := cleanURL + "/?nav=sports"
	chPart := ""
	if strings.TrimSpace(channelName) != "" {
		chPart = " on " + strings.TrimSpace(channelName)
	}
	subject = fmt.Sprintf("Kickoff Soon: %s%s", matchTitle, chPart)
	textBody = fmt.Sprintf(
		"Match Reminder (%s)\n\n%s is kicking off at %s%s.\n\nWatch Live on StreamOS:\n%s\n",
		competition, matchTitle, kickoffLabel, chPart, watchURL,
	)
	htmlBody = fmt.Sprintf(`<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#0b0f17;color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
    <div style="max-width:520px;margin:0 auto;background:#131b2b;border:1px solid rgba(255,255,255,0.12);padding:24px;">
      <div style="font-size:11px;letter-spacing:1.4px;text-transform:uppercase;color:#34d399;font-weight:700;">Match Kickoff Reminder • %s</div>
      <h2 style="margin:10px 0 8px;font-size:20px;color:#ffffff;">%s</h2>
      <p style="margin:0 0 18px;font-size:14px;color:#cbd5e1;line-height:1.5;">
        Kickoff: <strong>%s</strong>%s
      </p>
      <a href="%s" style="display:inline-block;padding:10px 18px;background:#e50914;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;">Watch on StreamOS</a>
    </div>
  </body>
</html>`,
		html.EscapeString(competition),
		html.EscapeString(matchTitle),
		html.EscapeString(kickoffLabel),
		html.EscapeString(chPart),
		html.EscapeString(watchURL),
	)
	return subject, textBody, htmlBody
}

func (s *Server) publicAppOrigin() string {
	for _, o := range s.Cfg.AllowedOrigins {
		trimmed := strings.TrimSpace(strings.TrimRight(o, "/"))
		if strings.HasPrefix(trimmed, "https://") && !strings.Contains(trimmed, "localhost") {
			return trimmed
		}
	}
	return "https://streamos.urbandevicecare.co.uk"
}

// DispatchDueMatchReminderEmails scans due saved reminders and favourited-team upcoming fixtures within 20m and sends deduplicated alerts via SMTP.
func (s *Server) DispatchDueMatchReminderEmails(ctx context.Context) int {
	if s.Pool == nil || !s.Cfg.SMTPEnabled() {
		return 0
	}
	sentCount := 0
	now := time.Now().UTC()

	// 1. Saved per-match reminders starting within 20 minutes
	rows, err := s.Pool.Query(ctx, `
		SELECT r.user_id::text, u.email, r.fixture_id, r.match_title, r.competition, r.channel_name, r.kickoff_at
		FROM user_match_reminders r
		JOIN users u ON u.id = r.user_id
		WHERE r.email_enabled = TRUE
		  AND r.notified_15m_at IS NULL
		  AND u.status = 'approved'
		  AND r.kickoff_at BETWEEN NOW() - INTERVAL '5 minutes' AND NOW() + INTERVAL '20 minutes'
		ORDER BY r.kickoff_at ASC
		LIMIT 50
	`)
	if err == nil {
		type dueRow struct {
			userID, email, fixtureID, title, comp, channel string
			kickoff                                        time.Time
		}
		var queue []dueRow
		for rows.Next() {
			var dr dueRow
			if rows.Scan(&dr.userID, &dr.email, &dr.fixtureID, &dr.title, &dr.comp, &dr.channel, &dr.kickoff) == nil {
				queue = append(queue, dr)
			}
		}
		rows.Close()

		for _, dr := range queue {
			subj, txt, htm := BuildMatchReminderEmail(dr.title, dr.comp, dr.channel, dr.kickoff.UTC().Format("15:04 UTC"), s.publicAppOrigin())
			if sendErr := auth.SendHTMLNotificationEmail(ctx, s.Cfg, dr.email, subj, txt, htm); sendErr != nil {
				log.Printf("[sports-reminders] email error for %s (%s): %v", dr.email, dr.title, sendErr)
				continue
			}
			_, _ = s.Pool.Exec(ctx, `
				UPDATE user_match_reminders SET notified_15m_at = NOW()
				WHERE user_id = $1::uuid AND fixture_id = $2
			`, dr.userID, dr.fixtureID)
			sentCount++
		}
	}

	// 2. Also notify users who favourited a team playing in <= 20m (auto-insert into user_match_reminders with notified_15m_at set to dedup)
	if s.SportsEngine != nil {
		rep := s.SportsEngine.LoadReplays(ctx, false)
		allFx := append([]sportsengine.MatchFixture(nil), rep.Fixtures...)
		allFx = append(allFx, rep.UpcomingFixtures...)
		soonFx := make([]sportsengine.MatchFixture, 0, len(allFx))
		for _, fx := range allFx {
			kTime, kErr := time.Parse(time.RFC3339, fx.KickoffISO)
			if kErr != nil && fx.MatchTimeUnix > 0 {
				kTime = time.Unix(fx.MatchTimeUnix, 0).UTC()
			}
			if kTime.IsZero() {
				continue
			}
			diff := kTime.Sub(now)
			if diff >= -5*time.Minute && diff <= 20*time.Minute {
				soonFx = append(soonFx, fx)
			}
		}
		if len(soonFx) > 0 {
			fRows, fErr := s.Pool.Query(ctx, `
				SELECT ft.user_id::text, u.email, ft.team_key
				FROM user_favorite_teams ft
				JOIN users u ON u.id = ft.user_id
				WHERE u.status = 'approved'
			`)
			if fErr == nil {
				type favUser struct {
					userID, email, teamKey string
				}
				var favUsers []favUser
				for fRows.Next() {
					var fu favUser
					if fRows.Scan(&fu.userID, &fu.email, &fu.teamKey) == nil {
						favUsers = append(favUsers, fu)
					}
				}
				fRows.Close()

				for _, fu := range favUsers {
					for _, fx := range soonFx {
						if NormalizeTeamKey(fx.HomeTeam) != fu.teamKey && NormalizeTeamKey(fx.AwayTeam) != fu.teamKey {
							continue
						}
						var alreadySent bool
						_ = s.Pool.QueryRow(ctx, `
							SELECT EXISTS(SELECT 1 FROM user_match_reminders WHERE user_id = $1::uuid AND fixture_id = $2)
						`, fu.userID, fx.ID).Scan(&alreadySent)
						if alreadySent {
							continue
						}
						chName := ""
						if len(fx.Broadcasters) > 0 {
							chName = fx.Broadcasters[0]
						}
						kTime := time.Unix(fx.MatchTimeUnix, 0).UTC()
						subj, txt, htm := BuildMatchReminderEmail(fx.Title, fx.Competition, chName, kTime.Format("15:04 UTC"), s.publicAppOrigin())
						if sendErr := auth.SendHTMLNotificationEmail(ctx, s.Cfg, fu.email, subj, txt, htm); sendErr == nil {
							_, _ = s.Pool.Exec(ctx, `
								INSERT INTO user_match_reminders (
									user_id, fixture_id, match_title, competition, home_team, away_team, channel_name, kickoff_at, email_enabled, notified_15m_at
								) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, TRUE, NOW())
								ON CONFLICT (user_id, fixture_id) DO UPDATE SET notified_15m_at = COALESCE(user_match_reminders.notified_15m_at, NOW())
							`, fu.userID, fx.ID, fx.Title, fx.Competition, fx.HomeTeam, fx.AwayTeam, chName, kTime)
							sentCount++
						}
					}
				}
			}
		}
	}

	return sentCount
}
