package sportsengine

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

const camelTokenAESKeyHex = "b5521549a83a1f005ada2c5d889872a151afd95851ff600b47cccdaedfa38dc5"

var (
	camelHTTPClient = &http.Client{Timeout: 8 * time.Second}
	nextFPushRe     = regexp.MustCompile(`(?s)self\.__next_f\.push\(\[1,"(.*?)"\]\)`)
)

type camelTeam struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	NameEn      string `json:"name_en"`
	ShortName   string `json:"short_name"`
	Logo        string `json:"logo"`
	CountryLogo string `json:"country_logo"`
}

type camelCompetition struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	NameEn string `json:"name_en"`
	Logo   string `json:"logo"`
}

type camelCoverage struct {
	HasStream int `json:"has_stream"`
	MLive     int `json:"mlive"`
}

type camelMatchRaw struct {
	ID          string            `json:"id"`
	MatchTime   int64             `json:"match_time"`
	StatusID    int               `json:"status_id"`
	HomeScores  []int             `json:"home_scores"`
	AwayScores  []int             `json:"away_scores"`
	HomeTeam    camelTeam         `json:"home_team"`
	AwayTeam    camelTeam         `json:"away_team"`
	Competition *camelCompetition `json:"competition,omitempty"`
	Coverage    camelCoverage     `json:"coverage"`
	HasCustom   int               `json:"has_custom_stream"`
	IsBlocked   int               `json:"is_blocked"`
	SEOBlocked  int               `json:"seo_blocked"`
}

type camelCompetitionGroup struct {
	Competition camelCompetition `json:"competition"`
	Match       []camelMatchRaw  `json:"match"`
}

type camelHomeMatchResp struct {
	Status int `json:"status"`
	Data   struct {
		LivingGroup []camelCompetitionGroup `json:"living_group"`
		HotGroup    []camelCompetitionGroup `json:"hot_group"`
		OtherGroup  []camelCompetitionGroup `json:"other_group"`
	} `json:"data"`
}

type camelStreamEntry struct {
	StreamURL     string `json:"streamUrl"`
	StreamURLM3u8 string `json:"streamUrlM3u8"`
	MatchTime     int64  `json:"matchTime"`
	IsBackup      int    `json:"isBackup"`
	IsCustom      int    `json:"isCustom"`
}

type camelStreamListResp struct {
	Status int                `json:"status"`
	Data   []camelStreamEntry `json:"data"`
}

type camelAnchorsResp struct {
	Code   int `json:"code"`
	Detail struct {
		Streams []camelStreamEntry `json:"streams"`
	} `json:"detail"`
}

type camelTokenResp struct {
	Status int `json:"status"`
	Data   struct {
		TxTime   string `json:"txTime"`
		TxSecret string `json:"txSecret"`
	} `json:"data"`
}

// TeamCrests holds resolved club badge and competition logo URLs for a team or fixture.
type TeamCrests struct {
	Logo            string
	CompetitionLogo string
}

// ParseCamelHomeMatchJSON parses camel1.tv's home_match JSON into ranked MatchFixture items (<= 15m live/starting soon) and a team crest index.
func ParseCamelHomeMatchJSON(rawJSON string, now time.Time) ([]MatchFixture, map[string]TeamCrests) {
	return ParseCamelHomeMatchJSONWithWindow(rawJSON, now, 900)
}

// ParseCamelHomeMatchJSONWithWindow parses camel1.tv's home_match JSON with a configurable upcoming lookahead window in seconds.
func ParseCamelHomeMatchJSONWithWindow(rawJSON string, now time.Time, maxAheadSec int64) ([]MatchFixture, map[string]TeamCrests) {
	var resp camelHomeMatchResp
	if err := json.Unmarshal([]byte(rawJSON), &resp); err != nil {
		return nil, nil
	}

	out := make([]MatchFixture, 0, 64)
	crests := make(map[string]TeamCrests, 128)
	ingestGroups := func(groups []camelCompetitionGroup, groupWeight int) {
		for _, g := range groups {
			comp := g.Competition
			for _, m := range g.Match {
				if fx, includeFixture, ok := buildCamelFixtureWithWindow(m, comp, groupWeight, now, maxAheadSec); ok {
					recordTeamCrest(crests, fx.HomeTeam, fx.HomeLogo, fx.CompetitionLogo)
					recordTeamCrest(crests, fx.AwayTeam, fx.AwayLogo, fx.CompetitionLogo)
					if includeFixture {
						out = append(out, fx)
					}
				}
			}
		}
	}

	ingestGroups(resp.Data.LivingGroup, 40)
	ingestGroups(resp.Data.HotGroup, 20)
	ingestGroups(resp.Data.OtherGroup, 0)

	deduped := dedupeAndRankFixtures(out)
	return deduped, crests
}

