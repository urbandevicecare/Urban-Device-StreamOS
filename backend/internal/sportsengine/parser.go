package sportsengine

import (
	"crypto/sha1"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"html"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"
)

var (
	wpAnchorRe         = regexp.MustCompile(`(?is)<a\b[^>]*href=["']([^"']+)["'][^>]*>(.*?)</a>`)
	htmlTagRe          = regexp.MustCompile(`(?s)<[^>]+>`)
	wpTitleSuffixRe    = regexp.MustCompile(`(?i)\s+(?:replay\s+match|full\s+match\s+replay|full\s+match|match\s+replay|highlights)(?:\s+\d{1,2}\s+[a-z]{3,9}\s+\d{4})?\s*$`)
	wpTitleDateRe      = regexp.MustCompile(`(?i)\b(\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{4})\b`)
	wpChampRe          = regexp.MustCompile(`(?i)in\s+championship\s+competitions\s+([^.<\n]+)`)
	langFromAnchorRe   = regexp.MustCompile(`(?i)\bin\s+([a-z]{2,3})\b`)
	nonAlphaNumRe      = regexp.MustCompile(`[^a-z0-9]+`)
	doodCloneHosts     = []string{"my3cloud.com", "playmogo.com", "dood", "ds2play", "d000d", "dooodster", "doply"}
	preferredLangOrder = map[string]int{
		"en": 0,
		"es": 1,
		"fr": 2,
		"de": 3,
		"it": 4,
		"nl": 5,
		"tr": 6,
		"ar": 7,
		"ru": 8,
	}
)

var leagueAcronyms = map[string]string{
	"uefa": "UEFA",
	"fifa": "FIFA",
	"mls":  "MLS",
	"fa":   "FA",
	"efl":  "EFL",
	"dfb":  "DFB",
	"afc":  "AFC",
	"caf":  "CAF",
	"concacaf": "CONCACAF",
	"conmebol": "CONMEBOL",
	"ucl":  "UCL",
	"uel":  "UEL",
}

// ParsePrimaryCSV parses the CSV catalog published by fullmatchreplays.net.
func ParsePrimaryCSV(rawCSV string, now time.Time) []MatchReplay {
	trimmed := strings.TrimPrefix(strings.TrimSpace(rawCSV), "\ufeff")
	if trimmed == "" {
		return nil
	}

	reader := csv.NewReader(strings.NewReader(trimmed))
	reader.FieldsPerRecord = -1
	reader.LazyQuotes = true
	records, err := reader.ReadAll()
	if err != nil || len(records) < 2 {
		return nil
	}

	headers := make([]string, len(records[0]))
	for i, h := range records[0] {
		headers[i] = strings.ToLower(strings.TrimSpace(h))
	}

	out := make([]MatchReplay, 0, len(records)-1)
	for rowIdx, row := range records[1:] {
		var rawDate, rawLeague, rawTitle string
		var mirrors []ReplayMirror
		langSet := make(map[string]struct{})

		for colIdx, val := range row {
			if colIdx >= len(headers) {
				break
			}
			col := headers[colIdx]
			cell := strings.TrimSpace(val)
			if cell == "" {
				continue
			}
			switch col {
			case "tarih", "date":
				rawDate = cell
			case "kategori", "category", "league":
				rawLeague = cell
			case "baslik", "title":
				rawTitle = cell
			case "aciklama", "description", "desc":
				continue
			default:
				lang := strings.ToLower(col)
				parsed := parseCSVLangCell(cell, lang)
				if len(parsed) > 0 {
					langSet[lang] = struct{}{}
					mirrors = append(mirrors, parsed...)
				}
			}
		}

		title := cleanMatchTitle(rawTitle)
		if title == "" || len(mirrors) == 0 {
			continue
		}

		parsedDate, ok := parseMatchDate(rawDate)
		if !ok {
			parsedDate = now.UTC().Truncate(24 * time.Hour)
		}
		league := normalizeLeagueName(rawLeague)
		if isNonFootballNoise(strings.ToLower(league + " " + title)) {
			continue
		}
		sortMirrors(mirrors)

		out = append(out, MatchReplay{
			ID:         buildReplayID(title, parsedDate),
			Title:      title,
			League:     league,
			MatchDate:  parsedDate.Format("2006-01-02"),
			DateLabel:  parsedDate.Format("02 Jan 2006"),
			DaysAgo:    calcDaysAgo(parsedDate, now),
			Provider:   ProviderPrimary,
			Languages:  orderedLanguages(langSet),
			Mirrors:    mirrors,
			SourcePage: PrimaryReferer,
			MatchEpoch: parsedDate.Unix(),
			RowOrder:   rowIdx,
		})
	}
	return out
}

