package metadata

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// TraktAPIBase is overridable in unit tests via httptest.NewServer.
var TraktAPIBase = "https://api.trakt.tv"

// TraktAuthorizeBase is the browser OAuth endpoint base URL.
var TraktAuthorizeBase = "https://trakt.tv"

type TraktRef struct {
	TraktID   int    `json:"traktId"`
	Title     string `json:"title"`
	NormTitle string `json:"normTitle"`
	Format    string `json:"format,omitempty"`
}

type TraktNextEpisode struct {
	Season     int    `json:"season"`
	Episode    int    `json:"episode"`
	Title      string `json:"title"`
	FirstAired string `json:"firstAired"`
}

type TraktDeviceCodeResp struct {
	DeviceCode      string `json:"device_code"`
	UserCode        string `json:"user_code"`
	VerificationURL string `json:"verification_url"`
	ExpiresIn       int    `json:"expires_in"`
	Interval        int    `json:"interval"`
}

type TraktTokenResp struct {
	AccessToken  string `json:"access_token"`
	TokenType    string `json:"token_type"`
	ExpiresIn    int    `json:"expires_in"`
	RefreshToken string `json:"refresh_token"`
	Scope        string `json:"scope"`
	CreatedAt    int64  `json:"created_at"`
}

type TraktIDs struct {
	Trakt int    `json:"trakt"`
	TMDB  int    `json:"tmdb"`
	TVDB  int    `json:"tvdb"`
	IMDB  string `json:"imdb"`
	Slug  string `json:"slug"`
}

type TraktShowProgress struct {
	Completed   int      `json:"completed"`
	Aired       int      `json:"aired"`
	WatchedKeys []string `json:"watchedKeys"`
	NextSeason  int      `json:"nextSeason,omitempty"`
	NextEpisode int      `json:"nextEpisode,omitempty"`
	NextTitle   string   `json:"nextTitle,omitempty"`
}

type TraktCustomList struct {
	ID          int        `json:"id"`
	Name        string     `json:"name"`
	Slug        string     `json:"slug"`
	Description string     `json:"description,omitempty"`
	ItemCount   int        `json:"itemCount"`
	Items       []TraktRef `json:"items"`
}

type TraktPlaybackItem struct {
	Format      string  `json:"format"`
	TraktID     int     `json:"traktId"`
	Title       string  `json:"title"`
	NormTitle   string  `json:"normTitle"`
	Season      int     `json:"season"`
	Episode     int     `json:"episode"`
	ProgressPct float64 `json:"progressPct"`
	PausedAt    string  `json:"pausedAt,omitempty"`
}

type TraktUserStats struct {
	MoviesWatched   int `json:"moviesWatched"`
	MoviesMinutes   int `json:"moviesMinutes"`
	EpisodesWatched int `json:"episodesWatched"`
	EpisodesMinutes int `json:"episodesMinutes"`
	ShowsWatched    int `json:"showsWatched"`
}

type TraktCalendarEntry struct {
	FirstAired   string `json:"firstAired"`
	Season       int    `json:"season"`
	Episode      int    `json:"episode"`
	EpisodeTitle string `json:"episodeTitle"`
	ShowTitle    string `json:"showTitle"`
	NormTitle    string `json:"normTitle"`
	ShowTraktID  int    `json:"showTraktId"`
	MediaItemID  string `json:"mediaItemId,omitempty"`
}

type traktMediaObj struct {
	Title string `json:"title"`
	Year  int    `json:"year,omitempty"`
	IDs   struct {
		Trakt int    `json:"trakt"`
		TMDB  int    `json:"tmdb"`
		TVDB  int    `json:"tvdb"`
		IMDB  string `json:"imdb"`
		Slug  string `json:"slug"`
	} `json:"ids"`
}

func traktRequest(ctx context.Context, method, path, clientID, accessToken string, body any) (*http.Response, error) {
	if strings.TrimSpace(clientID) == "" {
		return nil, fmt.Errorf("trakt client id not configured")
	}
	var bodyReader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		bodyReader = bytes.NewReader(raw)
	}
	base := strings.TrimRight(TraktAPIBase, "/")
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	req, err := http.NewRequestWithContext(ctx, method, base+path, bodyReader)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("trakt-api-version", "2")
	req.Header.Set("trakt-api-key", strings.TrimSpace(clientID))
	if tok := strings.TrimSpace(accessToken); tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	return metaHTTP.Do(req)
}

// TestTraktClientID verifies a Client ID against Trakt's public trending endpoint.
func TestTraktClientID(ctx context.Context, clientID string) error {
	resp, err := traktRequest(ctx, http.MethodGet, "/shows/trending?limit=1", clientID, "", nil)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("trakt returned HTTP %d", resp.StatusCode)
	}
	return nil
}

type traktEndpointSpec struct {
	path      string
	cat       string
	directObj bool
	baseScore float64
}

