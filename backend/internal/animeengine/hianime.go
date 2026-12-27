package animeengine

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

var (
	megaPlayDataIDRe    = regexp.MustCompile(`(?i)data-id=["'](\d+)["']`)
	megaPlayMalTargetRe = regexp.MustCompile(`(?i)/stream/mal/(\d+)/(\d+)(?:/(sub|dub))?`)
)

// flexInt parses JSON integers encoded either as numbers (12) or strings ("12").
type flexInt int

func (f *flexInt) UnmarshalJSON(data []byte) error {
	raw := strings.TrimSpace(string(data))
	if raw == "" || raw == "null" || raw == `""` {
		*f = 0
		return nil
	}
	if len(raw) >= 2 && raw[0] == '"' && raw[len(raw)-1] == '"' {
		var s string
		if err := json.Unmarshal(data, &s); err == nil {
			n, _ := strconv.Atoi(strings.TrimSpace(s))
			*f = flexInt(n)
			return nil
		}
	}
	var n int
	if err := json.Unmarshal(data, &n); err == nil {
		*f = flexInt(n)
		return nil
	}
	var fl float64
	if err := json.Unmarshal(data, &fl); err == nil {
		*f = flexInt(int(fl))
		return nil
	}
	*f = 0
	return nil
}

// flexString parses JSON scalar values encoded as strings or numbers.
type flexString string

func (f *flexString) UnmarshalJSON(data []byte) error {
	raw := strings.TrimSpace(string(data))
	if raw == "" || raw == "null" {
		*f = ""
		return nil
	}
	if raw[0] == '"' {
		var s string
		if err := json.Unmarshal(data, &s); err == nil {
			*f = flexString(strings.TrimSpace(s))
			return nil
		}
	}
	*f = flexString(raw)
	return nil
}

type hiAnimeItemJSON struct {
	ID             string     `json:"_id"`
	AltID          string     `json:"id"`
	Title          string     `json:"title"`
	MalID          flexInt    `json:"mal_id"`
	AlternateTitle string     `json:"alternateTitle"`
	Image          string     `json:"image"`
	LandScapeImage string     `json:"landScapeImage"`
	Synopsis       string     `json:"synopsis"`
	Genres         []string   `json:"genres"`
	Japanese       string     `json:"Japanese"`
	English        string     `json:"English"`
	Type           string     `json:"Type"`
	TotalEpisodes  flexInt    `json:"totalEpisodes"`
	Status         string     `json:"Status"`
	Aired          string     `json:"Aired"`
	Duration       string     `json:"Duration"`
	Score          flexString `json:"Score"`
	Rating         flexString `json:"Rating"`
	TotalSubbed    flexInt         `json:"totalSubbed"`
	TotalDubbed    flexInt         `json:"totalDubbed"`
	TotalSub       flexInt         `json:"totalSub"`
	Slug           string          `json:"slug"`
	Slugs          []*string       `json:"slugs"`
	Episodes       json.RawMessage `json:"episodes"`
}

func extractHiAnimeSubCount(raw json.RawMessage) int {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return 0
	}
	var epObj struct {
		Sub flexInt `json:"sub"`
		Dub flexInt `json:"dub"`
	}
	if json.Unmarshal(trimmed, &epObj) == nil {
		return int(epObj.Sub)
	}
	return 0
}

type hiAnimeWrappedItemJSON struct {
	Anime *hiAnimeItemJSON `json:"anime"`
}

type hiAnimeLatestEpEntryJSON struct {
	EpisodeNumber flexInt          `json:"episodeNumber"`
	AnimeInfo     *hiAnimeItemJSON `json:"anime_info"`
}

type hiAnimeHomeResponse struct {
	Featured        []hiAnimeWrappedItemJSON `json:"featured"`
	Trending        hiAnimePageResponse      `json:"trending"`
	Popular         hiAnimePageResponse      `json:"popular"`
	CurrentlyAiring hiAnimePageResponse      `json:"currentlyAiring"`
	FinishedAiring  hiAnimePageResponse      `json:"finishedAiring"`
	LatestAnime     hiAnimePageResponse      `json:"latestAnime"`
	LatestEpisodes  struct {
		Episodes []hiAnimeLatestEpEntryJSON `json:"episodes"`
	} `json:"latestEpisodes"`
}

