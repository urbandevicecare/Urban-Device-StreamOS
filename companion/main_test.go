package main

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestRoom(t *testing.T) {
	s := relay{rooms: map[string]*room{}, origin: "https://tv.example"}
	call := func(path, body string, status int) map[string]any {
		r := httptest.NewRequest("POST", path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s got %d", path, w.Code)
		}
		var m map[string]any
		json.Unmarshal(w.Body.Bytes(), &m)
		return m
	}
	created := call("/create", `{"title":"a","position":8000,"speed":1}`, 200)
	code := created["code"].(string)
	rm := s.rooms[code]
	body := `{"code":"` + code + `","title":"a"`
	if created["qr"] == "" || len(code) != 10 {
		t.Fatal("missing pairing data")
	}
	v := call("/watch", body+"}", 200)
	if v["position"] != float64(8000) || v["key"] != nil {
		t.Fatal(v)
	}
	call("/watch", `{"code":"`+code+`","title":"other"}`, 409)
	call("/control", body+`,"command":"play"}`, 403)
	call("/control", body+`,"command":"play","key":"`+rm.remote+`"}`, 200)
	host := body + `,"key":"` + rm.host + `"}`
	if call("/poll", host, 200)["command"] != "play" || call("/poll", host, 200)["command"] != "" {
		t.Fatal("command not consumed")
	}
	rm.seen = time.Now().Add(-time.Minute)
	call("/watch", body+"}", 404)
}
