package api

import (
	"strings"
	"testing"
)

func TestExtractViuSubtitlesFromJSON(t *testing.T) {
	raw := []byte(`{
		"hd_link": "https://cdn.example.com/video.mp4",
		"subtitles": [
			{"lang": "fr", "label": "French", "url": "https://cdn.example.com/subs/fr.srt"},
			{"lang": "en", "label": "English", "url": "https://cdn.example.com/subs/en.vtt"}
		],
		"captions": {
			"es": "https://cdn.example.com/subs/es.vtt"
		}
	}`)
	subs := ExtractViuSubtitlesFromJSON(raw)
	if len(subs) != 3 {
		t.Fatalf("expected 3 viu subtitles, got %d: %+v", len(subs), subs)
	}
	if subs[0].Language != "en" || !strings.HasPrefix(subs[0].URL, "/api/v1/subtitles/vtt?url=") {
		t.Fatalf("expected English track first with proxy URL, got %+v", subs[0])
	}
}

func TestConvertSRTToWebVTT(t *testing.T) {
	srt := []byte("\xef\xbb\xbf1\r\n00:00:01,250 --> 00:00:03,500\r\nHello world!\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,750\r\nSecond line\r\n")
	vtt := ConvertSRTToWebVTT(srt)
	if !strings.HasPrefix(vtt, "WEBVTT\n\n") {
		t.Fatalf("expected WEBVTT header, got %q", vtt)
	}
	if !strings.Contains(vtt, "00:00:01.250 --> 00:00:03.500") || strings.Contains(vtt, "00:00:01,250") {
		t.Fatalf("expected SRT commas converted to dots, got %q", vtt)
	}
	if !strings.Contains(vtt, "Hello world!") {
		t.Fatalf("expected cue text preserved, got %q", vtt)
	}

	alreadyVtt := ConvertSRTToWebVTT([]byte("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n"))
	if !strings.HasPrefix(alreadyVtt, "WEBVTT\n\n") {
		t.Fatalf("expected VTT passthrough, got %q", alreadyVtt)
	}
}

func TestParseWyzieSubtitles(t *testing.T) {
	raw := []byte(`[
		{"id": 1, "url": "https://subs.example.com/fr.srt", "display": "French", "language": "fr", "format": "srt", "isHearingImpaired": false},
		{"id": 2, "url": "https://subs.example.com/en1.srt", "display": "English", "language": "en", "format": "srt", "isHearingImpaired": false},
		{"id": 3, "url": "https://subs.example.com/en2.srt", "display": "English Duplicate", "language": "en", "format": "srt", "isHearingImpaired": false},
		{"id": 4, "url": "https://subs.example.com/en_cc.vtt", "display": "English", "language": "en", "format": "vtt", "isHearingImpaired": true},
		{"id": 5, "url": "https://subs.example.com/bad.ass", "display": "ASS Unsupported", "language": "de", "format": "ass", "isHearingImpaired": false}
	]`)
	subs := ParseWyzieSubtitles(raw)
	if len(subs) != 3 {
		t.Fatalf("expected 3 deduped tracks (en, en CC, fr), got %d: %+v", len(subs), subs)
	}
	if subs[0].Language != "en" || subs[1].Language != "en" || !strings.Contains(subs[1].Label, "CC") {
		t.Fatalf("expected English standard + CC first, got %+v", subs)
	}
}
