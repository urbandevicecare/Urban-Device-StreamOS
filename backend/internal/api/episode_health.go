package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"streamflix-api/internal/animeengine"
	"streamflix-api/internal/auth"
)

type SeasonGroupDTO struct {
	SeasonKey     string           `json:"seasonKey"`
	SeasonNumber  int              `json:"seasonNumber"`
	PartNumber    int              `json:"partNumber,omitempty"`
	Label         string           `json:"label"`
	Subtitle      string           `json:"subtitle,omitempty"`
	ShowTitle     string           `json:"showTitle,omitempty"`
	MediaItemID   string           `json:"mediaItemId"`
	Provider      string           `json:"provider"`
	DetailURL     string           `json:"detailUrl,omitempty"`
	EpisodesCount int              `json:"episodesCount"`
	MinEp         int              `json:"minEp,omitempty"`
	MaxEp         int              `json:"maxEp,omitempty"`
	IsCurrent     bool             `json:"isCurrent"`
	Sources       []MediaSourceDTO `json:"sources,omitempty"`
}

type HiddenEpisodeKeyDTO struct {
	MediaItemID string `json:"mediaItemId"`
	Season      int    `json:"season"`
	Episode     int    `json:"episode"`
	Target      string `json:"target,omitempty"`
	Reason      string `json:"reason,omitempty"`
}

type AdminEpisodeHealthDTO struct {
	ID            string `json:"id"`
	MediaItemID   string `json:"mediaItemId"`
	MediaTitle    string `json:"mediaTitle"`
	Provider      string `json:"provider"`
	Season        int    `json:"season"`
	Episode       int    `json:"episode"`
	EpisodeTitle  string `json:"episodeTitle"`
	Target        string `json:"target"`
	IsHidden      bool   `json:"isHidden"`
	AdminDisabled bool   `json:"adminDisabled"`
	HealthStatus  string `json:"healthStatus"`
	FailCount     int    `json:"failCount"`
	LastError     string `json:"lastError"`
	LastCheckedAt string `json:"lastCheckedAt"`
	DeletedAt     string `json:"deletedAt,omitempty"`
}

type AdminNotificationDTO struct {
	ID          string `json:"id"`
	Kind        string `json:"kind"`
	Severity    string `json:"severity"`
	Title       string `json:"title"`
	Message     string `json:"message"`
	MediaItemID string `json:"mediaItemId,omitempty"`
	Season      int    `json:"season,omitempty"`
	Episode     int    `json:"episode,omitempty"`
	IsRead      bool   `json:"isRead"`
	CreatedAt   string `json:"createdAt"`
}

type EpisodeVerifySummary struct {
	Total   int `json:"total"`
	Online  int `json:"online"`
	Hidden  int `json:"hidden"`
	Deleted int `json:"deleted"`
}

type rawMediaCandidate struct {
	ID            string
	Title         string
	Format        string
	Provider      string
	DetailURL     string
	SeasonsCount  int
	EpisodesCount int
	ActiveSources int
}

func isBetterSeasonGroupCandidate(a, b SeasonGroupDTO) bool {
	if a.IsCurrent != b.IsCurrent {
		if a.IsCurrent && b.EpisodesCount > a.EpisodesCount+2 && a.EpisodesCount <= 1 {
			return false
		}
		if b.IsCurrent && a.EpisodesCount > b.EpisodesCount+2 && b.EpisodesCount <= 1 {
			return true
		}
		return a.IsCurrent
	}
	if a.EpisodesCount != b.EpisodesCount {
		return a.EpisodesCount > b.EpisodesCount
	}
	aColon := strings.Contains(a.MediaItemID, ":")
	bColon := strings.Contains(b.MediaItemID, ":")
	if aColon != bColon {
		return !aColon
	}
	aPref := providerPreferenceRank(a.Provider)
	bPref := providerPreferenceRank(b.Provider)
	if aPref != bPref {
		return aPref > bPref
	}
	return a.DetailURL != "" && b.DetailURL == ""
}

func absInt(x int) int {
	if x < 0 {
		return -x
	}
	return x
}

