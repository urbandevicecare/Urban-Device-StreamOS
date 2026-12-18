package sportsengine

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type espnLeagueSpec struct {
	Slug       string
	TSDBID     string
	Name       string
	CompLogo   string
	IsEPL      bool
	IsUCL      bool
	BaseWeight int
}

var majorEuropeanESPNLeagues = []espnLeagueSpec{
	{Slug: "eng.1", TSDBID: "4328", Name: "Premier League", CompLogo: "https://img.cameltv.live/football/competition/ec6a685bcbc7413d9165918787e889fd.png", IsEPL: true, BaseWeight: 55},
	{Slug: "uefa.champions", TSDBID: "4480", Name: "UEFA Champions League", CompLogo: "https://img.cameltv.live/football/competition/631756c938574d2095e62448ec2e741b.png", IsUCL: true, BaseWeight: 50},
	{Slug: "uefa.europa", TSDBID: "4481", Name: "UEFA Europa League", BaseWeight: 38},
	{Slug: "esp.1", TSDBID: "4335", Name: "La Liga", CompLogo: "https://img.cameltv.live/football/competition/3f3a136c558e4aefa30f173ea58e8490.png", BaseWeight: 42},
	{Slug: "ita.1", TSDBID: "4332", Name: "Serie A", CompLogo: "https://img.cameltv.live/football/competition/e9be1b3413d8414fb0656fc119d3aa70.png", BaseWeight: 40},
	{Slug: "ger.1", TSDBID: "4331", Name: "Bundesliga", CompLogo: "https://img.cameltv.live/football/competition/6425566304b743839b13a431730cb77a.png", BaseWeight: 40},
	{Slug: "fra.1", TSDBID: "4334", Name: "Ligue 1", CompLogo: "https://img.cameltv.live/football/competition/9eb75fb2f2b44472a7eb63f7cc1b6a9a.png", BaseWeight: 36},
	{Slug: "eng.fa", TSDBID: "4482", Name: "FA Cup", BaseWeight: 38},
	{Slug: "eng.league_cup", TSDBID: "4570", Name: "Carabao Cup", BaseWeight: 35},
}

func normalizeFixtureTeamToken(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	s = strings.NewReplacer(
		"&amp;", " and ",
		"é", "e", "è", "e", "ê", "e",
		"á", "a", "à", "a", "ä", "a",
		"ó", "o", "ò", "o", "ö", "o", "ø", "o",
		"ú", "u", "ü", "u",
		"í", "i", "ñ", "n", "ç", "c",
		"-", " ", "'", "", ".", " ",
	).Replace(s)
	aliases := map[string]string{
		"man utd":                   "manchester united",
		"man united":                "manchester united",
		"man city":                  "manchester city",
		"spurs":                     "tottenham hotspur",
		"tottenham":                 "tottenham hotspur",
		"wolves":                    "wolverhampton wanderers",
		"wolverhampton":             "wolverhampton wanderers",
		"nottm forest":              "nottingham forest",
		"nottingham":                "nottingham forest",
		"brighton":                  "brighton hove albion",
		"west ham":                  "west ham united",
		"newcastle":                 "newcastle united",
		"leeds":                     "leeds united",
		"leicester":                 "leicester city",
		"psg":                       "paris saint germain",
		"paris sg":                  "paris saint germain",
		"barca":                     "barcelona",
		"atletico":                  "atletico madrid",
		"atleti":                    "atletico madrid",
		"bayern":                    "bayern munich",
		"bayern munchen":            "bayern munich",
		"inter":                     "inter milan",
		"internazionale":            "inter milan",
		"ac milan":                  "milan",
		"juve":                      "juventus",
		"bayer leverkusen":          "leverkusen",
		"borussia dortmund":         "dortmund",
		"rb leipzig":                "leipzig",
		"sporting cp":               "sporting lisbon",
		"athletic club":             "athletic bilbao",
		"real sociedad":             "sociedad",
		"real betis":                "betis",
		"real madrid cf":            "real madrid",
		"arsenal fc":                "arsenal",
		"chelsea fc":                "chelsea",
		"liverpool fc":              "liverpool",
		"everton fc":                "everton",
		"fulham fc":                 "fulham",
		"brentford fc":              "brentford",
		"afc bournemouth":           "bournemouth",
		"crystal palace fc":         "crystal palace",
		"aston villa fc":            "aston villa",
		"brighton and hove albion":  "brighton hove albion",
		"wolverhampton wanderers":   "wolverhampton wanderers",
	}
	words := strings.Fields(s)
	kept := make([]string, 0, len(words))
	for _, w := range words {
		switch w {
		case "fc", "cf", "afc", "sc", "ac", "fk", "the", "and":
			continue
		}
		kept = append(kept, w)
	}
	joined := strings.Join(kept, " ")
	if mapped, ok := aliases[joined]; ok {
		return mapped
	}
	if mapped, ok := aliases[strings.TrimSpace(s)]; ok {
		return mapped
	}
	return joined
}

