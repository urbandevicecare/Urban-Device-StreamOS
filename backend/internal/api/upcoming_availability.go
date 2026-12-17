package api

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"streamflix-api/internal/auth"
	"streamflix-api/internal/metadata"
)

// UpcomingAvailabilityMaxAgeDays defines the 1-month grace window after a title's release date
// before an unavailable upcoming entry is removed from the main catalog.
const UpcomingAvailabilityMaxAgeDays = 30

type UpcomingAvailabilityReport struct {
	SyncedUpcoming    int `json:"syncedUpcoming"`
	Checked           int `json:"checked"`
	StillUnreleased   int `json:"stillUnreleased"`
	AwaitingVOD       int `json:"awaitingVod"`
	PromotedAvailable int `json:"promotedAvailable"`
	RemovedExpired    int `json:"removedExpired"`
	Errors            int `json:"errors"`
}

// ParseISODateUTC parses a leading YYYY-MM-DD date string at UTC midnight.
func ParseISODateUTC(raw string) (time.Time, bool) {
	s := strings.TrimSpace(raw)
	if len(s) < 10 {
		return time.Time{}, false
	}
	parsed, err := time.Parse("2006-01-02", s[:10])
	if err != nil {
		return time.Time{}, false
	}
	return time.Date(parsed.Year(), parsed.Month(), parsed.Day(), 0, 0, 0, 0, time.UTC), true
}

// IsDateUnreleased reports whether a YYYY-MM-DD release or air date is strictly after UTC today.
func IsDateUnreleased(dateStr string, now time.Time) bool {
	parsed, ok := ParseISODateUTC(dateStr)
	if !ok {
		return false
	}
	nowUTC := now.UTC()
	todayUTC := time.Date(nowUTC.Year(), nowUTC.Month(), nowUTC.Day(), 0, 0, 0, 0, time.UTC)
	return parsed.After(todayUTC)
}

// IsPastAvailabilityWindow reports whether more than maxDays (e.g. 30 days / 1 month)
// have elapsed since releaseDate (or fallbackCreatedAt when releaseDate is missing).
func IsPastAvailabilityWindow(releaseDate string, fallbackCreatedAt time.Time, now time.Time, maxDays int) bool {
	if maxDays <= 0 {
		maxDays = UpcomingAvailabilityMaxAgeDays
	}
	anchor, ok := ParseISODateUTC(releaseDate)
	if !ok {
		if fallbackCreatedAt.IsZero() {
			return false
		}
		f := fallbackCreatedAt.UTC()
		anchor = time.Date(f.Year(), f.Month(), f.Day(), 0, 0, 0, 0, time.UTC)
	}
	nowUTC := now.UTC()
	todayUTC := time.Date(nowUTC.Year(), nowUTC.Month(), nowUTC.Day(), 0, 0, 0, 0, time.UTC)
	return todayUTC.Sub(anchor) > time.Duration(maxDays)*24*time.Hour
}

// LooksLikeUnavailableEmbedBody detects explicit not-found or coming-soon error pages on embed providers.
func LooksLikeUnavailableEmbedBody(body string) bool {
	low := strings.ToLower(body)
	for _, phrase := range []string{
		"media not found",
		"not found",
		"coming soon",
		"not yet released",
		"no sources found",
		"video unavailable",
		"does not exist",
		"error 404",
		"404 not found",
	} {
		if strings.Contains(low, phrase) {
			return true
		}
	}
	return false
}

func checkEmbedURLAvailable(ctx context.Context, client *http.Client, rawURL string) bool {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return false
	}
	if client == nil {
		client = &http.Client{Timeout: 5 * time.Second}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, trimmed, nil)
	if err != nil {
		return false
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; StreamOS/1.0)")
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false
	}
	snippet, rErr := io.ReadAll(io.LimitReader(resp.Body, 32*1024))
	if rErr != nil {
		return false
	}
	return !LooksLikeUnavailableEmbedBody(string(snippet))
}

