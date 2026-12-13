package metadata

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestTraktNoOpWhenDisabled(t *testing.T) {
	ctx := context.Background()
	cands, err := FetchTraktTrending(ctx, "")
	if err != nil || len(cands) != 0 {
		t.Fatalf("expected empty no-op trending when disabled, got len=%d err=%v", len(cands), err)
	}
	rel, err := FetchTraktRelated(ctx, "", "series", 123)
	if err != nil || len(rel) != 0 {
		t.Fatalf("expected empty no-op related when disabled, got len=%d err=%v", len(rel), err)
	}
	nxt, err := FetchTraktShowNextEpisode(ctx, "", 123)
	if err != nil || nxt != nil {
		t.Fatalf("expected nil next episode when disabled, got %+v err=%v", nxt, err)
	}
	wl, err := FetchTraktUserWatchlist(ctx, "", "tester")
	if err != nil || len(wl) != 0 {
		t.Fatalf("expected nil watchlist when disabled, got len=%d err=%v", len(wl), err)
	}
}

func TestTraktEndpointsAndDeviceFlow(t *testing.T) {
	var seenScrobbleAction string
	var seenWatchlistAdd bool
	pollCall := 0

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("trakt-api-key") != "test-cid" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/search/show"):
			_, _ = w.Write([]byte(`[{"show":{"title":"Renegade Immortal","year":2023,"ids":{"trakt":555,"tmdb":211001,"tvdb":421001,"imdb":"tt991122"}}}]`))
		case r.Method == http.MethodGet && r.URL.Path == "/shows/777/progress/watched":
			_, _ = w.Write([]byte(`{"aired":12,"completed":1,"seasons":[{"number":1,"episodes":[{"number":1,"completed":true},{"number":2,"completed":false}]}],"next_episode":{"season":1,"number":2,"title":"Dungeon Clear"}}`))
		case r.Method == http.MethodPost && r.URL.Path == "/sync/history":
			w.WriteHeader(http.StatusCreated)
		case r.Method == http.MethodPost && r.URL.Path == "/sync/ratings":
			w.WriteHeader(http.StatusCreated)
		case r.Method == http.MethodDelete && r.URL.Path == "/recommendations/shows/777":
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodGet && r.URL.Path == "/sync/playback":
			_, _ = w.Write([]byte(`[{"type":"episode","progress":42.5,"paused_at":"2026-12-06T18:00:00Z","show":{"title":"Solo Leveling","ids":{"trakt":777}},"episode":{"season":1,"number":3}}]`))
		case r.Method == http.MethodGet && r.URL.Path == "/users/me/lists":
			_, _ = w.Write([]byte(`[{"name":"Peak Cultivation","description":"Top picks","item_count":1,"ids":{"trakt":90,"slug":"peak-cultivation"}}]`))
		case r.Method == http.MethodGet && r.URL.Path == "/users/me/lists/peak-cultivation/items":
			_, _ = w.Write([]byte(`[{"type":"show","show":{"title":"Renegade Immortal","ids":{"trakt":555}}}]`))
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/lists/popular"):
			_, _ = w.Write([]byte(`[{"list":{"name":"Weekly Hits","ids":{"trakt":99}}}]`))
		case r.Method == http.MethodGet && r.URL.Path == "/lists/99/items":
			_, _ = w.Write([]byte(`[{"type":"show","show":{"title":"Solo Leveling","ids":{"trakt":777}}}]`))
		case r.Method == http.MethodGet && r.URL.Path == "/users/slyb/lists/anime-picks":
			_, _ = w.Write([]byte(`{"name":"Slyb Anime Picks"}`))
		case r.Method == http.MethodGet && r.URL.Path == "/users/slyb/lists/anime-picks/items":
			_, _ = w.Write([]byte(`[{"type":"movie","movie":{"title":"Suzume","ids":{"trakt":888}}}]`))
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/shows/trending"):
			_, _ = w.Write([]byte(`[{"show":{"title":"Solo Leveling","ids":{"trakt":777}}}]`))
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/movies/trending"):
			_, _ = w.Write([]byte(`[{"movie":{"title":"Suzume","ids":{"trakt":888}}}]`))
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/shows/watched/weekly"):
			_, _ = w.Write([]byte(`[{"show":{"title":"Solo Leveling","ids":{"trakt":777}}},{"show":{"title":"Frieren","ids":{"trakt":999}}}]`))
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/movies/watched/weekly"):
			_, _ = w.Write([]byte(`[]`))
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/shows/anticipated"):
			_, _ = w.Write([]byte(`[]`))
		case r.Method == http.MethodGet && r.URL.Path == "/shows/777/related":
			_, _ = w.Write([]byte(`[{"title":"Shangri-La Frontier","ids":{"trakt":1001}}]`))
		case r.Method == http.MethodGet && r.URL.Path == "/shows/777/next_episode":
			_, _ = w.Write([]byte(`{"season":2,"number":5,"title":"Beyond","first_aired":"2026-12-10T15:00:00Z"}`))
		case r.Method == http.MethodPost && r.URL.Path == "/oauth/device/code":
			_, _ = w.Write([]byte(`{"device_code":"dev123","user_code":"ABCD-1234","verification_url":"https://trakt.tv/activate","expires_in":600,"interval":5}`))
		case r.Method == http.MethodPost && r.URL.Path == "/oauth/device/token":
			pollCall++
			if pollCall == 1 {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			if pollCall == 2 {
				_, _ = w.Write([]byte(`{"access_token":"acc-xyz","refresh_token":"ref-xyz","expires_in":7776000}`))
				return
			}
			w.WriteHeader(http.StatusGone)
		case r.Method == http.MethodGet && r.URL.Path == "/users/me/stats":
			_, _ = w.Write([]byte(`{"movies":{"watched":12,"minutes":1400},"shows":{"watched":9},"episodes":{"watched":120,"minutes":2880}}`))
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/calendars/my/shows/"):
			_, _ = w.Write([]byte(`[{"first_aired":"2026-12-08T00:00:00Z","episode":{"season":1,"number":12,"title":"Finale"},"show":{"title":"Overgeared","ids":{"trakt":456}}}]`))
		case r.Method == http.MethodPost && r.URL.Path == "/sync/watchlist":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if _, ok := body["shows"]; ok {
				seenWatchlistAdd = true
			}
			w.WriteHeader(http.StatusCreated)
		case r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/scrobble/"):
			seenScrobbleAction = strings.TrimPrefix(r.URL.Path, "/scrobble/")
			w.WriteHeader(http.StatusCreated)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	origBase := TraktAPIBase
	TraktAPIBase = srv.URL
	defer func() { TraktAPIBase = origBase }()

	ctx := context.Background()
	if err := TestTraktClientID(ctx, "test-cid"); err != nil {
		t.Fatalf("TestTraktClientID failed: %v", err)
	}

	cands, err := FetchTraktTrending(ctx, "test-cid")
	if err != nil || len(cands) != 3 {
		t.Fatalf("expected 3 deduplicated trending candidates, got %d err=%v", len(cands), err)
	}

	rel, err := FetchTraktRelated(ctx, "test-cid", "series", 777)
	if err != nil || len(rel) != 1 || rel[0].TraktID != 1001 {
		t.Fatalf("unexpected related result: %+v err=%v", rel, err)
	}

	nxt, err := FetchTraktShowNextEpisode(ctx, "test-cid", 777)
	if err != nil || nxt == nil || nxt.Episode != 5 || nxt.Season != 2 {
		t.Fatalf("unexpected next episode: %+v err=%v", nxt, err)
	}

	dc, err := RequestTraktDeviceCode(ctx, "test-cid")
	if err != nil || dc.UserCode != "ABCD-1234" {
		t.Fatalf("unexpected device code resp: %+v err=%v", dc, err)
	}

	_, status, err := PollTraktDeviceToken(ctx, "test-cid", "test-sec", "dev123")
	if err != nil || status != "pending" {
		t.Fatalf("expected pending on first poll, got status=%s err=%v", status, err)
	}
	tok, status, err := PollTraktDeviceToken(ctx, "test-cid", "test-sec", "dev123")
	if err != nil || status != "connected" || tok == nil || tok.AccessToken != "acc-xyz" {
		t.Fatalf("expected connected on second poll, got status=%s tok=%+v err=%v", status, tok, err)
	}
	_, status, err = PollTraktDeviceToken(ctx, "test-cid", "test-sec", "dev123")
	if err != nil || status != "expired" {
		t.Fatalf("expected expired on third poll, got status=%s err=%v", status, err)
	}

	stats, err := FetchTraktUserStats(ctx, "test-cid", "acc-xyz")
	if err != nil || stats.MoviesWatched != 12 || stats.EpisodesWatched != 120 {
		t.Fatalf("unexpected stats: %+v err=%v", stats, err)
	}

	cal, err := FetchTraktMyCalendar(ctx, "test-cid", "acc-xyz", 7)
	if err != nil || len(cal) != 1 || cal[0].ShowTitle != "Overgeared" {
		t.Fatalf("unexpected calendar: %+v err=%v", cal, err)
	}

	if err := PushTraktListChange(ctx, "test-cid", "acc-xyz", "watchlist", true, "series", 777, "Solo Leveling"); err != nil || !seenWatchlistAdd {
		t.Fatalf("PushTraktListChange failed: seen=%v err=%v", seenWatchlistAdd, err)
	}

	if err := ScrobbleTrakt(ctx, "test-cid", "acc-xyz", "stop", "series", 777, "Solo Leveling", 1, 12, 96.5); err != nil || seenScrobbleAction != "stop" {
		t.Fatalf("ScrobbleTrakt failed: action=%s err=%v", seenScrobbleAction, err)
	}

	// Suggestion 1: Cross-ID Bridge
	ids, err := ResolveTraktMediaByTitle(ctx, "test-cid", "series", "Renegade Immortal", 2023)
	if err != nil || ids == nil || ids.TMDB != 211001 || ids.TVDB != 421001 || ids.IMDB != "tt991122" {
		t.Fatalf("unexpected cross-ID resolution: %+v err=%v", ids, err)
	}

	// Suggestion 2: Episode-level progress & next unwatched
	prog, err := FetchTraktShowProgress(ctx, "test-cid", "acc-xyz", 777)
	if err != nil || prog == nil || len(prog.WatchedKeys) != 1 || prog.WatchedKeys[0] != "1-1" || prog.NextEpisode != 2 {
		t.Fatalf("unexpected show progress: %+v err=%v", prog, err)
	}
	if err := PushTraktEpisodeWatched(ctx, "test-cid", "acc-xyz", true, 777, "Solo Leveling", 1, 2); err != nil {
		t.Fatalf("PushTraktEpisodeWatched failed: %v", err)
	}

	// Suggestion 3: Ratings & recommendation dismissal
	if err := PushTraktRating(ctx, "test-cid", "acc-xyz", 9, "series", 777, "Solo Leveling"); err != nil {
		t.Fatalf("PushTraktRating failed: %v", err)
	}
	if err := DismissTraktRecommendation(ctx, "test-cid", "acc-xyz", "series", 777); err != nil {
		t.Fatalf("DismissTraktRecommendation failed: %v", err)
	}

	// Suggestion 4: Custom user lists & curated public lists
	ulists, err := FetchTraktUserCustomLists(ctx, "test-cid", "acc-xyz")
	if err != nil || len(ulists) != 1 || ulists[0].Slug != "peak-cultivation" || len(ulists[0].Items) != 1 {
		t.Fatalf("unexpected user custom lists: %+v err=%v", ulists, err)
	}
	popTitle, popItems, err := FetchTraktPublicListItems(ctx, "test-cid", "popular")
	if err != nil || popTitle != "Weekly Hits" || len(popItems) != 1 {
		t.Fatalf("unexpected popular list: title=%q items=%+v err=%v", popTitle, popItems, err)
	}
	usrTitle, usrItems, err := FetchTraktPublicListItems(ctx, "test-cid", "slyb/anime-picks")
	if err != nil || usrTitle != "Slyb Anime Picks" || len(usrItems) != 1 || usrItems[0].Format != "movie" {
		t.Fatalf("unexpected user list: title=%q items=%+v err=%v", usrTitle, usrItems, err)
	}

	// Suggestion 5: Playback paused_at timestamp for smart conflict resolution
	pb, err := FetchTraktPlaybackProgress(ctx, "test-cid", "acc-xyz")
	if err != nil || len(pb) != 1 || pb[0].PausedAt != "2026-12-06T18:00:00Z" {
		t.Fatalf("unexpected playback progress: %+v err=%v", pb, err)
	}
}

func TestGeneratePKCE(t *testing.T) {
	v1, c1, s1, err := GeneratePKCE()
	if err != nil {
		t.Fatalf("GeneratePKCE failed: %v", err)
	}
	if len(v1) != 43 || s1 == "" {
		t.Fatalf("unexpected PKCE lengths: verifier=%d state=%q", len(v1), s1)
	}
	sum := sha256.Sum256([]byte(v1))
	wantChallenge := base64.RawURLEncoding.EncodeToString(sum[:])
	if c1 != wantChallenge {
		t.Fatalf("challenge mismatch: got %q, want %q", c1, wantChallenge)
	}
	v2, _, s2, err := GeneratePKCE()
	if err != nil {
		t.Fatalf("second GeneratePKCE failed: %v", err)
	}
	if v1 == v2 || s1 == s2 {
		t.Fatal("expected distinct verifier and state across calls")
	}
}

func TestBuildTraktAuthorizeURL(t *testing.T) {
	raw := BuildTraktAuthorizeURL("cid-123", "https://streamos.urbandevicecare.co.uk/account", "st-1", "ch-1")
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatalf("parse authorize URL: %v", err)
	}
	q := u.Query()
	if q.Get("response_type") != "code" ||
		q.Get("client_id") != "cid-123" ||
		q.Get("redirect_uri") != "https://streamos.urbandevicecare.co.uk/account" ||
		q.Get("state") != "st-1" ||
		q.Get("code_challenge") != "ch-1" ||
		q.Get("code_challenge_method") != "S256" {
		t.Fatalf("unexpected authorize query params: %v", q)
	}
}

