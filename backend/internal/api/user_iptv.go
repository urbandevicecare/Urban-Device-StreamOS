package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"streamflix-api/internal/auth"
	"streamflix-api/internal/iptv"
	"streamflix-api/internal/sportsengine"
)

type UserIPTVSourceDTO struct {
	ID             string `json:"id"`
	Label          string `json:"label"`
	SourceKind     string `json:"sourceKind"`
	M3UURL         string `json:"m3uUrl,omitempty"`
	XtreamHost     string `json:"xtreamHost,omitempty"`
	XtreamUsername string `json:"xtreamUsername,omitempty"`
	IsActive       bool   `json:"isActive"`
	CreatedAt      string `json:"createdAt,omitempty"`
}

type PrivateIPTVItemDTO struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	GroupTitle string `json:"groupTitle"`
	LogoURL    string `json:"logoUrl"`
	StreamURL  string `json:"streamUrl"`
	SourceType string `json:"sourceType"`
	Kind       string `json:"kind"` // "live" | "vod"
}

var userIPTVClient = &http.Client{
	Timeout: 20 * time.Second,
}

func normalizeXtreamBaseHost(host string) string {
	h := strings.TrimSpace(host)
	if h == "" {
		return ""
	}
	if !strings.HasPrefix(strings.ToLower(h), "http://") && !strings.HasPrefix(strings.ToLower(h), "https://") {
		h = "http://" + h
	}
	h = strings.TrimRight(h, "/")
	for _, suffix := range []string{"/get.php", "/player_api.php"} {
		if idx := strings.Index(strings.ToLower(h), suffix); idx >= 0 {
			h = h[:idx]
		}
	}
	return strings.TrimRight(h, "/")
}

// ParseXtreamCredentialsFromM3UURL extracts Xtream host, username, and password from pasted get.php M3U URLs.
func ParseXtreamCredentialsFromM3UURL(rawURL string) (host, username, password string, ok bool) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" || !IsSafePublicIPTVURL(trimmed) {
		return "", "", "", false
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Host == "" {
		return "", "", "", false
	}
	if !strings.Contains(strings.ToLower(parsed.Path), "/get.php") {
		return "", "", "", false
	}
	q := parsed.Query()
	u := strings.TrimSpace(q.Get("username"))
	p := strings.TrimSpace(q.Get("password"))
	if u == "" || p == "" {
		return "", "", "", false
	}
	return parsed.Scheme + "://" + parsed.Host, u, p, true
}

// BuildXtreamM3UURL constructs a standard get.php?type=m3u_plus&output=ts playlist URL from Xtream credentials.
func BuildXtreamM3UURL(host, username, password string) string {
	h := normalizeXtreamBaseHost(host)
	u := strings.TrimSpace(username)
	p := strings.TrimSpace(password)
	if h == "" || u == "" || p == "" {
		return ""
	}
	q := url.Values{}
	q.Set("username", u)
	q.Set("password", p)
	q.Set("type", "m3u_plus")
	q.Set("output", "ts")
	return h + "/get.php?" + q.Encode()
}

// BuildXtreamPlayerAPIURL constructs a standard Xtream Codes player_api.php URL.
func BuildXtreamPlayerAPIURL(host, username, password, action, categoryID string) string {
	h := normalizeXtreamBaseHost(host)
	u := strings.TrimSpace(username)
	p := strings.TrimSpace(password)
	if h == "" || u == "" || p == "" {
		return ""
	}
	q := url.Values{}
	q.Set("username", u)
	q.Set("password", p)
	if act := strings.TrimSpace(action); act != "" {
		q.Set("action", act)
	}
	if cid := strings.TrimSpace(categoryID); cid != "" {
		q.Set("category_id", cid)
	}
	return h + "/player_api.php?" + q.Encode()
}

type xtreamCategory struct {
	CategoryID   string `json:"category_id"`
	CategoryName string `json:"category_name"`
}

func parseFlexInt(raw json.RawMessage) int {
	s := strings.TrimSpace(string(raw))
	s = strings.Trim(s, `"`)
	if s == "" || s == "null" {
		return 0
	}
	if v, err := strconv.Atoi(s); err == nil {
		return v
	}
	return 0
}

func isAdultOrJunkCategory(name string) bool {
	low := strings.ToLower(strings.TrimSpace(name))
	if low == "" {
		return true
	}
	for _, kw := range []string{"adult", "porn", "xxx", "18+", "erotic", "nsfw"} {
		if strings.Contains(low, kw) {
			return true
		}
	}
	return false
}

