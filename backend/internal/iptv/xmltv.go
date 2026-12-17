package iptv

import (
	"compress/gzip"
	"context"
	"encoding/xml"
	"fmt"
	"io"
	"log"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var DefaultXMLTVFeeds = []string{
	"https://epgshare01.online/epgshare01/epg_ripper_KE1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_ZA1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_NG1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_US1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_US2.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_UK1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_CA1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_AU1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_FR1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_DE1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_ES1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_IT1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_PT1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_NL1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_GR1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_RO1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_SE1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_BEIN1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_PLEX1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_PL1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_IN4.xml.gz",
}

type EPGSyncReport struct {
	FeedsFetched    int `json:"feedsFetched"`
	MatchedChannels int `json:"matchedChannels"`
	ProgramsStored  int `json:"programsStored"`
}

type epgProgramRecord struct {
	ChannelID      string
	XMLTVChannelID string
	Title          string
	Subtitle       string
	Description    string
	Category       string
	IconURL        string
	StartTime      time.Time
	EndTime        time.Time
}

var (
	resTagRe       = regexp.MustCompile(`\(\d{3,4}p\)|\[[^\]]+\]|\{[^}]+\}`)
	prefixRegionRe = regexp.MustCompile(`^(?:uk|us|usa|gb|ca|au|nz|ke|za|af|afr|africa|global|intl|int|world|mena|latam|asia|eu|fr|de|es|it|nl|in|pl|tr|dstv|gotv|viu|sky|raw|vip|hd|fhd|uhd|4k)\s*(?::|\||-|┃|—|–|/)\s*`)
	nonAlnumRe     = regexp.MustCompile(`[^a-z0-9]+`)
	stopTokenRe    = regexp.MustCompile(`\b(hd|sd|fhd|uhd|4k|8k|hevc|h265|60fps|50fps|raw|vip|bak|backup|usa|us|uk|gb|au|ca|nz|ke|za|af|pl|in|eu|eng|english|united states|australia|north america|south asia|london|meridian|granada|yorkshire|midlands|scotland|wales|sydney|melbourne|west|east|pacific|central|mountain|turkiye|us2|plex|tv|channel|network|feed|digital)\b`)
)

var channelAliases = map[string]string{
	"foxsports1":              "fs1",
	"foxsports2":              "fs2",
	"abcnewslive1":            "abcnewslive",
	"abcnewslive2":            "abcnewslive",
	"abcnewslive3":            "abcnewslive",
	"abcnewslive4":            "abcnewslive",
	"abcnewslive5":            "abcnewslive",
	"abcnewslive6":            "abcnewslive",
	"abcnewslive7":            "abcnewslive",
	"abcnewslive8":            "abcnewslive",
	"abcnewslive9":            "abcnewslive",
	"abcnewslive10":           "abcnewslive",
	"fifaplus":                "fifa",
	"bbcone":                  "bbcone",
	"bbc1":                    "bbcone",
	"bbconelondon":            "bbcone",
	"bbctwo":                  "bbctwo",
	"bbc2":                    "bbctwo",
	"bbcthree":                "bbcthree",
	"bbc3":                    "bbcthree",
	"bbcfour":                 "bbcfour",
	"bbc4":                    "bbcfour",
	"bbcnews":                 "bbcnews",
	"bbcworldnews":            "bbcnews",
	"bbcnewschannel":          "bbcnews",
	"itv":                     "itv1",
	"itv1":                    "itv1",
	"itvplus1":                "itv1plus1",
	"stv":                     "itv1",
	"ch4":                     "channel4",
	"4":                       "channel4",
	"five":                    "channel5",
	"5":                       "channel5",
	"dave":                    "uanddave",
	"udave":                   "uanddave",
	"gold":                    "uandgold",
	"ukgold":                  "uandgold",
	"alibi":                   "uandalibi",
	"drama":                   "uanddrama",
	"yesterday":               "uandyesterday",
	"eden":                    "uandeden",
	"sky1":                    "skyone",
	"skyshowcase":             "skyone",
	"aande":                   "ae",
	"aetv":                    "ae",
	"nationalgeographic":      "natgeo",
	"natgeotv":                "natgeo",
	"nationalgeographicwild":  "natgeowild",
	"thehistorychannel":       "history",
	"historychannel":          "history",
	"usanetwork":              "usa",
	"wabc":                    "abc",
	"wabctv":                  "abc",
	"wnbc":                    "nbc",
	"knbc":                    "nbc",
	"wcbs":                    "cbs",
	"kcbs":                    "cbs",
	"wnyw":                    "fox",
	"kttv":                    "fox",
	"cnni":                    "cnn",
	"cnninternational":        "cnn",
	"dazn":                    "dazn1",
	"skysports1":              "skysportsmainevent",
	"skysports2":              "skysportsaction",
	"skysports3":              "skysportsarena",
	"btsport1":                "tntsports1",
	"btsport2":                "tntsports2",
	"btsport3":                "tntsports3",
	"btsport4":                "tntsports4",
	"beinsports":              "beinsports1",
	"supersportepl":           "supersportpremierleague",
	"sspremierleague":         "supersportpremierleague",
	"sspsl":                   "supersportpsl",
	"ssfootball":              "supersportfootball",
	"citizentvkenya":          "citizentv",
	"citizen":                 "citizentv",
	"ntvkenya":                "ntv",
	"ktnkenya":                "ktn",
	"ktnhome":                 "ktn",
	"ktn":                     "ktn",
	"kbcchannel1":             "kbc",
	"kbctv":                   "kbc",
	"k24tv":                   "k24",
	"supersportpl":            "supersportpremierleague",
	"supersportf1":            "supersportmotorsport",
}

var popularEPGAllowKeys = map[string]bool{
	"abc": true, "abcnews": true, "abcnewslive": true, "nbc": true, "nbcsports": true, "cbs": true, "cbssports": true,
	"fox": true, "foxnews": true, "fs1": true, "fs2": true, "cw": true, "pbs": true,
	"espn": true, "espn2": true, "espnu": true, "espnnews": true,
	"dazn1": true, "dazn2": true, "skysportsmainevent": true, "skysportspremierleague": true,
	"skysportsfootball": true, "skysportsf1": true, "skysportsnews": true,
	"tntsports1": true, "tntsports2": true, "tntsports3": true, "tntsports4": true,
	"beinsports1": true, "beinsports2": true, "beinsportsenglish": true,
	"supersportpremierleague": true, "supersportfootball": true, "supersportvariety": true,
	"optussport1": true, "optussport2": true, "tsn1": true, "tsn2": true, "eurosport1": true, "eurosport2": true,
	"cnn": true, "msnbc": true, "cnbc": true, "skynews": true, "bbcnews": true, "aljazeera": true, "bloomberg": true,
	"bbcone": true, "bbctwo": true, "itv1": true, "channel4": true,
	"hbo": true, "showtime": true, "starz": true, "cinemax": true, "skycinema": true,
	"ae": true, "amc": true, "fx": true, "tnt": true, "tbs": true, "usa": true, "usanetwork": true, "bravo": true, "syfy": true,
	"discovery": true, "natgeo": true, "history": true, "animalplanet": true, "tlc": true,
	"disney": true, "disneychannel": true, "cartoonnetwork": true, "nickelodeon": true, "cbeebies": true,
}

type cachedEPGProgram struct {
	Title       string
	Description string
	Category    string
	IconURL     string
	StartTime   time.Time
	EndTime     time.Time
}

var (
	popularEPGMu          sync.RWMutex
	popularEPGByNormKey   = make(map[string][]cachedEPGProgram)
	popularEPGUpdatedAt   time.Time
	popularEPGWarmRunning bool
)

// NormalizeChannelEPGKey exposes canonical channel key normalization for XMLTV and private EPG matching.
func NormalizeChannelEPGKey(name string) string {
	return normalizeChannelKey(name)
}

func resolvePopularEPGKeyCandidate(raw string) string {
	k := normalizeChannelKey(raw)
	if popularEPGAllowKeys[k] || len(k) >= 2 {
		return k
	}
	return ""
}

func trailingChannelDigits(norm string) string {
	i := len(norm)
	for i > 0 && norm[i-1] >= '0' && norm[i-1] <= '9' {
		i--
	}
	return norm[i:]
}

// BuildEPGSlotFromProgram formats an EPG schedule record relative to now.
func BuildEPGSlotFromProgram(
	id, title, desc, cat, iconURL, chCat, chLogo, amb string,
	startT, endT, now time.Time,
) EPGSlotDTO {
	winEnd := now.Add(6 * time.Hour)
	visStart := startT
	if visStart.Before(now) {
		visStart = now
	}
	visEnd := endT
	if visEnd.After(winEnd) {
		visEnd = winEnd
	}
	startOffset := int(visStart.Sub(now).Minutes())
	if startOffset < 0 {
		startOffset = 0
	}
	durMins := int(visEnd.Sub(visStart).Minutes())
	if durMins < 15 {
		durMins = 15
	}
	isLiveNow := !startT.After(now) && endT.After(now)
	progPct := 0
	if isLiveNow {
		progPct = computeProgressPct(now, startT, endT)
	}
	slotCat := strings.TrimSpace(cat)
	if slotCat == "" {
		slotCat = chCat
	}
	backdrop := strings.TrimSpace(iconURL)
	if backdrop == "" {
		backdrop = chLogo
	}
	return EPGSlotDTO{
		ID:              id,
		Title:           title,
		Description:     desc,
		Category:        slotCat,
		StartOffsetMins: startOffset,
		DurationMins:    durMins,
		StartTime:       startT.UTC().Format(time.RFC3339),
		EndTime:         endT.UTC().Format(time.RFC3339),
		ProgressPct:     progPct,
		IsLiveNow:       isLiveNow,
		Backdrop:        backdrop,
		Ambient:         amb,
	}
}

func isIncompatibleEPGBrandPair(normA, normB string) bool {
	if normA == normB {
		return false
	}
	// Never mix short acronyms ("cn" Cartoon Network vs "cnn") or "+" sports services vs linear doc channels
	if (normA == "cn" && normB == "cnn") || (normA == "cnn" && normB == "cn") {
		return true
	}
	for _, base := range []string{"fox", "cbs", "nbc", "abc", "espn", "discovery", "paramount", "rtl"} {
		if normA == base && strings.HasPrefix(normB, base) && normB != base {
			return true
		}
		if normB == base && strings.HasPrefix(normA, base) && normA != base {
			return true
		}
	}
	return false
}

func extractXMLTVCountrySuffix(xmlID string) string {
	low := strings.ToLower(strings.TrimSpace(strings.Split(xmlID, "@")[0]))
	if dot := strings.LastIndex(low, "."); dot > 0 && dot+1 < len(low) {
		sfx := low[dot+1:]
		if len(sfx) >= 2 && len(sfx) <= 3 {
			switch strings.TrimRight(sfx, "0123456789") {
			case "us":
				return "US"
			case "uk", "gb":
				return "UK"
			case "ca":
				return "CA"
			case "au":
				return "AU"
			case "ke":
				return "KE"
			case "za":
				return "ZA"
			}
		}
	}
	return ExtractChannelCountryEdition(low)
}

// LookupPopularOnlineEPG returns upcoming 6-hour EPG slots for popular networks synced from XMLTV feeds.
func LookupPopularOnlineEPG(ctx context.Context, chID, chName, chCat, chLogo string, now time.Time) []EPGSlotDTO {
	popularEPGMu.RLock()
	emptyOrStale := len(popularEPGByNormKey) == 0 || time.Since(popularEPGUpdatedAt) > 2*time.Hour
	isWarming := popularEPGWarmRunning
	popularEPGMu.RUnlock()

	if emptyOrStale && !isWarming {
		go func() {
			bgCtx, cancel := context.WithTimeout(context.Background(), 75*time.Second)
			defer cancel()
			_, _ = SyncXMLTVEPG(bgCtx, nil)
		}()
	}

	norm := normalizeChannelKey(chName)
	wantDigits := trailingChannelDigits(norm)
	country := ExtractChannelCountryEdition(chName)
	popularEPGMu.RLock()
	var progs []cachedEPGProgram
	if country != "" && norm != "" {
		progs = popularEPGByNormKey[norm+":"+strings.ToLower(country)]
	}
	if len(progs) == 0 {
		progs = popularEPGByNormKey[norm]
	}
	if len(progs) == 0 && len(norm) >= 4 {
		bestLen := 0
		for k, list := range popularEPGByNormKey {
			if strings.Contains(k, ":") {
				parts := strings.SplitN(k, ":", 2)
				if country != "" && parts[1] != strings.ToLower(country) {
					continue
				}
				k = parts[0]
			}
			if k == "" || len(k) < 4 || isIncompatibleEPGBrandPair(norm, k) {
				continue
			}
			// Guard against collapsing numbered variants (ESPN != ESPN2, BBC1 != BBC2, ITV != ITV1+1)
			if trailingChannelDigits(k) != wantDigits {
				continue
			}
			if strings.Contains(norm, "plus1") != strings.Contains(k, "plus1") {
				continue
			}
			if strings.Contains(norm, "plus") != strings.Contains(k, "plus") {
				continue
			}
			if strings.HasPrefix(norm, k) && len(k) > bestLen {
				progs = list
				bestLen = len(k)
			} else if strings.HasPrefix(k, norm) && len(k) <= len(norm)+5 && bestLen == 0 {
				progs = list
			}
		}
	}
	popularEPGMu.RUnlock()

	if len(progs) == 0 {
		return nil
	}
	winEnd := now.Add(6 * time.Hour)
	amb := ambientByCategory(chCat)
	var out []EPGSlotDTO
	for idx, p := range progs {
		if !p.EndTime.After(now) || !p.StartTime.Before(winEnd) {
			continue
		}
		out = append(out, BuildEPGSlotFromProgram(
			fmt.Sprintf("%s-xml-%d", chID, idx),
			p.Title,
			p.Description,
			p.Category,
			p.IconURL,
			chCat,
			chLogo,
			amb,
			p.StartTime,
			p.EndTime,
			now,
		))
		if len(out) >= 48 {
			break
		}
	}
	clean := NormalizeNonOverlappingSlots(out)
	if ok, reason := AssessEPGSlotsAccuracy(chName, chCat, "", clean); !ok {
		log.Printf("[epg/accuracy] rejected online EPG for %q (cat=%q): %s", chName, chCat, reason)
		return nil
	}
	return clean
}

// StorePopularOnlineEPGForTest seeds the in-memory popular EPG cache in tests.
func StorePopularOnlineEPGForTest(channelName string, items []struct {
	Title, Description, Category, IconURL string
	StartTime, EndTime                    time.Time
}) {
	norm := normalizeChannelKey(channelName)
	country := ExtractChannelCountryEdition(channelName)
	popularEPGMu.Lock()
	defer popularEPGMu.Unlock()
	list := make([]cachedEPGProgram, 0, len(items))
	for _, it := range items {
		list = append(list, cachedEPGProgram{
			Title:       it.Title,
			Description: it.Description,
			Category:    it.Category,
			IconURL:     it.IconURL,
			StartTime:   it.StartTime,
			EndTime:     it.EndTime,
		})
	}
	if country != "" {
		popularEPGByNormKey[norm+":"+strings.ToLower(country)] = list
	} else {
		popularEPGByNormKey[norm] = list
	}
	popularEPGUpdatedAt = time.Now().UTC()
}

func normalizeChannelKey(s string) string {
	lower := strings.ToLower(strings.TrimSpace(s))
	if at := strings.Index(lower, "@"); at >= 0 {
		lower = lower[:at]
	}
	for {
		trimmed := prefixRegionRe.ReplaceAllString(lower, "")
		if trimmed == lower {
			break
		}
		lower = strings.TrimSpace(trimmed)
	}
	lower = resTagRe.ReplaceAllString(lower, " ")
	lower = strings.ReplaceAll(lower, " +1", " plus1")
	lower = strings.ReplaceAll(lower, "+1", " plus1")
	// Preserve trailing "+" on streaming services (discovery+, ESPN+, Paramount+, RTL+) so they stay distinct from linear TV channels.
	lower = strings.ReplaceAll(lower, "+", " plus ")
	lower = strings.ReplaceAll(lower, "&", "and")
	lower = strings.ReplaceAll(lower, ".", " ")
	lower = strings.ReplaceAll(lower, "'", "")
	lower = strings.ReplaceAll(lower, "`", "")
	lower = stopTokenRe.ReplaceAllString(lower, " ")
	cleaned := nonAlnumRe.ReplaceAllString(lower, "")
	if alias, ok := channelAliases[cleaned]; ok {
		return alias
	}
	return cleaned
}

func parseXMLTVTime(raw string) (time.Time, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return time.Time{}, fmt.Errorf("empty xmltv timestamp")
	}
	if t, err := time.Parse("20060102150405 -0700", s); err == nil {
		return t.UTC(), nil
	}
	if t, err := time.Parse("20060102150405", s); err == nil {
		return t.UTC(), nil
	}
	if len(s) >= 14 {
		if t, err := time.Parse("20060102150405", s[:14]); err == nil {
			return t.UTC(), nil
		}
	}
	return time.Time{}, fmt.Errorf("invalid xmltv timestamp: %q", raw)
}

