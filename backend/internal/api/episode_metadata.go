package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"streamflix-api/internal/auth"
	"streamflix-api/internal/metadata"
)

type resolvedMediaRefs struct {
	MediaID  string
	Title    string
	Format   string
	Origin   string
	Year     int
	MALID    int
	TMDBID   int
	TraktID  int
	TVMazeID int
}

// resolveMediaRefs looks up DB IDs (MAL, TMDB, Trakt, TVMaze) and fills missing IDs via TMDB/Trakt/AniList.
func (s *Server) resolveMediaRefs(
	ctx context.Context,
	mediaID, rawTitle, rawFormat, rawOrigin string,
	seasonNum int,
	wantMAL, wantTMDB bool,
) resolvedMediaRefs {
	refs := resolvedMediaRefs{
		MediaID: strings.TrimSpace(mediaID),
		Title:   strings.TrimSpace(rawTitle),
		Format:  strings.ToLower(strings.TrimSpace(rawFormat)),
		Origin:  strings.ToLower(strings.TrimSpace(rawOrigin)),
	}
	if refs.Format == "" {
		refs.Format = "series"
	}

	var dbSeasonMAL int
	if refs.MediaID != "" && s.Pool != nil {
		var dbTitle, dbFormat, dbOrigin string
		_ = s.Pool.QueryRow(ctx, `
			SELECT COALESCE(title, ''), COALESCE(format, ''), COALESCE(origin, ''), COALESCE(year, 0),
			       COALESCE(mal_id, 0), COALESCE(tmdb_id, 0), COALESCE(trakt_id, 0), COALESCE(tvmaze_id, 0)
			FROM media_items
			WHERE id = $1
			LIMIT 1
		`, refs.MediaID).Scan(&dbTitle, &dbFormat, &dbOrigin, &refs.Year, &dbSeasonMAL, &refs.TMDBID, &refs.TraktID, &refs.TVMazeID)
		if refs.Title == "" {
			refs.Title = strings.TrimSpace(dbTitle)
		}
		if rawFormat == "" && dbFormat != "" {
			refs.Format = strings.ToLower(strings.TrimSpace(dbFormat))
		}
		if refs.Origin == "" && dbOrigin != "" {
			refs.Origin = strings.ToLower(strings.TrimSpace(dbOrigin))
		}
	}

	searchTitle, parsedYear := metadata.CleanSearchTitleAndYear(refs.Title)
	if searchTitle == "" {
		searchTitle = refs.Title
	}
	if metadata.IsSyntheticPlaceholderTitle(refs.Title) || metadata.IsSyntheticPlaceholderTitle(searchTitle) {
		return refs
	}
	if refs.Year <= 0 && parsedYear > 0 {
		refs.Year = parsedYear
	}

	// For season 1, DB mal_id applies directly; for sequel seasons (S2+), resolve the season-specific MAL ID
	// so AniSkip queries the right season cour rather than Season 1.
	refs.MALID = dbSeasonMAL
	if wantMAL && searchTitle != "" && s.AnimeEngine != nil && (refs.MALID <= 0 || seasonNum > 1) && (refs.Origin == "" || refs.Origin == "anime") {
		lookupCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
		resolvedMAL := s.AnimeEngine.ResolveAniListMALID(lookupCtx, searchTitle, max(1, seasonNum))
		cancel()
		if resolvedMAL > 0 {
			refs.MALID = resolvedMAL
			if seasonNum <= 1 && dbSeasonMAL <= 0 && refs.MediaID != "" && s.Pool != nil {
				_, _ = s.Pool.Exec(ctx, `UPDATE media_items SET mal_id = $2 WHERE id = $1 AND COALESCE(mal_id, 0) = 0`, refs.MediaID, resolvedMAL)
			}
		}
	}

	traktClientID, _, _ := s.GetTraktCreds()
	if (wantTMDB || refs.TraktID <= 0) && refs.TMDBID <= 0 && searchTitle != "" {
		if traktClientID != "" {
			tCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
			if ids, err := metadata.ResolveTraktMediaByTitle(tCtx, traktClientID, refs.Format, searchTitle, refs.Year); err == nil && ids != nil {
				if refs.TraktID <= 0 && ids.Trakt > 0 {
					refs.TraktID = ids.Trakt
				}
				if refs.TMDBID <= 0 && ids.TMDB > 0 {
					refs.TMDBID = ids.TMDB
				}
			}
			cancel()
		}
		if refs.TMDBID <= 0 && strings.TrimSpace(s.Cfg.TMDBAPIKey) != "" {
			mCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
			if id, err := metadata.ResolveTMDBID(mCtx, s.Cfg.TMDBAPIKey, refs.Format, searchTitle, refs.Year); err == nil && id > 0 {
				refs.TMDBID = id
			}
			cancel()
		}
		if refs.MediaID != "" && s.Pool != nil && (refs.TMDBID > 0 || refs.TraktID > 0) {
			_, _ = s.Pool.Exec(ctx, `
				UPDATE media_items
				SET tmdb_id = CASE WHEN $2 > 0 AND COALESCE(tmdb_id, 0) = 0 THEN $2 ELSE tmdb_id END,
				    trakt_id = CASE WHEN $3 > 0 AND COALESCE(trakt_id, 0) = 0 THEN $3 ELSE trakt_id END
				WHERE id = $1
			`, refs.MediaID, refs.TMDBID, refs.TraktID)
		}
	}

	return refs
}

