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
	"https://epgshare01.online/epgshare01/epg_ripper_US2.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_UK1.xml.gz",
	"https://epgshare01.online/epgshare01/epg_ripper_AU1.xml.gz",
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
	"bbcone":        "bbconelondon",
	"bbctwo":        "bbctwo",
	"bbcnews":       "bbcnews",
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
// and upserts real upcoming broadcast schedules into epg_programs.
func SyncXMLTVEPG(ctx context.Context, pool *pgxpool.Pool) (*EPGSyncReport, error) {
	rows, err := pool.Query(ctx, `SELECT id, tvg_id, name FROM live_channels WHERE is_alive = TRUE AND admin_disabled = FALSE`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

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

	matchChannel := func(xmlID string, displayNames []string) []string {
		base := strings.ToLower(strings.TrimSpace(strings.Split(xmlID, "@")[0]))
		if hits := byExactBaseID[base]; len(hits) > 0 {
			return hits
		}
		if hits := byNormKey[normalizeChannelKey(base)]; len(hits) > 0 {
			return hits
		}
		for _, dn := range displayNames {
			if hits := byNormKey[normalizeChannelKey(dn)]; len(hits) > 0 {
				return hits
			}
		}
		return nil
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

	if len(matchedSet) > 0 {
		matchedIDs := make([]string, 0, len(matchedSet))
		for cid := range matchedSet {
			matchedIDs = append(matchedIDs, cid)
		}
		_, _ = pool.Exec(ctx, `DELETE FROM epg_programs WHERE channel_id = ANY($1) AND end_time > NOW()`, matchedIDs)
	}

	batch := &pgx.Batch{}
	stored := 0
	for _, rec := range dedup {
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
		MatchedChannels: len(matchedSet),
		ProgramsStored:  stored,
	}, nil
}