func parseCSVLangCell(cell string, lang string) []ReplayMirror {
	parts := strings.Split(cell, ",")
	out := make([]ReplayMirror, 0, len(parts))
	for _, part := range parts {
		token := strings.TrimSpace(part)
		if token == "" {
			continue
		}
		fields := strings.Fields(token)
		if len(fields) == 0 {
			continue
		}
		rawURL := fields[len(fields)-1]
		labelPrefix := ""
		if len(fields) >= 2 {
			labelPrefix = strings.Join(fields[:len(fields)-1], " ")
		}
		mirror, ok := buildReplayMirror(rawURL, lang, labelPrefix, ProviderPrimary)
		if ok {
			out = append(out, mirror)
		}
	}
	return out
}

type wpPost struct {
	ID         int    `json:"id"`
	Date       string `json:"date"`
	Link       string `json:"link"`
	Categories []int  `json:"categories"`
	Title      struct {
		Rendered string `json:"rendered"`
	} `json:"title"`
	Content struct {
		Rendered string `json:"rendered"`
	} `json:"content"`
	Embedded struct {
		FeaturedMedia []struct {
			SourceURL string `json:"source_url"`
		} `json:"wp:featuredmedia"`
	} `json:"_embedded"`
}

type wpCategory struct {
	ID   int    `json:"id"`
	Name string `json:"name"`
	Slug string `json:"slug"`
}

// ParseBackupCategoryMap parses WordPress category JSON into an ID->Name map.
func ParseBackupCategoryMap(rawJSON string) map[int]string {
	var cats []wpCategory
	if err := json.Unmarshal([]byte(rawJSON), &cats); err != nil {
		return nil
	}
	out := make(map[int]string, len(cats))
	for _, c := range cats {
		name := strings.TrimSpace(html.UnescapeString(c.Name))
		if c.ID > 0 && name != "" {
			out[c.ID] = normalizeLeagueName(name)
		}
	}
	return out
}

// ParseBackupWPPosts parses WordPress REST API posts from fullmatchshows.com.
func ParseBackupWPPosts(rawJSON string, catMap map[int]string, now time.Time) []MatchReplay {
	var posts []wpPost
	if err := json.Unmarshal([]byte(rawJSON), &posts); err != nil || len(posts) == 0 {
		return nil
	}

	out := make([]MatchReplay, 0, len(posts))
	for idx, post := range posts {
		rawTitle := strings.TrimSpace(html.UnescapeString(post.Title.Rendered))
		title := cleanMatchTitle(rawTitle)
		if title == "" {
			continue
		}

		parsedDate, ok := parseWPDate(rawTitle, post.Date)
		if !ok {
			parsedDate = now.UTC().Truncate(24 * time.Hour)
		}

		league := resolveBackupLeague(post.Categories, catMap, post.Content.Rendered)
		if isNonFootballNoise(strings.ToLower(league + " " + title)) {
			continue
		}
		mirrors, langSet := extractWPPostMirrors(post.Content.Rendered)
		if len(mirrors) == 0 {
			continue
		}
		sortMirrors(mirrors)
		coverURL := ""
		if len(post.Embedded.FeaturedMedia) > 0 {
			coverURL = strings.TrimSpace(post.Embedded.FeaturedMedia[0].SourceURL)
		}

		out = append(out, MatchReplay{
			ID:         buildReplayID(title, parsedDate),
			Title:      title,
			League:     league,
			MatchDate:  parsedDate.Format("2006-01-02"),
			DateLabel:  parsedDate.Format("02 Jan 2006"),
			DaysAgo:    calcDaysAgo(parsedDate, now),
			Provider:   ProviderBackup,
			Languages:  orderedLanguages(langSet),
			Mirrors:    mirrors,
			CoverURL:   coverURL,
			SourcePage: strings.TrimSpace(post.Link),
			MatchEpoch: parsedDate.Unix(),
			RowOrder:   len(posts) - idx,
		})
	}
	return out
}

