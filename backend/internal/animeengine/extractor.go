package animeengine

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"streamflix-api/internal/sportsengine"
)

var (
	ldPackerRe     = regexp.MustCompile(`(?s)eval\(function\(p,a,c,k,e,d\)\{.*?\}\('(.*?)',(\d+),(\d+),'(.*?)'\.split\('\|'\)(?:,0,\{\})?\)\)`)
	ldPackerWordRe = regexp.MustCompile(`\b[a-zA-Z0-9_]+\b`)
	ldSourcesRe    = regexp.MustCompile(`(?is)sources\s*:\s*\[\s*\{\s*file\s*:\s*["'](https?://[^"']+)["']`)
	ldHlsLinkRe    = regexp.MustCompile(`(?i)["']hls[234]["']\s*:\s*["']([^"']+)["']`)
	ldDirectM3u8Re = regexp.MustCompile(`https?://[^\s"'<>]+\.(?:m3u8|mp4)(?:\?[^\s"'<>]*)?`)
)

func isPopunderExtractableHost(rawURL string) bool {
	lower := strings.ToLower(rawURL)
	for _, host := range []string{
		"lplaygo.",
		"lulustream",
		"luluvdo",
		"lulu.st",
		"yurn.online",
		"misterdonghua.",
		"embedseek.",
		"filelions",
		"vidhide",
		"streamwish",
	} {
		if strings.Contains(lower, host) {
			return true
		}
	}
	return false
}

func isDirectStreamURL(rawURL string) bool {
	lower := strings.ToLower(strings.TrimSpace(rawURL))
	return strings.HasPrefix(lower, "/api/v1/sports/proxy?") ||
		strings.HasPrefix(lower, "/api/v1/stream/proxy?") ||
		strings.Contains(lower, ".m3u8") ||
		strings.Contains(lower, ".mp4")
}

func unpackAnimePackerBlocks(htmlBody string) string {
	matches := ldPackerRe.FindAllStringSubmatch(htmlBody, -1)
	if len(matches) == 0 {
		return ""
	}
	var sb strings.Builder
	for _, m := range matches {
		if len(m) < 5 {
			continue
		}
		decoded := unpackSimplePacker(m[1], parseBaseInt(m[2]), strings.Split(m[4], "|"))
		if decoded != "" {
			sb.WriteString(decoded)
			sb.WriteByte('\n')
		}
	}
	return sb.String()
}

func parseBaseInt(s string) int {
	n := 0
	for i := 0; i < len(s); i++ {
		if s[i] >= '0' && s[i] <= '9' {
			n = n*10 + int(s[i]-'0')
		}
	}
	if n < 2 || n > 62 {
		return 36
	}
	return n
}

func unpackSimplePacker(payload string, radix int, symtab []string) string {
	const alphabet = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
	decodeTok := func(tok string) (int, bool) {
		val := 0
		for i := 0; i < len(tok); i++ {
			idx := strings.IndexByte(alphabet[:radix], tok[i])
			if idx < 0 {
				return 0, false
			}
			val = val*radix + idx
		}
		return val, true
	}
	return ldPackerWordRe.ReplaceAllStringFunc(payload, func(tok string) string {
		if idx, ok := decodeTok(tok); ok && idx >= 0 && idx < len(symtab) && symtab[idx] != "" {
			return symtab[idx]
		}
		return tok
	})
}

func extractAnimeMediaFromHTML(rawHTML string, baseURL *url.URL) string {
	combined := unpackAnimePackerBlocks(rawHTML) + "\n" + rawHTML

	if m := ldSourcesRe.FindStringSubmatch(combined); len(m) >= 2 {
		if resolved := resolveAbsMediaURL(baseURL, m[1]); resolved != "" {
			return resolved
		}
	}

	for _, hm := range ldHlsLinkRe.FindAllStringSubmatch(combined, -1) {
		if len(hm) < 2 {
			continue
		}
		candidate := strings.ReplaceAll(strings.TrimSpace(hm[1]), `\/`, `/`)
		if resolved := resolveAbsMediaURL(baseURL, candidate); resolved != "" && strings.Contains(strings.ToLower(resolved), ".m3u8") {
			return resolved
		}
	}

	for _, match := range ldDirectM3u8Re.FindAllString(combined, -1) {
		if strings.Contains(strings.ToLower(match), "/ad") {
			continue
		}
		return match
	}
	return ""
}

