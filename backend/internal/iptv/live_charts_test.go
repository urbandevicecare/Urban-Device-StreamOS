package iptv

import (
	"testing"
	"time"
)

func TestTrackedChannelsDatabaseMatchingAndLogos(t *testing.T) {
	list := ListTrackedChannelsInMemory()
	if len(list) < 200 {
		t.Fatalf("expected >= 200 tracked channels loaded from JSON packs, got %d", len(list))
	}
	logoCount := 0
	for _, sp := range list {
		if sp.LogoURL != "" {
			logoCount++
		}
		if sp.Description == "" {
			t.Fatalf("tracked channel %q missing description", sp.Name)
		}
	}
	if logoCount < 200 {
		t.Fatalf("expected >= 200 tracked channels with verified logo URLs, got %d/%d", logoCount, len(list))
	}

	cases := []struct {
		raw      string
		wantGrp  string
		wantCat  string
		wantLogo bool
	}{
		{"ZA: SuperSport Máximo 2 HD", "English_Premier_League", "Sports", true},
		{"UK: BT Sport 1 FHD", "English_Premier_League", "Sports", true},
		{"UK: Sky Sports F1", "Formula_1", "Sports", true},
		{"ZA: SuperSport WWE", "Wrestling_WWE_AEW", "Sports", true},
		{"US: HBO East HD", "US_Premium_And_Cable", "Entertainment", true},
		{"UK: Sky Cinema Premiere", "UK_Flagship_And_Cinema", "Movies", true},
		{"KE: Citizen TV HD", "Kenya_Local_And_PayTV", "Entertainment", true},
		{"ZA: M-Net HD", "South_Africa_And_PanAfrican_DStv", "Entertainment", true},
		{"UK: MTV 90s", "Music", "Music", true},
		{"US: Cartoon Network HD", "Cartoons_And_Kids", "Kids", true},
		{"Global: Nat Geo Wild", "Documentaries_And_Wildlife", "Documentary", true},
		{"UK: BBC News", "Global_News", "News", true},
	}
	for _, tc := range cases {
		sp, ok := MatchTrackedChannel(tc.raw, "")
		if !ok {
			t.Fatalf("expected %q to match tracked channel database", tc.raw)
		}
		if sp.PartGroup != tc.wantGrp || sp.UICategory != tc.wantCat {
			t.Fatalf("%q matched %q group=%q ui=%q; want group=%q ui=%q",
				tc.raw, sp.Name, sp.PartGroup, sp.UICategory, tc.wantGrp, tc.wantCat)
		}
		if tc.wantLogo && sp.LogoURL == "" {
			t.Fatalf("expected logo for tracked match %q (%s)", tc.raw, sp.Name)
		}
	}
}