func fetchTraktEndpoints(
	ctx context.Context,
	clientID string,
	endpoints []traktEndpointSpec,
	originCountryTag string,
	isAfrican bool,
) ([]TrendingCandidate, error) {
	if strings.TrimSpace(clientID) == "" {
		return nil, nil
	}
	dedup := make(map[string]TrendingCandidate)
	for _, ep := range endpoints {
		resp, err := traktRequest(ctx, http.MethodGet, ep.path, clientID, "", nil)
		if err != nil || resp.StatusCode != http.StatusOK {
			if resp != nil {
				resp.Body.Close()
			}
			continue
		}

		var items []traktMediaObj
		if ep.directObj {
			var directRows []traktMediaObj
			_ = json.NewDecoder(resp.Body).Decode(&directRows)
			items = directRows
		} else {
			var wrappedRows []struct {
				Show  *traktMediaObj `json:"show"`
				Movie *traktMediaObj `json:"movie"`
			}
			_ = json.NewDecoder(resp.Body).Decode(&wrappedRows)
			for _, r := range wrappedRows {
				if ep.cat == "movies" && r.Movie != nil {
					items = append(items, *r.Movie)
				} else if ep.cat != "movies" && r.Show != nil {
					items = append(items, *r.Show)
				}
			}
		}
		resp.Body.Close()

		for i := range items {
			obj := items[i]
			if strings.TrimSpace(obj.Title) == "" {
				continue
			}
			score := ep.baseScore - float64(i*2)
			key := ep.cat + ":" + NormalizeTitle(obj.Title)
			cand := TrendingCandidate{
				Title:             obj.Title,
				Category:          ep.cat,
				Origin:            "real",
				Score:             score,
				Provider:          "trakt",
				OriginCountry:     originCountryTag,
				IsRegionalAfrican: isAfrican,
				IsLocalOrigin:     isAfrican,
				TraktID:           obj.IDs.Trakt,
				TMDBID:            obj.IDs.TMDB,
				TVDBID:            obj.IDs.TVDB,
				IMDBID:            obj.IDs.IMDB,
			}
			if existing, ok := dedup[key]; !ok || cand.Score > existing.Score {
				if existing.TraktID > 0 && cand.TraktID == 0 {
					cand.TraktID = existing.TraktID
				}
				if existing.TMDBID > 0 && cand.TMDBID == 0 {
					cand.TMDBID = existing.TMDBID
				}
				if existing.TVDBID > 0 && cand.TVDBID == 0 {
					cand.TVDBID = existing.TVDBID
				}
				if existing.IMDBID != "" && cand.IMDBID == "" {
					cand.IMDBID = existing.IMDBID
				}
				dedup[key] = cand
			}
		}
	}

	out := make([]TrendingCandidate, 0, len(dedup))
	for _, c := range dedup {
		out = append(out, c)
	}
	return out, nil
}

// FetchTraktTrending pulls trending, weekly watched, and anticipated lists from Trakt.
func FetchTraktTrending(ctx context.Context, clientID string) ([]TrendingCandidate, error) {
	endpoints := []traktEndpointSpec{
		{"/shows/trending?limit=15", "series", false, 99},
		{"/movies/trending?limit=15", "movies", false, 99},
		{"/shows/watched/weekly?limit=15", "series", false, 96},
		{"/movies/watched/weekly?limit=15", "movies", false, 96},
		{"/shows/anticipated?limit=10", "series", false, 92},
	}
	return fetchTraktEndpoints(ctx, clientID, endpoints, "", false)
}

// FetchTraktRegionalTrending pulls Trakt trending/popular titles filtered to African origin
// countries (defaulting to Kenya, South Africa, Nigeria, and Ghana: ke,za,ng,gh).
func FetchTraktRegionalTrending(ctx context.Context, clientID, countries string) ([]TrendingCandidate, error) {
	region := strings.TrimSpace(countries)
	if region == "" {
		region = "ke,za,ng,gh"
	}
	focus := "ke,za"
	endpoints := []traktEndpointSpec{
		{fmt.Sprintf("/shows/trending?countries=%s&limit=10", url.QueryEscape(focus)), "series", false, 98},
		{fmt.Sprintf("/movies/trending?countries=%s&limit=10", url.QueryEscape(focus)), "movies", false, 98},
		{fmt.Sprintf("/shows/watched/weekly?countries=%s&limit=12", url.QueryEscape(focus)), "series", false, 95},
		{fmt.Sprintf("/movies/watched/weekly?countries=%s&limit=12", url.QueryEscape(focus)), "movies", false, 95},
		{fmt.Sprintf("/shows/popular?countries=%s&limit=15", url.QueryEscape(region)), "series", true, 92},
		{fmt.Sprintf("/movies/popular?countries=%s&limit=15", url.QueryEscape(region)), "movies", true, 92},
	}
	return fetchTraktEndpoints(ctx, clientID, endpoints, "KE/ZA", true)
}

// FetchTraktUserWatchlist fetches a public Trakt user's normalized watchlist titles.
func FetchTraktUserWatchlist(ctx context.Context, clientID, username string) ([]string, error) {
	if strings.TrimSpace(clientID) == "" || strings.TrimSpace(username) == "" {
		return nil, nil
	}
	path := fmt.Sprintf("/users/%s/watchlist?limit=40", url.PathEscape(strings.TrimSpace(username)))
	resp, err := traktRequest(ctx, http.MethodGet, path, clientID, "", nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("trakt watchlist status %d", resp.StatusCode)
	}
	var rows []struct {
		Show  *traktMediaObj `json:"show"`
		Movie *traktMediaObj `json:"movie"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&rows); err != nil {
		return nil, err
	}
	var titles []string
	for _, r := range rows {
		if r.Show != nil && r.Show.Title != "" {
			titles = append(titles, NormalizeTitle(r.Show.Title))
		} else if r.Movie != nil && r.Movie.Title != "" {
			titles = append(titles, NormalizeTitle(r.Movie.Title))
		}
	}
	return titles, nil
}

// FetchTraktRelated returns similar shows or movies for a known Trakt ID.
func FetchTraktRelated(ctx context.Context, clientID, format string, traktID int) ([]TraktRef, error) {
	if strings.TrimSpace(clientID) == "" || traktID <= 0 {
		return nil, nil
	}
	seg := "shows"
	if format == "movie" {
		seg = "movies"
	}
	path := fmt.Sprintf("/%s/%d/related?limit=12", seg, traktID)
	resp, err := traktRequest(ctx, http.MethodGet, path, clientID, "", nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("trakt related status %d", resp.StatusCode)
	}
	var rows []traktMediaObj
	if err := json.NewDecoder(resp.Body).Decode(&rows); err != nil {
		return nil, err
	}
	out := make([]TraktRef, 0, len(rows))
	for _, r := range rows {
		if r.Title == "" {
			continue
		}
		out = append(out, TraktRef{
			TraktID:   r.IDs.Trakt,
			Title:     r.Title,
			NormTitle: NormalizeTitle(r.Title),
			Format:    format,
		})
	}
	return out, nil
}

// FetchTraktShowNextEpisode returns the upcoming aired episode for a show if available.
func FetchTraktShowNextEpisode(ctx context.Context, clientID string, traktID int) (*TraktNextEpisode, error) {
	if strings.TrimSpace(clientID) == "" || traktID <= 0 {
		return nil, nil
	}
	path := fmt.Sprintf("/shows/%d/next_episode", traktID)
	resp, err := traktRequest(ctx, http.MethodGet, path, clientID, "", nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNoContent || resp.StatusCode == http.StatusNotFound {
		return nil, nil
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("trakt next_episode status %d", resp.StatusCode)
	}
	var raw struct {
		Season     int    `json:"season"`
		Number     int    `json:"number"`
		Title      string `json:"title"`
		FirstAired string `json:"first_aired"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&raw); err != nil {
		return nil, err
	}
	if raw.Number <= 0 {
		return nil, nil
	}
	return &TraktNextEpisode{
		Season:     raw.Season,
		Episode:    raw.Number,
		Title:      raw.Title,
		FirstAired: raw.FirstAired,
	}, nil
}

