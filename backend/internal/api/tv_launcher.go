package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"streamflix-api/internal/iptv"
	"streamflix-api/internal/metadata"
	"streamflix-api/internal/sportsengine"
)

const (
	tvLauncherCacheKey = "tv:launcher:trending:v2"
	tvLauncherCacheTTL = 10 * time.Minute
	tvLauncherMaxItems = 18
)

type TvLauncherItemDTO struct {
	ID           string `json:"id"`
	Kind         string `json:"kind"` // "sports" | "live_tv" | "movie" | "series"
	Title        string `json:"title"`
	Subtitle     string `json:"subtitle,omitempty"`
	Description  string `json:"description,omitempty"`
	ImageURL     string `json:"imageUrl"`
	DeepLinkPath string `json:"deepLinkPath"`
	Year         int    `json:"year,omitempty"`
	Rating       string `json:"rating,omitempty"`
	IsLive       bool   `json:"isLive,omitempty"`
}

func normalizeLauncherTitleKey(title string) string {
	return strings.ToLower(strings.Join(strings.Fields(strings.TrimSpace(title)), " "))
}

// composeTvLauncherFeed prioritizes football in the leading slots (at least 3 when available, up to 5
// when live/major fixtures are active) and interleaves Live & Upcoming Today (Live TV), trending movies,
// and trending series into remaining slots without duplicating titles.
func composeTvLauncherFeed(
	football []TvLauncherItemDTO,
	liveTv []TvLauncherItemDTO,
	movies []TvLauncherItemDTO,
	series []TvLauncherItemDTO,
	maxTotal int,
) []TvLauncherItemDTO {
	if maxTotal <= 0 {
		maxTotal = tvLauncherMaxItems
	}
	seenIDs := make(map[string]bool, maxTotal)
	seenTitles := make(map[string]bool, maxTotal)
	out := make([]TvLauncherItemDTO, 0, maxTotal)

	appendUnique := func(it TvLauncherItemDTO) bool {
		if it.ID == "" || it.Title == "" || it.ImageURL == "" || seenIDs[it.ID] {
			return false
		}
		tKey := normalizeLauncherTitleKey(it.Title)
		if tKey != "" && seenTitles[tKey] {
			return false
		}
		seenIDs[it.ID] = true
		if tKey != "" {
			seenTitles[tKey] = true
		}
		out = append(out, it)
		return true
	}

	// Prioritize football at the front (at least 3 when 3+ exist, up to 5 if live/EPL/UCL fixtures)
	footballCap := 3
	if len(football) > 3 {
		extraMajor := 0
		for i := 3; i < len(football) && extraMajor < 2; i++ {
			ratingUp := strings.ToUpper(football[i].Rating)
			if football[i].IsLive || strings.Contains(ratingUp, "EPL") || strings.Contains(ratingUp, "UCL") {
				extraMajor++
			}
		}
		footballCap += extraMajor
	}
	for _, f := range football {
		if len(out) >= footballCap || len(out) >= maxTotal {
			break
		}
		appendUnique(f)
	}

	li, mi, si := 0, 0, 0
	liveAdded := 0
	const maxLiveTvCards = 5
	for len(out) < maxTotal && ((li < len(liveTv) && liveAdded < maxLiveTvCards) || mi < len(movies) || si < len(series)) {
		for li < len(liveTv) && liveAdded < maxLiveTvCards {
			added := appendUnique(liveTv[li])
			li++
			if added {
				liveAdded++
				break
			}
		}
		if len(out) >= maxTotal {
			break
		}
		if mi < len(movies) {
			appendUnique(movies[mi])
			mi++
		}
		if len(out) >= maxTotal {
			break
		}
		if si < len(series) {
			appendUnique(series[si])
			si++
		}
	}

	for _, f := range football {
		if len(out) >= maxTotal {
			break
		}
		appendUnique(f)
	}
	return out
}

