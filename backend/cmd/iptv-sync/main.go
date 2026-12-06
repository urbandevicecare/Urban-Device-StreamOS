package main

import (
	"context"
	"fmt"
	"log"
	"path/filepath"
	"time"

	"streamflix-api/internal/config"
	"streamflix-api/internal/iptv"
)

func main() {
	cfg := config.Load()
	outPath := filepath.Join(cfg.PlaylistsDir, "live_verified.m3u")
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	log.Printf("[iptv-sync] Downloading & probing %s -> %s", iptv.DefaultIPTVSourceURL, outPath)
	summary, err := iptv.SyncVerifiedPlaylist(ctx, iptv.DefaultIPTVSourceURL, outPath, 75)
	if err != nil {
		log.Fatalf("[iptv-sync] failed: %v", err)
	}
	fmt.Printf("IPTV Sync Complete: parsed=%d probed=%d verified=%d output=%s\n",
		summary.TotalParsed, summary.Probed, summary.Verified, summary.OutputFile)
}
