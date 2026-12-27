package animeengine

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"streamflix-api/internal/cache"
)

const (
	catalogTTL = 5 * time.Minute
	detailsTTL = 15 * time.Minute
	streamTTL  = 2 * time.Minute
	userAgent  = "Mozilla/5.0 (Linux; Android 13; Android TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)

type FetchFunc func(ctx context.Context, targetURL string, headers map[string]string) (string, error)
type ProbeFunc func(ctx context.Context, targetURL string) bool

type Engine struct {
	fetcher       FetchFunc
	prober        ProbeFunc
	cache         cache.Store
	customFetcher bool
	mu            sync.Mutex
}

var animeIPv4Transport = &http.Transport{
	Proxy: http.ProxyFromEnvironment,
	DialContext: func(ctx context.Context, _ string, addr string) (net.Conn, error) {
		return (&net.Dialer{Timeout: 8 * time.Second, KeepAlive: 30 * time.Second}).DialContext(ctx, "tcp4", addr)
	},
	TLSHandshakeTimeout: 8 * time.Second,
}

func NewEngine(store cache.Store, fetcher FetchFunc) *Engine {
	prober := alwaysAliveProbe
	customFetcher := true
	if fetcher == nil {
		fetcher = defaultHTTPGet
		prober = defaultHTTPProbeAlive
		customFetcher = false
	}
	return &Engine{
		fetcher:       fetcher,
		prober:        prober,
		cache:         store,
		customFetcher: customFetcher,
	}
}

func alwaysAliveProbe(ctx context.Context, targetURL string) bool {
	return true
}

// IsEmbedHTMLPlayable validates HTTP headers and HTML body snippets from embed hosts
// to reject 403/404s, parked domains, JS/meta redirectors, adult spam pages, and empty HTML
// pages that lack any video player or media stream indicator.
func IsEmbedHTMLPlayable(statusCode int, contentType, xfo, csp, body string) bool {
	if statusCode < 200 || statusCode >= 400 {
		return false
	}
	lowerXFO := strings.ToLower(xfo)
	if strings.Contains(lowerXFO, "deny") || strings.Contains(lowerXFO, "sameorigin") {
		return false
	}
	lowerCSP := strings.ToLower(csp)
	if strings.Contains(lowerCSP, "frame-ancestors 'none'") || strings.Contains(lowerCSP, "frame-ancestors 'self'") {
		return false
	}

	snippet := strings.ToLower(body)
	if len(snippet) > 32768 {
		snippet = snippet[:32768]
	}

	for _, deadMarker := range []string{
		"file was deleted",
		"video not found",
		"file not found",
		"no longer available",
		"file has been removed",
		"error_nofile",
		"404 not found",
		"access denied",
		"<title>redirecting",
		"window.location.replace(",
		`http-equiv="refresh"`,
		"http-equiv='refresh'",
		"domain is for sale",
		"sedoparking",
		"parkingcrew",
		"bodis.com",
		"afternic",
		"hugedomains",
		"dan.com",
		"pornhub",
		"xvideos",
		"xnxx",
		"chaturbate",
		"stripchat",
		"bongacams",
		"livejasmin",
		"cam4",
		"onlyfans",
		"adult content",
		"18+",
		"porn",
		"xxx",
		"casino",
		"betting",
	} {
		if strings.Contains(snippet, deadMarker) {
			return false
		}
	}

	ctLower := strings.ToLower(contentType)
	trimmed := strings.TrimSpace(snippet)
	isHTML := strings.Contains(ctLower, "text/html") || strings.HasPrefix(trimmed, "<")
	if !isHTML {
		return true
	}

	for _, playerMarker := range []string{
		"<video",
		"<source",
		"jwplayer",
		"videojs",
		"plyr",
		"clappr",
		"artplayer",
		"dplayer",
		"hls.js",
		".m3u8",
		".mp4",
		"eval(function(p,a,c,k,e,d)",
		"sources:",
		"file:",
	} {
		if strings.Contains(snippet, playerMarker) {
			return true
		}
	}
	return false
}

func isTrustedAdFreeEmbedHost(lower string) bool {
	for _, host := range []string{
		"geo.dailymotion.com",
		"dailymotion.com",
		"megaplay.buzz",
		"youtube-nocookie.com",
		"youtube.com",
		"ok.ru",
		"rumble.com",
		"vk.com",
		"vkvideo.ru",
		"drive.google.com",
	} {
		if strings.Contains(lower, host) {
			return true
		}
	}
	return false
}

func defaultHTTPProbeAlive(ctx context.Context, targetURL string) bool {
	lower := strings.ToLower(strings.TrimSpace(targetURL))
	if !IsAllowedEmbedHost(lower) {
		return false
	}
	if isTrustedAdFreeEmbedHost(lower) {
		return true
	}
	pCtx, cancel := context.WithTimeout(ctx, 3200*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(pCtx, http.MethodGet, targetURL, nil)
	if err != nil {
		return false
	}
	req.Header.Set("User-Agent", userAgent)
	client := &http.Client{Timeout: 3200 * time.Millisecond, Transport: animeIPv4Transport}
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	snippetBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 32768))
	return IsEmbedHTMLPlayable(
		resp.StatusCode,
		resp.Header.Get("Content-Type"),
		resp.Header.Get("X-Frame-Options"),
		resp.Header.Get("Content-Security-Policy"),
		string(snippetBytes),
	)
}

func defaultHTTPGet(ctx context.Context, targetURL string, headers map[string]string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
	req.Header.Set("Accept-Language", "en-US,en;q=0.9")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	client := &http.Client{Timeout: 10 * time.Second, Transport: animeIPv4Transport}
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("HTTP %d for %s", resp.StatusCode, targetURL)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return "", err
	}
	return string(body), nil
}

func (e *Engine) safeFetch(ctx context.Context, targetURL string, headers map[string]string) string {
	body, err := e.fetcher(ctx, targetURL, headers)
	if err != nil {
		log.Printf("[animeengine] fetch failed for %s: %v", targetURL, err)
		return ""
	}
	return body
}

