package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"streamflix-api/internal/auth"
)

// SubtitleTrackDTO represents a normalized external subtitle/caption track served as WebVTT.
type SubtitleTrackDTO struct {
	ID       string `json:"id"`
	Label    string `json:"label"`
	Language string `json:"language"`
	URL      string `json:"url"`
	Source   string `json:"source"` // "viu" | "wyzie"
}

const (
	subtitleCacheTTL       = 12 * time.Hour
	subtitleMaxTracks      = 14
	subtitleMaxBodyBytes   = 2 << 20 // 2 MB
	wyzieSubtitlesEndpoint = "https://sub.wyzie.ru/search"
)

var (
	srtTimestampRe = regexp.MustCompile(`(\d{1,2}:\d{2}:\d{2}),(\d{3})`)
	digitsOnlyRe   = regexp.MustCompile(`^\d+$`)
	subtitleKeyRe  = regexp.MustCompile(`(?i)(?:subtitle|subtitles|caption|captions|sub_link|sub_url|subs|en_sub|vtt|srt)`)
)

var langLabelMap = map[string]string{
	"en":  "English",
	"eng": "English",
	"sw":  "Swahili",
	"swa": "Swahili",
	"fr":  "French",
	"fra": "French",
	"es":  "Spanish",
	"spa": "Spanish",
	"ar":  "Arabic",
	"ara": "Arabic",
	"pt":  "Portuguese",
	"por": "Portuguese",
	"de":  "German",
	"deu": "German",
	"it":  "Italian",
	"ita": "Italian",
	"ja":  "Japanese",
	"jpn": "Japanese",
	"ko":  "Korean",
	"kor": "Korean",
	"zh":  "Chinese",
	"zho": "Chinese",
	"hi":  "Hindi",
	"hin": "Hindi",
	"tr":  "Turkish",
	"tur": "Turkish",
	"ru":  "Russian",
	"rus": "Russian",
	"nl":  "Dutch",
	"nld": "Dutch",
	"id":  "Indonesian",
	"ind": "Indonesian",
}

func buildSubtitleProxyURL(rawURL string) string {
	return "/api/v1/subtitles/vtt?url=" + url.QueryEscape(strings.TrimSpace(rawURL))
}

func normalizeSubtitleLangLabel(rawLang, rawLabel string) (lang, label string) {
	lang = strings.ToLower(strings.TrimSpace(rawLang))
	label = strings.TrimSpace(rawLabel)
	if lang == "" && label != "" {
		low := strings.ToLower(label)
		if strings.HasPrefix(low, "english") {
			lang = "en"
		} else if len(low) == 2 || len(low) == 3 {
			if _, ok := langLabelMap[low]; ok {
				lang = low
			}
		}
	}
	if label == "" {
		if mapped, ok := langLabelMap[lang]; ok {
			label = mapped
		} else if lang != "" {
			label = strings.ToUpper(lang)
		} else {
			label = "English"
		}
	}
	if lang == "" {
		lang = "und"
	}
	return lang, label
}

func isLikelySubtitleURL(raw string) bool {
	u := strings.TrimSpace(raw)
	if !IsSafePublicIPTVURL(u) {
		return false
	}
	low := strings.ToLower(u)
	return strings.HasPrefix(low, "http://") || strings.HasPrefix(low, "https://")
}

func isEnglishLang(lang, label string) bool {
	l := strings.ToLower(strings.TrimSpace(lang))
	lb := strings.ToLower(strings.TrimSpace(label))
	return l == "en" || l == "eng" || strings.HasPrefix(l, "en-") || strings.HasPrefix(lb, "english")
}

func sortSubtitleTracksEnglishFirst(tracks []SubtitleTrackDTO) {
	sort.SliceStable(tracks, func(i, j int) bool {
		ei := isEnglishLang(tracks[i].Language, tracks[i].Label)
		ej := isEnglishLang(tracks[j].Language, tracks[j].Label)
		if ei != ej {
			return ei
		}
		if tracks[i].Source != tracks[j].Source {
			return tracks[i].Source == "viu"
		}
		return strings.ToLower(tracks[i].Label) < strings.ToLower(tracks[j].Label)
	})
}

