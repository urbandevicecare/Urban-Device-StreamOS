package metadata

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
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
	IsLocalOrigin     bool
	IsNetflix         bool
	IsNetflixTopRated bool
	Overview          string
	ReleaseDate       string
	AniListID         int
	MALID             int
	TVMazeID          int
	TMDBID            int
	TraktID           int
	IMDBID            string
	TVDBID            int
}

// tmdbAPIBase, tvMazeAPIBase, jikanAPIBase are overridable in unit tests.
var (
	tmdbAPIBase   = "https://api.themoviedb.org/3"
	tvMazeAPIBase = "https://api.tvmaze.com"
	jikanAPIBase  = "https://api.jikan.moe/v4"
)

var htmlTagRe = regexp.MustCompile(`<[^>]+>`)

// EpisodeMetadataResult holds per-episode synopsis, title, thumbnail, and next-up info.
type EpisodeMetadataResult struct {
	EpisodeTitle    string `json:"episodeTitle,omitempty"`
	EpisodeOverview string `json:"episodeOverview,omitempty"`
	ShowOverview    string `json:"showOverview,omitempty"`
	StillURL        string `json:"stillUrl,omitempty"`
	AirDate         string `json:"airDate,omitempty"`
	NextSeason      int    `json:"nextSeason,omitempty"`
	NextEpisode     int    `json:"nextEpisode,omitempty"`
	NextTitle       string `json:"nextTitle,omitempty"`
}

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
	appendMedia := func(list []anilistMedia, prov string, baseScore float64) {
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
				Score:       baseScore - float64(i*2),
				Provider:    prov,
				AniListID:   m.ID,
			})
		}
	}
	appendMedia(parsed.Data.Anime.Media, "anilist:jp", 100)
	appendMedia(parsed.Data.Donghua.Media, "anilist:cn", 94)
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

type tmdbListOpts struct {
	ForcedCat         string
	BaseScore         float64
	ProviderTag       string
	OriginCountry     string
	IsAfrican         bool
	IsLocalOrigin     bool
	IsNetflix         bool
	IsNetflixTopRated bool
}

