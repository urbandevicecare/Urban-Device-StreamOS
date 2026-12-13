package metadata

import (
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

var (
	nonAlnum          = regexp.MustCompile(`[^a-z0-9]+`)
	cleanPrefixTagRe  = regexp.MustCompile(`(?i)^(?:4k-nf|4k-top|8k|4k|uhd|fhd|hd|uk|us|usa|ir|en|nf|amz|vip|top)\s*[-|:]\s*`)
	cleanBracketTagRe = regexp.MustCompile(`(?i)[\[(][^\]\)]*(?:4k|uhd|fhd|hd|sd|1080p|720p|2160p|8k|dub|sub|eng|us|uk|en|19\d{2}|20\d{2})[^\]\)]*[\])]`)
	cleanQualityRe    = regexp.MustCompile(`(?i)\b(?:4k|uhd|fhd|hd|sd|1080p|720p|2160p|8k|hevc|x265|x264|bluray|webrip|cam|ts|extended|unrated|remastered|multi)\b`)
	cleanYearRe       = regexp.MustCompile(`\b(19\d{2}|20\d{2})\b`)
	cleanSpaceRe      = regexp.MustCompile(`\s+`)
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