// CheckCineHDSourceAvailability probes primary CineHD embed mirrors for a live HTTP 200 playable page.
func CheckCineHDSourceAvailability(ctx context.Context, client *http.Client, format string, tmdbID, season, episode int) bool {
	if tmdbID <= 0 {
		return false
	}
	for _, providerID := range []string{"vidcore", "cinesrc"} {
		embedURL := buildCineHDEmbedURL(providerID, format, tmdbID, season, episode)
		if checkEmbedURLAvailable(ctx, client, embedURL) {
			return true
		}
	}
	return false
}

// SyncUpcomingCatalogItems ingests unreleased upcoming TMDB movies and series into media_items with
// availability_status='coming_soon' while never overwriting existing available or expired items.
func (s *Server) SyncUpcomingCatalogItems(ctx context.Context) int {
	if s.Pool == nil {
		return 0
	}
	cfg := s.EffectiveConfig()
	if strings.TrimSpace(cfg.TMDBAPIKey) == "" {
		return 0
	}

	now := time.Now().UTC()
	todayUTC := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	maxHorizon := todayUTC.Add(180 * 24 * time.Hour)

	var candidates []metadata.TMDBMediaDetails
	if movRes, err := metadata.DiscoverTMDBCatalog(ctx, cfg.TMDBAPIKey, "movie", "airing_today", 1, 24); err == nil {
		candidates = append(candidates, movRes.Items...)
	}
	if tvRes, err := metadata.DiscoverTMDBCatalog(ctx, cfg.TMDBAPIKey, "series", "now_playing", 1, 20); err == nil {
		candidates = append(candidates, tvRes.Items...)
	}

	synced := 0
	seenIDs := make(map[string]bool, len(candidates))
	for _, det := range candidates {
		if det.TMDBID <= 0 || det.PosterURL == "" || !IsDateUnreleased(det.ReleaseDate, now) {
			continue
		}
		relUTC, ok := ParseISODateUTC(det.ReleaseDate)
		if !ok || relUTC.After(maxHorizon) {
			continue
		}
		id := fmt.Sprintf("tmdb_%s_%d", det.Format, det.TMDBID)
		if seenIDs[id] {
			continue
		}
		seenIDs[id] = true

		cat := "series"
		typeLabel := "Series"
		dur := "45m"
		if det.Format == "movie" {
			cat = "movies"
			typeLabel = "Movie"
			dur = "Feature Film"
		}
		year := det.Year
		if year <= 0 {
			year = relUTC.Year()
		}
		normTitle := metadata.NormalizeTitle(det.Title)
		if normTitle == "" {
			continue
		}
		res, err := s.Pool.Exec(ctx, `
			INSERT INTO media_items (
				id, title, normalized_title, type, category, format, origin, provider, detail_url,
				badge, genres, rating, year, seasons_count, episodes_count, duration, studio, quality,
				description, poster_url, backdrop_url, ambient_color, tmdb_id, origin_country,
				release_date, availability_status, is_active, trending_score, updated_at
			) VALUES (
				$1, $2, $3, $4, $5, $6, 'real', 'cinehd', $7,
				'COMING SOON', $8, $9, $10, 1, 1, $11, $12, 'HD',
				$13, $14, $15, 'rgba(245, 158, 11, 0.28)', $16, $17,
				$18, 'coming_soon', TRUE, 72, NOW()
			)
			ON CONFLICT (id) DO UPDATE SET
				title = EXCLUDED.title,
				normalized_title = EXCLUDED.normalized_title,
				description = CASE WHEN EXCLUDED.description <> '' THEN EXCLUDED.description ELSE media_items.description END,
				poster_url = CASE WHEN EXCLUDED.poster_url <> '' THEN EXCLUDED.poster_url ELSE media_items.poster_url END,
				backdrop_url = CASE WHEN EXCLUDED.backdrop_url <> '' THEN EXCLUDED.backdrop_url ELSE media_items.backdrop_url END,
				release_date = EXCLUDED.release_date,
				updated_at = NOW()
		`, id, det.Title, normTitle, typeLabel, cat, det.Format, strconv.Itoa(det.TMDBID),
			det.Genres, det.Rating, year, dur, det.Studio,
			det.Overview, det.PosterURL, det.BackdropURL, det.TMDBID, det.OriginCountry,
			det.ReleaseDate)
		if err == nil && res.RowsAffected() > 0 {
			synced++
		}
	}
	return synced
}