func (e *Engine) LoadCatalog(ctx context.Context, forceRefresh bool) CatalogResponse {
	const cacheKey = "animeengine:catalog:v2"
	if !forceRefresh {
		if raw, ok := e.cache.Get(ctx, cacheKey); ok {
			var cached CatalogResponse
			if json.Unmarshal([]byte(raw), &cached) == nil && cached.Ok {
				return cached
			}
		}
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	if !forceRefresh {
		if raw, ok := e.cache.Get(ctx, cacheKey); ok {
			var cached CatalogResponse
			if json.Unmarshal([]byte(raw), &cached) == nil && cached.Ok {
				return cached
			}
		}
	}

	var ahPopularHTML, ahNewHTML, ahMoviesHTML string
	var ldRecentHTML, ldPopularHTML, ldMoviesHTML string
	var haHomeJSON string
	var wg sync.WaitGroup

	fetchInto := func(dst *string, target string, headers map[string]string) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			fCtx, cancel := context.WithTimeout(ctx, 11*time.Second)
			defer cancel()
			*dst = e.safeFetch(fCtx, target, headers)
		}()
	}

	fetchInto(&ahPopularHTML, AHBase+"popular.php", nil)
	fetchInto(&ahNewHTML, AHBase+"new.php", nil)
	fetchInto(&ahMoviesHTML, AHBase+"tags.php?tag=Movie", nil)
	fetchInto(&ldRecentHTML, AXBase+"anime/?status=&type=&order=update", nil)
	fetchInto(&ldPopularHTML, AXBase+"anime/?status=&type=&order=popular", nil)
	fetchInto(&ldMoviesHTML, AXBase+"anime/?status=&type=Movie&order=update", nil)
	fetchInto(&haHomeJSON, HiAnimeAPIBase+"/home", hiAnimeHeaders())
	wg.Wait()

	ahBanners := make(map[string]string)
	for k, v := range ParseAnimeHeavenBanners(ahPopularHTML) {
		ahBanners[k] = v
	}
	for k, v := range ParseAnimeHeavenBanners(ahNewHTML) {
		ahBanners[k] = v
	}

	ahRecentList := ParseAnimeHeavenChart(ahNewHTML, true, ahBanners)
	ahPopularList := ParseAnimeHeavenChart(ahPopularHTML, false, ahBanners)
	ahCombined := DedupeByID(InterleaveTwo(ahPopularList, ahRecentList))

	haSeries, haMovies := ParseHiAnimeHomeCatalog(haHomeJSON)
	e.indexHiAnimeHomeAndPages(ctx, haHomeJSON)
	if len(haSeries) > 0 {
		ahCombined = DedupeByID(InterleaveTwo(ahCombined, haSeries))
	}

	ldRecentList := ParseAnimeXinListings(ldRecentHTML, "series", false)
	ldPopularList := ParseAnimeXinListings(ldPopularHTML, "series", true)
	ldCombined := DedupeByID(InterleaveTwo(ldRecentList, ldPopularList))

	series := MergeAndInterleave(ahCombined, ldCombined, 45)

	ahMovies := ParseAnimeHeavenGrid(ahMoviesHTML, "movie")
	if len(haMovies) > 0 {
		ahMovies = DedupeByID(InterleaveTwo(ahMovies, haMovies))
	}
	ldMovies := ParseAnimeXinListings(ldMoviesHTML, "movie", true)
	movies := MergeAndInterleave(ahMovies, ldMovies, 30)

	if len(series) == 0 && len(movies) == 0 {
		return CatalogResponse{Ok: false, Error: "Unable to reach live anime/donghua providers"}
	}

	resp := CatalogResponse{Ok: true, Series: series, Movies: movies}
	if b, err := json.Marshal(resp); err == nil {
		e.cache.Set(ctx, cacheKey, string(b), catalogTTL)
	}
	return resp
}

func (e *Engine) SearchCatalog(ctx context.Context, query string) SearchResponse {
	trimmed := strings.TrimSpace(query)
	if len(trimmed) < 2 {
		return SearchResponse{Ok: true, Query: trimmed, Items: []CatalogItem{}}
	}
	encoded := url.QueryEscape(trimmed)
	var ahItems, ldItems, haItems []CatalogItem
	var wg sync.WaitGroup

	wg.Add(3)
	go func() {
		defer wg.Done()
		fCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		if htmlBody := e.safeFetch(fCtx, AHBase+"search.php?s="+encoded, nil); htmlBody != "" {
			ahItems = ParseAnimeHeavenGrid(htmlBody, "")
		}
	}()
	go func() {
		defer wg.Done()
		fCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		if htmlBody := e.safeFetch(fCtx, AXBase+"?s="+encoded, map[string]string{"Referer": AXBase}); htmlBody != "" {
			ldItems = ParseAnimeXinListings(htmlBody, "auto", false)
		}
	}()
	go func() {
		defer wg.Done()
		fCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		haItems = e.searchHiAnimeCatalog(fCtx, trimmed)
	}()
	wg.Wait()

	animeCombined := ahItems
	if len(haItems) > 0 {
		animeCombined = DedupeByID(InterleaveTwo(ahItems, haItems))
	}
	merged := MergeAndInterleave(animeCombined, ldItems, 35)
	return SearchResponse{Ok: true, Query: trimmed, Items: merged}
}

func (e *Engine) LoadShowDetails(ctx context.Context, provider, detailURL string) (*ShowDetails, error) {
	if !IsValidDetailURL(provider, detailURL) {
		return nil, fmt.Errorf("invalid show detail URL")
	}
	cacheKey := fmt.Sprintf("animeengine:details:v4:%s|%s", provider, detailURL)
	if raw, ok := e.cache.Get(ctx, cacheKey); ok {
		var d ShowDetails
		if json.Unmarshal([]byte(raw), &d) == nil && d.ID != "" {
			return &d, nil
		}
	}

	if provider == ProviderHA {
		detailsPtr, err := e.loadHiAnimeShowDetails(ctx, detailURL)
		if err != nil {
			return nil, err
		}
		if b, err := json.Marshal(detailsPtr); err == nil {
			e.cache.Set(ctx, cacheKey, string(b), detailsTTL)
		}
		return detailsPtr, nil
	}

	htmlBody := e.safeFetch(ctx, detailURL, nil)
	if htmlBody == "" {
		return nil, fmt.Errorf("failed to load show details")
	}

	var details ShowDetails
	switch provider {
	case ProviderAH:
		details = ParseAnimeHeavenDetails(detailURL, htmlBody)
	case ProviderLD:
		details = ParseLuciferDetails(detailURL, htmlBody)
	case ProviderAX:
		details = ParseAnimeXinDetails(detailURL, htmlBody)
	default:
		return nil, fmt.Errorf("unsupported provider")
	}

	if b, err := json.Marshal(details); err == nil {
		e.cache.Set(ctx, cacheKey, string(b), detailsTTL)
	}
	return &details, nil
}

func (e *Engine) ResolveEpisodeStream(ctx context.Context, provider, episodeTarget, refererURL string) (*StreamResolution, error) {
	return e.ResolveEpisodeStreamWithSecret(ctx, provider, episodeTarget, refererURL, "")
}

func (e *Engine) ResolveEpisodeStreamWithSecret(ctx context.Context, provider, episodeTarget, refererURL, proxySecret string) (*StreamResolution, error) {
	return e.ResolveEpisodeStreamDetailed(ctx, provider, episodeTarget, refererURL, "", 0, 0, "", proxySecret)
}

