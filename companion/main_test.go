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
	ticket := call("/handoff", `{"title":"a","position":8000}`, 200)["code"].(string)
	request := `{"code":"` + ticket + `","title":"a"}`
	call("/resume", strings.Replace(request, `"a"`, `"b"`, 1), 404)
	if call("/resume", request, 200)["position"] != float64(8000) {
		t.Fatal("wrong position")
	}
	call("/resume", request, 404)
	s.transfers[ticket] = transfer{"a", 8000, time.Now().Add(-time.Second)}
	call("/resume", request, 404)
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

func TestBrowseAndChat(t *testing.T) {
	s := relay{rooms: map[string]*room{"123": {host: "host", remote: "phone", seen: time.Now(), expires: time.Now().Add(time.Hour), state: state{Title: "one"}, titles: []title{{ID: "one", Name: "One"}}}}}
	call := func(path, fields string, status int) string {
		r := httptest.NewRequest("POST", path, strings.NewReader(`{"code":"123",`+fields+"}"))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s got %d", path, w.Code)
		}
		return w.Body.String()
	}
	call("/list", `"key":"other"`, 403)
	if !strings.Contains(call("/list", `"key":"phone"`, 200), "One") {
		t.Fatal("missing film")
	}
	call("/control", `"key":"phone","command":"title:other"`, 400)
	call("/control", `"key":"phone","command":"title:one"`, 200)
	call("/say", `"title":"one","message":"Hello"`, 200)
	data := call("/poll", `"key":"host","title":"one"`, 200)
	if !strings.Contains(data, "title:one") || !strings.Contains(data, "Hello") {
		t.Fatal("missing command or chat")
	}
}