// ExtractViuSubtitlesFromJSON recursively inspects a Viu movie/episode JSON payload
// for embedded subtitle/caption arrays, language maps, or direct URL strings.
func ExtractViuSubtitlesFromJSON(raw []byte) []SubtitleTrackDTO {
	if len(raw) == 0 {
		return nil
	}
	var root any
	if json.Unmarshal(raw, &root) != nil {
		return nil
	}

	seen := make(map[string]bool)
	var out []SubtitleTrackDTO

	addTrack := func(rawURL, rawLang, rawLabel string) {
		u := strings.TrimSpace(rawURL)
		if u == "" || seen[u] || !isLikelySubtitleURL(u) {
			return
		}
		seen[u] = true
		lang, label := normalizeSubtitleLangLabel(rawLang, rawLabel)
		out = append(out, SubtitleTrackDTO{
			ID:       fmt.Sprintf("viu-%d", len(out)+1),
			Label:    label,
			Language: lang,
			URL:      buildSubtitleProxyURL(u),
			Source:   "viu",
		})
	}

	var walk func(node any, keyHint string, underSub bool)
	walk = func(node any, keyHint string, underSub bool) {
		if node == nil || len(out) >= subtitleMaxTracks {
			return
		}
		switch v := node.(type) {
		case string:
			low := strings.ToLower(strings.TrimSpace(v))
			if (underSub || subtitleKeyRe.MatchString(keyHint) || strings.Contains(low, ".vtt") || strings.Contains(low, ".srt")) &&
				!strings.Contains(low, ".m3u8") && !strings.Contains(low, ".mp4") && !strings.Contains(low, ".mkv") {
				if strings.HasPrefix(low, "http://") || strings.HasPrefix(low, "https://") {
					addTrack(v, keyHint, "")
				}
			}
		case []any:
			for _, elem := range v {
				walk(elem, keyHint, underSub || subtitleKeyRe.MatchString(keyHint))
			}
		case map[string]any:
			// Check if this object itself looks like a subtitle descriptor
			rawURL := firstMapString(v, "url", "link", "file", "src", "path", "subtitle_url", "sub_link", "vtt", "srt")
			rawLang := firstMapString(v, "lang", "language", "code", "srclang", "lang_code")
			rawLabel := firstMapString(v, "label", "name", "title", "display")
			if rawURL != "" {
				low := strings.ToLower(rawURL)
				looksSub := underSub ||
					subtitleKeyRe.MatchString(keyHint) ||
					strings.Contains(low, ".vtt") ||
					strings.Contains(low, ".srt") ||
					(rawLang != "" && !strings.Contains(low, ".m3u8") && !strings.Contains(low, ".mp4"))
				if looksSub && !strings.Contains(low, ".m3u8") && !strings.Contains(low, ".mp4") {
					addTrack(rawURL, rawLang, rawLabel)
					return
				}
			}
			for k, child := range v {
				isSubKey := underSub || subtitleKeyRe.MatchString(k)
				walk(child, k, isSubKey)
			}
		}
	}

	walk(root, "", false)
	if len(out) == 0 {
		return nil
	}
	sortSubtitleTracksEnglishFirst(out)
	return out
}

func firstMapString(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if val, ok := m[k]; ok {
			if s, ok := val.(string); ok && strings.TrimSpace(s) != "" {
				return strings.TrimSpace(s)
			}
		}
	}
	return ""
}