func TestExchangeTraktAuthCodePKCE(t *testing.T) {
	var seenBody map[string]string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/oauth/token" {
			t.Fatalf("unexpected path: %s", r.URL.Path)
		}
		_ = json.NewDecoder(r.Body).Decode(&seenBody)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"access_token":"acc-pkce","refresh_token":"ref-pkce","expires_in":7200,"token_type":"Bearer"}`))
	}))
	defer srv.Close()

	prevBase := TraktAPIBase
	TraktAPIBase = srv.URL
	defer func() { TraktAPIBase = prevBase }()

	tok, err := ExchangeTraktAuthCode(context.Background(), "cid-pkce", "", "auth-code-1", "https://streamos.urbandevicecare.co.uk/account", "ver-123")
	if err != nil {
		t.Fatalf("ExchangeTraktAuthCode failed: %v", err)
	}
	if tok.AccessToken != "acc-pkce" || tok.RefreshToken != "ref-pkce" {
		t.Fatalf("unexpected token: %+v", tok)
	}
	if seenBody["code_verifier"] != "ver-123" || seenBody["grant_type"] != "authorization_code" {
		t.Fatalf("unexpected token payload: %+v", seenBody)
	}
	if _, hasSecret := seenBody["client_secret"]; hasSecret {
		t.Fatalf("expected client_secret omitted for PKCE public app, got %+v", seenBody)
	}
}

func TestRefreshAndRevokeWithoutClientSecret(t *testing.T) {
	var refreshPayload, revokePayload map[string]string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/oauth/token":
			_ = json.NewDecoder(r.Body).Decode(&refreshPayload)
			_, _ = w.Write([]byte(`{"access_token":"acc-new","refresh_token":"ref-new","expires_in":7200}`))
		case "/oauth/revoke":
			_ = json.NewDecoder(r.Body).Decode(&revokePayload)
			w.WriteHeader(http.StatusOK)
		default:
			t.Fatalf("unexpected path: %s", r.URL.Path)
		}
	}))
	defer srv.Close()

	prevBase := TraktAPIBase
	TraktAPIBase = srv.URL
	defer func() { TraktAPIBase = prevBase }()

	tok, err := RefreshTraktToken(context.Background(), "cid-pkce", "", "ref-old")
	if err != nil || tok.AccessToken != "acc-new" {
		t.Fatalf("RefreshTraktToken without secret failed: tok=%+v err=%v", tok, err)
	}
	if _, hasSecret := refreshPayload["client_secret"]; hasSecret {
		t.Fatalf("expected client_secret omitted on PKCE refresh: %+v", refreshPayload)
	}

	if err := RevokeTraktToken(context.Background(), "cid-pkce", "", "acc-new"); err != nil {
		t.Fatalf("RevokeTraktToken without secret failed: %v", err)
	}
	if _, hasSecret := revokePayload["client_secret"]; hasSecret {
		t.Fatalf("expected client_secret omitted on PKCE revoke: %+v", revokePayload)
	}
}

func TestFetchTraktRegionalTrendingAndTMDBAfrica(t *testing.T) {
	traktSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		qCountries := r.URL.Query().Get("countries")
		switch r.URL.Path {
		case "/shows/trending":
			if qCountries != "ke,za" {
				t.Fatalf("expected ke,za countries query, got %q", qCountries)
			}
			_, _ = w.Write([]byte(`[{"show":{"title":"Shaka iLembe","ids":{"trakt":2001,"tmdb":901}}}]`))
		case "/movies/trending":
			_, _ = w.Write([]byte(`[{"movie":{"title":"Nairobi Half Life","ids":{"trakt":2002,"tmdb":902}}}]`))
		case "/shows/watched/weekly", "/movies/watched/weekly":
			_, _ = w.Write([]byte(`[]`))
		case "/shows/popular":
			if qCountries != "ke,za,ng,gh" {
				t.Fatalf("expected ke,za,ng,gh countries query, got %q", qCountries)
			}
			_, _ = w.Write([]byte(`[{"title":"Country Queen","ids":{"trakt":2003,"tmdb":903}}]`))
		case "/movies/popular":
			_, _ = w.Write([]byte(`[{"title":"Tsotsi","ids":{"trakt":2004,"tmdb":904}}]`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer traktSrv.Close()

	tmdbSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		origCountry := r.URL.Query().Get("with_origin_country")
		watchRegion := r.URL.Query().Get("watch_region")
		switch r.URL.Path {
		case "/discover/tv":
			if r.URL.Query().Get("with_watch_providers") == "8" || r.URL.Query().Get("with_networks") == "213" {
				if r.URL.Query().Get("with_networks") == "213" {
					_, _ = w.Write([]byte(`{"results":[{"id":501,"name":"Dark","poster_path":"/dark.jpg","backdrop_path":"/dark-bg.jpg","overview":"Netflix top rated sci-fi"}]}`))
				} else {
					_, _ = w.Write([]byte(`{"results":[{"id":502,"name":"Adolescence","poster_path":"/ad.jpg","backdrop_path":"/ad-bg.jpg","overview":"Netflix popular drama"}]}`))
				}
			} else if origCountry == "KE|ZA" {
				_, _ = w.Write([]byte(`{"results":[{"id":301,"name":"Blood & Water","poster_path":"/bw.jpg","backdrop_path":"/bw-bg.jpg","overview":"Cape Town drama","origin_country":["ZA"]}]}`))
			} else if watchRegion == "KE" {
				_, _ = w.Write([]byte(`{"results":[{"id":303,"name":"Severance","poster_path":"/sev.jpg","backdrop_path":"/sev-bg.jpg","overview":"Popular in Kenya","origin_country":["US"]}]}`))
			} else if watchRegion == "ZA" {
				_, _ = w.Write([]byte(`{"results":[]}`))
			} else {
				_, _ = w.Write([]byte(`{"results":[{"id":302,"name":"Anikulapo: Rise of the Spectre","poster_path":"/ak.jpg","backdrop_path":"/ak-bg.jpg","overview":"Nigerian epic","origin_country":["NG"]}]}`))
			}
		case "/discover/movie":
			if r.URL.Query().Get("with_watch_providers") == "8" {
				if r.URL.Query().Get("sort_by") == "vote_average.desc" {
					_, _ = w.Write([]byte(`{"results":[{"id":601,"title":"Klaus","poster_path":"/klaus.jpg","backdrop_path":"/klaus-bg.jpg","overview":"Netflix top rated film"}]}`))
				} else {
					_, _ = w.Write([]byte(`{"results":[{"id":602,"title":"Carry-On","poster_path":"/carry.jpg","backdrop_path":"/carry-bg.jpg","overview":"Netflix popular thriller"}]}`))
				}
			} else if origCountry == "KE|ZA" {
				_, _ = w.Write([]byte(`{"results":[{"id":401,"title":"40 Sticks","poster_path":"/40s.jpg","backdrop_path":"/40s-bg.jpg","overview":"Kenyan thriller","origin_country":["KE"]}]}`))
			} else {
				_, _ = w.Write([]byte(`{"results":[]}`))
			}
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer tmdbSrv.Close()

	prevTrakt := TraktAPIBase
	prevTmdb := tmdbAPIBase
	TraktAPIBase = traktSrv.URL
	tmdbAPIBase = tmdbSrv.URL
	defer func() {
		TraktAPIBase = prevTrakt
		tmdbAPIBase = prevTmdb
	}()

	ctx := context.Background()
	regional, err := FetchTraktRegionalTrending(ctx, "test-cid", "")
	if err != nil {
		t.Fatalf("FetchTraktRegionalTrending error: %v", err)
	}
	if len(regional) != 4 {
		t.Fatalf("expected 4 Trakt regional African items, got %d: %+v", len(regional), regional)
	}
	for _, c := range regional {
		if !c.IsRegionalAfrican || c.OriginCountry != "KE/ZA" {
			t.Fatalf("expected IsRegionalAfrican & KE/ZA tag, got %+v", c)
		}
	}

	tmdbAfrica, err := FetchTMDBAfricanTrending(ctx, "test-tmdb")
	if err != nil {
		t.Fatalf("FetchTMDBAfricanTrending error: %v", err)
	}
	if len(tmdbAfrica) != 4 {
		t.Fatalf("expected 4 TMDB local/African items, got %d: %+v", len(tmdbAfrica), tmdbAfrica)
	}
	foundWatchKE := false
	foundLocalOrigin := false
	for _, c := range tmdbAfrica {
		if c.Title == "Severance" && c.IsRegionalAfrican && !c.IsLocalOrigin && c.OriginCountry == "KE" {
			foundWatchKE = true
		}
		if c.Title == "Blood & Water" && c.IsRegionalAfrican && c.IsLocalOrigin {
			foundLocalOrigin = true
		}
	}
	if !foundWatchKE || !foundLocalOrigin {
		t.Fatalf("expected watch_region=KE (IsLocalOrigin=false) and origin_country=KE|ZA (IsLocalOrigin=true), got %+v", tmdbAfrica)
	}

	netflixCands, err := FetchTMDBNetflix(ctx, "test-tmdb")
	if err != nil {
		t.Fatalf("FetchTMDBNetflix error: %v", err)
	}
	if len(netflixCands) != 4 {
		t.Fatalf("expected 4 Netflix candidates, got %d: %+v", len(netflixCands), netflixCands)
	}
	topRatedFound := 0
	for _, c := range netflixCands {
		if !c.IsNetflix {
			t.Fatalf("expected IsNetflix=true, got %+v", c)
		}
		if c.IsNetflixTopRated {
			topRatedFound++
		}
	}
	if topRatedFound < 2 {
		t.Fatalf("expected both series and movie top-rated Netflix items, got %d", topRatedFound)
	}
}

func TestResolveTitleGuardRejectsUnrelatedMismatches(t *testing.T) {
	if !IsSyntheticPlaceholderTitle("Viu Series #38379") || !IsSyntheticPlaceholderTitle("SkyCast Movie #99") {
		t.Fatalf("expected synthetic placeholder titles to be detected")
	}
	if IsSyntheticPlaceholderTitle("The Polygamist") {
		t.Fatalf("did not expect real title to be treated as placeholder")
	}
	if !TitlesCloselyMatch("The Polygamist", "Polygamist") {
		t.Fatalf("expected loose 'The' match to succeed")
	}
	if TitlesCloselyMatch("Viu Series #38379", "From Pole to Pole") {
		t.Fatalf("expected synthetic placeholder not to match unrelated show")
	}
	if TitlesCloselyMatch("Love", "Love Is Blind") {
		t.Fatalf("expected single-word title not to blindly match multi-word show")
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasPrefix(r.URL.Path, "/search/show"):
			q := r.URL.Query().Get("query")
			if strings.Contains(strings.ToLower(q), "polygamist") {
				_, _ = w.Write([]byte(`[{"show":{"title":"Polygamist","year":2024,"ids":{"trakt":888,"tmdb":99888}}}]`))
				return
			}
			_, _ = w.Write([]byte(`[{"show":{"title":"From Pole to Pole","year":2024,"ids":{"trakt":123,"tmdb":456}}}]`))
		case strings.HasPrefix(r.URL.Path, "/search/tv"):
			q := r.URL.Query().Get("query")
			if strings.Contains(strings.ToLower(q), "polygamist") {
				_, _ = w.Write([]byte(`{"results":[{"id":77711,"name":"Polygamist","first_air_date":"2024-03-01"}]}`))
				return
			}
			_, _ = w.Write([]byte(`{"results":[{"id":456,"name":"From Pole to Pole","first_air_date":"2024-01-01"}]}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	origTrakt, origTMDB := TraktAPIBase, tmdbAPIBase
	TraktAPIBase = srv.URL
	tmdbAPIBase = srv.URL
	defer func() {
		TraktAPIBase = origTrakt
		tmdbAPIBase = origTMDB
	}()

	ctx := context.Background()
	if ids, err := ResolveTraktMediaByTitle(ctx, "cid", "series", "Viu Series #38379", 0); err != nil || ids != nil {
		t.Fatalf("expected nil Trakt IDs for synthetic title, got %+v err=%v", ids, err)
	}
	if ids, err := ResolveTraktMediaByTitle(ctx, "cid", "series", "Completely Unrelated Show", 0); err != nil || ids != nil {
		t.Fatalf("expected nil Trakt IDs when candidate title mismatches, got %+v err=%v", ids, err)
	}
	if ids, err := ResolveTraktMediaByTitle(ctx, "cid", "series", "The Polygamist", 2024); err != nil || ids == nil || ids.Trakt != 888 {
		t.Fatalf("expected loose 'The Polygamist' match to resolve, got %+v err=%v", ids, err)
	}

	if id, err := ResolveTMDBID(ctx, "key", "series", "Viu Series #38379", 0); err != nil || id != 0 {
		t.Fatalf("expected 0 TMDB ID for synthetic title, got %d err=%v", id, err)
	}
	if id, err := ResolveTMDBID(ctx, "key", "series", "Completely Unrelated Show", 0); err != nil || id != 0 {
		t.Fatalf("expected 0 TMDB ID when candidate mismatches, got %d err=%v", id, err)
	}
	if id, err := ResolveTMDBID(ctx, "key", "series", "The Polygamist", 2024); err != nil || id != 77711 {
		t.Fatalf("expected loose 'The Polygamist' TMDB match, got %d err=%v", id, err)
	}
}
