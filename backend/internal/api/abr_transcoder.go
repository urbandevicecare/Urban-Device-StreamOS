package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"streamflix-api/internal/auth"
)

var abrSessionIDRe = regexp.MustCompile(`^[a-f0-9]{16}$`)

type abrSession struct {
	id         string
	inputURL   string
	dir        string
	cancel     context.CancelFunc
	lastAccess time.Time
	done       chan struct{}
}

// ABRManager supervises bounded on-demand FFmpeg multi-bitrate HLS transcoding sessions
// with aggressive idle eviction so VPS CPU stays protected.
type ABRManager struct {
	mu          sync.Mutex
	sessions    map[string]*abrSession
	byInput     map[string]string
	baseDir     string
	maxSessions int
	idleTimeout time.Duration
}

func NewABRManager() *ABRManager {
	baseDir := filepath.Join(os.TempDir(), "streamos-abr")
	_ = os.MkdirAll(baseDir, 0o755)
	return &ABRManager{
		sessions:    make(map[string]*abrSession),
		byInput:     make(map[string]string),
		baseDir:     baseDir,
		maxSessions: 4,
		idleTimeout: 60 * time.Second,
	}
}

func (s *Server) getABRManager() *ABRManager {
	s.abrOnce.Do(func() {
		s.abrMgr = NewABRManager()
	})
	return s.abrMgr
}

// BuildFFmpegABRArgs returns FFmpeg arguments generating a 3-tier (360p/720p/1080p) adaptive HLS ladder.
func BuildFFmpegABRArgs(inputURL, outDir string) []string {
	return []string{
		"-hide_banner",
		"-loglevel", "warning",
		"-y",
		"-fflags", "+genpts+discardcorrupt",
		"-i", inputURL,
		"-filter_complex",
		`[0:v]split=3[v1][v2][v3];[v1]scale=-2:min(ih\,360)[v1out];[v2]scale=-2:min(ih\,720)[v2out];[v3]scale=-2:min(ih\,1080)[v3out]`,
		"-map", "[v1out]", "-map", "0:a?",
		"-map", "[v2out]", "-map", "0:a?",
		"-map", "[v3out]", "-map", "0:a?",
		"-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-pix_fmt", "yuv420p", "-g", "48", "-sc_threshold", "0",
		"-b:v:0", "800k", "-maxrate:v:0", "900k", "-bufsize:v:0", "1600k",
		"-b:v:1", "2200k", "-maxrate:v:1", "2500k", "-bufsize:v:1", "4400k",
		"-b:v:2", "4500k", "-maxrate:v:2", "5000k", "-bufsize:v:2", "9000k",
		"-c:a", "aac", "-b:a", "128k", "-ac", "2",
		"-f", "hls",
		"-hls_time", "2",
		"-hls_list_size", "12",
		"-hls_flags", "delete_segments+independent_segments",
		"-master_pl_name", "master.m3u8",
		"-var_stream_map", "v:0,a:0 v:1,a:1 v:2,a:2",
		"-hls_segment_filename", filepath.Join(outDir, "v%v", "seg_%03d.ts"),
		filepath.Join(outDir, "v%v", "index.m3u8"),
	}
}

// BuildFFmpegCompatHLSArgs returns lightweight single-stream FFmpeg arguments to convert raw MPEG-TS,
// HEVC, or AC-3/EAC-3 IPTV live streams into fast-starting browser-compatible H.264/AAC HLS.
func BuildFFmpegCompatHLSArgs(inputURL, outDir string) []string {
	return []string{
		"-hide_banner",
		"-loglevel", "warning",
		"-y",
		"-fflags", "+genpts+discardcorrupt",
		"-i", inputURL,
		"-map", "0:v:0", "-map", "0:a:0?",
		"-vf", `scale=-2:min(ih\,720)`,
		"-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-pix_fmt", "yuv420p", "-g", "48", "-sc_threshold", "0",
		"-b:v", "2200k", "-maxrate", "2600k", "-bufsize", "4400k",
		"-c:a", "aac", "-b:a", "128k", "-ac", "2",
		"-f", "hls",
		"-hls_time", "2",
		"-hls_list_size", "12",
		"-hls_flags", "delete_segments+independent_segments",
		"-master_pl_name", "master.m3u8",
		"-hls_segment_filename", filepath.Join(outDir, "v0", "seg_%03d.ts"),
		filepath.Join(outDir, "v0", "index.m3u8"),
	}
}

