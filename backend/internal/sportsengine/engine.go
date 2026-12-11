package sportsengine

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"streamflix-api/internal/cache"
)

const (
	replaysCacheKey = "sports:replays:v2"
	replaysTTL      = 10 * time.Minute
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
	client := &http.Client{Timeout: httpTimeout}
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
// from fullmatchreplays.net (primary) + fullmatchshows.com (backup), plus official highlights.
func (e *Engine) LoadReplays(ctx context.Context, forceRefresh bool) ReplaysResponse {
	if !forceRefresh && e.cache != nil {
		if raw, ok := e.cache.Get(ctx, replaysCacheKey); ok && raw != "" {
			var cached ReplaysResponse
			if err := json.Unmarshal([]byte(raw), &cached); err == nil && cached.Ok && (len(cached.Replays) > 0 || len(cached.Highlights) > 0) {
				return cached
			}
		}
	}

	e.mu.Lock()
	defer e.mu.Unlock()

	if !forceRefresh && e.cache != nil {
		if raw, ok := e.cache.Get(ctx, replaysCacheKey); ok && raw != "" {
			var cached ReplaysResponse
			if err := json.Unmarshal([]byte(raw), &cached); err == nil && cached.Ok && (len(cached.Replays) > 0 || len(cached.Highlights) > 0) {
				return cached
			}
		}
	}

	now := time.Now().UTC()
	var (
		primaryItems []MatchReplay
		backupItems  []MatchReplay
		highlights   []MatchHighlight
		primaryErr   error
		backupErr    error
		hlMu         sync.Mutex
		wg           sync.WaitGroup
	)

	wg.Add(3)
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
		hlWg.Wait()
	}()
	wg.Wait()

	merged := MergeAndRankReplays(primaryItems, backupItems)
	highlights = dedupeAndRankHighlights(highlights)

	if len(merged) == 0 && len(highlights) == 0 {
		errMsg := "no match replays available"
		if primaryErr != nil {
			errMsg = fmt.Sprintf("primary=%v; backup=%v", primaryErr, backupErr)
		}
		log.Printf("[sportsengine] load failed: %s", errMsg)
		return ReplaysResponse{
			Ok:         false,
			Replays:    []MatchReplay{},
			Highlights: []MatchHighlight{},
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

	leagueSet := make(map[string]struct{})
	for _, r := range merged {
		if r.League != "" {
			leagueSet[r.League] = struct{}{}
		}
	}
	leagues := make([]string, 0, len(leagueSet))
	for l := range leagueSet {
		leagues = append(leagues, l)
	}
	sort.Strings(leagues)

	res := ReplaysResponse{
		Ok:         true,
		Replays:    merged,
		Highlights: highlights,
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

func dedupeAndRankHighlights(items []MatchHighlight) []MatchHighlight {
	if len(items) == 0 {
		return []MatchHighlight{}
	}
	seen := make(map[string]struct{}, len(items))
	out := make([]MatchHighlight, 0, len(items))
	for _, item := range items {
		if _, dup := seen[item.ID]; dup {
			continue
		}
		seen[item.ID] = struct{}{}
		out = append(out, item)
	}
	sort.SliceStable(out, func(i, j int) bool {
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

	return ReplaysResponse{
		Ok:         res.Ok,
		Replays:    filtered,
		Highlights: filteredHL,
		Leagues:    res.Leagues,
		Source:     res.Source,
		UpdatedAt:  res.UpdatedAt,
		Error:      res.Error,
	}
}
