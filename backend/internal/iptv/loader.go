package iptv

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

type LoadReport struct {
	FilesLoaded   int `json:"filesLoaded"`
	ChannelsTotal int `json:"channelsTotal"`
}

type AdminChannelDTO struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	LogoURL        string `json:"logoUrl"`
	Category       string `json:"category"`
	StreamURL      string `json:"streamUrl"`
	IsAlive        bool   `json:"isAlive"`
	AdminDisabled  bool   `json:"adminDisabled"`
	HealthStatus   string `json:"healthStatus"`
	FailCount      int    `json:"failCount"`
	LastError      string `json:"lastError"`
	LatencyMs      int    `json:"latencyMs"`
	PlaylistFile   string `json:"playlistFile"`
	LastCheckedAt  string `json:"lastCheckedAt"`
	LastPlayedOkAt string `json:"lastPlayedOkAt"`
}

type ReverifySummary struct {
	Total   int `json:"total"`
	Online  int `json:"online"`
	Offline int `json:"offline"`
	Deleted int `json:"deleted"`
}

type ChannelMirrorDTO struct {
	Label      string `json:"label"`
	StreamURL  string `json:"streamUrl"`
	SourceType string `json:"sourceType"`
	Quality    string `json:"quality,omitempty"`
	Height     int    `json:"height,omitempty"`
	Provider   string `json:"provider,omitempty"`
}

type LiveChannelDTO struct {
	ID              string             `json:"id"`
	Name            string             `json:"name"`
	LogoText        string             `json:"logoText"`
	LogoURL         string             `json:"logoUrl"`
	LogoClass       string             `json:"logoClass"`
	Dot             string             `json:"dot"`
	Active          bool               `json:"active"`
	Category        string             `json:"category"`
	Popular         bool               `json:"popular"`
	HasLiveEpg      bool               `json:"hasLiveEpg"`
	NowPlaying      string             `json:"nowPlaying"`
	NowStart        string             `json:"nowStart,omitempty"`
	NowEnd          string             `json:"nowEnd,omitempty"`
	NowProgressPct  int                `json:"nowProgressPct"`
	NowDescription  string             `json:"nowDescription,omitempty"`
	NowIcon         string             `json:"nowIcon,omitempty"`
	NextUp          string             `json:"nextUp"`
	NextStart       string             `json:"nextStart,omitempty"`
	Number          int                `json:"number"`
	StreamURL       string             `json:"streamUrl"`
	SourceType      string             `json:"sourceType"`
	PopularityScore int                `json:"popularityScore"`
	Tracked         bool               `json:"tracked,omitempty"`
	TrackGroup      string             `json:"trackGroup,omitempty"`
	SportCategory   string             `json:"sportCategory,omitempty"`
	Region          string             `json:"region,omitempty"`
	Description     string             `json:"description,omitempty"`
	Mirrors         []ChannelMirrorDTO `json:"mirrors,omitempty"`
}

type EPGSlotDTO struct {
	ID              string `json:"id"`
	Title           string `json:"title"`
	Description     string `json:"description,omitempty"`
	Category        string `json:"category"`
	StartOffsetMins int    `json:"startOffsetMins"`
	DurationMins    int    `json:"durationMins"`
	StartTime       string `json:"startTime"`
	EndTime         string `json:"endTime"`
	ProgressPct     int    `json:"progressPct"`
	IsLiveNow       bool   `json:"isLiveNow"`
	Backdrop        string `json:"backdrop"`
	Ambient         string `json:"ambient"`
}

type EPGRowDTO struct {
	Channel LiveChannelDTO `json:"channel"`
	Slots   []EPGSlotDTO   `json:"slots"`
}