func (s *Server) promoteMediaItemAvailable(ctx context.Context, id, format string, tmdbID int, title, desc string) error {
	if s.Pool == nil {
		return nil
	}
	if tmdbID > 0 {
		for _, src := range BuildCineHDSources(id, format, tmdbID, 1, 1, title, desc) {
			_, _ = s.Pool.Exec(ctx, `
				INSERT INTO media_sources (
					media_item_id, season, episode, episode_title, source_type, url, label, quality, is_active
				) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE)
				ON CONFLICT (media_item_id, season, episode, url) DO UPDATE SET
					is_active = TRUE
			`, id, src.Season, src.Episode, src.EpisodeTitle, src.SourceType, src.URL, src.Label, src.Quality)
		}
	}
	_, err := s.Pool.Exec(ctx, `
		UPDATE media_items
		SET is_active = TRUE,
		    availability_status = 'available',
		    availability_expired_at = NULL,
		    availability_checked_at = NOW(),
		    badge = CASE WHEN UPPER(BTRIM(badge)) = 'COMING SOON' THEN 'NEW RELEASE' ELSE badge END,
		    last_error = '',
		    health_status = 'online',
		    updated_at = NOW()
		WHERE id = $1
		  AND admin_disabled = FALSE
	`, id)
	return err
}