type hiAnimePageResponse struct {
	Animes []hiAnimeItemJSON `json:"animes"`
}

type hiAnimeDetailResponse struct {
	Anime *hiAnimeItemJSON `json:"anime"`
}

type hiAnimeEpisodeJSON struct {
	ID            string    `json:"_id"`
	AltID         string    `json:"id"`
	EpisodeNumber flexInt   `json:"episodeNumber"`
	Title         string    `json:"title"`
	Slug          string    `json:"slug"`
	Slugs         []*string `json:"slugs"`
	Link          struct {
		Sub []string `json:"sub"`
		Dub []string `json:"dub"`
	} `json:"link"`
}

type hiAnimeEpisodesPageJSON struct {
	Total    flexInt              `json:"total"`
	Episodes []hiAnimeEpisodeJSON `json:"episodes"`
}

type hiAnimeEpisodeDetailJSON struct {
	Episode *hiAnimeEpisodeJSON `json:"episode"`
	Anime   *hiAnimeItemJSON    `json:"anime"`
}

func hiAnimeHeaders() map[string]string {
	return map[string]string{
		"Origin":  "https://hianimes.se",
		"Referer": HiAnimeBase,
		"Accept":  "application/json",
	}
}

func firstNonEmptySlug(primary string, list []*string) string {
	if s := strings.TrimSpace(primary); s != "" {
		return s
	}
	for _, ptr := range list {
		if ptr != nil {
			if s := strings.TrimSpace(*ptr); s != "" {
				return s
			}
		}
	}
	return ""
}

// ExtractHiAnimeShowSlug extracts the show slug from a HiAnime detail URL.
func ExtractHiAnimeShowSlug(rawURL string) string {
	trimmed := strings.TrimSpace(rawURL)
	if !strings.HasPrefix(trimmed, HiAnimeBase+"anime/") {
		return ""
	}
	slug := strings.TrimPrefix(trimmed, HiAnimeBase+"anime/")
	if qIdx := strings.IndexAny(slug, "?#"); qIdx >= 0 {
		slug = slug[:qIdx]
	}
	return strings.Trim(slug, "/")
}

// ExtractHiAnimeWatchSlug extracts the episode slug from a HiAnime watch URL.
func ExtractHiAnimeWatchSlug(rawURL string) string {
	trimmed := strings.TrimSpace(rawURL)
	if !strings.HasPrefix(trimmed, HiAnimeBase+"watch/") {
		return ""
	}
	slug := strings.TrimPrefix(trimmed, HiAnimeBase+"watch/")
	if qIdx := strings.IndexAny(slug, "?#"); qIdx >= 0 {
		slug = slug[:qIdx]
	}
	return strings.Trim(slug, "/")
}

// ExtractMegaPlayMALTarget extracts (malID, epNum) from zokoanime/megaplay MAL stream URLs.
func ExtractMegaPlayMALTarget(linkURL string, fallbackMAL int, fallbackEp int) (int, int) {
	malID := fallbackMAL
	epNum := fallbackEp
	if m := megaPlayMalTargetRe.FindStringSubmatch(linkURL); len(m) >= 3 {
		if parsedMAL, err := strconv.Atoi(m[1]); err == nil && parsedMAL > 0 {
			malID = parsedMAL
		}
		if parsedEp, err := strconv.Atoi(m[2]); err == nil && parsedEp > 0 {
			epNum = parsedEp
		}
	}
	if epNum <= 0 {
		epNum = 1
	}
	return malID, epNum
}

// BuildMegaPlayURL builds an ad-free MegaPlay embed URL for a MAL ID and episode number.
func BuildMegaPlayURL(malID, epNum int, lang string) string {
	if malID <= 0 {
		return ""
	}
	if epNum <= 0 {
		epNum = 1
	}
	if lang != "dub" {
		lang = "sub"
	}
	return fmt.Sprintf("%s/stream/mal/%d/%d/%s?autostart=true&asi=0", MegaPlayBase, malID, epNum, lang)
}

