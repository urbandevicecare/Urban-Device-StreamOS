package api

import (
	"context"
	"fmt"
	"log"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"streamflix-api/internal/animeengine"
)

var (
	arcCleanBracketRe = regexp.MustCompile(`\[.*?\]`)
	arcCleanParenRe   = regexp.MustCompile(`\s*\([^)]*\)\s*`)
	arcMultiSpaceRe   = regexp.MustCompile(`\s+`)
	arcSplitRe        = regexp.MustCompile(`(?i)(?::\s*|\s+vs\.?\s+|\s+[-–—]\s+)`)
	arcTrailingDigRe  = regexp.MustCompile(`\d$`)
	arcSeasonOnlyRe   = regexp.MustCompile(`(?i)^(?:season\s*\d+(?:\s*&\s*\d+)?|(?:\d+(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth)\s+season|(?:the\s+)?final\s+season|part\s*(?:iv|iii|ii|i|\d+)|cour\s*\d+|s\d+\b)$`)
	arcTrailingNumRe  = regexp.MustCompile(`(?i)\s+(?:II|III|IV|[2-9])$`)
)

func cleanTitleRawForArc(title string) string {
	clean := strings.ReplaceAll(title, "’", "'")
	clean = strings.ReplaceAll(clean, "‘", "'")
	clean = arcCleanBracketRe.ReplaceAllString(clean, " ")
	clean = arcCleanParenRe.ReplaceAllString(clean, " ")
	return strings.TrimSpace(arcMultiSpaceRe.ReplaceAllString(clean, " "))
}

// ExtractArcMatch splits arc-named titles such as "Blue Lock vs. U-20 Japan" or
// "Tokyo Revengers: Christmas Showdown Arc" into a compact base prefix and arc subtitle.
// Sequel series with a number before the colon (e.g. "Soul Land 2: The Peerless Tang Sect")
// are intentionally excluded so they remain distinct sister series.
func ExtractArcMatch(title string) (string, string, bool) {
	if animeengine.LooksLikeMovieTitle(title) || animeengine.IsSpecialTitle(title) {
		return "", "", false
	}
	clean := cleanTitleRawForArc(title)
	if clean == "" {
		return "", "", false
	}
	for _, loc := range arcSplitRe.FindAllStringIndex(clean, -1) {
		prefix := strings.TrimSpace(clean[:loc[0]])
		rest := strings.TrimSpace(clean[loc[1]:])
		if prefix == "" || rest == "" {
			continue
		}
		if arcTrailingDigRe.MatchString(prefix) {
			return "", "", false
		}
		if animeengine.InferSeasonInfo(prefix, "", 1).Season > 1 || arcTrailingNumRe.MatchString(prefix) {
			return "", "", false
		}
		prefixCompact := animeengine.CompactKey(strings.ReplaceAll(prefix, "'", ""))
		if len(prefixCompact) < 6 {
			continue
		}
		if arcSeasonOnlyRe.MatchString(rest) {
			continue
		}
		return prefixCompact, rest, true
	}
	return "", "", false
}

// BuildKnownBaseCompacts returns compact BaseSeriesKeys for series entries that are neither
// movies, specials, nor arc-split subtitles, anchoring safe arc merging.
func BuildKnownBaseCompacts(titles []string) map[string]bool {
	out := make(map[string]bool)
	for _, t := range titles {
		if animeengine.LooksLikeMovieTitle(t) || animeengine.IsSpecialTitle(t) {
			continue
		}
		if _, _, hasArc := ExtractArcMatch(t); hasArc {
			continue
		}
		comp := animeengine.CompactKey(animeengine.BaseSeriesKey(t))
		if len(comp) >= 4 {
			out[comp] = true
		}
	}
	return out
}

// SeriesGroupingMatch reports whether candTitle belongs in the same unified multi-season series
// as currentTitle, returning an arc subtitle when candTitle is an unnumbered arc sequel.
func SeriesGroupingMatch(currentTitle, candTitle string, knownBaseCompacts map[string]bool) (bool, string) {
	curMovie := animeengine.LooksLikeMovieTitle(currentTitle)
	candMovie := animeengine.LooksLikeMovieTitle(candTitle)
	if curMovie != candMovie || candMovie {
		return false, ""
	}
	curSpecial := animeengine.IsSpecialTitle(currentTitle)
	candSpecial := animeengine.IsSpecialTitle(candTitle)
	if curSpecial != candSpecial {
		return false, ""
	}

	curCompact := animeengine.CompactKey(animeengine.BaseSeriesKey(currentTitle))
	candCompact := animeengine.CompactKey(animeengine.BaseSeriesKey(candTitle))
	if curCompact != "" && curCompact == candCompact {
		return true, ""
	}
	if curSpecial || candSpecial {
		return false, ""
	}

	curPfx, _, curHasArc := ExtractArcMatch(currentTitle)
	candPfx, candArc, candHasArc := ExtractArcMatch(candTitle)
	if candHasArc && candPfx == curCompact && knownBaseCompacts[curCompact] {
		return true, candArc
	}
	if curHasArc && curPfx == candCompact && knownBaseCompacts[candCompact] {
		return true, ""
	}
	if curHasArc && candHasArc && curPfx == candPfx && knownBaseCompacts[curPfx] {
		return true, candArc
	}
	return false, ""
}

