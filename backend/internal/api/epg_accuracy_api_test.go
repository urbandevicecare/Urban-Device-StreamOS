package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"streamflix-api/internal/iptv"
)

func TestEnrichPrivateChannelsDoesNotBindFootballEPGToDiscoveryChannel(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Minute)

	iptv.StorePopularOnlineEPGForTest("Discovery Channel", []struct {
		Title, Description, Category, IconURL string
		StartTime, EndTime                    time.Time
	}{
		{
			Title:       "MythBusters",
			Description: "Testing everyday myths.",
			Category:    "Documentary",
			StartTime:   now.Add(-15 * time.Minute),
			EndTime:     now.Add(45 * time.Minute),
		},
	})
	iptv.StorePopularOnlineEPGForTest("TNTSports1.uk", []struct {
		Title, Description, Category, IconURL string
		StartTime, EndTime                    time.Time
	}{
		{
			Title:       "Premier League: Chelsea v Arsenal",
			Description: "Live match coverage.",
			Category:    "Sports",
			StartTime:   now.Add(-15 * time.Minute),
			EndTime:     now.Add(105 * time.Minute),
		},
	})

	s := &Server{}
	chans := []PrivateIPTVItemDTO{
		{
			ID:         "iptv_ch_disc",
			Name:       "UK: Discovery Channel HD",
			GroupTitle: "Documentary",
			Kind:       "live",
		},
		{
			ID:         "iptv_ch_dplus",
			Name:       "discovery+",
			GroupTitle: "Sports",
			Kind:       "live",
		},
	}

	enriched, rows := s.enrichPrivateChannelsWithEPGAt(context.Background(), chans, false, now)
	if len(enriched) != 2 {
		t.Fatalf("expected 2 enriched channels, got %d", len(enriched))
	}
	byID := make(map[string]PrivateIPTVItemDTO, len(enriched))
	for _, ch := range enriched {
		byID[ch.ID] = ch
	}
	disc := byID["iptv_ch_disc"]
	dplus := byID["iptv_ch_dplus"]
	if disc.NowPlaying != "MythBusters" {
		t.Fatalf("expected Discovery Channel NowPlaying to be MythBusters, got %q (Group=%q)", disc.NowPlaying, disc.GroupTitle)
	}
	if disc.GroupTitle != "Documentary" {
		t.Fatalf("expected Discovery Channel group Documentary, got %q", disc.GroupTitle)
	}
	if dplus.NowPlaying != "Premier League: Chelsea v Arsenal" {
		t.Fatalf("expected discovery+ NowPlaying to be Premier League, got %q", dplus.NowPlaying)
	}
	if len(rows) < 2 {
		t.Fatalf("expected 2 EPG rows, got %d", len(rows))
	}
}

func TestHandleAdminAuditEPGReturnsCleanReportWithoutPool(t *testing.T) {
	s := &Server{}
	req := httptest.NewRequest(http.MethodGet, "/api/v1/admin/epg/audit", nil)
	rec := httptest.NewRecorder()
	s.HandleAdminAuditEPG(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected HTTP 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Ok    bool                `json:"ok"`
		Audit iptv.EPGAuditReport `json:"audit"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("invalid JSON response: %v", err)
	}
	if !payload.Ok {
		t.Fatalf("expected ok=true, got %+v", payload)
	}
	if len(payload.Audit.TrackedCollisions) != 0 {
		t.Fatalf("expected 0 tracked collisions in audit report, got %+v", payload.Audit.TrackedCollisions)
	}
}

func TestHandleLiveTVProgramMetaReturnsCachedShowArt(t *testing.T) {
	iptv.StoreShowArtworkForTest(
		"SpongeBob SquarePants",
		"The underwater adventures of an optimistic sea sponge in Bikini Bottom.",
		"https://img.example.com/sb-poster.jpg",
		"https://img.example.com/sb-backdrop.jpg",
	)
	s := &Server{}
	req := httptest.NewRequest(http.MethodGet, "/api/v1/livetv/program-meta?title=SpongeBob+SquarePants&category=Kids", nil)
	rec := httptest.NewRecorder()
	s.HandleLiveTVProgramMeta(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected HTTP 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var payload struct {
		Ok          bool   `json:"ok"`
		PosterURL   string `json:"posterUrl"`
		BackdropURL string `json:"backdropUrl"`
		Description string `json:"description"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("invalid JSON response: %v", err)
	}
	if !payload.Ok || payload.PosterURL != "https://img.example.com/sb-poster.jpg" || payload.Description == "" {
		t.Fatalf("unexpected program-meta payload: %+v", payload)
	}
}

func TestClassifyPrivateChannelCategoryAccurateTabs(t *testing.T) {
	cases := []struct {
		name  string
		group string
		want  string
	}{
		{"UK: Sky Cinema Premiere", "Movies", "Movies"},
		{"US: TNT HD", "Drama Series", "Entertainment"},
		{"UK: TNT Sports 1 HD", "Sports", "Sports"},
		{"discovery+", "Streaming", "Sports"},
		{"UK: Discovery Channel HD", "Documentaries", "Documentary"},
		{"UK: MTV 90s", "Live TV", "Music"},
		{"Trace Urban Africa", "Music Videos", "Music"},
		{"France 24 English", "International", "News"},
		{"CNN International", "Kids & Family", "News"},
		{"Nick Jr. UK", "Family", "Kids"},
	}
	for _, tc := range cases {
		if got := ClassifyPrivateChannelCategory(tc.name, tc.group); got != tc.want {
			t.Fatalf("ClassifyPrivateChannelCategory(%q, %q) = %q, want %q", tc.name, tc.group, got, tc.want)
		}
	}
}