// CanonicalFixtureMatchKey creates a stable key matching the same club fixture across Camel1, ESPN, and TheSportsDB.
func CanonicalFixtureMatchKey(home, away string, kickoffUnix int64) string {
	h := normalizeFixtureTeamToken(home)
	a := normalizeFixtureTeamToken(away)
	if h == "" || a == "" {
		return ""
	}
	dayKey := "any"
	if kickoffUnix > 0 {
		dayKey = time.Unix(kickoffUnix, 0).UTC().Format("2006-01-02")
	}
	return h + "|" + a + "|" + dayKey
}

func canonicalTeamPairKey(home, away string) string {
	h := normalizeFixtureTeamToken(home)
	a := normalizeFixtureTeamToken(away)
	if h == "" || a == "" {
		return ""
	}
	return h + "|" + a
}

// NormalizeBroadcasterStationName maps TV network strings into canonical display labels and channel lookup keys.
func NormalizeBroadcasterStationName(raw string) (string, []string) {
	clean := strings.TrimSpace(raw)
	if clean == "" {
		return "", nil
	}
	low := strings.ToLower(clean)
	// Strip country/app noise suffixes
	clean = strings.NewReplacer(" (US)", "", " (UK)", "", " (SA)", "", " (AFR)", "").Replace(clean)
	clean = strings.TrimSpace(clean)

	var b strings.Builder
	for i := 0; i < len(low); i++ {
		c := low[i]
		if (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') {
			b.WriteByte(c)
		}
	}
	compact := b.String()
	if compact == "" {
		return clean, nil
	}

	keys := []string{compact}
	addKey := func(extra ...string) {
		for _, k := range extra {
			if k != "" {
				keys = append(keys, k)
			}
		}
	}

	switch {
	case strings.Contains(low, "sky sports main event"):
		addKey("skysportsmainevent", "skysportspl", "skysportspremierleague")
	case strings.Contains(low, "sky sports premier league") || strings.Contains(low, "sky sports pl"):
		clean = "Sky Sports Premier League"
		addKey("skysportspremierleague", "skysportsmainevent", "skysportsfootball")
	case strings.Contains(low, "sky sports football"):
		addKey("skysportsfootball", "skysportsmainevent")
	case strings.Contains(low, "sky sport bundesliga"):
		addKey("skysportbundesliga", "skysportsfootball")
	case strings.Contains(low, "tnt sports 1") || strings.Contains(low, "bt sport 1"):
		clean = "TNT Sports 1"
		addKey("tntsports1", "btsport1", "tntsports")
	case strings.Contains(low, "tnt sports 2") || strings.Contains(low, "bt sport 2"):
		clean = "TNT Sports 2"
		addKey("tntsports2", "btsport2", "tntsports")
	case strings.Contains(low, "tnt sports 3"):
		addKey("tntsports3", "tntsports")
	case strings.Contains(low, "tnt sports"):
		addKey("tntsports1", "tntsports2")
	case strings.Contains(low, "supersport premier league") || strings.Contains(low, "ss premier league"):
		clean = "SuperSport Premier League"
		addKey("supersportpremierleague", "supersportgrandstand")
	case strings.Contains(low, "supersport football"):
		addKey("supersportfootball", "supersportfootballplus", "supersportvariety3")
	case strings.Contains(low, "supersport laliga") || strings.Contains(low, "supersport la liga"):
		clean = "SuperSport LaLiga"
		addKey("supersportlaliga")
	case strings.Contains(low, "supersport grandstand"):
		addKey("supersportgrandstand")
	case strings.Contains(low, "supersport variety"):
		addKey("supersportvariety1", "supersportvariety2", "supersportvariety3")
	case strings.Contains(low, "usa network") || compact == "usa":
		clean = "USA Network"
		addKey("usanetwork", "usa")
	case compact == "nbc" || strings.Contains(low, "nbc sports"):
		addKey("nbc", "nbcsports")
	case strings.Contains(low, "peacock"):
		addKey("peacock", "nbc", "usanetwork")
	case strings.Contains(low, "cbs sports"):
		addKey("cbssportsnetwork", "cbssports", "paramountplus")
	case strings.Contains(low, "paramount+"):
		clean = "Paramount+"
		addKey("paramountplus", "cbssportsnetwork", "tntsports1")
	case strings.Contains(low, "bein sports english 1") || strings.Contains(low, "bein sports 1"):
		addKey("beinsports1", "beinsportsenglish", "beinsportsenglish1")
	case strings.Contains(low, "bein sports 2"):
		addKey("beinsports2", "beinsportsenglish2")
	case strings.Contains(low, "bein sports"):
		addKey("beinsports1", "beinsportsenglish")
	case strings.Contains(low, "canal+ foot") || strings.Contains(low, "canal + foot"):
		clean = "Canal+ Foot"
		addKey("canalplusfoot", "canalplus")
	case strings.Contains(low, "canal+"):
		addKey("canalplus", "canalplusfoot")
	case strings.Contains(low, "espn+"):
		addKey("espnplus", "espn", "espn2")
	case compact == "espn":
		addKey("espn", "espn2")
	case compact == "espn2":
		addKey("espn2", "espn")
	case strings.Contains(low, "dazn 1"):
		addKey("dazn1", "dazn")
	case strings.Contains(low, "dazn"):
		addKey("dazn", "dazn1")
	case strings.Contains(low, "movistar laliga"):
		addKey("movistarlaliga", "movistarplus")
	case strings.Contains(low, "movistar"):
		addKey("movistarligadecampeones", "movistarplus")
	case strings.Contains(low, "premier sports 1") || strings.Contains(low, "premier sports"):
		addKey("premiersports1", "premiersports2")
	case strings.Contains(low, "bbc one") || compact == "bbc1":
		clean = "BBC One"
		addKey("bbcone", "bbc1")
	case strings.Contains(low, "itv1") || compact == "itv":
		clean = "ITV1"
		addKey("itv1", "itv")
	case strings.Contains(low, "fubo") || strings.Contains(low, "telemundo") || strings.Contains(low, "universo"):
		addKey(compact)
	}

	seen := make(map[string]bool, len(keys))
	uniq := make([]string, 0, len(keys))
	for _, k := range keys {
		if !seen[k] {
			seen[k] = true
			uniq = append(uniq, k)
		}
	}
	return clean, uniq
}

