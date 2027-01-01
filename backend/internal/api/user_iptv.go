package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"streamflix-api/internal/auth"
	"streamflix-api/internal/iptv"
	"streamflix-api/internal/metadata"
	"streamflix-api/internal/sportsengine"
)

type LinkedViuAccountDTO struct {
	UserID      string `json:"userId"`
	Email       string `json:"email"`
	Username    string `json:"username,omitempty"`
	DisplayName string `json:"displayName,omitempty"`
	IsCurrent   bool   `json:"isCurrent,omitempty"`
}

type UserIPTVSourceDTO struct {
	ID                  string                `json:"id"`
	Label               string                `json:"label"`
	SourceKind          string                `json:"sourceKind"`
	M3UURL              string                `json:"m3uUrl,omitempty"`
	XtreamHost          string                `json:"xtreamHost,omitempty"`
	XtreamUsername      string                `json:"xtreamUsername,omitempty"`
	IsActive            bool                  `json:"isActive"`
	Status              string                `json:"status,omitempty"`
	StatusMessage       string                `json:"statusMessage,omitempty"`
	LinkedAccountsCount int                   `json:"linkedAccountsCount,omitempty"`
	LinkedAccounts      []LinkedViuAccountDTO `json:"linkedAccounts,omitempty"`
	CreatedAt           string                `json:"createdAt,omitempty"`
}

// SortLinkedViuAccounts orders the current user first, then sorts deterministically by username, display name, and email.
func SortLinkedViuAccounts(accounts []LinkedViuAccountDTO) {
	sort.Slice(accounts, func(i, j int) bool {
		if accounts[i].IsCurrent != accounts[j].IsCurrent {
			return accounts[i].IsCurrent
		}
		ki := strings.ToLower(firstNonEmptyString(accounts[i].Username, accounts[i].DisplayName, accounts[i].Email))
		kj := strings.ToLower(firstNonEmptyString(accounts[j].Username, accounts[j].DisplayName, accounts[j].Email))
		if ki != kj {
			return ki < kj
		}
		ei := strings.ToLower(strings.TrimSpace(accounts[i].Email))
		ej := strings.ToLower(strings.TrimSpace(accounts[j].Email))
		if ei != ej {
			return ei < ej
		}
		return accounts[i].UserID < accounts[j].UserID
	})
}

type UserIPTVSourceHealthDTO struct {
	ID         string `json:"id"`
	Label      string `json:"label"`
	SourceKind string `json:"sourceKind"`
	Status     string `json:"status"` // "online" | "unavailable"
	Error      string `json:"error,omitempty"`
	Message    string `json:"message,omitempty"`
}

type PrivateIPTVMirrorDTO struct {
	Label      string `json:"label"`
	StreamURL  string `json:"streamUrl"`
	SourceType string `json:"sourceType"`
	Quality    string `json:"quality,omitempty"`
	Height     int    `json:"height,omitempty"`
	Provider   string `json:"provider,omitempty"`
}

type PrivateIPTVItemDTO struct {
	ID              string                 `json:"id"`
	Name            string                 `json:"name"`
	GroupTitle      string                 `json:"groupTitle"`
	LogoURL         string                 `json:"logoUrl"`
	Backdrop        string                 `json:"backdrop,omitempty"`
	Description     string                 `json:"description,omitempty"`
	StreamURL       string                 `json:"streamUrl"`
	SourceType      string                 `json:"sourceType"`
	Kind            string                 `json:"kind"` // "live" | "vod"
	Format          string                 `json:"format,omitempty"`
	Provider        string                 `json:"provider,omitempty"`
	Popular         bool                   `json:"popular,omitempty"`
	PopularityScore int                    `json:"popularityScore,omitempty"`
	Tracked         bool                   `json:"tracked,omitempty"`
	TrackGroup      string                 `json:"trackGroup,omitempty"`
	SportCategory   string                 `json:"sportCategory,omitempty"`
	Region          string                 `json:"region,omitempty"`
	EPGChannelID    string                 `json:"epgChannelId,omitempty"`
	NowPlaying      string                 `json:"nowPlaying,omitempty"`
	NowDescription  string                 `json:"nowDescription,omitempty"`
	NowIcon         string                 `json:"nowIcon,omitempty"`
	NowEnd          string                 `json:"nowEnd,omitempty"`
	NowProgressPct  int                    `json:"nowProgressPct,omitempty"`
	NextUp          string                 `json:"nextUp,omitempty"`
	Tags            string                 `json:"tags,omitempty"`
	EPGSlots        []iptv.EPGSlotDTO      `json:"epgSlots,omitempty"`
	Mirrors         []PrivateIPTVMirrorDTO `json:"mirrors,omitempty"`
}

func firstNonEmptyString(vals ...string) string {
	for _, v := range vals {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	return ""
}

var (
	iptvBracketRe    = regexp.MustCompile(`[\[\(][^\]\)]*(?:4k|uhd|fhd|hd|sd|1080p|720p|2160p|8k|dub|sub|eng|us|uk|en|19\d{2}|20\d{2})[^\]\)]*[\]\)]`)
	iptvPrefixTagRe  = regexp.MustCompile(`(?i)^(?:4k-nf|4k-top|8k|4k|uhd|fhd|hd|uk|us|usa|ir|en|nf|amz|vip|top|ke|za|sa|ng|gh|af|nollywood|showmax)\s*[-|:]\s*`)
	iptvQualityTokRe = regexp.MustCompile(`\b(?:4k|uhd|fhd|hd|sd|1080p|720p|2160p|8k|hevc|x265|x264|bluray|webrip|cam|ts|extended|unrated|remastered|multi)\b`)
	iptvYearTailRe   = regexp.MustCompile(`\b(?:19\d{2}|20\d{2})\s*$`)
	iptvMultiSpaceRe = regexp.MustCompile(`\s+`)
)

// CleanPrivateDisplayTitle trims noisy IPTV prefixes and resolution brackets for clean UI presentation.
func CleanPrivateDisplayTitle(title string) string {
	s := strings.TrimSpace(title)
	if s == "" {
		return ""
	}
	s = iptvPrefixTagRe.ReplaceAllString(s, "")
	s = iptvBracketRe.ReplaceAllString(s, " ")
	s = strings.TrimSpace(iptvMultiSpaceRe.ReplaceAllString(s, " "))
	s = strings.Trim(s, "-:| ")
	if s == "" {
		return strings.TrimSpace(title)
	}
	return s
}

// Is4KTitleVariant reports whether a title explicitly marks a 4K/UHD edition.
func Is4KTitleVariant(title string) bool {
	low := strings.ToLower(title)
	return strings.Contains(low, "4k") || strings.Contains(low, "uhd") || strings.Contains(low, "2160p") || strings.Contains(low, "8k")
}

// CanonicalIPTVTitleKey normalizes title names so "Spiderman", "Spider-Man", "Spider Man 4K", etc. merge cleanly.
func CanonicalIPTVTitleKey(title string) string {
	low := strings.ToLower(strings.TrimSpace(title))
	for {
		next := iptvPrefixTagRe.ReplaceAllString(low, "")
		if next == low {
			break
		}
		low = strings.TrimSpace(next)
	}
	low = iptvBracketRe.ReplaceAllString(low, " ")
	low = iptvQualityTokRe.ReplaceAllString(low, " ")
	low = strings.TrimSpace(iptvMultiSpaceRe.ReplaceAllString(low, " "))
	low = iptvYearTailRe.ReplaceAllString(low, "")
	var b strings.Builder
	for i := 0; i < len(low); i++ {
		c := low[i]
		if (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') {
			b.WriteByte(c)
		}
	}
	return b.String()
}

// CanonicalChannelKey normalizes Live TV station names cleanly across Viu, SkyCast, XMLTV, TVGuide, RadioTimes, and TVMaze.
func CanonicalChannelKey(name string) string {
	cleaned := strings.TrimSpace(name)
	for {
		next := iptvPrefixTagRe.ReplaceAllString(cleaned, "")
		if next == cleaned {
			break
		}
		cleaned = strings.TrimSpace(next)
	}
	return iptv.NormalizeChannelEPGKey(cleaned)
}

// ClassifyPrivateChannelCategory maps raw IPTV tags/names into standard StreamOS channel categories.
// Known station brands in the channel name take precedence over noisy provider folder/group tags.
func ClassifyPrivateChannelCategory(name, group string) string {
	lowName := strings.ToLower(strings.TrimSpace(name))
	lowGroup := strings.ToLower(strings.TrimSpace(group))
	isDiscoveryPlus := strings.Contains(lowName, "discovery+") || strings.Contains(lowName, "discovery plus") ||
		strings.Contains(lowGroup, "discovery+") || strings.Contains(lowGroup, "discovery plus")

	classifyText := func(txt string, allowDiscoveryPlus bool) string {
		switch {
		case (allowDiscoveryPlus && isDiscoveryPlus) ||
			strings.Contains(txt, "sport") || strings.Contains(txt, "espn") || strings.Contains(txt, "bein") ||
			strings.Contains(txt, "dazn") || strings.Contains(txt, "premier league") || strings.Contains(txt, "premier sports") ||
			strings.Contains(txt, "epl") || strings.Contains(txt, "nba") || strings.Contains(txt, "nfl") ||
			strings.Contains(txt, "ufc") || strings.Contains(txt, "tnt sport") || strings.Contains(txt, "bt sport") ||
			strings.Contains(txt, "eurosport") || strings.Contains(txt, "tsn") || strings.Contains(txt, "f1") ||
			strings.Contains(txt, "formula 1") || strings.Contains(txt, "golf") || strings.Contains(txt, "tennis") ||
			strings.Contains(txt, "arena") || strings.Contains(txt, "peacock") || strings.Contains(txt, "optus") ||
			strings.Contains(txt, "boxing") || strings.Contains(txt, "wwe") || strings.Contains(txt, "wrestling") ||
			strings.Contains(txt, "paramount+") || strings.Contains(txt, "paramount plus"):
			return "Sports"
		case strings.Contains(txt, "news") || strings.Contains(txt, "cnn") || strings.Contains(txt, "bbc world") ||
			strings.Contains(txt, "msnbc") || strings.Contains(txt, "cnbc") || strings.Contains(txt, "fox business") ||
			strings.Contains(txt, "al jazeera") || strings.Contains(txt, "bloomberg") || strings.Contains(txt, "euronews") ||
			strings.Contains(txt, "france 24") || strings.Contains(txt, "dw ") || strings.Contains(txt, "deutsche welle") ||
			strings.Contains(txt, "cgtn") || strings.Contains(txt, "nhk world") || strings.Contains(txt, "newsmax") ||
			strings.Contains(txt, "gb news"):
			return "News"
		case strings.Contains(txt, "mtv") || strings.Contains(txt, "vh1") || strings.Contains(txt, "trace") ||
			strings.Contains(txt, "channel o") || strings.Contains(txt, "bet soul") || strings.Contains(txt, "kiss tv") ||
			strings.Contains(txt, "kerrang") || strings.Contains(txt, "music") || strings.Contains(txt, "now 80s") ||
			strings.Contains(txt, "now 90s") || strings.Contains(txt, "now 70s") || strings.Contains(txt, "clubland"):
			return "Music"
		case strings.Contains(txt, "kid") || strings.Contains(txt, "cartoon") || strings.Contains(txt, "disney") ||
			strings.Contains(txt, "nick") || strings.Contains(txt, "cbeebies") || strings.Contains(txt, "cbbc") ||
			strings.Contains(txt, "boomerang") || strings.Contains(txt, "babytv") || strings.Contains(txt, "baby tv") ||
			strings.Contains(txt, "jimjam") || strings.Contains(txt, "akili") || strings.Contains(txt, "pbs kids"):
			return "Kids"
		case strings.Contains(txt, "movie") || strings.Contains(txt, "cinema") || strings.Contains(txt, "film") ||
			strings.Contains(txt, "hbo") || strings.Contains(txt, "showtime") || strings.Contains(txt, "starz") ||
			strings.Contains(txt, "cinemax") || strings.Contains(txt, "tcm") || strings.Contains(txt, "turner classic") ||
			strings.Contains(txt, "mmovies") || strings.Contains(txt, "hallmark") || strings.Contains(txt, "amc"):
			return "Movies"
		case strings.Contains(txt, "doc") || (!isDiscoveryPlus && strings.Contains(txt, "discovery")) ||
			strings.Contains(txt, "nat geo") || strings.Contains(txt, "national geographic") ||
			strings.Contains(txt, "history") || strings.Contains(txt, "animal planet") ||
			strings.Contains(txt, "curiosity") || strings.Contains(txt, "smithsonian") ||
			strings.Contains(txt, "love nature") || strings.Contains(txt, "viasat explore") ||
			strings.Contains(txt, "viasat nature") || strings.Contains(txt, "tlc") || strings.Contains(txt, "hgtv") ||
			strings.Contains(txt, "food network") || strings.Contains(txt, "travel channel"):
			return "Documentary"
		default:
			return ""
		}
	}

	if cat := classifyText(lowName, true); cat != "" {
		return cat
	}
	if cat := classifyText(lowGroup, false); cat != "" {
		return cat
	}
	return "Entertainment"
}

// ScorePrivateChannel ranks known popular sports & broadcast networks highest.
func ScorePrivateChannel(name, category, nowPlaying string) int {
	low := strings.ToLower(strings.TrimSpace(name))
	score := 40
	if category == "Sports" {
		score += 35
	} else if category == "News" || category == "Movies" {
		score += 15
	}
	if strings.TrimSpace(nowPlaying) != "" {
		score += 15
	}
	popularKeywords := []string{
		// Local East & South African networks prioritized first for local channel discovery
		"citizen tv", "ntv", "ktn", "k24", "tv47", "kbc", "inooro", "ramogi", "kameme",
		"maisha magic", "pearl magic", "mzansi", "sabc", "etv", "e.tv", "africa magic",
		"azam", "tbc", "trace africa", "channel o", "kenya", "south africa",
		// Popular global sports & broadcast networks
		"sky sports", "tnt sports", "bt sport", "bein", "supersport", "premier sports", "optus sport",
		"espn", "dazn", "fox sports", "nbc", "usa network", "peacock", "eurosport", "tsn",
		"bbc one", "bbc two", "itv", "channel 4", "sky news", "sky cinema", "cnn", "hbo",
		"discovery", "national geographic", "nat geo", "disney", "cartoon network",
	}
	for _, kw := range popularKeywords {
		if strings.Contains(low, kw) {
			score += 30
			break
		}
	}
	if score > 120 {
		score = 120
	}
	return score
}

var userIPTVClient = &http.Client{
	Timeout: 20 * time.Second,
}

func normalizeXtreamBaseHost(host string) string {
	h := strings.TrimSpace(host)
	if h == "" {
		return ""
	}
	if !strings.HasPrefix(strings.ToLower(h), "http://") && !strings.HasPrefix(strings.ToLower(h), "https://") {
		h = "http://" + h
	}
	h = strings.TrimRight(h, "/")
	for _, suffix := range []string{"/get.php", "/player_api.php"} {
		if idx := strings.Index(strings.ToLower(h), suffix); idx >= 0 {
			h = h[:idx]
		}
	}
	return strings.TrimRight(h, "/")
}

// ParseXtreamCredentialsFromM3UURL extracts Xtream host, username, and password from pasted get.php M3U URLs.
func ParseXtreamCredentialsFromM3UURL(rawURL string) (host, username, password string, ok bool) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" || !IsSafePublicIPTVURL(trimmed) {
		return "", "", "", false
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Host == "" {
		return "", "", "", false
	}
	if !strings.Contains(strings.ToLower(parsed.Path), "/get.php") {
		return "", "", "", false
	}
	q := parsed.Query()
	u := strings.TrimSpace(q.Get("username"))
	p := strings.TrimSpace(q.Get("password"))
	if u == "" || p == "" {
		return "", "", "", false
	}
	return parsed.Scheme + "://" + parsed.Host, u, p, true
}

// BuildXtreamM3UURL constructs a standard get.php?type=m3u_plus&output=ts playlist URL from Xtream credentials.
func BuildXtreamM3UURL(host, username, password string) string {
	h := normalizeXtreamBaseHost(host)
	u := strings.TrimSpace(username)
	p := strings.TrimSpace(password)
	if h == "" || u == "" || p == "" {
		return ""
	}
	q := url.Values{}
	q.Set("username", u)
	q.Set("password", p)
	q.Set("type", "m3u_plus")
	q.Set("output", "ts")
	return h + "/get.php?" + q.Encode()
}

// BuildXtreamPlayerAPIURL constructs a standard Xtream Codes player_api.php URL.
func BuildXtreamPlayerAPIURL(host, username, password, action, categoryID string) string {
	h := normalizeXtreamBaseHost(host)
	u := strings.TrimSpace(username)
	p := strings.TrimSpace(password)
	if h == "" || u == "" || p == "" {
		return ""
	}
	q := url.Values{}
	q.Set("username", u)
	q.Set("password", p)
	if act := strings.TrimSpace(action); act != "" {
		q.Set("action", act)
	}
	if cid := strings.TrimSpace(categoryID); cid != "" {
		q.Set("category_id", cid)
	}
	return h + "/player_api.php?" + q.Encode()
}

type xtreamCategory struct {
	CategoryID   string `json:"category_id"`
	CategoryName string `json:"category_name"`
}

func parseFlexInt(raw json.RawMessage) int {
	s := strings.TrimSpace(string(raw))
	s = strings.Trim(s, `"`)
	if s == "" || s == "null" {
		return 0
	}
	if v, err := strconv.Atoi(s); err == nil {
		return v
	}
	return 0
}

func isAdultOrJunkCategory(name string) bool {
	low := strings.ToLower(strings.TrimSpace(name))
	if low == "" {
		return true
	}
	for _, kw := range []string{"adult", "porn", "xxx", "18+", "erotic", "nsfw"} {
		if strings.Contains(low, kw) {
			return true
		}
	}
	return false
}

// SelectCuratedXtreamCategories filters adult/junk categories and prioritizes English/Sports/4K groups.
func SelectCuratedXtreamCategories(cats []xtreamCategory, isVOD bool, limit int) []xtreamCategory {
	if limit <= 0 {
		return nil
	}
	keywords := []string{"uk", "us|", "usa", "sport", "epl", "premier", "4k", "en|", "en ", "english"}
	if isVOD {
		keywords = []string{"top movies", "4k", "netflix", "english", "en ", "disney", "2026", "2025"}
	}
	var prioritized []xtreamCategory
	var nonAdult []xtreamCategory
	for _, c := range cats {
		if strings.TrimSpace(c.CategoryID) == "" || isAdultOrJunkCategory(c.CategoryName) {
			continue
		}
		nonAdult = append(nonAdult, c)
		low := strings.ToLower(c.CategoryName)
		matched := false
		for _, kw := range keywords {
			if strings.Contains(low, kw) {
				matched = true
				break
			}
		}
		if matched {
			prioritized = append(prioritized, c)
			if len(prioritized) >= limit {
				break
			}
		}
	}
	if len(prioritized) > 0 {
		return prioritized
	}
	if len(nonAdult) > limit {
		return nonAdult[:limit]
	}
	return nonAdult
}

func fetchXtreamJSONBytes(ctx context.Context, targetURL string, maxBytes int64) ([]byte, error) {
	if !IsSafePublicIPTVURL(targetURL) {
		return nil, fmt.Errorf("invalid or private Xtream URL")
	}
	reqCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "okhttp/4.9.3")
	req.Header.Set("Accept", "application/json,*/*")
	resp, err := userIPTVClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("xtream upstream returned HTTP %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, maxBytes))
}

// IsAccountUnavailableError reports whether an upstream provider error indicates expired, disabled, or invalid subscription credentials.
func IsAccountUnavailableError(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(strings.TrimSpace(err.Error()))
	for _, marker := range []string{
		"expired",
		"rejected",
		"authentication",
		"account status",
		"unauthorized",
		"forbidden",
		"http 401",
		"http 403",
		"http 511",
		"token may be expired",
		"subscription",
	} {
		if strings.Contains(msg, marker) {
			return true
		}
	}
	return false
}

