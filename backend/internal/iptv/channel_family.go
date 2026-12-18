package iptv

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

var (
	chFamBracketRe    = regexp.MustCompile(`\[[^\]]*\]|\([^\)]*\)`)
	chFamCallsignRe   = regexp.MustCompile(`\b[wk][a-z]{3}\b`)
	chFamRegionTokRe  = regexp.MustCompile(`\b(?:us|usa|uk|gb|ca|au|de|es|it|fr|pt|br|nz|za|ke|en|eng|vip|raw|hevc|50fps|60fps|backup|reserve|alt|east|west|pacific|central|mountain|hd|fhd|uhd|sd|4k|8k|tv)\b`)
	chFamQualityTokRe = regexp.MustCompile(`(?i)\b(?:340p?|360p?|240p?|480p?|540p?|576p?|720p?|1080p?|2160p?|4k|8k|uhd|fhd|hd|sd|lq|hevc|h\.?265|x265|hdr|hlg|(?:25|30|50|60)\s*fps|raw|vip|low\s*latency|backup|bak|reserve|alt|s[1-9]|server\s*[1-9]|full\s*hd)\b`)
	chFamFeedNumRe    = regexp.MustCompile(`\b(?:(\d{1,2})|(ppv|event|extra|plus|live|alternate|alt))\b`)
	chFamMultiSpaceRe = regexp.MustCompile(`\s+`)
	chFamStripRe      = regexp.MustCompile(`\b(?:uk|us|usa|gb|ca|au|za|ke|en|eng|vip|raw|hevc|(?:25|30|50|60)\s*fps|backup|reserve|alt|east|west|pacific|central|mountain|world|international|global|europe|asia|africa|americas|arabia|balkans|london|scotland|wales|northern|ireland|granada|central|midlands|hd|fhd|uhd|sd|4k|8k|live)\b`)
	chFamCopyDigitRe  = regexp.MustCompile(`\s+\d{1,2}$`)
	chFamParenQualRe  = regexp.MustCompile(`(?i)[\[(]\s*(?:340p?|360p?|480p?|540p?|720p?|1080p?|2160p?|4k|8k|uhd|fhd|hd|sd|hevc|hdr|hlg|(?:25|30|50|60)\s*fps|raw|vip|full\s*hd|low\s*latency|bak|backup|reserve|s[1-9]|server\s*[1-9])\s*[\])]`)
	chFamPipeSegRe    = regexp.MustCompile(`(?i)(?:\||•|/)\s*(?:uk|us|usa|gb|ca|au|nz|ke|za|ng|fr|de|es|it|pt|en|eng|(?:25|30|50|60)\s*fps|340p?|360p?|480p?|540p?|576p?|720p?|1080p?|2160p?|4k|8k|uhd|fhd|hd|sd|lq|raw|vip|hevc|h\.?265|x265|hdr|hlg|low\s*latency|backup|bak|reserve|alt|s[1-9]|server\s*[1-9])\s*$`)
	chFamCountryPreRe = regexp.MustCompile(`(?i)^(us|usa|uk|gb|ca|au|nz|ke|za|ng|fr|de|es|it|pt|in|tr|ar|pl|nl)\s*(?::|\||-|/|┃|—|–)\s*`)
	chFamCountryTokRe = regexp.MustCompile(`(?i)(?:^|[\s\[\(\|:/-])(uk|gb|us|usa|ca|au|nz|ke|kenya|za|ng)(?:$|[\s\]\)\|:/-])`)
	chFamNonEngTokRe  = regexp.MustCompile(`(?i)(?:^|[\s\[\(\|:/-])(fr|french|de|german|es|spanish|latino|lat|it|italian|pt|portuguese|br|brazil|ar|arabic|tr|turkish|pl|polish|nl|dutch|ro|romanian|gr|greek|ru|russian|hu|hungarian|cz|czech|bg|bulgarian|rs|hr|al|albanian|ir|farsi|persian|pk|urdu|hi|hindi|tamil|telugu|malayalam|bangla|bengali)(?:$|[\s\]\)\|:/-])`)
	chFamEnglishTokRe = regexp.MustCompile(`(?i)(?:^|[\s\[\(\|:/-])(en|eng|english|uk|gb|us|usa|ca|au|nz|ie|ke|kenya|za|ng|gh)(?:$|[\s\]\)\|:/-])`)
)

// ExtractChannelQualityTier detects explicit resolution labels (4K, 1080p, 720p, 480p, 360p)
// from a channel name or stream URL, returning a clean display label and nominal height.
func ExtractChannelQualityTier(rawName, streamURL string) (string, int) {
	check := func(s string) (string, int) {
		low := strings.ToLower(s)
		switch {
		case regexp.MustCompile(`\b(?:4k|uhd|2160p?|8k)\b`).MatchString(low):
			return "4K", 2160
		case regexp.MustCompile(`\b(?:1080p?|fhd|full\s*hd)\b`).MatchString(low):
			return "1080p", 1080
		case regexp.MustCompile(`\b720p?\b`).MatchString(low) || regexp.MustCompile(`\bhd\b`).MatchString(low):
			return "720p", 720
		case regexp.MustCompile(`\b(?:480p?|540p?|576p?)\b`).MatchString(low):
			return "480p", 480
		case regexp.MustCompile(`\b(?:340p?|360p?|240p?|sd|lq)\b`).MatchString(low):
			return "360p", 360
		default:
			return "", 0
		}
	}
	if q, h := check(rawName); h > 0 {
		return q, h
	}
	if q, h := check(streamURL); h > 0 {
		return q, h
	}
	return "Auto", 0
}