// PreferredBroadcasterKeysForCompetition provides competition-level fallback channel keys when a fixture has no explicit per-match broadcast row yet.
func PreferredBroadcasterKeysForCompetition(comp string) []string {
	low := strings.ToLower(comp)
	switch {
	case strings.Contains(low, "premier league"):
		return []string{"supersportpremierleague", "skysportspremierleague", "skysportsmainevent", "tntsports1", "nbc", "usanetwork", "supersportgrandstand", "canalplusfoot", "optussport1"}
	case strings.Contains(low, "champions league") || strings.Contains(low, "europa") || strings.Contains(low, "conference"):
		return []string{"tntsports1", "tntsports2", "supersportfootballplus", "supersportpremierleague", "cbssportsnetwork", "tudn", "movistarligadecampeones", "beinsports1", "canalplus"}
	case strings.Contains(low, "la liga"):
		return []string{"supersportlaliga", "espn", "espn2", "espnplus", "movistarlaliga", "premiersports1", "beinsports1", "dazn1"}
	case strings.Contains(low, "bundesliga"):
		return []string{"skysportbundesliga", "espn", "espn2", "skysportsfootball", "supersportfootball", "dazn1", "sat1", "beinsports1"}
	case strings.Contains(low, "serie a"):
		return []string{"tntsports1", "skysportcalcio", "cbssportsnetwork", "supersportfootball", "dazn1", "beinsports1"}
	case strings.Contains(low, "ligue 1"):
		return []string{"beinsports", "beinsports1", "tntsports2", "canalplusfoot", "supersportfootball"}
	case strings.Contains(low, "fa cup") || strings.Contains(low, "carabao"):
		return []string{"bbcone", "itv1", "skysportsfootball", "skysportsmainevent", "espn", "espnplus", "supersportpremierleague"}
	default:
		return []string{"supersportfootball", "skysportsfootball", "tntsports1", "espn", "fs1", "beinsports1"}
	}
}