// parseXtreamAccountStatusResponse validates user_info.auth, user_info.status, and numeric exp_date from Xtream player_api.php JSON.
func parseXtreamAccountStatusResponse(body []byte, now time.Time) error {
	var payload struct {
		UserInfo struct {
			Auth    json.RawMessage `json:"auth"`
			Status  string          `json:"status"`
			ExpDate json.RawMessage `json:"exp_date"`
			Message string          `json:"message"`
		} `json:"user_info"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return fmt.Errorf("invalid xtream auth response")
	}
	authStr := strings.ToLower(strings.Trim(strings.TrimSpace(string(payload.UserInfo.Auth)), `"`))
	if authStr != "1" && authStr != "true" {
		return fmt.Errorf("xtream authentication rejected (invalid credentials)")
	}
	if st := strings.ToLower(strings.TrimSpace(payload.UserInfo.Status)); st != "" && st != "active" {
		return fmt.Errorf("xtream account status is %q", payload.UserInfo.Status)
	}
	if expUnix := parseFlexInt(payload.UserInfo.ExpDate); expUnix > 0 && now.Unix() > int64(expUnix) {
		return fmt.Errorf("xtream account subscription expired")
	}
	return nil
}

// ValidateXtreamAccount verifies Xtream/SkyCast credentials, status, and expiration date against player_api.php.
func ValidateXtreamAccount(ctx context.Context, host, username, password string) error {
	apiURL := BuildXtreamPlayerAPIURL(host, username, password, "", "")
	body, err := fetchXtreamJSONBytes(ctx, apiURL, 512*1024)
	if err != nil {
		return err
	}
	return parseXtreamAccountStatusResponse(body, time.Now())
}

// FetchXtreamJSONCatalog loads curated Live TV and VOD streams directly from player_api.php.
func FetchXtreamJSONCatalog(ctx context.Context, host, username, password string) ([]PrivateIPTVItemDTO, []PrivateIPTVItemDTO, error) {
	baseHost := normalizeXtreamBaseHost(host)
	u := strings.TrimSpace(username)
	p := strings.TrimSpace(password)
	if baseHost == "" || u == "" || p == "" {
		return nil, nil, fmt.Errorf("missing xtream credentials")
	}
	if err := ValidateXtreamAccount(ctx, baseHost, u, p); err != nil {
		return nil, nil, err
	}

	var liveCats, vodCats, seriesCats []xtreamCategory
	var liveCatErr, vodCatErr, seriesCatErr error
	var wg sync.WaitGroup
	wg.Add(3)
	go func() {
		defer wg.Done()
		raw, err := fetchXtreamJSONBytes(ctx, BuildXtreamPlayerAPIURL(baseHost, u, p, "get_live_categories", ""), 4*1024*1024)
		if err != nil {
			liveCatErr = err
			return
		}
		liveCatErr = json.Unmarshal(raw, &liveCats)
	}()
	go func() {
		defer wg.Done()
		raw, err := fetchXtreamJSONBytes(ctx, BuildXtreamPlayerAPIURL(baseHost, u, p, "get_vod_categories", ""), 4*1024*1024)
		if err != nil {
			vodCatErr = err
			return
		}
		vodCatErr = json.Unmarshal(raw, &vodCats)
	}()
	go func() {
		defer wg.Done()
		raw, err := fetchXtreamJSONBytes(ctx, BuildXtreamPlayerAPIURL(baseHost, u, p, "get_series_categories", ""), 4*1024*1024)
		if err != nil {
			seriesCatErr = err
			return
		}
		seriesCatErr = json.Unmarshal(raw, &seriesCats)
	}()
	wg.Wait()

	if liveCatErr != nil && vodCatErr != nil && seriesCatErr != nil {
		return nil, nil, fmt.Errorf("xtream categories unavailable: %v", liveCatErr)
	}

	selLiveCats := SelectCuratedXtreamCategories(liveCats, false, 6)
	selVodCats := SelectCuratedXtreamCategories(vodCats, true, 5)
	selSeriesCats := SelectCuratedXtreamCategories(seriesCats, true, 4)

	type rawLiveRow struct {
		Name         string          `json:"name"`
		StreamID     json.RawMessage `json:"stream_id"`
		StreamIcon   string          `json:"stream_icon"`
		EPGChannelID string          `json:"epg_channel_id"`
		IsAdult      json.RawMessage `json:"is_adult"`
	}
	type rawVodRow struct {
		Name               string          `json:"name"`
		StreamID           json.RawMessage `json:"stream_id"`
		StreamIcon         string          `json:"stream_icon"`
		IsAdult            json.RawMessage `json:"is_adult"`
		ContainerExtension string          `json:"container_extension"`
		Plot               string          `json:"plot"`
		Description        string          `json:"description"`
		Overview           string          `json:"overview"`
	}
	type rawSeriesRow struct {
		Name        string          `json:"name"`
		SeriesID    json.RawMessage `json:"series_id"`
		Cover       string          `json:"cover"`
		Plot        string          `json:"plot"`
		Description string          `json:"description"`
		Overview    string          `json:"overview"`
	}

	liveBuckets := make([][]PrivateIPTVItemDTO, len(selLiveCats))
	vodBuckets := make([][]PrivateIPTVItemDTO, len(selVodCats))
	seriesBuckets := make([][]PrivateIPTVItemDTO, len(selSeriesCats))

	sem := make(chan struct{}, 4)
	var fetchWG sync.WaitGroup

	for i, cat := range selLiveCats {
		fetchWG.Add(1)
		go func(idx int, c xtreamCategory) {
			defer fetchWG.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			raw, err := fetchXtreamJSONBytes(ctx, BuildXtreamPlayerAPIURL(baseHost, u, p, "get_live_streams", c.CategoryID), 8*1024*1024)
			if err != nil {
				return
			}
			var rows []rawLiveRow
			if json.Unmarshal(raw, &rows) != nil {
				return
			}
			bucket := make([]PrivateIPTVItemDTO, 0, len(rows))
			for _, r := range rows {
				name := strings.TrimSpace(r.Name)
				sid := parseFlexInt(r.StreamID)
				if sid <= 0 || name == "" || strings.HasPrefix(name, "###") || strings.HasPrefix(name, "---") || parseFlexInt(r.IsAdult) == 1 {
					continue
				}
				cat := ClassifyPrivateChannelCategory(name, c.CategoryName)
				popScore := ScorePrivateChannel(name, cat, "")
				streamURL := fmt.Sprintf("%s/live/%s/%s/%d.m3u8", baseHost, url.PathEscape(u), url.PathEscape(p), sid)
				bucket = append(bucket, PrivateIPTVItemDTO{
					ID:              fmt.Sprintf("iptv_ch_xt_%d", sid),
					Name:            name,
					GroupTitle:      cat,
					LogoURL:         strings.TrimSpace(r.StreamIcon),
					EPGChannelID:    strings.TrimSpace(r.EPGChannelID),
					StreamURL:       streamURL,
					SourceType:      "hls",
					Kind:            "live",
					Provider:        "xtream",
					Popular:         popScore >= 70,
					PopularityScore: popScore,
				})
			}
			liveBuckets[idx] = bucket
		}(i, cat)
	}

	for i, cat := range selVodCats {
		fetchWG.Add(1)
		go func(idx int, c xtreamCategory) {
			defer fetchWG.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			raw, err := fetchXtreamJSONBytes(ctx, BuildXtreamPlayerAPIURL(baseHost, u, p, "get_vod_streams", c.CategoryID), 8*1024*1024)
			if err != nil {
				return
			}
			var rows []rawVodRow
			if json.Unmarshal(raw, &rows) != nil {
				return
			}
			bucket := make([]PrivateIPTVItemDTO, 0, len(rows))
			for _, r := range rows {
				name := strings.TrimSpace(r.Name)
				sid := parseFlexInt(r.StreamID)
				if sid <= 0 || name == "" || strings.HasPrefix(name, "###") || strings.HasPrefix(name, "---") || parseFlexInt(r.IsAdult) == 1 {
					continue
				}
				ext := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(r.ContainerExtension)), ".")
				if ext == "" {
					ext = "mp4"
				}
				sourceType := "direct_url"
				if ext == "m3u8" {
					sourceType = "hls"
				}
				streamURL := fmt.Sprintf("%s/movie/%s/%s/%d.%s", baseHost, url.PathEscape(u), url.PathEscape(p), sid, url.PathEscape(ext))
				bucket = append(bucket, PrivateIPTVItemDTO{
					ID:          fmt.Sprintf("iptv_vod_xt_%d", sid),
					Name:        name,
					GroupTitle:  strings.TrimSpace(c.CategoryName),
					LogoURL:     strings.TrimSpace(r.StreamIcon),
					Backdrop:    strings.TrimSpace(r.StreamIcon),
					Description: firstNonEmptyString(r.Plot, r.Description, r.Overview),
					StreamURL:   streamURL,
					SourceType:  sourceType,
					Kind:        "vod",
					Format:      "movie",
					Provider:    "xtream",
				})
			}
			vodBuckets[idx] = bucket
		}(i, cat)
	}

	for i, cat := range selSeriesCats {
		fetchWG.Add(1)
		go func(idx int, c xtreamCategory) {
			defer fetchWG.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			raw, err := fetchXtreamJSONBytes(ctx, BuildXtreamPlayerAPIURL(baseHost, u, p, "get_series", c.CategoryID), 8*1024*1024)
			if err != nil {
				return
			}
			var rows []rawSeriesRow
			if json.Unmarshal(raw, &rows) != nil {
				return
			}
			bucket := make([]PrivateIPTVItemDTO, 0, len(rows))
			for _, r := range rows {
				name := strings.TrimSpace(r.Name)
				sid := parseFlexInt(r.SeriesID)
				if sid <= 0 || name == "" || strings.HasPrefix(name, "###") || strings.HasPrefix(name, "---") {
					continue
				}
				group := strings.TrimSpace(c.CategoryName)
				if group == "" {
					group = "Series"
				} else if !strings.Contains(strings.ToLower(group), "series") {
					group = "Series • " + group
				}
				bucket = append(bucket, PrivateIPTVItemDTO{
					ID:          fmt.Sprintf("iptv_series_xt_%d", sid),
					Name:        name,
					GroupTitle:  group,
					LogoURL:     strings.TrimSpace(r.Cover),
					Backdrop:    strings.TrimSpace(r.Cover),
					Description: firstNonEmptyString(r.Plot, r.Description, r.Overview),
					StreamURL:   fmt.Sprintf("/api/v1/user/xtream/series/play?seriesId=%d&season=1&episode=1", sid),
					SourceType:  "direct_url",
					Kind:        "vod",
					Format:      "series",
					Provider:    "xtream",
				})
			}
			seriesBuckets[idx] = bucket
		}(i, cat)
	}
	fetchWG.Wait()

	var allLive, allVod []PrivateIPTVItemDTO
	seen := make(map[string]bool)
	for _, b := range liveBuckets {
		for _, item := range b {
			if seen[item.ID] {
				continue
			}
			seen[item.ID] = true
			allLive = append(allLive, item)
			if len(allLive) >= 350 {
				break
			}
		}
		if len(allLive) >= 350 {
			break
		}
	}
	movieCount := 0
	for _, b := range vodBuckets {
		for _, item := range b {
			if seen[item.ID] {
				continue
			}
			seen[item.ID] = true
			allVod = append(allVod, item)
			movieCount++
			if movieCount >= 200 {
				break
			}
		}
		if movieCount >= 200 {
			break
		}
	}
	seriesCount := 0
	for _, b := range seriesBuckets {
		for _, item := range b {
			if seen[item.ID] {
				continue
			}
			seen[item.ID] = true
			allVod = append(allVod, item)
			seriesCount++
			if seriesCount >= 150 || len(allVod) >= 350 {
				break
			}
		}
		if seriesCount >= 150 || len(allVod) >= 350 {
			break
		}
	}

	if len(allLive) == 0 && len(allVod) == 0 {
		return nil, nil, fmt.Errorf("xtream catalog returned no playable streams")
	}
	return allLive, allVod, nil
}

// FetchXtreamFullCatalog loads the entirety of non-adult Live TV, VOD movies, and Series from an Xtream account.
func FetchXtreamFullCatalog(ctx context.Context, host, username, password string) ([]PrivateIPTVItemDTO, []PrivateIPTVItemDTO, error) {
	baseHost := normalizeXtreamBaseHost(host)
	u := strings.TrimSpace(username)
	p := strings.TrimSpace(password)
	if baseHost == "" || u == "" || p == "" {
		return nil, nil, fmt.Errorf("missing xtream credentials")
	}
	if err := ValidateXtreamAccount(ctx, baseHost, u, p); err != nil {
		return nil, nil, err
	}

	var liveCats, vodCats, seriesCats []xtreamCategory
	var wg sync.WaitGroup
	wg.Add(3)
	go func() {
		defer wg.Done()
		if raw, err := fetchXtreamJSONBytes(ctx, BuildXtreamPlayerAPIURL(baseHost, u, p, "get_live_categories", ""), 8*1024*1024); err == nil {
			_ = json.Unmarshal(raw, &liveCats)
		}
	}()
	go func() {
		defer wg.Done()
		if raw, err := fetchXtreamJSONBytes(ctx, BuildXtreamPlayerAPIURL(baseHost, u, p, "get_vod_categories", ""), 8*1024*1024); err == nil {
			_ = json.Unmarshal(raw, &vodCats)
		}
	}()
	go func() {
		defer wg.Done()
		if raw, err := fetchXtreamJSONBytes(ctx, BuildXtreamPlayerAPIURL(baseHost, u, p, "get_series_categories", ""), 8*1024*1024); err == nil {
			_ = json.Unmarshal(raw, &seriesCats)
		}
	}()
	wg.Wait()

	buildCatMaps := func(cats []xtreamCategory) (names map[string]string, adult map[string]bool, clean []xtreamCategory) {
		names = make(map[string]string, len(cats))
		adult = make(map[string]bool)
		for _, c := range cats {
			cid := strings.TrimSpace(c.CategoryID)
			if cid == "" {
				continue
			}
			if isAdultOrJunkCategory(c.CategoryName) {
				adult[cid] = true
				continue
			}
			names[cid] = strings.TrimSpace(c.CategoryName)
			clean = append(clean, c)
		}
		return
	}
	liveCatNames, liveAdult, cleanLiveCats := buildCatMaps(liveCats)
	vodCatNames, vodAdult, cleanVodCats := buildCatMaps(vodCats)
	seriesCatNames, seriesAdult, cleanSeriesCats := buildCatMaps(seriesCats)

	type rawLiveRow struct {
		Name       string          `json:"name"`
		StreamID     json.RawMessage `json:"stream_id"`
		StreamIcon   string          `json:"stream_icon"`
		EPGChannelID string          `json:"epg_channel_id"`
		CategoryID   string          `json:"category_id"`
		IsAdult      json.RawMessage `json:"is_adult"`
	}
	type rawVodRow struct {
		Name               string          `json:"name"`
		StreamID           json.RawMessage `json:"stream_id"`
		StreamIcon         string          `json:"stream_icon"`
		CategoryID         string          `json:"category_id"`
		IsAdult            json.RawMessage `json:"is_adult"`
		ContainerExtension string          `json:"container_extension"`
		Plot               string          `json:"plot"`
		Description        string          `json:"description"`
		Overview           string          `json:"overview"`
	}
	type rawSeriesRow struct {
		Name        string          `json:"name"`
		SeriesID    json.RawMessage `json:"series_id"`
		Cover       string          `json:"cover"`
		CategoryID  string          `json:"category_id"`
		Plot        string          `json:"plot"`
		Description string          `json:"description"`
		Overview    string          `json:"overview"`
	}

	const maxFullBytes = 48 * 1024 * 1024
	var liveRows []rawLiveRow
	var vodRows []rawVodRow
	var seriesRows []rawSeriesRow

	fetchFullOrCats := func(action string, cats []xtreamCategory, dest any) bool {
		fullCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
		defer cancel()
		if raw, err := fetchXtreamJSONBytes(fullCtx, BuildXtreamPlayerAPIURL(baseHost, u, p, action, ""), maxFullBytes); err == nil {
			if json.Unmarshal(raw, dest) == nil {
				return true
			}
		}
		return false
	}

	var fetchWG sync.WaitGroup
	fetchWG.Add(3)
	go func() {
		defer fetchWG.Done()
		if fetchFullOrCats("get_live_streams", cleanLiveCats, &liveRows) && len(liveRows) > 0 {
			return
		}
		if len(cleanLiveCats) == 0 {
			return
		}
		buckets := make([][]rawLiveRow, len(cleanLiveCats))
		sem := make(chan struct{}, 6)
		var cwg sync.WaitGroup
		for i, c := range cleanLiveCats {
			cwg.Add(1)
			go func(idx int, cat xtreamCategory) {
				defer cwg.Done()
				sem <- struct{}{}
				defer func() { <-sem }()
				if raw, err := fetchXtreamJSONBytes(ctx, BuildXtreamPlayerAPIURL(baseHost, u, p, "get_live_streams", cat.CategoryID), 8*1024*1024); err == nil {
					var rows []rawLiveRow
					if json.Unmarshal(raw, &rows) == nil {
						for j := range rows {
							if strings.TrimSpace(rows[j].CategoryID) == "" {
								rows[j].CategoryID = cat.CategoryID
							}
						}
						buckets[idx] = rows
					}
				}
			}(i, c)
		}
		cwg.Wait()
		for _, b := range buckets {
			liveRows = append(liveRows, b...)
		}
	}()
	go func() {
		defer fetchWG.Done()
		if fetchFullOrCats("get_vod_streams", cleanVodCats, &vodRows) && len(vodRows) > 0 {
			return
		}
		if len(cleanVodCats) == 0 {
			return
		}
		buckets := make([][]rawVodRow, len(cleanVodCats))
		sem := make(chan struct{}, 6)
		var cwg sync.WaitGroup
		for i, c := range cleanVodCats {
			cwg.Add(1)
			go func(idx int, cat xtreamCategory) {
				defer cwg.Done()
				sem <- struct{}{}
				defer func() { <-sem }()
				if raw, err := fetchXtreamJSONBytes(ctx, BuildXtreamPlayerAPIURL(baseHost, u, p, "get_vod_streams", cat.CategoryID), 8*1024*1024); err == nil {
					var rows []rawVodRow
					if json.Unmarshal(raw, &rows) == nil {
						for j := range rows {
							if strings.TrimSpace(rows[j].CategoryID) == "" {
								rows[j].CategoryID = cat.CategoryID
							}
						}
						buckets[idx] = rows
					}
				}
			}(i, c)
		}
		cwg.Wait()
		for _, b := range buckets {
			vodRows = append(vodRows, b...)
		}
	}()
	go func() {
		defer fetchWG.Done()
		if fetchFullOrCats("get_series", cleanSeriesCats, &seriesRows) && len(seriesRows) > 0 {
			return
		}
		if len(cleanSeriesCats) == 0 {
			return
		}
		buckets := make([][]rawSeriesRow, len(cleanSeriesCats))
		sem := make(chan struct{}, 6)
		var cwg sync.WaitGroup
		for i, c := range cleanSeriesCats {
			cwg.Add(1)
			go func(idx int, cat xtreamCategory) {
				defer cwg.Done()
				sem <- struct{}{}
				defer func() { <-sem }()
				if raw, err := fetchXtreamJSONBytes(ctx, BuildXtreamPlayerAPIURL(baseHost, u, p, "get_series", cat.CategoryID), 8*1024*1024); err == nil {
					var rows []rawSeriesRow
					if json.Unmarshal(raw, &rows) == nil {
						for j := range rows {
							if strings.TrimSpace(rows[j].CategoryID) == "" {
								rows[j].CategoryID = cat.CategoryID
							}
						}
						buckets[idx] = rows
					}
				}
			}(i, c)
		}
		cwg.Wait()
		for _, b := range buckets {
			seriesRows = append(seriesRows, b...)
		}
	}()
	fetchWG.Wait()

	allLive := make([]PrivateIPTVItemDTO, 0, len(liveRows))
	allVod := make([]PrivateIPTVItemDTO, 0, len(vodRows)+len(seriesRows))
	seen := make(map[string]bool, len(liveRows)+len(vodRows)+len(seriesRows))

	for _, r := range liveRows {
		name := strings.TrimSpace(r.Name)
		sid := parseFlexInt(r.StreamID)
		cid := strings.TrimSpace(r.CategoryID)
		if sid <= 0 || name == "" || strings.HasPrefix(name, "###") || strings.HasPrefix(name, "---") || parseFlexInt(r.IsAdult) == 1 || liveAdult[cid] {
			continue
		}
		id := fmt.Sprintf("iptv_ch_xt_%d", sid)
		if seen[id] {
			continue
		}
		seen[id] = true
		rawCatName := liveCatNames[cid]
		cat := ClassifyPrivateChannelCategory(name, rawCatName)
		popScore := ScorePrivateChannel(name, cat, "")
		streamURL := fmt.Sprintf("%s/live/%s/%s/%d.m3u8", baseHost, url.PathEscape(u), url.PathEscape(p), sid)
		allLive = append(allLive, PrivateIPTVItemDTO{
			ID:              id,
			Name:            name,
			GroupTitle:      cat,
			LogoURL:         strings.TrimSpace(r.StreamIcon),
			EPGChannelID:    strings.TrimSpace(r.EPGChannelID),
			StreamURL:       streamURL,
			SourceType:      "hls",
			Kind:            "live",
			Provider:        "xtream",
			Popular:         popScore >= 70,
			PopularityScore: popScore,
		})
	}

	for _, r := range vodRows {
		name := strings.TrimSpace(r.Name)
		sid := parseFlexInt(r.StreamID)
		cid := strings.TrimSpace(r.CategoryID)
		if sid <= 0 || name == "" || strings.HasPrefix(name, "###") || strings.HasPrefix(name, "---") || parseFlexInt(r.IsAdult) == 1 || vodAdult[cid] {
			continue
		}
		id := fmt.Sprintf("iptv_vod_xt_%d", sid)
		if seen[id] {
			continue
		}
		seen[id] = true
		ext := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(r.ContainerExtension)), ".")
		if ext == "" {
			ext = "mp4"
		}
		sourceType := "direct_url"
		if ext == "m3u8" {
			sourceType = "hls"
		}
		group := vodCatNames[cid]
		if group == "" {
			group = "Movies"
		}
		streamURL := fmt.Sprintf("%s/movie/%s/%s/%d.%s", baseHost, url.PathEscape(u), url.PathEscape(p), sid, url.PathEscape(ext))
		allVod = append(allVod, PrivateIPTVItemDTO{
			ID:          id,
			Name:        name,
			GroupTitle:  group,
			LogoURL:     strings.TrimSpace(r.StreamIcon),
			Backdrop:    strings.TrimSpace(r.StreamIcon),
			Description: firstNonEmptyString(r.Plot, r.Description, r.Overview),
			StreamURL:   streamURL,
			SourceType:  sourceType,
			Kind:        "vod",
			Format:      "movie",
			Provider:    "xtream",
		})
	}

	for _, r := range seriesRows {
		name := strings.TrimSpace(r.Name)
		sid := parseFlexInt(r.SeriesID)
		cid := strings.TrimSpace(r.CategoryID)
		if sid <= 0 || name == "" || strings.HasPrefix(name, "###") || strings.HasPrefix(name, "---") || seriesAdult[cid] {
			continue
		}
		id := fmt.Sprintf("iptv_series_xt_%d", sid)
		if seen[id] {
			continue
		}
		seen[id] = true
		group := seriesCatNames[cid]
		if group == "" {
			group = "Series"
		} else if !strings.Contains(strings.ToLower(group), "series") {
			group = "Series • " + group
		}
		allVod = append(allVod, PrivateIPTVItemDTO{
			ID:          id,
			Name:        name,
			GroupTitle:  group,
			LogoURL:     strings.TrimSpace(r.Cover),
			Backdrop:    strings.TrimSpace(r.Cover),
			Description: firstNonEmptyString(r.Plot, r.Description, r.Overview),
			StreamURL:   fmt.Sprintf("/api/v1/user/xtream/series/play?seriesId=%d&season=1&episode=1", sid),
			SourceType:  "direct_url",
			Kind:        "vod",
			Format:      "series",
			Provider:    "xtream",
		})
	}

	if len(allLive) == 0 && len(allVod) == 0 {
		return nil, nil, fmt.Errorf("xtream catalog returned no playable streams")
	}
	return allLive, allVod, nil
}