// LoadLocalPlaylists scans dir for all .m3u / .m3u8 files and upserts channels into Postgres.
func LoadLocalPlaylists(ctx context.Context, dir string, pool *pgxpool.Pool) (*LoadReport, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}

	report := &LoadReport{}
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		lower := strings.ToLower(entry.Name())
		if !strings.HasSuffix(lower, ".m3u") && !strings.HasSuffix(lower, ".m3u8") {
			continue
		}
		fullPath := filepath.Join(dir, entry.Name())
		f, err := os.Open(fullPath)
		if err != nil {
			continue
		}
		parsed, err := ParseM3U(f)
		f.Close()
		if err != nil {
			continue
		}

		report.FilesLoaded++
		for idx, ch := range parsed {
			popScore := max(10, 100-idx)
			_, err := pool.Exec(ctx, `
				INSERT INTO live_channels (
					id, tvg_id, name, logo_url, group_title, language, stream_url,
					is_alive, admin_disabled, health_status, fail_count, last_error, latency_ms, playlist_file, popularity_score, last_checked_at
				) VALUES ($1,$2,$3,$4,$5,$6,$7,TRUE,FALSE,'online',0,'',$8,$9,$10,NOW())
				ON CONFLICT (stream_url) DO UPDATE SET
					name = EXCLUDED.name,
					logo_url = CASE WHEN EXCLUDED.logo_url <> '' THEN EXCLUDED.logo_url ELSE live_channels.logo_url END,
					group_title = EXCLUDED.group_title,
					is_alive = CASE WHEN live_channels.admin_disabled THEN FALSE ELSE TRUE END,
					health_status = CASE WHEN live_channels.admin_disabled THEN 'disabled' ELSE 'online' END,
					fail_count = CASE WHEN live_channels.admin_disabled THEN live_channels.fail_count ELSE 0 END,
					last_error = CASE WHEN live_channels.admin_disabled THEN live_channels.last_error ELSE '' END,
					playlist_file = EXCLUDED.playlist_file,
					popularity_score = GREATEST(live_channels.popularity_score, EXCLUDED.popularity_score),
					last_checked_at = NOW()
			`, ch.ID, ch.TvgID, ch.Name, ch.LogoURL, ch.GroupTitle, ch.Language, ch.StreamURL, ch.LatencyMs, entry.Name(), popScore)
			if err == nil {
				report.ChannelsTotal++
			}
		}
	}
	return report, nil
}

func ambientByCategory(grp string) string {
	switch strings.ToLower(strings.TrimSpace(grp)) {
	case "sports":
		return "rgba(16, 135, 92, 0.30)"
	case "news":
		return "rgba(148, 36, 48, 0.28)"
	case "anime":
		return "rgba(92, 74, 168, 0.30)"
	case "documentary":
		return "rgba(46, 128, 118, 0.28)"
	case "movies":
		return "rgba(180, 128, 62, 0.28)"
	default:
		return "rgba(56, 102, 184, 0.28)"
	}
}

func computeProgressPct(now, start, end time.Time) int {
	total := end.Sub(start).Seconds()
	if total <= 0 {
		return 0
	}
	elapsed := now.Sub(start).Seconds()
	if elapsed <= 0 {
		return 0
	}
	pct := int((elapsed / total) * 100.0)
	if pct > 100 {
		return 100
	}
	return pct
}

func ListChannels(ctx context.Context, pool *pgxpool.Pool, userID, category string, limit, offset int) ([]LiveChannelDTO, error) {
	return ListChannelsWithSearch(ctx, pool, userID, category, "", limit, offset)
}

