package iptv

import (
	"context"
	"testing"
	"time"
)

func TestTrackedChannelsNoCrossCategoryCollisions(t *testing.T) {
	collisions := AuditTrackedChannelKeyCollisions()
	if len(collisions) > 0 {
		t.Fatalf("found %d tracked channel MatchKey collisions across categories: %+v", len(collisions), collisions)
	}
}

func TestDiscoveryChannelDoesNotMatchDiscoveryPlusSports(t *testing.T) {
	cases := []struct {
		raw      string
		wantName string
		wantCat  string
		wantHint string
	}{
		{"UK: Discovery Channel HD", "Discovery Channel", "Documentary", "DiscoveryChannel.us"},
		{"Discovery Channel", "Discovery Channel", "Documentary", "DiscoveryChannel.us"},
		{"Discovery Science", "Discovery Science", "Documentary", "ScienceChannel.us"},
		{"discovery+", "discovery+", "Sports", "TNTSports1.uk"},
		{"UK: Paramount Network HD", "Paramount Network", "Entertainment", "ParamountNetwork.us"},
		{"Paramount+", "Paramount+", "Sports", "API_Schedule_Only"},
		{"ESPN", "ESPN", "Sports", "ESPN.us"},
		{"ESPN+", "ESPN+", "Sports", "API_Schedule_Only"},
		{"RTL", "RTL", "Sports", "RTL.de"},
		{"RTL+", "RTL+", "Sports", "API_Schedule_Only"},
	}
	for _, tc := range cases {
		sp, ok := MatchTrackedChannel(tc.raw, "")
		if !ok {
			t.Fatalf("expected %q to match tracked channel registry", tc.raw)
		}
		if sp.Name != tc.wantName || sp.UICategory != tc.wantCat || sp.EPGIDHint != tc.wantHint {
			t.Fatalf("%q matched (%q, cat=%q, hint=%q); want (%q, cat=%q, hint=%q)",
				tc.raw, sp.Name, sp.UICategory, sp.EPGIDHint, tc.wantName, tc.wantCat, tc.wantHint)
		}
	}
}

func TestEPGAccuracySanityGuardRejectsFootballOnNonSportsChannels(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Minute)

	// Seed clean Discovery documentary schedule and a separate discovery+ football schedule
	StorePopularOnlineEPGForTest("Discovery Channel", []struct {
		Title, Description, Category, IconURL string
		StartTime, EndTime                    time.Time
	}{
		{
			Title:       "How It's Made",
			Description: "Manufacturing science and engineering.",
			Category:    "Documentary",
			StartTime:   now.Add(-10 * time.Minute),
			EndTime:     now.Add(50 * time.Minute),
		},
	})
	StorePopularOnlineEPGForTest("discovery+", []struct {
		Title, Description, Category, IconURL string
		StartTime, EndTime                    time.Time
	}{
		{
			Title:       "Premier League: Arsenal v Chelsea",
			Description: "Live football from Emirates Stadium.",
			Category:    "Sports",
			StartTime:   now.Add(-10 * time.Minute),
			EndTime:     now.Add(110 * time.Minute),
		},
	})
	defer func() {
		popularEPGMu.Lock()
		delete(popularEPGByNormKey, "discovery")
		delete(popularEPGByNormKey, "discoveryplus")
		delete(popularEPGByNormKey, "cartoonnetwork")
		popularEPGMu.Unlock()
	}()

	discSlots := LookupPopularOnlineEPG(context.Background(), "ch_disc", "UK: Discovery Channel HD", "Documentary", "", now)
	if len(discSlots) != 1 || discSlots[0].Title != "How It's Made" {
		t.Fatalf("expected Discovery Channel to receive Documentary EPG, got %+v", discSlots)
	}

	plusSlots := LookupPopularOnlineEPG(context.Background(), "ch_dplus", "discovery+", "Sports", "", now)
	if len(plusSlots) != 1 || plusSlots[0].Title != "Premier League: Arsenal v Chelsea" {
		t.Fatalf("expected discovery+ to retain Sports football EPG, got %+v", plusSlots)
	}

	// Poison a Kids channel with football EPG and confirm LookupPopularOnlineEPG rejects it
	StorePopularOnlineEPGForTest("Cartoon Network", []struct {
		Title, Description, Category, IconURL string
		StartTime, EndTime                    time.Time
	}{
		{
			Title:       "UEFA Champions League: Real Madrid v Bayern Munich",
			Description: "Live quarter-final.",
			Category:    "Football",
			StartTime:   now.Add(-10 * time.Minute),
			EndTime:     now.Add(110 * time.Minute),
		},
	})
	if badSlots := LookupPopularOnlineEPG(context.Background(), "ch_cn", "US: Cartoon Network", "Kids", "", now); len(badSlots) != 0 {
		t.Fatalf("expected genre sanity guard to reject football on Kids channel, got %+v", badSlots)
	}

	// Confirm general flagship broadcasters (e.g. NBC / BBC One) can still carry sports events
	sportsSlot := []EPGSlotDTO{{
		Title:    "Premier League: Liverpool v Man City",
		Category: "Sports",
	}}
	if ok, reason := AssessEPGSlotsAccuracy("BBC One", "Entertainment", "UK_Flagship_And_Cinema", sportsSlot); !ok {
		t.Fatalf("expected general flagship channel to allow sports event, got mismatch: %s", reason)
	}
}