func hiAnimeToCatalogItem(raw hiAnimeItemJSON, defaultBadge string) (CatalogItem, bool) {
	slug := firstNonEmptySlug(raw.Slug, raw.Slugs)
	title := cleanText(firstNonEmpty(raw.English, raw.Title))
	if title == "" {
		title = cleanText(raw.Title)
	}
	if slug == "" || title == "" {
		return CatalogItem{}, false
	}

	mediaType := "series"
	if strings.EqualFold(strings.TrimSpace(raw.Type), "movie") || LooksLikeMovieTitle(title) {
		mediaType = "movie"
	}

	epCount := max(int(raw.TotalSubbed), int(raw.TotalSub))
	if subCount := extractHiAnimeSubCount(raw.Episodes); subCount > epCount {
		epCount = subCount
	}
	totalEps := max(epCount, int(raw.TotalEpisodes))
	if epCount == 0 {
		epCount = totalEps
	}

	lowerStatus := strings.ToLower(strings.TrimSpace(raw.Status))
	if epCount == 0 && (strings.Contains(lowerStatus, "not yet aired") || strings.Contains(lowerStatus, "upcoming")) {
		return CatalogItem{}, false
	}

	poster := strings.TrimSpace(raw.Image)
	banner := strings.TrimSpace(raw.LandScapeImage)
	if banner == "" {
		banner = poster
	}

	year := ParseReleaseYear(raw.Aired)
	if year == 0 {
		year = ParseReleaseYear(title)
	}

	rating := strings.TrimSpace(string(raw.Score))
	if rating == "" || rating == "N/A" {
		rating = "HD"
	}

	badge := defaultBadge
	if epCount > 0 {
		badge = fmt.Sprintf("Ep %d • Sub", epCount)
	} else if badge == "" {
		if mediaType == "movie" {
			badge = "Movie • HD"
		} else {
			badge = "HD • Sub"
		}
	}

	genre := strings.Join(raw.Genres, ", ")
	if genre == "" {
		genre = "Anime"
	}

	return CatalogItem{
		ID:          "ha_" + slug,
		Provider:    ProviderHA,
		Type:        mediaType,
		Title:       title,
		Genre:       genre,
		Rating:      rating,
		Duration:    firstNonEmpty(strings.TrimSpace(raw.Duration), "24 min"),
		Desc:        cleanText(raw.Synopsis),
		Poster:      poster,
		Banner:      banner,
		DetailURL:   HiAnimeBase + "anime/" + slug,
		CurrentEp:   epCount,
		TotalEps:    totalEps,
		Badge:       badge,
		ReleaseYear: year,
	}, true
}

// ParseHiAnimeHomeCatalog extracts series and movies from https://animehot.cc/api/home JSON.
func ParseHiAnimeHomeCatalog(rawJSON string) ([]CatalogItem, []CatalogItem) {
	if strings.TrimSpace(rawJSON) == "" {
		return nil, nil
	}
	var payload hiAnimeHomeResponse
	if err := json.Unmarshal([]byte(rawJSON), &payload); err != nil {
		return nil, nil
	}

	var series, movies []CatalogItem
	seen := make(map[string]bool)
	ingestItem := func(raw hiAnimeItemJSON, epHint int, badge string) {
		item, ok := hiAnimeToCatalogItem(raw, badge)
		if !ok || seen[item.ID] {
			return
		}
		if epHint > item.CurrentEp {
			item.CurrentEp = epHint
			item.TotalEps = max(item.TotalEps, epHint)
			item.Badge = fmt.Sprintf("Ep %d • Sub", epHint)
		}
		seen[item.ID] = true
		if item.Type == "movie" {
			movies = append(movies, item)
		} else {
			series = append(series, item)
		}
	}
	ingestList := func(list []hiAnimeItemJSON, badge string) {
		for _, entry := range list {
			ingestItem(entry, 0, badge)
		}
	}

	for _, ep := range payload.LatestEpisodes.Episodes {
		if ep.AnimeInfo != nil {
			ingestItem(*ep.AnimeInfo, int(ep.EpisodeNumber), "New • Sub")
		}
	}
	ingestList(payload.CurrentlyAiring.Animes, "Airing • Sub")
	ingestList(payload.Trending.Animes, "Trending • HD")
	ingestList(payload.Popular.Animes, "Popular • HD")
	for _, entry := range payload.Featured {
		if entry.Anime != nil {
			ingestItem(*entry.Anime, 0, "Featured • HD")
		}
	}
	ingestList(payload.LatestAnime.Animes, "Latest • HD")
	ingestList(payload.FinishedAiring.Animes, "Complete • Sub")
	return series, movies
}