// ResolveEpisodeStreamDetailed resolves an episode stream and automatically falls back across clean providers
// (AnimeGG / LuciferDonghua) when primary AnimeHeaven gate.php serves a 3-second datacenter decoy clip.
func (e *Engine) ResolveEpisodeStreamDetailed(ctx context.Context, provider, episodeTarget, refererURL, showTitle string, seasonNum, epNum int, epTitle, proxySecret string) (*StreamResolution, error) {
	if !IsValidEpisodeTarget(provider, episodeTarget) {
		return nil, fmt.Errorf("invalid episode target")
	}
	cachePrefix := "animeengine:stream:v8:"
	if proxySecret == "" {
		cachePrefix = "animeengine:stream:v8_raw:"
	}
	cacheKey := fmt.Sprintf("%s%s|%s", cachePrefix, provider, episodeTarget)
	if raw, ok := e.cache.Get(ctx, cacheKey); ok {
		var s StreamResolution
		if json.Unmarshal([]byte(raw), &s) == nil && len(s.URLs) > 0 {
			return &s, nil
		}
	}

	var res *StreamResolution
	switch provider {
	case ProviderAH:
		safeRef := AHBase
		if IsValidDetailURL(ProviderAH, refererURL) {
			safeRef = refererURL
		}
		htmlBody := e.safeFetch(ctx, AHBase+"gate.php", map[string]string{
			"Cookie":  "key=" + episodeTarget,
			"Referer": safeRef,
		})
		if htmlBody != "" {
			parsed := ParseAnimeHeavenGateStreamsForKey(htmlBody, episodeTarget)
			if len(parsed.URLs) > 0 {
				res = &parsed
			}
		}
		if res == nil || len(res.URLs) == 0 {
			titleQuery := strings.TrimSpace(showTitle)
			jpTitle := ""
			resolvedEp := epNum
			if titleQuery == "" || resolvedEp <= 0 {
				scrapedTitle, scrapedEp, scrapedJP := e.hydrateAnimeHeavenEpisodeMeta(ctx, episodeTarget, safeRef)
				if titleQuery == "" {
					titleQuery = scrapedTitle
				}
				if jpTitle == "" {
					jpTitle = scrapedJP
				}
				if resolvedEp <= 0 {
					resolvedEp = scrapedEp
				}
			}
			if resolvedEp <= 0 && epTitle != "" {
				resolvedEp = parseFirstInt(epTitle, 1)
			}
			if resolvedEp <= 0 {
				resolvedEp = 1
			}
			if seasonNum <= 0 && (titleQuery != "" || epTitle != "") {
				seasonNum = InferSeasonInfo(titleQuery, epTitle, 1).Season
			}
			if titleQuery != "" {
				res = e.resolveAnimeGGFallback(ctx, titleQuery, seasonNum, resolvedEp, proxySecret)
				if res == nil || len(res.URLs) == 0 {
					if jpTitle == "" {
						_, _, jpTitle = e.hydrateAnimeHeavenEpisodeMeta(ctx, episodeTarget, safeRef)
					}
					res = e.resolveHiAnimeFallback(ctx, titleQuery, jpTitle, seasonNum, resolvedEp, proxySecret)
				}
				if res == nil || len(res.URLs) == 0 {
					res = e.resolveAniListFallback(ctx, titleQuery, jpTitle, seasonNum, resolvedEp, proxySecret)
				}
				if res == nil || len(res.URLs) == 0 {
					res = e.resolveAnimeXinCrossSearch(ctx, titleQuery, resolvedEp, proxySecret)
				}
				if res == nil || len(res.URLs) == 0 {
					res = e.resolveLuciferCrossSearch(ctx, titleQuery, resolvedEp, proxySecret)
				}
			}
		}
	case ProviderHA:
		res = e.resolveHiAnimeEpisodeURLs(ctx, episodeTarget, showTitle, seasonNum, epNum, proxySecret)
	case ProviderAX:
		res = e.resolveAnimeXinWithMirrors(ctx, episodeTarget, proxySecret)
		if (res == nil || len(res.URLs) == 0) && strings.TrimSpace(showTitle) != "" {
			resolvedEp := epNum
			if resolvedEp <= 0 && epTitle != "" {
				resolvedEp = parseFirstInt(epTitle, 1)
			}
			if resolvedEp <= 0 {
				resolvedEp = 1
			}
			resolvedSeason := seasonNum
			if resolvedSeason <= 0 {
				resolvedSeason = InferSeasonInfo(showTitle, epTitle, 1).Season
			}
			res = e.resolveLuciferCrossSearch(ctx, showTitle, resolvedEp, proxySecret)
			if res == nil || len(res.URLs) == 0 {
				res = e.resolveHiAnimeFallback(ctx, showTitle, "", resolvedSeason, resolvedEp, proxySecret)
			}
			if res == nil || len(res.URLs) == 0 {
				res = e.resolveAniListFallback(ctx, showTitle, "", resolvedSeason, resolvedEp, proxySecret)
			}
			if res == nil || len(res.URLs) == 0 {
				res = e.resolveAnimeGGFallback(ctx, showTitle, resolvedSeason, resolvedEp, proxySecret)
			}
		}
	case ProviderLD:
		res = e.resolveLuciferWithMirrors(ctx, episodeTarget, proxySecret)
		if (res == nil || len(res.URLs) == 0) && strings.TrimSpace(showTitle) != "" {
			resolvedEp := epNum
			if resolvedEp <= 0 && epTitle != "" {
				resolvedEp = parseFirstInt(epTitle, 1)
			}
			if resolvedEp <= 0 {
				resolvedEp = 1
			}
			resolvedSeason := seasonNum
			if resolvedSeason <= 0 {
				resolvedSeason = InferSeasonInfo(showTitle, epTitle, 1).Season
			}
			res = e.resolveAnimeXinCrossSearch(ctx, showTitle, resolvedEp, proxySecret)
			if res == nil || len(res.URLs) == 0 {
				res = e.resolveHiAnimeFallback(ctx, showTitle, "", resolvedSeason, resolvedEp, proxySecret)
			}
			if res == nil || len(res.URLs) == 0 {
				res = e.resolveAniListFallback(ctx, showTitle, "", resolvedSeason, resolvedEp, proxySecret)
			}
			if res == nil || len(res.URLs) == 0 {
				res = e.resolveAnimeGGFallback(ctx, showTitle, resolvedSeason, resolvedEp, proxySecret)
			}
		}
	default:
		return nil, fmt.Errorf("unsupported provider")
	}

	if res == nil || len(res.URLs) == 0 {
		return nil, fmt.Errorf("no playable stream found for episode")
	}

	if b, err := json.Marshal(res); err == nil {
		e.cache.Set(ctx, cacheKey, string(b), streamTTL)
	}
	return res, nil
}

