package api

import (
	"context"
	"strings"
	"time"

	"streamflix-api/internal/animeengine"
)

var animeFallbackStopWords = map[string]bool{
	"the": true, "of": true, "a": true, "an": true, "in": true, "on": true,
	"to": true, "and": true, "for": true, "movie": true, "film": true,
	"remake": true, "part": true, "special": true, "ova": true, "ona": true,
	"season": true, "new": true, "hd": true, "sub": true, "dub": true,
	"english": true, "indonesia": true, "chinese": true, "full": true,
	"version": true, "edition": true, "extended": true,
}

var animeFallbackKeywords = []string{
	"soul land", "douluo", "renegade immortal", "battle through the heavens",
	"swallowed star", "tales of herding gods", "perfect world", "throne of seal",
	"donghua", "anime",
}

func isAnimeFallbackProvider(provider string) bool {
	switch strings.ToLower(strings.TrimSpace(provider)) {
	case animeengine.ProviderAX, animeengine.ProviderLD, animeengine.ProviderAH, animeengine.ProviderHA:
		return true
	default:
		return false
	}
}

func animeFallbackProviderBonus(provider string) int {
	switch strings.ToLower(strings.TrimSpace(provider)) {
	case animeengine.ProviderAX:
		return 4
	case animeengine.ProviderHA:
		return 3
	case animeengine.ProviderAH:
		return 2
	case animeengine.ProviderLD:
		return 1
	default:
		return 0
	}
}

func isLikelyAnimeOrDonghuaItem(item MediaItemDTO) bool {
	if strings.EqualFold(item.Origin, "anime") {
		return true
	}
	hasAnimationGenre := false
	for _, g := range item.Genres {
		gl := strings.ToLower(strings.TrimSpace(g))
		if gl == "anime" || gl == "donghua" {
			return true
		}
		if gl == "animation" {
			hasAnimationGenre = true
		}
	}
	if hasAnimationGenre {
		return true
	}
	titleLow := strings.ToLower(item.Title)
	for _, kw := range animeFallbackKeywords {
		if strings.Contains(titleLow, kw) {
			return true
		}
	}
	return false
}

func isFourDigitYearToken(tok string) bool {
	if len(tok) != 4 {
		return false
	}
	if !(strings.HasPrefix(tok, "19") || strings.HasPrefix(tok, "20")) {
		return false
	}
	for i := 0; i < 4; i++ {
		if tok[i] < '0' || tok[i] > '9' {
			return false
		}
	}
	return true
}

func significantAnimeTitleTokens(raw string) []string {
	norm := animeengine.NormalizeTitle(raw)
	if norm == "" {
		return nil
	}
	parts := strings.Fields(norm)
	seen := make(map[string]bool, len(parts))
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if p == "" || animeFallbackStopWords[p] || isFourDigitYearToken(p) || seen[p] {
			continue
		}
		seen[p] = true
		out = append(out, p)
	}
	return out
}

func scoreAnimeCatalogMatch(targetTitle, targetFormat string, cand MediaItemDTO) int {
	if !isAnimeFallbackProvider(cand.Provider) || strings.TrimSpace(cand.DetailURL) == "" {
		return 0
	}
	wantMovie := strings.EqualFold(strings.TrimSpace(targetFormat), "movie") || animeengine.LooksLikeMovieTitle(targetTitle)
	candMovie := strings.EqualFold(strings.TrimSpace(cand.Format), "movie") || animeengine.LooksLikeMovieTitle(cand.Title)
	if wantMovie != candMovie {
		return 0
	}

	provBonus := animeFallbackProviderBonus(cand.Provider)
	tNorm := animeengine.NormalizeTitle(targetTitle)
	cNorm := animeengine.NormalizeTitle(cand.Title)
	if tNorm != "" && tNorm == cNorm {
		return 1000 + provBonus
	}
	if wantMovie {
		tMovieKey := animeengine.MovieMatchKey(targetTitle)
		cMovieKey := animeengine.MovieMatchKey(cand.Title)
		if tMovieKey != "" && tMovieKey == cMovieKey {
			return 1000 + provBonus
		}
	}

	tTokens := significantAnimeTitleTokens(targetTitle)
	cTokens := significantAnimeTitleTokens(cand.Title)
	if len(tTokens) < 2 || len(cTokens) < 2 {
		return 0
	}
	anchorMatched := (tTokens[0] == cTokens[0] && tTokens[1] == cTokens[1]) ||
		(len(tTokens[0]) >= 6 && tTokens[0] == cTokens[0])
	if !anchorMatched {
		return 0
	}

	cSet := make(map[string]bool, len(cTokens))
	for _, tok := range cTokens {
		cSet[tok] = true
	}
	ov := 0
	for _, tok := range tTokens {
		if cSet[tok] {
			ov++
		}
	}
	if ov < 3 {
		return 0
	}
	minLen := len(tTokens)
	maxLen := len(cTokens)
	if len(cTokens) < minLen {
		minLen = len(cTokens)
		maxLen = len(tTokens)
	}
	if ov*100/minLen < 75 || ov*100/maxLen < 60 {
		return 0
	}
	return 500 + ov*40 + (ov * 100 / maxLen) + provBonus
}

