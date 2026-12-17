package api

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"
	"time"
)

const (
	cineHDDeadHideThreshold = 2
	cineHDDeadTTL           = 30 * 24 * time.Hour
	cineHDDeadCacheTTL      = 5 * time.Minute
)

// parseCineHDTMDBID parses IDs like "tmdb_movie_12345" or "tmdb_series_6789" into ("movie"|"series", tmdbID, true).
func parseCineHDTMDBID(id string) (string, int, bool) {
	trimmed := strings.TrimSpace(id)
	var format string
	var rest string
	switch {
	case strings.HasPrefix(trimmed, "tmdb_movie_"):
		format = "movie"
		rest = strings.TrimPrefix(trimmed, "tmdb_movie_")
	case strings.HasPrefix(trimmed, "tmdb_series_"):
		format = "series"
		rest = strings.TrimPrefix(trimmed, "tmdb_series_")
	default:
		return "", 0, false
	}
	num, err := strconv.Atoi(rest)
	if err != nil || num <= 0 {
		return "", 0, false
	}
	return format, num, true
}

func shouldRecordCineHDUnavailableReason(reason string) bool {
	lower := strings.ToLower(strings.TrimSpace(reason))
	if lower == "" || strings.Contains(lower, "buffering_stalled") || lower == "buffering" {
		return false
	}
	for _, kw := range []string{
		"no_playable_stream",
		"no playable stream",
		"cinesrc",
		"playback_failed",
		"playback_timeout",
		"unavailable",
		"not_found",
		"not found",
		"404",
		"410",
		"embed",
	} {
		if strings.Contains(lower, kw) {
			return true
		}
	}
	return false
}

// applyCineHDDeadTitleFilter hides confirmed dead titles (failCount >= 2) and demotes
// 1-strike titles to the end of the browse feed while preserving healthy item ordering.
func applyCineHDDeadTitleFilter(items []MediaItemDTO, deadCounts map[int]int) []MediaItemDTO {
	if len(items) == 0 || len(deadCounts) == 0 {
		return items
	}
	healthy := make([]MediaItemDTO, 0, len(items))
	var demoted []MediaItemDTO
	for _, item := range items {
		tmdbID := item.TMDBID
		if tmdbID <= 0 {
			if _, parsedID, ok := parseCineHDTMDBID(item.ID); ok {
				tmdbID = parsedID
			}
		}
		strikes := deadCounts[tmdbID]
		if strikes >= cineHDDeadHideThreshold {
			continue
		}
		if strikes == 1 {
			demoted = append(demoted, item)
			continue
		}
		healthy = append(healthy, item)
	}
	if len(demoted) == 0 {
		return healthy
	}
	return append(healthy, demoted...)
}

func (s *Server) invalidateCineHDUnavailableCaches(ctx context.Context) {
	if s.Cache == nil {
		return
	}
	s.Cache.DeletePrefix(ctx, "cinehd:dead:")
	s.Cache.DeletePrefix(ctx, "free:discover:")
}

func (s *Server) recordCineHDUnavailable(ctx context.Context, id, reason string) (int, bool) {
	format, tmdbID, ok := parseCineHDTMDBID(id)
	if !ok || !shouldRecordCineHDUnavailableReason(reason) || s.Pool == nil {
		return 0, false
	}
	var failCount int
	err := s.Pool.QueryRow(ctx, `
		INSERT INTO cinehd_unavailable (tmdb_id, format, fail_count, last_reason, last_failed_at, expires_at)
		VALUES ($1, $2, 1, $3, NOW(), NOW() + INTERVAL '30 days')
		ON CONFLICT (tmdb_id, format) DO UPDATE
		SET fail_count = CASE
		        WHEN cinehd_unavailable.expires_at <= NOW() THEN 1
		        ELSE cinehd_unavailable.fail_count + 1
		    END,
		    last_reason = EXCLUDED.last_reason,
		    last_failed_at = NOW(),
		    expires_at = NOW() + INTERVAL '30 days'
		RETURNING fail_count
	`, tmdbID, format, strings.TrimSpace(reason)).Scan(&failCount)
	if err != nil {
		return 0, false
	}
	s.invalidateCineHDUnavailableCaches(ctx)
	return failCount, failCount >= cineHDDeadHideThreshold
}

func (s *Server) clearCineHDUnavailable(ctx context.Context, id string) {
	format, tmdbID, ok := parseCineHDTMDBID(id)
	if !ok || s.Pool == nil {
		return
	}
	tag, err := s.Pool.Exec(ctx, `
		DELETE FROM cinehd_unavailable
		WHERE tmdb_id = $1 AND format = $2
	`, tmdbID, format)
	if err == nil && tag.RowsAffected() > 0 {
		s.invalidateCineHDUnavailableCaches(ctx)
	}
}

func (s *Server) loadCineHDUnavailableMap(ctx context.Context, format string) map[int]int {
	normFmt := "movie"
	if strings.EqualFold(strings.TrimSpace(format), "series") || strings.EqualFold(strings.TrimSpace(format), "tv") {
		normFmt = "series"
	}
	cacheKey := "cinehd:dead:" + normFmt
	if s.Cache != nil {
		if raw, ok := s.Cache.Get(ctx, cacheKey); ok && raw != "" {
			var cached map[int]int
			if json.Unmarshal([]byte(raw), &cached) == nil {
				return cached
			}
		}
	}
	if s.Pool == nil {
		return nil
	}
	rows, err := s.Pool.Query(ctx, `
		SELECT tmdb_id, fail_count
		FROM cinehd_unavailable
		WHERE format = $1 AND expires_at > NOW()
	`, normFmt)
	if err != nil {
		return nil
	}
	defer rows.Close()

	res := make(map[int]int)
	for rows.Next() {
		var tmdbID, failCount int
		if rows.Scan(&tmdbID, &failCount) == nil && tmdbID > 0 && failCount > 0 {
			res[tmdbID] = failCount
		}
	}
	if s.Cache != nil {
		if encoded, err := json.Marshal(res); err == nil {
			s.Cache.Set(ctx, cacheKey, string(encoded), cineHDDeadCacheTTL)
		}
	}
	return res
}

// PruneExpiredCineHDUnavailable deletes expired 30-day dead-title rows so titles are re-eligible.
func (s *Server) PruneExpiredCineHDUnavailable(ctx context.Context) int64 {
	if s.Pool == nil {
		return 0
	}
	tag, err := s.Pool.Exec(ctx, `DELETE FROM cinehd_unavailable WHERE expires_at <= NOW()`)
	if err != nil {
		return 0
	}
	if tag.RowsAffected() > 0 {
		s.invalidateCineHDUnavailableCaches(ctx)
	}
	return tag.RowsAffected()
}
