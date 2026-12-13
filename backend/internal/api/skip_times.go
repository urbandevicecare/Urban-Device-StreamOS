package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"streamflix-api/internal/auth"
)

type SkipIntervalDTO struct {
	Type      string  `json:"type"`
	StartTime float64 `json:"startTime"`
	EndTime   float64 `json:"endTime"`
	Label     string  `json:"label"`
}

// Overridable in tests via httptest servers.
var (
	aniSkipAPIBase    = "https://api.aniskip.com/v2"
	theIntroDBAPIBase = "https://api.theintrodb.org/v4"
)

// ParseAniSkipResponse parses the public AniSkip v2 skip-times response into clean sorted OP/ED intervals.
func ParseAniSkipResponse(rawJSON string) []SkipIntervalDTO {
	trimmed := strings.TrimSpace(rawJSON)
	if trimmed == "" {
		return nil
	}
	var payload struct {
		Found   bool `json:"found"`
		Results []struct {
			SkipType string `json:"skipType"`
			Interval struct {
				StartTime float64 `json:"startTime"`
				EndTime   float64 `json:"endTime"`
			} `json:"interval"`
		} `json:"results"`
	}
	if err := json.Unmarshal([]byte(trimmed), &payload); err != nil {
		return nil
	}

	var out []SkipIntervalDTO
	seen := make(map[string]bool)
	for _, r := range payload.Results {
		rawKind := strings.ToLower(strings.TrimSpace(r.SkipType))
		kind := rawKind
		switch rawKind {
		case "op", "mixed-op":
			kind = "op"
		case "ed", "mixed-ed":
			kind = "ed"
		default:
			continue
		}
		start := r.Interval.StartTime
		end := r.Interval.EndTime
		if start < 0 || end <= start+5 {
			continue
		}
		if seen[kind] {
			continue
		}
		seen[kind] = true
		label := "Skip Intro"
		if kind == "ed" {
			label = "Skip Outro"
		}
		out = append(out, SkipIntervalDTO{
			Type:      kind,
			StartTime: start,
			EndTime:   end,
			Label:     label,
		})
	}
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].StartTime < out[j].StartTime
	})
	return out
}

type introDBSegment struct {
	StartMs *float64 `json:"start_ms"`
	EndMs   *float64 `json:"end_ms"`
}

// ParseTheIntroDBResponse parses TheIntroDB v4 /media JSON into SkipIntervalDTO segments.
func ParseTheIntroDBResponse(rawJSON string) []SkipIntervalDTO {
	trimmed := strings.TrimSpace(rawJSON)
	if trimmed == "" {
		return nil
	}
	var payload struct {
		Intro   []introDBSegment `json:"intro"`
		Recap   []introDBSegment `json:"recap"`
		Credits []introDBSegment `json:"credits"`
	}
	if err := json.Unmarshal([]byte(trimmed), &payload); err != nil {
		return nil
	}

	var out []SkipIntervalDTO
	appendBest := func(kind, label string, list []introDBSegment) {
		for _, seg := range list {
			startSec := 0.0
			if seg.StartMs != nil {
				startSec = *seg.StartMs / 1000.0
			}
			if seg.EndMs == nil {
				continue
			}
			endSec := *seg.EndMs / 1000.0
			if startSec < 0 || endSec <= startSec+5 {
				continue
			}
			out = append(out, SkipIntervalDTO{
				Type:      kind,
				StartTime: startSec,
				EndTime:   endSec,
				Label:     label,
			})
			return
		}
	}
	appendBest("op", "Skip Intro", payload.Intro)
	appendBest("recap", "Skip Recap", payload.Recap)
	appendBest("ed", "Skip Outro", payload.Credits)

	sort.SliceStable(out, func(i, j int) bool {
		return out[i].StartTime < out[j].StartTime
	})
	return out
}

