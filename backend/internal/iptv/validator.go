package iptv

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	DefaultIPTVSourceURL = "https://iptv-org.github.io/iptv/index.language.m3u"
	DefaultBrowserOrigin = "http://localhost:8787"
	browserUserAgent     = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

type ValidationSummary struct {
	TotalParsed int    `json:"totalParsed"`
	Probed      int    `json:"probed"`
	Verified    int    `json:"verified"`
	OutputFile  string `json:"outputFile"`
}

type ProbeResult struct {
	OK        bool   `json:"ok"`
	LatencyMs int    `json:"latencyMs"`
	Reason    string `json:"reason,omitempty"`
}

func priorityScore(ch ChannelEntry) int {
	score := 0
	grp := strings.ToLower(ch.GroupTitle)
	name := strings.ToLower(ch.Name)
	lang := strings.ToLower(ch.Language)

	if strings.Contains(grp, "english") || strings.Contains(lang, "english") {
		score += 50
	}
	if strings.Contains(name, "sport") || strings.Contains(grp, "sport") ||
		strings.Contains(name, "espn") || strings.Contains(name, "fox sports") {
		score += 35
	}
	if strings.Contains(name, "news") || strings.Contains(name, "bbc") || strings.Contains(name, "cnn") ||
		strings.Contains(name, "bloomberg") || strings.Contains(name, "euronews") || strings.Contains(name, "sky news") {
		score += 30
	}
	if strings.Contains(name, "movie") || strings.Contains(name, "cinema") || strings.Contains(name, "film") {
		score += 28
	}
	if strings.Contains(name, "anime") || strings.Contains(name, "cartoon") || strings.Contains(name, "toon") {
		score += 25
	}
	if ch.LogoURL != "" {
		score += 10
	}
	if strings.Contains(strings.ToLower(ch.StreamURL), ".m3u8") {
		score += 10
	}
	if strings.HasPrefix(strings.ToLower(ch.StreamURL), "https://") {
		score += 15
	}
	return score
}

func mapDisplayCategory(ch ChannelEntry) string {
	txt := strings.ToLower(ch.Name + " " + ch.GroupTitle)
	switch {
	case strings.Contains(txt, "sport") || strings.Contains(txt, "espn") || strings.Contains(txt, "fifa") || strings.Contains(txt, "racing") || strings.Contains(txt, "golf") || strings.Contains(txt, "tennis"):
		return "Sports"
	case strings.Contains(txt, "news") || strings.Contains(txt, "bbc") || strings.Contains(txt, "cnn") || strings.Contains(txt, "bloomberg") || strings.Contains(txt, "aljazeera") || strings.Contains(txt, "dw "):
		return "News"
	case strings.Contains(txt, "anime") || strings.Contains(txt, "toon"):
		return "Anime"
	case strings.Contains(txt, "movie") || strings.Contains(txt, "cinema") || strings.Contains(txt, "film"):
		return "Movies"
	case strings.Contains(txt, "doc") || strings.Contains(txt, "history") || strings.Contains(txt, "science") || strings.Contains(txt, "nature") || strings.Contains(txt, "nasa"):
		return "Documentary"
	case strings.Contains(txt, "kid") || strings.Contains(txt, "cartoon") || strings.Contains(txt, "nick"):
		return "Kids"
	default:
		return "Entertainment"
	}
}

func corsAllowsOrigin(acao, origin string) bool {
	trimmed := strings.TrimSpace(acao)
	if trimmed == "*" {
		return true
	}
	if origin != "" && strings.EqualFold(trimmed, strings.TrimSpace(origin)) {
		return true
	}
	return false
}

