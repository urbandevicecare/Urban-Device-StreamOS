package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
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

// BuildXtreamM3UURL constructs a standard get.php?type=m3u_plus&output=ts playlist URL from Xtream credentials.
func BuildXtreamM3UURL(host, username, password string) string {
	h := strings.TrimSpace(host)
	u := strings.TrimSpace(username)
	p := strings.TrimSpace(password)
	if h == "" || u == "" || p == "" {
		return ""
	}
	if !strings.HasPrefix(strings.ToLower(h), "http://") && !strings.HasPrefix(strings.ToLower(h), "https://") {
		h = "http://" + h
	}
	h = strings.TrimRight(h, "/")
	if idx := strings.Index(strings.ToLower(h), "/get.php"); idx >= 0 {
		h = h[:idx]
	}
	q := url.Values{}
	q.Set("username", u)
	q.Set("password", p)
	q.Set("type", "m3u_plus")
	q.Set("output", "ts")
	return h + "/get.php?" + q.Encode()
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
	if kind != "xtream" {
		kind = "m3u"
	}
	playlistURL := strings.TrimSpace(body.M3UURL)
	if kind == "xtream" {
		playlistURL = BuildXtreamM3UURL(body.XtreamHost, body.XtreamUsername, body.XtreamPassword)
	}
	if !IsSafePublicIPTVURL(playlistURL) {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_iptv_url_or_credentials"})
		return
	}

	entries, err := fetchAndParsePrivateIPTVURL(r.Context(), playlistURL)
	if err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	live, vod := ClassifyPrivateIPTVEntries(entries)

	label := strings.TrimSpace(body.Label)
	if label == "" {
		if kind == "xtream" {
			label = "Xtream IPTV"
		} else {
			label = "My IPTV Playlist"
		}
	}

	var src UserIPTVSourceDTO
	var created time.Time
	err = s.Pool.QueryRow(r.Context(), `
		INSERT INTO user_iptv_sources (
			user_id, label, source_kind, m3u_url, xtream_host, xtream_username, xtream_password, is_active, updated_at
		) VALUES (
			$1::uuid, $2, $3, $4, $5, $6, $7, TRUE, NOW()
		)
		RETURNING id::text, label, source_kind, m3u_url, xtream_host, xtream_username, is_active, created_at
	`, claims.UserID, label, kind, strings.TrimSpace(body.M3UURL), strings.TrimSpace(body.XtreamHost), strings.TrimSpace(body.XtreamUsername), strings.TrimSpace(body.XtreamPassword)).Scan(
		&src.ID, &src.Label, &src.SourceKind, &src.M3UURL, &src.XtreamHost, &src.XtreamUsername, &src.IsActive, &created,
	)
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
		SELECT source_kind, m3u_url, xtream_host, xtream_username, xtream_password
		FROM user_iptv_sources
		WHERE user_id = $1::uuid AND is_active = TRUE
		ORDER BY created_at DESC
		LIMIT 5
	`, claims.UserID)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	var urls []string
	for rows.Next() {
		var kind, m3uURL, xHost, xUser, xPass string
		if rows.Scan(&kind, &m3uURL, &xHost, &xUser, &xPass) == nil {
			target := strings.TrimSpace(m3uURL)
			if kind == "xtream" {
				target = BuildXtreamM3UURL(xHost, xUser, xPass)
			}
			if IsSafePublicIPTVURL(target) {
				urls = append(urls, target)
			}
		}
	}
	rows.Close()

	allLive := []PrivateIPTVItemDTO{}
	allVod := []PrivateIPTVItemDTO{}
	seenID := make(map[string]bool)
	secret := s.sportsProxySecret()

	for _, u := range urls {
		entries, fErr := fetchAndParsePrivateIPTVURL(r.Context(), u)
		if fErr != nil {
			continue
		}
		live, vod := ClassifyPrivateIPTVEntries(entries)
		for _, item := range live {
			if seenID[item.ID] {
				continue
			}
			seenID[item.ID] = true
			item.StreamURL = signUserIPTVProxyURL(secret, item.StreamURL)
			allLive = append(allLive, item)
			if len(allLive) >= 500 {
				break
			}
		}
		for _, item := range vod {
			if seenID[item.ID] {
				continue
			}
			seenID[item.ID] = true
			item.StreamURL = signUserIPTVProxyURL(secret, item.StreamURL)
			allVod = append(allVod, item)
			if len(allVod) >= 500 {
				break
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
