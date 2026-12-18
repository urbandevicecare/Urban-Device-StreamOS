package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"streamflix-api/internal/iptv"
	"streamflix-api/internal/metadata"
	"streamflix-api/internal/sportsengine"
)

func TestParseViuScheduleTimeAndConvertToSlots(t *testing.T) {
	now := time.Date(2026, 12, 18, 17, 0, 0, 0, time.UTC)

	ts1, ok1 := ParseViuScheduleTime("2026-12-18 16:30:00", "UTC")
	if !ok1 || ts1.Hour() != 16 || ts1.Minute() != 30 {
		t.Fatalf("expected 16:30 UTC, got ok=%v time=%v", ok1, ts1)
	}
	ts2, ok2 := ParseViuScheduleTime("2026-12-18 19:30:00", "UTC+3")
	if !ok2 || ts2.Hour() != 16 || ts2.Minute() != 30 {
		t.Fatalf("expected UTC+3 shifted to 16:30 UTC, got ok=%v time=%v", ok2, ts2)
	}
	ts3, ok3 := ParseViuScheduleTime("2026-12-18 16:30:00+0000", "")
	if !ok3 || ts3.Hour() != 16 || ts3.Minute() != 30 {
		t.Fatalf("expected +0000 parsed cleanly, got ok=%v time=%v", ok3, ts3)
	}

	rawSched := []viuEPGScheduleItem{
		{
			Name:        "Premier League Live: Arsenal vs Chelsea",
			Description: "Live matchday coverage from Emirates Stadium.",
			TimeStart:   "2026-12-18 16:30:00",
			TimeEnd:     "2026-12-18 18:30:00",
			Timezone:    "UTC",
		},
		{
			Name:        "Match of the Day Analysis",
			Description: "Post-match highlights.",
			TimeStart:   "2026-12-18 18:30:00",
			TimeEnd:     "2026-12-18 20:00:00",
			Timezone:    "UTC",
		},
	}
	slots := ConvertViuScheduleToEPGSlots("viu_ch_500", "Sky Sports Premier League", "Sports", "https://img/sky.png", rawSched, now)
	if len(slots) != 2 {
		t.Fatalf("expected 2 Viu EPG slots, got %d: %+v", len(slots), slots)
	}
	if !slots[0].IsLiveNow || slots[0].Title != "Premier League Live: Arsenal vs Chelsea" || slots[0].ProgressPct <= 0 {
		t.Fatalf("expected live Viu slot with progress, got %+v", slots[0])
	}
	if slots[1].IsLiveNow || slots[1].Title != "Match of the Day Analysis" {
		t.Fatalf("expected upcoming second slot, got %+v", slots[1])
	}
}

func TestFetchViuCatalogUncappedLiveAndScheduleV2Fallback(t *testing.T) {
	now := time.Now().UTC()
	var items []viuEPGItem
	for i := 1; i <= 400; i++ {
		item := viuEPGItem{
			StreamID:    json.RawMessage(string([]byte(`"` + string(rune('0'+i/100)) + `"`))),
			Name:        "UK: Sky Sports Premier League",
			StreamIcon:  "https://img/ch.png",
			Tags:        "UK Sports",
			CurrentShow: "Match Live",
		}
		item.StreamID, _ = json.Marshal(i)
		if i == 380 {
			item.Name = "PPV Live Event: Arsenal vs Liverpool"
			item.Tags = "Live Events, PPV"
			item.CurrentShow = "Arsenal vs Liverpool"
			item.Schedule = []viuEPGScheduleItem{
				{
					Name:        "Arsenal vs Liverpool",
					Description: "Live EPL clash",
					TimeStart:   now.Add(-15 * time.Minute).Format("2006-01-02 15:04:05"),
					TimeEnd:     now.Add(105 * time.Minute).Format("2006-01-02 15:04:05"),
					Timezone:    "UTC",
				},
			}
		} else {
			item.Name = "UK Channel " + item.Name + " " + string(rune('A'+(i%26)))
		}
		items = append(items, item)
	}
	// Make names unique so dedupe doesn't collapse them
	for i := range items {
		if i != 379 {
			items[i].Name = "World Channel " + string(rune('A'+(i/26))) + string(rune('A'+(i%26))) + " HD"
		}
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/api/4/home/tok123":
			_, _ = w.Write([]byte(`[]`))
		case r.URL.Path == "/epgjson.php":
			// Simulate legacy epgjson returning empty so epgjsonV2.php POST fallback is exercised
			_, _ = w.Write([]byte(`[]`))
		case r.URL.Path == "/epgjsonV2.php":
			_ = json.NewEncoder(w).Encode(items)
		default:
			_, _ = w.Write([]byte(`[]`))
		}
	}))
	defer srv.Close()

	origBase := viuAPIBase
	viuAPIBase = srv.URL
	defer func() { viuAPIBase = origBase }()

	live, _, err := FetchViuCatalog(context.Background(), "tok123")
	if err != nil {
		t.Fatalf("FetchViuCatalog failed: %v", err)
	}
	if len(live) < 400 {
		t.Fatalf("expected uncapped 400+ live channels from FetchViuCatalog, got %d", len(live))
	}
	var foundPPV bool
	for _, ch := range live {
		if ch.ID == "viu_ch_380" {
			foundPPV = true
			if ch.SportCategory != "PPV / Live Events" || ch.GroupTitle != "Sports" || len(ch.EPGSlots) == 0 {
				t.Fatalf("expected PPV Live Event channel classified with Viu schedule slots, got %+v", ch)
			}
		}
	}
	if !foundPPV {
		t.Fatalf("expected channel #380 beyond old 350 cap to be indexed")
	}
}

