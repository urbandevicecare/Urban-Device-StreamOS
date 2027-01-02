package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"streamflix-api/internal/auth"
	"streamflix-api/internal/iptv"
)

var (
	viuAPIBase   = "https://api.viu.rs"
	viuUserAgent = "viutvapp/1.12 LH"
)

type viuHomeVideo struct {
	Code        json.RawMessage `json:"code"`
	Title       string          `json:"title"`
	Name        string          `json:"name"`
	Description string          `json:"description"`
	Synopsis    string          `json:"synopsis"`
	Overview    string          `json:"overview"`
	Plot        string          `json:"plot"`
	Story       string          `json:"story"`
	Cover       string          `json:"cover"`
	Poster      string          `json:"poster"`
	Background  string          `json:"background"`
	IsLive      json.RawMessage `json:"is_live"`
	IsSeries    json.RawMessage `json:"is_series"`
	Year        string          `json:"year"`
}

func (v viuHomeVideo) overviewText() string {
	for _, c := range []string{v.Description, v.Synopsis, v.Overview, v.Plot, v.Story} {
		if s := strings.TrimSpace(c); s != "" {
			return s
		}
	}
	return ""
}

func (v viuHomeVideo) displayTitle() string {
	if s := strings.TrimSpace(v.Title); s != "" {
		return s
	}
	return strings.TrimSpace(v.Name)
}

func (v viuHomeVideo) posterURL() string {
	for _, c := range []string{v.Cover, v.Poster, v.Background} {
		if s := strings.TrimSpace(c); s != "" {
			return s
		}
	}
	return ""
}

func decodeViuVideoList(raw []byte) []viuHomeVideo {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil
	}
	var items []viuHomeVideo
	if json.Unmarshal(trimmed, &items) == nil && len(items) > 0 {
		return items
	}
	var wrapped struct {
		Items   []viuHomeVideo `json:"items"`
		Results []viuHomeVideo `json:"results"`
		Movies  []viuHomeVideo `json:"movies"`
		Series  []viuHomeVideo `json:"series"`
		Videos  []viuHomeVideo `json:"videos"`
		Vod     []viuHomeVideo `json:"vod"`
		Rows    []viuHomeVideo `json:"rows"`
		List    []viuHomeVideo `json:"list"`
		Data    json.RawMessage `json:"data"`
	}
	if json.Unmarshal(trimmed, &wrapped) == nil {
		items = append(items, wrapped.Items...)
		items = append(items, wrapped.Results...)
		items = append(items, wrapped.Movies...)
		items = append(items, wrapped.Series...)
		items = append(items, wrapped.Videos...)
		items = append(items, wrapped.Vod...)
		items = append(items, wrapped.Rows...)
		items = append(items, wrapped.List...)
		if len(items) == 0 && len(wrapped.Data) > 0 {
			return decodeViuVideoList(wrapped.Data)
		}
	}
	return items
}

type viuHomeRow struct {
	Header string         `json:"header"`
	Items  []viuHomeVideo `json:"items"`
}

type viuEPGScheduleItem struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	TimeStart   string `json:"timestart"`
	TimeEnd     string `json:"timeend"`
	Timezone    string `json:"timezone"`
}

type viuEPGItem struct {
	StreamID     json.RawMessage      `json:"stream_id"`
	Name         string               `json:"name"`
	StreamIcon   string               `json:"stream_icon"`
	EPGChannelID string               `json:"epg_channel_id"`
	CategoryID   json.RawMessage      `json:"category_id"`
	Tags         string               `json:"tags"`
	CurrentShow  string               `json:"current_show"`
	Schedule     []viuEPGScheduleItem `json:"schedule"`
}

// ParseViuScheduleTime parses timestamps from Viu's epgjson / epgjsonV2 schedule array across
// `2006-01-02 15:04:05Z0700`, `2006-01-02 15:04:05`, and RFC3339 formats with optional timezone string.
func ParseViuScheduleTime(raw, tz string) (time.Time, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return time.Time{}, false
	}
	for _, layout := range []string{
		time.RFC3339,
		"2006-01-02 15:04:05-0700",
		"2006-01-02 15:04:05-07:00",
		"2006-01-02 15:04:05 -0700",
		"2006-01-02 15:04:05 -07:00",
		"2006-01-02 15:04:05Z0700",
		"2006-01-02T15:04:05-0700",
		"2006-01-02T15:04:05",
	} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC(), true
		}
	}
	loc := time.UTC
	tzClean := strings.TrimSpace(tz)
	if tzClean != "" && !strings.EqualFold(tzClean, "UTC") && !strings.EqualFold(tzClean, "GMT") {
		if loaded, err := time.LoadLocation(tzClean); err == nil {
			loc = loaded
		} else if offHrs, ok := parseTimezoneOffsetSeconds(tzClean); ok {
			loc = time.FixedZone(tzClean, offHrs)
		}
	}
	for _, layout := range []string{"2006-01-02 15:04:05", "2006-01-02 15:04", "02-01-2006 15:04:05"} {
		if t, err := time.ParseInLocation(layout, s, loc); err == nil {
			return t.UTC(), true
		}
	}
	return time.Time{}, false
}

func parseTimezoneOffsetSeconds(tz string) (int, bool) {
	s := strings.TrimSpace(strings.TrimPrefix(strings.TrimPrefix(strings.ToUpper(tz), "UTC"), "GMT"))
	if s == "" {
		return 0, false
	}
	sign := 1
	if strings.HasPrefix(s, "-") {
		sign = -1
		s = s[1:]
	} else if strings.HasPrefix(s, "+") {
		s = s[1:]
	}
	parts := strings.Split(s, ":")
	hrs, err := strconv.Atoi(strings.TrimSpace(parts[0]))
	if err != nil {
		return 0, false
	}
	mins := 0
	if len(parts) > 1 {
		mins, _ = strconv.Atoi(strings.TrimSpace(parts[1]))
	}
	return sign * (hrs*3600 + mins*60), true
}

