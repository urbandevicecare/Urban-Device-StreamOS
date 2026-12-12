package animeengine

import (
	"context"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"streamflix-api/internal/sportsengine"
)

const animeGGBase = "https://www.animegg.org"

var (
	aggSearchCardRe  = regexp.MustCompile(`(?is)<a\s+href=["'](/series/[^"']+)["'][^>]*class=["'][^"']*mse[^"']*["'][^>]*>([\s\S]*?)</a>`)
	aggCardTitleRe   = regexp.MustCompile(`(?is)<h2[^>]*>([\s\S]*?)</h2>`)
	aggAltTitleRe    = regexp.MustCompile(`(?is)<div>\s*Alt Titles\s*:\s*([\s\S]*?)</div>`)
	aggEpsCountRe    = regexp.MustCompile(`(?is)<div>\s*Episodes\s*:\s*(\d+)`)
	aggEpisodeLinkRe = regexp.MustCompile(`(?is)<a\s+href=["'](/[^"']*-episode-(\d+)(?:[^"']*)?)["']`)
	aggEmbedSrcRe         = regexp.MustCompile(`(?i)<iframe[^>]+src=["'](/embed/\d+[^"']*)["']`)
	aggVideoSourceRe      = regexp.MustCompile(`(?is)\{\s*file\s*:\s*["']([^"']+)["']\s*,\s*label\s*:\s*["']([^"']+)["']`)
	trailingRomanSeasonRe = regexp.MustCompile(`(?i)\s+(?:II|III|IV|V)\s*$`)
)

type aggSearchCandidate struct {
	URL           string
	Title         string
	AltTitles     string
	EpisodesCount int
	Score         int
}

type aggVideoItem struct {
	Path  string
	Label string
	Score int
}

// cleanAnimeGGSearchQueries produces ordered search queries from most specific base title
// down to stripped base phrase (because animegg's search drops results with ": Subtitle" or "3rd Season").
func cleanAnimeGGSearchQueries(showTitle string) []string {
	clean := strings.TrimSpace(yearParenRe.ReplaceAllString(showTitle, ""))
	clean = strings.TrimSpace(bracketRe.ReplaceAllString(clean, ""))
	base := strings.TrimSpace(seriesBaseStripRe.ReplaceAllString(clean, ""))
	if idx := strings.Index(base, ":"); idx > 2 {
		base = strings.TrimSpace(base[:idx])
	}
	baseNoThe := strings.TrimSpace(strings.TrimPrefix(strings.TrimPrefix(base, "The "), "the "))

	seen := make(map[string]bool)
	var out []string
	add := func(s string) {
		trimmed := strings.TrimSpace(s)
		if len(trimmed) < 2 {
			return
		}
		key := strings.ToLower(trimmed)
		if !seen[key] {
			seen[key] = true
			out = append(out, trimmed)
		}
	}
	add(baseNoThe)
	add(base)
	add(clean)

	noRoman := strings.TrimSpace(trailingRomanSeasonRe.ReplaceAllString(base, ""))
	if noRoman != "" && noRoman != base {
		add(strings.TrimSpace(strings.TrimPrefix(strings.TrimPrefix(noRoman, "The "), "the ")))
		add(noRoman)
	}
	noApostrophe := strings.TrimSpace(strings.NewReplacer("'", "", "’", "").Replace(base))
	if noApostrophe != "" && noApostrophe != base {
		add(noApostrophe)
	}
	if words := strings.Fields(base); len(words) >= 5 {
		add(strings.Join(words[:4], " "))
	}
	return out
}

func resolutionScore(label string) int {
	lower := strings.ToLower(strings.TrimSpace(label))
	switch {
	case strings.Contains(lower, "1080"):
		return 1080
	case strings.Contains(lower, "720"):
		return 720
	case strings.Contains(lower, "480"):
		return 480
	case strings.Contains(lower, "360"):
		return 360
	default:
		return 100
	}
}

