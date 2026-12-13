package iptv

import (
	"context"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	tvGuideUSProviderURL = "https://backend.tvguide.com/tvschedules/tvguide/9100001138/web"
	tvGuideUKURL         = "https://www.tvguide.co.uk/"
	radioTimesListings   = "https://www.radiotimes.com/tv/tv-listings/"
	radioTimesBase       = "https://www.radiotimes.com"
	tvMazeScheduleBase   = "https://api.tvmaze.com/schedule"
)

var (
	htmlTagRe     = regexp.MustCompile(`<[^>]+>`)
	multiSpaceRe  = regexp.MustCompile(`\s+`)
	nextDataRe    = regexp.MustCompile(`(?s)<script[^>]*id="__NEXT_DATA__"[^>]*>(.*?)</script>`)
	nextFPushRe   = regexp.MustCompile(`(?s)self\.__next_f\.push\(\[1,"(.*?)"\]\)`)
	tvGuideCatMap = map[int]string{
		1: "Entertainment",
		2: "Movies",
		3: "Sports",
		4: "Kids",
		5: "News",
		6: "Entertainment",
		7: "Documentary",
		8: "Documentary",
		9: "Entertainment",
	}
)

type guideScheduleEntry struct {
	ChannelNames []string
	XMLChannelID string
	ChannelLogo  string
	SourceName   string
	Priority     int
	Title        string
	Subtitle     string
	Description  string
	Category     string
	IconURL      string
	StartTime    time.Time
	EndTime      time.Time
}

func cleanGuideHTMLText(raw string) string {
	if strings.TrimSpace(raw) == "" {
		return ""
	}
	stripped := htmlTagRe.ReplaceAllString(raw, " ")
	unescaped := html.UnescapeString(stripped)
	return strings.TrimSpace(multiSpaceRe.ReplaceAllString(unescaped, " "))
}

func mapGuideCategory(raw string) string {
	low := strings.ToLower(strings.TrimSpace(raw))
	switch {
	case low == "":
		return ""
	case strings.Contains(low, "sport") || strings.Contains(low, "football") || strings.Contains(low, "soccer") ||
		strings.Contains(low, "cricket") || strings.Contains(low, "rugby") || strings.Contains(low, "golf"):
		return "Sports"
	case strings.Contains(low, "news") || strings.Contains(low, "current affairs"):
		return "News"
	case strings.Contains(low, "film") || strings.Contains(low, "movie"):
		return "Movies"
	case strings.Contains(low, "doc") || strings.Contains(low, "science") || strings.Contains(low, "history") ||
		strings.Contains(low, "nature") || strings.Contains(low, "factual"):
		return "Documentary"
	case strings.Contains(low, "kid") || strings.Contains(low, "child") || strings.Contains(low, "animat"):
		return "Kids"
	default:
		return "Entertainment"
	}
}

func fetchGuideBody(ctx context.Context, client *http.Client, targetURL string, maxBytes int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "StreamOS-EPG/1.0 (+https://streamos.urbandevicecare.co.uk)")
	req.Header.Set("Accept", "application/json,text/html,application/xhtml+xml;q=0.9,*/*;q=0.8")
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, maxBytes))
}

// --- 1. TVGuide.com JSON Schedule ---

type tvGuideUSResponse struct {
	Data struct {
		Items []struct {
			Channel struct {
				SourceID    int64  `json:"sourceId"`
				Name        string `json:"name"`
				FullName    string `json:"fullName"`
				NetworkName string `json:"networkName"`
				Logo        string `json:"logo"`
			} `json:"channel"`
			ProgramSchedules []struct {
				ProgramID int64  `json:"programId"`
				Title     string `json:"title"`
				CatID     int    `json:"catId"`
				StartTime int64  `json:"startTime"`
				EndTime   int64  `json:"endTime"`
			} `json:"programSchedules"`
		} `json:"items"`
	} `json:"data"`
}