// ResolveTraktMediaByTitle looks up cross-platform IDs (Trakt, TMDB, TVDB, IMDB) by title and optional year.
func ResolveTraktMediaByTitle(ctx context.Context, clientID, format, title string, year int) (*TraktIDs, error) {
	if strings.TrimSpace(clientID) == "" || strings.TrimSpace(title) == "" || IsSyntheticPlaceholderTitle(title) {
		return nil, nil
	}
	seg := "show"
	if format == "movie" {
		seg = "movie"
	}
	path := fmt.Sprintf("/search/%s?query=%s&limit=5", seg, url.QueryEscape(strings.TrimSpace(title)))
	resp, err := traktRequest(ctx, http.MethodGet, path, clientID, "", nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("trakt search status %d", resp.StatusCode)
	}
	var rows []struct {
		Show  *traktMediaObj `json:"show"`
		Movie *traktMediaObj `json:"movie"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&rows); err != nil {
		return nil, err
	}
	targetNorm := NormalizeTitle(title)
	var yearLooseMatch *TraktIDs
	var closeMatch *TraktIDs
	for _, r := range rows {
		obj := r.Show
		if seg == "movie" {
			obj = r.Movie
		}
		if obj == nil || obj.IDs.Trakt <= 0 {
			continue
		}
		cand := &TraktIDs{
			Trakt: obj.IDs.Trakt,
			TMDB:  obj.IDs.TMDB,
			TVDB:  obj.IDs.TVDB,
			IMDB:  obj.IDs.IMDB,
			Slug:  obj.IDs.Slug,
		}
		if NormalizeTitle(obj.Title) == targetNorm && (year == 0 || obj.Year == year) {
			return cand, nil
		}
		if TitlesCloselyMatch(title, obj.Title) {
			if (year == 0 || obj.Year == 0 || obj.Year == year) && yearLooseMatch == nil {
				yearLooseMatch = cand
			}
			if closeMatch == nil {
				closeMatch = cand
			}
		}
	}
	if yearLooseMatch != nil {
		return yearLooseMatch, nil
	}
	return closeMatch, nil
}

// ResolveTraktIDByTitle looks up a show or movie Trakt ID by title and optional release year.
func ResolveTraktIDByTitle(ctx context.Context, clientID, format, title string, year int) (int, error) {
	ids, err := ResolveTraktMediaByTitle(ctx, clientID, format, title, year)
	if err != nil || ids == nil {
		return 0, err
	}
	return ids.Trakt, nil
}

// RequestTraktDeviceCode starts Trakt OAuth 2.0 Device Code flow (ideal for TV & web).
func RequestTraktDeviceCode(ctx context.Context, clientID string) (*TraktDeviceCodeResp, error) {
	if strings.TrimSpace(clientID) == "" {
		return nil, fmt.Errorf("trakt client id not configured")
	}
	resp, err := traktRequest(ctx, http.MethodPost, "/oauth/device/code", clientID, "", map[string]string{
		"client_id": strings.TrimSpace(clientID),
	})
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("trakt device code failed (HTTP %d)", resp.StatusCode)
	}
	var out TraktDeviceCodeResp
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, err
	}
	return &out, nil
}

// PollTraktDeviceToken exchanges a polled device_code for OAuth tokens when user authorizes it.
func PollTraktDeviceToken(ctx context.Context, clientID, clientSecret, deviceCode string) (*TraktTokenResp, string, error) {
	if strings.TrimSpace(clientID) == "" || strings.TrimSpace(clientSecret) == "" {
		return nil, "not_configured", fmt.Errorf("trakt OAuth credentials not configured")
	}
	resp, err := traktRequest(ctx, http.MethodPost, "/oauth/device/token", clientID, "", map[string]string{
		"code":          strings.TrimSpace(deviceCode),
		"client_id":     strings.TrimSpace(clientID),
		"client_secret": strings.TrimSpace(clientSecret),
	})
	if err != nil {
		return nil, "error", err
	}
	defer resp.Body.Close()

	switch resp.StatusCode {
	case http.StatusOK:
		var tok TraktTokenResp
		if err := json.NewDecoder(resp.Body).Decode(&tok); err != nil {
			return nil, "error", err
		}
		return &tok, "connected", nil
	case http.StatusBadRequest:
		return nil, "pending", nil
	case http.StatusNotFound:
		return nil, "invalid", nil
	case http.StatusConflict:
		return nil, "already_used", nil
	case http.StatusGone:
		return nil, "expired", nil
	case http.StatusTeapot:
		return nil, "denied", nil
	case http.StatusTooManyRequests:
		return nil, "slow_down", nil
	default:
		return nil, "error", fmt.Errorf("trakt token poll HTTP %d", resp.StatusCode)
	}
}

// GeneratePKCE produces a random RFC 7636 verifier/S256 challenge pair and OAuth state token.
func GeneratePKCE() (verifier, challenge, state string, err error) {
	vBytes := make([]byte, 32)
	if _, err := rand.Read(vBytes); err != nil {
		return "", "", "", err
	}
	verifier = base64.RawURLEncoding.EncodeToString(vBytes)
	sum := sha256.Sum256([]byte(verifier))
	challenge = base64.RawURLEncoding.EncodeToString(sum[:])

	sBytes := make([]byte, 24)
	if _, err := rand.Read(sBytes); err != nil {
		return "", "", "", err
	}
	state = base64.RawURLEncoding.EncodeToString(sBytes)
	return verifier, challenge, state, nil
}

// BuildTraktAuthorizeURL constructs the Trakt OAuth 2.0 Authorization Code + PKCE URL.
func BuildTraktAuthorizeURL(clientID, redirectURI, state, codeChallenge string) string {
	base := strings.TrimRight(TraktAuthorizeBase, "/")
	q := url.Values{}
	q.Set("response_type", "code")
	q.Set("client_id", strings.TrimSpace(clientID))
	q.Set("redirect_uri", strings.TrimSpace(redirectURI))
	q.Set("state", state)
	q.Set("code_challenge", codeChallenge)
	q.Set("code_challenge_method", "S256")
	return base + "/oauth/authorize?" + q.Encode()
}

// ExchangeTraktAuthCode exchanges an authorization code + PKCE verifier for Trakt OAuth tokens.
func ExchangeTraktAuthCode(ctx context.Context, clientID, clientSecret, code, redirectURI, codeVerifier string) (*TraktTokenResp, error) {
	cid := strings.TrimSpace(clientID)
	if cid == "" || strings.TrimSpace(code) == "" || strings.TrimSpace(redirectURI) == "" || strings.TrimSpace(codeVerifier) == "" {
		return nil, fmt.Errorf("missing trakt oauth exchange parameters")
	}
	payload := map[string]string{
		"code":          strings.TrimSpace(code),
		"client_id":     cid,
		"redirect_uri":  strings.TrimSpace(redirectURI),
		"grant_type":    "authorization_code",
		"code_verifier": strings.TrimSpace(codeVerifier),
	}
	if sec := strings.TrimSpace(clientSecret); sec != "" {
		payload["client_secret"] = sec
	}
	resp, err := traktRequest(ctx, http.MethodPost, "/oauth/token", cid, "", payload)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("trakt oauth exchange HTTP %d", resp.StatusCode)
	}
	var tok TraktTokenResp
	if err := json.NewDecoder(resp.Body).Decode(&tok); err != nil {
		return nil, err
	}
	return &tok, nil
}

// RefreshTraktToken exchanges a refresh token for fresh OAuth credentials.
// Works both for confidential apps (with clientSecret) and PKCE public apps (empty clientSecret).
func RefreshTraktToken(ctx context.Context, clientID, clientSecret, refreshToken string) (*TraktTokenResp, error) {
	cid := strings.TrimSpace(clientID)
	rt := strings.TrimSpace(refreshToken)
	if cid == "" || rt == "" {
		return nil, fmt.Errorf("missing trakt refresh credentials")
	}
	payload := map[string]string{
		"refresh_token": rt,
		"client_id":     cid,
		"grant_type":    "refresh_token",
	}
	if sec := strings.TrimSpace(clientSecret); sec != "" {
		payload["client_secret"] = sec
		payload["redirect_uri"] = "urn:ietf:wg:oauth:2.0:oob"
	}
	resp, err := traktRequest(ctx, http.MethodPost, "/oauth/token", cid, "", payload)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("trakt refresh HTTP %d", resp.StatusCode)
	}
	var tok TraktTokenResp
	if err := json.NewDecoder(resp.Body).Decode(&tok); err != nil {
		return nil, err
	}
	return &tok, nil
}

// RevokeTraktToken revokes a user's OAuth access token on disconnect.
func RevokeTraktToken(ctx context.Context, clientID, clientSecret, accessToken string) error {
	cid := strings.TrimSpace(clientID)
	tok := strings.TrimSpace(accessToken)
	if cid == "" || tok == "" {
		return nil
	}
	payload := map[string]string{
		"token":     tok,
		"client_id": cid,
	}
	if sec := strings.TrimSpace(clientSecret); sec != "" {
		payload["client_secret"] = sec
	}
	resp, err := traktRequest(ctx, http.MethodPost, "/oauth/revoke", cid, "", payload)
	if err != nil {
		return err
	}
	resp.Body.Close()
	return nil
}

// FetchTraktUserSettings retrieves the authenticated user's Trakt username/slug.
func FetchTraktUserSettings(ctx context.Context, clientID, accessToken string) (string, error) {
	resp, err := traktRequest(ctx, http.MethodGet, "/users/settings", clientID, accessToken, nil)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("trakt users/settings status %d", resp.StatusCode)
	}
	var raw struct {
		User struct {
			Username string `json:"username"`
			IDs      struct {
				Slug string `json:"slug"`
			} `json:"ids"`
		} `json:"user"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&raw); err != nil {
		return "", err
	}
	if strings.TrimSpace(raw.User.Username) != "" {
		return strings.TrimSpace(raw.User.Username), nil
	}
	return strings.TrimSpace(raw.User.IDs.Slug), nil
}