// ParseHiAnimePageCatalog extracts items from https://animehot.cc/api/anime?page=N JSON.
func ParseHiAnimePageCatalog(rawJSON string) []CatalogItem {
	if strings.TrimSpace(rawJSON) == "" {
		return nil
	}
	var payload hiAnimePageResponse
	if err := json.Unmarshal([]byte(rawJSON), &payload); err != nil {
		return nil
	}
	out := make([]CatalogItem, 0, len(payload.Animes))
	for _, raw := range payload.Animes {
		if item, ok := hiAnimeToCatalogItem(raw, ""); ok {
			out = append(out, item)
		}
	}
	return out
}

// ParseHiAnimeSearchCatalog parses items from POST https://animehot.cc/api/search JSON array.
func ParseHiAnimeSearchCatalog(rawJSON string) []CatalogItem {
	if strings.TrimSpace(rawJSON) == "" {
		return nil
	}
	var rawItems []hiAnimeItemJSON
	if err := json.Unmarshal([]byte(rawJSON), &rawItems); err != nil {
		return nil
	}
	out := make([]CatalogItem, 0, len(rawItems))
	for _, raw := range rawItems {
		if item, ok := hiAnimeToCatalogItem(raw, ""); ok {
			out = append(out, item)
		}
	}
	return out
}

// ParseHiAnimeDetails constructs ShowDetails and Episodes from anime detail + episode page JSONs.
func ParseHiAnimeDetails(detailJSON string, episodePageJSONs []string, detailURL string) (*ShowDetails, error) {
	var detailWrap hiAnimeDetailResponse
	if err := json.Unmarshal([]byte(detailJSON), &detailWrap); err != nil || detailWrap.Anime == nil {
		return nil, fmt.Errorf("invalid HiAnime show payload")
	}
	item, ok := hiAnimeToCatalogItem(*detailWrap.Anime, "")
	if !ok {
		return nil, fmt.Errorf("incomplete HiAnime show payload")
	}

	seasonNum := InferSeasonInfo(item.Title, "", 1).Season
	var episodes []EpisodeItem
	seenTargets := make(map[string]bool)

	for _, pageRaw := range episodePageJSONs {
		if strings.TrimSpace(pageRaw) == "" {
			continue
		}
		var epPage hiAnimeEpisodesPageJSON
		if err := json.Unmarshal([]byte(pageRaw), &epPage); err != nil {
			continue
		}
		for _, ep := range epPage.Episodes {
			epSlug := firstNonEmptySlug(ep.Slug, ep.Slugs)
			if epSlug == "" {
				continue
			}
			target := HiAnimeBase + "watch/" + epSlug
			if seenTargets[target] {
				continue
			}
			seenTargets[target] = true
			num := int(ep.EpisodeNumber)
			if num <= 0 {
				num = len(episodes) + 1
			}
			epTitle := cleanText(ep.Title)
			if epTitle == "" || strings.EqualFold(epTitle, fmt.Sprintf("Episode %d", num)) {
				epTitle = fmt.Sprintf("Episode %d", num)
			}
			episodes = append(episodes, EpisodeItem{
				Season:      seasonNum,
				SeasonLabel: fmt.Sprintf("Season %d", seasonNum),
				Number:      strconv.Itoa(num),
				NumericNum:  num,
				Title:       epTitle,
				Target:      target,
			})
		}
	}

	sort.SliceStable(episodes, func(i, j int) bool {
		return episodes[i].NumericNum > episodes[j].NumericNum
	})

	yearStr := ""
	if item.ReleaseYear > 0 {
		yearStr = strconv.Itoa(item.ReleaseYear)
	}
	return &ShowDetails{
		ID:           item.ID,
		Provider:     ProviderHA,
		DetailURL:    detailURL,
		Title:        item.Title,
		Desc:         item.Desc,
		Genre:        item.Genre,
		Poster:       item.Poster,
		Banner:       item.Banner,
		Year:         yearStr,
		Rating:       item.Rating,
		SeasonsCount: max(1, seasonNum),
		TotalEps:     max(item.TotalEps, len(episodes)),
		Episodes:     episodes,
	}, nil
}

