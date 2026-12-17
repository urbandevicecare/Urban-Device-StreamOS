package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"streamflix-api/internal/auth"
	"streamflix-api/internal/metadata"
)

	var freeRecHTTPClient = &http.Client{Timeout: 1800 * time.Millisecond}

type cachedFreeDetailPayload struct {
	Item    MediaItemDTO     `json:"item"`
	Seasons []SeasonGroupDTO `json:"seasons,omitempty"`
	Related []MediaItemDTO   `json:"related,omitempty"`
}

// CineHDProviderSpec describes one TMDB-keyed embed server discovered from cinehd.stream.
type CineHDProviderSpec struct {
	ID    string
	Label string
}

// CineHDProviders enumerates verified HTTP-200 embed servers in fallback order (2 sandbox-safe CineSrc servers first, followed by 3 unsandboxed TV servers).
var CineHDProviders = []CineHDProviderSpec{
	{ID: "cinesrc", Label: "Server 1 · CineSrc"},
	{ID: "cinesrc_backup", Label: "Server 2 · CineSrc Backup"},
	{ID: "vidcore", Label: "Server 3 · Vidcore"},
	{ID: "cinemaos", Label: "Server 4 · CinemaOS"},
	{ID: "vidlink", Label: "Server 5 · VidLink Pro"},
}

func buildCineHDEmbedURL(providerID, format string, tmdbID, season, episode int) string {
	if tmdbID <= 0 {
		return ""
	}
	isMovie := strings.EqualFold(format, "movie") || strings.EqualFold(format, "movies")
	if !isMovie {
		if season <= 0 {
			season = 1
		}
		if episode <= 0 {
			episode = 1
		}
	}
	switch providerID {
	case "cinesrc":
		if isMovie {
			return fmt.Sprintf("https://cinesrc.st/embed/movie/%d", tmdbID)
		}
		return fmt.Sprintf("https://cinesrc.st/embed/tv/%d?s=%d&e=%d", tmdbID, season, episode)
	case "cinesrc_backup":
		if isMovie {
			return fmt.Sprintf("https://cinesrc.st/embed/movie/%d?prioritize=true&lastserver=tempest", tmdbID)
		}
		return fmt.Sprintf("https://cinesrc.st/embed/tv/%d?s=%d&e=%d&prioritize=true&lastserver=tempest", tmdbID, season, episode)
	case "vidcore":
		if isMovie {
			return fmt.Sprintf("https://vidcore.io/movie/%d", tmdbID)
		}
		return fmt.Sprintf("https://vidcore.io/tv/%d/%d/%d", tmdbID, season, episode)
	case "cinemaos":
		if isMovie {
			return fmt.Sprintf("https://cinemaos.tech/player/%d", tmdbID)
		}
		return fmt.Sprintf("https://cinemaos.tech/player/%d/%d/%d", tmdbID, season, episode)
	case "vidlink":
		if isMovie {
			return fmt.Sprintf("https://vidlink.pro/movie/%d", tmdbID)
		}
		return fmt.Sprintf("https://vidlink.pro/tv/%d/%d/%d", tmdbID, season, episode)
	default:
		return ""
	}
}

// BuildCineHDSources produces all verified multi-server iframe playback options for a TMDB movie or episode.
func BuildCineHDSources(mediaID, format string, tmdbID, season, episode int, epTitle, epDesc string) []MediaSourceDTO {
	if tmdbID <= 0 {
		return []MediaSourceDTO{}
	}
	isMovie := strings.EqualFold(format, "movie") || strings.EqualFold(format, "movies")
	if isMovie {
		season = 1
		episode = 1
	} else {
		if season <= 0 {
			season = 1
		}
		if episode <= 0 {
			episode = 1
		}
	}
	if strings.TrimSpace(epTitle) == "" {
		if isMovie {
			epTitle = "Full Movie"
		} else {
			epTitle = fmt.Sprintf("Episode %d", episode)
		}
	}
	sources := make([]MediaSourceDTO, 0, len(CineHDProviders))
	for _, spec := range CineHDProviders {
		u := buildCineHDEmbedURL(spec.ID, format, tmdbID, season, episode)
		if u == "" {
			continue
		}
		sources = append(sources, MediaSourceDTO{
			ID:           fmt.Sprintf("cinehd:%s:%d:%d:%d", spec.ID, tmdbID, season, episode),
			MediaItemID:  mediaID,
			Season:       season,
			Episode:      episode,
			EpisodeTitle: epTitle,
			Description:  strings.TrimSpace(epDesc),
			SourceType:   "iframe",
			URL:          u,
			Label:        spec.Label,
			Quality:      "HD",
		})
	}
	return sources
}