func embedHostPriority(rawURL string) int {
	lower := strings.ToLower(rawURL)
	switch {
	case strings.Contains(lower, "geo.dailymotion.com") || strings.Contains(lower, "dailymotion.com"):
		return 0
	case strings.Contains(lower, "rumble.com") ||
		strings.Contains(lower, "ok.ru") ||
		strings.Contains(lower, "youtube.com") ||
		strings.Contains(lower, "vimeo.com") ||
		strings.Contains(lower, "mp4upload"):
		return 1
	case strings.Contains(lower, "filelions") ||
		strings.Contains(lower, "vidhide") ||
		strings.Contains(lower, "dood") ||
		strings.Contains(lower, "mixdrop"):
		return 3
	default:
		return 2
	}
}

func (e *Engine) resolveLuciferWithMirrors(ctx context.Context, episodeURL string, proxySecret string) *StreamResolution {
	primaryHTML := e.safeFetch(ctx, episodeURL, map[string]string{"Referer": LDBase})
	if primaryHTML == "" {
		return nil
	}
	primary, mirrors := ParseLuciferEpisodeStream(primaryHTML)

	bestDuration := 0
	if primary != nil && primary.DurationSec > 0 {
		bestDuration = primary.DurationSec
	}

	normEp := strings.TrimRight(episodeURL, "/")
	var extraMirrorURLs []string
	seenMirrors := map[string]bool{normEp: true, normEp + "/v/1": true}
	for _, m := range mirrors {
		trimmed := strings.TrimRight(strings.TrimSpace(m), "/")
		if trimmed == "" || seenMirrors[trimmed] || !IsValidEpisodeTarget(ProviderLD, m) {
			continue
		}
		seenMirrors[trimmed] = true
		extraMirrorURLs = append(extraMirrorURLs, m)
		if len(extraMirrorURLs) >= 3 {
			break
		}
	}

	mirrorResults := make([]*StreamResolution, len(extraMirrorURLs))
	if len(extraMirrorURLs) > 0 {
		var wg sync.WaitGroup
		for idx, mirrorURL := range extraMirrorURLs {
			wg.Add(1)
			go func(i int, target string) {
				defer wg.Done()
				fCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
				defer cancel()
				htmlBody := e.safeFetch(fCtx, target, map[string]string{"Referer": episodeURL})
				if htmlBody == "" {
					return
				}
				parsed, _ := ParseLuciferEpisodeStream(htmlBody)
				mirrorResults[i] = parsed
			}(idx, mirrorURL)
		}
		wg.Wait()
	}

	urlSeen := make(map[string]bool)
	var candidates []string
	addCand := func(res *StreamResolution) {
		if res == nil {
			return
		}
		if bestDuration == 0 && res.DurationSec > 0 {
			bestDuration = res.DurationSec
		}
		for _, u := range res.URLs {
			if u != "" && !urlSeen[u] {
				urlSeen[u] = true
				candidates = append(candidates, u)
			}
		}
	}
	addCand(primary)
	for _, mr := range mirrorResults {
		addCand(mr)
	}
	if len(candidates) == 0 {
		return nil
	}

	sort.SliceStable(candidates, func(i, j int) bool {
		return embedHostPriority(candidates[i]) < embedHostPriority(candidates[j])
	})

	resolvedURLs := make([]string, len(candidates))
	alive := make([]bool, len(candidates))
	var probeWg sync.WaitGroup
	for idx, rawURL := range candidates {
		probeWg.Add(1)
		go func(i int, target string) {
			defer probeWg.Done()
			if extracted, handled := e.resolvePopunderHostToDirectOrDrop(ctx, target, proxySecret, 0); handled {
				if extracted != "" {
					resolvedURLs[i] = extracted
					alive[i] = true
				}
				return
			}
			resolvedURLs[i] = target
			alive[i] = e.prober(ctx, target)
		}(idx, rawURL)
	}
	probeWg.Wait()

	finalSeen := make(map[string]bool, len(candidates))
	finalURLs := make([]string, 0, len(candidates))
	for idx := range candidates {
		u := resolvedURLs[idx]
		if alive[idx] && u != "" && !finalSeen[u] {
			finalSeen[u] = true
			finalURLs = append(finalURLs, u)
		}
	}
	if len(finalURLs) == 0 {
		return nil
	}

	primaryType := "iframe"
	if strings.Contains(strings.ToLower(finalURLs[0]), "/api/v1/sports/proxy?") || strings.Contains(strings.ToLower(finalURLs[0]), ".m3u8") {
		primaryType = "hls"
	} else if strings.Contains(strings.ToLower(finalURLs[0]), ".mp4") {
		primaryType = "direct_url"
	}

	return &StreamResolution{
		StreamType:  primaryType,
		URLs:        finalURLs,
		DurationSec: bestDuration,
	}
}

func hasPriorityTag(tags []string, want string) bool {
	for _, t := range tags {
		if t == want {
			return true
		}
	}
	return false
}

func addPriorityTag(tags []string, tag string) []string {
	if tag == "" || hasPriorityTag(tags, tag) {
		return tags
	}
	return append(tags, tag)
}

// ScoreCatalogItem computes freshness-first trending score prioritizing active Popular Today & Latest Release shows.
func ScoreCatalogItem(item CatalogItem, rank int) float64 {
	isPopToday := hasPriorityTag(item.PriorityTags, "popular_today")
	isLatest := hasPriorityTag(item.PriorityTags, "latest_release")
	isNewSeries := hasPriorityTag(item.PriorityTags, "new_series")
	isPopular := hasPriorityTag(item.PriorityTags, "popular")

	var score float64
	switch {
	case isPopToday && isLatest:
		score = 145.0 - float64(rank)*0.4
	case isLatest:
		score = 125.0 - float64(rank)*0.35
	case isPopToday:
		score = 118.0 - float64(rank)*0.35
	case isNewSeries:
		score = 108.0 - float64(rank)*0.25
	case isPopular:
		score = 98.0 - float64(rank)*0.2
	default:
		score = 90.0 - float64(rank)*0.2
	}

	switch item.Provider {
	case ProviderAH:
		score += 12.0
	case ProviderAX:
		score += 11.0
	case ProviderHA:
		score += 10.0
	}
	if item.Type == "series" {
		score += 6.0
	} else {
		if item.ReleaseYear >= 2025 {
			score += 8.0
		} else if item.ReleaseYear > 0 && item.ReleaseYear < 2023 {
			score -= 18.0
		}
	}
	if score < 35.0 {
		score = 35.0
	}
	return score
}