// ExtractChannelCountryEdition extracts an explicit country edition code (US, UK, CA, AU, KE, ZA, etc.)
// from a channel name so distinct country versions stay separate channels while US state affiliates collapse.
func ExtractChannelCountryEdition(rawName string) string {
	s := strings.TrimSpace(rawName)
	if s == "" {
		return ""
	}
	if m := chFamCountryPreRe.FindStringSubmatch(s); len(m) > 1 {
		return canonicalCountryCode(m[1])
	}
	all := chFamCountryTokRe.FindAllStringSubmatch(s, -1)
	if len(all) > 0 {
		return canonicalCountryCode(all[len(all)-1][1])
	}
	return ""
}

func canonicalCountryCode(tok string) string {
	switch strings.ToUpper(strings.TrimSpace(tok)) {
	case "US", "USA":
		return "US"
	case "UK", "GB":
		return "UK"
	case "CA":
		return "CA"
	case "AU":
		return "AU"
	case "NZ":
		return "NZ"
	case "KE", "KENYA":
		return "KE"
	case "ZA", "SA":
		return "ZA"
	case "NG":
		return "NG"
	case "FR":
		return "FR"
	case "DE":
		return "DE"
	case "ES":
		return "ES"
	case "IT":
		return "IT"
	case "PT":
		return "PT"
	case "IN":
		return "IN"
	default:
		return strings.ToUpper(strings.TrimSpace(tok))
	}
}

// ExtractChannelStreamVariantLabel extracts a user-facing server/quality selector label
// (e.g. "50 FPS", "60 FPS", "4K", "1080p", "720p", "SD", "HEVC", "Backup", "S2") alongside nominal height.
func ExtractChannelStreamVariantLabel(rawName, streamURL string) (string, int) {
	low := strings.ToLower(strings.TrimSpace(rawName + " " + streamURL))
	_, h := ExtractChannelQualityTier(rawName, streamURL)
	switch {
	case regexp.MustCompile(`\b60\s*fps\b`).MatchString(low):
		if h == 0 {
			h = 1080
		}
		return "60 FPS", h
	case regexp.MustCompile(`\b50\s*fps\b`).MatchString(low):
		if h == 0 {
			h = 1080
		}
		return "50 FPS", h
	case h > 0:
		q, _ := ExtractChannelQualityTier(rawName, streamURL)
		return q, h
	case regexp.MustCompile(`\bhevc|h\.?265|x265\b`).MatchString(low):
		return "HEVC", 1080
	case regexp.MustCompile(`\b(?:backup|bak|reserve|alt)\b`).MatchString(low):
		return "Backup", 0
	case regexp.MustCompile(`\braw\b`).MatchString(low):
		return "RAW", 1080
	case regexp.MustCompile(`\bvip\b`).MatchString(low):
		return "VIP", 1080
	case regexp.MustCompile(`\bs([1-9])\b`).MatchString(low):
		if m := regexp.MustCompile(`\b(s[1-9])\b`).FindStringSubmatch(low); len(m) > 1 {
			return strings.ToUpper(m[1]), 0
		}
	}
	if ed := ExtractChannelCountryEdition(rawName); ed != "" {
		return ed, 0
	}
	return "Auto", 0
}

// StripChannelQualityTokens cleans noisy resolution/codec tags (340p/720p/1080p/4K/FHD/SD/HEVC/RAW/VIP/50 FPS)
// while keeping meaningful channel names and optional country edition labels intact.
func StripChannelQualityTokens(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	s = cleanChannelDisplayName(s)
	for {
		trimmed := strings.TrimSpace(chFamPipeSegRe.ReplaceAllString(s, ""))
		if trimmed == s {
			break
		}
		s = trimmed
	}
	s = chFamParenQualRe.ReplaceAllString(s, " ")
	s = chFamQualityTokRe.ReplaceAllString(s, " ")
	s = strings.TrimSpace(chFamMultiSpaceRe.ReplaceAllString(s, " "))
	s = strings.Trim(s, "-:|/• ")
	s = strings.TrimSpace(chFamMultiSpaceRe.ReplaceAllString(s, " "))
	if s == "" {
		return strings.TrimSpace(raw)
	}
	return s
}

