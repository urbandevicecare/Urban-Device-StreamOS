package sportsengine

import (
	"context"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"strings"
	"testing"
	"time"

	"streamflix-api/internal/cache"
)

func TestParsePrimaryCSVAndRankNewestFirst(t *testing.T) {
	now := time.Date(2026, 12, 11, 9, 0, 0, 0, time.UTC)
	csvData := strings.Join([]string{
		"Tarih,Kategori,Baslik,Aciklama,en,de,fr,tr,es,it,ru,ar,nl",
		"06.05.2025,UEFA CHAMPIONS LEAGUE,Inter vs Barcelona,,,,,,DoodStream https://playmogo.com/d/yj0xrlvzse5i,,,,",
		"08.12.2026,UEFA CHAMPIONS LEAGUE,Barcelona vs Manchester City,,StreamRuby https://streamruby.com/uscy6u4s959x.html,,,,DoodStream https://my3cloud.com/d/bzdkxou2w1qu,,,,",
		"09.12.2026,PREMIER LEAGUE,Arsenal vs Real Madrid,,StreamRuby https://streamruby.com/ofevtokejzpa.html,Vidara https://vidara.to/f/WorFND5,DoodStream https://my3cloud.com/f/tlgaorxfkw,,,,,,",
		"09.12.2026,SERIE A,Milan vs Inter,,,,,,,DoodStream https://my3cloud.com/d/itonly123,,,",
	}, "\n")

	items := ParsePrimaryCSV(csvData, now)
	if len(items) != 4 {
		t.Fatalf("expected 4 parsed items, got %d", len(items))
	}

	ranked := MergeAndRankReplays(items, nil)
	if ranked[0].Title != "Arsenal vs Real Madrid" {
		t.Fatalf("expected newest match with EN first, got %q", ranked[0].Title)
	}
	if ranked[0].League != "Premier League" {
		t.Fatalf("expected normalized league 'Premier League', got %q", ranked[0].League)
	}
	if ranked[0].DaysAgo != 2 {
		t.Fatalf("expected daysAgo=2, got %d", ranked[0].DaysAgo)
	}
	if ranked[3].Title != "Inter vs Barcelona" {
		t.Fatalf("expected oldest 2025 match last, got %q", ranked[3].Title)
	}

	// Verify EN mirrors sorted before non-EN, and Dood/Vidara before StreamRuby inside same language
	barca := ranked[2]
	if barca.Title != "Barcelona vs Manchester City" {
		t.Fatalf("unexpected match at index 2: %q", barca.Title)
	}
	if barca.Mirrors[0].Language != "en" {
		t.Fatalf("expected English mirror first, got %q", barca.Mirrors[0].Language)
	}
	if !strings.Contains(barca.Mirrors[1].EmbedURL, "/e/bzdkxou2w1qu") {
		t.Fatalf("expected /d/ rewritten to /e/ embed URL, got %q", barca.Mirrors[1].EmbedURL)
	}
}