func TestChartsAndSportsStrictAvailableChannelMatching(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Minute)

	tvmHTML := []byte(`<a href="/networks/1/nbc">NBC</a> <a href="/networks/12/bbc-one">BBC One</a>`)
	netRanks := ParseTVMazeNetworksHTML(tvmHTML)
	if netRanks["nbc"] != 1 || netRanks["bbcone"] != 2 {
		t.Fatalf("unexpected TVMaze network ranks: %+v", netRanks)
	}

	nielsenHTML := []byte(`
		<table>
			<tr><th>PROGRAM</th><th>RANK</th><th>VIEWERS</th><th>HHLD</th><th>ORIGINATOR</th></tr>
			<tr><td>WHEEL OF FORTUNE (TUE)</td><td>1</td><td>9,324</td><td>5.2</td><td>CBS MEDIA VENTURES</td></tr>
			<tr><td>NIGHT COURT SPECIAL</td><td>2</td><td>7,100</td><td>4.1</td><td>NBC</td></tr>
		</table>`)
	nielsen := ParseNielsenTopTenHTML(nielsenHTML)
	if len(nielsen) != 2 || nielsen[0].Title != "Wheel Of Fortune" || nielsen[1].NetworkKey != "nbc" {
		t.Fatalf("unexpected Nielsen Top 10 parsed entries: %+v", nielsen)
	}

	barbJSON := []byte(`{"figures":[
		{"Broadcaster":"BBC","Programme Title":"Strictly Come Dancing: Series 24, Episode 17"},
		{"Broadcaster":"Channel 4","Programme Title":"The Great British Bake Off: Series 17, Episode 9"}
	]}`)
	barb, err := ParseBARBFiguresJSON(barbJSON)
	if err != nil || len(barb) != 2 || barb[0].Title != "Strictly Come Dancing" {
		t.Fatalf("unexpected BARB parsed figures: %+v err=%v", barb, err)
	}

	snap := &ChartsAndSportsSnapshot{
		FetchedAt:       now,
		PopularNetworks: netRanks,
		ChartShows:      append(barb, nielsen...),
		SportsEvents: []SportsUpcomingEntry{
			{
				ID:            "f1_next",
				Title:         "F1 British GP: Qualifying",
				SportKind:     "Formula 1",
				Competition:   "Formula 1",
				Badge:         "F1 RACING",
				StartTime:     now.Add(2 * time.Hour).Format(time.RFC3339),
				TimeLabel:     "In 2h",
				PreferredKeys: []string{"skysportsf1", "supersportmotorsport"},
				Score:         140,
			},
			{
				ID:            "boxing_missing",
				Title:         "Unmatched PPV Bout",
				SportKind:     "Boxing",
				Competition:   "Boxing",
				Badge:         "BOXING",
				PreferredKeys: []string{"imaginarynetwork99"},
				Score:         120,
			},
		},
	}

	// Only Sky Sports F1 and BBC One are available to the user; Channel 4 and imaginarynetwork99 are NOT!
	availableChannels := []ChannelMatchCandidate{
		{
			ID:         "ch_bbc1",
			Name:       "UK: BBC One HD",
			Category:   "Entertainment",
			LogoURL:    "https://img/bbc1.png",
			StreamURL:  "https://stream/bbc1.m3u8",
			SourceType: "hls",
			Slots: []EPGSlotDTO{
				{
					ID:        "sl_1",
					Title:     "Strictly Come Dancing",
					Category:  "Entertainment",
					StartTime: now.Add(-10 * time.Minute).Format(time.RFC3339),
					EndTime:   now.Add(50 * time.Minute).Format(time.RFC3339),
					IsLiveNow: true,
				},
			},
		},
		{
			ID:         "ch_f1",
			Name:       "Sky Sports F1",
			Category:   "Sports",
			LogoURL:    "https://img/f1.png",
			StreamURL:  "https://stream/f1.m3u8",
			SourceType: "hls",
			Tracked:    true,
		},
	}

	matched := MatchChartsAndSportsToChannels(availableChannels, snap, nil, now)
	if len(matched) != 2 {
		t.Fatalf("expected exactly 2 matched items (BBC One Strictly + Sky Sports F1), got %d: %+v", len(matched), matched)
	}
	if matched[0].ChannelID != "ch_bbc1" || matched[0].SourceBadge != "BARB #1" {
		t.Fatalf("expected live BARB match on BBC One first, got %+v", matched[0])
	}
	if matched[1].ChannelID != "ch_f1" || matched[1].SourceBadge != "F1 RACING" {
		t.Fatalf("expected F1 event bound directly to Sky Sports F1, got %+v", matched[1])
	}
}

func TestChannelFamilyGroupingAndMostPopularRepresentativeInHighlights(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Minute)

	// US and UK country editions stay separate channels, while numbered/quality clones in the same region group cleanly
	usFam, _, usDrop := ClassifyChannelFamily("BBC News US")
	ukFam, _, ukDrop := ClassifyChannelFamily("UK: BBC News HD")
	if usFam != "news:bbcnews:us" || ukFam != "news:bbcnews:uk" || usDrop || ukDrop {
		t.Fatalf("expected separate BBC News US (%q) and UK (%q) without dropping", usFam, ukFam)
	}
	for _, name := range []string{"BBC News 1", "BBC News 2", "BBC World News"} {
		fam, _, drop := ClassifyChannelFamily(name)
		if fam != "news:bbcnews" || drop {
			t.Fatalf("expected %q to classify as news:bbcnews without dropping, got fam=%q drop=%v", name, fam, drop)
		}
	}
	fam1, _, _ := ClassifyChannelFamily("BBC One London")
	fam2, _, _ := ClassifyChannelFamily("BBC Two HD")
	if fam1 == fam2 || fam1 == "news:bbcnews" {
		t.Fatalf("expected BBC One, BBC Two, and BBC News in distinct families, got %q vs %q", fam1, fam2)
	}

	snap := &ChartsAndSportsSnapshot{
		FetchedAt: now,
		ChartShows: []ChartShowEntry{
			{
				Title:      "World Business Report",
				Source:     "barb",
				Rank:       4,
				Network:    "BBC News",
				NetworkKey: "bbcnews",
				Badge:      "BARB #4",
				Score:      95,
			},
			{
				Title:      "Newsroom Live",
				Source:     "nielsen",
				Rank:       2,
				Network:    "CNN",
				NetworkKey: "cnn",
				Badge:      "NIELSEN #2",
				Score:      92,
			},
		},
	}

	// Put secondary clones FIRST in input order to verify national/international flagship wins within US/UK families!
	candidates := []ChannelMatchCandidate{
		{
			ID:              "bbc_news_2",
			Name:            "UK: BBC News 2",
			Category:        "News",
			PopularityScore: 60,
			Slots: []EPGSlotDTO{{
				ID:        "sl_b2",
				Title:     "World Business Report",
				Category:  "News",
				StartTime: now.Add(-10 * time.Minute).Format(time.RFC3339),
				EndTime:   now.Add(50 * time.Minute).Format(time.RFC3339),
				IsLiveNow: true,
			}},
		},
		{
			ID:              "bbc_news_uk",
			Name:            "UK: BBC News HD",
			Category:        "News",
			Tracked:         true,
			PopularityScore: 95,
			Slots: []EPGSlotDTO{{
				ID:        "sl_buk",
				Title:     "World Business Report",
				Category:  "News",
				StartTime: now.Add(-10 * time.Minute).Format(time.RFC3339),
				EndTime:   now.Add(50 * time.Minute).Format(time.RFC3339),
				IsLiveNow: true,
			}},
		},
		{
			ID:              "cnn_us_alt",
			Name:            "CNN US Backup",
			Category:        "News",
			PopularityScore: 72,
			Slots: []EPGSlotDTO{{
				ID:        "sl_cnn_uk",
				Title:     "Newsroom Live",
				Category:  "News",
				StartTime: now.Add(-10 * time.Minute).Format(time.RFC3339),
				EndTime:   now.Add(50 * time.Minute).Format(time.RFC3339),
				IsLiveNow: true,
			}},
		},
		{
			ID:              "cnn_us",
			Name:            "CNN US HD",
			Category:        "News",
			Tracked:         true,
			PopularityScore: 94,
			Slots: []EPGSlotDTO{{
				ID:        "sl_cnn_us",
				Title:     "Newsroom Live",
				Category:  "News",
				StartTime: now.Add(-10 * time.Minute).Format(time.RFC3339),
				EndTime:   now.Add(50 * time.Minute).Format(time.RFC3339),
				IsLiveNow: true,
			}},
		},
	}

	matched := MatchChartsAndSportsToChannels(candidates, snap, nil, now)
	if len(matched) != 2 {
		t.Fatalf("expected 1 slot for BBC News and 1 slot for CNN (2 total), got %d: %+v", len(matched), matched)
	}
	if matched[0].ChannelID != "bbc_news_uk" && matched[1].ChannelID != "bbc_news_uk" {
		t.Fatalf("expected UK flagship bbc_news_uk selected for BBC News group, got %+v", matched)
	}
	if matched[0].ChannelID != "cnn_us" && matched[1].ChannelID != "cnn_us" {
		t.Fatalf("expected US flagship cnn_us selected for CNN group, got %+v", matched)
	}
}