// ParseCamelLeagueSSRHTML extracts upcoming (<= 15m) and live fixtures embedded in camel1.tv Next.js SSR league pages.
func ParseCamelLeagueSSRHTML(rawHTML string, defaultComp camelCompetition, now time.Time) ([]MatchFixture, map[string]TeamCrests) {
	return ParseCamelLeagueSSRHTMLWithWindow(rawHTML, defaultComp, now, 900)
}

// ParseCamelLeagueSSRHTMLWithWindow extracts live + upcoming fixtures within maxAheadSec seconds from camel1.tv SSR HTML.
func ParseCamelLeagueSSRHTMLWithWindow(rawHTML string, defaultComp camelCompetition, now time.Time, maxAheadSec int64) ([]MatchFixture, map[string]TeamCrests) {
	pushes := nextFPushRe.FindAllStringSubmatch(rawHTML, -1)
	if len(pushes) == 0 {
		return nil, nil
	}

	var combined strings.Builder
	for _, m := range pushes {
		if len(m) < 2 {
			continue
		}
		var unquoted string
		if err := json.Unmarshal([]byte(`"`+m[1]+`"`), &unquoted); err != nil {
			continue
		}
		combined.WriteString(unquoted)
		combined.WriteByte('\n')
	}

	text := combined.String()
	matches := extractCamelMatchObjectsFromText(text)
	if len(matches) == 0 {
		return nil, nil
	}

	out := make([]MatchFixture, 0, len(matches))
	crests := make(map[string]TeamCrests, len(matches)*2)
	for _, m := range matches {
		comp := defaultComp
		if m.Competition != nil && (m.Competition.NameEn != "" || m.Competition.Name != "") {
			comp = *m.Competition
		}
		if fx, includeFixture, ok := buildCamelFixtureWithWindow(m, comp, 30, now, maxAheadSec); ok {
			recordTeamCrest(crests, fx.HomeTeam, fx.HomeLogo, fx.CompetitionLogo)
			recordTeamCrest(crests, fx.AwayTeam, fx.AwayLogo, fx.CompetitionLogo)
			if includeFixture {
				out = append(out, fx)
			}
		}
	}
	return dedupeAndRankFixtures(out), crests
}

func extractCamelMatchObjectsFromText(text string) []camelMatchRaw {
	var out []camelMatchRaw
	searchStart := 0
	for {
		idx := strings.Index(text[searchStart:], `"home_team":`)
		if idx < 0 {
			break
		}
		pos := searchStart + idx
		searchStart = pos + len(`"home_team":`)

		// Walk backward to the enclosing '{' of the match JSON object.
		objStart := -1
		depth := 0
		inString := false
		escaped := false
		for i := pos - 1; i >= 0 && pos-i < 4096; i-- {
			ch := text[i]
			if ch == '"' && (i == 0 || text[i-1] != '\\') {
				inString = !inString
				continue
			}
			if inString {
				continue
			}
			_ = escaped
			if ch == '}' {
				depth++
			} else if ch == '{' {
				if depth == 0 {
					objStart = i
					break
				}
				depth--
			}
		}
		if objStart < 0 {
			continue
		}

		// Walk forward to matching '}'.
		objEnd := findBalancedJSONObjectEnd(text, objStart, 8192)
		if objEnd <= objStart {
			continue
		}
		var m camelMatchRaw
		if err := json.Unmarshal([]byte(text[objStart:objEnd]), &m); err != nil {
			continue
		}
		if m.ID == "" || (m.HomeTeam.NameEn == "" && m.HomeTeam.Name == "") || (m.AwayTeam.NameEn == "" && m.AwayTeam.Name == "") {
			continue
		}
		out = append(out, m)
		searchStart = objEnd
	}
	return out
}