func buildItemBadge(item CatalogItem) string {
	ep := max(item.CurrentEp, item.TotalEps)
	if hasPriorityTag(item.PriorityTags, "popular_today") && ep > 1 {
		return fmt.Sprintf("Popular Today • Ep %d", ep)
	}
	if hasPriorityTag(item.PriorityTags, "latest_release") && ep > 1 {
		return fmt.Sprintf("New • Ep %d", ep)
	}
	if hasPriorityTag(item.PriorityTags, "popular_today") {
		return "Popular Today • HD"
	}
	if item.Type == "movie" {
		if item.ReleaseYear > 0 {
			return fmt.Sprintf("Movie • %d", item.ReleaseYear)
		}
		return "Movie • HD"
	}
	if hasPriorityTag(item.PriorityTags, "popular") {
		return "Popular • HD"
	}
	return firstNonEmpty(item.Badge, "HD • Sub")
}

// harvestDeepCatalog fetches paginated & homepage feeds from AnimeHeaven + LuciferDonghua
// without artificial 40/30 truncation and enriches every item with priority tags & release year.
func (e *Engine) harvestDeepCatalog(ctx context.Context) ([]CatalogItem, int, int, error) {
	var ahPopHTML, ahNewHTML, ahMovHTML, ahHomeHTML string
	var haHomeJSON, haPage1JSON, haPage2JSON string
	var ldHomeHTML string
	var ldUpd1, ldUpd2, ldUpd3 string
	var ldPop1, ldPop2, ldPop3 string
	var ldMovUpd, ldMovPop string

	var wg sync.WaitGroup
	fetchWithHeaders := func(dst *string, target string, headers map[string]string) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			fCtx, cancel := context.WithTimeout(ctx, 13*time.Second)
			defer cancel()
			*dst = e.safeFetch(fCtx, target, headers)
		}()
	}
	fetchInto := func(dst *string, target string) {
		fetchWithHeaders(dst, target, nil)
	}

	fetchInto(&ahPopHTML, AHBase+"popular.php")
	fetchInto(&ahNewHTML, AHBase+"new.php")
	fetchInto(&ahMovHTML, AHBase+"tags.php?tag=Movie")
	fetchInto(&ahHomeHTML, AHBase)

	fetchWithHeaders(&haHomeJSON, HiAnimeAPIBase+"/home", hiAnimeHeaders())
	fetchWithHeaders(&haPage1JSON, HiAnimeAPIBase+"/anime?page=1", hiAnimeHeaders())
	fetchWithHeaders(&haPage2JSON, HiAnimeAPIBase+"/anime?page=2", hiAnimeHeaders())

	fetchWithHeaders(&ldHomeHTML, AXBase, map[string]string{"Referer": AXBase})
	fetchWithHeaders(&ldUpd1, AXBase+"anime/?status=&type=&order=update", map[string]string{"Referer": AXBase})
	fetchWithHeaders(&ldUpd2, AXBase+"anime/?page=2&status=&type=&order=update", map[string]string{"Referer": AXBase})
	fetchWithHeaders(&ldUpd3, AXBase+"anime/?page=3&status=&type=&order=update", map[string]string{"Referer": AXBase})
	fetchWithHeaders(&ldPop1, AXBase+"anime/?status=&type=&order=popular", map[string]string{"Referer": AXBase})
	fetchWithHeaders(&ldPop2, AXBase+"anime/?page=2&status=&type=&order=popular", map[string]string{"Referer": AXBase})
	fetchWithHeaders(&ldPop3, AXBase+"anime/?page=3&status=&type=&order=popular", map[string]string{"Referer": AXBase})
	fetchWithHeaders(&ldMovUpd, AXBase+"anime/?status=&type=Movie&order=update", map[string]string{"Referer": AXBase})
	fetchWithHeaders(&ldMovPop, AXBase+"anime/?status=&type=Movie&order=popular", map[string]string{"Referer": AXBase})
	wg.Wait()

	ahBanners := make(map[string]string)
	for k, v := range ParseAnimeHeavenBanners(ahPopHTML) {
		ahBanners[k] = v
	}
	for k, v := range ParseAnimeHeavenBanners(ahNewHTML) {
		ahBanners[k] = v
	}
	for k, v := range ParseAnimeHeavenBanners(ahHomeHTML) {
		ahBanners[k] = v
	}

	byID := make(map[string]CatalogItem)
	order := make([]string, 0, 256)

	mergeSlice := func(items []CatalogItem, tagForAll string, tagTopN int, topN int, tagTopName string) {
		_ = tagTopN
		for idx, it := range items {
			if it.ReleaseYear == 0 {
				it.ReleaseYear = ParseReleaseYear(it.Title)
			}
			existing, exists := byID[it.ID]
			if !exists {
				existing = it
				order = append(order, it.ID)
			} else {
				if it.CurrentEp > existing.CurrentEp {
					existing.CurrentEp = it.CurrentEp
				}
				if it.TotalEps > existing.TotalEps {
					existing.TotalEps = it.TotalEps
				}
				if existing.Banner == existing.Poster && it.Banner != "" && it.Banner != it.Poster {
					existing.Banner = it.Banner
				}
				if existing.ReleaseYear == 0 && it.ReleaseYear > 0 {
					existing.ReleaseYear = it.ReleaseYear
				}
				if existing.Desc == "" && it.Desc != "" {
					existing.Desc = it.Desc
				}
			}
			if tagForAll != "" {
				existing.PriorityTags = addPriorityTag(existing.PriorityTags, tagForAll)
			}
			if tagTopName != "" && idx < topN {
				existing.PriorityTags = addPriorityTag(existing.PriorityTags, tagTopName)
			}
			byID[it.ID] = existing
		}
	}

	ahNew := ParseAnimeHeavenChart(ahNewHTML, true, ahBanners)
	ahPop := ParseAnimeHeavenChart(ahPopHTML, false, ahBanners)
	ahMov := ParseAnimeHeavenGrid(ahMovHTML, "movie")
	ahHome := ParseAnimeHeavenHome(ahHomeHTML)

	mergeSlice(ahNew, "new_series", 30, 30, "latest_release")
	mergeSlice(ahPop, "popular", 15, 15, "popular_today")
	mergeSlice(ahMov, "top_movies", 0, 0, "")
	mergeSlice(ahHome, "", 0, 0, "")

	// Track existing normalized title+season keys from AnimeHeaven so HiAnime enriches
	// the catalog without adding duplicate cards for identical shows/seasons.
	seenTitleSeason := make(map[string]bool, len(order))
	for _, id := range order {
		it := byID[id]
		if norm := NormalizeTitle(it.Title); norm != "" {
			sn := InferSeasonInfo(it.Title, "", 1).Season
			seenTitleSeason[fmt.Sprintf("%s|%s|%d", it.Type, norm, sn)] = true
		}
	}
	filterUniqueHA := func(items []CatalogItem) []CatalogItem {
		out := make([]CatalogItem, 0, len(items))
		for _, it := range items {
			if norm := NormalizeTitle(it.Title); norm != "" {
				sn := InferSeasonInfo(it.Title, "", 1).Season
				key := fmt.Sprintf("%s|%s|%d", it.Type, norm, sn)
				if seenTitleSeason[key] {
					continue
				}
				seenTitleSeason[key] = true
			}
			out = append(out, it)
		}
		return out
	}
	haHomeSeries, haHomeMovies := ParseHiAnimeHomeCatalog(haHomeJSON)
	e.indexHiAnimeHomeAndPages(ctx, haHomeJSON, haPage1JSON, haPage2JSON)
	haP1 := ParseHiAnimePageCatalog(haPage1JSON)
	haP2 := ParseHiAnimePageCatalog(haPage2JSON)
	mergeSlice(filterUniqueHA(haHomeSeries), "new_series", 15, 10, "popular_today")
	mergeSlice(filterUniqueHA(haHomeMovies), "top_movies", 0, 0, "")
	mergeSlice(filterUniqueHA(haP1), "", 0, 0, "")
	mergeSlice(filterUniqueHA(haP2), "", 0, 0, "")

	ldUpd1List := ParseAnimeXinListings(ldUpd1, "series", false)
	ldUpd2List := ParseAnimeXinListings(ldUpd2, "series", false)
	ldUpd3List := ParseAnimeXinListings(ldUpd3, "series", false)
	ldPop1List := ParseAnimeXinListings(ldPop1, "series", true)
	ldPop2List := ParseAnimeXinListings(ldPop2, "series", true)
	ldPop3List := ParseAnimeXinListings(ldPop3, "series", true)
	ldMovUpdList := ParseAnimeXinListings(ldMovUpd, "movie", false)
	ldMovPopList := ParseAnimeXinListings(ldMovPop, "movie", true)

	mergeSlice(ldUpd1List, "latest_release", 0, 0, "")
	mergeSlice(ldUpd1List, "new_series", 0, 0, "")
	mergeSlice(ldUpd2List, "new_series", 0, 0, "")
	mergeSlice(ldUpd3List, "", 0, 0, "")
	mergeSlice(ldPop1List, "popular", 10, 10, "popular_today")
	mergeSlice(ldPop2List, "popular", 0, 0, "")
	mergeSlice(ldPop3List, "popular", 0, 0, "")
	mergeSlice(ldMovUpdList, "top_movies", 10, 10, "latest_release")
	mergeSlice(ldMovPopList, "top_movies", 0, 0, "")

	// Overlay exact homepage "Popular Today" and "Latest Release" episode hits from AnimeXin
	popHits, latestHits := ParseAnimeXinHomepageSections(ldHomeHTML)
	ldByNorm := make(map[string]string)
	for _, id := range order {
		it := byID[id]
		if it.Provider == ProviderAX || it.Provider == ProviderLD {
			if n := NormalizeTitle(it.Title); n != "" {
				ldByNorm[n] = id
			}
		}
	}
	applyLDHits := func(hits []LuciferSectionHit, tag string) {
		for hitIdx, hit := range hits {
			id, ok := ldByNorm[hit.NormalizedTitle]
			if !ok {
				for normK, candID := range ldByNorm {
					if byID[candID].Type == "movie" {
						continue
					}
					if len(hit.NormalizedTitle) >= 6 && strings.Contains(normK, hit.NormalizedTitle) &&
						InferSeasonInfo(normK, "", 1).Season == InferSeasonInfo(hit.NormalizedTitle, "", 1).Season {
						id = candID
						ok = true
						break
					}
				}
			}
			if !ok {
				continue
			}
			it := byID[id]
			if it.Type == "movie" {
				continue
			}
			it.PriorityTags = addPriorityTag(it.PriorityTags, tag)
			if it.SectionRank == 0 || hitIdx+1 < it.SectionRank {
				it.SectionRank = hitIdx + 1
			}
			if hit.EpisodeNum > it.CurrentEp {
				it.CurrentEp = hit.EpisodeNum
			}
			if hit.EpisodeNum > it.TotalEps {
				it.TotalEps = hit.EpisodeNum
			}
			if hit.EpisodeURL != "" && it.LatestEpisodeURL == "" {
				it.LatestEpisodeURL = hit.EpisodeURL
			}
			byID[id] = it
		}
	}
	applyLDHits(popHits, "popular_today")
	applyLDHits(latestHits, "latest_release")

	if len(order) == 0 {
		return nil, 0, 0, fmt.Errorf("unable to reach live anime/donghua providers")
	}

	out := make([]CatalogItem, 0, len(order))
	ahCount, ldCount := 0, 0
	for _, id := range order {
		it := byID[id]
		if it.PriorityTags == nil {
			it.PriorityTags = []string{}
		}
		if it.Provider == ProviderAH {
			ahCount++
		} else if it.Provider == ProviderAX || it.Provider == ProviderLD {
			ldCount++
		}
		out = append(out, it)
	}
	return out, ahCount, ldCount, nil
}

