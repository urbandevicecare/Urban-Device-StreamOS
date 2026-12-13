package metadata

import (
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

var (
	nonAlnum          = regexp.MustCompile(`[^a-z0-9]+`)
	cleanPrefixTagRe  = regexp.MustCompile(`(?i)^(?:4k-nf|4k-top|8k|4k|uhd|fhd|hd|uk|us|usa|ir|en|nf|amz|vip|top|ke|za|sa|ng|gh|af|nollywood|showmax)\s*[-|:]\s*`)
	cleanBracketTagRe = regexp.MustCompile(`(?i)[\[(][^\]\)]*(?:4k|uhd|fhd|hd|sd|1080p|720p|2160p|8k|dub|sub|eng|us|uk|en|19\d{2}|20\d{2})[^\]\)]*[\])]`)
	cleanQualityRe    = regexp.MustCompile(`(?i)\b(?:4k|uhd|fhd|hd|sd|1080p|720p|2160p|8k|hevc|x265|x264|bluray|webrip|cam|ts|extended|unrated|remastered|multi)\b`)
	cleanYearRe           = regexp.MustCompile(`\b(19\d{2}|20\d{2})\b`)
	cleanSpaceRe          = regexp.MustCompile(`\s+`)
	syntheticPlaceholderRe = regexp.MustCompile(`(?i)^(?:viu|skycast|iptv)\s+(?:series|movie|channel|vod|title)\s*#?\s*\d+$`)
)

// CleanSearchTitleAndYear extracts a clean search title and optional release year for TMDB/Trakt lookups.
func CleanSearchTitleAndYear(raw string) (string, int) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", 0
	}
	year := 0
	if ym := cleanYearRe.FindAllStringSubmatch(s, -1); len(ym) > 0 {
		last := ym[len(ym)-1][1]
		if parsed, err := strconv.Atoi(last); err == nil && parsed >= 1920 && parsed <= 2035 {
			year = parsed
		}
	}
	for {
		next := cleanPrefixTagRe.ReplaceAllString(s, "")
		if next == s {
			break
		}
		s = strings.TrimSpace(next)
	}
	s = cleanBracketTagRe.ReplaceAllString(s, " ")
	s = cleanQualityRe.ReplaceAllString(s, " ")
	s = strings.TrimSpace(cleanSpaceRe.ReplaceAllString(s, " "))
	if year > 0 {
		s = strings.TrimSpace(regexp.MustCompile(`\s*[-|]?\s*`+strconv.Itoa(year)+`\s*$`).ReplaceAllString(s, ""))
	}
	s = strings.Trim(s, "-:| ")
	if s == "" {
		s = strings.TrimSpace(raw)
	}
	return s, year
}

func NormalizeTitle(title string) string {
	return strings.TrimSpace(nonAlnum.ReplaceAllString(strings.ToLower(title), " "))
}

// IsSyntheticPlaceholderTitle returns true for generated ID fallback labels like "Viu Series #38379".
func IsSyntheticPlaceholderTitle(title string) bool {
	return syntheticPlaceholderRe.MatchString(strings.TrimSpace(title))
}

func significantTitleTokens(title string) []string {
	norm := NormalizeTitle(title)
	if norm == "" {
		return nil
	}
	stop := map[string]bool{
		"the": true, "a": true, "an": true, "of": true, "and": true,
		"to": true, "in": true, "on": true, "at": true, "for": true,
	}
	parts := strings.Fields(norm)
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if stop[p] {
			continue
		}
		out = append(out, p)
	}
	if len(out) == 0 {
		return parts
	}
	return out
}

// TitlesCloselyMatch verifies whether a search candidate plausibly refers to the same title
// before accepting a non-exact Trakt/TMDB search hit.
func TitlesCloselyMatch(queryTitle, candTitle string) bool {
	if IsSyntheticPlaceholderTitle(queryTitle) {
		return false
	}
	qNorm := NormalizeTitle(queryTitle)
	cNorm := NormalizeTitle(candTitle)
	if qNorm == "" || cNorm == "" {
		return false
	}
	if qNorm == cNorm {
		return true
	}
	qNoThe := strings.TrimSpace(strings.TrimPrefix(qNorm, "the "))
	cNoThe := strings.TrimSpace(strings.TrimPrefix(cNorm, "the "))
	if qNoThe != "" && qNoThe == cNoThe {
		return true
	}
	qTokens := significantTitleTokens(queryTitle)
	cTokens := significantTitleTokens(candTitle)
	if len(qTokens) == 0 || len(cTokens) == 0 {
		return false
	}
	cSet := make(map[string]bool, len(cTokens))
	for _, tok := range cTokens {
		cSet[tok] = true
	}
	overlap := 0
	for _, tok := range qTokens {
		if cSet[tok] {
			overlap++
		}
	}
	if overlap == 0 {
		return false
	}
	minLen := len(qTokens)
	if len(cTokens) < minLen {
		minLen = len(cTokens)
	}
	if minLen == 1 {
		maxLen := len(qTokens)
		if len(cTokens) > maxLen {
			maxLen = len(cTokens)
		}
		return maxLen <= 2 && overlap == 1
	}
	return overlap*4 >= minLen*3
}

func ValidateMediaURL(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return false
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return false
	}
	scheme := strings.ToLower(u.Scheme)
	return (scheme == "http" || scheme == "https") && u.Host != ""
}
