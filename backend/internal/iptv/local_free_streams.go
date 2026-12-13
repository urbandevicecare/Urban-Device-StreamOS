package iptv

import (
	"context"
	"net/http"
	"strings"
	"sync"
)

// FreeLocalStreamMirror describes a free-to-air live stream discovered on official web/HLS or YouTube Live.
type FreeLocalStreamMirror struct {
	Label      string `json:"label"`
	StreamURL  string `json:"streamUrl"`
	SourceType string `json:"sourceType"` // "hls" | "iframe"
}

// FreeLocalChannelSource defines a curated free-in-the-wild local channel fallback.
type FreeLocalChannelSource struct {
	ID          string
	Name        string
	Canonical   string
	EPGIDHint   string
	Category    string
	Region      string
	Description string
	LogoURL     string
	Primary     FreeLocalStreamMirror
	Backups     []FreeLocalStreamMirror
}

var (
	freeLocalMu      sync.RWMutex
	freeLocalSources = []FreeLocalChannelSource{
		{
			ID:          "free_local_ntv",
			Name:        "NTV Kenya",
			Canonical:   "ntv",
			EPGIDHint:   "NTV.ke",
			Category:    "News",
			Region:      "Kenya",
			Description: "NTV Kenya • Live Kenyan breaking news, business & entertainment (Official Free YouTube Live).",
			Primary: FreeLocalStreamMirror{
				Label:      "NTV Kenya • YouTube Live",
				StreamURL:  "https://www.youtube.com/embed/live_stream?channel=UCqBJ47FjJcl61fmSbcadAVg&autoplay=1&rel=0",
				SourceType: "iframe",
			},
		},
		{
			ID:          "free_local_ktnhome",
			Name:        "KTN Home",
			Canonical:   "ktn",
			EPGIDHint:   "KTNHome.ke",
			Category:    "Entertainment",
			Region:      "Kenya",
			Description: "KTN Home Kenya • Live Kenyan series, talk shows & local entertainment (Official Free YouTube Live).",
			Primary: FreeLocalStreamMirror{
				Label:      "KTN Home • YouTube Live",
				StreamURL:  "https://www.youtube.com/embed/live_stream?channel=UCkWr5PLM8hp8M4WNIkjpKsQ&autoplay=1&rel=0",
				SourceType: "iframe",
			},
		},
		{
			ID:          "free_local_k24",
			Name:        "K24 TV",
			Canonical:   "k24",
			EPGIDHint:   "K24.ke",
			Category:    "News",
			Region:      "Kenya",
			Description: "K24 TV Kenya • Live HD news, features & entertainment.",
			Primary: FreeLocalStreamMirror{
				Label:      "Free HD Stream",
				StreamURL:  "https://livecdn.premiumfree.tv/afxpstr/K24Backup/index.m3u8",
				SourceType: "hls",
			},
			Backups: []FreeLocalStreamMirror{
				{
					Label:      "K24 TV • YouTube Live",
					StreamURL:  "https://www.youtube.com/embed/live_stream?channel=UCt3SE-Mvs3WwP7UW-PiFdqQ&autoplay=1&rel=0",
					SourceType: "iframe",
				},
			},
		},
		{
			ID:          "free_local_tv47",
			Name:        "TV47",
			Canonical:   "tv47",
			EPGIDHint:   "TV47.ke",
			Category:    "News",
			Region:      "Kenya",
			Description: "TV47 Kenya • Live Swahili/English news & current affairs (Official Free YouTube Live).",
			Primary: FreeLocalStreamMirror{
				Label:      "TV47 • YouTube Live",
				StreamURL:  "https://www.youtube.com/embed/live_stream?channel=UC_zA9UIWE1fB-jfFk_DBSYw&autoplay=1&rel=0",
				SourceType: "iframe",
			},
		},
		{
			ID:          "free_local_kbc",
			Name:        "KBC Channel 1",
			Canonical:   "kbc",
			EPGIDHint:   "KBCChannel1.ke",
			Category:    "Entertainment",
			Region:      "Kenya",
			Description: "Kenya Broadcasting Corporation Channel 1 • National public broadcaster & drama (Official Free YouTube Live).",
			Primary: FreeLocalStreamMirror{
				Label:      "KBC Channel 1 • YouTube Live",
				StreamURL:  "https://www.youtube.com/embed/live_stream?channel=UCc7N_foXM1R7SDHbS3iackQ&autoplay=1&rel=0",
				SourceType: "iframe",
			},
		},
		{
			ID:          "free_local_inooro",
			Name:        "Inooro TV",
			Canonical:   "inoorotv",
			EPGIDHint:   "InooroTV.ke",
			Category:    "Entertainment",
			Region:      "Kenya",
			Description: "Inooro TV Kenya • Kikuyu & Kenyan vernacular drama, news & live shows.",
			Primary: FreeLocalStreamMirror{
				Label:      "Inooro HLS Live",
				StreamURL:  "https://live-onesignal.royalmedia.co.ke/live/T-MxRsFebq6zx7k2QFMbLw.m3u8",
				SourceType: "hls",
			},
		},
		{
			ID:          "free_local_sabc1",
			Name:        "SABC 1",
			Canonical:   "sabc1",
			EPGIDHint:   "SABC1.za",
			Category:    "Entertainment",
			Region:      "South Africa",
			Description: "SABC 1 South Africa • Flagship public broadcaster dramas & live entertainment.",
			Primary: FreeLocalStreamMirror{
				Label:      "SABC 1 Live",
				StreamURL:  "https://sabconeta.cdn.mangomolo.com/sabc1/smil:sabc1.stream.smil/master.m3u8",
				SourceType: "hls",
			},
		},
		{
			ID:          "free_local_sabc2",
			Name:        "SABC 2",
			Canonical:   "sabc2",
			EPGIDHint:   "SABC2.za",
			Category:    "Entertainment",
			Region:      "South Africa",
			Description: "SABC 2 South Africa • Family drama, soaps & news.",
			Primary: FreeLocalStreamMirror{
				Label:      "SABC 2 Live",
				StreamURL:  "https://sabctwota.cdn.mangomolo.com/sabc2/smil:sabc2.stream.smil/master.m3u8",
				SourceType: "hls",
			},
		},
	}
)

