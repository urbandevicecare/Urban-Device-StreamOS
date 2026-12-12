package api

import (
	"strings"
	"testing"

	"streamflix-api/internal/iptv"
)

func TestParseAniSkipResponseFiltersAndSortsOPED(t *testing.T) {
	raw := `{
		"found": true,
		"results": [
			{"skipType": "ed", "interval": {"startTime": 1310.5, "endTime": 1400.0}},
			{"skipType": "op", "interval": {"startTime": 85.0, "endTime": 175.0}},
			{"skipType": "recap", "interval": {"startTime": 10.0, "endTime": 40.0}},
			{"skipType": "op", "interval": {"startTime": 5.0, "endTime": 7.0}}
		]
	}`
	intervals := ParseAniSkipResponse(raw)
	if len(intervals) != 2 {
		t.Fatalf("expected 2 intervals (op & ed), got %d: %+v", len(intervals), intervals)
	}
	if intervals[0].Type != "op" || intervals[0].Label != "Skip Intro" || intervals[0].StartTime != 85.0 {
		t.Fatalf("unexpected first interval: %+v", intervals[0])
	}
	if intervals[1].Type != "ed" || intervals[1].Label != "Skip Outro" || intervals[1].EndTime != 1400.0 {
		t.Fatalf("unexpected second interval: %+v", intervals[1])
	}
}

func TestBuildXtreamAndClassifyPrivateIPTV(t *testing.T) {
	urlStr := BuildXtreamM3UURL("http://cf.business-cloud-8.ru/", "1e5ac5a7431c", "025eebaab3")
	if urlStr != "http://cf.business-cloud-8.ru/get.php?output=ts&password=025eebaab3&type=m3u_plus&username=1e5ac5a7431c" {
		t.Fatalf("unexpected BuildXtreamM3UURL: %q", urlStr)
	}
	if !IsSafePublicIPTVURL(urlStr) {
		t.Fatalf("expected public Xtream URL safe")
	}
	for _, unsafe := range []string{"http://127.0.0.1/live.m3u", "http://192.168.1.50/a.m3u", "http://localhost:8080/m3u", "file:///etc/passwd"} {
		if IsSafePublicIPTVURL(unsafe) {
			t.Fatalf("expected SSRF/local URL blocked: %q", unsafe)
		}
	}

	entries := []iptv.ChannelEntry{
		{ID: "ch_1", Name: "Sky Sports EPL", GroupTitle: "UK Sports", StreamURL: "http://example.com/live/u/p/101.ts"},
		{ID: "ch_2", Name: "Inception (2010)", GroupTitle: "VOD Movies", StreamURL: "http://example.com/movie/u/p/202.mp4"},
		{ID: "ch_3", Name: "Breaking Bad S01E01", GroupTitle: "Series", StreamURL: "http://example.com/series/u/p/303.mkv"},
	}
	live, vod := ClassifyPrivateIPTVEntries(entries)
	if len(live) != 1 || live[0].ID != "iptv_ch_1" || live[0].SourceType != "hls" {
		t.Fatalf("unexpected live classification: %+v", live)
	}
	if len(vod) != 2 || vod[0].ID != "iptv_vod_2" || vod[0].SourceType != "direct_url" {
		t.Fatalf("unexpected vod classification: %+v", vod)
	}
}

func TestBuildFFmpegABRArgsContainsMultiBitrateLadder(t *testing.T) {
	args := BuildFFmpegABRArgs("http://127.0.0.1:8080/api/v1/sports/proxy?test=1", "/tmp/abr/sess1")
	joined := strings.Join(args, " ")
	for _, mustContain := range []string{"360", "720", "1080", "800k", "2200k", "4500k", "master.m3u8", "libx264"} {
		if !strings.Contains(joined, mustContain) {
			t.Fatalf("expected %q in ffmpeg args: %s", mustContain, joined)
		}
	}
}
