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

	"streamflix-api/internal/auth"
	"streamflix-api/internal/iptv"
	"streamflix-api/internal/metadata"
	"streamflix-api/internal/sportsengine"
)

const (
	tvLauncherCacheKey       = "tv:launcher:trending:v9"
	tvLauncherChannelTitle   = "On TV & Football • Live, Upcoming & Replays"
	tvLauncherCacheTTL       = 5 * time.Minute
	tvLauncherMaxItems       = 18
	tvLauncherWatchNextLimit = 10
	tvLauncherMyListLimit    = 12
	tvLauncherMaxSportsAge   = 48 * time.Hour
	tvLauncherMaxFutureSkew  = 6 * time.Hour
)

type TvLauncherItemDTO struct {
	ID              string `json:"id"`
	Kind            string `json:"kind"` // "sports" | "live_tv" | "movie" | "series"
	Title           string `json:"title"`
	Subtitle        string `json:"subtitle,omitempty"`
	Description     string `json:"description,omitempty"`
	ImageURL        string `json:"imageUrl"`
	ChannelLogo     string `json:"channelLogo,omitempty"`
	HomeLogo        string `json:"homeLogo,omitempty"`
	AwayLogo        string `json:"awayLogo,omitempty"`
	CompetitionLogo string `json:"competitionLogo,omitempty"`
	DeepLinkPath    string `json:"deepLinkPath"`
	Year            int    `json:"year,omitempty"`
	Rating          string `json:"rating,omitempty"`
	IsLive          bool   `json:"isLive,omitempty"`
	StartTimeMs     int64  `json:"startTimeMs,omitempty"`
	EndTimeMs       int64  `json:"endTimeMs,omitempty"`
}

func normalizeLauncherTitleKey(title string) string {
	return strings.ToLower(strings.Join(strings.Fields(strings.TrimSpace(title)), " "))
}

// composeOnTvAndFootballFeed populates the Android TV Preview Channel
// ("On TV & Football • Live, Upcoming & Replays") prioritizing live/upcoming football ONLY
// when games are available, followed by Live & Upcoming TV shows and Shows/Entertainment.
// Football highlights and replays are strictly low-priority tail filler (capped at 2 each).
func composeOnTvAndFootballFeed(
	fixtures []TvLauncherItemDTO,
	liveTv []TvLauncherItemDTO,
	entertainment []TvLauncherItemDTO,
	replays []TvLauncherItemDTO,
	highlights []TvLauncherItemDTO,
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

	// 1. Prioritize live/upcoming football at the front (3 slots, up to 5 if live/EPL/UCL) ONLY when games exist
	if len(fixtures) > 0 {
		fixtureCap := 3
		if len(fixtures) > 3 {
			extraMajor := 0
			for i := 3; i < len(fixtures) && extraMajor < 2; i++ {
				ratingUp := strings.ToUpper(fixtures[i].Rating)
				if fixtures[i].IsLive || strings.Contains(ratingUp, "EPL") || strings.Contains(ratingUp, "UCL") {
					extraMajor++
				}
			}
			fixtureCap += extraMajor
		}
		for _, f := range fixtures {
			if len(out) >= fixtureCap || len(out) >= maxTotal {
				break
			}
			appendUnique(f)
		}
	}

	// 2. Live & Upcoming TV shows immediately after active games (or slot 0 when no games are available)
	for _, lv := range liveTv {
		if len(out) >= maxTotal {
			break
		}
		appendUnique(lv)
	}

	// 3. Shows & Entertainment (series + movies) take priority over replays/highlights
	for _, ent := range entertainment {
		if len(out) >= maxTotal {
			break
		}
		appendUnique(ent)
	}

	// 4. Any remaining upcoming football fixtures beyond the leading cap
	for _, f := range fixtures {
		if len(out) >= maxTotal {
			break
		}
		appendUnique(f)
	}

	// 5. Football highlights & replays ONLY as low-priority tail filler (max 2 each)
	addedHighlights := 0
	for _, h := range highlights {
		if len(out) >= maxTotal || addedHighlights >= 2 {
			break
		}
		if appendUnique(h) {
			addedHighlights++
		}
	}
	addedReplays := 0
	for _, r := range replays {
		if len(out) >= maxTotal || addedReplays >= 2 {
			break
		}
		if appendUnique(r) {
			addedReplays++
		}
	}
	return out
}