func ListChannelsWithSearch(ctx context.Context, pool *pgxpool.Pool, userID, category, query string, limit, offset int) ([]LiveChannelDTO, error) {
	if limit <= 0 {
		limit = 100
	}
	if offset < 0 {
		offset = 0
	}
	q := strings.TrimSpace(query)

	fetchLimit := max(limit*3, 250)
	if fetchLimit > 1500 {
		fetchLimit = 1500
	}

	rows, err := pool.Query(ctx, `
		SELECT c.id, c.name, c.logo_url, c.group_title, c.stream_url, c.popularity_score,
		       COALESCE(cw.watch_count, 0) AS user_watches,
		       COALESCE(nowp.title, '') AS now_title,
		       COALESCE(nowp.description, '') AS now_desc,
		       COALESCE(nowp.icon_url, '') AS now_icon,
		       nowp.start_time AS now_start,
		       nowp.end_time AS now_end,
		       COALESCE(nextp.title, '') AS next_title,
		       nextp.start_time AS next_start
		FROM live_channels c
		LEFT JOIN channel_watch_history cw ON cw.channel_id = c.id AND cw.user_id::text = $1
		LEFT JOIN LATERAL (
			SELECT title, description, icon_url, start_time, end_time
			FROM epg_programs ep
			WHERE ep.channel_id = c.id AND ep.start_time <= NOW() AND ep.end_time > NOW()
			ORDER BY ep.start_time DESC
			LIMIT 1
		) nowp ON TRUE
		LEFT JOIN LATERAL (
			SELECT title, start_time
			FROM epg_programs ep2
			WHERE ep2.channel_id = c.id AND ep2.start_time >= NOW()
			ORDER BY ep2.start_time ASC
			LIMIT 1
		) nextp ON TRUE
		WHERE c.is_alive = TRUE
		  AND c.admin_disabled = FALSE
		  AND ($2 = '' OR LOWER(c.group_title) = LOWER($2))
		  AND ($3 = '' OR c.name ILIKE '%' || $3 || '%' OR c.group_title ILIKE '%' || $3 || '%' OR COALESCE(nowp.title, '') ILIKE '%' || $3 || '%' OR COALESCE(nextp.title, '') ILIKE '%' || $3 || '%')
		ORDER BY (nowp.title IS NOT NULL) DESC, user_watches DESC, c.popularity_score DESC, c.name ASC
		LIMIT $4
	`, userID, category, q, fetchLimit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	now := time.Now().UTC()
	logoClasses := []string{"ch-ps1", "ch-bbc", "ch-animax", "ch-disc", "ch-cn", "ch-espn"}
	var rawOut []LiveChannelDTO
	idx := 0
	for rows.Next() {
		var id, name, logoURL, grp, streamURL string
		var popScore, userWatches int
		var nowTitle, nowDesc, nowIcon, nextTitle string
		var nowStart, nowEnd, nextStart *time.Time
		if err := rows.Scan(
			&id, &name, &logoURL, &grp, &streamURL, &popScore, &userWatches,
			&nowTitle, &nowDesc, &nowIcon, &nowStart, &nowEnd, &nextTitle, &nextStart,
		); err != nil {
			continue
		}
		qLabel, qHeight := ExtractChannelQualityTier(name, streamURL)
		displayName := StripChannelQualityTokens(name)
		if displayName == "" {
			displayName = name
		}
		shortText := displayName
		if len(shortText) > 12 {
			shortText = strings.TrimSpace(shortText[:12])
		}
		dot := "green"
		if strings.EqualFold(grp, "News") {
			dot = "red"
		}
		mirrorLabel := "Free"
		if qLabel != "" && qLabel != "Auto" {
			mirrorLabel = "Free " + qLabel
		}
		engScore := ChannelEnglishPriorityScore(name, grp, "")
		effPop := popScore + engScore
		if userWatches > 0 {
			effPop += userWatches * 5
		}
		dto := LiveChannelDTO{
			ID:              id,
			Name:            displayName,
			LogoText:        strings.ToUpper(shortText),
			LogoURL: func() string {
				if sp, ok := MatchTrackedChannel(name, id); ok {
					return PreferTransparentChannelLogo(logoURL, sp.LogoURL, sp.CanonicalKey, sp.HintBase, sp.EPGIDHint, name)
				}
				return PreferTransparentChannelLogo(logoURL, "", name, id)
			}(),
			LogoClass:       logoClasses[idx%len(logoClasses)],
			Dot:             dot,
			Active:          true,
			Category:        grp,
			Popular:         effPop >= 70 || userWatches > 0,
			HasLiveEpg:      nowTitle != "",
			NowPlaying:      nowTitle,
			NowDescription:  nowDesc,
			NowIcon:         nowIcon,
			NextUp:          nextTitle,
			Number:          101 + idx,
			StreamURL:       streamURL,
			SourceType:      "hls",
			PopularityScore: effPop,
			Region:          ExtractChannelCountryEdition(name),
			Mirrors: []ChannelMirrorDTO{
				{
					Label:      mirrorLabel,
					StreamURL:  streamURL,
					SourceType: "hls",
					Quality:    qLabel,
					Height:     qHeight,
					Provider:   "free",
				},
			},
		}
		if nowStart != nil && nowEnd != nil {
			dto.NowStart = nowStart.UTC().Format(time.RFC3339)
			dto.NowEnd = nowEnd.UTC().Format(time.RFC3339)
			dto.NowProgressPct = computeProgressPct(now, *nowStart, *nowEnd)
		}
		if nextStart != nil {
			dto.NextStart = nextStart.UTC().Format(time.RFC3339)
		}
		rawOut = append(rawOut, dto)
		idx++
	}

	grouped := GroupLiveChannelDTOs(rawOut)
	if offset >= len(grouped) {
		return []LiveChannelDTO{}, nil
	}
	end := min(len(grouped), offset+limit)
	res := grouped[offset:end]
	for i := range res {
		res[i].Number = 101 + offset + i
	}
	return res, nil
}

func mirrorDefaultOrderRank(height int) int {
	switch height {
	case 1080:
		return 0
	case 720:
		return 1
	case 2160:
		return 2
	case 480:
		return 3
	case 360:
		return 4
	default:
		return 5
	}
}

// GroupLiveChannelDTOs merges exact same-channel quality variants (360p/720p/1080p/4K) and US state affiliates
// into single clean channel entries with quality-tagged failover mirrors, prioritizing English-speaking channels.
func GroupLiveChannelDTOs(raw []LiveChannelDTO) []LiveChannelDTO {
	out := make([]LiveChannelDTO, 0, len(raw))
	idxByKey := make(map[string]int, len(raw))
	for _, ch := range raw {
		if ch.StreamURL == "" {
			continue
		}
		rawName := ch.Name
		gKey, cleanLabel := CanonicalChannelGroupingKey(rawName)
		if gKey == "" {
			gKey = ch.ID
		}
		if len(ch.Mirrors) == 0 {
			ql, qh := ExtractChannelStreamVariantLabel(rawName, ch.StreamURL)
			lbl := "Free"
			if ql != "" && ql != "Auto" {
				lbl = "Free " + ql
			}
			ch.Mirrors = []ChannelMirrorDTO{{
				Label:      lbl,
				StreamURL:  ch.StreamURL,
				SourceType: ch.SourceType,
				Quality:    ql,
				Height:     qh,
				Provider:   "free",
			}}
		}
		if cleanLabel != "" {
			ch.Name = cleanLabel
		}
		if existingIdx, ok := idxByKey[gKey]; ok {
			ex := &out[existingIdx]
			if ex.LogoURL == "" && ch.LogoURL != "" {
				ex.LogoURL = ch.LogoURL
			}
			if !ex.HasLiveEpg && ch.HasLiveEpg {
				ex.HasLiveEpg = true
				ex.NowPlaying = ch.NowPlaying
				ex.NowDescription = ch.NowDescription
				ex.NowIcon = ch.NowIcon
				ex.NowStart = ch.NowStart
				ex.NowEnd = ch.NowEnd
				ex.NowProgressPct = ch.NowProgressPct
				ex.NextUp = ch.NextUp
			}
			if ch.PopularityScore > ex.PopularityScore {
				ex.PopularityScore = ch.PopularityScore
				ex.Popular = ch.Popular || ex.Popular
			}
			for _, m := range ch.Mirrors {
				dup := false
				for _, em := range ex.Mirrors {
					if em.StreamURL == m.StreamURL {
						dup = true
						break
					}
				}
				if !dup {
					ex.Mirrors = append(ex.Mirrors, m)
				}
			}
			sort.SliceStable(ex.Mirrors, func(i, j int) bool {
				return mirrorDefaultOrderRank(ex.Mirrors[i].Height) < mirrorDefaultOrderRank(ex.Mirrors[j].Height)
			})
			ex.StreamURL = ex.Mirrors[0].StreamURL
			continue
		}
		idxByKey[gKey] = len(out)
		out = append(out, ch)
	}
	out = mergeEditionlessPublicChannels(out)
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].HasLiveEpg != out[j].HasLiveEpg {
			return out[i].HasLiveEpg
		}
		return out[i].PopularityScore > out[j].PopularityScore
	})
	return out
}