// ListFreeLocalChannelSources returns verified free local Kenyan & African live TV fallbacks enriched with tracked logos.
func ListFreeLocalChannelSources() []FreeLocalChannelSource {
	freeLocalMu.RLock()
	out := make([]FreeLocalChannelSource, len(freeLocalSources))
	copy(out, freeLocalSources)
	freeLocalMu.RUnlock()

	for i := range out {
		if sp, ok := MatchTrackedChannel(out[i].Name, out[i].EPGIDHint); ok {
			if out[i].LogoURL == "" && sp.LogoURL != "" {
				out[i].LogoURL = sp.LogoURL
			}
			if sp.Description != "" && out[i].Description == "" {
				out[i].Description = sp.Description
			}
		}
		if out[i].LogoURL == "" {
			out[i].LogoURL = LookupTrackedChannelLogo(out[i].Canonical, out[i].EPGIDHint, out[i].Name)
		}
	}
	return out
}

// RefreshFreeLocalStreamsFromWild checks iptv-org's free Kenya & South Africa M3U playlists for fresh direct HLS links.
func RefreshFreeLocalStreamsFromWild(ctx context.Context, client *http.Client) {
	urls := []string{
		"https://iptv-org.github.io/iptv/countries/ke.m3u",
		"https://iptv-org.github.io/iptv/countries/za.m3u",
	}
	discovered := make(map[string]struct {
		url, logo string
	})
	for _, u := range urls {
		body, err := fetchGuideBody(ctx, client, u, 512*1024)
		if err != nil {
			continue
		}
		lines := strings.Split(string(body), "\n")
		for i, line := range lines {
			if !strings.HasPrefix(line, "#EXTINF") {
				continue
			}
			streamURL := ""
			for j := i + 1; j < len(lines); j++ {
				t := strings.TrimSpace(lines[j])
				if t == "" || strings.HasPrefix(t, "#") {
					continue
				}
				streamURL = t
				break
			}
			if !strings.HasPrefix(strings.ToLower(streamURL), "https://") {
				continue
			}
			name := ""
			if comma := strings.LastIndex(line, ","); comma >= 0 {
				name = strings.TrimSpace(line[comma+1:])
			}
			tvgLogo := extractExtinfAttr(line, "tvg-logo")
			tvgID := extractExtinfAttr(line, "tvg-id")
			k := normalizeChannelKey(name)
			if k == "" && tvgID != "" {
				k = normalizeChannelKey(strings.Split(tvgID, "@")[0])
			}
			if k == "" {
				continue
			}
			if _, exists := discovered[k]; !exists {
				discovered[k] = struct{ url, logo string }{url: streamURL, logo: tvgLogo}
			}
			if tvgLogo != "" {
				RecordDiscoveredChannelLogo(tvgLogo, name, tvgID, k)
			}
		}
	}
	if len(discovered) == 0 {
		return
	}

	freeLocalMu.Lock()
	defer freeLocalMu.Unlock()
	for i := range freeLocalSources {
		src := &freeLocalSources[i]
		hit, ok := discovered[src.Canonical]
		if !ok {
			continue
		}
		if hit.logo != "" && src.LogoURL == "" {
			src.LogoURL = hit.logo
		}
		if strings.HasSuffix(strings.ToLower(hit.url), ".m3u8") && src.Primary.SourceType == "hls" {
			src.Primary.StreamURL = hit.url
		}
	}
}

func extractExtinfAttr(line, attr string) string {
	needle := attr + `="`
	idx := strings.Index(line, needle)
	if idx < 0 {
		return ""
	}
	rest := line[idx+len(needle):]
	end := strings.IndexByte(rest, '"')
	if end < 0 {
		return ""
	}
	return strings.TrimSpace(rest[:end])
}