// SyncCatalogDeep harvests paginated AnimeHeaven + LuciferDonghua feeds, updates priority scores & tags,
// and resolves latest episode iframes/links into Postgres media_sources automatically.
func (e *Engine) SyncCatalogDeep(ctx context.Context, pool *pgxpool.Pool, forceRefresh bool) (*SyncResult, error) {
	if forceRefresh {
		e.cache.DeletePrefix(ctx, "animeengine:catalog:")
	}

	all, ahCount, _, err := e.harvestDeepCatalog(ctx)
	if err != nil {
		return nil, err
	}

	_, _ = pool.Exec(ctx, `
		UPDATE media_items
		SET priority_tags = '{}',
		    trending_score = LEAST(trending_score, 82)
		WHERE provider IN ('ah', 'ld', 'ha', 'ax')
	`)
	_, _ = pool.Exec(ctx, `
		UPDATE media_items
		SET trending_score = LEAST(trending_score, 60)
		WHERE provider = 'ld'
	`)

	// Read previous latest_episode to detect newly released episodes
	prevEps := make(map[string]int)
	if rows, qErr := pool.Query(ctx, `SELECT id, COALESCE(latest_episode, episodes_count) FROM media_items WHERE origin = 'anime'`); qErr == nil {
		for rows.Next() {
			var id string
			var ep int
			if rows.Scan(&id, &ep) == nil {
				prevEps[id] = ep
			}
		}
		rows.Close()
	}

	type indexedItem struct {
		item  CatalogItem
		score float64
		isNew bool
	}
	ranked := make([]indexedItem, 0, len(all))
	providerIdx := make(map[string]int)
	for _, it := range all {
		provRank := providerIdx[it.Provider]
		providerIdx[it.Provider] = provRank + 1
		scoreRank := provRank
		if it.SectionRank > 0 {
			scoreRank = it.SectionRank - 1
		}
		sc := ScoreCatalogItem(it, scoreRank)
		it.Badge = buildItemBadge(it)
		epNow := max(it.CurrentEp, it.TotalEps)
		isNew := false
		if prev, seen := prevEps[it.ID]; !seen || epNow > prev {
			isNew = true
			e.cache.DeletePrefix(ctx, fmt.Sprintf("animeengine:details:v4:%s|%s", it.Provider, it.DetailURL))
		}
		ranked = append(ranked, indexedItem{item: it, score: sc, isNew: isNew})
	}
	sort.SliceStable(ranked, func(i, j int) bool {
		return ranked[i].score > ranked[j].score
	})

	result := &SyncResult{
		AHCount: ahCount,
		LDCount: providerIdx[ProviderLD],
		AXCount: providerIdx[ProviderAX],
		HACount: providerIdx[ProviderHA],
	}
	var sourceTargets []CatalogItem

	for _, entry := range ranked {
		item := entry.item
		category := "anime"
		format := "series"
		itemType := "Anime"
		if strings.Contains(strings.ToLower(item.Genre), "donghua") || item.Provider == ProviderLD || item.Provider == ProviderAX {
			itemType = "Donghua"
		}
		if item.Type == "movie" || LooksLikeMovieTitle(item.Title) {
			category = "movies"
			format = "movie"
		}
		genres := []string{"Anime", "Action"}
		if itemType == "Donghua" {
			genres = []string{"Donghua", "Fantasy", "Action"}
		} else if hasPriorityTag(item.PriorityTags, "latest_release") {
			genres = []string{"Anime", "Dark Fantasy", "Action"}
		}
		studioName := "AnimeHeaven"
		switch item.Provider {
		case ProviderAX:
			studioName = "AnimeXin"
		case ProviderLD:
			studioName = "LuciferDonghua"
		case ProviderHA:
			studioName = "HiAnime"
		}
		eps := max(1, max(item.CurrentEp, item.TotalEps))
		if format == "movie" {
			eps = 1
		}
		showSeasonInfo := InferSeasonInfo(item.Title, "", 1)
		seasonsCount := max(1, showSeasonInfo.Season)
		if format == "movie" {
			seasonsCount = 1
		} else if strings.Contains(strings.ToLower(item.Title), "season 2 & 3") || strings.Contains(strings.ToLower(item.Title), "season 2&3") {
			seasonsCount = max(seasonsCount, 3)
		}
		yr := item.ReleaseYear
		if yr == 0 && (hasPriorityTag(item.PriorityTags, "popular_today") || hasPriorityTag(item.PriorityTags, "latest_release") || hasPriorityTag(item.PriorityTags, "new_series")) {
			yr = 2025
		}

		_, err := pool.Exec(ctx, `
			INSERT INTO media_items (
				id, title, normalized_title, type, category, format, origin, provider, detail_url,
				badge, genres, rating, year, seasons_count, episodes_count, duration,
				studio, quality, description, poster_url, backdrop_url, trending_score,
				priority_tags, latest_episode, latest_release_at, updated_at
			) VALUES (
				$1,$2,$3,$4,$5,$6,'anime',$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'HD',$17,$18,$19,$20,
				$21,$14,NOW(),NOW()
			)
			ON CONFLICT (id) DO UPDATE SET
				title = EXCLUDED.title,
				normalized_title = EXCLUDED.normalized_title,
				detail_url = EXCLUDED.detail_url,
				badge = EXCLUDED.badge,
				genres = EXCLUDED.genres,
				studio = EXCLUDED.studio,
				year = CASE WHEN EXCLUDED.year > 0 THEN EXCLUDED.year ELSE media_items.year END,
				seasons_count = GREATEST(media_items.seasons_count, EXCLUDED.seasons_count),
				episodes_count = CASE
					WHEN EXCLUDED.format = 'movie' THEN 1
					WHEN EXCLUDED.provider IN ('ah', 'ld', 'ha', 'ax') AND EXCLUDED.episodes_count > 1 THEN EXCLUDED.episodes_count
					ELSE GREATEST(media_items.episodes_count, EXCLUDED.episodes_count)
				END,
				latest_episode = CASE WHEN EXCLUDED.format = 'movie' THEN 1 ELSE GREATEST(media_items.latest_episode, EXCLUDED.latest_episode) END,
				priority_tags = EXCLUDED.priority_tags,
				trending_score = EXCLUDED.trending_score,
				poster_url = CASE WHEN EXCLUDED.poster_url <> '' THEN EXCLUDED.poster_url ELSE media_items.poster_url END,
				backdrop_url = CASE WHEN EXCLUDED.backdrop_url <> '' THEN EXCLUDED.backdrop_url ELSE media_items.backdrop_url END,
				latest_release_at = CASE
					WHEN EXCLUDED.latest_episode > media_items.latest_episode
					  OR 'latest_release' = ANY(EXCLUDED.priority_tags)
					THEN NOW()
					ELSE COALESCE(media_items.latest_release_at, NOW())
				END,
				updated_at = NOW()
		`,
			item.ID, item.Title, NormalizeTitle(item.Title), itemType, category, format,
			item.Provider, item.DetailURL, item.Badge, genres, item.Rating, yr, seasonsCount, eps, item.Duration,
			studioName, item.Desc, item.Poster, item.Banner, entry.score, item.PriorityTags,
		)
		if err != nil {
			continue
		}
		if showSeasonInfo.Season > 1 && format != "movie" {
			_, _ = pool.Exec(ctx, `
				UPDATE media_sources SET season = $2
				WHERE media_item_id = $1 AND season = 1
				  AND NOT EXISTS (
					SELECT 1 FROM media_sources s2
					WHERE s2.media_item_id = $1 AND s2.season = $2 AND s2.episode = media_sources.episode AND s2.url = media_sources.url
				  )
			`, item.ID, showSeasonInfo.Season)
		}
		result.TotalSynced++
		if entry.isNew {
			result.NewEpisodesDetected++
		}
		if entry.isNew || hasPriorityTag(item.PriorityTags, "popular_today") || hasPriorityTag(item.PriorityTags, "latest_release") {
			sourceTargets = append(sourceTargets, item)
		}
	}

	if len(sourceTargets) > 0 {
		result.SourcesUpdated = e.SyncLatestEpisodeSources(ctx, pool, sourceTargets, 16)
	}
	// Deactivate any previously synced AnimeHeaven decoy 3-second redirect rows in DB.
	_, _ = pool.Exec(ctx, `
		UPDATE media_sources
		SET is_active = FALSE, last_error = 'animeheaven_decoy_pruned'
		WHERE is_active = TRUE
		  AND url LIKE '%.animeheaven.me/video.mp4?%3c8cd9cc129bd13fc7407fa81220%'
	`)
	e.cache.DeletePrefix(ctx, "catalog:")
	return result, nil
}

