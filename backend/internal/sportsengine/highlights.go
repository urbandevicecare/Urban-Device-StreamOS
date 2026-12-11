package sportsengine

import (
	"encoding/xml"
	"strings"
	"time"
)

// DefaultHighlightFeeds lists verified official football YouTube Atom RSS feeds
// (no API key required) that publish match highlights and extended highlights.
var DefaultHighlightFeeds = []HighlightFeedSource{
	{ChannelID: "UCET00YnetHT7tOpu12v8jxg", ChannelName: "CBS Sports Golazo", DefaultLeague: "Champions & EFL"},
	{ChannelID: "UCNAf1k0yIjyGu3k9BwAg3lg", ChannelName: "Sky Sports Premier League", DefaultLeague: "Premier League"},
	{ChannelID: "UCG5qGWdu8nIRZqJ_GgDwQ-w", ChannelName: "Premier League", DefaultLeague: "Premier League"},
	{ChannelID: "UCBJeMCIeLQos7wacox4hmLQ", ChannelName: "Serie A", DefaultLeague: "Serie A"},
	{ChannelID: "UC6UL29enLNe4mqwTfAyeNuw", ChannelName: "Bundesliga", DefaultLeague: "Bundesliga"},
	{ChannelID: "UCqZQlzSHbVJrwrn5XvzrzcA", ChannelName: "NBC Sports", DefaultLeague: "Premier League", RequireSoccerHint: true},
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
		thumb := strings.TrimSpace(entry.Group.Thumbnail.URL)
		if thumb == "" {
			thumb = "https://i.ytimg.com/vi/" + videoID + "/hqdefault.jpg"
		}
		watchURL := strings.TrimSpace(entry.Link.Href)
		if watchURL == "" {
			watchURL = "https://www.youtube.com/watch?v=" + videoID
		}

		out = append(out, MatchHighlight{
			ID:          "hl_" + videoID,
			Title:       title,
			League:      league,
			Channel:     channelName,
			PublishedAt: pubUTC.Format(time.RFC3339),
			DateLabel:   pubUTC.Format("02 Jan 2006"),
			DaysAgo:     calcDaysAgo(pubDay, now),
			IsExtended:  isExtended,
			VideoID:     videoID,
			EmbedURL:    "https://www.youtube-nocookie.com/embed/" + videoID + "?autoplay=1&rel=0",
			WatchURL:    watchURL,
			Thumbnail:   thumb,
			Provider:    ProviderYouTubeHL,
			PublishedTs: pubUTC.Unix(),
		})
	}
	return out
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
	case strings.Contains(text, "efl") || strings.Contains(text, "carabao") || strings.Contains(text, "championship"):
		return "EFL"
	case strings.Contains(text, "fa cup"):
		return "FA Cup"
	default:
		if fallback != "" {
			return fallback
		}
		return "Football"
	}
}
