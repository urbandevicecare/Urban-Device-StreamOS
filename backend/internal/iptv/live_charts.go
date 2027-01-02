package iptv

import (
	"context"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ChartShowEntry represents a popular show scraped from BARB, Nielsen, or TVMaze Networks.
type ChartShowEntry struct {
	Title           string `json:"title"`
	NormalizedTitle string `json:"normalizedTitle"`
	Source          string `json:"source"`   // "barb" | "nielsen" | "tvmaze"
	Rank            int    `json:"rank"`
	Network         string `json:"network"`
	NetworkKey      string `json:"networkKey"`
	Category        string `json:"category"`
	Description     string `json:"description,omitempty"`
	ImageURL        string `json:"imageUrl,omitempty"`
	Badge           string `json:"badge"`
	Score           int    `json:"score"`
}

// SportsUpcomingEntry represents a live or upcoming European Football, F1, Boxing, MMA/Fight, or Tennis event.
type SportsUpcomingEntry struct {
	ID            string   `json:"id"`
	Title         string   `json:"title"`
	SportKind     string   `json:"sportKind"` // "Football" | "Formula 1" | "Boxing" | "Fights" | "Tennis" | "Wrestling"
	Competition   string   `json:"competition"`
	Badge         string   `json:"badge"`
	StartTime     string   `json:"startTime"`
	TimeLabel     string   `json:"timeLabel"`
	IsLiveNow     bool     `json:"isLiveNow"`
	Description   string   `json:"description,omitempty"`
	PosterURL     string   `json:"posterUrl,omitempty"`
	PreferredKeys []string `json:"preferredKeys,omitempty"`
	Score         int      `json:"score"`
}

// LivePopularUpcomingDTO is a live/upcoming show or sporting event verified to air on one of the user's available channels.
type LivePopularUpcomingDTO struct {
	ID             string `json:"id"`
	Title          string `json:"title"`
	Subtitle       string `json:"subtitle"`
	Category       string `json:"category"`
	SourceBadge    string `json:"sourceBadge"`
	SourceKind     string `json:"sourceKind"` // "barb" | "nielsen" | "tvmaze" | "sports" | "viu_epg" | "epg"
	Provider       string `json:"provider,omitempty"`
	FixtureID      string `json:"fixtureId,omitempty"`
	ChannelID      string `json:"channelId"`
	ChannelName    string `json:"channelName"`
	ChannelLogoURL string `json:"channelLogoUrl,omitempty"`
	StreamURL      string `json:"streamUrl,omitempty"`
	SourceType     string `json:"sourceType,omitempty"`
	StartTime      string `json:"startTime,omitempty"`
	EndTime        string `json:"endTime,omitempty"`
	TimeLabel      string `json:"timeLabel"`
	IsLiveNow      bool   `json:"isLiveNow"`
	Description    string `json:"description,omitempty"`
	PosterURL      string `json:"posterUrl,omitempty"`
	Backdrop       string `json:"backdrop,omitempty"`
	Ambient        string `json:"ambient,omitempty"`
	Popularity     int    `json:"popularity"`
}

// ChartsAndSportsSnapshot caches fetched chart shows, TVMaze network airings, and upcoming F1/Boxing/MMA/Tennis/Football events.
type ChartsAndSportsSnapshot struct {
	FetchedAt       time.Time             `json:"fetchedAt"`
	ChartShows      []ChartShowEntry      `json:"chartShows"`
	TVMazeAirings   []guideScheduleEntry  `json:"tvMazeAirings"`
	SportsEvents    []SportsUpcomingEntry `json:"sportsEvents"`
	PopularNetworks map[string]int        `json:"popularNetworks"`
}

var (
	chartsMu        sync.Mutex
	cachedSnapshot  *ChartsAndSportsSnapshot
	tsdbSportsCache sync.Mutex
	tsdbLastFetched time.Time
	tsdbCachedItems []SportsUpcomingEntry

	tvmazeNetLinkRe = regexp.MustCompile(`href="/networks/\d+/[^"]+"[^>]*>([^<]+)</a>`)
	tableTagRe      = regexp.MustCompile(`(?s)<table[^>]*>(.*?)</table>`)
	trTagRe         = regexp.MustCompile(`(?s)<tr[^>]*>(.*?)</tr>`)
	tdthTagRe       = regexp.MustCompile(`(?s)<t[dh][^>]*>(.*?)</t[dh]>`)
	barbTokenRe     = regexp.MustCompile(`"token"\s*:\s*"([^"]+)"`)
	barbWeekRe      = regexp.MustCompile(`latestWeek\s*=\s*\{[^}]*"period"\s*:\s*"(\d+)"`)
	seriesSuffixRe  = regexp.MustCompile(`(?i)(?::\s*series\s+\d+.*|,\s*episode\s+\d+.*|\s+-\s+s\d+e\d+.*|\s*\(\d{4}\))$`)
)

func normalizeChartTitle(raw string) string {
	s := html.UnescapeString(strings.TrimSpace(raw))
	s = strings.NewReplacer("–", "-", "—", "-", "’", "'").Replace(s)
	s = seriesSuffixRe.ReplaceAllString(s, "")
	s = strings.ToLower(s)
	s = nonAlnumRe.ReplaceAllString(s, " ")
	return strings.TrimSpace(multiSpaceRe.ReplaceAllString(s, " "))
}

func cleanBARBTitle(raw string) string {
	s := html.UnescapeString(strings.TrimSpace(raw))
	s = seriesSuffixRe.ReplaceAllString(s, "")
	return strings.TrimSpace(s)
}

// ParseTVMazeNetworksHTML extracts popular network rankings (1..N) from https://www.tvmaze.com/networks.
func ParseTVMazeNetworksHTML(rawHTML []byte) map[string]int {
	matches := tvmazeNetLinkRe.FindAllSubmatch(rawHTML, -1)
	out := make(map[string]int, len(matches))
	rank := 1
	for _, m := range matches {
		if len(m) < 2 {
			continue
		}
		name := strings.TrimSpace(html.UnescapeString(string(m[1])))
		k := normalizeChannelKey(name)
		if k == "" {
			continue
		}
		if _, exists := out[k]; !exists {
			out[k] = rank
			rank++
		}
	}
	return out
}

// ParseNielsenTopTenHTML extracts Broadcast, Cable, Syndication, and Streaming Top 10 programs from Nielsen HTML tables.
func ParseNielsenTopTenHTML(rawHTML []byte) []ChartShowEntry {
	src := string(rawHTML)
	tables := tableTagRe.FindAllStringSubmatch(src, -1)
	var out []ChartShowEntry
	seen := make(map[string]bool)

	for _, tbl := range tables {
		if len(tbl) < 2 {
			continue
		}
		rows := trTagRe.FindAllStringSubmatch(tbl[1], -1)
		if len(rows) < 2 {
			continue
		}
		hdrCells := extractTableCells(rows[0][1])
		hdrLine := strings.ToLower(strings.Join(hdrCells, " "))
		if !strings.Contains(hdrLine, "program") {
			continue
		}
		isLinear := strings.Contains(hdrLine, "originator") || strings.Contains(hdrLine, "network")
		isStreaming := strings.Contains(hdrLine, "streaming provider")
		if !isLinear && !isStreaming {
			continue
		}

		for _, r := range rows[1:] {
			cells := extractTableCells(r[1])
			if len(cells) < 2 {
				continue
			}
			prog := strings.TrimSpace(cells[0])
			if prog == "" {
				continue
			}
			// Trim Nielsen inline matchup date suffix e.g. "THE FIVE (WED)" or "CBS NFL - NATIONAL (4:25P)"
			cleanProg := cleanNielsenProgramTitle(prog)
			norm := normalizeChartTitle(cleanProg)
			if len(norm) < 3 || seen[norm] {
				continue
			}
			rank := 10
			if n, err := strconv.Atoi(strings.TrimSpace(cells[1])); err == nil && n >= 1 && n <= 20 {
				rank = n
			}
			net := ""
			if len(cells) >= 5 {
				net = strings.TrimSpace(strings.Split(cells[4], "|")[0])
			}
			// Strip date codes like "PREMIOS JUVENTUD 24 7/25" -> "Premios Juventud"
			cat := "Entertainment"
			lowP := strings.ToLower(cleanProg)
			switch {
			case strings.Contains(lowP, "nfl") || strings.Contains(lowP, "football") || strings.Contains(lowP, "nba"):
				cat = "Sports"
			case strings.Contains(lowP, "five") || strings.Contains(lowP, "news") || strings.Contains(lowP, "tonight"):
				cat = "News"
			}
			score := 115 - rank*3
			if isLinear {
				score += 12 // Broadcast/Cable Top 10 directly maps to Linear Live channels
			}
			seen[norm] = true
			out = append(out, ChartShowEntry{
				Title:           cleanProg,
				NormalizedTitle: norm,
				Source:          "nielsen",
				Rank:            rank,
				Network:         net,
				NetworkKey:      normalizeChannelKey(net),
				Category:        cat,
				Description:     fmt.Sprintf("Nielsen Top 10 (#%d%s) • High-demand live broadcast & linear TV.", rank, formatParenNet(net)),
				Badge:           fmt.Sprintf("NIELSEN #%d", rank),
				Score:           score,
			})
		}
	}
	return out
}

func extractTableCells(trHTML string) []string {
	rawCells := tdthTagRe.FindAllStringSubmatch(trHTML, -1)
	out := make([]string, 0, len(rawCells))
	for _, c := range rawCells {
		out = append(out, cleanGuideHTMLText(c[1]))
	}
	return out
}

func cleanNielsenProgramTitle(raw string) string {
	s := html.UnescapeString(strings.TrimSpace(raw))
	s = strings.NewReplacer("–", "-", "—", "-").Replace(s)
	// Strip parenthetical time/day markers like "(4:25P)", "(WED)", "(1:00P)"
	s = regexp.MustCompile(`\s*\([^)]{1,14}\)\s*$`).ReplaceAllString(s, "")
	// Title-case ALL-CAPS Nielsen broadcast rows gently for cleaner UI display
	if s == strings.ToUpper(s) && len(s) > 4 {
		words := strings.Fields(strings.ToLower(s))
		for i, w := range words {
			switch w {
			case "nfl", "cbs", "nbc", "fox", "espn", "abc", "usa", "wwe", "ufc", "f1":
				words[i] = strings.ToUpper(w)
			default:
				if len(w) > 0 {
					words[i] = strings.ToUpper(w[:1]) + w[1:]
				}
			}
		}
		s = strings.Join(words, " ")
	}
	return strings.TrimSpace(s)
}

func formatParenNet(net string) string {
	if strings.TrimSpace(net) == "" {
		return ""
	}
	return " · " + strings.TrimSpace(net)
}

// ParseBARBFiguresJSON converts BARB API get-period-figures JSON into deduplicated Top 50 ChartShowEntry items.
func ParseBARBFiguresJSON(raw []byte) ([]ChartShowEntry, error) {
	var parsed struct {
		Figures []struct {
			Broadcaster    string `json:"Broadcaster"`
			ProgrammeTitle string `json:"Programme Title"`
			SevenDayValue  string `json:"seven_day_value_all"`
		} `json:"figures"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, err
	}
	var out []ChartShowEntry
	seen := make(map[string]bool)
	rank := 1
	for _, f := range parsed.Figures {
		clean := cleanBARBTitle(f.ProgrammeTitle)
		norm := normalizeChartTitle(clean)
		if len(norm) < 3 || seen[norm] {
			rank++
			continue
		}
		seen[norm] = true
		bc := strings.TrimSpace(f.Broadcaster)
		bcKey := normalizeChannelKey(bc)
		switch strings.ToLower(bc) {
		case "bbc":
			bcKey = "bbcone"
		case "itv":
			bcKey = "itv1"
		case "5", "channel 5":
			bcKey = "channel5"
		}
		out = append(out, ChartShowEntry{
			Title:           clean,
			NormalizedTitle: norm,
			Source:          "barb",
			Rank:            rank,
			Network:         bc,
			NetworkKey:      bcKey,
			Category:        "Entertainment",
			Description:     fmt.Sprintf("UK Weekly Top 50 (#%d on %s) via BARB ratings.", rank, bc),
			Badge:           fmt.Sprintf("BARB #%d", rank),
			Score:           130 - rank,
		})
		rank++
	}
	return out, nil
}

func FetchBARBTop50(ctx context.Context, client *http.Client) []ChartShowEntry {
	pageBody, err := fetchGuideBody(ctx, client, "https://www.barb.co.uk/viewing-data/weekly-top-50-shows/", 512*1024)
	if err != nil {
		return nil
	}
	token := "barb2025"
	if m := barbTokenRe.FindSubmatch(pageBody); len(m) == 2 {
		token = string(m[1])
	}
	period := ""
	if m := barbWeekRe.FindSubmatch(pageBody); len(m) == 2 {
		period = string(m[1])
	}
	if period == "" {
		return nil
	}

	postForm := func(targetURL string, form url.Values) ([]byte, error) {
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, targetURL, strings.NewReader(form.Encode()))
		if err != nil {
			return nil, err
		}
		req.Header.Set("User-Agent", "StreamOS-EPG/1.0")
		req.Header.Set("Origin", "https://www.barb.co.uk")
		req.Header.Set("Referer", "https://www.barb.co.uk/")
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		resp, err := client.Do(req)
		if err != nil {
			return nil, err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
		}
		return io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
	}

	bcBody, err := postForm("https://barb-api.mediatel.co.uk/as-viewed-top-50/get-broadcasters-and-channels", url.Values{"api_key": {token}})
	if err != nil {
		return nil
	}
	var broadcasters []struct {
		Channels []struct {
			ID int `json:"id"`
		} `json:"channels"`
	}
	if json.Unmarshal(bcBody, &broadcasters) != nil {
		return nil
	}
	form := url.Values{
		"api_key":          {token},
		"period":           {period},
		"svod_channels":    {""},
		"isSubscriberMode": {"0"},
		"consolidation":    {"7"},
	}
	for _, b := range broadcasters {
		for _, ch := range b.Channels {
			form.Add("channels[]", strconv.Itoa(ch.ID))
		}
	}
	figBody, err := postForm("https://barb-api.mediatel.co.uk/as-viewed-top-50/get-period-figures", form)
	if err != nil {
		return nil
	}
	entries, err := ParseBARBFiguresJSON(figBody)
	if err != nil {
		return nil
	}
	return entries
}

// FetchOpenF1AndTSDBSports fetches upcoming & live Formula 1 sessions (OpenF1) plus UFC & Boxing events (TheSportsDB).
func FetchOpenF1AndTSDBSports(ctx context.Context, client *http.Client, now time.Time) []SportsUpcomingEntry {
	var out []SportsUpcomingEntry
	year := now.UTC().Year()

	// 1. OpenF1 Sessions for active race weekends (within [-4h, +7d] or next upcoming GP)
	f1URL := fmt.Sprintf("https://api.openf1.org/v1/sessions?year=%d", year)
	if body, err := fetchGuideBody(ctx, client, f1URL, 2*1024*1024); err == nil {
		var sessions []struct {
			SessionKey  int    `json:"session_key"`
			SessionName string `json:"session_name"`
			SessionType string `json:"session_type"`
			Location    string `json:"location"`
			CountryName string `json:"country_name"`
			Circuit     string `json:"circuit_short_name"`
			DateStart   string `json:"date_start"`
			DateEnd     string `json:"date_end"`
		}
		if json.Unmarshal(body, &sessions) == nil {
			var nextFuture *SportsUpcomingEntry
			for _, sess := range sessions {
				st, err1 := time.Parse(time.RFC3339, sess.DateStart)
				et, err2 := time.Parse(time.RFC3339, sess.DateEnd)
				if err1 != nil {
					continue
				}
				if err2 != nil || !et.After(st) {
					et = st.Add(90 * time.Minute)
				}
				if et.Before(now.Add(-2 * time.Hour)) {
					continue
				}
				isLive := !st.After(now) && et.After(now)
				place := firstNonEmptyGuide(sess.CountryName, sess.Location, sess.Circuit)
				title := fmt.Sprintf("F1 %s GP: %s", place, sess.SessionName)
				if place == "" {
					title = "Formula 1: " + sess.SessionName
				}
				entry := SportsUpcomingEntry{
					ID:            fmt.Sprintf("f1_%d", sess.SessionKey),
					Title:         title,
					SportKind:     "Formula 1",
					Competition:   "Formula 1",
					Badge:         "F1 RACING",
					StartTime:     st.UTC().Format(time.RFC3339),
					TimeLabel:     formatUpcomingClockLabel(st, isLive),
					IsLiveNow:     isLive,
					Description:   fmt.Sprintf("FIA Formula 1 World Championship • %s (%s)", sess.SessionName, firstNonEmptyGuide(sess.Circuit, place)),
					PreferredKeys: []string{"skysportsf1", "supersportmotorsport", "espn2", "espn", "daznf1", "tsn1", "skysportf1", "rtl", "foxsports506", "skysportsmainevent"},
					Score:         125,
				}
				if isLive {
					entry.Score = 155
					out = append(out, entry)
				} else if st.Before(now.Add(72 * time.Hour)) {
					out = append(out, entry)
				} else if nextFuture == nil {
					cp := entry
					nextFuture = &cp
				}
			}
			if len(out) == 0 && nextFuture != nil {
				out = append(out, *nextFuture)
			}
		}
	}

	// 2. Cached UFC (4443), Boxing (4445), F1 (4370) from TheSportsDB free key (rate-limit protected every 30m)
	tsdbSportsCache.Lock()
	shouldFetchTSDB := time.Since(tsdbLastFetched) > 30*time.Minute
	cachedTSDB := append([]SportsUpcomingEntry(nil), tsdbCachedItems...)
	tsdbSportsCache.Unlock()

	if !shouldFetchTSDB {
		return append(out, cachedTSDB...)
	}

	leagues := []struct {
		id    string
		kind  string
		badge string
		keys  []string
	}{
		{"4443", "Fights", "UFC / MMA", []string{"tntsports1", "tntsports2", "espn", "espn2", "fs1", "abc", "supersportaction", "supersportvariety1"}},
		{"4445", "Boxing", "BOXING", []string{"dazn1", "dazn2", "skysportsaction", "skysportsmainevent", "skysportsboxoffice", "tntsports1", "tntsportsboxoffice", "espn", "supersportaction", "supersportvariety1"}},
		{"4370", "Formula 1", "F1 RACING", []string{"skysportsf1", "supersportmotorsport", "espn2", "espn", "daznf1", "tsn1", "foxsports506", "skysportsmainevent"}},
	}
	var fetchedTSDB []SportsUpcomingEntry
	for idx, lg := range leagues {
		if idx > 0 {
			select {
			case <-ctx.Done():
				break
			case <-time.After(350 * time.Millisecond):
			}
		}
		u := fmt.Sprintf("https://www.thesportsdb.com/api/v1/json/123/eventsnextleague.php?id=%s", lg.id)
		body, err := fetchGuideBody(ctx, client, u, 512*1024)
		if err != nil {
			continue
		}
		var resp struct {
			Events []struct {
				IDEvent      string `json:"idEvent"`
				StrEvent     string `json:"strEvent"`
				StrLeague    string `json:"strLeague"`
				StrTimestamp string `json:"strTimestamp"`
				DateEvent    string `json:"dateEvent"`
				StrTime      string `json:"strTime"`
				StrThumb     string `json:"strThumb"`
				StrBanner    string `json:"strBanner"`
			} `json:"events"`
		}
		if json.Unmarshal(body, &resp) != nil {
			continue
		}
		for _, ev := range resp.Events {
			title := strings.TrimSpace(ev.StrEvent)
			if title == "" {
				continue
			}
			ts := parseFlexSportsTime(ev.StrTimestamp, ev.DateEvent, ev.StrTime)
			if !ts.IsZero() && ts.Before(now.Add(-3*time.Hour)) {
				continue
			}
			isLive := !ts.IsZero() && !ts.After(now) && ts.Add(3*time.Hour).After(now)
			lbl := "UPCOMING"
			if !ts.IsZero() {
				lbl = formatUpcomingClockLabel(ts, isLive)
			}
			score := 112
			if isLive {
				score = 150
			} else if !ts.IsZero() && ts.Before(now.Add(48*time.Hour)) {
				score = 132
			}
			fetchedTSDB = append(fetchedTSDB, SportsUpcomingEntry{
				ID:            "tsdb_" + ev.IDEvent,
				Title:         title,
				SportKind:     lg.kind,
				Competition:   firstNonEmptyGuide(ev.StrLeague, lg.kind),
				Badge:         lg.badge,
				StartTime:     ts.UTC().Format(time.RFC3339),
				TimeLabel:     lbl,
				IsLiveNow:     isLive,
				Description:   fmt.Sprintf("%s • %s", firstNonEmptyGuide(ev.StrLeague, lg.kind), title),
				PosterURL:     firstNonEmptyGuide(ev.StrThumb, ev.StrBanner),
				PreferredKeys: lg.keys,
				Score:         score,
			})
		}
	}

	tsdbSportsCache.Lock()
	if len(fetchedTSDB) > 0 {
		tsdbCachedItems = fetchedTSDB
		tsdbLastFetched = time.Now()
		cachedTSDB = fetchedTSDB
	}
	tsdbSportsCache.Unlock()

	return append(out, cachedTSDB...)
}

func parseFlexSportsTime(ts, dateStr, timeStr string) time.Time {
	if s := strings.TrimSpace(ts); s != "" {
		if t, err := time.Parse(time.RFC3339, s); err == nil {
			return t.UTC()
		}
		if t, err := time.Parse("2006-01-02T15:04:05", s); err == nil {
			return t.UTC()
		}
		if t, err := time.Parse("2006-01-02 15:04:05", s); err == nil {
			return t.UTC()
		}
	}
	if dateStr != "" {
		tPart := strings.TrimSpace(timeStr)
		if tPart == "" {
			tPart = "20:00:00"
		}
		if t, err := time.Parse("2006-01-02 15:04:05", strings.TrimSpace(dateStr)+" "+tPart); err == nil {
			return t.UTC()
		}
	}
	return time.Time{}
}

func formatUpcomingClockLabel(st time.Time, isLive bool) string {
	if isLive {
		return "● LIVE NOW"
	}
	return st.UTC().Format("02 Jan • 15:04 UTC")
}

// GetChartsAndSportsSnapshot returns a 30-minute cached snapshot of TVMaze Networks/Schedule, Nielsen Top 10, BARB Top 50 & Sports Events.
func GetChartsAndSportsSnapshot(ctx context.Context) *ChartsAndSportsSnapshot {
	chartsMu.Lock()
	if cachedSnapshot != nil && time.Since(cachedSnapshot.FetchedAt) < 30*time.Minute {
		snap := cachedSnapshot
		chartsMu.Unlock()
		return snap
	}
	chartsMu.Unlock()

	client := &http.Client{Timeout: 18 * time.Second}
	now := time.Now().UTC()
	winStart := now.Add(-30 * time.Minute)
	winEnd := now.Add(24 * time.Hour)

	var (
		netRanks      map[string]int
		nielsenShows  []ChartShowEntry
		barbShows     []ChartShowEntry
		tvMazeAirings []guideScheduleEntry
		sportsEvents  []SportsUpcomingEntry
		wg            sync.WaitGroup
	)
	wg.Add(5)
	go func() {
		defer wg.Done()
		c, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		if body, err := fetchGuideBody(c, client, "https://www.tvmaze.com/networks", 1024*1024); err == nil {
			netRanks = ParseTVMazeNetworksHTML(body)
		}
	}()
	go func() {
		defer wg.Done()
		c, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		if body, err := fetchGuideBody(c, client, "https://www.nielsen.com/data-center/top-ten/", 2*1024*1024); err == nil {
			nielsenShows = ParseNielsenTopTenHTML(body)
		}
	}()
	go func() {
		defer wg.Done()
		c, cancel := context.WithTimeout(ctx, 18*time.Second)
		defer cancel()
		barbShows = FetchBARBTop50(c, client)
	}()
	go func() {
		defer wg.Done()
		c, cancel := context.WithTimeout(ctx, 18*time.Second)
		defer cancel()
		tvMazeAirings = FetchTVMazeListings(c, client, now, winStart, winEnd)
	}()
	go func() {
		defer wg.Done()
		c, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		sportsEvents = FetchOpenF1AndTSDBSports(c, client, now)
	}()
	wg.Wait()

	var allCharts []ChartShowEntry
	allCharts = append(allCharts, barbShows...)
	allCharts = append(allCharts, nielsenShows...)

	// Promote TVMaze schedule shows airing on TVMaze popular networks today/upcoming
	seenMaze := make(map[string]bool)
	for _, m := range tvMazeAirings {
		netName := ""
		if len(m.ChannelNames) > 0 {
			netName = m.ChannelNames[0]
		}
		nk := normalizeChannelKey(netName)
		netRank := netRanks[nk]
		if len(netRanks) > 0 && netRank == 0 {
			continue
		}
		showBase := m.Title
		if colon := strings.Index(showBase, ":"); colon > 0 {
			showBase = strings.TrimSpace(showBase[:colon])
		}
		norm := normalizeChartTitle(showBase)
		if len(norm) < 3 || seenMaze[norm] {
			continue
		}
		seenMaze[norm] = true
		r := netRank
		if r == 0 {
			r = 25
		}
		allCharts = append(allCharts, ChartShowEntry{
			Title:           m.Title,
			NormalizedTitle: norm,
			Source:          "tvmaze",
			Rank:            r,
			Network:         netName,
			NetworkKey:      nk,
			Category:        firstNonEmptyGuide(m.Category, "Entertainment"),
			Description:     firstNonEmptyGuide(m.Description, fmt.Sprintf("Popular airing on %s via TVMaze Networks.", netName)),
			ImageURL:        m.IconURL,
			Badge:           fmt.Sprintf("TVMAZE · %s", strings.ToUpper(firstNonEmptyGuide(netName, "TV"))),
			Score:           118 - minInt(r, 40),
		})
	}

	snap := &ChartsAndSportsSnapshot{
		FetchedAt:       time.Now().UTC(),
		ChartShows:      allCharts,
		TVMazeAirings:   tvMazeAirings,
		SportsEvents:    sportsEvents,
		PopularNetworks: netRanks,
	}
	chartsMu.Lock()
	cachedSnapshot = snap
	chartsMu.Unlock()
	return snap
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

// ChannelMatchCandidate abstracts either a public LiveChannelDTO or private Viu/IPTV channel for matcher parity.
type ChannelMatchCandidate struct {
	ID              string
	Name            string
	Category        string
	Provider        string
	LogoURL         string
	StreamURL       string
	SourceType      string
	NowPlaying      string
	Tracked         bool
	PopularityScore int
	TrackGroup      string
	Slots           []EPGSlotDTO
}

func titleMatchesAny(slotTitleNorm string, targets ...string) bool {
	if len(slotTitleNorm) < 3 {
		return false
	}
	for _, raw := range targets {
		tn := normalizeChartTitle(raw)
		if len(tn) < 4 {
			continue
		}
		if slotTitleNorm == tn || strings.Contains(slotTitleNorm, tn) || (len(slotTitleNorm) >= 6 && strings.Contains(tn, slotTitleNorm)) {
			return true
		}
	}
	return false
}

var (
	nonEnglishNetworkRe  = regexp.MustCompile(`(?i)(?:^|[\s\[\(\|:/-])(?:tudn|deportes|telemundo|univision|unimas|universo|latino|latam|espanol|español|contacto\s+deportivo|canal\s*\+|movistar|rmc\s+sport|sport\s+tv|match\s+tv|trt\s+spor|ziggo\s+sport|polsat\s+sport|tyc\s+sports|dazn\s+(?:es|it|de|fr)|sky\s+(?:sport\s+)?(?:de|it)|bein\s+sports?\s*(?:ar|fr|es|tr|ñ))(?:$|[\s\]\)\|:/\-.,])`)
	nonEnglishTokenRe    = regexp.MustCompile(`(?i)(?:^|[\s\[\(\|:/-])(fr|french|de|german|es|spanish|espanol|español|latino|latam|mx|mexico|it|italian|pt|portuguese|br|brazil|ar|arabic|tr|turkish|pl|polish|nl|dutch|ro|gr|ru|hu|cz|bg|rs|hr|al|ir|farsi|pk|urdu|hindi|tamil|telugu|bangla)(?:$|[\s\]\)\|:/-])`)
	explicitEnglishNetRe = regexp.MustCompile(`(?i)\b(?:english|eng|bbc|sky\s+sports\s+uk|tnt\s+sports|supersport|citizen|ntv|ktn|k24|tv47|france\s+24\s+english|al\s+jazeera\s+english|dw\s+english)\b`)
	explicitEnglishTokRe = regexp.MustCompile(`(?i)(?:^|[\s\[\(\|:/-])(en|eng|english|uk|gb|us|usa|ca|au|nz|ie|ke|kenya|za|ng|gh)(?:$|[\s\]\)\|:/-])`)
)

// IsNonEnglishChannel reports whether a broadcast channel/show appears to be non-English
// so spotlights, On Now, and Play Next feeds exclude non-English variants (e.g. TUDN / Telemundo).
func IsNonEnglishChannel(name, category, title string) bool {
	combined := strings.TrimSpace(name + " " + category + " " + title)
	if combined == "" {
		return false
	}
	if nonEnglishNetworkRe.MatchString(combined) {
		return true
	}
	if explicitEnglishNetRe.MatchString(name) {
		return false
	}
	return nonEnglishTokenRe.MatchString(combined) && !explicitEnglishTokRe.MatchString(name)
}

// MatchChartsAndSportsToChannels matches BARB Top 50, Nielsen Top 10, TVMaze Popular Networks,
// and major European Football / F1 / Boxing / Fights / Wrestling / Tennis events against ONLY available channels.
func MatchChartsAndSportsToChannels(
	candidates []ChannelMatchCandidate,
	snap *ChartsAndSportsSnapshot,
	extraSports []SportsUpcomingEntry,
	now time.Time,
) []LivePopularUpcomingDTO {
	if len(candidates) == 0 {
		return nil
	}
	// Sort candidates highest-national/international-popularity first so flagship stations win
	// both lookup bindings (byKey) and single-slot family deduplication in Live & Upcoming Today.
	rankedCandidates := make([]ChannelMatchCandidate, len(candidates))
	copy(rankedCandidates, candidates)
	sort.SliceStable(rankedCandidates, func(i, j int) bool {
		fi, _, _ := ClassifyChannelFamily(rankedCandidates[i].Name)
		fj, _, _ := ClassifyChannelFamily(rankedCandidates[j].Name)
		si := ScoreChannelVariantPopularity(fi, rankedCandidates[i].Name, rankedCandidates[i].PopularityScore, rankedCandidates[i].Tracked, rankedCandidates[i].NowPlaying != "" || len(rankedCandidates[i].Slots) > 0) + boolBoost(strings.EqualFold(rankedCandidates[i].Provider, "viu"), 45) - boolBoost(IsNonEnglishChannel(rankedCandidates[i].Name, rankedCandidates[i].Category, ""), 200)
		sj := ScoreChannelVariantPopularity(fj, rankedCandidates[j].Name, rankedCandidates[j].PopularityScore, rankedCandidates[j].Tracked, rankedCandidates[j].NowPlaying != "" || len(rankedCandidates[j].Slots) > 0) + boolBoost(strings.EqualFold(rankedCandidates[j].Provider, "viu"), 45) - boolBoost(IsNonEnglishChannel(rankedCandidates[j].Name, rankedCandidates[j].Category, ""), 200)
		return si > sj
	})

	byKey := make(map[string]ChannelMatchCandidate, len(rankedCandidates)*2)
	for _, c := range rankedCandidates {
		nk := normalizeChannelKey(foldDiacritics(c.Name))
		if nk != "" {
			if _, exists := byKey[nk]; !exists {
				byKey[nk] = c
			}
		}
		if fk, _, _ := ClassifyChannelFamily(c.Name); fk != "" {
			famClean := strings.TrimPrefix(fk, "news:")
			if idx := strings.LastIndex(famClean, ":"); idx >= 0 {
				famClean = famClean[idx+1:]
			}
			if famClean != "" {
				if _, exists := byKey[famClean]; !exists {
					byKey[famClean] = c
				}
			}
		}
		if sp, ok := MatchTrackedChannel(c.Name, c.ID); ok {
			for _, mk := range sp.MatchKeys {
				if _, exists := byKey[mk]; !exists {
					byKey[mk] = c
				}
			}
			if sp.HintBase != "" {
				if _, exists := byKey[sp.HintBase]; !exists {
					byKey[sp.HintBase] = c
				}
			}
		}
	}

	findChannelByKeys := func(keys ...string) (ChannelMatchCandidate, bool) {
		for _, k := range keys {
			nk := normalizeChannelKey(foldDiacritics(k))
			if ch, ok := byKey[nk]; ok {
				return ch, true
			}
			// Digit-guarded prefix match
			wantD := trailingChannelDigits(nk)
			for candK, ch := range byKey {
				if len(candK) >= 4 && trailingChannelDigits(candK) == wantD && (strings.HasPrefix(candK, nk) || strings.HasPrefix(nk, candK)) {
					return ch, true
				}
			}
		}
		return ChannelMatchCandidate{}, false
	}

	var results []LivePopularUpcomingDTO
	seen := make(map[string]bool)
	addResult := func(dto LivePopularUpcomingDTO) {
		tNorm := normalizeChartTitle(dto.Title)
		key := tNorm
		if key == "" {
			key = strings.ToLower(dto.ChannelID + "|" + dto.Title)
		}
		if seen[key] {
			return
		}
		seen[key] = true
		results = append(results, dto)
	}

	// 1. Scan all available channels' EPG slots directly against BARB, Nielsen, TVMaze, and Major Sports keywords
	for _, ch := range rankedCandidates {
		if ok, _ := AssessEPGSlotsAccuracy(ch.Name, ch.Category, ch.TrackGroup, ch.Slots); !ok {
			continue
		}
		for _, sl := range ch.Slots {
			tNorm := normalizeChartTitle(sl.Title)
			matchedChart := false
			if snap != nil {
				for _, cs := range snap.ChartShows {
					if titleMatchesAny(tNorm, cs.Title) {
						amb := sl.Ambient
						if amb == "" {
							amb = "rgba(56, 102, 184, 0.28)"
						}
						addResult(LivePopularUpcomingDTO{
							ID:             fmt.Sprintf("pop-%s-%s", ch.ID, sl.ID),
							Title:          sl.Title,
							Subtitle:       fmt.Sprintf("%s • %s", ch.Name, cs.Badge),
							Category:       firstNonEmptyGuide(sl.Category, cs.Category),
							SourceBadge:    cs.Badge,
							SourceKind:     cs.Source,
							Provider:       ch.Provider,
							ChannelID:      ch.ID,
							ChannelName:    ch.Name,
							ChannelLogoURL: ch.LogoURL,
							StreamURL:      ch.StreamURL,
							SourceType:     ch.SourceType,
							StartTime:      sl.StartTime,
							EndTime:        sl.EndTime,
							TimeLabel:      slotTimeLabel(sl),
							IsLiveNow:      sl.IsLiveNow,
							Description:    firstNonEmptyGuide(sl.Description, cs.Description),
							PosterURL:      firstNonEmptyGuide(cs.ImageURL, sl.Backdrop),
							Backdrop:       firstNonEmptyGuide(sl.Backdrop, cs.ImageURL, ch.LogoURL),
							Ambient:        amb,
							Popularity:     cs.Score + boolBoost(sl.IsLiveNow, 40) + boolBoost(strings.EqualFold(ch.Provider, "viu"), 20),
						})
						matchedChart = true
						break
					}
				}
			}
			if matchedChart {
				continue
			}

			// Detect live/upcoming Football, F1, Boxing, UFC/MMA Fights, Wrestling, and Tennis inside channel EPG slots
			if badge, kind, spScore, ok := classifySportsBroadcastTitle(sl.Title, sl.Category); ok {
				if isFoot, isTopEuroMens := classifyFootballPriority(sl.Title, sl.Category, badge); isFoot {
					if isTopEuroMens {
						spScore += 45
					} else {
						spScore -= 15
					}
				}
				addResult(LivePopularUpcomingDTO{
					ID:             fmt.Sprintf("sp-epg-%s-%s", ch.ID, sl.ID),
					Title:          sl.Title,
					Subtitle:       fmt.Sprintf("%s • %s", ch.Name, kind),
					Category:       "Sports",
					SourceBadge:    badge,
					SourceKind:     "sports",
					Provider:       ch.Provider,
					ChannelID:      ch.ID,
					ChannelName:    ch.Name,
					ChannelLogoURL: ch.LogoURL,
					StreamURL:      ch.StreamURL,
					SourceType:     ch.SourceType,
					StartTime:      sl.StartTime,
					EndTime:        sl.EndTime,
					TimeLabel:      slotTimeLabel(sl),
					IsLiveNow:      sl.IsLiveNow,
					Description:    firstNonEmptyGuide(sl.Description, fmt.Sprintf("%s live on %s", kind, ch.Name)),
					Backdrop:       firstNonEmptyGuide(sl.Backdrop, ch.LogoURL),
					Ambient:        "rgba(28, 231, 131, 0.25)",
					Popularity:     spScore + boolBoost(sl.IsLiveNow, 45) + boolBoost(ch.Tracked, 20) + boolBoost(strings.EqualFold(ch.Provider, "viu"), 25),
				})
			}
		}
	}

	// 2. Match upcoming Sports Fixtures (European Football, F1 Racing, UFC/MMA Fights, Boxing, Tennis) against available broadcaster channels
	var combinedSports []SportsUpcomingEntry
	combinedSports = append(combinedSports, extraSports...)
	if snap != nil {
		combinedSports = append(combinedSports, snap.SportsEvents...)
	}
	for _, ev := range combinedSports {
		// First try finding a channel whose EPG actually mentions this event or competition, else match broadcaster channel keys
		var matchedCh ChannelMatchCandidate
		var found bool
		var matchedSlot *EPGSlotDTO
		for _, ch := range rankedCandidates {
			for idx := range ch.Slots {
				sl := &ch.Slots[idx]
				if titleMatchesAny(normalizeChartTitle(sl.Title), ev.Title, ev.Competition) {
					matchedCh = ch
					matchedSlot = sl
					found = true
					break
				}
			}
			if found {
				break
			}
		}
		if !found && len(ev.PreferredKeys) > 0 {
			candCh, ok := findChannelByKeys(ev.PreferredKeys...)
			if ok {
				candGenre := ChannelExpectedGenre(candCh.Name, candCh.Category, candCh.TrackGroup)
				if candGenre == "sports" || candGenre == "general" {
					matchedCh = candCh
					found = true
				}
			}
		}
		if !found {
			continue
		}
		st := ev.StartTime
		endT := ""
		if matchedSlot != nil {
			st = matchedSlot.StartTime
			endT = matchedSlot.EndTime
		}
		evScore := ev.Score + boolBoost(matchedCh.Tracked, 25) + boolBoost(strings.EqualFold(matchedCh.Provider, "viu"), 25)
		if isFoot, isTopEuroMens := classifyFootballPriority(ev.Title, ev.Competition, ev.Badge); isFoot {
			if isTopEuroMens {
				evScore += 45
			} else {
				evScore -= 15
			}
		}
		addResult(LivePopularUpcomingDTO{
			ID:             "ev-" + ev.ID + "-" + matchedCh.ID,
			Title:          ev.Title,
			Subtitle:       fmt.Sprintf("%s • On %s", ev.Competition, matchedCh.Name),
			Category:       "Sports",
			SourceBadge:    ev.Badge,
			SourceKind:     "sports",
			Provider:       matchedCh.Provider,
			FixtureID:      ev.ID,
			ChannelID:      matchedCh.ID,
			ChannelName:    matchedCh.Name,
			ChannelLogoURL: matchedCh.LogoURL,
			StreamURL:      matchedCh.StreamURL,
			SourceType:     matchedCh.SourceType,
			StartTime:      st,
			EndTime:        endT,
			TimeLabel:      ev.TimeLabel,
			IsLiveNow:      ev.IsLiveNow || (matchedSlot != nil && matchedSlot.IsLiveNow),
			Description:    firstNonEmptyGuide(ev.Description, fmt.Sprintf("%s broadcast on %s.", ev.Competition, matchedCh.Name)),
			Backdrop:       firstNonEmptyGuide(ev.PosterURL, matchedCh.LogoURL),
			Ambient:        "rgba(28, 231, 131, 0.26)",
			Popularity:     evScore,
		})
	}

	// 3. Match BARB / Nielsen / TVMaze Linear Shows whose broadcast network is available in user's channels (when no EPG text match already added that channel+show)
	if snap != nil {
		for _, cs := range snap.ChartShows {
			if cs.NetworkKey == "" {
				continue
			}
			ch, ok := findChannelByKeys(cs.NetworkKey, cs.Network)
			if !ok {
				continue
			}
			// Only attach TVMaze airing times or currently verified linear broadcast slots if present
			var chosenSlot *EPGSlotDTO
			for idx := range ch.Slots {
				sl := &ch.Slots[idx]
				if titleMatchesAny(normalizeChartTitle(sl.Title), cs.Title) {
					chosenSlot = sl
					break
				}
			}
			// If TVMaze has an exact upcoming/live airing schedule in TVMazeAirings, use its startTime!
			stStr, endStr, timeLbl, isLive := "", "", "Popular on "+ch.Name, false
			desc := cs.Description
			backdrop := firstNonEmptyGuide(cs.ImageURL, ch.LogoURL)
			if chosenSlot != nil {
				stStr, endStr = chosenSlot.StartTime, chosenSlot.EndTime
				timeLbl = slotTimeLabel(*chosenSlot)
				isLive = chosenSlot.IsLiveNow
				desc = firstNonEmptyGuide(chosenSlot.Description, desc)
				backdrop = firstNonEmptyGuide(chosenSlot.Backdrop, backdrop)
			} else if cs.Source == "tvmaze" {
				for _, ma := range snap.TVMazeAirings {
					if ma.Title == cs.Title {
						stStr = ma.StartTime.UTC().Format(time.RFC3339)
						endStr = ma.EndTime.UTC().Format(time.RFC3339)
						isLive = !ma.StartTime.After(now) && ma.EndTime.After(now)
						timeLbl = formatUpcomingClockLabel(ma.StartTime, isLive)
						break
					}
				}
			}
			addResult(LivePopularUpcomingDTO{
				ID:             fmt.Sprintf("chart-%s-%s", cs.Source, ch.ID+"-"+normalizeChannelKey(cs.Title)),
				Title:          cs.Title,
				Subtitle:       fmt.Sprintf("%s • %s", ch.Name, cs.Badge),
				Category:       firstNonEmptyGuide(cs.Category, ch.Category),
				SourceBadge:    cs.Badge,
				SourceKind:     cs.Source,
				Provider:       ch.Provider,
				ChannelID:      ch.ID,
				ChannelName:    ch.Name,
				ChannelLogoURL: ch.LogoURL,
				StreamURL:      ch.StreamURL,
				SourceType:     ch.SourceType,
				StartTime:      stStr,
				EndTime:        endStr,
				TimeLabel:      timeLbl,
				IsLiveNow:      isLive,
				Description:    desc,
				PosterURL:      firstNonEmptyGuide(cs.ImageURL, backdrop),
				Backdrop:       backdrop,
				Ambient:        "rgba(56, 102, 184, 0.28)",
				Popularity:     cs.Score - 15 + boolBoost(isLive, 40) + boolBoost(chosenSlot != nil, 25) + boolBoost(strings.EqualFold(ch.Provider, "viu"), 20),
			})
		}
	}

	// 3b. Prioritize Viu native EPG (Entertainment shows, Sports, PPV events, Movies) when Viu channels are connected.
	for _, ch := range rankedCandidates {
		if !strings.EqualFold(ch.Provider, "viu") {
			continue
		}
		var chosen *EPGSlotDTO
		for idx := range ch.Slots {
			sl := &ch.Slots[idx]
			if strings.TrimSpace(sl.Title) == "" || strings.EqualFold(strings.TrimSpace(sl.Title), ch.Name+" Live") {
				continue
			}
			if sl.IsLiveNow {
				chosen = sl
				break
			}
			if chosen == nil {
				chosen = sl
			}
		}
		progTitle := strings.TrimSpace(ch.NowPlaying)
		stStr, endStr, timeLbl, isLive := "", "", "VIU LIVE • "+ch.Name, progTitle != ""
		progCat := ch.Category
		progDesc := fmt.Sprintf("Streaming live on %s via Viu.", ch.Name)
		backdrop := ch.LogoURL
		if chosen != nil {
			progTitle = strings.TrimSpace(chosen.Title)
			stStr = chosen.StartTime
			endStr = chosen.EndTime
			timeLbl = slotTimeLabel(*chosen)
			isLive = chosen.IsLiveNow
			if chosen.Category != "" {
				progCat = chosen.Category
			}
			if chosen.Description != "" {
				progDesc = chosen.Description
			}
			if chosen.Backdrop != "" {
				backdrop = chosen.Backdrop
			}
		}
		if progTitle == "" || strings.EqualFold(progTitle, ch.Name+" Live") {
			continue
		}
		lowMix := strings.ToLower(ch.Name + " " + progTitle + " " + ch.Category)
		isPPV := strings.Contains(lowMix, "ppv") || strings.Contains(lowMix, "live event") ||
			strings.Contains(lowMix, "epl pass") || strings.Contains(lowMix, "match day")
		badge := "VIU LIVE"
		sourceKind := "viu_epg"
		amb := "rgba(56, 102, 184, 0.28)"
		score := 118 + boolBoost(isLive, 25) + boolBoost(ch.Tracked, 12)
		if isPPV {
			badge = "PPV EVENT"
			sourceKind = "sports"
			amb = "rgba(28, 231, 131, 0.28)"
			score += 18
		} else if genre := ChannelExpectedGenre(ch.Name, firstNonEmptyGuide(ch.Category, progCat), ch.TrackGroup); genre == "sports" {
			badge = "SPORTS"
			sourceKind = "sports"
			amb = "rgba(28, 231, 131, 0.25)"
			score += 10
		} else if genre == "kids" {
			badge = "KIDS & CARTOONS"
			amb = "rgba(250, 204, 21, 0.24)"
		} else if genre == "news" {
			badge = "LIVE NEWS"
			amb = "rgba(239, 68, 68, 0.24)"
		} else if strings.EqualFold(progCat, "Movies") || genre == "movies" {
			badge = "MOVIES"
		} else {
			badge = "ENTERTAINMENT"
		}
		addResult(LivePopularUpcomingDTO{
			ID:             fmt.Sprintf("viu-epg-%s", ch.ID),
			Title:          progTitle,
			Subtitle:       fmt.Sprintf("%s • %s", ch.Name, firstNonEmptyGuide(progCat, ch.Category, "Viu")),
			Category:       firstNonEmptyGuide(progCat, ch.Category, "Entertainment"),
			SourceBadge:    badge,
			SourceKind:     sourceKind,
			Provider:       ch.Provider,
			ChannelID:      ch.ID,
			ChannelName:    ch.Name,
			ChannelLogoURL: ch.LogoURL,
			StreamURL:      ch.StreamURL,
			SourceType:     ch.SourceType,
			StartTime:      stStr,
			EndTime:        endStr,
			TimeLabel:      timeLbl,
			IsLiveNow:      isLive,
			Description:    progDesc,
			Backdrop:       backdrop,
			Ambient:        amb,
			Popularity:     score,
		})
	}

	// 4. Fill Entertainment, Cartoons/Kids, and News highlights from live/upcoming EPG slots on remaining channels
	// so every priority category has strong representation even without BARB/Nielsen chart matches.
	matchedChannels := make(map[string]bool, len(results))
	for _, item := range results {
		matchedChannels[item.ChannelID] = true
	}
	for _, ch := range rankedCandidates {
		if matchedChannels[ch.ID] {
			continue
		}
		var chosen *EPGSlotDTO
		for idx := range ch.Slots {
			sl := &ch.Slots[idx]
			if strings.TrimSpace(sl.Title) == "" {
				continue
			}
			if sl.IsLiveNow {
				chosen = sl
				break
			}
			if chosen == nil {
				chosen = sl
			}
		}
		progTitle := strings.TrimSpace(ch.NowPlaying)
		stStr, endStr, timeLbl, isLive := "", "", "ON NOW • "+ch.Name, progTitle != ""
		progCat := ch.Category
		progDesc := fmt.Sprintf("Streaming live on %s.", ch.Name)
		backdrop := ch.LogoURL
		if chosen != nil {
			progTitle = strings.TrimSpace(chosen.Title)
			stStr = chosen.StartTime
			endStr = chosen.EndTime
			timeLbl = slotTimeLabel(*chosen)
			isLive = chosen.IsLiveNow
			if chosen.Category != "" {
				progCat = chosen.Category
			}
			if chosen.Description != "" {
				progDesc = chosen.Description
			}
			if chosen.Backdrop != "" {
				backdrop = chosen.Backdrop
			}
		}
		if progTitle == "" || strings.EqualFold(progTitle, ch.Name+" Live") {
			continue
		}
		genre := ChannelExpectedGenre(ch.Name, firstNonEmptyGuide(ch.Category, progCat), ch.TrackGroup)
		var badge, catLabel, amb string
		baseScore := 92
		switch genre {
		case "kids":
			badge = "KIDS & CARTOONS"
			catLabel = "Kids"
			amb = "rgba(250, 204, 21, 0.24)"
			baseScore = 104
		case "news":
			badge = "LIVE NEWS"
			catLabel = "News"
			amb = "rgba(239, 68, 68, 0.24)"
			baseScore = 102
		case "general", "movies":
			badge = "ENTERTAINMENT"
			catLabel = firstNonEmptyGuide(progCat, ch.Category, "Entertainment")
			amb = "rgba(56, 102, 184, 0.28)"
			baseScore = 108
		default:
			continue
		}
		addResult(LivePopularUpcomingDTO{
			ID:             fmt.Sprintf("epg-cur-%s", ch.ID),
			Title:          progTitle,
			Subtitle:       fmt.Sprintf("%s • %s", ch.Name, catLabel),
			Category:       catLabel,
			SourceBadge:    badge,
			SourceKind:     "epg",
			Provider:       ch.Provider,
			ChannelID:      ch.ID,
			ChannelName:    ch.Name,
			ChannelLogoURL: ch.LogoURL,
			StreamURL:      ch.StreamURL,
			SourceType:     ch.SourceType,
			StartTime:      stStr,
			EndTime:        endStr,
			TimeLabel:      timeLbl,
			IsLiveNow:      isLive,
			Description:    progDesc,
			Backdrop:       backdrop,
			Ambient:        amb,
			Popularity:     baseScore + boolBoost(isLive, 25) + boolBoost(ch.Tracked, 15),
		})
	}

	candWeightByID := make(map[string]int, len(rankedCandidates))
	candFamByID := make(map[string]string, len(rankedCandidates))
	candMetaByID := make(map[string]ChannelMatchCandidate, len(rankedCandidates))
	for _, c := range rankedCandidates {
		fk, _, _ := ClassifyChannelFamily(c.Name)
		if fk == "" {
			fk = normalizeChannelKey(c.Name)
		}
		candFamByID[c.ID] = fk
		candMetaByID[c.ID] = c
		candWeightByID[c.ID] = ScoreChannelVariantPopularity(fk, c.Name, c.PopularityScore, c.Tracked, c.NowPlaying != "" || len(c.Slots) > 0) + boolBoost(strings.EqualFold(c.Provider, "viu"), 45)
	}

	sort.SliceStable(results, func(i, j int) bool {
		if results[i].IsLiveNow != results[j].IsLiveNow {
			return results[i].IsLiveNow
		}
		if results[i].Popularity != results[j].Popularity {
			return results[i].Popularity > results[j].Popularity
		}
		wi := candWeightByID[results[i].ChannelID]
		wj := candWeightByID[results[j].ChannelID]
		if wi != wj {
			return wi > wj
		}
		return results[i].Title < results[j].Title
	})

	// Keep at most one highlight card per channel family (selecting the highest-scoring / flagship station).
	deduped := make([]LivePopularUpcomingDTO, 0, len(results))
	seenFamily := make(map[string]bool, len(results))
	for _, item := range results {
		fk := candFamByID[item.ChannelID]
		if fk == "" {
			fk, _, _ = ClassifyChannelFamily(item.ChannelName)
		}
		if fk != "" {
			if seenFamily[fk] {
				continue
			}
			seenFamily[fk] = true
		}
		deduped = append(deduped, item)
	}
	return rebalanceLiveUpcomingHighlights(deduped, candMetaByID, 60)
}

func classifyFootballPriority(title, compOrCat, badge string) (isFoot bool, isTopEuroMens bool) {
	combined := strings.ToLower(strings.TrimSpace(title + " " + compOrCat + " " + badge))
	for _, excluded := range []string{
		"women", "wsl", "femeni", "féminine", "frauen", "girls", "ladies",
		"u23", "u21", "u19", "u18", "youth", "academy", "reserves",
	} {
		if strings.Contains(combined, excluded) {
			return strings.Contains(combined, "football") || strings.Contains(combined, "soccer") || strings.Contains(combined, "league") || strings.EqualFold(badge, "FOOTBALL"), false
		}
	}
	for _, topLeague := range []string{
		"premier league", "epl", "champions league", "ucl", "europa league",
		"conference league", "la liga", "laliga", "bundesliga", "serie a",
		"ligue 1", "fa cup", "carabao cup", "copa del rey", "dfb pokal", "coppa italia",
	} {
		if strings.Contains(combined, topLeague) {
			return true, true
		}
	}
	if strings.EqualFold(badge, "FOOTBALL") || strings.Contains(combined, "football") || strings.Contains(combined, "soccer") {
		return true, false
	}
	return false, false
}

func classifyLiveUpcomingBucket(item LivePopularUpcomingDTO, candMeta map[string]ChannelMatchCandidate) string {
	meta := candMeta[item.ChannelID]
	genre := ChannelExpectedGenre(item.ChannelName, firstNonEmptyGuide(item.Category, meta.Category), meta.TrackGroup)
	badgeLow := strings.ToLower(item.SourceBadge)
	catLow := strings.ToLower(item.Category)

	if strings.Contains(badgeLow, "football") || (genre == "sports" && strings.Contains(strings.ToLower(item.Title+" "+item.Subtitle), "league")) {
		return "football"
	}
	if isFoot, _ := classifyFootballPriority(item.Title, item.Subtitle+" "+item.Category, item.SourceBadge); isFoot {
		return "football"
	}
	if genre == "sports" || strings.EqualFold(item.Category, "Sports") || item.SourceKind == "sports" {
		return "other"
	}
	if genre == "kids" || strings.Contains(catLow, "kid") || strings.Contains(catLow, "cartoon") || strings.Contains(catLow, "anim") || strings.Contains(badgeLow, "cartoon") || strings.Contains(badgeLow, "kids") {
		return "cartoon"
	}
	if genre == "news" || strings.Contains(catLow, "news") || strings.Contains(badgeLow, "news") {
		return "news"
	}
	if genre == "documentary" || genre == "music" {
		return "other"
	}
	return "entertainment"
}

// rebalanceLiveUpcomingHighlights builds a balanced Live & Upcoming Today mix prioritizing
// Entertainment (~45%+ biggest share), Football (EPL + top major European men's leagues first, ~22.5%),
// News (~15%), and Cartoons/Kids (~15%), with fallback backfill up to limit.
func rebalanceLiveUpcomingHighlights(deduped []LivePopularUpcomingDTO, candMeta map[string]ChannelMatchCandidate, limit int) []LivePopularUpcomingDTO {
	if len(deduped) <= 1 {
		return deduped
	}
	buckets := map[string][]LivePopularUpcomingDTO{
		"entertainment": make([]LivePopularUpcomingDTO, 0),
		"football":      make([]LivePopularUpcomingDTO, 0),
		"news":          make([]LivePopularUpcomingDTO, 0),
		"cartoon":       make([]LivePopularUpcomingDTO, 0),
		"other":         make([]LivePopularUpcomingDTO, 0),
	}
	for _, item := range deduped {
		b := classifyLiveUpcomingBucket(item, candMeta)
		buckets[b] = append(buckets[b], item)
	}

	popBucket := func(name string) (LivePopularUpcomingDTO, bool) {
		q := buckets[name]
		if len(q) == 0 {
			return LivePopularUpcomingDTO{}, false
		}
		top := q[0]
		buckets[name] = q[1:]
		return top, true
	}

	// 13-slot weighted cadence: 6 Entertainment, 3 Football, 2 News, 2 Cartoon.
	cadence := []string{
		"entertainment", "football", "entertainment", "news",
		"entertainment", "cartoon", "football", "entertainment",
		"entertainment", "news", "football", "cartoon",
		"entertainment",
	}
	fallbackOrder := []string{"entertainment", "football", "news", "cartoon", "other"}

	out := make([]LivePopularUpcomingDTO, 0, min(limit, len(deduped)))
	for i := 0; len(out) < limit; i++ {
		target := cadence[i%len(cadence)]
		picked, ok := popBucket(target)
		if !ok {
			for _, fb := range fallbackOrder {
				if picked, ok = popBucket(fb); ok {
					break
				}
			}
		}
		if !ok {
			break
		}
		out = append(out, picked)
	}
	return out
}

func slotTimeLabel(sl EPGSlotDTO) string {
	if sl.IsLiveNow {
		return "● ON NOW"
	}
	if t, err := time.Parse(time.RFC3339, sl.StartTime); err == nil {
		return t.UTC().Format("15:04 UTC")
	}
	return "UPCOMING"
}

func boolBoost(b bool, pts int) int {
	if b {
		return pts
	}
	return 0
}

func classifySportsBroadcastTitle(title, cat string) (badge string, kind string, score int, ok bool) {
	low := strings.ToLower(strings.TrimSpace(title))
	switch {
	case strings.Contains(low, "formula 1") || strings.Contains(low, "f1 ") || strings.HasPrefix(low, "f1:") || strings.Contains(low, "grand prix"):
		return "F1 RACING", "Formula 1", 132, true
	case strings.Contains(low, "ufc") || strings.Contains(low, "mma") || strings.Contains(low, "bellator") || strings.Contains(low, "pfl ") || strings.Contains(low, "fight night"):
		return "UFC / MMA", "Fights", 130, true
	case strings.Contains(low, "boxing") || strings.Contains(low, "heavyweight") || strings.Contains(low, "matchroom") || strings.Contains(low, "queensberry"):
		return "BOXING", "Boxing", 128, true
	case strings.Contains(low, "wwe") || strings.Contains(low, "aew") || strings.Contains(low, "smackdown") || strings.Contains(low, "monday night raw") || strings.Contains(low, "dynamite") || strings.Contains(low, "wrestlemania"):
		return "WRESTLING", "Wrestling", 124, true
	case strings.Contains(low, "tennis") || strings.Contains(low, "wta ") || strings.Contains(low, "atp ") || strings.Contains(low, "wimbledon") || strings.Contains(low, "roland garros") || strings.Contains(low, "us open"):
		return "TENNIS", "Tennis", 122, true
	case strings.Contains(low, "premier league") || strings.Contains(low, "champions league") || strings.Contains(low, "europa league") || strings.Contains(low, "la liga") || strings.Contains(low, "bundesliga") || strings.Contains(low, "serie a") || strings.Contains(low, "ligue 1"):
		return "FOOTBALL", "European Football", 135, true
	case strings.EqualFold(cat, "Sports"):
		return "LIVE SPORT", "Sports", 105, true
	default:
		return "", "", 0, false
	}
}