// RunDailyUpcomingAvailabilityCheck refreshes upcoming unreleased items, promotes items whose sources
// have gone live, and removes items still unavailable more than 1 month (30 days) after release.
func (s *Server) RunDailyUpcomingAvailabilityCheck(ctx context.Context) UpcomingAvailabilityReport {
	var report UpcomingAvailabilityReport
	if s.Pool == nil {
		return report
	}

	report.SyncedUpcoming = s.SyncUpcomingCatalogItems(ctx)

	type comingRow struct {
		id          string
		title       string
		format      string
		origin      string
		tmdbID      int
		releaseDate string
		desc        string
		createdAt   time.Time
	}

	rows, err := s.Pool.Query(ctx, `
		SELECT id, title, format, origin, COALESCE(tmdb_id, 0), COALESCE(release_date, ''), COALESCE(description, ''), created_at
		FROM media_items
		WHERE availability_status = 'coming_soon'
		  AND is_active = TRUE
		  AND admin_disabled = FALSE
		ORDER BY release_date ASC, created_at ASC
		LIMIT 200
	`)
	if err != nil {
		report.Errors++
		return report
	}
	var pending []comingRow
	for rows.Next() {
		var r comingRow
		if rows.Scan(&r.id, &r.title, &r.format, &r.origin, &r.tmdbID, &r.releaseDate, &r.desc, &r.createdAt) == nil {
			pending = append(pending, r)
		}
	}
	rows.Close()

	cfg := s.EffectiveConfig()
	now := time.Now().UTC()
	probeClient := &http.Client{Timeout: 5 * time.Second}

	for _, row := range pending {
		report.Checked++
		if IsDateUnreleased(row.releaseDate, now) {
			_, _ = s.Pool.Exec(ctx, `UPDATE media_items SET availability_checked_at = NOW() WHERE id = $1`, row.id)
			report.StillUnreleased++
			continue
		}

		var activeSrcCount int
		_ = s.Pool.QueryRow(ctx, `SELECT COUNT(*) FROM media_sources WHERE media_item_id = $1 AND is_active = TRUE`, row.id).Scan(&activeSrcCount)
		if activeSrcCount > 0 {
			if s.promoteMediaItemAvailable(ctx, row.id, row.format, 0, row.title, row.desc) == nil {
				report.PromotedAvailable++
			} else {
				report.Errors++
			}
			continue
		}

		if row.origin == "anime" && s.AnimeEngine != nil {
			wantNorm := metadata.NormalizeTitle(row.title)
			sCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
			searchRes := s.AnimeEngine.SearchCatalog(sCtx, row.title)
			cancel()
			matchedAnime := false
			for _, cand := range searchRes.Items {
				if metadata.NormalizeTitle(cand.Title) != wantNorm || cand.DetailURL == "" {
					continue
				}
				dCtx, dCancel := context.WithTimeout(ctx, 6*time.Second)
				det, dErr := s.AnimeEngine.LoadShowDetails(dCtx, cand.Provider, cand.DetailURL)
				dCancel()
				if dErr == nil && det != nil && len(det.Episodes) > 0 {
					_, uErr := s.Pool.Exec(ctx, `
						UPDATE media_items
						SET detail_url = $2,
						    provider = $3,
						    episodes_count = GREATEST(episodes_count, $4),
						    availability_status = 'available',
						    availability_expired_at = NULL,
						    availability_checked_at = NOW(),
						    badge = CASE WHEN UPPER(BTRIM(badge)) = 'COMING SOON' THEN 'NEW RELEASE' ELSE badge END,
						    is_active = TRUE,
						    health_status = 'online',
						    last_error = '',
						    updated_at = NOW()
						WHERE id = $1 AND admin_disabled = FALSE
					`, row.id, cand.DetailURL, cand.Provider, len(det.Episodes))
					if uErr == nil {
						matchedAnime = true
						report.PromotedAvailable++
					}
					break
				}
			}
			if matchedAnime {
				continue
			}
		}

		if row.tmdbID > 0 {
			checkCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
			canOffer := false
			if row.format == "movie" {
				hasVOD := true
				if strings.TrimSpace(cfg.TMDBAPIKey) != "" {
					if okVOD, _, vErr := metadata.FetchTMDBMovieHasVODRelease(checkCtx, cfg.TMDBAPIKey, row.tmdbID, now); vErr == nil {
						hasVOD = okVOD
					}
				}
				if hasVOD && CheckCineHDSourceAvailability(checkCtx, probeClient, "movie", row.tmdbID, 1, 1) {
					canOffer = true
				}
			} else {
				hasReleasedEp := true
				if strings.TrimSpace(cfg.TMDBAPIKey) != "" {
					if epMap, epErr := metadata.FetchTMDBSeasonEpisodes(checkCtx, cfg.TMDBAPIKey, row.tmdbID, 1); epErr == nil && len(epMap) > 0 {
						hasReleasedEp = false
						for _, epMeta := range epMap {
							if epMeta.AirDate == "" || !IsDateUnreleased(epMeta.AirDate, now) {
								hasReleasedEp = true
								break
							}
						}
					}
				}
				if hasReleasedEp && CheckCineHDSourceAvailability(checkCtx, probeClient, "series", row.tmdbID, 1, 1) {
					canOffer = true
				}
			}
			cancel()

			if canOffer {
				if s.promoteMediaItemAvailable(ctx, row.id, row.format, row.tmdbID, row.title, row.desc) == nil {
					report.PromotedAvailable++
				} else {
					report.Errors++
				}
				continue
			}
		}

		if IsPastAvailabilityWindow(row.releaseDate, row.createdAt, now, UpcomingAvailabilityMaxAgeDays) {
			_, uErr := s.Pool.Exec(ctx, `
				UPDATE media_items
				SET is_active = FALSE,
				    availability_status = 'removed_unavailable',
				    availability_expired_at = NOW(),
				    availability_checked_at = NOW(),
				    last_error = 'vod_unavailable_past_30d',
				    updated_at = NOW()
				WHERE id = $1
			`, row.id)
			if uErr == nil {
				report.RemovedExpired++
			} else {
				report.Errors++
			}
		} else {
			_, _ = s.Pool.Exec(ctx, `UPDATE media_items SET availability_checked_at = NOW() WHERE id = $1`, row.id)
			report.AwaitingVOD++
		}
	}

	if s.Cache != nil && (report.SyncedUpcoming > 0 || report.PromotedAvailable > 0 || report.RemovedExpired > 0) {
		s.Cache.DeletePrefix(ctx, "catalog:")
	}
	s.PruneExpiredCineHDUnavailable(ctx)
	return report
}