var (
	codecsAttrRe  = regexp.MustCompile(`(?i)CODECS="([^"]+)"`)
	audioMediaRe  = regexp.MustCompile(`(?i)#EXT-X-MEDIA:[^\n]*TYPE=AUDIO[^\n]*URI="([^"]+)"`)
	keyURIRe      = regexp.MustCompile(`(?i)#EXT-X-KEY:[^\n]*URI="([^"]+)"`)
	mapURIRe      = regexp.MustCompile(`(?i)#EXT-X-MAP:[^\n]*URI="([^"]+)"`)
)

func hasUnsupportedDRM(playlist string) bool {
	upper := strings.ToUpper(playlist)
	return strings.Contains(upper, "METHOD=SAMPLE-AES") ||
		strings.Contains(upper, "COM.WIDEVINE") ||
		strings.Contains(upper, "SKD://")
}

func hasUnsupportedCodecs(manifest string) bool {
	var streamInfCodecs []string
	for _, raw := range strings.Split(manifest, "\n") {
		line := strings.TrimSpace(raw)
		if !strings.HasPrefix(strings.ToUpper(line), "#EXT-X-STREAM-INF") {
			continue
		}
		if m := codecsAttrRe.FindStringSubmatch(line); len(m) >= 2 {
			streamInfCodecs = append(streamInfCodecs, strings.ToLower(m[1]))
		}
	}
	if len(streamInfCodecs) == 0 {
		return false
	}
	for _, c := range streamInfCodecs {
		hasHEVC := strings.Contains(c, "hvc1") || strings.Contains(c, "hev1")
		hasAC3 := strings.Contains(c, "ac-3") || strings.Contains(c, "ec-3")
		if !hasHEVC && !hasAC3 {
			return false
		}
	}
	return true
}

func isValidMediaSegment(b []byte) bool {
	if len(b) < 376 {
		return false
	}
	// MPEG-TS sync byte 0x47 at 0 and 188
	if b[0] == 0x47 && b[188] == 0x47 {
		return true
	}
	// fMP4 / ISOBMFF box signature
	box := b[4:8]
	if bytes.Equal(box, []byte("ftyp")) ||
		bytes.Equal(box, []byte("styp")) ||
		bytes.Equal(box, []byte("moof")) ||
		bytes.Equal(box, []byte("moov")) ||
		bytes.Equal(box, []byte("sidx")) ||
		bytes.Equal(box, []byte("mdat")) ||
		bytes.Equal(box, []byte("free")) {
		return true
	}
	// ID3 / ADTS audio frame
	if bytes.HasPrefix(b, []byte("ID3")) || (b[0] == 0xFF && (b[1]&0xF0) == 0xF0) {
		return true
	}
	return false
}

func firstMediaLine(playlist string) string {
	for _, raw := range strings.Split(playlist, "\n") {
		line := strings.TrimSpace(raw)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		return line
	}
	return ""
}

func resolveRef(base *url.URL, ref string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(ref))
	if err != nil {
		return "", err
	}
	if base != nil {
		return base.ResolveReference(parsed).String(), nil
	}
	return parsed.String(), nil
}

func fetchWithOrigin(ctx context.Context, client *http.Client, targetURL, origin, byteRange string, maxBytes int64) (int, *url.URL, string, []byte, error) {
	reqCtx, cancel := context.WithTimeout(ctx, 4500*time.Millisecond)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, targetURL, nil)
	if err != nil {
		return 0, nil, "", nil, err
	}
	req.Header.Set("User-Agent", browserUserAgent)
	req.Header.Set("Origin", origin)
	req.Header.Set("Accept", "*/*")
	if byteRange != "" {
		req.Header.Set("Range", byteRange)
	}

	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, "", nil, err
	}
	defer resp.Body.Close()

	body, _ := io.ReadAll(io.LimitReader(resp.Body, maxBytes))
	return resp.StatusCode, resp.Request.URL, resp.Header.Get("Access-Control-Allow-Origin"), body, nil
}

