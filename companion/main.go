package main

import (
	"crypto/rand"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"log"
	"math/big"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	qr "github.com/skip2/go-qrcode"
)

//go:embed remote.html
var page []byte

type state struct {
	Title    string  `json:"title"`
	Position int64   `json:"position"`
	Playing  bool    `json:"playing"`
	Speed    float64 `json:"speed"`
}
type room struct {
	host, remote  string
	expires, seen time.Time
	state         state
	pending       []string
}
type relay struct {
	mu     sync.Mutex
	rooms  map[string]*room
	origin string
}

func randomKey() string {
	var b [24]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b[:])
}
func (s *relay) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")
	if r.Method == "GET" && r.URL.Path == "/" {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write(page)
		return
	}
	if r.Method != "POST" || r.Header.Get("Content-Type") != "application/json" {
		http.NotFound(w, r)
		return
	}
	var req struct {
		state
		Code    string `json:"code"`
		Key     string `json:"key"`
		Command string `json:"command"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048)).Decode(&req) != nil {
		w.WriteHeader(400)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	for k, v := range s.rooms {
		if now.After(v.expires) || now.Sub(v.seen) > 45*time.Second {
			delete(s.rooms, k)
		}
	}
	w.Header().Set("Content-Type", "application/json")
	send := func(data any) { _ = json.NewEncoder(w).Encode(data) }
	if req.Position < 0 || req.Position > 86400000 || len(req.Title) > 100 || req.Speed < 0 || req.Speed > 2 {
		w.WriteHeader(400)
		return
	}
	if r.URL.Path == "/create" {
		if len(s.rooms) >= 128 {
			w.WriteHeader(429)
			return
		}
		n, err := rand.Int(rand.Reader, big.NewInt(10000000000))
		if err != nil {
			w.WriteHeader(500)
			return
		}
		code := fmt.Sprintf("%010d", n)
		if s.rooms[code] != nil {
			w.WriteHeader(409)
			return
		}
		rm := &room{host: randomKey(), remote: randomKey(), expires: now.Add(4 * time.Hour), seen: now, state: req.state}
		png, err := qr.Encode(s.origin+"/#"+code+"."+rm.remote, qr.Medium, 480)
		if err != nil {
			w.WriteHeader(500)
			return
		}
		s.rooms[code] = rm
		send(map[string]any{"code": code, "key": rm.host, "qr": png})
		return
	}
	rm := s.rooms[req.Code]
	if rm == nil {
		w.WriteHeader(404)
		return
	}
	switch r.URL.Path {
	case "/poll":
		if req.Key != rm.host {
			w.WriteHeader(403)
			return
		}
		rm.seen = now
		rm.state = req.state
		command := ""
		if len(rm.pending) > 0 {
			command = rm.pending[0]
			rm.pending = rm.pending[1:]
		}
		send(map[string]string{"command": command})
	case "/watch":
		if rm.state.Title != req.Title {
			w.WriteHeader(409)
			return
		}
		v := rm.state
		if v.Playing {
			v.Position += int64(float64(now.Sub(rm.seen).Milliseconds()) * v.Speed)
		}
		send(v)
	case "/control":
		if req.Key != rm.remote {
			w.WriteHeader(403)
			return
		}
		switch req.Command {
		case "play", "pause", "forward", "rewind":
			if len(rm.pending) >= 6 {
				w.WriteHeader(429)
				return
			}
			rm.pending = append(rm.pending, req.Command)
			send(true)
		default:
			w.WriteHeader(400)
		}
	case "/close":
		if req.Key != rm.host {
			w.WriteHeader(403)
			return
		}
		delete(s.rooms, req.Code)
		send(true)
	default:
		w.WriteHeader(404)
	}
}
func main() {
	origin := strings.TrimSuffix(os.Getenv("STREAMOS_PUBLIC_URL"), "/")
	u, e := url.Parse(origin)
	if e != nil || u.Host == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" ||
		(u.Scheme != "https" && origin != "http://127.0.0.1:8791") {
		log.Fatal("Set STREAMOS_PUBLIC_URL to a dedicated HTTPS origin")
	}
	server := http.Server{Addr: "127.0.0.1:8791", Handler: &relay{rooms: map[string]*room{}, origin: origin}, ReadTimeout: 5 * time.Second, WriteTimeout: 5 * time.Second, IdleTimeout: 20 * time.Second}
	log.Fatal(server.ListenAndServe())
}
