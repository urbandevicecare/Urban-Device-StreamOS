package metadata

import (
	"context"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"streamflix-api/internal/animeengine"
	"streamflix-api/internal/cache"
	"streamflix-api/internal/config"
)

type SyncReport struct {
	Providers     map[string]int `json:"providers"`
	AnimeSynced   int            `json:"animeSynced"`
	MatchedCount  int            `json:"matchedCount"`
	UpdatedTitles []string       `json:"updatedTitles"`
}

const trendingDecayCooldownKey = "metadata:trending:decay:v1"
const trendingDecayInterval = 6 * time.Hour

// ComputeTrendingBoostScore maps a provider rank score into persisted trending_score.
func ComputeTrendingBoostScore(rawScore float64) float64 {
	if rawScore <= 0 {
		return 0
	}
	return rawScore + 10
}

// ComputeConsensusTrendingScore rewards titles corroborated across multiple independent metadata providers
// and blends recent platform engagement without letting single-user plays overpower global consensus.
func ComputeConsensusTrendingScore(maxProviderScore float64, distinctProviders, recentPlayCount int) float64 {
	if maxProviderScore <= 0 && recentPlayCount <= 0 {
		return 0
	}
	score := ComputeTrendingBoostScore(maxProviderScore)
	if distinctProviders > 1 {
		extra := distinctProviders - 1
		if extra > 3 {
			extra = 3
		}
		score += float64(extra * 8)
	}
	if recentPlayCount > 0 {
		engBonus := float64(recentPlayCount) * 1.5
		if engBonus > 18 {
			engBonus = 18
		}
		score += engBonus
	}
	return score
}

func consensusProviderFamily(provider string) string {
	p := strings.ToLower(strings.TrimSpace(provider))
	if idx := strings.IndexByte(p, ':'); idx > 0 {
		p = p[:idx]
	}
	return p
}

// MergeTrendingCandidate combines metadata, artwork, IDs, and regional flags from matching provider hits.
func MergeTrendingCandidate(existing, incoming TrendingCandidate) TrendingCandidate {
	merged := existing
	if incoming.Score > merged.Score {
		merged.Score = incoming.Score
		if merged.Provider == "" {
			merged.Provider = incoming.Provider
		}
	}
	if merged.AltTitle == "" && incoming.AltTitle != "" {
		merged.AltTitle = incoming.AltTitle
	}
	if merged.PosterURL == "" && incoming.PosterURL != "" {
		merged.PosterURL = incoming.PosterURL
	}
	if merged.BackdropURL == "" && incoming.BackdropURL != "" {
		merged.BackdropURL = incoming.BackdropURL
	}
	if merged.Overview == "" && incoming.Overview != "" {
		merged.Overview = incoming.Overview
	}
	if incoming.IsRegionalAfrican && incoming.OriginCountry != "" && (!existing.IsRegionalAfrican || merged.OriginCountry == "" || merged.OriginCountry == "Africa") {
		merged.OriginCountry = incoming.OriginCountry
	} else if incoming.OriginCountry != "" && (merged.OriginCountry == "" || merged.OriginCountry == "Africa") {
		merged.OriginCountry = incoming.OriginCountry
	}
	if incoming.IsRegionalAfrican {
		merged.IsRegionalAfrican = true
	}
	if merged.AniListID == 0 && incoming.AniListID > 0 {
		merged.AniListID = incoming.AniListID
	}
	if merged.MALID == 0 && incoming.MALID > 0 {
		merged.MALID = incoming.MALID
	}
	if merged.TVMazeID == 0 && incoming.TVMazeID > 0 {
		merged.TVMazeID = incoming.TVMazeID
	}
	if merged.TMDBID == 0 && incoming.TMDBID > 0 {
		merged.TMDBID = incoming.TMDBID
	}
	if merged.TraktID == 0 && incoming.TraktID > 0 {
		merged.TraktID = incoming.TraktID
	}
	if merged.IMDBID == "" && incoming.IMDBID != "" {
		merged.IMDBID = incoming.IMDBID
	}
	if merged.TVDBID == 0 && incoming.TVDBID > 0 {
		merged.TVDBID = incoming.TVDBID
	}
	return merged
}

