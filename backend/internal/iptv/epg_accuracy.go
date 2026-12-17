package iptv

import (
	"fmt"
	"strings"
)

// TrackedKeyCollision records a normalized MatchKey shared by two tracked specs from incompatible categories or networks.
type TrackedKeyCollision struct {
	Key        string `json:"key"`
	FirstName  string `json:"firstName"`
	FirstGroup string `json:"firstGroup"`
	FirstCat   string `json:"firstCategory"`
	SecondName string `json:"secondName"`
	SecondGrp  string `json:"secondGroup"`
	SecondCat  string `json:"secondCategory"`
}

// AuditTrackedChannelKeyCollisions scans the active tracked channel registry for any shared MatchKey
// across different UI categories (e.g. a Sports streaming feed colliding with a Documentary network).
func AuditTrackedChannelKeyCollisions() []TrackedKeyCollision {
	trackedMu.RLock()
	specs := make([]TrackedChannelSpec, len(trackedList))
	copy(specs, trackedList)
	trackedMu.RUnlock()

	seen := make(map[string]TrackedChannelSpec)
	var collisions []TrackedKeyCollision
	for _, sp := range specs {
		if !sp.IsActive {
			continue
		}
		for _, k := range sp.MatchKeys {
			if prev, exists := seen[k]; exists {
				if prev.ID == sp.ID {
					continue
				}
				// Allow intentional same-brand regional listings sharing the same EPG hint/base (e.g. TNT, Paramount Network US vs UK)
				if (prev.EPGIDHint != "" && strings.EqualFold(prev.EPGIDHint, sp.EPGIDHint)) ||
					(prev.HintBase != "" && prev.HintBase == sp.HintBase) {
					continue
				}
				// Allow same-network Entertainment <-> Movies editions (e.g. Paramount Network US vs International)
				if !strings.EqualFold(prev.UICategory, "Sports") && !strings.EqualFold(sp.UICategory, "Sports") &&
					!strings.EqualFold(prev.UICategory, "Documentary") && !strings.EqualFold(sp.UICategory, "Documentary") &&
					!strings.EqualFold(prev.UICategory, "Kids") && !strings.EqualFold(sp.UICategory, "Kids") &&
					!strings.EqualFold(prev.UICategory, "News") && !strings.EqualFold(sp.UICategory, "News") &&
					prev.CanonicalKey == sp.CanonicalKey {
					continue
				}
				if !strings.EqualFold(prev.UICategory, sp.UICategory) {
					collisions = append(collisions, TrackedKeyCollision{
						Key:        k,
						FirstName:  prev.Name,
						FirstGroup: prev.PartGroup,
						FirstCat:   prev.UICategory,
						SecondName: sp.Name,
						SecondGrp:  sp.PartGroup,
						SecondCat:  sp.UICategory,
					})
				}
				continue
			}
			seen[k] = sp
		}
	}
	return collisions
}

// ChannelExpectedGenre infers a conservative expected content genre for a live channel so EPG sanity checks
// can block obvious cross-genre mis-mappings (such as live Premier League football on Discovery Channel)
// while never blocking general broadcast flagships (BBC One, ITV, NBC, CBS, FOX, Citizen TV, M-Net).
func ChannelExpectedGenre(chName, uiCat, trackGroup string) string {
	lowName := strings.ToLower(strings.TrimSpace(chName))
	lowCat := strings.ToLower(strings.TrimSpace(uiCat))

	// Explicitly recognize sports channels first (including "+" streaming services such as discovery+, ESPN+, Paramount+, RTL+).
	if strings.EqualFold(lowCat, "sports") || isSportsTrackGroup(trackGroup) || hasSportsChannelBrand(lowName) {
		return "sports"
	}

	if trackGroup == "Documentaries_And_Wildlife" || lowCat == "documentary" || isDocumentaryBrand(lowName) {
		return "documentary"
	}
	if trackGroup == "Cartoons_And_Kids" || lowCat == "kids" || isKidsBrand(lowName) {
		return "kids"
	}
	if trackGroup == "Global_News" || lowCat == "news" || isNewsBrand(lowName) {
		return "news"
	}
	if trackGroup == "Music" || lowCat == "music" || isMusicBrand(lowName) {
		return "music"
	}
	if lowCat == "movies" || isMovieBrand(lowName) {
		return "movies"
	}
	return "general"
}

func isSportsTrackGroup(trackGroup string) bool {
	switch trackGroup {
	case "English_Premier_League",
		"UEFA_Champions_League_And_Europe",
		"La_Liga_Serie_A_Bundesliga_Domestic",
		"Formula_1",
		"Boxing",
		"Wrestling_WWE_AEW":
		return true
	default:
		return false
	}
}