// IsSafePublicIPTVURL blocks localhost, loopback, link-local, and RFC1918 private destinations.
func IsSafePublicIPTVURL(rawURL string) bool {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return false
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return false
	}
	host := strings.ToLower(strings.TrimSpace(parsed.Hostname()))
	if host == "" || host == "localhost" || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") {
		return false
	}
	if ip := net.ParseIP(host); ip != nil {
		if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified() {
			return false
		}
	}
	return true
}

// ClassifyPrivateIPTVEntries separates parsed M3U entries into Live channels and VOD items.
func ClassifyPrivateIPTVEntries(entries []iptv.ChannelEntry) ([]PrivateIPTVItemDTO, []PrivateIPTVItemDTO) {
	var live, vod []PrivateIPTVItemDTO
	seen := make(map[string]bool, len(entries))
	for _, e := range entries {
		streamURL := strings.TrimSpace(e.StreamURL)
		if streamURL == "" || !IsSafePublicIPTVURL(streamURL) {
			continue
		}
		lowerURL := strings.ToLower(streamURL)
		lowerGroup := strings.ToLower(strings.TrimSpace(e.GroupTitle))

		isVOD := strings.Contains(lowerURL, "/movie/") ||
			strings.Contains(lowerURL, "/series/") ||
			strings.HasSuffix(lowerURL, ".mp4") ||
			strings.HasSuffix(lowerURL, ".mkv") ||
			strings.HasSuffix(lowerURL, ".avi") ||
			strings.Contains(lowerGroup, "vod") ||
			strings.Contains(lowerGroup, "movie") ||
			strings.Contains(lowerGroup, "series") ||
			strings.Contains(lowerGroup, "film")

		sourceType := "hls"
		if isVOD && (strings.HasSuffix(lowerURL, ".mp4") || strings.HasSuffix(lowerURL, ".mkv")) {
			sourceType = "direct_url"
		} else if !strings.Contains(lowerURL, ".m3u8") && !isVOD {
			sourceType = "hls"
		}

		prefix := "iptv_ch_"
		kind := "live"
		if isVOD {
			prefix = "iptv_vod_"
			kind = "vod"
		}
		id := prefix + strings.TrimPrefix(e.ID, "ch_")
		if seen[id] {
			continue
		}
		seen[id] = true

		cat := strings.TrimSpace(e.GroupTitle)
		format := ""
		pop := false
		popScore := 0
		if kind == "live" {
			cat = ClassifyPrivateChannelCategory(e.Name, e.GroupTitle)
			popScore = ScorePrivateChannel(e.Name, cat, "")
			pop = popScore >= 70
		} else {
			format = "movie"
			if strings.Contains(strings.ToLower(cat+" "+e.Name), "series") {
				format = "series"
			}
		}
		item := PrivateIPTVItemDTO{
			ID:              id,
			Name:            strings.TrimSpace(e.Name),
			GroupTitle:      cat,
			LogoURL:         strings.TrimSpace(e.LogoURL),
			Backdrop:        strings.TrimSpace(e.LogoURL),
			StreamURL:       streamURL,
			SourceType:      sourceType,
			Kind:            kind,
			Format:          format,
			Provider:        "m3u",
			Popular:         pop,
			PopularityScore: popScore,
		}
		if isVOD {
			vod = append(vod, item)
		} else {
			live = append(live, item)
		}
	}
	return live, vod
}

func signUserIPTVProxyURL(secret, upstreamURL string) string {
	signedSports := sportsengine.SignSportsProxyURL(secret, upstreamURL, "")
	if !strings.HasPrefix(signedSports, "/api/v1/sports/proxy?") {
		return upstreamURL
	}
	return "/api/v1/user/iptv/stream?" + strings.TrimPrefix(signedSports, "/api/v1/sports/proxy?")
}

func rewriteUserIPTVHLSPlaylist(playlistText, basePlaylistURL, secret string) string {
	baseParsed, err := url.Parse(strings.TrimSpace(basePlaylistURL))
	resolveRef := func(ref string) string {
		trimmed := strings.TrimSpace(ref)
		if trimmed == "" {
			return trimmed
		}
		if strings.HasPrefix(trimmed, "/api/v1/user/iptv/stream?") {
			return trimmed
		}
		if err != nil {
			return signUserIPTVProxyURL(secret, trimmed)
		}
		refParsed, rErr := url.Parse(trimmed)
		if rErr != nil {
			return signUserIPTVProxyURL(secret, trimmed)
		}
		abs := baseParsed.ResolveReference(refParsed).String()
		return signUserIPTVProxyURL(secret, abs)
	}

	lines := strings.Split(playlistText, "\n")
	out := make([]string, 0, len(lines))
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			out = append(out, line)
			continue
		}
		if strings.HasPrefix(trimmed, "#") {
			if idx := strings.Index(trimmed, `URI="`); idx >= 0 {
				start := idx + 5
				if endRel := strings.Index(trimmed[start:], `"`); endRel > 0 {
					origURI := trimmed[start : start+endRel]
					proxied := resolveRef(origURI)
					line = trimmed[:start] + proxied + trimmed[start+endRel:]
				}
			}
			out = append(out, line)
			continue
		}
		out = append(out, resolveRef(trimmed))
	}
	return strings.Join(out, "\n")
}

func fetchAndParsePrivateIPTVURL(ctx context.Context, targetURL string) ([]iptv.ChannelEntry, error) {
	if !IsSafePublicIPTVURL(targetURL) {
		return nil, fmt.Errorf("invalid or private IPTV URL")
	}
	reqCtx, cancel := context.WithTimeout(ctx, 18*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, strings.TrimSpace(targetURL), nil)
	if err != nil {
		return nil, err
	}
	if strings.Contains(strings.ToLower(targetURL), "viu.") {
		req.Header.Set("User-Agent", viuUserAgent)
	} else {
		req.Header.Set("User-Agent", "VLC/3.0.18 LibVLC/3.0.18")
	}
	resp, err := userIPTVClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("upstream playlist returned HTTP %d", resp.StatusCode)
	}
	entries, err := iptv.ParseM3U(io.LimitReader(resp.Body, 24*1024*1024))
	if err != nil {
		return nil, err
	}
	if len(entries) == 0 {
		return nil, fmt.Errorf("playlist contains no valid channels or VOD entries")
	}
	return entries, nil
}

func (s *Server) loadLinkedViuAccountsMap(ctx context.Context, normViuUsers []string, currentUserID string) map[string][]LinkedViuAccountDTO {
	out := make(map[string][]LinkedViuAccountDTO)
	if s.Pool == nil || len(normViuUsers) == 0 {
		return out
	}
	uniqueUsers := make([]string, 0, len(normViuUsers))
	seenNorm := make(map[string]bool, len(normViuUsers))
	for _, u := range normViuUsers {
		nu := NormalizeViuUsername(u)
		if nu == "" || seenNorm[nu] {
			continue
		}
		seenNorm[nu] = true
		uniqueUsers = append(uniqueUsers, nu)
	}
	if len(uniqueUsers) == 0 {
		return out
	}
	rows, err := s.Pool.Query(ctx, `
		SELECT DISTINCT ON (LOWER(BTRIM(s.xtream_username)), u.id)
			LOWER(BTRIM(s.xtream_username)) AS norm_viu_user,
			u.id::text,
			u.email,
			COALESCE(u.username, ''),
			COALESCE(u.display_name, '')
		FROM user_iptv_sources s
		JOIN users u ON u.id = s.user_id
		WHERE s.source_kind = 'viu'
		  AND s.is_active = TRUE
		  AND LOWER(BTRIM(s.xtream_username)) = ANY($1::text[])
		ORDER BY LOWER(BTRIM(s.xtream_username)), u.id, s.created_at ASC
	`, uniqueUsers)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var normViuUser, uid, email, uname, dname string
		if rows.Scan(&normViuUser, &uid, &email, &uname, &dname) == nil {
			out[normViuUser] = append(out[normViuUser], LinkedViuAccountDTO{
				UserID:      uid,
				Email:       strings.TrimSpace(email),
				Username:    strings.TrimSpace(uname),
				DisplayName: strings.TrimSpace(dname),
				IsCurrent:   uid == currentUserID,
			})
		}
	}
	for k, list := range out {
		SortLinkedViuAccounts(list)
		out[k] = list
	}
	return out
}

func (s *Server) HandleListUserIPTVSources(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}
	healthByID := make(map[string]UserIPTVSourceHealthDTO)
	if s.Cache != nil {
		if raw, hit := s.Cache.Get(r.Context(), "user:iptv:health:v1:"+claims.UserID); hit && raw != "" {
			var list []UserIPTVSourceHealthDTO
			if json.Unmarshal([]byte(raw), &list) == nil {
				for _, h := range list {
					healthByID[h.ID] = h
				}
			}
		}
	}
	rows, err := s.Pool.Query(r.Context(), `
		SELECT id::text, label, source_kind, m3u_url, xtream_host, xtream_username, is_active, created_at
		FROM user_iptv_sources
		WHERE user_id = $1::uuid
		ORDER BY created_at DESC
	`, claims.UserID)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	defer rows.Close()
	sources := []UserIPTVSourceDTO{}
	var viuNormUsers []string
	for rows.Next() {
		var src UserIPTVSourceDTO
		var created time.Time
		if rows.Scan(&src.ID, &src.Label, &src.SourceKind, &src.M3UURL, &src.XtreamHost, &src.XtreamUsername, &src.IsActive, &created) == nil {
			if src.SourceKind == "viu" {
				src.M3UURL = ""
				if nu := NormalizeViuUsername(src.XtreamUsername); nu != "" {
					viuNormUsers = append(viuNormUsers, nu)
				}
			}
			if h, ok := healthByID[src.ID]; ok {
				src.Status = h.Status
				src.StatusMessage = h.Message
			}
			src.CreatedAt = created.UTC().Format(time.RFC3339)
			sources = append(sources, src)
		}
	}
	linkedMap := s.loadLinkedViuAccountsMap(r.Context(), viuNormUsers, claims.UserID)
	for i := range sources {
		if sources[i].SourceKind == "viu" {
			if linked := linkedMap[NormalizeViuUsername(sources[i].XtreamUsername)]; len(linked) > 0 {
				sources[i].LinkedAccounts = linked
				sources[i].LinkedAccountsCount = len(linked)
			}
		}
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "sources": sources})
}

func (s *Server) HandleAddUserIPTVSource(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}
	var body struct {
		Label          string `json:"label"`
		SourceKind     string `json:"sourceKind"`
		M3UURL         string `json:"m3uUrl"`
		XtreamHost     string `json:"xtreamHost"`
		XtreamUsername string `json:"xtreamUsername"`
		XtreamPassword string `json:"xtreamPassword"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_json"})
		return
	}
	kind := strings.ToLower(strings.TrimSpace(body.SourceKind))
	if kind != "xtream" && kind != "viu" {
		kind = "m3u"
	}

	m3uURL := strings.TrimSpace(body.M3UURL)
	xHost := strings.TrimSpace(body.XtreamHost)
	xUser := strings.TrimSpace(body.XtreamUsername)
	xPass := strings.TrimSpace(body.XtreamPassword)

	// Upgrade pasted get.php M3U URLs (such as SkyCast URLs) to Xtream mode automatically.
	if kind == "m3u" {
		if parsedHost, parsedUser, parsedPass, ok := ParseXtreamCredentialsFromM3UURL(m3uURL); ok {
			kind = "xtream"
			xHost = parsedHost
			xUser = parsedUser
			xPass = parsedPass
		}
	}

	var live, vod []PrivateIPTVItemDTO
	var sharedFound, passwordChanged bool
	switch kind {
	case "viu":
		if xUser == "" || xPass == "" {
			auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "missing_viu_credentials"})
			return
		}
		normUser := NormalizeViuUsername(xUser)
		_, sharedPass, sharedToken, found, _ := s.getSharedViuAccount(r.Context(), normUser)
		sharedFound = found
		token := ""
		if found && sharedPass == xPass && strings.TrimSpace(sharedToken) != "" {
			token = strings.TrimSpace(sharedToken)
			vLive, vVod, cErr := FetchViuCatalog(r.Context(), token)
			if cErr != nil {
				freshToken, aErr := s.refreshSharedViuToken(r.Context(), xUser, token, xPass)
				if aErr != nil {
					auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": aErr.Error()})
					return
				}
				token = freshToken
				vLive, vVod, cErr = FetchViuCatalog(r.Context(), token)
				if cErr != nil {
					auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": cErr.Error()})
					return
				}
			}
			live, vod = vLive, vVod
		} else {
			freshToken, vErr := AuthenticateViu(r.Context(), xUser, xPass)
			if vErr != nil {
				auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": vErr.Error()})
				return
			}
			vLive, vVod, cErr := FetchViuCatalog(r.Context(), freshToken)
			if cErr != nil {
				auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": cErr.Error()})
				return
			}
			token = freshToken
			passwordChanged = true
			live, vod = vLive, vVod
		}
		xHost = viuAPIBase
		m3uURL = token
	case "xtream":
		xHost = normalizeXtreamBaseHost(xHost)
		if !IsSafePublicIPTVURL(xHost) || xUser == "" || xPass == "" {
			auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_xtream_host_or_credentials"})
			return
		}
		if err := ValidateXtreamAccount(r.Context(), xHost, xUser, xPass); err == nil {
			xLive, xVod, xErr := FetchXtreamJSONCatalog(r.Context(), xHost, xUser, xPass)
			if xErr != nil {
				auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": xErr.Error()})
				return
			}
			live, vod = xLive, xVod
		} else {
			playlistURL := BuildXtreamM3UURL(xHost, xUser, xPass)
			entries, mErr := fetchAndParsePrivateIPTVURL(r.Context(), playlistURL)
			if mErr != nil {
				auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
				return
			}
			live, vod = ClassifyPrivateIPTVEntries(entries)
		}
	default:
		if !IsSafePublicIPTVURL(m3uURL) {
			auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_iptv_url_or_credentials"})
			return
		}
		entries, err := fetchAndParsePrivateIPTVURL(r.Context(), m3uURL)
		if err != nil {
			auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		live, vod = ClassifyPrivateIPTVEntries(entries)
	}

	label := strings.TrimSpace(body.Label)
	if label == "" {
		switch kind {
		case "viu":
			label = "My Viu Account"
		case "xtream":
			label = "Xtream IPTV"
		default:
			label = "My IPTV Playlist"
		}
	}

	var src UserIPTVSourceDTO
	var created time.Time
	var err error
	if kind == "viu" {
		var existingID string
		findErr := s.Pool.QueryRow(r.Context(), `
			SELECT id::text
			FROM user_iptv_sources
			WHERE user_id = $1::uuid
			  AND source_kind = 'viu'
			  AND LOWER(BTRIM(xtream_username)) = $2
			ORDER BY created_at DESC
			LIMIT 1
		`, claims.UserID, NormalizeViuUsername(xUser)).Scan(&existingID)
		if findErr == nil && existingID != "" {
			err = s.Pool.QueryRow(r.Context(), `
				UPDATE user_iptv_sources
				SET label = $2, m3u_url = $3, xtream_host = $4, xtream_username = $5, xtream_password = $6, is_active = TRUE, updated_at = NOW()
				WHERE id = $1::uuid
				RETURNING id::text, label, source_kind, m3u_url, xtream_host, xtream_username, is_active, created_at
			`, existingID, label, m3uURL, xHost, xUser, xPass).Scan(
				&src.ID, &src.Label, &src.SourceKind, &src.M3UURL, &src.XtreamHost, &src.XtreamUsername, &src.IsActive, &created,
			)
		} else {
			err = s.Pool.QueryRow(r.Context(), `
				INSERT INTO user_iptv_sources (
					user_id, label, source_kind, m3u_url, xtream_host, xtream_username, xtream_password, is_active, updated_at
				) VALUES (
					$1::uuid, $2, $3, $4, $5, $6, $7, TRUE, NOW()
				)
				RETURNING id::text, label, source_kind, m3u_url, xtream_host, xtream_username, is_active, created_at
			`, claims.UserID, label, kind, m3uURL, xHost, xUser, xPass).Scan(
				&src.ID, &src.Label, &src.SourceKind, &src.M3UURL, &src.XtreamHost, &src.XtreamUsername, &src.IsActive, &created,
			)
		}
	} else {
		err = s.Pool.QueryRow(r.Context(), `
			INSERT INTO user_iptv_sources (
				user_id, label, source_kind, m3u_url, xtream_host, xtream_username, xtream_password, is_active, updated_at
			) VALUES (
				$1::uuid, $2, $3, $4, $5, $6, $7, TRUE, NOW()
			)
			RETURNING id::text, label, source_kind, m3u_url, xtream_host, xtream_username, is_active, created_at
		`, claims.UserID, label, kind, m3uURL, xHost, xUser, xPass).Scan(
			&src.ID, &src.Label, &src.SourceKind, &src.M3UURL, &src.XtreamHost, &src.XtreamUsername, &src.IsActive, &created,
		)
	}
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	if kind == "viu" {
		src.M3UURL = "" // Never expose session tokens in source listing DTO
		if passwordChanged || !sharedFound {
			_, _ = s.upsertSharedViuCredentials(r.Context(), xUser, xPass, m3uURL, claims.UserID)
		}
		normUser := NormalizeViuUsername(src.XtreamUsername)
		linkedMap := s.loadLinkedViuAccountsMap(r.Context(), []string{normUser}, claims.UserID)
		if linked := linkedMap[normUser]; len(linked) > 0 {
			src.LinkedAccounts = linked
			src.LinkedAccountsCount = len(linked)
		}
	}
	src.CreatedAt = created.UTC().Format(time.RFC3339)
	s.invalidateUserIPTVCache(r.Context(), claims.UserID)
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":                       true,
		"source":                   src,
		"liveCount":                len(live),
		"vodCount":                 len(vod),
		"sharedPasswordPropagated": passwordChanged && sharedFound,
	})
}

func (s *Server) HandleUpdateUserViuPassword(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "missing_id"})
		return
	}
	var body struct {
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_json"})
		return
	}
	newPass := strings.TrimSpace(body.Password)
	if newPass == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "missing_password"})
		return
	}

	var src UserIPTVSourceDTO
	var created time.Time
	err := s.Pool.QueryRow(r.Context(), `
		SELECT id::text, label, source_kind, xtream_host, xtream_username, is_active, created_at
		FROM user_iptv_sources
		WHERE id = $1::uuid AND user_id = $2::uuid AND source_kind = 'viu' AND is_active = TRUE
	`, id, claims.UserID).Scan(
		&src.ID, &src.Label, &src.SourceKind, &src.XtreamHost, &src.XtreamUsername, &src.IsActive, &created,
	)
	if err != nil {
		auth.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "viu_source_not_found"})
		return
	}

	freshToken, authErr := AuthenticateViu(r.Context(), src.XtreamUsername, newPass)
	if authErr != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": authErr.Error()})
		return
	}

	updatedCount, syncErr := s.upsertSharedViuCredentials(r.Context(), src.XtreamUsername, newPass, freshToken, claims.UserID)
	if syncErr != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": syncErr.Error()})
		return
	}

	normUser := NormalizeViuUsername(src.XtreamUsername)
	linkedMap := s.loadLinkedViuAccountsMap(r.Context(), []string{normUser}, claims.UserID)
	if linked := linkedMap[normUser]; len(linked) > 0 {
		src.LinkedAccounts = linked
		src.LinkedAccountsCount = len(linked)
	}
	src.M3UURL = ""
	src.Status = "online"
	src.StatusMessage = ""
	src.CreatedAt = created.UTC().Format(time.RFC3339)

	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":                   true,
		"updatedAccountsCount": updatedCount,
		"source":               src,
	})
}

func (s *Server) HandleDeleteUserIPTVSource(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "missing_id"})
		return
	}
	var deletedKind, deletedUser string
	err := s.Pool.QueryRow(r.Context(), `
		DELETE FROM user_iptv_sources
		WHERE id = $1::uuid AND user_id = $2::uuid
		RETURNING source_kind, xtream_username
	`, id, claims.UserID).Scan(&deletedKind, &deletedUser)
	if err != nil && !strings.Contains(strings.ToLower(err.Error()), "no rows") {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	if err == nil && strings.EqualFold(deletedKind, "viu") {
		if normUser := NormalizeViuUsername(deletedUser); normUser != "" {
			var remaining int
			if cErr := s.Pool.QueryRow(r.Context(), `
				SELECT COUNT(*)
				FROM user_iptv_sources
				WHERE source_kind = 'viu' AND is_active = TRUE AND LOWER(BTRIM(xtream_username)) = $1
			`, normUser).Scan(&remaining); cErr == nil && remaining == 0 {
				_, _ = s.Pool.Exec(r.Context(), `DELETE FROM shared_viu_accounts WHERE normalized_username = $1`, normUser)
				s.viuRefreshMu.Lock()
				delete(s.viuMemCache, normUser)
				s.viuRefreshMu.Unlock()
			}
		}
	}
	s.invalidateUserIPTVCache(r.Context(), claims.UserID)
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) invalidateUserIPTVCache(ctx context.Context, userID string) {
	if s.Cache == nil || strings.TrimSpace(userID) == "" {
		return
	}
	s.Cache.Delete(ctx, "user:iptv:playlist:"+userID)
	s.Cache.Delete(ctx, "user:iptv:playlist:v2:"+userID+":proxy")
	s.Cache.Delete(ctx, "user:iptv:playlist:v2:"+userID+":direct")
	s.Cache.Delete(ctx, "user:iptv:playlist:v3:"+userID+":proxy")
	s.Cache.Delete(ctx, "user:iptv:playlist:v3:"+userID+":direct")
	s.Cache.Delete(ctx, "user:iptv:playlist:v4:"+userID+":proxy")
	s.Cache.Delete(ctx, "user:iptv:playlist:v4:"+userID+":direct")
	s.Cache.Delete(ctx, "user:iptv:playlist:v5:"+userID+":proxy")
	s.Cache.Delete(ctx, "user:iptv:playlist:v5:"+userID+":direct")
	s.Cache.Delete(ctx, "user:iptv:playlist:v6:"+userID+":proxy")
	s.Cache.Delete(ctx, "user:iptv:playlist:v6:"+userID+":direct")
	s.Cache.Delete(ctx, "user:iptv:playlist:v7:"+userID+":proxy")
	s.Cache.Delete(ctx, "user:iptv:playlist:v7:"+userID+":direct")
	s.Cache.Delete(ctx, "user:iptv:health:v1:"+userID)
	s.Cache.Delete(ctx, "user:iptv:full:v1:"+userID+":proxy")
	s.Cache.Delete(ctx, "user:iptv:full:v1:"+userID+":direct")
	s.Cache.Delete(ctx, "user:iptv:full:v2:"+userID+":proxy")
	s.Cache.Delete(ctx, "user:iptv:full:v2:"+userID+":direct")
	s.Cache.Delete(ctx, "user:iptv:full:v5:"+userID+":proxy")
	s.Cache.Delete(ctx, "user:iptv:full:v5:"+userID+":direct")
	s.Cache.Delete(ctx, "user:iptv:full:v6:"+userID+":proxy")
	s.Cache.Delete(ctx, "user:iptv:full:v6:"+userID+":direct")
	s.Cache.DeletePrefix(ctx, "user:iptv:resolve:v1:"+userID+":")
	s.Cache.DeletePrefix(ctx, "user:iptv:item:v1:"+userID+":")
}

type savedIPTVRow struct {
	id, label, kind, m3uURL, xHost, xUser, xPass string
}

func (s *Server) loadUserSavedIPTVRows(ctx context.Context, userID string) ([]savedIPTVRow, error) {
	rows, err := s.Pool.Query(ctx, `
		SELECT
			s.id::text,
			COALESCE(s.label, ''),
			s.source_kind,
			CASE WHEN s.source_kind = 'viu' THEN COALESCE(NULLIF(sv.session_token, ''), s.m3u_url) ELSE s.m3u_url END,
			s.xtream_host,
			s.xtream_username,
			CASE WHEN s.source_kind = 'viu' THEN COALESCE(NULLIF(sv.viu_password, ''), s.xtream_password) ELSE s.xtream_password END
		FROM user_iptv_sources s
		LEFT JOIN shared_viu_accounts sv
			ON s.source_kind = 'viu'
			AND sv.normalized_username = LOWER(BTRIM(s.xtream_username))
		WHERE s.user_id = $1::uuid AND s.is_active = TRUE
		ORDER BY CASE WHEN s.source_kind = 'viu' THEN 0 WHEN s.source_kind = 'xtream' THEN 1 ELSE 2 END, s.created_at DESC
		LIMIT 5
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var savedRows []savedIPTVRow
	for rows.Next() {
		var row savedIPTVRow
		if rows.Scan(&row.id, &row.label, &row.kind, &row.m3uURL, &row.xHost, &row.xUser, &row.xPass) == nil {
			savedRows = append(savedRows, row)
		}
	}
	return savedRows, nil
}

