package iptv

import (
	"bufio"
	"crypto/sha1"
	"encoding/hex"
	"fmt"
	"io"
	"regexp"
	"strings"
)

type ChannelEntry struct {
	ID         string `json:"id"`
	TvgID      string `json:"tvgId"`
	Name       string `json:"name"`
	LogoURL    string `json:"logoUrl"`
	GroupTitle string `json:"groupTitle"`
	Language   string `json:"language"`
	StreamURL  string `json:"streamUrl"`
	LatencyMs  int    `json:"latencyMs"`
}

var attrRe = regexp.MustCompile(`([a-zA-Z0-9_-]+)="([^"]*)"`)

func MakeChannelID(name, streamURL string) string {
	h := sha1.Sum([]byte(strings.ToLower(strings.TrimSpace(name)) + "|" + strings.TrimSpace(streamURL)))
	return "ch_" + hex.EncodeToString(h[:])[:10]
}

func ParseM3U(r io.Reader) ([]ChannelEntry, error) {
	scanner := bufio.NewScanner(r)
	buf := make([]byte, 0, 128*1024)
	scanner.Buffer(buf, 2*1024*1024)

	var entries []ChannelEntry
	var pending *ChannelEntry

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "#EXTINF:") {
			entry := &ChannelEntry{
				GroupTitle: "General",
				Language:   "English",
			}
			attrsPart := line
			if idx := strings.LastIndex(line, ","); idx >= 0 {
				entry.Name = strings.TrimSpace(line[idx+1:])
				attrsPart = line[:idx]
			}
			for _, m := range attrRe.FindAllStringSubmatch(attrsPart, -1) {
				if len(m) < 3 {
					continue
				}
				switch strings.ToLower(m[1]) {
				case "tvg-id":
					entry.TvgID = strings.TrimSpace(m[2])
				case "tvg-name":
					if entry.Name == "" {
						entry.Name = strings.TrimSpace(m[2])
					}
				case "tvg-logo":
					entry.LogoURL = strings.TrimSpace(m[2])
				case "group-title":
					if strings.TrimSpace(m[2]) != "" {
						entry.GroupTitle = strings.TrimSpace(m[2])
					}
				case "tvg-language":
					if strings.TrimSpace(m[2]) != "" {
						entry.Language = strings.TrimSpace(m[2])
					}
				}
			}
			if entry.Name == "" {
				entry.Name = entry.TvgID
			}
			pending = entry
			continue
		}
		if strings.HasPrefix(line, "#") {
			continue
		}
		if pending != nil && (strings.HasPrefix(line, "http://") || strings.HasPrefix(line, "https://")) {
			pending.StreamURL = line
			if pending.Name == "" {
				pending.Name = "Live Channel"
			}
			pending.ID = MakeChannelID(pending.Name, pending.StreamURL)
			entries = append(entries, *pending)
			pending = nil
		}
	}
	if err := scanner.Err(); err != nil {
		return entries, err
	}
	return entries, nil
}

func WriteM3U(w io.Writer, entries []ChannelEntry) error {
	if _, err := fmt.Fprintln(w, "#EXTM3U"); err != nil {
		return err
	}
	for _, e := range entries {
		safeName := strings.ReplaceAll(e.Name, "\n", " ")
		_, err := fmt.Fprintf(
			w,
			"#EXTINF:-1 tvg-id=%q tvg-name=%q tvg-logo=%q group-title=%q tvg-language=%q,%s\n%s\n",
			e.TvgID, e.Name, e.LogoURL, e.GroupTitle, e.Language, safeName, e.StreamURL,
		)
		if err != nil {
			return err
		}
	}
	return nil
}