// AssembleSeasonGroups groups sibling multi-season series items sharing a base series key
// into chronologically ordered, deduplicated SeasonGroupDTO entries.
func AssembleSeasonGroups(current MediaItemDTO, candidates []rawMediaCandidate, hiddenCounts map[string]int) []SeasonGroupDTO {
	if current.Format == "movie" || animeengine.LooksLikeMovieTitle(current.Title) {
		return nil
	}

	titles := make([]string, 0, len(candidates)+1)
	titles = append(titles, current.Title)
	for _, c := range candidates {
		if c.Format == "movie" || animeengine.LooksLikeMovieTitle(c.Title) {
			continue
		}
		titles = append(titles, c.Title)
	}
	knownBaseCompacts := BuildKnownBaseCompacts(titles)

	type rawEntry struct {
		group      SeasonGroupDTO
		isSplit    bool
		isExplicit bool
	}
	seenIDs := make(map[string]bool)
	var rawGroups []rawEntry

	addItemAsGroup := func(cand rawMediaCandidate, isCurrent bool, arcSubtitle string) {
		if !isCurrent && cand.DetailURL == "" && cand.ActiveSources == 0 {
			return
		}
		if !isCurrent && (cand.Format == "movie" || animeengine.LooksLikeMovieTitle(cand.Title)) {
			return
		}
		info := animeengine.InferSeasonInfo(cand.Title, "", 1)
		hidden := hiddenCounts[cand.ID]
		adjustedEps := max(0, cand.EpisodesCount-hidden)
		lower := strings.ToLower(cand.Title)

		if (strings.Contains(lower, "season 2 & 3") || strings.Contains(lower, "season 2&3")) && cand.EpisodesCount > 26 {
			s2Key := cand.ID + ":s2"
			s3Key := cand.ID + ":s3"
			if !seenIDs[s2Key] {
				seenIDs[s2Key] = true
				rawGroups = append(rawGroups, rawEntry{
					isSplit:    true,
					isExplicit: true,
					group: SeasonGroupDTO{
						SeasonKey:     s2Key,
						SeasonNumber:  2,
						Label:         "Season 2",
						ShowTitle:     cand.Title,
						MediaItemID:   cand.ID,
						Provider:      cand.Provider,
						DetailURL:     cand.DetailURL,
						EpisodesCount: 26,
						MinEp:         1,
						MaxEp:         26,
						IsCurrent:     isCurrent,
					},
				})
			}
			if !seenIDs[s3Key] {
				seenIDs[s3Key] = true
				rawGroups = append(rawGroups, rawEntry{
					isSplit:    true,
					isExplicit: true,
					group: SeasonGroupDTO{
						SeasonKey:     s3Key,
						SeasonNumber:  3,
						Label:         "Season 3",
						ShowTitle:     cand.Title,
						MediaItemID:   cand.ID,
						Provider:      cand.Provider,
						DetailURL:     cand.DetailURL,
						EpisodesCount: max(1, adjustedEps-26),
						MinEp:         27,
						IsCurrent:     false,
					},
				})
			}
			return
		}

		if seenIDs[cand.ID] {
			return
		}
		seenIDs[cand.ID] = true

		subtitle := info.Subtitle
		if subtitle == "" && arcSubtitle != "" {
			subtitle = arcSubtitle
		}
		sources := []MediaSourceDTO(nil)
		if isCurrent && len(current.Sources) > 0 {
			sources = current.Sources
		}

		explicitSeason := info.Season > 1 || animeengine.BaseSeriesKey(cand.Title) == ""
		key := fmt.Sprintf("s%d-p%d-%s", info.Season, info.Part, cand.ID)
		rawGroups = append(rawGroups, rawEntry{
			isSplit:    false,
			isExplicit: explicitSeason,
			group: SeasonGroupDTO{
				SeasonKey:     key,
				SeasonNumber:  info.Season,
				PartNumber:    info.Part,
				Label:         info.Label,
				Subtitle:      subtitle,
				ShowTitle:     cand.Title,
				MediaItemID:   cand.ID,
				Provider:      cand.Provider,
				DetailURL:     cand.DetailURL,
				EpisodesCount: max(1, adjustedEps),
				IsCurrent:     isCurrent,
				Sources:       sources,
			},
		})
	}

	_, curArc, curHasArc := ExtractArcMatch(current.Title)
	curSub := ""
	if curHasArc {
		curSub = curArc
	}
	addItemAsGroup(rawMediaCandidate{
		ID:            current.ID,
		Title:         current.Title,
		Format:        current.Format,
		Provider:      current.Provider,
		DetailURL:     current.DetailURL,
		SeasonsCount:  current.SeasonsCount,
		EpisodesCount: current.EpisodesCount,
	}, true, curSub)

	if animeengine.BaseSeriesKey(current.Title) != "" {
		for _, cand := range candidates {
			if cand.ID == current.ID {
				continue
			}
			if cand.Format == "movie" || animeengine.LooksLikeMovieTitle(cand.Title) {
				continue
			}
			matched, arcSub := SeriesGroupingMatch(current.Title, cand.Title, knownBaseCompacts)
			if !matched {
				continue
			}
			addItemAsGroup(cand, false, arcSub)
		}
	}

	// Pass 1: Deduplicate cross-provider entries for the same explicit (SeasonNumber, PartNumber)
	// or base Season 1 (Subtitle == "").
	var afterPass1 []rawEntry
	slotIndex := make(map[string]int)
	for _, entry := range rawGroups {
		if entry.isSplit || (!entry.isExplicit && entry.group.Subtitle != "") {
			afterPass1 = append(afterPass1, entry)
			continue
		}
		slotKey := fmt.Sprintf("s%d-p%d-%s", entry.group.SeasonNumber, entry.group.PartNumber, strings.ToLower(strings.TrimSpace(entry.group.Subtitle)))
		if existingIdx, ok := slotIndex[slotKey]; ok {
			prev := afterPass1[existingIdx]
			if isBetterSeasonGroupCandidate(entry.group, prev.group) {
				winner := entry
				winner.group.IsCurrent = prev.group.IsCurrent || entry.group.IsCurrent
				if len(winner.group.Sources) == 0 {
					winner.group.Sources = prev.group.Sources
				}
				afterPass1[existingIdx] = winner
			} else {
				prev.group.IsCurrent = prev.group.IsCurrent || entry.group.IsCurrent
				if len(prev.group.Sources) == 0 {
					prev.group.Sources = entry.group.Sources
				}
				afterPass1[existingIdx] = prev
			}
			continue
		}
		slotIndex[slotKey] = len(afterPass1)
		afterPass1 = append(afterPass1, entry)
	}

	// Pass 2: Merge an unnumbered arc entry (e.g. "Blue Lock vs. U-20 Japan", 14 eps) into
	// a matching explicit Season >= 2 entry ("Blue Lock Season 2", 14 eps).
	consumedArc := make(map[int]bool)
	for i, arcEntry := range afterPass1 {
		if arcEntry.isSplit || arcEntry.isExplicit || arcEntry.group.Subtitle == "" {
			continue
		}
		for j := range afterPass1 {
			if i == j {
				continue
			}
			exp := afterPass1[j]
			if exp.group.SeasonNumber < 2 || exp.isSplit {
				continue
			}
			epDiff := absInt(arcEntry.group.EpisodesCount - exp.group.EpisodesCount)
			sameSeasonSpan := (arcEntry.group.EpisodesCount >= 6 && exp.group.EpisodesCount >= 6 && epDiff <= 1) ||
				(arcEntry.group.EpisodesCount <= 1 && exp.group.EpisodesCount >= 6) ||
				(exp.group.EpisodesCount <= 1 && arcEntry.group.EpisodesCount >= 6)
			if !sameSeasonSpan {
				continue
			}
			merged := exp
			if isBetterSeasonGroupCandidate(arcEntry.group, exp.group) && arcEntry.group.EpisodesCount >= exp.group.EpisodesCount {
				merged.group = arcEntry.group
				merged.group.SeasonNumber = exp.group.SeasonNumber
				merged.group.PartNumber = exp.group.PartNumber
				merged.group.Label = exp.group.Label
				merged.isExplicit = true
			}
			if merged.group.Subtitle == "" {
				merged.group.Subtitle = arcEntry.group.Subtitle
			}
			merged.group.IsCurrent = exp.group.IsCurrent || arcEntry.group.IsCurrent
			if len(merged.group.Sources) == 0 {
				merged.group.Sources = exp.group.Sources
			}
			if len(merged.group.Sources) == 0 {
				merged.group.Sources = arcEntry.group.Sources
			}
			afterPass1[j] = merged
			consumedArc[i] = true
			break
		}
	}

	var afterPass2 []rawEntry
	for i, entry := range afterPass1 {
		if !consumedArc[i] {
			afterPass2 = append(afterPass2, entry)
		}
	}

	// Pass 3: Deduplicate translated unnumbered arcs across different providers when episode counts match (e.g. ah vs ha).
	var afterPass3 []rawEntry
	for _, entry := range afterPass2 {
		if entry.isSplit || entry.isExplicit || entry.group.Subtitle == "" || entry.group.EpisodesCount < 6 {
			afterPass3 = append(afterPass3, entry)
			continue
		}
		mergedIntoExisting := false
		for j := range afterPass3 {
			prev := afterPass3[j]
			if prev.isSplit || prev.isExplicit || prev.group.Subtitle == "" || prev.group.Provider == entry.group.Provider {
				continue
			}
			if prev.group.EpisodesCount >= 6 && absInt(prev.group.EpisodesCount-entry.group.EpisodesCount) <= 1 {
				if isBetterSeasonGroupCandidate(entry.group, prev.group) {
					winner := entry
					winner.group.IsCurrent = prev.group.IsCurrent || entry.group.IsCurrent
					if len(winner.group.Sources) == 0 {
						winner.group.Sources = prev.group.Sources
					}
					afterPass3[j] = winner
				} else {
					prev.group.IsCurrent = prev.group.IsCurrent || entry.group.IsCurrent
					if len(prev.group.Sources) == 0 {
						prev.group.Sources = entry.group.Sources
					}
					afterPass3[j] = prev
				}
				mergedIntoExisting = true
				break
			}
		}
		if !mergedIntoExisting {
			afterPass3 = append(afterPass3, entry)
		}
	}

	// Pass 4: Assign sequential SeasonNumber >= 2 to remaining distinct unnumbered arc entries
	// when a base Season 1 or sibling season exists.
	usedSeasons := make(map[int]bool)
	hasBaseS1 := false
	for _, entry := range afterPass3 {
		if entry.isExplicit || entry.group.Subtitle == "" {
			usedSeasons[entry.group.SeasonNumber] = true
			if entry.group.SeasonNumber == 1 {
				hasBaseS1 = true
			}
		}
	}
	nextArcSeason := 2
	arcCount := 0
	for _, entry := range afterPass3 {
		if !entry.isSplit && !entry.isExplicit && entry.group.Subtitle != "" {
			arcCount++
		}
	}
	if hasBaseS1 || arcCount > 1 {
		firstArcKept := false
		for i := range afterPass3 {
			entry := &afterPass3[i]
			if entry.isSplit || entry.isExplicit || entry.group.Subtitle == "" {
				continue
			}
			if !hasBaseS1 && !firstArcKept {
				firstArcKept = true
				usedSeasons[1] = true
				continue
			}
			for usedSeasons[nextArcSeason] {
				nextArcSeason++
			}
			entry.group.SeasonNumber = nextArcSeason
			entry.group.Label = fmt.Sprintf("Season %d", nextArcSeason)
			usedSeasons[nextArcSeason] = true
			nextArcSeason++
		}
	}

	groups := make([]SeasonGroupDTO, 0, len(afterPass3))
	for _, entry := range afterPass3 {
		groups = append(groups, entry.group)
	}

	sort.SliceStable(groups, func(i, j int) bool {
		if groups[i].SeasonNumber != groups[j].SeasonNumber {
			return groups[i].SeasonNumber < groups[j].SeasonNumber
		}
		if groups[i].PartNumber != groups[j].PartNumber {
			return groups[i].PartNumber < groups[j].PartNumber
		}
		return groups[i].EpisodesCount > groups[j].EpisodesCount
	})
	return groups
}

