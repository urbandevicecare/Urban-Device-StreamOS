package sportsengine

const (
	PrimaryCSVURL       = "https://raspy-sea-269e.adebayoor.workers.dev/api/ana.csv"
	PrimaryReferer      = "https://fullmatchreplays.net/"
	BackupPostsAPIURL   = "https://fullmatchshows.com/wp-json/wp/v2/posts?per_page=50&_fields=id,date,title,link,content,categories"
	BackupCategoriesURL = "https://fullmatchshows.com/wp-json/wp/v2/categories?per_page=100&_fields=id,name,slug"
	BackupReferer       = "https://fullmatchshows.com/"

	ProviderPrimary   = "fullmatchreplays"
	ProviderBackup    = "fullmatchshows"
	ProviderYouTubeHL = "youtube-official"
)

type ReplayMirror struct {
	Label    string `json:"label"`
	Host     string `json:"host"`
	Language string `json:"language"`
	URL      string `json:"url"`
	EmbedURL string `json:"embedUrl"`
	Provider string `json:"provider"`
}

type MatchReplay struct {
	ID         string         `json:"id"`
	Title      string         `json:"title"`
	League     string         `json:"league"`
	MatchDate  string         `json:"matchDate"`
	DateLabel  string         `json:"dateLabel"`
	DaysAgo    int            `json:"daysAgo"`
	Provider   string         `json:"provider"`
	Languages  []string       `json:"languages"`
	Mirrors    []ReplayMirror `json:"mirrors"`
	SourcePage string         `json:"sourcePage,omitempty"`
	MatchEpoch int64          `json:"-"`
	RowOrder   int            `json:"-"`
}

type MatchHighlight struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	League      string `json:"league"`
	Channel     string `json:"channel"`
	PublishedAt string `json:"publishedAt"`
	DateLabel   string `json:"dateLabel"`
	DaysAgo     int    `json:"daysAgo"`
	IsExtended  bool   `json:"isExtended"`
	VideoID     string `json:"videoId,omitempty"`
	EmbedURL    string `json:"embedUrl"`
	WatchURL    string `json:"watchUrl"`
	Thumbnail   string `json:"thumbnail,omitempty"`
	Provider    string `json:"provider"`
	PublishedTs int64  `json:"-"`
}

type HighlightFeedSource struct {
	ChannelID         string
	ChannelName       string
	DefaultLeague     string
	RequireSoccerHint bool
}

type ReplaysResponse struct {
	Ok         bool             `json:"ok"`
	Replays    []MatchReplay    `json:"replays"`
	Highlights []MatchHighlight `json:"highlights"`
	Leagues    []string         `json:"leagues"`
	Source     string           `json:"source"`
	UpdatedAt  string           `json:"updatedAt,omitempty"`
	Error      string           `json:"error,omitempty"`
}
