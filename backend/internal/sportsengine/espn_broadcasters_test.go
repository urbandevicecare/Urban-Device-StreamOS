package sportsengine

import (
	"testing"
	"time"
)

func TestParseESPNSoccerScoreboardAndTheSportsDBTVMerge(t *testing.T) {
	now := time.Date(2026, 12, 18, 15, 0, 0, 0, time.UTC)

	espnJSON := `{
		"leagues": [{"name": "English Premier League", "logos": [{"href": "https://img/epl.png"}]}],
		"events": [{
			"id": "704512",
			"date": "2026-12-19T17:30Z",
			"name": "Arsenal at Liverpool",
			"status": {"displayClock": "0'", "type": {"state": "pre", "shortDetail": "Sat, 12:30 PM EST"}},
			"competitions": [{
				"competitors": [
					{"homeAway": "home", "score": "0", "team": {"displayName": "Liverpool", "shortDisplayName": "Liverpool", "logo": "https://img/liv.png"}},
					{"homeAway": "away", "score": "0", "team": {"displayName": "Arsenal", "shortDisplayName": "Arsenal", "logo": "https://img/ars.png"}}
				],
				"broadcasts": [{"names": ["NBC", "USA Network"]}],
				"geoBroadcasts": [{"media": {"shortName": "Peacock"}}]
			}]
		}]
	}`

	espnFixtures := ParseESPNSoccerScoreboard(espnJSON, "eng.1", "Premier League", now)
	if len(espnFixtures) != 1 {
		t.Fatalf("expected 1 ESPN fixture, got %d", len(espnFixtures))
	}
	fx := espnFixtures[0]
	if fx.Title != "Liverpool vs Arsenal" || !fx.IsEPL || len(fx.Broadcasters) < 2 {
		t.Fatalf("unexpected parsed ESPN fixture: %+v", fx)
	}

	tsdbTVJSON := `{
		"tvevent": [
			{"strChannel": "Sky Sports Main Event", "strCountry": "United Kingdom"},
			{"strChannel": "SuperSport Premier League", "strCountry": "South Africa"}
		]
	}`
	stations := ParseTheSportsDBEventTV(tsdbTVJSON)
	if len(stations) != 2 {
		t.Fatalf("expected 2 TV stations from TheSportsDB, got %+v", stations)
	}

	// Simulate Camel1 live mirror for the same fixture to verify merge preserves Camel1 stream + adds TV stations
	camelLive := []MatchFixture{{
		ID:            "fx_cam_1",
		Title:         "Liverpool FC vs Arsenal FC",
		HomeTeam:      "Liverpool FC",
		AwayTeam:      "Arsenal FC",
		Competition:   "Premier League",
		MatchTimeUnix: fx.MatchTimeUnix,
		KickoffISO:    fx.KickoffISO,
		IsLive:        true,
		IsEPL:         true,
		StatusText:    "LIVE",
		Mirrors:       []ReplayMirror{{Label: "EN • HD Stream", URL: "camel-match://cam1", EmbedURL: "camel-match://cam1", Provider: ProviderCamelLive}},
		Provider:      ProviderCamelLive,
	}}
	tvMap := map[string][]string{
		canonicalTeamPairKey("Liverpool", "Arsenal"): stations,
	}
	merged := MergeFixturesWithBroadcasters(camelLive, nil, espnFixtures, tvMap)
	if len(merged) != 1 {
		t.Fatalf("expected Liverpool vs Arsenal deduplicated across Camel1+ESPN+TSDB, got %d", len(merged))
	}
	if len(merged[0].Mirrors) != 1 || merged[0].HomeLogo != "https://img/liv.png" {
		t.Fatalf("expected Camel1 stream mirror + ESPN crests preserved, got %+v", merged[0])
	}
	if len(merged[0].Broadcasters) < 4 {
		t.Fatalf("expected combined US/UK/Africa broadcasters, got %+v", merged[0].Broadcasters)
	}
}

func TestNormalizeBroadcasterStationNameAliases(t *testing.T) {
	disp, keys := NormalizeBroadcasterStationName("TNT Sports 1 (UK)")
	if disp != "TNT Sports 1" || len(keys) < 2 {
		t.Fatalf("expected normalized TNT Sports 1 keys, got %q %+v", disp, keys)
	}
	disp2, keys2 := NormalizeBroadcasterStationName("Canal + Foot")
	if disp2 != "Canal+ Foot" || keys2[1] != "canalplusfoot" {
		t.Fatalf("expected normalized Canal+ Foot keys, got %q %+v", disp2, keys2)
	}
}