func collectFootballLauncherItems(rep sportsengine.ReplaysResponse) []TvLauncherItemDTO {
	var ranked []struct {
		score int
		item  TvLauncherItemDTO
	}
	seen := make(map[string]bool)

	addFixture := func(fx sportsengine.MatchFixture) {
		if fx.ID == "" || fx.Title == "" || seen[fx.ID] {
			return
		}
		img := firstNonEmptyString(fx.CoverURL, fx.HomeLogo, fx.CompetitionLogo)
		if !strings.HasPrefix(img, "http") {
			return
		}
		seen[fx.ID] = true
		badge := "FOOTBALL"
		score := fx.PriorityScore
		if fx.IsLive {
			badge = "LIVE FOOTBALL"
			score += 500
		} else if fx.IsEPL {
			badge = "EPL"
			score += 200
		} else if fx.IsUCL {
			badge = "UCL"
			score += 180
		}
		sub := strings.TrimSpace(fx.Competition)
		if fx.StatusText != "" {
			if sub != "" {
				sub += " • " + fx.StatusText
			} else {
				sub = fx.StatusText
			}
		}
		ranked = append(ranked, struct {
			score int
			item  TvLauncherItemDTO
		}{
			score: score,
			item: TvLauncherItemDTO{
				ID:           "sport:" + fx.ID,
				Kind:         "sports",
				Title:        fx.Title,
				Subtitle:     sub,
				Description:  sub,
				ImageURL:     img,
				DeepLinkPath: "/sports",
				Rating:       badge,
				IsLive:       fx.IsLive,
			},
		})
	}

	for _, fx := range rep.Fixtures {
		addFixture(fx)
	}
	for _, fx := range rep.UpcomingFixtures {
		addFixture(fx)
	}

	sort.SliceStable(ranked, func(i, j int) bool {
		return ranked[i].score > ranked[j].score
	})

	out := make([]TvLauncherItemDTO, 0, len(ranked)+len(rep.Replays))
	for _, entry := range ranked {
		out = append(out, entry.item)
	}

	if len(out) < 3 {
		for _, r := range rep.Replays {
			if len(out) >= 5 {
				break
			}
			if r.ID == "" || r.Title == "" || seen[r.ID] {
				continue
			}
			img := firstNonEmptyString(r.CoverURL, r.HomeLogo, r.CompetitionLogo)
			if !strings.HasPrefix(img, "http") {
				continue
			}
			seen[r.ID] = true
			sub := strings.TrimSpace(r.League)
			if r.DateLabel != "" {
				if sub != "" {
					sub += " • " + r.DateLabel
				} else {
					sub = r.DateLabel
				}
			}
			out = append(out, TvLauncherItemDTO{
				ID:           "replay:" + r.ID,
				Kind:         "sports",
				Title:        r.Title,
				Subtitle:     sub,
				Description:  sub,
				ImageURL:     img,
				DeepLinkPath: "/sports",
				Rating:       "MATCH REPLAY",
			})
		}
	}

	if len(out) < 3 {
		for _, h := range rep.Highlights {
			if len(out) >= 5 {
				break
			}
			if h.ID == "" || h.Title == "" || seen[h.ID] {
				continue
			}
			img := firstNonEmptyString(h.Thumbnail, h.HomeLogo, h.CompetitionLogo)
			if !strings.HasPrefix(img, "http") {
				continue
			}
			seen[h.ID] = true
			out = append(out, TvLauncherItemDTO{
				ID:           "hl:" + h.ID,
				Kind:         "sports",
				Title:        h.Title,
				Subtitle:     firstNonEmptyString(h.League, h.Channel, "Football Highlights"),
				Description:  h.DateLabel,
				ImageURL:     img,
				DeepLinkPath: "/sports",
				Rating:       "HIGHLIGHTS",
			})
		}
	}
	return out
}