var usStateAndCityTokens = map[string]bool{
	"alabama": true, "alaska": true, "arizona": true, "arkansas": true, "california": true,
	"colorado": true, "connecticut": true, "delaware": true, "florida": true, "georgia": true,
	"hawaii": true, "idaho": true, "illinois": true, "indiana": true, "iowa": true,
	"kansas": true, "kentucky": true, "louisiana": true, "maine": true, "maryland": true,
	"massachusetts": true, "michigan": true, "minnesota": true, "mississippi": true, "missouri": true,
	"montana": true, "nebraska": true, "nevada": true, "newhampshire": true, "newjersey": true,
	"newmexico": true, "newyork": true, "northcarolina": true, "northdakota": true, "ohio": true,
	"oklahoma": true, "oregon": true, "pennsylvania": true, "rhodeisland": true, "southcarolina": true,
	"southdakota": true, "tennessee": true, "texas": true, "utah": true, "vermont": true,
	"virginia": true, "washington": true, "westvirginia": true, "wisconsin": true, "wyoming": true,
	"dc": true, "miami": true, "tampa": true, "orlando": true, "jacksonville": true,
	"dallas": true, "houston": true, "austin": true, "sanantonio": true, "losangeles": true,
	"sanfrancisco": true, "sandiego": true, "sacramento": true, "chicago": true, "boston": true,
	"philadelphia": true, "pittsburgh": true, "atlanta": true, "seattle": true, "phoenix": true,
	"denver": true, "detroit": true, "minneapolis": true, "cleveland": true, "charlotte": true,
	"portland": true, "stlouis": true, "indianapolis": true, "baltimore": true, "nashville": true,
	"saltlake": true, "kansascity": true, "columbus": true, "cincinnati": true, "milwaukee": true,
	"lasvegas": true, "memphis": true, "louisville": true, "hartford": true, "buffalo": true,
	"neworleans": true, "anchorage": true, "honolulu": true, "fresno": true, "raleigh": true,
	"puertorico": true, "pr": true, "newengland": true, "bayarea": true, "elpaso": true,
	"mcallen": true, "tucson": true, "bakersfield": true, "albuquerque": true, "oklahomacity": true,
	"omaha": true, "richmond": true, "norfolk": true, "charleston": true, "birmingham": true,
	"knoxville": true, "tulsa": true, "wichita": true, "desmoines": true, "madison": true,
	"rochester": true, "syracuse": true, "albany": true, "providence": true, "sacramentovalley": true,
	"ontario": true, "atlantic": true, "northeast": true, "southeast": true, "midwest": true,
	"southwest": true, "northwest": true, "nacional": true, "national": true, "de": true,
	"east": true, "west": true, "central": true, "mountain": true, "pacific": true,
	"fl": true, "ak": true, "wa": true, "ca": true, "tx": true, "ny": true, "il": true,
	"ga": true, "oh": true, "mi": true, "pa": true, "az": true, "co": true, "ma": true,
	"va": true, "nc": true, "tn": true, "mo": true, "md": true, "wi": true, "mn": true,
	"in": true, "or": true, "nv": true, "nj": true,
}

var usCallsignNetworkMap = map[string]struct {
	net   string
	label string
}{
	"wcbs": {"cbs", "CBS"}, "kcbs": {"cbs", "CBS"}, "wbbm": {"cbs", "CBS"}, "kyw": {"cbs", "CBS"}, "wbz": {"cbs", "CBS"},
	"wfor": {"cbs", "CBS"}, "ktvt": {"cbs", "CBS"}, "wgcl": {"cbs", "CBS"}, "wanf": {"cbs", "CBS"}, "kiro": {"cbs", "CBS"},
	"kpho": {"cbs", "CBS"}, "kcnc": {"cbs", "CBS"}, "wwj": {"cbs", "CBS"}, "wcco": {"cbs", "CBS"}, "wusa": {"cbs", "CBS"},
	"wnbc": {"nbc", "NBC"}, "knbc": {"nbc", "NBC"}, "wmaq": {"nbc", "NBC"}, "wcau": {"nbc", "NBC"}, "wbts": {"nbc", "NBC"},
	"wtvj": {"nbc", "NBC"}, "kxas": {"nbc", "NBC"}, "wxia": {"nbc", "NBC"}, "king": {"nbc", "NBC"}, "kpnx": {"nbc", "NBC"},
	"kusa": {"nbc", "NBC"}, "wdiv": {"nbc", "NBC"}, "kare": {"nbc", "NBC"}, "wrc": {"nbc", "NBC"}, "kprc": {"nbc", "NBC"},
	"wabc": {"abc", "ABC"}, "kabc": {"abc", "ABC"}, "wls": {"abc", "ABC"}, "wpvi": {"abc", "ABC"}, "wcvb": {"abc", "ABC"},
	"wplg": {"abc", "ABC"}, "wfaa": {"abc", "ABC"}, "wsb": {"abc", "ABC"}, "komo": {"abc", "ABC"}, "knxv": {"abc", "ABC"},
	"kmgh": {"abc", "ABC"}, "wxyz": {"abc", "ABC"}, "kstp": {"abc", "ABC"}, "wjla": {"abc", "ABC"}, "ktrk": {"abc", "ABC"},
	"wnyw": {"fox", "FOX"}, "kttv": {"fox", "FOX"}, "wfld": {"fox", "FOX"}, "wtxf": {"fox", "FOX"}, "wfxt": {"fox", "FOX"},
	"wsvn": {"fox", "FOX"}, "kdfw": {"fox", "FOX"}, "waga": {"fox", "FOX"}, "kcpq": {"fox", "FOX"}, "ksaz": {"fox", "FOX"},
	"kdvr": {"fox", "FOX"}, "wjbk": {"fox", "FOX"}, "kmsp": {"fox", "FOX"}, "wttg": {"fox", "FOX"}, "kriv": {"fox", "FOX"},
	"wscv": {"telemundo", "Telemundo"}, "wnju": {"telemundo", "Telemundo"}, "kvea": {"telemundo", "Telemundo"},
	"wsns": {"telemundo", "Telemundo"}, "ktmd": {"telemundo", "Telemundo"}, "kxtx": {"telemundo", "Telemundo"},
	"ksts": {"telemundo", "Telemundo"}, "kvda": {"telemundo", "Telemundo"}, "ktaz": {"telemundo", "Telemundo"},
	"kblr": {"telemundo", "Telemundo"}, "wkaq": {"telemundo", "Telemundo"},
	"kmex": {"univision", "Univision"}, "wxtv": {"univision", "Univision"}, "wltv": {"univision", "Univision"},
	"wgbp": {"univision", "Univision"}, "kuvn": {"univision", "Univision"}, "kwex": {"univision", "Univision"},
	"ktvw": {"univision", "Univision"},
}