// SyncLatestEpisodeSources resolves playable stream/iframe links for newly detected or top-priority shows
// and stores them into Postgres media_sources so every release has a ready playable source in DB.
func (e *Engine) SyncLatestEpisodeSources(ctx context.Context, pool *pgxpool.Pool, targets []CatalogItem, maxItems int) int {
	if maxItems <= 0 {
		maxItems = 16
	}
	var filtered []CatalogItem
	for _, it := range targets {
		// AnimeHeaven video.mp4 tokens are ephemeral and bulk gate.php scraping triggers IP honeypots.
		if it.Provider == ProviderAH {
			continue
		}
		ep := max(1, max(it.CurrentEp, it.TotalEps))
		var exists bool
		_ = pool.QueryRow(ctx, `
			SELECT EXISTS(
				SELECT 1 FROM media_sources
				WHERE media_item_id = $1 AND episode = $2 AND is_active = TRUE
			)
		`, it.ID, ep).Scan(&exists)
		if exists {
			continue
		}
		filtered = append(filtered, it)
		if len(filtered) >= maxItems {
			break
		}
	}
	if len(filtered) == 0 {
		return 0
	}

	type resolvedSource struct {
		mediaID    string
		seasonNum  int
		epNum      int
		epTitle    string
		sourceType string
		urls       []string
	}
	jobs := make(chan CatalogItem, len(filtered))
	results := make(chan resolvedSource, len(filtered))
	for _, t := range filtered {
		jobs <- t
	}
	close(jobs)

	var wg sync.WaitGroup
	workers := 4
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for it := range jobs {
				if ctx.Err() != nil {
					return
				}
				epNum := max(1, max(it.CurrentEp, it.TotalEps))
				epSeason := InferSeasonInfo(it.Title, "", 1).Season
				epTitle := fmt.Sprintf("Episode %d", epNum)
				var stream *StreamResolution
				var err error

				if (it.Provider == ProviderLD || it.Provider == ProviderAX) && it.LatestEpisodeURL != "" && IsValidEpisodeTarget(it.Provider, it.LatestEpisodeURL) {
					stream, err = e.ResolveEpisodeStream(ctx, it.Provider, it.LatestEpisodeURL, it.DetailURL)
				} else if it.DetailURL != "" {
					details, dErr := e.LoadShowDetails(ctx, it.Provider, it.DetailURL)
					if dErr == nil && details != nil && len(details.Episodes) > 0 {
						latestEp := details.Episodes[0]
						for _, ep := range details.Episodes {
							if ep.NumericNum > latestEp.NumericNum {
								latestEp = ep
							}
						}
						if latestEp.NumericNum > epNum {
							epNum = latestEp.NumericNum
						}
						if latestEp.Season > 0 {
							epSeason = latestEp.Season
						}
						if latestEp.Title != "" {
							epTitle = latestEp.Title
						}
						if latestEp.Target != "" {
							stream, err = e.ResolveEpisodeStream(ctx, it.Provider, latestEp.Target, it.DetailURL)
						}
					}
				}
				if err == nil && stream != nil && len(stream.URLs) > 0 {
					results <- resolvedSource{
						mediaID:    it.ID,
						seasonNum:  max(1, epSeason),
						epNum:      epNum,
						epTitle:    epTitle,
						sourceType: stream.StreamType,
						urls:       stream.URLs,
					}
				}
			}
		}()
	}
	wg.Wait()
	close(results)

	updated := 0
	for r := range results {
		for idx, rawURL := range r.urls {
			if idx >= 3 {
				break
			}
			label := fmt.Sprintf("Auto Mirror %d", idx+1)
			_, err := pool.Exec(ctx, `
				INSERT INTO media_sources (
					media_item_id, season, episode, episode_title, source_type, url, label, quality, is_active
				) VALUES ($1, $2, $3, $4, $5, $6, $7, 'HD', TRUE)
				ON CONFLICT (media_item_id, season, episode, url) DO UPDATE SET
					is_active = TRUE,
					episode_title = EXCLUDED.episode_title,
					last_checked_at = NOW(),
					last_error = ''
			`, r.mediaID, max(1, r.seasonNum), r.epNum, r.epTitle, r.sourceType, rawURL, label)
			if err == nil {
				updated++
			}
		}
		_, _ = pool.Exec(ctx, `
			UPDATE media_items SET
				episodes_count = GREATEST(episodes_count, $2),
				latest_episode = GREATEST(latest_episode, $2)
			WHERE id = $1
		`, r.mediaID, r.epNum)
	}
	return updated
}