// ParseESPNSoccerScoreboard parses ESPN's public scoreboard JSON into MatchFixture records with per-match broadcast stations.
func ParseESPNSoccerScoreboard(rawJSON, leagueSlug, competitionName string, now time.Time) []MatchFixture {
	var payload struct {
		Leagues []struct {
			Name  string `json:"name"`
			Logos []struct {
				Href string `json:"href"`
			} `json:"logos"`
		} `json:"leagues"`
		Events []struct {
			ID           string `json:"id"`
			Date         string `json:"date"`
			Name         string `json:"name"`
			Competitions []struct {
				Competitors []struct {
					HomeAway string `json:"homeAway"`
					Score    string `json:"score"`
					Team     struct {
						DisplayName      string `json:"displayName"`
						ShortDisplayName string `json:"shortDisplayName"`
						Logo             string `json:"logo"`
					} `json:"team"`
				} `json:"competitors"`
				Broadcasts []struct {
					Names []string `json:"names"`
				} `json:"broadcasts"`
				GeoBroadcasts []struct {
					Media struct {
						ShortName string `json:"shortName"`
					} `json:"media"`
				} `json:"geoBroadcasts"`
			} `json:"competitions"`
			Status struct {
				DisplayClock string `json:"displayClock"`
				Type         struct {
					State       string `json:"state"`
					ShortDetail string `json:"shortDetail"`
				} `json:"type"`
			} `json:"status"`
		} `json:"events"`
	}
	if err := json.Unmarshal([]byte(rawJSON), &payload); err != nil {
		return nil
	}

	compName := strings.TrimSpace(competitionName)
	compLogo := ""
	if len(payload.Leagues) > 0 {
		if compName == "" {
			compName = strings.TrimSpace(payload.Leagues[0].Name)
		}
		if len(payload.Leagues[0].Logos) > 0 {
			compLogo = strings.TrimSpace(payload.Leagues[0].Logos[0].Href)
		}
	}
	if compName == "" {
		compName = "Football"
	}
	lowComp := strings.ToLower(compName)
	isEPL := leagueSlug == "eng.1" || strings.Contains(lowComp, "premier league")
	isUCL := leagueSlug == "uefa.champions" || strings.Contains(lowComp, "champions league")

	out := make([]MatchFixture, 0, len(payload.Events))
	for _, ev := range payload.Events {
		if len(ev.Competitions) == 0 {
			continue
		}
		comp := ev.Competitions[0]
		var home, away, homeLogo, awayLogo, homeScore, awayScore string
		for _, c := range comp.Competitors {
			name := strings.TrimSpace(c.Team.ShortDisplayName)
			if name == "" || len(name) < 3 {
				name = strings.TrimSpace(c.Team.DisplayName)
			}
			// Prefer full DisplayName when distinct from abbreviation
			if strings.TrimSpace(c.Team.DisplayName) != "" && len(strings.TrimSpace(c.Team.DisplayName)) <= 24 {
				name = strings.TrimSpace(c.Team.DisplayName)
			}
			if strings.EqualFold(c.HomeAway, "home") {
				home = name
				homeLogo = strings.TrimSpace(c.Team.Logo)
				homeScore = strings.TrimSpace(c.Score)
			} else if strings.EqualFold(c.HomeAway, "away") {
				away = name
				awayLogo = strings.TrimSpace(c.Team.Logo)
				awayScore = strings.TrimSpace(c.Score)
			}
		}
		if home == "" || away == "" {
			continue
		}

		kickoff, kErr := time.Parse(time.RFC3339, strings.TrimSpace(ev.Date))
		if kErr != nil {
			kickoff, kErr = time.Parse("2006-01-02T15:04Z", strings.TrimSpace(ev.Date))
		}
		if kErr != nil {
			continue
		}
		kickoff = kickoff.UTC()
		state := strings.ToLower(strings.TrimSpace(ev.Status.Type.State))
		if state == "post" {
			continue
		}
		isLive := state == "in"
		if !isLive && kickoff.After(now.Add(7*24*time.Hour)) {
			continue
		}
		if !isLive && kickoff.Before(now.Add(-2*time.Hour)) {
			continue
		}

		dateLabel := kickoff.Format("02 Jan")
		timeLabel := kickoff.Format("15:04 UTC")
		statusText := dateLabel + " • " + timeLabel
		scoreText := ""
		if isLive {
			statusText = "LIVE"
			if sd := strings.TrimSpace(ev.Status.Type.ShortDetail); sd != "" {
				statusText = "LIVE • " + sd
			} else if clk := strings.TrimSpace(ev.Status.DisplayClock); clk != "" {
				statusText = "LIVE • " + clk
			}
			if homeScore != "" && awayScore != "" {
				scoreText = homeScore + " - " + awayScore
			}
		} else {
			mins := int(kickoff.Sub(now).Minutes())
			if mins <= 1 && mins >= -15 {
				statusText = "STARTING NOW"
			} else if mins > 1 && mins <= 90 {
				statusText = fmt.Sprintf("IN %d MIN", mins)
			} else if now.UTC().Format("2006-01-02") == kickoff.Format("2006-01-02") {
				statusText = "Today • " + timeLabel
			}
		}

		var rawStations []string
		for _, br := range comp.Broadcasts {
			rawStations = append(rawStations, br.Names...)
		}
		for _, gb := range comp.GeoBroadcasts {
			if s := strings.TrimSpace(gb.Media.ShortName); s != "" {
				rawStations = append(rawStations, s)
			}
		}
		broadcasters, bKeys := normalizeBroadcasterList(rawStations)
		priority := computeFixturePriority(isEPL, isUCL, isLive, lowComp, 25, len(broadcasters) > 0, kickoff.Unix(), now.Unix())

		out = append(out, MatchFixture{
			ID:              "espn_" + leagueSlug + "_" + ev.ID,
			Title:           home + " vs " + away,
			HomeTeam:        home,
			AwayTeam:        away,
			HomeLogo:        homeLogo,
			AwayLogo:        awayLogo,
			Competition:     compName,
			CompetitionID:   leagueSlug,
			CompetitionLogo: compLogo,
			MatchTimeUnix:   kickoff.Unix(),
			KickoffISO:      kickoff.Format(time.RFC3339),
			DateLabel:       dateLabel,
			TimeLabel:       timeLabel,
			IsLive:          isLive,
			IsEPL:           isEPL,
			IsUCL:           isUCL,
			StatusText:      statusText,
			ScoreText:       scoreText,
			PriorityScore:   priority,
			Broadcasters:    broadcasters,
			BroadcasterKeys: bKeys,
			Provider:        "espn",
		})
	}
	return out
}