func effectiveSeriesClusterKey(title string, knownBaseCompacts map[string]bool) string {
	if !animeengine.LooksLikeMovieTitle(title) && !animeengine.IsSpecialTitle(title) {
		if pfx, _, hasArc := ExtractArcMatch(title); hasArc && knownBaseCompacts[pfx] {
			return "series:" + pfx
		}
	}
	comp := animeengine.CompactKey(animeengine.BaseSeriesKey(title))
	if comp == "" {
		return ""
	}
	return "series:" + comp
}

func providerPreferenceRank(provider string) int {
	switch strings.ToLower(strings.TrimSpace(provider)) {
	case animeengine.ProviderAH, animeengine.ProviderAX:
		return 3
	case animeengine.ProviderLD:
		return 2
	case animeengine.ProviderHA:
		return 1
	default:
		return 4
	}
}

func isBetterMovieCandidate(a, b MediaItemDTO) bool {
	aSrc := len(a.Sources) > 0
	bSrc := len(b.Sources) > 0
	if aSrc != bSrc {
		return aSrc
	}
	aColon := strings.Contains(a.ID, ":")
	bColon := strings.Contains(b.ID, ":")
	if aColon != bColon {
		return !aColon
	}
	if a.TrendingScore != b.TrendingScore {
		return a.TrendingScore > b.TrendingScore
	}
	aPref := providerPreferenceRank(a.Provider)
	bPref := providerPreferenceRank(b.Provider)
	if aPref != bPref {
		return aPref > bPref
	}
	return a.EpisodesCount > b.EpisodesCount
}

func isBetterSeriesRep(a, b MediaItemDTO) bool {
	aInfo := animeengine.InferSeasonInfo(a.Title, "", 1)
	bInfo := animeengine.InferSeasonInfo(b.Title, "", 1)
	_, _, aArc := ExtractArcMatch(a.Title)
	_, _, bArc := ExtractArcMatch(b.Title)

	// Prefer true Season 1 non-arc entries over Season 2+ or arc entries.
	aPlainS1 := aInfo.Season == 1 && !aArc
	bPlainS1 := bInfo.Season == 1 && !bArc
	if aPlainS1 != bPlainS1 {
		return aPlainS1
	}
	if aInfo.Season != bInfo.Season {
		return aInfo.Season < bInfo.Season
	}
	if aArc != bArc {
		return !aArc
	}
	aPlayable := a.DetailURL != "" || len(a.Sources) > 0
	bPlayable := b.DetailURL != "" || len(b.Sources) > 0
	if aPlayable != bPlayable {
		return aPlayable
	}
	aColon := strings.Contains(a.ID, ":")
	bColon := strings.Contains(b.ID, ":")
	if aColon != bColon {
		return !aColon
	}
	if a.TrendingScore != b.TrendingScore {
		return a.TrendingScore > b.TrendingScore
	}
	return a.EpisodesCount > b.EpisodesCount
}

func normalizeMovieItem(it MediaItemDTO) MediaItemDTO {
	it.Format = "movie"
	if it.Category == "" || it.Category == "anime" {
		it.Category = "movies"
	}
	if it.EpisodesCount <= 0 {
		it.EpisodesCount = 1
	}
	if it.SeasonsCount <= 0 {
		it.SeasonsCount = 1
	}
	return it
}