// composeWatchNextTrendingFeed interleaves trending movies and series for the Android TV Watch Next row.
func composeWatchNextTrendingFeed(movies []TvLauncherItemDTO, series []TvLauncherItemDTO, maxTotal int) []TvLauncherItemDTO {
	if maxTotal <= 0 {
		maxTotal = tvLauncherWatchNextLimit
	}
	seenIDs := make(map[string]bool, maxTotal)
	seenTitles := make(map[string]bool, maxTotal)
	out := make([]TvLauncherItemDTO, 0, maxTotal)

	appendUnique := func(it TvLauncherItemDTO) {
		if len(out) >= maxTotal || it.ID == "" || it.Title == "" || it.ImageURL == "" || seenIDs[it.ID] {
			return
		}
		tKey := normalizeLauncherTitleKey(it.Title)
		if tKey != "" && seenTitles[tKey] {
			return
		}
		seenIDs[it.ID] = true
		if tKey != "" {
			seenTitles[tKey] = true
		}
		out = append(out, it)
	}

	mi, si := 0, 0
	for len(out) < maxTotal && (mi < len(movies) || si < len(series)) {
		if mi < len(movies) {
			appendUnique(movies[mi])
			mi++
		}
		if si < len(series) {
			appendUnique(series[si])
			si++
		}
	}
	return out
}

func buildSportsDeepLink(paramKey, id, title string) string {
	q := url.Values{}
	q.Set("autoplay", "1")
	if id != "" {
		q.Set(paramKey, id)
	}
	if title != "" {
		q.Set("title", title)
	}
	return "/sports?" + q.Encode()
}

func buildLiveTvDeepLink(channelID, channelName, title string) string {
	q := url.Values{}
	q.Set("autoplay", "1")
	if channelID != "" {
		q.Set("channelId", channelID)
	}
	if channelName != "" {
		q.Set("channelName", channelName)
	}
	if title != "" {
		q.Set("title", title)
	}
	return "/live-tv?" + q.Encode()
}

func isFreshLauncherReplay(r sportsengine.MatchReplay, now time.Time) (bool, int64) {
	if r.DaysAgo >= 2 || r.DaysAgo < 0 {
		return false, 0
	}
	if rawDate := strings.TrimSpace(r.MatchDate); rawDate != "" {
		if t, err := time.Parse("2006-01-02", rawDate); err == nil {
			age := now.Sub(t.UTC())
			if age >= tvLauncherMaxSportsAge || age < -tvLauncherMaxFutureSkew {
				return false, 0
			}
			return true, t.UTC().Add(tvLauncherMaxSportsAge).UnixMilli()
		}
		if t, err := time.Parse(time.RFC3339, rawDate); err == nil {
			age := now.Sub(t.UTC())
			if age >= tvLauncherMaxSportsAge || age < -tvLauncherMaxFutureSkew {
				return false, 0
			}
			return true, t.UTC().Add(tvLauncherMaxSportsAge).UnixMilli()
		}
	}
	if r.DaysAgo == 0 || r.DaysAgo == 1 {
		return true, now.Add(time.Duration(2-r.DaysAgo) * 24 * time.Hour).UnixMilli()
	}
	return false, 0
}

func isFreshLauncherHighlight(h sportsengine.MatchHighlight, now time.Time) (bool, int64) {
	if rawPub := strings.TrimSpace(h.PublishedAt); rawPub != "" {
		if t, err := time.Parse(time.RFC3339, rawPub); err == nil {
			age := now.Sub(t.UTC())
			if age >= tvLauncherMaxSportsAge || age < -tvLauncherMaxFutureSkew {
				return false, 0
			}
			return true, t.UTC().Add(tvLauncherMaxSportsAge).UnixMilli()
		}
	}
	if h.DaysAgo >= 2 || h.DaysAgo < 0 {
		return false, 0
	}
	if h.DaysAgo == 0 || h.DaysAgo == 1 {
		return true, now.Add(time.Duration(2-h.DaysAgo) * 24 * time.Hour).UnixMilli()
	}
	return false, 0
}