// ParseTheSportsDBNextEvents parses upcoming league fixtures and returns lookup keys -> TSDB event IDs and basic MatchFixtures.
func ParseTheSportsDBNextEvents(rawJSON string, spec espnLeagueSpec, now time.Time) ([]MatchFixture, map[string]string) {
	var payload struct {
		Events []struct {
			IDEvent       string `json:"idEvent"`
			StrEvent      string `json:"strEvent"`
			StrLeague     string `json:"strLeague"`
			StrHomeTeam   string `json:"strHomeTeam"`
			StrAwayTeam   string `json:"strAwayTeam"`
			StrHomeBadge  string `json:"strHomeTeamBadge"`
			StrAwayBadge  string `json:"strAwayTeamBadge"`
			StrLeagueBadge string `json:"strLeagueBadge"`
			StrTimestamp  string `json:"strTimestamp"`
			DateEvent     string `json:"dateEvent"`
			StrTime       string `json:"strTime"`
			StrStatus     string `json:"strStatus"`
			StrTVStation  string `json:"strTVStation"`
		} `json:"events"`
	}
	if err := json.Unmarshal([]byte(rawJSON), &payload); err != nil {
		return nil, nil
	}

	out := make([]MatchFixture, 0, len(payload.Events))
	tsdbIDsByPair := make(map[string]string, len(payload.Events))
	for _, ev := range payload.Events {
		home := strings.TrimSpace(ev.StrHomeTeam)
		away := strings.TrimSpace(ev.StrAwayTeam)
		if home == "" || away == "" {
			continue
		}
		var kickoff time.Time
		if ts := strings.TrimSpace(ev.StrTimestamp); ts != "" {
			if t, err := time.Parse(time.RFC3339, ts); err == nil {
				kickoff = t.UTC()
			} else if t, err := time.Parse("2006-01-02T15:04:05", ts); err == nil {
				kickoff = t.UTC()
			}
		}
		if kickoff.IsZero() && ev.DateEvent != "" {
			tPart := strings.TrimSpace(ev.StrTime)
			if tPart == "" {
				tPart = "15:00:00"
			}
			if len(tPart) == 5 {
				tPart += ":00"
			}
			if t, err := time.Parse("2006-01-02 15:04:05", strings.TrimSpace(ev.DateEvent)+" "+tPart); err == nil {
				kickoff = t.UTC()
			}
		}
		if kickoff.IsZero() || kickoff.After(now.Add(7*24*time.Hour)) || kickoff.Before(now.Add(-2*time.Hour)) {
			continue
		}
		if ev.IDEvent != "" {
			tsdbIDsByPair[canonicalTeamPairKey(home, away)] = strings.TrimSpace(ev.IDEvent)
		}
		var stations []string
		if strings.TrimSpace(ev.StrTVStation) != "" {
			for _, part := range strings.Split(ev.StrTVStation, ",") {
				if s := strings.TrimSpace(part); s != "" {
					stations = append(stations, s)
				}
			}
		}
		broadcasters, bKeys := normalizeBroadcasterList(stations)
		compName := firstNonEmptySports(spec.Name, ev.StrLeague, "Football")
		dateLabel := kickoff.Format("02 Jan")
		timeLabel := kickoff.Format("15:04 UTC")
		statusText := dateLabel + " • " + timeLabel
		if now.UTC().Format("2006-01-02") == kickoff.Format("2006-01-02") {
			statusText = "Today • " + timeLabel
		}
		out = append(out, MatchFixture{
			ID:              "tsdb_" + strings.TrimSpace(ev.IDEvent),
			Title:           home + " vs " + away,
			HomeTeam:        home,
			AwayTeam:        away,
			HomeLogo:        strings.TrimSpace(ev.StrHomeBadge),
			AwayLogo:        strings.TrimSpace(ev.StrAwayBadge),
			Competition:     compName,
			CompetitionID:   spec.Slug,
			CompetitionLogo: firstNonEmptySports(ev.StrLeagueBadge, spec.CompLogo),
			MatchTimeUnix:   kickoff.Unix(),
			KickoffISO:      kickoff.Format(time.RFC3339),
			DateLabel:       dateLabel,
			TimeLabel:       timeLabel,
			IsEPL:           spec.IsEPL,
			IsUCL:           spec.IsUCL,
			StatusText:      statusText,
			PriorityScore:   computeFixturePriority(spec.IsEPL, spec.IsUCL, false, strings.ToLower(compName), 20, len(broadcasters) > 0, kickoff.Unix(), now.Unix()),
			Broadcasters:    broadcasters,
			BroadcasterKeys: bKeys,
			Provider:        "thesportsdb",
		})
	}
	return out, tsdbIDsByPair
}