// ConsolidateCatalogSeries collapses scattered sibling seasons and cross-provider duplicate
// entries into one unified canonical card while preserving relative ranking and provider balance.
func ConsolidateCatalogSeries(items []MediaItemDTO) []MediaItemDTO {
	if len(items) == 0 {
		return items
	}
	titles := make([]string, len(items))
	for i, it := range items {
		titles[i] = it.Title
	}
	knownBaseCompacts := BuildKnownBaseCompacts(titles)

	type cluster struct {
		firstIdx int
		isMovie  bool
		members  []MediaItemDTO
	}
	clusters := make(map[string]*cluster, len(items))
	order := make([]string, 0, len(items))

	for idx, raw := range items {
		it := raw
		isMovie := it.Format == "movie" || animeengine.LooksLikeMovieTitle(it.Title)
		var key string
		if isMovie {
			it = normalizeMovieItem(it)
			mk := animeengine.MovieMatchKey(it.Title)
			if mk != "" {
				key = "movie:" + mk
			} else {
				key = "movie-id:" + it.ID
			}
		} else {
			key = effectiveSeriesClusterKey(it.Title, knownBaseCompacts)
			if key == "" {
				key = "series-id:" + it.ID
			}
		}
		cl, ok := clusters[key]
		if !ok {
			cl = &cluster{firstIdx: idx, isMovie: isMovie}
			clusters[key] = cl
			order = append(order, key)
		}
		cl.members = append(cl.members, it)
	}

	sort.SliceStable(order, func(i, j int) bool {
		return clusters[order[i]].firstIdx < clusters[order[j]].firstIdx
	})

	out := make([]MediaItemDTO, 0, len(order))
	for _, key := range order {
		cl := clusters[key]
		if cl.isMovie {
			best := cl.members[0]
			for _, cand := range cl.members[1:] {
				if isBetterMovieCandidate(cand, best) {
					best = cand
				}
			}
			for _, cand := range cl.members {
				if best.Poster == "" && cand.Poster != "" {
					best.Poster = cand.Poster
				}
				if best.Backdrop == "" && cand.Backdrop != "" {
					best.Backdrop = cand.Backdrop
				}
				if best.Desc == "" && cand.Desc != "" {
					best.Desc = cand.Desc
				}
				if cand.TrendingScore > best.TrendingScore {
					best.TrendingScore = cand.TrendingScore
				}
			}
			out = append(out, best)
			continue
		}

		rep := cl.members[0]
		for _, cand := range cl.members[1:] {
			if isBetterSeriesRep(cand, rep) {
				rep = cand
			}
		}
		rawRepTitle := rep.Title

		tagSet := make(map[string]bool)
		var mergedTags []string
		for _, tag := range rep.PriorityTags {
			if tag != "" && !tagSet[tag] {
				tagSet[tag] = true
				mergedTags = append(mergedTags, tag)
			}
		}

		maxEps := rep.EpisodesCount
		maxYear := rep.Year
		for _, cand := range cl.members {
			if cand.TrendingScore > rep.TrendingScore {
				rep.TrendingScore = cand.TrendingScore
			}
			if cand.LatestEpisode > rep.LatestEpisode {
				rep.LatestEpisode = cand.LatestEpisode
			}
			if cand.LatestReleaseAt > rep.LatestReleaseAt {
				rep.LatestReleaseAt = cand.LatestReleaseAt
			}
			if cand.EpisodesCount > maxEps {
				maxEps = cand.EpisodesCount
			}
			if cand.Year > maxYear {
				maxYear = cand.Year
			}
			if rep.Poster == "" && cand.Poster != "" {
				rep.Poster = cand.Poster
			}
			if rep.Backdrop == "" && cand.Backdrop != "" {
				rep.Backdrop = cand.Backdrop
			}
			if rep.Desc == "" && cand.Desc != "" {
				rep.Desc = cand.Desc
			}
			for _, tag := range cand.PriorityTags {
				if tag != "" && !tagSet[tag] {
					tagSet[tag] = true
					mergedTags = append(mergedTags, tag)
				}
			}
		}
		rep.PriorityTags = mergedTags
		if maxYear > rep.Year {
			rep.Year = maxYear
		}

		candidates := make([]rawMediaCandidate, 0, len(cl.members))
		for _, cand := range cl.members {
			candidates = append(candidates, rawMediaCandidate{
				ID:            cand.ID,
				Title:         cand.Title,
				Format:        cand.Format,
				Provider:      cand.Provider,
				DetailURL:     cand.DetailURL,
				SeasonsCount:  cand.SeasonsCount,
				EpisodesCount: cand.EpisodesCount,
				ActiveSources: len(cand.Sources),
			})
		}
		seasonGroups := AssembleSeasonGroups(rep, candidates, nil)
		if rep.Format != "movie" && !animeengine.IsSpecialTitle(rawRepTitle) {
			if cleanName := animeengine.CanonicalSeriesTitle(rawRepTitle); cleanName != "" {
				rep.Title = cleanName
			}
		}
		if len(seasonGroups) > 1 {
			rep.SeasonsCount = max(rep.SeasonsCount, len(seasonGroups))
			totalEps := 0
			for _, sg := range seasonGroups {
				totalEps += max(1, sg.EpisodesCount)
			}
			if totalEps > maxEps {
				maxEps = totalEps
			}
			if rep.LatestEpisode > 1 {
				rep.Badge = fmt.Sprintf("%d Seasons • Ep %d", rep.SeasonsCount, rep.LatestEpisode)
			} else {
				rep.Badge = fmt.Sprintf("%d Seasons • HD", rep.SeasonsCount)
			}
		} else if rep.SeasonsCount <= 0 {
			rep.SeasonsCount = 1
		}
		rep.EpisodesCount = max(rep.EpisodesCount, maxEps)
		out = append(out, rep)
	}
	return out
}

// BuildFranchiseRelations returns franchise-matched Related Movies and sister titles
// (e.g. Soul Land 2, Specials, and related movies) that are not already inside the current
// series's Season Accordion.
func BuildFranchiseRelations(current MediaItemDTO, seasonMemberIDs map[string]bool, allActive []MediaItemDTO) ([]MediaItemDTO, []MediaItemDTO) {
	curFranchise := animeengine.FranchiseKey(current.Title)
	if curFranchise == "" {
		return nil, nil
	}
	curMovieKey := ""
	curIsMovie := current.Format == "movie" || animeengine.LooksLikeMovieTitle(current.Title)
	if curIsMovie {
		curMovieKey = animeengine.MovieMatchKey(current.Title)
	}

	titles := make([]string, 0, len(allActive)+1)
	titles = append(titles, current.Title)
	for _, c := range allActive {
		titles = append(titles, c.Title)
	}
	knownBaseCompacts := BuildKnownBaseCompacts(titles)

	var rawMovies, rawSeries []MediaItemDTO
	for _, cand := range allActive {
		if cand.ID == current.ID || seasonMemberIDs[cand.ID] {
			continue
		}
		if animeengine.FranchiseKey(cand.Title) != curFranchise {
			continue
		}
		candIsMovie := cand.Format == "movie" || animeengine.LooksLikeMovieTitle(cand.Title)
		if candIsMovie {
			if curIsMovie && curMovieKey != "" && animeengine.MovieMatchKey(cand.Title) == curMovieKey {
				continue
			}
			rawMovies = append(rawMovies, normalizeMovieItem(cand))
		} else {
			if !curIsMovie {
				if sameSeries, _ := SeriesGroupingMatch(current.Title, cand.Title, knownBaseCompacts); sameSeries {
					continue
				}
			}
			rawSeries = append(rawSeries, cand)
		}
	}

	var relatedMovies []MediaItemDTO
	if len(rawMovies) > 0 {
		relatedMovies = ConsolidateCatalogSeries(rawMovies)
	}
	var sisterSeries []MediaItemDTO
	if len(rawSeries) > 0 {
		sisterSeries = ConsolidateCatalogSeries(rawSeries)
	}

	sisterTitles := make([]MediaItemDTO, 0, len(sisterSeries)+len(relatedMovies))
	sisterTitles = append(sisterTitles, sisterSeries...)
	sisterTitles = append(sisterTitles, relatedMovies...)
	return relatedMovies, sisterTitles
}