// ConvertSRTToWebVTT converts raw SRT (or passes through existing WebVTT) cleanly to WebVTT.
func ConvertSRTToWebVTT(raw []byte) string {
	s := string(raw)
	s = strings.TrimPrefix(s, "\xef\xbb\xbf")
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	trimmed := strings.TrimSpace(s)
	if trimmed == "" {
		return "WEBVTT\n\n"
	}
	if strings.HasPrefix(trimmed, "WEBVTT") {
		return trimmed + "\n"
	}

	blocks := strings.Split(trimmed, "\n\n")
	var out strings.Builder
	out.WriteString("WEBVTT\n\n")
	for _, block := range blocks {
		lines := strings.Split(strings.TrimSpace(block), "\n")
		if len(lines) == 0 {
			continue
		}
		startIdx := 0
		if len(lines) > 1 && digitsOnlyRe.MatchString(strings.TrimSpace(lines[0])) && strings.Contains(lines[1], "-->") {
			startIdx = 1
		}
		if startIdx >= len(lines) {
			continue
		}
		if !strings.Contains(lines[startIdx], "-->") {
			continue
		}
		timeLine := srtTimestampRe.ReplaceAllString(lines[startIdx], "$1.$2")
		out.WriteString(timeLine)
		out.WriteByte('\n')
		for i := startIdx + 1; i < len(lines); i++ {
			out.WriteString(lines[i])
			out.WriteByte('\n')
		}
		out.WriteByte('\n')
	}
	return out.String()
}

// ParseWyzieSubtitles normalizes Wyzie Subs JSON results into deduplicated WebVTT proxy tracks.
func ParseWyzieSubtitles(raw []byte) []SubtitleTrackDTO {
	if len(raw) == 0 {
		return nil
	}
	var entries []struct {
		ID                any    `json:"id"`
		URL               string `json:"url"`
		Display           string `json:"display"`
		Language          string `json:"language"`
		Format            string `json:"format"`
		IsHearingImpaired bool   `json:"isHearingImpaired"`
	}
	if json.Unmarshal(raw, &entries) != nil || len(entries) == 0 {
		return nil
	}

	langStdSeen := make(map[string]bool)
	langCcSeen := make(map[string]bool)
	seenURL := make(map[string]bool)
	var out []SubtitleTrackDTO

	for _, e := range entries {
		u := strings.TrimSpace(e.URL)
		if u == "" || seenURL[u] || !isLikelySubtitleURL(u) {
			continue
		}
		fmtLow := strings.ToLower(strings.TrimSpace(e.Format))
		if fmtLow != "" && fmtLow != "srt" && fmtLow != "vtt" && fmtLow != "webvtt" {
			continue
		}
		lang, label := normalizeSubtitleLangLabel(e.Language, e.Display)
		if e.IsHearingImpaired {
			if langCcSeen[lang] {
				continue
			}
			langCcSeen[lang] = true
			if !strings.Contains(strings.ToUpper(label), "CC") && !strings.Contains(strings.ToUpper(label), "SDH") {
				label += " (CC)"
			}
		} else {
			if langStdSeen[lang] {
				continue
			}
			langStdSeen[lang] = true
		}
		seenURL[u] = true
		idStr := fmt.Sprintf("wyzie-%v", e.ID)
		if strings.TrimSpace(idStr) == "wyzie-<nil>" {
			idStr = fmt.Sprintf("wyzie-%d", len(out)+1)
		}
		out = append(out, SubtitleTrackDTO{
			ID:       idStr,
			Label:    label,
			Language: lang,
			URL:      buildSubtitleProxyURL(u),
			Source:   "wyzie",
		})
	}
	sortSubtitleTracksEnglishFirst(out)
	if len(out) > subtitleMaxTracks {
		out = out[:subtitleMaxTracks]
	}
	return out
}