func (s *Server) buildSeasonGroupsAndHidden(ctx context.Context, current MediaItemDTO) ([]SeasonGroupDTO, []HiddenEpisodeKeyDTO) {
	if current.Format == "movie" || animeengine.LooksLikeMovieTitle(current.Title) {
		return nil, nil
	}

	var candidates []rawMediaCandidate
	rows, err := s.Pool.Query(ctx, `
		SELECT m.id, m.title, m.format, m.provider, m.detail_url, m.seasons_count, m.episodes_count,
		       (SELECT COUNT(*) FROM media_sources ms WHERE ms.media_item_id = m.id AND ms.is_active = TRUE) AS active_sources
		FROM media_items m
		WHERE m.is_active = TRUE AND m.admin_disabled = FALSE AND m.format <> 'movie'
	`)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var c rawMediaCandidate
			if rows.Scan(&c.ID, &c.Title, &c.Format, &c.Provider, &c.DetailURL, &c.SeasonsCount, &c.EpisodesCount, &c.ActiveSources) == nil {
				candidates = append(candidates, c)
			}
		}
	}

	titles := make([]string, 0, len(candidates)+1)
	titles = append(titles, current.Title)
	for _, c := range candidates {
		titles = append(titles, c.Title)
	}
	knownBaseCompacts := BuildKnownBaseCompacts(titles)

	relatedIDs := []string{current.ID}
	idSet := map[string]bool{current.ID: true}
	for _, c := range candidates {
		if !idSet[c.ID] {
			if matched, _ := SeriesGroupingMatch(current.Title, c.Title, knownBaseCompacts); matched {
				idSet[c.ID] = true
				relatedIDs = append(relatedIDs, c.ID)
			}
		}
	}

	var hidden []HiddenEpisodeKeyDTO
	hiddenCounts := make(map[string]int)
	hRows, hErr := s.Pool.Query(ctx, `
		SELECT media_item_id, season, episode, target, last_error
		FROM episode_health
		WHERE media_item_id = ANY($1)
		  AND (is_hidden = TRUE OR admin_disabled = TRUE OR health_status IN ('offline', 'deleted'))
	`, relatedIDs)
	if hErr == nil {
		defer hRows.Close()
		for hRows.Next() {
			var h HiddenEpisodeKeyDTO
			if hRows.Scan(&h.MediaItemID, &h.Season, &h.Episode, &h.Target, &h.Reason) == nil {
				hidden = append(hidden, h)
				hiddenCounts[h.MediaItemID]++
			}
		}
	}

	groups := AssembleSeasonGroups(current, candidates, hiddenCounts)
	return groups, hidden
}

