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
	"https://epgshare01.online/epgshare01/epg_ripper_US1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_US2.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_UK1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_CA1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_AU1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_ZA1.xml.gz",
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
	resTagRe    = regexp.MustCompile(`\(\d{3,4}p\)|\[[^\]]+\]`)
	nonAlnumRe  = regexp.MustCompile(`[^a-z0-9]+`)
	stopTokenRe = regexp.MustCompile(`\b(hd|sd|fhd|uhd|4k|usa|us|uk|au|pl|in|united states|australia|north america|south asia|london|sydney|west|east|turkiye|english|us2|plex|tv)\b`)
)

var channelAliases = map[string]string{
	"foxsports1":    "fs1",
	"foxsports2":    "fs2",
	"abcnewslive1":  "abcnewslive",
	"abcnewslive2":  "abcnewslive",
	"abcnewslive3":  "abcnewslive",
	"abcnewslive4":  "abcnewslive",
	"abcnewslive5":  "abcnewslive",
	"abcnewslive6":  "abcnewslive",
	"abcnewslive7":  "abcnewslive",
	"abcnewslive8":  "abcnewslive",
	"abcnewslive9":  "abcnewslive",
	"abcnewslive10": "abcnewslive",
	"fifaplus":      "fifa",
	"bbcone":        "bbcone",
	"bbc1":          "bbcone",
	"bbconelondon":  "bbcone",
	"bbctwo":        "bbctwo",
	"bbc2":          "bbctwo",
	"bbcnews":       "bbcnews",
	"bbcworldnews":  "bbcnews",
	"aande":         "ae",
	"aetv":          "ae",
	"nationalgeographic": "natgeo",
	"natgeotv":      "natgeo",
	"dazn":          "dazn1",
	"skysports1":    "skysportsmainevent",
	"btsport1":      "tntsports1",
	"btsport2":      "tntsports2",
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
	if popularEPGAllowKeys[k] {
		return k
	}
	// Strip US regional/city affiliate prefixes/suffixes for flagship broadcast matching (e.g. WABC ABC -> abc)
	for _, prefix := range []string{"abc", "nbc", "cbs", "fox", "espn", "dazn", "hbo", "cnn"} {
		if k == prefix {
			return prefix
		}
	}
	return ""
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

// LookupPopularOnlineEPG returns upcoming 6-hour EPG slots for popular networks synced from XMLTV feeds.
func LookupPopularOnlineEPG(ctx context.Context, chID, chName, chCat, chLogo string, now time.Time) []EPGSlotDTO {
	popularEPGMu.RLock()
	emptyOrStale := len(popularEPGByNormKey) == 0 || time.Since(popularEPGUpdatedAt) > 2*time.Hour
	isWarming := popularEPGWarmRunning
	popularEPGMu.RUnlock()

	if emptyOrStale && !isWarming {
		go func() {
			bgCtx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
			defer cancel()
			_, _ = SyncXMLTVEPG(bgCtx, nil)
		}()
	}

	norm := normalizeChannelKey(chName)
	popularEPGMu.RLock()
	progs := popularEPGByNormKey[norm]
	if len(progs) == 0 {
		for k, list := range popularEPGByNormKey {
			if k != "" && len(k) >= 3 && (strings.HasPrefix(norm, k) || strings.HasPrefix(k, norm)) {
				progs = list
				break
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
		if len(out) >= 12 {
			break
		}
	}
	return out
}

// StorePopularOnlineEPGForTest seeds the in-memory popular EPG cache in tests.
func StorePopularOnlineEPGForTest(channelName string, items []struct {
	Title, Description, Category, IconURL string
	StartTime, EndTime                    time.Time
}) {
	norm := normalizeChannelKey(channelName)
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
	popularEPGByNormKey[norm] = list
	popularEPGUpdatedAt = time.Now().UTC()
}

func normalizeChannelKey(s string) string {
	lower := strings.ToLower(strings.TrimSpace(s))
	if at := strings.Index(lower, "@"); at >= 0 {
		lower = lower[:at]
	}
	lower = resTagRe.ReplaceAllString(lower, " ")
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
	ID           string   `xml:"id,attr"`
	DisplayNames []string `xml:"display-name"`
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
		if pk := resolvePopularEPGKeyCandidate(base); pk != "" {
			hits = append(hits, "pop:"+pk)
		} else {
			for _, dn := range displayNames {
				if pk := resolvePopularEPGKeyCandidate(dn); pk != "" {
					hits = append(hits, "pop:"+pk)
					break
				}
			}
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

	var wg sync.WaitGroup
	for feedIdx, feedURL := range DefaultXMLTVFeeds {
		wg.Add(1)
		go func(idx int, u string) {
			defer wg.Done()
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
	wg.Wait()

	// Pick one winning feed per ChannelID in DefaultXMLTVFeeds priority order (prevents overlapping schedules from multiple regions)
	type feedOwner struct {
		feedIdx int
		xmlID   string
	}
	ownerByChannel := make(map[string]feedOwner)
	type dedupKey struct {
		chID  string
		start int64
	}
	dedup := make(map[dedupKey]epgProgramRecord)
	matchedSet := make(map[string]bool)
	for fIdx, recs := range recordsByFeed {
		for _, rec := range recs {
			owner, claimed := ownerByChannel[rec.ChannelID]
			if !claimed {
				ownerByChannel[rec.ChannelID] = feedOwner{feedIdx: fIdx, xmlID: rec.XMLTVChannelID}
			} else if owner.feedIdx != fIdx || owner.xmlID != rec.XMLTVChannelID {
				continue
			}
			k := dedupKey{chID: rec.ChannelID, start: rec.StartTime.Unix()}
			if _, exists := dedup[k]; !exists {
				dedup[k] = rec
				matchedSet[rec.ChannelID] = true
			}
		}
	}

	popularNext := make(map[string][]cachedEPGProgram)
	dbRecs := make([]epgProgramRecord, 0, len(dedup))
	for _, rec := range dedup {
		if strings.HasPrefix(rec.ChannelID, "pop:") {
			popKey := strings.TrimPrefix(rec.ChannelID, "pop:")
			popularNext[popKey] = append(popularNext[popKey], cachedEPGProgram{
				Title:       rec.Title,
				Description: rec.Description,
				Category:    rec.Category,
				IconURL:     rec.IconURL,
				StartTime:   rec.StartTime,
				EndTime:     rec.EndTime,
			})
			continue
		}
		dbRecs = append(dbRecs, rec)
	}
	if len(popularNext) > 0 {
		for k := range popularNext {
			list := popularNext[k]
			// Sort chronologically
			for i := 0; i < len(list); i++ {
				for j := i + 1; j < len(list); j++ {
					if list[j].StartTime.Before(list[i].StartTime) {
						list[i], list[j] = list[j], list[i]
					}
				}
			}
			popularNext[k] = list
		}
		popularEPGMu.Lock()
		for k, list := range popularNext {
			popularEPGByNormKey[k] = list
		}
		popularEPGUpdatedAt = time.Now().UTC()
		popularEPGMu.Unlock()
	}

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
		_, _ = pool.Exec(ctx, `DELETE FROM epg_programs WHERE channel_id = ANY($1) AND end_time > NOW()`, dbMatchedIDs)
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