// DetectUSNetworkAffiliate detects US broadcast local state/city/callsign affiliates (e.g. "CBS Florida",
// "CBS Alaska", "CBS Washington", "WCBS", "WNBC Miami") so they collapse into one mainstream national flagship.
func DetectUSNetworkAffiliate(rawName string) (famKey string, cleanLabel string, isRegionalAffiliate bool) {
	noPrefix := cleanChannelDisplayName(rawName)
	low := strings.ToLower(strings.TrimSpace(noPrefix))
	low = chFamQualityTokRe.ReplaceAllString(low, " ")
	low = chFamBracketRe.ReplaceAllString(low, " ")
	low = strings.NewReplacer("-", " ", "_", " ", "|", " ", ":", " ", "/", " ", ".", " ", "(", " ", ")", " ").Replace(low)
	low = strings.TrimSpace(chFamMultiSpaceRe.ReplaceAllString(low, " "))
	if low == "" {
		return "", "", false
	}

	words := strings.Fields(low)
	if len(words) > 0 && words[0] == "sportsnet" && !strings.Contains(low, "one") && !strings.Contains(low, "world") && !strings.Contains(low, "360") {
		if len(words) == 1 {
			return "net:sportsnet:ca", "Sportsnet", false
		}
		for _, tok := range words[1:] {
			if tok == "east" || tok == "west" || tok == "ontario" || tok == "pacific" || tok == "national" || tok == "ca" {
				return "net:sportsnet:ca", "Sportsnet", tok != "national" && tok != "ca"
			}
		}
	}

	// Never collapse distinct sub-networks like CBS Sports, CBS News, Fox News, FS1, CNBC, NBC Sports.
	if strings.Contains(low, "news") || strings.Contains(low, "sport") || strings.Contains(low, "business") ||
		strings.Contains(low, "reality") || strings.Contains(low, "weather") || strings.Contains(low, "soul") ||
		strings.Contains(low, "fs1") || strings.Contains(low, "fs2") || strings.Contains(low, "cnbc") ||
		strings.Contains(low, "msnbc") || strings.Contains(low, "deportes") || strings.Contains(low, "universo") {
		return "", "", false
	}

	for _, w := range words {
		if info, ok := usCallsignNetworkMap[w]; ok {
			isNY := w == "wcbs" || w == "wnbc" || w == "wabc" || w == "wnyw" || w == "wnju" || w == "wxtv"
			return "net:" + info.net + ":us", info.label, !isNY
		}
	}

	// Normalize pairs like "new york", "los angeles" into joined keys to inspect geo tokens
	joinedPairs := make([]string, 0, len(words))
	for i := 0; i < len(words); i++ {
		if i+1 < len(words) {
			joinedPairs = append(joinedPairs, words[i]+words[i+1])
		}
		joinedPairs = append(joinedPairs, words[i])
	}

	checkNet := func(prefix, key, label string) (string, string, bool, bool) {
		if words[0] == prefix || (prefix == "cw" && len(words) >= 2 && words[0] == "the" && words[1] == "cw") {
			restTokens := words[1:]
			if words[0] == "the" {
				restTokens = words[2:]
			}
			// Also scan rest tokens joined in pairs
			hasRegionalGeo := false
			hasPlainOrNational := len(restTokens) == 0
			for idx, tok := range restTokens {
				if tok == "us" || tok == "usa" || tok == "national" || tok == "network" || tok == "east" {
					hasPlainOrNational = true
					if tok != "east" && !hasRegionalGeo {
						continue
					}
				}
				if usStateAndCityTokens[tok] || (idx+1 < len(restTokens) && usStateAndCityTokens[tok+restTokens[idx+1]]) {
					hasRegionalGeo = true
					break
				}
				if n, nErr := strconv.Atoi(tok); nErr == nil && n >= 2 && n <= 99 {
					hasRegionalGeo = true
					break
				}
				if len(tok) >= 4 && (strings.HasPrefix(tok, "w") || strings.HasPrefix(tok, "k")) && !hasPlainOrNational {
					// FCC 4-letter callsign attached e.g. "CBS WCBS" / "FOX WTTG"
					hasRegionalGeo = true
				}
			}
			if hasPlainOrNational && !hasRegionalGeo {
				return key, label, false, true
			}
			if hasRegionalGeo {
				return key, label, true, true
			}
			// Generic "CBS 1" / "CBS Network" still maps to national flagship with slight regional penalty
			if len(restTokens) == 1 && (restTokens[0] == "tv" || restTokens[0] == "1") {
				return key, label, false, true
			}
		}
		return "", "", false, false
	}

	for _, pair := range []struct{ p, k, l string }{
		{"cbs", "net:cbs:us", "CBS"},
		{"nbc", "net:nbc:us", "NBC"},
		{"abc", "net:abc:us", "ABC"},
		{"fox", "net:fox:us", "FOX"},
		{"cw", "net:cw:us", "The CW"},
		{"pbs", "net:pbs:us", "PBS"},
		{"telemundo", "net:telemundo:us", "Telemundo"},
		{"univision", "net:univision:us", "Univision"},
		{"unimas", "net:unimas:us", "UniMas"},
		{"ion", "net:ion:us", "ION"},
	} {
		if k, l, reg, ok := checkNet(pair.p, pair.k, pair.l); ok {
			_ = joinedPairs
			return k, l, reg
		}
	}
	return "", "", false
}