func mergeSkipIntervals(primary, secondary []SkipIntervalDTO) []SkipIntervalDTO {
	if len(primary) == 0 && len(secondary) == 0 {
		return nil
	}
	seen := make(map[string]bool)
	var out []SkipIntervalDTO
	for _, iv := range primary {
		if !seen[iv.Type] {
			seen[iv.Type] = true
			out = append(out, iv)
		}
	}
	for _, iv := range secondary {
		if !seen[iv.Type] {
			seen[iv.Type] = true
			out = append(out, iv)
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].StartTime < out[j].StartTime
	})
	return out
}

func fetchURLBody(ctx context.Context, targetURL string) (string, bool) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return "", false
	}
	req.Header.Set("User-Agent", "Mozilla/5.0")
	req.Header.Set("Accept", "application/json")
	resp, doErr := (&http.Client{Timeout: 4 * time.Second}).Do(req)
	if doErr != nil {
		return "", false
	}
	defer resp.Body.Close()
	bodyBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", false
	}
	return string(bodyBytes), true
}

func (s *Server) HandleAnimeSkipTimes(w http.ResponseWriter, r *http.Request) {
	mediaID := strings.TrimSpace(r.URL.Query().Get("mediaId"))
	title := strings.TrimSpace(r.URL.Query().Get("title"))
	format := strings.TrimSpace(r.URL.Query().Get("format"))
	origin := strings.TrimSpace(r.URL.Query().Get("origin"))
	seasonNum, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("season")))
	epNum, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("episode")))
	tmdbHint, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("tmdbId")))
	if seasonNum <= 0 {
		seasonNum = 1
	}
	if epNum <= 0 {
		epNum = 1
	}

	refs := s.resolveMediaRefs(r.Context(), mediaID, title, format, origin, seasonNum, true, true)
	if refs.TMDBID <= 0 && tmdbHint > 0 {
		refs.TMDBID = tmdbHint
	}

	if refs.MALID <= 0 && refs.TMDBID <= 0 {
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "malId": 0, "tmdbId": 0, "intervals": []SkipIntervalDTO{}})
		return
	}

	cacheKey := fmt.Sprintf("skiptimes:v2:%d:%d:s%de%d", refs.MALID, refs.TMDBID, seasonNum, epNum)
	if s.Cache != nil {
		if raw, ok := s.Cache.Get(r.Context(), cacheKey); ok && raw != "" {
			var cached []SkipIntervalDTO
			if json.Unmarshal([]byte(raw), &cached) == nil {
				auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "malId": refs.MALID, "tmdbId": refs.TMDBID, "intervals": cached})
				return
			}
		}
	}

	reqCtx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()

	var aniIntervals []SkipIntervalDTO
	if refs.MALID > 0 {
		apiURL := fmt.Sprintf("%s/skip-times/%d/%d?types=op&types=ed&types=mixed-op&types=mixed-ed&episodeLength=0", aniSkipAPIBase, refs.MALID, epNum)
		if body, ok := fetchURLBody(reqCtx, apiURL); ok {
			aniIntervals = ParseAniSkipResponse(body)
		}
	}

	var introDBIntervals []SkipIntervalDTO
	if refs.TMDBID > 0 && len(aniIntervals) < 2 {
		idbURL := fmt.Sprintf("%s/media?tmdb_id=%d&season=%d&episode=%d", theIntroDBAPIBase, refs.TMDBID, seasonNum, epNum)
		if body, ok := fetchURLBody(reqCtx, idbURL); ok {
			introDBIntervals = ParseTheIntroDBResponse(body)
		}
	}

	intervals := mergeSkipIntervals(aniIntervals, introDBIntervals)
	if intervals == nil {
		intervals = []SkipIntervalDTO{}
	}
	if s.Cache != nil {
		// Short TTL for empty results so newly added episodes pick up timestamps soon after indexing.
		ttl := 10 * time.Minute
		if len(intervals) > 0 {
			ttl = 24 * time.Hour
		}
		if b, mErr := json.Marshal(intervals); mErr == nil {
			s.Cache.Set(r.Context(), cacheKey, string(b), ttl)
		}
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "malId": refs.MALID, "tmdbId": refs.TMDBID, "intervals": intervals})
}
