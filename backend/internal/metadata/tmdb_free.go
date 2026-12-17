package metadata

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type TMDBSeasonSummary struct {
	SeasonNumber int    `json:"seasonNumber"`
	Name         string `json:"name"`
	Overview     string `json:"overview,omitempty"`
	EpisodeCount int    `json:"episodeCount"`
	AirDate      string `json:"airDate,omitempty"`
	PosterURL    string `json:"posterUrl,omitempty"`
}

type TMDBMediaDetails struct {
	TMDBID         int                 `json:"tmdbId"`
	Format         string              `json:"format"` // movie | series
	Title          string              `json:"title"`
	Overview       string              `json:"overview"`
	PosterURL      string              `json:"posterUrl"`
	BackdropURL    string              `json:"backdropUrl"`
	Year           int                 `json:"year"`
	ReleaseDate    string              `json:"releaseDate,omitempty"`
	RuntimeMinutes int                 `json:"runtimeMinutes,omitempty"`
	Rating         string              `json:"rating"`
	Genres         []string            `json:"genres"`
	Studio         string              `json:"studio,omitempty"`
	OriginCountry  string              `json:"originCountry,omitempty"`
	Seasons        []TMDBSeasonSummary `json:"seasons,omitempty"`
}

var tmdbMovieGenreNames = map[int]string{
	28:    "Action",
	12:    "Adventure",
	16:    "Animation",
	35:    "Comedy",
	80:    "Crime",
	99:    "Documentary",
	18:    "Drama",
	10751: "Family",
	14:    "Fantasy",
	36:    "History",
	27:    "Horror",
	10402: "Music",
	9648:  "Mystery",
	10749: "Romance",
	878:   "Sci-Fi",
	10770: "TV Movie",
	53:    "Thriller",
	10752: "War",
	37:    "Western",
}

var tmdbTVGenreNames = map[int]string{
	10759: "Action & Adventure",
	16:    "Animation",
	35:    "Comedy",
	80:    "Crime",
	99:    "Documentary",
	18:    "Drama",
	10751: "Family",
	10762: "Kids",
	9648:  "Mystery",
	10763: "News",
	10764: "Reality",
	10765: "Sci-Fi & Fantasy",
	10766: "Soap",
	10767: "Talk",
	10768: "War & Politics",
	37:    "Western",
}

func mapTMDBGenreIDs(ids []int, format string) []string {
	m := tmdbTVGenreNames
	if format == "movie" {
		m = tmdbMovieGenreNames
	}
	var out []string
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		name := m[id]
		if name == "" {
			if format == "movie" {
				name = tmdbTVGenreNames[id]
			} else {
				name = tmdbMovieGenreNames[id]
			}
		}
		if name != "" && !seen[name] {
			seen[name] = true
			out = append(out, name)
		}
	}
	if len(out) == 0 {
		if format == "movie" {
			return []string{"Action", "Thriller"}
		}
		return []string{"Drama", "Series"}
	}
	return out
}

func parseYearPrefix(dateStr string) int {
	dateStr = strings.TrimSpace(dateStr)
	if len(dateStr) < 4 {
		return 0
	}
	y, err := strconv.Atoi(dateStr[:4])
	if err != nil || y < 1900 {
		return 0
	}
	return y
}