func (e *Engine) hiAnimePostSearchRaw(ctx context.Context, query string) []hiAnimeItemJSON {
	trimmed := strings.TrimSpace(query)
	if trimmed == "" {
		return nil
	}

	var bodyStr string
	if e.customFetcher {
		bodyStr = e.safeFetch(ctx, HiAnimeAPIBase+"/search?q="+url.QueryEscape(trimmed), hiAnimeHeaders())
	} else {
		payloadBytes, err := json.Marshal(map[string]string{"title": trimmed})
		if err != nil {
			return nil
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, HiAnimeAPIBase+"/search", bytes.NewReader(payloadBytes))
		if err != nil {
			return nil
		}
		req.Header.Set("User-Agent", userAgent)
		req.Header.Set("Content-Type", "application/json")
		for k, v := range hiAnimeHeaders() {
			req.Header.Set(k, v)
		}
		client := &http.Client{Timeout: 10 * time.Second, Transport: animeIPv4Transport}
		resp, err := client.Do(req)
		if err != nil {
			log.Printf("[animeengine] hianime search POST failed for %q: %v", trimmed, err)
			return nil
		}
		defer resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			log.Printf("[animeengine] hianime search POST HTTP %d for %q", resp.StatusCode, trimmed)
			return nil
		}
		raw, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
		if err != nil {
			return nil
		}
		bodyStr = string(raw)
	}

	var items []hiAnimeItemJSON
	if err := json.Unmarshal([]byte(bodyStr), &items); err != nil {
		return nil
	}
	return items
}

func (e *Engine) searchHiAnimeCatalog(ctx context.Context, query string) []CatalogItem {
	rawItems := e.hiAnimePostSearchRaw(ctx, query)
	if len(rawItems) == 0 {
		return nil
	}
	out := make([]CatalogItem, 0, len(rawItems))
	for _, raw := range rawItems {
		if item, ok := hiAnimeToCatalogItem(raw, ""); ok {
			out = append(out, item)
		}
	}
	return out
}