func mergeEditionlessPublicChannels(list []LiveChannelDTO) []LiveChannelDTO {
	if len(list) <= 1 {
		return list
	}
	baseEditions := make(map[string]map[string]int, len(list))
	for _, ch := range list {
		gk, _ := CanonicalChannelGroupingKey(ch.Name)
		if idx := strings.LastIndex(gk, ":"); idx > 0 {
			base, ed := gk[:idx], gk[idx+1:]
			if baseEditions[base] == nil {
				baseEditions[base] = make(map[string]int)
			}
			baseEditions[base][ed]++
		}
	}
	idxByResolvedKey := make(map[string]int, len(list))
	merged := make([]LiveChannelDTO, 0, len(list))
	for _, ch := range list {
		gk, _ := CanonicalChannelGroupingKey(ch.Name)
		resolved := gk
		if !strings.Contains(gk, ":") && len(baseEditions[gk]) == 1 {
			for ed := range baseEditions[gk] {
				resolved = gk + ":" + ed
			}
		}
		if existingIdx, ok := idxByResolvedKey[resolved]; ok {
			ex := &merged[existingIdx]
			for _, m := range ch.Mirrors {
				dup := false
				for _, em := range ex.Mirrors {
					if em.StreamURL == m.StreamURL {
						dup = true
						break
					}
				}
				if !dup {
					ex.Mirrors = append(ex.Mirrors, m)
				}
			}
			sort.SliceStable(ex.Mirrors, func(i, j int) bool {
				return mirrorDefaultOrderRank(ex.Mirrors[i].Height) < mirrorDefaultOrderRank(ex.Mirrors[j].Height)
			})
			if len(ex.Mirrors) > 0 {
				ex.StreamURL = ex.Mirrors[0].StreamURL
			}
			continue
		}
		idxByResolvedKey[resolved] = len(merged)
		merged = append(merged, ch)
	}
	return merged
}

