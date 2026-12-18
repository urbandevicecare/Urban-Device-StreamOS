package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"streamflix-api/internal/animeengine"
	"streamflix-api/internal/api"
	"streamflix-api/internal/cache"
	"streamflix-api/internal/config"
	"streamflix-api/internal/db"
	"streamflix-api/internal/iptv"
	"streamflix-api/internal/metadata"
	"streamflix-api/internal/sportsengine"
)

func main() {
	ctx := context.Background()
	cfg := config.Load()

	pool, err := db.ConnectAndMigrate(ctx, cfg.DatabaseURL)
	if err != nil {
		log.Fatalf("[server] postgres error: %v", err)
	}
	defer pool.Close()

	if err := db.SeedInitialData(ctx, pool, cfg.MasterAdminEmail); err != nil {
		log.Fatalf("[server] seed error: %v", err)
	}

	store := cache.NewStore(ctx, cfg.RedisURL)
	log.Printf("[server] cache backend: %s", store.BackendName())

	animeEng := animeengine.NewEngine(store, nil)
	sportsEng := sportsengine.NewEngine(store, nil)

	srv := &api.Server{
		Cfg:          cfg,
		Pool:         pool,
		Cache:        store,
		AnimeEngine:  animeEng,
		SportsEngine: sportsEng,
	}
	srv.LoadRuntimeSettings(ctx)
	srv.RecoverFalsePositiveCatalogSweeps(ctx)
	go func() {
		recCtx, recCancel := context.WithTimeout(context.Background(), 15*time.Minute)
		defer recCancel()
		srv.RecoverHiddenEpisodes(recCtx, 40)
	}()

	// Load all local .m3u / .m3u8 files from PLAYLISTS_DIR on startup
	if report, err := iptv.LoadLocalPlaylists(ctx, cfg.PlaylistsDir, pool); err != nil {
		log.Printf("[server] warning loading local playlists from %s: %v", cfg.PlaylistsDir, err)
	} else {
		log.Printf("[server] loaded %d local playlists (%d channels) from %s", report.FilesLoaded, report.ChannelsTotal, cfg.PlaylistsDir)
	}

	// Warm AnimeCatalogEngine + Trending APIs & XMLTV EPG into DB asynchronously so startup is instant
	go func() {
		warmCtx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		defer cancel()
		if res, err := animeEng.SyncCatalogDeep(warmCtx, pool, false); err != nil {
			log.Printf("[server] animeengine warmup skipped: %v", err)
		} else {
			log.Printf("[server] animeengine synced %d items (ah=%d ld=%d ha=%d new_eps=%d sources=%d)",
				res.TotalSynced, res.AHCount, res.LDCount, res.HACount, res.NewEpisodesDetected, res.SourcesUpdated)
		}
		srv.AuditAndRepairCatalogItems(warmCtx)
		go func() {
			recoverCtx, rCancel := context.WithTimeout(context.Background(), 20*time.Minute)
			defer rCancel()
			checkedEps, restoredEps, restoredShows := srv.RecoverHiddenAnimeEpisodes(recoverCtx)
			restoredTransient := srv.RecoverHiddenEpisodes(recoverCtx, 1000)
			if checkedEps > 0 || restoredShows > 0 || restoredTransient > 0 {
				log.Printf("[health-recovery] checked=%d restored_episodes=%d restored_transient=%d restored_shows=%d",
					checkedEps, restoredEps, restoredTransient, restoredShows)
			}
		}()
		if rep, err := metadata.SyncTrendingCatalog(warmCtx, pool, store, nil, srv.EffectiveConfig()); err == nil {
			log.Printf("[server] trending APIs boosted %d playable titles", rep.MatchedCount)
		}
		go func() {
			upCtx, upCancel := context.WithTimeout(context.Background(), 3*time.Minute)
			defer upCancel()
			rep := srv.RunDailyUpcomingAvailabilityCheck(upCtx)
			log.Printf("[upcoming-monitor] warmup synced=%d checked=%d promoted=%d removed=%d",
				rep.SyncedUpcoming, rep.Checked, rep.PromotedAvailable, rep.RemovedExpired)
		}()
		if sportsRes := sportsEng.LoadReplays(warmCtx, false); sportsRes.Ok {
			log.Printf("[server] sportsengine warmed %d replays, %d highlights (source=%s)",
				len(sportsRes.Replays), len(sportsRes.Highlights), sportsRes.Source)
		} else {
			log.Printf("[server] sportsengine warmup skipped: %s", sportsRes.Error)
		}
	}()

	go func() {
		// Seed tracked channel database and warm XMLTV + web guide schedules on startup
		// so both Postgres and the in-memory popularEPGByNormKey index stay populated.
		_ = iptv.EnsureTrackedChannelsSeeded(context.Background(), pool)
		epgCtx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		defer cancel()
		if rep, err := iptv.SyncXMLTVEPG(epgCtx, pool); err != nil {
			log.Printf("[epg/xmltv] warmup error: %v", err)
		} else {
			log.Printf("[epg/xmltv] warmed %d feeds, %d matched channels, %d programs", rep.FeedsFetched, rep.MatchedChannels, rep.ProgramsStored)
		}
		_, _ = iptv.GetChartsAndSportsSnapshot(context.Background()), 0
	}()

	httpServer := &http.Server{
		Addr:              cfg.ListenAddr(),
		Handler:           api.NewRouter(srv),
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		log.Printf("[server] StreamOS Go API listening on http://%s (admin=%s)", cfg.ListenAddr(), cfg.MasterAdminEmail)
		if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("[server] listen error: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)

	// Periodic background Live TV health, Sports Replays/Highlights, Hourly Anime/Trending & XMLTV EPG monitor
	monitorCtx, cancelMonitor := context.WithCancel(context.Background())
	defer cancelMonitor()
	go func() {
		chTicker := time.NewTicker(30 * time.Minute)
		sportsTicker := time.NewTicker(15 * time.Minute)
		animeTicker := time.NewTicker(1 * time.Hour)
		epgTicker := time.NewTicker(2 * time.Hour)
		availabilityTicker := time.NewTicker(24 * time.Hour)
		reminderTicker := time.NewTicker(2 * time.Minute)
		defer chTicker.Stop()
		defer sportsTicker.Stop()
		defer animeTicker.Stop()
		defer epgTicker.Stop()
		defer availabilityTicker.Stop()
		defer reminderTicker.Stop()
		for {
			select {
			case <-monitorCtx.Done():
				return
			case <-sportsTicker.C:
				sportsCtx, cancel := context.WithTimeout(monitorCtx, 30*time.Second)
				sportsRes := sportsEng.LoadReplays(sportsCtx, true)
				cancel()
				if sportsRes.Ok {
					log.Printf("[sports-monitor] refreshed replays=%d highlights=%d source=%s",
						len(sportsRes.Replays), len(sportsRes.Highlights), sportsRes.Source)
				} else {
					log.Printf("[sports-monitor] refresh error: %s", sportsRes.Error)
				}
			case <-chTicker.C:
				checkCtx, cancel := context.WithTimeout(monitorCtx, 90*time.Second)
				summary, err := iptv.ReverifyExistingChannels(checkCtx, pool, cfg.PlaylistsDir, iptv.DefaultBrowserOrigin, 3)
				if err != nil {
					log.Printf("[health-monitor] channel reverify error: %v", err)
				} else {
					log.Printf("[health-monitor] channels checked=%d online=%d offline=%d deleted=%d",
						summary.Total, summary.Online, summary.Offline, summary.Deleted)
					srv.NotifyLiveTVMonitorSummary(checkCtx, summary.Online, summary.Offline, summary.Deleted)
				}
				cancel()
				epCtx, epCancel := context.WithTimeout(monitorCtx, 10*time.Minute)
				if epSum, epErr := srv.VerifyTrackedEpisodes(epCtx); epErr != nil {
					log.Printf("[health-monitor] episode reverify error: %v", epErr)
				} else if epSum.Total > 0 {
					log.Printf("[health-monitor] episodes checked=%d online=%d hidden=%d deleted=%d",
						epSum.Total, epSum.Online, epSum.Hidden, epSum.Deleted)
				}
				epCancel()
			case <-animeTicker.C:
				syncCtx, cancel := context.WithTimeout(monitorCtx, 90*time.Second)
				res, err := animeEng.SyncCatalogDeep(syncCtx, pool, true)
				if err == nil {
					srv.AuditAndRepairCatalogItems(syncCtx)
					_, _ = metadata.SyncTrendingCatalog(syncCtx, pool, store, nil, srv.EffectiveConfig())
					store.DeletePrefix(syncCtx, "catalog:")
					log.Printf("[freshness-monitor] hourly anime sync total=%d ah=%d ld=%d new_eps=%d sources=%d",
						res.TotalSynced, res.AHCount, res.LDCount, res.NewEpisodesDetected, res.SourcesUpdated)
				} else {
					log.Printf("[freshness-monitor] hourly anime sync error: %v", err)
				}
				cancel()
				sweepCtx, sweepCancel := context.WithTimeout(monitorCtx, 4*time.Minute)
				srv.SweepCatalogHealth(sweepCtx, 10)
				sweepCancel()
			case <-epgTicker.C:
				epgCtx, cancel := context.WithTimeout(monitorCtx, 60*time.Second)
				rep, err := iptv.SyncXMLTVEPG(epgCtx, pool)
				cancel()
				if err != nil {
					log.Printf("[epg/xmltv] periodic sync error: %v", err)
				} else {
					log.Printf("[epg/xmltv] periodic sync matched=%d programs=%d", rep.MatchedChannels, rep.ProgramsStored)
				}
			case <-availabilityTicker.C:
				upCtx, cancel := context.WithTimeout(monitorCtx, 5*time.Minute)
				rep := srv.RunDailyUpcomingAvailabilityCheck(upCtx)
				cancel()
				log.Printf("[upcoming-monitor] daily synced=%d checked=%d promoted=%d awaiting=%d removed=%d errors=%d",
					rep.SyncedUpcoming, rep.Checked, rep.PromotedAvailable, rep.AwaitingVOD, rep.RemovedExpired, rep.Errors)
			case <-reminderTicker.C:
				remCtx, cancel := context.WithTimeout(monitorCtx, 30*time.Second)
				sent := srv.DispatchDueMatchReminderEmails(remCtx)
				cancel()
				if sent > 0 {
					log.Printf("[sports-reminders] dispatched %d kickoff reminder emails", sent)
				}
			}
		}
	}()

	<-stop
	cancelMonitor()

	shutCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = httpServer.Shutdown(shutCtx)
}