// ChannelEnglishPriorityScore prioritizes English-speaking channels & local Kenyan/African English flagships
// ahead of foreign-language regional channels across Viu, IPTV, and Free iptv.org lists.
func ChannelEnglishPriorityScore(name, group, country string) int {
	combined := strings.TrimSpace(name + " " + group + " " + country)
	if combined == "" {
		return 0
	}
	low := strings.ToLower(combined)
	if chFamNonEngTokRe.MatchString(low) && !chFamEnglishTokRe.MatchString(low) {
		return -95
	}
	c := strings.ToUpper(strings.TrimSpace(country))
	if c == "" {
		c = ExtractChannelCountryEdition(name)
	}
	switch c {
	case "US", "UK", "CA", "AU", "NZ", "IE", "KE", "ZA", "NG", "GH":
		return 65
	}
	if chFamEnglishTokRe.MatchString(low) {
		return 65
	}
	for _, brand := range []string{
		"citizen", "ntv", "ktn", "k24", "tv47", "supersport", "sky sports", "tnt sports", "espn",
		"nbc", "cbs", "abc", "fox", "bbc", "itv", "channel 4", "cnn", "cnbc", "msnbc", "bloomberg",
		"cartoon network", "nickelodeon", "disney", "boomerang", "cbeebies", "discovery", "nat geo",
		"national geographic", "history", "animal planet", "hbo", "showtime", "starz", "amc", "fx",
		"tnt", "tbs", "usa network", "comedy central", "mtv", "vh1", "africa magic", "m-net",
	} {
		if strings.Contains(low, brand) {
			return 55
		}
	}
	return 0
}

func isSingleOriginChannelBrand(norm string) bool {
	for _, prefix := range []string{
		"skysports", "tntsports", "btsport", "premiersports",
		"bbcone", "bbctwo", "bbcthree", "bbcfour", "bbc1", "bbc2", "bbc3", "bbc4",
		"itv1", "itv2", "itv3", "itv4", "channel4", "channel5",
		"supersport", "optussport", "tsn", "canalplus", "movistar",
		"usanetwork", "peacock", "cbssports", "nbcsports", "foxcricket", "foxsoccer",
		"fs1", "fs2", "msnbc", "citizentv", "ntvkenya", "ktn", "k24", "tv47", "kbc", "inooro",
	} {
		if norm == prefix || strings.HasPrefix(norm, prefix) {
			return true
		}
	}
	return false
}

// CanonicalChannelGroupingKey computes a strict grouping key for exact same-channel quality/stream consolidation
// (merging 340p/360p/720p/1080p/4K/50 FPS/60 FPS/RAW/VIP streams + "| UK" & "| 50 FPS" variants of single-origin
// networks and US state affiliates into one entry, while preserving distinct US vs UK global editions and numbered channels).
func CanonicalChannelGroupingKey(rawName string) (groupKey string, displayLabel string) {
	if fk, lbl, _ := DetectUSNetworkAffiliate(rawName); fk != "" {
		return fk, lbl
	}
	edition := ExtractChannelCountryEdition(rawName)
	cleaned := StripChannelQualityTokens(rawName)
	norm := normalizeChannelKey(cleaned)
	if norm == "" {
		norm = normalizeChannelKey(rawName)
	}
	if edition == "" && norm != "" {
		// Also extract trailing edition that appeared before StripChannelQualityTokens stripped "| UK"
		for _, tok := range []string{"uk", "us", "ca", "au", "ke", "za"} {
			if strings.HasSuffix(norm, tok) && len(norm) > len(tok)+3 {
				if isSingleOriginChannelBrand(strings.TrimSuffix(norm, tok)) {
					norm = strings.TrimSuffix(norm, tok)
				}
			}
		}
	}
	if isSingleOriginChannelBrand(norm) {
		return norm, cleaned
	}
	if edition == "US" || edition == "UK" || edition == "CA" || edition == "AU" || edition == "KE" || edition == "ZA" || edition == "FR" || edition == "DE" || edition == "ES" || edition == "IT" {
		if norm != "" {
			return norm + ":" + strings.ToLower(edition), cleaned
		}
	}
	return norm, cleaned
}

