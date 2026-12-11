package sportsengine

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math/rand"
	"net/http"
	"net/url"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	resolvedStreamTTL = 20 * time.Minute
	ytHighlightTTL    = 30 * time.Minute
	proxyTokenTTL     = 6 * time.Hour
)

var (
	doodPassMd5Re   = regexp.MustCompile(`['"](/pass_md5/[^'"]+)['"]`)
	doodTokenRe     = regexp.MustCompile(`\?token=([a-zA-Z0-9_-]+)`)
	vidaraFolderRe  = regexp.MustCompile(`\{\s*filecode\s*:\s*["']([^"']+)["']\s*,\s*title\s*:\s*["']([^"']*)["']`)
	iframeSrcRe     = regexp.MustCompile(`(?is)<iframe[^>]+src=["']([^"']+)["']`)
	packerRe        = regexp.MustCompile(`(?s)eval\(function\(p,a,c,k,e,d\)\{.*?\}\('(.*?)',(\d+),(\d+),'(.*?)'\.split\('\|'\)(?:,0,\{\})?\)\)`)
	packerWordRe    = regexp.MustCompile(`\b[a-zA-Z0-9_]+\b`)
	mdCoreWurlRe      = regexp.MustCompile(`MDCore\.wurl\s*=\s*["']([^"']+)["']`)
	streamRubySrcRe   = regexp.MustCompile(`(?is)sources\s*:\s*\[\s*\{\s*file\s*:\s*["'](https?://[^"']+)["']`)
	vixeoDataConfigRe = regexp.MustCompile(`data-config=["']([^"']+)["']`)
	safeVideoIDRe     = regexp.MustCompile(`^[a-zA-Z0-9_-]{6,20}$`)
	m3u8URIAttribRe = regexp.MustCompile(`URI="([^"]+)"`)
)

type ResolvedStreamPart struct {
	Label        string `json:"label"`
	StreamType   string `json:"streamType"` // direct_url | hls | iframe
	URL          string `json:"url"`
	Upstream     string `json:"-"`
	Referer      string `json:"-"`
	DirectClient bool   `json:"-"`
}

type cachedStreamEntry struct {
	Label        string `json:"label"`
	StreamType   string `json:"streamType"`
	Upstream     string `json:"upstream"`
	Referer      string `json:"referer"`
	DirectClient bool   `json:"directClient,omitempty"`
}

type StreamResolveResult struct {
	Ok    bool                 `json:"ok"`
	Parts []ResolvedStreamPart `json:"parts"`
	Error string               `json:"error,omitempty"`
}

// SignSportsProxyURL signs an upstream stream URL + referer with HMAC-SHA256 for /api/v1/sports/proxy.
func SignSportsProxyURL(secret string, upstreamURL string, referer string) string {
	exp := strconv.FormatInt(time.Now().UTC().Add(proxyTokenTTL).Unix(), 10)
	sig := computeProxyHMAC(secret, upstreamURL, referer, exp)
	q := url.Values{}
	q.Set("url", upstreamURL)
	if referer != "" {
		q.Set("ref", referer)
	}
	q.Set("exp", exp)
	q.Set("sig", sig)
	return "/api/v1/sports/proxy?" + q.Encode()
}

// VerifySportsProxySignature validates an HMAC-signed /api/v1/sports/proxy request.
func VerifySportsProxySignature(secret string, upstreamURL string, referer string, expStr string, sig string) bool {
	if upstreamURL == "" || expStr == "" || sig == "" {
		return false
	}
	expUnix, err := strconv.ParseInt(strings.TrimSpace(expStr), 10, 64)
	if err != nil || time.Now().UTC().Unix() > expUnix {
		return false
	}
	parsed, err := url.Parse(upstreamURL)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return false
	}
	expected := computeProxyHMAC(secret, upstreamURL, referer, expStr)
	return hmac.Equal([]byte(strings.ToLower(strings.TrimSpace(sig))), []byte(expected))
}

func computeProxyHMAC(secret string, upstreamURL string, referer string, exp string) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(upstreamURL))
	mac.Write([]byte("\n"))
	mac.Write([]byte(referer))
	mac.Write([]byte("\n"))
	mac.Write([]byte(exp))
	return hex.EncodeToString(mac.Sum(nil))
}