// FetchTraktAuthList fetches the authenticated user's synced "watchlist" or "favorites".
func FetchTraktAuthList(ctx context.Context, clientID, accessToken, listKind string) ([]TraktRef, error) {
	if listKind != "favorites" {
		listKind = "watchlist"
	}
	path := fmt.Sprintf("/sync/%s?limit=60", listKind)
	resp, err := traktRequest(ctx, http.MethodGet, path, clientID, accessToken, nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("trakt sync/%s status %d", listKind, resp.StatusCode)
	}
	var rows []struct {
		Type  string         `json:"type"`
		Show  *traktMediaObj `json:"show"`
		Movie *traktMediaObj `json:"movie"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&rows); err != nil {
		return nil, err
	}
	out := make([]TraktRef, 0, len(rows))
	for _, r := range rows {
		if r.Show != nil && r.Show.Title != "" {
			out = append(out, TraktRef{
				TraktID:   r.Show.IDs.Trakt,
				Title:     r.Show.Title,
				NormTitle: NormalizeTitle(r.Show.Title),
				Format:    "series",
			})
		} else if r.Movie != nil && r.Movie.Title != "" {
			out = append(out, TraktRef{
				TraktID:   r.Movie.IDs.Trakt,
				Title:     r.Movie.Title,
				NormTitle: NormalizeTitle(r.Movie.Title),
				Format:    "movie",
			})
		}
	}
	return out, nil
}

// PushTraktListChange adds or removes a movie or show on the authenticated user's watchlist or favorites.
func PushTraktListChange(ctx context.Context, clientID, accessToken, listKind string, add bool, format string, traktID int, title string) error {
	if strings.TrimSpace(accessToken) == "" {
		return nil
	}
	if listKind != "favorites" {
		listKind = "watchlist"
	}
	path := "/sync/" + listKind
	if !add {
		path += "/remove"
	}
	item := map[string]any{}
	if traktID > 0 {
		item["ids"] = map[string]int{"trakt": traktID}
	} else if strings.TrimSpace(title) != "" {
		item["title"] = strings.TrimSpace(title)
	} else {
		return nil
	}
	key := "shows"
	if format == "movie" {
		key = "movies"
	}
	payload := map[string]any{key: []map[string]any{item}}
	resp, err := traktRequest(ctx, http.MethodPost, path, clientID, accessToken, payload)
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("trakt %s HTTP %d", path, resp.StatusCode)
	}
	return nil
}

// FetchTraktPlaybackProgress fetches paused/in-progress items across devices from Trakt.
func FetchTraktPlaybackProgress(ctx context.Context, clientID, accessToken string) ([]TraktPlaybackItem, error) {
	resp, err := traktRequest(ctx, http.MethodGet, "/sync/playback?limit=25", clientID, accessToken, nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("trakt sync/playback status %d", resp.StatusCode)
	}
	var rows []struct {
		Type     string  `json:"type"`
		Progress float64 `json:"progress"`
		PausedAt string  `json:"paused_at"`
		Show     *traktMediaObj `json:"show"`
		Movie    *traktMediaObj `json:"movie"`
		Episode  *struct {
			Season int `json:"season"`
			Number int `json:"number"`
		} `json:"episode"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&rows); err != nil {
		return nil, err
	}
	out := make([]TraktPlaybackItem, 0, len(rows))
	for _, r := range rows {
		if r.Type == "episode" && r.Show != nil && r.Episode != nil {
			out = append(out, TraktPlaybackItem{
				Format:      "series",
				TraktID:     r.Show.IDs.Trakt,
				Title:       r.Show.Title,
				NormTitle:   NormalizeTitle(r.Show.Title),
				Season:      r.Episode.Season,
				Episode:     r.Episode.Number,
				ProgressPct: r.Progress,
				PausedAt:    r.PausedAt,
			})
		} else if r.Type == "movie" && r.Movie != nil {
			out = append(out, TraktPlaybackItem{
				Format:      "movie",
				TraktID:     r.Movie.IDs.Trakt,
				Title:       r.Movie.Title,
				NormTitle:   NormalizeTitle(r.Movie.Title),
				Season:      1,
				Episode:     1,
				ProgressPct: r.Progress,
				PausedAt:    r.PausedAt,
			})
		}
	}
	return out, nil
}