// SelectCuratedXtreamCategories filters adult/junk categories and prioritizes English/Sports/4K groups.
func SelectCuratedXtreamCategories(cats []xtreamCategory, isVOD bool, limit int) []xtreamCategory {
	if limit <= 0 {
		return nil
	}
	keywords := []string{"uk", "us|", "usa", "sport", "epl", "premier", "4k", "en|", "en ", "english"}
	if isVOD {
		keywords = []string{"top movies", "4k", "netflix", "english", "en ", "disney", "2026", "2025"}
	}
	var prioritized []xtreamCategory
	var nonAdult []xtreamCategory
	for _, c := range cats {
		if strings.TrimSpace(c.CategoryID) == "" || isAdultOrJunkCategory(c.CategoryName) {
			continue
		}
		nonAdult = append(nonAdult, c)
		low := strings.ToLower(c.CategoryName)
		matched := false
		for _, kw := range keywords {
			if strings.Contains(low, kw) {
				matched = true
				break
			}
		}
		if matched {
			prioritized = append(prioritized, c)
			if len(prioritized) >= limit {
				break
			}
		}
	}
	if len(prioritized) > 0 {
		return prioritized
	}
	if len(nonAdult) > limit {
		return nonAdult[:limit]
	}
	return nonAdult
}

func fetchXtreamJSONBytes(ctx context.Context, targetURL string, maxBytes int64) ([]byte, error) {
	if !IsSafePublicIPTVURL(targetURL) {
		return nil, fmt.Errorf("invalid or private Xtream URL")
	}
	reqCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "okhttp/4.9.3")
	req.Header.Set("Accept", "application/json,*/*")
	resp, err := userIPTVClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("xtream upstream returned HTTP %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, maxBytes))
}