func scoreAnimeCandidateMatch(showTitle, altQuery, candTitle, candAltTitles string, epCount, wantSeason, wantEp int) int {
	combinedText := strings.TrimSpace(candTitle + " " + candAltTitles)
	combinedNorm := NormalizeTitle(combinedText)
	candBase := BaseSeriesKey(candTitle)
	score := 0

	queries := []string{showTitle}
	if altQuery != "" && NormalizeTitle(altQuery) != NormalizeTitle(showTitle) {
		queries = append(queries, altQuery)
	}
	for _, q := range queries {
		targetNorm := BaseSeriesKey(q)
		if targetNorm != "" && (candBase == targetNorm || strings.Contains(combinedNorm, targetNorm)) {
			score += 60
		}
		for _, tok := range strings.Fields(NormalizeTitle(q)) {
			if len(tok) >= 3 && strings.Contains(combinedNorm, tok) {
				score += 12
			}
		}
	}

	targetInfo := InferSeasonInfo(showTitle, "", max(1, wantSeason))
	candInfo := InferSeasonInfo(combinedText, "", 1)
	if targetInfo.Season > 1 {
		if candInfo.Season == targetInfo.Season {
			score += 45
		} else if candInfo.Season == 1 {
			score -= 20
		}
	} else if candInfo.Season == 1 && !strings.Contains(strings.ToLower(candTitle), "uncensored") {
		score += 15
	}

	lowerCombined := strings.ToLower(combinedText)
	lowerShow := strings.ToLower(showTitle)
	if strings.Contains(lowerCombined, "special") && !strings.Contains(lowerShow, "special") {
		score -= 35
	}
	if strings.Contains(lowerCombined, "korean dub") && !strings.Contains(lowerShow, "korean") {
		score -= 35
	}
	if wantEp > 0 {
		if epCount >= wantEp {
			score += 25
		} else if epCount > 0 {
			score -= 10
		}
	}
	return score
}

func parseAnimeGGSearchResults(htmlBody, showTitle string, wantSeason, wantEp int) []aggSearchCandidate {
	matches := aggSearchCardRe.FindAllStringSubmatch(htmlBody, -1)
	out := make([]aggSearchCandidate, 0, len(matches))
	seenURL := make(map[string]bool, len(matches))

	for _, m := range matches {
		if len(m) < 3 {
			continue
		}
		rel := strings.TrimSpace(m[1])
		body := m[2]
		if rel == "" || seenURL[rel] {
			continue
		}
		seenURL[rel] = true

		title := ""
		if tm := aggCardTitleRe.FindStringSubmatch(body); len(tm) >= 2 {
			title = cleanText(tm[1])
		}
		altTitles := ""
		if am := aggAltTitleRe.FindStringSubmatch(body); len(am) >= 2 {
			altTitles = cleanText(am[1])
		}
		epCount := 0
		if em := aggEpsCountRe.FindStringSubmatch(body); len(em) >= 2 {
			epCount, _ = strconv.Atoi(em[1])
		}
		if title == "" {
			continue
		}

		score := scoreAnimeCandidateMatch(showTitle, "", title, altTitles, epCount, wantSeason, wantEp)

		out = append(out, aggSearchCandidate{
			URL:           animeGGBase + rel,
			Title:         title,
			AltTitles:     altTitles,
			EpisodesCount: epCount,
			Score:         score,
		})
	}

	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Score != out[j].Score {
			return out[i].Score > out[j].Score
		}
		return out[i].EpisodesCount > out[j].EpisodesCount
	})
	return out
}

func findAnimeGGEpisodePath(seriesHTML string, wantEp int) string {
	if wantEp <= 0 {
		wantEp = 1
	}
	fallbackPath := ""
	for _, m := range aggEpisodeLinkRe.FindAllStringSubmatch(seriesHTML, -1) {
		if len(m) < 3 {
			continue
		}
		path := strings.TrimSpace(m[1])
		if hashIdx := strings.IndexByte(path, '#'); hashIdx > 0 {
			path = path[:hashIdx]
		}
		num, err := strconv.Atoi(m[2])
		if err != nil {
			continue
		}
		if fallbackPath == "" {
			fallbackPath = path
		}
		if num == wantEp {
			return path
		}
	}
	return fallbackPath
}

func parseAnimeGGEmbedStreams(embedHTML string) []aggVideoItem {
	matches := aggVideoSourceRe.FindAllStringSubmatch(embedHTML, -1)
	if len(matches) == 0 {
		return nil
	}
	seen := make(map[string]bool, len(matches))
	out := make([]aggVideoItem, 0, len(matches))
	for _, m := range matches {
		if len(m) < 3 {
			continue
		}
		filePath := strings.ReplaceAll(strings.TrimSpace(m[1]), `\/`, `/`)
		label := strings.TrimSpace(m[2])
		if filePath == "" || seen[filePath] {
			continue
		}
		seen[filePath] = true
		out = append(out, aggVideoItem{
			Path:  filePath,
			Label: label,
			Score: resolutionScore(label),
		})
	}
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].Score > out[j].Score
	})
	return out
}

