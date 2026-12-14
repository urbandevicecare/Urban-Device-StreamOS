package metadata

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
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
		RuntimeMinutes: runtimeMin,
		Rating:         rating,
		Genres:         genres,
		Studio:         studio,
		OriginCountry:  originCountry,
		Seasons:        seasons,
	}, nil
}

// SearchTMDBCatalog searches TMDB movies and/or TV series for free streaming users.
func SearchTMDBCatalog(ctx context.Context, apiKey, query, formatFilter string, limit int) ([]TMDBMediaDetails, error) {
	key := strings.TrimSpace(apiKey)
	q := strings.TrimSpace(query)
	if key == "" || q == "" {
		return nil, nil
	}
	if limit <= 0 || limit > 40 {
		limit = 24
	}
	endpoint := "multi"
	switch strings.ToLower(strings.TrimSpace(formatFilter)) {
	case "movie", "movies":
		endpoint = "movie"
	case "series", "tv":
		endpoint = "tv"
	}

	var out []TMDBMediaDetails
	seen := make(map[string]bool, limit)
	for page := 1; page <= 2 && len(out) < limit; page++ {
		u := fmt.Sprintf(
			"%s/search/%s?api_key=%s&query=%s&page=%d&include_adult=false",
			tmdbAPIBase,
			endpoint,
			url.QueryEscape(key),
			url.QueryEscape(q),
			page,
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
		var payload struct {
			TotalPages int `json:"total_pages"`
			Results    []struct {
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
		err = json.NewDecoder(resp.Body).Decode(&payload)
		resp.Body.Close()
		if err != nil {
			break
		}
		for _, r := range payload.Results {
			if r.ID <= 0 {
				continue
			}
			mt := r.MediaType
			if mt == "" {
				if endpoint == "movie" {
					mt = "movie"
				} else {
					mt = "tv"
				}
			}
			if mt != "movie" && mt != "tv" {
				continue
			}
			normFmt := "series"
			if mt == "movie" {
				normFmt = "movie"
			}
			dedupKey := fmt.Sprintf("%s:%d", normFmt, r.ID)
			if seen[dedupKey] {
				continue
			}
			title := strings.TrimSpace(r.Title)
			if title == "" {
				title = strings.TrimSpace(r.Name)
			}
			if title == "" || IsSyntheticPlaceholderTitle(title) {
				continue
			}
			// Skip entries without artwork to keep carousel/grid crisp unless results are sparse.
			if r.PosterPath == "" && r.BackdropPath == "" && len(out) >= 6 {
				continue
			}
			seen[dedupKey] = true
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
			out = append(out, TMDBMediaDetails{
				TMDBID:        r.ID,
				Format:        normFmt,
				Title:         title,
				Overview:      strings.TrimSpace(r.Overview),
				PosterURL:     poster,
				BackdropURL:   backdrop,
				Year:          year,
				Rating:        rating,
				Genres:        mapTMDBGenreIDs(r.GenreIDs, normFmt),
				Studio:        "CineHD",
				OriginCountry: originCountry,
			})
			if len(out) >= limit {
				break
			}
		}
		if page >= payload.TotalPages {
			break
		}
	}
	return out, nil
}