func fetchTMDBList(
	ctx context.Context,
	endpointURL string,
	opts tmdbListOpts,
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
			ReleaseDate   string   `json:"release_date"`
			FirstAirDate  string   `json:"first_air_date"`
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
		cat := opts.ForcedCat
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
		countryTag := opts.OriginCountry
		if len(r.OriginCountry) > 0 && strings.TrimSpace(r.OriginCountry[0]) != "" {
			code := strings.ToUpper(strings.TrimSpace(r.OriginCountry[0]))
			if opts.OriginCountry == "" || code == "KE" || code == "ZA" || code == "NG" || code == "GH" {
				countryTag = code
			}
		}
		prov := opts.ProviderTag
		if prov == "" {
			prov = "tmdb"
		}
		relDate := strings.TrimSpace(r.ReleaseDate)
		if relDate == "" {
			relDate = strings.TrimSpace(r.FirstAirDate)
		}
		out = append(out, TrendingCandidate{
			Title:             t,
			Category:          cat,
			Origin:            "real",
			PosterURL:         poster,
			BackdropURL:       backdrop,
			Score:             opts.BaseScore - float64(i*2),
			Provider:          prov,
			OriginCountry:     countryTag,
			IsRegionalAfrican: opts.IsAfrican,
			IsLocalOrigin:     opts.IsLocalOrigin,
			IsNetflix:         opts.IsNetflix,
			IsNetflixTopRated: opts.IsNetflixTopRated,
			Overview:          strings.TrimSpace(r.Overview),
			ReleaseDate:       relDate,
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
	return fetchTMDBList(ctx, u, tmdbListOpts{BaseScore: 100})
}

// FetchTMDBAfricanTrending discovers popular & trending series and movies in Kenya (KE) and South Africa (ZA)
// (combining origin productions and local watch_region charts), plus Nigeria/Ghana (NG|GH).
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
		isLocalOrigin bool
	}{
		{
			url:           fmt.Sprintf("%s/discover/tv?api_key=%s&with_origin_country=KE%%7CZA&sort_by=popularity.desc&vote_count.gte=5", tmdbAPIBase, key),
			cat:           "series",
			baseScore:     99,
			originCountry: "KE/ZA",
			isLocalOrigin: true,
		},
		{
			url:           fmt.Sprintf("%s/discover/movie?api_key=%s&with_origin_country=KE%%7CZA&sort_by=popularity.desc&vote_count.gte=5", tmdbAPIBase, key),
			cat:           "movies",
			baseScore:     99,
			originCountry: "KE/ZA",
			isLocalOrigin: true,
		},
		{
			url:           fmt.Sprintf("%s/discover/tv?api_key=%s&watch_region=KE&sort_by=popularity.desc&vote_count.gte=15", tmdbAPIBase, key),
			cat:           "series",
			baseScore:     96,
			originCountry: "KE",
			isLocalOrigin: false,
		},
		{
			url:           fmt.Sprintf("%s/discover/movie?api_key=%s&watch_region=KE&sort_by=popularity.desc&vote_count.gte=15", tmdbAPIBase, key),
			cat:           "movies",
			baseScore:     96,
			originCountry: "KE",
			isLocalOrigin: false,
		},
		{
			url:           fmt.Sprintf("%s/discover/tv?api_key=%s&watch_region=ZA&sort_by=popularity.desc&vote_count.gte=15", tmdbAPIBase, key),
			cat:           "series",
			baseScore:     95,
			originCountry: "ZA",
			isLocalOrigin: false,
		},
		{
			url:           fmt.Sprintf("%s/discover/movie?api_key=%s&watch_region=ZA&sort_by=popularity.desc&vote_count.gte=15", tmdbAPIBase, key),
			cat:           "movies",
			baseScore:     95,
			originCountry: "ZA",
			isLocalOrigin: false,
		},
		{
			url:           fmt.Sprintf("%s/discover/tv?api_key=%s&with_origin_country=NG%%7CGH&sort_by=popularity.desc&vote_count.gte=3", tmdbAPIBase, key),
			cat:           "series",
			baseScore:     92,
			originCountry: "Africa",
			isLocalOrigin: true,
		},
		{
			url:           fmt.Sprintf("%s/discover/movie?api_key=%s&with_origin_country=NG%%7CGH&sort_by=popularity.desc&vote_count.gte=3", tmdbAPIBase, key),
			cat:           "movies",
			baseScore:     92,
			originCountry: "Africa",
			isLocalOrigin: true,
		},
	}

	dedup := make(map[string]TrendingCandidate)
	for _, spec := range specs {
		list, err := fetchTMDBList(ctx, spec.url, tmdbListOpts{
			ForcedCat:     spec.cat,
			BaseScore:     spec.baseScore,
			OriginCountry: spec.originCountry,
			IsAfrican:     true,
			IsLocalOrigin: spec.isLocalOrigin,
		})
		if err != nil {
			continue
		}
		for _, cand := range list {
			k := cand.Category + ":" + NormalizeTitle(cand.Title)
			if existing, ok := dedup[k]; !ok {
				dedup[k] = cand
			} else {
				dedup[k] = MergeTrendingCandidate(existing, cand)
			}
		}
	}
	out := make([]TrendingCandidate, 0, len(dedup))
	for _, c := range dedup {
		out = append(out, c)
	}
	return out, nil
}

