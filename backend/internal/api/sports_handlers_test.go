package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"streamflix-api/internal/cache"
	"streamflix-api/internal/sportsengine"
)

func TestHandleSportsReplaysAndHighlights(t *testing.T) {
	csvData := strings.Join([]string{
		"Tarih,Kategori,Baslik,Aciklama,en,tr",
		"08.12.2026,LA LIGA,Barcelona vs Celta Vigo,,DoodStream https://my3cloud.com/f/8c9p6vbkff,",
		"09.12.2026,UEFA CHAMPIONS LEAGUE,Arsenal vs Real Madrid,,DoodStream https://my3cloud.com/f/tlgaorxfkw,",
	}, "\n")

	ytXML := `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
  <title>CBS Sports Golazo</title>
  <entry>
    <yt:videoId>vid001</yt:videoId>
    <title>Arsenal vs Real Madrid: Extended Highlights | UEFA Champions League</title>
    <published>2026-12-09T23:00:00Z</published>
  </entry>
</feed>`

	eng := sportsengine.NewEngine(cache.NewMemoryStore(), func(ctx context.Context, targetURL string, headers map[string]string) (string, error) {
		switch targetURL {
		case sportsengine.PrimaryCSVURL:
			return csvData, nil
		case sportsengine.YouTubeFeedURL("UCET00YnetHT7tOpu12v8jxg"):
			return ytXML, nil
		default:
			return "", context.Canceled
		}
	})

	srv := &Server{
		Cache:        cache.NewMemoryStore(),
		SportsEngine: eng,
	}

	// 1. All replays ranked newest first
	req := httptest.NewRequest(http.MethodGet, "/api/v1/sports/replays", nil)
	rec := httptest.NewRecorder()
	srv.HandleSportsReplays(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d (%s)", rec.Code, rec.Body.String())
	}
	var res sportsengine.ReplaysResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
		t.Fatalf("invalid json: %v", err)
	}
	if !res.Ok || len(res.Replays) != 2 {
		t.Fatalf("expected 2 replays, got ok=%v len=%d", res.Ok, len(res.Replays))
	}
	if res.Replays[0].Title != "Arsenal vs Real Madrid" {
		t.Fatalf("expected newest replay first, got %q", res.Replays[0].Title)
	}
	if res.Replays[0].Mirrors[0].EmbedURL != "https://my3cloud.com/e/tlgaorxfkw" {
		t.Fatalf("expected /e/ embed URL, got %q", res.Replays[0].Mirrors[0].EmbedURL)
	}

	// 2. League filter + highlights endpoint
	reqHL := httptest.NewRequest(http.MethodGet, "/api/v1/sports/highlights?league=Champions", nil)
	recHL := httptest.NewRecorder()
	srv.HandleSportsHighlights(recHL, reqHL)
	if recHL.Code != http.StatusOK {
		t.Fatalf("expected 200 from highlights endpoint, got %d", recHL.Code)
	}
	var hlPayload struct {
		Ok         bool                          `json:"ok"`
		Highlights []sportsengine.MatchHighlight `json:"highlights"`
	}
	if err := json.Unmarshal(recHL.Body.Bytes(), &hlPayload); err != nil {
		t.Fatalf("invalid highlights json: %v", err)
	}
	if !hlPayload.Ok || len(hlPayload.Highlights) != 1 || !hlPayload.Highlights[0].IsExtended {
		t.Fatalf("expected 1 extended highlight, got %+v", hlPayload)
	}

	// 3. Reject unsigned / tampered sports proxy requests
	badProxyReq := httptest.NewRequest(http.MethodGet, "/api/v1/sports/proxy?url=https://evil.example/video.mp4&exp=9999999999&sig=deadbeef", nil)
	badProxyRec := httptest.NewRecorder()
	srv.HandleSportsProxy(badProxyRec, badProxyReq)
	if badProxyRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for invalid proxy signature, got %d", badProxyRec.Code)
	}
}