// FetchTMDBDetails retrieves full metadata, genres, runtime, and season list for a TMDB movie or TV series.
func FetchTMDBDetails(ctx context.Context, apiKey, format string, tmdbID int) (*TMDBMediaDetails, error) {
	key := strings.TrimSpace(apiKey)
	if key == "" || tmdbID <= 0 {
		return nil, fmt.Errorf("missing tmdb credentials or id")
	}
	kind := "tv"
	normFormat := "series"
	if strings.EqualFold(format, "movie") || strings.EqualFold(format, "movies") {
		kind = "movie"
		normFormat = "movie"
	}
	u := fmt.Sprintf("%s/%s/%d?api_key=%s", tmdbAPIBase, kind, tmdbID, url.QueryEscape(key))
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
		return nil, fmt.Errorf("tmdb details status %d", resp.StatusCode)
	}

	var raw struct {
		ID             int      `json:"id"`
		Title          string   `json:"title"`
		Name           string   `json:"name"`
		Overview       string   `json:"overview"`
		PosterPath     string   `json:"poster_path"`
		BackdropPath   string   `json:"backdrop_path"`
		ReleaseDate    string   `json:"release_date"`
		FirstAirDate   string   `json:"first_air_date"`
		Runtime        int      `json:"runtime"`
		EpisodeRunTime []int    `json:"episode_run_time"`
		VoteAverage    float64  `json:"vote_average"`
		OriginCountry  []string `json:"origin_country"`
		Genres         []struct {
			Name string `json:"name"`
		} `json:"genres"`
		ProductionCompanies []struct {
			Name string `json:"name"`
		} `json:"production_companies"`
		Networks []struct {
			Name string `json:"name"`
		} `json:"networks"`
		Seasons []struct {
			SeasonNumber int    `json:"season_number"`
			Name         string `json:"name"`
			Overview     string `json:"overview"`
			EpisodeCount int    `json:"episode_count"`
			AirDate      string `json:"air_date"`
			PosterPath   string `json:"poster_path"`
		} `json:"seasons"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&raw); err != nil {
		return nil, err
	}

	title := strings.TrimSpace(raw.Title)
	if title == "" {
		title = strings.TrimSpace(raw.Name)
	}
	if title == "" {
		return nil, fmt.Errorf("tmdb empty title for %s %d", kind, tmdbID)
	}
	releaseDate := strings.TrimSpace(raw.ReleaseDate)
	if releaseDate == "" {
		releaseDate = strings.TrimSpace(raw.FirstAirDate)
	}
	year := parseYearPrefix(raw.ReleaseDate)
	if year == 0 {
		year = parseYearPrefix(raw.FirstAirDate)
	}
	runtimeMin := raw.Runtime
	if runtimeMin <= 0 && len(raw.EpisodeRunTime) > 0 {
		runtimeMin = raw.EpisodeRunTime[0]
	}
	rating := "HD"
	if raw.VoteAverage > 0 {
		rating = fmt.Sprintf("TMDB %.1f", raw.VoteAverage)
	}
	genres := make([]string, 0, len(raw.Genres))
	for _, g := range raw.Genres {
		if name := strings.TrimSpace(g.Name); name != "" {
			genres = append(genres, name)
		}
	}
	if len(genres) == 0 {
		if normFormat == "movie" {
			genres = []string{"Movie", "Featured"}
		} else {
			genres = []string{"Series", "Drama"}
		}
	}
	studio := ""
	if len(raw.Networks) > 0 {
		studio = strings.TrimSpace(raw.Networks[0].Name)
	}
	if studio == "" && len(raw.ProductionCompanies) > 0 {
		studio = strings.TrimSpace(raw.ProductionCompanies[0].Name)
	}
	if studio == "" {
		studio = "CineHD"
	}

	poster := ""
	if raw.PosterPath != "" {
		poster = "https://image.tmdb.org/t/p/w500" + raw.PosterPath
	}
	backdrop := ""
	if raw.BackdropPath != "" {
		backdrop = "https://image.tmdb.org/t/p/w1280" + raw.BackdropPath
	} else {
		backdrop = poster
	}
	originCountry := ""
	if len(raw.OriginCountry) > 0 {
		originCountry = strings.ToUpper(strings.TrimSpace(raw.OriginCountry[0]))
	}

	var seasons []TMDBSeasonSummary
	if normFormat == "series" {
		for _, s := range raw.Seasons {
			if s.SeasonNumber <= 0 || s.EpisodeCount <= 0 {
				continue
			}
			sPoster := ""
			if s.PosterPath != "" {
				sPoster = "https://image.tmdb.org/t/p/w500" + s.PosterPath
			}
			sName := strings.TrimSpace(s.Name)
			if sName == "" {
				sName = fmt.Sprintf("Season %d", s.SeasonNumber)
			}
			seasons = append(seasons, TMDBSeasonSummary{
				SeasonNumber: s.SeasonNumber,
				Name:         sName,
				Overview:     strings.TrimSpace(s.Overview),
				EpisodeCount: s.EpisodeCount,
				AirDate:      strings.TrimSpace(s.AirDate),
				PosterURL:    sPoster,
			})
		}
	}

	return &TMDBMediaDetails{
		TMDBID:         raw.ID,
		Format:         normFormat,
		Title:          title,
		Overview:       strings.TrimSpace(raw.Overview),
		PosterURL:      poster,
		BackdropURL:    backdrop,
		Year:           year,
		ReleaseDate:    releaseDate,
		RuntimeMinutes: runtimeMin,
		Rating:         rating,
		Genres:         genres,
		Studio:         studio,
		OriginCountry:  originCountry,
		Seasons:        seasons,
	}, nil
}

type TMDBPagedResult struct {
	Items        []TMDBMediaDetails `json:"items"`
	Page         int                `json:"page"`
	TotalPages   int                `json:"totalPages"`
	TotalResults int                `json:"totalResults"`
}

func decodeTMDBListResponse(resp *http.Response, forcedFormat string) (items []TMDBMediaDetails, totalPages int, totalResults int, err error) {
	var payload struct {
		TotalPages   int `json:"total_pages"`
		TotalResults int `json:"total_results"`
		Results      []struct {
			ID            int      `json:"id"`
			MediaType     string   `json:"media_type"`
			Title         string   `json:"title"`
			Name          string   `json:"name"`
			Overview      string   `json:"overview"`
			PosterPath    string   `json:"poster_path"`
			BackdropPath  string   `json:"backdrop_path"`
			ReleaseDate   string   `json:"release_date"`
			FirstAirDate  string   `json:"first_air_date"`
			VoteAverage   float64  `json:"vote_average"`
			GenreIDs      []int    `json:"genre_ids"`
			OriginCountry []string `json:"origin_country"`
		} `json:"results"`
	}
	if err = json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, 0, 0, err
	}
	for _, r := range payload.Results {
		if r.ID <= 0 {
			continue
		}
		mt := r.MediaType
		if mt == "" {
			mt = forcedFormat
		}
		if mt != "movie" && mt != "tv" {
			continue
		}
		normFmt := "series"
		if mt == "movie" {
			normFmt = "movie"
		}
		title := strings.TrimSpace(r.Title)
		if title == "" {
			title = strings.TrimSpace(r.Name)
		}
		if title == "" || IsSyntheticPlaceholderTitle(title) {
			continue
		}
		poster := ""
		if r.PosterPath != "" {
			poster = "https://image.tmdb.org/t/p/w500" + r.PosterPath
		}
		backdrop := ""
		if r.BackdropPath != "" {
			backdrop = "https://image.tmdb.org/t/p/w1280" + r.BackdropPath
		} else {
			backdrop = poster
		}
		releaseDate := strings.TrimSpace(r.ReleaseDate)
		if releaseDate == "" {
			releaseDate = strings.TrimSpace(r.FirstAirDate)
		}
		year := parseYearPrefix(r.ReleaseDate)
		if year == 0 {
			year = parseYearPrefix(r.FirstAirDate)
		}
		rating := "HD"
		if r.VoteAverage > 0 {
			rating = fmt.Sprintf("TMDB %.1f", r.VoteAverage)
		}
		originCountry := ""
		if len(r.OriginCountry) > 0 {
			originCountry = strings.ToUpper(strings.TrimSpace(r.OriginCountry[0]))
		}
		items = append(items, TMDBMediaDetails{
			TMDBID:        r.ID,
			Format:        normFmt,
			Title:         title,
			Overview:      strings.TrimSpace(r.Overview),
			PosterURL:     poster,
			BackdropURL:   backdrop,
			Year:          year,
			ReleaseDate:   releaseDate,
			Rating:        rating,
			Genres:        mapTMDBGenreIDs(r.GenreIDs, normFmt),
			Studio:        "CineHD",
			OriginCountry: originCountry,
		})
	}
	return items, payload.TotalPages, payload.TotalResults, nil
}

// SearchTMDBCatalogPaged searches TMDB movies and/or TV series in paginated batches of up to 2 TMDB pages.
func SearchTMDBCatalogPaged(ctx context.Context, apiKey, query, formatFilter string, page, limit int) (TMDBPagedResult, error) {
	key := strings.TrimSpace(apiKey)
	q := strings.TrimSpace(query)
	if key == "" || q == "" {
		return TMDBPagedResult{}, nil
	}
	if page <= 0 {
		page = 1
	}
	if limit <= 0 || limit > 40 {
		limit = 40
	}
	endpoint := "multi"
	forcedFormat := "tv"
	switch strings.ToLower(strings.TrimSpace(formatFilter)) {
	case "movie", "movies":
		endpoint = "movie"
		forcedFormat = "movie"
	case "series", "tv":
		endpoint = "tv"
		forcedFormat = "tv"
	}

	const pagesPerBatch = 2
	startTMDBPage := (page-1)*pagesPerBatch + 1
	var out []TMDBMediaDetails
	seen := make(map[string]bool, limit)
	rawTotalPages := 1
	rawTotalResults := 0

	for offset := 0; offset < pagesPerBatch && len(out) < limit; offset++ {
		tmdbPage := startTMDBPage + offset
		if offset > 0 && tmdbPage > rawTotalPages {
			break
		}
		u := fmt.Sprintf(
			"%s/search/%s?api_key=%s&query=%s&page=%d&include_adult=false",
			tmdbAPIBase,
			endpoint,
			url.QueryEscape(key),
			url.QueryEscape(q),
			tmdbPage,
		)
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
		if err != nil {
			break
		}
		resp, err := metaHTTP.Do(req)
		if err != nil || resp.StatusCode != http.StatusOK {
			if resp != nil {
				resp.Body.Close()
			}
			break
		}
		batch, tp, tr, dErr := decodeTMDBListResponse(resp, forcedFormat)
		resp.Body.Close()
		if dErr != nil {
			break
		}
		if tp > rawTotalPages {
			rawTotalPages = tp
		}
		if tr > rawTotalResults {
			rawTotalResults = tr
		}
		for _, item := range batch {
			dedupKey := fmt.Sprintf("%s:%d", item.Format, item.TMDBID)
			if seen[dedupKey] {
				continue
			}
			if item.PosterURL == "" && item.BackdropURL == "" && len(out) >= 6 {
				continue
			}
			seen[dedupKey] = true
			out = append(out, item)
			if len(out) >= limit {
				break
			}
		}
		if tmdbPage >= rawTotalPages {
			break
		}
	}

	batchTotalPages := (rawTotalPages + pagesPerBatch - 1) / pagesPerBatch
	if batchTotalPages < 1 {
		batchTotalPages = 1
	}
	return TMDBPagedResult{
		Items:        out,
		Page:         page,
		TotalPages:   batchTotalPages,
		TotalResults: rawTotalResults,
	}, nil
}

// SearchTMDBCatalog searches TMDB movies and/or TV series for free streaming users (first page batch).
func SearchTMDBCatalog(ctx context.Context, apiKey, query, formatFilter string, limit int) ([]TMDBMediaDetails, error) {
	res, err := SearchTMDBCatalogPaged(ctx, apiKey, query, formatFilter, 1, limit)
	return res.Items, err
}

// DiscoverTMDBCatalog fetches paginated browse feeds (popular, top_rated, now_playing, airing_today, genres, local) for free CineHD browsing.
func DiscoverTMDBCatalog(ctx context.Context, apiKey, format, preset string, page, limit int) (TMDBPagedResult, error) {
	key := strings.TrimSpace(apiKey)
	if key == "" {
		return TMDBPagedResult{}, nil
	}
	if page <= 0 {
		page = 1
	}
	if limit <= 0 || limit > 40 {
		limit = 36
	}
	isMovie := strings.EqualFold(format, "movie") || strings.EqualFold(format, "movies")
	kind := "tv"
	if isMovie {
		kind = "movie"
	}

	todayUTC := time.Now().UTC().Format("2006-01-02")
	monetization := url.QueryEscape("flatrate|free|ads")

	buildURL := func(tmdbPage int) string {
		escKey := url.QueryEscape(key)
		switch strings.ToLower(strings.TrimSpace(preset)) {
		case "top_rated":
			if isMovie {
				return fmt.Sprintf(
					"%s/discover/movie?api_key=%s&sort_by=vote_average.desc&primary_release_date.lte=%s&with_watch_monetization_types=%s&watch_region=US&vote_count.gte=300&page=%d",
					tmdbAPIBase, escKey, todayUTC, monetization, tmdbPage,
				)
			}
			return fmt.Sprintf(
				"%s/discover/tv?api_key=%s&sort_by=vote_average.desc&without_genres=16,10763,10767&with_watch_monetization_types=%s&watch_region=US&vote_count.gte=250&page=%d",
				tmdbAPIBase, escKey, monetization, tmdbPage,
			)
		case "now_playing":
			if isMovie {
				return fmt.Sprintf(
					"%s/discover/movie?api_key=%s&sort_by=popularity.desc&primary_release_date.lte=%s&with_watch_monetization_types=%s&watch_region=US&vote_count.gte=40&page=%d",
					tmdbAPIBase, escKey, todayUTC, monetization, tmdbPage,
				)
			}
			return fmt.Sprintf(
				"%s/discover/tv?api_key=%s&sort_by=popularity.desc&without_genres=16,10763,10767&air_date.lte=%s&with_watch_monetization_types=%s&watch_region=US&vote_count.gte=30&page=%d",
				tmdbAPIBase, escKey, todayUTC, monetization, tmdbPage,
			)
		case "airing_today":
			if isMovie {
				return fmt.Sprintf("%s/movie/upcoming?api_key=%s&page=%d", tmdbAPIBase, escKey, tmdbPage)
			}
			return fmt.Sprintf("%s/tv/airing_today?api_key=%s&page=%d", tmdbAPIBase, escKey, tmdbPage)
		case "action":
			if isMovie {
				return fmt.Sprintf(
					"%s/discover/movie?api_key=%s&with_genres=%s&sort_by=popularity.desc&primary_release_date.lte=%s&with_watch_monetization_types=%s&watch_region=US&vote_count.gte=40&page=%d",
					tmdbAPIBase, escKey, url.QueryEscape("28,12,878"), todayUTC, monetization, tmdbPage,
				)
			}
			return fmt.Sprintf(
				"%s/discover/tv?api_key=%s&with_genres=%s&without_genres=16,10763,10767&sort_by=popularity.desc&with_watch_monetization_types=%s&watch_region=US&vote_count.gte=40&page=%d",
				tmdbAPIBase, escKey, url.QueryEscape("10759,10765"), monetization, tmdbPage,
			)
		case "comedy":
			if isMovie {
				return fmt.Sprintf(
					"%s/discover/movie?api_key=%s&with_genres=35&sort_by=popularity.desc&primary_release_date.lte=%s&with_watch_monetization_types=%s&watch_region=US&vote_count.gte=30&page=%d",
					tmdbAPIBase, escKey, todayUTC, monetization, tmdbPage,
				)
			}
			return fmt.Sprintf(
				"%s/discover/tv?api_key=%s&with_genres=35&without_genres=16,10763,10767&sort_by=popularity.desc&with_watch_monetization_types=%s&watch_region=US&vote_count.gte=30&page=%d",
				tmdbAPIBase, escKey, monetization, tmdbPage,
			)
		case "drama":
			if isMovie {
				return fmt.Sprintf(
					"%s/discover/movie?api_key=%s&with_genres=18&sort_by=popularity.desc&primary_release_date.lte=%s&with_watch_monetization_types=%s&watch_region=US&vote_count.gte=30&page=%d",
					tmdbAPIBase, escKey, todayUTC, monetization, tmdbPage,
				)
			}
			return fmt.Sprintf(
				"%s/discover/tv?api_key=%s&with_genres=18&without_genres=16,10763,10767&sort_by=popularity.desc&with_watch_monetization_types=%s&watch_region=US&vote_count.gte=30&page=%d",
				tmdbAPIBase, escKey, monetization, tmdbPage,
			)
		case "africa":
			if isMovie {
				return fmt.Sprintf("%s/discover/movie?api_key=%s&with_origin_country=%s&sort_by=popularity.desc&page=%d", tmdbAPIBase, escKey, url.QueryEscape("KE|ZA|NG|GH"), tmdbPage)
			}
			return fmt.Sprintf("%s/discover/tv?api_key=%s&with_origin_country=%s&without_genres=16,10763,10767&sort_by=popularity.desc&page=%d", tmdbAPIBase, escKey, url.QueryEscape("KE|ZA|NG|GH"), tmdbPage)
		default: // popular
			if isMovie {
				return fmt.Sprintf(
					"%s/discover/movie?api_key=%s&sort_by=popularity.desc&primary_release_date.lte=%s&with_watch_monetization_types=%s&watch_region=US&vote_count.gte=150&page=%d",
					tmdbAPIBase, escKey, todayUTC, monetization, tmdbPage,
				)
			}
			return fmt.Sprintf(
				"%s/discover/tv?api_key=%s&sort_by=popularity.desc&without_genres=16,10763,10767&with_watch_monetization_types=%s&watch_region=US&vote_count.gte=150&page=%d",
				tmdbAPIBase, escKey, monetization, tmdbPage,
			)
		}
	}

	const pagesPerBatch = 2
	startTMDBPage := (page-1)*pagesPerBatch + 1
	var out []TMDBMediaDetails
	seen := make(map[int]bool, limit)
	rawTotalPages := 1
	rawTotalResults := 0

	for offset := 0; offset < pagesPerBatch && len(out) < limit; offset++ {
		tmdbPage := startTMDBPage + offset
		if offset > 0 && tmdbPage > rawTotalPages {
			break
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, buildURL(tmdbPage), nil)
		if err != nil {
			break
		}
		resp, err := metaHTTP.Do(req)
		if err != nil || resp.StatusCode != http.StatusOK {
			if resp != nil {
				resp.Body.Close()
			}
			break
		}
		batch, tp, tr, dErr := decodeTMDBListResponse(resp, kind)
		resp.Body.Close()
		if dErr != nil {
			break
		}
		if tp > rawTotalPages {
			rawTotalPages = tp
		}
		if tr > rawTotalResults {
			rawTotalResults = tr
		}
		for _, item := range batch {
			if item.TMDBID <= 0 || seen[item.TMDBID] || item.PosterURL == "" {
				continue
			}
			if !isMovie && hasDisallowedSeriesDiscoverGenre(item.Genres) {
				continue
			}
			seen[item.TMDBID] = true
			out = append(out, item)
			if len(out) >= limit {
				break
			}
		}
		if tmdbPage >= rawTotalPages {
			break
		}
	}

	batchTotalPages := (rawTotalPages + pagesPerBatch - 1) / pagesPerBatch
	if batchTotalPages < 1 {
		batchTotalPages = 1
	}
	return TMDBPagedResult{
		Items:        out,
		Page:         page,
		TotalPages:   batchTotalPages,
		TotalResults: rawTotalResults,
	}, nil
}

// FetchTMDBMovieHasVODRelease checks TMDB release_dates for a Digital (4), Physical (5), or TV (6) release
// on or before todayUTC so theatrical-only titles stay marked unreleased for streaming VOD.
func FetchTMDBMovieHasVODRelease(ctx context.Context, apiKey string, tmdbID int, now time.Time) (bool, string, error) {
	key := strings.TrimSpace(apiKey)
	if key == "" || tmdbID <= 0 {
		return false, "", nil
	}
	u := fmt.Sprintf("%s/movie/%d/release_dates?api_key=%s", tmdbAPIBase, tmdbID, url.QueryEscape(key))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return false, "", err
	}
	resp, err := metaHTTP.Do(req)
	if err != nil {
		return false, "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false, "", fmt.Errorf("tmdb release_dates status %d", resp.StatusCode)
	}
	var payload struct {
		Results []struct {
			ReleaseDates []struct {
				Type        int    `json:"type"`
				ReleaseDate string `json:"release_date"`
			} `json:"release_dates"`
		} `json:"results"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return false, "", err
	}

	nowUTC := now.UTC()
	todayUTC := time.Date(nowUTC.Year(), nowUTC.Month(), nowUTC.Day(), 0, 0, 0, 0, time.UTC)
	earliestVOD := ""
	earliestTheatrical := ""

	for _, country := range payload.Results {
		for _, rd := range country.ReleaseDates {
			rawDate := strings.TrimSpace(rd.ReleaseDate)
			if len(rawDate) < 10 {
				continue
			}
			dayStr := rawDate[:10]
			parsed, pErr := time.Parse("2006-01-02", dayStr)
			if pErr != nil {
				continue
			}
			parsedUTC := time.Date(parsed.Year(), parsed.Month(), parsed.Day(), 0, 0, 0, 0, time.UTC)
			if rd.Type == 4 || rd.Type == 5 || rd.Type == 6 {
				if !parsedUTC.After(todayUTC) {
					if earliestVOD == "" || dayStr < earliestVOD {
						earliestVOD = dayStr
					}
				}
			} else if rd.Type == 3 {
				if earliestTheatrical == "" || dayStr < earliestTheatrical {
					earliestTheatrical = dayStr
				}
			}
		}
	}
	if earliestVOD != "" {
		return true, earliestVOD, nil
	}
	return false, earliestTheatrical, nil
}