func (s *Server) filterVisibleAnimeDetails(ctx context.Context, details *animeengine.ShowDetails) {
	if details == nil || len(details.Episodes) == 0 {
		return
	}
	var mediaID string
	var dbEpsCount, dbSeasonsCount int
	var dbFormat string
	_ = s.Pool.QueryRow(ctx, `
		SELECT id, episodes_count, seasons_count, format
		FROM media_items
		WHERE id = $1 OR detail_url = $2
		LIMIT 1
	`, details.ID, details.DetailURL).Scan(&mediaID, &dbEpsCount, &dbSeasonsCount, &dbFormat)
	if mediaID == "" {
		mediaID = details.ID
	} else if dbFormat != "movie" {
		realEpCount := len(details.Episodes)
		realSeasonsCount := max(1, details.SeasonsCount)
		if (realEpCount > 0 && realEpCount != dbEpsCount) || realSeasonsCount > dbSeasonsCount {
			if _, err := s.Pool.Exec(ctx, `
				UPDATE media_items
				SET episodes_count = CASE WHEN $2 > 0 THEN $2 ELSE episodes_count END,
				    seasons_count = GREATEST(seasons_count, $3)
				WHERE id = $1
			`, mediaID, realEpCount, realSeasonsCount); err == nil {
				s.Cache.DeletePrefix(ctx, "catalog:")
			}
		}
	}

	rows, err := s.Pool.Query(ctx, `
		SELECT season, episode, target
		FROM episode_health
		WHERE media_item_id = $1
		  AND (is_hidden = TRUE OR admin_disabled = TRUE OR health_status IN ('offline', 'deleted'))
	`, mediaID)
	if err != nil {
		return
	}
	defer rows.Close()

	hiddenPairs := make(map[string]bool)
	hiddenTargets := make(map[string]bool)
	for rows.Next() {
		var sNum, eNum int
		var target string
		if rows.Scan(&sNum, &eNum, &target) == nil {
			hiddenPairs[fmt.Sprintf("%d:%d", sNum, eNum)] = true
			if target != "" {
				hiddenTargets[target] = true
			}
		}
	}
	if len(hiddenPairs) == 0 && len(hiddenTargets) == 0 {
		return
	}

	filtered := make([]animeengine.EpisodeItem, 0, len(details.Episodes))
	maxEp := 0
	for _, ep := range details.Episodes {
		key := fmt.Sprintf("%d:%d", max(1, ep.Season), ep.NumericNum)
		if hiddenPairs[key] || (ep.Target != "" && hiddenTargets[ep.Target]) {
			continue
		}
		filtered = append(filtered, ep)
		if ep.NumericNum > maxEp {
			maxEp = ep.NumericNum
		}
	}
	details.Episodes = filtered
	if maxEp > 0 {
		details.TotalEps = maxEp
	}
}

// isTransientPlaybackReason reports whether a failure reason describes a slow/buffering/flaky delivery
// problem (timeouts, network blips, rate limits, player stalls) rather than proof that the video is gone.
// Transient reasons must NEVER hide, quarantine, or delete an episode, movie, or channel on their own.
func isTransientPlaybackReason(reason string) bool {
	lower := strings.ToLower(strings.TrimSpace(reason))
	if lower == "" {
		return false
	}
	for _, kw := range []string{
		"buffer", "stall", "timeout", "timed out", "deadline", "context canceled", "canceled",
		"network", "failed to fetch", "load failed", "networkerror", "abort", "connection reset",
		"connection refused", "eof", "tls handshake", "temporarily", "rate limit", "too many requests",
		"429", "502", "503", "504", "bad gateway", "service unavailable", "gateway timeout",
		"media_err_network", "media_err_aborted", "media_err_decode", "media_err_src_not_supported",
		"video_error", "hls_fatal", "manifestloaderror", "levelloaderror", "fragloaderror",
		"fragparsingerror", "buffer", "cors", "playback_failed", "media_element_error",
	} {
		if strings.Contains(lower, kw) {
			return true
		}
	}
	return false
}

// shouldTreatReasonAsMissing returns true only when the reason is a server-side confirmation that the
// episode truly does not exist (explicit "no stream"/404/410/removed). Slow or flaky playback is never "missing".
func shouldTreatReasonAsMissing(reason string) bool {
	lower := strings.ToLower(strings.TrimSpace(reason))
	if lower == "" {
		return false
	}
	if isTransientPlaybackReason(lower) {
		return false
	}
	for _, kw := range []string{
		"no_playable_stream",
		"no playable stream",
		"resolve_failed",
		"404",
		"410",
		"not_found",
		"not found",
		"missing",
		"unavailable",
		"removed",
		"blank",
	} {
		if strings.Contains(lower, kw) {
			return true
		}
	}
	return false
}

// probeEpisodeResolution re-resolves an episode on the server (full resolver with fallbacks and a generous
// timeout). resolved=true means a playable stream was found; inconclusive=true means our own probe timed out or hit
// a flaky upstream, which proves nothing about whether the episode exists.
func (s *Server) probeEpisodeResolution(ctx context.Context, mediaItemID string, season, episode int, epTitle, target string) (resolved bool, inconclusive bool) {
	if s.Pool == nil || s.AnimeEngine == nil || mediaItemID == "" || target == "" {
		return false, true
	}
	var provider, detailURL, showTitle string
	if err := s.Pool.QueryRow(ctx, `SELECT provider, detail_url, title FROM media_items WHERE id = $1`, mediaItemID).Scan(&provider, &detailURL, &showTitle); err != nil {
		return false, true
	}
	if provider != "ah" && provider != "ha" && provider != "ld" && provider != "ax" {
		return false, true
	}
	probeCtx, cancel := context.WithTimeout(ctx, 65*time.Second)
	defer cancel()
	stream, err := s.AnimeEngine.ResolveEpisodeStreamDetailed(probeCtx, provider, target, detailURL, showTitle, max(1, season), episode, epTitle, "")
	if err == nil && stream != nil && len(stream.URLs) > 0 {
		return true, false
	}
	probeTimedOut := probeCtx.Err() != nil || ctx.Err() != nil
	if probeTimedOut || (err != nil && (errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) || isTransientPlaybackReason(err.Error()))) {
		return false, true
	}
	return false, false
}

// episodeStillResolves is true when the episode resolves OR when our verification was inconclusive, so a single
// slow/buffering client report can never hide an episode that might actually be playable.
func (s *Server) episodeStillResolves(ctx context.Context, mediaItemID string, season, episode int, epTitle, target string) bool {
	resolved, inconclusive := s.probeEpisodeResolution(ctx, mediaItemID, season, episode, epTitle, target)
	return resolved || inconclusive
}

