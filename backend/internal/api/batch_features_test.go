package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"streamflix-api/internal/cache"
	"streamflix-api/internal/iptv"
	"streamflix-api/migrations"
)

func TestParseAniSkipResponseFiltersAndSortsOPED(t *testing.T) {
	raw := `{
		"found": true,
		"results": [
			{"skipType": "ed", "interval": {"startTime": 1310.5, "endTime": 1400.0}},
			{"skipType": "op", "interval": {"startTime": 85.0, "endTime": 175.0}},
			{"skipType": "recap", "interval": {"startTime": 10.0, "endTime": 40.0}},
			{"skipType": "op", "interval": {"startTime": 5.0, "endTime": 7.0}}
		]
	}`
	intervals := ParseAniSkipResponse(raw)
	if len(intervals) != 2 {
		t.Fatalf("expected 2 intervals (op & ed), got %d: %+v", len(intervals), intervals)
	}
	if intervals[0].Type != "op" || intervals[0].Label != "Skip Intro" || intervals[0].StartTime != 85.0 {
		t.Fatalf("unexpected first interval: %+v", intervals[0])
	}
	if intervals[1].Type != "ed" || intervals[1].Label != "Skip Outro" || intervals[1].EndTime != 1400.0 {
		t.Fatalf("unexpected second interval: %+v", intervals[1])
	}
}

func TestBuildXtreamAndClassifyPrivateIPTV(t *testing.T) {
	urlStr := BuildXtreamM3UURL("http://cf.business-cloud-8.ru/", "1e5ac5a7431c", "025eebaab3")
	if urlStr != "http://cf.business-cloud-8.ru/get.php?output=ts&password=025eebaab3&type=m3u_plus&username=1e5ac5a7431c" {
		t.Fatalf("unexpected BuildXtreamM3UURL: %q", urlStr)
	}
	if !IsSafePublicIPTVURL(urlStr) {
		t.Fatalf("expected public Xtream URL safe")
	}
	for _, unsafe := range []string{"http://127.0.0.1/live.m3u", "http://192.168.1.50/a.m3u", "http://localhost:8080/m3u", "file:///etc/passwd"} {
		if IsSafePublicIPTVURL(unsafe) {
			t.Fatalf("expected SSRF/local URL blocked: %q", unsafe)
		}
	}

	entries := []iptv.ChannelEntry{
		{ID: "ch_1", Name: "Sky Sports EPL", GroupTitle: "UK Sports", StreamURL: "http://example.com/live/u/p/101.ts"},
		{ID: "ch_2", Name: "Inception (2010)", GroupTitle: "VOD Movies", StreamURL: "http://example.com/movie/u/p/202.mp4"},
		{ID: "ch_3", Name: "Breaking Bad S01E01", GroupTitle: "Series", StreamURL: "http://example.com/series/u/p/303.mkv"},
	}
	live, vod := ClassifyPrivateIPTVEntries(entries)
	if len(live) != 1 || live[0].ID != "iptv_ch_1" || live[0].SourceType != "hls" {
		t.Fatalf("unexpected live classification: %+v", live)
	}
	if len(vod) != 2 || vod[0].ID != "iptv_vod_2" || vod[0].SourceType != "direct_url" {
		t.Fatalf("unexpected vod classification: %+v", vod)
	}
}

func TestBuildFFmpegABRArgsContainsMultiBitrateLadder(t *testing.T) {
	args := BuildFFmpegABRArgs("http://127.0.0.1:8080/api/v1/sports/proxy?test=1", "/tmp/abr/sess1")
	joined := strings.Join(args, " ")
	for _, mustContain := range []string{"360", "720", "1080", "800k", "2200k", "4500k", "master.m3u8", "libx264"} {
		if !strings.Contains(joined, mustContain) {
			t.Fatalf("expected %q in ffmpeg args: %s", mustContain, joined)
		}
	}
}

func TestParseXtreamCredentialsFromM3UURL(t *testing.T) {
	host, user, pass, ok := ParseXtreamCredentialsFromM3UURL("http://cf.business-cloud-8.ru/get.php?username=1e5ac5a7431c&password=025eebaab3&type=m3u_plus&output=ts")
	if !ok {
		t.Fatalf("expected SkyCast get.php URL to parse into Xtream credentials")
	}
	if host != "http://cf.business-cloud-8.ru" || user != "1e5ac5a7431c" || pass != "025eebaab3" {
		t.Fatalf("unexpected parsed Xtream values: host=%q user=%q pass=%q", host, user, pass)
	}
	if _, _, _, ok := ParseXtreamCredentialsFromM3UURL("http://127.0.0.1/get.php?username=a&password=b"); ok {
		t.Fatalf("expected loopback get.php URL rejected by SSRF guard")
	}
	if _, _, _, ok := ParseXtreamCredentialsFromM3UURL("https://example.com/playlist.m3u"); ok {
		t.Fatalf("expected plain .m3u URL not mistaken for Xtream get.php")
	}
}

func TestSelectCuratedXtreamCategoriesFiltersAdultAndPrioritizesEnglish(t *testing.T) {
	cats := []xtreamCategory{
		{CategoryID: "1", CategoryName: "XXX Adult 18+"},
		{CategoryID: "2", CategoryName: "FR| GENERAL"},
		{CategoryID: "3", CategoryName: "UK| SPORT 4K"},
		{CategoryID: "4", CategoryName: "EPL PREMIER LEAGUE"},
	}
	selected := SelectCuratedXtreamCategories(cats, false, 6)
	if len(selected) != 2 {
		t.Fatalf("expected 2 prioritized English/Sport categories, got %d: %+v", len(selected), selected)
	}
	if selected[0].CategoryID != "3" || selected[1].CategoryID != "4" {
		t.Fatalf("unexpected selected categories: %+v", selected)
	}
}