func ParseTVGuideUSJSON(raw []byte, windowStart, windowEnd time.Time) ([]guideScheduleEntry, error) {
	var parsed tvGuideUSResponse
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, err
	}
	var out []guideScheduleEntry
	for _, item := range parsed.Data.Items {
		names := collectUniqueNonEmpty(item.Channel.FullName, item.Channel.Name, item.Channel.NetworkName)
		if len(names) == 0 {
			continue
		}
		logo := strings.TrimSpace(item.Channel.Logo)
		if logo != "" && strings.HasPrefix(logo, "/") {
			logo = "https://www.tvguide.com/a/img" + logo
		}
		if logo != "" {
			RecordDiscoveredChannelLogo(logo, names...)
		}
		xmlChID := fmt.Sprintf("tvguidecom:%d", item.Channel.SourceID)
		for _, prog := range item.ProgramSchedules {
			title := strings.TrimSpace(prog.Title)
			if title == "" || prog.StartTime <= 0 || prog.EndTime <= prog.StartTime {
				continue
			}
			st := time.Unix(prog.StartTime, 0).UTC()
			et := time.Unix(prog.EndTime, 0).UTC()
			if !et.After(windowStart) || !st.Before(windowEnd) {
				continue
			}
			out = append(out, guideScheduleEntry{
				ChannelNames: names,
				XMLChannelID: xmlChID,
				ChannelLogo:  logo,
				SourceName:   "tvguide.com",
				Priority:     2,
				Title:        title,
				Category:     tvGuideCatMap[prog.CatID],
				StartTime:    st,
				EndTime:      et,
			})
		}
	}
	return out, nil
}

func FetchTVGuideUSListings(ctx context.Context, client *http.Client, now, windowStart, windowEnd time.Time) []guideScheduleEntry {
	startUnix := (now.Add(-30*time.Minute).Unix() / 1800) * 1800
	// duration=720 covers ~12h so full 6h+ timelines never truncate early
	url := fmt.Sprintf("%s?start=%d&duration=720", tvGuideUSProviderURL, startUnix)
	body, err := fetchGuideBody(ctx, client, url, 10*1024*1024)
	if err != nil {
		log.Printf("[epg/tvguide.com] fetch warning: %v", err)
		return nil
	}
	entries, err := ParseTVGuideUSJSON(body, windowStart, windowEnd)
	if err != nil {
		log.Printf("[epg/tvguide.com] parse warning: %v", err)
		return nil
	}
	return entries
}

// --- 2. TVGuide.co.uk Next.js SSR Schedule ---

type tvGuideUKChannel struct {
	Paid      string `json:"pa_id"`
	Title     string `json:"title"`
	Slug      string `json:"slug"`
	LogoURL   string `json:"logo_url"`
	Schedules []struct {
		Paid         string `json:"pa_id"`
		Title        string `json:"title"`
		Type         string `json:"type"`
		StartAt      string `json:"start_at"`
		EndAt        string `json:"end_at"`
		Duration     int    `json:"duration"`
		ImageURL     string `json:"image_url"`
		SummaryShort string `json:"summary_short"`
		Meta         struct {
			EpisodeTitle string `json:"episode_title"`
		} `json:"meta"`
	} `json:"schedules"`
}

func extractJSONArrayAtKey(payload, key string) ([]byte, bool) {
	needle := `"` + key + `":[`
	idx := strings.Index(payload, needle)
	if idx < 0 {
		return nil, false
	}
	start := strings.IndexByte(payload[idx:], '[')
	if start < 0 {
		return nil, false
	}
	start += idx
	depth := 0
	inStr := false
	esc := false
	for i := start; i < len(payload); i++ {
		ch := payload[i]
		if esc {
			esc = false
			continue
		}
		if ch == '\\' && inStr {
			esc = true
			continue
		}
		if ch == '"' {
			inStr = !inStr
			continue
		}
		if inStr {
			continue
		}
		if ch == '[' {
			depth++
		} else if ch == ']' {
			depth--
			if depth == 0 {
				return []byte(payload[start : i+1]), true
			}
		}
	}
	return nil, false
}