func hasSportsChannelBrand(lowName string) bool {
	for _, needle := range []string{
		"discovery+", "discovery plus", "paramount+", "paramount plus",
		"espn", "tnt sports", "bt sport", "sky sports", "supersport",
		"bein sport", "dazn", "fox sports", "fs1", "fs2", "optus sport",
		"tsn", "rds", "eurosport", "viaplay sport", "canal+ foot", "canal+ sport",
		"canal plus foot", "canal plus sport", "f1", "motorsport", "golf channel",
		"tennis channel", "nba tv", "nfl network", "mlb network", "nhl network",
		"ufc", "wwe", "boxing", "premier sports", "setanta", "match tv", "arena sport",
		"nova sport", "cosmote sport", "sportklub", "polsat sport", "sport tv",
		"peacock", "rtl+", "rtl plus",
	} {
		if strings.Contains(lowName, needle) {
			return true
		}
	}
	return strings.Contains(lowName, "sport")
}

func isDocumentaryBrand(lowName string) bool {
	if strings.Contains(lowName, "discovery+") || strings.Contains(lowName, "discovery plus") {
		return false
	}
	for _, needle := range []string{
		"discovery", "national geographic", "nat geo", "animal planet",
		"history channel", "the history channel", "smithsonian", "curiosity",
		"love nature", "viasat explore", "viasat nature", "viasat history",
		"crime + investigation", "investigation discovery", "hgtv", "food network", "travel channel",
	} {
		if strings.Contains(lowName, needle) {
			return true
		}
	}
	return false
}

func isKidsBrand(lowName string) bool {
	for _, needle := range []string{
		"cartoon network", "nickelodeon", "nick jr", "nicktoons", "teennick",
		"disney channel", "disney junior", "disney xd", "cbeebies", "cbbc",
		"boomerang", "baby tv", "babytv", "jimjam", "pbs kids", "tiny pop", "akili kids",
	} {
		if strings.Contains(lowName, needle) {
			return true
		}
	}
	return false
}

func isNewsBrand(lowName string) bool {
	for _, needle := range []string{
		"cnn", "bbc news", "bbc world news", "sky news", "fox news", "fox business",
		"msnbc", "cnbc", "al jazeera", "bloomberg", "euronews", "france 24",
		"dw news", "deutsche welle", "ktn news", "cgtn", "nhk world", "gb news", "newsmax",
	} {
		if strings.Contains(lowName, needle) {
			return true
		}
	}
	return false
}

func isMusicBrand(lowName string) bool {
	for _, needle := range []string{
		"mtv music", "mtv 80s", "mtv 90s", "mtv 00s", "mtv hits", "mtv live",
		"vh1", "trace urban", "trace mziki", "trace gospel", "channel o", "bet soul", "kiss tv",
	} {
		if strings.Contains(lowName, needle) {
			return true
		}
	}
	return false
}

func isMovieBrand(lowName string) bool {
	for _, needle := range []string{
		"sky cinema", "m-net movies", "mnet movies", "tcm", "turner classic movies",
		"film4", "cinemax", "starz", "hbo", "showtime", "movie channel",
	} {
		if strings.Contains(lowName, needle) {
			return true
		}
	}
	return false
}

// IsStrongSportsBroadcast reports whether an EPG program title/category clearly represents a live sport
// or league fixture broadcast rather than a general documentary, movie, or kids program.
func IsStrongSportsBroadcast(title, cat string) bool {
	lowTitle := strings.ToLower(strings.TrimSpace(title))
	lowCat := strings.ToLower(strings.TrimSpace(cat))

	if lowTitle == "" && lowCat == "" {
		return false
	}

	if _, _, _, ok := classifySportsBroadcastTitle(title, cat); ok {
		return true
	}

	for _, cTok := range []string{"sport", "football", "soccer", "motorsport", "boxing", "wrestling", "tennis", "cricket", "rugby"} {
		if strings.Contains(lowCat, cTok) {
			return true
		}
	}

	for _, tTok := range []string{
		"premier league", "champions league", "europa league", "conference league",
		"la liga", "bundesliga", "serie a", "ligue 1", "efl championship",
		"fa cup", "carabao cup", "world cup", "afcon", "live football", "live soccer",
		"match of the day", "tnt sports", "sky sports", "supersport", "motogp",
		"indycar", "nascar", "pga tour", "six nations", "rugby", "cricket:",
	} {
		if strings.Contains(lowTitle, tTok) {
			return true
		}
	}

	// Match "Team A v Team B" / "Team A vs Team B" when paired with common live/club markers.
	if strings.Contains(lowTitle, " v ") || strings.Contains(lowTitle, " vs ") {
		for _, clubTok := range []string{
			"live:", "live ", "fc", "united", "city", "rovers", "athletic", "real ",
			"bayern", "psg", "barcelona", "arsenal", "chelsea", "liverpool", "tottenham",
			"everton", "newcastle", "aston villa", "juventus", "milan", "inter ",
		} {
			if strings.Contains(lowTitle, clubTok) {
				return true
			}
		}
	}
	return false
}