func randomABRSessionID() string {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("%016x", time.Now().UnixNano())
	}
	return hex.EncodeToString(b)
}

func (m *ABRManager) stopSessionLocked(id string) {
	sess, ok := m.sessions[id]
	if !ok {
		return
	}
	delete(m.sessions, id)
	if cur, exists := m.byInput[sess.inputURL]; exists && cur == id {
		delete(m.byInput, sess.inputURL)
	}
	sess.cancel()
	go func(dir string, done <-chan struct{}) {
		select {
		case <-done:
		case <-time.After(3 * time.Second):
		}
		_ = os.RemoveAll(dir)
	}(sess.dir, sess.done)
}

func (m *ABRManager) evictIdleLocked(now time.Time) {
	for id, sess := range m.sessions {
		if now.Sub(sess.lastAccess) > m.idleTimeout {
			m.stopSessionLocked(id)
		}
	}
}

func (m *ABRManager) StartOrReuse(ctx context.Context, inputURL string, mode ...string) (string, error) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		return "", fmt.Errorf("ffmpeg_unavailable")
	}
	// Multi-bitrate manual ABR is disabled to prevent excessive upstream/egress bandwidth.
	// Always use single-tier "compat" remux/transcode (video copy when H.264 + AAC/HLS compat).
	selectedMode := "compat"
	cacheKey := selectedMode + "|" + inputURL
	now := time.Now()
	m.mu.Lock()
	m.evictIdleLocked(now)
	if existingID, ok := m.byInput[cacheKey]; ok {
		if sess, exists := m.sessions[existingID]; exists {
			sess.lastAccess = now
			masterPath := filepath.Join(sess.dir, "master.m3u8")
			m.mu.Unlock()
			if _, statErr := os.Stat(masterPath); statErr == nil {
				return existingID, nil
			}
		}
	}
	if len(m.sessions) >= m.maxSessions {
		m.mu.Unlock()
		return "", fmt.Errorf("abr_capacity_reached")
	}

	id := randomABRSessionID()
	sessDir := filepath.Join(m.baseDir, id)
	subDirs := []string{"v0"}
	for _, sub := range subDirs {
		if err := os.MkdirAll(filepath.Join(sessDir, sub), 0o755); err != nil {
			m.mu.Unlock()
			return "", err
		}
	}

	procCtx, cancel := context.WithCancel(context.Background())
	args := BuildFFmpegCompatHLSArgs(inputURL, sessDir)
	cmd := exec.CommandContext(procCtx, "ffmpeg", args...)
	if err := cmd.Start(); err != nil {
		cancel()
		_ = os.RemoveAll(sessDir)
		m.mu.Unlock()
		return "", err
	}

	sess := &abrSession{
		id:         id,
		inputURL:   cacheKey,
		dir:        sessDir,
		cancel:     cancel,
		lastAccess: now,
		done:       make(chan struct{}),
	}
	m.sessions[id] = sess
	m.byInput[cacheKey] = id
	m.mu.Unlock()

	go func() {
		defer close(sess.done)
		_ = cmd.Wait()
	}()

	go func(sessionID string) {
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-sess.done:
				m.mu.Lock()
				m.stopSessionLocked(sessionID)
				m.mu.Unlock()
				return
			case <-ticker.C:
				m.mu.Lock()
				cur, ok := m.sessions[sessionID]
				if !ok || time.Since(cur.lastAccess) > m.idleTimeout {
					m.stopSessionLocked(sessionID)
					m.mu.Unlock()
					return
				}
				m.mu.Unlock()
			}
		}
	}(id)

	masterPath := filepath.Join(sessDir, "master.m3u8")
	firstSegPath := filepath.Join(sessDir, "v0", "seg_000.ts")
	deadline := time.Now().Add(18 * time.Second)
	for time.Now().Before(deadline) {
		if ctx.Err() != nil {
			break
		}
		_, mErr := os.Stat(masterPath)
		_, sErr := os.Stat(firstSegPath)
		if mErr == nil && sErr == nil {
			return id, nil
		}
		select {
		case <-sess.done:
			m.mu.Lock()
			m.stopSessionLocked(id)
			m.mu.Unlock()
			return "", fmt.Errorf("ffmpeg_exited_early")
		case <-time.After(250 * time.Millisecond):
		}
	}
	m.mu.Lock()
	m.stopSessionLocked(id)
	m.mu.Unlock()
	return "", fmt.Errorf("abr_startup_timeout")
}

