package sportsengine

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

	"streamflix-api/internal/cache"
)

const (
	replaysCacheKey = "sports:replays:v8"
	replaysTTL      = 3 * time.Minute
	httpTimeout     = 10 * time.Second
	browserUA       = "Mozilla/5.0 (Linux; Android 13; Android TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)

type FetchFunc func(ctx context.Context, targetURL string, headers map[string]string) (string, error)

type Engine struct {
	fetcher        FetchFunc
	cache          cache.Store
	highlightFeeds []HighlightFeedSource
	mu             sync.Mutex
}

func NewEngine(store cache.Store, fetcher FetchFunc) *Engine {
	if fetcher == nil {
		fetcher = defaultHTTPGet
	}
	return &Engine{
		fetcher:        fetcher,
		cache:          store,
		highlightFeeds: DefaultHighlightFeeds,
	}
}

var sportsIPv4Transport = &http.Transport{
	Proxy: http.ProxyFromEnvironment,
	DialContext: func(ctx context.Context, _ string, addr string) (net.Conn, error) {
		return (&net.Dialer{Timeout: 8 * time.Second, KeepAlive: 30 * time.Second}).DialContext(ctx, "tcp4", addr)
	},
	TLSHandshakeTimeout: 8 * time.Second,
}

func defaultHTTPGet(ctx context.Context, targetURL string, headers map[string]string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", browserUA)
	req.Header.Set("Accept", "application/json, text/csv, application/atom+xml, application/xml, text/plain, */*")
	req.Header.Set("Accept-Language", "en-US,en;q=0.9")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	client := &http.Client{Timeout: httpTimeout, Transport: sportsIPv4Transport}
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("HTTP %d from %s", resp.StatusCode, targetURL)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 8*1024*1024))
	if err != nil {
		return "", err
	}
	return string(body), nil
}