func findBalancedJSONObjectEnd(s string, start int, maxLen int) int {
	depth := 0
	inString := false
	escaped := false
	limit := start + maxLen
	if limit > len(s) {
		limit = len(s)
	}
	for i := start; i < limit; i++ {
		ch := s[i]
		if escaped {
			escaped = false
			continue
		}
		if ch == '\\' && inString {
			escaped = true
			continue
		}
		if ch == '"' {
			inString = !inString
			continue
		}
		if inString {
			continue
		}
		if ch == '{' {
			depth++
		} else if ch == '}' {
			depth--
			if depth == 0 {
				return i + 1
			}
		}
	}
	return -1
}

func buildCamelFixtureWithWindow(m camelMatchRaw, comp camelCompetition, groupWeight int, now time.Time, maxAheadSec int64) (MatchFixture, bool, bool) {
	if m.IsBlocked == 1 || m.SEOBlocked == 1 {
		return MatchFixture{}, false, false
	}
	home := strings.TrimSpace(m.HomeTeam.NameEn)
	if home == "" {
		home = strings.TrimSpace(m.HomeTeam.Name)
	}
	away := strings.TrimSpace(m.AwayTeam.NameEn)
	if away == "" {
		away = strings.TrimSpace(m.AwayTeam.Name)
	}
	if home == "" || away == "" || m.ID == "" {
		return MatchFixture{}, false, false
	}

	compName := strings.TrimSpace(comp.NameEn)
	if compName == "" {
		compName = strings.TrimSpace(comp.Name)
	}
	lowerComp := strings.ToLower(compName)
	isMajorEur := IsMajorEuropeanCompetition(comp.ID, compName)
	isEPL := isMajorEur && (strings.Contains(lowerComp, "english premier league") || lowerComp == "premier league" || comp.ID == "jednm9whz0ryox8")
	isUCL := isMajorEur && (comp.ID == "z8yomo4h7wq0j6l" || strings.Contains(lowerComp, "uefa champions league") || strings.Contains(lowerComp, "european champions league"))
	switch {
	case isEPL:
		compName = "Premier League"
	case isUCL:
		compName = "UEFA Champions League"
	case isMajorEur && (lowerComp == "spanish la liga" || lowerComp == "la liga" || comp.ID == "vl7oqdehlyr510j"):
		compName = "La Liga"
	case isMajorEur && (lowerComp == "german bundesliga" || lowerComp == "bundesliga" || comp.ID == "gy0or5jhg6qwzv3"):
		compName = "Bundesliga"
	case isMajorEur && (lowerComp == "italian serie a" || lowerComp == "serie a" || comp.ID == "4zp5rzghp5q82w1"):
		compName = "Serie A"
	case isMajorEur && (lowerComp == "french ligue 1" || lowerComp == "ligue 1" || comp.ID == "yl5ergphnzr8k0o"):
		compName = "Ligue 1"
	case compName == "":
		compName = "Football"
	}

	isLive := m.StatusID >= 2 && m.StatusID <= 7
	if maxAheadSec <= 0 {
		maxAheadSec = 900
	}
	// Only show Major European League football matches that are currently LIVE or kicking off within maxAheadSec.
	includeFixture := false
	if isMajorEur {
		if isLive {
			includeFixture = true
		} else if m.StatusID != 8 && m.MatchTime > 0 {
			diffSec := m.MatchTime - now.Unix()
			if diffSec >= -900 && diffSec <= maxAheadSec {
				includeFixture = true
			}
		}
	}

	scoreText := ""
	if isLive || m.StatusID == 8 {
		hs := 0
		as := 0
		if len(m.HomeScores) > 0 {
			hs = m.HomeScores[0]
		}
		if len(m.AwayScores) > 0 {
			as = m.AwayScores[0]
		}
		scoreText = strconv.Itoa(hs) + " - " + strconv.Itoa(as)
	}

	kickoff := time.Unix(m.MatchTime, 0).UTC()
	dateLabel := kickoff.Format("02 Jan")
	timeLabel := kickoff.Format("15:04 UTC")
	statusText := dateLabel + " • " + timeLabel
	switch {
	case isLive:
		statusText = "LIVE"
		if m.StatusID == 3 {
			statusText = "LIVE • HT"
		}
	case m.StatusID == 8:
		statusText = "FT"
	case includeFixture && m.MatchTime > 0:
		mins := int((m.MatchTime - now.Unix()) / 60)
		if mins <= 1 {
			statusText = "STARTING NOW"
		} else if mins <= 90 {
			statusText = fmt.Sprintf("IN %d MIN", mins)
		} else if now.UTC().Format("2006-01-02") == kickoff.Format("2006-01-02") {
			statusText = "Today • " + timeLabel
		}
	case m.MatchTime > 0 && now.UTC().Format("2006-01-02") == kickoff.Format("2006-01-02"):
		statusText = "Today • " + timeLabel
	}

	priority := computeFixturePriority(isEPL, isUCL, isLive, lowerComp, groupWeight, m.Coverage.HasStream == 1 || m.HasCustom == 1, m.MatchTime, now.Unix())
	matchSlug := "camel-match://" + m.ID
	compLogo := normalizeCamelImg(comp.Logo)
	homeLogo := normalizeCamelImg(m.HomeTeam.Logo)
	awayLogo := normalizeCamelImg(m.AwayTeam.Logo)

	mirrors := []ReplayMirror{
		{
			Label:    "EN • HD Stream",
			Host:     "camel1",
			Language: "en",
			URL:      matchSlug,
			EmbedURL: matchSlug,
			Provider: ProviderCamelLive,
		},
	}

	return MatchFixture{
		ID:              "fx_" + m.ID,
		Title:           home + " vs " + away,
		HomeTeam:        home,
		AwayTeam:        away,
		HomeLogo:        homeLogo,
		AwayLogo:        awayLogo,
		Competition:     compName,
		CompetitionID:   comp.ID,
		CompetitionLogo: compLogo,
		MatchTimeUnix:   m.MatchTime,
		KickoffISO:      kickoff.Format(time.RFC3339),
		DateLabel:       dateLabel,
		TimeLabel:       timeLabel,
		IsLive:          isLive,
		IsEPL:           isEPL,
		IsUCL:           isUCL,
		StatusText:      statusText,
		ScoreText:       scoreText,
		PriorityScore:   priority,
		Mirrors:         mirrors,
		Provider:        ProviderCamelLive,
	}, includeFixture, true
}

