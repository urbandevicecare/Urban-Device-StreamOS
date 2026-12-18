package api

import (
	"strings"
	"testing"
	"time"

	"streamflix-api/internal/sportsengine"
)

func TestNormalizeTeamKeyAliases(t *testing.T) {
	if NormalizeTeamKey("Man Utd") != NormalizeTeamKey("Manchester United FC") {
		t.Fatalf("expected Man Utd alias match")
	}
	if NormalizeTeamKey("Spurs") != NormalizeTeamKey("Tottenham Hotspur") {
		t.Fatalf("expected Spurs alias match")
	}
	if NormalizeTeamKey("PSG") != NormalizeTeamKey("Paris Saint-Germain") {
		t.Fatalf("expected PSG alias match")
	}
}

func TestBuildDueMatchAlertsForFavoriteTeamsAndReminders(t *testing.T) {
	now := time.Date(2026, 12, 18, 17, 15, 0, 0, time.UTC)
	favs := []FavoriteTeamDTO{
		{TeamKey: "arsenal", TeamName: "Arsenal"},
	}
	rems := []MatchReminderDTO{
		{FixtureID: "fx_barca", MatchTitle: "Barcelona vs Atletico Madrid", KickoffISO: now.Add(15 * time.Minute).Format(time.RFC3339)},
	}
	fixtures := []sportsengine.MatchFixture{
		{
			ID:              "fx_ars",
			Title:           "Arsenal vs Chelsea",
			HomeTeam:        "Arsenal",
			AwayTeam:        "Chelsea",
			Competition:     "Premier League",
			KickoffISO:      now.Add(12 * time.Minute).Format(time.RFC3339),
			MatchTimeUnix:   now.Add(12 * time.Minute).Unix(),
			BroadcasterKeys: []string{"skysportspremierleague"},
		},
		{
			ID:              "fx_barca",
			Title:           "Barcelona vs Atletico Madrid",
			HomeTeam:        "Barcelona",
			AwayTeam:        "Atletico Madrid",
			Competition:     "La Liga",
			KickoffISO:      now.Add(15 * time.Minute).Format(time.RFC3339),
			MatchTimeUnix:   now.Add(15 * time.Minute).Unix(),
			BroadcasterKeys: []string{"supersportlaliga"},
		},
		{
			ID:            "fx_later",
			Title:         "Arsenal vs Wolves",
			HomeTeam:      "Arsenal",
			AwayTeam:      "Wolves",
			Competition:   "Premier League",
			KickoffISO:    now.Add(4 * time.Hour).Format(time.RFC3339),
			MatchTimeUnix: now.Add(4 * time.Hour).Unix(),
		},
	}
	channels := []PrivateIPTVItemDTO{
		{ID: "viu_sky_pl", Name: "Sky Sports Premier League", GroupTitle: "Sports", Provider: "viu", StreamURL: "/api/v1/user/viu/play?kind=live&code=1"},
		{ID: "iptv_ss_ll", Name: "SuperSport LaLiga", GroupTitle: "Sports", Provider: "xtream", StreamURL: "http://iptv.example/ll.m3u8"},
	}

	alerts := BuildDueMatchAlerts(favs, rems, fixtures, channels, now)
	if len(alerts) != 2 {
		t.Fatalf("expected 2 due alerts (favorite Arsenal + reminder Barca, ignoring 4h later), got %d: %+v", len(alerts), alerts)
	}
	if alerts[0].FixtureID != "fx_ars" || alerts[0].ChannelID != "viu_sky_pl" || alerts[0].Reason != "favorite_team" {
		t.Fatalf("unexpected first alert: %+v", alerts[0])
	}
	if alerts[1].FixtureID != "fx_barca" || alerts[1].ChannelID != "iptv_ss_ll" || alerts[1].Reason != "reminder" {
		t.Fatalf("unexpected second alert: %+v", alerts[1])
	}

	subj, txt, htm := BuildMatchReminderEmail("Arsenal vs Chelsea", "Premier League", "Sky Sports Premier League", "17:30 UTC", "")
	if !strings.Contains(subj, "Arsenal vs Chelsea") || !strings.Contains(txt, "Sky Sports Premier League") || !strings.Contains(htm, "Watch on StreamOS") {
		t.Fatalf("unexpected email reminder content: subj=%q", subj)
	}
}