func parseFreeIDParts(id string) (kind string, format string, numID int, ok bool) {
	switch {
	case strings.HasPrefix(id, "tmdb_movie_"):
		n, err := strconv.Atoi(strings.TrimPrefix(id, "tmdb_movie_"))
		return "tmdb", "movie", n, err == nil && n > 0
	case strings.HasPrefix(id, "tmdb_series_"):
		n, err := strconv.Atoi(strings.TrimPrefix(id, "tmdb_series_"))
		return "tmdb", "series", n, err == nil && n > 0
	case strings.HasPrefix(id, "trakt_movie_"):
		n, err := strconv.Atoi(strings.TrimPrefix(id, "trakt_movie_"))
		return "trakt", "movie", n, err == nil && n > 0
	case strings.HasPrefix(id, "trakt_series_"):
		n, err := strconv.Atoi(strings.TrimPrefix(id, "trakt_series_"))
		return "trakt", "series", n, err == nil && n > 0
	default:
		return "", "", 0, false
	}
}

type traktCachedPreviewItem struct {
	ID            string   `json:"id"`
	TMDBID        int      `json:"tmdbId"`
	Title         string   `json:"title"`
	Format        string   `json:"format"`
	Badge         string   `json:"badge"`
	Genres        []string `json:"genres"`
	Year          int      `json:"year"`
	Desc          string   `json:"desc"`
	Poster        string   `json:"poster"`
	Backdrop      string   `json:"backdrop"`
	OriginCountry string   `json:"originCountry"`
	IsAfrican     bool     `json:"isAfrican"`
	IsLocalOrigin bool     `json:"isLocalOrigin"`
	IsNetflix     bool     `json:"isNetflix"`
}

func (s *Server) findInCachedTraktPreview(ctx context.Context, targetID string) *traktCachedPreviewItem {
	if s.Cache == nil || targetID == "" {
		return nil
	}
	for _, k := range []string{"trakt:trending:preview:v8", "trakt:trending:preview:v7", "trakt:trending:preview:v6", "trakt:trending:preview:v5"} {
		raw, ok := s.Cache.Get(ctx, k)
		if !ok || raw == "" {
			continue
		}
		var payload struct {
			Items []traktCachedPreviewItem `json:"items"`
		}
		if err := json.Unmarshal([]byte(raw), &payload); err != nil {
			continue
		}
		for i := range payload.Items {
			if payload.Items[i].ID == targetID {
				return &payload.Items[i]
			}
		}
	}
	return nil
}