// ValidateXtreamAccount verifies Xtream/SkyCast credentials against player_api.php.
func ValidateXtreamAccount(ctx context.Context, host, username, password string) error {
	apiURL := BuildXtreamPlayerAPIURL(host, username, password, "", "")
	body, err := fetchXtreamJSONBytes(ctx, apiURL, 512*1024)
	if err != nil {
		return err
	}
	var payload struct {
		UserInfo struct {
			Auth    json.RawMessage `json:"auth"`
			Status  string          `json:"status"`
			Message string          `json:"message"`
		} `json:"user_info"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return fmt.Errorf("invalid xtream auth response")
	}
	authStr := strings.ToLower(strings.Trim(strings.TrimSpace(string(payload.UserInfo.Auth)), `"`))
	if authStr != "1" && authStr != "true" {
		return fmt.Errorf("xtream authentication rejected (invalid credentials)")
	}
	if st := strings.ToLower(strings.TrimSpace(payload.UserInfo.Status)); st != "" && st != "active" {
		return fmt.Errorf("xtream account status is %q", payload.UserInfo.Status)
	}
	return nil
}

// FetchXtreamJSONCatalog loads curated Live TV and VOD streams directly from player_api.php.
func FetchXtreamJSONCatalog(ctx context.Context, host, username, password string) ([]PrivateIPTVItemDTO, []PrivateIPTVItemDTO, error) {
	baseHost := normalizeXtreamBaseHost(host)
	u := strings.TrimSpace(username)
	p := strings.TrimSpace(password)
	if baseHost == "" || u == "" || p == "" {
		return nil, nil, fmt.Errorf("missing xtream credentials")
	}

	var liveCats, vodCats, seriesCats []xtreamCategory
	var liveCatErr, vodCatErr, seriesCatErr error
	var wg sync.WaitGroup
	wg.Add(3)
	go func() {
		defer wg.Done()
		raw, err := fetchXtreamJSONBytes(ctx, BuildXtreamPlayerAPIURL(baseHost, u, p, "get_live_categories", ""), 4*1024*1024)
		if err != nil {
			liveCatErr = err
			return
		}
		liveCatErr = json.Unmarshal(raw, &liveCats)
	}()
	go func() {
		defer wg.Done()
		raw, err := fetchXtreamJSONBytes(ctx, BuildXtreamPlayerAPIURL(baseHost, u, p, "get_vod_categories", ""), 4*1024*1024)
		if err != nil {
			vodCatErr = err
			return
		}
		vodCatErr = json.Unmarshal(raw, &vodCats)
	}()
	go func() {
		defer wg.Done()
		raw, err := fetchXtreamJSONBytes(ctx, BuildXtreamPlayerAPIURL(baseHost, u, p, "get_series_categories", ""), 4*1024*1024)
		if err != nil {
			seriesCatErr = err
			return
		}
		seriesCatErr = json.Unmarshal(raw, &seriesCats)
	}()
	wg.Wait()

	if liveCatErr != nil && vodCatErr != nil && seriesCatErr != nil {
		return nil, nil, fmt.Errorf("xtream categories unavailable: %v", liveCatErr)
	}

	selLiveCats := SelectCuratedXtreamCategories(liveCats, false, 6)
	selVodCats := SelectCuratedXtreamCategories(vodCats, true, 5)
	selSeriesCats := SelectCuratedXtreamCategories(seriesCats, true, 4)

	type rawLiveRow struct {
		Name       string          `json:"name"`
		StreamID   json.RawMessage `json:"stream_id"`
		StreamIcon string          `json:"stream_icon"`
		IsAdult    json.RawMessage `json:"is_adult"`
	}
	type rawVodRow struct {
		Name               string          `json:"name"`
		StreamID           json.RawMessage `json:"stream_id"`
		StreamIcon         string          `json:"stream_icon"`
		IsAdult            json.RawMessage `json:"is_adult"`
		ContainerExtension string          `json:"container_extension"`
	}
	type rawSeriesRow struct {
		Name     string          `json:"name"`
		SeriesID json.RawMessage `json:"series_id"`
		Cover    string          `json:"cover"`
	}

	liveBuckets := make([][]PrivateIPTVItemDTO, len(selLiveCats))
	vodBuckets := make([][]PrivateIPTVItemDTO, len(selVodCats))
	seriesBuckets := make([][]PrivateIPTVItemDTO, len(selSeriesCats))

	sem := make(chan struct{}, 4)
	var fetchWG sync.WaitGroup

	for i, cat := range selLiveCats {
		fetchWG.Add(1)
		go func(idx int, c xtreamCategory) {
			defer fetchWG.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			raw, err := fetchXtreamJSONBytes(ctx, BuildXtreamPlayerAPIURL(baseHost, u, p, "get_live_streams", c.CategoryID), 8*1024*1024)
			if err != nil {
				return
			}
			var rows []rawLiveRow
			if json.Unmarshal(raw, &rows) != nil {
				return
			}
			bucket := make([]PrivateIPTVItemDTO, 0, len(rows))
			for _, r := range rows {
				name := strings.TrimSpace(r.Name)
				sid := parseFlexInt(r.StreamID)
				if sid <= 0 || name == "" || strings.HasPrefix(name, "###") || strings.HasPrefix(name, "---") || parseFlexInt(r.IsAdult) == 1 {
					continue
				}
				streamURL := fmt.Sprintf("%s/live/%s/%s/%d.m3u8", baseHost, url.PathEscape(u), url.PathEscape(p), sid)
				bucket = append(bucket, PrivateIPTVItemDTO{
					ID:         fmt.Sprintf("iptv_ch_xt_%d", sid),
					Name:       name,
					GroupTitle: strings.TrimSpace(c.CategoryName),
					LogoURL:    strings.TrimSpace(r.StreamIcon),
					StreamURL:  streamURL,
					SourceType: "hls",
					Kind:       "live",
				})
			}
			liveBuckets[idx] = bucket
		}(i, cat)
	}

	for i, cat := range selVodCats {
		fetchWG.Add(1)
		go func(idx int, c xtreamCategory) {
			defer fetchWG.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			raw, err := fetchXtreamJSONBytes(ctx, BuildXtreamPlayerAPIURL(baseHost, u, p, "get_vod_streams", c.CategoryID), 8*1024*1024)
			if err != nil {
				return
			}
			var rows []rawVodRow
			if json.Unmarshal(raw, &rows) != nil {
				return
			}
			bucket := make([]PrivateIPTVItemDTO, 0, len(rows))
			for _, r := range rows {
				name := strings.TrimSpace(r.Name)
				sid := parseFlexInt(r.StreamID)
				if sid <= 0 || name == "" || strings.HasPrefix(name, "###") || strings.HasPrefix(name, "---") || parseFlexInt(r.IsAdult) == 1 {
					continue
				}
				ext := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(r.ContainerExtension)), ".")
				if ext == "" {
					ext = "mp4"
				}
				sourceType := "direct_url"
				if ext == "m3u8" {
					sourceType = "hls"
				}
				streamURL := fmt.Sprintf("%s/movie/%s/%s/%d.%s", baseHost, url.PathEscape(u), url.PathEscape(p), sid, url.PathEscape(ext))
				bucket = append(bucket, PrivateIPTVItemDTO{
					ID:         fmt.Sprintf("iptv_vod_xt_%d", sid),
					Name:       name,
					GroupTitle: strings.TrimSpace(c.CategoryName),
					LogoURL:    strings.TrimSpace(r.StreamIcon),
					StreamURL:  streamURL,
					SourceType: sourceType,
					Kind:       "vod",
				})
			}
			vodBuckets[idx] = bucket
		}(i, cat)
	}

	for i, cat := range selSeriesCats {
		fetchWG.Add(1)
		go func(idx int, c xtreamCategory) {
			defer fetchWG.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			raw, err := fetchXtreamJSONBytes(ctx, BuildXtreamPlayerAPIURL(baseHost, u, p, "get_series", c.CategoryID), 8*1024*1024)
			if err != nil {
				return
			}
			var rows []rawSeriesRow
			if json.Unmarshal(raw, &rows) != nil {
				return
			}
			bucket := make([]PrivateIPTVItemDTO, 0, len(rows))
			for _, r := range rows {
				name := strings.TrimSpace(r.Name)
				sid := parseFlexInt(r.SeriesID)
				if sid <= 0 || name == "" || strings.HasPrefix(name, "###") || strings.HasPrefix(name, "---") {
					continue
				}
				group := strings.TrimSpace(c.CategoryName)
				if group == "" {
					group = "Series"
				} else if !strings.Contains(strings.ToLower(group), "series") {
					group = "Series • " + group
				}
				bucket = append(bucket, PrivateIPTVItemDTO{
					ID:         fmt.Sprintf("iptv_series_xt_%d", sid),
					Name:       name,
					GroupTitle: group,
					LogoURL:    strings.TrimSpace(r.Cover),
					StreamURL:  fmt.Sprintf("/api/v1/user/xtream/series/play?seriesId=%d&season=1&episode=1", sid),
					SourceType: "direct_url",
					Kind:       "vod",
				})
			}
			seriesBuckets[idx] = bucket
		}(i, cat)
	}
	fetchWG.Wait()

	var allLive, allVod []PrivateIPTVItemDTO
	seen := make(map[string]bool)
	for _, b := range liveBuckets {
		for _, item := range b {
			if seen[item.ID] {
				continue
			}
			seen[item.ID] = true
			allLive = append(allLive, item)
			if len(allLive) >= 350 {
				break
			}
		}
		if len(allLive) >= 350 {
			break
		}
	}
	movieCount := 0
	for _, b := range vodBuckets {
		for _, item := range b {
			if seen[item.ID] {
				continue
			}
			seen[item.ID] = true
			allVod = append(allVod, item)
			movieCount++
			if movieCount >= 200 {
				break
			}
		}
		if movieCount >= 200 {
			break
		}
	}
	seriesCount := 0
	for _, b := range seriesBuckets {
		for _, item := range b {
			if seen[item.ID] {
				continue
			}
			seen[item.ID] = true
			allVod = append(allVod, item)
			seriesCount++
			if seriesCount >= 150 || len(allVod) >= 350 {
				break
			}
		}
		if seriesCount >= 150 || len(allVod) >= 350 {
			break
		}
	}

	if len(allLive) == 0 && len(allVod) == 0 {
		return nil, nil, fmt.Errorf("xtream catalog returned no playable streams")
	}
	return allLive, allVod, nil
}