func isViuPPVOrEventChannel(name, tags, nowShow string) bool {
	combined := strings.ToLower(strings.TrimSpace(name + " " + tags + " " + nowShow))
	for _, kw := range []string{
		"ppv", "live event", "epl pass", "match day", "matchday",
		"champions league pass", "europa pass", "ufc fight", "boxing live",
	} {
		if strings.Contains(combined, kw) {
			return true
		}
	}
	return strings.Contains(strings.ToLower(tags), "event") && (strings.Contains(combined, " vs ") || strings.Contains(combined, "fc"))
}

// ConvertViuScheduleToEPGSlots converts Viu native schedule rows into StreamOS EPG slots covering now..+36h.
func ConvertViuScheduleToEPGSlots(channelID, channelName, category, logoURL string, raw []viuEPGScheduleItem, now time.Time) []iptv.EPGSlotDTO {
	if len(raw) == 0 {
		return nil
	}
	cutoffPast := now.Add(-10 * time.Minute)
	cutoffFuture := now.Add(36 * time.Hour)
	amb := "rgba(56, 102, 184, 0.28)"
	if strings.EqualFold(category, "Sports") {
		amb = "rgba(28, 231, 131, 0.25)"
	}
	slots := make([]iptv.EPGSlotDTO, 0, min(len(raw), 24))
	for idx, item := range raw {
		title := strings.TrimSpace(item.Name)
		if title == "" {
			continue
		}
		startT, okS := ParseViuScheduleTime(item.TimeStart, item.Timezone)
		endT, okE := ParseViuScheduleTime(item.TimeEnd, item.Timezone)
		if !okS {
			continue
		}
		if !okE || !endT.After(startT) {
			endT = startT.Add(1 * time.Hour)
		}
		if !endT.After(cutoffPast) || startT.After(cutoffFuture) {
			continue
		}
		slots = append(slots, iptv.BuildEPGSlotFromProgram(
			fmt.Sprintf("viu-%s-%d-%d", channelID, startT.Unix(), idx),
			title,
			strings.TrimSpace(item.Description),
			category,
			"",
			category,
			logoURL,
			amb,
			startT,
			endT,
			now,
		))
		if len(slots) >= 24 {
			break
		}
	}
	return iptv.NormalizeNonOverlappingSlots(slots)
}

func decodeViuEPGList(raw []byte) ([]viuEPGItem, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, fmt.Errorf("empty viu epg response")
	}
	var items []viuEPGItem
	if err := json.Unmarshal(trimmed, &items); err == nil {
		return items, nil
	}
	var wrapped struct {
		Items    []viuEPGItem `json:"items"`
		Channels []viuEPGItem `json:"channels"`
		Data     []viuEPGItem `json:"data"`
		EPG      []viuEPGItem `json:"epg"`
	}
	if err := json.Unmarshal(trimmed, &wrapped); err != nil {
		return nil, err
	}
	switch {
	case len(wrapped.Items) > 0:
		return wrapped.Items, nil
	case len(wrapped.Channels) > 0:
		return wrapped.Channels, nil
	case len(wrapped.Data) > 0:
		return wrapped.Data, nil
	case len(wrapped.EPG) > 0:
		return wrapped.EPG, nil
	default:
		return nil, nil
	}
}

func doViuRequest(ctx context.Context, method, targetURL string, bodyPayload any) ([]byte, error) {
	return doViuRequestWithLimits(ctx, method, targetURL, bodyPayload, 8*1024*1024, 18*time.Second)
}

func doViuRequestWithLimits(
	ctx context.Context,
	method, targetURL string,
	bodyPayload any,
	maxBytes int64,
	timeout time.Duration,
) ([]byte, error) {
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	var bodyReader io.Reader
	var contentType string
	switch v := bodyPayload.(type) {
	case nil:
	case url.Values:
		bodyReader = strings.NewReader(v.Encode())
		contentType = "application/x-www-form-urlencoded"
	default:
		rawBody, err := json.Marshal(bodyPayload)
		if err != nil {
			return nil, err
		}
		bodyReader = bytes.NewReader(rawBody)
		contentType = "application/json"
	}

	req, err := http.NewRequestWithContext(reqCtx, method, targetURL, bodyReader)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", viuUserAgent)
	req.Header.Set("Accept", "application/json, text/plain, */*")
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}

	resp, err := userIPTVClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("viu upstream returned HTTP %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, maxBytes))
}

// BuildViuEndpoint constructs canonical api.viu.rs REST endpoints verified from the official Viu client.
func BuildViuEndpoint(kind string, code, season, episode int, token string) string {
	tok := url.PathEscape(strings.TrimSpace(token))
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case "live":
		return fmt.Sprintf("%s/api/4/live-tv/links/%d/%s", viuAPIBase, code, tok)
	case "movie":
		return fmt.Sprintf("%s/api/4/movie/links/%d/%s", viuAPIBase, code, tok)
	case "series":
		if season <= 0 {
			season = 1
		}
		if episode <= 0 {
			episode = 1
		}
		return fmt.Sprintf("%s/api/4/series/links/%d/%d/%d/%s", viuAPIBase, code, season, episode, tok)
	case "seasons":
		return fmt.Sprintf("%s/api/4/seasons/v2/%d/%s", viuAPIBase, code, tok)
	case "home":
		return fmt.Sprintf("%s/api/4/home/%s", viuAPIBase, tok)
	case "epg":
		return fmt.Sprintf("%s/epgjson.php?token=%s&tag=", viuAPIBase, url.QueryEscape(strings.TrimSpace(token)))
	case "epg_v2":
		return fmt.Sprintf("%s/epgjsonV2.php", viuAPIBase)
	case "epg_tags":
		return fmt.Sprintf("%s/epg_tags.php?token=%s", viuAPIBase, url.QueryEscape(strings.TrimSpace(token)))
	default:
		return ""
	}
}