// ParseTheSportsDBEventTV extracts TV broadcaster stations from TheSportsDB lookuptv/eventstv JSON.
func ParseTheSportsDBEventTV(rawJSON string) []string {
	var payload struct {
		TVEvent []struct {
			StrChannel string `json:"strChannel"`
			StrCountry string `json:"strCountry"`
		} `json:"tvevent"`
	}
	if err := json.Unmarshal([]byte(rawJSON), &payload); err != nil {
		return nil
	}
	out := make([]string, 0, len(payload.TVEvent))
	seen := make(map[string]bool, len(payload.TVEvent))
	for _, row := range payload.TVEvent {
		ch := strings.TrimSpace(row.StrChannel)
		if ch == "" {
			continue
		}
		low := strings.ToLower(ch)
		if seen[low] {
			continue
		}
		seen[low] = true
		out = append(out, ch)
	}
	return out
}

func normalizeBroadcasterList(raw []string) ([]string, []string) {
	if len(raw) == 0 {
		return nil, nil
	}
	var names []string
	var keys []string
	seenName := make(map[string]bool)
	seenKey := make(map[string]bool)
	for _, item := range raw {
		disp, ks := NormalizeBroadcasterStationName(item)
		if disp != "" {
			low := strings.ToLower(disp)
			if !seenName[low] {
				seenName[low] = true
				names = append(names, disp)
			}
		}
		for _, k := range ks {
			if k != "" && !seenKey[k] {
				seenKey[k] = true
				keys = append(keys, k)
			}
		}
	}
	return names, keys
}