func extractWPPostMirrors(renderedHTML string) ([]ReplayMirror, map[string]struct{}) {
	matches := wpAnchorRe.FindAllStringSubmatch(renderedHTML, -1)
	if len(matches) == 0 {
		return nil, nil
	}
	seenURLs := make(map[string]struct{}, len(matches))
	langSet := make(map[string]struct{})
	mirrors := make([]ReplayMirror, 0, len(matches))

	for _, m := range matches {
		if len(m) < 3 {
			continue
		}
		href := strings.TrimSpace(html.UnescapeString(m[1]))
		if href == "" {
			continue
		}
		lowerHref := strings.ToLower(href)
		if strings.Contains(lowerHref, "fullmatchshows.com") || strings.Contains(lowerHref, "ko-fi.com") {
			continue
		}
		if _, dup := seenURLs[lowerHref]; dup {
			continue
		}

		anchorText := strings.TrimSpace(html.UnescapeString(htmlTagRe.ReplaceAllString(m[2], " ")))
		lang := "en"
		if lm := langFromAnchorRe.FindStringSubmatch(anchorText); len(lm) >= 2 {
			lang = strings.ToLower(lm[1])
		}

		mirror, ok := buildReplayMirror(href, lang, "", ProviderBackup)
		if !ok {
			continue
		}
		seenURLs[lowerHref] = struct{}{}
		langSet[lang] = struct{}{}
		mirrors = append(mirrors, mirror)
	}
	return mirrors, langSet
}

func resolveBackupLeague(catIDs []int, catMap map[int]string, renderedHTML string) string {
	for _, cid := range catIDs {
		if name, ok := catMap[cid]; ok && name != "" {
			lower := strings.ToLower(name)
			if lower != "uncategorized" && lower != "full match" && lower != "highlights" {
				return name
			}
		}
	}
	if m := wpChampRe.FindStringSubmatch(html.UnescapeString(htmlTagRe.ReplaceAllString(renderedHTML, " "))); len(m) >= 2 {
		if normalized := normalizeLeagueName(m[1]); normalized != "" {
			return normalized
		}
	}
	return "Football"
}

func buildReplayMirror(rawURL string, lang string, hostHint string, provider string) (ReplayMirror, bool) {
	u := strings.TrimSpace(rawURL)
	if u == "" {
		return ReplayMirror{}, false
	}
	if !strings.HasPrefix(u, "http://") && !strings.HasPrefix(u, "https://") {
		u = "https://" + u
	}
	parsed, err := url.Parse(u)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return ReplayMirror{}, false
	}

	embedURL := NormalizeReplayEmbedURL(u)
	host := strings.ToLower(strings.TrimPrefix(parsed.Hostname(), "www."))
	displayHost := strings.TrimSpace(hostHint)
	if displayHost == "" {
		displayHost = friendlyHostName(host)
	}
	normLang := strings.ToLower(strings.TrimSpace(lang))
	if normLang == "" {
		normLang = "en"
	}

	return ReplayMirror{
		Label:    strings.ToUpper(normLang) + " • " + displayHost,
		Host:     host,
		Language: normLang,
		URL:      u,
		EmbedURL: embedURL,
		Provider: provider,
	}, true
}