// RewriteHLSPlaylist rewrites relative and absolute URIs inside an m3u8 playlist
// so every segment, key, and sub-playlist passes through /api/v1/sports/proxy with valid referer + HMAC.
func RewriteHLSPlaylist(playlist string, basePlaylistURL string, referer string, secret string) string {
	baseParsed, err := url.Parse(basePlaylistURL)
	if err != nil {
		return playlist
	}
	lines := strings.Split(strings.ReplaceAll(playlist, "\r\n", "\n"), "\n")
	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			continue
		}
		if strings.HasPrefix(trimmed, "#") {
			if strings.Contains(trimmed, `URI="`) {
				lines[i] = m3u8URIAttribRe.ReplaceAllStringFunc(line, func(m string) string {
					sub := m3u8URIAttribRe.FindStringSubmatch(m)
					if len(sub) < 2 {
						return m
					}
					resolved := resolveRelativeURL(baseParsed, sub[1])
					if resolved == "" {
						return m
					}
					return `URI="` + SignSportsProxyURL(secret, resolved, referer) + `"`
				})
			}
			continue
		}
		if resolved := resolveRelativeURL(baseParsed, trimmed); resolved != "" {
			lines[i] = SignSportsProxyURL(secret, resolved, referer)
		}
	}
	return strings.Join(lines, "\n")
}

func resolveRelativeURL(base *url.URL, ref string) string {
	parsed, err := url.Parse(strings.TrimSpace(ref))
	if err != nil {
		return ""
	}
	abs := base.ResolveReference(parsed)
	if abs.Scheme != "http" && abs.Scheme != "https" {
		return ""
	}
	return abs.String()
}

// ResolveReplayStream extracts ad-free direct MP4 or HLS stream URLs from supported replay hosts
// (DoodStream/My3Cloud/Playmogo, Mixdrop/Mxdrop, Vidara/Goqbiqgfas).
func (e *Engine) ResolveReplayStream(ctx context.Context, rawURL string, proxySecret string) StreamResolveResult {
	cleanURL := strings.TrimSpace(rawURL)
	if strings.HasPrefix(cleanURL, "camel-match://") || strings.Contains(strings.ToLower(cleanURL), "camel4.live") {
		resolveCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
		defer cancel()
		mirrors, _, err := ResolveCamelFixtureStreams(resolveCtx, cleanURL)
		if err != nil || len(mirrors) == 0 {
			errMsg := "camel1 live stream unavailable"
			if err != nil {
				errMsg = err.Error()
			}
			return StreamResolveResult{Ok: false, Error: errMsg}
		}
		parts := make([]ResolvedStreamPart, 0, len(mirrors))
		for _, m := range mirrors {
			parts = append(parts, ResolvedStreamPart{
				Label:      m.Label,
				StreamType: "hls",
				Upstream:   m.EmbedURL,
				Referer:    CamelReferer,
			})
		}
		return signParts(parts, proxySecret)
	}

	parsed, err := url.Parse(cleanURL)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return StreamResolveResult{Ok: false, Error: "invalid replay URL"}
	}

	cacheKey := "sports:stream:v5:" + cleanURL
	if e.cache != nil {
		if raw, ok := e.cache.Get(ctx, cacheKey); ok && raw != "" {
			var cached []cachedStreamEntry
			if err := json.Unmarshal([]byte(raw), &cached); err == nil && len(cached) > 0 {
				restored := make([]ResolvedStreamPart, 0, len(cached))
				for _, c := range cached {
					restored = append(restored, ResolvedStreamPart{
						Label:        c.Label,
						StreamType:   c.StreamType,
						Upstream:     c.Upstream,
						Referer:      c.Referer,
						DirectClient: c.DirectClient,
					})
				}
				return signCachedParts(restored, proxySecret)
			}
		}
	}

	// Keep datacenter direct-host extraction tight so blocked hosts fail over cleanly.
	resolveCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()

	host := strings.ToLower(parsed.Hostname())
	var parts []ResolvedStreamPart

	switch {
	case strings.Contains(host, "streamruby"):
		parts = e.resolveStreamRubyStream(resolveCtx, parsed)
	case strings.Contains(host, "vixeo"):
		parts = e.resolveVixeoStream(resolveCtx, parsed)
	case isDoodCloneHost(host):
		parts = e.resolveDoodCloneStream(resolveCtx, parsed)
	case strings.Contains(host, "mixdrop") || strings.Contains(host, "mxdrop"):
		parts = e.resolveMixdropStream(resolveCtx, parsed)
	case strings.Contains(host, "vidara") || strings.Contains(host, "goqbiqgfas"):
		parts = e.resolveVidaraStream(resolveCtx, parsed)
	}

	if len(parts) == 0 {
		return StreamResolveResult{Ok: false, Error: "direct stream unavailable for host"}
	}

	if e.cache != nil {
		toCache := make([]cachedStreamEntry, len(parts))
		for i, p := range parts {
			toCache[i] = cachedStreamEntry{
				Label:        p.Label,
				StreamType:   p.StreamType,
				Upstream:     p.Upstream,
				Referer:      p.Referer,
				DirectClient: p.DirectClient,
			}
		}
		if b, err := json.Marshal(toCache); err == nil {
			e.cache.Set(ctx, cacheKey, string(b), resolvedStreamTTL)
		}
	}

	return signParts(parts, proxySecret)
}