// ProbeStreamDeep validates an HLS stream end-to-end as a browser would:
// top-level playlist + CORS, optional variant playlist + CORS, and first media segment >= 256B + CORS.
func ProbeStreamDeep(ctx context.Context, client *http.Client, streamURL, origin string) ProbeResult {
	if origin == "" {
		origin = DefaultBrowserOrigin
	}
	if client == nil {
		client = &http.Client{Timeout: 5 * time.Second}
	}

	start := time.Now()
	status, finalURL, acao, body, err := fetchWithOrigin(ctx, client, streamURL, origin, "", 128*1024)
	if err != nil {
		return ProbeResult{OK: false, Reason: "fetch_error: " + err.Error()}
	}
	if status < 200 || status >= 300 {
		return ProbeResult{OK: false, Reason: fmt.Sprintf("http_%d", status)}
	}
	if !corsAllowsOrigin(acao, origin) {
		return ProbeResult{OK: false, Reason: "cors_blocked"}
	}
	manifest := string(body)
	if !strings.Contains(manifest, "#EXTM3U") {
		return ProbeResult{OK: false, Reason: "not_m3u8"}
	}
	if hasUnsupportedDRM(manifest) {
		return ProbeResult{OK: false, Reason: "unsupported_drm"}
	}
	if hasUnsupportedCodecs(manifest) {
		return ProbeResult{OK: false, Reason: "unsupported_codec"}
	}

	mediaManifest := manifest
	mediaBase := finalURL

	if strings.Contains(manifest, "#EXT-X-STREAM-INF") {
		if m := audioMediaRe.FindStringSubmatch(manifest); len(m) >= 2 {
			audioURL, err := resolveRef(finalURL, m[1])
			if err != nil {
				return ProbeResult{OK: false, Reason: "invalid_audio_url"}
			}
			aStatus, _, aACAO, _, err := fetchWithOrigin(ctx, client, audioURL, origin, "", 32*1024)
			if err != nil || aStatus < 200 || aStatus >= 300 {
				return ProbeResult{OK: false, Reason: "audio_track_unavailable"}
			}
			if !corsAllowsOrigin(aACAO, origin) {
				return ProbeResult{OK: false, Reason: "audio_cors_blocked"}
			}
		}

		variantRef := firstMediaLine(manifest)
		if variantRef == "" {
			return ProbeResult{OK: false, Reason: "empty_master_playlist"}
		}
		variantURL, err := resolveRef(finalURL, variantRef)
		if err != nil {
			return ProbeResult{OK: false, Reason: "invalid_variant_url"}
		}
		vStatus, vFinal, vACAO, vBody, err := fetchWithOrigin(ctx, client, variantURL, origin, "", 128*1024)
		if err != nil {
			return ProbeResult{OK: false, Reason: "variant_fetch_error"}
		}
		if vStatus < 200 || vStatus >= 300 {
			return ProbeResult{OK: false, Reason: fmt.Sprintf("variant_http_%d", vStatus)}
		}
		if !corsAllowsOrigin(vACAO, origin) {
			return ProbeResult{OK: false, Reason: "variant_cors_blocked"}
		}
		mediaManifest = string(vBody)
		if !strings.Contains(mediaManifest, "#EXTM3U") {
			return ProbeResult{OK: false, Reason: "variant_not_m3u8"}
		}
		if hasUnsupportedDRM(mediaManifest) {
			return ProbeResult{OK: false, Reason: "unsupported_drm"}
		}
		mediaBase = vFinal
	}

	if m := keyURIRe.FindStringSubmatch(mediaManifest); len(m) >= 2 {
		keyURL, err := resolveRef(mediaBase, m[1])
		if err != nil {
			return ProbeResult{OK: false, Reason: "invalid_key_url"}
		}
		kStatus, _, kACAO, kBody, err := fetchWithOrigin(ctx, client, keyURL, origin, "", 1024)
		if err != nil || kStatus < 200 || kStatus >= 300 || len(kBody) < 16 {
			return ProbeResult{OK: false, Reason: "key_unavailable"}
		}
		if !corsAllowsOrigin(kACAO, origin) {
			return ProbeResult{OK: false, Reason: "key_cors_blocked"}
		}
	}

	if m := mapURIRe.FindStringSubmatch(mediaManifest); len(m) >= 2 {
		mapURL, err := resolveRef(mediaBase, m[1])
		if err != nil {
			return ProbeResult{OK: false, Reason: "invalid_map_url"}
		}
		mStatus, _, mACAO, mBody, err := fetchWithOrigin(ctx, client, mapURL, origin, "", 4096)
		if err != nil || mStatus < 200 || mStatus >= 300 || len(mBody) < 64 {
			return ProbeResult{OK: false, Reason: "init_map_unavailable"}
		}
		if !corsAllowsOrigin(mACAO, origin) {
			return ProbeResult{OK: false, Reason: "init_map_cors_blocked"}
		}
	}

	segRef := firstMediaLine(mediaManifest)
	if segRef == "" {
		return ProbeResult{OK: false, Reason: "no_media_segments"}
	}
	segURL, err := resolveRef(mediaBase, segRef)
	if err != nil {
		return ProbeResult{OK: false, Reason: "invalid_segment_url"}
	}

	sStatus, _, sACAO, sBody, err := fetchWithOrigin(ctx, client, segURL, origin, "", 16384)
	if err != nil {
		return ProbeResult{OK: false, Reason: "segment_fetch_error"}
	}
	if sStatus < 200 || sStatus >= 300 {
		return ProbeResult{OK: false, Reason: fmt.Sprintf("segment_http_%d", sStatus)}
	}
	if !corsAllowsOrigin(sACAO, origin) {
		return ProbeResult{OK: false, Reason: "segment_cors_blocked"}
	}
	if !isValidMediaSegment(sBody) {
		return ProbeResult{OK: false, Reason: "invalid_media_segment"}
	}

	return ProbeResult{
		OK:        true,
		LatencyMs: int(time.Since(start).Milliseconds()),
	}
}