// NormalizeReplayEmbedURL converts landing/download URLs on supported video hosts into direct embed URLs.
func NormalizeReplayEmbedURL(rawURL string) string {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || parsed.Host == "" {
		return rawURL
	}
	host := strings.ToLower(parsed.Hostname())
	cleanPath := strings.Trim(parsed.Path, "/")
	parts := strings.Split(cleanPath, "/")

	if isDoodCloneHost(host) && len(parts) == 2 && (parts[0] == "d" || parts[0] == "f") && parts[1] != "" {
		cp := *parsed
		cp.Path = "/e/" + parts[1]
		return cp.String()
	}
	if strings.Contains(host, "mixdrop") && len(parts) == 2 && parts[0] == "f" && parts[1] != "" {
		cp := *parsed
		cp.Path = "/e/" + parts[1]
		return cp.String()
	}
	return rawURL
}

func isDoodCloneHost(host string) bool {
	for _, needle := range doodCloneHosts {
		if strings.Contains(host, needle) {
			return true
		}
	}
	return false
}

func friendlyHostName(host string) string {
	switch {
	case strings.Contains(host, "camel"):
		return "Camel Stream"
	case isDoodCloneHost(host):
		return "DoodStream"
	case strings.Contains(host, "vidara"):
		return "Vidara"
	case strings.Contains(host, "mixdrop") || strings.Contains(host, "mxdrop"):
		return "Mixdrop"
	case strings.Contains(host, "vixeo"):
		return "Vixeo"
	case strings.Contains(host, "streamruby"):
		return "StreamRuby"
	case strings.Contains(host, "ok.ru"):
		return "OK.ru"
	case strings.Contains(host, "dailymotion"):
		return "Dailymotion"
	default:
		if dot := strings.IndexByte(host, '.'); dot > 0 {
			return strings.ToUpper(host[:1]) + host[1:dot]
		}
		return host
	}
}

func mirrorHostPriority(host string) int {
	lower := strings.ToLower(host)
	switch {
	case strings.Contains(lower, "camel"):
		return 0
	case strings.Contains(lower, "ok.ru") || strings.Contains(lower, "dailymotion"):
		return 0
	case strings.Contains(lower, "vixeo"):
		// Vixeo plays directly from edge CDN without VPS proxy bandwidth.
		return 0
	case strings.Contains(lower, "streamruby") || strings.Contains(lower, "vidara") || strings.Contains(lower, "goqbiq"):
		return 1
	case strings.Contains(lower, "mixdrop") || strings.Contains(lower, "mxdrop"):
		return 2
	case isDoodCloneHost(lower):
		// Dood clones fall behind directly-extractable hosts to minimize desktop fallback overlays.
		return 4
	default:
		return 3
	}
}

func sortMirrors(mirrors []ReplayMirror) {
	sort.SliceStable(mirrors, func(i, j int) bool {
		li, okI := preferredLangOrder[mirrors[i].Language]
		if !okI {
			li = 50
		}
		lj, okJ := preferredLangOrder[mirrors[j].Language]
		if !okJ {
			lj = 50
		}
		if li != lj {
			return li < lj
		}
		if mirrors[i].Language != mirrors[j].Language {
			return mirrors[i].Language < mirrors[j].Language
		}
		pi := mirrorHostPriority(mirrors[i].Host)
		pj := mirrorHostPriority(mirrors[j].Host)
		if pi != pj {
			return pi < pj
		}
		return mirrors[i].Provider == ProviderPrimary && mirrors[j].Provider != ProviderPrimary
	})
}

func orderedLanguages(langSet map[string]struct{}) []string {
	out := make([]string, 0, len(langSet))
	for l := range langSet {
		out = append(out, l)
	}
	sort.Slice(out, func(i, j int) bool {
		pi, okI := preferredLangOrder[out[i]]
		if !okI {
			pi = 50
		}
		pj, okJ := preferredLangOrder[out[j]]
		if !okJ {
			pj = 50
		}
		if pi != pj {
			return pi < pj
		}
		return out[i] < out[j]
	})
	return out
}