func (e *Engine) loadHiAnimeShowDetails(ctx context.Context, detailURL string) (*ShowDetails, error) {
	slug := ExtractHiAnimeShowSlug(detailURL)
	if slug == "" {
		return nil, fmt.Errorf("invalid HiAnime detail url")
	}
	detailRaw := e.safeFetch(ctx, HiAnimeAPIBase+"/anime/"+url.PathEscape(slug), hiAnimeHeaders())
	if detailRaw == "" {
		return nil, fmt.Errorf("failed to load HiAnime show details")
	}
	var detailWrap hiAnimeDetailResponse
	if err := json.Unmarshal([]byte(detailRaw), &detailWrap); err != nil || detailWrap.Anime == nil {
		return nil, fmt.Errorf("invalid HiAnime detail JSON")
	}
	aid := strings.TrimSpace(firstNonEmpty(detailWrap.Anime.ID, detailWrap.Anime.AltID))
	if aid == "" {
		return nil, fmt.Errorf("HiAnime show missing internal id")
	}

	const pageSize = 50
	firstPageURL := fmt.Sprintf("%s/episodes/%s?start=1&end=%d", HiAnimeAPIBase, url.PathEscape(aid), pageSize)
	firstPageRaw := e.safeFetch(ctx, firstPageURL, hiAnimeHeaders())
	episodePages := []string{firstPageRaw}

	var firstMeta hiAnimeEpisodesPageJSON
	if json.Unmarshal([]byte(firstPageRaw), &firstMeta) == nil && int(firstMeta.Total) > pageSize {
		total := min(int(firstMeta.Total), 500)
		var mu sync.Mutex
		var wg sync.WaitGroup
		for start := pageSize + 1; start <= total; start += pageSize {
			end := min(start+pageSize-1, total)
			wg.Add(1)
			go func(s, en int) {
				defer wg.Done()
				pageURL := fmt.Sprintf("%s/episodes/%s?start=%d&end=%d", HiAnimeAPIBase, url.PathEscape(aid), s, en)
				raw := e.safeFetch(ctx, pageURL, hiAnimeHeaders())
				if raw != "" {
					mu.Lock()
					episodePages = append(episodePages, raw)
					mu.Unlock()
				}
			}(start, end)
		}
		wg.Wait()
	}

	return ParseHiAnimeDetails(detailRaw, episodePages, detailURL)
}

func (e *Engine) verifyMegaPlayURL(ctx context.Context, embedURL string) bool {
	if embedURL == "" {
		return false
	}
	htmlBody := e.safeFetch(ctx, embedURL, map[string]string{"Referer": HiAnimeBase})
	if htmlBody == "" {
		return false
	}
	m := megaPlayDataIDRe.FindStringSubmatch(htmlBody)
	if len(m) < 2 {
		return false
	}
	dataID := strings.TrimSpace(m[1])
	if dataID == "" {
		return false
	}
	sourcesURL := fmt.Sprintf("%s/stream/getSources?id=%s", MegaPlayBase, url.QueryEscape(dataID))
	sourcesRaw := e.safeFetch(ctx, sourcesURL, map[string]string{
		"Referer":          embedURL,
		"Origin":           MegaPlayBase,
		"X-Requested-With": "XMLHttpRequest",
		"Accept":           "application/json",
	})
	return strings.Contains(sourcesRaw, `"enc"`) || strings.Contains(sourcesRaw, `"sources"`)
}