// IsSafePublicIPTVURL blocks localhost, loopback, link-local, and RFC1918 private destinations.
func IsSafePublicIPTVURL(rawURL string) bool {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return false
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return false
	}
	host := strings.ToLower(strings.TrimSpace(parsed.Hostname()))
	if host == "" || host == "localhost" || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") {
		return false
	}
	if ip := net.ParseIP(host); ip != nil {
		if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified() {
			return false
		}
	}
	return true
}

// ClassifyPrivateIPTVEntries separates parsed M3U entries into Live channels and VOD items.
func ClassifyPrivateIPTVEntries(entries []iptv.ChannelEntry) ([]PrivateIPTVItemDTO, []PrivateIPTVItemDTO) {
	var live, vod []PrivateIPTVItemDTO
	seen := make(map[string]bool, len(entries))
	for _, e := range entries {
		streamURL := strings.TrimSpace(e.StreamURL)
		if streamURL == "" || !IsSafePublicIPTVURL(streamURL) {
			continue
		}
		lowerURL := strings.ToLower(streamURL)
		lowerGroup := strings.ToLower(strings.TrimSpace(e.GroupTitle))

		isVOD := strings.Contains(lowerURL, "/movie/") ||
			strings.Contains(lowerURL, "/series/") ||
			strings.HasSuffix(lowerURL, ".mp4") ||
			strings.HasSuffix(lowerURL, ".mkv") ||
			strings.HasSuffix(lowerURL, ".avi") ||
			strings.Contains(lowerGroup, "vod") ||
			strings.Contains(lowerGroup, "movie") ||
			strings.Contains(lowerGroup, "series") ||
			strings.Contains(lowerGroup, "film")

		sourceType := "hls"
		if isVOD && (strings.HasSuffix(lowerURL, ".mp4") || strings.HasSuffix(lowerURL, ".mkv")) {
			sourceType = "direct_url"
		} else if !strings.Contains(lowerURL, ".m3u8") && !isVOD {
			sourceType = "hls"
		}

		prefix := "iptv_ch_"
		kind := "live"
		if isVOD {
			prefix = "iptv_vod_"
			kind = "vod"
		}
		id := prefix + strings.TrimPrefix(e.ID, "ch_")
		if seen[id] {
			continue
		}
		seen[id] = true

		item := PrivateIPTVItemDTO{
			ID:         id,
			Name:       strings.TrimSpace(e.Name),
			GroupTitle: strings.TrimSpace(e.GroupTitle),
			LogoURL:    strings.TrimSpace(e.LogoURL),
			StreamURL:  streamURL,
			SourceType: sourceType,
			Kind:       kind,
		}
		if isVOD {
			vod = append(vod, item)
		} else {
			live = append(live, item)
		}
	}
	return live, vod
}