func findBestAnimeCatalogMatch(targetTitle, targetFormat string, pool []MediaItemDTO) (MediaItemDTO, bool) {
	bestScore := 0
	var best MediaItemDTO
	for _, cand := range pool {
		sc := scoreAnimeCatalogMatch(targetTitle, targetFormat, cand)
		if sc > bestScore {
			bestScore = sc
			best = cand
		}
	}
	if bestScore <= 0 {
		return MediaItemDTO{}, false
	}
	return best, true
}

func isGenericAnimeDescription(desc string) bool {
	d := strings.ToLower(strings.TrimSpace(desc))
	return d == "" ||
		strings.HasPrefix(d, "full-length donghua movie available in hd") ||
		strings.HasPrefix(d, "watch all episodes in hd") ||
		strings.HasPrefix(d, "watch in hd")
}

func mergeTMDBMetadataIntoAnime(animeItem *MediaItemDTO, fallback MediaItemDTO) {
	if animeItem == nil {
		return
	}
	if strings.Contains(fallback.Backdrop, "image.tmdb.org") {
		animeItem.Backdrop = fallback.Backdrop
	} else if strings.TrimSpace(animeItem.Backdrop) == "" && strings.TrimSpace(fallback.Backdrop) != "" {
		animeItem.Backdrop = fallback.Backdrop
	}
	if strings.TrimSpace(animeItem.Poster) == "" && strings.TrimSpace(fallback.Poster) != "" {
		animeItem.Poster = fallback.Poster
	}
	if isGenericAnimeDescription(animeItem.Desc) && strings.TrimSpace(fallback.Desc) != "" {
		animeItem.Desc = fallback.Desc
	}
	if animeItem.TMDBID <= 0 && fallback.TMDBID > 0 {
		animeItem.TMDBID = fallback.TMDBID
	}
	if animeItem.Year <= 0 && fallback.Year > 0 {
		animeItem.Year = fallback.Year
	}
	if len(animeItem.Genres) == 0 && len(fallback.Genres) > 0 {
		animeItem.Genres = fallback.Genres
	}
}

func buildAnimeFallbackQueries(title string) []string {
	t := strings.TrimSpace(title)
	if t == "" {
		return nil
	}
	seen := make(map[string]bool)
	var out []string
	add := func(q string) {
		q = strings.TrimSpace(q)
		low := strings.ToLower(q)
		if q == "" || seen[low] {
			return
		}
		seen[low] = true
		out = append(out, q)
	}
	if idx := strings.Index(t, ":"); idx > 0 {
		add(t[:idx])
	}
	if words := strings.Fields(t); len(words) > 4 {
		add(strings.Join(words[:4], " "))
	}
	add(t)
	return out
}

func (s *Server) resolveAnimeCatalogFallback(ctx context.Context, fallbackItem MediaItemDTO) (MediaItemDTO, bool) {
	title := strings.TrimSpace(fallbackItem.Title)
	if title == "" {
		return MediaItemDTO{}, false
	}

	if s.Pool != nil {
		activePool := s.loadActiveCatalogItemsForFranchise(ctx)
		if matched, ok := findBestAnimeCatalogMatch(title, fallbackItem.Format, activePool); ok {
			mergeTMDBMetadataIntoAnime(&matched, fallbackItem)
			return matched, true
		}
	}

	if !isLikelyAnimeOrDonghuaItem(fallbackItem) || s.AnimeEngine == nil {
		return MediaItemDTO{}, false
	}

	for _, query := range buildAnimeFallbackQueries(title) {
		searchCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
		res := s.AnimeEngine.SearchCatalog(searchCtx, query)
		cancel()
		if !res.Ok || len(res.Items) == 0 {
			continue
		}
		candidates := make([]MediaItemDTO, 0, len(res.Items))
		byID := make(map[string]animeengine.CatalogItem, len(res.Items))
		for _, raw := range res.Items {
			fmtStr := "series"
			cat := "anime"
			if strings.EqualFold(raw.Type, "movie") || animeengine.LooksLikeMovieTitle(raw.Title) {
				fmtStr = "movie"
				cat = "movies"
			}
			candidates = append(candidates, MediaItemDTO{
				ID:        raw.ID,
				Title:     raw.Title,
				Type:      raw.Type,
				Category:  cat,
				Format:    fmtStr,
				Origin:    "anime",
				Provider:  raw.Provider,
				DetailURL: raw.DetailURL,
				Badge:     raw.Badge,
				Rating:    raw.Rating,
				Year:      raw.ReleaseYear,
				Duration:  raw.Duration,
				Desc:      raw.Desc,
				Poster:    raw.Poster,
				Backdrop:  raw.Banner,
			})
			byID[raw.ID] = raw
		}
		matched, ok := findBestAnimeCatalogMatch(title, fallbackItem.Format, candidates)
		if !ok {
			continue
		}
		rawMatch := byID[matched.ID]
		if s.Pool != nil {
			detCtx, dCancel := context.WithTimeout(ctx, 4*time.Second)
			details, dErr := s.AnimeEngine.LoadShowDetails(detCtx, rawMatch.Provider, rawMatch.DetailURL)
			dCancel()
			if dErr == nil && details != nil && len(details.Episodes) > 0 {
				if upserted, uErr := s.upsertVerifiedAnimeShow(ctx, rawMatch, details); uErr == nil {
					matched = upserted
				}
			}
		}
		mergeTMDBMetadataIntoAnime(&matched, fallbackItem)
		return matched, true
	}

	return MediaItemDTO{}, false
}