// LoadReplays fetches, merges, ranks (most recent first), and caches full match replays
// from fullmatchreplays.net (primary) + fullmatchshows.com (backup), live/upcoming fixtures
// from camel1.tv (prioritizing EPL), and EPL/UCL official highlights.
func (e *Engine) LoadReplays(ctx context.Context, forceRefresh bool) ReplaysResponse {
	if !forceRefresh && e.cache != nil {
		if raw, ok := e.cache.Get(ctx, replaysCacheKey); ok && raw != "" {
			var cached ReplaysResponse
			if err := json.Unmarshal([]byte(raw), &cached); err == nil && cached.Ok && (len(cached.Replays) > 0 || len(cached.Highlights) > 0 || len(cached.Fixtures) > 0) {
				return cached
			}
		}
	}

	e.mu.Lock()
	defer e.mu.Unlock()

	if !forceRefresh && e.cache != nil {
		if raw, ok := e.cache.Get(ctx, replaysCacheKey); ok && raw != "" {
			var cached ReplaysResponse
			if err := json.Unmarshal([]byte(raw), &cached); err == nil && cached.Ok && (len(cached.Replays) > 0 || len(cached.Highlights) > 0 || len(cached.Fixtures) > 0) {
				return cached
			}
		}
	}

	now := time.Now().UTC()
	var (
		primaryItems     []MatchReplay
		backupItems      []MatchReplay
		fixtures         []MatchFixture
		upcomingFixtures []MatchFixture
		externalFixtures []MatchFixture
		tvByPair         map[string][]string
		crests           = make(map[string]TeamCrests, 128)
		highlights       []MatchHighlight
		primaryErr       error
		backupErr        error
		fxMu             sync.Mutex
		hlMu             sync.Mutex
		wg               sync.WaitGroup
	)

	mergeCrests := func(src map[string]TeamCrests) {
		if len(src) == 0 {
			return
		}
		fxMu.Lock()
		for k, v := range src {
			prev := crests[k]
			if prev.Logo == "" {
				prev.Logo = v.Logo
			}
			if prev.CompetitionLogo == "" {
				prev.CompetitionLogo = v.CompetitionLogo
			}
			crests[k] = prev
		}
		fxMu.Unlock()
	}

	wg.Add(5)
	go func() {
		defer wg.Done()
		pCtx, cancel := context.WithTimeout(ctx, httpTimeout)
		defer cancel()
		rawCSV, err := e.fetcher(pCtx, PrimaryCSVURL, map[string]string{
			"Referer": PrimaryReferer,
			"Origin":  strings.TrimSuffix(PrimaryReferer, "/"),
		})
		if err != nil {
			primaryErr = err
			return
		}
		primaryItems = ParsePrimaryCSV(rawCSV, now)
	}()

	go func() {
		defer wg.Done()
		bCtx, cancel := context.WithTimeout(ctx, httpTimeout)
		defer cancel()

		var catJSON, postsJSON string
		var catErr, postsErr error
		var innerWg sync.WaitGroup
		innerWg.Add(2)
		go func() {
			defer innerWg.Done()
			catJSON, catErr = e.fetcher(bCtx, BackupCategoriesURL, map[string]string{"Referer": BackupReferer})
		}()
		go func() {
			defer innerWg.Done()
			postsJSON, postsErr = e.fetcher(bCtx, BackupPostsAPIURL, map[string]string{"Referer": BackupReferer})
		}()
		innerWg.Wait()

		if postsErr != nil {
			backupErr = postsErr
			return
		}
		var catMap map[int]string
		if catErr == nil && catJSON != "" {
			catMap = ParseBackupCategoryMap(catJSON)
		}
		backupItems = ParseBackupWPPosts(postsJSON, catMap, now)
	}()

	go func() {
		defer wg.Done()
		var cWg sync.WaitGroup
		leaguePages := []struct {
			URL  string
			Comp camelCompetition
		}{
			{CamelEPLLeagueURL, camelCompetition{ID: "jednm9whz0ryox8", Name: "Premier League", NameEn: "English Premier League", Logo: "https://img.cameltv.live/football/competition/ec6a685bcbc7413d9165918787e889fd.png"}},
			{CamelUCLLeagueURL, camelCompetition{ID: "z8yomo4h7wq0j6l", Name: "UEFA Champions League", NameEn: "UEFA Champions League", Logo: "https://img.cameltv.live/football/competition/631756c938574d2095e62448ec2e741b.png"}},
			{CamelLaLigaURL, camelCompetition{ID: "vl7oqdehlyr510j", Name: "Spanish La Liga", NameEn: "Spanish La Liga", Logo: "https://img.cameltv.live/football/competition/3f3a136c558e4aefa30f173ea58e8490.png"}},
			{CamelBundesligaURL, camelCompetition{ID: "gy0or5jhg6qwzv3", Name: "German Bundesliga", NameEn: "German Bundesliga", Logo: "https://img.cameltv.live/football/competition/6425566304b743839b13a431730cb77a.png"}},
			{CamelSerieAURL, camelCompetition{ID: "4zp5rzghp5q82w1", Name: "Italian Serie A", NameEn: "Italian Serie A", Logo: "https://img.cameltv.live/football/competition/e9be1b3413d8414fb0656fc119d3aa70.png"}},
			{CamelLigue1URL, camelCompetition{ID: "yl5ergphnzr8k0o", Name: "French Ligue 1", NameEn: "French Ligue 1", Logo: "https://img.cameltv.live/football/competition/9eb75fb2f2b44472a7eb63f7cc1b6a9a.png"}},
		}
		camelHeaders := map[string]string{
			"Referer": CamelReferer,
			"Origin":  strings.TrimSuffix(CamelReferer, "/"),
		}

		cWg.Add(1 + len(leaguePages))
		go func() {
			defer cWg.Done()
			cCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
			defer cancel()
			raw, err := e.fetcher(cCtx, CamelHomeMatchURL, camelHeaders)
			if err != nil || raw == "" {
				return
			}
			parsed, cr := ParseCamelHomeMatchJSON(raw, now)
			upParsed, _ := ParseCamelHomeMatchJSONWithWindow(raw, now, 72*3600)
			mergeCrests(cr)
			if len(parsed) > 0 || len(upParsed) > 0 {
				fxMu.Lock()
				fixtures = append(fixtures, parsed...)
				upcomingFixtures = append(upcomingFixtures, upParsed...)
				fxMu.Unlock()
			}
		}()
		for _, lp := range leaguePages {
			cWg.Add(0) // already counted above
			go func(pageURL string, comp camelCompetition) {
				defer cWg.Done()
				cCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
				defer cancel()
				raw, err := e.fetcher(cCtx, pageURL, camelHeaders)
				if err != nil || raw == "" {
					return
				}
				parsed, cr := ParseCamelLeagueSSRHTML(raw, comp, now)
				upParsed, _ := ParseCamelLeagueSSRHTMLWithWindow(raw, comp, now, 72*3600)
				mergeCrests(cr)
				if len(parsed) > 0 || len(upParsed) > 0 {
					fxMu.Lock()
					fixtures = append(fixtures, parsed...)
					upcomingFixtures = append(upcomingFixtures, upParsed...)
					fxMu.Unlock()
				}
			}(lp.URL, lp.Comp)
		}
		cWg.Wait()
	}()

	go func() {
		defer wg.Done()
		var hlWg sync.WaitGroup
		for _, feedSrc := range e.highlightFeeds {
			hlWg.Add(1)
			go func(src HighlightFeedSource) {
				defer hlWg.Done()
				hCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
				defer cancel()
				xmlBody, err := e.fetcher(hCtx, YouTubeFeedURL(src.ChannelID), nil)
				if err != nil || xmlBody == "" {
					return
				}
				parsed := ParseYouTubeHighlightsFeed(xmlBody, src, now)
				if len(parsed) == 0 {
					return
				}
				hlMu.Lock()
				highlights = append(highlights, parsed...)
				hlMu.Unlock()
			}(feedSrc)
		}
		for _, sq := range HighlightSearchQueries {
			hlWg.Add(1)
			go func(query, league string) {
				defer hlWg.Done()
				hCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
				defer cancel()
				searchURL := InvidiousAPIBase + "/api/v1/search?q=" + url.QueryEscape(query) + "&type=video&sort=date"
				rawJSON, err := e.fetcher(hCtx, searchURL, nil)
				if err != nil || rawJSON == "" {
					return
				}
				parsed := ParseInvidiousSearchHighlights(rawJSON, league, now)
				if len(parsed) == 0 {
					return
				}
				hlMu.Lock()
				highlights = append(highlights, parsed...)
				hlMu.Unlock()
			}(sq.Query, sq.League)
		}
		hlWg.Wait()
	}()
	go func() {
		defer wg.Done()
		eCtx, cancel := context.WithTimeout(ctx, 9*time.Second)
		defer cancel()
		externalFixtures, tvByPair = e.fetchExternalFixturesAndBroadcasters(eCtx, now)
	}()
	wg.Wait()

	merged := MergeAndRankReplays(primaryItems, backupItems)
	fixtures = MergeFixturesWithBroadcasters(fixtures, nil, nil, tvByPair)
	upcomingFixtures = MergeFixturesWithBroadcasters(fixtures, upcomingFixtures, externalFixtures, tvByPair)
	// Also propagate exact broadcasters/broadcasterKeys onto live/starting-soon fixtures from merged pool
	extByPair := make(map[string]MatchFixture, len(upcomingFixtures))
	for _, ufx := range upcomingFixtures {
		pk := canonicalTeamPairKey(ufx.HomeTeam, ufx.AwayTeam)
		if pk != "" {
			extByPair[pk] = ufx
		}
		if ufx.IsLive || (ufx.MatchTimeUnix > 0 && ufx.MatchTimeUnix-now.Unix() <= 900 && ufx.MatchTimeUnix-now.Unix() >= -900) {
			fixtures = append(fixtures, ufx)
		}
	}
	fixtures = dedupeAndRankFixtures(fixtures)
	for i := range fixtures {
		pk := canonicalTeamPairKey(fixtures[i].HomeTeam, fixtures[i].AwayTeam)
		if mfx, ok := extByPair[pk]; ok {
			mergeBroadcasterFields(&fixtures[i], mfx.Broadcasters, mfx.BroadcasterKeys)
		}
		if len(fixtures[i].BroadcasterKeys) == 0 {
			fixtures[i].BroadcasterKeys = PreferredBroadcasterKeysForCompetition(fixtures[i].Competition)
		}
	}
	enrichReplaysAndHighlights(merged, highlights, crests)
	highlights = dedupeAndRankHighlights(highlights)

	if len(merged) == 0 && len(highlights) == 0 && len(fixtures) == 0 {
		errMsg := "no match replays available"
		if primaryErr != nil {
			errMsg = fmt.Sprintf("primary=%v; backup=%v", primaryErr, backupErr)
		}
		log.Printf("[sportsengine] load failed: %s", errMsg)
		return ReplaysResponse{
			Ok:         false,
			Replays:    []MatchReplay{},
			Highlights: []MatchHighlight{},
			Fixtures:   []MatchFixture{},
			Leagues:    []string{},
			Source:     "none",
			Error:      errMsg,
		}
	}

	source := ProviderPrimary
	if len(primaryItems) == 0 && len(backupItems) > 0 {
		source = ProviderBackup
	} else if len(primaryItems) > 0 && len(backupItems) > 0 {
		source = ProviderPrimary + "+" + ProviderBackup
	} else if len(merged) == 0 && len(highlights) > 0 {
		source = ProviderYouTubeHL
	}
	if len(fixtures) > 0 {
		source += "+" + ProviderCamelLive
	}

	leagueSet := make(map[string]struct{})
	for _, fx := range fixtures {
		if fx.Competition != "" && IsMajorEuropeanCompetition(fx.CompetitionID, fx.Competition) {
			leagueSet[fx.Competition] = struct{}{}
		}
	}
	for _, r := range merged {
		if r.League != "" && IsMajorEuropeanCompetition("", r.League) {
			leagueSet[r.League] = struct{}{}
		}
	}
	leagues := make([]string, 0, len(leagueSet))
	for l := range leagueSet {
		leagues = append(leagues, l)
	}
	sort.Slice(leagues, func(i, j int) bool {
		pi := leagueDisplayOrder(leagues[i])
		pj := leagueDisplayOrder(leagues[j])
		if pi != pj {
			return pi < pj
		}
		return leagues[i] < leagues[j]
	})

	res := ReplaysResponse{
		Ok:               true,
		Replays:          merged,
		Highlights:       highlights,
		Fixtures:         fixtures,
		UpcomingFixtures: upcomingFixtures,
		Leagues:    leagues,
		Source:     source,
		UpdatedAt:  now.Format(time.RFC3339),
	}

	if e.cache != nil {
		if b, err := json.Marshal(res); err == nil {
			e.cache.Set(ctx, replaysCacheKey, string(b), replaysTTL)
		}
	}
	return res
}