// RecoverHiddenEpisodes un-hides episodes that were quarantined by slow/buffering/network reports, and re-verifies other
// hidden episodes server-side, restoring any that actually resolve now (e.g. newly published episodes).
func (s *Server) RecoverHiddenEpisodes(ctx context.Context, limit int) (restored int) {
	if s.Pool == nil {
		return 0
	}
	if limit <= 0 {
		limit = 20
	}
	rows, err := s.Pool.Query(ctx, `
		SELECT media_item_id, season, episode, COALESCE(episode_title, ''), COALESCE(target, ''), COALESCE(last_error, '')
		FROM episode_health
		WHERE (is_hidden = TRUE OR health_status IN ('offline', 'deleted') OR deleted_at IS NOT NULL)
		  AND admin_disabled = FALSE
		ORDER BY last_checked_at ASC NULLS FIRST
		LIMIT $1
	`, limit)
	if err != nil {
		return 0
	}
	type hiddenEp struct {
		mediaID, title, target, lastErr string
		season, episode                 int
	}
	var list []hiddenEp
	for rows.Next() {
		var h hiddenEp
		if rows.Scan(&h.mediaID, &h.season, &h.episode, &h.title, &h.target, &h.lastErr) == nil {
			list = append(list, h)
		}
	}
	rows.Close()

	for _, h := range list {
		if ctx.Err() != nil {
			break
		}
		if isTransientPlaybackReason(h.lastErr) || h.target == "" {
			s.recordEpisodeOnline(ctx, h.mediaID, h.season, h.episode)
			restored++
			continue
		}
		resolved, inconclusive := s.probeEpisodeResolution(ctx, h.mediaID, h.season, h.episode, h.title, h.target)
		if resolved || inconclusive {
			s.recordEpisodeOnline(ctx, h.mediaID, h.season, h.episode)
			restored++
		} else {
			_, _ = s.Pool.Exec(ctx, `UPDATE episode_health SET last_checked_at = NOW() WHERE media_item_id = $1 AND season = $2 AND episode = $3`, h.mediaID, h.season, h.episode)
		}
	}
	if restored > 0 {
		log.Printf("[episode-health] restored %d wrongly hidden episodes", restored)
		if s.Cache != nil {
			s.Cache.DeletePrefix(ctx, "catalog:")
			s.Cache.DeletePrefix(ctx, "animeengine:details:v3:")
		}
	}
	return restored
}

// NotifyLiveTVMonitorSummary logs an admin notification when periodic Live TV reverification hides or deletes channels.
func (s *Server) NotifyLiveTVMonitorSummary(ctx context.Context, online, offline, deleted int) {
	if offline == 0 && deleted == 0 {
		return
	}
	severity := "warning"
	if deleted > 0 {
		severity = "critical"
	}
	s.notifyAdmin(
		ctx,
		"channel_offline",
		severity,
		fmt.Sprintf("Live TV health scan: %d offline, %d deleted", offline, deleted),
		fmt.Sprintf("Periodic Live TV check completed (online=%d, hidden offline=%d, auto-deleted=%d).", online, offline, deleted),
		"livetv_monitor",
		0,
		0,
	)
}

func (s *Server) notifyAdmin(ctx context.Context, kind, severity, title, message, mediaItemID string, season, episode int) {
	dedupKey := fmt.Sprintf("admin:notif:dedup:%s:%s:%d:%d", kind, mediaItemID, season, episode)
	if _, seen := s.Cache.Get(ctx, dedupKey); seen {
		return
	}
	s.Cache.Set(ctx, dedupKey, "1", 6*time.Hour)

	_, _ = s.Pool.Exec(ctx, `
		INSERT INTO admin_notifications (kind, severity, title, message, media_item_id, season, episode)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
	`, kind, severity, title, message, mediaItemID, season, episode)

	emailKey := fmt.Sprintf("admin:email:dedup:%s:%s:%d:%d", kind, mediaItemID, season, episode)
	if s.Cfg.SMTPEnabled() && s.Cfg.MasterAdminEmail != "" {
		if _, emailed := s.Cache.Get(ctx, emailKey); !emailed {
			s.Cache.Set(ctx, emailKey, "1", 1*time.Hour)
			go func() {
				sendCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
				defer cancel()
				_ = auth.SendAdminNotificationEmail(sendCtx, s.Cfg, s.Cfg.MasterAdminEmail, "[StreamOS] "+title, message)
			}()
		}
	}
}

func (s *Server) recordEpisodeOnline(ctx context.Context, mediaItemID string, season, episode int) {
	if mediaItemID == "" || episode <= 0 {
		return
	}
	if season <= 0 {
		season = 1
	}
	tag, err := s.Pool.Exec(ctx, `
		UPDATE episode_health
		SET is_hidden = FALSE,
		    health_status = 'online',
		    fail_count = 0,
		    last_error = '',
		    deleted_at = NULL,
		    last_played_ok_at = NOW(),
		    last_checked_at = NOW()
		WHERE media_item_id = $1 AND season = $2 AND episode = $3
		  AND admin_disabled = FALSE
		  AND (health_status <> 'online' OR is_hidden = TRUE OR deleted_at IS NOT NULL)
	`, mediaItemID, season, episode)
	if err == nil && tag.RowsAffected() > 0 {
		_, _ = s.Pool.Exec(ctx, `
			DELETE FROM admin_notifications
			WHERE media_item_id = $1 AND season = $2 AND episode = $3
			  AND kind IN ('episode_hidden', 'episode_deleted')
		`, mediaItemID, season, episode)
		s.Cache.DeletePrefix(ctx, "catalog:")
		s.Cache.DeletePrefix(ctx, "animeengine:details:v3:")
	}
}

