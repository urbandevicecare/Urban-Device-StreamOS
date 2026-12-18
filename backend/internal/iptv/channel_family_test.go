package iptv

import "testing"

func TestQualityGroupingAndCountryVsUSStateAffiliates(t *testing.T) {
	// 1. Quality tiers extracted cleanly
	cases := []struct {
		name string
		wantQ string
		wantH int
	}{
		{"SuperSport Premier League 340p", "360p", 360},
		{"SuperSport Premier League 720p", "720p", 720},
		{"SuperSport Premier League [FHD]", "1080p", 1080},
		{"SuperSport Premier League 4K UHD", "4K", 2160},
	}
	var keys []string
	for _, tc := range cases {
		q, h := ExtractChannelQualityTier(tc.name, "")
		if q != tc.wantQ || h != tc.wantH {
			t.Fatalf("%q quality=(%q,%d), want (%q,%d)", tc.name, q, h, tc.wantQ, tc.wantH)
		}
		k, clean := CanonicalChannelGroupingKey(tc.name)
		if clean != "SuperSport Premier League" {
			t.Fatalf("%q clean=%q, want 'SuperSport Premier League'", tc.name, clean)
		}
		keys = append(keys, k)
	}
	for i := 1; i < len(keys); i++ {
		if keys[i] != keys[0] {
			t.Fatalf("expected all SuperSport Premier League qualities to share key %q, got %v", keys[0], keys)
		}
	}

	// Numbered channels stay distinct
	k1, _ := CanonicalChannelGroupingKey("TNT Sports 1 FHD")
	k2, _ := CanonicalChannelGroupingKey("TNT Sports 2 FHD")
	if k1 == k2 {
		t.Fatalf("expected TNT Sports 1 and 2 to stay separate (%q)", k1)
	}

	// 2. US vs UK country editions stay separate channels
	usKey, _ := CanonicalChannelGroupingKey("Cartoon Network US")
	ukKey, _ := CanonicalChannelGroupingKey("UK: Cartoon Network HD")
	if usKey == ukKey {
		t.Fatalf("expected Cartoon Network US (%q) != UK (%q)", usKey, ukKey)
	}
	bbcUS, _, _ := ClassifyChannelFamily("BBC News US")
	bbcUK, _, _ := ClassifyChannelFamily("UK: BBC News HD")
	if bbcUS == bbcUK {
		t.Fatalf("expected BBC News US (%q) and BBC News UK (%q) separate", bbcUS, bbcUK)
	}

	// 3. US state/city/callsign affiliates collapse into single mainstream national flagship
	for _, aff := range []string{"CBS Florida", "CBS Alaska", "CBS Washington", "CBS (WCBS)", "CBS Miami"} {
		ak, al, reg := DetectUSNetworkAffiliate(aff)
		if ak != "net:cbs:us" || al != "CBS" {
			t.Fatalf("%q -> (%q, %q), want (net:cbs:us, CBS)", aff, ak, al)
		}
		_ = reg
	}
	// Distinct CBS sub-brands do NOT collapse into CBS local affiliate
	if ak, _, _ := DetectUSNetworkAffiliate("CBS Sports Network"); ak != "" {
		t.Fatalf("CBS Sports Network must not collapse as CBS affiliate, got %q", ak)
	}
	if ak, _, _ := DetectUSNetworkAffiliate("CBS News"); ak != "" {
		t.Fatalf("CBS News must not collapse as CBS affiliate, got %q", ak)
	}

	// 4. GroupLiveChannelDTOs merges qualities and US state affiliates into clean single entries
	grouped := GroupLiveChannelDTOs([]LiveChannelDTO{
		{ID: "ss340", Name: "SuperSport Premier League 340p", StreamURL: "http://cdn/ss340.m3u8", SourceType: "hls", Category: "Sports"},
		{ID: "ss1080", Name: "SuperSport Premier League 1080p", StreamURL: "http://cdn/ss1080.m3u8", SourceType: "hls", Category: "Sports"},
		{ID: "ss4k", Name: "SuperSport Premier League 4K", StreamURL: "http://cdn/ss4k.m3u8", SourceType: "hls", Category: "Sports"},
		{ID: "cbs_fl", Name: "CBS Florida", StreamURL: "http://cdn/cbsfl.m3u8", SourceType: "hls", Category: "Entertainment"},
		{ID: "cbs_ak", Name: "CBS Alaska", StreamURL: "http://cdn/cbsak.m3u8", SourceType: "hls", Category: "Entertainment"},
		{ID: "cbs_wa", Name: "CBS Washington", StreamURL: "http://cdn/cbswa.m3u8", SourceType: "hls", Category: "Entertainment"},
	})
	if len(grouped) != 2 {
		t.Fatalf("expected 2 grouped channels (SuperSport PL + CBS), got %d: %+v", len(grouped), grouped)
	}
	var ssOut, cbsOut *LiveChannelDTO
	for i := range grouped {
		if grouped[i].Name == "SuperSport Premier League" {
			ssOut = &grouped[i]
		} else if grouped[i].Name == "CBS" {
			cbsOut = &grouped[i]
		}
	}
	if ssOut == nil || len(ssOut.Mirrors) != 3 || ssOut.Mirrors[0].Quality != "1080p" {
		t.Fatalf("expected SuperSport Premier League with 3 quality mirrors starting 1080p, got %+v", ssOut)
	}
	if cbsOut == nil || len(cbsOut.Mirrors) != 3 {
		t.Fatalf("expected single CBS entry with 3 state backup mirrors, got %+v", cbsOut)
	}

	// 5. English priority ranks English networks ahead of foreign-tagged streams
	if ChannelEnglishPriorityScore("BBC One", "Entertainment", "UK") <= ChannelEnglishPriorityScore("TF1 FR", "Entertainment", "") {
		t.Fatalf("expected English UK channel to score above FR foreign channel")
	}

	// 6. Pipe-separated stream variants ("| UK", "| 50 FPS", "| HD", "| SD") collapse into ONE channel with selectable mirrors
	skyGrouped := GroupLiveChannelDTOs([]LiveChannelDTO{
		{ID: "sky_uk", Name: "Sky Sports Premier League | UK", StreamURL: "http://cdn/sky-uk.m3u8", SourceType: "hls", Category: "Sports"},
		{ID: "sky_50", Name: "Sky Sports Premier League | 50 FPS", StreamURL: "http://cdn/sky-50fps.m3u8", SourceType: "hls", Category: "Sports"},
		{ID: "sky_sd", Name: "Sky Sports Premier League | SD", StreamURL: "http://cdn/sky-sd.m3u8", SourceType: "hls", Category: "Sports"},
	})
	if len(skyGrouped) != 1 || skyGrouped[0].Name != "Sky Sports Premier League" || len(skyGrouped[0].Mirrors) != 3 {
		t.Fatalf("expected Sky Sports Premier League | UK / 50 FPS / SD merged into 1 channel with 3 mirrors, got %+v", skyGrouped)
	}
	var has50FpsLabel bool
	for _, m := range skyGrouped[0].Mirrors {
		if m.Quality == "50 FPS" {
			has50FpsLabel = true
		}
	}
	if !has50FpsLabel {
		t.Fatalf("expected 50 FPS selectable mirror label preserved, got %+v", skyGrouped[0].Mirrors)
	}

	// 7. Telemundo / Univision affiliates collapse into one national flagship while staying Entertainment (not Sports)
	tmGrouped := GroupLiveChannelDTOs([]LiveChannelDTO{
		{ID: "tm1", Name: "Telemundo 51 Miami", StreamURL: "http://cdn/tm1.m3u8", SourceType: "hls", Category: "Entertainment"},
		{ID: "tm2", Name: "Telemundo 47 New York", StreamURL: "http://cdn/tm2.m3u8", SourceType: "hls", Category: "Entertainment"},
		{ID: "tm3", Name: "Telemundo Los Angeles", StreamURL: "http://cdn/tm3.m3u8", SourceType: "hls", Category: "Entertainment"},
		{ID: "tm4", Name: "Telemundo East", StreamURL: "http://cdn/tm4.m3u8", SourceType: "hls", Category: "Entertainment"},
		{ID: "tm5", Name: "Telemundo HD", StreamURL: "http://cdn/tm5.m3u8", SourceType: "hls", Category: "Entertainment"},
		{ID: "tm6", Name: "US: Telemundo Puerto Rico", StreamURL: "http://cdn/tm6.m3u8", SourceType: "hls", Category: "Entertainment"},
		{ID: "tm7", Name: "Telemundo WSCV", StreamURL: "http://cdn/tm7.m3u8", SourceType: "hls", Category: "Entertainment"},
		{ID: "uv1", Name: "Univision 34 Los Angeles", StreamURL: "http://cdn/uv1.m3u8", SourceType: "hls", Category: "Entertainment"},
		{ID: "uv2", Name: "Univision Miami", StreamURL: "http://cdn/uv2.m3u8", SourceType: "hls", Category: "Entertainment"},
	})
	if len(tmGrouped) != 2 {
		t.Fatalf("expected 7 Telemundo + 2 Univision affiliates to collapse into 2 national channels, got %d: %+v", len(tmGrouped), tmGrouped)
	}
	if tmGrouped[0].Name != "Telemundo" || len(tmGrouped[0].Mirrors) != 7 {
		t.Fatalf("expected Telemundo with 7 mirrors, got name=%q mirrors=%d", tmGrouped[0].Name, len(tmGrouped[0].Mirrors))
	}

	// 8. Sportsnet regional feeds collapse into one "Sportsnet" while Sportsnet One / World remain separate
	snGrouped := GroupLiveChannelDTOs([]LiveChannelDTO{
		{ID: "sn_e", Name: "Sportsnet East", StreamURL: "http://cdn/sne.m3u8", SourceType: "hls", Category: "Sports"},
		{ID: "sn_w", Name: "Sportsnet West", StreamURL: "http://cdn/snw.m3u8", SourceType: "hls", Category: "Sports"},
		{ID: "sn_o", Name: "Sportsnet Ontario", StreamURL: "http://cdn/sno.m3u8", SourceType: "hls", Category: "Sports"},
		{ID: "sn_1", Name: "Sportsnet One", StreamURL: "http://cdn/sn1.m3u8", SourceType: "hls", Category: "Sports"},
		{ID: "sn_wd", Name: "Sportsnet World", StreamURL: "http://cdn/snwd.m3u8", SourceType: "hls", Category: "Sports"},
	})
	if len(snGrouped) != 3 {
		t.Fatalf("expected Sportsnet East/West/Ontario collapsed + Sportsnet One & World kept separate (3 total), got %d: %+v", len(snGrouped), snGrouped)
	}

	// 9. Transparent PNG TV logo preference upgrades opaque provider thumbnails
	curatedPNG := "https://raw.githubusercontent.com/tv-logo/tv-logos/main/countries/united-kingdom/sky-sports-premier-league-uk.png"
	if got := PreferTransparentChannelLogo("https://cdn.example.com/boxy-thumb.jpg", curatedPNG); got != curatedPNG {
		t.Fatalf("expected opaque jpg upgraded to curated transparent png, got %q", got)
	}

	// 10. Telemundo tracked spec uses Entertainment UI category instead of polluting Sports tab
	if sp, ok := MatchTrackedChannel("Telemundo 51 Miami", ""); !ok || sp.UICategory != "Entertainment" {
		t.Fatalf("expected Telemundo tracked spec UI category 'Entertainment', got ok=%v cat=%q", ok, sp.UICategory)
	}
}