func leagueDisplayOrder(name string) int {
	if !IsMajorEuropeanCompetition("", name) {
		return 20
	}
	lower := strings.ToLower(strings.TrimSpace(name))
	switch {
	case lower == "premier league" || lower == "english premier league":
		return 0
	case strings.Contains(lower, "champions league"):
		return 1
	case strings.Contains(lower, "europa league") || strings.Contains(lower, "conference league"):
		return 2
	case strings.Contains(lower, "la liga"):
		return 3
	case strings.Contains(lower, "serie a"):
		return 4
	case strings.Contains(lower, "bundesliga"):
		return 5
	case strings.Contains(lower, "ligue 1"):
		return 6
	default:
		return 7
	}
}

func enrichReplaysAndHighlights(replays []MatchReplay, highlights []MatchHighlight, crests map[string]TeamCrests) {
	// Also build match-key -> MatchReplay lookup from backup/cover-enriched replays so primary replays
	// and highlights inherit WP cover posters and ad-free sandbox mirrors for the exact same match.
	coverByKey := make(map[string]string, len(replays))
	replayMirrorsByKey := make(map[string][]ReplayMirror, len(replays))
	for i := range replays {
		k := canonicalMatchTitleOnlyKey(replays[i].Title)
		if replays[i].CoverURL != "" && coverByKey[k] == "" {
			coverByKey[k] = replays[i].CoverURL
		}
		if len(replays[i].Mirrors) > 0 {
			replayMirrorsByKey[k] = replays[i].Mirrors
		}
	}
	for i := range replays {
		k := canonicalMatchTitleOnlyKey(replays[i].Title)
		if replays[i].CoverURL == "" {
			if c := coverByKey[k]; c != "" {
				replays[i].CoverURL = c
			}
		}
		hl, al, cl := LookupTeamCrestsForTitle(replays[i].Title, crests)
		if replays[i].HomeLogo == "" {
			replays[i].HomeLogo = hl
		}
		if replays[i].AwayLogo == "" {
			replays[i].AwayLogo = al
		}
		if replays[i].CompetitionLogo == "" {
			replays[i].CompetitionLogo = cl
		}
	}
	for i := range highlights {
		hl, al, cl := LookupTeamCrestsForTitle(highlights[i].Title, crests)
		highlights[i].HomeLogo = hl
		highlights[i].AwayLogo = al
		highlights[i].CompetitionLogo = cl
		k := canonicalMatchTitleOnlyKey(highlights[i].Title)
		if k != "" {
			if highlights[i].Thumbnail == "" {
				if c := coverByKey[k]; c != "" {
					highlights[i].Thumbnail = c
				}
			}
			if extra := replayMirrorsByKey[k]; len(extra) > 0 {
				for _, m := range extra {
					if m.Language == "en" {
						highlights[i].Mirrors = append(highlights[i].Mirrors, m)
						if len(highlights[i].Mirrors) >= 4 {
							break
						}
					}
				}
			}
		}
	}
}