// FetchTraktPersonalRecs fetches collaborative recommendations for the authenticated user.
func FetchTraktPersonalRecs(ctx context.Context, clientID, accessToken string) ([]TraktRef, error) {
	if strings.TrimSpace(accessToken) == "" {
		return nil, nil
	}
	var out []TraktRef
	for _, ep := range []struct {
		path   string
		format string
	}{
		{"/recommendations/shows?limit=15", "series"},
		{"/recommendations/movies?limit=15", "movie"},
	} {
		resp, err := traktRequest(ctx, http.MethodGet, ep.path, clientID, accessToken, nil)
		if err != nil || resp.StatusCode != http.StatusOK {
			if resp != nil {
				resp.Body.Close()
			}
			continue
		}
		var rows []traktMediaObj
		_ = json.NewDecoder(resp.Body).Decode(&rows)
		resp.Body.Close()
		for _, r := range rows {
			if r.Title == "" {
				continue
			}
			out = append(out, TraktRef{
				TraktID:   r.IDs.Trakt,
				Title:     r.Title,
				NormTitle: NormalizeTitle(r.Title),
				Format:    ep.format,
			})
		}
	}
	return out, nil
}

// FetchTraktUserStats returns summary lifetime watch statistics for the authenticated Trakt user.
func FetchTraktUserStats(ctx context.Context, clientID, accessToken string) (*TraktUserStats, error) {
	resp, err := traktRequest(ctx, http.MethodGet, "/users/me/stats", clientID, accessToken, nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("trakt users/me/stats status %d", resp.StatusCode)
	}
	var raw struct {
		Movies struct {
			Watched int `json:"watched"`
			Minutes int `json:"minutes"`
		} `json:"movies"`
		Shows struct {
			Watched int `json:"watched"`
		} `json:"shows"`
		Episodes struct {
			Watched int `json:"watched"`
			Minutes int `json:"minutes"`
		} `json:"episodes"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&raw); err != nil {
		return nil, err
	}
	return &TraktUserStats{
		MoviesWatched:   raw.Movies.Watched,
		MoviesMinutes:   raw.Movies.Minutes,
		EpisodesWatched: raw.Episodes.Watched,
		EpisodesMinutes: raw.Episodes.Minutes,
		ShowsWatched:    raw.Shows.Watched,
	}, nil
}

// FetchTraktMyCalendar fetches upcoming episodes from the user's personal Trakt calendar.
func FetchTraktMyCalendar(ctx context.Context, clientID, accessToken string, days int) ([]TraktCalendarEntry, error) {
	if days <= 0 || days > 30 {
		days = 7
	}
	today := time.Now().UTC().Format("2006-01-02")
	path := fmt.Sprintf("/calendars/my/shows/%s/%d", today, days)
	resp, err := traktRequest(ctx, http.MethodGet, path, clientID, accessToken, nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("trakt calendars/my/shows status %d", resp.StatusCode)
	}
	var rows []struct {
		FirstAired string `json:"first_aired"`
		Episode    struct {
			Season int    `json:"season"`
			Number int    `json:"number"`
			Title  string `json:"title"`
		} `json:"episode"`
		Show traktMediaObj `json:"show"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&rows); err != nil {
		return nil, err
	}
	out := make([]TraktCalendarEntry, 0, len(rows))
	for _, r := range rows {
		if r.Show.Title == "" {
			continue
		}
		out = append(out, TraktCalendarEntry{
			FirstAired:   r.FirstAired,
			Season:       r.Episode.Season,
			Episode:      r.Episode.Number,
			EpisodeTitle: r.Episode.Title,
			ShowTitle:    r.Show.Title,
			NormTitle:    NormalizeTitle(r.Show.Title),
			ShowTraktID:  r.Show.IDs.Trakt,
		})
	}
	return out, nil
}

