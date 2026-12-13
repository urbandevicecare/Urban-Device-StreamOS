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
)

const (
	viuAPIBase   = "https://api.viu.rs"
	viuUserAgent = "viutvapp/1.12 LH"
)

type viuHomeVideo struct {
	Code       json.RawMessage `json:"code"`
	Title      string          `json:"title"`
	Cover      string          `json:"cover"`
	Background string          `json:"background"`
	IsLive     json.RawMessage `json:"is_live"`
	IsSeries   json.RawMessage `json:"is_series"`
	Year       string          `json:"year"`
}

type viuHomeRow struct {
	Header string         `json:"header"`
	Items  []viuHomeVideo `json:"items"`
}

type viuEPGItem struct {
	StreamID    json.RawMessage `json:"stream_id"`
	Name        string          `json:"name"`
	StreamIcon  string          `json:"stream_icon"`
	Tags        string          `json:"tags"`
	CurrentShow string          `json:"current_show"`
}

func doViuRequest(ctx context.Context, method, targetURL string, bodyPayload any) ([]byte, error) {
	reqCtx, cancel := context.WithTimeout(ctx, 18*time.Second)
	defer cancel()

	var bodyReader io.Reader
	if bodyPayload != nil {
		rawBody, err := json.Marshal(bodyPayload)
		if err != nil {
			return nil, err
		}
		bodyReader = bytes.NewReader(rawBody)
	}

	req, err := http.NewRequestWithContext(reqCtx, method, targetURL, bodyReader)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", viuUserAgent)
	req.Header.Set("Accept", "application/json, text/plain, */*")
	if bodyPayload != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	resp, err := userIPTVClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("viu upstream returned HTTP %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, 8*1024*1024))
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

// FetchViuCatalog loads curated live TV channels and VOD/series from api.viu.rs for the home/browse playlist.
func FetchViuCatalog(ctx context.Context, token string) ([]PrivateIPTVItemDTO, []PrivateIPTVItemDTO, error) {
	return fetchViuCatalogWithLimits(ctx, token, 350, 500)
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
		raw, err := doViuRequest(ctx, http.MethodGet, BuildViuEndpoint("epg", 0, 0, 0, tok), nil)
		if err != nil {
			epgErr = err
			return
		}
		epgErr = json.Unmarshal(raw, &epgItems)
	}()

	go func() {
		defer wg.Done()
		raw, err := doViuRequest(ctx, http.MethodGet, fmt.Sprintf("%s/api/4/list/movies/%s", viuAPIBase, url.PathEscape(tok)), nil)
		if err == nil {
			_ = json.Unmarshal(raw, &extraMovies)
		}
	}()

	go func() {
		defer wg.Done()
		raw, err := doViuRequest(ctx, http.MethodGet, fmt.Sprintf("%s/api/4/list/series/%s", viuAPIBase, url.PathEscape(tok)), nil)
		if err == nil {
			_ = json.Unmarshal(raw, &extraSeries)
		}
	}()
	wg.Wait()

	if homeErr != nil && epgErr != nil && len(extraMovies) == 0 && len(extraSeries) == 0 {
		return nil, nil, fmt.Errorf("viu catalog unavailable: %v", homeErr)
	}

	live := make([]PrivateIPTVItemDTO, 0, len(epgItems))
	vod := make([]PrivateIPTVItemDTO, 0, 256)
	seen := make(map[string]bool)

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
		popScore := ScorePrivateChannel(name, cat, nowShow)
		live = append(live, PrivateIPTVItemDTO{
			ID:              id,
			Name:            name,
			GroupTitle:      cat,
			LogoURL:         strings.TrimSpace(ch.StreamIcon),
			StreamURL:       fmt.Sprintf("/api/v1/user/viu/play?kind=live&code=%d", sid),
			SourceType:      "hls",
			Kind:            "live",
			Provider:        "viu",
			Popular:         popScore >= 70,
			PopularityScore: popScore,
			NowPlaying:      nowShow,
		})
		if maxLive > 0 && len(live) >= maxLive {
			break
		}
	}

	addViuItem := func(item viuHomeVideo, header string, forceSeries *bool) {
		code := parseFlexInt(item.Code)
		title := strings.TrimSpace(item.Title)
		if code <= 0 || title == "" {
			return
		}
		isLive := parseFlexInt(item.IsLive) == 1
		isSeries := parseFlexInt(item.IsSeries) == 1
		if forceSeries != nil {
			isSeries = *forceSeries
			isLive = false
		}
		poster := strings.TrimSpace(item.Cover)
		if poster == "" {
			poster = strings.TrimSpace(item.Background)
		}
		backdrop := strings.TrimSpace(item.Background)
		if backdrop == "" {
			backdrop = poster
		}

		if isLive {
			id := fmt.Sprintf("viu_ch_%d", code)
			if !seen[id] && (maxLive <= 0 || len(live) < maxLive) {
				seen[id] = true
				cat := ClassifyPrivateChannelCategory(title, header)
				popScore := ScorePrivateChannel(title, cat, "")
				live = append(live, PrivateIPTVItemDTO{
					ID:              id,
					Name:            title,
					GroupTitle:      cat,
					LogoURL:         poster,
					StreamURL:       fmt.Sprintf("/api/v1/user/viu/play?kind=live&code=%d", code),
					SourceType:      "hls",
					Kind:            "live",
					Provider:        "viu",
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
				ID:         id,
				Name:       title,
				GroupTitle: group,
				LogoURL:    poster,
				Backdrop:   backdrop,
				StreamURL:  fmt.Sprintf("/api/v1/user/viu/play?kind=series&code=%d&season=1&episode=1", code),
				SourceType: "direct_url",
				Kind:       "vod",
				Format:     "series",
				Provider:   "viu",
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
			ID:         id,
			Name:       title,
			GroupTitle: group,
			LogoURL:    poster,
			Backdrop:   backdrop,
			StreamURL:  fmt.Sprintf("/api/v1/user/viu/play?kind=movie&code=%d", code),
			SourceType: "direct_url",
			Kind:       "vod",
			Format:     "movie",
			Provider:   "viu",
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
	if code <= 0 {
		return "", "", fmt.Errorf("invalid viu media code")
	}
	endpoint := BuildViuEndpoint(kind, code, season, episode, token)
	if endpoint == "" {
		return "", "", fmt.Errorf("unsupported viu kind %q", kind)
	}
	raw, err := doViuRequest(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return "", "", err
	}

	if strings.EqualFold(kind, "live") {
		var res struct {
			Error    json.RawMessage `json:"error"`
			Message  string          `json:"message"`
			LiveLink string          `json:"live_link"`
		}
		if json.Unmarshal(raw, &res) != nil {
			return "", "", fmt.Errorf("invalid viu live stream response")
		}
		u := strings.TrimSpace(res.LiveLink)
		if parseFlexInt(res.Error) != 0 || u == "" {
			msg := strings.TrimSpace(res.Message)
			if msg == "" {
				msg = "viu live stream unavailable"
			}
			return "", "", fmt.Errorf("%s", msg)
		}
		st := "hls"
		low := strings.ToLower(u)
		if strings.HasSuffix(low, ".mp4") || strings.HasSuffix(low, ".mkv") {
			st = "direct_url"
		}
		return u, st, nil
	}

	var res struct {
		Error   json.RawMessage `json:"error"`
		Message string          `json:"message"`
		HDLink  string          `json:"hd_link"`
		UHDLink string          `json:"uhd_link"`
		SDLink  string          `json:"sd_link"`
	}
	if json.Unmarshal(raw, &res) != nil {
		return "", "", fmt.Errorf("invalid viu video link response")
	}
	u, st := PickBestViuVideoLink(res.HDLink, res.UHDLink, res.SDLink)
	if parseFlexInt(res.Error) != 0 || u == "" {
		msg := strings.TrimSpace(res.Message)
		if msg == "" {
			msg = "viu video link unavailable"
		}
		return "", "", fmt.Errorf("%s", msg)
	}
	return u, st, nil
}

func (s *Server) loadUserViuAccount(ctx context.Context, userID string) (sourceID, token, username, password string, err error) {
	err = s.Pool.QueryRow(ctx, `
		SELECT id::text, m3u_url, xtream_username, xtream_password
		FROM user_iptv_sources
		WHERE user_id = $1::uuid AND source_kind = 'viu' AND is_active = TRUE
		ORDER BY created_at DESC
		LIMIT 1
	`, userID).Scan(&sourceID, &token, &username, &password)
	return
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

	sourceID, token, xUser, xPass, err := s.loadUserViuAccount(r.Context(), claims.UserID)
	if err != nil {
		auth.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "viu_account_not_connected"})
		return
	}

	streamURL, sourceType, err := ResolveViuStreamURL(r.Context(), token, kind, code, season, episode)
	if err != nil && xUser != "" && xPass != "" {
		if freshToken, aErr := AuthenticateViu(r.Context(), xUser, xPass); aErr == nil && freshToken != "" {
			_, _ = s.Pool.Exec(r.Context(), `UPDATE user_iptv_sources SET m3u_url = $1, updated_at = NOW() WHERE id = $2::uuid`, freshToken, sourceID)
			streamURL, sourceType, err = ResolveViuStreamURL(r.Context(), freshToken, kind, code, season, episode)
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

	// Direct HTTPS VOD links play natively in <video> without CORS or VPS bandwidth.
	outURL := streamURL
	if !(sourceType == "direct_url" && strings.HasPrefix(strings.ToLower(streamURL), "https://")) {
		outURL = signUserIPTVProxyURL(s.sportsProxySecret(), streamURL)
	}
	if strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("format")), "json") {
		auth.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":         true,
			"streamUrl":  outURL,
			"sourceType": sourceType,
		})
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

	sourceID, token, xUser, xPass, err := s.loadUserViuAccount(r.Context(), claims.UserID)
	if err != nil {
		auth.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "viu_account_not_connected"})
		return
	}

	raw, err := doViuRequest(r.Context(), http.MethodGet, BuildViuEndpoint("seasons", code, 0, 0, token), nil)
	if err != nil && xUser != "" && xPass != "" {
		if freshToken, aErr := AuthenticateViu(r.Context(), xUser, xPass); aErr == nil && freshToken != "" {
			_, _ = s.Pool.Exec(r.Context(), `UPDATE user_iptv_sources SET m3u_url = $1, updated_at = NOW() WHERE id = $2::uuid`, freshToken, sourceID)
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
				epDesc := strings.TrimSpace(ep.Synopsis)
				if epDesc == "" {
					epDesc = strings.TrimSpace(ep.Description)
				}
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

// SearchViuCatalog queries /api/4/search on Viu for additional movies/series matching the search string.
func SearchViuCatalog(ctx context.Context, token, query string) []PrivateIPTVItemDTO {
	q := strings.TrimSpace(query)
	tok := strings.TrimSpace(token)
	if q == "" || tok == "" {
		return nil
	}
	searchCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	raw, err := doViuRequest(searchCtx, http.MethodPost, fmt.Sprintf("%s/api/4/search/%s", viuAPIBase, url.PathEscape(tok)), map[string]string{
		"keyword": q,
		"search":  q,
	})
	if err != nil {
		raw, err = doViuRequest(searchCtx, http.MethodGet, fmt.Sprintf("%s/api/4/search/%s/%s", viuAPIBase, url.PathEscape(q), url.PathEscape(tok)), nil)
		if err != nil {
			return nil
		}
	}
	var items []viuHomeVideo
	if json.Unmarshal(raw, &items) != nil {
		var wrapped struct {
			Items   []viuHomeVideo `json:"items"`
			Results []viuHomeVideo `json:"results"`
			Movies  []viuHomeVideo `json:"movies"`
			Series  []viuHomeVideo `json:"series"`
		}
		if json.Unmarshal(raw, &wrapped) == nil {
			items = append(items, wrapped.Items...)
			items = append(items, wrapped.Results...)
			items = append(items, wrapped.Movies...)
			items = append(items, wrapped.Series...)
		}
	}
	var out []PrivateIPTVItemDTO
	for _, it := range items {
		code := parseFlexInt(it.Code)
		title := strings.TrimSpace(it.Title)
		if code <= 0 || title == "" {
			continue
		}
		isLive := parseFlexInt(it.IsLive) == 1
		isSeries := parseFlexInt(it.IsSeries) == 1
		poster := strings.TrimSpace(it.Cover)
		if poster == "" {
			poster = strings.TrimSpace(it.Background)
		}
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
				ID:         fmt.Sprintf("viu_series_%d", code),
				Name:       title,
				GroupTitle: "Viu Series",
				LogoURL:    poster,
				Backdrop:   backdrop,
				StreamURL:  fmt.Sprintf("/api/v1/user/viu/play?kind=series&code=%d&season=1&episode=1", code),
				SourceType: "direct_url",
				Kind:       "vod",
				Format:     "series",
				Provider:   "viu",
			})
		} else {
			out = append(out, PrivateIPTVItemDTO{
				ID:         fmt.Sprintf("viu_movie_%d", code),
				Name:       title,
				GroupTitle: "Viu Movies",
				LogoURL:    poster,
				Backdrop:   backdrop,
				StreamURL:  fmt.Sprintf("/api/v1/user/viu/play?kind=movie&code=%d", code),
				SourceType: "direct_url",
				Kind:       "vod",
				Format:     "movie",
				Provider:   "viu",
			})
		}
	}
	return out
}