func privateMirrorLabel(item PrivateIPTVItemDTO) string {
	base := "IPTV"
	switch strings.ToLower(strings.TrimSpace(item.Provider)) {
	case "viu":
		base = "Viu"
	case "xtream":
		base = "SkyCast"
	case "m3u":
		base = "M3U"
	}
	if Is4KTitleVariant(item.Name) {
		return base + " 4K"
	}
	return base
}

func formatPrivateStreamURL(item PrivateIPTVItemDTO, secret string, allowNativeDirect bool) string {
	if item.SourceType == "iframe" ||
		strings.HasPrefix(item.StreamURL, "/api/v1/user/viu/play") ||
		strings.HasPrefix(item.StreamURL, "/api/v1/user/xtream/series/play") ||
		strings.HasPrefix(item.StreamURL, "/api/v1/user/iptv/stream?") {
		return item.StreamURL
	}
	isDirectHTTPSVod := item.Kind == "vod" && item.SourceType == "direct_url" && strings.HasPrefix(strings.ToLower(item.StreamURL), "https://")
	if allowNativeDirect || isDirectHTTPSVod {
		return item.StreamURL
	}
	return signUserIPTVProxyURL(secret, item.StreamURL)
}

// ConsolidateAndPrioritizePrivateItems merges duplicate VOD titles (including 4K vs HD) and duplicate Live channels, prioritizing Viu > SkyCast.
func ConsolidateAndPrioritizePrivateItems(rawLive, rawVod []PrivateIPTVItemDTO, secret string, allowNativeDirect bool) ([]PrivateIPTVItemDTO, []PrivateIPTVItemDTO) {
	return ConsolidatePrivateItemsWithLimit(rawLive, rawVod, secret, allowNativeDirect, 0, 500)
}

// ConsolidatePrivateItemsWithLimit merges duplicate VOD titles and Live channels with configurable output caps (<= 0 means unlimited).
func mirrorQualityOrderRank(height int) int {
	switch height {
	case 1080:
		return 0
	case 720:
		return 1
	case 2160:
		return 2
	case 480:
		return 3
	case 360:
		return 4
	default:
		return 5
	}
}

func makePrivateChannelMirror(ch PrivateIPTVItemDTO, secret string, allowNativeDirect bool) (PrivateIPTVMirrorDTO, string) {
	resolvedURL := formatPrivateStreamURL(ch, secret, allowNativeDirect)
	qLabel, qHeight := iptv.ExtractChannelStreamVariantLabel(ch.Name, resolvedURL)
	baseLabel := privateMirrorLabel(ch)
	if qLabel != "" && qLabel != "Auto" && !strings.Contains(strings.ToLower(baseLabel), strings.ToLower(qLabel)) {
		baseLabel = baseLabel + " " + qLabel
	}
	return PrivateIPTVMirrorDTO{
		Label:      baseLabel,
		StreamURL:  resolvedURL,
		SourceType: ch.SourceType,
		Quality:    qLabel,
		Height:     qHeight,
		Provider:   ch.Provider,
	}, resolvedURL
}

func disambiguatePrivateMirrorLabels(mirrors []PrivateIPTVMirrorDTO) []PrivateIPTVMirrorDTO {
	if len(mirrors) <= 1 {
		return mirrors
	}
	counts := make(map[string]int, len(mirrors))
	for _, m := range mirrors {
		counts[m.Label]++
	}
	seenIdx := make(map[string]int, len(mirrors))
	out := make([]PrivateIPTVMirrorDTO, len(mirrors))
	copy(out, mirrors)
	for i := range out {
		lbl := out[i].Label
		if counts[lbl] > 1 {
			seenIdx[lbl]++
			out[i].Label = fmt.Sprintf("%s S%d", lbl, seenIdx[lbl])
		}
	}
	return out
}

func collapseEditionlessPrivateChannels(list []PrivateIPTVItemDTO) []PrivateIPTVItemDTO {
	if len(list) == 0 {
		return list
	}
	baseEditions := make(map[string]map[string]bool, len(list))
	if len(list) > 1 {
		for _, ch := range list {
			gk, _ := iptv.CanonicalChannelGroupingKey(ch.Name)
			if idx := strings.LastIndex(gk, ":"); idx > 0 {
				base, ed := gk[:idx], gk[idx+1:]
				if baseEditions[base] == nil {
					baseEditions[base] = make(map[string]bool)
				}
				baseEditions[base][ed] = true
			}
		}
	}
	idxByResolvedKey := make(map[string]int, len(list))
	out := make([]PrivateIPTVItemDTO, 0, len(list))
	for _, ch := range list {
		gk, cleanDisplay := iptv.CanonicalChannelGroupingKey(ch.Name)
		resolved := gk
		if len(list) > 1 && !strings.Contains(gk, ":") && len(baseEditions[gk]) == 1 {
			for ed := range baseEditions[gk] {
				resolved = gk + ":" + ed
			}
		}
		if cleanDisplay != "" {
			ch.Name = cleanDisplay
		}
		if idx, exists := idxByResolvedKey[resolved]; exists {
			mergeChannelMirrors(&out[idx], ch)
			out[idx].Mirrors = disambiguatePrivateMirrorLabels(out[idx].Mirrors)
			if len(out[idx].Mirrors) > 0 {
				out[idx].StreamURL = out[idx].Mirrors[0].StreamURL
			}
			continue
		}
		ch.Mirrors = disambiguatePrivateMirrorLabels(ch.Mirrors)
		idxByResolvedKey[resolved] = len(out)
		out = append(out, ch)
	}
	return out
}

func ConsolidatePrivateItemsWithLimit(rawLive, rawVod []PrivateIPTVItemDTO, secret string, allowNativeDirect bool, maxLive, maxVod int) ([]PrivateIPTVItemDTO, []PrivateIPTVItemDTO) {
	providerRank := func(p string) int {
		switch strings.ToLower(strings.TrimSpace(p)) {
		case "viu":
			return 0
		case "xtream":
			return 1
		default:
			return 2
		}
	}
	sortedVod := append([]PrivateIPTVItemDTO(nil), rawVod...)
	sort.SliceStable(sortedVod, func(i, j int) bool {
		ri, rj := providerRank(sortedVod[i].Provider), providerRank(sortedVod[j].Provider)
		if ri != rj {
			return ri < rj
		}
		if Is4KTitleVariant(sortedVod[i].Name) != Is4KTitleVariant(sortedVod[j].Name) {
			return !Is4KTitleVariant(sortedVod[i].Name)
		}
		return false
	})

	vodMap := make(map[string]int)
	allVod := make([]PrivateIPTVItemDTO, 0, len(sortedVod))
	for _, it := range sortedVod {
		fmtKey := strings.ToLower(strings.TrimSpace(it.Format))
		if fmtKey == "" {
			if strings.Contains(strings.ToLower(it.GroupTitle), "series") {
				fmtKey = "series"
			} else {
				fmtKey = "movie"
			}
			it.Format = fmtKey
		}
		canonicalKey := CanonicalIPTVTitleKey(it.Name)
		dedupKey := fmtKey + ":" + canonicalKey
		if canonicalKey == "" {
			dedupKey = it.ID
		}
		resolvedURL := formatPrivateStreamURL(it, secret, allowNativeDirect)
		mirror := PrivateIPTVMirrorDTO{
			Label:      privateMirrorLabel(it),
			StreamURL:  resolvedURL,
			SourceType: it.SourceType,
		}
		if idx, exists := vodMap[dedupKey]; exists {
			existing := &allVod[idx]
			if existing.LogoURL == "" && it.LogoURL != "" {
				existing.LogoURL = it.LogoURL
			}
			if existing.Backdrop == "" && it.Backdrop != "" {
				existing.Backdrop = it.Backdrop
			}
			dupMirror := false
			for _, m := range existing.Mirrors {
				if m.StreamURL == mirror.StreamURL {
					dupMirror = true
					break
				}
			}
			if !dupMirror {
				existing.Mirrors = append(existing.Mirrors, mirror)
			}
			continue
		}
		if maxVod > 0 && len(allVod) >= maxVod {
			continue
		}
		it.StreamURL = resolvedURL
		if cleaned := CleanPrivateDisplayTitle(it.Name); cleaned != "" && Is4KTitleVariant(it.Name) {
			it.Name = cleaned
		}
		it.Mirrors = []PrivateIPTVMirrorDTO{mirror}
		vodMap[dedupKey] = len(allVod)
		allVod = append(allVod, it)
	}

	sortedLive := append([]PrivateIPTVItemDTO(nil), rawLive...)
	for i := range sortedLive {
		enrichItemWithTrackedSpec(&sortedLive[i])
		sortedLive[i].PopularityScore += iptv.ChannelEnglishPriorityScore(sortedLive[i].Name, sortedLive[i].GroupTitle, sortedLive[i].Region)
		if _, _, isRegAff := iptv.DetectUSNetworkAffiliate(sortedLive[i].Name); isRegAff {
			sortedLive[i].PopularityScore -= 60
		}
	}
	sort.SliceStable(sortedLive, func(i, j int) bool {
		if sortedLive[i].Tracked != sortedLive[j].Tracked {
			return sortedLive[i].Tracked
		}
		ri, rj := providerRank(sortedLive[i].Provider), providerRank(sortedLive[j].Provider)
		if ri != rj {
			return ri < rj
		}
		return sortedLive[i].PopularityScore > sortedLive[j].PopularityScore
	})

	liveMap := make(map[string]int)
	allLive := make([]PrivateIPTVItemDTO, 0, len(sortedLive))
	for _, ch := range sortedLive {
		ckey, _ := iptv.CanonicalChannelGroupingKey(ch.Name)
		if ckey == "" {
			ckey = CanonicalChannelKey(ch.Name)
		}
		if ckey == "" {
			ckey = ch.ID
		}
		mirror, resolvedURL := makePrivateChannelMirror(ch, secret, allowNativeDirect)
		if idx, exists := liveMap[ckey]; exists {
			existing := &allLive[idx]
			if existing.LogoURL == "" && ch.LogoURL != "" {
				existing.LogoURL = ch.LogoURL
			}
			if (existing.NowPlaying == "" || strings.EqualFold(ch.Provider, "viu")) && ch.NowPlaying != "" {
				existing.NowPlaying = ch.NowPlaying
			}
			if (existing.NowDescription == "" || strings.EqualFold(ch.Provider, "viu")) && ch.NowDescription != "" {
				existing.NowDescription = ch.NowDescription
			}
			if existing.NextUp == "" && ch.NextUp != "" {
				existing.NextUp = ch.NextUp
			}
			if existing.EPGChannelID == "" && ch.EPGChannelID != "" {
				existing.EPGChannelID = ch.EPGChannelID
			}
			if existing.Tags == "" && ch.Tags != "" {
				existing.Tags = ch.Tags
			}
			if existing.SportCategory == "" && ch.SportCategory != "" {
				existing.SportCategory = ch.SportCategory
			}
			if (len(existing.EPGSlots) == 0 || (strings.EqualFold(ch.Provider, "viu") && !strings.EqualFold(existing.Provider, "viu"))) && len(ch.EPGSlots) > 0 {
				existing.EPGSlots = ch.EPGSlots
			}
			if ch.PopularityScore > existing.PopularityScore {
				existing.PopularityScore = ch.PopularityScore
				existing.Popular = existing.PopularityScore >= 70
			}
			dupMirror := false
			for _, m := range existing.Mirrors {
				if m.StreamURL == mirror.StreamURL {
					dupMirror = true
					break
				}
			}
			if !dupMirror {
				existing.Mirrors = append(existing.Mirrors, mirror)
				sort.SliceStable(existing.Mirrors, func(i, j int) bool {
					return mirrorQualityOrderRank(existing.Mirrors[i].Height) < mirrorQualityOrderRank(existing.Mirrors[j].Height)
				})
				existing.Mirrors = disambiguatePrivateMirrorLabels(existing.Mirrors)
				existing.StreamURL = existing.Mirrors[0].StreamURL
			}
			continue
		}
		if maxLive > 0 && len(allLive) >= maxLive {
			continue
		}
		ch.StreamURL = resolvedURL
		ch.Mirrors = []PrivateIPTVMirrorDTO{mirror}
		liveMap[ckey] = len(allLive)
		allLive = append(allLive, ch)
	}

	allLive = collapseEditionlessPrivateChannels(allLive)
	sort.SliceStable(allLive, func(i, j int) bool {
		if allLive[i].Tracked != allLive[j].Tracked {
			return allLive[i].Tracked
		}
		if allLive[i].PopularityScore != allLive[j].PopularityScore {
			return allLive[i].PopularityScore > allLive[j].PopularityScore
		}
		return providerRank(allLive[i].Provider) < providerRank(allLive[j].Provider)
	})

	return allLive, allVod
}

// prepareSearchLiveChannels formats and ranks private live channels for search, grouping exact same-channel
// quality variants (360p/720p/1080p/4K) and US state affiliates while keeping US vs UK editions separate.
func prepareSearchLiveChannels(rawLive []PrivateIPTVItemDTO, secret string, allowNativeDirect bool) []PrivateIPTVItemDTO {
	providerRank := func(p string) int {
		switch strings.ToLower(strings.TrimSpace(p)) {
		case "viu":
			return 0
		case "xtream":
			return 1
		default:
			return 2
		}
	}
	sortedLive := append([]PrivateIPTVItemDTO(nil), rawLive...)
	for i := range sortedLive {
		enrichItemWithTrackedSpec(&sortedLive[i])
		sortedLive[i].PopularityScore += iptv.ChannelEnglishPriorityScore(sortedLive[i].Name, sortedLive[i].GroupTitle, sortedLive[i].Region)
	}
	sort.SliceStable(sortedLive, func(i, j int) bool {
		if sortedLive[i].Tracked != sortedLive[j].Tracked {
			return sortedLive[i].Tracked
		}
		ri, rj := providerRank(sortedLive[i].Provider), providerRank(sortedLive[j].Provider)
		if ri != rj {
			return ri < rj
		}
		return sortedLive[i].PopularityScore > sortedLive[j].PopularityScore
	})

	seenKey := make(map[string]int, len(sortedLive))
	out := make([]PrivateIPTVItemDTO, 0, len(sortedLive))
	for _, ch := range sortedLive {
		dedupKey, _ := iptv.CanonicalChannelGroupingKey(ch.Name)
		if dedupKey == "" {
			dedupKey = strings.ToLower(strings.Join(strings.Fields(ch.Name), " "))
		}
		if dedupKey == "" {
			dedupKey = ch.ID
		}
		mirror, resolvedURL := makePrivateChannelMirror(ch, secret, allowNativeDirect)
		if idx, exists := seenKey[dedupKey]; exists {
			dupMirror := false
			for _, m := range out[idx].Mirrors {
				if m.StreamURL == mirror.StreamURL {
					dupMirror = true
					break
				}
			}
			if !dupMirror {
				out[idx].Mirrors = append(out[idx].Mirrors, mirror)
				sort.SliceStable(out[idx].Mirrors, func(i, j int) bool {
					return mirrorQualityOrderRank(out[idx].Mirrors[i].Height) < mirrorQualityOrderRank(out[idx].Mirrors[j].Height)
				})
				out[idx].Mirrors = disambiguatePrivateMirrorLabels(out[idx].Mirrors)
				out[idx].StreamURL = out[idx].Mirrors[0].StreamURL
			}
			continue
		}
		ch.StreamURL = resolvedURL
		ch.Mirrors = []PrivateIPTVMirrorDTO{mirror}
		seenKey[dedupKey] = len(out)
		out = append(out, ch)
	}
	return collapseEditionlessPrivateChannels(out)
}

func enrichItemWithTrackedSpec(ch *PrivateIPTVItemDTO) (iptv.TrackedChannelSpec, bool) {
	if ch == nil {
		return iptv.TrackedChannelSpec{}, false
	}
	sp, ok := iptv.MatchTrackedChannel(ch.Name, ch.ID)
	if !ok {
		return sp, false
	}
	ch.Tracked = true
	ch.TrackGroup = sp.PartGroup
	ch.SportCategory = sp.SportCategory
	ch.Region = sp.Region
	if sp.UICategory != "" {
		ch.GroupTitle = sp.UICategory
	}
	if strings.TrimSpace(ch.Description) == "" && sp.Description != "" {
		ch.Description = sp.Description
	}
	if strings.TrimSpace(ch.NowDescription) == "" && ch.Description != "" {
		ch.NowDescription = ch.Description
	}
	ch.LogoURL = iptv.PreferTransparentChannelLogo(ch.LogoURL, sp.LogoURL, sp.CanonicalKey, sp.HintBase, sp.EPGIDHint, ch.Name)
	// Prioritize tracked channels above random channels, keeping explicit category ordering
	score := 260 - sp.PriorityRank
	if score < 110 {
		score = 110
	}
	if ch.PopularityScore < score {
		ch.PopularityScore = score
	}
	ch.Popular = true
	return sp, true
}

func mergeChannelMirrors(dst *PrivateIPTVItemDTO, src PrivateIPTVItemDTO) {
	if len(dst.Mirrors) == 0 && dst.StreamURL != "" {
		dst.Mirrors = []PrivateIPTVMirrorDTO{{
			Label:      privateMirrorLabel(*dst),
			StreamURL:  dst.StreamURL,
			SourceType: dst.SourceType,
		}}
	}
	if dst.LogoURL == "" && src.LogoURL != "" {
		dst.LogoURL = src.LogoURL
	}
	if dst.NowPlaying == "" && src.NowPlaying != "" {
		dst.NowPlaying = src.NowPlaying
	}
	if len(dst.EPGSlots) == 0 && len(src.EPGSlots) > 0 {
		dst.EPGSlots = src.EPGSlots
	}
	if dst.NextUp == "" && src.NextUp != "" {
		dst.NextUp = src.NextUp
	}
	if dst.SportCategory == "" && src.SportCategory != "" {
		dst.SportCategory = src.SportCategory
	}
	if src.PopularityScore > dst.PopularityScore {
		dst.PopularityScore = src.PopularityScore
		dst.Popular = dst.PopularityScore >= 70
	}
	srcMirrors := src.Mirrors
	if len(srcMirrors) == 0 && src.StreamURL != "" {
		srcMirrors = []PrivateIPTVMirrorDTO{{
			Label:      privateMirrorLabel(src),
			StreamURL:  src.StreamURL,
			SourceType: src.SourceType,
		}}
	}
	for _, m := range srcMirrors {
		seen := false
		for _, em := range dst.Mirrors {
			if em.StreamURL == m.StreamURL {
				seen = true
				break
			}
		}
		if !seen {
			dst.Mirrors = append(dst.Mirrors, m)
		}
	}
}