func signUserIPTVProxyURL(secret, upstreamURL string) string {
	signedSports := sportsengine.SignSportsProxyURL(secret, upstreamURL, "")
	if !strings.HasPrefix(signedSports, "/api/v1/sports/proxy?") {
		return upstreamURL
	}
	return "/api/v1/user/iptv/stream?" + strings.TrimPrefix(signedSports, "/api/v1/sports/proxy?")
}

func rewriteUserIPTVHLSPlaylist(playlistText, basePlaylistURL, secret string) string {
	baseParsed, err := url.Parse(strings.TrimSpace(basePlaylistURL))
	resolveRef := func(ref string) string {
		trimmed := strings.TrimSpace(ref)
		if trimmed == "" {
			return trimmed
		}
		if strings.HasPrefix(trimmed, "/api/v1/user/iptv/stream?") {
			return trimmed
		}
		if err != nil {
			return signUserIPTVProxyURL(secret, trimmed)
		}
		refParsed, rErr := url.Parse(trimmed)
		if rErr != nil {
			return signUserIPTVProxyURL(secret, trimmed)
		}
		abs := baseParsed.ResolveReference(refParsed).String()
		return signUserIPTVProxyURL(secret, abs)
	}

	lines := strings.Split(playlistText, "\n")
	out := make([]string, 0, len(lines))
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			out = append(out, line)
			continue
		}
		if strings.HasPrefix(trimmed, "#") {
			if idx := strings.Index(trimmed, `URI="`); idx >= 0 {
				start := idx + 5
				if endRel := strings.Index(trimmed[start:], `"`); endRel > 0 {
					origURI := trimmed[start : start+endRel]
					proxied := resolveRef(origURI)
					line = trimmed[:start] + proxied + trimmed[start+endRel:]
				}
			}
			out = append(out, line)
			continue
		}
		out = append(out, resolveRef(trimmed))
	}
	return strings.Join(out, "\n")
}

func fetchAndParsePrivateIPTVURL(ctx context.Context, targetURL string) ([]iptv.ChannelEntry, error) {
	if !IsSafePublicIPTVURL(targetURL) {
		return nil, fmt.Errorf("invalid or private IPTV URL")
	}
	reqCtx, cancel := context.WithTimeout(ctx, 18*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, strings.TrimSpace(targetURL), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "VLC/3.0.18 LibVLC/3.0.18")
	resp, err := userIPTVClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("upstream playlist returned HTTP %d", resp.StatusCode)
	}
	entries, err := iptv.ParseM3U(io.LimitReader(resp.Body, 24*1024*1024))
	if err != nil {
		return nil, err
	}
	if len(entries) == 0 {
		return nil, fmt.Errorf("playlist contains no valid channels or VOD entries")
	}
	return entries, nil
}

func (s *Server) HandleListUserIPTVSources(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}
	rows, err := s.Pool.Query(r.Context(), `
		SELECT id::text, label, source_kind, m3u_url, xtream_host, xtream_username, is_active, created_at
		FROM user_iptv_sources
		WHERE user_id = $1::uuid
		ORDER BY created_at DESC
	`, claims.UserID)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	defer rows.Close()
	sources := []UserIPTVSourceDTO{}
	for rows.Next() {
		var src UserIPTVSourceDTO
		var created time.Time
		if rows.Scan(&src.ID, &src.Label, &src.SourceKind, &src.M3UURL, &src.XtreamHost, &src.XtreamUsername, &src.IsActive, &created) == nil {
			if src.SourceKind == "viu" {
				src.M3UURL = ""
			}
			src.CreatedAt = created.UTC().Format(time.RFC3339)
			sources = append(sources, src)
		}
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "sources": sources})
}