func TestNormalizeReplayEmbedURL(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"https://my3cloud.com/d/0nlq8np2kbgp", "https://my3cloud.com/e/0nlq8np2kbgp"},
		{"https://my3cloud.com/f/tlgaorxfkw", "https://my3cloud.com/e/tlgaorxfkw"},
		{"https://playmogo.com/d/ge68qzq7budy", "https://playmogo.com/e/ge68qzq7budy"},
		{"https://mixdrop.top/f/mkkx8rzeinqjxn", "https://mixdrop.top/e/mkkx8rzeinqjxn"},
		{"https://vidara.to/f/WorFND5", "https://vidara.to/f/WorFND5"},
	}
	for _, tc := range cases {
		got := NormalizeReplayEmbedURL(tc.in)
		if got != tc.want {
			t.Errorf("NormalizeReplayEmbedURL(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestLoadReplaysMergesBackupAndFallsBackWhenPrimaryDown(t *testing.T) {
	catsJSON := `[{"id":42,"name":"Europa League","slug":"europa-league"}]`
	postsJSON := `[{
		"id":55342,
		"date":"2026-12-10T16:32:09",
		"link":"https://fullmatchshows.com/milan-vs-sunderland-replay-match-10-dec-2026/",
		"categories":[42],
		"title":{"rendered":"Milan vs Sunderland Replay Match 10 Dec 2026"},
		"content":{"rendered":"<p>Watch <a href=\"https://fullmatchshows.com\">live</a></p><a class=\"myButton\" href=\"https://my3cloud.com/d/x8hyj937d1oq\">Full Match in en</a><a class=\"myButton\" href=\"https://my3cloud.com/d/x8hyj937d1oq\">Full Match in en</a><a class=\"myButton\" href=\"https://mixdrop.top/f/mkkx8rzeinqjxn\">Full Match in ru</a><span class=\"kofi-locked-link\">EXTENDED in En</span>"}
	}]`
	ytXML := `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
  <title>Arsenal</title>
  <entry>
    <yt:videoId>abc123XYZ</yt:videoId>
    <title>Arsenal vs Liverpool | EXTENDED HIGHLIGHTS | Premier League 2026/27</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=abc123XYZ"/>
    <published>2026-12-10T22:00:00Z</published>
    <media:group>
      <media:thumbnail url="https://i.ytimg.com/vi/abc123XYZ/hqdefault.jpg"/>
      <media:description>Premier League Extended Highlights</media:description>
    </media:group>
  </entry>
  <entry>
    <yt:videoId>skipTalk99</yt:videoId>
    <title>Top 5 Saves of the Week</title>
    <published>2026-12-10T20:00:00Z</published>
  </entry>
</feed>`

	eng := NewEngine(cache.NewMemoryStore(), func(ctx context.Context, targetURL string, headers map[string]string) (string, error) {
		switch targetURL {
		case PrimaryCSVURL:
			return "", fmt.Errorf("primary timeout")
		case BackupCategoriesURL:
			return catsJSON, nil
		case BackupPostsAPIURL:
			return postsJSON, nil
		case YouTubeFeedURL("UCpryVRk_VDudG8SHXgWcG0w"):
			return ytXML, nil
		default:
			return "", fmt.Errorf("unused feed")
		}
	})

	res := eng.LoadReplays(context.Background(), true)
	if !res.Ok {
		t.Fatalf("expected backup fallback to succeed, got error: %s", res.Error)
	}
	if res.Source != ProviderBackup {
		t.Fatalf("expected source=%q, got %q", ProviderBackup, res.Source)
	}
	if len(res.Replays) != 1 {
		t.Fatalf("expected 1 backup replay, got %d", len(res.Replays))
	}
	if res.Replays[0].Title != "Milan vs Sunderland" {
		t.Fatalf("expected cleaned title 'Milan vs Sunderland', got %q", res.Replays[0].Title)
	}
	if res.Replays[0].League != "Europa League" {
		t.Fatalf("expected category league 'Europa League', got %q", res.Replays[0].League)
	}
	// Duplicate URL deduplicated -> 2 unique mirrors (my3cloud /e/ + mixdrop /e/)
	if len(res.Replays[0].Mirrors) != 2 {
		t.Fatalf("expected 2 deduplicated mirrors, got %d", len(res.Replays[0].Mirrors))
	}
	if res.Replays[0].Mirrors[0].EmbedURL != "https://my3cloud.com/e/x8hyj937d1oq" {
		t.Fatalf("expected EN my3cloud /e/ embed first, got %q", res.Replays[0].Mirrors[0].EmbedURL)
	}

	if len(res.Highlights) != 1 || !res.Highlights[0].IsExtended || !res.Highlights[0].IsEPL {
		t.Fatalf("expected 1 extended EPL highlight from RSS, got %+v", res.Highlights)
	}
	if !strings.Contains(res.Highlights[0].EmbedURL, "youtube-nocookie.com/embed/abc123XYZ") {
		t.Fatalf("unexpected highlight embed URL: %q", res.Highlights[0].EmbedURL)
	}
}

func TestCamelFixturesEPLPriorityAndCovers(t *testing.T) {
	now := time.Date(2026, 12, 11, 9, 0, 0, 0, time.UTC)
	soonUnix := now.Add(10 * time.Minute).Unix()
	laterUnix := now.Add(25 * time.Minute).Unix()
	homeMatchJSON := fmt.Sprintf(`{
		"status": 200,
		"data": {
			"living_group": [
				{
					"competition": {"id":"comp-aus","name_en":"Australia W-League","logo":"https://img.thesports.com/comp/aus.png"},
					"match": [{
						"id": "aus1", "match_time": %d, "status_id": 2,
						"home_scores": [1], "away_scores": [0],
						"coverage": {"has_stream": 1, "mlive": 1},
						"home_team": {"name_en": "Sydney W", "logo": "https://img.thesports.com/t/syd.png"},
						"away_team": {"name_en": "Melbourne W", "logo": "https://img.thesports.com/t/mel.png"}
					}]
				},
				{
					"competition": {"id":"comp-vnm","name_en":"Vietnam National First Class League"},
					"match": [{
						"id": "vnm1", "match_time": %d, "status_id": 2,
						"home_scores": [0], "away_scores": [0],
						"home_team": {"name_en": "Hanoi"},
						"away_team": {"name_en": "Hue"}
					}]
				},
				{
					"competition": {"id":"comp-isr","name_en":"Israel B League"},
					"match": [{
						"id": "isr1", "match_time": %d, "status_id": 2,
						"home_scores": [2], "away_scores": [1],
						"home_team": {"name_en": "Hapoel A"},
						"away_team": {"name_en": "Maccabi B"}
					}]
				},
				{
					"competition": {"id":"comp-aze","name_en":"Azerbaijan Premier League"},
					"match": [{
						"id": "aze1", "match_time": %d, "status_id": 2,
						"home_scores": [1], "away_scores": [1],
						"home_team": {"name_en": "Qarabag"},
						"away_team": {"name_en": "Neftci"}
					}]
				}
			],
			"hot_group": [
				{
					"competition": {"id":"jednm9whz0ryox8","name_en":"English Premier League","logo":"https://img.thesports.com/comp/epl.png"},
					"match": [{
						"id": "epl1", "match_time": %d, "status_id": 1,
						"coverage": {"has_stream": 1, "mlive": 1},
						"home_team": {"name_en": "Arsenal", "logo": "https://img.thesports.com/t/ars.png"},
						"away_team": {"name_en": "Chelsea", "logo": "https://img.thesports.com/t/che.png"}
					},{
						"id": "epl_far", "match_time": %d, "status_id": 1,
						"coverage": {"has_stream": 1, "mlive": 1},
						"home_team": {"name_en": "Liverpool", "logo": "https://img.thesports.com/t/liv.png"},
						"away_team": {"name_en": "Everton", "logo": "https://img.thesports.com/t/eve.png"}
					}]
				},
				{
					"competition": {"id":"vl7oqdehlyr510j","name_en":"Spanish La Liga","logo":"https://img.thesports.com/comp/laliga.png"},
					"match": [{
						"id": "laliga1", "match_time": %d, "status_id": 2,
						"home_scores": [1], "away_scores": [1],
						"coverage": {"has_stream": 1, "mlive": 1},
						"home_team": {"name_en": "Real Madrid", "logo": "https://img.thesports.com/t/rm.png"},
						"away_team": {"name_en": "Barcelona", "logo": "https://img.thesports.com/t/fcb.png"}
					}]
				}
			]
		}
	}`, now.Unix(), now.Unix(), now.Unix(), now.Unix(), soonUnix, laterUnix, now.Unix())

	fixtures, crests := ParseCamelHomeMatchJSON(homeMatchJSON, now)
	if len(fixtures) != 2 {
		t.Fatalf("expected 2 major European live/<=15m fixtures (excluding Australia/Vietnam/Israel/Azerbaijan & +25m kickoff), got %d: %+v", len(fixtures), fixtures)
	}
	if !fixtures[0].IsEPL || fixtures[0].Title != "Arsenal vs Chelsea" || fixtures[0].StatusText != "IN 10 MIN" {
		t.Fatalf("expected EPL fixture <=15m prioritized #1 with IN 10 MIN, got %+v", fixtures[0])
	}
	if fixtures[1].Competition != "La Liga" || fixtures[1].Title != "Real Madrid vs Barcelona" {
		t.Fatalf("expected La Liga fixture #2, got %+v", fixtures[1])
	}
	// Verify +25m Liverpool/Everton crests were STILL indexed for replays even though far fixture is excluded!
	hlFar, alFar, _ := LookupTeamCrestsForTitle("Liverpool vs Everton", crests)
	if hlFar == "" || alFar == "" {
		t.Fatalf("expected crest lookup hit for excluded >30m fixture, got hl=%q al=%q", hlFar, alFar)
	}
	if !strings.Contains(fixtures[0].HomeLogo, "img.cameltv.live/t/ars.png") {
		t.Fatalf("expected normalized cameltv team logo, got %q", fixtures[0].HomeLogo)
	}
	hl, al, cl := LookupTeamCrestsForTitle("Arsenal vs Chelsea", crests)
	if hl == "" || al == "" || cl == "" {
		t.Fatalf("expected crest lookup hit for Arsenal vs Chelsea, got hl=%q al=%q cl=%q", hl, al, cl)
	}

	// Verify WordPress cover poster extraction + sandbox-safe host ordering (vidara before my3cloud)
	postsJSON := `[{
		"id":999,
		"date":"2026-12-10T18:00:00",
		"link":"https://fullmatchshows.com/arsenal-vs-chelsea/",
		"categories":[13],
		"title":{"rendered":"Arsenal vs Chelsea Replay Match 10 Dec 2026"},
		"content":{"rendered":"<a href=\"https://my3cloud.com/d/abc\">Full Match in en</a><a href=\"https://vidara.to/f/xyz\">Full Match in en</a>"},
		"_embedded":{"wp:featuredmedia":[{"source_url":"https://fullmatchshows.com/wp-content/uploads/2026/12/Arsenal-vs-Chelsea.jpg"}]}
	}]`
	parsedWP := ParseBackupWPPosts(postsJSON, map[int]string{13: "Premier League"}, now)
	if len(parsedWP) != 1 {
		t.Fatalf("expected 1 WP replay, got %d", len(parsedWP))
	}
	if parsedWP[0].CoverURL != "https://fullmatchshows.com/wp-content/uploads/2026/12/Arsenal-vs-Chelsea.jpg" {
		t.Fatalf("expected extracted WP coverUrl, got %q", parsedWP[0].CoverURL)
	}
	if parsedWP[0].Mirrors[0].Host != "vidara.to" {
		t.Fatalf("expected sandbox-safe vidara mirror before my3cloud for EN, got %q", parsedWP[0].Mirrors[0].Host)
	}

	// Verify Invidious highlight JSON parser filters out NBA/NFL and keeps EPL highlights
	invJSON := `[
		{"type":"video","title":"Liverpool vs Arsenal: Extended Highlights","videoId":"eplvid111","author":"NBC Sports","published":1796970000,"lengthSeconds":540,"videoThumbnails":[{"quality":"maxres","url":"https://i.ytimg.com/vi/eplvid111/maxresdefault.jpg"}]},
		{"type":"video","title":"NFL Week 14 Highlights","videoId":"nflvid222","author":"NBC Sports","published":1796970000,"lengthSeconds":600}
	]`
	invHL := ParseInvidiousSearchHighlights(invJSON, "Premier League", now)
	if len(invHL) != 1 || invHL[0].VideoID != "eplvid111" || !invHL[0].IsEPL {
		t.Fatalf("expected 1 EPL highlight and NFL filtered out, got %+v", invHL)
	}
}

func TestResolveReplayStreamExtractsDoodAndMixdropAndSignsProxy(t *testing.T) {
	doodHTML := `<html><script>$.get('/pass_md5/294119551-197-248/tok123', function(d){ dsplayer.src({src: d + makePlay()}); });</script></html>`
	mixdropHTML := `<script>eval(function(p,a,c,k,e,d){e=function(c){return c};if(!''.replace(/^/,String)){while(c--){d[c]=k[c]||c}k=[function(e){return d[e]}];e=function(){return'\\w+'};c=1};while(c--){if(k[c]){p=p.replace(new RegExp('\\b'+e(c)+'\\b','g'),k[c])}}return p}('1.6="//2.4.5/3/0.mp4?s=abc&e=999";',7,7,'clip|MDCore|s1|v2|mxcontent|net|wurl'.split('|'),0,{}))</script>`

	eng := NewEngine(cache.NewMemoryStore(), func(ctx context.Context, targetURL string, headers map[string]string) (string, error) {
		switch targetURL {
		case "https://my3cloud.com/e/0nlq8np2kbgp":
			return doodHTML, nil
		case "https://my3cloud.com/pass_md5/294119551-197-248/tok123":
			return "https://cdn1.cloudatacdn.com/abc/video~", nil
		case "https://mixdrop.top/e/clip123":
			return mixdropHTML, nil
		case "https://streamruby.com/ofevtokejzpa.html":
			return `sources: [{file:"https://cdn.streamruby.net/hls2/master.m3u8?t=abc"}]`, nil
		case "https://cdn.streamruby.net/hls2/master.m3u8?t=abc":
			return "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1200000\nseg.m3u8\n", nil
		case "https://vixeo.io/e/Fp6wGSUinErD":
			streamURL := "https://cdn.zfs-bucket.online/secure/Fp6wGSUinErD/video.mp4/index.m3u8?server_id=3"
			rev := make([]byte, len(streamURL))
			for i := 0; i < len(streamURL); i++ {
				rev[i] = streamURL[len(streamURL)-1-i]
			}
			cfg := fmt.Sprintf(`{"source":"%s","isMp4":false}`, hex.EncodeToString(rev))
			return `<div id="streamsonic-player-root" data-config="` + base64.StdEncoding.EncodeToString([]byte(cfg)) + `"></div>`, nil
		default:
			return "", fmt.Errorf("unexpected url: %s", targetURL)
		}
	})

	const secret = "test-secret"
	doodRes := eng.ResolveReplayStream(context.Background(), "https://my3cloud.com/d/0nlq8np2kbgp", secret)
	if !doodRes.Ok || len(doodRes.Parts) != 1 || doodRes.Parts[0].StreamType != "direct_url" {
		t.Fatalf("expected direct_url from Dood clone, got %+v", doodRes)
	}
	if !strings.HasPrefix(doodRes.Parts[0].URL, "/api/v1/sports/proxy?") {
		t.Fatalf("expected signed proxy URL, got %q", doodRes.Parts[0].URL)
	}

	mixRes := eng.ResolveReplayStream(context.Background(), "https://mixdrop.top/f/clip123", secret)
	if !mixRes.Ok || len(mixRes.Parts) != 1 || mixRes.Parts[0].StreamType != "direct_url" {
		t.Fatalf("expected direct_url from Mixdrop, got %+v", mixRes)
	}
	// Second call hits cache — verify upstream/referer were preserved during cache round-trip!
	mixCached := eng.ResolveReplayStream(context.Background(), "https://mixdrop.top/f/clip123", secret)
	if !mixCached.Ok || len(mixCached.Parts) != 1 || !strings.HasPrefix(mixCached.Parts[0].URL, "/api/v1/sports/proxy?") {
		t.Fatalf("expected valid cached Mixdrop signed proxy URL, got %+v", mixCached)
	}

	rubyRes := eng.ResolveReplayStream(context.Background(), "https://streamruby.com/ofevtokejzpa.html", secret)
	if !rubyRes.Ok || len(rubyRes.Parts) != 1 || rubyRes.Parts[0].StreamType != "hls" || !strings.HasPrefix(rubyRes.Parts[0].URL, "/api/v1/sports/proxy?") {
		t.Fatalf("expected proxied HLS stream from StreamRuby, got %+v", rubyRes)
	}

	vixRes := eng.ResolveReplayStream(context.Background(), "https://vixeo.io/e/Fp6wGSUinErD", secret)
	if !vixRes.Ok || len(vixRes.Parts) != 1 || vixRes.Parts[0].StreamType != "hls" {
		t.Fatalf("expected HLS stream from Vixeo, got %+v", vixRes)
	}
	if !strings.HasPrefix(vixRes.Parts[0].URL, "https://cdn.zfs-bucket.online/") {
		t.Fatalf("expected direct zero-proxy CDN URL from Vixeo, got %q", vixRes.Parts[0].URL)
	}

	// Verify HMAC signature validation & HLS playlist rewriting
	signed := SignSportsProxyURL(secret, "https://cdn.example.com/hls/master.m3u8", "https://goqbiqgfas.com/")
	if !strings.Contains(signed, "sig=") || !strings.Contains(signed, "exp=") {
		t.Fatalf("missing signature params: %q", signed)
	}
	rewritten := RewriteHLSPlaylist("#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\nseg0.ts\n", "https://cdn.example.com/hls/master.m3u8", "https://goqbiqgfas.com/", secret)
	if !strings.Contains(rewritten, "/api/v1/sports/proxy?") || strings.Contains(rewritten, "\nseg0.ts") {
		t.Fatalf("expected HLS segments and keys rewritten through proxy, got:\n%s", rewritten)
	}
}

func TestCarabaoCupRankingRecencyMergeAndExcludesWSL(t *testing.T) {
	now := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)

	// 1) Replay club-alias dedupe: "Bradford" vs "Bradford City" merge, Manchester derby separation preserved.
	primary := ParsePrimaryCSV(strings.Join([]string{
		"Tarih,Kategori,Baslik,Aciklama,en",
		"15.12.2026,EFL CUP,Manchester City vs Bradford,,StreamRuby https://streamruby.com/carabao1.html",
		"14.12.2026,PREMIER LEAGUE,Manchester City vs Everton,,StreamRuby https://streamruby.com/mci.html",
	}, "\n"), now)
	backup := ParseBackupWPPosts(`[{
		"id": 771,
		"date": "2026-12-15T22:10:00",
		"link": "https://fullmatchshows.com/man-city-vs-bradford-city/",
		"categories": [55],
		"title": {"rendered": "Manchester City vs Bradford City Replay Match 15 Dec 2026"},
		"content": {"rendered": "<a href=\"https://vidara.to/f/carabao2\">Full Match in en</a>"}
	},{
		"id": 772,
		"date": "2026-12-14T22:10:00",
		"link": "https://fullmatchshows.com/man-united-vs-everton/",
		"categories": [10],
		"title": {"rendered": "Manchester United vs Everton Replay Match 14 Dec 2026"},
		"content": {"rendered": "<a href=\"https://vidara.to/f/mun\">Full Match in en</a>"}
	},{
		"id": 773,
		"date": "2026-12-15T19:00:00",
		"link": "https://fullmatchshows.com/wsl-chelsea/",
		"categories": [99],
		"title": {"rendered": "Chelsea Women vs Arsenal Women Replay Match 15 Dec 2026"},
		"content": {"rendered": "<a href=\"https://vidara.to/f/wsl\">Full Match in en</a>"}
	}]`, map[int]string{55: "Carabao Cup", 10: "Premier League", 99: "Women's Super League"}, now)

	merged := MergeAndRankReplays(primary, backup)
	if len(merged) != 3 {
		t.Fatalf("expected 3 replays (WSL excluded, Bradford merged, Man Utd/City separate), got %d: %+v", len(merged), merged)
	}
	if merged[0].Title != "Manchester City vs Bradford" || len(merged[0].Mirrors) != 2 {
		t.Fatalf("expected merged Carabao Cup replay with 2 mirrors first, got %+v", merged[0])
	}

	// 2) YouTube highlights filter WSL/U21/U18, map Carabao Cup cleanly, and rank fresher days before stale EPL clips.
	cbsFeed := `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
  <title>CBS Sports Golazo</title>
  <entry>
    <yt:videoId>carabaoVid1</yt:videoId>
    <title>Manchester City vs. Bradford City: Extended Highlights | Carabao Cup | CBS Sports Golazo</title>
    <published>2026-12-15T22:36:40Z</published>
    <media:group><media:description>Carabao Cup soccer highlights</media:description></media:group>
  </entry>
  <entry>
    <yt:videoId>coppaVid2</yt:videoId>
    <title>Bologna vs. Palermo: Extended Highlights | Coppa Italia | CBS Sports Golazo</title>
    <published>2026-12-16T01:23:01Z</published>
    <media:group><media:description>Coppa Italia football highlights</media:description></media:group>
  </entry>
</feed>`
	lfcFeed := `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
  <title>Liverpool FC</title>
  <entry>
    <yt:videoId>wslSkip1</yt:videoId>
    <title>Highlights: Birmingham City 2-4 Liverpool | FOUR goals!</title>
    <published>2026-12-16T09:00:00Z</published>
    <media:group><media:description>Watch extended highlights from the Reds' WSL victory.</media:description></media:group>
  </entry>
  <entry>
    <yt:videoId>u21Skip2</yt:videoId>
    <title>Cobham Next Gen vs Wolves U21 | HIGHLIGHTS | Premier League 2</title>
    <published>2026-12-16T08:00:00Z</published>
    <media:group><media:description>U21 academy match</media:description></media:group>
  </entry>
  <entry>
    <yt:videoId>oldEpl3</yt:videoId>
    <title>Highlights: Liverpool 0-0 Leeds United</title>
    <published>2026-12-12T22:00:00Z</published>
    <media:group><media:description>Premier League draw</media:description></media:group>
  </entry>
</feed>`

	var rawHL []MatchHighlight
	rawHL = append(rawHL, ParseYouTubeHighlightsFeed(cbsFeed, DefaultHighlightFeeds[0], now)...)
	rawHL = append(rawHL, ParseYouTubeHighlightsFeed(lfcFeed, HighlightFeedSource{ChannelName: "Liverpool FC", DefaultLeague: "Premier League"}, now)...)
	rankedHL := dedupeAndRankHighlights(rawHL)

	if len(rankedHL) != 3 {
		t.Fatalf("expected 3 highlights after WSL and U21 filtered out, got %d: %+v", len(rankedHL), rankedHL)
	}
	if rankedHL[0].VideoID != "coppaVid2" || rankedHL[0].League != "Coppa Italia" {
		t.Fatalf("expected today's Coppa Italia highlight first with accurate league, got %+v", rankedHL[0])
	}
	if rankedHL[1].VideoID != "carabaoVid1" || rankedHL[1].League != "EFL Cup" {
		t.Fatalf("expected yesterday's Carabao Cup highlight second with League 'EFL Cup', got %+v", rankedHL[1])
	}
	if rankedHL[2].VideoID != "oldEpl3" {
		t.Fatalf("expected 4-day-old EPL highlight behind today/yesterday games, got %+v", rankedHL[2])
	}
}

func TestIsMajorEuropeanCompetitionRejectsNonEuropeanChampionsLeagues(t *testing.T) {
	rejected := []struct {
		id   string
		name string
	}{
		{"", "Chinese Champions League"},
		{"", "AFC Champions League"},
		{"", "CAF Champions League"},
		{"", "CONCACAF Champions League"},
		{"", "OFC Champions League"},
		{"", "Arab Champions League"},
		{"", "Champions League"},
		{"", "China Super League"},
		{"", "Asian Cup"},
		{"", "EFL Championship"},
		{"", "UEFA Women's Champions League"},
	}
	for _, tc := range rejected {
		if IsMajorEuropeanCompetition(tc.id, tc.name) {
			t.Fatalf("expected IsMajorEuropeanCompetition(%q, %q) to be false", tc.id, tc.name)
		}
	}

	accepted := []struct {
		id   string
		name string
	}{
		{"", "UEFA Champions League"},
		{"z8yomo4h7wq0j6l", "Champions League"},
		{"", "UEFA Europa League"},
		{"", "UEFA Conference League"},
		{"", "Premier League"},
		{"", "English Premier League"},
		{"", "La Liga"},
		{"", "Bundesliga"},
		{"", "Serie A"},
		{"", "Ligue 1"},
		{"", "FA Cup"},
		{"", "Carabao Cup"},
	}
	for _, tc := range accepted {
		if !IsMajorEuropeanCompetition(tc.id, tc.name) {
			t.Fatalf("expected IsMajorEuropeanCompetition(%q, %q) to be true", tc.id, tc.name)
		}
	}
}
