package api

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestIsAllowedStreamProxyURL(t *testing.T) {
	valid := []string{
		"https://sr.animeheaven.me/video.mp4?c4bb34eb4dd63038a4bc02a51c61598b&07db50d6ebb4018daae1612e67cd43a1",
		"https://f1.animeheaven.me/video.mp4?5225416444631730a8c72ebcb671f3f2&07db50d6ebb4018db80f762fde6a33f4",
		"https://co.animeheaven.me/video.mp4?abc&def",
	}
	for _, u := range valid {
		if !isAllowedStreamProxyURL(u) {
			t.Fatalf("expected valid stream proxy URL %q", u)
		}
	}

	invalid := []string{
		"",
		"not a url",
		"http://sr.animeheaven.me/video.mp4?abc",
		"https://animeheaven.me/video.mp4?abc",
		"https://sr.animeheaven.me/gate.php",
		"https://animeheaven.me.evil.com/video.mp4?abc",
		"https://sr.animeheaven.me:8443/video.mp4?abc",
		"https://user:pass@sr.animeheaven.me/video.mp4?abc",
		"http://127.0.0.1:8080/video.mp4",
		"https://169.254.169.254/latest/meta-data/",
	}
	for _, u := range invalid {
		if isAllowedStreamProxyURL(u) {
			t.Fatalf("expected invalid stream proxy URL %q to be rejected", u)
		}
	}
}

func TestHandleStreamProxyRejectsInvalidURLs(t *testing.T) {
	srv := &Server{}
	cases := []string{
		"/api/v1/stream/proxy",
		"/api/v1/stream/proxy?url=http://127.0.0.1:8080/video.mp4",
		"/api/v1/stream/proxy?url=https://animeheaven.me.evil.com/video.mp4",
		"/api/v1/stream/proxy?url=https://sr.animeheaven.me/gate.php",
	}
	for _, target := range cases {
		req := httptest.NewRequest(http.MethodGet, target, nil)
		rec := httptest.NewRecorder()
		srv.HandleStreamProxy(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for %s, got %d (%s)", target, rec.Code, rec.Body.String())
		}
	}
}