func queryRealEPGSlots(ctx context.Context, pool *pgxpool.Pool, ch LiveChannelDTO, now time.Time) []EPGSlotDTO {
	winEnd := now.Add(6 * time.Hour)
	rows, err := pool.Query(ctx, `
		SELECT id, title, description, category, icon_url, start_time, end_time
		FROM epg_programs
		WHERE channel_id = $1 AND end_time > $2 AND start_time < $3
		ORDER BY start_time ASC
		LIMIT 64
	`, ch.ID, now, winEnd)
	if err != nil {
		return []EPGSlotDTO{}
	}
	defer rows.Close()

	amb := ambientByCategory(ch.Category)
	slots := []EPGSlotDTO{}
	for rows.Next() {
		var progID int64
		var title, desc, cat, iconURL string
		var startT, endT time.Time
		if err := rows.Scan(&progID, &title, &desc, &cat, &iconURL, &startT, &endT); err != nil {
			continue
		}
		slots = append(slots, BuildEPGSlotFromProgram(
			ch.ID+"-"+strconv.FormatInt(progID, 10),
			title,
			desc,
			cat,
			iconURL,
			ch.Category,
			ch.LogoURL,
			amb,
			startT,
			endT,
			now,
		))
	}
	clean := NormalizeNonOverlappingSlots(slots)
	if ok, _ := AssessEPGSlotsAccuracy(ch.Name, ch.Category, ch.TrackGroup, clean); !ok {
		clean = nil
	}
	if len(clean) == 0 {
		if onlineSlots := LookupPopularOnlineEPG(ctx, ch.ID, ch.Name, ch.Category, ch.LogoURL, now); len(onlineSlots) > 0 {
			clean = onlineSlots
		}
	}
	return clean
}