func (s *Server) recordEpisodeFailure(ctx context.Context, mediaItemID string, season, episode int, epTitle, target, streamURL, reason string) (hidden bool, deleted bool, status string) {
	if mediaItemID == "" || episode <= 0 {
		return false, false, "skipped"
	}
	if isTransientPlaybackReason(reason) {
		return false, false, "transient_ignored"
	}
	if season <= 0 {
		season = 1
	}
	if reason == "" {
		reason = "episode_missing_or_unplayable"
	}

	var showTitle string
	if err := s.Pool.QueryRow(ctx, `SELECT title FROM media_items WHERE id = $1`, mediaItemID).Scan(&showTitle); err != nil {
		return false, false, "not_found"
	}

	if streamURL != "" {
		_, _ = s.Pool.Exec(ctx, `
			UPDATE media_sources
			SET is_active = FALSE, fail_count = fail_count + 1, last_error = $3, last_checked_at = NOW()
			WHERE media_item_id = $1 AND url = $2
		`, mediaItemID, streamURL, reason)
	}

	var newFail int
	var adminDisabled bool
	var healthStatus string
	err := s.Pool.QueryRow(ctx, `
		INSERT INTO episode_health (
			media_item_id, season, episode, episode_title, target,
			is_hidden, health_status, fail_count, last_error, last_checked_at
		) VALUES ($1, $2, $3, $4, $5, FALSE, 'degraded', 1, $6, NOW())
		ON CONFLICT (media_item_id, season, episode) DO UPDATE SET
			episode_title = CASE WHEN EXCLUDED.episode_title <> '' THEN EXCLUDED.episode_title ELSE episode_health.episode_title END,
			target = CASE WHEN EXCLUDED.target <> '' THEN EXCLUDED.target ELSE episode_health.target END,
			is_hidden = CASE
				WHEN episode_health.admin_disabled THEN TRUE
				WHEN episode_health.fail_count + 1 >= 3 THEN TRUE
				ELSE episode_health.is_hidden
			END,
			health_status = CASE
				WHEN episode_health.admin_disabled THEN 'disabled'
				WHEN episode_health.fail_count + 1 >= 3 THEN 'offline'
				ELSE 'degraded'
			END,
			fail_count = episode_health.fail_count + 1,
			last_error = EXCLUDED.last_error,
			last_checked_at = NOW()
		RETURNING fail_count, admin_disabled, health_status
	`, mediaItemID, season, episode, epTitle, target, reason).Scan(&newFail, &adminDisabled, &healthStatus)
	if err != nil {
		return false, false, "error"
	}
	if adminDisabled {
		return true, false, "disabled"
	}

	epLabel := fmt.Sprintf("%s (S%d E%d)", showTitle, season, episode)
	if newFail == 3 {
		s.notifyAdmin(
			ctx,
			"episode_hidden",
			"warning",
			fmt.Sprintf("Hidden broken/missing episode: %s", epLabel),
			fmt.Sprintf("Episode %s failed %d consecutive server verification probes (%s) and was automatically hidden from catalog listings.", epLabel, newFail, reason),
			mediaItemID,
			season,
			episode,
		)
	}
	if newFail >= 3 {
		s.Cache.DeletePrefix(ctx, "catalog:")
		s.Cache.DeletePrefix(ctx, "animeengine:details:v3:")
		return true, false, healthStatus
	}
	return false, false, healthStatus
}

// VerifyTrackedEpisodes re-verifies previously hidden/offline/auto-deleted episodes across all providers,
// restoring recovered streams back to visible or updating status accurately.
func (s *Server) VerifyTrackedEpisodes(ctx context.Context) (EpisodeVerifySummary, error) {
	type checkRow struct {
		id           string
		mediaItemID  string
		showTitle    string
		season       int
		episode      int
		epTitle      string
		target       string
		provider     string
		detailURL    string
		healthStatus string
	}
	rows, err := s.Pool.Query(ctx, `
		SELECT eh.id::text, eh.media_item_id, m.title, eh.season, eh.episode, eh.episode_title, eh.target,
		       m.provider, m.detail_url, eh.health_status
		FROM episode_health eh
		JOIN media_items m ON m.id = eh.media_item_id
		WHERE eh.admin_disabled = FALSE
		  AND (eh.is_hidden = TRUE OR eh.health_status IN ('offline', 'deleted') OR eh.deleted_at IS NOT NULL)
		ORDER BY CASE WHEN m.provider IN ('ah', 'ha') THEN 0 ELSE 1 END,
		         eh.last_checked_at ASC
		LIMIT 20
	`)
	if err != nil {
		return EpisodeVerifySummary{}, err
	}
	var list []checkRow
	for rows.Next() {
		var r checkRow
		if rows.Scan(&r.id, &r.mediaItemID, &r.showTitle, &r.season, &r.episode, &r.epTitle, &r.target, &r.provider, &r.detailURL, &r.healthStatus) == nil {
			list = append(list, r)
		}
	}
	rows.Close()

	var summary EpisodeVerifySummary
	summary.Total = len(list)
	for _, r := range list {
		if ctx.Err() != nil {
			break
		}
		if r.target != "" && (r.provider == "ah" || r.provider == "ld" || r.provider == "ha" || r.provider == "ax") {
			probeCtx, cancel := context.WithTimeout(ctx, 65*time.Second)
			stream, resolveErr := s.AnimeEngine.ResolveEpisodeStreamDetailed(
				probeCtx, r.provider, r.target, r.detailURL, r.showTitle, r.season, r.episode, r.epTitle, "",
			)
			probeErr := probeCtx.Err()
			cancel()
			if resolveErr == nil && stream != nil && len(stream.URLs) > 0 {
				s.recordEpisodeOnline(ctx, r.mediaItemID, r.season, r.episode)
				summary.Online++
				continue
			}
			if probeErr != nil || ctx.Err() != nil || (resolveErr != nil && isTransientPlaybackReason(resolveErr.Error())) {
				_, _ = s.Pool.Exec(ctx, `UPDATE episode_health SET last_checked_at = NOW() WHERE id::text = $1`, r.id)
				continue
			}
			errMsg := "no_playable_stream"
			if resolveErr != nil {
				errMsg = resolveErr.Error()
			}
			_, del, _ := s.recordEpisodeFailure(ctx, r.mediaItemID, r.season, r.episode, r.epTitle, r.target, "", errMsg)
			if del {
				summary.Deleted++
			} else {
				summary.Hidden++
			}
			continue
		}

		// Local / DB source probe
		var activeSrcCount int
		_ = s.Pool.QueryRow(ctx, `
			SELECT COUNT(*) FROM media_sources
			WHERE media_item_id = $1 AND season = $2 AND episode = $3 AND is_active = TRUE
		`, r.mediaItemID, r.season, r.episode).Scan(&activeSrcCount)
		if activeSrcCount > 0 {
			s.recordEpisodeOnline(ctx, r.mediaItemID, r.season, r.episode)
			summary.Online++
		} else {
			_, del, _ := s.recordEpisodeFailure(ctx, r.mediaItemID, r.season, r.episode, r.epTitle, r.target, "", "no_active_sources")
			if del {
				summary.Deleted++
			} else {
				summary.Hidden++
			}
		}
	}

	// Proactively spot-check latest & first episodes of top trending active series (like Live TV periodic health scan)
	type trendRow struct {
		id        string
		provider  string
		detailURL string
	}
	tRows, tErr := s.Pool.Query(ctx, `
		SELECT id, provider, detail_url
		FROM media_items
		WHERE is_active = TRUE AND admin_disabled = FALSE AND format <> 'movie'
		  AND provider IN ('ah', 'ld', 'ha', 'ax') AND detail_url <> ''
		ORDER BY trending_score DESC, updated_at DESC
		LIMIT 2
	`)
	if tErr == nil {
		var trends []trendRow
		for tRows.Next() {
			var tr trendRow
			if tRows.Scan(&tr.id, &tr.provider, &tr.detailURL) == nil {
				trends = append(trends, tr)
			}
		}
		tRows.Close()

		for _, tr := range trends {
			if ctx.Err() != nil {
				break
			}
			details, dErr := s.AnimeEngine.LoadShowDetails(ctx, tr.provider, tr.detailURL)
			if dErr != nil || details == nil || len(details.Episodes) == 0 {
				continue
			}
			// Spot-check up to 2 boundary episodes (latest & episode 1) per show to detect missing episodes early
			probes := []animeengine.EpisodeItem{details.Episodes[0]}
			if lastIdx := len(details.Episodes) - 1; lastIdx > 0 {
				probes = append(probes, details.Episodes[lastIdx])
			}
			for _, ep := range probes {
				if ep.Target == "" || ctx.Err() != nil {
					continue
				}
				summary.Total++
				epSeason := max(1, ep.Season)
				probeCtx, pCancel := context.WithTimeout(ctx, 65*time.Second)
				stream, sErr := s.AnimeEngine.ResolveEpisodeStreamDetailed(
					probeCtx, tr.provider, ep.Target, tr.detailURL, details.Title, epSeason, ep.NumericNum, ep.Title, "",
				)
				probeErr := probeCtx.Err()
				pCancel()
				if sErr == nil && stream != nil && len(stream.URLs) > 0 {
					s.recordEpisodeOnline(ctx, tr.id, epSeason, ep.NumericNum)
					summary.Online++
					continue
				}
				if probeErr != nil || ctx.Err() != nil || (sErr != nil && isTransientPlaybackReason(sErr.Error())) {
					continue
				}
				reason := "no_playable_stream"
				if sErr != nil {
					reason = sErr.Error()
				}
				_, del, _ := s.recordEpisodeFailure(ctx, tr.id, epSeason, ep.NumericNum, ep.Title, ep.Target, "", reason)
				if del {
					summary.Deleted++
				} else {
					summary.Hidden++
				}
			}
		}
	}

	return summary, nil
}