func TestBuildViuEndpointsAndResolveBestLink(t *testing.T) {
	if got := BuildViuEndpoint("live", 42, 0, 0, "tok123"); got != "https://api.viu.rs/api/4/live-tv/links/42/tok123" {
		t.Fatalf("unexpected Viu live URL: %q", got)
	}
	if got := BuildViuEndpoint("movie", 99, 0, 0, "tok123"); got != "https://api.viu.rs/api/4/movie/links/99/tok123" {
		t.Fatalf("unexpected Viu movie URL: %q", got)
	}
	if got := BuildViuEndpoint("series", 77, 2, 5, "tok123"); got != "https://api.viu.rs/api/4/series/links/77/2/5/tok123" {
		t.Fatalf("unexpected Viu series URL: %q", got)
	}
	u, st := PickBestViuVideoLink("", "https://cdn.viu.rs/v/uhd.m3u8", "https://cdn.viu.rs/v/sd.mp4")
	if u != "https://cdn.viu.rs/v/uhd.m3u8" || st != "hls" {
		t.Fatalf("unexpected PickBestViuVideoLink: url=%q type=%q", u, st)
	}
	u2, st2 := PickBestViuVideoLink("https://cdn.viu.rs/v/hd.mp4", "", "https://cdn.viu.rs/v/sd.mp4")
	if u2 != "https://cdn.viu.rs/v/hd.mp4" || st2 != "direct_url" {
		t.Fatalf("unexpected PickBestViuVideoLink MP4: url=%q type=%q", u2, st2)
	}

	if tok, err := parseViuAuthResponse([]byte(`{"error":"0","token":"abc123"}`)); err != nil || tok != "abc123" {
		t.Fatalf("expected string error \"0\" to succeed, got tok=%q err=%v", tok, err)
	}
	if tok, err := parseViuAuthResponse([]byte(`{"error":0,"token":"xyz789"}`)); err != nil || tok != "xyz789" {
		t.Fatalf("expected int error 0 to succeed, got tok=%q err=%v", tok, err)
	}
	if _, err := parseViuAuthResponse([]byte(`{"error":"1","message":"It appears this login information is not the correct one."}`)); err == nil || !strings.Contains(err.Error(), "login information") {
		t.Fatalf("expected string error \"1\" to surface message, got err=%v", err)
	}
}

func TestPickXtreamSeriesEpisode(t *testing.T) {
	episodes := map[string][]xtreamEpisodeRow{
		"1": {
			{ID: json.RawMessage(`"2260636"`), EpisodeNum: json.RawMessage(`1`), ContainerExtension: "mkv"},
			{ID: json.RawMessage(`2260637`), EpisodeNum: json.RawMessage(`2`), ContainerExtension: "mp4"},
		},
		"2": {
			{ID: json.RawMessage(`2260700`), EpisodeNum: json.RawMessage(`1`), ContainerExtension: "m3u8"},
		},
	}
	id, ext, ok := PickXtreamSeriesEpisode(episodes, 1, 2)
	if !ok || id != 2260637 || ext != "mp4" {
		t.Fatalf("unexpected exact episode pick: id=%d ext=%q ok=%v", id, ext, ok)
	}
	id2, ext2, ok2 := PickXtreamSeriesEpisode(episodes, 3, 1)
	if !ok2 || id2 != 2260636 || ext2 != "mkv" {
		t.Fatalf("unexpected fallback pick: id=%d ext=%q ok=%v", id2, ext2, ok2)
	}
}

func TestInviteExpiryAndEmailBinding(t *testing.T) {
	now := time.Date(2026, 12, 12, 12, 0, 0, 0, time.UTC)
	validExp := now.Add(7 * 24 * time.Hour)
	if err := ValidateInviteMatch("friend@example.com", "Friend@Example.com", "pending", validExp, now); err != nil {
		t.Fatalf("expected valid case-insensitive invite match, got %v", err)
	}
	if err := ValidateInviteMatch("friend@example.com", "other@example.com", "pending", validExp, now); err == nil {
		t.Fatalf("expected different email to fail email-bound invite check")
	}
	expiredAt := now.Add(-time.Minute)
	if st := ComputeInviteEffectiveStatus("pending", expiredAt, now); st != "expired" {
		t.Fatalf("expected pending past deadline to be expired, got %q", st)
	}
	if err := ValidateInviteMatch("friend@example.com", "friend@example.com", "pending", expiredAt, now); err == nil {
		t.Fatalf("expected expired invite to fail validation")
	}
	if u := BuildInviteURL("https://streamos.urbandevicecare.co.uk/", "tok123"); u != "https://streamos.urbandevicecare.co.uk/account?invite=tok123" {
		t.Fatalf("unexpected BuildInviteURL: %q", u)
	}
}

func TestIsTransientSweepErrorSkipsTimeouts(t *testing.T) {
	if !IsTransientSweepError(context.DeadlineExceeded, nil) {
		t.Fatalf("expected context.DeadlineExceeded to be treated as transient")
	}
	if !IsTransientSweepError(nil, context.Canceled) {
		t.Fatalf("expected context.Canceled to be treated as transient")
	}
	if !IsTransientSweepError(nil, errors.New("upstream returned HTTP 429 Too Many Requests")) {
		t.Fatalf("expected HTTP 429 rate limit to be treated as transient")
	}
	if IsTransientSweepError(nil, errors.New("no playable stream found for episode")) {
		t.Fatalf("expected explicit unplayable error not to be treated as transient timeout")
	}
}

