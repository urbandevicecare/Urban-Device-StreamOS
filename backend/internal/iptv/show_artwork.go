package iptv

import (
	"context"
	"encoding/json"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
)

// ShowMetadataResult holds cached cover/poster artwork and synopsis for a Live TV show/movie.
type ShowMetadataResult struct {
	Title       string `json:"title"`
	Description string `json:"description,omitempty"`
	PosterURL   string `json:"posterUrl,omitempty"`
	BackdropURL string `json:"backdropUrl,omitempty"`
	Source      string `json:"source,omitempty"`
}

type showArtworkCacheEntry struct {
	res       ShowMetadataResult
	expiresAt time.Time
}

var (
	showArtworkMu    sync.RWMutex
	showArtworkCache = make(map[string]showArtworkCacheEntry)
	showArtHTTP      = &http.Client{Timeout: 4 * time.Second}

	progPrefixTagRe  = regexp.MustCompile(`(?i)^(?:live|new|premiere|repeat|encore|special)\s*[:\-–—]\s*`)
	progBracketTagRe = regexp.MustCompile(`(?i)[\[\(][^\]\)]*(?:hd|uhd|4k|sd|r|new|live|cc|sub|repeat|s\d+|ep?\s*\d+|\d{4})[^\]\)]*[\]\)]`)
	progSeasonEpRe   = regexp.MustCompile(`(?i)\b(?:s\d+\s*e\d+|season\s+\d+.*|series\s+\d+.*|episode\s+\d+.*|ep\.?\s*\d+.*)$`)
)

func cleanProgramTitleForLookup(raw string) []string {
	s := html.UnescapeString(strings.TrimSpace(raw))
	s = strings.NewReplacer("–", "-", "—", "-", "’", "'").Replace(s)
	s = progPrefixTagRe.ReplaceAllString(s, "")
	s = progBracketTagRe.ReplaceAllString(s, " ")
	s = progSeasonEpRe.ReplaceAllString(s, "")
	s = strings.TrimSpace(multiSpaceRe.ReplaceAllString(s, " "))
	s = strings.Trim(s, "-:|• ")
	if s == "" {
		return nil
	}
	out := []string{s}
	// If the title has a subtitle ("Nova: Decoding the Pyramids" or "Tom and Jerry - Classic Shorts"),
	// queue the main show title as a clean second candidate.
	for _, sep := range []string{": ", " - "} {
		if idx := strings.Index(s, sep); idx > 2 {
			base := strings.TrimSpace(s[:idx])
			if len(base) >= 3 && !strings.EqualFold(base, s) {
				out = append(out, base)
			}
			break
		}
	}
	return out
}

func isSkippableGenericShowTitle(title string) bool {
	low := strings.ToLower(strings.TrimSpace(title))
	if len(low) < 3 {
		return true
	}
	for _, skip := range []string{
		"to be announced", "tba", "off air", "sign off", "paid programming",
		"teleshopping", "no information", "program guide", "unknown",
	} {
		if strings.Contains(low, skip) {
			return true
		}
	}
	return strings.HasSuffix(low, " live") && len(strings.Fields(low)) <= 4
}

// IsGenericProgramDescription reports whether a program description is absent or synthetic placeholder copy.
func IsGenericProgramDescription(desc, chName string) bool {
	d := strings.ToLower(strings.TrimSpace(desc))
	if d == "" || len(d) < 12 {
		return true
	}
	for _, needle := range []string{
		"streaming live now on",
		"streaming live on",
		"live broadcast on",
		"broadcast on ",
		"no epg schedule",
		"live tv",
	} {
		if strings.HasPrefix(d, needle) || d == needle {
			return true
		}
	}
	if chName != "" && strings.EqualFold(d, strings.TrimSpace(chName)) {
		return true
	}
	return false
}

// StoreShowArtworkForTest seeds the in-memory show artwork cache in tests.
func StoreShowArtworkForTest(title, description, posterURL, backdropURL string) {
	cands := cleanProgramTitleForLookup(title)
	if len(cands) == 0 {
		return
	}
	key := strings.ToLower(cands[0])
	showArtworkMu.Lock()
	showArtworkCache[key] = showArtworkCacheEntry{
		res: ShowMetadataResult{
			Title:       cands[0],
			Description: description,
			PosterURL:   posterURL,
			BackdropURL: backdropURL,
			Source:      "test",
		},
		expiresAt: time.Now().UTC().Add(1 * time.Hour),
	}
	showArtworkMu.Unlock()
}

