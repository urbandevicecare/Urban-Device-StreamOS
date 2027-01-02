package sportsengine

import (
	"encoding/json"
	"encoding/xml"
	"regexp"
	"strings"
	"time"
)

var excludedFootballRe = regexp.MustCompile(`(?i)\b(?:nfl|nba|nhl|mlb|ncaa|touchdown|quarterback|nascar|indycar|pga\s+tour|formula\s+1|wwe|ufc|cricket|wsl|women|women's|womens|femminile|femenina|frauen|ladies|uswnt|u17|u18|u19|u20|u21|u23|premier\s+league\s+2|efl\s+trophy|next\s+gen|academy)\b`)

// DefaultHighlightFeeds lists verified official football YouTube Atom RSS feeds
// focused on English Premier League, UEFA Champions League, and top European leagues.
var DefaultHighlightFeeds = []HighlightFeedSource{
	{ChannelID: "UCET00YnetHT7tOpu12v8jxg", ChannelName: "CBS Sports Golazo", DefaultLeague: "UEFA Champions League", RequireSoccerHint: true},
	{ChannelID: "UCNAf1k0yIjyGu3k9BwAg3lg", ChannelName: "Sky Sports Premier League", DefaultLeague: "Premier League"},
	{ChannelID: "UCpryVRk_VDudG8SHXgWcG0w", ChannelName: "Arsenal", DefaultLeague: "Premier League"},
	{ChannelID: "UC9LQwHZoucFT94I2h6JOcjw", ChannelName: "Liverpool FC", DefaultLeague: "Premier League"},
	{ChannelID: "UCU2PacFf99vhb3hNiYDmxww", ChannelName: "Chelsea FC", DefaultLeague: "Premier League"},
	{ChannelID: "UCBJeMCIeLQos7wacox4hmLQ", ChannelName: "Serie A", DefaultLeague: "Serie A"},
	{ChannelID: "UC6UL29enLNe4mqwTfAyeNuw", ChannelName: "Bundesliga", DefaultLeague: "Bundesliga"},
	{ChannelID: "UCqZQlzSHbVJrwrn5XvzrzcA", ChannelName: "NBC Sports", DefaultLeague: "Premier League", RequireSoccerHint: true},
}

// HighlightSearchQueries lists reliable Invidious search queries for fresh EPL, UCL, and European highlights.
var HighlightSearchQueries = []struct {
	Query  string
	League string
}{
	{Query: "Premier League highlights", League: "Premier League"},
	{Query: "UEFA Champions League extended highlights", League: "UEFA Champions League"},
	{Query: "Carabao Cup FA Cup highlights", League: "EFL Cup"},
	{Query: "La Liga Serie A Bundesliga highlights", League: "La Liga"},
}

type atomFeed struct {
	Title   string      `xml:"title"`
	Entries []atomEntry `xml:"entry"`
}

type atomEntry struct {
	Title     string `xml:"title"`
	VideoID   string `xml:"videoId"`
	Published string `xml:"published"`
	Updated   string `xml:"updated"`
	Link      struct {
		Href string `xml:"href,attr"`
	} `xml:"link"`
	Group struct {
		Description string `xml:"description"`
		Thumbnail   struct {
			URL string `xml:"url,attr"`
		} `xml:"thumbnail"`
	} `xml:"group"`
}

// YouTubeFeedURL builds the public Atom RSS feed URL for a YouTube channel.
func YouTubeFeedURL(channelID string) string {
	return "https://www.youtube.com/feeds/videos.xml?channel_id=" + strings.TrimSpace(channelID)
}