// ClassifyChannelFamily normalizes noisy IPTV/Viu station names into a flagship family key so
// regional/numbered variants collapse into popular flagships.
func ClassifyChannelFamily(name string) (familyKey string, cleanLabel string, dropOverflow bool) {
	return iptv.ClassifyChannelFamily(CleanPrivateDisplayTitle(name))
}

// FilterPopularChannelVariants collapses redundant affiliate clones into flagship stations (preserving
// failover mirrors), prioritizes channels from the user's tracked_channels database, and removes
// random unmatched Viu/IPTV filler whenever tracked channels are present.
func FilterPopularChannelVariants(channels []PrivateIPTVItemDTO) []PrivateIPTVItemDTO {
	if len(channels) == 0 {
		return channels
	}
	out := make([]PrivateIPTVItemDTO, 0, len(channels))
	byFamily := make(map[string]int)
	hasTracked := false
	for _, ch := range channels {
		enrichItemWithTrackedSpec(&ch)
		if ch.Tracked {
			hasTracked = true
		}
		famKey, cleanLabel, dropOverflow := ClassifyChannelFamily(ch.Name)
		if dropOverflow {
			continue
		}
		if famKey == "" {
			out = append(out, ch)
			continue
		}
		if idx, exists := byFamily[famKey]; exists {
			existing := out[idx]
			curScore := iptv.ScoreChannelVariantPopularity(famKey, existing.Name, existing.PopularityScore, existing.Tracked, existing.NowPlaying != "")
			newScore := iptv.ScoreChannelVariantPopularity(famKey, ch.Name, ch.PopularityScore, ch.Tracked, ch.NowPlaying != "")
			if newScore > curScore {
				winner := ch
				mergeChannelMirrors(&winner, existing)
				if cleanLabel != "" && (strings.HasPrefix(famKey, "net:") || strings.HasPrefix(famKey, "news:")) {
					winner.Name = cleanLabel
				}
				enrichItemWithTrackedSpec(&winner)
				out[idx] = winner
			} else {
				mergeChannelMirrors(&out[idx], ch)
				if cleanLabel != "" && (len(cleanLabel) < len(out[idx].Name) || strings.HasPrefix(famKey, "news:")) {
					out[idx].Name = cleanLabel
				}
				enrichItemWithTrackedSpec(&out[idx])
			}
			continue
		}
		chCopy := ch
		if cleanLabel != "" && (strings.HasPrefix(famKey, "net:") || strings.HasPrefix(famKey, "news:")) {
			chCopy.Name = cleanLabel
		}
		enrichItemWithTrackedSpec(&chCopy)
		byFamily[famKey] = len(out)
		out = append(out, chCopy)
	}
	if hasTracked {
		curated := make([]PrivateIPTVItemDTO, 0, len(out))
		for _, ch := range out {
			if ch.Tracked || ch.SportCategory == "PPV / Live Events" || (strings.EqualFold(ch.Provider, "viu") && len(ch.EPGSlots) > 0) {
				curated = append(curated, ch)
			}
		}
		if len(curated) > 0 {
			return curated
		}
	}
	return out
}

func (s *Server) enrichPrivateChannelsWithEPG(ctx context.Context, channels []PrivateIPTVItemDTO, filterPopularOnly bool) ([]PrivateIPTVItemDTO, []iptv.EPGRowDTO) {
	return s.enrichPrivateChannelsWithEPGAt(ctx, channels, filterPopularOnly, time.Now().UTC())
}

func (s *Server) enrichPrivateChannelsWithEPGAt(ctx context.Context, channels []PrivateIPTVItemDTO, filterPopularOnly bool, now time.Time) ([]PrivateIPTVItemDTO, []iptv.EPGRowDTO) {
	if filterPopularOnly {
		channels = FilterPopularChannelVariants(channels)
	}
	winEnd := now.Add(6 * time.Hour)
	slotsByChannelKey := make(map[string][]iptv.EPGSlotDTO)

	if s.Pool != nil {
		rows, err := s.Pool.Query(ctx, `
			SELECT c.name, p.id, p.title, p.description, p.category, p.icon_url, p.start_time, p.end_time
			FROM epg_programs p
			JOIN live_channels c ON c.id = p.channel_id
			WHERE p.end_time > $1 AND p.start_time < $2
			ORDER BY p.start_time ASC
			LIMIT 25000
		`, now, winEnd)
		if err == nil {
			defer rows.Close()
			for rows.Next() {
				var chName, title, desc, cat, iconURL string
				var progID int64
				var startT, endT time.Time
				if rows.Scan(&chName, &progID, &title, &desc, &cat, &iconURL, &startT, &endT) != nil {
					continue
				}
				ckey := CanonicalChannelKey(chName)
				if ckey == "" {
					continue
				}
				slotsByChannelKey[ckey] = append(slotsByChannelKey[ckey], iptv.BuildEPGSlotFromProgram(
					fmt.Sprintf("%s-%d", ckey, progID),
					title,
					desc,
					cat,
					iconURL,
					"",
					"",
					"rgba(56, 102, 184, 0.28)",
					startT,
					endT,
					now,
				))
			}
			for k, list := range slotsByChannelKey {
				clean := iptv.NormalizeNonOverlappingSlots(list)
				if len(clean) > 48 {
					clean = clean[:48]
				}
				slotsByChannelKey[k] = clean
			}
		}
	}

	epgRows := make([]iptv.EPGRowDTO, 0, 120)
	for i := range channels {
		ch := &channels[i]
		sp, isTracked := enrichItemWithTrackedSpec(ch)
		ckey := CanonicalChannelKey(ch.Name)
		var slots []iptv.EPGSlotDTO
		hasNativeViuEPG := strings.EqualFold(ch.Provider, "viu") && len(ch.EPGSlots) > 0
		if hasNativeViuEPG {
			slots = refreshViuEPGSlotsAt(ch.EPGSlots, now)
		}
		if len(slots) == 0 {
			slots = slotsByChannelKey[ckey]
			if ok, _ := iptv.AssessEPGSlotsAccuracy(ch.Name, ch.GroupTitle, ch.TrackGroup, slots); !ok {
				slots = nil
			}
			if len(slots) == 0 && strings.TrimSpace(ch.EPGChannelID) != "" {
				if epgKey := CanonicalChannelKey(ch.EPGChannelID); epgKey != "" {
					cand := slotsByChannelKey[epgKey]
					if ok, _ := iptv.AssessEPGSlotsAccuracy(ch.Name, ch.GroupTitle, ch.TrackGroup, cand); ok {
						slots = cand
					}
				}
			}
			if len(slots) == 0 && isTracked && sp.HintBase != "" {
				cand := slotsByChannelKey[sp.HintBase]
				if ok, _ := iptv.AssessEPGSlotsAccuracy(ch.Name, ch.GroupTitle, ch.TrackGroup, cand); ok {
					slots = cand
				}
			}
		}
		// Keep Viu's authoritative current_show intact when Viu has no schedule array yet rather than letting stale XMLTV overwrite it.
		preserveViuCurrentShow := strings.EqualFold(ch.Provider, "viu") && strings.TrimSpace(ch.NowPlaying) != "" && len(ch.EPGSlots) == 0
		needsMoreHorizon := !preserveViuCurrentShow && len(slots) == 0
		if !preserveViuCurrentShow && !needsMoreHorizon {
			lastEnd, err := time.Parse(time.RFC3339, slots[len(slots)-1].EndTime)
			if err == nil && lastEnd.Before(winEnd.Add(-30*time.Minute)) {
				needsMoreHorizon = true
			}
		}
		if needsMoreHorizon {
			onlineSlots := iptv.LookupPopularOnlineEPG(ctx, ch.ID, ch.Name, ch.GroupTitle, ch.LogoURL, now)
			if len(onlineSlots) == 0 && strings.TrimSpace(ch.EPGChannelID) != "" {
				cand := iptv.LookupPopularOnlineEPG(ctx, ch.ID, ch.EPGChannelID, ch.GroupTitle, ch.LogoURL, now)
				if ok, _ := iptv.AssessEPGSlotsAccuracy(ch.Name, ch.GroupTitle, ch.TrackGroup, cand); ok {
					onlineSlots = cand
				}
			}
			if len(onlineSlots) == 0 && isTracked && sp.EPGIDHint != "" && !strings.EqualFold(sp.EPGIDHint, "API_Schedule_Only") {
				cand := iptv.LookupPopularOnlineEPG(ctx, ch.ID, sp.EPGIDHint, ch.GroupTitle, ch.LogoURL, now)
				if ok, _ := iptv.AssessEPGSlotsAccuracy(ch.Name, ch.GroupTitle, ch.TrackGroup, cand); ok {
					onlineSlots = cand
				}
			}
			if ok, _ := iptv.AssessEPGSlotsAccuracy(ch.Name, ch.GroupTitle, ch.TrackGroup, onlineSlots); !ok {
				onlineSlots = nil
			}
			if len(onlineSlots) > 0 {
				if len(slots) == 0 {
					slots = onlineSlots
				} else {
					lastEnd, _ := time.Parse(time.RFC3339, slots[len(slots)-1].EndTime)
					for _, os := range onlineSlots {
						oStart, _ := time.Parse(time.RFC3339, os.StartTime)
						if !oStart.Before(lastEnd) {
							slots = append(slots, os)
						}
					}
					slots = iptv.NormalizeNonOverlappingSlots(slots)
				}
			}
		}
		if len(slots) > 0 {
			for sIdx, sl := range slots {
				if sl.IsLiveNow || sIdx == 0 {
					if ch.NowPlaying == "" || sl.IsLiveNow {
						ch.NowPlaying = sl.Title
					}
					if sl.Description != "" || sl.IsLiveNow {
						ch.NowDescription = sl.Description
					}
					if sl.Backdrop != "" && (sl.Backdrop != ch.LogoURL || ch.NowIcon == "") {
						ch.NowIcon = sl.Backdrop
					}
					ch.NowEnd = sl.EndTime
					ch.NowProgressPct = sl.ProgressPct
					if sIdx+1 < len(slots) {
						ch.NextUp = slots[sIdx+1].Title
					} else if sl.IsLiveNow {
						ch.NextUp = ""
					}
					if sl.IsLiveNow {
						break
					}
				}
			}
		}
		if len(slots) == 0 && strings.TrimSpace(ch.NowPlaying) != "" {
			slots = []iptv.EPGSlotDTO{
				iptv.BuildEPGSlotFromProgram(
					ch.ID+"-now",
					ch.NowPlaying,
					ch.NowDescription,
					ch.GroupTitle,
					ch.NowIcon,
					ch.GroupTitle,
					ch.LogoURL,
					"rgba(56, 102, 184, 0.28)",
					now,
					now.Add(1*time.Hour),
					now,
				),
			}
		}
		if ch.PopularityScore < ScorePrivateChannel(ch.Name, ch.GroupTitle, ch.NowPlaying) {
			ch.PopularityScore = ScorePrivateChannel(ch.Name, ch.GroupTitle, ch.NowPlaying)
		}
		if len(slots) > 0 && ch.PopularityScore < 80 {
			ch.PopularityScore += 10
		}
		if strings.TrimSpace(ch.NowDescription) == "" && strings.TrimSpace(ch.Description) != "" {
			ch.NowDescription = ch.Description
		}
		ch.Popular = ch.PopularityScore >= 70
		if strings.EqualFold(ch.Provider, "viu") {
			ch.EPGSlots = slots
		}
		if slots == nil {
			slots = []iptv.EPGSlotDTO{}
		}
		if len(epgRows) < 200 && (strings.EqualFold(ch.Provider, "viu") && len(slots) > 0 || ch.Tracked || len(slots) > 0 || ch.Popular || i < 18) {
			dot := "green"
			if strings.EqualFold(ch.GroupTitle, "News") {
				dot = "red"
			}
			epgRows = append(epgRows, iptv.EPGRowDTO{
				Channel: iptv.LiveChannelDTO{
					ID:              ch.ID,
					Name:            ch.Name,
					LogoText:        strings.ToUpper(ch.Name[:min(3, len(ch.Name))]),
					LogoURL:         ch.LogoURL,
					LogoClass:       "c-blue",
					Dot:             dot,
					Active:          true,
					Category:        ch.GroupTitle,
					Popular:         ch.Popular,
					Tracked:         ch.Tracked,
					TrackGroup:      ch.TrackGroup,
					SportCategory:   ch.SportCategory,
					Region:          ch.Region,
					Description:     ch.Description,
					HasLiveEpg:      ch.NowPlaying != "",
					NowPlaying:      ch.NowPlaying,
					NowEnd:          ch.NowEnd,
					NowProgressPct:  ch.NowProgressPct,
					NowDescription:  ch.NowDescription,
					NowIcon:         ch.NowIcon,
					NextUp:          ch.NextUp,
					Number:          101 + i,
					StreamURL:       ch.StreamURL,
					SourceType:      ch.SourceType,
					PopularityScore: ch.PopularityScore,
				},
				Slots: slots,
			})
		}
	}

	sort.SliceStable(epgRows, func(i, j int) bool {
		viuI, viuJ := strings.HasPrefix(epgRows[i].Channel.ID, "viu_"), strings.HasPrefix(epgRows[j].Channel.ID, "viu_")
		if viuI != viuJ {
			return viuI
		}
		if epgRows[i].Channel.Tracked != epgRows[j].Channel.Tracked {
			return epgRows[i].Channel.Tracked
		}
		hasEpgI, hasEpgJ := len(epgRows[i].Slots) > 0, len(epgRows[j].Slots) > 0
		if hasEpgI != hasEpgJ {
			return hasEpgI
		}
		return epgRows[i].Channel.PopularityScore > epgRows[j].Channel.PopularityScore
	})
	sort.SliceStable(channels, func(i, j int) bool {
		viuI, viuJ := strings.EqualFold(channels[i].Provider, "viu"), strings.EqualFold(channels[j].Provider, "viu")
		if viuI != viuJ {
			return viuI
		}
		if channels[i].PopularityScore != channels[j].PopularityScore {
			return channels[i].PopularityScore > channels[j].PopularityScore
		}
		return false
	})
	return channels, epgRows
}

// ClassifyProviderFailure turns raw Viu/Xtream/M3U failures into a clean user-facing provider health status.
func ClassifyProviderFailure(id, kind, label string, err error) UserIPTVSourceHealthDTO {
	kindLow := strings.ToLower(strings.TrimSpace(kind))
	displayLabel := strings.TrimSpace(label)
	if displayLabel == "" {
		switch kindLow {
		case "viu":
			displayLabel = "Viu"
		case "xtream":
			displayLabel = "Xtream IPTV"
		default:
			displayLabel = "IPTV Playlist"
		}
	}
	errStr := ""
	if err != nil {
		errStr = strings.TrimSpace(err.Error())
	}
	lowErr := strings.ToLower(errStr)
	msg := fmt.Sprintf("%s is currently unavailable. Please check your subscription, payment, or credentials with your provider.", displayLabel)
	switch {
	case strings.Contains(lowErr, "401") || strings.Contains(lowErr, "403") || strings.Contains(lowErr, "auth") ||
		strings.Contains(lowErr, "password") || strings.Contains(lowErr, "token") || strings.Contains(lowErr, "unpaid") ||
		strings.Contains(lowErr, "expired") || strings.Contains(lowErr, "invalid"):
		msg = fmt.Sprintf("%s sign-in or subscription failed (%s). Please sort out payment or password with your provider.", displayLabel, displayLabel)
	case strings.Contains(lowErr, "no playable") || strings.Contains(lowErr, "empty") || strings.Contains(lowErr, "no live or vod"):
		msg = fmt.Sprintf("%s returned no playable items. Your plan may be inactive or expired — please check with your provider.", displayLabel)
	}
	return UserIPTVSourceHealthDTO{
		ID:         id,
		Label:      displayLabel,
		SourceKind: kindLow,
		Status:     "unavailable",
		Error:      errStr,
		Message:    msg,
	}
}

func (s *Server) buildConsolidatedUserIPTVPlaylist(ctx context.Context, userID string, allowNativeDirect bool) ([]PrivateIPTVItemDTO, []PrivateIPTVItemDTO, []iptv.EPGRowDTO, []UserIPTVSourceHealthDTO, error) {
	savedRows, err := s.loadUserSavedIPTVRows(ctx, userID)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	var rawLive, rawVod []PrivateIPTVItemDTO
	sourceStatuses := make([]UserIPTVSourceHealthDTO, 0, len(savedRows))
	for _, row := range savedRows {
		kindLow := strings.ToLower(strings.TrimSpace(row.kind))
		switch kindLow {
		case "viu":
			token := strings.TrimSpace(row.m3uURL)
			vLive, vVod, vErr := FetchViuCatalog(ctx, token)
			if vErr != nil && row.xUser != "" && (row.xPass != "" || token != "") {
				if freshToken, aErr := s.refreshSharedViuToken(ctx, row.xUser, token, row.xPass); aErr == nil && freshToken != "" {
					vLive, vVod, vErr = FetchViuCatalog(ctx, freshToken)
				} else if aErr != nil {
					vErr = aErr
				}
			}
			if vErr == nil && (len(vLive) > 0 || len(vVod) > 0) {
				rawLive = append(rawLive, vLive...)
				rawVod = append(rawVod, vVod...)
				sourceStatuses = append(sourceStatuses, UserIPTVSourceHealthDTO{
					ID:         row.id,
					Label:      row.label,
					SourceKind: "viu",
					Status:     "online",
				})
			} else {
				if vErr == nil {
					vErr = errors.New("no playable streams returned")
				}
				sourceStatuses = append(sourceStatuses, ClassifyProviderFailure(row.id, "viu", row.label, vErr))
			}
		case "xtream":
			xLive, xVod, xErr := FetchXtreamJSONCatalog(ctx, row.xHost, row.xUser, row.xPass)
			if xErr == nil && (len(xLive) > 0 || len(xVod) > 0) {
				rawLive = append(rawLive, xLive...)
				rawVod = append(rawVod, xVod...)
				sourceStatuses = append(sourceStatuses, UserIPTVSourceHealthDTO{
					ID:         row.id,
					Label:      row.label,
					SourceKind: "xtream",
					Status:     "online",
				})
				continue
			}
			if IsAccountUnavailableError(xErr) {
				sourceStatuses = append(sourceStatuses, ClassifyProviderFailure(row.id, "xtream", row.label, xErr))
				continue
			}
			fallbackURL := BuildXtreamM3UURL(row.xHost, row.xUser, row.xPass)
			if entries, fErr := fetchAndParsePrivateIPTVURL(ctx, fallbackURL); fErr == nil && len(entries) > 0 {
				live, vod := ClassifyPrivateIPTVEntries(entries)
				rawLive = append(rawLive, live...)
				rawVod = append(rawVod, vod...)
				sourceStatuses = append(sourceStatuses, UserIPTVSourceHealthDTO{
					ID:         row.id,
					Label:      row.label,
					SourceKind: "xtream",
					Status:     "online",
				})
			} else {
				if xErr == nil {
					xErr = fErr
				}
				if xErr == nil {
					xErr = errors.New("no playable streams returned")
				}
				sourceStatuses = append(sourceStatuses, ClassifyProviderFailure(row.id, "xtream", row.label, xErr))
			}
		default:
			rawM3U := strings.TrimSpace(row.m3uURL)
			if xHost, xUser, xPass, isXtM3U := ParseXtreamCredentialsFromM3UURL(rawM3U); isXtM3U {
				if vErr := ValidateXtreamAccount(ctx, xHost, xUser, xPass); vErr != nil {
					sourceStatuses = append(sourceStatuses, ClassifyProviderFailure(row.id, kindLow, row.label, vErr))
					continue
				}
			}
			if entries, fErr := fetchAndParsePrivateIPTVURL(ctx, rawM3U); fErr == nil && len(entries) > 0 {
				live, vod := ClassifyPrivateIPTVEntries(entries)
				rawLive = append(rawLive, live...)
				rawVod = append(rawVod, vod...)
				sourceStatuses = append(sourceStatuses, UserIPTVSourceHealthDTO{
					ID:         row.id,
					Label:      row.label,
					SourceKind: kindLow,
					Status:     "online",
				})
			} else {
				if fErr == nil {
					fErr = errors.New("no playable streams returned")
				}
				sourceStatuses = append(sourceStatuses, ClassifyProviderFailure(row.id, kindLow, row.label, fErr))
			}
		}
	}

	hasOnlineSource := false
	hasUnavailableSource := false
	for _, st := range sourceStatuses {
		if st.Status == "online" {
			hasOnlineSource = true
		} else {
			hasUnavailableSource = true
		}
	}

	if s.Cache != nil && hasUnavailableSource {
		s.Cache.Delete(ctx, "user:iptv:full:v2:"+userID+":proxy")
		s.Cache.Delete(ctx, "user:iptv:full:v2:"+userID+":direct")
		s.Cache.DeletePrefix(ctx, "user:iptv:resolve:v1:"+userID+":")
		s.Cache.DeletePrefix(ctx, "user:iptv:item:v1:"+userID+":")
	}
	if s.Cache != nil && len(sourceStatuses) > 0 {
		if hb, hErr := json.Marshal(sourceStatuses); hErr == nil {
			s.Cache.Set(ctx, "user:iptv:health:v1:"+userID, string(hb), 5*time.Minute)
		}
	}

	if !hasOnlineSource {
		return []PrivateIPTVItemDTO{}, []PrivateIPTVItemDTO{}, []iptv.EPGRowDTO{}, sourceStatuses, nil
	}

	allLive, allVod := ConsolidateAndPrioritizePrivateItems(rawLive, rawVod, s.sportsProxySecret(), allowNativeDirect)
	allLive, epgRows := s.enrichPrivateChannelsWithEPG(ctx, allLive, true)
	// Inject verified free local Kenyan & African streams if missing from the user's connected Viu/IPTV account
	var updated bool
	allLive, updated = InjectFreeLocalFallbackChannels(allLive)
	if updated {
		allLive, epgRows = s.enrichPrivateChannelsWithEPG(ctx, allLive, false)
	}
	return allLive, allVod, epgRows, sourceStatuses, nil
}