type xmltvChannelElem struct {
	ID           string      `xml:"id,attr"`
	DisplayNames []string    `xml:"display-name"`
	Icons        []xmltvIcon `xml:"icon"`
}

type xmltvText struct {
	Value string `xml:",chardata"`
}

type xmltvIcon struct {
	Src string `xml:"src,attr"`
}

type xmltvProgrammeElem struct {
	Channel  string      `xml:"channel,attr"`
	Start    string      `xml:"start,attr"`
	Stop     string      `xml:"stop,attr"`
	Title    []xmltvText `xml:"title"`
	SubTitle []xmltvText `xml:"sub-title"`
	Desc     []xmltvText `xml:"desc"`
	Category []xmltvText `xml:"category"`
	Icon     []xmltvIcon `xml:"icon"`
}

// ParseXMLTVStream decodes an XMLTV document incrementally without loading the whole XML DOM into memory.
func ParseXMLTVStream(
	r io.Reader,
	matchChannel func(xmlID string, displayNames []string) []string,
	windowStart, windowEnd time.Time,
) ([]epgProgramRecord, error) {
	dec := xml.NewDecoder(r)
	matchedMap := make(map[string][]string)
	var out []epgProgramRecord

	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return out, err
		}
		se, ok := tok.(xml.StartElement)
		if !ok {
			continue
		}
		switch se.Name.Local {
		case "channel":
			var ch xmltvChannelElem
			if err := dec.DecodeElement(&ch, &se); err != nil {
				continue
			}
			chLogo := ""
			if len(ch.Icons) > 0 {
				chLogo = strings.TrimSpace(ch.Icons[0].Src)
			}
			if chLogo != "" {
				RecordDiscoveredChannelLogo(chLogo, append([]string{ch.ID}, ch.DisplayNames...)...)
			}
			if ids := matchChannel(ch.ID, ch.DisplayNames); len(ids) > 0 {
				matchedMap[ch.ID] = ids
			}
		case "programme":
			var xmlCh string
			for _, a := range se.Attr {
				if a.Name.Local == "channel" {
					xmlCh = a.Value
					break
				}
			}
			dbIDs := matchedMap[xmlCh]
			if len(dbIDs) == 0 {
				_ = dec.Skip()
				continue
			}
			var prog xmltvProgrammeElem
			if err := dec.DecodeElement(&prog, &se); err != nil {
				continue
			}
			startT, err1 := parseXMLTVTime(prog.Start)
			endT, err2 := parseXMLTVTime(prog.Stop)
			if err1 != nil || err2 != nil || !endT.After(startT) {
				continue
			}
			if !endT.After(windowStart) || !startT.Before(windowEnd) {
				continue
			}
			title := ""
			if len(prog.Title) > 0 {
				title = strings.TrimSpace(prog.Title[0].Value)
			}
			if title == "" {
				continue
			}
			sub := ""
			if len(prog.SubTitle) > 0 {
				sub = strings.TrimSpace(prog.SubTitle[0].Value)
			}
			desc := ""
			if len(prog.Desc) > 0 {
				desc = strings.TrimSpace(prog.Desc[0].Value)
			}
			cat := ""
			if len(prog.Category) > 0 {
				cat = strings.TrimSpace(prog.Category[0].Value)
			}
			icon := ""
			if len(prog.Icon) > 0 {
				icon = strings.TrimSpace(prog.Icon[0].Src)
			}

			for _, chID := range dbIDs {
				out = append(out, epgProgramRecord{
					ChannelID:      chID,
					XMLTVChannelID: xmlCh,
					Title:          title,
					Subtitle:       sub,
					Description:    desc,
					Category:       cat,
					IconURL:        icon,
					StartTime:      startT,
					EndTime:        endT,
				})
			}
		}
	}
	return out, nil
}