// DetailURLFromMediaID reconstructs provider and upstream detail URL from a canonical ah_/ha_/ld_ media ID.
func DetailURLFromMediaID(id string) (string, string, bool) {
	trimmed := strings.TrimSpace(id)
	switch {
	case strings.HasPrefix(trimmed, "ah_"):
		code := strings.TrimPrefix(trimmed, "ah_")
		if len(code) < 2 || strings.ContainsAny(code, " /?#") {
			return "", "", false
		}
		for i := 0; i < len(code); i++ {
			c := code[i]
			if !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')) {
				return "", "", false
			}
		}
		return ProviderAH, AHBase + "anime.php?" + code, true
	case strings.HasPrefix(trimmed, "ha_"):
		slug := strings.TrimPrefix(trimmed, "ha_")
		if slug == "" || strings.ContainsAny(slug, " \t\r\n/?#") {
			return "", "", false
		}
		return ProviderHA, HiAnimeBase + "anime/" + slug, true
	case strings.HasPrefix(trimmed, "ax_"):
		slug := strings.Trim(strings.TrimPrefix(trimmed, "ax_"), "/")
		if slug == "" || strings.ContainsAny(slug, " \t\r\n/?#") {
			return "", "", false
		}
		return ProviderAX, AXBase + slug + "/", true
	case strings.HasPrefix(trimmed, "ld_"):
		slug := strings.Trim(strings.TrimPrefix(trimmed, "ld_"), "/")
		if slug == "" || strings.ContainsAny(slug, " \t\r\n?#") {
			return "", "", false
		}
		return ProviderLD, LDBase + "anime/" + slug + "/", true
	default:
		return "", "", false
	}
}

// SyncToDB loads deep AnimeHeaven + LuciferDonghua catalog items and upserts them into Postgres media_items.
func (e *Engine) SyncToDB(ctx context.Context, pool *pgxpool.Pool, forceRefresh bool) (int, error) {
	res, err := e.SyncCatalogDeep(ctx, pool, forceRefresh)
	if err != nil {
		return 0, err
	}
	return res.TotalSynced, nil
}