func (s *Server) collectLiveTvLauncherItems(ctx context.Context) []TvLauncherItemDTO {
	if s.Pool == nil {
		return nil
	}
	chs, err := iptv.ListChannelsWithSearch(ctx, s.Pool, "", "", "", 100, 0)
	if err != nil {
		return nil
	}
	chs = enrichAndInjectPublicTrackedChannels(chs, "", "")
	epgRows, _ := iptv.BuildEPG(ctx, s.Pool, "")
	slotsByID := make(map[string][]iptv.EPGSlotDTO, len(epgRows))
	for _, row := range epgRows {
		slotsByID[row.Channel.ID] = row.Slots
	}
	candidates := make([]iptv.ChannelMatchCandidate, 0, len(chs))
	for _, ch := range chs {
		candidates = append(candidates, iptv.ChannelMatchCandidate{
			ID:              ch.ID,
			Name:            ch.Name,
			Category:        ch.Category,
			LogoURL:         ch.LogoURL,
			StreamURL:       ch.StreamURL,
			SourceType:      ch.SourceType,
			NowPlaying:      ch.NowPlaying,
			Tracked:         ch.Tracked,
			PopularityScore: ch.PopularityScore,
			TrackGroup:      ch.TrackGroup,
			Slots:           slotsByID[ch.ID],
		})
	}
	if len(candidates) == 0 {
		return nil
	}
	snap := iptv.GetChartsAndSportsSnapshot(ctx)
	upcoming := iptv.MatchChartsAndSportsToChannels(candidates, snap, nil, time.Now().UTC())
	out := make([]TvLauncherItemDTO, 0, len(upcoming))
	for _, it := range upcoming {
		if len(out) >= 8 {
			break
		}
		img := firstNonEmptyString(it.Backdrop, it.PosterURL, it.ChannelLogoURL)
		if !strings.HasPrefix(img, "http") || it.Title == "" {
			continue
		}
		sub := strings.TrimSpace(it.ChannelName)
		if it.TimeLabel != "" {
			if sub != "" {
				sub += " • " + it.TimeLabel
			} else {
				sub = it.TimeLabel
			}
		}
		badge := strings.TrimSpace(it.SourceBadge)
		if it.IsLiveNow {
			badge = "LIVE TV"
		} else if badge == "" {
			badge = "UPCOMING TV"
		}
		out = append(out, TvLauncherItemDTO{
			ID:           "livetv:" + it.ID,
			Kind:         "live_tv",
			Title:        it.Title,
			Subtitle:     sub,
			Description:  firstNonEmptyString(it.Description, it.Subtitle, sub),
			ImageURL:     img,
			DeepLinkPath: "/live-tv",
			Rating:       badge,
			IsLive:       it.IsLiveNow,
		})
	}
	return out
}

func buildTitleDeepLink(item MediaItemDTO) string {
	q := url.Values{}
	if item.TMDBID > 0 {
		q.Set("tmdbId", fmt.Sprintf("%d", item.TMDBID))
	}
	if item.Title != "" {
		q.Set("title", item.Title)
	}
	if item.Format != "" {
		q.Set("format", item.Format)
	}
	q.Set("autoplay", "1")
	return fmt.Sprintf("/title/%s?%s", url.PathEscape(item.ID), q.Encode())
}