func (s *Server) HandleAddUserIPTVSource(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}
	var body struct {
		Label          string `json:"label"`
		SourceKind     string `json:"sourceKind"`
		M3UURL         string `json:"m3uUrl"`
		XtreamHost     string `json:"xtreamHost"`
		XtreamUsername string `json:"xtreamUsername"`
		XtreamPassword string `json:"xtreamPassword"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_json"})
		return
	}
	kind := strings.ToLower(strings.TrimSpace(body.SourceKind))
	if kind != "xtream" && kind != "viu" {
		kind = "m3u"
	}

	m3uURL := strings.TrimSpace(body.M3UURL)
	xHost := strings.TrimSpace(body.XtreamHost)
	xUser := strings.TrimSpace(body.XtreamUsername)
	xPass := strings.TrimSpace(body.XtreamPassword)

	// Upgrade pasted get.php M3U URLs (such as SkyCast URLs) to Xtream mode automatically.
	if kind == "m3u" {
		if parsedHost, parsedUser, parsedPass, ok := ParseXtreamCredentialsFromM3UURL(m3uURL); ok {
			kind = "xtream"
			xHost = parsedHost
			xUser = parsedUser
			xPass = parsedPass
		}
	}

	var live, vod []PrivateIPTVItemDTO
	switch kind {
	case "viu":
		if xUser == "" || xPass == "" {
			auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "missing_viu_credentials"})
			return
		}
		token, vErr := AuthenticateViu(r.Context(), xUser, xPass)
		if vErr != nil {
			auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": vErr.Error()})
			return
		}
		xHost = viuAPIBase
		m3uURL = token
		vLive, vVod, cErr := FetchViuCatalog(r.Context(), token)
		if cErr != nil {
			auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": cErr.Error()})
			return
		}
		live, vod = vLive, vVod
	case "xtream":
		xHost = normalizeXtreamBaseHost(xHost)
		if !IsSafePublicIPTVURL(xHost) || xUser == "" || xPass == "" {
			auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_xtream_host_or_credentials"})
			return
		}
		if err := ValidateXtreamAccount(r.Context(), xHost, xUser, xPass); err == nil {
			xLive, xVod, xErr := FetchXtreamJSONCatalog(r.Context(), xHost, xUser, xPass)
			if xErr != nil {
				auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": xErr.Error()})
				return
			}
			live, vod = xLive, xVod
		} else {
			playlistURL := BuildXtreamM3UURL(xHost, xUser, xPass)
			entries, mErr := fetchAndParsePrivateIPTVURL(r.Context(), playlistURL)
			if mErr != nil {
				auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
				return
			}
			live, vod = ClassifyPrivateIPTVEntries(entries)
		}
	default:
		if !IsSafePublicIPTVURL(m3uURL) {
			auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_iptv_url_or_credentials"})
			return
		}
		entries, err := fetchAndParsePrivateIPTVURL(r.Context(), m3uURL)
		if err != nil {
			auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		live, vod = ClassifyPrivateIPTVEntries(entries)
	}

	label := strings.TrimSpace(body.Label)
	if label == "" {
		switch kind {
		case "viu":
			label = "My Viu Account"
		case "xtream":
			label = "Xtream IPTV"
		default:
			label = "My IPTV Playlist"
		}
	}

	var src UserIPTVSourceDTO
	var created time.Time
	err := s.Pool.QueryRow(r.Context(), `
		INSERT INTO user_iptv_sources (
			user_id, label, source_kind, m3u_url, xtream_host, xtream_username, xtream_password, is_active, updated_at
		) VALUES (
			$1::uuid, $2, $3, $4, $5, $6, $7, TRUE, NOW()
		)
		RETURNING id::text, label, source_kind, m3u_url, xtream_host, xtream_username, is_active, created_at
	`, claims.UserID, label, kind, m3uURL, xHost, xUser, xPass).Scan(
		&src.ID, &src.Label, &src.SourceKind, &src.M3UURL, &src.XtreamHost, &src.XtreamUsername, &src.IsActive, &created,
	)
	if src.SourceKind == "viu" {
		src.M3UURL = "" // Never expose session tokens in source listing DTO
	}
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	src.CreatedAt = created.UTC().Format(time.RFC3339)
	if s.Cache != nil {
		s.Cache.Delete(r.Context(), "user:iptv:playlist:"+claims.UserID)
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"source":    src,
		"liveCount": len(live),
		"vodCount":  len(vod),
	})
}

func (s *Server) HandleDeleteUserIPTVSource(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "missing_id"})
		return
	}
	_, err := s.Pool.Exec(r.Context(), `DELETE FROM user_iptv_sources WHERE id = $1::uuid AND user_id = $2::uuid`, id, claims.UserID)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	if s.Cache != nil {
		s.Cache.Delete(r.Context(), "user:iptv:playlist:"+claims.UserID)
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) HandleGetUserIPTVPlaylist(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}
	cacheKey := "user:iptv:playlist:" + claims.UserID
	if s.Cache != nil && r.URL.Query().Get("refresh") != "1" {
		if raw, hit := s.Cache.Get(r.Context(), cacheKey); hit && raw != "" {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(raw))
			return
		}
	}

	rows, err := s.Pool.Query(r.Context(), `
		SELECT id::text, source_kind, m3u_url, xtream_host, xtream_username, xtream_password
		FROM user_iptv_sources
		WHERE user_id = $1::uuid AND is_active = TRUE
		ORDER BY created_at DESC
		LIMIT 5
	`, claims.UserID)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	type savedIPTVRow struct {
		id, kind, m3uURL, xHost, xUser, xPass string
	}
	var savedRows []savedIPTVRow
	for rows.Next() {
		var row savedIPTVRow
		if rows.Scan(&row.id, &row.kind, &row.m3uURL, &row.xHost, &row.xUser, &row.xPass) == nil {
			savedRows = append(savedRows, row)
		}
	}
	rows.Close()

	allLive := []PrivateIPTVItemDTO{}
	allVod := []PrivateIPTVItemDTO{}
	seenID := make(map[string]bool)
	secret := s.sportsProxySecret()

	allowNativeDirect := r.URL.Query().Get("direct") == "1" || strings.Contains(strings.ToLower(r.UserAgent()), "streamos")
	appendItem := func(item PrivateIPTVItemDTO) {
		if seenID[item.ID] {
			return
		}
		seenID[item.ID] = true
		if !strings.HasPrefix(item.StreamURL, "/api/v1/user/viu/play") && !strings.HasPrefix(item.StreamURL, "/api/v1/user/xtream/series/play") {
			isDirectHTTPSVod := item.Kind == "vod" && item.SourceType == "direct_url" && strings.HasPrefix(strings.ToLower(item.StreamURL), "https://")
			if !allowNativeDirect && !isDirectHTTPSVod {
				item.StreamURL = signUserIPTVProxyURL(secret, item.StreamURL)
			}
		}
		if item.Kind == "vod" {
			if len(allVod) < 500 {
				allVod = append(allVod, item)
			}
			return
		}
		if len(allLive) < 500 {
			allLive = append(allLive, item)
		}
	}

	for _, row := range savedRows {
		switch strings.ToLower(strings.TrimSpace(row.kind)) {
		case "viu":
			token := strings.TrimSpace(row.m3uURL)
			vLive, vVod, vErr := FetchViuCatalog(r.Context(), token)
			if vErr != nil && row.xUser != "" && row.xPass != "" {
				if freshToken, aErr := AuthenticateViu(r.Context(), row.xUser, row.xPass); aErr == nil && freshToken != "" {
					_, _ = s.Pool.Exec(r.Context(), `UPDATE user_iptv_sources SET m3u_url = $1, updated_at = NOW() WHERE id = $2::uuid`, freshToken, row.id)
					vLive, vVod, vErr = FetchViuCatalog(r.Context(), freshToken)
				}
			}
			if vErr == nil {
				for _, item := range vLive {
					appendItem(item)
				}
				for _, item := range vVod {
					appendItem(item)
				}
			}
		case "xtream":
			xLive, xVod, xErr := FetchXtreamJSONCatalog(r.Context(), row.xHost, row.xUser, row.xPass)
			if xErr == nil {
				for _, item := range xLive {
					appendItem(item)
				}
				for _, item := range xVod {
					appendItem(item)
				}
				continue
			}
			fallbackURL := BuildXtreamM3UURL(row.xHost, row.xUser, row.xPass)
			if entries, fErr := fetchAndParsePrivateIPTVURL(r.Context(), fallbackURL); fErr == nil {
				live, vod := ClassifyPrivateIPTVEntries(entries)
				for _, item := range live {
					appendItem(item)
				}
				for _, item := range vod {
					appendItem(item)
				}
			}
		default:
			if entries, fErr := fetchAndParsePrivateIPTVURL(r.Context(), strings.TrimSpace(row.m3uURL)); fErr == nil {
				live, vod := ClassifyPrivateIPTVEntries(entries)
				for _, item := range live {
					appendItem(item)
				}
				for _, item := range vod {
					appendItem(item)
				}
			}
		}
	}

	payloadBytes, _ := json.Marshal(map[string]any{
		"ok":   true,
		"live": allLive,
		"vod":  allVod,
	})
	if s.Cache != nil && (len(allLive) > 0 || len(allVod) > 0) {
		s.Cache.Set(r.Context(), cacheKey, string(payloadBytes), 5*time.Minute)
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payloadBytes)
}

func (s *Server) HandleUserIPTVStream(w http.ResponseWriter, r *http.Request) {
	upstreamURL := strings.TrimSpace(r.URL.Query().Get("url"))
	referer := strings.TrimSpace(r.URL.Query().Get("ref"))
	expStr := strings.TrimSpace(r.URL.Query().Get("exp"))
	sig := strings.TrimSpace(r.URL.Query().Get("sig"))

	if !sportsengine.VerifySportsProxySignature(s.sportsProxySecret(), upstreamURL, referer, expStr, sig) || !IsSafePublicIPTVURL(upstreamURL) {
		auth.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "invalid_iptv_stream_signature"})
		return
	}

	req, err := http.NewRequestWithContext(r.Context(), r.Method, upstreamURL, nil)
	if err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_stream_url"})
		return
	}
	req.Header.Set("User-Agent", "VLC/3.0.18 LibVLC/3.0.18")
	req.Header.Set("Accept", "*/*")
	if rng := r.Header.Get("Range"); rng != "" {
		req.Header.Set("Range", rng)
	}
	if ifRng := r.Header.Get("If-Range"); ifRng != "" {
		req.Header.Set("If-Range", ifRng)
	}

	resp, err := streamProxyClient.Do(req)
	if err != nil {
		auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": "upstream_iptv_error"})
		return
	}
	defer resp.Body.Close()

	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	isHLS := strings.Contains(ct, "mpegurl") || strings.Contains(strings.ToLower(upstreamURL), ".m3u8")
	if isHLS && resp.StatusCode >= 200 && resp.StatusCode < 300 && r.Method != http.MethodHead {
		rawPlaylist, rErr := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
		if rErr != nil {
			auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": "playlist_read_error"})
			return
		}
		finalBase := upstreamURL
		if resp.Request != nil && resp.Request.URL != nil {
			finalBase = resp.Request.URL.String()
		}
		rewritten := rewriteUserIPTVHLSPlaylist(string(rawPlaylist), finalBase, s.sportsProxySecret())
		w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, rewritten)
		return
	}

	for _, hdr := range streamProxyResponseHeaders {
		if val := resp.Header.Get(hdr); val != "" {
			w.Header().Set(hdr, val)
		}
	}
	w.WriteHeader(resp.StatusCode)
	if r.Method != http.MethodHead {
		_, _ = io.Copy(w, resp.Body)
	}
}

type xtreamEpisodeRow struct {
	ID                 json.RawMessage `json:"id"`
	EpisodeNum         json.RawMessage `json:"episode_num"`
	ContainerExtension string          `json:"container_extension"`
}

// PickXtreamSeriesEpisode finds the requested season/episode ID + extension from Xtream get_series_info episodes map.
func PickXtreamSeriesEpisode(episodes map[string][]xtreamEpisodeRow, wantSeason, wantEpisode int) (epID int, ext string, ok bool) {
	if len(episodes) == 0 {
		return 0, "", false
	}
	seasonKey := strconv.Itoa(wantSeason)
	if list := episodes[seasonKey]; len(list) > 0 {
		for _, ep := range list {
			id := parseFlexInt(ep.ID)
			if id > 0 && parseFlexInt(ep.EpisodeNum) == wantEpisode {
				e := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(ep.ContainerExtension)), ".")
				if e == "" {
					e = "mp4"
				}
				return id, e, true
			}
		}
		for _, ep := range list {
			if id := parseFlexInt(ep.ID); id > 0 {
				e := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(ep.ContainerExtension)), ".")
				if e == "" {
					e = "mp4"
				}
				return id, e, true
			}
		}
	}
	keys := make([]string, 0, len(episodes))
	for k := range episodes {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		for _, ep := range episodes[k] {
			if id := parseFlexInt(ep.ID); id > 0 {
				e := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(ep.ContainerExtension)), ".")
				if e == "" {
					e = "mp4"
				}
				return id, e, true
			}
		}
	}
	return 0, "", false
}

func (s *Server) HandleXtreamSeriesPlayResolve(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}
	seriesID, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("seriesId")))
	season, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("season")))
	episode, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("episode")))
	if seriesID <= 0 {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_series_id"})
		return
	}
	if season <= 0 {
		season = 1
	}
	if episode <= 0 {
		episode = 1
	}

	var xHost, xUser, xPass string
	err := s.Pool.QueryRow(r.Context(), `
		SELECT xtream_host, xtream_username, xtream_password
		FROM user_iptv_sources
		WHERE user_id = $1::uuid AND source_kind = 'xtream' AND is_active = TRUE
		ORDER BY created_at DESC
		LIMIT 1
	`, claims.UserID).Scan(&xHost, &xUser, &xPass)
	if err != nil {
		auth.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "xtream_account_not_connected"})
		return
	}

	baseHost := normalizeXtreamBaseHost(xHost)
	infoURL := BuildXtreamPlayerAPIURL(baseHost, xUser, xPass, "get_series_info", "") + "&series_id=" + strconv.Itoa(seriesID)
	raw, err := fetchXtreamJSONBytes(r.Context(), infoURL, 8*1024*1024)
	if err != nil {
		auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	var payload struct {
		Episodes map[string][]xtreamEpisodeRow `json:"episodes"`
	}
	if json.Unmarshal(raw, &payload) != nil {
		auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": "invalid_xtream_series_info"})
		return
	}
	epID, ext, found := PickXtreamSeriesEpisode(payload.Episodes, season, episode)
	if !found {
		auth.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "xtream_episode_not_found"})
		return
	}

	streamURL := fmt.Sprintf("%s/series/%s/%s/%d.%s", baseHost, url.PathEscape(strings.TrimSpace(xUser)), url.PathEscape(strings.TrimSpace(xPass)), epID, url.PathEscape(ext))
	if !IsSafePublicIPTVURL(streamURL) {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_xtream_stream_url"})
		return
	}
	sourceType := "direct_url"
	if ext == "m3u8" {
		sourceType = "hls"
	}
	allowNativeDirect := r.URL.Query().Get("direct") == "1" || strings.Contains(strings.ToLower(r.UserAgent()), "streamos")
	isDirectHTTPSVod := sourceType == "direct_url" && strings.HasPrefix(strings.ToLower(streamURL), "https://")
	outURL := streamURL
	if !allowNativeDirect && !isDirectHTTPSVod {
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