func (s *Server) upsertVerifiedAnimeShow(ctx context.Context, item animeengine.CatalogItem, details *animeengine.ShowDetails) (MediaItemDTO, error) {
	if s.Pool == nil || details == nil || len(details.Episodes) == 0 {
		return MediaItemDTO{}, fmt.Errorf("missing episodes for show verification")
	}
	title := strings.TrimSpace(details.Title)
	if title == "" {
		title = strings.TrimSpace(item.Title)
	}
	if title == "" {
		return MediaItemDTO{}, fmt.Errorf("empty title")
	}

	isMovie := strings.EqualFold(item.Type, "movie") || animeengine.LooksLikeMovieTitle(title)
	format := "series"
	category := "anime"
	if isMovie {
		format = "movie"
		category = "movies"
	}

	itemType := "Anime"
	genres := []string{"Anime", "Action"}
	studio := "AnimeHeaven"
	switch item.Provider {
	case animeengine.ProviderAX:
		itemType = "Donghua"
		genres = []string{"Donghua", "Fantasy", "Action"}
		studio = "AnimeXin"
	case animeengine.ProviderLD:
		itemType = "Donghua"
		genres = []string{"Donghua", "Fantasy", "Action"}
		studio = "LuciferDonghua"
	case animeengine.ProviderHA:
		studio = "HiAnime"
	}

	epsCount := len(details.Episodes)
	if isMovie {
		epsCount = 1
	}
	latestEp := epsCount
	for _, ep := range details.Episodes {
		if ep.NumericNum > latestEp {
			latestEp = ep.NumericNum
		}
	}

	seasonInfo := animeengine.InferSeasonInfo(title, "", 1)
	seasonsCount := max(1, max(details.SeasonsCount, seasonInfo.Season))
	if isMovie {
		seasonsCount = 1
	} else if strings.Contains(strings.ToLower(title), "season 2 & 3") || strings.Contains(strings.ToLower(title), "season 2&3") {
		seasonsCount = max(seasonsCount, 3)
	}

	year := animeengine.ParseReleaseYear(details.Year)
	if year == 0 {
		year = item.ReleaseYear
	}
	if year == 0 {
		year = 2025
	}
	poster := strings.TrimSpace(details.Poster)
	if poster == "" {
		poster = strings.TrimSpace(item.Poster)
	}
	backdrop := strings.TrimSpace(details.Banner)
	if backdrop == "" {
		backdrop = strings.TrimSpace(item.Banner)
	}
	if backdrop == "" {
		backdrop = poster
	}
	desc := strings.TrimSpace(details.Desc)
	if desc == "" {
		desc = strings.TrimSpace(item.Desc)
	}
	rating := strings.TrimSpace(details.Rating)
	if rating == "" {
		rating = strings.TrimSpace(item.Rating)
	}
	if rating == "" {
		rating = "HD"
	}
	badge := strings.TrimSpace(item.Badge)
	if badge == "" {
		if isMovie {
			badge = "Movie • HD"
		} else {
			badge = fmt.Sprintf("Ep %d • Sub", latestEp)
		}
	}
	duration := strings.TrimSpace(item.Duration)
	if duration == "" {
		if isMovie {
			duration = "Movie"
		} else {
			duration = "24 min"
		}
	}

	_, err := s.Pool.Exec(ctx, `
		INSERT INTO media_items (
			id, title, normalized_title, type, category, format, origin, provider, detail_url,
			badge, genres, rating, year, seasons_count, episodes_count, duration,
			studio, quality, description, poster_url, backdrop_url, trending_score,
			latest_episode, is_active, admin_disabled, latest_release_at, updated_at
		) VALUES (
			$1,$2,$3,$4,$5,$6,'anime',$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'HD',$17,$18,$19,70,
			$20,TRUE,FALSE,NOW(),NOW()
		)
		ON CONFLICT (id) DO UPDATE SET
			title = EXCLUDED.title,
			normalized_title = EXCLUDED.normalized_title,
			type = EXCLUDED.type,
			category = EXCLUDED.category,
			format = EXCLUDED.format,
			detail_url = EXCLUDED.detail_url,
			badge = CASE WHEN EXCLUDED.badge <> '' THEN EXCLUDED.badge ELSE media_items.badge END,
			seasons_count = GREATEST(media_items.seasons_count, EXCLUDED.seasons_count),
			episodes_count = CASE
				WHEN EXCLUDED.format = 'movie' THEN 1
				ELSE GREATEST(media_items.episodes_count, EXCLUDED.episodes_count)
			END,
			latest_episode = CASE
				WHEN EXCLUDED.format = 'movie' THEN 1
				ELSE GREATEST(media_items.latest_episode, EXCLUDED.latest_episode)
			END,
			poster_url = CASE WHEN EXCLUDED.poster_url <> '' THEN EXCLUDED.poster_url ELSE media_items.poster_url END,
			backdrop_url = CASE WHEN EXCLUDED.backdrop_url <> '' THEN EXCLUDED.backdrop_url ELSE media_items.backdrop_url END,
			description = CASE WHEN EXCLUDED.description <> '' THEN EXCLUDED.description ELSE media_items.description END,
			is_active = TRUE,
			updated_at = NOW()
	`,
		item.ID, title, animeengine.NormalizeTitle(title), itemType, category, format,
		item.Provider, details.DetailURL, badge, genres, rating, year, seasonsCount, epsCount, duration,
		studio, desc, poster, backdrop, latestEp,
	)
	if err != nil {
		return MediaItemDTO{}, err
	}
	s.Cache.DeletePrefix(ctx, "catalog:")
	return MediaItemDTO{
		ID:            item.ID,
		Title:         title,
		Type:          itemType,
		Category:      category,
		Format:        format,
		Origin:        "anime",
		Provider:      item.Provider,
		DetailURL:     details.DetailURL,
		Badge:         badge,
		Genres:        genres,
		Rating:        rating,
		Year:          year,
		SeasonsCount:  seasonsCount,
		EpisodesCount: epsCount,
		Duration:      duration,
		Studio:        studio,
		Quality:       "HD",
		Desc:          desc,
		Poster:        poster,
		Backdrop:      backdrop,
		Ambient:       "rgba(88, 108, 148, 0.28)",
		TrendingScore: 70,
		LatestEpisode: latestEp,
		Sources:       []MediaSourceDTO{},
	}, nil
}