// FetchTMDBNetflix discovers Netflix popular rankings (KE + US watch provider 8)
// and Netflix top-rated Originals/catalog movies & series via TMDB.
func FetchTMDBNetflix(ctx context.Context, apiKey string) ([]TrendingCandidate, error) {
	key := strings.TrimSpace(apiKey)
	if key == "" {
		return nil, nil
	}
	specs := []struct {
		url      string
		cat      string
		score    float64
		topRated bool
	}{
		{
			url:      fmt.Sprintf("%s/discover/tv?api_key=%s&with_watch_providers=8&watch_region=KE&sort_by=popularity.desc&vote_count.gte=20", tmdbAPIBase, key),
			cat:      "series",
			score:    97,
			topRated: false,
		},
		{
			url:      fmt.Sprintf("%s/discover/movie?api_key=%s&with_watch_providers=8&watch_region=KE&sort_by=popularity.desc&vote_count.gte=20", tmdbAPIBase, key),
			cat:      "movies",
			score:    97,
			topRated: false,
		},
		{
			url:      fmt.Sprintf("%s/discover/tv?api_key=%s&with_watch_providers=8&watch_region=US&sort_by=popularity.desc&vote_count.gte=30", tmdbAPIBase, key),
			cat:      "series",
			score:    96,
			topRated: false,
		},
		{
			url:      fmt.Sprintf("%s/discover/movie?api_key=%s&with_watch_providers=8&watch_region=US&sort_by=popularity.desc&vote_count.gte=30", tmdbAPIBase, key),
			cat:      "movies",
			score:    96,
			topRated: false,
		},
		{
			url:      fmt.Sprintf("%s/discover/tv?api_key=%s&with_networks=213&sort_by=vote_average.desc&vote_count.gte=250", tmdbAPIBase, key),
			cat:      "series",
			score:    95,
			topRated: true,
		},
		{
			url:      fmt.Sprintf("%s/discover/movie?api_key=%s&with_watch_providers=8&watch_region=US&sort_by=vote_average.desc&vote_count.gte=300", tmdbAPIBase, key),
			cat:      "movies",
			score:    95,
			topRated: true,
		},
	}

	dedup := make(map[string]TrendingCandidate)
	for _, spec := range specs {
		list, err := fetchTMDBList(ctx, spec.url, tmdbListOpts{
			ForcedCat:         spec.cat,
			BaseScore:         spec.score,
			ProviderTag:       "tmdb:netflix",
			IsNetflix:         true,
			IsNetflixTopRated: spec.topRated,
		})
		if err != nil {
			continue
		}
		for _, cand := range list {
			k := cand.Category + ":" + NormalizeTitle(cand.Title)
			if existing, ok := dedup[k]; !ok {
				dedup[k] = cand
			} else {
				dedup[k] = MergeTrendingCandidate(existing, cand)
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

func stripSimpleHTML(raw string) string {
	cleaned := htmlTagRe.ReplaceAllString(raw, " ")
	cleaned = strings.NewReplacer("&amp;", "&", "&lt;", "<", "&gt;", ">", "&quot;", `"`, "&#039;", "'", "&apos;", "'", "\u00a0", " ").Replace(cleaned)
	return strings.Join(strings.Fields(cleaned), " ")
}

// ResolveTMDBID looks up a TMDB show or movie ID by title and optional year.
func ResolveTMDBID(ctx context.Context, apiKey, format, title string, year int) (int, error) {
	if strings.TrimSpace(apiKey) == "" || strings.TrimSpace(title) == "" || IsSyntheticPlaceholderTitle(title) {
		return 0, nil
	}
	kind := "tv"
	if format == "movie" {
		kind = "movie"
	}
	u := fmt.Sprintf("%s/search/%s?api_key=%s&query=%s", tmdbAPIBase, kind, url.QueryEscape(strings.TrimSpace(apiKey)), url.QueryEscape(strings.TrimSpace(title)))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return 0, err
	}
	resp, err := metaHTTP.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 0, fmt.Errorf("tmdb search status %d", resp.StatusCode)
	}
	var payload struct {
		Results []struct {
			ID           int    `json:"id"`
			Name         string `json:"name"`
			Title        string `json:"title"`
			FirstAirDate string `json:"first_air_date"`
			ReleaseDate  string `json:"release_date"`
		} `json:"results"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return 0, err
	}
	targetNorm := NormalizeTitle(title)
	yearStr := fmt.Sprintf("%d", year)
	yearLooseID := 0
	closeID := 0
	for _, r := range payload.Results {
		if r.ID <= 0 {
			continue
		}
		candTitle := r.Name
		if candTitle == "" {
			candTitle = r.Title
		}
		dateStr := r.FirstAirDate
		if dateStr == "" {
			dateStr = r.ReleaseDate
		}
		if NormalizeTitle(candTitle) == targetNorm {
			if year <= 0 || strings.HasPrefix(dateStr, yearStr) {
				return r.ID, nil
			}
		}
		if TitlesCloselyMatch(title, candTitle) {
			if (year <= 0 || dateStr == "" || strings.HasPrefix(dateStr, yearStr)) && yearLooseID == 0 {
				yearLooseID = r.ID
			}
			if closeID == 0 {
				closeID = r.ID
			}
		}
	}
	if yearLooseID > 0 {
		return yearLooseID, nil
	}
	return closeID, nil
}

// FetchTMDBSeasonEpisodes fetches all episode titles, synopses, and stills for a season in one TMDB request.
func FetchTMDBSeasonEpisodes(ctx context.Context, apiKey string, tmdbID, season int) (map[int]EpisodeMetadataResult, error) {
	if strings.TrimSpace(apiKey) == "" || tmdbID <= 0 || season <= 0 {
		return nil, nil
	}
	u := fmt.Sprintf("%s/tv/%d/season/%d?api_key=%s", tmdbAPIBase, tmdbID, season, url.QueryEscape(strings.TrimSpace(apiKey)))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	resp, err := metaHTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("tmdb season status %d", resp.StatusCode)
	}
	var payload struct {
		Episodes []struct {
			EpisodeNumber int    `json:"episode_number"`
			Name          string `json:"name"`
			Overview      string `json:"overview"`
			StillPath     string `json:"still_path"`
			AirDate       string `json:"air_date"`
		} `json:"episodes"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, err
	}
	out := make(map[int]EpisodeMetadataResult, len(payload.Episodes))
	for _, ep := range payload.Episodes {
		if ep.EpisodeNumber <= 0 {
			continue
		}
		still := ""
		if ep.StillPath != "" {
			still = "https://image.tmdb.org/t/p/w780" + ep.StillPath
		}
		out[ep.EpisodeNumber] = EpisodeMetadataResult{
			EpisodeTitle:    strings.TrimSpace(ep.Name),
			EpisodeOverview: strings.TrimSpace(ep.Overview),
			StillURL:        still,
			AirDate:         strings.TrimSpace(ep.AirDate),
		}
	}
	for epNum, cur := range out {
		if nxt, ok := out[epNum+1]; ok {
			cur.NextSeason = season
			cur.NextEpisode = epNum + 1
			cur.NextTitle = nxt.EpisodeTitle
			out[epNum] = cur
		}
	}
	return out, nil
}

// FetchTVMazeEpisodeDetails fetches a single episode summary/image from TVMaze by show ID or title search.
func FetchTVMazeEpisodeDetails(ctx context.Context, tvMazeID int, title string, season, episode int) (*EpisodeMetadataResult, int, error) {
	if season <= 0 || episode <= 0 {
		return nil, tvMazeID, nil
	}
	if tvMazeID <= 0 && strings.TrimSpace(title) != "" {
		su := fmt.Sprintf("%s/singlesearch/shows?q=%s", tvMazeAPIBase, url.QueryEscape(strings.TrimSpace(title)))
		sReq, err := http.NewRequestWithContext(ctx, http.MethodGet, su, nil)
		if err == nil {
			if sResp, doErr := metaHTTP.Do(sReq); doErr == nil {
				if sResp.StatusCode == http.StatusOK {
					var show struct {
						ID int `json:"id"`
					}
					if json.NewDecoder(sResp.Body).Decode(&show) == nil && show.ID > 0 {
						tvMazeID = show.ID
					}
				}
				sResp.Body.Close()
			}
		}
	}
	if tvMazeID <= 0 {
		return nil, 0, nil
	}
	u := fmt.Sprintf("%s/shows/%d/episodebynumber?season=%d&number=%d", tvMazeAPIBase, tvMazeID, season, episode)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, tvMazeID, err
	}
	resp, err := metaHTTP.Do(req)
	if err != nil {
		return nil, tvMazeID, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, tvMazeID, fmt.Errorf("tvmaze episode status %d", resp.StatusCode)
	}
	var ep struct {
		Name    string `json:"name"`
		Airdate string `json:"airdate"`
		Summary string `json:"summary"`
		Image   *struct {
			Original string `json:"original"`
			Medium   string `json:"medium"`
		} `json:"image"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&ep); err != nil {
		return nil, tvMazeID, err
	}
	still := ""
	if ep.Image != nil {
		still = ep.Image.Original
		if still == "" {
			still = ep.Image.Medium
		}
	}
	return &EpisodeMetadataResult{
		EpisodeTitle:    strings.TrimSpace(ep.Name),
		EpisodeOverview: stripSimpleHTML(ep.Summary),
		StillURL:        still,
		AirDate:         strings.TrimSpace(ep.Airdate),
	}, tvMazeID, nil
}

// FetchJikanEpisodeDetails fetches an anime episode synopsis and title via Jikan/MAL.
func FetchJikanEpisodeDetails(ctx context.Context, malID, episode int) (*EpisodeMetadataResult, error) {
	if malID <= 0 || episode <= 0 {
		return nil, nil
	}
	u := fmt.Sprintf("%s/anime/%d/episodes/%d", jikanAPIBase, malID, episode)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	resp, err := metaHTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("jikan episode status %d", resp.StatusCode)
	}
	var payload struct {
		Data struct {
			Title    string `json:"title"`
			Synopsis string `json:"synopsis"`
			Aired    string `json:"aired"`
		} `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, err
	}
	return &EpisodeMetadataResult{
		EpisodeTitle:    strings.TrimSpace(payload.Data.Title),
		EpisodeOverview: strings.TrimSpace(payload.Data.Synopsis),
		AirDate:         strings.TrimSpace(payload.Data.Aired),
	}, nil
}
