package api

import (
	"context"
	"errors"
	"io"
	"log"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"streamflix-api/internal/animeengine"
	"streamflix-api/internal/auth"
)

type CatalogSweepSummary struct {
	Checked int `json:"checked"`
	Healthy int `json:"healthy"`
	Hidden  int `json:"hidden"`
	Errors  int `json:"errors"`
}

// IsTransientSweepError reports whether a sweep failure is a timeout/cancel/rate-limit that must never quarantine titles.
func IsTransientSweepError(ctxErr, opErr error) bool {
	if ctxErr != nil {
		return true
	}
	if opErr == nil {
		return false
	}
	if errors.Is(opErr, context.DeadlineExceeded) || errors.Is(opErr, context.Canceled) {
		return true
	}
	low := strings.ToLower(opErr.Error())
	for _, transient := range []string{"deadline exceeded", "context canceled", "timeout", "timed out", "429", "rate limit", "connection reset", "eof"} {
		if strings.Contains(low, transient) {
			return true
		}
	}
	return false
}

// RecoverFalsePositiveCatalogSweeps restores episodes/shows hidden by earlier sweep timeouts.
func (s *Server) RecoverFalsePositiveCatalogSweeps(ctx context.Context) {
	if s.Pool == nil {
		return
	}
	resEp, errEp := s.Pool.Exec(ctx, `
		UPDATE episode_health
		SET is_hidden = FALSE,
		    fail_count = 0,
		    health_status = 'online',
		    last_error = '',
		    updated_at = NOW()
		WHERE is_hidden = TRUE
		  AND admin_disabled = FALSE
		  AND last_error = 'catalog_sweep_unplayable'
	`)
	resMedia, errMedia := s.Pool.Exec(ctx, `
		UPDATE media_items
		SET is_active = TRUE,
		    fail_count = 0,
		    health_status = 'online',
		    last_error = '',
		    updated_at = NOW()
		WHERE is_active = FALSE
		  AND admin_disabled = FALSE
		  AND last_error IN ('catalog_sweep_unplayable', 'catalog_sweep_no_episodes')
	`)
	_, _ = s.Pool.Exec(ctx, `
		DELETE FROM admin_notifications
		WHERE message LIKE '%catalog_sweep_unplayable%'
	`)
	if s.Cache != nil {
		s.Cache.DeletePrefix(ctx, "catalog:")
	}
	var epCount, mediaCount int64
	if errEp == nil {
		epCount = resEp.RowsAffected()
	}
	if errMedia == nil {
		mediaCount = resMedia.RowsAffected()
	}
	if epCount > 0 || mediaCount > 0 {
		log.Printf("[catalog-sweep] recovered false-positive quarantines: episodes=%d media=%d", epCount, mediaCount)
	}
}

