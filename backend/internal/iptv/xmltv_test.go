package iptv

import (
	"context"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestXMLTVParserAndMatching(t *testing.T) {
	ts, err := parseXMLTVTime("20261206153000 +0000")
	if err != nil {
		t.Fatalf("parseXMLTVTime failed: %v", err)
	}
	if ts.Year() != 2026 || ts.Hour() != 15 || ts.Minute() != 30 {
		t.Fatalf("unexpected parsed time: %v", ts)
	}

	if got := normalizeChannelKey("Fox Sports 1 (720p)"); got != "fs1" {
		t.Fatalf("expected 'fs1', got %q", got)
	}
	if got := normalizeChannelKey("ABC News Live 3 (1080p)"); got != "abcnewslive" {
		t.Fatalf("expected 'abcnewslive', got %q", got)
	}
	if got := normalizeChannelKey("CNN.HD.us2"); got != "cnn" {
		t.Fatalf("expected 'cnn', got %q", got)
	}

	now := time.Now().UTC().Truncate(time.Minute)
	startStr := now.Add(-15 * time.Minute).Format("20060102150405 +0000")
	stopStr := now.Add(45 * time.Minute).Format("20060102150405 +0000")
	oldStart := now.Add(-4 * time.Hour).Format("20060102150405 +0000")
	oldStop := now.Add(-3 * time.Hour).Format("20060102150405 +0000")

	sampleXML := `<?xml version="1.0" encoding="UTF-8"?>
<tv>
  <channel id="ESPN.HD.us2">
    <display-name>ESPN</display-name>
  </channel>
  <channel id="Unmatched.xx">
    <display-name>Unknown Station</display-name>
  </channel>
  <programme start="` + startStr + `" stop="` + stopStr + `" channel="ESPN.HD.us2">
    <title>SportsCenter Live</title>
    <desc>Highlights and live scores.</desc>
    <category>Sports</category>
    <icon src="https://img.example.com/sc.jpg" />
  </programme>
  <programme start="` + oldStart + `" stop="` + oldStop + `" channel="ESPN.HD.us2">
    <title>Old Show</title>
  </programme>
  <programme start="` + startStr + `" stop="` + stopStr + `" channel="Unmatched.xx">
    <title>Ignored Show</title>
  </programme>
</tv>`

	matchFn := func(xmlID string, displayNames []string) []string {
		if normalizeChannelKey(xmlID) == "espn" {
			return []string{"ch_espn"}
		}
		return nil
	}

	recs, err := ParseXMLTVStream(strings.NewReader(sampleXML), matchFn, now.Add(-30*time.Minute), now.Add(6*time.Hour))
	if err != nil {
		t.Fatalf("ParseXMLTVStream error: %v", err)
	}
	if len(recs) != 1 {
		t.Fatalf("expected 1 in-window matched record, got %d", len(recs))
	}
	if recs[0].ChannelID != "ch_espn" || recs[0].Title != "SportsCenter Live" || recs[0].Category != "Sports" || recs[0].IconURL != "https://img.example.com/sc.jpg" {
		t.Fatalf("unexpected record: %+v", recs[0])
	}
}

func TestChannelKeyMatchingPreservesVariantsAndAliases(t *testing.T) {
	if got := NormalizeChannelEPGKey("UK: BBC 1 London FHD"); got != "bbcone" {
		t.Fatalf("expected UK: BBC 1 London FHD -> bbcone, got %q", got)
	}
	if got := NormalizeChannelEPGKey("UK: BBC 2 HD"); got != "bbctwo" {
		t.Fatalf("expected bbctwo, got %q", got)
	}
	if got := NormalizeChannelEPGKey("ITV 1 London +1 HD"); got != "itv1plus1" {
		t.Fatalf("expected itv1plus1, got %q", got)
	}
	if got := NormalizeChannelEPGKey("ITV"); got != "itv1" {
		t.Fatalf("expected itv -> itv1, got %q", got)
	}
	if got := NormalizeChannelEPGKey("KE: Citizen TV [1080p]"); got != "citizentv" {
		t.Fatalf("expected KE: Citizen TV -> citizentv, got %q", got)
	}
	if NormalizeChannelEPGKey("ESPN") == NormalizeChannelEPGKey("ESPN 2") {
		t.Fatalf("ESPN and ESPN 2 must never collide")
	}
}

func TestGuideParsersAndZeroOverlapEnrichment(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Minute)
	winStart := now.Add(-30 * time.Minute)
	winEnd := now.Add(6 * time.Hour)

	// 1. TVGuide.com JSON
	usJSON := []byte(`{"data":{"items":[{"channel":{"sourceId":101,"name":"NBC","fullName":"NBC East","networkName":"NBC"},"programSchedules":[{"programId":55,"title":"Nightly News","catId":5,"startTime":` +
		formatUnix(now) + `,"endTime":` + formatUnix(now.Add(30*time.Minute)) + `}]}]}}`)
	usEntries, err := ParseTVGuideUSJSON(usJSON, winStart, winEnd)
	if err != nil || len(usEntries) != 1 || usEntries[0].Title != "Nightly News" || usEntries[0].Category != "News" {
		t.Fatalf("unexpected TVGuide US result: %+v err=%v", usEntries, err)
	}

	// 2. TVGuide.co.uk SSR HTML
	ukHTML := []byte(`<script>self.__next_f.push([1,"{\"ssrSchedules\":[{\"pa_id\":\"c1\",\"title\":\"BBC One London\",\"slug\":\"bbc-one-london\",\"logo_url\":\"https://img/bbc1.png\",\"schedules\":[{\"pa_id\":\"p1\",\"title\":\"BBC News\",\"type\":\"episode\",\"start_at\":\"` +
		now.Format(time.RFC3339) + `\",\"duration\":30,\"image_url\":\"https://tv.assets.pressassociation.io/bbc.jpg\",\"summary_short\":\"Headlines\"}]}]}"])</script>`)
	ukEntries, err := ParseTVGuideUKHTML(ukHTML, winStart, winEnd)
	if err != nil || len(ukEntries) != 1 || ukEntries[0].IconURL != "https://tv.assets.pressassociation.io/bbc.jpg" {
		t.Fatalf("unexpected TVGuide UK result: %+v err=%v", ukEntries, err)
	}

	// 3. RadioTimes SSR channels + schedule JSON
	rtHTML := []byte(`<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"channels":[{"id":"htpp","title":"BBC One London","scheduleUrl":"/api/broadcast/broadcast/channels/htpp/schedule","image":{"url":"https://img/rt-bbc1.png"}}]}}}</script>`)
	rtChs, err := ParseRadioTimesChannelsHTML(rtHTML)
	if err != nil || len(rtChs) != 1 || rtChs[0].ID != "htpp" {
		t.Fatalf("unexpected RadioTimes channels: %+v err=%v", rtChs, err)
	}
	rtSched := []byte(`[{"type":"episode","title":"Panorama","start":"` + now.Format(time.RFC3339) + `","end":"` + now.Add(45*time.Minute).Format(time.RFC3339) + `","adTargets":{"genre":["factual"]}}]`)
	rtEntries, err := ParseRadioTimesScheduleJSON(rtSched, rtChs[0], winStart, winEnd)
	if err != nil || len(rtEntries) != 1 || rtEntries[0].Category != "Documentary" {
		t.Fatalf("unexpected RadioTimes schedule: %+v err=%v", rtEntries, err)
	}

	// 4. TVMaze Schedule JSON + metadata enrichment + overlap resolution
	mazeJSON := []byte(`[{"name":"Pilot","airstamp":"` + now.Format(time.RFC3339) + `","runtime":30,"summary":"<p>Breaking briefing.</p>","show":{"name":"Nightly News","type":"News","genres":["News"],"image":{"original":"https://tvmaze.img/nn.jpg"},"network":{"name":"NBC"}}}]`)
	mazeEntries, err := ParseTVMazeScheduleJSON(mazeJSON, winStart, winEnd)
	if err != nil || len(mazeEntries) != 1 || mazeEntries[0].Description != "Breaking briefing." || mazeEntries[0].IconURL != "https://tvmaze.img/nn.jpg" {
		t.Fatalf("unexpected TVMaze entries: %+v err=%v", mazeEntries, err)
	}

	primary := []epgProgramRecord{
		{ChannelID: "ch_nbc", Title: "Nightly News", StartTime: now, EndTime: now.Add(40 * time.Minute)},
		// Overlaps previous by 10m! Must trim prev EndTime to now+30m cleanly
		{ChannelID: "ch_nbc", Title: "Prime Show", StartTime: now.Add(30 * time.Minute), EndTime: now.Add(90 * time.Minute)},
	}
	secondary := []epgProgramRecord{
		{ChannelID: "ch_nbc", Title: "Nightly News: Pilot", Description: "Breaking briefing.", IconURL: "https://tvmaze.img/nn.jpg", StartTime: now.Add(2 * time.Minute), EndTime: now.Add(32 * time.Minute)},
	}
	enriched := EnrichEPGRecordsWithSecondaryMetadata(primary, secondary)
	resolved := ResolveNonOverlappingEPGRecords(enriched)
	if len(resolved) != 2 {
		t.Fatalf("expected 2 non-overlapping slots, got %d", len(resolved))
	}
	if !resolved[0].EndTime.Equal(resolved[1].StartTime) {
		t.Fatalf("expected clamped zero overlap (%v == %v)", resolved[0].EndTime, resolved[1].StartTime)
	}
	if resolved[0].Description != "Breaking briefing." || resolved[0].IconURL != "https://tvmaze.img/nn.jpg" {
		t.Fatalf("expected TVMaze metadata enrichment on primary slot, got %+v", resolved[0])
	}
}

