package metadata

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"
)

type TrendingCandidate struct {
	Title             string
	AltTitle          string
	Category          string // anime | series | movies
	Origin            string // anime | real
	PosterURL         string
	BackdropURL       string
	Score             float64
	Provider          string
	OriginCountry     string
	IsRegionalAfrican bool
	Overview          string
	AniListID         int
	MALID             int
	TVMazeID          int
	TMDBID            int
	TraktID           int
	IMDBID            string
	TVDBID            int
}

// tmdbAPIBase is overridable in unit tests.
var tmdbAPIBase = "https://api.themoviedb.org/3"

type TVMazeShowEPG struct {
	ShowName string
	AirTime  string
	Summary  string
	Poster   string
	Network  string
}

var metaHTTP = &http.Client{Timeout: 8 * time.Second}

func FetchAniListTrending(ctx context.Context) ([]TrendingCandidate, error) {
	query := `query {
		anime: Page(page: 1, perPage: 15) {
			media(type: ANIME, sort: TRENDING_DESC, countryOfOrigin: JP) {
				id
				title { romaji english }
				coverImage { large }
				bannerImage
				trending
			}
		}
		donghua: Page(page: 1, perPage: 12) {
			media(type: ANIME, sort: TRENDING_DESC, countryOfOrigin: CN) {
				id
				title { romaji english }
				coverImage { large }
				bannerImage
				trending
			}
		}
	}`
	body, _ := json.Marshal(map[string]any{"query": query})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://graphql.anilist.co", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")

	resp, err := metaHTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("anilist status %d", resp.StatusCode)
	}

	var parsed struct {
		Data struct {
			Anime   struct{ Media []anilistMedia } `json:"anime"`
			Donghua struct{ Media []anilistMedia } `json:"donghua"`
		} `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		return nil, err
	}

	var out []TrendingCandidate
	appendMedia := func(list []anilistMedia, prov string) {
		for i, m := range list {
			t := m.Title.English
			if t == "" {
				t = m.Title.Romaji
			}
			if t == "" {
				continue
			}
			out = append(out, TrendingCandidate{
				Title:       t,
				AltTitle:    m.Title.Romaji,
				Category:    "anime",
				Origin:      "anime",
				PosterURL:   m.CoverImage.Large,
				BackdropURL: m.BannerImage,
				Score:       float64(100 - i*2),
				Provider:    prov,
				AniListID:   m.ID,
			})
		}
	}
	appendMedia(parsed.Data.Anime.Media, "anilist:jp")
	appendMedia(parsed.Data.Donghua.Media, "anilist:cn")
	return out, nil
}

type anilistMedia struct {
	ID    int `json:"id"`
	Title struct {
		Romaji  string `json:"romaji"`
		English string `json:"english"`
	} `json:"title"`
	CoverImage struct {
		Large string `json:"large"`
	} `json:"coverImage"`
	BannerImage string `json:"bannerImage"`
}

func FetchJikanTopAnime(ctx context.Context) ([]TrendingCandidate, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.jikan.moe/v4/top/anime?filter=airing&limit=15", nil)
	if err != nil {
		return nil, err
	}
	resp, err := metaHTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("jikan status %d", resp.StatusCode)
	}

	var parsed struct {
		Data []struct {
			MalID        int    `json:"mal_id"`
			Title        string `json:"title"`
			TitleEnglish string `json:"title_english"`
			Images       struct {
				JPG struct {
					LargeImageURL string `json:"large_image_url"`
				} `json:"jpg"`
			} `json:"images"`
		} `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		return nil, err
	}

	var out []TrendingCandidate
	for i, d := range parsed.Data {
		title := d.TitleEnglish
		if title == "" {
			title = d.Title
		}
		if title == "" {
			continue
		}
		out = append(out, TrendingCandidate{
			Title:     title,
			AltTitle:  d.Title,
			Category:  "anime",
			Origin:    "anime",
			PosterURL: d.Images.JPG.LargeImageURL,
			Score:     float64(98 - i*2),
			Provider:  "jikan",
			MALID:     d.MalID,
		})
	}
	return out, nil
}