func signCachedParts(rawParts []ResolvedStreamPart, proxySecret string) StreamResolveResult {
	return signParts(rawParts, proxySecret)
}

func signParts(parts []ResolvedStreamPart, proxySecret string) StreamResolveResult {
	out := make([]ResolvedStreamPart, 0, len(parts))
	for _, p := range parts {
		if p.Upstream == "" {
			continue
		}
		playURL := p.Upstream
		if !p.DirectClient {
			playURL = SignSportsProxyURL(proxySecret, p.Upstream, p.Referer)
		}
		out = append(out, ResolvedStreamPart{
			Label:      p.Label,
			StreamType: p.StreamType,
			URL:        playURL,
		})
	}
	if len(out) == 0 {
		return StreamResolveResult{Ok: false, Error: "empty resolved stream"}
	}
	return StreamResolveResult{Ok: true, Parts: out}
}

func (e *Engine) resolveDoodCloneStream(ctx context.Context, parsed *url.URL) []ResolvedStreamPart {
	embedParsed := *parsed
	parts := strings.Split(strings.Trim(parsed.Path, "/"), "/")
	if len(parts) == 2 && (parts[0] == "d" || parts[0] == "f") && parts[1] != "" {
		embedParsed.Path = "/e/" + parts[1]
	}
	embedURL := embedParsed.String()
	refererBase := embedParsed.Scheme + "://" + embedParsed.Host + "/"

	htmlBody, err := e.fetcher(ctx, embedURL, map[string]string{"Referer": refererBase})
	if err != nil || htmlBody == "" {
		return nil
	}

	passMatch := doodPassMd5Re.FindStringSubmatch(htmlBody)
	if len(passMatch) < 2 {
		return nil
	}
	passPath := passMatch[1]
	passURL := embedParsed.Scheme + "://" + embedParsed.Host + passPath

	cdnBase, err := e.fetcher(ctx, passURL, map[string]string{"Referer": embedURL})
	if err != nil {
		return nil
	}
	cdnBase = strings.TrimSpace(cdnBase)
	if !strings.HasPrefix(cdnBase, "http://") && !strings.HasPrefix(cdnBase, "https://") {
		return nil
	}

	token := ""
	if tm := doodTokenRe.FindStringSubmatch(htmlBody); len(tm) >= 2 {
		token = tm[1]
	} else {
		pathParts := strings.Split(strings.Trim(passPath, "/"), "/")
		if len(pathParts) > 0 {
			token = pathParts[len(pathParts)-1]
		}
	}

	suffix := randomAlphaNum(10)
	expiry := strconv.FormatInt(time.Now().UTC().UnixMilli(), 10)
	finalURL := cdnBase + suffix
	if token != "" {
		finalURL += "?token=" + url.QueryEscape(token) + "&expiry=" + expiry
	}

	return []ResolvedStreamPart{{
		Label:      "Full Match",
		StreamType: "direct_url",
		Upstream:   finalURL,
		Referer:    refererBase,
	}}
}