// InjectFreeLocalFallbackChannels merges verified free web/YouTube/HLS Kenyan & African local stations
// whenever they are not present in Viu/IPTV (or appends free mirrors as backups if already present).
func InjectFreeLocalFallbackChannels(existing []PrivateIPTVItemDTO) ([]PrivateIPTVItemDTO, bool) {
	freeSources := iptv.ListFreeLocalChannelSources()
	if len(freeSources) == 0 {
		return existing, false
	}
	idxByKey := make(map[string]int, len(existing)*2)
	for i, ch := range existing {
		ck := iptv.NormalizeChannelEPGKey(ch.Name)
		if ck != "" {
			idxByKey[ck] = i
		}
		if sp, ok := iptv.MatchTrackedChannel(ch.Name, ch.ID); ok && sp.CanonicalKey != "" {
			idxByKey[sp.CanonicalKey] = i
		}
	}

	out := append([]PrivateIPTVItemDTO(nil), existing...)
	changed := false
	for _, src := range freeSources {
		allMirrors := make([]PrivateIPTVMirrorDTO, 0, 1+len(src.Backups))
		allMirrors = append(allMirrors, PrivateIPTVMirrorDTO{
			Label:      src.Primary.Label,
			StreamURL:  src.Primary.StreamURL,
			SourceType: src.Primary.SourceType,
		})
		for _, bm := range src.Backups {
			allMirrors = append(allMirrors, PrivateIPTVMirrorDTO{
				Label:      bm.Label,
				StreamURL:  bm.StreamURL,
				SourceType: bm.SourceType,
			})
		}

		if idx, exists := idxByKey[src.Canonical]; exists {
			ch := &out[idx]
			if ch.LogoURL == "" && src.LogoURL != "" {
				ch.LogoURL = src.LogoURL
			}
			if ch.Description == "" && src.Description != "" {
				ch.Description = src.Description
			}
			// Append free stream mirrors as backup fallbacks if not already listed
			for _, m := range allMirrors {
				dup := false
				for _, em := range ch.Mirrors {
					if em.StreamURL == m.StreamURL {
						dup = true
						break
					}
				}
				if !dup {
					ch.Mirrors = append(ch.Mirrors, m)
					changed = true
				}
			}
			continue
		}

		dto := PrivateIPTVItemDTO{
			ID:              src.ID,
			Name:            src.Name,
			GroupTitle:      src.Category,
			LogoURL:         src.LogoURL,
			Description:     src.Description,
			StreamURL:       src.Primary.StreamURL,
			SourceType:      src.Primary.SourceType,
			Kind:            "live",
			Provider:        "free-local",
			Popular:         true,
			PopularityScore: 210,
			Tracked:         true,
			TrackGroup:      "Kenya_Local_And_PayTV",
			Region:          src.Region,
			Mirrors:         allMirrors,
		}
		enrichItemWithTrackedSpec(&dto)
		idxByKey[src.Canonical] = len(out)
		out = append(out, dto)
		changed = true
	}
	return out, changed
}

// buildFullUserIPTVIndex loads and caches the entirety of all connected private sources (Viu, Xtream, M3U) without the 500-item curation cap.
func (s *Server) buildFullUserIPTVIndex(ctx context.Context, userID string, allowNativeDirect bool) ([]PrivateIPTVItemDTO, []PrivateIPTVItemDTO, error) {
	modeSuffix := "proxy"
	if allowNativeDirect {
		modeSuffix = "direct"
	}
	cacheKey := "user:iptv:full:v6:" + userID + ":" + modeSuffix
	if s.Cache != nil {
		if raw, hit := s.Cache.Get(ctx, cacheKey); hit && raw != "" {
			var cached struct {
				Live []PrivateIPTVItemDTO `json:"live"`
				Vod  []PrivateIPTVItemDTO `json:"vod"`
			}
			if json.Unmarshal([]byte(raw), &cached) == nil && (len(cached.Live) > 0 || len(cached.Vod) > 0) {
				return cached.Live, cached.Vod, nil
			}
		}
	}

	savedRows, err := s.loadUserSavedIPTVRows(ctx, userID)
	if err != nil {
		return nil, nil, err
	}
	var rawLive, rawVod []PrivateIPTVItemDTO
	for _, row := range savedRows {
		switch strings.ToLower(strings.TrimSpace(row.kind)) {
		case "viu":
			token := strings.TrimSpace(row.m3uURL)
			vLive, vVod, vErr := FetchViuFullCatalog(ctx, token)
			if vErr != nil && row.xUser != "" && (row.xPass != "" || token != "") {
				if freshToken, aErr := s.refreshSharedViuToken(ctx, row.xUser, token, row.xPass); aErr == nil && freshToken != "" {
					vLive, vVod, vErr = FetchViuFullCatalog(ctx, freshToken)
				}
			}
			if vErr == nil {
				rawLive = append(rawLive, vLive...)
				rawVod = append(rawVod, vVod...)
			}
		case "xtream":
			xLive, xVod, xErr := FetchXtreamFullCatalog(ctx, row.xHost, row.xUser, row.xPass)
			if xErr == nil {
				rawLive = append(rawLive, xLive...)
				rawVod = append(rawVod, xVod...)
				continue
			}
			if IsAccountUnavailableError(xErr) {
				continue
			}
			fallbackURL := BuildXtreamM3UURL(row.xHost, row.xUser, row.xPass)
			if entries, fErr := fetchAndParsePrivateIPTVURL(ctx, fallbackURL); fErr == nil {
				live, vod := ClassifyPrivateIPTVEntries(entries)
				rawLive = append(rawLive, live...)
				rawVod = append(rawVod, vod...)
			}
		default:
			rawM3U := strings.TrimSpace(row.m3uURL)
			if xHost, xUser, xPass, isXtM3U := ParseXtreamCredentialsFromM3UURL(rawM3U); isXtM3U {
				if vErr := ValidateXtreamAccount(ctx, xHost, xUser, xPass); vErr != nil {
					continue
				}
			}
			if entries, fErr := fetchAndParsePrivateIPTVURL(ctx, rawM3U); fErr == nil {
				live, vod := ClassifyPrivateIPTVEntries(entries)
				rawLive = append(rawLive, live...)
				rawVod = append(rawVod, vod...)
			}
		}
	}

	if len(rawLive) == 0 && len(rawVod) == 0 {
		return []PrivateIPTVItemDTO{}, []PrivateIPTVItemDTO{}, nil
	}

	_, allVod := ConsolidatePrivateItemsWithLimit(nil, rawVod, s.sportsProxySecret(), allowNativeDirect, 0, 0)
	allLive := prepareSearchLiveChannels(rawLive, s.sportsProxySecret(), allowNativeDirect)
	if s.Cache != nil && (len(allLive) > 0 || len(allVod) > 0) {
		if b, mErr := json.Marshal(map[string]any{"live": allLive, "vod": allVod}); mErr == nil {
			s.Cache.Set(ctx, cacheKey, string(b), 5*time.Minute)
		}
	}
	return allLive, allVod, nil
}

type userIPTVPlaylistPayload struct {
	Ok             bool                      `json:"ok"`
	Live           []PrivateIPTVItemDTO      `json:"live"`
	Vod            []PrivateIPTVItemDTO      `json:"vod"`
	EpgRows        []iptv.EPGRowDTO          `json:"epgRows"`
	SourceStatuses []UserIPTVSourceHealthDTO `json:"sourceStatuses"`
}

func (s *Server) getConsolidatedUserIPTVCached(ctx context.Context, userID string, allowNativeDirect bool, forceRefresh bool) (userIPTVPlaylistPayload, error) {
	modeSuffix := "proxy"
	if allowNativeDirect {
		modeSuffix = "direct"
	}
	cacheKey := "user:iptv:playlist:v7:" + userID + ":" + modeSuffix
	if s.Cache != nil && !forceRefresh {
		if raw, hit := s.Cache.Get(ctx, cacheKey); hit && raw != "" {
			var cached userIPTVPlaylistPayload
			if json.Unmarshal([]byte(raw), &cached) == nil {
				cached.Ok = true
				cached.Live, cached.EpgRows = s.enrichPrivateChannelsWithEPG(ctx, cached.Live, false)
				return cached, nil
			}
		}
	}

	allLive, allVod, epgRows, sourceStatuses, err := s.buildConsolidatedUserIPTVPlaylist(ctx, userID, allowNativeDirect)
	if err != nil {
		return userIPTVPlaylistPayload{
			Ok:             true,
			Live:           []PrivateIPTVItemDTO{},
			Vod:            []PrivateIPTVItemDTO{},
			EpgRows:        []iptv.EPGRowDTO{},
			SourceStatuses: []UserIPTVSourceHealthDTO{},
		}, err
	}

	payload := userIPTVPlaylistPayload{
		Ok:             true,
		Live:           allLive,
		Vod:            allVod,
		EpgRows:        epgRows,
		SourceStatuses: sourceStatuses,
	}
	if s.Cache != nil && (len(allLive) > 0 || len(allVod) > 0) {
		if b, mErr := json.Marshal(payload); mErr == nil {
			s.Cache.Set(ctx, cacheKey, string(b), 5*time.Minute)
		}
	}
	return payload, nil
}

func (s *Server) HandleGetUserIPTVPlaylist(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}
	allowNativeDirect := r.URL.Query().Get("direct") == "1" || strings.Contains(strings.ToLower(r.UserAgent()), "streamos")
	payload, _ := s.getConsolidatedUserIPTVCached(r.Context(), claims.UserID, allowNativeDirect, r.URL.Query().Get("refresh") == "1")
	auth.WriteJSON(w, http.StatusOK, payload)
}

// HandleGetUserIPTVEPG serves fresh live channel and EPG rollover data for connected Viu/IPTV accounts every 90s without resending VOD catalogs.
func (s *Server) HandleGetUserIPTVEPG(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}
	allowNativeDirect := r.URL.Query().Get("direct") == "1" || strings.Contains(strings.ToLower(r.UserAgent()), "streamos")
	payload, _ := s.getConsolidatedUserIPTVCached(r.Context(), claims.UserID, allowNativeDirect, r.URL.Query().Get("refresh") == "1")
	live := payload.Live
	epgRows := payload.EpgRows
	if rawBatch := strings.TrimSpace(r.URL.Query().Get("channelIds")); rawBatch != "" {
		wanted := make(map[string]bool, 32)
		for _, id := range strings.Split(rawBatch, ",") {
			if trimmed := strings.TrimSpace(id); trimmed != "" {
				wanted[trimmed] = true
			}
		}
		if len(wanted) > 0 {
			filtered := make([]PrivateIPTVItemDTO, 0, len(wanted))
			seenFiltered := make(map[string]bool, len(wanted))
			for _, ch := range live {
				if wanted[ch.ID] && !seenFiltered[ch.ID] {
					seenFiltered[ch.ID] = true
					filtered = append(filtered, ch)
				}
			}
			if len(seenFiltered) < len(wanted) {
				if fullLive, _, fErr := s.buildFullUserIPTVIndex(r.Context(), claims.UserID, allowNativeDirect); fErr == nil {
					for _, ch := range fullLive {
						if wanted[ch.ID] && !seenFiltered[ch.ID] {
							seenFiltered[ch.ID] = true
							filtered = append(filtered, ch)
						}
					}
				}
			}
			live, epgRows = s.enrichPrivateChannelsWithEPG(r.Context(), filtered, false)
		}
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"live":           live,
		"epgRows":        epgRows,
		"sourceStatuses": payload.SourceStatuses,
	})
}

func (s *Server) HandleUserIPTVSearch(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	scope := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("scope"))) // "all" | "live" | "vod"
	if scope != "live" && scope != "vod" {
		scope = "all"
	}
	wantFormat := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("format")))
	if len(q) < 2 {
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "live": []PrivateIPTVItemDTO{}, "vod": []PrivateIPTVItemDTO{}})
		return
	}
	allowNativeDirect := r.URL.Query().Get("direct") == "1" || strings.Contains(strings.ToLower(r.UserAgent()), "streamos")
	allLive, allVod, err := s.buildFullUserIPTVIndex(r.Context(), claims.UserID, allowNativeDirect)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}

	lowQ := strings.ToLower(q)
	normQ := CanonicalIPTVTitleKey(q)
	normChQ := CanonicalChannelKey(q)
	queryTokens := strings.Fields(metadata.NormalizeTitle(q))
	matchesQuery := func(name, group, extra string) bool {
		return matchesSearchQueryStrict(name, group, extra, lowQ, normQ, normChQ, queryTokens)
	}

	rawMatchedVod := make([]PrivateIPTVItemDTO, 0, 128)
	matchedLive := make([]PrivateIPTVItemDTO, 0, 64)

	if scope != "live" {
		for _, it := range allVod {
			if wantFormat != "" && strings.ToLower(it.Format) != wantFormat {
				continue
			}
			if matchesQuery(it.Name, it.GroupTitle, "") {
				rawMatchedVod = append(rawMatchedVod, it)
			}
		}
	}

	seenLiveIDs := make(map[string]bool)
	if scope != "vod" {
		enrichedLive, _ := s.enrichPrivateChannelsWithEPG(r.Context(), allLive, false)
		for _, ch := range enrichedLive {
			if matchReason := matchLiveChannelAgainstQuery(ch, lowQ, normQ, normChQ, queryTokens); matchReason != "" {
				if ch.NowPlaying == "" {
					ch.NowPlaying = matchReason
				}
				matchedLive = append(matchedLive, ch)
				seenLiveIDs[ch.ID] = true
			}
		}
		// Match live & upcoming European Football fixtures against the user's active channels (e.g. searching "Arsenal")
		var fxMatches []sportsengine.MatchFixture
		if s.SportsEngine != nil {
			rep := s.SportsEngine.LoadReplays(r.Context(), false)
			allFx := append([]sportsengine.MatchFixture(nil), rep.Fixtures...)
			allFx = append(allFx, rep.UpcomingFixtures...)
			for _, fx := range allFx {
				fxHay := strings.ToLower(fx.Title + " " + fx.HomeTeam + " " + fx.AwayTeam + " " + fx.Competition + " " + strings.Join(fx.Broadcasters, " "))
				if strings.Contains(fxHay, lowQ) {
					fxMatches = append(fxMatches, fx)
				}
			}
			for _, fx := range fxMatches {
				for _, ch := range MatchFixtureToPrivateChannels(fx, enrichedLive) {
					if !seenLiveIDs[ch.ID] {
						seenLiveIDs[ch.ID] = true
						label := fmt.Sprintf("%s • %s (%s)", fx.Title, fx.Competition, fx.StatusText)
						if ch.NowPlaying == "" || !strings.Contains(strings.ToLower(ch.NowPlaying), lowQ) {
							ch.NowPlaying = label
						}
						matchedLive = append(matchedLive, ch)
					}
				}
			}
		}
	}

	savedRows, _ := s.loadUserSavedIPTVRows(r.Context(), claims.UserID)
	for _, row := range savedRows {
		if strings.EqualFold(row.kind, "viu") && strings.TrimSpace(row.m3uURL) != "" {
			viuToken := row.m3uURL
			viuHits := searchViuCatalogFlexible(r.Context(), viuToken, q)
			if len(viuHits) == 0 && row.xUser != "" && (row.xPass != "" || viuToken != "") {
				if freshToken, aErr := s.refreshSharedViuToken(r.Context(), row.xUser, viuToken, row.xPass); aErr == nil && freshToken != "" {
					viuHits = searchViuCatalogFlexible(r.Context(), freshToken, q)
				}
			}
			for _, vh := range viuHits {
				if !matchesQuery(vh.Name, vh.GroupTitle, vh.NowPlaying) {
					continue
				}
				if vh.Kind == "live" {
					if scope != "vod" && !seenLiveIDs[vh.ID] {
						seenLiveIDs[vh.ID] = true
						matchedLive = append(matchedLive, vh)
					}
				} else if scope != "live" {
					if wantFormat == "" || strings.ToLower(vh.Format) == wantFormat {
						rawMatchedVod = append(rawMatchedVod, vh)
					}
				}
			}
		}
	}

	matchedVod := []PrivateIPTVItemDTO{}
	if scope != "live" && len(rawMatchedVod) > 0 {
		s.cacheUserIPTVItems(r.Context(), claims.UserID, rawMatchedVod)
		_, matchedVod = ConsolidatePrivateItemsWithLimit(nil, rawMatchedVod, s.sportsProxySecret(), allowNativeDirect, 0, 2000)
		if len(matchedVod) > 0 {
			s.cacheUserIPTVItems(r.Context(), claims.UserID, matchedVod)
		}
	}
	if scope != "vod" && len(matchedLive) > 0 {
		matchedLive, _ = s.enrichPrivateChannelsWithEPG(r.Context(), matchedLive, false)
	}

	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":   true,
		"live": matchedLive,
		"vod":  matchedVod,
	})
}

func userIPTVItemCacheKey(userID, itemID string) string {
	return fmt.Sprintf("user:iptv:item:v1:%s:%s", strings.TrimSpace(userID), strings.TrimSpace(itemID))
}

func (s *Server) cacheUserIPTVItems(ctx context.Context, userID string, items []PrivateIPTVItemDTO) {
	if s.Cache == nil || strings.TrimSpace(userID) == "" || len(items) == 0 {
		return
	}
	for _, it := range items {
		if strings.TrimSpace(it.ID) == "" || metadata.IsSyntheticPlaceholderTitle(it.Name) {
			continue
		}
		if b, err := json.Marshal(it); err == nil {
			s.Cache.Set(ctx, userIPTVItemCacheKey(userID, it.ID), string(b), 24*time.Hour)
		}
	}
}

func (s *Server) loadCachedUserIPTVItem(ctx context.Context, userID, id string) *PrivateIPTVItemDTO {
	if s.Cache == nil || strings.TrimSpace(userID) == "" || strings.TrimSpace(id) == "" {
		return nil
	}
	raw, ok := s.Cache.Get(ctx, userIPTVItemCacheKey(userID, id))
	if !ok || raw == "" {
		return nil
	}
	var it PrivateIPTVItemDTO
	if err := json.Unmarshal([]byte(raw), &it); err != nil || it.ID == "" {
		return nil
	}
	return &it
}

func matchesSearchQueryStrict(name, group, extra, lowQ, normQ, normChQ string, queryTokens []string) bool {
	if lowQ == "" {
		return false
	}
	lowName := strings.ToLower(name)
	if strings.Contains(lowName, lowQ) ||
		strings.Contains(strings.ToLower(group), lowQ) ||
		(extra != "" && strings.Contains(strings.ToLower(extra), lowQ)) {
		return true
	}
	if normQ != "" && strings.Contains(CanonicalIPTVTitleKey(name), normQ) {
		return true
	}
	if normChQ != "" && strings.Contains(CanonicalChannelKey(name), normChQ) {
		return true
	}
	if len(queryTokens) >= 2 {
		normName := " " + metadata.NormalizeTitle(name) + " "
		if normName != "  " {
			matchedAll := true
			for _, tok := range queryTokens {
				if len(tok) < 2 {
					continue
				}
				if !strings.Contains(normName, " "+tok+" ") {
					matchedAll = false
					break
				}
			}
			if matchedAll {
				return true
			}
		}
	}
	return false
}

func streamURLMatchesEntityID(streamURL, id string) bool {
	raw := strings.TrimSpace(streamURL)
	if raw == "" || id == "" {
		return false
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return false
	}
	switch {
	case strings.HasPrefix(id, "viu_movie_"):
		return parsed.Query().Get("code") == strings.TrimPrefix(id, "viu_movie_")
	case strings.HasPrefix(id, "viu_series_"):
		return parsed.Query().Get("code") == strings.TrimPrefix(id, "viu_series_")
	case strings.HasPrefix(id, "iptv_series_xt_"):
		return parsed.Query().Get("seriesId") == strings.TrimPrefix(id, "iptv_series_xt_")
	case strings.HasPrefix(id, "iptv_vod_xt_"):
		want := strings.TrimPrefix(id, "iptv_vod_xt_")
		base := strings.TrimPrefix(path.Base(parsed.Path), "/")
		if dot := strings.IndexByte(base, '.'); dot > 0 {
			base = base[:dot]
		}
		return base == want
	default:
		return false
	}
}

func findPrivateItemByID(items []PrivateIPTVItemDTO, id string) *PrivateIPTVItemDTO {
	for i := range items {
		it := &items[i]
		if it.ID == id {
			return it
		}
		for _, m := range it.Mirrors {
			if streamURLMatchesEntityID(m.StreamURL, id) {
				return it
			}
		}
	}
	return nil
}