// reactivateDiscoveredCineHDItem restores an expired/missing item when a user plays it naturally
// through CineHD discovery/search, re-attaching its active catalog row and sources.
func (s *Server) reactivateDiscoveredCineHDItem(ctx context.Context, id string) {
	if s.Pool == nil || strings.TrimSpace(id) == "" {
		return
	}
	res, err := s.Pool.Exec(ctx, `
		UPDATE media_items
		SET is_active = TRUE,
		    availability_status = 'available',
		    availability_expired_at = NULL,
		    availability_checked_at = NOW(),
		    badge = CASE WHEN UPPER(BTRIM(badge)) = 'COMING SOON' THEN 'FREE HD • CINEHD' ELSE badge END,
		    health_status = 'online',
		    fail_count = 0,
		    last_error = '',
		    last_played_ok_at = NOW(),
		    last_checked_at = NOW(),
		    updated_at = NOW()
		WHERE id = $1 AND admin_disabled = FALSE
	`, id)

	kind, formatHint, numID, isFree := parseFreeIDParts(id)
	if !isFree || kind != "tmdb" || numID <= 0 {
		return
	}
	needSeed := err != nil || res.RowsAffected() == 0
	if !needSeed {
		var srcCnt int
		_ = s.Pool.QueryRow(ctx, `SELECT COUNT(*) FROM media_sources WHERE media_item_id = $1 AND is_active = TRUE`, id).Scan(&srcCnt)
		needSeed = srcCnt == 0
	}
	if !needSeed {
		return
	}

	cfg := s.EffectiveConfig()
	if strings.TrimSpace(cfg.TMDBAPIKey) == "" {
		return
	}
	detCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	det, dErr := metadata.FetchTMDBDetails(detCtx, cfg.TMDBAPIKey, formatHint, numID)
	cancel()
	if dErr != nil || det == nil {
		return
	}
	if IsDateUnreleased(det.ReleaseDate, time.Now().UTC()) {
		return
	}
	cat := "series"
	typeLabel := "Series"
	dur := "45m"
	if det.Format == "movie" {
		cat = "movies"
		typeLabel = "Movie"
		dur = "Feature Film"
	}
	normTitle := metadata.NormalizeTitle(det.Title)
	if normTitle == "" {
		return
	}
	_, _ = s.Pool.Exec(ctx, `
		INSERT INTO media_items (
			id, title, normalized_title, type, category, format, origin, provider, detail_url,
			badge, genres, rating, year, seasons_count, episodes_count, duration, studio, quality,
			description, poster_url, backdrop_url, ambient_color, tmdb_id, origin_country,
			release_date, availability_status, availability_checked_at, is_active, trending_score, updated_at
		) VALUES (
			$1, $2, $3, $4, $5, $6, 'real', 'cinehd', $7,
			'FREE HD • CINEHD', $8, $9, $10, $11, 1, $12, $13, 'HD',
			$14, $15, $16, 'rgba(229, 9, 20, 0.28)', $17, $18,
			$19, 'available', NOW(), TRUE, 82, NOW()
		)
		ON CONFLICT (id) DO UPDATE SET
			is_active = CASE WHEN media_items.admin_disabled = FALSE THEN TRUE ELSE media_items.is_active END,
			availability_status = CASE WHEN media_items.admin_disabled = FALSE THEN 'available' ELSE media_items.availability_status END,
			availability_expired_at = CASE WHEN media_items.admin_disabled = FALSE THEN NULL ELSE media_items.availability_expired_at END,
			availability_checked_at = NOW(),
			updated_at = NOW()
	`, id, det.Title, normTitle, typeLabel, cat, det.Format, strconv.Itoa(det.TMDBID),
		det.Genres, det.Rating, det.Year, max(1, len(det.Seasons)), dur, det.Studio,
		det.Overview, det.PosterURL, det.BackdropURL, det.TMDBID, det.OriginCountry,
		det.ReleaseDate)
	_ = s.promoteMediaItemAvailable(ctx, id, det.Format, det.TMDBID, det.Title, det.Overview)
}

func (s *Server) HandleAdminCheckUpcomingAvailability(w http.ResponseWriter, r *http.Request) {
	report := s.RunDailyUpcomingAvailabilityCheck(r.Context())
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":     true,
		"report": report,
	})
}