// RankConsensusCandidates deduplicates provider hits by category+title, adds multi-provider consensus
// points (+8 per corroborating provider, capped at +24), and returns candidates sorted descending by score.
func RankConsensusCandidates(candidates []TrendingCandidate) []TrendingCandidate {
	type bucket struct {
		cand      TrendingCandidate
		providers map[string]bool
	}
	byKey := make(map[string]*bucket, len(candidates))
	order := make([]string, 0, len(candidates))
	for _, c := range candidates {
		norm := NormalizeTitle(c.Title)
		if norm == "" {
			continue
		}
		k := c.Category + ":" + norm
		fam := consensusProviderFamily(c.Provider)
		b, ok := byKey[k]
		if !ok {
			provs := make(map[string]bool, 2)
			if fam != "" {
				provs[fam] = true
			}
			byKey[k] = &bucket{cand: c, providers: provs}
			order = append(order, k)
			continue
		}
		if fam != "" {
			b.providers[fam] = true
		}
		b.cand = MergeTrendingCandidate(b.cand, c)
	}
	out := make([]TrendingCandidate, 0, len(order))
	for _, k := range order {
		b := byKey[k]
		if n := len(b.providers); n > 1 {
			extra := n - 1
			if extra > 3 {
				extra = 3
			}
			b.cand.Score += float64(extra * 8)
		}
		out = append(out, b.cand)
	}
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].Score > out[j].Score
	})
	return out
}

func loadRecentEngagementCounts(ctx context.Context, pool *pgxpool.Pool) map[string]int {
	counts := make(map[string]int)
	if pool == nil {
		return counts
	}
	rows, err := pool.Query(ctx, `
		SELECT media_item_id, SUM(sig)::int FROM (
			SELECT media_item_id, LEAST(watch_count, 5) AS sig
			FROM watch_history
			WHERE last_watched_at >= NOW() - INTERVAL '14 days'
			UNION ALL
			SELECT media_item_id, 2 AS sig
			FROM user_ratings
			WHERE rating >= 8 AND updated_at >= NOW() - INTERVAL '30 days'
		) eng
		GROUP BY media_item_id
	`)
	if err != nil {
		return counts
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var cnt int
		if rows.Scan(&id, &cnt) == nil && id != "" && cnt > 0 {
			counts[id] = cnt
		}
	}
	return counts
}

// ShouldDecayTrendingScores enforces a cooldown via store so old trending peaks decay softly every 6h
// instead of locking stale titles in place for weeks, while skipping decay if all providers returned 0 matches.
func ShouldDecayTrendingScores(ctx context.Context, store cache.Store, matchedCount int) bool {
	if matchedCount <= 0 {
		return false
	}
	if store == nil {
		return true
	}
	if v, ok := store.Get(ctx, trendingDecayCooldownKey); ok && v != "" {
		return false
	}
	store.Set(ctx, trendingDecayCooldownKey, "1", trendingDecayInterval)
	return true
}