func BuildEPG(ctx context.Context, pool *pgxpool.Pool, userID string) ([]EPGRowDTO, error) {
	// ListChannels already sorts channels with real active EPG (nowp.title IS NOT NULL) first!
	channels, err := ListChannels(ctx, pool, userID, "", 30, 0)
	if err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	var withRealSlots []EPGRowDTO
	var fallbackEmpty []EPGRowDTO

	for _, ch := range channels {
		slots := queryRealEPGSlots(ctx, pool, ch, now)
		if len(slots) > 0 {
			withRealSlots = append(withRealSlots, EPGRowDTO{Channel: ch, Slots: slots})
			if len(withRealSlots) >= 25 {
				break
			}
		} else if len(fallbackEmpty) < 7 {
			fallbackEmpty = append(fallbackEmpty, EPGRowDTO{Channel: ch, Slots: []EPGSlotDTO{}})
		}
	}

	if len(withRealSlots) > 0 {
		return withRealSlots, nil
	}
	return fallbackEmpty, nil
}

// BuildChannelEPG builds a real 6-hour timeline EPG row (360 mins) for a single channel ID from epg_programs.
func BuildChannelEPG(ctx context.Context, pool *pgxpool.Pool, channelID string) (*EPGRowDTO, error) {
	channels, err := ListChannels(ctx, pool, "", "", 150, 0)
	if err == nil {
		for _, ch := range channels {
			if ch.ID == channelID {
				slots := queryRealEPGSlots(ctx, pool, ch, time.Now().UTC())
				row := EPGRowDTO{Channel: ch, Slots: slots}
				return &row, nil
			}
		}
	}

	var id, name, logoURL, grp, streamURL string
	var popScore int
	err = pool.QueryRow(ctx, `
		SELECT id, name, logo_url, group_title, stream_url, popularity_score
		FROM live_channels
		WHERE id = $1
	`, channelID).Scan(&id, &name, &logoURL, &grp, &streamURL, &popScore)
	if err != nil {
		return nil, err
	}

	shortText := name
	if len(shortText) > 12 {
		shortText = strings.TrimSpace(shortText[:12])
	}
	dot := "green"
	if strings.EqualFold(grp, "News") {
		dot = "red"
	}
	ch := LiveChannelDTO{
		ID:              id,
		Name:            name,
		LogoText:        strings.ToUpper(shortText),
		LogoURL: func() string {
			if sp, ok := MatchTrackedChannel(name, id); ok {
				return PreferTransparentChannelLogo(logoURL, sp.LogoURL, sp.CanonicalKey, sp.HintBase, sp.EPGIDHint, name)
			}
			return PreferTransparentChannelLogo(logoURL, "", name, id)
		}(),
		LogoClass:       "ch-ps1",
		Dot:             dot,
		Active:          true,
		Category:        grp,
		Popular:         popScore >= 70,
		Number:          101,
		StreamURL:       streamURL,
		SourceType:      "hls",
		PopularityScore: popScore,
	}
	slots := queryRealEPGSlots(ctx, pool, ch, time.Now().UTC())
	if slots == nil {
		slots = []EPGSlotDTO{}
	}
	if len(slots) > 0 && slots[0].IsLiveNow {
		ch.HasLiveEpg = true
		ch.NowPlaying = slots[0].Title
		ch.NowDescription = slots[0].Description
		ch.NowStart = slots[0].StartTime
		ch.NowEnd = slots[0].EndTime
		ch.NowProgressPct = slots[0].ProgressPct
	}
	row := EPGRowDTO{Channel: ch, Slots: slots}
	return &row, nil
}