func (s *Server) loadActiveMoviesMap(ctx context.Context) map[string]MediaItemDTO {
	out := make(map[string]MediaItemDTO)
	if s.Pool == nil {
		return out
	}
	rows, err := s.Pool.Query(ctx, `
		SELECT id, title, type, category, format, origin, provider, detail_url,
		       badge, genres, rating, year, seasons_count, episodes_count, duration,
		       studio, quality, description, poster_url, backdrop_url, ambient_color,
		       trending_score, priority_tags, COALESCE(latest_episode, 0)
		FROM media_items
		WHERE is_active = TRUE AND admin_disabled = FALSE
		  AND (format = 'movie' OR LOWER(title) LIKE '%movie%' OR LOWER(title) ~ '(^|[^a-z])film([^a-z]|$)')
	`)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var it MediaItemDTO
		if rows.Scan(
			&it.ID, &it.Title, &it.Type, &it.Category, &it.Format, &it.Origin, &it.Provider, &it.DetailURL,
			&it.Badge, &it.Genres, &it.Rating, &it.Year, &it.SeasonsCount, &it.EpisodesCount, &it.Duration,
			&it.Studio, &it.Quality, &it.Desc, &it.Poster, &it.Backdrop, &it.Ambient,
			&it.TrendingScore, &it.PriorityTags, &it.LatestEpisode,
		) == nil {
			it = normalizeMovieItem(it)
			if mk := animeengine.MovieMatchKey(it.Title); mk != "" {
				if prev, exists := out[mk]; !exists || isBetterMovieCandidate(it, prev) {
					out[mk] = it
				}
			}
		}
	}
	return out
}

func (s *Server) ensureFranchiseSiblingsIndexed(ctx context.Context, current MediaItemDTO) {
	if s.AnimeEngine == nil || s.Pool == nil || s.Cache == nil {
		return
	}
	if current.Provider != animeengine.ProviderAH && current.Provider != animeengine.ProviderHA && current.Provider != animeengine.ProviderLD && current.Provider != animeengine.ProviderAX {
		return
	}
	franchiseKey := animeengine.FranchiseKey(current.Title)
	query := animeengine.CanonicalSeriesTitle(current.Title)
	if franchiseKey == "" || len(query) < 3 {
		return
	}
	cacheKey := "franchise:sync:v1:" + franchiseKey
	if _, ok := s.Cache.Get(ctx, cacheKey); ok {
		return
	}
	s.Cache.Set(ctx, cacheKey, "1", 12*time.Hour)

	searchCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
	res := s.AnimeEngine.SearchCatalog(searchCtx, query)
	cancel()
	if len(res.Items) == 0 {
		return
	}

	existingIDs := make(map[string]bool)
	if rows, err := s.Pool.Query(ctx, `SELECT id FROM media_items WHERE is_active = TRUE AND admin_disabled = FALSE AND episodes_count > 0`); err == nil {
		for rows.Next() {
			var id string
			if rows.Scan(&id) == nil {
				existingIDs[id] = true
			}
		}
		rows.Close()
	}
	existingMovies := s.loadActiveMoviesMap(ctx)

	var candidates []animeengine.CatalogItem
	for _, it := range res.Items {
		if it.ID == "" || existingIDs[it.ID] {
			continue
		}
		if animeengine.FranchiseKey(it.Title) != franchiseKey {
			continue
		}
		isMov := strings.EqualFold(it.Type, "movie") || animeengine.LooksLikeMovieTitle(it.Title)
		if isMov && strings.Contains(it.ID, ":") {
			if mk := animeengine.MovieMatchKey(it.Title); mk != "" {
				if _, dup := existingMovies[mk]; dup {
					continue
				}
			}
		}
		candidates = append(candidates, it)
		if len(candidates) >= 10 {
			break
		}
	}
	if len(candidates) == 0 {
		return
	}

	var wg sync.WaitGroup
	sem := make(chan struct{}, 6)
	var mu sync.Mutex
	inserted := 0
	for _, cand := range candidates {
		wg.Add(1)
		go func(c animeengine.CatalogItem) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			detCtx, dCancel := context.WithTimeout(ctx, 4*time.Second)
			details, err := s.AnimeEngine.LoadShowDetails(detCtx, c.Provider, c.DetailURL)
			dCancel()
			if err != nil || details == nil || len(details.Episodes) == 0 {
				return
			}
			isMov := strings.EqualFold(c.Type, "movie") || animeengine.LooksLikeMovieTitle(details.Title)
			if isMov && strings.Contains(c.ID, ":") {
				if mk := animeengine.MovieMatchKey(details.Title); mk != "" {
					mu.Lock()
					_, dup := existingMovies[mk]
					mu.Unlock()
					if dup {
						return
					}
				}
			}
			if _, err := s.upsertVerifiedAnimeShow(ctx, c, details); err == nil {
				mu.Lock()
				inserted++
				mu.Unlock()
			}
		}(cand)
	}
	wg.Wait()
	if inserted > 0 {
		s.Cache.DeletePrefix(ctx, "catalog:")
	}
}