// SyncTrendingCatalog refreshes AnimeCatalogEngine into DB, pulls trending items from AniList/Jikan/TVMaze/TMDB/Trakt,
// cross-references against playable items in Postgres (active media_sources OR AnimeCatalogEngine detail_url),
// and boosts matching items' trending_score + posters.
func SyncTrendingCatalog(
	ctx context.Context,
	pool *pgxpool.Pool,
	store cache.Store,
	animeEng *animeengine.Engine,
	cfg config.Config,
) (*SyncReport, error) {
	report := &SyncReport{
		Providers: make(map[string]int),
	}

	if animeEng != nil {
		if n, err := animeEng.SyncToDB(ctx, pool, false); err == nil {
			report.AnimeSynced = n
			report.Providers["anime_engine"] = n
		}
	}

	var mu sync.Mutex
	var candidates []TrendingCandidate
	var wg sync.WaitGroup

	runProvider := func(name string, fn func() ([]TrendingCandidate, error)) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			list, err := fn()
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				report.Providers[name] = 0
				return
			}
			report.Providers[name] = len(list)
			candidates = append(candidates, list...)
		}()
	}

	runProvider("anilist", func() ([]TrendingCandidate, error) { return FetchAniListTrending(ctx) })
	runProvider("jikan", func() ([]TrendingCandidate, error) { return FetchJikanTopAnime(ctx) })
	runProvider("tvmaze", func() ([]TrendingCandidate, error) { return FetchTVMazePopular(ctx) })
	if cfg.TMDBAPIKey != "" {
		runProvider("tmdb", func() ([]TrendingCandidate, error) { return FetchTMDBTrending(ctx, cfg.TMDBAPIKey) })
		runProvider("tmdb_africa", func() ([]TrendingCandidate, error) { return FetchTMDBAfricanTrending(ctx, cfg.TMDBAPIKey) })
	}
	if cfg.TraktClientID != "" {
		runProvider("trakt", func() ([]TrendingCandidate, error) { return FetchTraktTrending(ctx, cfg.TraktClientID) })
		runProvider("trakt_africa", func() ([]TrendingCandidate, error) {
			return FetchTraktRegionalTrending(ctx, cfg.TraktClientID, "ke,za,ng,gh")
		})
	}
	wg.Wait()

	// Cross-reference only against media_items that are actually playable in our DB
	rows, err := pool.Query(ctx, `
		SELECT m.id, m.title, m.normalized_title, m.format
		FROM media_items m
		WHERE m.is_active = TRUE AND m.admin_disabled = FALSE
		  AND (m.detail_url <> '' OR EXISTS (SELECT 1 FROM media_sources s WHERE s.media_item_id = m.id AND s.is_active = TRUE))
	`)
	if err != nil {
		return report, err
	}
	type dbItem struct {
		id     string
		title  string
		norm   string
		format string
	}
	var playable []dbItem
	for rows.Next() {
		var it dbItem
		if err := rows.Scan(&it.id, &it.title, &it.norm, &it.format); err == nil {
			playable = append(playable, it)
		}
	}
	rows.Close()

	type candidateMatch struct {
		cand      TrendingCandidate
		providers map[string]bool
	}
	bestMatch := make(map[string]*candidateMatch)
	for _, c := range candidates {
		cNorm := NormalizeTitle(c.Title)
		cAltNorm := NormalizeTitle(c.AltTitle)
		cFmt := "series"
		if c.Category == "movies" {
			cFmt = "movie"
		}
		fam := consensusProviderFamily(c.Provider)
		for _, p := range playable {
			if p.norm == "" {
				continue
			}
			// Enforce format compatibility: TV series trending never boosts spin-off movies
			if cFmt == "series" && p.format == "movie" {
				continue
			}
			if cFmt == "movie" && p.format != "movie" {
				continue
			}
			if p.norm == cNorm || (cAltNorm != "" && p.norm == cAltNorm) ||
				(len(p.norm) >= 6 && len(cNorm) >= 6 && p.format == cFmt && (containsWord(cNorm, p.norm) || containsWord(p.norm, cNorm))) {
				prev, ok := bestMatch[p.id]
				if !ok {
					provs := make(map[string]bool, 2)
					if fam != "" {
						provs[fam] = true
					}
					bestMatch[p.id] = &candidateMatch{cand: c, providers: provs}
				} else {
					if fam != "" {
						prev.providers[fam] = true
					}
					prev.cand = MergeTrendingCandidate(prev.cand, c)
				}
			}
		}
	}

	engagementCounts := loadRecentEngagementCounts(ctx, pool)
	seenTitles := make(map[string]bool)
	if ShouldDecayTrendingScores(ctx, store, len(bestMatch)) {
		_, _ = pool.Exec(ctx, `
			UPDATE media_items
			SET trending_score = CASE
				WHEN trending_score > 1 THEN ROUND((trending_score * 0.85)::numeric, 2)
				ELSE 0
			END
			WHERE is_active = TRUE AND admin_disabled = FALSE AND trending_score > 0
		`)
	}
	for id, match := range bestMatch {
		c := match.cand
		finalScore := ComputeConsensusTrendingScore(c.Score, len(match.providers), engagementCounts[id])
		_, err := pool.Exec(ctx, `
			UPDATE media_items SET
				trending_score = $2,
				poster_url = CASE WHEN poster_url = '' AND $3 <> '' THEN $3 ELSE poster_url END,
				backdrop_url = CASE WHEN backdrop_url = '' AND $4 <> '' THEN $4 ELSE backdrop_url END,
				anilist_id = CASE WHEN $5 > 0 THEN $5 ELSE anilist_id END,
				mal_id = CASE WHEN $6 > 0 THEN $6 ELSE mal_id END,
				tvmaze_id = CASE WHEN $7 > 0 THEN $7 ELSE tvmaze_id END,
				tmdb_id = CASE WHEN $8 > 0 THEN $8 ELSE tmdb_id END,
				trakt_id = CASE WHEN $9 > 0 THEN $9 ELSE trakt_id END,
				imdb_id = CASE WHEN $10 <> '' THEN $10 ELSE imdb_id END,
				tvdb_id = CASE WHEN $11 > 0 THEN $11 ELSE tvdb_id END,
				is_african = CASE WHEN $12 THEN TRUE ELSE is_african END,
				origin_country = CASE WHEN $13 <> '' AND ($12 OR origin_country = '' OR origin_country = 'Africa') THEN $13 ELSE origin_country END,
				updated_at = NOW()
			WHERE id = $1
		`, id, finalScore, c.PosterURL, c.BackdropURL, c.AniListID, c.MALID, c.TVMazeID, c.TMDBID, c.TraktID, c.IMDBID, c.TVDBID, c.IsRegionalAfrican, c.OriginCountry)
		if err == nil {
			report.MatchedCount++
			if !seenTitles[c.Title] {
				seenTitles[c.Title] = true
				report.UpdatedTitles = append(report.UpdatedTitles, c.Title)
			}
		}
	}

	if cfg.TraktClientID != "" {
		_, _ = EnrichCatalogFromTraktBridge(ctx, pool, cfg, 15)
	}

	store.DeletePrefix(ctx, "catalog:")
	return report, nil
}

