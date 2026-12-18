package sportsengine

const (
	PrimaryCSVURL       = "https://raspy-sea-269e.adebayoor.workers.dev/api/ana.csv"
	PrimaryReferer      = "https://fullmatchreplays.net/"
	BackupPostsAPIURL   = "https://fullmatchshows.com/wp-json/wp/v2/posts?per_page=60&_embed=wp:featuredmedia"
	BackupCategoriesURL = "https://fullmatchshows.com/wp-json/wp/v2/categories?per_page=100&_fields=id,name,slug"
	BackupReferer       = "https://fullmatchshows.com/"
	CamelHomeMatchURL   = "https://api.cameltv.live/camel-service/ee/sports_live/home_match"
	CamelEPLLeagueURL   = "https://www.camel1.tv/r/league/English%20Premier%20League"
	CamelUCLLeagueURL   = "https://www.camel1.tv/r/league/UEFA%20Champions%20League"
	CamelLaLigaURL      = "https://www.camel1.tv/r/league/Spanish%20La%20Liga"
	CamelBundesligaURL  = "https://www.camel1.tv/r/league/German%20Bundesliga"
	CamelSerieAURL      = "https://www.camel1.tv/r/league/Italian%20Serie%20A"
	CamelLigue1URL      = "https://www.camel1.tv/r/league/French%20Ligue%201"
	CamelReferer        = "https://www.camel1.tv/"
	InvidiousAPIBase    = "https://yt.chocolatemoo53.com"

	ProviderPrimary   = "fullmatchreplays"
	ProviderBackup    = "fullmatchshows"
	ProviderCamelLive = "camel1"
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
	ID              string         `json:"id"`
	Title           string         `json:"title"`
	League          string         `json:"league"`
	MatchDate       string         `json:"matchDate"`
	DateLabel       string         `json:"dateLabel"`
	DaysAgo         int            `json:"daysAgo"`
	Provider        string         `json:"provider"`
	Languages       []string       `json:"languages"`
	Mirrors         []ReplayMirror `json:"mirrors"`
	CoverURL        string         `json:"coverUrl,omitempty"`
	HomeLogo        string         `json:"homeLogo,omitempty"`
	AwayLogo        string         `json:"awayLogo,omitempty"`
	CompetitionLogo string         `json:"competitionLogo,omitempty"`
	SourcePage      string         `json:"sourcePage,omitempty"`
	MatchEpoch      int64          `json:"-"`
	RowOrder        int            `json:"-"`
}

type MatchHighlight struct {
	ID              string         `json:"id"`
	Title           string         `json:"title"`
	League          string         `json:"league"`
	Channel         string         `json:"channel"`
	PublishedAt     string         `json:"publishedAt"`
	DateLabel       string         `json:"dateLabel"`
	DaysAgo         int            `json:"daysAgo"`
	IsExtended      bool           `json:"isExtended"`
	IsEPL           bool           `json:"isEpl,omitempty"`
	IsUCL           bool           `json:"isUcl,omitempty"`
	VideoID         string         `json:"videoId,omitempty"`
	EmbedURL        string         `json:"embedUrl"`
	WatchURL        string         `json:"watchUrl"`
	Thumbnail       string         `json:"thumbnail,omitempty"`
	HomeLogo        string         `json:"homeLogo,omitempty"`
	AwayLogo        string         `json:"awayLogo,omitempty"`
	CompetitionLogo string         `json:"competitionLogo,omitempty"`
	Mirrors         []ReplayMirror `json:"mirrors,omitempty"`
	Provider        string         `json:"provider"`
	PublishedTs     int64          `json:"-"`
}

type BroadcastMirror struct {
	Label      string `json:"label"`
	StreamURL  string `json:"streamUrl"`
	SourceType string `json:"sourceType"`
	Quality    string `json:"quality,omitempty"`
	Provider   string `json:"provider,omitempty"`
}

type MatchedBroadcastChannel struct {
	ChannelID   string            `json:"channelId"`
	ChannelName string            `json:"channelName"`
	Provider    string            `json:"provider,omitempty"`
	LogoURL     string            `json:"logoUrl,omitempty"`
	StreamURL   string            `json:"streamUrl"`
	SourceType  string            `json:"sourceType,omitempty"`
	Mirrors     []BroadcastMirror `json:"mirrors,omitempty"`
}

type MatchFixture struct {
	ID              string                    `json:"id"`
	Title           string                    `json:"title"`
	HomeTeam        string                    `json:"homeTeam"`
	AwayTeam        string                    `json:"awayTeam"`
	HomeLogo        string                    `json:"homeLogo,omitempty"`
	AwayLogo        string                    `json:"awayLogo,omitempty"`
	Competition     string                    `json:"competition"`
	CompetitionID   string                    `json:"competitionId,omitempty"`
	CompetitionLogo string                    `json:"competitionLogo,omitempty"`
	CoverURL        string                    `json:"coverUrl,omitempty"`
	MatchTimeUnix   int64                     `json:"matchTime"`
	KickoffISO      string                    `json:"kickoffIso"`
	DateLabel       string                    `json:"dateLabel"`
	TimeLabel       string                    `json:"timeLabel"`
	IsLive          bool                      `json:"isLive"`
	IsEPL           bool                      `json:"isEpl,omitempty"`
	IsUCL           bool                      `json:"isUcl,omitempty"`
	StatusText      string                    `json:"statusText"`
	ScoreText       string                    `json:"scoreText,omitempty"`
	PriorityScore   int                       `json:"priorityScore"`
	Mirrors         []ReplayMirror            `json:"mirrors,omitempty"`
	Broadcasters    []string                  `json:"broadcasters,omitempty"`
	BroadcasterKeys []string                  `json:"broadcasterKeys,omitempty"`
	MatchedChannels []MatchedBroadcastChannel `json:"matchedChannels,omitempty"`
	Provider        string                    `json:"provider"`
}

type HighlightFeedSource struct {
	ChannelID         string
	ChannelName       string
	DefaultLeague     string
	RequireSoccerHint bool
}

type ReplaysResponse struct {
	Ok               bool             `json:"ok"`
	Replays          []MatchReplay    `json:"replays"`
	Highlights       []MatchHighlight `json:"highlights"`
	Fixtures         []MatchFixture   `json:"fixtures,omitempty"`
	UpcomingFixtures []MatchFixture   `json:"upcomingFixtures,omitempty"`
	Leagues          []string         `json:"leagues"`
	Source     string           `json:"source"`
	UpdatedAt  string           `json:"updatedAt,omitempty"`
	Error      string           `json:"error,omitempty"`
}