func (e *Engine) resolveHiAnimeEpisodeURLs(ctx context.Context, episodeTarget, showTitle string, seasonNum, wantEp int, proxySecret string) *StreamResolution {
	epSlug := ExtractHiAnimeWatchSlug(episodeTarget)
	if epSlug == "" {
		return nil
	}
	raw := e.safeFetch(ctx, HiAnimeAPIBase+"/episode/"+url.PathEscape(epSlug), hiAnimeHeaders())
	if raw == "" {
		return nil
	}
	var detail hiAnimeEpisodeDetailJSON
	if err := json.Unmarshal([]byte(raw), &detail); err != nil {
		return nil
	}

	malID := 0
	title := strings.TrimSpace(showTitle)
	if detail.Anime != nil {
		malID = int(detail.Anime.MalID)
		if title == "" {
			title = cleanText(firstNonEmpty(detail.Anime.English, detail.Anime.Title))
		}
	}
	epNum := wantEp
	linkHint := ""
	if detail.Episode != nil {
		if int(detail.Episode.EpisodeNumber) > 0 {
			epNum = int(detail.Episode.EpisodeNumber)
		}
		if len(detail.Episode.Link.Sub) > 0 {
			linkHint = detail.Episode.Link.Sub[0]
		} else if len(detail.Episode.Link.Dub) > 0 {
			linkHint = detail.Episode.Link.Dub[0]
		}
	}
	malID, epNum = ExtractMegaPlayMALTarget(linkHint, malID, epNum)
	if title != "" && seasonNum <= 0 {
		seasonNum = InferSeasonInfo(title, "", 1).Season
	}

	var ggRes, axRes *StreamResolution
	var subOK, dubOK bool
	subURL := BuildMegaPlayURL(malID, epNum, "sub")
	dubURL := BuildMegaPlayURL(malID, epNum, "dub")

	var wg sync.WaitGroup
	if title != "" {
		wg.Add(2)
		go func() {
			defer wg.Done()
			ggCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
			defer cancel()
			ggRes = e.resolveAnimeGGFallback(ggCtx, title, max(1, seasonNum), epNum, proxySecret)
		}()
		go func() {
			defer wg.Done()
			axCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
			defer cancel()
			axRes = e.resolveAnimeXinCrossSearch(axCtx, title, epNum, proxySecret)
		}()
	}
	if subURL != "" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			mpCtx, cancel := context.WithTimeout(ctx, 7*time.Second)
			defer cancel()
			subOK = e.verifyMegaPlayURL(mpCtx, subURL)
		}()
	}
	wg.Wait()

	// Prefer direct ad-free MP4 from AnimeGG, then AnimeXin English Dailymotion/Ok.ru/Rumble,
	// keeping verified MegaPlay sub/dub cleanly as fallback.
	if ggRes != nil && len(ggRes.URLs) > 0 {
		return ggRes
	}
	if axRes != nil && len(axRes.URLs) > 0 {
		return axRes
	}
	if subOK && subURL != "" {
		return &StreamResolution{
			StreamType:  "iframe",
			URLs:        []string{subURL},
			DurationSec: 0,
		}
	}
	if dubURL != "" {
		mpCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
		dubOK = e.verifyMegaPlayURL(mpCtx, dubURL)
		cancel()
		if dubOK {
			return &StreamResolution{
				StreamType:  "iframe",
				URLs:        []string{dubURL},
				DurationSec: 0,
			}
		}
	}
	if title != "" {
		if aniRes := e.resolveAniListFallback(ctx, title, "", max(1, seasonNum), epNum, proxySecret); aniRes != nil && len(aniRes.URLs) > 0 {
			return aniRes
		}
		if ldRes := e.resolveLuciferCrossSearch(ctx, title, epNum, proxySecret); ldRes != nil && len(ldRes.URLs) > 0 {
			return ldRes
		}
	}
	return nil
}