func cleanMatchTitle(raw string) string {
	s := strings.TrimSpace(html.UnescapeString(raw))
	s = wpTitleSuffixRe.ReplaceAllString(s, "")
	return strings.Join(strings.Fields(s), " ")
}

func normalizeLeagueName(raw string) string {
	clean := strings.TrimSpace(strings.ReplaceAll(raw, "™", ""))
	if clean == "" {
		return "Football"
	}
	words := strings.Fields(clean)
	for i, w := range words {
		lower := strings.ToLower(w)
		if acronym, ok := leagueAcronyms[lower]; ok {
			words[i] = acronym
			continue
		}
		runes := []rune(lower)
		if len(runes) > 0 {
			runes[0] = unicode.ToUpper(runes[0])
		}
		words[i] = string(runes)
	}
	return strings.Join(words, " ")
}

func parseMatchDate(raw string) (time.Time, bool) {
	s := strings.TrimSpace(raw)
	for _, layout := range []string{"02.01.2006", "2006-01-02", "02/01/2006", "2.1.2006"} {
		if t, err := time.Parse(layout, s); err == nil {
			return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC), true
		}
	}
	return time.Time{}, false
}

func parseWPDate(title string, wpDate string) (time.Time, bool) {
	if m := wpTitleDateRe.FindStringSubmatch(title); len(m) >= 2 {
		for _, layout := range []string{"2 Jan 2006", "2 January 2006", "02 Jan 2006", "02 January 2006"} {
			if t, err := time.Parse(layout, strings.TrimSpace(m[1])); err == nil {
				return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC), true
			}
		}
	}
	for _, layout := range []string{"2006-01-02T15:04:05", time.RFC3339} {
		if t, err := time.Parse(layout, strings.TrimSpace(wpDate)); err == nil {
			return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC), true
		}
	}
	return time.Time{}, false
}

func calcDaysAgo(matchDay time.Time, now time.Time) int {
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	diff := int(today.Sub(matchDay).Hours() / 24)
	if diff < 0 {
		return 0
	}
	return diff
}

func canonicalMatchKey(title string, matchDate string) string {
	norm := strings.ToLower(strings.TrimSpace(title))
	norm = nonAlphaNumRe.ReplaceAllString(norm, " ")
	var tokens []string
	for _, w := range strings.Fields(norm) {
		switch w {
		case "hotspur", "fc", "afc", "cf", "ac", "sc", "united", "city":
			if w == "united" || w == "city" {
				tokens = append(tokens, w)
			}
		case "v":
			tokens = append(tokens, "vs")
		default:
			tokens = append(tokens, w)
		}
	}
	return strings.Join(tokens, "-") + "|" + matchDate
}

func buildReplayID(title string, matchDay time.Time) string {
	sum := sha1.Sum([]byte(canonicalMatchKey(title, matchDay.Format("2006-01-02"))))
	return "replay_" + hex.EncodeToString(sum[:8])
}

// splitNormalizedFixtureTeams splits a canonical title key (e.g. "manchester-city-vs-bradford-city")
// into its left and right team keys, returning ("", "") when no "vs" separator is present.
func splitNormalizedFixtureTeams(key string) (string, string) {
	base := key
	if bar := strings.Index(base, "|"); bar >= 0 {
		base = base[:bar]
	}
	parts := strings.SplitN(base, "-vs-", 2)
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return "", ""
	}
	return parts[0], parts[1]
}

func fixtureTeamSideMatches(a string, b string) bool {
	if a == b {
		return true
	}
	if len(a) >= 4 && strings.HasPrefix(b, a+"-") {
		return true
	}
	if len(b) >= 4 && strings.HasPrefix(a, b+"-") {
		return true
	}
	return false
}

