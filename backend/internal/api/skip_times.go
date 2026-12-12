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
		kind := strings.ToLower(strings.TrimSpace(r.SkipType))
		if kind != "op" && kind != "ed" {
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

func (s *Server) HandleAnimeSkipTimes(w http.ResponseWriter, r *http.Request) {
	mediaID := strings.TrimSpace(r.URL.Query().Get("mediaId"))
	title := strings.TrimSpace(r.URL.Query().Get("title"))
	seasonNum, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("season")))
	epNum, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("episode")))
	if epNum <= 0 {
		epNum = 1
	}

	var malID int
	if mediaID != "" && s.Pool != nil {
		var dbTitle string
		_ = s.Pool.QueryRow(r.Context(), `SELECT COALESCE(mal_id, 0), title FROM media_items WHERE id = $1 LIMIT 1`, mediaID).Scan(&malID, &dbTitle)
		if title == "" {
			title = dbTitle
		}
	}

	if malID <= 0 && title != "" && s.AnimeEngine != nil {
		lookupCtx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
		malID = s.AnimeEngine.ResolveAniListMALID(lookupCtx, title, max(1, seasonNum))
		cancel()
		if malID > 0 && mediaID != "" && s.Pool != nil {
			_, _ = s.Pool.Exec(r.Context(), `UPDATE media_items SET mal_id = $2 WHERE id = $1 AND COALESCE(mal_id, 0) = 0`, mediaID, malID)
		}
	}

	if malID <= 0 {
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "malId": 0, "intervals": []SkipIntervalDTO{}})
		return
	}

	cacheKey := fmt.Sprintf("skiptimes:v1:%d:%d", malID, epNum)
	if s.Cache != nil {
		if raw, ok := s.Cache.Get(r.Context(), cacheKey); ok && raw != "" {
			var cached []SkipIntervalDTO
			if json.Unmarshal([]byte(raw), &cached) == nil {
				auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "malId": malID, "intervals": cached})
				return
			}
		}
	}

	reqCtx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
	defer cancel()
	apiURL := fmt.Sprintf("https://api.aniskip.com/v2/skip-times/%d/%d?types=op&types=ed&episodeLength=0", malID, epNum)
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, apiURL, nil)
	var intervals []SkipIntervalDTO
	if err == nil {
		req.Header.Set("User-Agent", "Mozilla/5.0")
		req.Header.Set("Accept", "application/json")
		resp, doErr := (&http.Client{Timeout: 4 * time.Second}).Do(req)
		if doErr == nil {
			bodyBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
			resp.Body.Close()
			if resp.StatusCode >= 200 && resp.StatusCode < 300 {
				intervals = ParseAniSkipResponse(string(bodyBytes))
			}
		}
	}
	if intervals == nil {
		intervals = []SkipIntervalDTO{}
	}
	if s.Cache != nil {
		if b, mErr := json.Marshal(intervals); mErr == nil {
			s.Cache.Set(r.Context(), cacheKey, string(b), 24*time.Hour)
		}
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "malId": malID, "intervals": intervals})
}