func filterLauncherByEnabledPages(
	items []TvLauncherItemDTO,
	watchNext []TvLauncherItemDTO,
	enabledPages []string,
) ([]TvLauncherItemDTO, []TvLauncherItemDTO) {
	if len(enabledPages) == 0 {
		return items, watchNext
	}
	enabled := make(map[string]bool, len(enabledPages))
	for _, p := range enabledPages {
		enabled[strings.ToLower(strings.TrimSpace(p))] = true
	}
	if len(enabled) == 0 {
		return items, watchNext
	}
	filterItem := func(it TvLauncherItemDTO, isWatchNext bool) bool {
		switch strings.ToLower(strings.TrimSpace(it.Kind)) {
		case "sports":
			return enabled["sports"]
		case "live_tv":
			return enabled["channels"]
		case "movie":
			if isWatchNext {
				return enabled["movies"]
			}
			return enabled["movies"] || enabled["channels"] || enabled["series"]
		case "series":
			if isWatchNext {
				return enabled["series"]
			}
			return enabled["series"] || enabled["channels"] || enabled["movies"]
		case "anime":
			return enabled["anime"]
		default:
			return true
		}
	}
	outItems := make([]TvLauncherItemDTO, 0, len(items))
	for _, it := range items {
		if filterItem(it, false) {
			outItems = append(outItems, it)
		}
	}
	outWatchNext := make([]TvLauncherItemDTO, 0, len(watchNext))
	for _, it := range watchNext {
		if filterItem(it, true) {
			outWatchNext = append(outWatchNext, it)
		}
	}
	return outItems, outWatchNext
}

func (s *Server) loadUserEnabledPages(ctx context.Context, userID string) []string {
	if s.Pool == nil || strings.TrimSpace(userID) == "" {
		return nil
	}
	var rawJSON []byte
	if err := s.Pool.QueryRow(ctx, `SELECT prefs_json FROM user_preferences WHERE user_id = $1::uuid`, userID).Scan(&rawJSON); err != nil || len(rawJSON) == 0 {
		return nil
	}
	var prefs UserPreferencesDTO
	if err := json.Unmarshal(rawJSON, &prefs); err != nil {
		return nil
	}
	if len(prefs.EnabledPages) == 0 {
		return nil
	}
	return prefs.EnabledPages
}

func isEndedFixtureStatus(status string) bool {
	s := strings.ToUpper(strings.TrimSpace(status))
	return s == "FT" || s == "AET" || s == "PEN" || s == "ENDED" || s == "FINISHED" ||
		strings.Contains(s, "FULL TIME") || strings.Contains(s, "FULL-TIME")
}