// MergeAndRankReplays merges primary (fullmatchreplays.net) and backup (fullmatchshows.com) matches,
// deduplicates same-day fixtures while preserving all unique mirrors, and sorts newest first.
func MergeAndRankReplays(primary []MatchReplay, backup []MatchReplay) []MatchReplay {
	merged := make(map[string]MatchReplay, len(primary)+len(backup))
	order := make([]string, 0, len(primary)+len(backup))

	insertOrMerge := func(item MatchReplay) {
		key := canonicalMatchKey(item.Title, item.MatchDate)
		existing, exists := merged[key]
		if !exists {
			// Match same-day club aliases such as "Manchester City vs Bradford" and "Manchester City vs Bradford City".
			homeNew, awayNew := splitNormalizedFixtureTeams(key)
			if homeNew != "" {
				for _, prevKey := range order {
					prevItem := merged[prevKey]
					if prevItem.MatchDate != item.MatchDate {
						continue
					}
					homePrev, awayPrev := splitNormalizedFixtureTeams(prevKey)
					if homePrev != "" && fixtureTeamSideMatches(homeNew, homePrev) && fixtureTeamSideMatches(awayNew, awayPrev) {
						key = prevKey
						existing = prevItem
						exists = true
						break
					}
				}
			}
		}
		if !exists {
			merged[key] = item
			order = append(order, key)
			return
		}
		seenEmbed := make(map[string]struct{}, len(existing.Mirrors))
		langSet := make(map[string]struct{}, len(existing.Languages)+len(item.Languages))
		for _, l := range existing.Languages {
			langSet[l] = struct{}{}
		}
		for _, m := range existing.Mirrors {
			seenEmbed[strings.ToLower(m.EmbedURL)] = struct{}{}
		}
		for _, m := range item.Mirrors {
			lower := strings.ToLower(m.EmbedURL)
			if _, dup := seenEmbed[lower]; dup {
				continue
			}
			seenEmbed[lower] = struct{}{}
			langSet[m.Language] = struct{}{}
			existing.Mirrors = append(existing.Mirrors, m)
		}
		if (existing.League == "" || existing.League == "Football") && item.League != "" {
			existing.League = item.League
		}
		if existing.CoverURL == "" && item.CoverURL != "" {
			existing.CoverURL = item.CoverURL
		}
		if existing.HomeLogo == "" && item.HomeLogo != "" {
			existing.HomeLogo = item.HomeLogo
		}
		if existing.AwayLogo == "" && item.AwayLogo != "" {
			existing.AwayLogo = item.AwayLogo
		}
		if existing.CompetitionLogo == "" && item.CompetitionLogo != "" {
			existing.CompetitionLogo = item.CompetitionLogo
		}
		sortMirrors(existing.Mirrors)
		existing.Languages = orderedLanguages(langSet)
		merged[key] = existing
	}

	for _, item := range primary {
		insertOrMerge(item)
	}
	for _, item := range backup {
		insertOrMerge(item)
	}

	out := make([]MatchReplay, 0, len(order))
	for _, key := range order {
		out = append(out, merged[key])
	}

	sort.SliceStable(out, func(i, j int) bool {
		if out[i].MatchEpoch != out[j].MatchEpoch {
			return out[i].MatchEpoch > out[j].MatchEpoch
		}
		iHasEn := hasLanguage(out[i].Languages, "en")
		jHasEn := hasLanguage(out[j].Languages, "en")
		if iHasEn != jHasEn {
			return iHasEn
		}
		if out[i].Provider != out[j].Provider {
			return out[i].Provider == ProviderPrimary
		}
		if out[i].RowOrder != out[j].RowOrder {
			return out[i].RowOrder > out[j].RowOrder
		}
		return out[i].Title < out[j].Title
	})

	return out
}

func hasLanguage(langs []string, target string) bool {
	for _, l := range langs {
		if l == target {
			return true
		}
	}
	return false
}