// resolveVodOverview fetches movie or show-level synopsis & artwork from TMDB/Trakt with cache.
func (s *Server) resolveVodOverview(ctx context.Context, refs resolvedMediaRefs) (string, string, int) {
	if metadata.IsSyntheticPlaceholderTitle(refs.Title) && refs.TMDBID <= 0 && refs.TraktID <= 0 {
		return "", "", 0
	}
	if refs.TMDBID <= 0 && refs.TraktID <= 0 {
		refs = s.resolveMediaRefs(ctx, refs.MediaID, refs.Title, refs.Format, refs.Origin, 1, false, true)
	}
	cleanTitle, parsedYear := metadata.CleanSearchTitleAndYear(refs.Title)
	cacheKey := fmt.Sprintf("vod:overview:v1:%s:%s:t%d:m%d", refs.Format, metadata.NormalizeTitle(cleanTitle), refs.TraktID, refs.TMDBID)
	type cachedOverview struct {
		Overview string `json:"overview"`
		StillURL string `json:"stillUrl,omitempty"`
		Year     int    `json:"year,omitempty"`
	}
	if s.Cache != nil {
		if raw, ok := s.Cache.Get(ctx, cacheKey); ok && raw != "" {
			var c cachedOverview
			if json.Unmarshal([]byte(raw), &c) == nil && (c.Overview != "" || c.Year > 0) {
				return c.Overview, c.StillURL, c.Year
			}
		}
	}

	var overview, stillURL string
	year := parsedYear
	if refs.TMDBID > 0 && strings.TrimSpace(s.Cfg.TMDBAPIKey) != "" {
		tCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
		if _, backdrop, ov, err := metadata.FetchTMDBArtworkByID(tCtx, s.Cfg.TMDBAPIKey, refs.Format, refs.TMDBID); err == nil {
			overview = strings.TrimSpace(ov)
			stillURL = strings.TrimSpace(backdrop)
		}
		cancel()
	}
	if overview == "" && refs.TraktID > 0 {
		traktClientID, _, _ := s.GetTraktCreds()
		if traktClientID != "" {
			tCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
			if ov, tYear, err := metadata.FetchTraktMediaOverview(tCtx, traktClientID, refs.Format, refs.TraktID); err == nil {
				overview = strings.TrimSpace(ov)
				if year <= 0 && tYear > 0 {
					year = tYear
				}
			}
			cancel()
		}
	}

	if s.Cache != nil && (overview != "" || year > 0) {
		if b, err := json.Marshal(cachedOverview{Overview: overview, StillURL: stillURL, Year: year}); err == nil {
			s.Cache.Set(ctx, cacheKey, string(b), 12*time.Hour)
		}
	}
	return overview, stillURL, year
}

