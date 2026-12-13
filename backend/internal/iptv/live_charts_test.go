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