// PickBestViuVideoLink returns the highest-priority non-empty stream link and its media sourceType.
func PickBestViuVideoLink(hdLink, uhdLink, sdLink string) (streamURL, sourceType string) {
	for _, candidate := range []string{hdLink, uhdLink, sdLink} {
		u := strings.TrimSpace(candidate)
		if u == "" {
			continue
		}
		st := "direct_url"
		if strings.Contains(strings.ToLower(u), ".m3u8") {
			st = "hls"
		}
		return u, st
	}
	return "", ""
}

// parseViuAuthResponse parses api.viu.rs /api/4/authenticate JSON where "error" may be a string or int.
func parseViuAuthResponse(raw []byte) (string, error) {
	var res struct {
		Error   json.RawMessage `json:"error"`
		Message string          `json:"message"`
		Token   string          `json:"token"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return "", fmt.Errorf("unexpected Viu authentication response")
	}
	errCode := parseFlexInt(res.Error)
	tok := strings.TrimSpace(res.Token)
	if errCode != 0 || tok == "" {
		msg := strings.TrimSpace(res.Message)
		if msg == "" {
			msg = "Viu authentication failed"
		}
		return "", fmt.Errorf("%s", msg)
	}
	return tok, nil
}

// AuthenticateViu exchanges Viu credentials via /api/4/authenticate for a session token.
func AuthenticateViu(ctx context.Context, username, password string) (string, error) {
	u := strings.TrimSpace(username)
	p := strings.TrimSpace(password)
	if u == "" || p == "" {
		return "", fmt.Errorf("missing Viu username or password")
	}
	raw, err := doViuRequest(ctx, http.MethodPost, viuAPIBase+"/api/4/authenticate", map[string]string{
		"user":     u,
		"password": p,
	})
	if err != nil {
		return "", err
	}
	return parseViuAuthResponse(raw)
}

// FetchViuCatalog loads all Viu live TV channels (uncapped so Sports/PPV/linear EPG stays complete) and curated VOD/series from api.viu.rs.
func FetchViuCatalog(ctx context.Context, token string) ([]PrivateIPTVItemDTO, []PrivateIPTVItemDTO, error) {
	return fetchViuCatalogWithLimits(ctx, token, 0, 500)
}

// FetchViuFullCatalog loads the entirety of live TV channels and VOD/series from api.viu.rs without truncation.
func FetchViuFullCatalog(ctx context.Context, token string) ([]PrivateIPTVItemDTO, []PrivateIPTVItemDTO, error) {
	return fetchViuCatalogWithLimits(ctx, token, 0, 0)
}

func fetchViuCatalogWithLimits(ctx context.Context, token string, maxLive, maxVod int) ([]PrivateIPTVItemDTO, []PrivateIPTVItemDTO, error) {
	tok := strings.TrimSpace(token)
	if tok == "" {
		return nil, nil, fmt.Errorf("missing Viu session token")
	}

	var homeRows []viuHomeRow
	var epgItems []viuEPGItem
	var extraMovies []viuHomeVideo
	var extraSeries []viuHomeVideo
	var homeErr, epgErr error
	var wg sync.WaitGroup
	wg.Add(4)

	go func() {
		defer wg.Done()
		raw, err := doViuRequest(ctx, http.MethodGet, BuildViuEndpoint("home", 0, 0, 0, tok), nil)
		if err != nil {
			homeErr = err
			return
		}
		homeErr = json.Unmarshal(raw, &homeRows)
	}()

	go func() {
		defer wg.Done()
		raw, err := doViuRequestWithLimits(ctx, http.MethodGet, BuildViuEndpoint("epg", 0, 0, 0, tok), nil, 64*1024*1024, 30*time.Second)
		if err == nil {
			epgItems, epgErr = decodeViuEPGList(raw)
		} else {
			epgErr = err
		}
		hasSchedule := false
		for _, it := range epgItems {
			if len(it.Schedule) > 0 {
				hasSchedule = true
				break
			}
		}
		if epgErr != nil || len(epgItems) == 0 || !hasSchedule {
			form := url.Values{}
			form.Set("token", tok)
			form.Set("tag", "")
			if v2Raw, v2Err := doViuRequestWithLimits(ctx, http.MethodPost, BuildViuEndpoint("epg_v2", 0, 0, 0, tok), form, 64*1024*1024, 30*time.Second); v2Err == nil {
				if v2Items, dErr := decodeViuEPGList(v2Raw); dErr == nil && len(v2Items) > 0 {
					epgItems = v2Items
					epgErr = nil
				}
			}
		}
	}()

	go func() {
		defer wg.Done()
		raw, err := doViuRequestWithLimits(ctx, http.MethodGet, fmt.Sprintf("%s/api/4/list/movies/%s", viuAPIBase, url.PathEscape(tok)), nil, 64*1024*1024, 45*time.Second)
		if err == nil {
			extraMovies = decodeViuVideoList(raw)
		}
	}()

	go func() {
		defer wg.Done()
		raw, err := doViuRequestWithLimits(ctx, http.MethodGet, fmt.Sprintf("%s/api/4/list/series/%s", viuAPIBase, url.PathEscape(tok)), nil, 64*1024*1024, 45*time.Second)
		if err == nil {
			extraSeries = decodeViuVideoList(raw)
		}
	}()
	wg.Wait()

	if homeErr != nil && epgErr != nil && len(extraMovies) == 0 && len(extraSeries) == 0 {
		return nil, nil, fmt.Errorf("viu catalog unavailable: %v", homeErr)
	}

	live := make([]PrivateIPTVItemDTO, 0, len(epgItems))
	vod := make([]PrivateIPTVItemDTO, 0, 256)
	seen := make(map[string]bool)

	nowUTC := time.Now().UTC()
	for _, ch := range epgItems {
		sid := parseFlexInt(ch.StreamID)
		name := strings.TrimSpace(ch.Name)
		if sid <= 0 || name == "" {
			continue
		}
		id := fmt.Sprintf("viu_ch_%d", sid)
		if seen[id] {
			continue
		}
		seen[id] = true
		rawTags := strings.TrimSpace(ch.Tags)
		nowShow := strings.TrimSpace(ch.CurrentShow)
		cat := ClassifyPrivateChannelCategory(name, rawTags)
		isPPV := isViuPPVOrEventChannel(name, rawTags, nowShow)
		sportCat := ""
		if isPPV {
			cat = "Sports"
			sportCat = "PPV / Live Events"
		}
		logoURL := strings.TrimSpace(ch.StreamIcon)
		viuSlots := ConvertViuScheduleToEPGSlots(id, name, cat, logoURL, ch.Schedule, nowUTC)

		nowDesc := ""
		nowEnd := ""
		nowProg := 0
		nextUp := ""
		for sIdx, sl := range viuSlots {
			if sl.IsLiveNow || sIdx == 0 {
				if sl.IsLiveNow || nowShow == "" {
					nowShow = sl.Title
				}
				nowDesc = sl.Description
				nowEnd = sl.EndTime
				nowProg = sl.ProgressPct
				if sIdx+1 < len(viuSlots) {
					nextUp = viuSlots[sIdx+1].Title
				}
				if sl.IsLiveNow {
					break
				}
			}
		}

		popScore := ScorePrivateChannel(name, cat, nowShow) + 25 // Viu channels take top priority when connected
		if len(viuSlots) > 0 || nowShow != "" {
			popScore += 20
		}
		if isPPV {
			popScore += 25
		}
		live = append(live, PrivateIPTVItemDTO{
			ID:              id,
			Name:            name,
			GroupTitle:      cat,
			LogoURL:         logoURL,
			StreamURL:       fmt.Sprintf("/api/v1/user/viu/play?kind=live&code=%d", sid),
			SourceType:      "hls",
			Kind:            "live",
			Provider:        "viu",
			Tags:            rawTags,
			EPGChannelID:    strings.TrimSpace(ch.EPGChannelID),
			EPGSlots:        viuSlots,
			SportCategory:   sportCat,
			Popular:         popScore >= 70,
			PopularityScore: popScore,
			NowPlaying:      nowShow,
			NowDescription:  nowDesc,
			NowEnd:          nowEnd,
			NowProgressPct:  nowProg,
			NextUp:          nextUp,
		})
		if maxLive > 0 && len(live) >= maxLive {
			break
		}
	}

	addViuItem := func(item viuHomeVideo, header string, forceSeries *bool) {
		code := parseFlexInt(item.Code)
		title := item.displayTitle()
		if code <= 0 || title == "" {
			return
		}
		isLive := parseFlexInt(item.IsLive) == 1
		isSeries := parseFlexInt(item.IsSeries) == 1
		if forceSeries != nil {
			isSeries = *forceSeries
			isLive = false
		}
		poster := item.posterURL()
		backdrop := strings.TrimSpace(item.Background)
		if backdrop == "" {
			backdrop = poster
		}

		if isLive {
			id := fmt.Sprintf("viu_ch_%d", code)
			if !seen[id] && (maxLive <= 0 || len(live) < maxLive) {
				seen[id] = true
				cat := ClassifyPrivateChannelCategory(title, header)
				isPPV := isViuPPVOrEventChannel(title, header, "")
				sportCat := ""
				if isPPV {
					cat = "Sports"
					sportCat = "PPV / Live Events"
				}
				popScore := ScorePrivateChannel(title, cat, "") + 25
				if isPPV {
					popScore += 25
				}
				live = append(live, PrivateIPTVItemDTO{
					ID:              id,
					Name:            title,
					GroupTitle:      cat,
					LogoURL:         poster,
					StreamURL:       fmt.Sprintf("/api/v1/user/viu/play?kind=live&code=%d", code),
					SourceType:      "hls",
					Kind:            "live",
					Provider:        "viu",
					Tags:            header,
					SportCategory:   sportCat,
					Popular:         popScore >= 70,
					PopularityScore: popScore,
				})
			}
			return
		}

		if maxVod > 0 && len(vod) >= maxVod {
			return
		}
		if isSeries {
			id := fmt.Sprintf("viu_series_%d", code)
			if seen[id] {
				return
			}
			seen[id] = true
			group := "Series"
			if header != "" {
				group = "Series • " + header
			}
			vod = append(vod, PrivateIPTVItemDTO{
				ID:          id,
				Name:        title,
				GroupTitle:  group,
				LogoURL:     poster,
				Backdrop:    backdrop,
				Description: item.overviewText(),
				StreamURL:   fmt.Sprintf("/api/v1/user/viu/play?kind=series&code=%d&season=1&episode=1", code),
				SourceType:  "direct_url",
				Kind:        "vod",
				Format:      "series",
				Provider:    "viu",
			})
			return
		}

		id := fmt.Sprintf("viu_movie_%d", code)
		if seen[id] {
			return
		}
		seen[id] = true
		group := header
		if group == "" {
			group = "Viu Movies"
		}
		vod = append(vod, PrivateIPTVItemDTO{
			ID:          id,
			Name:        title,
			GroupTitle:  group,
			LogoURL:     poster,
			Backdrop:    backdrop,
			Description: item.overviewText(),
			StreamURL:   fmt.Sprintf("/api/v1/user/viu/play?kind=movie&code=%d", code),
			SourceType:  "direct_url",
			Kind:        "vod",
			Format:      "movie",
			Provider:    "viu",
		})
	}

	for _, row := range homeRows {
		header := strings.TrimSpace(row.Header)
		for _, item := range row.Items {
			addViuItem(item, header, nil)
		}
	}
	fFalse := false
	fTrue := true
	for _, item := range extraMovies {
		addViuItem(item, "Viu Movies", &fFalse)
	}
	for _, item := range extraSeries {
		addViuItem(item, "Viu Series", &fTrue)
	}

	if len(live) == 0 && len(vod) == 0 {
		return nil, nil, fmt.Errorf("viu catalog returned no items (token may be expired)")
	}
	return live, vod, nil
}

// ResolveViuStreamURL resolves a single live channel, movie, or episode stream URL from Viu.
func ResolveViuStreamURL(ctx context.Context, token, kind string, code, season, episode int) (streamURL, sourceType string, err error) {
	u, st, _, err := ResolveViuStreamWithSubtitles(ctx, token, kind, code, season, episode)
	return u, st, err
}

// ResolveViuStreamWithSubtitles resolves a Viu stream URL plus any subtitle tracks included in VOD JSON responses.
func ResolveViuStreamWithSubtitles(ctx context.Context, token, kind string, code, season, episode int) (streamURL, sourceType string, subtitles []SubtitleTrackDTO, err error) {
	if code <= 0 {
		return "", "", nil, fmt.Errorf("invalid viu media code")
	}
	endpoint := BuildViuEndpoint(kind, code, season, episode, token)
	if endpoint == "" {
		return "", "", nil, fmt.Errorf("unsupported viu kind %q", kind)
	}
	raw, err := doViuRequest(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return "", "", nil, err
	}

	if strings.EqualFold(kind, "live") {
		var res struct {
			Error    json.RawMessage `json:"error"`
			Message  string          `json:"message"`
			LiveLink string          `json:"live_link"`
		}
		if json.Unmarshal(raw, &res) != nil {
			return "", "", nil, fmt.Errorf("invalid viu live stream response")
		}
		u := strings.TrimSpace(res.LiveLink)
		if parseFlexInt(res.Error) != 0 || u == "" {
			msg := strings.TrimSpace(res.Message)
			if msg == "" {
				msg = "viu live stream unavailable"
			}
			return "", "", nil, fmt.Errorf("%s", msg)
		}
		st := "hls"
		low := strings.ToLower(u)
		if strings.HasSuffix(low, ".mp4") || strings.HasSuffix(low, ".mkv") {
			st = "direct_url"
		}
		return u, st, nil, nil
	}

	var res struct {
		Error   json.RawMessage `json:"error"`
		Message string          `json:"message"`
		HDLink  string          `json:"hd_link"`
		UHDLink string          `json:"uhd_link"`
		SDLink  string          `json:"sd_link"`
	}
	if json.Unmarshal(raw, &res) != nil {
		return "", "", nil, fmt.Errorf("invalid viu video link response")
	}
	u, st := PickBestViuVideoLink(res.HDLink, res.UHDLink, res.SDLink)
	if parseFlexInt(res.Error) != 0 || u == "" {
		msg := strings.TrimSpace(res.Message)
		if msg == "" {
			msg = "viu video link unavailable"
		}
		return "", "", nil, fmt.Errorf("%s", msg)
	}
	return u, st, ExtractViuSubtitlesFromJSON(raw), nil
}

func (s *Server) loadUserViuAccount(ctx context.Context, userID string) (sourceID, token, username, password string, err error) {
	err = s.Pool.QueryRow(ctx, `
		SELECT
			s.id::text,
			COALESCE(NULLIF(sv.session_token, ''), s.m3u_url),
			s.xtream_username,
			COALESCE(NULLIF(sv.viu_password, ''), s.xtream_password)
		FROM user_iptv_sources s
		LEFT JOIN shared_viu_accounts sv
			ON sv.normalized_username = LOWER(BTRIM(s.xtream_username))
		WHERE s.user_id = $1::uuid AND s.source_kind = 'viu' AND s.is_active = TRUE
		ORDER BY s.created_at DESC
		LIMIT 1
	`, userID).Scan(&sourceID, &token, &username, &password)
	return
}

type sharedViuState struct {
	username string
	password string
	token    string
}

// NormalizeViuUsername normalizes a Viu email/username for shared credential & token lookup.
func NormalizeViuUsername(raw string) string {
	return strings.ToLower(strings.TrimSpace(raw))
}

func (s *Server) viuRefreshLock(normUser string) *sync.Mutex {
	s.viuRefreshMu.Lock()
	defer s.viuRefreshMu.Unlock()
	if s.viuRefreshLocks == nil {
		s.viuRefreshLocks = make(map[string]*sync.Mutex)
	}
	lock, ok := s.viuRefreshLocks[normUser]
	if !ok {
		lock = &sync.Mutex{}
		s.viuRefreshLocks[normUser] = lock
	}
	return lock
}

func (s *Server) getSharedViuAccount(ctx context.Context, normUser string) (viuUser, password, token string, found bool, err error) {
	if normUser == "" {
		return "", "", "", false, nil
	}
	if s.Pool == nil {
		s.viuRefreshMu.Lock()
		st, ok := s.viuMemCache[normUser]
		s.viuRefreshMu.Unlock()
		if !ok {
			return "", "", "", false, nil
		}
		return st.username, st.password, st.token, true, nil
	}
	qErr := s.Pool.QueryRow(ctx, `
		SELECT viu_username, viu_password, session_token
		FROM shared_viu_accounts
		WHERE normalized_username = $1
	`, normUser).Scan(&viuUser, &password, &token)
	if qErr != nil {
		if strings.Contains(strings.ToLower(qErr.Error()), "no rows") {
			return "", "", "", false, nil
		}
		return "", "", "", false, qErr
	}
	return viuUser, password, token, true, nil
}

func (s *Server) invalidateLinkedViuCaches(ctx context.Context, normUser string) int {
	if s.Pool == nil || normUser == "" {
		return 0
	}
	rows, err := s.Pool.Query(ctx, `
		SELECT DISTINCT user_id::text
		FROM user_iptv_sources
		WHERE source_kind = 'viu'
		  AND is_active = TRUE
		  AND LOWER(BTRIM(xtream_username)) = $1
	`, normUser)
	if err != nil {
		return 0
	}
	defer rows.Close()
	var userIDs []string
	for rows.Next() {
		var uid string
		if rows.Scan(&uid) == nil && strings.TrimSpace(uid) != "" {
			userIDs = append(userIDs, uid)
		}
	}
	for _, uid := range userIDs {
		s.invalidateUserIPTVCache(ctx, uid)
	}
	return len(userIDs)
}

func (s *Server) upsertSharedViuCredentials(ctx context.Context, rawUsername, password, token, updatedByUserID string) (int, error) {
	trimmedUser := strings.TrimSpace(rawUsername)
	normUser := NormalizeViuUsername(trimmedUser)
	if normUser == "" {
		return 0, fmt.Errorf("missing Viu username")
	}

	s.viuRefreshMu.Lock()
	if s.viuMemCache == nil {
		s.viuMemCache = make(map[string]sharedViuState)
	}
	s.viuMemCache[normUser] = sharedViuState{
		username: trimmedUser,
		password: password,
		token:    token,
	}
	s.viuRefreshMu.Unlock()

	if s.Pool == nil {
		return 1, nil
	}

	var updatedBy any = nil
	if uid := strings.TrimSpace(updatedByUserID); uid != "" {
		updatedBy = uid
	}

	_, err := s.Pool.Exec(ctx, `
		INSERT INTO shared_viu_accounts (normalized_username, viu_username, viu_password, session_token, updated_by_user_id, updated_at)
		VALUES ($1, $2, $3, $4, $5::uuid, NOW())
		ON CONFLICT (normalized_username) DO UPDATE SET
			viu_username = EXCLUDED.viu_username,
			viu_password = EXCLUDED.viu_password,
			session_token = EXCLUDED.session_token,
			updated_by_user_id = COALESCE(EXCLUDED.updated_by_user_id, shared_viu_accounts.updated_by_user_id),
			updated_at = NOW()
	`, normUser, trimmedUser, password, token, updatedBy)
	if err != nil {
		return 0, err
	}

	_, err = s.Pool.Exec(ctx, `
		UPDATE user_iptv_sources
		SET m3u_url = $1, xtream_password = $2, updated_at = NOW()
		WHERE source_kind = 'viu'
		  AND is_active = TRUE
		  AND LOWER(BTRIM(xtream_username)) = $3
	`, token, password, normUser)
	if err != nil {
		return 0, err
	}

	return s.invalidateLinkedViuCaches(ctx, normUser), nil
}

func (s *Server) refreshSharedViuToken(ctx context.Context, rawUsername, failedToken, fallbackPass string) (string, error) {
	normUser := NormalizeViuUsername(rawUsername)
	if normUser == "" {
		return "", fmt.Errorf("missing Viu username")
	}

	lock := s.viuRefreshLock(normUser)
	lock.Lock()
	defer lock.Unlock()

	curUser, curPass, curToken, found, _ := s.getSharedViuAccount(ctx, normUser)
	if found && strings.TrimSpace(curToken) != "" && strings.TrimSpace(curToken) != strings.TrimSpace(failedToken) {
		return strings.TrimSpace(curToken), nil
	}

	effectiveUser := strings.TrimSpace(curUser)
	if effectiveUser == "" {
		effectiveUser = strings.TrimSpace(rawUsername)
	}
	effectivePass := strings.TrimSpace(curPass)
	if effectivePass == "" {
		effectivePass = strings.TrimSpace(fallbackPass)
	}

	freshToken, err := AuthenticateViu(ctx, effectiveUser, effectivePass)
	if err != nil {
		return "", err
	}

	s.viuRefreshMu.Lock()
	if s.viuMemCache == nil {
		s.viuMemCache = make(map[string]sharedViuState)
	}
	s.viuMemCache[normUser] = sharedViuState{
		username: effectiveUser,
		password: effectivePass,
		token:    freshToken,
	}
	s.viuRefreshMu.Unlock()

	if s.Pool != nil {
		_, _ = s.Pool.Exec(ctx, `
			INSERT INTO shared_viu_accounts (normalized_username, viu_username, viu_password, session_token, updated_at)
			VALUES ($1, $2, $3, $4, NOW())
			ON CONFLICT (normalized_username) DO UPDATE SET
				session_token = EXCLUDED.session_token,
				updated_at = NOW()
		`, normUser, effectiveUser, effectivePass, freshToken)
		_, _ = s.Pool.Exec(ctx, `
			UPDATE user_iptv_sources
			SET m3u_url = $1, updated_at = NOW()
			WHERE source_kind = 'viu'
			  AND is_active = TRUE
			  AND LOWER(BTRIM(xtream_username)) = $2
		`, freshToken, normUser)
	}

	return freshToken, nil
}

func (s *Server) HandleViuPlayResolve(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}

	kind := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("kind")))
	if kind != "live" && kind != "movie" && kind != "series" {
		kind = "movie"
	}
	code, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("code")))
	season, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("season")))
	episode, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("episode")))
	if code <= 0 {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_viu_code"})
		return
	}

	_, token, xUser, xPass, err := s.loadUserViuAccount(r.Context(), claims.UserID)
	if err != nil {
		auth.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "viu_account_not_connected"})
		return
	}

	streamURL, sourceType, subtitles, err := ResolveViuStreamWithSubtitles(r.Context(), token, kind, code, season, episode)
	if err != nil && xUser != "" && (xPass != "" || token != "") {
		if freshToken, aErr := s.refreshSharedViuToken(r.Context(), xUser, token, xPass); aErr == nil && freshToken != "" {
			streamURL, sourceType, subtitles, err = ResolveViuStreamWithSubtitles(r.Context(), freshToken, kind, code, season, episode)
		}
	}
	if err != nil || !IsSafePublicIPTVURL(streamURL) {
		errMsg := "viu_stream_unavailable"
		if err != nil {
			errMsg = err.Error()
		}
		auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": errMsg})
		return
	}

	// Direct HTTPS links (both VOD MP4 and CORS-enabled Viu CDN HLS like rougecdn.com) stream
	// straight from the CDN at full speed; keep the signed VPS proxy URL as automatic backup.
	outURL := streamURL
	fallbackURL := ""
	if strings.HasPrefix(strings.ToLower(streamURL), "https://") {
		if signedProxy := signUserIPTVProxyURL(s.sportsProxySecret(), streamURL); signedProxy != "" && signedProxy != streamURL {
			fallbackURL = signedProxy
		}
	} else {
		outURL = signUserIPTVProxyURL(s.sportsProxySecret(), streamURL)
	}
	if strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("format")), "json") {
		payload := map[string]any{
			"ok":         true,
			"streamUrl":  outURL,
			"sourceType": sourceType,
		}
		if fallbackURL != "" {
			payload["fallbackUrl"] = fallbackURL
		}
		if len(subtitles) > 0 {
			payload["subtitles"] = subtitles
		}
		auth.WriteJSON(w, http.StatusOK, payload)
		return
	}
	http.Redirect(w, r, outURL, http.StatusFound)
}

func (s *Server) HandleViuSeriesSeasons(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}
	code, _ := strconv.Atoi(strings.TrimSpace(r.PathValue("code")))
	if code <= 0 {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_viu_series_code"})
		return
	}

	_, token, xUser, xPass, err := s.loadUserViuAccount(r.Context(), claims.UserID)
	if err != nil {
		auth.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "viu_account_not_connected"})
		return
	}

	raw, err := doViuRequest(r.Context(), http.MethodGet, BuildViuEndpoint("seasons", code, 0, 0, token), nil)
	if err != nil && xUser != "" && (xPass != "" || token != "") {
		if freshToken, aErr := s.refreshSharedViuToken(r.Context(), xUser, token, xPass); aErr == nil && freshToken != "" {
			raw, err = doViuRequest(r.Context(), http.MethodGet, BuildViuEndpoint("seasons", code, 0, 0, freshToken), nil)
		}
	}
	if err != nil {
		auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": err.Error()})
		return
	}

	var parsed any
	if json.Unmarshal(raw, &parsed) != nil {
		auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": "invalid_viu_seasons_response"})
		return
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"seasons": parsed,
	})
}

// FetchViuSeriesDetail fetches seasons & episodes for a Viu series from /api/4/seasons/v2 and /api/4/episodes.
func FetchViuSeriesDetail(ctx context.Context, token string, code int, mediaID string) ([]SeasonGroupDTO, []MediaSourceDTO) {
	if code <= 0 || strings.TrimSpace(token) == "" {
		return nil, nil
	}
	raw, err := doViuRequest(ctx, http.MethodGet, BuildViuEndpoint("seasons", code, 0, 0, token), nil)
	if err != nil {
		return nil, nil
	}

	type rawViuEpisode struct {
		ID          json.RawMessage `json:"id"`
		Number      json.RawMessage `json:"episode"`
		EpNum       json.RawMessage `json:"episode_num"`
		Title       string          `json:"title"`
		Name        string          `json:"name"`
		Synopsis    string          `json:"synopsis"`
		Description string          `json:"description"`
		Overview    string          `json:"overview"`
		Plot        string          `json:"plot"`
	}
	type rawViuSeason struct {
		ID           json.RawMessage `json:"id"`
		Season       json.RawMessage `json:"season"`
		SeasonNumber json.RawMessage `json:"season_number"`
		Num          json.RawMessage `json:"num"`
		Title        string          `json:"title"`
		Name         string          `json:"name"`
		EpisodesCnt  json.RawMessage `json:"episodes_count"`
		Episodes     []rawViuEpisode `json:"episodes"`
	}

	var seasonRows []rawViuSeason
	if err := json.Unmarshal(raw, &seasonRows); err != nil {
		var wrapped struct {
			Seasons []rawViuSeason `json:"seasons"`
			Items   []rawViuSeason `json:"items"`
		}
		if json.Unmarshal(raw, &wrapped) == nil {
			if len(wrapped.Seasons) > 0 {
				seasonRows = wrapped.Seasons
			} else {
				seasonRows = wrapped.Items
			}
		}
	}
	if len(seasonRows) == 0 {
		return nil, nil
	}

	var groups []SeasonGroupDTO
	var allSources []MediaSourceDTO
	tokEsc := url.PathEscape(strings.TrimSpace(token))

	for idx, sr := range seasonRows {
		sNum := parseFlexInt(sr.SeasonNumber)
		if sNum <= 0 {
			sNum = parseFlexInt(sr.Season)
		}
		if sNum <= 0 {
			sNum = parseFlexInt(sr.Num)
		}
		if sNum <= 0 {
			sNum = idx + 1
		}
		sid := parseFlexInt(sr.ID)
		eps := sr.Episodes
		if len(eps) == 0 && sid > 0 {
			epURL := fmt.Sprintf("%s/api/4/episodes/%d/%s", viuAPIBase, sid, tokEsc)
			if epRaw, eErr := doViuRequest(ctx, http.MethodGet, epURL, nil); eErr == nil {
				var parsedEps []rawViuEpisode
				if json.Unmarshal(epRaw, &parsedEps) != nil {
					var wrapEp struct {
						Episodes []rawViuEpisode `json:"episodes"`
						Items    []rawViuEpisode `json:"items"`
					}
					if json.Unmarshal(epRaw, &wrapEp) == nil {
						if len(wrapEp.Episodes) > 0 {
							parsedEps = wrapEp.Episodes
						} else {
							parsedEps = wrapEp.Items
						}
					}
				}
				eps = parsedEps
			}
		}

		epCnt := len(eps)
		if epCnt == 0 {
			epCnt = parseFlexInt(sr.EpisodesCnt)
		}
		if epCnt <= 0 {
			epCnt = 1
		}

		var seasonSources []MediaSourceDTO
		if len(eps) > 0 {
			for eIdx, ep := range eps {
				eNum := parseFlexInt(ep.Number)
				if eNum <= 0 {
					eNum = parseFlexInt(ep.EpNum)
				}
				if eNum <= 0 {
					eNum = eIdx + 1
				}
				epTitle := strings.TrimSpace(ep.Title)
				if epTitle == "" {
					epTitle = strings.TrimSpace(ep.Name)
				}
				if epTitle == "" {
					epTitle = fmt.Sprintf("Episode %d", eNum)
				}
				epDesc := firstNonEmptyString(ep.Overview, ep.Synopsis, ep.Description, ep.Plot)
				src := MediaSourceDTO{
					ID:           fmt.Sprintf("%s_s%d_e%d", mediaID, sNum, eNum),
					MediaItemID:  mediaID,
					Season:       sNum,
					Episode:      eNum,
					EpisodeTitle: epTitle,
					Description:  epDesc,
					SourceType:   "direct_url",
					URL:          fmt.Sprintf("/api/v1/user/viu/play?kind=series&code=%d&season=%d&episode=%d", code, sNum, eNum),
					Label:        "Viu",
					Quality:      "HD",
				}
				seasonSources = append(seasonSources, src)
				allSources = append(allSources, src)
			}
		} else {
			maxSynth := epCnt
			if maxSynth > 24 {
				maxSynth = 24
			}
			for eNum := 1; eNum <= maxSynth; eNum++ {
				src := MediaSourceDTO{
					ID:           fmt.Sprintf("%s_s%d_e%d", mediaID, sNum, eNum),
					MediaItemID:  mediaID,
					Season:       sNum,
					Episode:      eNum,
					EpisodeTitle: fmt.Sprintf("Episode %d", eNum),
					SourceType:   "direct_url",
					URL:          fmt.Sprintf("/api/v1/user/viu/play?kind=series&code=%d&season=%d&episode=%d", code, sNum, eNum),
					Label:        "Viu",
					Quality:      "HD",
				}
				seasonSources = append(seasonSources, src)
				allSources = append(allSources, src)
			}
		}

		lbl := strings.TrimSpace(sr.Title)
		if lbl == "" {
			lbl = strings.TrimSpace(sr.Name)
		}
		if lbl == "" {
			lbl = fmt.Sprintf("Season %d", sNum)
		}
		groups = append(groups, SeasonGroupDTO{
			SeasonKey:     fmt.Sprintf("s%d", sNum),
			SeasonNumber:  sNum,
			Label:         lbl,
			MediaItemID:   mediaID,
			Provider:      "viu",
			EpisodesCount: len(seasonSources),
			MinEp:         1,
			MaxEp:         len(seasonSources),
			IsCurrent:     sNum == 1 || idx == 0,
			Sources:       seasonSources,
		})
	}
	return groups, allSources
}

// SearchViuCatalog queries /api/4/search on Viu across GET path, JSON POST, query-param GET, and form POST
// until a non-empty list is returned (avoiding early bailout when an endpoint returns HTTP 200 with [] or an error body).
func SearchViuCatalog(ctx context.Context, token, query string) []PrivateIPTVItemDTO {
	q := strings.TrimSpace(query)
	tok := strings.TrimSpace(token)
	if q == "" || tok == "" {
		return nil
	}
	searchCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	tokEsc := url.PathEscape(tok)
	qEsc := url.PathEscape(q)
	formVals := url.Values{}
	formVals.Set("keyword", q)
	formVals.Set("search", q)
	formVals.Set("query", q)

	attempts := []struct {
		method string
		url    string
		body   any
	}{
		{http.MethodGet, fmt.Sprintf("%s/api/4/search/%s/%s", viuAPIBase, qEsc, tokEsc), nil},
		{http.MethodPost, fmt.Sprintf("%s/api/4/search/%s", viuAPIBase, tokEsc), map[string]string{"keyword": q, "search": q, "query": q, "term": q}},
		{http.MethodGet, fmt.Sprintf("%s/api/4/search/%s?keyword=%s&search=%s", viuAPIBase, tokEsc, url.QueryEscape(q), url.QueryEscape(q)), nil},
		{http.MethodPost, fmt.Sprintf("%s/api/4/search/%s", viuAPIBase, tokEsc), formVals},
	}

	var items []viuHomeVideo
	for _, a := range attempts {
		raw, err := doViuRequestWithLimits(searchCtx, a.method, a.url, a.body, 16*1024*1024, 6*time.Second)
		if err != nil {
			continue
		}
		if decoded := decodeViuVideoList(raw); len(decoded) > 0 {
			items = decoded
			break
		}
	}

	var out []PrivateIPTVItemDTO
	seenCodes := make(map[int]bool, len(items))
	for _, it := range items {
		code := parseFlexInt(it.Code)
		title := it.displayTitle()
		if code <= 0 || title == "" || seenCodes[code] {
			continue
		}
		seenCodes[code] = true
		isLive := parseFlexInt(it.IsLive) == 1
		isSeries := parseFlexInt(it.IsSeries) == 1
		poster := it.posterURL()
		backdrop := strings.TrimSpace(it.Background)
		if backdrop == "" {
			backdrop = poster
		}
		if isLive {
			cat := ClassifyPrivateChannelCategory(title, "Viu Live")
			popScore := ScorePrivateChannel(title, cat, "")
			out = append(out, PrivateIPTVItemDTO{
				ID:              fmt.Sprintf("viu_ch_%d", code),
				Name:            title,
				GroupTitle:      cat,
				LogoURL:         poster,
				Backdrop:        backdrop,
				StreamURL:       fmt.Sprintf("/api/v1/user/viu/play?kind=live&code=%d", code),
				SourceType:      "hls",
				Kind:            "live",
				Provider:        "viu",
				Popular:         popScore >= 70,
				PopularityScore: popScore,
			})
		} else if isSeries {
			out = append(out, PrivateIPTVItemDTO{
				ID:          fmt.Sprintf("viu_series_%d", code),
				Name:        title,
				GroupTitle:  "Viu Series",
				LogoURL:     poster,
				Backdrop:    backdrop,
				Description: it.overviewText(),
				StreamURL:   fmt.Sprintf("/api/v1/user/viu/play?kind=series&code=%d&season=1&episode=1", code),
				SourceType:  "direct_url",
				Kind:        "vod",
				Format:      "series",
				Provider:    "viu",
			})
		} else {
			out = append(out, PrivateIPTVItemDTO{
				ID:          fmt.Sprintf("viu_movie_%d", code),
				Name:        title,
				GroupTitle:  "Viu Movies",
				LogoURL:     poster,
				Backdrop:    backdrop,
				Description: it.overviewText(),
				StreamURL:   fmt.Sprintf("/api/v1/user/viu/play?kind=movie&code=%d", code),
				SourceType:  "direct_url",
				Kind:        "vod",
				Format:      "movie",
				Provider:    "viu",
			})
		}
	}
	return out
}
