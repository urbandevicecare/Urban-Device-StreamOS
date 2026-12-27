package animeengine

const (
	ProviderAH     = "ah"
	ProviderLD     = "ld"
	ProviderHA     = "ha"
	ProviderAX     = "ax"
	AHBase         = "https://animeheaven.me/"
	LDBase         = "https://luciferdonghua.in/"
	AXBase         = "https://animexin.dev/"
	HiAnimeBase    = "https://hianimes.se/"
	HiAnimeAPIBase = "https://animehot.cc/api"
	MegaPlayBase   = "https://megaplay.buzz"
)

type CatalogItem struct {
	ID               string   `json:"id"`
	Provider         string   `json:"provider"`
	Type             string   `json:"type"`
	Title            string   `json:"title"`
	Genre            string   `json:"genre"`
	Rating           string   `json:"rating"`
	Duration         string   `json:"duration"`
	Desc             string   `json:"desc"`
	Poster           string   `json:"poster"`
	Banner           string   `json:"banner"`
	DetailURL        string   `json:"detailUrl"`
	CurrentEp        int      `json:"currentEp"`
	TotalEps         int      `json:"totalEps"`
	Badge            string   `json:"badge"`
	PriorityTags     []string `json:"priorityTags,omitempty"`
	ReleaseYear      int      `json:"releaseYear,omitempty"`
	LatestEpisodeURL string   `json:"latestEpisodeUrl,omitempty"`
	SectionRank      int      `json:"-"`
}

type SyncResult struct {
	TotalSynced         int `json:"totalSynced"`
	AHCount             int `json:"ahCount"`
	LDCount             int `json:"ldCount"`
	AXCount             int `json:"axCount,omitempty"`
	HACount             int `json:"haCount,omitempty"`
	NewEpisodesDetected int `json:"newEpisodesDetected"`
	SourcesUpdated      int `json:"sourcesUpdated"`
}

type EpisodeItem struct {
	Season      int    `json:"season"`
	SeasonLabel string `json:"seasonLabel,omitempty"`
	Number      string `json:"number"`
	NumericNum  int    `json:"numericNum"`
	Title       string `json:"title"`
	Target      string `json:"target"`
	TimeAgo     string `json:"timeAgo"`
}

type ShowDetails struct {
	ID           string        `json:"id"`
	Provider     string        `json:"provider"`
	DetailURL    string        `json:"detailUrl"`
	Title        string        `json:"title"`
	Desc         string        `json:"desc"`
	Genre        string        `json:"genre"`
	Rating       string        `json:"rating"`
	Year         string        `json:"year"`
	Poster       string        `json:"poster"`
	Banner       string        `json:"banner"`
	SeasonsCount int           `json:"seasonsCount"`
	TotalEps     int           `json:"totalEps"`
	Episodes     []EpisodeItem `json:"episodes"`
}

type StreamResolution struct {
	StreamType  string   `json:"streamType"`
	URLs        []string `json:"urls"`
	DurationSec int      `json:"durationSec"`
}

type CatalogResponse struct {
	Ok     bool          `json:"ok"`
	Series []CatalogItem `json:"series"`
	Movies []CatalogItem `json:"movies"`
	Error  string        `json:"error,omitempty"`
}

type SearchResponse struct {
	Ok    bool          `json:"ok"`
	Query string        `json:"query"`
	Items []CatalogItem `json:"items"`
	Error string        `json:"error,omitempty"`
}