func canonicalMatchTitleOnlyKey(rawTitle string) string {
	s := strings.ToLower(strings.TrimSpace(rawTitle))
	normalizedSegs := strings.ReplaceAll(s, " l ", " | ")
	if strings.Contains(normalizedSegs, "|") {
		segs := strings.Split(normalizedSegs, "|")
		best := ""
		for _, seg := range segs {
			seg = strings.TrimSpace(seg)
			if strings.Contains(seg, " vs ") || strings.Contains(seg, " v ") {
				best = seg
				break
			}
			if best == "" && (strings.Contains(seg, "-") && (strings.Contains(seg, "0") || strings.Contains(seg, "1") || strings.Contains(seg, "2") || strings.Contains(seg, "3") || strings.Contains(seg, "4") || strings.Contains(seg, "5"))) {
				best = seg
			}
		}
		if best != "" {
			s = best
		}
	}
	for _, prefix := range []string{"extended highlights:", "highlights:", "highlights", "extended:"} {
		s = strings.TrimPrefix(s, prefix)
	}
	s = nonAlphaNumRe.ReplaceAllString(s, " ")
	var kept []string
	for _, w := range strings.Fields(s) {
		if w == "vs" || w == "v" || w == "fc" || w == "afc" || w == "pl" || w == "ucl" {
			continue
		}
		if len(w) <= 2 && w[0] >= '0' && w[0] <= '9' {
			continue
		}
		kept = append(kept, w)
		if len(kept) >= 4 {
			break
		}
	}
	return strings.Join(kept, "-")
}