// resolveHiAnimeFallback searches HiAnime (animehot.cc API + cached JP->English index)
// for a matching series/season and resolves AnimeGG direct MP4s or a verified MegaPlay embed URL.
func (e *Engine) resolveHiAnimeFallback(ctx context.Context, showTitle, jpTitle string, wantSeason, wantEp int, proxySecret string) *StreamResolution {
	title := strings.TrimSpace(showTitle)
	if title == "" && strings.TrimSpace(jpTitle) == "" {
		return nil
	}
	if wantEp <= 0 {
		wantEp = 1
	}

	type haCandidate struct {
		Item  hiAnimeItemJSON
		Score int
	}
	seenID := make(map[string]bool)
	var candidates []haCandidate
	addCandidate := func(item hiAnimeItemJSON, bonus int) {
		key := firstNonEmpty(firstNonEmpty(item.ID, item.AltID), firstNonEmptySlug(item.Slug, item.Slugs))
		if key == "" && item.MalID > 0 {
			key = fmt.Sprintf("mal:%d", int(item.MalID))
		}
		if key == "" {
			key = NormalizeTitle(firstNonEmpty(item.English, item.Title))
		}
		if key == "" || seenID[key] {
			return
		}
		seenID[key] = true
		candTitle := firstNonEmpty(item.English, item.Title)
		altText := strings.TrimSpace(item.AlternateTitle + " " + item.Japanese)
		epCount := max(int(item.TotalSubbed), int(item.TotalEpisodes))
		score := scoreAnimeCandidateMatch(title, jpTitle, candTitle, altText, epCount, wantSeason, wantEp) + bonus
		if item.MalID > 0 {
			score += 10
		}
		candidates = append(candidates, haCandidate{Item: item, Score: score})
	}

	if normJP := NormalizeTitle(jpTitle); normJP != "" {
		if raw, ok := e.cache.Get(ctx, "animeengine:ha:jp:"+normJP); ok {
			var cached hiAnimeItemJSON
			if json.Unmarshal([]byte(raw), &cached) == nil {
				addCandidate(cached, 60)
			}
		}
	}

	queries := cleanAnimeGGSearchQueries(title)
	if trimmedJP := strings.TrimSpace(jpTitle); trimmedJP != "" {
		queries = append(queries, trimmedJP)
		if baseJP := strings.TrimSpace(seriesBaseStripRe.ReplaceAllString(trimmedJP, "")); baseJP != "" && baseJP != trimmedJP {
			queries = append(queries, baseJP)
		}
	}

	for _, q := range queries {
		for _, item := range e.hiAnimePostSearchRaw(ctx, q) {
			addCandidate(item, 0)
		}
		if len(candidates) > 0 {
			sort.SliceStable(candidates, func(i, j int) bool {
				return candidates[i].Score > candidates[j].Score
			})
			if candidates[0].Score >= 70 {
				break
			}
		}
	}

	if len(candidates) == 0 || candidates[0].Score < 35 {
		return nil
	}

	sort.SliceStable(candidates, func(i, j int) bool {
		return candidates[i].Score > candidates[j].Score
	})

	limit := min(2, len(candidates))
	for _, cand := range candidates[:limit] {
		candTitle := cleanText(firstNonEmpty(cand.Item.English, cand.Item.Title))
		if candTitle != "" && NormalizeTitle(candTitle) != NormalizeTitle(title) {
			if ggRes := e.resolveAnimeGGFallback(ctx, candTitle, wantSeason, wantEp, proxySecret); ggRes != nil && len(ggRes.URLs) > 0 {
				return ggRes
			}
		}
		malID := int(cand.Item.MalID)
		if malID <= 0 {
			continue
		}
		subURL := BuildMegaPlayURL(malID, wantEp, "sub")
		if subURL != "" && e.verifyMegaPlayURL(ctx, subURL) {
			return &StreamResolution{
				StreamType:  "iframe",
				URLs:        []string{subURL},
				DurationSec: 0,
			}
		}
		dubURL := BuildMegaPlayURL(malID, wantEp, "dub")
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

func (e *Engine) indexHiAnimeItems(ctx context.Context, rawItems []hiAnimeItemJSON) {
	const jpIndexTTL = 12 * time.Hour
	for _, item := range rawItems {
		normJP := NormalizeTitle(item.Japanese)
		if normJP == "" {
			continue
		}
		if b, err := json.Marshal(item); err == nil {
			e.cache.Set(ctx, "animeengine:ha:jp:"+normJP, string(b), jpIndexTTL)
		}
	}
}

func (e *Engine) indexHiAnimeHomeAndPages(ctx context.Context, homeJSON string, pageJSONs ...string) {
	if strings.TrimSpace(homeJSON) != "" {
		var home hiAnimeHomeResponse
		if json.Unmarshal([]byte(homeJSON), &home) == nil {
			var batch []hiAnimeItemJSON
			for _, f := range home.Featured {
				if f.Anime != nil {
					batch = append(batch, *f.Anime)
				}
			}
			batch = append(batch, home.Trending.Animes...)
			batch = append(batch, home.Popular.Animes...)
			batch = append(batch, home.CurrentlyAiring.Animes...)
			batch = append(batch, home.FinishedAiring.Animes...)
			batch = append(batch, home.LatestAnime.Animes...)
			for _, ep := range home.LatestEpisodes.Episodes {
				if ep.AnimeInfo != nil {
					batch = append(batch, *ep.AnimeInfo)
				}
			}
			e.indexHiAnimeItems(ctx, batch)
		}
	}
	for _, pageRaw := range pageJSONs {
		if strings.TrimSpace(pageRaw) == "" {
			continue
		}
		var page hiAnimePageResponse
		if json.Unmarshal([]byte(pageRaw), &page) == nil {
			e.indexHiAnimeItems(ctx, page.Animes)
		}
	}
}