// SweepCatalogHealth verifies oldest/unchecked catalog shows (Ep 1 resolution + embed/proxy probe)
// so broken older links, 403s, parked domains, and dead HTML embeds are caught and hidden automatically.
func (s *Server) SweepCatalogHealth(ctx context.Context, limit int) CatalogSweepSummary {
	var summary CatalogSweepSummary
	if s.Pool == nil || s.AnimeEngine == nil {
		return summary
	}
	if limit <= 0 {
		limit = 25
	}
	if limit > 500 {
		limit = 500
	}

	type sweepTarget struct {
		id        string
		title     string
		provider  string
		detailURL string
		failCount int
	}
	rows, err := s.Pool.Query(ctx, `
		SELECT id, title, provider, detail_url, fail_count
		FROM media_items
		WHERE is_active = TRUE
		  AND admin_disabled = FALSE
		  AND provider IN ('ah', 'ha', 'ld', 'ax')
		  AND detail_url <> ''
		ORDER BY last_checked_at ASC NULLS FIRST, trending_score ASC
		LIMIT $1
	`, limit)
	if err != nil {
		summary.Errors++
		return summary
	}
	var targets []sweepTarget
	for rows.Next() {
		var t sweepTarget
		if rows.Scan(&t.id, &t.title, &t.provider, &t.detailURL, &t.failCount) == nil {
			targets = append(targets, t)
		}
	}
	rows.Close()
	if len(targets) == 0 {
		return summary
	}

	probeClient := &http.Client{Timeout: 4 * time.Second}
	checkStreamPlayable := func(pCtx context.Context, rawURL string) bool {
		trimmed := strings.TrimSpace(rawURL)
		if trimmed == "" {
			return false
		}
		if strings.HasPrefix(trimmed, "/api/v1/") {
			return true
		}
		if !animeengine.IsAllowedEmbedHost(trimmed) {
			return false
		}
		lower := strings.ToLower(trimmed)
		for _, trusted := range []string{
			"geo.dailymotion.com",
			"dailymotion.com",
			"megaplay.buzz",
			"youtube-nocookie.com",
			"youtube.com",
			"ok.ru",
			"rumble.com",
		} {
			if strings.Contains(lower, trusted) {
				return true
			}
		}
		req, rErr := http.NewRequestWithContext(pCtx, http.MethodGet, trimmed, nil)
		if rErr != nil {
			return false
		}
		req.Header.Set("User-Agent", "Mozilla/5.0 (Linux; Android 13; Android TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
		resp, doErr := probeClient.Do(req)
		if doErr != nil {
			return false
		}
		defer resp.Body.Close()
		snippet, _ := io.ReadAll(io.LimitReader(resp.Body, 24576))
		return animeengine.IsEmbedHTMLPlayable(
			resp.StatusCode,
			resp.Header.Get("Content-Type"),
			resp.Header.Get("X-Frame-Options"),
			resp.Header.Get("Content-Security-Policy"),
			string(snippet),
		)
	}

	var checked, healthy, hidden, errs atomic.Int64
	jobs := make(chan sweepTarget, len(targets))
	for _, t := range targets {
		jobs <- t
	}
	close(jobs)

	var wg sync.WaitGroup
	workers := 1
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for t := range jobs {
				if ctx.Err() != nil {
					return
				}
				checked.Add(1)
				itemCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
				details, dErr := s.AnimeEngine.LoadShowDetails(itemCtx, t.provider, t.detailURL)
				if dErr != nil || details == nil || len(details.Episodes) == 0 {
					transient := IsTransientSweepError(itemCtx.Err(), dErr) || IsTransientSweepError(ctx.Err(), nil)
					cancel()
					if transient {
						_, _ = s.Pool.Exec(ctx, `UPDATE media_items SET last_checked_at = NOW() WHERE id = $1`, t.id)
						continue
					}
					hidden.Add(1)
					_, _ = s.Pool.Exec(ctx, `
						UPDATE media_items
						SET fail_count = fail_count + 1,
						    is_active = CASE WHEN fail_count + 1 >= 2 THEN FALSE ELSE is_active END,
						    health_status = CASE WHEN fail_count + 1 >= 2 THEN 'offline' ELSE health_status END,
						    last_error = 'catalog_sweep_no_episodes',
						    last_checked_at = NOW()
						WHERE id = $1
					`, t.id)
					continue
				}

				ep := details.Episodes[len(details.Episodes)-1]
				epNum := max(1, ep.NumericNum)
				seasonNum := max(1, animeengine.InferSeasonInfo(t.title, ep.Title, 1).Season)
				stream, sErr := s.AnimeEngine.ResolveEpisodeStreamDetailed(
					itemCtx, t.provider, ep.Target, t.detailURL, t.title, seasonNum, epNum, ep.Title, s.sportsProxySecret(),
				)
				if sErr == nil && stream != nil && len(stream.URLs) > 0 {
					anyPlayable := false
					for _, u := range stream.URLs {
						if checkStreamPlayable(itemCtx, u) {
							anyPlayable = true
							break
						}
					}
					if anyPlayable {
						cancel()
						healthy.Add(1)
						_, _ = s.Pool.Exec(ctx, `
							UPDATE media_items
							SET health_status = 'online', fail_count = 0, last_error = '',
							    last_checked_at = NOW(), last_played_ok_at = NOW()
							WHERE id = $1
						`, t.id)
						s.recordEpisodeOnline(ctx, t.id, seasonNum, epNum)
						time.Sleep(350 * time.Millisecond)
						continue
					}
				}
				transient := IsTransientSweepError(itemCtx.Err(), sErr) || IsTransientSweepError(ctx.Err(), nil)
				cancel()
				if transient {
					_, _ = s.Pool.Exec(ctx, `UPDATE media_items SET last_checked_at = NOW() WHERE id = $1`, t.id)
					time.Sleep(350 * time.Millisecond)
					continue
				}

				// Require 2 consecutive non-timeout failures before hiding or emailing admin
				if t.failCount+1 >= 2 {
					hidden.Add(1)
					_, _, _ = s.recordEpisodeFailure(ctx, t.id, seasonNum, epNum, ep.Title, ep.Target, "", "catalog_sweep_unplayable")
				}
				_, _ = s.Pool.Exec(ctx, `
					UPDATE media_items
					SET fail_count = fail_count + 1,
					    is_active = CASE WHEN fail_count + 1 >= 2 THEN FALSE ELSE is_active END,
					    health_status = CASE WHEN fail_count + 1 >= 2 THEN 'offline' ELSE health_status END,
					    last_error = 'catalog_sweep_unplayable',
					    last_checked_at = NOW()
					WHERE id = $1
				`, t.id)
				time.Sleep(350 * time.Millisecond)
			}
		}()
	}
	wg.Wait()

	summary.Checked = int(checked.Load())
	summary.Healthy = int(healthy.Load())
	summary.Hidden = int(hidden.Load())
	summary.Errors = int(errs.Load())
	if summary.Hidden > 0 && s.Cache != nil {
		s.Cache.DeletePrefix(ctx, "catalog:")
	}
	log.Printf("[catalog-sweep] checked=%d healthy=%d hidden=%d", summary.Checked, summary.Healthy, summary.Hidden)
	return summary
}

func (s *Server) HandleAdminVerifyCatalogAll(w http.ResponseWriter, r *http.Request) {
	limit := 100
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed > 0 {
			limit = min(500, parsed)
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 120*time.Second)
	defer cancel()
	sum := s.SweepCatalogHealth(ctx, limit)
	auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "summary": sum})
}