// ParseYouTubeHighlightsFeed extracts match highlights and extended highlights from a YouTube Atom XML feed.
func ParseYouTubeHighlightsFeed(rawXML string, src HighlightFeedSource, now time.Time) []MatchHighlight {
	trimmed := strings.TrimSpace(rawXML)
	if trimmed == "" {
		return nil
	}
	var feed atomFeed
	if err := xml.Unmarshal([]byte(trimmed), &feed); err != nil || len(feed.Entries) == 0 {
		return nil
	}

	channelName := strings.TrimSpace(src.ChannelName)
	if channelName == "" {
		channelName = strings.TrimSpace(feed.Title)
	}

	out := make([]MatchHighlight, 0, len(feed.Entries))
	for _, entry := range feed.Entries {
		title := strings.Join(strings.Fields(strings.TrimSpace(entry.Title)), " ")
		videoID := strings.TrimSpace(entry.VideoID)
		if title == "" || videoID == "" {
			continue
		}

		lower := strings.ToLower(title)
		lowerDesc := strings.ToLower(entry.Group.Description)
		if strings.HasPrefix(lower, "live ") || strings.HasPrefix(lower, "live:") {
			continue
		}
		isHighlight := strings.Contains(lower, "highlight") ||
			strings.Contains(lower, "extended") ||
			strings.Contains(lower, "top goals") ||
			strings.Contains(lower, "all goals") ||
			strings.Contains(lower, "sintesi")
		if !isHighlight {
			continue
		}

		if src.RequireSoccerHint && !containsSoccerHint(lower+" "+lowerDesc) {
			continue
		}

		pubTime, err := time.Parse(time.RFC3339, strings.TrimSpace(entry.Published))
		if err != nil {
			pubTime, err = time.Parse(time.RFC3339, strings.TrimSpace(entry.Updated))
			if err != nil {
				pubTime = now.UTC()
			}
		}
		pubUTC := pubTime.UTC()
		pubDay := time.Date(pubUTC.Year(), pubUTC.Month(), pubUTC.Day(), 0, 0, 0, 0, time.UTC)

		isExtended := strings.Contains(lower, "extended") || strings.Contains(lower, "maxi sintesi")
		league := inferHighlightLeague(lower+" "+lowerDesc, src.DefaultLeague)
		if isNonFootballNoise(lower + " " + lowerDesc) {
			continue
		}
		thumb := strings.TrimSpace(entry.Group.Thumbnail.URL)
		if thumb == "" {
			thumb = "https://i.ytimg.com/vi/" + videoID + "/hqdefault.jpg"
		}
		watchURL := strings.TrimSpace(entry.Link.Href)
		if watchURL == "" {
			watchURL = "https://www.youtube.com/watch?v=" + videoID
		}
		embedURL := "https://www.youtube-nocookie.com/embed/" + videoID + "?autoplay=1&rel=0&modestbranding=1&iv_load_policy=3"
		lowerLeague := strings.ToLower(league)
		isEPL := strings.Contains(lowerLeague, "premier league")
		isUCL := IsMajorEuropeanCompetition("", league) && strings.Contains(lowerLeague, "champions league")

		out = append(out, MatchHighlight{
			ID:          "hl_" + videoID,
			Title:       title,
			League:      league,
			Channel:     channelName,
			PublishedAt: pubUTC.Format(time.RFC3339),
			DateLabel:   pubUTC.Format("02 Jan 2006"),
			DaysAgo:     calcDaysAgo(pubDay, now),
			IsExtended:  isExtended,
			IsEPL:       isEPL,
			IsUCL:       isUCL,
			VideoID:     videoID,
			EmbedURL:    embedURL,
			WatchURL:    watchURL,
			Thumbnail:   thumb,
			Mirrors: []ReplayMirror{{
				Label:    channelName + " • HD",
				Host:     "youtube",
				Language: "en",
				URL:      watchURL,
				EmbedURL: embedURL,
				Provider: ProviderYouTubeHL,
			}},
			Provider:    ProviderYouTubeHL,
			PublishedTs: pubUTC.Unix(),
		})
	}
	return out
}

type invidiousSearchItem struct {
	Type            string `json:"type"`
	Title           string `json:"title"`
	VideoID         string `json:"videoId"`
	Author          string `json:"author"`
	Published       int64  `json:"published"`
	LengthSeconds   int    `json:"lengthSeconds"`
	VideoThumbnails []struct {
		Quality string `json:"quality"`
		URL     string `json:"url"`
		Width   int    `json:"width"`
	} `json:"videoThumbnails"`
}