func (s *Server) lookupTraktTMDBID(ctx context.Context, clientID, format string, traktID int) (int, string, int) {
	if clientID == "" || traktID <= 0 {
		return 0, "", 0
	}
	epKind := "shows"
	if format == "movie" {
		epKind = "movies"
	}
	u := fmt.Sprintf("%s/%s/%d?extended=full", metadata.TraktAPIBase, epKind, traktID)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return 0, "", 0
	}
	req.Header.Set("trakt-api-version", "2")
	req.Header.Set("trakt-api-key", clientID)
	req.Header.Set("Accept", "application/json")
	client := &http.Client{Timeout: 6 * time.Second}
	resp, err := client.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		if resp != nil {
			resp.Body.Close()
		}
		return 0, "", 0
	}
	defer resp.Body.Close()
	var parsed struct {
		Title string `json:"title"`
		Year  int    `json:"year"`
		IDs   struct {
			TMDB int `json:"tmdb"`
		} `json:"ids"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		return 0, "", 0
	}
	return parsed.IDs.TMDB, strings.TrimSpace(parsed.Title), parsed.Year
}

func (s *Server) resolveFreeTMDBID(ctx context.Context, mediaID, format, title string, year, tmdbHint int) int {
	if tmdbHint > 0 {
		return tmdbHint
	}
	kind, idFormat, numID, parsedOK := parseFreeIDParts(mediaID)
	if format == "" && idFormat != "" {
		format = idFormat
	}
	if kind == "tmdb" && numID > 0 {
		return numID
	}

	cacheKey := fmt.Sprintf("free:tmdb:map:%s:%s:%s", mediaID, format, metadata.NormalizeTitle(title))
	if s.Cache != nil {
		if raw, ok := s.Cache.Get(ctx, cacheKey); ok {
			if n, err := strconv.Atoi(strings.TrimSpace(raw)); err == nil && n > 0 {
				return n
			}
		}
	}

	if parsedOK && kind == "trakt" {
		if cached := s.findInCachedTraktPreview(ctx, mediaID); cached != nil {
			if cached.TMDBID > 0 {
				if s.Cache != nil {
					s.Cache.Set(ctx, cacheKey, strconv.Itoa(cached.TMDBID), 24*time.Hour)
				}
				return cached.TMDBID
			}
			if title == "" {
				title = cached.Title
			}
			if year <= 0 {
				year = cached.Year
			}
		}
	}

	cfg := s.EffectiveConfig()
	if kind == "trakt" && numID > 0 && cfg.TraktClientID != "" {
		tmdbID, tTitle, tYear := s.lookupTraktTMDBID(ctx, cfg.TraktClientID, format, numID)
		if tTitle != "" && title == "" {
			title = tTitle
		}
		if tYear > 0 && year <= 0 {
			year = tYear
		}
		if tmdbID > 0 {
			if s.Cache != nil {
				s.Cache.Set(ctx, cacheKey, strconv.Itoa(tmdbID), 24*time.Hour)
			}
			return tmdbID
		}
	}

	if s.Pool != nil && mediaID != "" && !parsedOK {
		var dbTMDB int
		var dbTitle, dbFormat string
		var dbYear int
		if err := s.Pool.QueryRow(ctx, `SELECT COALESCE(tmdb_id, 0), title, format, year FROM media_items WHERE id = $1`, mediaID).
			Scan(&dbTMDB, &dbTitle, &dbFormat, &dbYear); err == nil {
			if dbTMDB > 0 {
				if s.Cache != nil {
					s.Cache.Set(ctx, cacheKey, strconv.Itoa(dbTMDB), 24*time.Hour)
				}
				return dbTMDB
			}
			if title == "" {
				title = dbTitle
			}
			if format == "" {
				format = dbFormat
			}
			if year <= 0 {
				year = dbYear
			}
		}
	}

	if cfg.TMDBAPIKey != "" && strings.TrimSpace(title) != "" {
		if id, err := metadata.ResolveTMDBID(ctx, cfg.TMDBAPIKey, format, title, year); err == nil && id > 0 {
			if s.Cache != nil {
				s.Cache.Set(ctx, cacheKey, strconv.Itoa(id), 24*time.Hour)
			}
			return id
		}
	}

	// HandleTraktTrendingPreview falls back idNum = c.TMDBID when c.TraktID == 0.
	if kind == "trakt" && numID > 0 && cfg.TMDBAPIKey != "" {
		if det, err := metadata.FetchTMDBDetails(ctx, cfg.TMDBAPIKey, format, numID); err == nil && det != nil && det.TMDBID > 0 {
			if s.Cache != nil {
				s.Cache.Set(ctx, cacheKey, strconv.Itoa(det.TMDBID), 24*time.Hour)
			}
			return det.TMDBID
		}
	}
	return 0
}

func (s *Server) buildTMDBSeasonGroups(ctx context.Context, mediaID string, det *metadata.TMDBMediaDetails) []SeasonGroupDTO {
	if det == nil || det.Format != "series" || len(det.Seasons) == 0 {
		return nil
	}
	cfg := s.EffectiveConfig()
	firstSeason := det.Seasons[0].SeasonNumber
	var firstEps map[int]metadata.EpisodeMetadataResult
	if cfg.TMDBAPIKey != "" && firstSeason > 0 {
		epCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		firstEps, _ = metadata.FetchTMDBSeasonEpisodes(epCtx, cfg.TMDBAPIKey, det.TMDBID, firstSeason)
		cancel()
	}

	groups := make([]SeasonGroupDTO, 0, len(det.Seasons))
	nowUTC := time.Now().UTC()
	for idx, sec := range det.Seasons {
		epCount := sec.EpisodeCount
		if epCount <= 0 {
			epCount = 1
		}
		if epCount > 120 {
			epCount = 120
		}
		var epMap map[int]metadata.EpisodeMetadataResult
		if idx == 0 {
			epMap = firstEps
		}
		sources := make([]MediaSourceDTO, 0, epCount*len(CineHDProviders))
		for epNum := 1; epNum <= epCount; epNum++ {
			epTitle := fmt.Sprintf("Episode %d", epNum)
			epDesc := ""
			epAirDate := sec.AirDate
			if epMeta, ok := epMap[epNum]; ok {
				if strings.TrimSpace(epMeta.EpisodeTitle) != "" {
					epTitle = epMeta.EpisodeTitle
				}
				epDesc = strings.TrimSpace(epMeta.EpisodeOverview)
				if strings.TrimSpace(epMeta.AirDate) != "" {
					epAirDate = strings.TrimSpace(epMeta.AirDate)
				}
			}
			if IsDateUnreleased(epAirDate, nowUTC) {
				sources = append(sources, MediaSourceDTO{
					ID:           fmt.Sprintf("coming_soon:%d:%d:%d", det.TMDBID, sec.SeasonNumber, epNum),
					MediaItemID:  mediaID,
					Season:       sec.SeasonNumber,
					Episode:      epNum,
					EpisodeTitle: epTitle,
					Description:  epDesc,
					SourceType:   "iframe",
					URL:          "",
					Label:        "Coming Soon",
					Quality:      "HD",
					AirDate:      epAirDate,
					ComingSoon:   true,
				})
				continue
			}
			epSources := BuildCineHDSources(mediaID, "series", det.TMDBID, sec.SeasonNumber, epNum, epTitle, epDesc)
			for i := range epSources {
				epSources[i].AirDate = epAirDate
			}
			sources = append(sources, epSources...)
		}
		groups = append(groups, SeasonGroupDTO{
			SeasonKey:     fmt.Sprintf("%s:s%d", mediaID, sec.SeasonNumber),
			SeasonNumber:  sec.SeasonNumber,
			Label:         sec.Name,
			ShowTitle:     det.Title,
			MediaItemID:   mediaID,
			Provider:      "cinehd",
			DetailURL:     strconv.Itoa(det.TMDBID),
			EpisodesCount: epCount,
			MinEp:         1,
			MaxEp:         epCount,
			IsCurrent:     idx == 0,
			Sources:       sources,
		})
	}
	return groups
}

func tmdbDetailsToMediaItem(id string, det *metadata.TMDBMediaDetails, previewHint *traktCachedPreviewItem) MediaItemDTO {
	cat := "series"
	typeLabel := "Series"
	dur := "45m"
	if det.Format == "movie" {
		cat = "movies"
		typeLabel = "Movie"
		dur = "Feature Film"
	}
	if det.RuntimeMinutes > 0 {
		if det.Format == "movie" && det.RuntimeMinutes >= 60 {
			dur = fmt.Sprintf("%dh %dm", det.RuntimeMinutes/60, det.RuntimeMinutes%60)
		} else {
			dur = fmt.Sprintf("%dm", det.RuntimeMinutes)
		}
	}
	totalEps := 1
	seasonsCount := 1
	if det.Format == "series" && len(det.Seasons) > 0 {
		seasonsCount = len(det.Seasons)
		sum := 0
		for _, s := range det.Seasons {
			sum += s.EpisodeCount
		}
		if sum > 0 {
			totalEps = sum
		}
	}
	badge := "FREE HD • CINEHD"
	isAfrican := false
	isLocal := false
	isNetflix := false
	originCountry := det.OriginCountry
	if previewHint != nil {
		if previewHint.Badge != "" {
			badge = previewHint.Badge
		}
		isAfrican = previewHint.IsAfrican
		isLocal = previewHint.IsLocalOrigin
		isNetflix = previewHint.IsNetflix
		if previewHint.OriginCountry != "" {
			originCountry = previewHint.OriginCountry
		}
	}
	poster := det.PosterURL
	backdrop := det.BackdropURL
	if poster == "" && previewHint != nil {
		poster = previewHint.Poster
	}
	if backdrop == "" && previewHint != nil {
		backdrop = previewHint.Backdrop
	}
	if backdrop == "" {
		backdrop = poster
	}
	sources := BuildCineHDSources(id, det.Format, det.TMDBID, 1, 1, det.Title, det.Overview)
	comingSoon := IsDateUnreleased(det.ReleaseDate, time.Now().UTC())
	availStatus := "available"
	if comingSoon {
		badge = "COMING SOON"
		availStatus = "coming_soon"
		sources = []MediaSourceDTO{}
	}
	return MediaItemDTO{
		ID:                 id,
		Title:              det.Title,
		Type:               typeLabel,
		Category:           cat,
		Format:             det.Format,
		Origin:             "real",
		Provider:           "cinehd",
		DetailURL:          strconv.Itoa(det.TMDBID),
		Badge:              badge,
		Genres:             det.Genres,
		Rating:             det.Rating,
		Year:               det.Year,
		ReleaseDate:        det.ReleaseDate,
		AvailabilityStatus: availStatus,
		IsComingSoon:       comingSoon,
		SeasonsCount:       seasonsCount,
		EpisodesCount: totalEps,
		Duration:      dur,
		Studio:        det.Studio,
		Quality:       "HD",
		Desc:          det.Overview,
		Poster:        poster,
		Backdrop:      backdrop,
		Ambient:       "rgba(229, 9, 20, 0.28)",
		TrendingScore: 100,
		TMDBID:        det.TMDBID,
		IsAfrican:     isAfrican,
		IsLocalOrigin: isLocal,
		OriginCountry: originCountry,
		IsNetflix:     isNetflix,
		Sources:       sources,
	}
}

func (s *Server) loadFreeCatalogDetail(ctx context.Context, id, titleHint, formatHint string, tmdbHint int) (MediaItemDTO, []SeasonGroupDTO, []MediaItemDTO, bool) {
	_, idFormat, _, ok := parseFreeIDParts(id)
	if !ok {
		return MediaItemDTO{}, nil, nil, false
	}
	if formatHint == "" {
		formatHint = idFormat
	}
	previewHint := s.findInCachedTraktPreview(ctx, id)
	if titleHint == "" && previewHint != nil {
		titleHint = previewHint.Title
	}
	yearHint := 0
	if previewHint != nil {
		yearHint = previewHint.Year
		if tmdbHint <= 0 {
			tmdbHint = previewHint.TMDBID
		}
	}
	tmdbID := s.resolveFreeTMDBID(ctx, id, formatHint, titleHint, yearHint, tmdbHint)
	if tmdbID <= 0 {
		return MediaItemDTO{}, nil, nil, false
	}

	normFmtHint := "series"
	if strings.EqualFold(formatHint, "movie") || strings.EqualFold(formatHint, "movies") {
		normFmtHint = "movie"
	}
	cacheKey := fmt.Sprintf("free:detail:v1:%s:%d", normFmtHint, tmdbID)
	if s.Cache != nil {
		if raw, cachedOk := s.Cache.Get(ctx, cacheKey); cachedOk && raw != "" {
			var cached cachedFreeDetailPayload
			if json.Unmarshal([]byte(raw), &cached) == nil && cached.Item.ID != "" {
				return cached.Item, cached.Seasons, cached.Related, true
			}
		}
	}

	cfg := s.EffectiveConfig()
	if cfg.TMDBAPIKey == "" {
		// Still provide functional CineHD embed item even if TMDB API key isn't configured.
		title := strings.TrimSpace(titleHint)
		if title == "" {
			title = "Free Stream"
		}
		cat := "movies"
		typeLabel := "Movie"
		if normFmtHint == "series" {
			cat = "series"
			typeLabel = "Series"
		}
		poster, backdrop, desc := "", "", ""
		genres := []string{"Featured", "HD"}
		if previewHint != nil {
			poster = previewHint.Poster
			backdrop = previewHint.Backdrop
			desc = previewHint.Desc
			if len(previewHint.Genres) > 0 {
				genres = previewHint.Genres
			}
		}
		return MediaItemDTO{
			ID:            id,
			Title:         title,
			Type:          typeLabel,
			Category:      cat,
			Format:        normFmtHint,
			Origin:        "real",
			Provider:      "cinehd",
			DetailURL:     strconv.Itoa(tmdbID),
			Badge:         "FREE HD • CINEHD",
			Genres:        genres,
			Rating:        "HD",
			Year:          yearHint,
			SeasonsCount:  1,
			EpisodesCount: 1,
			Studio:        "CineHD",
			Quality:       "HD",
			Desc:          desc,
			Poster:        poster,
			Backdrop:      backdrop,
			Ambient:       "rgba(229, 9, 20, 0.28)",
			TMDBID:        tmdbID,
			Sources:       BuildCineHDSources(id, normFmtHint, tmdbID, 1, 1, title, desc),
		}, nil, nil, true
	}

	// Fetch TMDB details and recommendations in parallel to eliminate sequential latency on title open.
	recEndpoint := "tv"
	recItemFmt := "series"
	recItemType := "Series"
	recItemCat := "series"
	if normFmtHint == "movie" {
		recEndpoint = "movie"
		recItemFmt = "movie"
		recItemType = "Movie"
		recItemCat = "movies"
	}
	recCh := make(chan []MediaItemDTO, 1)
	go func() {
		recURL := fmt.Sprintf("https://api.themoviedb.org/3/%s/%d/recommendations?api_key=%s", recEndpoint, tmdbID, url.QueryEscape(cfg.TMDBAPIKey))
		recCtx, recCancel := context.WithTimeout(ctx, 1600*time.Millisecond)
		defer recCancel()
		var out []MediaItemDTO
		recReq, reqErr := http.NewRequestWithContext(recCtx, http.MethodGet, recURL, nil)
		if reqErr == nil {
			if resp, rErr := freeRecHTTPClient.Do(recReq); rErr == nil {
				var parsed struct {
					Results []struct {
						ID           int     `json:"id"`
						Title        string  `json:"title"`
						Name         string  `json:"name"`
						Overview     string  `json:"overview"`
						PosterPath   string  `json:"poster_path"`
						BackdropPath string  `json:"backdrop_path"`
						VoteAverage  float64 `json:"vote_average"`
					} `json:"results"`
				}
				_ = json.NewDecoder(resp.Body).Decode(&parsed)
				resp.Body.Close()
				for i, rec := range parsed.Results {
					if i >= 12 || rec.ID <= 0 || rec.PosterPath == "" {
						continue
					}
					rTitle := strings.TrimSpace(rec.Title)
					if rTitle == "" {
						rTitle = strings.TrimSpace(rec.Name)
					}
					if rTitle == "" {
						continue
					}
					rating := "HD"
					if rec.VoteAverage > 0 {
						rating = fmt.Sprintf("TMDB %.1f", rec.VoteAverage)
					}
					recID := fmt.Sprintf("tmdb_%s_%d", recItemFmt, rec.ID)
					out = append(out, MediaItemDTO{
						ID:       recID,
						Title:    rTitle,
						Type:     recItemType,
						Category: recItemCat,
						Format:   recItemFmt,
						Origin:   "real",
						Provider: "cinehd",
						Genres:   []string{"Featured", "HD"},
						Rating:   rating,
						Studio:   "CineHD",
						Quality:  "HD",
						Desc:     strings.TrimSpace(rec.Overview),
						Poster:   "https://image.tmdb.org/t/p/w500" + rec.PosterPath,
						Backdrop: "https://image.tmdb.org/t/p/w1280" + rec.BackdropPath,
						Ambient:  "rgba(229, 9, 20, 0.28)",
						TMDBID:   rec.ID,
						Sources:  BuildCineHDSources(recID, recItemFmt, rec.ID, 1, 1, rTitle, rec.Overview),
					})
				}
			}
		}
		recCh <- out
	}()

	detCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	det, err := metadata.FetchTMDBDetails(detCtx, cfg.TMDBAPIKey, normFmtHint, tmdbID)
	cancel()
	if err != nil || det == nil {
		return MediaItemDTO{}, nil, nil, false
	}
	item := tmdbDetailsToMediaItem(id, det, previewHint)
	seasons := s.buildTMDBSeasonGroups(ctx, id, det)

	var related []MediaItemDTO
	select {
	case related = <-recCh:
	case <-time.After(250 * time.Millisecond):
	}
	if len(related) > 0 && len(item.Genres) > 0 {
		for i := range related {
			related[i].Genres = item.Genres
		}
	}

	if s.Cache != nil {
		if encoded, mErr := json.Marshal(cachedFreeDetailPayload{
			Item:    item,
			Seasons: seasons,
			Related: related,
		}); mErr == nil {
			s.Cache.Set(ctx, cacheKey, string(encoded), 30*time.Minute)
		}
	}
	return item, seasons, related, true
}

// HandleFreeStreamSources resolves the 5 CineHD embed servers for a TMDB movie or TV episode.
// GET /api/v1/free-streams/sources?mediaId=&tmdbId=&title=&format=&season=&episode=&year=
func (s *Server) HandleFreeStreamSources(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	mediaID := strings.TrimSpace(q.Get("mediaId"))
	title := strings.TrimSpace(q.Get("title"))
	format := strings.ToLower(strings.TrimSpace(q.Get("format")))
	tmdbHint, _ := strconv.Atoi(strings.TrimSpace(q.Get("tmdbId")))
	yearHint, _ := strconv.Atoi(strings.TrimSpace(q.Get("year")))
	season, _ := strconv.Atoi(strings.TrimSpace(q.Get("season")))
	episode, _ := strconv.Atoi(strings.TrimSpace(q.Get("episode")))

	if format == "" {
		_, idFormat, _, ok := parseFreeIDParts(mediaID)
		if ok {
			format = idFormat
		} else {
			format = "movie"
		}
	}
	if format == "movies" {
		format = "movie"
	} else if format == "tv" {
		format = "series"
	}

	tmdbID := s.resolveFreeTMDBID(r.Context(), mediaID, format, title, yearHint, tmdbHint)
	if tmdbID <= 0 {
		auth.WriteJSON(w, http.StatusNotFound, map[string]any{
			"ok":    false,
			"error": "tmdb_id_not_found",
		})
		return
	}

	epTitle := title
	epOverview := ""
	cfg := s.EffectiveConfig()
	if format != "movie" && cfg.TMDBAPIKey != "" {
		if season <= 0 {
			season = 1
		}
		if episode <= 0 {
			episode = 1
		}
		epCtx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
		epMap, err := metadata.FetchTMDBSeasonEpisodes(epCtx, cfg.TMDBAPIKey, tmdbID, season)
		cancel()
		if err == nil {
			if epMeta, ok := epMap[episode]; ok {
				if epMeta.EpisodeTitle != "" {
					epTitle = epMeta.EpisodeTitle
				}
				epOverview = epMeta.EpisodeOverview
			}
		}
	}

	sources := BuildCineHDSources(mediaID, format, tmdbID, season, episode, epTitle, epOverview)
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"tmdbId":   tmdbID,
		"format":   format,
		"season":   season,
		"episode":  episode,
		"sources":  sources,
		"provider": "cinehd",
	})
}

// HandleFreeStreamSeason fetches TMDB episode titles, synopses, and CineHD sources for a single TV season tab.
// GET /api/v1/free-streams/season?mediaId=&tmdbId=&title=&season=
func (s *Server) HandleFreeStreamSeason(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	mediaID := strings.TrimSpace(q.Get("mediaId"))
	title := strings.TrimSpace(q.Get("title"))
	tmdbHint, _ := strconv.Atoi(strings.TrimSpace(q.Get("tmdbId")))
	season, _ := strconv.Atoi(strings.TrimSpace(q.Get("season")))
	if season <= 0 {
		season = 1
	}

	tmdbID := s.resolveFreeTMDBID(r.Context(), mediaID, "series", title, 0, tmdbHint)
	if tmdbID <= 0 {
		auth.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "tmdb_id_not_found"})
		return
	}

	cfg := s.EffectiveConfig()
	if cfg.TMDBAPIKey == "" {
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "tmdbId": tmdbID, "season": season, "episodes": []any{}})
		return
	}

	epCtx, cancel := context.WithTimeout(r.Context(), 6*time.Second)
	epMap, err := metadata.FetchTMDBSeasonEpisodes(epCtx, cfg.TMDBAPIKey, tmdbID, season)
	cancel()
	if err != nil {
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "tmdbId": tmdbID, "season": season, "episodes": []any{}})
		return
	}

	maxEp := 0
	for epNum := range epMap {
		if epNum > maxEp {
			maxEp = epNum
		}
	}
	type freeSeasonEpisode struct {
		Season     int              `json:"season"`
		Ep         int              `json:"ep"`
		Title      string           `json:"title"`
		Overview   string           `json:"description,omitempty"`
		Duration   string           `json:"duration"`
		StillURL   string           `json:"stillUrl,omitempty"`
		AirDate    string           `json:"airDate,omitempty"`
		ComingSoon bool             `json:"comingSoon,omitempty"`
		Sources    []MediaSourceDTO `json:"sources"`
	}
	nowUTC := time.Now().UTC()
	episodes := make([]freeSeasonEpisode, 0, len(epMap))
	for epNum := 1; epNum <= maxEp; epNum++ {
		epMeta, ok := epMap[epNum]
		if !ok {
			continue
		}
		epTitle := strings.TrimSpace(epMeta.EpisodeTitle)
		if epTitle == "" {
			epTitle = fmt.Sprintf("Episode %d", epNum)
		}
		airDate := strings.TrimSpace(epMeta.AirDate)
		epComingSoon := IsDateUnreleased(airDate, nowUTC)
		epSources := []MediaSourceDTO{}
		if !epComingSoon {
			epSources = BuildCineHDSources(mediaID, "series", tmdbID, season, epNum, epTitle, epMeta.EpisodeOverview)
		}
		episodes = append(episodes, freeSeasonEpisode{
			Season:     season,
			Ep:         epNum,
			Title:      epTitle,
			Overview:   strings.TrimSpace(epMeta.EpisodeOverview),
			Duration:   "45m",
			StillURL:   epMeta.StillURL,
			AirDate:    airDate,
			ComingSoon: epComingSoon,
			Sources:    epSources,
		})
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"tmdbId":   tmdbID,
		"season":   season,
		"episodes": episodes,
	})
}

// HandleFreeStreamSearch searches TMDB movies and TV series with ready-to-play CineHD servers and pagination.
// GET /api/v1/free-streams/search?q=...&format=movie|series|all&page=1
func (s *Server) HandleFreeStreamSearch(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	formatFilter := strings.TrimSpace(r.URL.Query().Get("format"))
	page, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("page")))
	if page <= 0 {
		page = 1
	}
	if q == "" {
		auth.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":           true,
			"items":        []MediaItemDTO{},
			"page":         page,
			"totalPages":   1,
			"totalResults": 0,
			"hasMore":      false,
		})
		return
	}

	cacheKey := fmt.Sprintf("free:search:v2:%s:%d:%s", strings.ToLower(formatFilter), page, strings.ToLower(q))
	if s.Cache != nil {
		if raw, ok := s.Cache.Get(r.Context(), cacheKey); ok && raw != "" {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(raw))
			return
		}
	}

	cfg := s.EffectiveConfig()
	if cfg.TMDBAPIKey == "" {
		auth.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":           true,
			"items":        []MediaItemDTO{},
			"page":         page,
			"totalPages":   1,
			"totalResults": 0,
			"hasMore":      false,
		})
		return
	}

	searchCtx, cancel := context.WithTimeout(r.Context(), 7*time.Second)
	res, err := metadata.SearchTMDBCatalogPaged(searchCtx, cfg.TMDBAPIKey, q, formatFilter, page, 40)
	cancel()
	if err != nil {
		auth.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":           true,
			"items":        []MediaItemDTO{},
			"page":         page,
			"totalPages":   1,
			"totalResults": 0,
			"hasMore":      false,
		})
		return
	}

	items := make([]MediaItemDTO, 0, len(res.Items))
	for i := range res.Items {
		det := &res.Items[i]
		id := fmt.Sprintf("tmdb_%s_%d", det.Format, det.TMDBID)
		items = append(items, tmdbDetailsToMediaItem(id, det, nil))
	}

	payload, _ := json.Marshal(map[string]any{
		"ok":           true,
		"items":        items,
		"page":         res.Page,
		"totalPages":   res.TotalPages,
		"totalResults": res.TotalResults,
		"hasMore":      res.Page < res.TotalPages,
	})
	if s.Cache != nil && len(items) > 0 {
		s.Cache.Set(r.Context(), cacheKey, string(payload), 15*time.Minute)
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}

// HandleFreeStreamDiscover returns paginated TMDB browse feeds (popular, top_rated, now_playing, action, comedy, drama, africa) for free CineHD playback.
// GET /api/v1/free-streams/discover?format=movie|series&preset=popular&page=1
func (s *Server) HandleFreeStreamDiscover(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	format := strings.ToLower(strings.TrimSpace(q.Get("format")))
	if format != "series" && format != "tv" {
		format = "movie"
	} else {
		format = "series"
	}
	preset := strings.ToLower(strings.TrimSpace(q.Get("preset")))
	if preset == "" {
		preset = "popular"
	}
	page, _ := strconv.Atoi(strings.TrimSpace(q.Get("page")))
	if page <= 0 {
		page = 1
	}

	cacheKey := fmt.Sprintf("free:discover:v2:%s:%s:%d", format, preset, page)
	if s.Cache != nil {
		if raw, ok := s.Cache.Get(r.Context(), cacheKey); ok && raw != "" {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(raw))
			return
		}
	}

	cfg := s.EffectiveConfig()
	if cfg.TMDBAPIKey == "" {
		auth.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":           true,
			"items":        []MediaItemDTO{},
			"page":         page,
			"totalPages":   1,
			"totalResults": 0,
			"hasMore":      false,
		})
		return
	}

	discCtx, cancel := context.WithTimeout(r.Context(), 7*time.Second)
	res, err := metadata.DiscoverTMDBCatalog(discCtx, cfg.TMDBAPIKey, format, preset, page, 36)
	cancel()
	if err != nil {
		auth.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":           true,
			"items":        []MediaItemDTO{},
			"page":         page,
			"totalPages":   1,
			"totalResults": 0,
			"hasMore":      false,
		})
		return
	}

	items := make([]MediaItemDTO, 0, len(res.Items))
	for i := range res.Items {
		det := &res.Items[i]
		id := fmt.Sprintf("tmdb_%s_%d", det.Format, det.TMDBID)
		dto := tmdbDetailsToMediaItem(id, det, nil)
		if !dto.IsComingSoon {
			if preset == "africa" {
				dto.IsAfrican = true
				dto.IsLocalOrigin = true
				dto.Badge = "POPULAR LOCALLY"
			} else if preset == "top_rated" {
				dto.Badge = "TOP RATED • CINEHD"
			} else if preset == "now_playing" {
				if format == "movie" {
					dto.Badge = "IN THEATERS • CINEHD"
				} else {
					dto.Badge = "ON THE AIR • CINEHD"
				}
			} else if preset == "airing_today" {
				dto.Badge = "NEW RELEASE • CINEHD"
			}
		} else if preset == "africa" {
			dto.IsAfrican = true
			dto.IsLocalOrigin = true
		}
		items = append(items, dto)
	}
	deadMap := s.loadCineHDUnavailableMap(r.Context(), format)
	items = applyCineHDDeadTitleFilter(items, deadMap)

	payload, _ := json.Marshal(map[string]any{
		"ok":           true,
		"items":        items,
		"page":         res.Page,
		"totalPages":   res.TotalPages,
		"totalResults": res.TotalResults,
		"hasMore":      res.Page < res.TotalPages,
	})
	if s.Cache != nil && len(items) > 0 {
		s.Cache.Set(r.Context(), cacheKey, string(payload), 20*time.Minute)
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}