func FetchTVMazePopular(ctx context.Context) ([]TrendingCandidate, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.tvmaze.com/shows?page=0", nil)
	if err != nil {
		return nil, err
	}
	resp, err := metaHTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("tvmaze status %d", resp.StatusCode)
	}
	var shows []struct {
		ID     int    `json:"id"`
		Name   string `json:"name"`
		Weight int    `json:"weight"`
		Image  *struct {
			Medium   string `json:"medium"`
			Original string `json:"original"`
		} `json:"image"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&shows); err != nil {
		return nil, err
	}
	var out []TrendingCandidate
	for _, s := range shows {
		if s.Weight < 90 || s.Name == "" {
			continue
		}
		poster := ""
		if s.Image != nil {
			poster = s.Image.Original
			if poster == "" {
				poster = s.Image.Medium
			}
		}
		out = append(out, TrendingCandidate{
			Title:     s.Name,
			Category:  "series",
			Origin:    "real",
			PosterURL: poster,
			Score:     float64(s.Weight),
			Provider:  "tvmaze",
			TVMazeID:  s.ID,
		})
		if len(out) >= 25 {
			break
		}
	}
	return out, nil
}

func FetchTVMazeSchedule(ctx context.Context) ([]TVMazeShowEPG, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.tvmaze.com/schedule?country=US", nil)
	if err != nil {
		return nil, err
	}
	resp, err := metaHTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("tvmaze schedule status %d", resp.StatusCode)
	}
	var entries []struct {
		Name    string `json:"name"`
		Airtime string `json:"airtime"`
		Summary string `json:"summary"`
		Show    struct {
			Name    string `json:"name"`
			Network *struct {
				Name string `json:"name"`
			} `json:"network"`
			Image *struct {
				Medium string `json:"medium"`
			} `json:"image"`
		} `json:"show"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&entries); err != nil {
		return nil, err
	}
	var out []TVMazeShowEPG
	for _, e := range entries {
		if e.Show.Name == "" {
			continue
		}
		netName := "Broadcast TV"
		if e.Show.Network != nil && e.Show.Network.Name != "" {
			netName = e.Show.Network.Name
		}
		poster := ""
		if e.Show.Image != nil {
			poster = e.Show.Image.Medium
		}
		out = append(out, TVMazeShowEPG{
			ShowName: e.Show.Name,
			AirTime:  e.Airtime,
			Summary:  strings.TrimSpace(e.Name),
			Poster:   poster,
			Network:  netName,
		})
		if len(out) >= 20 {
			break
		}
	}
	return out, nil
}