func IsMajorEuropeanCompetition(compID string, compName string) bool {
	id := strings.TrimSpace(compID)
	switch id {
	case "jednm9whz0ryox8", // English Premier League
		"z8yomo4h7wq0j6l", // UEFA Champions League
		"vl7oqdehlyr510j", // Spanish La Liga
		"gy0or5jhg6qwzv3", // German Bundesliga
		"4zp5rzghp5q82w1", // Italian Serie A
		"yl5ergphnzr8k0o": // French Ligue 1
		return true
	}

	lower := strings.ToLower(strings.Join(strings.Fields(compName), " "))
	if lower == "" {
		return false
	}

	excludedTokens := []string{
		"women", "wsl", "ladies", "femminile", "femenina", "frauen",
		"u17", "u18", "u19", "u20", "u21", "u23", "youth", "reserve", "friendly", "amateur",
		"premier league 2", "efl trophy", "next gen", "academy",
		"2.", "division 2", "second division", "b league", "c league", "segunda", "serie b", "ligue 2", "eerste", "semi-pro", "university",
		"aus ", "australia", "azerbaijan", "bangladesh", "cambodia", "egypt", "ethiopia", "ghana", "ind-", "india",
		"indonesia", "israel", "kenya", "liberia", "malaysia", "myanmar", "philippines", "vietnam", "saudi", "mexico",
		"afc", "caf", "concacaf", "conmebol", "russian", "austrian", "ecuador", "brazil", "alg ", "algeria",
		"china", "chinese", "asian", "asia", "arab ", "arabian", "arab club", "arab cup", "arab champions", "gulf", "ofc", "oceania", "africa", "african",
		"south america", "north america", "caribbean", "futsal", "beach", "esport", "e-soccer", "virtual", "simulated", "cyber",
		"3x3", "indoors", "indoor", "super league", "csl", "j-league", "j1", "k-league", "mls", "liga mx", "saudi pro",
		"turkish", "scottish", "dutch", "belgian", "portuguese", "greek", "polish", "czech", "swedish", "norwegian", "danish", "swiss", "ukrainian",
		"championship", "league one", "league two", "national league",
	}
	for _, bad := range excludedTokens {
		if strings.Contains(lower, bad) {
			return false
		}
	}

	switch lower {
	case "premier league", "english premier league",
		"la liga", "spanish la liga",
		"bundesliga", "german bundesliga",
		"serie a", "italian serie a",
		"ligue 1", "french ligue 1",
		"fa cup", "english fa cup",
		"efl cup", "carabao cup", "community shield",
		"copa del rey", "coppa italia", "dfb-pokal", "dfb pokal", "coupe de france",
		"uefa champions league", "european champions league",
		"uefa europa league", "uefa conference league", "uefa europa conference league",
		"uefa nations league", "uefa super cup", "uefa euro", "european championship":
		return true
	}

	return strings.Contains(lower, "uefa champions league") ||
		strings.Contains(lower, "european champions league") ||
		strings.Contains(lower, "uefa europa league") ||
		strings.Contains(lower, "uefa conference league") ||
		strings.Contains(lower, "uefa europa conference league") ||
		strings.Contains(lower, "uefa euro")
}