func TestConsolidateAndPrioritizePrivateItemsDeduplicates(t *testing.T) {
	if CanonicalIPTVTitleKey("Spider-Man") != "spiderman" ||
		CanonicalIPTVTitleKey("Spider Man 4K") != "spiderman" ||
		CanonicalIPTVTitleKey("IR - Spider-Man (2021)") != "spiderman" {
		t.Fatalf("expected all Spiderman variants to canonicalize to spiderman")
	}
	if CanonicalIPTVTitleKey("Spider-Man 2 4K") != "spiderman2" {
		t.Fatalf("expected sequel number preserved: %q", CanonicalIPTVTitleKey("Spider-Man 2 4K"))
	}

	rawLive := []PrivateIPTVItemDTO{
		{ID: "iptv_ch_1", Name: "Entertainment Plus", GroupTitle: "Entertainment", StreamURL: "http://sky.example/live/1.m3u8", SourceType: "hls", Kind: "live", Provider: "xtream", PopularityScore: 40},
		{ID: "iptv_ch_2", Name: "Sky Sports Main Event", GroupTitle: "Sports", StreamURL: "http://sky.example/live/2.m3u8", SourceType: "hls", Kind: "live", Provider: "xtream", PopularityScore: 105},
		{ID: "viu_ch_2", Name: "Sky Sports Main Event HD", GroupTitle: "Sports", StreamURL: "/api/v1/user/viu/play?kind=live&code=2", SourceType: "hls", Kind: "live", Provider: "viu", PopularityScore: 105},
	}
	rawVod := []PrivateIPTVItemDTO{
		{ID: "iptv_vod_xt_99", Name: "4K - Spider-Man (2021)", GroupTitle: "Top Movies", StreamURL: "http://sky.example/movie/99.mkv", SourceType: "direct_url", Kind: "vod", Format: "movie", Provider: "xtream"},
		{ID: "viu_movie_10", Name: "Spiderman 4K", GroupTitle: "Viu", StreamURL: "/api/v1/user/viu/play?kind=movie&code=10", SourceType: "direct_url", Kind: "vod", Format: "movie", Provider: "viu"},
		{ID: "viu_movie_11", Name: "Spider Man", GroupTitle: "Viu", StreamURL: "/api/v1/user/viu/play?kind=movie&code=11", SourceType: "direct_url", Kind: "vod", Format: "movie", Provider: "viu"},
	}

	live, vod := ConsolidateAndPrioritizePrivateItems(rawLive, rawVod, "secret", false)
	if len(vod) != 1 {
		t.Fatalf("expected 1 consolidated VOD movie, got %d", len(vod))
	}
	if len(vod[0].Mirrors) != 3 {
		t.Fatalf("expected 3 server mirrors (Viu, Viu 4K, SkyCast), got %d: %+v", len(vod[0].Mirrors), vod[0].Mirrors)
	}
	if vod[0].Mirrors[0].Label != "Viu" || vod[0].Mirrors[2].Label != "SkyCast 4K" {
		t.Fatalf("expected Viu first and SkyCast last, got %+v", vod[0].Mirrors)
	}
	if len(live) != 2 || live[0].ID != "viu_ch_2" || len(live[0].Mirrors) != 2 {
		t.Fatalf("expected Viu popular sports channel first with 2 mirrors, got %+v", live)
	}
}

func TestSelectUpstreamIPTVUserAgent(t *testing.T) {
	if ua := selectUpstreamIPTVUserAgent("https://eu4-l.rougecdn.com/live/viu-56340/tok/8798.m3u8"); ua != viuUserAgent {
		t.Fatalf("expected Viu user-agent for rougecdn/viu CDN, got %q", ua)
	}
	if ua := selectUpstreamIPTVUserAgent("http://cf.business-cloud-8.ru/live/u/p/123.m3u8"); !strings.Contains(ua, "VLC/") {
		t.Fatalf("expected VLC user-agent for generic Xtream host, got %q", ua)
	}
}

func TestConsolidatePrivateItemsWithLimitSupportsFullCatalogAndAvoidsDoubleSign(t *testing.T) {
	rawVod := make([]PrivateIPTVItemDTO, 0, 550)
	for i := 0; i < 550; i++ {
		rawVod = append(rawVod, PrivateIPTVItemDTO{
			ID:         fmt.Sprintf("iptv_vod_xt_%d", i+1),
			Name:       fmt.Sprintf("Unique Title %d", i+1),
			GroupTitle: "All Movies",
			StreamURL:  fmt.Sprintf("http://sky.example/movie/u/p/%d.mp4", i+1),
			SourceType: "direct_url",
			Kind:       "vod",
			Format:     "movie",
			Provider:   "xtream",
		})
	}
	_, capped := ConsolidateAndPrioritizePrivateItems(nil, rawVod, "secret", false)
	if len(capped) != 500 {
		t.Fatalf("expected curated playlist capped at 500, got %d", len(capped))
	}
	_, unlimited := ConsolidatePrivateItemsWithLimit(nil, rawVod, "secret", false, 0, 0)
	if len(unlimited) != 550 {
		t.Fatalf("expected full index unlimited (550 items), got %d", len(unlimited))
	}

	alreadySigned := "/api/v1/user/iptv/stream?exp=123&sig=abc&url=http%3A%2F%2Fexample.com%2Fa.m3u8"
	if got := formatPrivateStreamURL(PrivateIPTVItemDTO{StreamURL: alreadySigned}, "secret", false); got != alreadySigned {
		t.Fatalf("expected already-signed stream URL not to be double-wrapped, got %q", got)
	}

	found := findPrivateItemByID(unlimited, "iptv_vod_xt_549")
	if found == nil || found.Name != "Unique Title 549" {
		t.Fatalf("expected findPrivateItemByID to locate tail item beyond 500, got %+v", found)
	}
}

func TestDoProxyIPTVUpstreamRetries511WithAlternateUserAgent(t *testing.T) {
	var seenUAs []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ua := r.Header.Get("User-Agent")
		seenUAs = append(seenUAs, ua)
		if strings.Contains(ua, "VLC/") {
			w.WriteHeader(http.StatusNetworkAuthenticationRequired)
			return
		}
		w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("#EXTM3U\n#EXTINF:4,\nseg.ts\n"))
	}))
	defer srv.Close()

	resp, err := doProxyIPTVUpstream(context.Background(), srv.Client(), http.MethodGet, srv.URL+"/live/u/p/1544247.m3u8", "", "")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 OK after 511 fallback UA retry, got %d", resp.StatusCode)
	}
	if len(seenUAs) != 2 || !strings.Contains(seenUAs[0], "VLC/") || seenUAs[1] != "okhttp/4.9.3" {
		t.Fatalf("expected VLC then okhttp/4.9.3 retry sequence, got %v", seenUAs)
	}
}