// BuildEPGForChannelIDs builds live EPG rows on demand for a batch of up to 30 lazy-loaded channels.
func BuildEPGForChannelIDs(ctx context.Context, pool *pgxpool.Pool, channelIDs []string) []EPGRowDTO {
	if pool == nil || len(channelIDs) == 0 {
		return []EPGRowDTO{}
	}
	byID := make(map[string]LiveChannelDTO)
	if channels, err := ListChannels(ctx, pool, "", "", 150, 0); err == nil {
		for _, ch := range channels {
			byID[ch.ID] = ch
		}
	}
	now := time.Now().UTC()
	out := make([]EPGRowDTO, 0, min(len(channelIDs), 30))
	seen := make(map[string]bool, len(channelIDs))
	for _, rawID := range channelIDs {
		id := strings.TrimSpace(rawID)
		if id == "" || seen[id] || strings.HasPrefix(id, "iptv_ch_") || strings.HasPrefix(id, "viu_ch_") {
			continue
		}
		seen[id] = true
		if ch, ok := byID[id]; ok {
			slots := queryRealEPGSlots(ctx, pool, ch, now)
			if slots == nil {
				slots = []EPGSlotDTO{}
			}
			out = append(out, EPGRowDTO{Channel: ch, Slots: slots})
		} else if row, err := BuildChannelEPG(ctx, pool, id); err == nil && row != nil {
			out = append(out, *row)
		}
		if len(out) >= 30 {
			break
		}
	}
	return out
}