func computeFixturePriority(isEPL, isUCL, isLive bool, lowerComp string, groupWeight int, hasStream bool, kickoffUnix, nowUnix int64) int {
	score := groupWeight
	if isLive {
		score += 500
	}
	if hasStream {
		score += 80
	}
	switch {
	case isEPL:
		score += 1000
	case isUCL && !strings.Contains(lowerComp, "women"):
		score += 800
	case strings.Contains(lowerComp, "la liga") || strings.Contains(lowerComp, "serie a") || strings.Contains(lowerComp, "bundesliga") || strings.Contains(lowerComp, "ligue 1"):
		score += 450
	case strings.Contains(lowerComp, "europa league") || strings.Contains(lowerComp, "fa cup") || strings.Contains(lowerComp, "carabao"):
		score += 380
	}
	if kickoffUnix > nowUnix {
		hoursAway := (kickoffUnix - nowUnix) / 3600
		if hoursAway < 24 {
			score += int(48 - hoursAway)
		}
	}
	return score
}

func dedupeAndRankFixtures(in []MatchFixture) []MatchFixture {
	byID := make(map[string]MatchFixture, len(in))
	for _, fx := range in {
		existing, ok := byID[fx.ID]
		if !ok || fx.PriorityScore > existing.PriorityScore {
			if ok {
				if fx.HomeLogo == "" {
					fx.HomeLogo = existing.HomeLogo
				}
				if fx.AwayLogo == "" {
					fx.AwayLogo = existing.AwayLogo
				}
				if fx.CompetitionLogo == "" {
					fx.CompetitionLogo = existing.CompetitionLogo
				}
			}
			byID[fx.ID] = fx
		}
	}
	out := make([]MatchFixture, 0, len(byID))
	for _, fx := range byID {
		out = append(out, fx)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].PriorityScore != out[j].PriorityScore {
			return out[i].PriorityScore > out[j].PriorityScore
		}
		if out[i].MatchTimeUnix != out[j].MatchTimeUnix {
			return out[i].MatchTimeUnix < out[j].MatchTimeUnix
		}
		return out[i].Title < out[j].Title
	})
	if len(out) > 60 {
		out = out[:60]
	}
	return out
}

func normalizeCamelImg(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	s = strings.ReplaceAll(s, "://img.thesports.com", "://img.cameltv.live")
	return s
}

func recordTeamCrest(m map[string]TeamCrests, name, logo, compLogo string) {
	key := normalizeTeamLookupKey(name)
	if key == "" || (logo == "" && compLogo == "") {
		return
	}
	prev := m[key]
	if prev.Logo == "" {
		prev.Logo = logo
	}
	if prev.CompetitionLogo == "" {
		prev.CompetitionLogo = compLogo
	}
	m[key] = prev
}