func TestHandleImageProxyReturnsFallbackPNGOnUnsafeOrMissingImage(t *testing.T) {
	s := &Server{}
	req := httptest.NewRequest(http.MethodGet, "/api/v1/image/proxy?url=http%3A%2F%2F127.0.0.1%2Fsecret.png", nil)
	rec := httptest.NewRecorder()
	s.HandleImageProxy(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 fallback PNG on unsafe image URL, got %d", rec.Code)
	}
	if rec.Header().Get("Content-Type") != "image/png" || rec.Header().Get("X-Image-Fallback") != "1" {
		t.Fatalf("expected image/png with X-Image-Fallback=1, got ct=%q fb=%q", rec.Header().Get("Content-Type"), rec.Header().Get("X-Image-Fallback"))
	}
}

func TestParseTheIntroDBResponseAndSkipTimesAndEpisodeEndpoint(t *testing.T) {
	idbRaw := `{
		"intro": [{"start_ms": 15000, "end_ms": 75000}],
		"recap": [{"start_ms": null, "end_ms": 14000}],
		"credits": [{"start_ms": 1380000, "end_ms": 1440000}]
	}`
	parsed := ParseTheIntroDBResponse(idbRaw)
	if len(parsed) != 3 {
		t.Fatalf("expected 3 IntroDB intervals (recap, op, ed), got %d: %+v", len(parsed), parsed)
	}
	if parsed[0].Type != "recap" || parsed[0].StartTime != 0 || parsed[0].EndTime != 14 {
		t.Fatalf("unexpected recap interval: %+v", parsed[0])
	}
	if parsed[1].Type != "op" || parsed[1].Label != "Skip Intro" || parsed[1].StartTime != 15 {
		t.Fatalf("unexpected intro interval: %+v", parsed[1])
	}
	if parsed[2].Type != "ed" || parsed[2].Label != "Skip Outro" || parsed[2].StartTime != 1380 {
		t.Fatalf("unexpected credits interval: %+v", parsed[2])
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasPrefix(r.URL.Path, "/skip-times/"):
			_, _ = w.Write([]byte(`{"found": false, "results": []}`))
		case strings.HasPrefix(r.URL.Path, "/media"):
			_, _ = w.Write([]byte(`{"intro":[{"start_ms": 10000, "end_ms": 55000}]}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	origAni, origIDB := aniSkipAPIBase, theIntroDBAPIBase
	aniSkipAPIBase = srv.URL
	theIntroDBAPIBase = srv.URL
	defer func() {
		aniSkipAPIBase = origAni
		theIntroDBAPIBase = origIDB
	}()

	s := &Server{}
	req := httptest.NewRequest(http.MethodGet, "/api/v1/anime/skip-times?tmdbId=76075&season=2&episode=1", nil)
	rec := httptest.NewRecorder()
	s.HandleAnimeSkipTimes(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 from HandleAnimeSkipTimes, got %d", rec.Code)
	}
	var resp struct {
		OK        bool              `json:"ok"`
		Intervals []SkipIntervalDTO `json:"intervals"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil || !resp.OK || len(resp.Intervals) != 1 || resp.Intervals[0].Label != "Skip Intro" {
		t.Fatalf("expected TheIntroDB fallback Skip Intro interval, got %s (err=%v)", rec.Body.String(), err)
	}
}

func TestFilterPopularChannelVariantsAndOnlineEPGAttachment(t *testing.T) {
	now := time.Now().UTC()
	iptv.StorePopularOnlineEPGForTest("ABC", []struct {
		Title, Description, Category, IconURL string
		StartTime, EndTime                    time.Time
	}{
		{
			Title:       "Local News: Special Edition",
			Description: "Evening news broadcast.",
			Category:    "News",
			IconURL:     "https://img.example/abc-news.jpg",
			StartTime:   now.Add(-20 * time.Minute),
			EndTime:     now.Add(40 * time.Minute),
		},
		{
			Title:       "Daily Recap",
			Description: "Late evening recap.",
			Category:    "News",
			StartTime:   now.Add(40 * time.Minute),
			EndTime:     now.Add(100 * time.Minute),
		},
	})

	raw := []PrivateIPTVItemDTO{
		{ID: "c1", Name: "ABC 7 KABC Los Angeles HD", StreamURL: "http://ex/1.m3u8", Provider: "xtream", GroupTitle: "Entertainment", PopularityScore: 80},
		{ID: "c2", Name: "ABC WABC New York", StreamURL: "http://ex/2.m3u8", Provider: "viu", GroupTitle: "Entertainment", PopularityScore: 70},
		{ID: "c3", Name: "DAZN 1 UK FHD", StreamURL: "http://ex/d1.m3u8", Provider: "xtream", GroupTitle: "Sports", PopularityScore: 105},
		{ID: "c4", Name: "DAZN 1 DE", StreamURL: "http://ex/d1de.m3u8", Provider: "viu", GroupTitle: "Sports", PopularityScore: 95},
		{ID: "c5", Name: "DAZN 14 PPV", StreamURL: "http://ex/d14.m3u8", Provider: "xtream", GroupTitle: "Sports", PopularityScore: 80},
	}
	s := &Server{}
	enriched, epgRows := s.enrichPrivateChannelsWithEPG(context.Background(), raw, true)
	if len(enriched) != 2 {
		t.Fatalf("expected ABC variants + DAZN 1 variants collapsed and DAZN 14 PPV filtered (2 total), got %d: %+v", len(enriched), enriched)
	}
	if len(enriched[0].Mirrors) < 2 || len(enriched[1].Mirrors) < 2 {
		t.Fatalf("expected failover mirrors preserved across collapsed variants: %+v", enriched)
	}
	var abcRow *iptv.EPGRowDTO
	for i := range epgRows {
		if epgRows[i].Channel.Name == "ABC" {
			abcRow = &epgRows[i]
			break
		}
	}
	if abcRow == nil || abcRow.Channel.NowPlaying != "Local News: Special Edition" || abcRow.Channel.NextUp != "Daily Recap" || len(abcRow.Slots) != 2 {
		t.Fatalf("expected online XMLTV EPG attached to ABC, got %+v", abcRow)
	}
}

func TestClassifyProviderFailureProvidesActionableMessage(t *testing.T) {
	viuFail := ClassifyProviderFailure("s1", "viu", "My Viu", errors.New("401 unauthorized token expired"))
	if viuFail.Status != "unavailable" || !strings.Contains(strings.ToLower(viuFail.Message), "payment") {
		t.Fatalf("expected actionable Viu failure message, got %+v", viuFail)
	}
	xtFail := ClassifyProviderFailure("s2", "xtream", "SkyCast", errors.New("xtream catalog returned no playable streams"))
	if xtFail.Status != "unavailable" || !strings.Contains(strings.ToLower(xtFail.Message), "provider") {
		t.Fatalf("expected actionable Xtream failure message, got %+v", xtFail)
	}
}

func TestSearchViuCatalogTriesMultipleEndpointsAndWrappedPayloads(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && strings.Contains(r.URL.Path, "/api/4/search/spider/"):
			// Simulate path-based GET returning empty 200 so fallback attempts continue
			_, _ = w.Write([]byte(`[]`))
		case r.Method == http.MethodPost && strings.Contains(r.URL.Path, "/api/4/search/"):
			_, _ = w.Write([]byte(`{"data":{"vod":[
				{"code":101,"title":"Spider-Man","is_series":0},
				{"code":102,"title":"Spider-Man 2","is_series":0},
				{"code":103,"title":"Spider-Man 3","is_series":0},
				{"code":104,"title":"The Amazing Spider-Man","is_series":0},
				{"code":105,"title":"The Amazing Spider-Man 2","is_series":0},
				{"code":106,"title":"Spider-Man: Homecoming","is_series":0},
				{"code":107,"title":"Spider-Man: Far From Home","is_series":0},
				{"code":108,"title":"Spider-Man: No Way Home","is_series":0},
				{"code":109,"title":"Spider-Man: Into the Spider-Verse","is_series":0},
				{"code":110,"title":"Spider-Man: Across the Spider-Verse","is_series":0},
				{"code":111,"name":"Spider-Man Unlimited","is_series":1}
			]}}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	origBase := viuAPIBase
	viuAPIBase = srv.URL
	defer func() { viuAPIBase = origBase }()

	hits := SearchViuCatalog(context.Background(), "tok_test", "spider")
	if len(hits) != 11 {
		t.Fatalf("expected all 11 Spider results decoded from nested data.vod fallback, got %d: %+v", len(hits), hits)
	}
	if hits[10].ID != "viu_series_111" || hits[10].Format != "series" {
		t.Fatalf("expected last hit mapped as viu_series_111, got %+v", hits[10])
	}
}

func TestPrivateItemToMediaDTOPreservesUpstreamDescriptionWithoutPlaceholder(t *testing.T) {
	withPlot := privateItemToMediaDTO(PrivateIPTVItemDTO{
		ID:          "viu_movie_42",
		Name:        "UK - Inside Out 2 (2024) [4K]",
		GroupTitle:  "Animation",
		Description: "Joy and Anxiety compete inside Riley's mind.",
		Format:      "movie",
		Provider:    "viu",
	})
	if withPlot.Title != "Inside Out 2" || withPlot.Year != 2024 {
		t.Fatalf("expected cleaned title Inside Out 2 (2024), got %q (%d)", withPlot.Title, withPlot.Year)
	}
	if withPlot.Desc != "Joy and Anxiety compete inside Riley's mind." {
		t.Fatalf("expected upstream description preserved, got %q", withPlot.Desc)
	}

	withoutPlot := privateItemToMediaDTO(PrivateIPTVItemDTO{
		ID:       "iptv_vod_xt_7",
		Name:     "Unknown Film",
		Format:   "movie",
		Provider: "xtream",
	})
	if strings.Contains(withoutPlot.Desc, "Private Library") {
		t.Fatalf("expected no placeholder Private Library description, got %q", withoutPlot.Desc)
	}
}

func TestRankSimilarCandidatesUsesTraktGenresAndTasteProfile(t *testing.T) {
	target := MediaItemDTO{
		ID:     "viu_movie_1",
		Title:  "Spider-Man: Homecoming (2017)",
		Format: "movie",
		Origin: "real",
		Genres: []string{"Action", "Sci-Fi"},
		Badge:  "Superhero",
	}
	pool := []MediaItemDTO{
		{ID: "doc_1", Title: "World Cooking Tour", Format: "series", Origin: "real", Genres: []string{"Documentary"}, TrendingScore: 90},
		{ID: "trakt_hit", Title: "Doctor Strange", Format: "movie", Origin: "real", Genres: []string{"Action", "Fantasy"}},
		{ID: "taste_hit", Title: "The Batman", Format: "movie", Origin: "real", Genres: []string{"Action", "Crime"}},
		{ID: "dismissed_hit", Title: "Morbius", Format: "movie", Origin: "real", Genres: []string{"Action", "Sci-Fi"}},
	}
	taste := userTasteSignals{
		GenreWeights: map[string]int{"action": 4, "crime": 5},
		DismissedSet: map[string]bool{"dismissed_hit": true},
		TraktRecSet:  map[string]bool{"doctor strange": true},
	}
	ranked := rankSimilarCandidates(
		target,
		map[string]bool{target.ID: true},
		nil,
		map[string]int{"doctor strange": 0},
		pool,
		taste,
		12,
	)
	if len(ranked) < 2 {
		t.Fatalf("expected at least 2 similar items, got %d", len(ranked))
	}
	if ranked[0].ID != "trakt_hit" {
		t.Fatalf("expected Trakt-related item ranked first, got %q", ranked[0].ID)
	}
	for _, r := range ranked {
		if r.ID == "dismissed_hit" || r.ID == "doc_1" {
			t.Fatalf("did not expect dismissed or unrelated item %q in recommendations", r.ID)
		}
	}
}

func TestInitMigrationAllowsPrivateMediaIDsInUserTables(t *testing.T) {
	for _, stmt := range []string{
		"ALTER TABLE user_lists DROP CONSTRAINT IF EXISTS user_lists_media_item_id_fkey",
		"ALTER TABLE watch_history DROP CONSTRAINT IF EXISTS watch_history_media_item_id_fkey",
		"ALTER TABLE user_ratings DROP CONSTRAINT IF EXISTS user_ratings_media_item_id_fkey",
		"ALTER TABLE user_dismissed_recs DROP CONSTRAINT IF EXISTS user_dismissed_recs_media_item_id_fkey",
	} {
		if !strings.Contains(migrations.InitSQL, stmt) {
			t.Fatalf("expected migration SQL to include %q", stmt)
		}
	}
}

func TestPrivateChannelEPGRolloverUpdatesProgramIconAndNextUp(t *testing.T) {
	t0 := time.Date(2026, 12, 13, 18, 0, 0, 0, time.UTC)
	iptv.StorePopularOnlineEPGForTest("Sky Sports Main Event", []struct {
		Title, Description, Category, IconURL string
		StartTime, EndTime                    time.Time
	}{
		{
			Title:       "Premier League Kickoff",
			Description: "Pre-match coverage",
			Category:    "Sports",
			IconURL:     "https://img.example/showA.jpg",
			StartTime:   t0.Add(-15 * time.Minute),
			EndTime:     t0.Add(1 * time.Minute),
		},
		{
			Title:       "Arsenal vs Chelsea LIVE",
			Description: "Main match coverage",
			Category:    "Sports",
			IconURL:     "https://img.example/showB.jpg",
			StartTime:   t0.Add(1 * time.Minute),
			EndTime:     t0.Add(120 * time.Minute),
		},
		{
			Title:       "Post Match Reaction",
			Description: "Studio pundits review",
			Category:    "Sports",
			IconURL:     "https://img.example/showC.jpg",
			StartTime:   t0.Add(120 * time.Minute),
			EndTime:     t0.Add(180 * time.Minute),
		},
	})

	s := &Server{}
	chans := []PrivateIPTVItemDTO{
		{
			ID:         "viu_ch_ssm",
			Name:       "Sky Sports Main Event",
			GroupTitle: "Sports",
			LogoURL:    "https://img.example/sky-logo.png",
			StreamURL:  "/api/v1/user/viu/play?kind=live&code=10",
			SourceType: "hls",
			Kind:       "live",
		},
	}

	firstLive, firstRows := s.enrichPrivateChannelsWithEPGAt(context.Background(), chans, false, t0)
	if len(firstLive) != 1 || firstLive[0].NowPlaying != "Premier League Kickoff" || firstLive[0].NextUp != "Arsenal vs Chelsea LIVE" {
		t.Fatalf("expected Show A live and Show B next at t0, got %+v", firstLive)
	}
	if firstLive[0].NowIcon != "https://img.example/showA.jpg" || len(firstRows) != 1 {
		t.Fatalf("expected Show A artwork and 1 EPG row at t0, got %+v", firstLive[0])
	}

	// Simulate 90s later after Show A ended and Show B is now airing
	rolledLive, rolledRows := s.enrichPrivateChannelsWithEPGAt(context.Background(), firstLive, false, t0.Add(90*time.Second))
	if rolledLive[0].NowPlaying != "Arsenal vs Chelsea LIVE" ||
		rolledLive[0].NowDescription != "Main match coverage" ||
		rolledLive[0].NowIcon != "https://img.example/showB.jpg" ||
		rolledLive[0].NextUp != "Post Match Reaction" {
		t.Fatalf("expected rollover to Show B at t0+90s, got %+v", rolledLive[0])
	}
	if len(rolledRows) != 1 || !rolledRows[0].Slots[0].IsLiveNow || rolledRows[0].Slots[0].Title != "Arsenal vs Chelsea LIVE" {
		t.Fatalf("expected rolled EPG row live slot = Show B, got %+v", rolledRows[0].Slots)
	}
}

func TestScorePrivateChannelPrioritizesLocalStations(t *testing.T) {
	localScore := ScorePrivateChannel("Citizen TV Kenya HD", "Entertainment", "Live News")
	genericScore := ScorePrivateChannel("Random Overseas Feed 42", "Entertainment", "Live News")
	if localScore <= genericScore {
		t.Fatalf("expected local channel score (%d) > generic channel score (%d)", localScore, genericScore)
	}
}

func TestSearchedViuItemCachingAndSyntheticTitleGuard(t *testing.T) {
	s := &Server{Cache: cache.NewMemoryStore()}
	ctx := context.Background()

	s.cacheUserIPTVItems(ctx, "user-a", []PrivateIPTVItemDTO{
		{
			ID:          "viu_series_38379",
			Name:        "The Polygamist",
			Description: "A drama about family secrets.",
			LogoURL:     "https://img.example/polygamist-poster.jpg",
			Backdrop:    "https://img.example/polygamist-backdrop.jpg",
			Format:      "series",
			Kind:        "vod",
			Provider:    "viu",
			StreamURL:   "/api/v1/user/viu/play?kind=series&code=38379&season=1&episode=1",
		},
		{
			ID:       "viu_series_99999",
			Name:     "Viu Series #99999",
			Format:   "series",
			Kind:     "vod",
			Provider: "viu",
		},
	})

	got := s.loadCachedUserIPTVItem(ctx, "user-a", "viu_series_38379")
	if got == nil || got.Name != "The Polygamist" || got.LogoURL != "https://img.example/polygamist-poster.jpg" || got.Description != "A drama about family secrets." {
		t.Fatalf("expected cached searched Viu item metadata preserved, got %+v", got)
	}
	if other := s.loadCachedUserIPTVItem(ctx, "user-b", "viu_series_38379"); other != nil {
		t.Fatalf("expected per-user cache isolation, got %+v", other)
	}
	if stub := s.loadCachedUserIPTVItem(ctx, "user-a", "viu_series_99999"); stub != nil {
		t.Fatalf("expected synthetic stub not to be cached, got %+v", stub)
	}

	req := httptest.NewRequest(http.MethodGet, "/api/v1/media/episode-info?mediaId=viu_series_38379&title=Viu+Series+%2338379&format=series&season=1&episode=1", nil)
	rec := httptest.NewRecorder()
	s.HandleMediaEpisodeInfo(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for synthetic episode-info guard, got %d", rec.Code)
	}
	var epResp struct {
		OK      bool `json:"ok"`
		Episode struct {
			EpisodeTitle    string `json:"episodeTitle"`
			EpisodeOverview string `json:"episodeOverview"`
			ShowOverview    string `json:"showOverview"`
		} `json:"episode"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &epResp); err != nil {
		t.Fatalf("decode failed: %v", err)
	}
	if epResp.Episode.EpisodeTitle != "" || epResp.Episode.EpisodeOverview != "" || epResp.Episode.ShowOverview != "" {
		t.Fatalf("expected empty episode metadata for synthetic placeholder title, got %+v", epResp.Episode)
	}

	pool := []PrivateIPTVItemDTO{
		{ID: "viu_series_101", Name: "From Pole to Pole", Format: "series", Kind: "vod", Provider: "viu"},
		{ID: "viu_movie_202", Name: "The Polygamist", Format: "movie", Kind: "vod", Provider: "viu"},
		{ID: "viu_series_38379", Name: "KE - Polygamist (2024)", Format: "series", Kind: "vod", Provider: "viu"},
	}
	best := bestPrivateVODMatchForTitle("The Polygamist", "series", pool)
	if best == nil || best.ID != "viu_series_38379" {
		t.Fatalf("expected KE - Polygamist (2024) series match, got %+v", best)
	}
	noHit := bestPrivateVODMatchForTitle("Completely Different Show", "series", pool)
	if noHit != nil {
		t.Fatalf("expected nil for unrelated title, got %+v", noHit)
	}
}

func TestTrackedChannelCurationAndFreeLocalFallbacks(t *testing.T) {
	raw := []PrivateIPTVItemDTO{
		{ID: "viu_epl", Name: "UK: Sky Sports Premier League HD", GroupTitle: "Live Sports", Provider: "viu", StreamURL: "/api/v1/user/viu/play?kind=live&code=1"},
		{ID: "viu_rand1", Name: "Random Sports Feed 99", GroupTitle: "Sports", Provider: "viu", StreamURL: "/api/v1/user/viu/play?kind=live&code=99"},
		{ID: "viu_rand2", Name: "Unknown Shopping 12", GroupTitle: "General", Provider: "viu", StreamURL: "/api/v1/user/viu/play?kind=live&code=100"},
		{ID: "viu_k24", Name: "KE: K24 TV", GroupTitle: "Kenya", Provider: "viu", StreamURL: "/api/v1/user/viu/play?kind=live&code=7"},
	}
	curated := FilterPopularChannelVariants(raw)
	if len(curated) != 2 {
		t.Fatalf("expected random unmatched Viu channels removed and 2 tracked channels retained, got %d: %+v", len(curated), curated)
	}
	if !curated[0].Tracked || curated[0].LogoURL == "" || curated[0].Description == "" {
		t.Fatalf("expected tracked metadata, logo & description attached, got %+v", curated[0])
	}

	merged, changed := InjectFreeLocalFallbackChannels(curated)
	if !changed || len(merged) <= len(curated) {
		t.Fatalf("expected missing free local channels (NTV, KTN Home, TV47, KBC, Inooro, SABC) injected, got %d", len(merged))
	}
	var hasNTV, hasInooro bool
	for _, ch := range merged {
		if ch.Name == "NTV Kenya" && ch.SourceType == "iframe" {
			hasNTV = true
		}
		if ch.Name == "Inooro TV" && ch.SourceType == "hls" {
			hasInooro = true
		}
		if ch.Name == "Citizen TV" {
			t.Fatalf("Citizen TV YouTube paid stream must not be injected as free fallback")
		}
	}
	if !hasNTV || !hasInooro {
		t.Fatalf("expected NTV YouTube Live and Inooro direct HLS fallback channels injected cleanly")
	}
}

func TestHandleUserIPTVStreamRewritesExtensionlessHLSAndRetriesUA(t *testing.T) {
	seenUAs := make([]string, 0, 3)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/live/token123" {
			seenUAs = append(seenUAs, r.UserAgent())
			if r.UserAgent() != viuUserAgent {
				w.WriteHeader(http.StatusForbidden)
				return
			}
			w.Header().Set("Content-Type", "application/octet-stream")
			_, _ = w.Write([]byte("#EXTM3U\n#EXTINF:4.0,\nseg_001.ts\n"))
			return
		}
		http.NotFound(w, r)
	}))
	defer upstream.Close()

	resp, err := doProxyIPTVUpstream(context.Background(), upstream.Client(), http.MethodGet, upstream.URL+"/live/token123", "", "")
	if err != nil {
		t.Fatalf("unexpected proxy upstream error: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected HTTP 200 after Viu UA retry, got %d (UAs seen: %v)", resp.StatusCode, seenUAs)
	}
	rawBody := make([]byte, 512)
	n, _ := resp.Body.Read(rawBody)
	playlistText := string(rawBody[:n])
	if !strings.HasPrefix(strings.TrimSpace(playlistText), "#EXTM3U") {
		t.Fatalf("expected #EXTM3U body, got %q", playlistText)
	}
	srv := &Server{}
	rewritten := rewriteUserIPTVHLSPlaylist(playlistText, upstream.URL+"/live/token123", srv.sportsProxySecret())
	if !strings.Contains(rewritten, "/api/v1/user/iptv/stream?") || !strings.Contains(rewritten, "seg_001.ts") {
		t.Fatalf("expected segment URL rewritten via IPTV proxy, got: %s", rewritten)
	}
}