func (s *Server) resolveSafeABRInputURL(rawURL string) (string, bool) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return "", false
	}
	if strings.HasPrefix(trimmed, "/api/v1/sports/proxy?") ||
		strings.HasPrefix(trimmed, "/api/v1/stream/proxy?") ||
		strings.HasPrefix(trimmed, "/api/v1/user/iptv/stream?") {
		port := strings.TrimSpace(s.Cfg.Port)
		if port == "" {
			port = "8080"
		}
		return "http://127.0.0.1:" + port + trimmed, true
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || !IsSafePublicIPTVURL(trimmed) || parsed.Host == "" {
		return "", false
	}
	return trimmed, true
}

func (s *Server) HandleABRStart(w http.ResponseWriter, r *http.Request) {
	var body struct {
		URL  string `json:"url"`
		Mode string `json:"mode,omitempty"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "fallback": true, "error": "invalid_json"})
		return
	}
	if strings.EqualFold(strings.TrimSpace(body.Mode), "abr") {
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": false, "fallback": true, "error": "manual_abr_disabled"})
		return
	}
	// Server-side transcoding costs CPU plus input+output bandwidth per viewer. Off unless explicitly
	// enabled; the player already handles ok:false by switching mirror / using the native ExoPlayer.
	if os.Getenv("ABR_COMPAT_ENABLED") != "1" {
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": false, "fallback": true, "error": "transcode_disabled"})
		return
	}
	inputURL, ok := s.resolveSafeABRInputURL(body.URL)
	if !ok {
		auth.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "fallback": true, "error": "invalid_abr_source"})
		return
	}
	sessID, err := s.getABRManager().StartOrReuse(r.Context(), inputURL, "compat")
	if err != nil {
		log.Printf("[abr] start fallback for %s: %v", body.URL, err)
		auth.WriteJSON(w, http.StatusOK, map[string]any{"ok": false, "fallback": true, "error": err.Error()})
		return
	}
	auth.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"fallback":  false,
		"sessionId": sessID,
		"masterUrl": fmt.Sprintf("/api/v1/stream/abr/%s/master.m3u8", sessID),
	})
}

func (s *Server) HandleABRServeFile(w http.ResponseWriter, r *http.Request) {
	sessionID := strings.TrimSpace(r.PathValue("sessionId"))
	relFile := strings.TrimLeft(strings.TrimSpace(r.PathValue("file")), "/")
	if !abrSessionIDRe.MatchString(sessionID) || relFile == "" || strings.Contains(relFile, "..") {
		http.NotFound(w, r)
		return
	}

	mgr := s.getABRManager()
	mgr.mu.Lock()
	sess, exists := mgr.sessions[sessionID]
	var baseDir string
	if exists {
		sess.lastAccess = time.Now()
		baseDir = sess.dir
	}
	mgr.mu.Unlock()
	if !exists {
		http.NotFound(w, r)
		return
	}

	cleanRel := filepath.Clean(relFile)
	if cleanRel == "." || strings.HasPrefix(cleanRel, "..") {
		http.NotFound(w, r)
		return
	}
	fullPath := filepath.Join(baseDir, cleanRel)
	if !strings.HasPrefix(fullPath, baseDir+string(filepath.Separator)) {
		http.NotFound(w, r)
		return
	}

	switch {
	case strings.HasSuffix(cleanRel, ".m3u8"):
		w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
		w.Header().Set("Cache-Control", "no-store")
	case strings.HasSuffix(cleanRel, ".ts"):
		w.Header().Set("Content-Type", "video/mp2t")
		w.Header().Set("Cache-Control", "public, max-age=60")
	}
	http.ServeFile(w, r, fullPath)
}