// ListAllChannelsForAdmin returns all live_channels rows (online, offline, and admin-disabled) for the admin tracker.
func ListAllChannelsForAdmin(ctx context.Context, pool *pgxpool.Pool) ([]AdminChannelDTO, error) {
	rows, err := pool.Query(ctx, `
		SELECT id, name, logo_url, group_title, stream_url, is_alive, admin_disabled,
		       health_status, fail_count, last_error, latency_ms, playlist_file,
		       last_checked_at, last_played_ok_at
		FROM live_channels
		ORDER BY
			CASE health_status
				WHEN 'offline' THEN 0
				WHEN 'degraded' THEN 1
				WHEN 'disabled' THEN 2
				ELSE 3
			END,
			fail_count DESC,
			popularity_score DESC,
			name ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []AdminChannelDTO{}
	for rows.Next() {
		var dto AdminChannelDTO
		var checkedAt time.Time
		var okAt *time.Time
		if err := rows.Scan(
			&dto.ID, &dto.Name, &dto.LogoURL, &dto.Category, &dto.StreamURL,
			&dto.IsAlive, &dto.AdminDisabled, &dto.HealthStatus, &dto.FailCount,
			&dto.LastError, &dto.LatencyMs, &dto.PlaylistFile, &checkedAt, &okAt,
		); err != nil {
			continue
		}
		dto.LastCheckedAt = checkedAt.UTC().Format(time.RFC3339)
		if okAt != nil {
			dto.LastPlayedOkAt = okAt.UTC().Format(time.RFC3339)
		}
		out = append(out, dto)
	}
	return out, nil
}

// ExportActivePlaylist rewrites outPath atomically from currently active, non-disabled live_channels.
func ExportActivePlaylist(ctx context.Context, pool *pgxpool.Pool, outPath string) (int, error) {
	rows, err := pool.Query(ctx, `
		SELECT id, tvg_id, name, logo_url, group_title, language, stream_url, latency_ms
		FROM live_channels
		WHERE is_alive = TRUE AND admin_disabled = FALSE
		ORDER BY popularity_score DESC, name ASC
	`)
	if err != nil {
		return 0, err
	}
	defer rows.Close()

	var entries []ChannelEntry
	for rows.Next() {
		var ch ChannelEntry
		if err := rows.Scan(&ch.ID, &ch.TvgID, &ch.Name, &ch.LogoURL, &ch.GroupTitle, &ch.Language, &ch.StreamURL, &ch.LatencyMs); err == nil {
			entries = append(entries, ch)
		}
	}

	if err := os.MkdirAll(filepath.Dir(outPath), 0o755); err != nil {
		return 0, err
	}
	tmpPath := outPath + ".tmp"
	f, err := os.Create(tmpPath)
	if err != nil {
		return 0, err
	}
	if err := WriteM3U(f, entries); err != nil {
		f.Close()
		_ = os.Remove(tmpPath)
		return 0, err
	}
	if err := f.Close(); err != nil {
		return 0, err
	}
	if err := os.Rename(tmpPath, outPath); err != nil {
		return 0, err
	}
	return len(entries), nil
}

// ReverifyExistingChannels probes every stored channel concurrently with strict browser CORS+segment checks,
// deactivates failing channels, auto-deletes channels hitting autoDeleteThreshold, and rewrites live_verified.m3u.
func ReverifyExistingChannels(ctx context.Context, pool *pgxpool.Pool, playlistsDir, origin string, autoDeleteThreshold int) (*ReverifySummary, error) {
	type chRow struct {
		id            string
		streamURL     string
		adminDisabled bool
	}
	rows, err := pool.Query(ctx, `SELECT id, stream_url, admin_disabled FROM live_channels`)
	if err != nil {
		return nil, err
	}
	var list []chRow
	for rows.Next() {
		var r chRow
		if err := rows.Scan(&r.id, &r.streamURL, &r.adminDisabled); err == nil {
			list = append(list, r)
		}
	}
	rows.Close()

	client := &http.Client{
		Timeout: 5 * time.Second,
		Transport: &http.Transport{
			MaxIdleConns:        40,
			MaxIdleConnsPerHost: 4,
			IdleConnTimeout:     10 * time.Second,
		},
	}

	type outcome struct {
		row chRow
		res ProbeResult
	}
	jobs := make(chan chRow, len(list))
	results := make(chan outcome, len(list))
	for _, item := range list {
		jobs <- item
	}
	close(jobs)

	var wg sync.WaitGroup
	workers := 24
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for item := range jobs {
				if item.adminDisabled {
					results <- outcome{row: item, res: ProbeResult{OK: false, Reason: "admin_disabled"}}
					continue
				}
				results <- outcome{row: item, res: ProbeStreamDeep(ctx, client, item.streamURL, origin)}
			}
		}()
	}
	wg.Wait()
	close(results)

	summary := &ReverifySummary{Total: len(list)}
	for out := range results {
		if out.row.adminDisabled {
			continue
		}
		if out.res.OK {
			summary.Online++
			_, _ = pool.Exec(ctx, `
				UPDATE live_channels
				SET is_alive = TRUE, health_status = 'online', fail_count = 0, last_error = '',
				    latency_ms = $2, last_checked_at = NOW()
				WHERE id = $1 AND admin_disabled = FALSE
			`, out.row.id, out.res.LatencyMs)
			continue
		}

		var newFails int
		err := pool.QueryRow(ctx, `
			UPDATE live_channels
			SET is_alive = FALSE,
			    health_status = 'offline',
			    fail_count = fail_count + 1,
			    last_error = $2,
			    last_checked_at = NOW()
			WHERE id = $1 AND admin_disabled = FALSE
			RETURNING fail_count
		`, out.row.id, out.res.Reason).Scan(&newFails)
		if err == nil && autoDeleteThreshold > 0 && newFails >= autoDeleteThreshold {
			if _, delErr := pool.Exec(ctx, `DELETE FROM live_channels WHERE id = $1`, out.row.id); delErr == nil {
				summary.Deleted++
				continue
			}
		}
		summary.Offline++
	}

	if playlistsDir != "" {
		_, _ = ExportActivePlaylist(ctx, pool, filepath.Join(playlistsDir, "live_verified.m3u"))
	}
	return summary, nil
}