func (e *Engine) resolveMixdropStream(ctx context.Context, parsed *url.URL) []ResolvedStreamPart {
	embedParsed := *parsed
	parts := strings.Split(strings.Trim(parsed.Path, "/"), "/")
	if len(parts) == 2 && parts[0] == "f" && parts[1] != "" {
		embedParsed.Path = "/e/" + parts[1]
	}
	embedURL := embedParsed.String()
	refererBase := embedParsed.Scheme + "://" + embedParsed.Host + "/"

	htmlBody, err := e.fetcher(ctx, embedURL, map[string]string{"Referer": refererBase})
	if err != nil || htmlBody == "" {
		return nil
	}

	unpacked := unpackMixdropPacker(htmlBody)
	candidateText := unpacked + "\n" + htmlBody
	wm := mdCoreWurlRe.FindStringSubmatch(candidateText)
	if len(wm) < 2 {
		return nil
	}
	streamURL := strings.TrimSpace(wm[1])
	if strings.HasPrefix(streamURL, "//") {
		streamURL = "https:" + streamURL
	}
	if !strings.HasPrefix(streamURL, "http://") && !strings.HasPrefix(streamURL, "https://") {
		return nil
	}
	return []ResolvedStreamPart{{
		Label:      "Full Match",
		StreamType: "direct_url",
		Upstream:   streamURL,
		Referer:    refererBase,
	}}
}

func (e *Engine) resolveStreamRubyStream(ctx context.Context, parsed *url.URL) []ResolvedStreamPart {
	target := *parsed
	cleanPath := strings.Trim(target.Path, "/")
	if strings.HasPrefix(cleanPath, "e/") {
		id := strings.TrimPrefix(cleanPath, "e/")
		if !strings.HasSuffix(id, ".html") {
			id += ".html"
		}
		target.Path = "/" + id
	}
	targetURL := target.String()
	refererBase := target.Scheme + "://" + target.Host + "/"

	htmlBody, err := e.fetcher(ctx, targetURL, map[string]string{"Referer": PrimaryReferer})
	if err != nil || htmlBody == "" {
		return nil
	}
	unpacked := unpackMixdropPacker(htmlBody)
	combined := unpacked + "\n" + htmlBody
	m := streamRubySrcRe.FindStringSubmatch(combined)
	if len(m) < 2 {
		return nil
	}
	streamURL := strings.TrimSpace(m[1])
	// Verify CDN accessibility from this backend IP before returning; datacenter IPs are sometimes 403-blocked
	// on StreamRuby edge nodes (while residential Android TV devices still extract natively via AndroidHub).
	if body, checkErr := e.fetcher(ctx, streamURL, map[string]string{"Referer": refererBase}); checkErr != nil || !strings.Contains(body, "#EXTM3U") {
		return nil
	}
	streamType := "hls"
	if strings.Contains(strings.ToLower(streamURL), ".mp4") && !strings.Contains(strings.ToLower(streamURL), ".m3u8") {
		streamType = "direct_url"
	}
	return []ResolvedStreamPart{{
		Label:      "Full Match",
		StreamType: streamType,
		Upstream:   streamURL,
		Referer:    refererBase,
	}}
}

func (e *Engine) resolveVixeoStream(ctx context.Context, parsed *url.URL) []ResolvedStreamPart {
	targetURL := parsed.String()
	refererBase := parsed.Scheme + "://" + parsed.Host + "/"
	htmlBody, err := e.fetcher(ctx, targetURL, map[string]string{"Referer": BackupReferer})
	if err != nil || htmlBody == "" {
		return nil
	}
	m := vixeoDataConfigRe.FindStringSubmatch(htmlBody)
	if len(m) < 2 {
		return nil
	}
	rawCfg, err := base64.StdEncoding.DecodeString(strings.TrimSpace(m[1]))
	if err != nil || len(rawCfg) == 0 {
		return nil
	}
	var cfg struct {
		Source string `json:"source"`
		IsMp4  bool   `json:"isMp4"`
	}
	if err := json.Unmarshal(rawCfg, &cfg); err != nil || cfg.Source == "" {
		return nil
	}
	hexClean := strings.ReplaceAll(strings.TrimSpace(cfg.Source), "|", "")
	decodedBytes, err := hex.DecodeString(hexClean)
	if err != nil || len(decodedBytes) == 0 {
		return nil
	}
	// Vixeo encodes the final HLS/MP4 URL as reversed hex-ASCII characters.
	for i, j := 0, len(decodedBytes)-1; i < j; i, j = i+1, j-1 {
		decodedBytes[i], decodedBytes[j] = decodedBytes[j], decodedBytes[i]
	}
	streamURL := strings.TrimSpace(string(decodedBytes))
	if !strings.HasPrefix(streamURL, "http://") && !strings.HasPrefix(streamURL, "https://") {
		return nil
	}
	streamType := "hls"
	if cfg.IsMp4 || (strings.Contains(strings.ToLower(streamURL), ".mp4") && !strings.Contains(strings.ToLower(streamURL), ".m3u8")) {
		streamType = "direct_url"
	}
	return []ResolvedStreamPart{{
		Label:        "Full Match",
		StreamType:   streamType,
		Upstream:     streamURL,
		Referer:      refererBase,
		DirectClient: true,
	}}
}