// ClassifyChannelFamily normalizes noisy IPTV/Viu station names into a canonical family key so
// regional, quality, and numbered variants (e.g. BBC News US, BBC News UK, BBC News 1, BBC News 2)
// collapse into one representative flagship station per highlights or directory slot.
func ClassifyChannelFamily(name string) (familyKey string, cleanLabel string, dropOverflow bool) {
	if fk, lbl, _ := DetectUSNetworkAffiliate(name); fk != "" {
		return fk, lbl, false
	}
	country := ExtractChannelCountryEdition(name)
	countrySuffix := ""
	if country == "US" || country == "UK" || country == "CA" || country == "AU" {
		countrySuffix = ":" + strings.ToLower(country)
	}

	cleaned := strings.ToLower(strings.TrimSpace(cleanChannelDisplayName(name)))
	cleaned = chFamBracketRe.ReplaceAllString(cleaned, " ")
	cleaned = chFamCallsignRe.ReplaceAllString(cleaned, " ")
	cleaned = strings.NewReplacer("-", " ", "_", " ", "|", " ", ":", " ", "/", " ", ".", " ").Replace(cleaned)
	cleaned = strings.TrimSpace(chFamMultiSpaceRe.ReplaceAllString(cleaned, " "))
	if cleaned == "" {
		return "", "", false
	}

	stripped := strings.TrimSpace(chFamMultiSpaceRe.ReplaceAllString(chFamRegionTokRe.ReplaceAllString(cleaned, " "), " "))
	stripped = strings.TrimSpace(strings.ReplaceAll(stripped, "+1", ""))
	stripped = strings.TrimSpace(chFamMultiSpaceRe.ReplaceAllString(stripped, " "))

	labelWithCountry := func(base string) string {
		if country == "US" || country == "UK" || country == "CA" || country == "AU" {
			return base + " " + country
		}
		return base
	}

	// Major news flagships: keep distinct US vs UK country editions separate while collapsing copies within the same country
	switch {
	case strings.Contains(cleaned, "bbc world news") || cleaned == "bbc news" || strings.HasPrefix(cleaned, "bbc news "):
		return "news:bbcnews" + countrySuffix, labelWithCountry("BBC News"), false
	case cleaned == "sky news" || strings.HasPrefix(cleaned, "sky news "):
		return "news:skynews" + countrySuffix, labelWithCountry("Sky News"), false
	case (cleaned == "cnn" || strings.HasPrefix(cleaned, "cnn ")) && !strings.Contains(cleaned, "news18") && !strings.Contains(cleaned, "news 18"):
		return "news:cnn" + countrySuffix, labelWithCountry("CNN"), false
	case strings.HasPrefix(cleaned, "fox news"):
		return "news:foxnews", "Fox News", false
	case strings.HasPrefix(cleaned, "fox business"):
		return "news:foxbusiness", "Fox Business", false
	case cleaned == "msnbc" || strings.HasPrefix(cleaned, "msnbc "):
		return "news:msnbc", "MSNBC", false
	case cleaned == "cnbc" || strings.HasPrefix(cleaned, "cnbc "):
		return "news:cnbc" + countrySuffix, labelWithCountry("CNBC"), false
	case strings.HasPrefix(cleaned, "al jazeera"):
		return "news:aljazeera", "Al Jazeera", false
	case cleaned == "bloomberg" || strings.HasPrefix(cleaned, "bloomberg "):
		return "news:bloomberg" + countrySuffix, labelWithCountry("Bloomberg"), false
	case strings.HasPrefix(cleaned, "france 24"):
		return "news:france24", "France 24", false
	case strings.HasPrefix(cleaned, "euronews"):
		return "news:euronews", "Euronews", false
	case cleaned == "dw" || strings.HasPrefix(cleaned, "dw ") || strings.HasPrefix(cleaned, "deutsche welle"):
		return "news:dw", "DW News", false
	case strings.HasPrefix(cleaned, "cbs news"):
		return "net:cbsnews", "CBS News", false
	case strings.HasPrefix(cleaned, "nbc news"):
		return "net:nbcnews", "NBC News", false
	}

	// UK public terrestrial flagships
	switch {
	case stripped == "bbc one" || strings.HasPrefix(stripped, "bbc one ") || stripped == "bbc 1" || strings.HasPrefix(stripped, "bbc 1 "):
		return "uk:bbcone", "BBC One", false
	case stripped == "bbc two" || strings.HasPrefix(stripped, "bbc two ") || stripped == "bbc 2" || strings.HasPrefix(stripped, "bbc 2 "):
		return "uk:bbctwo", "BBC Two", false
	case stripped == "bbc three" || strings.HasPrefix(stripped, "bbc three ") || stripped == "bbc 3":
		return "uk:bbcthree", "BBC Three", false
	case stripped == "bbc four" || strings.HasPrefix(stripped, "bbc four ") || stripped == "bbc 4":
		return "uk:bbcfour", "BBC Four", false
	case stripped == "itv" || stripped == "itv1" || stripped == "itv 1" || strings.HasPrefix(stripped, "itv1 ") || strings.HasPrefix(stripped, "itv 1 "):
		return "uk:itv1", "ITV1", false
	case stripped == "itv2" || stripped == "itv 2" || strings.HasPrefix(stripped, "itv2 ") || strings.HasPrefix(stripped, "itv 2 "):
		return "uk:itv2", "ITV2", false
	case stripped == "itv3" || stripped == "itv 3" || strings.HasPrefix(stripped, "itv3 ") || strings.HasPrefix(stripped, "itv 3 "):
		return "uk:itv3", "ITV3", false
	case stripped == "itv4" || stripped == "itv 4" || strings.HasPrefix(stripped, "itv4 ") || strings.HasPrefix(stripped, "itv 4 "):
		return "uk:itv4", "ITV4", false
	case stripped == "channel 4" || strings.HasPrefix(stripped, "channel 4 "):
		return "uk:channel4", "Channel 4", false
	case stripped == "channel 5" || strings.HasPrefix(stripped, "channel 5 "):
		return "uk:channel5", "Channel 5", false
	}

	// US broadcast flagships (keep ABC News, NBC Sports, CBS Sports, Fox News, FS1/FS2 separate)
	switch {
	case (cleaned == "abc" || strings.HasPrefix(cleaned, "abc ")) && !strings.Contains(cleaned, "news"):
		return "net:abc", "ABC", false
	case cleaned == "abc news" || strings.HasPrefix(cleaned, "abc news"):
		if m := chFamFeedNumRe.FindStringSubmatch(cleaned); len(m) > 1 && m[1] != "" {
			if n, _ := strconv.Atoi(m[1]); n >= 2 {
				return "net:abcnews", "ABC News", true
			}
		}
		return "net:abcnews", "ABC News", false
	case (cleaned == "nbc" || strings.HasPrefix(cleaned, "nbc ")) && !strings.Contains(cleaned, "sport"):
		return "net:nbc", "NBC", false
	case (cleaned == "cbs" || strings.HasPrefix(cleaned, "cbs ")) && !strings.Contains(cleaned, "sport"):
		return "net:cbs", "CBS", false
	case (cleaned == "fox" || strings.HasPrefix(cleaned, "fox ")) && !strings.Contains(cleaned, "news") && !strings.Contains(cleaned, "sport") && !strings.Contains(cleaned, "business"):
		return "net:fox", "FOX", false
	}

	// East African / Kenyan local flagships
	switch {
	case stripped == "citizen" || strings.HasPrefix(stripped, "citizen "):
		return "af:citizentv", "Citizen TV", false
	case strings.HasPrefix(stripped, "ktn news"):
		return "af:ktnnews", "KTN News", false
	case strings.HasPrefix(stripped, "ktn"):
		return "af:ktnhome", "KTN Home", false
	case strings.HasPrefix(stripped, "k24"):
		return "af:k24", "K24", false
	case strings.HasPrefix(stripped, "tv47"):
		return "af:tv47", "TV47", false
	case strings.HasPrefix(stripped, "inooro"):
		return "af:inooro", "Inooro TV", false
	case (stripped == "ntv" || strings.HasPrefix(stripped, "ntv ")) && !strings.Contains(cleaned, "uganda") && !strings.Contains(cleaned, " ug "):
		return "af:ntvke", "NTV Kenya", false
	}

	// Sky Sports named sub-channels (keep Main Event, PL, F1, Football separate while grouping UK/VIP/UHD/1 clones)
	if strings.HasPrefix(stripped, "sky sports ") {
		sub := strings.TrimSpace(strings.TrimPrefix(stripped, "sky sports "))
		sub = chFamCopyDigitRe.ReplaceAllString(sub, "")
		if sub == "" {
			sub = "main"
		}
		return "sport:skysports:" + strings.ReplaceAll(sub, " ", "_"), "", false
	}

	// Multi-feed sports families: keep top 1-4 flagship feeds, mark overflow (N+) & event/PPV clutter
	multiSportBrands := []struct {
		prefix string
		label  string
		maxNum int
	}{
		{"dazn", "DAZN", 2},
		{"bein sports", "beIN Sports", 3},
		{"optus sport", "Optus Sport", 2},
		{"peacock", "Peacock", 2},
		{"eurosport", "Eurosport", 2},
		{"tnt sports", "TNT Sports", 4},
		{"bt sport", "TNT Sports", 4},
	}
	for _, b := range multiSportBrands {
		if stripped == b.prefix || strings.HasPrefix(stripped, b.prefix+" ") {
			rest := strings.TrimSpace(strings.TrimPrefix(stripped, b.prefix))
			if rest == "" {
				return "sport:" + b.prefix + ":1", b.label + " 1", false
			}
			toks := strings.Fields(rest)
			if len(toks) > 0 {
				if n, err := strconv.Atoi(toks[0]); err == nil && n > 0 {
					return fmt.Sprintf("sport:%s:%d", b.prefix, n), fmt.Sprintf("%s %d", b.label, n), n > b.maxNum
				}
				if toks[0] == "ppv" || toks[0] == "event" || toks[0] == "extra" || toks[0] == "laliga" || toks[0] == "f1" {
					if toks[0] == "f1" || toks[0] == "laliga" {
						return "sport:" + b.prefix + ":" + toks[0], b.label + " " + strings.ToUpper(toks[0]), false
					}
					return "sport:" + b.prefix + ":overflow", b.label, true
				}
			}
			return "sport:" + b.prefix + ":" + strings.Join(toks, "_"), b.label + " " + rest, false
		}
	}

	// Popular flagship networks: preserve explicit country editions (e.g. Cartoon Network US vs UK, Discovery US vs UK)
	flagships := []struct {
		key   string
		match string
		label string
	}{
		{"aande", "a&e", "A&E"},
		{"aande", "ae ", "A&E"},
		{"hbo", "hbo", "HBO"},
		{"espn", "espn", "ESPN"},
		{"discovery", "discovery", "Discovery Channel"},
		{"natgeo", "national geographic", "National Geographic"},
		{"natgeo", "nat geo", "National Geographic"},
		{"disney", "disney channel", "Disney Channel"},
		{"cartoonnetwork", "cartoon network", "Cartoon Network"},
		{"nickelodeon", "nickelodeon", "Nickelodeon"},
		{"comedycentral", "comedy central", "Comedy Central"},
	}
	for _, fl := range flagships {
		if stripped == fl.match || (fl.match == "espn" && stripped == "espn2") {
			if stripped == "espn2" {
				return "flag:espn2" + countrySuffix, labelWithCountry("ESPN 2"), false
			}
			return "flag:" + fl.key + countrySuffix, labelWithCountry(fl.label), false
		}
		if fl.match != "espn" && fl.match != "hbo" && strings.HasPrefix(stripped, fl.match+" ") {
			return "flag:" + fl.key + countrySuffix, labelWithCountry(fl.label), false
		}
	}

	baseStripped := strings.TrimSpace(chFamMultiSpaceRe.ReplaceAllString(chFamStripRe.ReplaceAllString(stripped, " "), " "))
	if k := normalizeChannelKey(baseStripped); k != "" {
		return k + countrySuffix, "", false
	}
	return normalizeChannelKey(name) + countrySuffix, "", false
}