func hasDisallowedSeriesDiscoverGenre(genres []string) bool {
	for _, g := range genres {
		switch strings.ToLower(strings.TrimSpace(g)) {
		case "animation", "news", "talk":
			return true
		}
	}
	return false
}

// FetchTMDBHasStreamingProviders checks TMDB watch/providers for any digital streaming availability
// (flatrate, free, ads, rent, or buy) across US, GB, or any listed region.
func FetchTMDBHasStreamingProviders(ctx context.Context, apiKey, format string, tmdbID int) (bool, error) {
	key := strings.TrimSpace(apiKey)
	if key == "" || tmdbID <= 0 {
		return false, nil
	}
	kind := "tv"
	if strings.EqualFold(format, "movie") || strings.EqualFold(format, "movies") {
		kind = "movie"
	}
	u := fmt.Sprintf("%s/%s/%d/watch/providers?api_key=%s", tmdbAPIBase, kind, tmdbID, url.QueryEscape(key))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return false, err
	}
	resp, err := metaHTTP.Do(req)
	if err != nil {
		return false, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false, fmt.Errorf("tmdb watch/providers status %d", resp.StatusCode)
	}
	type providerRegion struct {
		Flatrate []struct {
			ProviderID int `json:"provider_id"`
		} `json:"flatrate"`
		Free []struct {
			ProviderID int `json:"provider_id"`
		} `json:"free"`
		Ads []struct {
			ProviderID int `json:"provider_id"`
		} `json:"ads"`
		Rent []struct {
			ProviderID int `json:"provider_id"`
		} `json:"rent"`
		Buy []struct {
			ProviderID int `json:"provider_id"`
		} `json:"buy"`
	}
	var payload struct {
		Results map[string]providerRegion `json:"results"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return false, err
	}
	regionHasProvider := func(r providerRegion) bool {
		return len(r.Flatrate) > 0 || len(r.Free) > 0 || len(r.Ads) > 0 || len(r.Rent) > 0 || len(r.Buy) > 0
	}
	for _, code := range []string{"US", "GB"} {
		if r, ok := payload.Results[code]; ok && regionHasProvider(r) {
			return true, nil
		}
	}
	for _, r := range payload.Results {
		if regionHasProvider(r) {
			return true, nil
		}
	}
	return false, nil
}
