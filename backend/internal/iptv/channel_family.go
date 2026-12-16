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
	chFamFeedNumRe    = regexp.MustCompile(`\b(?:(\d{1,2})|(ppv|event|extra|plus|live|alternate|alt))\b`)
	chFamMultiSpaceRe = regexp.MustCompile(`\s+`)
	chFamStripRe      = regexp.MustCompile(`\b(?:uk|us|usa|gb|ca|au|za|ke|en|eng|vip|raw|hevc|50fps|60fps|backup|reserve|alt|east|west|pacific|central|mountain|world|international|global|europe|asia|africa|americas|arabia|balkans|london|scotland|wales|northern|ireland|granada|central|midlands|hd|fhd|uhd|sd|4k|8k|live)\b`)
	chFamCopyDigitRe  = regexp.MustCompile(`\s+\d{1,2}$`)
)

// ClassifyChannelFamily normalizes noisy IPTV/Viu station names into a canonical family key so
// regional, quality, and numbered variants (e.g. BBC News US, BBC News UK, BBC News 1, BBC News 2)
// collapse into one representative flagship station per highlights or directory slot.
func ClassifyChannelFamily(name string) (familyKey string, cleanLabel string, dropOverflow bool) {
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

	// Major news flagships (global, UK, US) whose regional/numbered branches belong in one highlight slot
	switch {
	case strings.Contains(cleaned, "bbc world news") || cleaned == "bbc news" || strings.HasPrefix(cleaned, "bbc news "):
		return "news:bbcnews", "BBC News", false
	case cleaned == "sky news" || strings.HasPrefix(cleaned, "sky news "):
		return "news:skynews", "Sky News", false
	case (cleaned == "cnn" || strings.HasPrefix(cleaned, "cnn ")) && !strings.Contains(cleaned, "news18") && !strings.Contains(cleaned, "news 18"):
		return "news:cnn", "CNN", false
	case strings.HasPrefix(cleaned, "fox news"):
		return "news:foxnews", "Fox News", false
	case strings.HasPrefix(cleaned, "fox business"):
		return "news:foxbusiness", "Fox Business", false
	case cleaned == "msnbc" || strings.HasPrefix(cleaned, "msnbc "):
		return "news:msnbc", "MSNBC", false
	case cleaned == "cnbc" || strings.HasPrefix(cleaned, "cnbc "):
		return "news:cnbc", "CNBC", false
	case strings.HasPrefix(cleaned, "al jazeera"):
		return "news:aljazeera", "Al Jazeera", false
	case cleaned == "bloomberg" || strings.HasPrefix(cleaned, "bloomberg "):
		return "news:bloomberg", "Bloomberg", false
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

	// Popular flagship networks whose East/West/UK/US/HD/SD regional clones collapse into one primary station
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
	}
	for _, fl := range flagships {
		if stripped == fl.match || (fl.match == "espn" && stripped == "espn2") {
			if stripped == "espn2" {
				return "flag:espn2", "ESPN 2", false
			}
			return "flag:" + fl.key, fl.label, false
		}
		if fl.match != "espn" && fl.match != "hbo" && strings.HasPrefix(stripped, fl.match+" ") {
			return "flag:" + fl.key, fl.label, false
		}
	}

	baseStripped := strings.TrimSpace(chFamMultiSpaceRe.ReplaceAllString(chFamStripRe.ReplaceAllString(stripped, " "), " "))
	if k := normalizeChannelKey(baseStripped); k != "" {
		return k, "", false
	}
	return normalizeChannelKey(name), "", false
}

// ScoreChannelVariantPopularity ranks candidates sharing a channel family by combining tracked
// prominence, active live broadcast metadata, and national-origin / international flagship priority.
func ScoreChannelVariantPopularity(familyKey string, rawName string, popularityScore int, tracked bool, hasLive bool) int {
	score := popularityScore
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
