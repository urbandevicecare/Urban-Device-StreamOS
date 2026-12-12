package animeengine

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"
)

const (
	anilistAPIBase  = "https://graphql.anilist.co"
	anilistCacheTTL = 24 * time.Hour
	anilistGQLQuery = `query ($search: String) {
  Page(perPage: 5) {
    media(search: $search, type: ANIME) {
      id
      idMal
      title {
        romaji
        english
        native
      }
      synonyms
      episodes
    }
  }
}`
)

type anilistMediaJSON struct {
	ID    int `json:"id"`
	IDMal int `json:"idMal"`
	Title struct {
		Romaji  string `json:"romaji"`
		English string `json:"english"`
		Native  string `json:"native"`
	} `json:"title"`
	Synonyms []string `json:"synonyms"`
	Episodes int      `json:"episodes"`
}

type anilistGraphQLResponse struct {
	Data *struct {
		Page *struct {
			Media []anilistMediaJSON `json:"media"`
		} `json:"Page"`
	} `json:"data"`
}

func (e *Engine) searchAniList(ctx context.Context, query string) []anilistMediaJSON {
	trimmed := strings.TrimSpace(query)
	if len(trimmed) < 2 {
		return nil
	}
	normKey := NormalizeTitle(trimmed)
	cacheKey := "animeengine:anilist:q:" + normKey
	if normKey != "" {
		if cached, ok := e.cache.Get(ctx, cacheKey); ok && cached != "" {
			var parsed anilistGraphQLResponse
			if json.Unmarshal([]byte(cached), &parsed) == nil && parsed.Data != nil && parsed.Data.Page != nil {
				return parsed.Data.Page.Media
			}
		}
	}

	var rawBody string
	if e.customFetcher {
		rawBody = e.safeFetch(ctx, anilistAPIBase+"?q="+url.QueryEscape(trimmed), nil)
	} else {
		payloadBytes, err := json.Marshal(map[string]any{
			"query":     anilistGQLQuery,
			"variables": map[string]string{"search": trimmed},
		})
		if err != nil {
			return nil
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, anilistAPIBase, bytes.NewReader(payloadBytes))
		if err != nil {
			return nil
		}
		req.Header.Set("User-Agent", userAgent)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json")

		client := &http.Client{Timeout: 8 * time.Second, Transport: animeIPv4Transport}
		resp, err := client.Do(req)
		if err != nil {
			log.Printf("[animeengine] anilist POST failed for %q: %v", trimmed, err)
			return nil
		}
		defer resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			log.Printf("[animeengine] anilist POST HTTP %d for %q", resp.StatusCode, trimmed)
			return nil
		}
		b, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		if err != nil {
			return nil
		}
		rawBody = string(b)
	}

	if strings.TrimSpace(rawBody) == "" {
		return nil
	}
	var parsed anilistGraphQLResponse
	if err := json.Unmarshal([]byte(rawBody), &parsed); err != nil || parsed.Data == nil || parsed.Data.Page == nil {
		return nil
	}
	if normKey != "" && len(parsed.Data.Page.Media) > 0 {
		e.cache.Set(ctx, cacheKey, rawBody, anilistCacheTTL)
	}
	return parsed.Data.Page.Media
}