func dedupeAndRankHighlights(items []MatchHighlight) []MatchHighlight {
	if len(items) == 0 {
		return []MatchHighlight{}
	}
	seen := make(map[string]MatchHighlight, len(items))
	order := make([]string, 0, len(items))
	for _, item := range items {
		existing, dup := seen[item.ID]
		if !dup {
			seen[item.ID] = item
			order = append(order, item.ID)
			continue
		}
		for _, m := range item.Mirrors {
			existing.Mirrors = appendUniqueMirror(existing.Mirrors, m)
		}
		seen[item.ID] = existing
	}

	// Also merge multiple channels covering the exact same fixture so each card has multiple server options!
	byFixture := make(map[string]MatchHighlight, len(order))
	finalOrder := make([]string, 0, len(order))
	for _, id := range order {
		item := seen[id]
		fk := canonicalMatchTitleOnlyKey(item.Title)
		if fk == "" || !strings.Contains(fk, "-") {
			fk = id
		}
		existing, dup := byFixture[fk]
		if !dup {
			byFixture[fk] = item
			finalOrder = append(finalOrder, fk)
			continue
		}
		for _, m := range item.Mirrors {
			existing.Mirrors = appendUniqueMirror(existing.Mirrors, m)
		}
		if existing.Thumbnail == "" && item.Thumbnail != "" {
			existing.Thumbnail = item.Thumbnail
		}
		if item.PublishedTs > existing.PublishedTs {
			existing.PublishedTs = item.PublishedTs
		}
		byFixture[fk] = existing
	}

	out := make([]MatchHighlight, 0, len(finalOrder))
	for _, k := range finalOrder {
		out = append(out, byFixture[k])
	}
	sort.SliceStable(out, func(i, j int) bool {
		// Newer match days always surface ahead of older days; within the same day prefer EPL/UCL/cups.
		if out[i].DaysAgo != out[j].DaysAgo {
			return out[i].DaysAgo < out[j].DaysAgo
		}
		iPri := highlightCompetitionPriority(out[i])
		jPri := highlightCompetitionPriority(out[j])
		if iPri != jPri {
			return iPri < jPri
		}
		if out[i].PublishedTs != out[j].PublishedTs {
			return out[i].PublishedTs > out[j].PublishedTs
		}
		if out[i].IsExtended != out[j].IsExtended {
			return out[i].IsExtended
		}
		return out[i].Title < out[j].Title
	})
	if len(out) > 40 {
		out = out[:40]
	}
	return out
}