func TestSixHourExtensionAndDenseSlots(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Minute)

	// Bucket 0 (e.g. tvguide.co.uk) only covers 0h..3h; Bucket 1 (radiotimes.com) covers 0h..8h.
	// Expect primary wins 0..3h, secondary extends 3h..8h with zero overlap.
	bucket0 := []epgProgramRecord{
		{ChannelID: "bbc1", Title: "Primary Hour 1-3", StartTime: now, EndTime: now.Add(3 * time.Hour)},
	}
	bucket1 := []epgProgramRecord{
		{ChannelID: "bbc1", Title: "Secondary Overlap", StartTime: now, EndTime: now.Add(3 * time.Hour)},
		{ChannelID: "bbc1", Title: "Secondary Extension 3-6", StartTime: now.Add(2*time.Hour + 45*time.Minute), EndTime: now.Add(6 * time.Hour)},
		{ChannelID: "bbc1", Title: "Secondary Extension 6-8", StartTime: now.Add(6 * time.Hour), EndTime: now.Add(8 * time.Hour)},
	}
	merged := ExtendChannelSchedulesByPriority([][]epgProgramRecord{bucket0, bucket1})
	if len(merged) != 3 {
		t.Fatalf("expected 3 merged blocks covering 8h, got %d: %+v", len(merged), merged)
	}
	if merged[0].Title != "Primary Hour 1-3" || !merged[1].StartTime.Equal(now.Add(3*time.Hour)) {
		t.Fatalf("expected primary preserved and secondary trimmed/extended from 3h, got %+v", merged)
	}
	if !merged[len(merged)-1].EndTime.Equal(now.Add(8 * time.Hour)) {
		t.Fatalf("expected horizon extended to +8h, got %v", merged[len(merged)-1].EndTime)
	}

	// Verify LookupPopularOnlineEPG serves >12 slots cleanly across all 6 hours (e.g. 18 x 20-min news bulletins)
	var dense []struct {
		Title, Description, Category, IconURL string
		StartTime, EndTime                    time.Time
	}
	for i := 0; i < 18; i++ {
		st := now.Add(time.Duration(i*20) * time.Minute)
		dense = append(dense, struct {
			Title, Description, Category, IconURL string
			StartTime, EndTime                    time.Time
		}{
			Title:     "Bulletin",
			Category:  "News",
			StartTime: st,
			EndTime:   st.Add(20 * time.Minute),
		})
	}
	StorePopularOnlineEPGForTest("UK: BBC News HD", dense)
	slots := LookupPopularOnlineEPG(context.Background(), "ch_bbcnews", "UK: BBC News HD", "News", "", now)
	if len(slots) != 18 {
		t.Fatalf("expected all 18 slots (6 full hours), got %d", len(slots))
	}
}

func formatUnix(t time.Time) string {
	return strconv.FormatInt(t.Unix(), 10)
}