// EnrichCatalogFromTraktBridge resolves missing Trakt/TMDB/TVDB/IMDB cross-IDs for scraped catalog items
// and optionally backfills empty artwork/descriptions from TMDB when TMDB_API_KEY is configured.
func EnrichCatalogFromTraktBridge(ctx context.Context, pool *pgxpool.Pool, cfg config.Config, maxItems int) (int, error) {
	if strings.TrimSpace(cfg.TraktClientID) == "" || pool == nil {
		return 0, nil
	}
	if maxItems <= 0 {
		maxItems = 15
	}
	rows, err := pool.Query(ctx, `
		SELECT id, title, format, year, poster_url, backdrop_url, description
		FROM media_items
		WHERE is_active = TRUE AND admin_disabled = FALSE
		  AND (trakt_id = 0 OR tmdb_id = 0)
		ORDER BY CASE WHEN provider IN ('ah', 'ld', 'ha') THEN 0 ELSE 1 END,
		         trending_score DESC, latest_release_at DESC NULLS LAST
		LIMIT $1
	`, maxItems)
	if err != nil {
		return 0, err
	}
	type bridgeItem struct {
		id       string
		title    string
		format   string
		year     int
		poster   string
		backdrop string
		desc     string
	}
	var queue []bridgeItem
	for rows.Next() {
		var it bridgeItem
		if rows.Scan(&it.id, &it.title, &it.format, &it.year, &it.poster, &it.backdrop, &it.desc) == nil {
			queue = append(queue, it)
		}
	}
	rows.Close()

	updated := 0
	for _, it := range queue {
		if ctx.Err() != nil {
			break
		}
		ids, err := ResolveTraktMediaByTitle(ctx, cfg.TraktClientID, it.format, it.title, it.year)
		if err != nil || ids == nil || ids.Trakt <= 0 {
			continue
		}
		var newPoster, newBackdrop, newDesc string
		if cfg.TMDBAPIKey != "" && ids.TMDB > 0 && (it.poster == "" || it.backdrop == "" || strings.TrimSpace(it.desc) == "") {
			if p, b, o, err := FetchTMDBArtworkByID(ctx, cfg.TMDBAPIKey, it.format, ids.TMDB); err == nil {
				newPoster, newBackdrop, newDesc = p, b, o
			}
		}
		if _, err := pool.Exec(ctx, `
			UPDATE media_items SET
				trakt_id = CASE WHEN $2 > 0 THEN $2 ELSE trakt_id END,
				tmdb_id = CASE WHEN $3 > 0 THEN $3 ELSE tmdb_id END,
				tvdb_id = CASE WHEN $4 > 0 THEN $4 ELSE tvdb_id END,
				imdb_id = CASE WHEN $5 <> '' THEN $5 ELSE imdb_id END,
				poster_url = CASE WHEN poster_url = '' AND $6 <> '' THEN $6 ELSE poster_url END,
				backdrop_url = CASE WHEN backdrop_url = '' AND $7 <> '' THEN $7 ELSE backdrop_url END,
				description = CASE WHEN description = '' AND $8 <> '' THEN $8 ELSE description END,
				updated_at = NOW()
			WHERE id = $1
		`, it.id, ids.Trakt, ids.TMDB, ids.TVDB, ids.IMDB, newPoster, newBackdrop, newDesc); err == nil {
			updated++
		}
	}
	return updated, nil
}

func containsWord(haystack, needle string) bool {
	if haystack == needle {
		return true
	}
	return len(needle) >= 6 && (len(haystack) >= len(needle)) &&
		(haystack == needle ||
			(len(haystack) > len(needle) &&
				(haystack[:len(needle)+1] == needle+" " ||
					haystack[len(haystack)-len(needle)-1:] == " "+needle)))
}