func TestBuildFFmpegCompatHLSArgsProducesSingleTierFastHLS(t *testing.T) {
	args := BuildFFmpegCompatHLSArgs("http://127.0.0.1:8080/api/v1/user/iptv/stream?url=test", "/tmp/abr/compat1")
	joined := strings.Join(args, " ")
	for _, want := range []string{"ultrafast", "zerolatency", "libx264", "aac", "master.m3u8"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("expected %q in compat HLS args: %s", want, joined)
		}
	}
	if strings.Contains(joined, "-re ") {
		t.Fatalf("compat HLS args must not use -re on live network streams: %s", joined)
	}
}

func TestFetchXtreamRejectsExpiredAccountAndAllowsCleanFallback(t *testing.T) {
	now := time.Now()
	pastExp := fmt.Sprintf("%d", now.Add(-24*time.Hour).Unix())
	futureExp := fmt.Sprintf("%d", now.Add(24*time.Hour).Unix())

	expiredBody := fmt.Sprintf(`{"user_info":{"auth":1,"status":"Expired","exp_date":%q}}`, pastExp)
	if err := parseXtreamAccountStatusResponse([]byte(expiredBody), now); err == nil || !IsAccountUnavailableError(err) {
		t.Fatalf("expected Expired Xtream status rejected as unavailable, got err=%v", err)
	}

	activePastExpBody := fmt.Sprintf(`{"user_info":{"auth":1,"status":"Active","exp_date":%q}}`, pastExp)
	if err := parseXtreamAccountStatusResponse([]byte(activePastExpBody), now); err == nil || !IsAccountUnavailableError(err) {
		t.Fatalf("expected Active status with past exp_date rejected as expired, got err=%v", err)
	}

	badAuthBody := fmt.Sprintf(`{"user_info":{"auth":0,"status":"Active","exp_date":%q}}`, futureExp)
	if err := parseXtreamAccountStatusResponse([]byte(badAuthBody), now); err == nil || !IsAccountUnavailableError(err) {
		t.Fatalf("expected auth=0 rejected as unavailable, got err=%v", err)
	}

	validBody := fmt.Sprintf(`{"user_info":{"auth":1,"status":"Active","exp_date":%q}}`, futureExp)
	if err := parseXtreamAccountStatusResponse([]byte(validBody), now); err != nil {
		t.Fatalf("expected valid active Xtream response accepted, got err=%v", err)
	}
}

