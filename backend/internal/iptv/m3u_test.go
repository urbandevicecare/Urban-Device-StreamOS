package iptv

import (
	"bytes"
	"strings"
	"testing"
)

func TestParseAndWriteM3U(t *testing.T) {
	raw := `#EXTM3U
#EXTINF:-1 tvg-id="bbc.uk" tvg-name="BBC News" tvg-logo="https://img.example/bbc.png" group-title="News" tvg-language="English",BBC News HD
https://stream.example.com/bbc/index.m3u8
#EXTINF:-1 tvg-id="dead" group-title="Sports",Bad Local
ftp://invalid.host/stream
`
	entries, err := ParseM3U(strings.NewReader(raw))
	if err != nil {
		t.Fatalf("ParseM3U error: %v", err)
	}
	if len(entries) != 1 {
		t.Fatalf("expected 1 valid http entry, got %d", len(entries))
	}
	if entries[0].Name != "BBC News HD" || entries[0].LogoURL != "https://img.example/bbc.png" || entries[0].GroupTitle != "News" {
		t.Fatalf("unexpected entry: %+v", entries[0])
	}

	var buf bytes.Buffer
	if err := WriteM3U(&buf, entries); err != nil {
		t.Fatalf("WriteM3U error: %v", err)
	}
	reparsed, err := ParseM3U(&buf)
	if err != nil || len(reparsed) != 1 || reparsed[0].StreamURL != entries[0].StreamURL {
		t.Fatalf("roundtrip mismatch: %+v err=%v", reparsed, err)
	}
}