func resolveAbsMediaURL(base *url.URL, ref string) string {
	clean := strings.TrimSpace(ref)
	if clean == "" {
		return ""
	}
	parsed, err := url.Parse(clean)
	if err != nil {
		return ""
	}
	if base != nil {
		parsed = base.ResolveReference(parsed)
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" || parsed.Host == "" {
		return ""
	}
	return parsed.String()
}

// resolvePopunderHostToDirectOrDrop attempts to unpack ad-heavy/popunder Donghua & Anime embed hosts
// (Lulustream/lplaygo, yurn.online, misterdonghua, embedseek) into verified ad-free HLS/MP4 URLs.
// Returns handled=true with finalURL="" when the host is dead (e.g. 404 CDN) so broken click-hijack
// servers are removed completely instead of shown to the user.
func (e *Engine) resolvePopunderHostToDirectOrDrop(ctx context.Context, rawURL string, proxySecret string, depth int) (string, bool) {
	if !isPopunderExtractableHost(rawURL) || depth > 1 {
		return "", false
	}

	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || parsed.Host == "" {
		return "", true
	}
	host := strings.ToLower(parsed.Hostname())
	origin := parsed.Scheme + "://" + parsed.Host

	// Resolve misterdonghua / embedseek hash-based API (/api/public/resolve?file1=...)
	if strings.Contains(host, "misterdonghua.") || strings.Contains(host, "embedseek.") {
		file1 := strings.TrimPrefix(strings.TrimSpace(parsed.Fragment), "#")
		if file1 == "" {
			return "", true
		}
		apiURL := origin + "/api/public/resolve?file1=" + url.QueryEscape(file1) + "&host=" + url.QueryEscape(parsed.Hostname())
		body, fetchErr := e.fetcher(ctx, apiURL, map[string]string{
			"Referer":          origin + "/",
			"X-Forwarded-Host": parsed.Hostname(),
		})
		if fetchErr != nil || body == "" {
			return "", true
		}
		var payload struct {
			URL string `json:"url"`
		}
		if json.Unmarshal([]byte(body), &payload) != nil || strings.TrimSpace(payload.URL) == "" {
			return "", true
		}
		resolved := strings.TrimSpace(payload.URL)
		if isPopunderExtractableHost(resolved) {
			return e.resolvePopunderHostToDirectOrDrop(ctx, resolved, proxySecret, depth+1)
		}
		if isDirectStreamURL(resolved) {
			if e.verifyExtractedMediaPlayable(ctx, resolved, origin+"/") {
				if proxySecret != "" {
					return sportsengine.SignSportsProxyURL(proxySecret, resolved, origin+"/"), true
				}
				return resolved, true
			}
			return "", true
		}
		return resolved, true
	}

	// Unpack Lulustream / lplaygo / yurn.online / filelions / vidhide / streamwish
	htmlBody, fetchErr := e.fetcher(ctx, rawURL, map[string]string{"Referer": LDBase})
	if fetchErr != nil || htmlBody == "" {
		return "", true
	}
	mediaURL := extractAnimeMediaFromHTML(htmlBody, parsed)
	if mediaURL == "" {
		return "", true
	}
	if !e.verifyExtractedMediaPlayable(ctx, mediaURL, origin+"/") {
		return "", true
	}
	if proxySecret != "" {
		return sportsengine.SignSportsProxyURL(proxySecret, mediaURL, origin+"/"), true
	}
	return mediaURL, true
}

func (e *Engine) verifyExtractedMediaPlayable(ctx context.Context, mediaURL string, referer string) bool {
	if e.customFetcher {
		body, err := e.fetcher(ctx, mediaURL, map[string]string{"Referer": referer})
		if err != nil {
			return false
		}
		if strings.Contains(strings.ToLower(mediaURL), ".m3u8") {
			return strings.Contains(body, "#EXTM3U")
		}
		return true
	}

	vCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(vCtx, http.MethodGet, mediaURL, nil)
	if err != nil {
		return false
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Referer", referer)
	req.Header.Set("Accept", "*/*")
	if !strings.Contains(strings.ToLower(mediaURL), ".m3u8") {
		req.Header.Set("Range", "bytes=0-1024")
	}
	client := &http.Client{Timeout: 4 * time.Second, Transport: animeIPv4Transport}
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return false
	}
	if strings.Contains(strings.ToLower(mediaURL), ".m3u8") {
		buf := make([]byte, 512)
		n, _ := resp.Body.Read(buf)
		return strings.Contains(string(buf[:n]), "#EXTM3U")
	}
	return true
}