// RecoverHiddenAnimeEpisodes re-probes all auto-hidden/offline/auto-deleted AH & HA episodes
// and deactivated shows concurrently and restores every episode whose stream now resolves cleanly.
func (s *Server) RecoverHiddenAnimeEpisodes(ctx context.Context) (checked int, restoredEps int, restoredShows int) {
	if s.Pool == nil || s.AnimeEngine == nil {
		return 0, 0, 0
	}

	type hiddenRow struct {
		mediaItemID string
		showTitle   string
		season      int
		episode     int
		epTitle     string
		target      string
		provider    string
		detailURL   string
		lastError   string
	}

	rows, err := s.Pool.Query(ctx, `
		SELECT eh.media_item_id, m.title, eh.season, eh.episode, eh.episode_title, eh.target,
		       m.provider, m.detail_url, COALESCE(eh.last_error, '')
		FROM episode_health eh
		JOIN media_items m ON m.id = eh.media_item_id
		WHERE m.provider IN ('ah', 'ha', 'ld', 'ax')
		  AND eh.admin_disabled = FALSE
		  AND (eh.is_hidden = TRUE OR eh.health_status IN ('offline', 'deleted') OR eh.deleted_at IS NOT NULL)
		ORDER BY eh.last_checked_at DESC
		LIMIT 1000
	`)
	if err == nil {
		var list []hiddenRow
		for rows.Next() {
			var r hiddenRow
			if rows.Scan(&r.mediaItemID, &r.showTitle, &r.season, &r.episode, &r.epTitle, &r.target, &r.provider, &r.detailURL, &r.lastError) == nil {
				list = append(list, r)
			}
		}
		rows.Close()
		checked = len(list)

		if len(list) > 0 {
			jobs := make(chan hiddenRow, len(list))
			for _, item := range list {
				jobs <- item
			}
			close(jobs)

			var mu sync.Mutex
			var wg sync.WaitGroup
			for w := 0; w < 4; w++ {
				wg.Add(1)
				go func() {
					defer wg.Done()
					for r := range jobs {
						if ctx.Err() != nil {
							continue
						}
						if isTransientPlaybackReason(r.lastError) || r.target == "" {
							s.recordEpisodeOnline(ctx, r.mediaItemID, r.season, r.episode)
							mu.Lock()
							restoredEps++
							mu.Unlock()
							continue
						}
						probeCtx, cancel := context.WithTimeout(ctx, 65*time.Second)
						stream, sErr := s.AnimeEngine.ResolveEpisodeStreamDetailed(
							probeCtx, r.provider, r.target, r.detailURL, r.showTitle, r.season, r.episode, r.epTitle, "",
						)
						probeErr := probeCtx.Err()
						cancel()
						if (sErr == nil && stream != nil && len(stream.URLs) > 0) || probeErr != nil {
							s.recordEpisodeOnline(ctx, r.mediaItemID, r.season, r.episode)
							mu.Lock()
							restoredEps++
							mu.Unlock()
						}
					}
				}()
			}
			wg.Wait()
		}
	}

	// Restore any AH/HA/LD whole media_items accidentally hidden when prior streams were blocked.
	sRows, sErr := s.Pool.Query(ctx, `
		SELECT id, title, provider, detail_url
		FROM media_items
		WHERE provider IN ('ah', 'ha', 'ld', 'ax')
		  AND admin_disabled = FALSE
		  AND (is_active = FALSE OR health_status IN ('offline', 'deleted'))
		  AND detail_url <> ''
		LIMIT 200
	`)
	if sErr == nil {
		type showRow struct {
			id        string
			title     string
			provider  string
			detailURL string
		}
		var shows []showRow
		for sRows.Next() {
			var sr showRow
			if sRows.Scan(&sr.id, &sr.title, &sr.provider, &sr.detailURL) == nil {
				shows = append(shows, sr)
			}
		}
		sRows.Close()

		for _, sr := range shows {
			if ctx.Err() != nil {
				break
			}
			dCtx, dCancel := context.WithTimeout(ctx, 30*time.Second)
			details, dErr := s.AnimeEngine.LoadShowDetails(dCtx, sr.provider, sr.detailURL)
			dCancel()
			if dErr != nil || details == nil || len(details.Episodes) == 0 {
				continue
			}
			ep := details.Episodes[0]
			pCtx, pCancel := context.WithTimeout(ctx, 65*time.Second)
			stream, stErr := s.AnimeEngine.ResolveEpisodeStreamDetailed(
				pCtx, sr.provider, ep.Target, sr.detailURL, sr.title, max(1, ep.Season), ep.NumericNum, ep.Title, "",
			)
			pCancel()
			if stErr == nil && stream != nil && len(stream.URLs) > 0 {
				_, _ = s.Pool.Exec(ctx, `
					UPDATE media_items
					SET is_active = TRUE,
					    health_status = 'online',
					    fail_count = 0,
					    last_error = '',
					    deleted_at = NULL,
					    last_checked_at = NOW(),
					    updated_at = NOW()
					WHERE id = $1 AND admin_disabled = FALSE
				`, sr.id)
				restoredShows++
			}
		}
	}

	if restoredEps > 0 || restoredShows > 0 {
		s.Cache.DeletePrefix(ctx, "catalog:")
		s.Cache.DeletePrefix(ctx, "animeengine:catalog:")
		s.Cache.DeletePrefix(ctx, "animeengine:details:v3:")
	}
	return checked, restoredEps, restoredShows
}