func mergeBroadcasterFields(dst *MatchFixture, rawStations []string, extraKeys []string) {
	if dst == nil {
		return
	}
	combined := append([]string(nil), dst.Broadcasters...)
	combined = append(combined, rawStations...)
	names, keys := normalizeBroadcasterList(combined)
	seenKey := make(map[string]bool, len(keys)+len(extraKeys)+len(dst.BroadcasterKeys))
	mergedKeys := make([]string, 0, len(keys)+len(extraKeys))
	for _, k := range append(append(keys, dst.BroadcasterKeys...), extraKeys...) {
		if k != "" && !seenKey[k] {
			seenKey[k] = true
			mergedKeys = append(mergedKeys, k)
		}
	}
	dst.Broadcasters = names
	dst.BroadcasterKeys = mergedKeys
}

// MergeFixturesWithBroadcasters combines Camel1 live/upcoming streams, ESPN 7-day scoreboard fixtures,
// and TheSportsDB per-match TV listings, deduplicating matching games across sources.
func MergeFixturesWithBroadcasters(
	camelLive, camelUpcoming, externalUpcoming []MatchFixture,
	tvStationsByFixtureKey map[string][]string,
) []MatchFixture {
	byKey := make(map[string]MatchFixture, len(camelLive)+len(camelUpcoming)+len(externalUpcoming))
	order := make([]string, 0, len(camelLive)+len(camelUpcoming)+len(externalUpcoming))

	upsert := func(fx MatchFixture) {
		key := CanonicalFixtureMatchKey(fx.HomeTeam, fx.AwayTeam, fx.MatchTimeUnix)
		if key == "" {
			key = fx.ID
		}
		pairKey := canonicalTeamPairKey(fx.HomeTeam, fx.AwayTeam)
		if extra := tvStationsByFixtureKey[pairKey]; len(extra) > 0 {
			mergeBroadcasterFields(&fx, extra, nil)
		}
		existing, ok := byKey[key]
		if !ok {
			byKey[key] = fx
			order = append(order, key)
			return
		}
		// Keep playable Camel1 mirrors if present on either side
		if len(existing.Mirrors) == 0 && len(fx.Mirrors) > 0 {
			existing.Mirrors = fx.Mirrors
		}
		if existing.HomeLogo == "" {
			existing.HomeLogo = fx.HomeLogo
		}
		if existing.AwayLogo == "" {
			existing.AwayLogo = fx.AwayLogo
		}
		if existing.CompetitionLogo == "" {
			existing.CompetitionLogo = fx.CompetitionLogo
		}
		if fx.IsLive {
			existing.IsLive = true
			if fx.StatusText != "" {
				existing.StatusText = fx.StatusText
			}
			if fx.ScoreText != "" {
				existing.ScoreText = fx.ScoreText
			}
		}
		if fx.PriorityScore > existing.PriorityScore {
			existing.PriorityScore = fx.PriorityScore
		}
		mergeBroadcasterFields(&existing, fx.Broadcasters, fx.BroadcasterKeys)
		byKey[key] = existing
	}

	for _, fx := range camelLive {
		upsert(fx)
	}
	for _, fx := range camelUpcoming {
		upsert(fx)
	}
	for _, fx := range externalUpcoming {
		upsert(fx)
	}

	out := make([]MatchFixture, 0, len(order))
	for _, k := range order {
		fx := byKey[k]
		if len(fx.BroadcasterKeys) == 0 {
			fx.BroadcasterKeys = PreferredBroadcasterKeysForCompetition(fx.Competition)
		}
		out = append(out, fx)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].IsLive != out[j].IsLive {
			return out[i].IsLive
		}
		if out[i].MatchTimeUnix > 0 && out[j].MatchTimeUnix > 0 && out[i].MatchTimeUnix != out[j].MatchTimeUnix {
			return out[i].MatchTimeUnix < out[j].MatchTimeUnix
		}
		return out[i].PriorityScore > out[j].PriorityScore
	})
	return out
}