// ScrobbleTrakt reports start, pause, or stop playback events to Trakt.
func ScrobbleTrakt(ctx context.Context, clientID, accessToken, action, format string, traktID int, title string, season, episode int, progressPct float64) error {
	if strings.TrimSpace(accessToken) == "" {
		return nil
	}
	if action != "pause" && action != "stop" {
		action = "start"
	}
	if progressPct < 0 {
		progressPct = 0
	}
	if progressPct > 100 {
		progressPct = 100
	}
	payload := map[string]any{
		"progress": progressPct,
	}
	mediaRef := map[string]any{}
	if traktID > 0 {
		mediaRef["ids"] = map[string]int{"trakt": traktID}
	} else if strings.TrimSpace(title) != "" {
		mediaRef["title"] = strings.TrimSpace(title)
	} else {
		return nil
	}
	if format == "movie" {
		payload["movie"] = mediaRef
	} else {
		if season <= 0 {
			season = 1
		}
		if episode <= 0 {
			episode = 1
		}
		payload["show"] = mediaRef
		payload["episode"] = map[string]int{
			"season": season,
			"number": episode,
		}
	}
	resp, err := traktRequest(ctx, http.MethodPost, "/scrobble/"+action, clientID, accessToken, payload)
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("trakt scrobble/%s HTTP %d", action, resp.StatusCode)
	}
	return nil
}