func (s *Server) HandleAdminListNotifications(w http.ResponseWriter, r *http.Request) {
	rows, err := s.Pool.Query(r.Context(), `
		SELECT id::text, kind, severity, title, message, media_item_id, season, episode, is_read, created_at
		FROM admin_notifications
		ORDER BY created_at DESC
		LIMIT 100
	`)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	defer rows.Close()

	notifs := []AdminNotificationDTO{}
	unread := 0
	for rows.Next() {
		var dto AdminNotificationDTO
		var ts time.Time
		if rows.Scan(&dto.ID, &dto.Kind, &dto.Severity, &dto.Title, &dto.Message, &dto.MediaItemID, &dto.Season, &dto.Episode, &dto.IsRead, &ts) == nil {
			dto.CreatedAt = ts.UTC().Format(time.RFC3339)
			if !dto.IsRead {
				unread++
			}
			notifs = append(notifs, dto)
		}
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "unreadCount": unread, "notifications": notifs})
}

func (s *Server) HandleAdminMarkNotificationsRead(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID  string `json:"id"`
		All bool   `json:"all"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	if body.All || strings.TrimSpace(body.ID) == "" {
		_, _ = s.Pool.Exec(r.Context(), `UPDATE admin_notifications SET is_read = TRUE WHERE is_read = FALSE`)
	} else {
		_, _ = s.Pool.Exec(r.Context(), `UPDATE admin_notifications SET is_read = TRUE WHERE id::text = $1`, strings.TrimSpace(body.ID))
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) HandleAdminListEpisodeHealth(w http.ResponseWriter, r *http.Request) {
	rows, err := s.Pool.Query(r.Context(), `
		SELECT eh.id::text, eh.media_item_id, COALESCE(m.title, eh.media_item_id), COALESCE(m.provider, ''),
		       eh.season, eh.episode, eh.episode_title, eh.target, eh.is_hidden, eh.admin_disabled,
		       eh.health_status, eh.fail_count, eh.last_error, eh.last_checked_at, eh.deleted_at
		FROM episode_health eh
		LEFT JOIN media_items m ON m.id = eh.media_item_id
		ORDER BY eh.is_hidden DESC, eh.fail_count DESC, eh.last_checked_at DESC
		LIMIT 200
	`)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	defer rows.Close()

	items := []AdminEpisodeHealthDTO{}
	for rows.Next() {
		var dto AdminEpisodeHealthDTO
		var checked time.Time
		var deleted *time.Time
		if rows.Scan(
			&dto.ID, &dto.MediaItemID, &dto.MediaTitle, &dto.Provider,
			&dto.Season, &dto.Episode, &dto.EpisodeTitle, &dto.Target, &dto.IsHidden, &dto.AdminDisabled,
			&dto.HealthStatus, &dto.FailCount, &dto.LastError, &checked, &deleted,
		) == nil {
			dto.LastCheckedAt = checked.UTC().Format(time.RFC3339)
			if deleted != nil {
				dto.DeletedAt = deleted.UTC().Format(time.RFC3339)
			}
			items = append(items, dto)
		}
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "episodes": items})
}

func (s *Server) HandleAdminUpdateEpisodeHealth(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var body struct {
		Active bool `json:"active"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_json"})
		return
	}
	if body.Active {
		var mediaID string
		var season, ep int
		err := s.Pool.QueryRow(r.Context(), `
			UPDATE episode_health
			SET admin_disabled = FALSE, is_hidden = FALSE, health_status = 'online', fail_count = 0, last_error = '', deleted_at = NULL, last_checked_at = NOW()
			WHERE id::text = $1
			RETURNING media_item_id, season, episode
		`, id).Scan(&mediaID, &season, &ep)
		if err != nil {
			auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		_, _ = s.Pool.Exec(r.Context(), `UPDATE media_sources SET is_active = TRUE, fail_count = 0, last_error = '' WHERE media_item_id = $1 AND season = $2 AND episode = $3`, mediaID, season, ep)
	} else {
		_, err := s.Pool.Exec(r.Context(), `
			UPDATE episode_health
			SET admin_disabled = TRUE, is_hidden = TRUE, health_status = 'disabled', last_checked_at = NOW()
			WHERE id::text = $1
		`, id)
		if err != nil {
			auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return
		}
	}
	s.Cache.DeletePrefix(r.Context(), "catalog:")
	s.Cache.DeletePrefix(r.Context(), "animeengine:details:v3:")
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) HandleAdminDeleteEpisodeHealth(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var mediaID string
	var season, ep int
	err := s.Pool.QueryRow(r.Context(), `DELETE FROM episode_health WHERE id::text = $1 RETURNING media_item_id, season, episode`, id).Scan(&mediaID, &season, &ep)
	if err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	_, _ = s.Pool.Exec(r.Context(), `DELETE FROM media_sources WHERE media_item_id = $1 AND season = $2 AND episode = $3`, mediaID, season, ep)
	s.Cache.DeletePrefix(r.Context(), "catalog:")
	s.Cache.DeletePrefix(r.Context(), "animeengine:details:v3:")
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) HandleAdminVerifyEpisodes(w http.ResponseWriter, r *http.Request) {
	summary, err := s.VerifyTrackedEpisodes(r.Context())
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "summary": summary})
}

func (s *Server) HandleAdminPurgeOfflineEpisodes(w http.ResponseWriter, r *http.Request) {
	tag, err := s.Pool.Exec(r.Context(), `DELETE FROM episode_health WHERE is_hidden = TRUE OR health_status IN ('offline', 'deleted')`)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	_, _ = s.Pool.Exec(r.Context(), `DELETE FROM media_sources WHERE is_active = FALSE`)
	s.Cache.DeletePrefix(r.Context(), "catalog:")
	s.Cache.DeletePrefix(r.Context(), "animeengine:details:v3:")
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "deletedCount": tag.RowsAffected()})
}