// HandleMediaEpisodeInfo serves fresh per-episode descriptions, still thumbnails, and next-episode titles
// (never reusing the blanket series synopsis as an episode description).
func (s *Server) HandleMediaEpisodeInfo(w http.ResponseWriter, r *http.Request) {
	mediaID := strings.TrimSpace(r.URL.Query().Get("mediaId"))
	title := strings.TrimSpace(r.URL.Query().Get("title"))
	format := strings.TrimSpace(r.URL.Query().Get("format"))
	origin := strings.TrimSpace(r.URL.Query().Get("origin"))
	seasonNum, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("season")))
	epNum, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("episode")))
	tmdbHint, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("tmdbId")))
	tvMazeHint, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("tvmazeId")))
	if seasonNum <= 0 {
		seasonNum = 1
	}
	if epNum <= 0 {
		epNum = 1
	}

	if metadata.IsSyntheticPlaceholderTitle(title) {
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "episode": metadata.EpisodeMetadataResult{}})
		return
	}

	normKey := metadata.NormalizeTitle(title)
	if normKey == "" {
		normKey = mediaID
	}
	cacheKey := fmt.Sprintf("episode:meta:v1:%s:%s:s%de%d", mediaID, normKey, seasonNum, epNum)
	if s.Cache != nil {
		if raw, ok := s.Cache.Get(r.Context(), cacheKey); ok && raw != "" {
			var cached metadata.EpisodeMetadataResult
			if json.Unmarshal([]byte(raw), &cached) == nil {
				auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "episode": cached})
				return
			}
		}
	}

	refs := s.resolveMediaRefs(r.Context(), mediaID, title, format, origin, seasonNum, origin == "" || origin == "anime", true)
	if metadata.IsSyntheticPlaceholderTitle(refs.Title) && refs.TMDBID <= 0 && refs.TraktID <= 0 {
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "episode": metadata.EpisodeMetadataResult{}})
		return
	}
	if refs.TMDBID <= 0 && tmdbHint > 0 {
		refs.TMDBID = tmdbHint
	}
	if refs.TVMazeID <= 0 && tvMazeHint > 0 {
		refs.TVMazeID = tvMazeHint
	}

	var result metadata.EpisodeMetadataResult
	cleanTitle, _ := metadata.CleanSearchTitleAndYear(refs.Title)
	if cleanTitle == "" {
		cleanTitle = refs.Title
	}
	if refs.Format == "movie" {
		ov, stillURL, _ := s.resolveVodOverview(r.Context(), refs)
		result.EpisodeTitle = cleanTitle
		result.EpisodeOverview = ov
		result.StillURL = stillURL
	} else {
		if refs.TMDBID > 0 && strings.TrimSpace(s.Cfg.TMDBAPIKey) != "" {
			seasonCacheKey := fmt.Sprintf("episode:tmdb:season:v1:%d:s%d", refs.TMDBID, seasonNum)
			var seasonMap map[int]metadata.EpisodeMetadataResult
			if s.Cache != nil {
				if raw, ok := s.Cache.Get(r.Context(), seasonCacheKey); ok && raw != "" {
					_ = json.Unmarshal([]byte(raw), &seasonMap)
				}
			}
			if seasonMap == nil {
				ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
				if fetched, err := metadata.FetchTMDBSeasonEpisodes(ctx, s.Cfg.TMDBAPIKey, refs.TMDBID, seasonNum); err == nil && len(fetched) > 0 {
					seasonMap = fetched
					if s.Cache != nil {
						if b, mErr := json.Marshal(fetched); mErr == nil {
							s.Cache.Set(r.Context(), seasonCacheKey, string(b), 12*time.Hour)
						}
					}
				}
				cancel()
			}
			if ep, ok := seasonMap[epNum]; ok {
				result = ep
			}
		}

		traktClientID, _, _ := s.GetTraktCreds()
		if (result.EpisodeOverview == "" || result.NextTitle == "") && refs.TraktID > 0 && traktClientID != "" {
			ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
			if seasonMap, err := metadata.FetchTraktSeasonEpisodes(ctx, traktClientID, refs.TraktID, seasonNum); err == nil && len(seasonMap) > 0 {
				if ep, ok := seasonMap[epNum]; ok {
					if result.EpisodeTitle == "" {
						result.EpisodeTitle = ep.EpisodeTitle
					}
					if result.EpisodeOverview == "" {
						result.EpisodeOverview = ep.EpisodeOverview
					}
					if result.AirDate == "" {
						result.AirDate = ep.AirDate
					}
					if result.NextEpisode == 0 && ep.NextEpisode > 0 {
						result.NextSeason = ep.NextSeason
						result.NextEpisode = ep.NextEpisode
						result.NextTitle = ep.NextTitle
					}
				}
			}
			cancel()
		}

		if result.EpisodeOverview == "" && (refs.TVMazeID > 0 || cleanTitle != "") {
			ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
			if ep, resolvedMazeID, err := metadata.FetchTVMazeEpisodeDetails(ctx, refs.TVMazeID, cleanTitle, seasonNum, epNum); err == nil && ep != nil {
				if result.EpisodeTitle == "" {
					result.EpisodeTitle = ep.EpisodeTitle
				}
				if result.EpisodeOverview == "" {
					result.EpisodeOverview = ep.EpisodeOverview
				}
				if result.StillURL == "" {
					result.StillURL = ep.StillURL
				}
				if result.AirDate == "" {
					result.AirDate = ep.AirDate
				}
				if resolvedMazeID > 0 && refs.TVMazeID <= 0 && refs.MediaID != "" && s.Pool != nil {
					_, _ = s.Pool.Exec(r.Context(), `UPDATE media_items SET tvmaze_id = $2 WHERE id = $1 AND COALESCE(tvmaze_id, 0) = 0`, refs.MediaID, resolvedMazeID)
				}
			}
			cancel()
		}

		if result.EpisodeOverview == "" && refs.MALID > 0 && (refs.Origin == "" || refs.Origin == "anime") {
			ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
			if ep, err := metadata.FetchJikanEpisodeDetails(ctx, refs.MALID, epNum); err == nil && ep != nil {
				if result.EpisodeTitle == "" {
					result.EpisodeTitle = ep.EpisodeTitle
				}
				if result.EpisodeOverview == "" {
					result.EpisodeOverview = ep.EpisodeOverview
				}
				if result.AirDate == "" {
					result.AirDate = ep.AirDate
				}
			}
			cancel()
		}

		if ov, _, _ := s.resolveVodOverview(r.Context(), refs); ov != "" {
			result.ShowOverview = ov
		}
	}

	if s.Cache != nil {
		ttl := 15 * time.Minute
		if result.EpisodeOverview != "" || result.EpisodeTitle != "" || result.ShowOverview != "" {
			ttl = 12 * time.Hour
		}
		if b, err := json.Marshal(result); err == nil {
			s.Cache.Set(r.Context(), cacheKey, string(b), ttl)
		}
	}

	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"episode": result,
	})
}