// FetchTraktShowProgress fetches watched episodes and next_episode from Trakt for an authenticated user.
func FetchTraktShowProgress(ctx context.Context, clientID, accessToken string, traktID int) (*TraktShowProgress, error) {
	if strings.TrimSpace(clientID) == "" || strings.TrimSpace(accessToken) == "" || traktID <= 0 {
		return nil, nil
	}
	path := fmt.Sprintf("/shows/%d/progress/watched?hidden=false&specials=false&count_specials=false", traktID)
	resp, err := traktRequest(ctx, http.MethodGet, path, clientID, accessToken, nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("trakt show progress status %d", resp.StatusCode)
	}
	var raw struct {
		Aired     int `json:"aired"`
		Completed int `json:"completed"`
		Seasons   []struct {
			Number   int `json:"number"`
			Episodes []struct {
				Number    int  `json:"number"`
				Completed bool `json:"completed"`
			} `json:"episodes"`
		} `json:"seasons"`
		NextEpisode *struct {
			Season int    `json:"season"`
			Number int    `json:"number"`
			Title  string `json:"title"`
		} `json:"next_episode"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&raw); err != nil {
		return nil, err
	}
	out := &TraktShowProgress{
		Completed: raw.Completed,
		Aired:     raw.Aired,
	}
	for _, s := range raw.Seasons {
		for _, ep := range s.Episodes {
			if ep.Completed {
				out.WatchedKeys = append(out.WatchedKeys, fmt.Sprintf("%d-%d", s.Number, ep.Number))
			}
		}
	}
	if raw.NextEpisode != nil && raw.NextEpisode.Number > 0 {
		out.NextSeason = raw.NextEpisode.Season
		out.NextEpisode = raw.NextEpisode.Number
		out.NextTitle = raw.NextEpisode.Title
	}
	return out, nil
}

// PushTraktEpisodeWatched marks an episode watched or removes it from history on Trakt.
func PushTraktEpisodeWatched(ctx context.Context, clientID, accessToken string, watched bool, traktID int, title string, season, episode int) error {
	if strings.TrimSpace(accessToken) == "" {
		return nil
	}
	if season <= 0 {
		season = 1
	}
	if episode <= 0 {
		episode = 1
	}
	showObj := map[string]any{
		"seasons": []map[string]any{
			{
				"number": season,
				"episodes": []map[string]any{
					{"number": episode},
				},
			},
		},
	}
	if traktID > 0 {
		showObj["ids"] = map[string]int{"trakt": traktID}
	} else if strings.TrimSpace(title) != "" {
		showObj["title"] = strings.TrimSpace(title)
	} else {
		return nil
	}
	path := "/sync/history"
	if !watched {
		path = "/sync/history/remove"
	}
	resp, err := traktRequest(ctx, http.MethodPost, path, clientID, accessToken, map[string]any{
		"shows": []map[string]any{showObj},
	})
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("trakt %s HTTP %d", path, resp.StatusCode)
	}
	return nil
}

// PushTraktRating sends a 1-10 rating or removes an existing rating when rating <= 0.
func PushTraktRating(ctx context.Context, clientID, accessToken string, rating int, format string, traktID int, title string) error {
	if strings.TrimSpace(accessToken) == "" {
		return nil
	}
	item := map[string]any{}
	if traktID > 0 {
		item["ids"] = map[string]int{"trakt": traktID}
	} else if strings.TrimSpace(title) != "" {
		item["title"] = strings.TrimSpace(title)
	} else {
		return nil
	}
	path := "/sync/ratings"
	if rating <= 0 {
		path = "/sync/ratings/remove"
	} else {
		if rating > 10 {
			rating = 10
		}
		item["rating"] = rating
	}
	key := "shows"
	if format == "movie" {
		key = "movies"
	}
	resp, err := traktRequest(ctx, http.MethodPost, path, clientID, accessToken, map[string]any{
		key: []map[string]any{item},
	})
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("trakt %s HTTP %d", path, resp.StatusCode)
	}
	return nil
}

// DismissTraktRecommendation hides a Trakt recommendation permanently on the user's Trakt account.
func DismissTraktRecommendation(ctx context.Context, clientID, accessToken, format string, traktID int) error {
	if strings.TrimSpace(accessToken) == "" || traktID <= 0 {
		return nil
	}
	seg := "shows"
	if format == "movie" {
		seg = "movies"
	}
	path := fmt.Sprintf("/recommendations/%s/%d", seg, traktID)
	resp, err := traktRequest(ctx, http.MethodDelete, path, clientID, accessToken, nil)
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode >= 300 && resp.StatusCode != http.StatusNotFound {
		return fmt.Errorf("trakt delete %s HTTP %d", path, resp.StatusCode)
	}
	return nil
}

func decodeTraktListRefs(rows []struct {
	Type  string         `json:"type"`
	Show  *traktMediaObj `json:"show"`
	Movie *traktMediaObj `json:"movie"`
}) []TraktRef {
	out := make([]TraktRef, 0, len(rows))
	for _, r := range rows {
		if r.Show != nil && r.Show.Title != "" {
			out = append(out, TraktRef{
				TraktID:   r.Show.IDs.Trakt,
				Title:     r.Show.Title,
				NormTitle: NormalizeTitle(r.Show.Title),
				Format:    "series",
			})
		} else if r.Movie != nil && r.Movie.Title != "" {
			out = append(out, TraktRef{
				TraktID:   r.Movie.IDs.Trakt,
				Title:     r.Movie.Title,
				NormTitle: NormalizeTitle(r.Movie.Title),
				Format:    "movie",
			})
		}
	}
	return out
}

// FetchTraktUserCustomLists returns up to 6 personal Trakt custom lists with their items.
func FetchTraktUserCustomLists(ctx context.Context, clientID, accessToken string) ([]TraktCustomList, error) {
	if strings.TrimSpace(clientID) == "" || strings.TrimSpace(accessToken) == "" {
		return nil, nil
	}
	resp, err := traktRequest(ctx, http.MethodGet, "/users/me/lists", clientID, accessToken, nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("trakt users/me/lists status %d", resp.StatusCode)
	}
	var rawLists []struct {
		Name        string `json:"name"`
		Description string `json:"description"`
		ItemCount   int    `json:"item_count"`
		IDs         struct {
			Trakt int    `json:"trakt"`
			Slug  string `json:"slug"`
		} `json:"ids"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&rawLists); err != nil {
		return nil, err
	}
	out := make([]TraktCustomList, 0, min(6, len(rawLists)))
	for _, l := range rawLists {
		if len(out) >= 6 || l.IDs.Slug == "" {
			break
		}
		itemResp, err := traktRequest(ctx, http.MethodGet, fmt.Sprintf("/users/me/lists/%s/items?limit=40", url.PathEscape(l.IDs.Slug)), clientID, accessToken, nil)
		if err != nil || itemResp.StatusCode != http.StatusOK {
			if itemResp != nil {
				itemResp.Body.Close()
			}
			continue
		}
		var rows []struct {
			Type  string         `json:"type"`
			Show  *traktMediaObj `json:"show"`
			Movie *traktMediaObj `json:"movie"`
		}
		_ = json.NewDecoder(itemResp.Body).Decode(&rows)
		itemResp.Body.Close()
		out = append(out, TraktCustomList{
			ID:          l.IDs.Trakt,
			Name:        l.Name,
			Slug:        l.IDs.Slug,
			Description: l.Description,
			ItemCount:   l.ItemCount,
			Items:       decodeTraktListRefs(rows),
		})
	}
	return out, nil
}