// resolveAniListFallback maps unofficial/differently-translated titles (via English or Romaji JP titles)
// to their canonical MyAnimeList ID on AniList, then resolves AnimeGG MP4s or verified MegaPlay embeds.
func (e *Engine) resolveAniListFallback(ctx context.Context, showTitle, jpTitle string, wantSeason, wantEp int, proxySecret string) *StreamResolution {
	title := strings.TrimSpace(showTitle)
	trimmedJP := strings.TrimSpace(jpTitle)
	if title == "" && trimmedJP == "" {
		return nil
	}
	if wantEp <= 0 {
		wantEp = 1
	}

	seenQ := make(map[string]bool)
	var queries []string
	addQuery := func(q string) {
		q = strings.TrimSpace(q)
		if len(q) < 2 {
			return
		}
		k := strings.ToLower(q)
		if !seenQ[k] {
			seenQ[k] = true
			queries = append(queries, q)
		}
	}
	if trimmedJP != "" {
		addQuery(trimmedJP)
	}
	addQuery(title)
	for _, q := range cleanAnimeGGSearchQueries(title) {
		addQuery(q)
		if len(queries) >= 4 {
			break
		}
	}
	if len(queries) > 4 {
		queries = queries[:4]
	}

	type aniCand struct {
		Media        anilistMediaJSON
		Score        int
		FromJPSingle bool
	}
	seenID := make(map[int]bool)
	var candidates []aniCand

	for _, q := range queries {
		isExactJPQuery := trimmedJP != "" && strings.EqualFold(q, trimmedJP)
		hits := e.searchAniList(ctx, q)
		for _, m := range hits {
			if m.ID <= 0 || seenID[m.ID] || m.IDMal <= 0 {
				continue
			}
			seenID[m.ID] = true
			primary := firstNonEmpty(m.Title.English, m.Title.Romaji)
			altText := strings.TrimSpace(m.Title.Romaji + " " + m.Title.Native + " " + strings.Join(m.Synonyms, " "))
			score := scoreAnimeCandidateMatch(title, trimmedJP, primary, altText, m.Episodes, wantSeason, wantEp) + 10
			candidates = append(candidates, aniCand{
				Media:        m,
				Score:        score,
				FromJPSingle: isExactJPQuery && len(hits) == 1,
			})
		}
		if len(candidates) > 0 {
			sort.SliceStable(candidates, func(i, j int) bool {
				return candidates[i].Score > candidates[j].Score
			})
			if candidates[0].Score >= 70 || candidates[0].FromJPSingle {
				break
			}
		}
	}

	if len(candidates) == 0 {
		return nil
	}
	sort.SliceStable(candidates, func(i, j int) bool {
		return candidates[i].Score > candidates[j].Score
	})
	if candidates[0].Score < 25 && !candidates[0].FromJPSingle {
		return nil
	}

	limit := min(2, len(candidates))
	for _, cand := range candidates[:limit] {
		m := cand.Media
		if enTitle := strings.TrimSpace(m.Title.English); enTitle != "" && NormalizeTitle(enTitle) != NormalizeTitle(title) {
			if ggRes := e.resolveAnimeGGFallback(ctx, enTitle, wantSeason, wantEp, proxySecret); ggRes != nil && len(ggRes.URLs) > 0 {
				return ggRes
			}
		}
		subURL := BuildMegaPlayURL(m.IDMal, wantEp, "sub")
		if subURL != "" && e.verifyMegaPlayURL(ctx, subURL) {
			return &StreamResolution{
				StreamType:  "iframe",
				URLs:        []string{subURL},
				DurationSec: 0,
			}
		}
		dubURL := BuildMegaPlayURL(m.IDMal, wantEp, "dub")
		if dubURL != "" && e.verifyMegaPlayURL(ctx, dubURL) {
			return &StreamResolution{
				StreamType:  "iframe",
				URLs:        []string{dubURL},
				DurationSec: 0,
			}
		}
	}
	return nil
}

// ResolveAniListMALID returns the canonical MyAnimeList ID for an anime/donghua title via AniList.
func (e *Engine) ResolveAniListMALID(ctx context.Context, showTitle string, wantSeason int) int {
	title := strings.TrimSpace(showTitle)
	if title == "" {
		return 0
	}
	normKey := NormalizeTitle(title)
	cacheKey := ""
	if normKey != "" && e.cache != nil {
		cacheKey = "animeengine:malid:v1:" + normKey
		if cached, ok := e.cache.Get(ctx, cacheKey); ok && cached != "" {
			var parsed int
			if json.Unmarshal([]byte(cached), &parsed) == nil && parsed > 0 {
				return parsed
			}
		}
	}

	queries := []string{title}
	for _, q := range cleanAnimeGGSearchQueries(title) {
		queries = append(queries, q)
		if len(queries) >= 3 {
			break
		}
	}

	bestMAL := 0
	bestScore := -1
	seen := make(map[int]bool)
	for _, q := range queries {
		for _, m := range e.searchAniList(ctx, q) {
			if m.ID <= 0 || m.IDMal <= 0 || seen[m.ID] {
				continue
			}
			seen[m.ID] = true
			primary := firstNonEmpty(m.Title.English, m.Title.Romaji)
			altText := strings.TrimSpace(m.Title.Romaji + " " + m.Title.Native + " " + strings.Join(m.Synonyms, " "))
			sc := scoreAnimeCandidateMatch(title, "", primary, altText, m.Episodes, wantSeason, 1)
			if sc > bestScore {
				bestScore = sc
				bestMAL = m.IDMal
			}
		}
		if bestScore >= 70 {
			break
		}
	}
	if bestMAL > 0 && cacheKey != "" && e.cache != nil {
		if b, err := json.Marshal(bestMAL); err == nil {
			e.cache.Set(ctx, cacheKey, string(b), anilistCacheTTL)
		}
	}
	return bestMAL
}