func fetchTMDBList(
	ctx context.Context,
	endpointURL string,
	forcedCat string,
	baseScore float64,
	originCountry string,
	isAfrican bool,
) ([]TrendingCandidate, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpointURL, nil)
	if err != nil {
		return nil, err
	}
	resp, err := metaHTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("tmdb status %d", resp.StatusCode)
	}
	var parsed struct {
		Results []struct {
			ID            int      `json:"id"`
			Title         string   `json:"title"`
			Name          string   `json:"name"`
			MediaType     string   `json:"media_type"`
			PosterPath    string   `json:"poster_path"`
			BackdropPath  string   `json:"backdrop_path"`
			Overview      string   `json:"overview"`
			OriginCountry []string `json:"origin_country"`
			Popularity    float64  `json:"popularity"`
		} `json:"results"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		return nil, err
	}
	var out []TrendingCandidate
	for i, r := range parsed.Results {
		t := r.Title
		if t == "" {
			t = r.Name
		}
		if t == "" {
			continue
		}
		cat := forcedCat
		if cat == "" {
			cat = "series"
			if r.MediaType == "movie" {
				cat = "movies"
			}
		}
		poster := ""
		if r.PosterPath != "" {
			poster = "https://image.tmdb.org/t/p/w500" + r.PosterPath
		}
		backdrop := ""
		if r.BackdropPath != "" {
			backdrop = "https://image.tmdb.org/t/p/w1280" + r.BackdropPath
		}
		countryTag := originCountry
		if len(r.OriginCountry) > 0 && strings.TrimSpace(r.OriginCountry[0]) != "" {
			countryTag = strings.ToUpper(strings.TrimSpace(r.OriginCountry[0]))
		}
		out = append(out, TrendingCandidate{
			Title:             t,
			Category:          cat,
			Origin:            "real",
			PosterURL:         poster,
			BackdropURL:       backdrop,
			Score:             baseScore - float64(i*2),
			Provider:          "tmdb",
			OriginCountry:     countryTag,
			IsRegionalAfrican: isAfrican,
			Overview:          strings.TrimSpace(r.Overview),
			TMDBID:            r.ID,
		})
	}
	return out, nil
}

func FetchTMDBTrending(ctx context.Context, apiKey string) ([]TrendingCandidate, error) {
	if strings.TrimSpace(apiKey) == "" {
		return nil, nil
	}
	u := fmt.Sprintf("%s/trending/all/week?api_key=%s", tmdbAPIBase, strings.TrimSpace(apiKey))
	return fetchTMDBList(ctx, u, "", 100, "", false)
}

// FetchTMDBAfricanTrending discovers popular & trending African series and movies,
// prioritizing Kenya (KE) and South Africa (ZA) followed by Nigeria/Ghana (NG|GH).
func FetchTMDBAfricanTrending(ctx context.Context, apiKey string) ([]TrendingCandidate, error) {
	key := strings.TrimSpace(apiKey)
	if key == "" {
		return nil, nil
	}
	specs := []struct {
		url           string
		cat           string
		baseScore     float64
		originCountry string
	}{
		{
			url:           fmt.Sprintf("%s/discover/tv?api_key=%s&with_origin_country=KE%%7CZA&sort_by=popularity.desc&vote_count.gte=1", tmdbAPIBase, key),
			cat:           "series",
			baseScore:     98,
			originCountry: "KE/ZA",
		},
		{
			url:           fmt.Sprintf("%s/discover/movie?api_key=%s&with_origin_country=KE%%7CZA&sort_by=popularity.desc&vote_count.gte=1", tmdbAPIBase, key),
			cat:           "movies",
			baseScore:     98,
			originCountry: "KE/ZA",
		},
		{
			url:           fmt.Sprintf("%s/discover/tv?api_key=%s&with_origin_country=NG%%7CGH&sort_by=popularity.desc&vote_count.gte=2", tmdbAPIBase, key),
			cat:           "series",
			baseScore:     93,
			originCountry: "Africa",
		},
		{
			url:           fmt.Sprintf("%s/discover/movie?api_key=%s&with_origin_country=NG%%7CGH&sort_by=popularity.desc&vote_count.gte=2", tmdbAPIBase, key),
			cat:           "movies",
			baseScore:     93,
			originCountry: "Africa",
		},
	}

	dedup := make(map[string]TrendingCandidate)
	for _, spec := range specs {
		list, err := fetchTMDBList(ctx, spec.url, spec.cat, spec.baseScore, spec.originCountry, true)
		if err != nil {
			continue
		}
		for _, cand := range list {
			k := cand.Category + ":" + NormalizeTitle(cand.Title)
			if existing, ok := dedup[k]; !ok || cand.Score > existing.Score {
				dedup[k] = cand
			}
		}
	}
	out := make([]TrendingCandidate, 0, len(dedup))
	for _, c := range dedup {
		out = append(out, c)
	}
	return out, nil
}

// FetchTMDBArtworkByID fetches poster, backdrop, and overview from TMDB using a resolved tmdb_id.
func FetchTMDBArtworkByID(ctx context.Context, apiKey, format string, tmdbID int) (string, string, string, error) {
	if strings.TrimSpace(apiKey) == "" || tmdbID <= 0 {
		return "", "", "", nil
	}
	kind := "tv"
	if format == "movie" {
		kind = "movie"
	}
	u := fmt.Sprintf("%s/%s/%d?api_key=%s", tmdbAPIBase, kind, tmdbID, strings.TrimSpace(apiKey))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return "", "", "", err
	}
	resp, err := metaHTTP.Do(req)
	if err != nil {
		return "", "", "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", "", "", fmt.Errorf("tmdb status %d", resp.StatusCode)
	}
	var raw struct {
		PosterPath   string `json:"poster_path"`
		BackdropPath string `json:"backdrop_path"`
		Overview     string `json:"overview"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&raw); err != nil {
		return "", "", "", err
	}
	poster, backdrop := "", ""
	if raw.PosterPath != "" {
		poster = "https://image.tmdb.org/t/p/w500" + raw.PosterPath
	}
	if raw.BackdropPath != "" {
		backdrop = "https://image.tmdb.org/t/p/w1280" + raw.BackdropPath
	}
	return poster, backdrop, strings.TrimSpace(raw.Overview), nil
}