func privateItemToMediaDTO(v PrivateIPTVItemDTO) MediaItemDTO {
	isSeries := v.Format == "series" || strings.HasPrefix(v.ID, "viu_series_") || strings.HasPrefix(v.ID, "iptv_series_xt_")
	format := "movie"
	typeLabel := "Movie"
	cat := "movies"
	if isSeries {
		format = "series"
		typeLabel = "Series"
		cat = "series"
	}
	studio := "Private IPTV"
	if strings.EqualFold(v.Provider, "viu") {
		studio = "Viu"
	} else if strings.EqualFold(v.Provider, "xtream") {
		studio = "SkyCast"
	}
	cleanTitle, year := metadata.CleanSearchTitleAndYear(v.Name)
	if cleanTitle == "" {
		cleanTitle = v.Name
	}
	if year <= 0 {
		year = 2025
	}
	poster := v.LogoURL
	backdrop := v.Backdrop
	if backdrop == "" {
		backdrop = poster
	}
	return MediaItemDTO{
		ID:            v.ID,
		Title:         cleanTitle,
		Type:          typeLabel,
		Category:      cat,
		Format:        format,
		Origin:        "real",
		Provider:      "iptv",
		Badge:         v.GroupTitle,
		Genres:        []string{v.GroupTitle, typeLabel},
		Rating:        "HD",
		Year:          year,
		SeasonsCount:  1,
		EpisodesCount: 1,
		Duration:      typeLabel,
		Studio:        studio,
		Quality:       "HD",
		Desc:          strings.TrimSpace(v.Description),
		Poster:        poster,
		Backdrop:      backdrop,
		Ambient:       "rgba(64, 112, 184, 0.28)",
	}
}

func (s *Server) loadPrivateCatalogDetail(ctx context.Context, userID, id string, allowNativeDirect bool) (MediaItemDTO, []SeasonGroupDTO, []MediaItemDTO, int, bool) {
	_, allVod, _, _, err := s.buildConsolidatedUserIPTVPlaylist(ctx, userID, allowNativeDirect)
	var matched *PrivateIPTVItemDTO
	if err == nil {
		matched = findPrivateItemByID(allVod, id)
	}
	if matched == nil {
		if _, fullVod, fErr := s.buildFullUserIPTVIndex(ctx, userID, allowNativeDirect); fErr == nil {
			matched = findPrivateItemByID(fullVod, id)
		}
	}
	if matched == nil {
		matched = s.loadCachedUserIPTVItem(ctx, userID, id)
	}

	savedRows, _ := s.loadUserSavedIPTVRows(ctx, userID)

	if matched == nil {
		if strings.HasPrefix(id, "viu_series_") || strings.HasPrefix(id, "viu_movie_") {
			isSer := strings.HasPrefix(id, "viu_series_")
			codeStr := strings.TrimPrefix(strings.TrimPrefix(id, "viu_series_"), "viu_movie_")
			if code, cErr := strconv.Atoi(codeStr); cErr == nil && code > 0 {
				kind := "movie"
				fmtStr := "movie"
				dispType := "Movie"
				if isSer {
					kind = "series"
					fmtStr = "series"
					dispType = "Series"
				}
				tmp := PrivateIPTVItemDTO{
					ID:         id,
					Name:       fmt.Sprintf("Viu %s #%d", dispType, code),
					GroupTitle: "Viu",
					StreamURL:  fmt.Sprintf("/api/v1/user/viu/play?kind=%s&code=%d", kind, code),
					SourceType: "direct_url",
					Kind:       "vod",
					Format:     fmtStr,
					Provider:   "viu",
				}
				if isSer {
					tmp.StreamURL += "&season=1&episode=1"
				}
				tmp.Mirrors = []PrivateIPTVMirrorDTO{{Label: "Viu", StreamURL: tmp.StreamURL, SourceType: "direct_url"}}
				matched = &tmp
			}
		} else if strings.HasPrefix(id, "iptv_series_xt_") {
			sidStr := strings.TrimPrefix(id, "iptv_series_xt_")
			if sid, sErr := strconv.Atoi(sidStr); sErr == nil && sid > 0 {
				tmp := PrivateIPTVItemDTO{
					ID:         id,
					Name:       fmt.Sprintf("SkyCast Series #%d", sid),
					GroupTitle: "Series",
					StreamURL:  fmt.Sprintf("/api/v1/user/xtream/series/play?seriesId=%d&season=1&episode=1", sid),
					SourceType: "direct_url",
					Kind:       "vod",
					Format:     "series",
					Provider:   "xtream",
				}
				tmp.Mirrors = []PrivateIPTVMirrorDTO{{Label: "SkyCast", StreamURL: tmp.StreamURL, SourceType: "direct_url"}}
				matched = &tmp
			}
		}
	}

	if matched == nil {
		return MediaItemDTO{}, nil, nil, 0, false
	}

	isSeries := matched.Format == "series" || strings.HasPrefix(matched.ID, "viu_series_") || strings.HasPrefix(matched.ID, "iptv_series_xt_")
	format := "movie"
	if isSeries {
		format = "series"
	}

	sources := make([]MediaSourceDTO, 0, len(matched.Mirrors))
	for i, m := range matched.Mirrors {
		qLbl := "HD"
		if strings.Contains(m.Label, "4K") {
			qLbl = "4K"
		}
		sources = append(sources, MediaSourceDTO{
			ID:           fmt.Sprintf("%s_m%d", matched.ID, i+1),
			MediaItemID:  matched.ID,
			Season:       1,
			Episode:      1,
			EpisodeTitle: matched.Name,
			SourceType:   m.SourceType,
			URL:          m.StreamURL,
			Label:        m.Label,
			Quality:      qLbl,
		})
	}
	if len(sources) == 0 && matched.StreamURL != "" {
		sources = append(sources, MediaSourceDTO{
			ID:           matched.ID + "_m1",
			MediaItemID:  matched.ID,
			Season:       1,
			Episode:      1,
			EpisodeTitle: matched.Name,
			SourceType:   matched.SourceType,
			URL:          matched.StreamURL,
			Label:        privateMirrorLabel(*matched),
			Quality:      "HD",
		})
	}

	var seasons []SeasonGroupDTO
	upstreamDesc := strings.TrimSpace(matched.Description)
	var tmdbHint int
	if isSeries {
		if strings.HasPrefix(matched.ID, "viu_series_") {
			code, _ := strconv.Atoi(strings.TrimPrefix(matched.ID, "viu_series_"))
			for _, row := range savedRows {
				if strings.EqualFold(row.kind, "viu") && strings.TrimSpace(row.m3uURL) != "" && code > 0 {
					vGroups, vSources := FetchViuSeriesDetail(ctx, row.m3uURL, code, matched.ID)
					if len(vGroups) > 0 {
						seasons = vGroups
						sources = append(vSources, sources...)
					}
					break
				}
			}
		} else if strings.HasPrefix(matched.ID, "iptv_series_xt_") {
			sid, _ := strconv.Atoi(strings.TrimPrefix(matched.ID, "iptv_series_xt_"))
			for _, row := range savedRows {
				if strings.EqualFold(row.kind, "xtream") && sid > 0 {
					baseHost := normalizeXtreamBaseHost(row.xHost)
					infoURL := BuildXtreamPlayerAPIURL(baseHost, row.xUser, row.xPass, "get_series_info", "") + "&series_id=" + strconv.Itoa(sid)
					if raw, xErr := fetchXtreamJSONBytes(ctx, infoURL, 8*1024*1024); xErr == nil {
						var payload struct {
							Info struct {
								Name        string          `json:"name"`
								Plot        string          `json:"plot"`
								Description string          `json:"description"`
								Overview    string          `json:"overview"`
								Tmdb        json.RawMessage `json:"tmdb"`
								TmdbID      json.RawMessage `json:"tmdb_id"`
								Cover       string          `json:"cover"`
							} `json:"info"`
							Episodes map[string][]xtreamEpisodeRow `json:"episodes"`
						}
						if json.Unmarshal(raw, &payload) == nil {
							if pDesc := firstNonEmptyString(payload.Info.Plot, payload.Info.Description, payload.Info.Overview); pDesc != "" && upstreamDesc == "" {
								upstreamDesc = pDesc
							}
							if tid := parseFlexInt(payload.Info.Tmdb); tid > 0 {
								tmdbHint = tid
							} else if tid := parseFlexInt(payload.Info.TmdbID); tid > 0 {
								tmdbHint = tid
							}
							if strings.TrimSpace(payload.Info.Name) != "" && strings.HasPrefix(matched.Name, "SkyCast Series #") {
								matched.Name = strings.TrimSpace(payload.Info.Name)
							}
							if strings.TrimSpace(payload.Info.Cover) != "" && matched.LogoURL == "" {
								matched.LogoURL = strings.TrimSpace(payload.Info.Cover)
							}
						}
						if len(payload.Episodes) > 0 {
							keys := make([]int, 0, len(payload.Episodes))
							for k := range payload.Episodes {
								if n, nErr := strconv.Atoi(strings.TrimSpace(k)); nErr == nil && n > 0 {
									keys = append(keys, n)
								}
							}
							sort.Ints(keys)
							var xtSources []MediaSourceDTO
							for idx, sNum := range keys {
								epList := payload.Episodes[strconv.Itoa(sNum)]
								var seasonSrcs []MediaSourceDTO
								for eIdx, ep := range epList {
									eNum := parseFlexInt(ep.EpisodeNum)
									if eNum <= 0 {
										eNum = eIdx + 1
									}
									epID := parseFlexInt(ep.ID)
									if epID <= 0 {
										continue
									}
									ext := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(ep.ContainerExtension)), ".")
									if ext == "" {
										ext = "mp4"
									}
									rawEpURL := fmt.Sprintf("%s/series/%s/%s/%d.%s", baseHost, url.PathEscape(strings.TrimSpace(row.xUser)), url.PathEscape(strings.TrimSpace(row.xPass)), epID, url.PathEscape(ext))
									epURL := formatPrivateStreamURL(PrivateIPTVItemDTO{Kind: "vod", SourceType: "direct_url", StreamURL: rawEpURL}, s.sportsProxySecret(), allowNativeDirect)
									epTitle := strings.TrimSpace(ep.Title)
									if epTitle == "" {
										epTitle = fmt.Sprintf("Episode %d", eNum)
									}
									epPlot := firstNonEmptyString(ep.Info.Plot, ep.Info.Overview, ep.Info.Description)
									src := MediaSourceDTO{
										ID:           fmt.Sprintf("%s_s%d_e%d", matched.ID, sNum, eNum),
										MediaItemID:  matched.ID,
										Season:       sNum,
										Episode:      eNum,
										EpisodeTitle: epTitle,
										Description:  epPlot,
										SourceType:   "direct_url",
										URL:          epURL,
										Label:        "SkyCast",
										Quality:      "HD",
									}
									seasonSrcs = append(seasonSrcs, src)
									xtSources = append(xtSources, src)
								}
								if len(seasonSrcs) > 0 {
									seasons = append(seasons, SeasonGroupDTO{
										SeasonKey:     fmt.Sprintf("s%d", sNum),
										SeasonNumber:  sNum,
										Label:         fmt.Sprintf("Season %d", sNum),
										MediaItemID:   matched.ID,
										Provider:      "xtream",
										EpisodesCount: len(seasonSrcs),
										MinEp:         seasonSrcs[0].Episode,
										MaxEp:         seasonSrcs[len(seasonSrcs)-1].Episode,
										IsCurrent:     idx == 0,
										Sources:       seasonSrcs,
									})
								}
							}
							if len(xtSources) > 0 {
								sources = append(xtSources, sources...)
							}
						}
					}
					break
				}
			}
		}
	} else if strings.HasPrefix(matched.ID, "iptv_vod_xt_") {
		vid, _ := strconv.Atoi(strings.TrimPrefix(matched.ID, "iptv_vod_xt_"))
		if vid > 0 {
			for _, row := range savedRows {
				if strings.EqualFold(row.kind, "xtream") {
					baseHost := normalizeXtreamBaseHost(row.xHost)
					infoURL := BuildXtreamPlayerAPIURL(baseHost, row.xUser, row.xPass, "get_vod_info", "") + "&vod_id=" + strconv.Itoa(vid)
					if raw, xErr := fetchXtreamJSONBytes(ctx, infoURL, 2*1024*1024); xErr == nil {
						var payload struct {
							Info struct {
								Plot        string          `json:"plot"`
								Description string          `json:"description"`
								Overview    string          `json:"overview"`
								TmdbID      json.RawMessage `json:"tmdb_id"`
								MovieImage  string          `json:"movie_image"`
								CoverBig    string          `json:"cover_big"`
							} `json:"info"`
						}
						if json.Unmarshal(raw, &payload) == nil {
							if pDesc := firstNonEmptyString(payload.Info.Plot, payload.Info.Description, payload.Info.Overview); pDesc != "" && upstreamDesc == "" {
								upstreamDesc = pDesc
							}
							if tid := parseFlexInt(payload.Info.TmdbID); tid > 0 {
								tmdbHint = tid
							}
							if bg := firstNonEmptyString(payload.Info.CoverBig, payload.Info.MovieImage); bg != "" && matched.Backdrop == "" {
								matched.Backdrop = bg
							}
						}
					}
					break
				}
			}
		}
	}

	epCount := len(sources)
	if epCount == 0 {
		epCount = 1
	}
	scCount := len(seasons)
	if scCount == 0 {
		scCount = 1
	}
	studio := "Private IPTV"
	if strings.EqualFold(matched.Provider, "viu") {
		studio = "Viu"
	} else if strings.EqualFold(matched.Provider, "xtream") {
		studio = "SkyCast"
	}
	cleanDisplayName, year := metadata.CleanSearchTitleAndYear(matched.Name)
	if cleanDisplayName == "" {
		cleanDisplayName = matched.Name
	}
	if !metadata.IsSyntheticPlaceholderTitle(matched.Name) && (upstreamDesc == "" || tmdbHint <= 0) {
		ov, still, ovYear := s.resolveVodOverview(ctx, resolvedMediaRefs{
			MediaID: matched.ID,
			Title:   matched.Name,
			Format:  format,
			Origin:  "real",
			Year:    year,
			TMDBID:  tmdbHint,
		})
		if upstreamDesc == "" && ov != "" {
			upstreamDesc = ov
		}
		if matched.Backdrop == "" && still != "" {
			matched.Backdrop = still
		}
		if year <= 0 && ovYear > 0 {
			year = ovYear
		}
	}
	if year <= 0 {
		year = 2025
	}
	poster := matched.LogoURL
	backdrop := matched.Backdrop
	if backdrop == "" {
		backdrop = poster
	}
	item := privateItemToMediaDTO(*matched)
	item.Title = cleanDisplayName
	item.SeasonsCount = scCount
	item.EpisodesCount = epCount
	item.Studio = studio
	item.Year = year
	item.Desc = upstreamDesc
	item.Poster = poster
	item.Backdrop = backdrop
	item.Sources = sources

	privatePool := make([]MediaItemDTO, 0, len(allVod))
	for _, cand := range allVod {
		if cand.Kind == "live" || cand.ID == matched.ID {
			continue
		}
		privatePool = append(privatePool, privateItemToMediaDTO(cand))
	}
	return item, seasons, privatePool, tmdbHint, true
}

func selectUpstreamIPTVUserAgent(upstreamURL string) string {
	lower := strings.ToLower(upstreamURL)
	if strings.Contains(lower, "viu.") || strings.Contains(lower, "/viu-") || strings.Contains(lower, "rougecdn") {
		return viuUserAgent
	}
	return "VLC/3.0.18 LibVLC/3.0.18"
}

func isRetryableIPTVStatus(code int) bool {
	switch code {
	case http.StatusBadGateway,
		http.StatusServiceUnavailable,
		http.StatusGatewayTimeout,
		http.StatusNetworkAuthenticationRequired,
		http.StatusForbidden,
		http.StatusNotAcceptable:
		return true
	default:
		return false
	}
}

func doProxyIPTVUpstream(ctx context.Context, client *http.Client, method, upstreamURL, rangeHdr, ifRangeHdr string) (*http.Response, error) {
	primaryUA := selectUpstreamIPTVUserAgent(upstreamURL)
	uaCandidates := []string{primaryUA}
	if method == http.MethodGet || method == http.MethodHead {
		if primaryUA != "okhttp/4.9.3" {
			uaCandidates = append(uaCandidates, "okhttp/4.9.3")
		}
		if primaryUA != viuUserAgent {
			uaCandidates = append(uaCandidates, viuUserAgent)
		}
		uaCandidates = append(uaCandidates, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
	}
	isManifest := strings.Contains(strings.ToLower(upstreamURL), ".m3u8")
	var lastErr error
	for attempt, ua := range uaCandidates {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		req, err := http.NewRequestWithContext(ctx, method, upstreamURL, nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("User-Agent", ua)
		req.Header.Set("Accept", "*/*")
		if rangeHdr != "" {
			req.Header.Set("Range", rangeHdr)
		}
		if ifRangeHdr != "" {
			req.Header.Set("If-Range", ifRangeHdr)
		}
		// Close manifest & retry connections so Xtream max_connections=1 panels do not keep stale keep-alive slots open.
		if isManifest || attempt > 0 {
			req.Close = true
		}
		resp, err := client.Do(req)
		if err == nil {
			if attempt+1 < len(uaCandidates) && isRetryableIPTVStatus(resp.StatusCode) {
				_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
				resp.Body.Close()
				select {
				case <-ctx.Done():
					return nil, ctx.Err()
				case <-time.After(180 * time.Millisecond):
				}
				continue
			}
			return resp, nil
		}
		lastErr = err
	}
	return nil, lastErr
}

func (s *Server) HandleUserIPTVStream(w http.ResponseWriter, r *http.Request) {
	upstreamURL := strings.TrimSpace(r.URL.Query().Get("url"))
	referer := strings.TrimSpace(r.URL.Query().Get("ref"))
	expStr := strings.TrimSpace(r.URL.Query().Get("exp"))
	sig := strings.TrimSpace(r.URL.Query().Get("sig"))

	if !sportsengine.VerifySportsProxySignature(s.sportsProxySecret(), upstreamURL, referer, expStr, sig) || !IsSafePublicIPTVURL(upstreamURL) {
		auth.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "invalid_iptv_stream_signature"})
		return
	}

	resp, err := doProxyIPTVUpstream(r.Context(), streamProxyClient, r.Method, upstreamURL, r.Header.Get("Range"), r.Header.Get("If-Range"))
	if err != nil {
		var uErr *url.Error
		if errors.As(err, &uErr) && uErr.Timeout() {
			auth.WriteJSON(w, http.StatusGatewayTimeout, map[string]any{"ok": false, "error": "upstream_iptv_timeout"})
			return
		}
		auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": "upstream_iptv_error"})
		return
	}
	defer resp.Body.Close()

	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	finalURL := upstreamURL
	if resp.Request != nil && resp.Request.URL != nil {
		finalURL = resp.Request.URL.String()
	}
	isHLS := strings.Contains(ct, "mpegurl") ||
		strings.Contains(strings.ToLower(upstreamURL), ".m3u8") ||
		strings.Contains(strings.ToLower(finalURL), ".m3u8")

	var bodyReader io.Reader = resp.Body
	if !isHLS && resp.StatusCode >= 200 && resp.StatusCode < 300 && r.Method != http.MethodHead {
		peek := make([]byte, 512)
		n, peekErr := io.ReadAtLeast(resp.Body, peek, 7)
		if n > 0 {
			peek = peek[:n]
			if bytes.HasPrefix(bytes.TrimSpace(peek), []byte("#EXTM3U")) {
				isHLS = true
			}
			bodyReader = io.MultiReader(bytes.NewReader(peek), resp.Body)
		} else if peekErr != nil && peekErr != io.EOF && peekErr != io.ErrUnexpectedEOF {
			auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": "upstream_read_error"})
			return
		}
	}

	if isHLS && resp.StatusCode >= 200 && resp.StatusCode < 300 && r.Method != http.MethodHead {
		rawPlaylist, rErr := io.ReadAll(io.LimitReader(bodyReader, 4*1024*1024))
		if rErr != nil {
			auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": "playlist_read_error"})
			return
		}
		rewritten := rewriteUserIPTVHLSPlaylist(string(rawPlaylist), finalURL, s.sportsProxySecret())
		w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, rewritten)
		return
	}

	for _, hdr := range streamProxyResponseHeaders {
		if val := resp.Header.Get(hdr); val != "" {
			w.Header().Set(hdr, val)
		}
	}
	if resp.StatusCode >= 400 {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Upstream-Status", strconv.Itoa(resp.StatusCode))
	}
	w.WriteHeader(resp.StatusCode)
	if r.Method != http.MethodHead {
		_, _ = io.Copy(w, bodyReader)
	}
}

type xtreamEpisodeRow struct {
	ID                 json.RawMessage `json:"id"`
	EpisodeNum         json.RawMessage `json:"episode_num"`
	Title              string          `json:"title"`
	ContainerExtension string          `json:"container_extension"`
	Info               struct {
		Plot        string `json:"plot"`
		Overview    string `json:"overview"`
		Description string `json:"description"`
	} `json:"info"`
}

// PickXtreamSeriesEpisode finds the requested season/episode ID + extension from Xtream get_series_info episodes map.
func PickXtreamSeriesEpisode(episodes map[string][]xtreamEpisodeRow, wantSeason, wantEpisode int) (epID int, ext string, ok bool) {
	if len(episodes) == 0 {
		return 0, "", false
	}
	seasonKey := strconv.Itoa(wantSeason)
	if list := episodes[seasonKey]; len(list) > 0 {
		for _, ep := range list {
			id := parseFlexInt(ep.ID)
			if id > 0 && parseFlexInt(ep.EpisodeNum) == wantEpisode {
				e := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(ep.ContainerExtension)), ".")
				if e == "" {
					e = "mp4"
				}
				return id, e, true
			}
		}
		for _, ep := range list {
			if id := parseFlexInt(ep.ID); id > 0 {
				e := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(ep.ContainerExtension)), ".")
				if e == "" {
					e = "mp4"
				}
				return id, e, true
			}
		}
	}
	keys := make([]string, 0, len(episodes))
	for k := range episodes {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		for _, ep := range episodes[k] {
			if id := parseFlexInt(ep.ID); id > 0 {
				e := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(ep.ContainerExtension)), ".")
				if e == "" {
					e = "mp4"
				}
				return id, e, true
			}
		}
	}
	return 0, "", false
}