func normalizeTeamLookupKey(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	s = nonAlphaNumRe.ReplaceAllString(s, " ")
	for _, suffix := range []string{" fc", " afc", " cf", " sc", " ac"} {
		s = strings.TrimSuffix(s, suffix)
	}
	return strings.TrimSpace(strings.Join(strings.Fields(s), " "))
}

// LookupTeamCrestsForTitle attempts to match "Team A vs Team B" against known Camel team logos.
func LookupTeamCrestsForTitle(title string, crests map[string]TeamCrests) (homeLogo, awayLogo, compLogo string) {
	if len(crests) == 0 || strings.TrimSpace(title) == "" {
		return "", "", ""
	}
	sep := regexp.MustCompile(`(?i)\s+(?:vs?\.?|-)\s+`)
	clean := strings.Split(title, "|")[0]
	parts := sep.Split(clean, 2)
	if len(parts) != 2 {
		return "", "", ""
	}
	find := func(side string) TeamCrests {
		key := normalizeTeamLookupKey(side)
		if c, ok := crests[key]; ok {
			return c
		}
		for k, c := range crests {
			if len(k) >= 4 && (strings.Contains(key, k) || strings.Contains(k, key)) {
				return c
			}
		}
		return TeamCrests{}
	}
	hc := find(parts[0])
	ac := find(parts[1])
	compLogo = hc.CompetitionLogo
	if compLogo == "" {
		compLogo = ac.CompetitionLogo
	}
	return hc.Logo, ac.Logo, compLogo
}

// ResolveCamelFixtureStreams fetches live .m3u8 mirror candidates for a camel1.tv matchId and signs them.
func ResolveCamelFixtureStreams(ctx context.Context, rawTarget string) ([]ReplayMirror, string, error) {
	trimmed := strings.TrimSpace(rawTarget)
	matchID := strings.TrimPrefix(trimmed, "camel-match://")
	if idx := strings.Index(matchID, "?"); idx > 0 {
		matchID = matchID[:idx]
	}

	// Direct stream URL provided
	if strings.HasPrefix(trimmed, "http://") || strings.HasPrefix(trimmed, "https://") {
		signed, err := SignCamelStreamURL(ctx, trimmed)
		if err != nil {
			return nil, "", err
		}
		return []ReplayMirror{{
			Label:    "Camel HD",
			Host:     "camel1",
			Language: "en",
			URL:      trimmed,
			EmbedURL: signed,
			Provider: ProviderCamelLive,
		}}, signed, nil
	}

	endpoints := []string{
		"https://api.cameltv.live/camel-service/ee/sports_live/football/stream?matchId=" + url.QueryEscape(matchID),
		"https://api.cameltv.live/camel-service/ee/sports_live/loadAnchorsByMatchId?sportType=football&matchId=" + url.QueryEscape(matchID),
	}

	var rawEntries []camelStreamEntry
	for _, ep := range endpoints {
		body, err := fetchCamelAPI(ctx, ep)
		if err != nil {
			continue
		}
		var listResp camelStreamListResp
		if err := json.Unmarshal([]byte(body), &listResp); err == nil && len(listResp.Data) > 0 {
			rawEntries = listResp.Data
			break
		}
		var anchResp camelAnchorsResp
		if err := json.Unmarshal([]byte(body), &anchResp); err == nil && len(anchResp.Detail.Streams) > 0 {
			rawEntries = anchResp.Detail.Streams
			break
		}
	}

	if len(rawEntries) == 0 {
		return nil, "", fmt.Errorf("no active stream published yet for match %s (broadcast usually starts ~15m before kickoff)", matchID)
	}

	// Sort English HD first, then other streams, backups last.
	sort.SliceStable(rawEntries, func(i, j int) bool {
		ui := strings.ToLower(rawEntries[i].StreamURLM3u8 + " " + rawEntries[i].StreamURL)
		uj := strings.ToLower(rawEntries[j].StreamURLM3u8 + " " + rawEntries[j].StreamURL)
		iEn := strings.Contains(ui, "-en-") || strings.Contains(ui, "/en")
		jEn := strings.Contains(uj, "-en-") || strings.Contains(uj, "/en")
		if iEn != jEn {
			return iEn
		}
		iHD := strings.Contains(ui, "hd-")
		jHD := strings.Contains(uj, "hd-")
		if iHD != jHD {
			return iHD
		}
		return rawEntries[i].IsBackup < rawEntries[j].IsBackup
	})

	mirrors := make([]ReplayMirror, 0, len(rawEntries))
	primarySigned := ""
	seen := make(map[string]struct{})
	for idx, entry := range rawEntries {
		u := strings.TrimSpace(entry.StreamURLM3u8)
		if u == "" {
			u = strings.TrimSpace(entry.StreamURL)
		}
		if u == "" {
			continue
		}
		if _, dup := seen[u]; dup {
			continue
		}
		seen[u] = struct{}{}

		signed, err := SignCamelStreamURL(ctx, u)
		if err != nil {
			continue
		}
		if primarySigned == "" {
			primarySigned = signed
		}
		lang := "en"
		label := fmt.Sprintf("Server %d • HD", idx+1)
		lower := strings.ToLower(u)
		if strings.Contains(lower, "hd-en") {
			label = "EN • HD Live"
		} else if strings.Contains(lower, "sd-") {
			label = fmt.Sprintf("Server %d • SD", idx+1)
		}
		if entry.IsBackup == 1 {
			label += " (Backup)"
		}
		mirrors = append(mirrors, ReplayMirror{
			Label:    label,
			Host:     "camel1",
			Language: lang,
			URL:      u,
			EmbedURL: signed,
			Provider: ProviderCamelLive,
		})
	}

	if primarySigned == "" {
		return nil, "", fmt.Errorf("failed to authorize camel1 stream mirrors")
	}
	return mirrors, primarySigned, nil
}