// VerifyAndCleanAnimeSearch filters out 0-episode/dead live search items, ingests verified shows
// into Postgres so direct /title/{id} links never 404, and collapses duplicate/multi-season search hits.
func (s *Server) VerifyAndCleanAnimeSearch(ctx context.Context, items []animeengine.CatalogItem) []animeengine.CatalogItem {
	if len(items) == 0 {
		return items
	}
	capped := items
	if len(capped) > 20 {
		capped = capped[:20]
	}

	activeHealthy := make(map[string]int)
	existingMovies := make(map[string]MediaItemDTO)
	if s.Pool != nil {
		ids := make([]string, len(capped))
		for i, it := range capped {
			ids[i] = it.ID
		}
		if rows, err := s.Pool.Query(ctx, `
			SELECT id, episodes_count
			FROM media_items
			WHERE id = ANY($1) AND is_active = TRUE AND admin_disabled = FALSE AND episodes_count > 0
		`, ids); err == nil {
			for rows.Next() {
				var id string
				var eps int
				if rows.Scan(&id, &eps) == nil {
					activeHealthy[id] = eps
				}
			}
			rows.Close()
		}
		existingMovies = s.loadActiveMoviesMap(ctx)
	}

	type indexedRes struct {
		idx  int
		item animeengine.CatalogItem
		ok   bool
	}
	out := make([]indexedRes, len(capped))
	var wg sync.WaitGroup
	sem := make(chan struct{}, 8)

	for i, it := range capped {
		if eps, healthy := activeHealthy[it.ID]; healthy && eps > 0 {
			if it.TotalEps < eps {
				it.TotalEps = eps
			}
			if animeengine.LooksLikeMovieTitle(it.Title) {
				it.Type = "movie"
			}
			out[i] = indexedRes{idx: i, item: it, ok: true}
			continue
		}

		if s.AnimeEngine == nil || !animeengine.IsValidDetailURL(it.Provider, it.DetailURL) {
			continue
		}
		wg.Add(1)
		go func(pos int, cand animeengine.CatalogItem) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()

			vCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			details, err := s.AnimeEngine.LoadShowDetails(vCtx, cand.Provider, cand.DetailURL)
			cancel()
			if err != nil || details == nil || len(details.Episodes) == 0 {
				return
			}
			cand.TotalEps = len(details.Episodes)
			cand.CurrentEp = len(details.Episodes)
			if strings.TrimSpace(details.Title) != "" {
				cand.Title = strings.TrimSpace(details.Title)
			}
			if strings.TrimSpace(details.Poster) != "" && cand.Poster == "" {
				cand.Poster = details.Poster
			}
			isMov := strings.EqualFold(cand.Type, "movie") || animeengine.LooksLikeMovieTitle(cand.Title)
			if isMov {
				cand.Type = "movie"
				if mk := animeengine.MovieMatchKey(cand.Title); mk != "" {
					if canonical, exists := existingMovies[mk]; exists && canonical.ID != cand.ID {
						// Return canonical existing movie card instead of creating/exposing a colon-slug duplicate.
						out[pos] = indexedRes{
							idx: pos,
							item: animeengine.CatalogItem{
								ID:        canonical.ID,
								Provider:  canonical.Provider,
								Type:      "movie",
								Title:     canonical.Title,
								Genre:     strings.Join(canonical.Genres, ", "),
								Rating:    canonical.Rating,
								Duration:  canonical.Duration,
								Desc:      canonical.Desc,
								Poster:    canonical.Poster,
								Banner:    canonical.Backdrop,
								DetailURL: canonical.DetailURL,
								TotalEps:  1,
								Badge:     canonical.Badge,
							},
							ok: true,
						}
						return
					}
				}
			}
			if s.Pool != nil {
				_, _ = s.upsertVerifiedAnimeShow(ctx, cand, details)
			}
			out[pos] = indexedRes{idx: pos, item: cand, ok: true}
		}(i, it)
	}
	wg.Wait()

	var verified []animeengine.CatalogItem
	for _, r := range out {
		if r.ok {
			verified = append(verified, r.item)
		}
	}
	return collapseVerifiedSearchItems(verified)
}