func (s *Server) HandleXtreamSeriesPlayResolve(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}
	seriesID, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("seriesId")))
	season, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("season")))
	episode, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("episode")))
	if seriesID <= 0 {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_series_id"})
		return
	}
	if season <= 0 {
		season = 1
	}
	if episode <= 0 {
		episode = 1
	}

	var xHost, xUser, xPass string
	err := s.Pool.QueryRow(r.Context(), `
		SELECT xtream_host, xtream_username, xtream_password
		FROM user_iptv_sources
		WHERE user_id = $1::uuid AND source_kind = 'xtream' AND is_active = TRUE
		ORDER BY created_at DESC
		LIMIT 1
	`, claims.UserID).Scan(&xHost, &xUser, &xPass)
	if err != nil {
		auth.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "xtream_account_not_connected"})
		return
	}

	baseHost := normalizeXtreamBaseHost(xHost)
	infoURL := BuildXtreamPlayerAPIURL(baseHost, xUser, xPass, "get_series_info", "") + "&series_id=" + strconv.Itoa(seriesID)
	raw, err := fetchXtreamJSONBytes(r.Context(), infoURL, 8*1024*1024)
	if err != nil {
		auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	var payload struct {
		Episodes map[string][]xtreamEpisodeRow `json:"episodes"`
	}
	if json.Unmarshal(raw, &payload) != nil {
		auth.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": "invalid_xtream_series_info"})
		return
	}
	epID, ext, found := PickXtreamSeriesEpisode(payload.Episodes, season, episode)
	if !found {
		auth.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "xtream_episode_not_found"})
		return
	}

	streamURL := fmt.Sprintf("%s/series/%s/%s/%d.%s", baseHost, url.PathEscape(strings.TrimSpace(xUser)), url.PathEscape(strings.TrimSpace(xPass)), epID, url.PathEscape(ext))
	if !IsSafePublicIPTVURL(streamURL) {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_xtream_stream_url"})
		return
	}
	sourceType := "direct_url"
	if ext == "m3u8" {
		sourceType = "hls"
	}
	allowNativeDirect := r.URL.Query().Get("direct") == "1" || strings.Contains(strings.ToLower(r.UserAgent()), "streamos")
	isDirectHTTPSVod := sourceType == "direct_url" && strings.HasPrefix(strings.ToLower(streamURL), "https://")
	outURL := streamURL
	if !allowNativeDirect && !isDirectHTTPSVod {
		outURL = signUserIPTVProxyURL(s.sportsProxySecret(), streamURL)
	}
	if strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("format")), "json") {
		auth.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":         true,
			"streamUrl":  outURL,
			"sourceType": sourceType,
		})
		return
	}
	http.Redirect(w, r, outURL, http.StatusFound)
}

func searchViuCatalogFlexible(ctx context.Context, token, rawQuery string) []PrivateIPTVItemDTO {
	q := strings.TrimSpace(rawQuery)
	if q == "" || strings.TrimSpace(token) == "" {
		return nil
	}
	hits := SearchViuCatalog(ctx, token, q)
	if len(hits) > 0 {
		return hits
	}
	cleanQ, _ := metadata.CleanSearchTitleAndYear(q)
	if cleanQ != "" && !strings.EqualFold(cleanQ, q) {
		if hits = SearchViuCatalog(ctx, token, cleanQ); len(hits) > 0 {
			return hits
		}
	}
	baseQ := cleanQ
	if baseQ == "" {
		baseQ = q
	}
	noArticle := baseQ
	if len(noArticle) > 4 && strings.EqualFold(noArticle[:4], "the ") {
		noArticle = strings.TrimSpace(noArticle[4:])
	}
	if noArticle != "" && !strings.EqualFold(noArticle, q) && !strings.EqualFold(noArticle, cleanQ) {
		if hits = SearchViuCatalog(ctx, token, noArticle); len(hits) > 0 {
			return hits
		}
	}
	normFallback := metadata.NormalizeTitle(noArticle)
	if len(normFallback) >= 3 && !strings.EqualFold(normFallback, q) && !strings.EqualFold(normFallback, cleanQ) && !strings.EqualFold(normFallback, noArticle) {
		return SearchViuCatalog(ctx, token, normFallback)
	}
	return nil
}

func bestPrivateVODMatchForTitle(targetTitle, wantFormat string, pool []PrivateIPTVItemDTO) *PrivateIPTVItemDTO {
	cleanTarget, targetYear := metadata.CleanSearchTitleAndYear(targetTitle)
	if cleanTarget == "" {
		cleanTarget = strings.TrimSpace(targetTitle)
	}
	targetCanon := CanonicalIPTVTitleKey(cleanTarget)
	targetCanonNoThe := strings.TrimPrefix(targetCanon, "the")
	if targetCanon == "" {
		return nil
	}
	wantFmt := strings.ToLower(strings.TrimSpace(wantFormat))
	if wantFmt == "tv" || wantFmt == "show" {
		wantFmt = "series"
	}
	bestScore := -1
	var best *PrivateIPTVItemDTO
	for i := range pool {
		cand := &pool[i]
		if strings.EqualFold(cand.Kind, "live") {
			continue
		}
		cleanCand, candYear := metadata.CleanSearchTitleAndYear(cand.Name)
		if cleanCand == "" {
			cleanCand = strings.TrimSpace(cand.Name)
		}
		candCanon := CanonicalIPTVTitleKey(cleanCand)
		candCanonNoThe := strings.TrimPrefix(candCanon, "the")
		score := -1
		if candCanon == targetCanon || (len(targetCanonNoThe) >= 4 && candCanonNoThe == targetCanonNoThe) {
			score = 100
		}
		if score < 0 {
			continue
		}
		if targetYear > 0 && candYear > 0 {
			diff := targetYear - candYear
			if diff < 0 {
				diff = -diff
			}
			if diff > 1 {
				continue
			}
		}
		if wantFmt != "" && strings.EqualFold(cand.Format, wantFmt) {
			score += 15
		} else if wantFmt != "" && cand.Format != "" && !strings.EqualFold(cand.Format, wantFmt) {
			continue
		}
		if strings.EqualFold(cand.Provider, "viu") {
			score += 5
		}
		if score > bestScore {
			bestScore = score
			best = cand
		}
	}
	return best
}

func (s *Server) resolveUserPrivateVODMatch(
	ctx context.Context,
	userID string,
	title string,
	format string,
	allowNativeDirect bool,
) (*PrivateIPTVItemDTO, bool) {
	title = strings.TrimSpace(title)
	if userID == "" || title == "" || metadata.IsSyntheticPlaceholderTitle(title) {
		return nil, false
	}
	normFmt := strings.ToLower(strings.TrimSpace(format))
	if normFmt == "tv" || normFmt == "show" {
		normFmt = "series"
	}

	if _, allVod, err := s.buildFullUserIPTVIndex(ctx, userID, allowNativeDirect); err == nil {
		if hit := bestPrivateVODMatchForTitle(title, normFmt, allVod); hit != nil {
			copyItem := *hit
			return &copyItem, true
		}
	}

	savedRows, _ := s.loadUserSavedIPTVRows(ctx, userID)
	var viuRows []savedIPTVRow
	var sigParts []string
	for _, row := range savedRows {
		if strings.EqualFold(row.kind, "viu") && strings.TrimSpace(row.m3uURL) != "" {
			sigParts = append(sigParts, row.id)
			viuRows = append(viuRows, row)
		}
	}
	if len(viuRows) == 0 {
		return nil, false
	}

	sourceSig := strings.Join(sigParts, ",")
	if len(sourceSig) > 32 {
		sourceSig = fmt.Sprintf("n%d_%s", len(sigParts), sourceSig[:24])
	}
	cacheKey := fmt.Sprintf("user:iptv:resolve:v1:%s:%s:%s:%s", userID, sourceSig, CanonicalIPTVTitleKey(title), normFmt)
	if s.Cache != nil {
		if raw, ok := s.Cache.Get(ctx, cacheKey); ok && raw != "" {
			if raw == "__miss__" {
				return nil, false
			}
			var cached PrivateIPTVItemDTO
			if json.Unmarshal([]byte(raw), &cached) == nil && cached.ID != "" {
				return &cached, true
			}
		}
	}

	resolveCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var candidatePool []PrivateIPTVItemDTO
	for _, row := range viuRows {
		hits := searchViuCatalogFlexible(resolveCtx, row.m3uURL, title)
		for _, h := range hits {
			if !strings.EqualFold(h.Kind, "live") {
				candidatePool = append(candidatePool, h)
			}
		}
	}
	if best := bestPrivateVODMatchForTitle(title, normFmt, candidatePool); best != nil {
		_, consolidated := ConsolidatePrivateItemsWithLimit(nil, []PrivateIPTVItemDTO{*best}, s.sportsProxySecret(), allowNativeDirect, 0, 1)
		if len(consolidated) > 0 {
			c := consolidated[0]
			if s.Cache != nil {
				if b, mErr := json.Marshal(c); mErr == nil {
					s.Cache.Set(ctx, cacheKey, string(b), 12*time.Hour)
				}
			}
			s.cacheUserIPTVItems(ctx, userID, []PrivateIPTVItemDTO{c})
			return &c, true
		}
	}
	if s.Cache != nil {
		s.Cache.Set(ctx, cacheKey, "__miss__", 15*time.Minute)
	}
	return nil, false
}

type resolveTitleReqItem struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Format string `json:"format"`
}

func (s *Server) HandleUserIPTVResolveTitles(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		auth.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unauthorized"})
		return
	}
	var req struct {
		Items []resolveTitleReqItem `json:"items"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256*1024)).Decode(&req); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid_request"})
		return
	}
	if len(req.Items) > 60 {
		req.Items = req.Items[:60]
	}
	resolved := make(map[string]PrivateIPTVItemDTO)
	unmatchedIDs := make([]string, 0)
	if len(req.Items) == 0 {
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "resolved": resolved, "unmatchedIds": unmatchedIDs})
		return
	}

	allowNativeDirect := r.URL.Query().Get("direct") == "1" || strings.Contains(strings.ToLower(r.UserAgent()), "streamos")
	_, allVod, err := s.buildFullUserIPTVIndex(r.Context(), claims.UserID, allowNativeDirect)
	if err != nil {
		auth.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	savedRows, _ := s.loadUserSavedIPTVRows(r.Context(), claims.UserID)
	var viuRows []savedIPTVRow
	var sigParts []string
	for _, row := range savedRows {
		if strings.EqualFold(row.kind, "viu") && strings.TrimSpace(row.m3uURL) != "" {
			sigParts = append(sigParts, row.id)
			viuRows = append(viuRows, row)
		} else if len(allVod) > 0 {
			sigParts = append(sigParts, row.id)
		}
	}
	sourceSig := strings.Join(sigParts, ",")
	if len(sourceSig) > 32 {
		sourceSig = fmt.Sprintf("n%d_%s", len(sigParts), sourceSig[:24])
	}

	pendingViu := make([]resolveTitleReqItem, 0)
	for _, item := range req.Items {
		item.ID = strings.TrimSpace(item.ID)
		item.Title = strings.TrimSpace(item.Title)
		item.Format = strings.ToLower(strings.TrimSpace(item.Format))
		if item.ID == "" || item.Title == "" || metadata.IsSyntheticPlaceholderTitle(item.Title) {
			continue
		}
		if hit := bestPrivateVODMatchForTitle(item.Title, item.Format, allVod); hit != nil {
			resolved[item.ID] = *hit
			continue
		}
		if len(viuRows) == 0 {
			unmatchedIDs = append(unmatchedIDs, item.ID)
			continue
		}
		cacheKey := fmt.Sprintf("user:iptv:resolve:v1:%s:%s:%s:%s", claims.UserID, sourceSig, CanonicalIPTVTitleKey(item.Title), item.Format)
		if s.Cache != nil {
			if raw, ok := s.Cache.Get(r.Context(), cacheKey); ok && raw != "" {
				if raw == "__miss__" {
					unmatchedIDs = append(unmatchedIDs, item.ID)
					continue
				}
				var cached PrivateIPTVItemDTO
				if json.Unmarshal([]byte(raw), &cached) == nil && cached.ID != "" {
					resolved[item.ID] = cached
					continue
				}
			}
		}
		pendingViu = append(pendingViu, item)
	}

	if len(pendingViu) > 0 && len(viuRows) > 0 {
		resolveCtx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
		defer cancel()
		var mu sync.Mutex
		var wg sync.WaitGroup
		jobs := make(chan resolveTitleReqItem, len(pendingViu))
		for _, it := range pendingViu {
			jobs <- it
		}
		close(jobs)

		workers := 6
		if len(pendingViu) < workers {
			workers = len(pendingViu)
		}
		for wIdx := 0; wIdx < workers; wIdx++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for it := range jobs {
					if resolveCtx.Err() != nil {
						continue
					}
					var candidatePool []PrivateIPTVItemDTO
					for _, row := range viuRows {
						hits := searchViuCatalogFlexible(resolveCtx, row.m3uURL, it.Title)
						for _, h := range hits {
							if !strings.EqualFold(h.Kind, "live") {
								candidatePool = append(candidatePool, h)
							}
						}
					}
					var matchedCopy *PrivateIPTVItemDTO
					if best := bestPrivateVODMatchForTitle(it.Title, it.Format, candidatePool); best != nil {
						_, consolidated := ConsolidatePrivateItemsWithLimit(nil, []PrivateIPTVItemDTO{*best}, s.sportsProxySecret(), allowNativeDirect, 0, 1)
						if len(consolidated) > 0 {
							c := consolidated[0]
							matchedCopy = &c
						}
					}
					cacheKey := fmt.Sprintf("user:iptv:resolve:v1:%s:%s:%s:%s", claims.UserID, sourceSig, CanonicalIPTVTitleKey(it.Title), it.Format)
					mu.Lock()
					if matchedCopy != nil {
						resolved[it.ID] = *matchedCopy
						if s.Cache != nil {
							if b, mErr := json.Marshal(*matchedCopy); mErr == nil {
								s.Cache.Set(resolveCtx, cacheKey, string(b), 12*time.Hour)
							}
						}
					} else {
						unmatchedIDs = append(unmatchedIDs, it.ID)
						if s.Cache != nil {
							s.Cache.Set(resolveCtx, cacheKey, "__miss__", 15*time.Minute)
						}
					}
					mu.Unlock()
				}
			}()
		}
		wg.Wait()
	}

	if len(resolved) > 0 {
		toCache := make([]PrivateIPTVItemDTO, 0, len(resolved))
		for _, dto := range resolved {
			toCache = append(toCache, dto)
		}
		s.cacheUserIPTVItems(r.Context(), claims.UserID, toCache)
	}

	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"resolved":     resolved,
		"unmatchedIds": unmatchedIDs,
	})
}

func refreshViuEPGSlotsAt(slots []iptv.EPGSlotDTO, now time.Time) []iptv.EPGSlotDTO {
	if len(slots) == 0 {
		return nil
	}
	cutoffPast := now.Add(-10 * time.Minute)
	refreshed := make([]iptv.EPGSlotDTO, 0, len(slots))
	for _, sl := range slots {
		st, errS := time.Parse(time.RFC3339, sl.StartTime)
		et, errE := time.Parse(time.RFC3339, sl.EndTime)
		if errS != nil {
			refreshed = append(refreshed, sl)
			continue
		}
		if errE != nil || !et.After(st) {
			et = st.Add(1 * time.Hour)
		}
		if !et.After(cutoffPast) {
			continue
		}
		refreshed = append(refreshed, iptv.BuildEPGSlotFromProgram(
			sl.ID,
			sl.Title,
			sl.Description,
			sl.Category,
			sl.Backdrop,
			sl.Category,
			sl.Backdrop,
			firstNonEmptyString(sl.Ambient, "rgba(56, 102, 184, 0.28)"),
			st,
			et,
			now,
		))
	}
	return iptv.NormalizeNonOverlappingSlots(refreshed)
}

func matchLiveChannelAgainstQuery(ch PrivateIPTVItemDTO, lowQ, normQ, normChQ string, queryTokens []string) string {
	extra := strings.TrimSpace(ch.NowPlaying + " " + ch.NowDescription + " " + ch.Tags)
	if matchesSearchQueryStrict(ch.Name, ch.GroupTitle, extra, lowQ, normQ, normChQ, queryTokens) {
		return firstNonEmptyString(ch.NowPlaying, ch.Name)
	}
	for _, sl := range ch.EPGSlots {
		if matchesSearchQueryStrict(sl.Title, sl.Category, sl.Description, lowQ, normQ, normChQ, queryTokens) {
			if sl.IsLiveNow {
				return sl.Title
			}
			if st, err := time.Parse(time.RFC3339, sl.StartTime); err == nil {
				return fmt.Sprintf("%s (%s UTC)", sl.Title, st.UTC().Format("15:04"))
			}
			return sl.Title
		}
	}
	return ""
}

// MatchFixtureToPrivateChannels returns active live channels carrying the fixture (Viu channels first),
// matching EPG text (current_show/schedule) -> per-match BroadcasterKeys -> competition fallback keys.
func MatchFixtureToPrivateChannels(fx sportsengine.MatchFixture, channels []PrivateIPTVItemDTO) []PrivateIPTVItemDTO {
	if len(channels) == 0 {
		return nil
	}
	broadcasterKeys := fx.BroadcasterKeys
	if len(broadcasterKeys) == 0 {
		broadcasterKeys = sportsengine.PreferredBroadcasterKeysForCompetition(fx.Competition)
	}
	keySet := make(map[string]bool, len(broadcasterKeys))
	for _, k := range broadcasterKeys {
		if nk := CanonicalChannelKey(k); nk != "" {
			keySet[nk] = true
		}
	}
	homeLow := strings.ToLower(strings.TrimSpace(fx.HomeTeam))
	awayLow := strings.ToLower(strings.TrimSpace(fx.AwayTeam))
	titleLow := strings.ToLower(strings.TrimSpace(fx.Title))

	type scoredMatch struct {
		ch    PrivateIPTVItemDTO
		score int
	}
	matches := make([]scoredMatch, 0, 8)
	seenFamily := make(map[string]bool)

	for _, ch := range channels {
		score := 0
		if strings.EqualFold(ch.Provider, "viu") {
			score += 220
		} else if ch.Provider != "" && !strings.EqualFold(ch.Provider, "free") {
			score += 180
		}
		if ch.Tracked {
			score += 20
		}
		// 1. Direct team/match mention in channel name, current_show, or EPG slots
		hay := strings.ToLower(ch.Name + " " + ch.NowPlaying + " " + ch.NowDescription)
		for _, sl := range ch.EPGSlots {
			hay += " " + strings.ToLower(sl.Title)
		}
		if (homeLow != "" && strings.Contains(hay, homeLow)) || (awayLow != "" && strings.Contains(hay, awayLow)) || (titleLow != "" && strings.Contains(hay, titleLow)) {
			score += 120
		}

		// 2. Broadcaster key match against canonical channel key / family / tracked hint
		ckey := CanonicalChannelKey(ch.Name)
		famKey, _, _ := ClassifyChannelFamily(ch.Name)
		matchedKey := keySet[ckey]
		if !matchedKey && famKey != "" {
			famClean := strings.TrimPrefix(famKey, "news:")
			if idx := strings.LastIndex(famClean, ":"); idx >= 0 {
				famClean = famClean[idx+1:]
			}
			matchedKey = keySet[CanonicalChannelKey(famClean)]
		}
		if !matchedKey {
			for k := range keySet {
				if len(k) >= 4 && (strings.HasPrefix(ckey, k) || strings.HasPrefix(k, ckey)) {
					matchedKey = true
					break
				}
			}
		}
		if matchedKey {
			genre := iptv.ChannelExpectedGenre(ch.Name, ch.GroupTitle, ch.TrackGroup)
			if genre == "sports" || genre == "general" {
				score += 80
			}
		}

		if score < 120 && !(matchedKey && score >= 80) {
			continue
		}
		dedupKey := famKey
		if dedupKey == "" {
			dedupKey = ckey
		}
		if dedupKey == "" {
			dedupKey = ch.ID
		}
		if seenFamily[dedupKey] {
			continue
		}
		seenFamily[dedupKey] = true
		matches = append(matches, scoredMatch{ch: ch, score: score})
	}

	sort.SliceStable(matches, func(i, j int) bool {
		if matches[i].score != matches[j].score {
			return matches[i].score > matches[j].score
		}
		return matches[i].ch.PopularityScore > matches[j].ch.PopularityScore
	})
	limit := len(matches)
	if limit > 5 {
		limit = 5
	}
	out := make([]PrivateIPTVItemDTO, 0, limit)
	for i := 0; i < limit; i++ {
		out = append(out, matches[i].ch)
	}
	return out
}

// MatchFixtureToBroadcastChannels converts matched private/public channels into compact MatchedBroadcastChannel cards for MatchFixture responses.
func MatchFixtureToBroadcastChannels(fx sportsengine.MatchFixture, channels []PrivateIPTVItemDTO) []sportsengine.MatchedBroadcastChannel {
	matched := MatchFixtureToPrivateChannels(fx, channels)
	if len(matched) == 0 {
		return nil
	}
	out := make([]sportsengine.MatchedBroadcastChannel, 0, len(matched))
	for _, ch := range matched {
		mirrors := make([]sportsengine.BroadcastMirror, 0, len(ch.Mirrors))
		for _, m := range ch.Mirrors {
			mirrors = append(mirrors, sportsengine.BroadcastMirror{
				Label:      m.Label,
				StreamURL:  m.StreamURL,
				SourceType: m.SourceType,
				Quality:    m.Quality,
				Provider:   m.Provider,
			})
		}
		out = append(out, sportsengine.MatchedBroadcastChannel{
			ChannelID:   ch.ID,
			ChannelName: ch.Name,
			Provider:    ch.Provider,
			LogoURL:     ch.LogoURL,
			StreamURL:   ch.StreamURL,
			SourceType:  ch.SourceType,
			Mirrors:     mirrors,
		})
	}
	return out
}