// ParseInvidiousSearchHighlights parses Invidious /api/v1/search JSON into soccer highlights.
func ParseInvidiousSearchHighlights(rawJSON string, defaultLeague string, now time.Time) []MatchHighlight {
	var items []invidiousSearchItem
	if err := json.Unmarshal([]byte(rawJSON), &items); err != nil || len(items) == 0 {
		return nil
	}

	out := make([]MatchHighlight, 0, len(items))
	for _, it := range items {
		if it.Type != "" && it.Type != "video" {
			continue
		}
		vid := strings.TrimSpace(it.VideoID)
		title := strings.Join(strings.Fields(strings.TrimSpace(it.Title)), " ")
		if vid == "" || title == "" {
			continue
		}
		// Skip sub-60s shorts/clips and 3h livestreams
		if it.LengthSeconds > 0 && (it.LengthSeconds < 60 || it.LengthSeconds > 3600) {
			continue
		}
		lower := strings.ToLower(title)
		if isNonFootballNoise(lower) {
			continue
		}
		if !containsHighlightCue(lower) {
			continue
		}
		pubUTC := now.UTC()
		if it.Published > 0 {
			pubUTC = time.Unix(it.Published, 0).UTC()
		}
		pubDay := time.Date(pubUTC.Year(), pubUTC.Month(), pubUTC.Day(), 0, 0, 0, 0, time.UTC)
		league := inferHighlightLeague(lower, defaultLeague)
		lowerLeague := strings.ToLower(league)
		isEPL := strings.Contains(lowerLeague, "premier league")
		isUCL := IsMajorEuropeanCompetition("", league) && strings.Contains(lowerLeague, "champions league")
		channel := strings.TrimSpace(it.Author)
		if channel == "" {
			channel = "Official Broadcast"
		}
		thumb := "https://i.ytimg.com/vi/" + vid + "/hqdefault.jpg"
		for _, t := range it.VideoThumbnails {
			if (t.Quality == "maxres" || t.Quality == "sddefault" || t.Quality == "high") && strings.HasPrefix(t.URL, "http") {
				thumb = t.URL
				break
			}
		}
		watchURL := "https://www.youtube.com/watch?v=" + vid
		embedURL := "https://www.youtube-nocookie.com/embed/" + vid + "?autoplay=1&rel=0&modestbranding=1&iv_load_policy=3"
		out = append(out, MatchHighlight{
			ID:          "hl_" + vid,
			Title:       title,
			League:      league,
			Channel:     channel,
			PublishedAt: pubUTC.Format(time.RFC3339),
			DateLabel:   pubUTC.Format("02 Jan 2006"),
			DaysAgo:     calcDaysAgo(pubDay, now),
			IsExtended:  strings.Contains(lower, "extended"),
			IsEPL:       isEPL,
			IsUCL:       isUCL,
			VideoID:     vid,
			EmbedURL:    embedURL,
			WatchURL:    watchURL,
			Thumbnail:   thumb,
			Mirrors: []ReplayMirror{{
				Label:    channel + " • HD",
				Host:     "youtube",
				Language: "en",
				URL:      watchURL,
				EmbedURL: embedURL,
				Provider: ProviderYouTubeHL,
			}},
			Provider:    ProviderYouTubeHL,
			PublishedTs: pubUTC.Unix(),
		})
	}
	return out
}

func containsHighlightCue(lower string) bool {
	return strings.Contains(lower, "highlight") ||
		strings.Contains(lower, "extended") ||
		strings.Contains(lower, "all goals")
}

func isNonFootballNoise(lower string) bool {
	return excludedFootballRe.MatchString(lower)
}

func containsSoccerHint(text string) bool {
	for _, kw := range []string{
		"premier league",
		"champions league",
		"europa league",
		"conference league",
		"la liga",
		"laliga",
		"serie a",
		"bundesliga",
		"ligue 1",
		"fa cup",
		"carabao cup",
		"efl",
		"usmnt",
		"uswnt",
		"mls",
		"soccer",
		"football",
	} {
		if strings.Contains(text, kw) {
			if kw == "football" && (strings.Contains(text, "ncaa football") || strings.Contains(text, "nfl") || strings.Contains(text, "quarterback") || strings.Contains(text, "touchdown")) {
				continue
			}
			return true
		}
	}
	return false
}

func inferHighlightLeague(text string, fallback string) string {
	switch {
	case strings.Contains(text, "champions league") || strings.Contains(text, "#ucl"):
		return "UEFA Champions League"
	case strings.Contains(text, "europa league") || strings.Contains(text, "#uel"):
		return "UEFA Europa League"
	case strings.Contains(text, "conference league"):
		return "UEFA Conference League"
	case strings.Contains(text, "premier league") || strings.Contains(text, "#epl"):
		return "Premier League"
	case strings.Contains(text, "serie a"):
		return "Serie A"
	case strings.Contains(text, "bundesliga"):
		return "Bundesliga"
	case strings.Contains(text, "la liga") || strings.Contains(text, "laliga"):
		return "La Liga"
	case strings.Contains(text, "ligue 1"):
		return "Ligue 1"
	case strings.Contains(text, "carabao") || strings.Contains(text, "efl cup"):
		return "EFL Cup"
	case strings.Contains(text, "coppa italia"):
		return "Coppa Italia"
	case strings.Contains(text, "copa del rey"):
		return "Copa del Rey"
	case strings.Contains(text, "dfb-pokal") || strings.Contains(text, "dfb pokal"):
		return "DFB-Pokal"
	case strings.Contains(text, "coupe de france"):
		return "Coupe de France"
	case strings.Contains(text, "fa cup"):
		return "FA Cup"
	case strings.Contains(text, "efl") || strings.Contains(text, "championship"):
		return "EFL Championship"
	default:
		if fallback != "" {
			return fallback
		}
		return "Football"
	}
}