func unpackMixdropPacker(htmlBody string) string {
	matches := packerRe.FindAllStringSubmatch(htmlBody, -1)
	if len(matches) == 0 {
		return ""
	}
	var sb strings.Builder
	for _, m := range matches {
		if len(m) < 5 {
			continue
		}
		payload := m[1]
		radix, err := strconv.Atoi(m[2])
		if err != nil || radix < 2 || radix > 62 {
			continue
		}
		dict := strings.Split(m[4], "|")
		decoded := packerWordRe.ReplaceAllStringFunc(payload, func(tok string) string {
			idx := decodeBaseRadix(tok, radix)
			if idx >= 0 && idx < len(dict) && dict[idx] != "" {
				return dict[idx]
			}
			return tok
		})
		sb.WriteString(decoded)
		sb.WriteByte('\n')
	}
	return sb.String()
}

func decodeBaseRadix(tok string, radix int) int {
	val := 0
	for i := 0; i < len(tok); i++ {
		c := tok[i]
		var digit int
		switch {
		case c >= '0' && c <= '9':
			digit = int(c - '0')
		case c >= 'a' && c <= 'z':
			digit = int(c-'a') + 10
		case c >= 'A' && c <= 'Z':
			digit = int(c-'A') + 36
		default:
			return -1
		}
		if digit >= radix {
			return -1
		}
		val = val*radix + digit
	}
	return val
}

func (e *Engine) resolveVidaraStream(ctx context.Context, parsed *url.URL) []ResolvedStreamPart {
	cleanPath := strings.Trim(parsed.Path, "/")
	segs := strings.Split(cleanPath, "/")
	if len(segs) >= 2 && segs[0] == "f" {
		// Folder containing 1st Half / 2nd Half / Full Match
		folderHTML, err := e.fetcher(ctx, parsed.String(), map[string]string{"Referer": parsed.Scheme + "://" + parsed.Host + "/"})
		if err != nil || folderHTML == "" {
			return nil
		}
		matches := vidaraFolderRe.FindAllStringSubmatch(folderHTML, 6)
		var out []ResolvedStreamPart
		for idx, m := range matches {
			if len(m) < 3 {
				continue
			}
			fc := strings.TrimSpace(m[1])
			rawLabel := strings.TrimSpace(m[2])
			vURL := &url.URL{Scheme: parsed.Scheme, Host: parsed.Host, Path: "/v/" + fc}
			resolved := e.resolveSingleVidaraFile(ctx, vURL, fc)
			if len(resolved) > 0 {
				part := resolved[0]
				part.Label = formatVidaraPartLabel(rawLabel, idx+1, len(matches))
				out = append(out, part)
			}
		}
		return out
	}

	if len(segs) >= 2 && (segs[0] == "v" || segs[0] == "e") && segs[1] != "" {
		return e.resolveSingleVidaraFile(ctx, parsed, segs[1])
	}
	return nil
}

func formatVidaraPartLabel(title string, idx int, total int) string {
	lower := strings.ToLower(title)
	switch {
	case strings.Contains(lower, "1.half") || strings.Contains(lower, "1st half") || strings.Contains(lower, "first half"):
		return "1st Half"
	case strings.Contains(lower, "2.half") || strings.Contains(lower, "2nd half") || strings.Contains(lower, "second half"):
		return "2nd Half"
	case strings.Contains(lower, "extra"):
		return "Extra Time"
	case total == 1:
		return "Full Match"
	default:
		return fmt.Sprintf("Part %d", idx)
	}
}