// HandleTvLauncherTrending returns a lightweight, cached home-screen feed for the Android TV Launcher
// ("Trending on StreamOS"), prioritizing live/upcoming football in the leading 2-3+ slots and
// including Live & Upcoming Today from Live TV alongside trending movies and series.
// GET /api/v1/tv-launcher/trending
func (s *Server) HandleTvLauncherTrending(w http.ResponseWriter, r *http.Request) {
	if s.Cache != nil {
		if raw, ok := s.Cache.Get(r.Context(), tvLauncherCacheKey); ok && raw != "" {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(raw))
			return
		}
	}

	ctx, cancel := context.WithTimeout(r.Context(), 6*time.Second)
	defer cancel()

	cfg := s.EffectiveConfig()
	sportsCh := make(chan []TvLauncherItemDTO, 1)
	liveTvCh := make(chan []TvLauncherItemDTO, 1)
	moviesCh := make(chan []TvLauncherItemDTO, 1)
	seriesCh := make(chan []TvLauncherItemDTO, 1)

	go func() {
		if s.SportsEngine == nil {
			sportsCh <- nil
			return
		}
		rep := s.ensureSportsEngine().LoadReplays(ctx, false)
		sportsCh <- collectFootballLauncherItems(rep)
	}()

	go func() {
		liveTvCh <- s.collectLiveTvLauncherItems(ctx)
	}()

	discoverKind := func(format string) []TvLauncherItemDTO {
		if strings.TrimSpace(cfg.TMDBAPIKey) == "" {
			return nil
		}
		res, err := metadata.DiscoverTMDBCatalog(ctx, cfg.TMDBAPIKey, format, "popular", 1, 14)
		if err != nil || len(res.Items) == 0 {
			return nil
		}
		rawItems := make([]MediaItemDTO, 0, len(res.Items))
		for i := range res.Items {
			det := &res.Items[i]
			id := fmt.Sprintf("tmdb_%s_%d", det.Format, det.TMDBID)
			dto := tmdbDetailsToMediaItem(id, det, nil)
			if dto.IsComingSoon {
				continue
			}
			rawItems = append(rawItems, dto)
		}
		filtered := applyCineHDDeadTitleFilter(rawItems, s.loadCineHDUnavailableMap(ctx, format))
		out := make([]TvLauncherItemDTO, 0, len(filtered))
		for _, item := range filtered {
			img := firstNonEmptyString(item.Backdrop, item.Poster)
			if !strings.HasPrefix(img, "http") {
				continue
			}
			out = append(out, TvLauncherItemDTO{
				ID:           item.ID,
				Kind:         format,
				Title:        item.Title,
				Subtitle:     strings.Join(item.Genres, " • "),
				Description:  item.Desc,
				ImageURL:     img,
				DeepLinkPath: buildTitleDeepLink(item),
				Year:         item.Year,
				Rating:       item.Rating,
			})
		}
		return out
	}

	go func() {
		moviesCh <- discoverKind("movie")
	}()
	go func() {
		seriesCh <- discoverKind("series")
	}()

	football := <-sportsCh
	liveTv := <-liveTvCh
	movies := <-moviesCh
	series := <-seriesCh

	if len(movies) == 0 && len(series) == 0 && s.Pool != nil {
		rows, err := s.Pool.Query(ctx, `
			SELECT id, title, format, description, poster_url, backdrop_url, year, rating, COALESCE(tmdb_id, 0)
			FROM media_items
			WHERE is_active = TRUE AND admin_disabled = FALSE AND COALESCE(availability_status, 'available') <> 'coming_soon'
			ORDER BY trending_score DESC
			LIMIT 20
		`)
		if err == nil {
			defer rows.Close()
			for rows.Next() {
				var it MediaItemDTO
				if rows.Scan(&it.ID, &it.Title, &it.Format, &it.Desc, &it.Poster, &it.Backdrop, &it.Year, &it.Rating, &it.TMDBID) == nil {
					img := firstNonEmptyString(it.Backdrop, it.Poster)
					if !strings.HasPrefix(img, "http") {
						continue
					}
					kind := "series"
					if it.Format == "movie" {
						kind = "movie"
					}
					card := TvLauncherItemDTO{
						ID:           it.ID,
						Kind:         kind,
						Title:        it.Title,
						Description:  it.Desc,
						ImageURL:     img,
						DeepLinkPath: buildTitleDeepLink(it),
						Year:         it.Year,
						Rating:       it.Rating,
					}
					if kind == "movie" {
						movies = append(movies, card)
					} else {
						series = append(series, card)
					}
				}
			}
		}
	}

	items := composeTvLauncherFeed(football, liveTv, movies, series, tvLauncherMaxItems)
	payload, _ := json.Marshal(map[string]any{
		"ok":           true,
		"channelTitle": "Trending on StreamOS",
		"items":        items,
	})
	if s.Cache != nil && len(items) > 0 {
		s.Cache.Set(ctx, tvLauncherCacheKey, string(payload), tvLauncherCacheTTL)
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}