func highlightCompetitionPriority(h MatchHighlight) int {
	if h.IsEPL {
		return 0
	}
	if h.IsUCL {
		return 1
	}
	lower := strings.ToLower(h.League)
	if strings.Contains(lower, "europa") || strings.Contains(lower, "fa cup") || strings.Contains(lower, "efl cup") || strings.Contains(lower, "carabao") || strings.Contains(lower, "copa del rey") || strings.Contains(lower, "coppa italia") {
		return 2
	}
	return 3
}

func appendUniqueMirror(list []ReplayMirror, m ReplayMirror) []ReplayMirror {
	for _, ex := range list {
		if strings.EqualFold(ex.EmbedURL, m.EmbedURL) {
			return list
		}
	}
	return append(list, m)
}

// FilterReplays applies league, query, and limit filters while preserving recency ranking.
func FilterReplays(res ReplaysResponse, league string, query string, limit int) ReplaysResponse {
	targetLeague := strings.ToLower(strings.TrimSpace(league))
	q := strings.ToLower(strings.TrimSpace(query))

	filtered := make([]MatchReplay, 0, len(res.Replays))
	for _, item := range res.Replays {
		if targetLeague != "" && targetLeague != "all" && !strings.EqualFold(item.League, targetLeague) {
			if !strings.Contains(strings.ToLower(item.League), targetLeague) {
				continue
			}
		}
		if q != "" {
			haystack := strings.ToLower(item.Title + " " + item.League + " " + item.DateLabel)
			if !strings.Contains(haystack, q) {
				continue
			}
		}
		filtered = append(filtered, item)
		if limit > 0 && len(filtered) >= limit {
			break
		}
	}

	filteredHL := make([]MatchHighlight, 0, len(res.Highlights))
	for _, hl := range res.Highlights {
		if targetLeague != "" && targetLeague != "all" && !strings.EqualFold(hl.League, targetLeague) {
			if !strings.Contains(strings.ToLower(hl.League), targetLeague) {
				continue
			}
		}
		if q != "" {
			haystack := strings.ToLower(hl.Title + " " + hl.League + " " + hl.Channel + " " + hl.DateLabel)
			if !strings.Contains(haystack, q) {
				continue
			}
		}
		filteredHL = append(filteredHL, hl)
		if limit > 0 && len(filteredHL) >= limit {
			break
		}
	}

	filteredFx := make([]MatchFixture, 0, len(res.Fixtures))
	for _, fx := range res.Fixtures {
		if targetLeague != "" && targetLeague != "all" && !strings.EqualFold(fx.Competition, targetLeague) {
			if !strings.Contains(strings.ToLower(fx.Competition), targetLeague) {
				continue
			}
		}
		if q != "" {
			haystack := strings.ToLower(fx.Title + " " + fx.Competition + " " + fx.StatusText)
			if !strings.Contains(haystack, q) {
				continue
			}
		}
		filteredFx = append(filteredFx, fx)
		if limit > 0 && len(filteredFx) >= limit {
			break
		}
	}

	filteredUpFx := make([]MatchFixture, 0, len(res.UpcomingFixtures))
	for _, fx := range res.UpcomingFixtures {
		if targetLeague != "" && targetLeague != "all" && !strings.EqualFold(fx.Competition, targetLeague) {
			if !strings.Contains(strings.ToLower(fx.Competition), targetLeague) {
				continue
			}
		}
		if q != "" {
			haystack := strings.ToLower(fx.Title + " " + fx.Competition + " " + fx.StatusText + " " + strings.Join(fx.Broadcasters, " "))
			if !strings.Contains(haystack, q) {
				continue
			}
		}
		filteredUpFx = append(filteredUpFx, fx)
	}

	return ReplaysResponse{
		Ok:               res.Ok,
		Replays:          filtered,
		Highlights:       filteredHL,
		Fixtures:         filteredFx,
		UpcomingFixtures: filteredUpFx,
		Leagues:          res.Leagues,
		Source:           res.Source,
		UpdatedAt:        res.UpdatedAt,
		Error:            res.Error,
	}
}