func collapseVerifiedSearchItems(items []animeengine.CatalogItem) []animeengine.CatalogItem {
	if len(items) <= 1 {
		return items
	}
	titles := make([]string, len(items))
	for i, it := range items {
		titles[i] = it.Title
	}
	knownBaseCompacts := BuildKnownBaseCompacts(titles)

	seenKeys := make(map[string]int)
	var out []animeengine.CatalogItem

	for _, it := range items {
		isMov := strings.EqualFold(it.Type, "movie") || animeengine.LooksLikeMovieTitle(it.Title)
		var key string
		if isMov {
			it.Type = "movie"
			mk := animeengine.MovieMatchKey(it.Title)
			if mk != "" {
				key = "movie:" + mk
			} else {
				key = "movie-id:" + it.ID
			}
		} else {
			key = effectiveSeriesClusterKey(it.Title, knownBaseCompacts)
			if key == "" {
				key = "series-id:" + it.ID
			}
		}

		if existingIdx, seen := seenKeys[key]; seen {
			prev := out[existingIdx]
			if isMov {
				if isBetterSearchMovie(it, prev) {
					out[existingIdx] = it
				}
			} else {
				if isBetterSearchSeriesRep(it, prev) {
					canonical := animeengine.CanonicalSeriesTitle(it.Title)
					if canonical != "" && !animeengine.IsSpecialTitle(it.Title) {
						it.Title = canonical
					}
					out[existingIdx] = it
				}
			}
			continue
		}

		if !isMov && !animeengine.IsSpecialTitle(it.Title) {
			if canonical := animeengine.CanonicalSeriesTitle(it.Title); canonical != "" {
				it.Title = canonical
			}
		}
		seenKeys[key] = len(out)
		out = append(out, it)
	}
	return out
}

func isBetterSearchMovie(a, b animeengine.CatalogItem) bool {
	aColon := strings.Contains(a.ID, ":")
	bColon := strings.Contains(b.ID, ":")
	if aColon != bColon {
		return !aColon
	}
	aPref := providerPreferenceRank(a.Provider)
	bPref := providerPreferenceRank(b.Provider)
	if aPref != bPref {
		return aPref > bPref
	}
	return a.TotalEps > b.TotalEps
}

func isBetterSearchSeriesRep(a, b animeengine.CatalogItem) bool {
	aInfo := animeengine.InferSeasonInfo(a.Title, "", 1)
	bInfo := animeengine.InferSeasonInfo(b.Title, "", 1)
	_, _, aArc := ExtractArcMatch(a.Title)
	_, _, bArc := ExtractArcMatch(b.Title)
	aPlainS1 := aInfo.Season == 1 && !aArc
	bPlainS1 := bInfo.Season == 1 && !bArc
	if aPlainS1 != bPlainS1 {
		return aPlainS1
	}
	if aInfo.Season != bInfo.Season {
		return aInfo.Season < bInfo.Season
	}
	aColon := strings.Contains(a.ID, ":")
	bColon := strings.Contains(b.ID, ":")
	if aColon != bColon {
		return !aColon
	}
	return a.TotalEps > b.TotalEps
}