// SyncXMLTVEPG downloads free XMLTV EPG feeds, matches active live_channels by tvg-id/name/aliases,
// updates the popular online EPG index for private Viu/IPTV stations, and upserts DB schedules.
func SyncXMLTVEPG(ctx context.Context, pool *pgxpool.Pool) (*EPGSyncReport, error) {
	popularEPGMu.Lock()
	popularEPGWarmRunning = true
	popularEPGMu.Unlock()
	defer func() {
		popularEPGMu.Lock()
		popularEPGWarmRunning = false
		popularEPGMu.Unlock()
	}()

	byExactBaseID := make(map[string][]string)
	byNormKey := make(map[string][]string)

	addKey := func(m map[string][]string, k, id string) {
		if k == "" {
			return
		}
		for _, existing := range m[k] {
			if existing == id {
				return
			}
		}
		m[k] = append(m[k], id)
	}

	if pool != nil {
		rows, err := pool.Query(ctx, `SELECT id, tvg_id, name FROM live_channels WHERE is_alive = TRUE AND admin_disabled = FALSE`)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id, tvgID, name string
			if err := rows.Scan(&id, &tvgID, &name); err != nil {
				continue
			}
			if tvgID != "" {
				base := strings.ToLower(strings.TrimSpace(strings.Split(tvgID, "@")[0]))
				addKey(byExactBaseID, base, id)
				addKey(byNormKey, normalizeChannelKey(base), id)
			}
			addKey(byNormKey, normalizeChannelKey(name), id)
		}
		rows.Close()
	}

	matchChannel := func(xmlID string, displayNames []string) []string {
		base := strings.ToLower(strings.TrimSpace(strings.Split(xmlID, "@")[0]))
		xmlCountry := extractXMLTVCountrySuffix(xmlID)
		var hits []string
		if h := byExactBaseID[base]; len(h) > 0 {
			hits = append(hits, h...)
		} else if h := byNormKey[normalizeChannelKey(base)]; len(h) > 0 {
			hits = append(hits, h...)
		} else {
			for _, dn := range displayNames {
				if h := byNormKey[normalizeChannelKey(dn)]; len(h) > 0 {
					hits = append(hits, h...)
					break
				}
			}
		}
		seenHit := make(map[string]bool)
		addHit := func(id string) {
			if id != "" && !seenHit[id] {
				seenHit[id] = true
				hits = append(hits, id)
			}
		}
		addPopKey := func(pk string) {
			if pk == "" {
				return
			}
			if xmlCountry != "" {
				addHit("pop:" + pk + ":" + strings.ToLower(xmlCountry))
			} else {
				addHit("pop:" + pk)
			}
		}
		if pk := resolvePopularEPGKeyCandidate(base); pk != "" {
			addPopKey(pk)
		}
		for _, dn := range displayNames {
			if pk := resolvePopularEPGKeyCandidate(dn); pk != "" {
				addPopKey(pk)
			}
			if sp, ok := MatchTrackedChannel(dn, base); ok && sp.CanonicalKey != "" {
				addPopKey(sp.CanonicalKey)
				if sp.HintBase != "" && sp.HintBase != sp.CanonicalKey {
					addPopKey(sp.HintBase)
				}
			}
		}
		if sp, ok := MatchTrackedChannel(base, base); ok && sp.CanonicalKey != "" {
			addPopKey(sp.CanonicalKey)
		}
		return hits
	}

	now := time.Now().UTC()
	winStart := now.Add(-30 * time.Minute)
	winEnd := now.Add(24 * time.Hour)

	client := &http.Client{Timeout: 25 * time.Second}
	var mu sync.Mutex
	recordsByFeed := make([][]epgProgramRecord, len(DefaultXMLTVFeeds))
	feedsFetched := 0

	var tvGuideUKE, tvGuideUSE, radioTimesE, tvMazeE []guideScheduleEntry

	feedSem := make(chan struct{}, 6)
	var wg sync.WaitGroup
	for feedIdx, feedURL := range DefaultXMLTVFeeds {
		wg.Add(1)
		go func(idx int, u string) {
			defer wg.Done()
			feedSem <- struct{}{}
			defer func() { <-feedSem }()
			reqCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
			defer cancel()
			req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, u, nil)
			if err != nil {
				return
			}
			req.Header.Set("User-Agent", "StreamOS-EPG/1.0")
			resp, err := client.Do(req)
			if err != nil {
				log.Printf("[epg/xmltv] fetch error %s: %v", u, err)
				return
			}
			defer resp.Body.Close()
			if resp.StatusCode != http.StatusOK {
				log.Printf("[epg/xmltv] %s returned %d", u, resp.StatusCode)
				return
			}
			var reader io.Reader = resp.Body
			if strings.HasSuffix(strings.ToLower(u), ".gz") || strings.Contains(strings.ToLower(resp.Header.Get("Content-Encoding")), "gzip") {
				gz, err := gzip.NewReader(resp.Body)
				if err != nil {
					return
				}
				defer gz.Close()
				reader = gz
			}
			recs, err := ParseXMLTVStream(reader, matchChannel, winStart, winEnd)
			if err != nil && len(recs) == 0 {
				log.Printf("[epg/xmltv] parse warning %s: %v", u, err)
				return
			}
			mu.Lock()
			feedsFetched++
			recordsByFeed[idx] = recs
			mu.Unlock()
		}(feedIdx, feedURL)
	}

	// Fetch live TV schedules in parallel from TVGuide.co.uk, TVGuide.com, RadioTimes, and TVMaze
	wantKeys := make(map[string]bool, len(byNormKey)+len(popularEPGAllowKeys))
	for k := range byNormKey {
		wantKeys[k] = true
	}
	for k := range popularEPGAllowKeys {
		wantKeys[k] = true
	}

	wg.Add(5)
	go func() {
		defer wg.Done()
		gCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		RefreshFreeLocalStreamsFromWild(gCtx, client)
	}()
	go func() {
		defer wg.Done()
		gCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		tvGuideUKE = FetchTVGuideUKListings(gCtx, client, winStart, winEnd)
	}()
	go func() {
		defer wg.Done()
		gCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		tvGuideUSE = FetchTVGuideUSListings(gCtx, client, now, winStart, winEnd)
	}()
	go func() {
		defer wg.Done()
		gCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
		defer cancel()
		radioTimesE = FetchRadioTimesUKListings(gCtx, client, wantKeys, winStart, winEnd)
	}()
	go func() {
		defer wg.Done()
		gCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
		defer cancel()
		tvMazeE = FetchTVMazeListings(gCtx, client, now, winStart, winEnd)
	}()
	wg.Wait()

	expandGuideEntries := func(entries []guideScheduleEntry) []epgProgramRecord {
		var out []epgProgramRecord
		for _, ent := range entries {
			dbIDs := matchChannel(ent.XMLChannelID, ent.ChannelNames)
			for _, cid := range dbIDs {
				icon := ent.IconURL
				if icon == "" {
					icon = ent.ChannelLogo
				}
				out = append(out, epgProgramRecord{
					ChannelID:      cid,
					XMLTVChannelID: ent.XMLChannelID,
					Title:          ent.Title,
					Subtitle:       ent.Subtitle,
					Description:    ent.Description,
					Category:       ent.Category,
					IconURL:        icon,
					StartTime:      ent.StartTime,
					EndTime:        ent.EndTime,
				})
			}
		}
		return out
	}

	if len(tvGuideUKE) > 0 {
		feedsFetched++
	}
	if len(tvGuideUSE) > 0 {
		feedsFetched++
	}
	if len(radioTimesE) > 0 {
		feedsFetched++
	}
	if len(tvMazeE) > 0 {
		feedsFetched++
	}

	// Build ordered primary sources (authoritative broadcasters/listings first) + secondary metadata enrichment (TVMaze)
	type feedBucket struct {
		tag  string
		recs []epgProgramRecord
	}
	buckets := []feedBucket{
		{tag: "guide:tvguide.co.uk", recs: expandGuideEntries(tvGuideUKE)},
		{tag: "guide:radiotimes.com", recs: expandGuideEntries(radioTimesE)},
		{tag: "guide:tvguide.com", recs: expandGuideEntries(tvGuideUSE)},
	}
	for fIdx, recs := range recordsByFeed {
		buckets = append(buckets, feedBucket{tag: fmt.Sprintf("xmltv:%d", fIdx), recs: recs})
	}
	tvMazeRecs := expandGuideEntries(tvMazeE)
	buckets = append(buckets, feedBucket{tag: "guide:tvmaze.com", recs: tvMazeRecs})

	// Group per-channel schedules by priority bucket so higher-priority guides win overlapping windows
	// while secondary sources (e.g. RadioTimes 12h, XMLTV 24h, TVMaze) extend the tail to cover 6-24h cleanly.
	byChannelBuckets := make(map[string][][]epgProgramRecord)
	byChannelPrimaryXMLID := make(map[string]map[int]string)
	matchedSet := make(map[string]bool)
	numBuckets := len(buckets)
	for bIdx, b := range buckets {
		for _, rec := range b.recs {
			if _, ok := byChannelBuckets[rec.ChannelID]; !ok {
				byChannelBuckets[rec.ChannelID] = make([][]epgProgramRecord, numBuckets)
				byChannelPrimaryXMLID[rec.ChannelID] = make(map[int]string)
			}
			// Within the same bucket, keep the first matched affiliate/feed ID per ChannelID
			// so regional clones (e.g. WABC vs KABC) never interleave inside the same source bucket.
			firstXML, seenBucket := byChannelPrimaryXMLID[rec.ChannelID][bIdx]
			if !seenBucket {
				byChannelPrimaryXMLID[rec.ChannelID][bIdx] = rec.XMLTVChannelID
			} else if firstXML != rec.XMLTVChannelID {
				continue
			}
			byChannelBuckets[rec.ChannelID][bIdx] = append(byChannelBuckets[rec.ChannelID][bIdx], rec)
			matchedSet[rec.ChannelID] = true
		}
	}

	resolvedByChannel := make(map[string][]epgProgramRecord, len(byChannelBuckets))
	for chID, chBuckets := range byChannelBuckets {
		merged := ExtendChannelSchedulesByPriority(chBuckets)
		merged = EnrichEPGRecordsWithSecondaryMetadata(merged, tvMazeRecs)
		resolvedByChannel[chID] = ResolveNonOverlappingEPGRecords(merged)
	}

	popularNext := make(map[string][]cachedEPGProgram)
	var dbRecs []epgProgramRecord
	for chID, cleanList := range resolvedByChannel {
		if strings.HasPrefix(chID, "pop:") {
			popKey := strings.TrimPrefix(chID, "pop:")
			basePopKey := popKey
			if idx := strings.IndexByte(basePopKey, ':'); idx > 0 {
				basePopKey = basePopKey[:idx]
			}
			if sp, ok := MatchTrackedChannel(basePopKey, basePopKey); ok && sp.Name != "" {
				sample := make([]EPGSlotDTO, 0, min(len(cleanList), 16))
				for idx, rec := range cleanList {
					if idx >= 16 {
						break
					}
					sample = append(sample, EPGSlotDTO{Title: rec.Title, Category: rec.Category})
				}
				if okAcc, reason := AssessEPGSlotsAccuracy(sp.Name, sp.UICategory, sp.PartGroup, sample); !okAcc {
					log.Printf("[epg/accuracy] skipped storing mismatched XMLTV schedule for pop:%s (%s): %s", popKey, sp.Name, reason)
					continue
				}
			}
			for _, rec := range cleanList {
				entry := cachedEPGProgram{
					Title:       rec.Title,
					Description: rec.Description,
					Category:    rec.Category,
					IconURL:     rec.IconURL,
					StartTime:   rec.StartTime,
					EndTime:     rec.EndTime,
				}
				popularNext[popKey] = append(popularNext[popKey], entry)
			}
			if basePopKey != popKey && len(popularNext[basePopKey]) == 0 {
				popularNext[basePopKey] = popularNext[popKey]
			}
			continue
		}
		dbRecs = append(dbRecs, cleanList...)
	}
	if len(popularNext) > 0 {
		popularEPGMu.Lock()
		for k, list := range popularNext {
			popularEPGByNormKey[k] = list
		}
		popularEPGUpdatedAt = time.Now().UTC()
		popularEPGMu.Unlock()
	}
	BackfillTrackedChannelLogos(ctx, pool)

	if pool == nil {
		return &EPGSyncReport{
			FeedsFetched:    feedsFetched,
			MatchedChannels: len(popularNext),
			ProgramsStored:  0,
		}, nil
	}

	var dbMatchedIDs []string
	for cid := range matchedSet {
		if !strings.HasPrefix(cid, "pop:") {
			dbMatchedIDs = append(dbMatchedIDs, cid)
		}
	}
	if len(dbMatchedIDs) > 0 {
		_, _ = pool.Exec(ctx, `DELETE FROM epg_programs WHERE channel_id = ANY($1) AND end_time > $2`, dbMatchedIDs, winStart)
	}

	batch := &pgx.Batch{}
	stored := 0
	for _, rec := range dbRecs {
		batch.Queue(`
			INSERT INTO epg_programs (
				channel_id, xmltv_channel_id, title, subtitle, description, category, icon_url, start_time, end_time
			) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
			ON CONFLICT (channel_id, start_time) DO UPDATE SET
				xmltv_channel_id = EXCLUDED.xmltv_channel_id,
				title = EXCLUDED.title,
				subtitle = EXCLUDED.subtitle,
				description = CASE WHEN EXCLUDED.description <> '' THEN EXCLUDED.description ELSE epg_programs.description END,
				category = CASE WHEN EXCLUDED.category <> '' THEN EXCLUDED.category ELSE epg_programs.category END,
				icon_url = CASE WHEN EXCLUDED.icon_url <> '' THEN EXCLUDED.icon_url ELSE epg_programs.icon_url END,
				end_time = EXCLUDED.end_time
		`, rec.ChannelID, rec.XMLTVChannelID, rec.Title, rec.Subtitle, rec.Description, rec.Category, rec.IconURL, rec.StartTime, rec.EndTime)
		stored++
		if batch.Len() >= 500 {
			br := pool.SendBatch(ctx, batch)
			_ = br.Close()
			batch = &pgx.Batch{}
		}
	}
	if batch.Len() > 0 {
		br := pool.SendBatch(ctx, batch)
		_ = br.Close()
	}

	// Clean up stale programs older than 2 hours
	_, _ = pool.Exec(ctx, `DELETE FROM epg_programs WHERE end_time < NOW() - INTERVAL '2 hours'`)

	return &EPGSyncReport{
		FeedsFetched:    feedsFetched,
		MatchedChannels: len(dbMatchedIDs) + len(popularNext),
		ProgramsStored:  stored,
	}, nil
}