func TestHandleABRStartRejectsManualMultiBitrateMode(t *testing.T) {
	srv := &Server{}
	req := httptest.NewRequest(http.MethodPost, "/api/v1/stream/abr/start", strings.NewReader(`{"url":"/api/v1/sports/proxy?test=1","mode":"abr"}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	srv.HandleABRStart(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 fallback JSON for disabled manual abr, got %d body=%s", rec.Code, rec.Body.String())
	}
	var payload map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode response failed: %v", err)
	}
	if payload["ok"] != false || payload["fallback"] != true || payload["error"] != "manual_abr_disabled" {
		t.Fatalf("unexpected response for disabled manual abr: %+v", payload)
	}
}

func TestHandleABRStartDisablesCompatTranscodeByDefault(t *testing.T) {
	t.Setenv("ABR_COMPAT_ENABLED", "")
	srv := &Server{}
	req := httptest.NewRequest(http.MethodPost, "/api/v1/stream/abr/start", strings.NewReader(`{"url":"/api/v1/sports/proxy?test=1","mode":"compat"}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	srv.HandleABRStart(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 fallback JSON for disabled compat transcode, got %d body=%s", rec.Code, rec.Body.String())
	}
	var payload map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode response failed: %v", err)
	}
	if payload["ok"] != false || payload["fallback"] != true || payload["error"] != "transcode_disabled" {
		t.Fatalf("unexpected response for disabled compat transcode: %+v", payload)
	}
}

func TestPrepareSearchLiveChannelsPreservesRegionalVariants(t *testing.T) {
	raw := []PrivateIPTVItemDTO{
		{ID: "viu_ch_4529", Name: "Cartoon Network | UK", StreamURL: "/api/v1/user/viu/play?kind=live&code=4529", SourceType: "hls", Kind: "live", Provider: "viu"},
		{ID: "viu_ch_23", Name: "Cartoon Network | USA", StreamURL: "/api/v1/user/viu/play?kind=live&code=23", SourceType: "hls", Kind: "live", Provider: "viu"},
		{ID: "viu_ch_9999", Name: "Cartoon Network | UK", StreamURL: "/api/v1/user/viu/play?kind=live&code=9999", SourceType: "hls", Kind: "live", Provider: "viu"},
	}
	res := prepareSearchLiveChannels(raw, "test-secret", false)
	if len(res) != 2 {
		t.Fatalf("expected UK and US regional variants preserved as 2 distinct search results, got %d: %+v", len(res), res)
	}
	if res[0].ID != "viu_ch_4529" || res[1].ID != "viu_ch_23" {
		t.Fatalf("unexpected variant order/IDs: %+v", res)
	}
	if len(res[0].Mirrors) != 2 {
		t.Fatalf("expected exact duplicate UK stream merged as backup mirror, got %+v", res[0].Mirrors)
	}
}
