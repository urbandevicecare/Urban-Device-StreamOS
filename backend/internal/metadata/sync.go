package metadata

import (
	"context"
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

	bestMatch := make(map[string]TrendingCandidate)
	for _, c := range candidates {
		cNorm := NormalizeTitle(c.Title)
		cAltNorm := NormalizeTitle(c.AltTitle)
		cFmt := "series"
		if c.Category == "movies" {
			cFmt = "movie"
		}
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
				if !ok || c.Score > prev.Score {
					bestMatch[p.id] = c
				}
			}
		}
	}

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
	for id, c := range bestMatch {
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
				updated_at = NOW()
			WHERE id = $1
		`, id, ComputeTrendingBoostScore(c.Score), c.PosterURL, c.BackdropURL, c.AniListID, c.MALID, c.TVMazeID, c.TMDBID, c.TraktID, c.IMDBID, c.TVDBID)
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