func (e *Engine) resolveSingleVidaraFile(ctx context.Context, pageURL *url.URL, filecode string) []ResolvedStreamPart {
	embedURL := pageURL.String()
	if strings.HasPrefix(strings.Trim(pageURL.Path, "/"), "v/") {
		pageHTML, err := e.fetcher(ctx, pageURL.String(), map[string]string{"Referer": pageURL.Scheme + "://" + pageURL.Host + "/"})
		if err != nil || pageHTML == "" {
			return nil
		}
		if im := iframeSrcRe.FindStringSubmatch(pageHTML); len(im) >= 2 && strings.Contains(im[1], "/e/") {
			embedURL = strings.TrimSpace(im[1])
		} else {
			ep := *pageURL
			ep.Path = "/e/" + filecode
			embedURL = ep.String()
		}
	}

	embParsed, err := url.Parse(embedURL)
	if err != nil || embParsed.Host == "" {
		return nil
	}
	apiURL := embParsed.Scheme + "://" + embParsed.Host + "/api/stream"
	reqBody, _ := json.Marshal(map[string]any{
		"filecode": filecode,
		"device":   "web",
		"codecs":   []string{},
	})

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, apiURL, bytes.NewReader(reqBody))
	if err != nil {
		return nil
	}
	req.Header.Set("User-Agent", browserUA)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Referer", embedURL)
	req.Header.Set("Origin", embParsed.Scheme+"://"+embParsed.Host)

	client := &http.Client{Timeout: 2500 * time.Millisecond, Transport: sportsIPv4Transport}
	resp, err := client.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	if err != nil {
		return nil
	}
	var payload struct {
		StreamingURL string `json:"streaming_url"`
	}
	if err := json.Unmarshal([]byte(raw), &payload); err != nil || payload.StreamingURL == "" {
		return nil
	}

	streamType := "hls"
	if strings.Contains(strings.ToLower(payload.StreamingURL), ".mp4") && !strings.Contains(strings.ToLower(payload.StreamingURL), ".m3u8") {
		streamType = "direct_url"
	}
	return []ResolvedStreamPart{{
		Label:      "Full Match",
		StreamType: streamType,
		Upstream:   payload.StreamingURL,
		Referer:    embParsed.Scheme + "://" + embParsed.Host + "/",
	}}
}

// ResolveHighlightStream tries to extract an ad-free direct MP4 stream for a YouTube highlight
// via yt-dlp when installed on the server, falling back cleanly if unavailable or rate-limited.
func (e *Engine) ResolveHighlightStream(ctx context.Context, videoID string, proxySecret string) StreamResolveResult {
	id := strings.TrimSpace(videoID)
	if !safeVideoIDRe.MatchString(id) {
		return StreamResolveResult{Ok: false, Error: "invalid videoId"}
	}

	cacheKey := "sports:hlstream:" + id
	if e.cache != nil {
		if raw, ok := e.cache.Get(ctx, cacheKey); ok && raw != "" {
			return signParts([]ResolvedStreamPart{{
				Label:      "HD Direct",
				StreamType: "direct_url",
				Upstream:   raw,
				Referer:    "https://www.youtube.com/",
			}}, proxySecret)
		}
	}

	ytDlpPath, err := exec.LookPath("yt-dlp")
	if err != nil || ytDlpPath == "" {
		return StreamResolveResult{Ok: false, Error: "yt-dlp not installed"}
	}

	cmdCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	watchURL := "https://www.youtube.com/watch?v=" + id
	cmd := exec.CommandContext(
		cmdCtx,
		ytDlpPath,
		"-g",
		"-f", "best[ext=mp4][vcodec^=avc1]/best[ext=mp4]/best",
		"--extractor-args", "youtube:player_client=tv_downgraded,web_embedded,mweb,android_vr",
		"--no-playlist",
		"--no-warnings",
		watchURL,
	)
	out, err := cmd.Output()
	if err != nil {
		return StreamResolveResult{Ok: false, Error: "yt-dlp extraction failed"}
	}
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	directURL := ""
	for _, l := range lines {
		t := strings.TrimSpace(l)
		if strings.HasPrefix(t, "https://") || strings.HasPrefix(t, "http://") {
			directURL = t
			break
		}
	}
	if directURL == "" {
		return StreamResolveResult{Ok: false, Error: "no direct stream returned"}
	}

	if e.cache != nil {
		e.cache.Set(ctx, cacheKey, directURL, ytHighlightTTL)
	}
	return signParts([]ResolvedStreamPart{{
		Label:      "HD Direct",
		StreamType: "direct_url",
		Upstream:   directURL,
		Referer:    "https://www.youtube.com/",
	}}, proxySecret)
}

func randomAlphaNum(n int) string {
	const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
	b := make([]byte, n)
	for i := range b {
		b[i] = chars[rand.Intn(len(chars))]
	}
	return string(b)
}