// IsStrongKidsBroadcast reports whether a schedule slot clearly belongs to children's cartoons.
func IsStrongKidsBroadcast(title, cat string) bool {
	lowTitle := strings.ToLower(strings.TrimSpace(title))
	lowCat := strings.ToLower(strings.TrimSpace(cat))
	if strings.Contains(lowCat, "cartoon") || strings.Contains(lowCat, "children") || strings.Contains(lowCat, "kids") {
		return true
	}
	for _, tok := range []string{
		"paw patrol", "peppa pig", "spongebob", "bluey", "gumball", "teen titans",
		"cocomelon", "dora the explorer", "scooby-doo", "tom and jerry", "looney tunes",
		"ben 10", "powerpuff", "pj masks", "mickey mouse",
	} {
		if strings.Contains(lowTitle, tok) {
			return true
		}
	}
	return false
}

// IsStrongNewsBroadcast reports whether a schedule slot is clearly a dedicated rolling news bulletin.
func IsStrongNewsBroadcast(title, cat string) bool {
	lowTitle := strings.ToLower(strings.TrimSpace(title))
	lowCat := strings.ToLower(strings.TrimSpace(cat))
	if lowCat == "news" || strings.Contains(lowCat, "current affairs") {
		return true
	}
	for _, tok := range []string{
		"cnn newsroom", "bbc news at", "world news tonight", "breaking news",
		"squawk box", "bloomberg surveillance", "fox & friends", "anderson cooper 360",
		"sky news tonight", "al jazeera newshour",
	} {
		if strings.Contains(lowTitle, tok) {
			return true
		}
	}
	return false
}

// AssessEPGSlotsAccuracy checks whether a candidate EPG timeline contradicts the channel's expected genre.
func AssessEPGSlotsAccuracy(chName, uiCat, trackGroup string, slots []EPGSlotDTO) (bool, string) {
	if len(slots) == 0 {
		return true, ""
	}
	genre := ChannelExpectedGenre(chName, uiCat, trackGroup)
	if genre == "general" {
		return true, ""
	}

	sportsCount := 0
	kidsCount := 0
	newsCount := 0
	for _, sl := range slots {
		if IsStrongSportsBroadcast(sl.Title, sl.Category) {
			sportsCount++
		}
		if IsStrongKidsBroadcast(sl.Title, sl.Category) {
			kidsCount++
		}
		if IsStrongNewsBroadcast(sl.Title, sl.Category) {
			newsCount++
		}
	}

	if genre != "sports" && sportsCount > 0 {
		// News networks sometimes air a short "World Sport" bulletin, so only reject when sports fixtures dominate
		// or unambiguous match broadcasts appear.
		if genre == "news" {
			if sportsCount*100 >= len(slots)*50 || sportsCount >= 3 {
				return false, fmt.Sprintf("genre_mismatch:sports_schedule_on_%s_channel", genre)
			}
		} else if sportsCount >= 2 || (len(slots) <= 2 && sportsCount >= 1) || sportsCount*100 >= len(slots)*40 {
			return false, fmt.Sprintf("genre_mismatch:sports_schedule_on_%s_channel", genre)
		}
	}

	if (genre == "news" || genre == "sports" || genre == "documentary") &&
		kidsCount > 0 && (kidsCount >= 2 || (len(slots) <= 2 && kidsCount >= 1) || kidsCount*100 >= len(slots)*40) {
		return false, fmt.Sprintf("genre_mismatch:kids_schedule_on_%s_channel", genre)
	}

	if (genre == "kids" || genre == "movies" || genre == "music") &&
		newsCount > 0 && (newsCount >= 2 || (len(slots) <= 2 && newsCount >= 1) || newsCount*100 >= len(slots)*40) {
		return false, fmt.Sprintf("genre_mismatch:news_schedule_on_%s_channel", genre)
	}

	return true, ""
}