// HandleGetSubtitles looks up external VOD subtitles (SRT/WebVTT) via TMDB ID + Wyzie Subs.
// GET /api/v1/subtitles?mediaId=&tmdbId=&title=&format=&season=&episode=&year=
func (s *Server) HandleGetSubtitles(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	mediaID := strings.TrimSpace(q.Get("mediaId"))
	title := strings.TrimSpace(q.Get("title"))
	format := strings.ToLower(strings.TrimSpace(q.Get("format")))
	if format != "series" && format != "tv" {
		format = "movie"
	} else {
		format = "series"
	}
	tmdbHint, _ := strconv.Atoi(strings.TrimSpace(q.Get("tmdbId")))
	season, _ := strconv.Atoi(strings.TrimSpace(q.Get("season")))
	episode, _ := strconv.Atoi(strings.TrimSpace(q.Get("episode")))
	year, _ := strconv.Atoi(strings.TrimSpace(q.Get("year")))

	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()

	tmdbID := tmdbHint
	if tmdbID <= 0 && (mediaID != "" || title != "") {
		tmdbID = s.resolveFreeTMDBID(ctx, mediaID, format, title, year, tmdbHint)
	}
	if tmdbID <= 0 {
		auth.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":        true,
			"tmdbId":    0,
			"subtitles": []SubtitleTrackDTO{},
		})
		return
	}

	cacheKey := fmt.Sprintf("subtitles:v1:%d:%s:%d:%d", tmdbID, format, season, episode)
	if s.Cache != nil {
		if raw, ok := s.Cache.Get(ctx, cacheKey); ok && raw != "" {
			var cached []SubtitleTrackDTO
			if json.Unmarshal([]byte(raw), &cached) == nil {
				auth.WriteJSON(w, http.StatusOK, map[string]any{
					"ok":        true,
					"tmdbId":    tmdbID,
					"subtitles": cached,
				})
				return
			}
		}
	}

	params := url.Values{}
	params.Set("id", strconv.Itoa(tmdbID))
	params.Set("format", "srt,vtt")
	if format == "series" && season > 0 && episode > 0 {
		params.Set("season", strconv.Itoa(season))
		params.Set("episode", strconv.Itoa(episode))
	}

	reqCtx, reqCancel := context.WithTimeout(ctx, 6*time.Second)
	defer reqCancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, wyzieSubtitlesEndpoint+"?"+params.Encode(), nil)
	if err != nil {
		auth.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":        true,
			"tmdbId":    tmdbID,
			"subtitles": []SubtitleTrackDTO{},
		})
		return
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "StreamOS/1.0")

	resp, err := http.DefaultClient.Do(req)
	if err != nil || resp == nil {
		auth.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":        true,
			"tmdbId":    tmdbID,
			"subtitles": []SubtitleTrackDTO{},
		})
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		auth.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":        true,
			"tmdbId":    tmdbID,
			"subtitles": []SubtitleTrackDTO{},
		})
		return
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, subtitleMaxBodyBytes))
	if err != nil {
		auth.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":        true,
			"tmdbId":    tmdbID,
			"subtitles": []SubtitleTrackDTO{},
		})
		return
	}
	subs := ParseWyzieSubtitles(body)
	if subs == nil {
		subs = []SubtitleTrackDTO{}
	}
	if s.Cache != nil && len(subs) > 0 {
		if b, mErr := json.Marshal(subs); mErr == nil {
			s.Cache.Set(ctx, cacheKey, string(b), subtitleCacheTTL)
		}
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"tmdbId":    tmdbID,
		"subtitles": subs,
	})
}

// HandleSubtitleVTTProxy proxies an external SRT or VTT subtitle file and serves UTF-8 WebVTT.
// GET /api/v1/subtitles/vtt?url=
func (s *Server) HandleSubtitleVTTProxy(w http.ResponseWriter, r *http.Request) {
	rawURL := strings.TrimSpace(r.URL.Query().Get("url"))
	if !isLikelySubtitleURL(rawURL) {
		http.Error(w, "invalid subtitle url", http.StatusBadRequest)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		http.Error(w, "failed to create request", http.StatusBadGateway)
		return
	}
	req.Header.Set("Accept", "text/vtt, text/plain, application/x-subrip, */*")
	req.Header.Set("User-Agent", "StreamOS/1.0")
	resp, err := http.DefaultClient.Do(req)
	if err != nil || resp == nil {
		http.Error(w, "subtitle fetch failed", http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		http.Error(w, "subtitle upstream rejected", http.StatusBadGateway)
		return
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, subtitleMaxBodyBytes))
	if err != nil {
		http.Error(w, "subtitle read failed", http.StatusBadGateway)
		return
	}
	vtt := ConvertSRTToWebVTT(body)
	w.Header().Set("Content-Type", "text/vtt; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age=86400")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, vtt)
}