func collectSportsLauncherSlices(rep sportsengine.ReplaysResponse) (fixtures []TvLauncherItemDTO, replays []TvLauncherItemDTO, highlights []TvLauncherItemDTO) {
	now := time.Now().UTC()
	var ranked []struct {
		score int
		item  TvLauncherItemDTO
	}
	seen := make(map[string]bool)

	addFixture := func(fx sportsengine.MatchFixture) {
		if fx.ID == "" || fx.Title == "" || seen[fx.ID] {
			return
		}
		if !sportsengine.IsMajorEuropeanCompetition(fx.CompetitionID, fx.Competition) {
			return
		}
		if !fx.IsLive && isEndedFixtureStatus(fx.StatusText) {
			return
		}
		var startMs, endMs int64
		if rawKick := strings.TrimSpace(fx.KickoffISO); rawKick != "" {
			if kickoff, err := time.Parse(time.RFC3339, rawKick); err == nil {
				if !fx.IsLive && kickoff.Add(120*time.Minute).Before(now) {
					return
				}
				startMs = kickoff.UnixMilli()
				endMs = kickoff.Add(115 * time.Minute).UnixMilli()
			}
		}
		img := firstNonEmptyString(fx.CoverURL, "/static/football-poster.jpg")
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
				ID:              "sport:" + fx.ID,
				Kind:            "sports",
				Title:           fx.Title,
				Subtitle:        sub,
				Description:     sub,
				ImageURL:        img,
				HomeLogo:        strings.TrimSpace(fx.HomeLogo),
				AwayLogo:        strings.TrimSpace(fx.AwayLogo),
				CompetitionLogo: strings.TrimSpace(fx.CompetitionLogo),
				DeepLinkPath:    buildSportsDeepLink("fixtureId", fx.ID, fx.Title),
				Rating:          badge,
				IsLive:          fx.IsLive,
				StartTimeMs:     startMs,
				EndTimeMs:       endMs,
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

	fixtures = make([]TvLauncherItemDTO, 0, len(ranked))
	for _, entry := range ranked {
		fixtures = append(fixtures, entry.item)
	}

	for _, r := range rep.Replays {
		if len(replays) >= 5 {
			break
		}
		if r.ID == "" || r.Title == "" || seen[r.ID] {
			continue
		}
		fresh, expiryMs := isFreshLauncherReplay(r, now)
		if !fresh {
			continue
		}
		img := firstNonEmptyString(r.CoverURL, "/static/football-poster.jpg")
		seen[r.ID] = true
		sub := strings.TrimSpace(r.League)
		if r.DateLabel != "" {
			if sub != "" {
				sub += " • " + r.DateLabel
			} else {
				sub = r.DateLabel
			}
		}
		replays = append(replays, TvLauncherItemDTO{
			ID:              "replay:" + r.ID,
			Kind:            "sports",
			Title:           r.Title,
			Subtitle:        sub,
			Description:     sub,
			ImageURL:        img,
			HomeLogo:        strings.TrimSpace(r.HomeLogo),
			AwayLogo:        strings.TrimSpace(r.AwayLogo),
			CompetitionLogo: strings.TrimSpace(r.CompetitionLogo),
			DeepLinkPath:    buildSportsDeepLink("replayId", r.ID, r.Title),
			Rating:          "MATCH REPLAY",
			EndTimeMs:       expiryMs,
		})
	}

	for _, h := range rep.Highlights {
		if len(highlights) >= 4 {
			break
		}
		if h.ID == "" || h.Title == "" || seen[h.ID] {
			continue
		}
		fresh, expiryMs := isFreshLauncherHighlight(h, now)
		if !fresh {
			continue
		}
		img := firstNonEmptyString(h.Thumbnail, "/static/football-poster.jpg")
		seen[h.ID] = true
		highlights = append(highlights, TvLauncherItemDTO{
			ID:              "hl:" + h.ID,
			Kind:            "sports",
			Title:           h.Title,
			Subtitle:        firstNonEmptyString(h.League, h.Channel, "Football Highlights"),
			Description:     h.DateLabel,
			ImageURL:        img,
			HomeLogo:        strings.TrimSpace(h.HomeLogo),
			AwayLogo:        strings.TrimSpace(h.AwayLogo),
			CompetitionLogo: strings.TrimSpace(h.CompetitionLogo),
			DeepLinkPath:    buildSportsDeepLink("highlightId", h.ID, h.Title),
			Rating:          "HIGHLIGHTS",
			EndTimeMs:       expiryMs,
		})
	}
	return fixtures, replays, highlights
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
	now := time.Now().UTC()
	upcoming := iptv.MatchChartsAndSportsToChannels(candidates, snap, nil, now)
	if len(upcoming) > 0 {
		iptv.EnrichPopularUpcomingArtwork(ctx, upcoming, s.EffectiveConfig().TMDBAPIKey)
	}
	withRealArt := make([]TvLauncherItemDTO, 0, len(upcoming))
	withoutRealArt := make([]TvLauncherItemDTO, 0, len(upcoming))
	for _, it := range upcoming {
		if iptv.IsNonEnglishChannel(it.ChannelName, it.Category, it.Title) {
			continue
		}
		titleLow := strings.ToLower(strings.TrimSpace(it.Title))
		if strings.Contains(titleLow, "full match replay") || strings.Contains(titleLow, "match replay") || strings.Contains(titleLow, "highlights") {
			continue
		}
		var startMs, endMs int64
		if rawStart := strings.TrimSpace(it.StartTime); rawStart != "" {
			if t, err := time.Parse(time.RFC3339, rawStart); err == nil {
				startMs = t.UnixMilli()
			}
		}
		if rawEnd := strings.TrimSpace(it.EndTime); rawEnd != "" {
			if t, err := time.Parse(time.RFC3339, rawEnd); err == nil {
				if t.Before(now) {
					continue
				}
				endMs = t.UnixMilli()
			}
		}
		chLogo := strings.TrimSpace(it.ChannelLogoURL)
		realArt := ""
		if b := strings.TrimSpace(it.Backdrop); strings.HasPrefix(b, "http") && b != chLogo {
			realArt = b
		} else if p := strings.TrimSpace(it.PosterURL); strings.HasPrefix(p, "http") && p != chLogo {
			realArt = p
		}
		img := realArt
		if img == "" {
			img = chLogo
		}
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
		dto := TvLauncherItemDTO{
			ID:           "livetv:" + it.ID,
			Kind:         "live_tv",
			Title:        it.Title,
			Subtitle:     sub,
			Description:  firstNonEmptyString(it.Description, it.Subtitle, sub),
			ImageURL:     img,
			ChannelLogo:  chLogo,
			DeepLinkPath: buildLiveTvDeepLink(it.ChannelID, it.ChannelName, it.Title),
			Rating:       badge,
			IsLive:       it.IsLiveNow,
			StartTimeMs:  startMs,
			EndTimeMs:    endMs,
		}
		if realArt != "" {
			withRealArt = append(withRealArt, dto)
		} else {
			withoutRealArt = append(withoutRealArt, dto)
		}
	}
	out := make([]TvLauncherItemDTO, 0, 8)
	for _, it := range withRealArt {
		if len(out) >= 8 {
			break
		}
		out = append(out, it)
	}
	for _, it := range withoutRealArt {
		if len(out) >= 4 || len(out) >= 8 {
			break
		}
		out = append(out, it)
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

type tvLauncherPublicCachePayload struct {
	Items             []TvLauncherItemDTO `json:"items"`
	WatchNextTrending []TvLauncherItemDTO `json:"watchNextTrending"`
}

func (s *Server) loadUserCompletedIDs(ctx context.Context, userID string) map[string]bool {
	out := make(map[string]bool)
	if s.Pool == nil || strings.TrimSpace(userID) == "" {
		return out
	}
	rows, err := s.Pool.Query(ctx, `SELECT media_item_id FROM watch_history WHERE user_id::text = $1 AND completed = TRUE`, userID)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil && id != "" {
			out[id] = true
		}
	}
	return out
}

func (s *Server) loadUserMyListLauncherItems(ctx context.Context, userID string, completed map[string]bool) []TvLauncherItemDTO {
	if s.Pool == nil || strings.TrimSpace(userID) == "" {
		return nil
	}
	myListIDs, _, listItems, err := s.loadUserLists(ctx, userID, true)
	if err != nil || len(myListIDs) == 0 || len(listItems) == 0 {
		return nil
	}
	byID := make(map[string]MediaItemDTO, len(listItems))
	for _, it := range listItems {
		byID[it.ID] = it
	}
	out := make([]TvLauncherItemDTO, 0, tvLauncherMyListLimit)
	for _, id := range myListIDs {
		if len(out) >= tvLauncherMyListLimit {
			break
		}
		if completed[id] {
			continue
		}
		it, ok := byID[id]
		if !ok {
			continue
		}
		img := firstNonEmptyString(it.Backdrop, it.Poster)
		if !strings.HasPrefix(img, "http") || it.Title == "" {
			continue
		}
		kind := "series"
		if it.Format == "movie" {
			kind = "movie"
		}
		subtitle := strings.Join(it.Genres, " • ")
		desc := strings.TrimSpace(it.Desc)
		if desc == "" {
			desc = subtitle
		}
		out = append(out, TvLauncherItemDTO{
			ID:           it.ID,
			Kind:         kind,
			Title:        it.Title,
			Subtitle:     subtitle,
			Description:  desc,
			ImageURL:     img,
			DeepLinkPath: buildTitleDeepLink(it),
			Year:         it.Year,
			Rating:       firstNonEmptyString(it.Rating, "MY LIST"),
		})
	}
	return out
}

func dedupeWatchNextAgainstMyList(trending []TvLauncherItemDTO, myList []TvLauncherItemDTO) []TvLauncherItemDTO {
	if len(trending) == 0 || len(myList) == 0 {
		return trending
	}
	seenIDs := make(map[string]bool, len(myList))
	seenTitles := make(map[string]bool, len(myList))
	for _, it := range myList {
		if it.ID != "" {
			seenIDs[it.ID] = true
		}
		if tKey := normalizeLauncherTitleKey(it.Title); tKey != "" {
			seenTitles[tKey] = true
		}
	}
	out := make([]TvLauncherItemDTO, 0, len(trending))
	for _, it := range trending {
		if it.ID != "" && seenIDs[it.ID] {
			continue
		}
		if tKey := normalizeLauncherTitleKey(it.Title); tKey != "" && seenTitles[tKey] {
			continue
		}
		out = append(out, it)
	}
	return out
}

func filterLauncherCompleted(items []TvLauncherItemDTO, completed map[string]bool) []TvLauncherItemDTO {
	if len(completed) == 0 || len(items) == 0 {
		return items
	}
	out := make([]TvLauncherItemDTO, 0, len(items))
	for _, it := range items {
		if completed[it.ID] {
			continue
		}
		out = append(out, it)
	}
	return out
}

// HandleTvLauncherTrending returns a lightweight, cached home-screen feed for the Android TV Launcher:
// - Preview channel ("On TV & Football • Live, Upcoming & Replays") with live/upcoming football, Live TV, replays & highlights
// - watchNextTrending (trending movies & series)
// - watchNextMyList (authenticated user's uncompleted My List items)
// GET /api/v1/tv-launcher/trending
func (s *Server) HandleTvLauncherTrending(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 6*time.Second)
	defer cancel()

	var pub tvLauncherPublicCachePayload
	cacheHit := false
	if s.Cache != nil {
		if raw, ok := s.Cache.Get(ctx, tvLauncherCacheKey); ok && raw != "" {
			if err := json.Unmarshal([]byte(raw), &pub); err == nil {
				cacheHit = true
			}
		}
	}

	if !cacheHit {
		cfg := s.EffectiveConfig()
		type sportsSliceResult struct {
			fixtures   []TvLauncherItemDTO
			replays    []TvLauncherItemDTO
			highlights []TvLauncherItemDTO
		}
		sportsCh := make(chan sportsSliceResult, 1)
		liveTvCh := make(chan []TvLauncherItemDTO, 1)
		moviesCh := make(chan []TvLauncherItemDTO, 1)
		seriesCh := make(chan []TvLauncherItemDTO, 1)

		go func() {
			if s.SportsEngine == nil {
				sportsCh <- sportsSliceResult{}
				return
			}
			rep := s.ensureSportsEngine().LoadReplays(ctx, false)
			f, rp, hl := collectSportsLauncherSlices(rep)
			sportsCh <- sportsSliceResult{fixtures: f, replays: rp, highlights: hl}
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
				subtitle := strings.Join(item.Genres, " • ")
				desc := strings.TrimSpace(item.Desc)
				if desc == "" {
					desc = subtitle
				}
				out = append(out, TvLauncherItemDTO{
					ID:           item.ID,
					Kind:         format,
					Title:        item.Title,
					Subtitle:     subtitle,
					Description:  desc,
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

		sports := <-sportsCh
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

		entertainmentShows := composeWatchNextTrendingFeed(series, movies, 10)
		pub = tvLauncherPublicCachePayload{
			Items:             composeOnTvAndFootballFeed(sports.fixtures, liveTv, entertainmentShows, sports.replays, sports.highlights, tvLauncherMaxItems),
			WatchNextTrending: composeWatchNextTrendingFeed(movies, series, tvLauncherWatchNextLimit),
		}
		if s.Cache != nil && (len(pub.Items) > 0 || len(pub.WatchNextTrending) > 0) {
			if rawCache, err := json.Marshal(pub); err == nil {
				s.Cache.Set(ctx, tvLauncherCacheKey, string(rawCache), tvLauncherCacheTTL)
			}
		}
	}

	items := pub.Items
	watchNextTrending := pub.WatchNextTrending
	watchNextMyList := []TvLauncherItemDTO{}
	if claims, ok := auth.ClaimsFromContext(r.Context()); ok && claims != nil && claims.UserID != "" && s.Pool != nil {
		completed := s.loadUserCompletedIDs(ctx, claims.UserID)
		watchNextTrending = filterLauncherCompleted(watchNextTrending, completed)
		if enabledPages := s.loadUserEnabledPages(ctx, claims.UserID); len(enabledPages) > 0 {
			items, watchNextTrending = filterLauncherByEnabledPages(items, watchNextTrending, enabledPages)
		}
		if myList := s.loadUserMyListLauncherItems(ctx, claims.UserID, completed); len(myList) > 0 {
			watchNextMyList = myList
			watchNextTrending = dedupeWatchNextAgainstMyList(watchNextTrending, watchNextMyList)
		}
	}
	if items == nil {
		items = []TvLauncherItemDTO{}
	}
	if watchNextTrending == nil {
		watchNextTrending = []TvLauncherItemDTO{}
	}

	payload, _ := json.Marshal(map[string]any{
		"ok":                true,
		"channelTitle":      tvLauncherChannelTitle,
		"items":             items,
		"watchNextTrending": watchNextTrending,
		"watchNextMyList":   watchNextMyList,
	})
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}