// FetchTraktPublicListItems fetches a public Trakt list specified as "popular" or "username/list-slug".
func FetchTraktPublicListItems(ctx context.Context, clientID, listSpec string) (string, []TraktRef, error) {
	spec := strings.TrimSpace(listSpec)
	if strings.TrimSpace(clientID) == "" || spec == "" {
		return "", nil, nil
	}
	spec = strings.TrimPrefix(spec, "https://trakt.tv/")
	spec = strings.TrimPrefix(spec, "http://trakt.tv/")
	spec = strings.TrimPrefix(spec, "users/")
	spec = strings.Trim(spec, "/")

	if strings.EqualFold(spec, "popular") {
		resp, err := traktRequest(ctx, http.MethodGet, "/lists/popular?limit=1", clientID, "", nil)
		if err != nil {
			return "", nil, err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return "", nil, fmt.Errorf("trakt popular lists status %d", resp.StatusCode)
		}
		var lists []struct {
			List struct {
				Name string `json:"name"`
				IDs  struct {
					Trakt int `json:"trakt"`
				} `json:"ids"`
			} `json:"list"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&lists); err != nil || len(lists) == 0 {
			return "", nil, err
		}
		title := lists[0].List.Name
		itemResp, err := traktRequest(ctx, http.MethodGet, fmt.Sprintf("/lists/%d/items?limit=40", lists[0].List.IDs.Trakt), clientID, "", nil)
		if err != nil {
			return title, nil, err
		}
		defer itemResp.Body.Close()
		if itemResp.StatusCode != http.StatusOK {
			return title, nil, fmt.Errorf("trakt popular list items status %d", itemResp.StatusCode)
		}
		var rows []struct {
			Type  string         `json:"type"`
			Show  *traktMediaObj `json:"show"`
			Movie *traktMediaObj `json:"movie"`
		}
		if err := json.NewDecoder(itemResp.Body).Decode(&rows); err != nil {
			return title, nil, err
		}
		return title, decodeTraktListRefs(rows), nil
	}

	// username/list-slug (also handle username/lists/slug)
	spec = strings.Replace(spec, "/lists/", "/", 1)
	parts := strings.SplitN(spec, "/", 2)
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return "", nil, fmt.Errorf("invalid trakt list specifier")
	}
	userEsc, slugEsc := url.PathEscape(parts[0]), url.PathEscape(parts[1])
	title := parts[1]
	if metaResp, err := traktRequest(ctx, http.MethodGet, fmt.Sprintf("/users/%s/lists/%s", userEsc, slugEsc), clientID, "", nil); err == nil {
		if metaResp.StatusCode == http.StatusOK {
			var info struct {
				Name string `json:"name"`
			}
			if json.NewDecoder(metaResp.Body).Decode(&info) == nil && info.Name != "" {
				title = info.Name
			}
		}
		metaResp.Body.Close()
	}
	resp, err := traktRequest(ctx, http.MethodGet, fmt.Sprintf("/users/%s/lists/%s/items?limit=40", userEsc, slugEsc), clientID, "", nil)
	if err != nil {
		return title, nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return title, nil, fmt.Errorf("trakt user list items status %d", resp.StatusCode)
	}
	var rows []struct {
		Type  string         `json:"type"`
		Show  *traktMediaObj `json:"show"`
		Movie *traktMediaObj `json:"movie"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&rows); err != nil {
		return title, nil, err
	}
	return title, decodeTraktListRefs(rows), nil
}

// FetchTraktSeasonEpisodes fetches per-episode titles and synopses for a show season via Trakt.
func FetchTraktSeasonEpisodes(ctx context.Context, clientID string, traktID, season int) (map[int]EpisodeMetadataResult, error) {
	if strings.TrimSpace(clientID) == "" || traktID <= 0 || season <= 0 {
		return nil, nil
	}
	path := fmt.Sprintf("/shows/%d/seasons/%d?extended=full", traktID, season)
	resp, err := traktRequest(ctx, http.MethodGet, path, clientID, "", nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("trakt season status %d", resp.StatusCode)
	}
	var rows []struct {
		Season     int    `json:"season"`
		Number     int    `json:"number"`
		Title      string `json:"title"`
		Overview   string `json:"overview"`
		FirstAired string `json:"first_aired"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&rows); err != nil {
		return nil, err
	}
	out := make(map[int]EpisodeMetadataResult, len(rows))
	for _, r := range rows {
		if r.Number <= 0 {
			continue
		}
		out[r.Number] = EpisodeMetadataResult{
			EpisodeTitle:    strings.TrimSpace(r.Title),
			EpisodeOverview: strings.TrimSpace(r.Overview),
			AirDate:         strings.TrimSpace(r.FirstAired),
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

// FetchTraktMediaOverview fetches the main movie or series overview and release year from Trakt.
func FetchTraktMediaOverview(ctx context.Context, clientID, format string, traktID int) (string, int, error) {
	if strings.TrimSpace(clientID) == "" || traktID <= 0 {
		return "", 0, nil
	}
	seg := "shows"
	if format == "movie" {
		seg = "movies"
	}
	path := fmt.Sprintf("/%s/%d?extended=full", seg, traktID)
	resp, err := traktRequest(ctx, http.MethodGet, path, clientID, "", nil)
	if err != nil {
		return "", 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", 0, fmt.Errorf("trakt summary status %d", resp.StatusCode)
	}
	var obj struct {
		Overview string `json:"overview"`
		Year     int    `json:"year"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&obj); err != nil {
		return "", 0, err
	}
	return strings.TrimSpace(obj.Overview), obj.Year, nil
}