// AuditAndRepairCatalogItems fixes misclassified movies, prunes duplicate colon-slug movie rows,
// and deactivates unplayable or zero-episode catalog items.
func (s *Server) AuditAndRepairCatalogItems(ctx context.Context) (fixedMovies int, deactivatedBroken int) {
	if s.Pool == nil {
		return 0, 0
	}
	tag, err := s.Pool.Exec(ctx, `
		UPDATE media_items
		SET format = 'movie', category = 'movies', episodes_count = 1, latest_episode = 1, updated_at = NOW()
		WHERE is_active = TRUE
		  AND format <> 'movie'
		  AND (LOWER(title) LIKE '%movie%' OR LOWER(title) ~ '(^|[^a-z])film([^a-z]|$)')
	`)
	if err == nil {
		fixedMovies = int(tag.RowsAffected())
	}

	if dTag, dErr := s.Pool.Exec(ctx, `
		UPDATE media_items m
		SET is_active = FALSE, updated_at = NOW()
		WHERE m.is_active = TRUE
		  AND COALESCE(m.detail_url, '') = ''
		  AND NOT EXISTS (SELECT 1 FROM media_sources ms WHERE ms.media_item_id = m.id AND ms.is_active = TRUE)
	`); dErr == nil {
		deactivatedBroken += int(dTag.RowsAffected())
	}

	// Deactivate duplicate colon-slug movie rows when a canonical movie exists with the same MovieMatchKey.
	type movRow struct {
		id    string
		title string
		prov  string
		eps   int
	}
	var colonMovies []movRow
	allMoviesByKey := make(map[string][]movRow)
	if mRows, mErr := s.Pool.Query(ctx, `
		SELECT id, title, provider, episodes_count
		FROM media_items
		WHERE is_active = TRUE AND admin_disabled = FALSE AND format = 'movie'
	`); mErr == nil {
		for mRows.Next() {
			var mr movRow
			if mRows.Scan(&mr.id, &mr.title, &mr.prov, &mr.eps) == nil {
				if mk := animeengine.MovieMatchKey(mr.title); mk != "" {
					allMoviesByKey[mk] = append(allMoviesByKey[mk], mr)
					if strings.Contains(mr.id, ":") {
						colonMovies = append(colonMovies, mr)
					}
				}
			}
		}
		mRows.Close()
	}
	for _, cm := range colonMovies {
		mk := animeengine.MovieMatchKey(cm.title)
		peers := allMoviesByKey[mk]
		hasCleanPeer := false
		for _, p := range peers {
			if p.id != cm.id && !strings.Contains(p.id, ":") {
				hasCleanPeer = true
				break
			}
		}
		if hasCleanPeer {
			if uTag, uErr := s.Pool.Exec(ctx, `UPDATE media_items SET is_active = FALSE, updated_at = NOW() WHERE id = $1`, cm.id); uErr == nil {
				deactivatedBroken += int(uTag.RowsAffected())
			}
		}
	}

	// Verify active anime rows that appear to have 0 episodes.
	if s.AnimeEngine != nil {
		var zeroIDs []struct {
			id, prov, url string
		}
		if zRows, zErr := s.Pool.Query(ctx, `
			SELECT id, provider, detail_url
			FROM media_items
			WHERE is_active = TRUE AND admin_disabled = FALSE
			  AND provider IN ('ah', 'ha', 'ld', 'ax')
			  AND episodes_count <= 0
			  AND detail_url <> ''
			LIMIT 15
		`); zErr == nil {
			for zRows.Next() {
				var item struct{ id, prov, url string }
				if zRows.Scan(&item.id, &item.prov, &item.url) == nil {
					zeroIDs = append(zeroIDs, item)
				}
			}
			zRows.Close()
		}
		for _, zi := range zeroIDs {
			vCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			details, dErr := s.AnimeEngine.LoadShowDetails(vCtx, zi.prov, zi.url)
			cancel()
			if dErr != nil || details == nil || len(details.Episodes) == 0 {
				if uTag, uErr := s.Pool.Exec(ctx, `UPDATE media_items SET is_active = FALSE, updated_at = NOW() WHERE id = $1`, zi.id); uErr == nil {
					deactivatedBroken += int(uTag.RowsAffected())
				}
			} else {
				_, _ = s.Pool.Exec(ctx, `UPDATE media_items SET episodes_count = $2, latest_episode = GREATEST(latest_episode, $2), updated_at = NOW() WHERE id = $1`, zi.id, len(details.Episodes))
			}
		}
	}

	// Restore live channels previously hidden solely by transient client buffering/timeout reports.
	if _, rErr := s.Pool.Exec(ctx, `
		UPDATE live_channels
		SET is_alive = TRUE, health_status = 'online', fail_count = 0, last_error = ''
		WHERE admin_disabled = FALSE
		  AND is_alive = FALSE
		  AND (last_error LIKE 'buffering_stalled%' OR last_error LIKE 'playback_timeout_12s%')
	`); rErr == nil {
		s.Cache.DeletePrefix(ctx, "channels:")
	}

	if (fixedMovies > 0 || deactivatedBroken > 0) && s.Cache != nil {
		s.Cache.DeletePrefix(ctx, "catalog:")
		log.Printf("[catalog-audit] fixed_movies=%d deactivated_broken=%d", fixedMovies, deactivatedBroken)
	}
	return fixedMovies, deactivatedBroken
}

func (s *Server) loadActiveCatalogItemsForFranchise(ctx context.Context) []MediaItemDTO {
	if s.Pool == nil {
		return nil
	}
	rows, err := s.Pool.Query(ctx, `
		SELECT m.id, m.title, m.type, m.category, m.format, m.origin, m.provider, m.detail_url,
		       m.badge, m.genres, m.rating, m.year, m.seasons_count, m.episodes_count, m.duration,
		       m.studio, m.quality, m.description, m.poster_url, m.backdrop_url, m.ambient_color,
		       m.trending_score, m.priority_tags, COALESCE(m.latest_episode, 0)
		FROM media_items m
		WHERE m.is_active = TRUE
		  AND m.admin_disabled = FALSE
		  AND (m.detail_url <> '' OR EXISTS (SELECT 1 FROM media_sources ms WHERE ms.media_item_id = m.id AND ms.is_active = TRUE))
		ORDER BY m.trending_score DESC, m.latest_release_at DESC NULLS LAST, m.title ASC
	`)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var items []MediaItemDTO
	for rows.Next() {
		var it MediaItemDTO
		if rows.Scan(
			&it.ID, &it.Title, &it.Type, &it.Category, &it.Format, &it.Origin, &it.Provider, &it.DetailURL,
			&it.Badge, &it.Genres, &it.Rating, &it.Year, &it.SeasonsCount, &it.EpisodesCount, &it.Duration,
			&it.Studio, &it.Quality, &it.Desc, &it.Poster, &it.Backdrop, &it.Ambient,
			&it.TrendingScore, &it.PriorityTags, &it.LatestEpisode,
		) == nil {
			it.Sources = []MediaSourceDTO{}
			items = append(items, it)
		}
	}
	return items
}