func TestViuEPGPriorityOverXMLTVAndFixtureChannelMatching(t *testing.T) {
	now := time.Now().UTC()
	channels := []PrivateIPTVItemDTO{
		{
			ID:         "iptv_sky_pl",
			Name:       "Sky Sports Premier League",
			GroupTitle: "Sports",
			Provider:   "xtream",
			StreamURL:  "http://iptv.example/skypl.m3u8",
			NowPlaying: "Generic Football Repeat",
		},
		{
			ID:         "viu_sky_pl",
			Name:       "Sky Sports Premier League",
			GroupTitle: "Sports",
			Provider:   "viu",
			StreamURL:  "/api/v1/user/viu/play?kind=live&code=10",
			NowPlaying: "Super Sunday: Arsenal vs Chelsea",
			EPGSlots: []iptv.EPGSlotDTO{
				{
					ID:        "viu-slot-1",
					Title:     "Super Sunday: Arsenal vs Chelsea",
					Category:  "Sports",
					StartTime: now.Add(-15 * time.Minute).Format(time.RFC3339),
					EndTime:   now.Add(90 * time.Minute).Format(time.RFC3339),
					IsLiveNow: true,
				},
			},
		},
		{
			ID:         "viu_ent_1",
			Name:       "BBC One UK",
			GroupTitle: "Entertainment",
			Provider:   "viu",
			StreamURL:  "/api/v1/user/viu/play?kind=live&code=20",
			NowPlaying: "Strictly Come Dancing",
		},
	}

	s := &Server{}
	enriched, rows := s.enrichPrivateChannelsWithEPGAt(context.Background(), channels, false, now)
	if len(enriched) != 3 || enriched[0].Provider != "viu" {
		t.Fatalf("expected Viu channels sorted before IPTV, got %+v", enriched)
	}
	var viuRowFound bool
	for _, r := range rows {
		if r.Channel.ID == "viu_sky_pl" && r.Channel.NowPlaying == "Super Sunday: Arsenal vs Chelsea" && len(r.Slots) > 0 {
			viuRowFound = true
		}
	}
	if !viuRowFound {
		t.Fatalf("expected Viu native schedule row prioritized in EPG rows")
	}

	// Query by upcoming match team name -> matches Viu native slot + BroadcasterKeys
	q := "arsenal"
	reason := matchLiveChannelAgainstQuery(enriched[0], q, CanonicalIPTVTitleKey(q), CanonicalChannelKey(q), []string{metadata.NormalizeTitle(q)})
	if reason != "Super Sunday: Arsenal vs Chelsea" {
		t.Fatalf("expected Viu schedule match reason for arsenal, got %q", reason)
	}

	fx := sportsengine.MatchFixture{
		ID:              "fx_ars_che",
		Title:           "Arsenal vs Chelsea",
		HomeTeam:        "Arsenal",
		AwayTeam:        "Chelsea",
		Competition:     "Premier League",
		BroadcasterKeys: []string{"skysportspremierleague"},
	}
	matched := MatchFixtureToPrivateChannels(fx, channels)
	if len(matched) == 0 || matched[0].ID != "viu_sky_pl" {
		t.Fatalf("expected Viu Sky Sports Premier League prioritized first for fixture, got %+v", matched)
	}
}

func TestConsolidatePrivateItemsMergesPipeUKAnd50FPSVariants(t *testing.T) {
	rawLive := []PrivateIPTVItemDTO{
		{ID: "viu_sky_uk", Name: "Sky Sports Premier League | UK", GroupTitle: "Sports", Provider: "viu", StreamURL: "/api/v1/user/viu/play?kind=live&code=101"},
		{ID: "viu_sky_50", Name: "Sky Sports Premier League | 50 FPS", GroupTitle: "Sports", Provider: "viu", StreamURL: "/api/v1/user/viu/play?kind=live&code=102"},
		{ID: "iptv_sky_sd", Name: "Sky Sports Premier League | SD", GroupTitle: "Sports", Provider: "xtream", StreamURL: "http://cdn.example/sd.m3u8"},
	}
	live, _ := ConsolidateAndPrioritizePrivateItems(rawLive, nil, "secret", false)
	if len(live) != 1 || live[0].Name != "Sky Sports Premier League" || len(live[0].Mirrors) != 3 {
		t.Fatalf("expected 1 consolidated Sky Sports Premier League channel with 3 selectable mirrors, got %+v", live)
	}
	var has50Fps bool
	for _, m := range live[0].Mirrors {
		if m.Quality == "50 FPS" {
			has50Fps = true
		}
	}
	if !has50Fps {
		t.Fatalf("expected 50 FPS mirror label in consolidated channel, got %+v", live[0].Mirrors)
	}
}