func ParseTVGuideUKHTML(rawHTML []byte, windowStart, windowEnd time.Time) ([]guideScheduleEntry, error) {
	pushes := nextFPushRe.FindAllSubmatch(rawHTML, -1)
	if len(pushes) == 0 {
		return nil, fmt.Errorf("missing __next_f payload")
	}
	var b strings.Builder
	for _, p := range pushes {
		var decoded string
		if json.Unmarshal([]byte(`"`+string(p[1])+`"`), &decoded) == nil {
			b.WriteString(decoded)
		} else {
			s := strings.ReplaceAll(string(p[1]), `\"`, `"`)
			s = strings.ReplaceAll(s, `\\`, `\`)
			b.WriteString(s)
		}
	}
	arrBytes, ok := extractJSONArrayAtKey(b.String(), "ssrSchedules")
	if !ok {
		return nil, fmt.Errorf("ssrSchedules not found")
	}
	var channels []tvGuideUKChannel
	if err := json.Unmarshal(arrBytes, &channels); err != nil {
		return nil, err
	}
	var out []guideScheduleEntry
	for _, ch := range channels {
		chName := strings.TrimSpace(ch.Title)
		if chName == "" {
			continue
		}
		slugName := strings.ReplaceAll(strings.TrimSpace(ch.Slug), "-", " ")
		names := collectUniqueNonEmpty(chName, slugName)
		xmlChID := "tvguidecouk:" + strings.TrimSpace(ch.Slug)
		if ch.Slug == "" {
			xmlChID = "tvguidecouk:" + normalizeChannelKey(chName)
		}
		if chLogo := strings.TrimSpace(ch.LogoURL); chLogo != "" {
			RecordDiscoveredChannelLogo(chLogo, names...)
		}
		for _, prog := range ch.Schedules {
			title := strings.TrimSpace(prog.Title)
			if title == "" {
				continue
			}
			st, err := time.Parse(time.RFC3339, strings.TrimSpace(prog.StartAt))
			if err != nil {
				continue
			}
			st = st.UTC()
			var et time.Time
			if prog.EndAt != "" {
				if parsedEnd, errEnd := time.Parse(time.RFC3339, strings.TrimSpace(prog.EndAt)); errEnd == nil {
					et = parsedEnd.UTC()
				}
			}
			if !et.After(st) && prog.Duration > 0 {
				et = st.Add(time.Duration(prog.Duration) * time.Minute)
			}
			if !et.After(st) {
				continue
			}
			if !et.After(windowStart) || !st.Before(windowEnd) {
				continue
			}
			cat := "Entertainment"
			if strings.EqualFold(prog.Type, "movie") || strings.EqualFold(prog.Type, "film") {
				cat = "Movies"
			}
			out = append(out, guideScheduleEntry{
				ChannelNames: names,
				XMLChannelID: xmlChID,
				ChannelLogo:  strings.TrimSpace(ch.LogoURL),
				SourceName:   "tvguide.co.uk",
				Priority:     1,
				Title:        title,
				Subtitle:     strings.TrimSpace(prog.Meta.EpisodeTitle),
				Description:  cleanGuideHTMLText(prog.SummaryShort),
				Category:     cat,
				IconURL:      strings.TrimSpace(prog.ImageURL),
				StartTime:    st,
				EndTime:      et,
			})
		}
	}
	return out, nil
}

func FetchTVGuideUKListings(ctx context.Context, client *http.Client, windowStart, windowEnd time.Time) []guideScheduleEntry {
	body, err := fetchGuideBody(ctx, client, tvGuideUKURL, 8*1024*1024)
	if err != nil {
		log.Printf("[epg/tvguide.co.uk] fetch warning: %v", err)
		return nil
	}
	entries, err := ParseTVGuideUKHTML(body, windowStart, windowEnd)
	if err != nil {
		log.Printf("[epg/tvguide.co.uk] parse warning: %v", err)
		return nil
	}
	return entries
}

// --- 3. RadioTimes UK SSR Channels + JSON Schedule API ---

type RadioTimesChannelInfo struct {
	ID          string
	Title       string
	ScheduleURL string
	ImageURL    string
}

type radioTimesNextData struct {
	Props struct {
		PageProps struct {
			Channels []struct {
				ID          string `json:"id"`
				Title       string `json:"title"`
				ScheduleURL string `json:"scheduleUrl"`
				Image       struct {
					URL string `json:"url"`
				} `json:"image"`
			} `json:"channels"`
		} `json:"pageProps"`
	} `json:"props"`
}

type radioTimesScheduleItem struct {
	Type      string `json:"type"`
	Title     string `json:"title"`
	Start     string `json:"start"`
	End       string `json:"end"`
	Duration  int    `json:"duration"` // seconds
	AdTargets struct {
		Genre []string `json:"genre"`
	} `json:"adTargets"`
	Trailer struct {
		OverridePosterImageUrl string `json:"overridePosterImageUrl"`
	} `json:"trailer"`
}

func ParseRadioTimesChannelsHTML(rawHTML []byte) ([]RadioTimesChannelInfo, error) {
	m := nextDataRe.FindSubmatch(rawHTML)
	if len(m) < 2 {
		return nil, fmt.Errorf("missing __NEXT_DATA__")
	}
	var parsed radioTimesNextData
	if err := json.Unmarshal(m[1], &parsed); err != nil {
		return nil, err
	}
	out := make([]RadioTimesChannelInfo, 0, len(parsed.Props.PageProps.Channels))
	for _, ch := range parsed.Props.PageProps.Channels {
		title := strings.TrimSpace(ch.Title)
		sched := strings.TrimSpace(ch.ScheduleURL)
		if title == "" || sched == "" {
			continue
		}
		out = append(out, RadioTimesChannelInfo{
			ID:          strings.TrimSpace(ch.ID),
			Title:       title,
			ScheduleURL: sched,
			ImageURL:    strings.TrimSpace(ch.Image.URL),
		})
	}
	return out, nil
}

func ParseRadioTimesScheduleJSON(raw []byte, ch RadioTimesChannelInfo, windowStart, windowEnd time.Time) ([]guideScheduleEntry, error) {
	var items []radioTimesScheduleItem
	if err := json.Unmarshal(raw, &items); err != nil {
		return nil, err
	}
	var out []guideScheduleEntry
	if strings.TrimSpace(ch.ImageURL) != "" {
		RecordDiscoveredChannelLogo(ch.ImageURL, ch.Title)
	}
	for _, it := range items {
		if strings.EqualFold(it.Type, "offAir") || strings.TrimSpace(it.Title) == "" || it.Start == "" {
			continue
		}
		st, err := time.Parse(time.RFC3339, strings.TrimSpace(it.Start))
		if err != nil {
			continue
		}
		st = st.UTC()
		var et time.Time
		if it.End != "" {
			if parsedEnd, errEnd := time.Parse(time.RFC3339, strings.TrimSpace(it.End)); errEnd == nil {
				et = parsedEnd.UTC()
			}
		}
		if !et.After(st) && it.Duration > 0 {
			et = st.Add(time.Duration(it.Duration) * time.Second)
		}
		if !et.After(st) || !et.After(windowStart) || !st.Before(windowEnd) {
			continue
		}
		cat := ""
		if len(it.AdTargets.Genre) > 0 {
			cat = mapGuideCategory(it.AdTargets.Genre[0])
		}
		if cat == "" && (strings.EqualFold(it.Type, "film") || strings.EqualFold(it.Type, "movie")) {
			cat = "Movies"
		}
		out = append(out, guideScheduleEntry{
			ChannelNames: []string{ch.Title},
			XMLChannelID: "radiotimes:" + ch.ID,
			ChannelLogo:  ch.ImageURL,
			SourceName:   "radiotimes.com",
			Priority:     1,
			Title:        strings.TrimSpace(it.Title),
			Category:     cat,
			IconURL:      strings.TrimSpace(it.Trailer.OverridePosterImageUrl),
			StartTime:    st,
			EndTime:      et,
		})
	}
	return out, nil
}

func FetchRadioTimesUKListings(
	ctx context.Context,
	client *http.Client,
	wantChannelKeys map[string]bool,
	windowStart, windowEnd time.Time,
) []guideScheduleEntry {
	pageBody, err := fetchGuideBody(ctx, client, radioTimesListings, 6*1024*1024)
	if err != nil {
		log.Printf("[epg/radiotimes] listings page warning: %v", err)
		return nil
	}
	channels, err := ParseRadioTimesChannelsHTML(pageBody)
	if err != nil {
		log.Printf("[epg/radiotimes] channel parse warning: %v", err)
		return nil
	}

	var targets []RadioTimesChannelInfo
	seenKey := make(map[string]bool)
	for _, ch := range channels {
		norm := normalizeChannelKey(ch.Title)
		if norm == "" || seenKey[norm] {
			continue
		}
		if len(wantChannelKeys) > 0 && !wantChannelKeys[norm] && resolvePopularEPGKeyCandidate(ch.Title) == "" {
			continue
		}
		seenKey[norm] = true
		targets = append(targets, ch)
		if len(targets) >= 120 {
			break
		}
	}
	if len(targets) == 0 {
		return nil
	}

	reqEnd := windowEnd
	if minHorizon := windowStart.Add(12 * time.Hour); reqEnd.Before(minHorizon) {
		reqEnd = minHorizon
	}
	fromStr := url.QueryEscape(windowStart.UTC().Format(time.RFC3339))
	toStr := url.QueryEscape(reqEnd.UTC().Format(time.RFC3339))
	sem := make(chan struct{}, 8)
	var mu sync.Mutex
	var out []guideScheduleEntry
	var wg sync.WaitGroup
	for _, ch := range targets {
		wg.Add(1)
		go func(c RadioTimesChannelInfo) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()

			schedURL := c.ScheduleURL
			if strings.HasPrefix(schedURL, "/") {
				schedURL = radioTimesBase + schedURL
			}
			sep := "?"
			if strings.Contains(schedURL, "?") {
				sep = "&"
			}
			fullURL := fmt.Sprintf("%s%sfrom=%s&to=%s", schedURL, sep, fromStr, toStr)
			reqCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
			defer cancel()
			body, err := fetchGuideBody(reqCtx, client, fullURL, 2*1024*1024)
			if err != nil {
				return
			}
			recs, err := ParseRadioTimesScheduleJSON(body, c, windowStart, windowEnd)
			if err != nil || len(recs) == 0 {
				return
			}
			mu.Lock()
			out = append(out, recs...)
			mu.Unlock()
		}(ch)
	}
	wg.Wait()
	return out
}

// --- 4. TVMaze REST JSON Schedule ---

type tvMazeScheduleItem struct {
	Name     string `json:"name"`
	Season   int    `json:"season"`
	Number   int    `json:"number"`
	Airstamp string `json:"airstamp"`
	Runtime  int    `json:"runtime"`
	Summary  string `json:"summary"`
	Image    *struct {
		Medium   string `json:"medium"`
		Original string `json:"original"`
	} `json:"image"`
	Show *struct {
		Name    string   `json:"name"`
		Type    string   `json:"type"`
		Genres  []string `json:"genres"`
		Runtime int      `json:"runtime"`
		Summary string   `json:"summary"`
		Image   *struct {
			Medium   string `json:"medium"`
			Original string `json:"original"`
		} `json:"image"`
		Network *struct {
			Name string `json:"name"`
		} `json:"network"`
	} `json:"show"`
}

func ParseTVMazeScheduleJSON(raw []byte, windowStart, windowEnd time.Time) ([]guideScheduleEntry, error) {
	var items []tvMazeScheduleItem
	if err := json.Unmarshal(raw, &items); err != nil {
		return nil, err
	}
	var out []guideScheduleEntry
	for _, it := range items {
		if it.Show == nil || it.Show.Network == nil {
			continue
		}
		netName := strings.TrimSpace(it.Show.Network.Name)
		showName := strings.TrimSpace(it.Show.Name)
		if netName == "" || showName == "" || strings.TrimSpace(it.Airstamp) == "" {
			continue
		}
		st, err := time.Parse(time.RFC3339, strings.TrimSpace(it.Airstamp))
		if err != nil {
			continue
		}
		st = st.UTC()
		durMins := it.Runtime
		if durMins <= 0 {
			durMins = it.Show.Runtime
		}
		if durMins <= 0 {
			durMins = 30
		}
		et := st.Add(time.Duration(durMins) * time.Minute)
		if !et.After(windowStart) || !st.Before(windowEnd) {
			continue
		}

		epTitle := strings.TrimSpace(it.Name)
		fullTitle := showName
		if epTitle != "" && !strings.EqualFold(epTitle, showName) && !strings.HasPrefix(strings.ToLower(epTitle), "episode ") {
			fullTitle = showName + ": " + epTitle
		}
		desc := cleanGuideHTMLText(it.Summary)
		if desc == "" {
			desc = cleanGuideHTMLText(it.Show.Summary)
		}
		icon := ""
		if it.Image != nil {
			icon = firstNonEmptyGuide(it.Image.Original, it.Image.Medium)
		}
		if icon == "" && it.Show.Image != nil {
			icon = firstNonEmptyGuide(it.Show.Image.Original, it.Show.Image.Medium)
		}
		cat := ""
		if len(it.Show.Genres) > 0 {
			cat = mapGuideCategory(it.Show.Genres[0])
		}
		if cat == "" {
			cat = mapGuideCategory(it.Show.Type)
		}

		out = append(out, guideScheduleEntry{
			ChannelNames: []string{netName},
			XMLChannelID: "tvmaze:" + normalizeChannelKey(netName),
			SourceName:   "tvmaze.com",
			Priority:     3,
			Title:        fullTitle,
			Subtitle:     epTitle,
			Description:  desc,
			Category:     cat,
			IconURL:      icon,
			StartTime:    st,
			EndTime:      et,
		})
	}
	return out, nil
}

func FetchTVMazeListings(ctx context.Context, client *http.Client, now, windowStart, windowEnd time.Time) []guideScheduleEntry {
	countries := []string{"US", "GB", "CA", "AU", "ZA"}
	// Fetch yesterday, today, and tomorrow UTC dates so US/CA evening primetime (UTC+0 next day)
	// and AU/NZ/ZA early morning schedules are always included inside the 6h+ window.
	dates := []string{
		now.UTC().Add(-24 * time.Hour).Format("2006-01-02"),
		now.UTC().Format("2006-01-02"),
		now.UTC().Add(24 * time.Hour).Format("2006-01-02"),
	}
	sem := make(chan struct{}, 4)
	var mu sync.Mutex
	var out []guideScheduleEntry
	var wg sync.WaitGroup
	for _, cc := range countries {
		for _, dt := range dates {
			wg.Add(1)
			go func(country, dateStr string) {
				defer wg.Done()
				sem <- struct{}{}
				defer func() { <-sem }()

				u := fmt.Sprintf("%s?country=%s&date=%s", tvMazeScheduleBase, country, dateStr)
				reqCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
				defer cancel()
				body, err := fetchGuideBody(reqCtx, client, u, 4*1024*1024)
				if err != nil {
					return
				}
				recs, err := ParseTVMazeScheduleJSON(body, windowStart, windowEnd)
				if err != nil || len(recs) == 0 {
					return
				}
				mu.Lock()
				out = append(out, recs...)
				mu.Unlock()
			}(cc, dt)
		}
	}
	wg.Wait()
	return out
}

// --- Zero-Overlap Sanitization & Cross-Guide Metadata Enrichment ---

func recordRichnessScore(r epgProgramRecord) int {
	score := 0
	if strings.TrimSpace(r.Description) != "" {
		score += 4
	}
	if strings.TrimSpace(r.IconURL) != "" {
		score += 3
	}
	if strings.TrimSpace(r.Category) != "" {
		score += 1
	}
	return score
}

func mergeMissingMetadata(dst *epgProgramRecord, src epgProgramRecord) {
	if strings.TrimSpace(dst.Description) == "" && strings.TrimSpace(src.Description) != "" {
		dst.Description = src.Description
	}
	if strings.TrimSpace(dst.IconURL) == "" && strings.TrimSpace(src.IconURL) != "" {
		dst.IconURL = src.IconURL
	}
	if strings.TrimSpace(dst.Category) == "" && strings.TrimSpace(src.Category) != "" {
		dst.Category = src.Category
	}
	if strings.TrimSpace(dst.Subtitle) == "" && strings.TrimSpace(src.Subtitle) != "" {
		dst.Subtitle = src.Subtitle
	}
}

// ResolveNonOverlappingEPGRecords sorts a channel's programs chronologically and eliminates all overlapping intervals.
func ResolveNonOverlappingEPGRecords(records []epgProgramRecord) []epgProgramRecord {
	valid := make([]epgProgramRecord, 0, len(records))
	for _, r := range records {
		if strings.TrimSpace(r.Title) == "" || !r.EndTime.After(r.StartTime) {
			continue
		}
		valid = append(valid, r)
	}
	if len(valid) <= 1 {
		return valid
	}
	sort.SliceStable(valid, func(i, j int) bool {
		if !valid[i].StartTime.Equal(valid[j].StartTime) {
			return valid[i].StartTime.Before(valid[j].StartTime)
		}
		si, sj := recordRichnessScore(valid[i]), recordRichnessScore(valid[j])
		if si != sj {
			return si > sj
		}
		return valid[i].EndTime.After(valid[j].EndTime)
	})

	out := make([]epgProgramRecord, 0, len(valid))
	for _, cur := range valid {
		if len(out) == 0 {
			out = append(out, cur)
			continue
		}
		last := &out[len(out)-1]
		if !cur.StartTime.Before(last.EndTime) {
			out = append(out, cur)
			continue
		}
		// Duplicate or near-identical start window -> keep richer slot and backfill missing metadata
		if cur.StartTime.Sub(last.StartTime) <= 2*time.Minute {
			mergeMissingMetadata(last, cur)
			continue
		}
		// Partial overlap -> trim previous slot end cleanly at next program start time
		last.EndTime = cur.StartTime
		if last.EndTime.Sub(last.StartTime) < time.Minute {
			mergeMissingMetadata(&cur, *last)
			out[len(out)-1] = cur
			continue
		}
		out = append(out, cur)
	}
	return out
}

// EnrichEPGRecordsWithSecondaryMetadata fills missing descriptions and posters from secondary sources (e.g. TVMaze) cleanly without altering non-overlapping grid times.
func EnrichEPGRecordsWithSecondaryMetadata(primary []epgProgramRecord, secondary []epgProgramRecord) []epgProgramRecord {
	if len(primary) == 0 || len(secondary) == 0 {
		return primary
	}
	byCh := make(map[string][]epgProgramRecord)
	for _, sec := range secondary {
		byCh[sec.ChannelID] = append(byCh[sec.ChannelID], sec)
	}
	for i := range primary {
		cands := byCh[primary[i].ChannelID]
		if len(cands) == 0 {
			continue
		}
		pTitle := strings.ToLower(strings.TrimSpace(primary[i].Title))
		for _, c := range cands {
			delta := primary[i].StartTime.Sub(c.StartTime)
			if delta < 0 {
				delta = -delta
			}
			cTitle := strings.ToLower(strings.TrimSpace(c.Title))
			titleMatch := pTitle != "" && cTitle != "" && (pTitle == cTitle || strings.Contains(cTitle, pTitle) || strings.Contains(pTitle, cTitle))
			if delta <= 15*time.Minute && titleMatch {
				mergeMissingMetadata(&primary[i], c)
				break
			}
		}
	}
	return primary
}

// ExtendChannelSchedulesByPriority merges ordered guide buckets for a single channel:
// higher-priority sources keep their covered time windows verbatim, while lower-priority
// sources backfill missing metadata AND extend the timeline across gaps or past the primary horizon.
func ExtendChannelSchedulesByPriority(buckets [][]epgProgramRecord) []epgProgramRecord {
	var merged []epgProgramRecord
	for _, b := range buckets {
		cleanBucket := ResolveNonOverlappingEPGRecords(b)
		if len(cleanBucket) == 0 {
			continue
		}
		if len(merged) == 0 {
			merged = cleanBucket
			continue
		}
		merged = EnrichEPGRecordsWithSecondaryMetadata(merged, cleanBucket)
		var additions []epgProgramRecord
		for _, cand := range cleanBucket {
			// Skip candidates whose start is already inside or nearly inside an existing program,
			// OR trim/admit only uncovered segments >= 5 minutes (gap-fill or tail extension).
			cStart := cand.StartTime
			cEnd := cand.EndTime
			blocked := false
			for _, ex := range merged {
				if !cStart.Before(ex.EndTime) || !cEnd.After(ex.StartTime) {
					continue
				}
				// Candidate starts before existing ends and ends after existing starts
				if !cStart.Before(ex.StartTime) && !cEnd.After(ex.EndTime) {
					blocked = true
					break
				}
				if cStart.Before(ex.EndTime) && cEnd.After(ex.EndTime) && ex.StartTime.Before(cStart) {
					cStart = ex.EndTime
				} else if cStart.Before(ex.StartTime) && cEnd.After(ex.StartTime) {
					cEnd = ex.StartTime
				}
			}
			if blocked || cEnd.Sub(cStart) < 5*time.Minute {
				continue
			}
			cand.StartTime = cStart
			cand.EndTime = cEnd
			additions = append(additions, cand)
		}
		if len(additions) > 0 {
			merged = ResolveNonOverlappingEPGRecords(append(merged, additions...))
		}
	}
	return merged
}

// NormalizeNonOverlappingSlots clamps overlapping EPGSlotDTO intervals cleanly before serving to clients.
func NormalizeNonOverlappingSlots(slots []EPGSlotDTO) []EPGSlotDTO {
	if len(slots) <= 1 {
		return slots
	}
	sort.SliceStable(slots, func(i, j int) bool {
		ti, _ := time.Parse(time.RFC3339, slots[i].StartTime)
		tj, _ := time.Parse(time.RFC3339, slots[j].StartTime)
		if !ti.Equal(tj) {
			return ti.Before(tj)
		}
		return slots[i].IsLiveNow && !slots[j].IsLiveNow
	})
	out := make([]EPGSlotDTO, 0, len(slots))
	for _, cur := range slots {
		curStart, err1 := time.Parse(time.RFC3339, cur.StartTime)
		curEnd, err2 := time.Parse(time.RFC3339, cur.EndTime)
		if err1 != nil || err2 != nil || !curEnd.After(curStart) {
			continue
		}
		if len(out) == 0 {
			out = append(out, cur)
			continue
		}
		prev := &out[len(out)-1]
		prevStart, _ := time.Parse(time.RFC3339, prev.StartTime)
		prevEnd, _ := time.Parse(time.RFC3339, prev.EndTime)
		if !curStart.Before(prevEnd) {
			out = append(out, cur)
			continue
		}
		if curStart.Sub(prevStart) <= 2*time.Minute {
			if strings.TrimSpace(prev.Description) == "" && strings.TrimSpace(cur.Description) != "" {
				prev.Description = cur.Description
			}
			if strings.TrimSpace(prev.Backdrop) == "" && strings.TrimSpace(cur.Backdrop) != "" {
				prev.Backdrop = cur.Backdrop
			}
			continue
		}
		prev.EndTime = cur.StartTime
		if curStart.Sub(prevStart) < time.Minute {
			out[len(out)-1] = cur
			continue
		}
		out = append(out, cur)
	}
	return out
}

func collectUniqueNonEmpty(vals ...string) []string {
	var out []string
	seen := make(map[string]bool)
	for _, raw := range vals {
		s := strings.TrimSpace(raw)
		if s == "" || seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	return out
}

func firstNonEmptyGuide(vals ...string) string {
	for _, v := range vals {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	return ""
}
