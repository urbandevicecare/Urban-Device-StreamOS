package iptv

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestProbeStreamDeep(t *testing.T) {
	segBytes := make([]byte, 512)
	for i := range segBytes {
		segBytes[i] = 0x47
	}

	t.Run("valid master variant and segment with wildcard CORS passes", func(t *testing.T) {
		var srv *httptest.Server
		srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Access-Control-Allow-Origin", "*")
			switch r.URL.Path {
			case "/master.m3u8":
				_, _ = w.Write([]byte("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\n/variant/prog.m3u8\n"))
			case "/variant/prog.m3u8":
				_, _ = w.Write([]byte("#EXTM3U\n#EXTINF:4.0,\nseg0.ts\n"))
			case "/variant/seg0.ts":
				w.Header().Set("Content-Type", "video/mp2t")
				_, _ = w.Write(segBytes)
			default:
				w.WriteHeader(http.StatusNotFound)
			}
		}))
		defer srv.Close()

		res := ProbeStreamDeep(context.Background(), srv.Client(), srv.URL+"/master.m3u8", DefaultBrowserOrigin)
		if !res.OK {
			t.Fatalf("expected ProbeStreamDeep OK=true, got false (reason=%s)", res.Reason)
		}
	})

	t.Run("reflected origin CORS passes", func(t *testing.T) {
		var srv *httptest.Server
		srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if orig := r.Header.Get("Origin"); orig != "" {
				w.Header().Set("Access-Control-Allow-Origin", orig)
			}
			switch r.URL.Path {
			case "/live.m3u8":
				_, _ = w.Write([]byte("#EXTM3U\n#EXTINF:4.0,\nseg0.ts\n"))
			case "/seg0.ts":
				_, _ = w.Write(segBytes)
			default:
				w.WriteHeader(http.StatusNotFound)
			}
		}))
		defer srv.Close()

		res := ProbeStreamDeep(context.Background(), srv.Client(), srv.URL+"/live.m3u8", DefaultBrowserOrigin)
		if !res.OK {
			t.Fatalf("expected reflected Origin CORS to pass, got reason=%s", res.Reason)
		}
	})

	t.Run("mismatched or missing CORS fails", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Access-Control-Allow-Origin", "http://pluto.tv")
			_, _ = w.Write([]byte("#EXTM3U\n#EXTINF:4.0,\nseg0.ts\n"))
		}))
		defer srv.Close()

		res := ProbeStreamDeep(context.Background(), srv.Client(), srv.URL+"/live.m3u8", DefaultBrowserOrigin)
		if res.OK || res.Reason != "cors_blocked" {
			t.Fatalf("expected cors_blocked, got ok=%v reason=%s", res.OK, res.Reason)
		}
	})

	t.Run("dead segment fails", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Access-Control-Allow-Origin", "*")
			if r.URL.Path == "/live.m3u8" {
				_, _ = w.Write([]byte("#EXTM3U\n#EXTINF:4.0,\nmissing.ts\n"))
				return
			}
			w.WriteHeader(http.StatusNotFound)
		}))
		defer srv.Close()

		res := ProbeStreamDeep(context.Background(), srv.Client(), srv.URL+"/live.m3u8", DefaultBrowserOrigin)
		if res.OK || res.Reason != "segment_http_404" {
			t.Fatalf("expected segment_http_404, got ok=%v reason=%s", res.OK, res.Reason)
		}
	})

	t.Run("SAMPLE-AES DRM playlist fails", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Access-Control-Allow-Origin", "*")
			_, _ = w.Write([]byte("#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI=\"skd://key\"\n#EXTINF:4.0,\nseg0.ts\n"))
		}))
		defer srv.Close()

		res := ProbeStreamDeep(context.Background(), srv.Client(), srv.URL+"/drm.m3u8", DefaultBrowserOrigin)
		if res.OK || res.Reason != "unsupported_drm" {
			t.Fatalf("expected unsupported_drm, got ok=%v reason=%s", res.OK, res.Reason)
		}
	})

	t.Run("HEVC-only master playlist fails", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Access-Control-Allow-Origin", "*")
			_, _ = w.Write([]byte("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,CODECS=\"hvc1.1.6.L93.B0,mp4a.40.2\"\nvariant.m3u8\n"))
		}))
		defer srv.Close()

		res := ProbeStreamDeep(context.Background(), srv.Client(), srv.URL+"/hevc.m3u8", DefaultBrowserOrigin)
		if res.OK || res.Reason != "unsupported_codec" {
			t.Fatalf("expected unsupported_codec, got ok=%v reason=%s", res.OK, res.Reason)
		}
	})

	t.Run("HTML error page returned as segment fails", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Access-Control-Allow-Origin", "*")
			if r.URL.Path == "/live.m3u8" {
				_, _ = w.Write([]byte("#EXTM3U\n#EXTINF:4.0,\nseg0.ts\n"))
				return
			}
			_, _ = w.Write([]byte("<!DOCTYPE html><html><body>" + string(make([]byte, 512)) + "</body></html>"))
		}))
		defer srv.Close()

		res := ProbeStreamDeep(context.Background(), srv.Client(), srv.URL+"/live.m3u8", DefaultBrowserOrigin)
		if res.OK || res.Reason != "invalid_media_segment" {
			t.Fatalf("expected invalid_media_segment, got ok=%v reason=%s", res.OK, res.Reason)
		}
	})

	t.Run("short 188-byte segment fails", func(t *testing.T) {
		shortSeg := make([]byte, 188)
		shortSeg[0] = 0x47
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Access-Control-Allow-Origin", "*")
			if r.URL.Path == "/live.m3u8" {
				_, _ = w.Write([]byte("#EXTM3U\n#EXTINF:4.0,\nseg0.ts\n"))
				return
			}
			_, _ = w.Write(shortSeg)
		}))
		defer srv.Close()

		res := ProbeStreamDeep(context.Background(), srv.Client(), srv.URL+"/live.m3u8", DefaultBrowserOrigin)
		if res.OK || res.Reason != "invalid_media_segment" {
			t.Fatalf("expected invalid_media_segment, got ok=%v reason=%s", res.OK, res.Reason)
		}
	})
}