// LookupShowArtworkAndDesc resolves poster/backdrop artwork and clean synopsis for a live/upcoming EPG title
// using TMDB (when configured) and TVMaze, backed by an in-memory TTL cache.
func LookupShowArtworkAndDesc(ctx context.Context, rawTitle, category, tmdbKey string) ShowMetadataResult {
	cands := cleanProgramTitleForLookup(rawTitle)
	if len(cands) == 0 || isSkippableGenericShowTitle(cands[0]) {
		return ShowMetadataResult{Title: strings.TrimSpace(rawTitle)}
	}
	// Never resolve live sports fixtures (e.g. "Arsenal v Chelsea") to unrelated movies/series posters.
	if IsStrongSportsBroadcast(rawTitle, category) {
		return ShowMetadataResult{Title: strings.TrimSpace(rawTitle)}
	}

	cacheKey := strings.ToLower(cands[0])
	now := time.Now().UTC()
	showArtworkMu.RLock()
	if ent, ok := showArtworkCache[cacheKey]; ok && ent.expiresAt.After(now) {
		showArtworkMu.RUnlock()
		return ent.res
	}
	showArtworkMu.RUnlock()

	var resolved ShowMetadataResult
	for _, query := range cands {
		if tmdbKey != "" {
			if r := fetchTMDBShowArtwork(ctx, query, category, tmdbKey); r.PosterURL != "" || r.BackdropURL != "" || r.Description != "" {
				resolved = r
				break
			}
		}
		if r := fetchTVMazeShowArtwork(ctx, query); r.PosterURL != "" || r.BackdropURL != "" || r.Description != "" {
			resolved = r
			break
		}
	}
	if resolved.Title == "" {
		resolved.Title = cands[0]
	}

	ttl := 12 * time.Hour
	if resolved.PosterURL == "" && resolved.BackdropURL == "" && resolved.Description == "" {
		ttl = 2 * time.Hour
	}
	showArtworkMu.Lock()
	showArtworkCache[cacheKey] = showArtworkCacheEntry{
		res:       resolved,
		expiresAt: now.Add(ttl),
	}
	showArtworkMu.Unlock()
	return resolved
}

func fetchTMDBShowArtwork(ctx context.Context, query, category, apiKey string) ShowMetadataResult {
	endpoint := "https://api.themoviedb.org/3/search/multi?api_key=" + url.QueryEscape(apiKey) +
		"&language=en-US&include_adult=false&query=" + url.QueryEscape(query)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return ShowMetadataResult{}
	}
	req.Header.Set("Accept", "application/json")
	resp, err := showArtHTTP.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		if resp != nil {
			resp.Body.Close()
		}
		return ShowMetadataResult{}
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	if err != nil {
		return ShowMetadataResult{}
	}
	var parsed struct {
		Results []struct {
			MediaType    string `json:"media_type"`
			Name         string `json:"name"`
			Title        string `json:"title"`
			Overview     string `json:"overview"`
			PosterPath   string `json:"poster_path"`
			BackdropPath string `json:"backdrop_path"`
		} `json:"results"`
	}
	if json.Unmarshal(body, &parsed) != nil || len(parsed.Results) == 0 {
		return ShowMetadataResult{}
	}

	wantMovie := strings.Contains(strings.ToLower(category), "movie") || strings.Contains(strings.ToLower(category), "film")
	chosen := parsed.Results[0]
	for _, r := range parsed.Results {
		if r.MediaType == "person" {
			continue
		}
		if wantMovie && r.MediaType == "movie" && (r.PosterPath != "" || r.BackdropPath != "") {
			chosen = r
			break
		}
		if !wantMovie && r.MediaType == "tv" && (r.PosterPath != "" || r.BackdropPath != "") {
			chosen = r
			break
		}
	}
	if chosen.MediaType == "person" {
		return ShowMetadataResult{}
	}

	var posterURL, backdropURL string
	if chosen.PosterPath != "" {
		posterURL = "https://image.tmdb.org/t/p/w500" + chosen.PosterPath
	}
	if chosen.BackdropPath != "" {
		backdropURL = "https://image.tmdb.org/t/p/w780" + chosen.BackdropPath
	} else if posterURL != "" {
		backdropURL = posterURL
	}
	title := strings.TrimSpace(chosen.Name)
	if title == "" {
		title = strings.TrimSpace(chosen.Title)
	}
	return ShowMetadataResult{
		Title:       title,
		Description: strings.TrimSpace(chosen.Overview),
		PosterURL:   posterURL,
		BackdropURL: backdropURL,
		Source:      "tmdb",
	}
}