// EPGAuditChannelInput captures minimal channel state for EPG verification reporting.
type EPGAuditChannelInput struct {
	ChannelID        string       `json:"channelId"`
	ChannelName      string       `json:"channelName"`
	Category         string       `json:"category"`
	TrackGroup       string       `json:"trackGroup,omitempty"`
	MatchedTracked   string       `json:"matchedTracked,omitempty"`
	EPGIDHint        string       `json:"epgIdHint,omitempty"`
	ProviderEPGID    string       `json:"providerEpgId,omitempty"`
	ProviderNowTitle string       `json:"providerNowTitle,omitempty"`
	MatchSource      string       `json:"matchSource"`
	Slots            []EPGSlotDTO `json:"-"`
}

// EPGAuditEntry summarizes EPG match provenance and verification status for one channel.
type EPGAuditEntry struct {
	ChannelID      string `json:"channelId"`
	ChannelName    string `json:"channelName"`
	ExpectedGenre  string `json:"expectedGenre"`
	MatchedTracked string `json:"matchedTracked,omitempty"`
	EPGIDHint      string `json:"epgIdHint,omitempty"`
	ProviderEPGID  string `json:"providerEpgId,omitempty"`
	MatchSource    string `json:"matchSource"`
	SlotCount      int    `json:"slotCount"`
	LiveTitle      string `json:"liveTitle,omitempty"`
	Status         string `json:"status"` // "verified" | "mismatch" | "provider_divergent" | "missing"
	MismatchReason string `json:"mismatchReason,omitempty"`
}

// EPGAuditReport summarizes EPG accuracy across audited live channels.
type EPGAuditReport struct {
	TotalChannels     int                   `json:"totalChannels"`
	ChannelsWithEPG   int                   `json:"channelsWithEpg"`
	VerifiedCount     int                   `json:"verifiedCount"`
	MismatchCount     int                   `json:"mismatchCount"`
	MissingCount      int                   `json:"missingCount"`
	TrackedCollisions []TrackedKeyCollision `json:"trackedCollisions,omitempty"`
	Mismatches        []EPGAuditEntry       `json:"mismatches,omitempty"`
	Entries           []EPGAuditEntry       `json:"entries"`
}

// BuildEPGAuditReport verifies matched EPG timelines across channels and flags genre or provider divergences.
func BuildEPGAuditReport(inputs []EPGAuditChannelInput) EPGAuditReport {
	rep := EPGAuditReport{
		TotalChannels:     len(inputs),
		TrackedCollisions: AuditTrackedChannelKeyCollisions(),
		Entries:           make([]EPGAuditEntry, 0, len(inputs)),
	}
	for _, in := range inputs {
		expected := ChannelExpectedGenre(in.ChannelName, in.Category, in.TrackGroup)
		entry := EPGAuditEntry{
			ChannelID:      in.ChannelID,
			ChannelName:    in.ChannelName,
			ExpectedGenre:  expected,
			MatchedTracked: in.MatchedTracked,
			EPGIDHint:      in.EPGIDHint,
			ProviderEPGID:  in.ProviderEPGID,
			MatchSource:    in.MatchSource,
			SlotCount:      len(in.Slots),
		}
		if len(in.Slots) > 0 {
			rep.ChannelsWithEPG++
			entry.LiveTitle = in.Slots[0].Title
			ok, reason := AssessEPGSlotsAccuracy(in.ChannelName, in.Category, in.TrackGroup, in.Slots)
			if !ok {
				entry.Status = "mismatch"
				entry.MismatchReason = reason
				rep.MismatchCount++
				rep.Mismatches = append(rep.Mismatches, entry)
			} else if strings.TrimSpace(in.ProviderNowTitle) != "" && titlesDivergeSignificantly(in.ProviderNowTitle, entry.LiveTitle) {
				entry.Status = "provider_divergent"
				entry.MismatchReason = fmt.Sprintf("provider_now_playing_differs:%q_vs_%q", in.ProviderNowTitle, entry.LiveTitle)
				rep.MismatchCount++
				rep.Mismatches = append(rep.Mismatches, entry)
			} else {
				entry.Status = "verified"
				rep.VerifiedCount++
			}
		} else {
			entry.Status = "missing"
			rep.MissingCount++
		}
		rep.Entries = append(rep.Entries, entry)
	}
	return rep
}

func titlesDivergeSignificantly(a, b string) bool {
	na := normalizeChannelKey(a)
	nb := normalizeChannelKey(b)
	if len(na) < 4 || len(nb) < 4 {
		return false
	}
	return !strings.Contains(na, nb) && !strings.Contains(nb, na)
}