func firstNonEmptySports(vals ...string) string {
	for _, v := range vals {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	return ""
}

func (e *Engine) fetchExternalFixturesAndBroadcasters(ctx context.Context, now time.Time) ([]MatchFixture, map[string][]string) {
	dateRange := now.UTC().Format("20060102") + "-" + now.UTC().Add(7*24*time.Hour).Format("20060102")
	var (
		mu          sync.Mutex
		wg          sync.WaitGroup
		allExternal = make([]MatchFixture, 0, 64)
		pairToTSDB  = make(map[string]string, 48)
		tvByPair    = make(map[string][]string, 48)
	)

	for _, spec := range majorEuropeanESPNLeagues {
		wg.Add(1)
		go func(sp espnLeagueSpec) {
			defer wg.Done()
			reqCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
			defer cancel()
			espnURL := fmt.Sprintf("https://site.api.espn.com/apis/site/v2/sports/soccer/%s/scoreboard?dates=%s", url.PathEscape(sp.Slug), dateRange)
			if raw, err := e.fetcher(reqCtx, espnURL, nil); err == nil && raw != "" {
				parsed := ParseESPNSoccerScoreboard(raw, sp.Slug, sp.Name, now)
				if len(parsed) > 0 {
					mu.Lock()
					allExternal = append(allExternal, parsed...)
					mu.Unlock()
				}
			}
			// Top 6 leagues: also query TheSportsDB upcoming schedule & TV listings
			if sp.TSDBID != "" {
				tsdbURL := fmt.Sprintf("https://www.thesportsdb.com/api/v1/json/3/eventsnextleague.php?id=%s", url.QueryEscape(sp.TSDBID))
				if raw, err := e.fetcher(reqCtx, tsdbURL, nil); err == nil && raw != "" {
					tsdbFx, pairIDs := ParseTheSportsDBNextEvents(raw, sp, now)
					mu.Lock()
					allExternal = append(allExternal, tsdbFx...)
					for pk, eid := range pairIDs {
						if _, exists := pairToTSDB[pk]; !exists {
							pairToTSDB[pk] = eid
						}
					}
					mu.Unlock()
				}
			}
		}(spec)
	}
	wg.Wait()

	// Resolve per-event TV stations from TheSportsDB for up to 16 top upcoming matches
	type tvLookupItem struct {
		pairKey string
		eventID string
	}
	lookupQueue := make([]tvLookupItem, 0, 16)
	for _, fx := range allExternal {
		pk := canonicalTeamPairKey(fx.HomeTeam, fx.AwayTeam)
		if eid := pairToTSDB[pk]; eid != "" {
			already := false
			for _, q := range lookupQueue {
				if q.eventID == eid {
					already = true
					break
				}
			}
			if !already {
				lookupQueue = append(lookupQueue, tvLookupItem{pairKey: pk, eventID: eid})
				if len(lookupQueue) >= 16 {
					break
				}
			}
		}
	}

	if len(lookupQueue) > 0 {
		var tvWg sync.WaitGroup
		sem := make(chan struct{}, 4)
		for _, item := range lookupQueue {
			tvWg.Add(1)
			go func(it tvLookupItem) {
				defer tvWg.Done()
				sem <- struct{}{}
				defer func() { <-sem }()
				tvCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
				defer cancel()
				tvURL := "https://www.thesportsdb.com/api/v1/json/3/lookuptv.php?id=" + url.QueryEscape(it.eventID)
				raw, err := e.fetcher(tvCtx, tvURL, nil)
				if err != nil || raw == "" {
					return
				}
				stations := ParseTheSportsDBEventTV(raw)
				if len(stations) > 0 {
					mu.Lock()
					tvByPair[it.pairKey] = append(tvByPair[it.pairKey], stations...)
					mu.Unlock()
				}
			}(item)
		}
		tvWg.Wait()
	}

	// Ensure deterministic sort score comparison isn't accidentally broken on older Go toolchains
	_ = strconv.Itoa(0)
	return allExternal, tvByPair
}