// SignCamelStreamURL obtains and AES-GCM decrypts txSecret/txTime for a camel4.live m3u8 URL.
func SignCamelStreamURL(ctx context.Context, rawStreamURL string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(rawStreamURL))
	if err != nil || parsed.Host == "" {
		return "", fmt.Errorf("invalid camel stream url")
	}
	base := path.Base(parsed.Path)
	streamName := strings.TrimSuffix(base, path.Ext(base))
	if streamName == "" || streamName == "." {
		return "", fmt.Errorf("unable to derive streamName from %s", rawStreamURL)
	}

	tokURL := "https://api.cameltv.live/camel-service/ee/sports_live/token?streamName=" + url.QueryEscape(streamName)
	body, err := fetchCamelAPI(ctx, tokURL)
	if err != nil {
		return "", err
	}
	var resp camelTokenResp
	if err := json.Unmarshal([]byte(body), &resp); err != nil || resp.Data.TxSecret == "" || resp.Data.TxTime == "" {
		return "", fmt.Errorf("invalid token response for %s", streamName)
	}
	txSecret, err := DecryptCamelTxSecret(resp.Data.TxSecret)
	if err != nil {
		return "", err
	}

	q := parsed.Query()
	q.Set("txSecret", txSecret)
	q.Set("txTime", resp.Data.TxTime)
	q.Set("lat", "")
	parsed.RawQuery = q.Encode()
	return parsed.String(), nil
}

// DecryptCamelTxSecret decrypts the AES-256-GCM txSecret returned by camel1's sports_live/token endpoint.
func DecryptCamelTxSecret(b64 string) (string, error) {
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(b64))
	if err != nil {
		return "", err
	}
	if len(raw) < 16 {
		return "", fmt.Errorf("txSecret payload too short")
	}
	keyBytes, err := hex.DecodeString(camelTokenAESKeyHex)
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(keyBytes)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	iv := raw[:12]
	ciphertext := raw[12:]
	plain, err := gcm.Open(nil, iv, ciphertext, nil)
	if err != nil {
		return "", err
	}
	return string(plain), nil
}

func fetchCamelAPI(ctx context.Context, rawURL string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
	req.Header.Set("Referer", CamelReferer)
	req.Header.Set("Origin", "https://www.camel1.tv")

	resp, err := camelHTTPClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("camel upstream HTTP %d", resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
	if err != nil {
		return "", err
	}
	return string(raw), nil
}