func TestBuildEPGAuditReportDetectsMismatches(t *testing.T) {
	rep := BuildEPGAuditReport([]EPGAuditChannelInput{
		{
			ChannelID:   "disc1",
			ChannelName: "Discovery Channel",
			Category:    "Documentary",
			MatchSource: "db_or_xmltv",
			Slots: []EPGSlotDTO{
				{Title: "Premier League: Arsenal v Tottenham", Category: "Sports"},
			},
		},
		{
			ChannelID:   "natgeo1",
			ChannelName: "National Geographic",
			Category:    "Documentary",
			MatchSource: "db_or_xmltv",
			Slots: []EPGSlotDTO{
				{Title: "Secrets of the Whales", Category: "Documentary"},
			},
		},
	})
	if rep.MismatchCount != 1 || rep.VerifiedCount != 1 {
		t.Fatalf("expected 1 mismatch and 1 verified, got mismatch=%d verified=%d", rep.MismatchCount, rep.VerifiedCount)
	}
	if len(rep.Mismatches) != 1 || rep.Mismatches[0].ChannelID != "disc1" {
		t.Fatalf("expected Discovery Channel flagged in audit mismatches, got %+v", rep.Mismatches)
	}

	// Reject kids cartoons on News/Documentary channels and news bulletins on Kids channels
	if ok, reason := AssessEPGSlotsAccuracy("CNN", "News", "Global_News", []EPGSlotDTO{
		{Title: "SpongeBob SquarePants", Category: "Kids"},
		{Title: "Paw Patrol", Category: "Cartoons"},
	}); ok {
		t.Fatalf("expected kids schedule on CNN to fail accuracy check")
	} else if reason == "" {
		t.Fatalf("expected non-empty mismatch reason")
	}

	if ok, _ := AssessEPGSlotsAccuracy("Cartoon Network", "Kids", "Cartoons_And_Kids", []EPGSlotDTO{
		{Title: "CNN Newsroom", Category: "News"},
		{Title: "BBC News at Six", Category: "News"},
	}); ok {
		t.Fatalf("expected rolling news schedule on Cartoon Network to fail accuracy check")
	}
}

func TestLiveUpcomingBalancedMixPrioritizesEntertainmentAndTopMensFootball(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Minute)
	makeSlot := func(id, title, cat string) []EPGSlotDTO {
		return []EPGSlotDTO{{
			ID:        id,
			Title:     title,
			Category:  cat,
			StartTime: now.Add(-10 * time.Minute).Format(time.RFC3339),
			EndTime:   now.Add(50 * time.Minute).Format(time.RFC3339),
			IsLiveNow: true,
		}}
	}

	candidates := []ChannelMatchCandidate{
		// 6 Entertainment channels
		{ID: "ent_1", Name: "HBO", Category: "Entertainment", Tracked: true, PopularityScore: 150, Slots: makeSlot("e1", "The Last of Us", "Entertainment")},
		{ID: "ent_2", Name: "AMC", Category: "Entertainment", Tracked: true, PopularityScore: 145, Slots: makeSlot("e2", "Better Call Saul", "Entertainment")},
		{ID: "ent_3", Name: "FX", Category: "Entertainment", Tracked: true, PopularityScore: 140, Slots: makeSlot("e3", "Shogun", "Entertainment")},
		{ID: "ent_4", Name: "Sky One", Category: "Entertainment", Tracked: true, PopularityScore: 138, Slots: makeSlot("e4", "Gangs of London", "Entertainment")},
		{ID: "ent_5", Name: "USA Network", Category: "Entertainment", Tracked: true, PopularityScore: 135, Slots: makeSlot("e5", "Suits", "Entertainment")},
		{ID: "ent_6", Name: "M-Net", Category: "Entertainment", Tracked: true, PopularityScore: 132, Slots: makeSlot("e6", "Legacy", "Entertainment")},
		// 3 Cartoon / Kids channels
		{ID: "kid_1", Name: "Cartoon Network", Category: "Kids", TrackGroup: "Cartoons_And_Kids", Tracked: true, PopularityScore: 130, Slots: makeSlot("k1", "Adventure Time", "Kids")},
		{ID: "kid_2", Name: "Nickelodeon", Category: "Kids", TrackGroup: "Cartoons_And_Kids", Tracked: true, PopularityScore: 128, Slots: makeSlot("k2", "SpongeBob SquarePants", "Kids")},
		{ID: "kid_3", Name: "Boomerang", Category: "Kids", TrackGroup: "Cartoons_And_Kids", Tracked: true, PopularityScore: 125, Slots: makeSlot("k3", "Tom and Jerry", "Kids")},
		// 3 News channels
		{ID: "news_1", Name: "BBC News", Category: "News", TrackGroup: "Global_News", Tracked: true, PopularityScore: 134, Slots: makeSlot("n1", "Global Briefing", "News")},
		{ID: "news_2", Name: "CNN", Category: "News", TrackGroup: "Global_News", Tracked: true, PopularityScore: 131, Slots: makeSlot("n2", "Anderson Cooper 360", "News")},
		{ID: "news_3", Name: "Al Jazeera", Category: "News", TrackGroup: "Global_News", Tracked: true, PopularityScore: 124, Slots: makeSlot("n3", "NewsHour", "News")},
		// 3 Football channels: mix a Women's/U21 match and EPL/UCL top men's matches
		{ID: "foot_minor", Name: "Arena Sport 1", Category: "Sports", Tracked: true, PopularityScore: 148, Slots: makeSlot("f0", "WSL Women's League: Arsenal Women v Chelsea Women", "Sports")},
		{ID: "foot_epl", Name: "Sky Sports Premier League", Category: "Sports", Tracked: true, PopularityScore: 160, Slots: makeSlot("f1", "Premier League: Liverpool v Arsenal", "Sports")},
		{ID: "foot_ucl", Name: "TNT Sports 1", Category: "Sports", Tracked: true, PopularityScore: 158, Slots: makeSlot("f2", "Champions League: Real Madrid v Bayern Munich", "Sports")},
	}

	out := MatchChartsAndSportsToChannels(candidates, nil, nil, now)
	if len(out) != 15 {
		t.Fatalf("expected all 15 unique-family channels in Live & Upcoming, got %d", len(out))
	}

	counts := map[string]int{}
	var footTitles []string
	for _, item := range out {
		b := classifyLiveUpcomingBucket(item, map[string]ChannelMatchCandidate{
			item.ChannelID: {Name: item.ChannelName, Category: item.Category},
		})
		counts[b]++
		if b == "football" {
			footTitles = append(footTitles, item.Title)
		}
	}

	if counts["entertainment"] <= counts["football"] || counts["entertainment"] <= counts["news"] || counts["entertainment"] <= counts["cartoon"] {
		t.Fatalf("expected Entertainment to hold the biggest share, got counts=%+v", counts)
	}
	if counts["football"] < 3 || counts["news"] < 3 || counts["cartoon"] < 3 {
		t.Fatalf("expected Football, News, and Cartoon buckets populated, got counts=%+v", counts)
	}
	// Verify Top European Men's leagues beat Women's/youth inside Football bucket!
	if len(footTitles) < 3 || footTitles[len(footTitles)-1] != "WSL Women's League: Arsenal Women v Chelsea Women" {
		t.Fatalf("expected EPL & Champions League men's matches ranked before non-men's match, got %v", footTitles)
	}
}