// ScoreChannelVariantPopularity ranks candidates sharing a channel family by combining tracked
// prominence, active live broadcast metadata, and national-origin / international flagship priority.
func ScoreChannelVariantPopularity(familyKey string, rawName string, popularityScore int, tracked bool, hasLive bool) int {
	score := popularityScore + ChannelEnglishPriorityScore(rawName, "", ExtractChannelCountryEdition(rawName))
	if _, _, isRegAff := DetectUSNetworkAffiliate(rawName); isRegAff {
		score -= 60
	}
	if tracked {
		score += 40
	}
	if hasLive {
		score += 35
	}

	low := strings.ToLower(strings.TrimSpace(rawName))
	norm := strings.NewReplacer(":", " ", "|", " ", "-", " ", "_", " ", "(", " ", ")", " ").Replace(low)
	norm = " " + strings.TrimSpace(chFamMultiSpaceRe.ReplaceAllString(norm, " ")) + " "

	hasAny := func(tokens ...string) bool {
		for _, tok := range tokens {
			if strings.Contains(norm, " "+tok+" ") {
				return true
			}
		}
		return false
	}

	// National & international flagship preference by network origin
	switch {
	case strings.HasPrefix(familyKey, "uk:") || familyKey == "news:bbcnews" || familyKey == "news:skynews" || strings.HasPrefix(familyKey, "sport:skysports:") || strings.HasPrefix(familyKey, "sport:tnt sports"):
		switch {
		case hasAny("uk", "gb", "london") || (!hasAny("us", "usa", "au", "australia", "ca", "canada", "asia", "arabia", "africa", "world", "international")):
			score += 35
		case hasAny("world", "international", "global"):
			score += 25
		}
	case strings.HasPrefix(familyKey, "net:") || strings.HasPrefix(familyKey, "flag:") || familyKey == "news:cnn" || familyKey == "news:foxnews" || familyKey == "news:foxbusiness" || familyKey == "news:msnbc" || familyKey == "news:cnbc":
		switch {
		case hasAny("us", "usa", "east") || (!hasAny("uk", "gb", "au", "australia", "ca", "canada", "asia", "europe", "africa", "world", "international")):
			score += 35
		case hasAny("international", "world", "global", "english"):
			score += 25
		}
	case familyKey == "news:aljazeera" || familyKey == "news:bloomberg" || familyKey == "news:france24" || familyKey == "news:euronews" || familyKey == "news:dw":
		if hasAny("english", "world", "international", "global") || (!hasAny("arabic", "balkans", "spanish", "french", "german", "asia", "europe")) {
			score += 35
		} else {
			score += 10
		}
	case strings.HasPrefix(familyKey, "af:") || strings.Contains(familyKey, "supersport"):
		if hasAny("ke", "kenya", "za") || (!hasAny("uk", "us")) {
			score += 35
		}
	}

	// Penalize numbered overflow copies (e.g. "BBC News 1", "BBC News 2") for single-flagship networks
	if strings.HasPrefix(familyKey, "news:") && chFamCopyDigitRe.MatchString(strings.TrimSpace(chFamStripRe.ReplaceAllString(norm, " "))) {
		score -= 40
	}
	if strings.Contains(low, "+1") || hasAny("backup", "reserve", "alt", "sd", "scotland", "wales", "granada", "midlands") {
		score -= 25
	}
	if hasAny("uhd", "4k", "fhd", "hd") {
		score += 6
	}
	return score
}

func cleanChannelDisplayName(raw string) string {
	s := strings.TrimSpace(raw)
	for _, prefix := range []string{"US:", "UK:", "CA:", "KE:", "ZA:", "EA:", "AF:", "INT:", "VIP:", "RAW:", "HD:", "US |", "UK |", "KE |", "ZA |", "US -", "UK -", "KE -"} {
		if len(s) > len(prefix) && strings.EqualFold(s[:len(prefix)], prefix) {
			s = strings.TrimSpace(s[len(prefix):])
			break
		}
	}
	return s
}