// resolveAnimeGGFallback searches AnimeGG by show title + season/episode and returns clean MP4 streams
// (signed for IPv4 proxy when proxySecret is set) whenever primary AnimeHeaven gate.php is datacenter-blocked.
func (e *Engine) resolveAnimeGGFallback(ctx context.Context, showTitle string, wantSeason, wantEp int, proxySecret string) *StreamResolution {
	title := strings.TrimSpace(showTitle)
	if title == "" {
		return nil
	}
	queries := cleanAnimeGGSearchQueries(title)
	if len(queries) == 0 {
		return nil
	}

	var candidates []aggSearchCandidate
	for _, q := range queries {
		searchURL := animeGGBase + "/search/?q=" + url.QueryEscape(q)
		searchHTML := e.safeFetch(ctx, searchURL, map[string]string{"Referer": animeGGBase + "/"})
		if searchHTML == "" {
			continue
		}
		candidates = parseAnimeGGSearchResults(searchHTML, title, wantSeason, wantEp)
		if len(candidates) > 0 && candidates[0].Score > 0 {
			break
		}
	}
	if len(candidates) == 0 || candidates[0].Score <= 0 {
		return nil
	}

	limit := min(2, len(candidates))
	for _, cand := range candidates[:limit] {
		seriesHTML := e.safeFetch(ctx, cand.URL, map[string]string{"Referer": animeGGBase + "/"})
		if seriesHTML == "" {
			continue
		}
		epRel := findAnimeGGEpisodePath(seriesHTML, wantEp)
		if epRel == "" {
			continue
		}
		epURL := animeGGBase + epRel
		epHTML := e.safeFetch(ctx, epURL, map[string]string{"Referer": cand.URL})
		if epHTML == "" {
			continue
		}
		em := aggEmbedSrcRe.FindStringSubmatch(epHTML)
		if len(em) < 2 {
			continue
		}
		embedURL := animeGGBase + strings.TrimSpace(em[1])
		embedHTML := e.safeFetch(ctx, embedURL, map[string]string{"Referer": epURL})
		if embedHTML == "" {
			continue
		}
		videos := parseAnimeGGEmbedStreams(embedHTML)
		if len(videos) == 0 {
			continue
		}

		urls := make([]string, 0, len(videos))
		for _, v := range videos {
			absPlay := v.Path
			if strings.HasPrefix(absPlay, "/") {
				absPlay = animeGGBase + absPlay
			}
			if !strings.HasPrefix(absPlay, "https://") && !strings.HasPrefix(absPlay, "http://") {
				continue
			}
			if proxySecret != "" {
				urls = append(urls, sportsengine.SignSportsProxyURL(proxySecret, absPlay, embedURL))
			} else {
				urls = append(urls, absPlay)
			}
		}
		if len(urls) > 0 {
			streamType := "video"
			if proxySecret != "" {
				streamType = "direct_url"
			}
			return &StreamResolution{
				StreamType:  streamType,
				URLs:        urls,
				DurationSec: 0,
			}
		}
	}
	return nil
}

// hydrateAnimeHeavenEpisodeMeta extracts show title, JP alt title, and episode number from anime.php?show
// when an API caller omits showTitle/episode query metadata.
func (e *Engine) hydrateAnimeHeavenEpisodeMeta(ctx context.Context, episodeTarget, refererURL string) (string, int, string) {
	if !IsValidDetailURL(ProviderAH, refererURL) {
		return "", 0, ""
	}
	htmlBody := e.safeFetch(ctx, refererURL, map[string]string{"Referer": AHBase})
	if htmlBody == "" {
		return "", 0, ""
	}
	title := ""
	if tm := ahInfoTitleRe.FindStringSubmatch(htmlBody); len(tm) >= 2 {
		title = cleanText(tm[1])
	}
	jpTitle := ""
	if jm := ahInfoTitleJPRe.FindStringSubmatch(htmlBody); len(jm) >= 2 {
		jpTitle = cleanText(jm[1])
	}
	epNum := 0
	details := ParseAnimeHeavenDetails(refererURL, htmlBody)
	for _, ep := range details.Episodes {
		if strings.EqualFold(ep.Target, episodeTarget) {
			epNum = ep.NumericNum
			break
		}
	}
	return title, epNum, jpTitle
}

func (e *Engine) resolveLuciferCrossSearch(ctx context.Context, showTitle string, wantEp int, proxySecret string) *StreamResolution {
	title := strings.TrimSpace(showTitle)
	if title == "" {
		return nil
	}
	queries := cleanAnimeGGSearchQueries(title)
	for _, q := range queries {
		searchHTML := e.safeFetch(ctx, LDBase+"?s="+url.QueryEscape(q), map[string]string{"Referer": LDBase})
		if searchHTML == "" {
			continue
		}
		items := ParseLuciferListings(searchHTML, "series", false)
		if len(items) == 0 {
			continue
		}
		details, err := e.LoadShowDetails(ctx, ProviderLD, items[0].DetailURL)
		if err != nil || details == nil || len(details.Episodes) == 0 {
			continue
		}
		var chosen *EpisodeItem
		for i := range details.Episodes {
			if details.Episodes[i].NumericNum == wantEp {
				chosen = &details.Episodes[i]
				break
			}
		}
		if chosen == nil {
			chosen = &details.Episodes[0]
		}
		if res := e.resolveLuciferWithMirrors(ctx, chosen.Target, proxySecret); res != nil && len(res.URLs) > 0 {
			return res
		}
	}
	return nil
}