func TestShowArtworkLookupAndUpcomingEnrichment(t *testing.T) {
	StoreShowArtworkForTest(
		"The Last of Us",
		"Joel and Ellie travel across a post-apocalyptic America in search of hope.",
		"https://img.example.com/tlou-poster.jpg",
		"https://img.example.com/tlou-backdrop.jpg",
	)
	items := []LivePopularUpcomingDTO{
		{
			ID:             "epg-1",
			Title:          "New: The Last of Us (S02E01)",
			Category:       "Entertainment",
			SourceKind:     "epg",
			ChannelName:    "HBO",
			ChannelLogoURL: "https://img.example.com/hbo-logo.png",
			Backdrop:       "https://img.example.com/hbo-logo.png",
			Description:    "Streaming live on HBO.",
		},
	}
	EnrichPopularUpcomingArtwork(context.Background(), items, "")
	if items[0].PosterURL != "https://img.example.com/tlou-poster.jpg" {
		t.Fatalf("expected PosterURL enriched, got %q", items[0].PosterURL)
	}
	if items[0].Backdrop != "https://img.example.com/tlou-backdrop.jpg" {
		t.Fatalf("expected Backdrop upgraded from logo, got %q", items[0].Backdrop)
	}
	if items[0].Description == "Streaming live on HBO." || items[0].Description == "" {
		t.Fatalf("expected generic description replaced with show synopsis, got %q", items[0].Description)
	}
}

func TestNTVKenyaUsesRequestedYouTubeLiveStreamAndHandleExtractor(t *testing.T) {
	var found bool
	for _, src := range ListFreeLocalChannelSources() {
		if src.ID == "free_local_ntv" {
			found = true
			want := "https://www.youtube.com/embed/7e7oWCy-U8U?autoplay=1&rel=0"
			if src.Primary.StreamURL != want || src.Primary.SourceType != "iframe" {
				t.Fatalf("unexpected NTV Kenya primary stream: %+v, want %q", src.Primary, want)
			}
			break
		}
	}
	if !found {
		t.Fatalf("free_local_ntv not found in ListFreeLocalChannelSources")
	}
	got := extractYouTubeLiveEmbedFromHTML(`<link rel="canonical" href="https://www.youtube.com/live/7e7oWCy-U8U">`)
	if got != "https://www.youtube.com/embed/7e7oWCy-U8U?autoplay=1&rel=0" {
		t.Fatalf("unexpected extracted live embed URL: %q", got)
	}
}
