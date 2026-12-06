package metadata

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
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