// ProbeMediaURL checks whether a VOD source (hls, direct_url/video, or iframe) is reachable/playable.
func ProbeMediaURL(ctx context.Context, client *http.Client, rawURL, sourceType, origin string) ProbeResult {
	if origin == "" {
		origin = DefaultBrowserOrigin
	}
	if client == nil {
		client = &http.Client{Timeout: 5 * time.Second}
	}
	lowerType := strings.ToLower(strings.TrimSpace(sourceType))
	lowerURL := strings.ToLower(strings.TrimSpace(rawURL))
	if lowerType == "hls" || strings.Contains(lowerURL, ".m3u8") {
		return ProbeStreamDeep(ctx, client, rawURL, origin)
	}
	if lowerType == "direct_url" || lowerType == "video" {
		start := time.Now()
		status, _, _, body, err := fetchWithOrigin(ctx, client, rawURL, origin, "bytes=0-8191", 8192)
		if err != nil {
			return ProbeResult{OK: false, Reason: "fetch_error: " + err.Error()}
		}
		if status < 200 || status >= 300 {
			return ProbeResult{OK: false, Reason: fmt.Sprintf("http_%d", status)}
		}
		if len(body) == 0 {
			return ProbeResult{OK: false, Reason: "empty_video"}
		}
		return ProbeResult{OK: true, LatencyMs: int(time.Since(start).Milliseconds())}
	}
	// iframe or unknown HTTP URL: check HTTP reachability without requiring CORS headers
	start := time.Now()
	reqCtx, cancel := context.WithTimeout(ctx, 4500*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, rawURL, nil)
	if err != nil {
		return ProbeResult{OK: false, Reason: "invalid_url"}
	}
	req.Header.Set("User-Agent", browserUserAgent)
	resp, err := client.Do(req)
	if err != nil {
		return ProbeResult{OK: false, Reason: "fetch_error: " + err.Error()}
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone || resp.StatusCode >= 500 || resp.StatusCode >= 400 {
		return ProbeResult{OK: false, Reason: fmt.Sprintf("http_%d", resp.StatusCode)}
	}
	return ProbeResult{OK: true, LatencyMs: int(time.Since(start).Milliseconds())}
}

// SyncVerifiedPlaylist downloads the source playlist, prioritizes English + popular categories,
// probes streams concurrently with strict browser CORS + segment checks, and writes only verified live channels to outPath.
func SyncVerifiedPlaylist(ctx context.Context, sourceURL, outPath string, targetCount int) (*ValidationSummary, error) {
	if sourceURL == "" {
		sourceURL = DefaultIPTVSourceURL
	}
	if targetCount <= 0 {
		targetCount = 75
	}

	dlClient := &http.Client{Timeout: 25 * time.Second}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, sourceURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "StreamOS-IPTV-Validator/2.0")
	resp, err := dlClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("download playlist: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("playlist source returned %d", resp.StatusCode)
	}

	parsed, err := ParseM3U(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("parse playlist: %w", err)
	}

	// Deduplicate by URL and prioritize English + popular categories
	seenURL := make(map[string]bool, len(parsed))
	unique := make([]ChannelEntry, 0, len(parsed))
	for _, ch := range parsed {
		if seenURL[ch.StreamURL] {
			continue
		}
		seenURL[ch.StreamURL] = true
		if ch.Language == "" || ch.Language == "English" {
			ch.Language = ch.GroupTitle
		}
		ch.GroupTitle = mapDisplayCategory(ch)
		unique = append(unique, ch)
	}

	sort.SliceStable(unique, func(i, j int) bool {
		return priorityScore(unique[i]) > priorityScore(unique[j])
	})

	// Probe up to 900 prioritized candidates with 40 workers until we reach targetCount
	maxProbe := min(900, len(unique))
	candidates := unique[:maxProbe]

	probeClient := &http.Client{
		Timeout: 5 * time.Second,
		Transport: &http.Transport{
			MaxIdleConns:        60,
			MaxIdleConnsPerHost: 4,
			IdleConnTimeout:     10 * time.Second,
		},
	}

	var mu sync.Mutex
	var verified []ChannelEntry
	probedCount := 0

	jobs := make(chan ChannelEntry, len(candidates))
	for _, c := range candidates {
		jobs <- c
	}
	close(jobs)

	probeCtx, cancelProbe := context.WithCancel(ctx)
	defer cancelProbe()

	var wg sync.WaitGroup
	workers := 40
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for ch := range jobs {
				if probeCtx.Err() != nil {
					return
				}
				res := ProbeStreamDeep(probeCtx, probeClient, ch.StreamURL, DefaultBrowserOrigin)
				mu.Lock()
				probedCount++
				if res.OK && len(verified) < targetCount {
					ch.LatencyMs = res.LatencyMs
					verified = append(verified, ch)
					if len(verified) >= targetCount {
						cancelProbe()
					}
				}
				mu.Unlock()
			}
		}()
	}
	wg.Wait()

	sort.SliceStable(verified, func(i, j int) bool {
		return priorityScore(verified[i]) > priorityScore(verified[j])
	})

	if err := os.MkdirAll(filepath.Dir(outPath), 0o755); err != nil {
		return nil, err
	}
	tmpPath := outPath + ".tmp"
	f, err := os.Create(tmpPath)
	if err != nil {
		return nil, err
	}
	if err := WriteM3U(f, verified); err != nil {
		f.Close()
		_ = os.Remove(tmpPath)
		return nil, err
	}
	if err := f.Close(); err != nil {
		return nil, err
	}
	if err := os.Rename(tmpPath, outPath); err != nil {
		return nil, err
	}

	return &ValidationSummary{
		TotalParsed: len(parsed),
		Probed:      probedCount,
		Verified:    len(verified),
		OutputFile:  outPath,
	}, nil
}