func TestMatchChartsAndSportsPrioritizesViuChannelsAndEPG(t *testing.T) {
	now := time.Now().UTC()
	candidates := []ChannelMatchCandidate{
		{
			ID:              "iptv_sky_pl",
			Name:            "Sky Sports Premier League",
			Category:        "Sports",
			Provider:        "xtream",
			StreamURL:       "http://iptv.example/skypl.m3u8",
			PopularityScore: 120,
		},
		{
			ID:              "viu_sky_pl",
			Name:            "Sky Sports Premier League",
			Category:        "Sports",
			Provider:        "viu",
			StreamURL:       "/api/v1/user/viu/play?kind=live&code=10",
			NowPlaying:      "Arsenal vs Chelsea",
			PopularityScore: 110,
			Slots: []EPGSlotDTO{{
				ID:        "viu-slot-pl",
				Title:     "Premier League: Arsenal vs Chelsea",
				Category:  "Sports",
				StartTime: now.Add(-10 * time.Minute).Format(time.RFC3339),
				EndTime:   now.Add(80 * time.Minute).Format(time.RFC3339),
				IsLiveNow: true,
			}},
		},
		{
			ID:              "viu_ent_1",
			Name:            "HBO",
			Category:        "Entertainment",
			Provider:        "viu",
			StreamURL:       "/api/v1/user/viu/play?kind=live&code=25",
			NowPlaying:      "The Last of Us Finale",
			PopularityScore: 100,
			Slots: []EPGSlotDTO{{
				ID:        "viu-slot-hbo",
				Title:     "The Last of Us Finale",
				Category:  "Entertainment",
				StartTime: now.Add(-5 * time.Minute).Format(time.RFC3339),
				EndTime:   now.Add(55 * time.Minute).Format(time.RFC3339),
				IsLiveNow: true,
			}},
		},
	}

	out := MatchChartsAndSportsToChannels(candidates, nil, nil, now)
	var gotViuSky, gotViuHBO bool
	for _, it := range out {
		if it.ChannelID == "iptv_sky_pl" {
			t.Fatalf("expected Viu channel to win family deduplication over xtream duplicate, got %+v", it)
		}
		if it.ChannelID == "viu_sky_pl" && it.Provider == "viu" {
			gotViuSky = true
		}
		if it.ChannelID == "viu_ent_1" && it.Title == "The Last of Us Finale" {
			gotViuHBO = true
		}
	}
	if !gotViuSky || !gotViuHBO {
		t.Fatalf("expected Viu sports & entertainment EPG items surfaced, got %+v", out)
	}
}