func fetchTVMazeShowArtwork(ctx context.Context, query string) ShowMetadataResult {
	endpoint := "https://api.tvmaze.com/singlesearch/shows?q=" + url.QueryEscape(query)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return ShowMetadataResult{}
	}
	req.Header.Set("Accept", "application/json")
	resp, err := showArtHTTP.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		if resp != nil {
			resp.Body.Close()
		}
		return ShowMetadataResult{}
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
	if err != nil {
		return ShowMetadataResult{}
	}
	var show struct {
		Name    string `json:"name"`
		Summary string `json:"summary"`
		Image   *struct {
			Medium   string `json:"medium"`
			Original string `json:"original"`
		} `json:"image"`
	}
	if json.Unmarshal(body, &show) != nil || strings.TrimSpace(show.Name) == "" {
		return ShowMetadataResult{}
	}
	var posterURL string
	if show.Image != nil {
		posterURL = strings.TrimSpace(show.Image.Original)
		if posterURL == "" {
			posterURL = strings.TrimSpace(show.Image.Medium)
		}
	}
	cleanDesc := strings.TrimSpace(multiSpaceRe.ReplaceAllString(htmlTagRe.ReplaceAllString(show.Summary, " "), " "))
	return ShowMetadataResult{
		Title:       strings.TrimSpace(show.Name),
		Description: cleanDesc,
		PosterURL:   posterURL,
		BackdropURL: posterURL,
		Source:      "tvmaze",
	}
}

// EnrichPopularUpcomingArtwork populates show poster/backdrop art and descriptions for Live & Upcoming Today cards
// that only carry channel logos or generic placeholder descriptions, using a fast bounded worker pool.
func EnrichPopularUpcomingArtwork(ctx context.Context, items []LivePopularUpcomingDTO, tmdbKey string) {
	if len(items) == 0 {
		return
	}
	workCtx, cancel := context.WithTimeout(ctx, 4000*time.Millisecond)
	defer cancel()

	sem := make(chan struct{}, 10)
	var wg sync.WaitGroup
	for i := range items {
		it := &items[i]
		if it.SourceKind == "sports" && IsStrongSportsBroadcast(it.Title, it.Category) {
			continue
		}
		needsArt := strings.TrimSpace(it.Backdrop) == "" ||
			strings.TrimSpace(it.PosterURL) == "" ||
			(it.ChannelLogoURL != "" && strings.TrimSpace(it.Backdrop) == strings.TrimSpace(it.ChannelLogoURL))
		needsDesc := IsGenericProgramDescription(it.Description, it.ChannelName)
		if !needsArt && !needsDesc {
			continue
		}
		wg.Add(1)
		go func(item *LivePopularUpcomingDTO, wantArt, wantDesc bool) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-workCtx.Done():
				return
			}
			meta := LookupShowArtworkAndDesc(workCtx, item.Title, item.Category, tmdbKey)
			if wantArt {
				if meta.PosterURL != "" {
					item.PosterURL = meta.PosterURL
				}
				if meta.BackdropURL != "" {
					item.Backdrop = meta.BackdropURL
				} else if meta.PosterURL != "" {
					item.Backdrop = meta.PosterURL
				}
			} else if item.PosterURL == "" && meta.PosterURL != "" {
				item.PosterURL = meta.PosterURL
			}
			if wantDesc && meta.Description != "" {
				item.Description = meta.Description
			}
		}(it, needsArt, needsDesc)
	}
	wg.Wait()
}
