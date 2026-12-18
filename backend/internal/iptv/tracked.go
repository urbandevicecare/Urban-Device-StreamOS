package iptv

import (
	"context"
	"embed"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"

	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed tracked_data/*.json
var trackedDataFS embed.FS

type rawTrackedEntry struct {
	Name          string `json:"name"`
	Type          string `json:"type"`
	Region        string `json:"region"`
	Language      string `json:"language"`
	SportCategory string `json:"sport_category"`
	Category      string `json:"category"`
	EPGIDHint     string `json:"epg_id_hint"`
	LogoURL       string `json:"logo_url,omitempty"`
	Description   string `json:"description,omitempty"`
}

// TrackedChannelSpec defines a curated high-priority channel tracked in Postgres & memory across Sports, Series/Movies, Africa/Local, Music, Kids, Docs, and News.
type TrackedChannelSpec struct {
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	CanonicalKey  string   `json:"canonicalKey"`
	PartGroup     string   `json:"partGroup"`
	ChannelType   string   `json:"channelType"`
	Region        string   `json:"region"`
	Language      string   `json:"language"`
	SportCategory string   `json:"sportCategory"`
	UICategory    string   `json:"uiCategory"`
	EPGIDHint     string   `json:"epgIdHint"`
	LogoURL       string   `json:"logoUrl"`
	Description   string   `json:"description"`
	PriorityRank  int      `json:"priorityRank"`
	IsActive      bool     `json:"isActive"`
	MatchKeys     []string `json:"matchKeys,omitempty"`
	HintBase      string   `json:"hintBase,omitempty"`
}

var (
	trackedMu        sync.RWMutex
	trackedList      []TrackedChannelSpec
	trackedByKey     map[string]TrackedChannelSpec
	trackedByHint    map[string]TrackedChannelSpec
	rangeDashRe      = regexp.MustCompile(`(\d+)\s*[–-]\s*(\d+)`)
	trackedLogoCache sync.Map // canonicalKey -> discovered HD logo URL
)

func init() {
	RefreshTrackedRegistryInMemory(loadEmbeddedTrackedChannels())
}

func foldDiacritics(s string) string {
	return strings.NewReplacer(
		"á", "a", "Á", "A",
		"é", "e", "É", "E",
		"í", "i", "Í", "I",
		"ó", "o", "Ó", "O",
		"ú", "u", "Ú", "U",
		"ñ", "n", "Ñ", "N",
		"ü", "u", "Ü", "U",
		"ö", "o", "Ö", "O",
		"ä", "a", "Ä", "A",
	).Replace(s)
}

func slugTrackedID(group, name string) string {
	base := nonAlnumRe.ReplaceAllString(strings.ToLower(foldDiacritics(name)), "_")
	base = strings.Trim(base, "_")
	g := nonAlnumRe.ReplaceAllString(strings.ToLower(group), "_")
	g = strings.Trim(g, "_")
	if g == "" {
		return base
	}
	return g + "__" + base
}

func resolveTrackedUICategory(grp, catDesc string) string {
	lowCat := strings.ToLower(catDesc)
	switch grp {
	case "English_Premier_League", "UEFA_Champions_League_And_Europe", "La_Liga_Serie_A_Bundesliga_Domestic", "Formula_1", "Boxing", "Wrestling_WWE_AEW":
		return "Sports"
	case "Music":
		return "Music"
	case "Cartoons_And_Kids":
		return "Kids"
	case "Documentaries_And_Wildlife":
		return "Documentary"
	case "Global_News":
		return "News"
	default:
		if strings.Contains(lowCat, "movie") || strings.Contains(lowCat, "cinema") || strings.Contains(lowCat, "film") {
			if !strings.Contains(lowCat, "series") && !strings.Contains(lowCat, "drama") && !strings.Contains(lowCat, "soaps") && !strings.Contains(lowCat, "entertainment") {
				return "Movies"
			}
			// Cinema/Movie-focused networks
			if strings.Contains(lowCat, "action movies") || strings.Contains(lowCat, "classic movies") || strings.Contains(lowCat, "romance & family movies") ||
				strings.Contains(lowCat, "blockbuster") || strings.Contains(lowCat, "premiere") || strings.Contains(lowCat, "new release movies") || strings.Contains(lowCat, "local movies") {
				return "Movies"
			}
		}
		if strings.Contains(lowCat, "sport") && !strings.Contains(lowCat, "series") {
			return "Sports"
		}
		return "Entertainment"
	}
}

func defaultTrackedDescription(spec TrackedChannelSpec) string {
	groupLabel := strings.ReplaceAll(spec.PartGroup, "_", " ")
	switch spec.PartGroup {
	case "English_Premier_League":
		groupLabel = "English Premier League"
	case "UEFA_Champions_League_And_Europe":
		groupLabel = "UEFA Champions League & European Football"
	case "La_Liga_Serie_A_Bundesliga_Domestic":
		groupLabel = "La Liga, Serie A, Bundesliga & Domestic Cups"
	case "Formula_1":
		groupLabel = "Formula 1 Grand Prix, Qualifying & Sprint"
	case "Boxing":
		groupLabel = "Championship Boxing & Combat Sports"
	case "Wrestling_WWE_AEW":
		groupLabel = "WWE & AEW Pro Wrestling"
	case "US_Premium_And_Cable":
		groupLabel = "US Premium & Cable"
	case "UK_Flagship_And_Cinema":
		groupLabel = "UK Flagship & Cinema"
	case "Kenya_Local_And_PayTV":
		groupLabel = "Kenya Local & Pay TV"
	case "South_Africa_And_PanAfrican_DStv":
		groupLabel = "South Africa & Pan-African DStv"
	case "Cartoons_And_Kids":
		groupLabel = "Cartoons & Kids"
	case "Documentaries_And_Wildlife":
		groupLabel = "Documentaries & Wildlife"
	case "Global_News":
		groupLabel = "Global News"
	case "Global_Movies_And_Series":
		groupLabel = "Global Movies & Series"
	case "Lifestyle_And_Reality_Entertainment":
		groupLabel = "Lifestyle & Reality Entertainment"
	}
	if spec.Region != "" && spec.SportCategory != "" {
		return fmt.Sprintf("%s • %s (%s, %s).", groupLabel, spec.SportCategory, spec.Region, spec.Language)
	}
	if spec.Region != "" {
		return fmt.Sprintf("%s (%s).", groupLabel, spec.Region)
	}
	return groupLabel
}

func expandTrackedMatchKeys(name, epgHint string) ([]string, string) {
	seen := make(map[string]bool)
	var keys []string
	add := func(k string) {
		k = strings.TrimSpace(k)
		if len(k) >= 2 || k == "e" {
			if !seen[k] {
				seen[k] = true
				keys = append(keys, k)
			}
		}
	}

	folded := foldDiacritics(name)
	// Strip parenthetical qualifiers like (France), (Africa), (DStv 101), (formerly FOX)
	noParen := regexp.MustCompile(`\([^)]*\)`).ReplaceAllString(folded, " ")
	add(normalizeChannelKey(folded))
	add(normalizeChannelKey(noParen))

	// Handle "E! Entertainment" -> add "eentertainment" explicitly
	if strings.HasPrefix(strings.ToLower(strings.TrimSpace(noParen)), "e!") {
		add("eentertainment")
		add("eentertainmenttelevision")
	}
	if strings.Contains(strings.ToLower(noParen), "m movies+") {
		add("mmovies1")
		add("mmovies2")
		add("mmovies3")
		add("mmovies4")
	}

	// Split "/" alternatives carefully (handle "HBO 2 / Hits / Signature", "M-Net Movies 1 / 2 / 3 / 4", "Universo / Telemundo")
	parts := strings.Split(noParen, "/")
	if len(parts) > 1 {
		firstTokens := strings.Fields(strings.TrimSpace(parts[0]))
		for idx, p := range parts {
			part := strings.TrimSpace(p)
			if part == "" {
				continue
			}
			isShortSuffix := idx > 0 && len(strings.Fields(part)) == 1 && (len(part) <= 4 || strings.EqualFold(part, "Select") ||
				strings.EqualFold(part, "Hits") || strings.EqualFold(part, "Signature") || strings.EqualFold(part, "Thriller") ||
				strings.EqualFold(part, "Arena") || strings.EqualFold(part, "One") || strings.EqualFold(part, "Extra") ||
				strings.EqualFold(part, "Stars") || strings.EqualFold(part, "Legends") || strings.EqualFold(part, "Africa") ||
				strings.EqualFold(part, "Epic"))
			if isShortSuffix && len(firstTokens) >= 2 {
				combined := strings.Join(firstTokens[:len(firstTokens)-1], " ") + " " + part
				add(normalizeChannelKey(combined))
				continue
			}
			// Keep standalone alternative name unless it's ambiguous like single number
			isDigitsOnly := true
			for _, ch := range part {
				if ch < '0' || ch > '9' {
					isDigitsOnly = false
					break
				}
			}
			if !isDigitsOnly {
				add(normalizeChannelKey(part))
			}
			if idx > 0 && len(firstTokens) >= 2 && len(strings.Fields(part)) <= 2 {
				combined := strings.Join(firstTokens[:len(firstTokens)-1], " ") + " " + part
				add(normalizeChannelKey(combined))
				if len(firstTokens) >= 3 {
					combined2 := strings.Join(firstTokens[:len(firstTokens)-2], " ") + " " + part
					add(normalizeChannelKey(combined2))
				}
			}
		}
	}

	// Expand numbered ranges like "Canal+ Sport 1–5", "beIN Sports 1–9", "Sport TV 1–6"
	if m := rangeDashRe.FindStringSubmatch(noParen); len(m) == 3 {
		startN, err1 := strconv.Atoi(m[1])
		endN, err2 := strconv.Atoi(m[2])
		if err1 == nil && err2 == nil && endN >= startN && endN-startN <= 12 {
			prefix := strings.TrimSpace(noParen[:strings.Index(noParen, m[0])])
			suffix := strings.TrimSpace(noParen[strings.Index(noParen, m[0])+len(m[0]):])
			add(normalizeChannelKey(prefix + " " + suffix))
			for n := startN; n <= endN; n++ {
				add(normalizeChannelKey(fmt.Sprintf("%s %d %s", prefix, n, suffix)))
			}
		}
	}

	// Expand "&" numbered combos like "DAZN 1 & 2"
	if strings.Contains(noParen, "1 & 2") {
		base := strings.TrimSpace(strings.ReplaceAll(noParen, "1 & 2", ""))
		add(normalizeChannelKey(base))
		add(normalizeChannelKey(base + " 1"))
		add(normalizeChannelKey(base + " 2"))
	}

	hintBase := ""
	if h := strings.TrimSpace(epgHint); h != "" && !strings.EqualFold(h, "API_Schedule_Only") {
		rawBase := strings.Split(strings.ToLower(h), ".")[0]
		hintBase = normalizeChannelKey(rawBase)
		add(hintBase)
		add(rawBase)
	}

	return keys, hintBase
}

func resolveTrackedUICategoryForChannel(grp, name, catDesc string) string {
	uiCat := resolveTrackedUICategory(grp, catDesc)
	lowName := strings.ToLower(strings.TrimSpace(name))
	if uiCat == "Sports" && !strings.Contains(lowName, "sports") && !strings.Contains(lowName, "deportes") {
		if strings.Contains(lowName, "telemundo") ||
			strings.Contains(lowName, "univision") ||
			strings.Contains(lowName, "usa network") ||
			strings.Contains(lowName, "peacock") ||
			lowName == "nbc" {
			return "Entertainment"
		}
	}
	return uiCat
}

func loadEmbeddedTrackedChannels() []TrackedChannelSpec {
	files := []struct {
		path       string
		groupOrder []string
	}{
		{
			path:       "tracked_data/epl_and_uefa.json",
			groupOrder: []string{"English_Premier_League", "UEFA_Champions_League_And_Europe"},
		},
		{
			path:       "tracked_data/european_domestic_leagues.json",
			groupOrder: []string{"La_Liga_Serie_A_Bundesliga_Domestic"},
		},
		{
			path:       "tracked_data/f1_boxing_wrestling.json",
			groupOrder: []string{"Formula_1", "Boxing", "Wrestling_WWE_AEW"},
		},
		{
			path:       "tracked_data/us_uk_premium_series_movies.json",
			groupOrder: []string{"US_Premium_And_Cable", "UK_Flagship_And_Cinema", "US_Broadcast_Networks"},
		},
		{
			path:       "tracked_data/kenya_and_south_africa_channels.json",
			groupOrder: []string{"Kenya_Local_And_PayTV", "South_Africa_And_PanAfrican_DStv"},
		},
		{
			path:       "tracked_data/global_music_kids_cartoons.json",
			groupOrder: []string{"Music", "Cartoons_And_Kids"},
		},
		{
			path:       "tracked_data/global_documentaries_wildlife_news.json",
			groupOrder: []string{"Documentaries_And_Wildlife", "Global_News"},
		},
		{
			path:       "tracked_data/global_entertainment_movies_series.json",
			groupOrder: []string{"Global_Movies_And_Series", "Lifestyle_And_Reality_Entertainment"},
		},
	}

	var out []TrackedChannelSpec
	rank := 1
	for _, f := range files {
		rawBytes, err := trackedDataFS.ReadFile(f.path)
		if err != nil {
			continue
		}
		var doc map[string][]rawTrackedEntry
		if err := json.Unmarshal(rawBytes, &doc); err != nil {
			continue
		}
		for _, grp := range f.groupOrder {
			entries := doc[grp]
			for _, ent := range entries {
				name := strings.TrimSpace(ent.Name)
				if name == "" {
					continue
				}
				catDesc := firstNonEmptyGuide(ent.SportCategory, ent.Category)
				keys, hintBase := expandTrackedMatchKeys(name, ent.EPGIDHint)
				canonical := ""
				if len(keys) > 0 {
					canonical = keys[0]
				}
				spec := TrackedChannelSpec{
					ID:            slugTrackedID(grp, name),
					Name:          name,
					CanonicalKey:  canonical,
					PartGroup:     grp,
					ChannelType:   strings.TrimSpace(ent.Type),
					Region:        strings.TrimSpace(ent.Region),
					Language:      strings.TrimSpace(ent.Language),
					SportCategory: catDesc,
					UICategory:    resolveTrackedUICategoryForChannel(grp, name, catDesc),
					EPGIDHint:     strings.TrimSpace(ent.EPGIDHint),
					LogoURL:       strings.TrimSpace(ent.LogoURL),
					Description:   strings.TrimSpace(ent.Description),
					PriorityRank:  rank,
					IsActive:      true,
					MatchKeys:     keys,
					HintBase:      hintBase,
				}
				if spec.Description == "" {
					spec.Description = defaultTrackedDescription(spec)
				}
				out = append(out, spec)
				rank++
			}
		}
	}
	return out
}

// RefreshTrackedRegistryInMemory updates the fast concurrency-safe tracked channel lookup tables.
func RefreshTrackedRegistryInMemory(specs []TrackedChannelSpec) {
	sorted := append([]TrackedChannelSpec(nil), specs...)
	sort.SliceStable(sorted, func(i, j int) bool {
		return sorted[i].PriorityRank < sorted[j].PriorityRank
	})
	byKey := make(map[string]TrackedChannelSpec, len(sorted)*4)
	byHint := make(map[string]TrackedChannelSpec, len(sorted))
	for _, sp := range sorted {
		if !sp.IsActive {
			continue
		}
		if len(sp.MatchKeys) == 0 || sp.HintBase == "" {
			keys, hb := expandTrackedMatchKeys(sp.Name, sp.EPGIDHint)
			sp.MatchKeys = keys
			sp.HintBase = hb
			sp.UICategory = resolveTrackedUICategoryForChannel(sp.PartGroup, sp.Name, sp.SportCategory)
		}
		for _, k := range sp.MatchKeys {
			if _, exists := byKey[k]; !exists {
				byKey[k] = sp
			}
		}
		if sp.HintBase != "" {
			if _, exists := byHint[sp.HintBase]; !exists {
				byHint[sp.HintBase] = sp
			}
		}
	}
	trackedMu.Lock()
	trackedList = sorted
	trackedByKey = byKey
	trackedByHint = byHint
	trackedMu.Unlock()
}

// EnsureTrackedChannelsSeeded seeds all embedded Part 1-3 tracked channels into Postgres cleanly
// and reloads the active table (so user-added channels persist across restarts).
func EnsureTrackedChannelsSeeded(ctx context.Context, pool *pgxpool.Pool) error {
	seeds := loadEmbeddedTrackedChannels()
	if pool == nil {
		RefreshTrackedRegistryInMemory(seeds)
		return nil
	}
	for _, sp := range seeds {
		_, _ = pool.Exec(ctx, `
			INSERT INTO tracked_channels (
				id, name, canonical_key, part_group, channel_type, region, language,
				sport_category, epg_id_hint, logo_url, description, priority_rank, is_active
			) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,TRUE)
			ON CONFLICT (id) DO UPDATE SET
				canonical_key = EXCLUDED.canonical_key,
				part_group = EXCLUDED.part_group,
				channel_type = EXCLUDED.channel_type,
				region = EXCLUDED.region,
				language = EXCLUDED.language,
				sport_category = EXCLUDED.sport_category,
				epg_id_hint = EXCLUDED.epg_id_hint,
				description = CASE WHEN tracked_channels.description = '' THEN EXCLUDED.description ELSE tracked_channels.description END,
				logo_url = CASE WHEN tracked_channels.logo_url = '' THEN EXCLUDED.logo_url ELSE tracked_channels.logo_url END,
				priority_rank = EXCLUDED.priority_rank,
				updated_at = NOW()
		`, sp.ID, sp.Name, sp.CanonicalKey, sp.PartGroup, sp.ChannelType, sp.Region, sp.Language,
			sp.SportCategory, sp.EPGIDHint, sp.LogoURL, sp.Description, sp.PriorityRank)
	}
	list, err := ListTrackedChannelsDB(ctx, pool)
	if err == nil && len(list) > 0 {
		RefreshTrackedRegistryInMemory(list)
	}
	return nil
}

// ListTrackedChannelsDB reads all tracked channels from PostgreSQL (or falls back to embedded seeds).
func ListTrackedChannelsDB(ctx context.Context, pool *pgxpool.Pool) ([]TrackedChannelSpec, error) {
	if pool == nil {
		trackedMu.RLock()
		out := append([]TrackedChannelSpec(nil), trackedList...)
		trackedMu.RUnlock()
		return out, nil
	}
	rows, err := pool.Query(ctx, `
		SELECT id, name, canonical_key, part_group, channel_type, region, language,
		       sport_category, epg_id_hint, logo_url, description, priority_rank, is_active
		FROM tracked_channels
		ORDER BY priority_rank ASC, name ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []TrackedChannelSpec
	for rows.Next() {
		var sp TrackedChannelSpec
		if rows.Scan(&sp.ID, &sp.Name, &sp.CanonicalKey, &sp.PartGroup, &sp.ChannelType,
			&sp.Region, &sp.Language, &sp.SportCategory, &sp.EPGIDHint, &sp.LogoURL,
			&sp.Description, &sp.PriorityRank, &sp.IsActive) == nil {
			keys, hb := expandTrackedMatchKeys(sp.Name, sp.EPGIDHint)
			sp.MatchKeys = keys
			sp.HintBase = hb
			sp.UICategory = resolveTrackedUICategoryForChannel(sp.PartGroup, sp.Name, sp.SportCategory)
			if sp.LogoURL == "" {
				sp.LogoURL = LookupTrackedChannelLogo(sp.CanonicalKey, sp.HintBase, sp.EPGIDHint)
			}
			out = append(out, sp)
		}
	}
	return out, nil
}

// UpsertTrackedChannelDB inserts or updates a custom tracked channel and refreshes memory.
func UpsertTrackedChannelDB(ctx context.Context, pool *pgxpool.Pool, sp TrackedChannelSpec) (TrackedChannelSpec, error) {
	sp.Name = strings.TrimSpace(sp.Name)
	if sp.PartGroup == "" {
		sp.PartGroup = "Custom"
	}
	if sp.ChannelType == "" {
		sp.ChannelType = "linear"
	}
	if sp.PriorityRank <= 0 {
		sp.PriorityRank = 50
	}
	sp.IsActive = true
	keys, hb := expandTrackedMatchKeys(sp.Name, sp.EPGIDHint)
	sp.MatchKeys = keys
	sp.HintBase = hb
	if sp.CanonicalKey == "" && len(keys) > 0 {
		sp.CanonicalKey = keys[0]
	}
	if sp.ID == "" {
		sp.ID = slugTrackedID(sp.PartGroup, sp.Name)
	}
	if strings.TrimSpace(sp.Description) == "" {
		sp.Description = defaultTrackedDescription(sp)
	}
	if pool != nil {
		_, err := pool.Exec(ctx, `
			INSERT INTO tracked_channels (
				id, name, canonical_key, part_group, channel_type, region, language,
				sport_category, epg_id_hint, logo_url, description, priority_rank, is_active
			) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,TRUE)
			ON CONFLICT (id) DO UPDATE SET
				name = EXCLUDED.name,
				canonical_key = EXCLUDED.canonical_key,
				part_group = EXCLUDED.part_group,
				channel_type = EXCLUDED.channel_type,
				region = EXCLUDED.region,
				language = EXCLUDED.language,
				sport_category = EXCLUDED.sport_category,
				epg_id_hint = EXCLUDED.epg_id_hint,
				logo_url = CASE WHEN EXCLUDED.logo_url <> '' THEN EXCLUDED.logo_url ELSE tracked_channels.logo_url END,
				description = CASE WHEN EXCLUDED.description <> '' THEN EXCLUDED.description ELSE tracked_channels.description END,
				priority_rank = EXCLUDED.priority_rank,
				is_active = TRUE,
				updated_at = NOW()
		`, sp.ID, sp.Name, sp.CanonicalKey, sp.PartGroup, sp.ChannelType, sp.Region, sp.Language,
			sp.SportCategory, sp.EPGIDHint, sp.LogoURL, sp.Description, sp.PriorityRank)
		if err != nil {
			return sp, err
		}
		if list, err := ListTrackedChannelsDB(ctx, pool); err == nil {
			RefreshTrackedRegistryInMemory(list)
		}
	}
	return sp, nil
}

// MatchTrackedChannel checks whether a Viu/IPTV/DB channel name or tvg-id corresponds to a tracked network.
func MatchTrackedChannel(name, tvgID string) (TrackedChannelSpec, bool) {
	foldedName := foldDiacritics(name)
	noParen := regexp.MustCompile(`\([^)]*\)`).ReplaceAllString(foldedName, " ")
	candidates := []string{
		normalizeChannelKey(foldedName),
		normalizeChannelKey(noParen),
	}
	if tvgID != "" {
		base := strings.ToLower(strings.TrimSpace(strings.Split(tvgID, "@")[0]))
		candidates = append(candidates, normalizeChannelKey(base), normalizeChannelKey(strings.Split(base, ".")[0]))
	}

	trackedMu.RLock()
	defer trackedMu.RUnlock()

	for _, c := range candidates {
		if c == "" {
			continue
		}
		if sp, ok := trackedByKey[c]; ok {
			if sp.LogoURL == "" {
				sp.LogoURL = LookupTrackedChannelLogo(sp.CanonicalKey, sp.HintBase, c)
			}
			return sp, true
		}
		if sp, ok := trackedByHint[c]; ok {
			if sp.LogoURL == "" {
				sp.LogoURL = LookupTrackedChannelLogo(sp.CanonicalKey, sp.HintBase, c)
			}
			return sp, true
		}
	}

	// Safe digit/plus-preserving prefix match for multi-region suffixes (e.g. "supersportpremierleaguehdza")
	expectedGenre := ChannelExpectedGenre(name, "", "")
	for _, c := range candidates {
		if len(c) < 5 {
			continue
		}
		wantDigits := trailingChannelDigits(c)
		wantPlus := strings.Contains(c, "plus")
		var best TrackedChannelSpec
		bestLen := 0
		for k, sp := range trackedByKey {
			if len(k) < 4 || trailingChannelDigits(k) != wantDigits || strings.Contains(k, "plus") != wantPlus {
				continue
			}
			// Never allow a non-sports network (Documentary, Kids, News, Music, Movies) to prefix-match a sports channel.
			if expectedGenre != "general" && expectedGenre != "sports" && strings.EqualFold(sp.UICategory, "Sports") {
				continue
			}
			if strings.HasPrefix(c, k) && len(k) > bestLen {
				best = sp
				bestLen = len(k)
			}
		}
		if bestLen > 0 {
			if best.LogoURL == "" {
				best.LogoURL = LookupTrackedChannelLogo(best.CanonicalKey, best.HintBase, c)
			}
			return best, true
		}
	}
	return TrackedChannelSpec{}, false
}

// ListTrackedChannelsInMemory returns all active tracked channels in priority order.
func ListTrackedChannelsInMemory() []TrackedChannelSpec {
	trackedMu.RLock()
	defer trackedMu.RUnlock()
	out := make([]TrackedChannelSpec, 0, len(trackedList))
	for _, sp := range trackedList {
		if sp.IsActive {
			if sp.LogoURL == "" {
				sp.LogoURL = LookupTrackedChannelLogo(sp.CanonicalKey, sp.HintBase, sp.EPGIDHint)
			}
			out = append(out, sp)
		}
	}
	return out
}

// RecordDiscoveredChannelLogo caches a channel logo URL discovered from XMLTV/Guides by canonical key and raw hint.
func RecordDiscoveredChannelLogo(logoURL string, keys ...string) {
	logoURL = strings.TrimSpace(logoURL)
	if logoURL == "" {
		return
	}
	for _, k := range keys {
		clean := normalizeChannelKey(foldDiacritics(k))
		if clean != "" {
			if _, exists := trackedLogoCache.Load(clean); !exists {
				trackedLogoCache.Store(clean, logoURL)
			}
		}
		rawLow := strings.ToLower(strings.TrimSpace(strings.Split(k, "@")[0]))
		if rawLow != "" {
			if _, exists := trackedLogoCache.Load(rawLow); !exists {
				trackedLogoCache.Store(rawLow, logoURL)
			}
		}
	}
}

// LookupTrackedChannelLogo retrieves a cached channel logo discovered during XMLTV or guide synchronization.
func LookupTrackedChannelLogo(keys ...string) string {
	for _, k := range keys {
		if strings.TrimSpace(k) == "" {
			continue
		}
		if v, ok := trackedLogoCache.Load(normalizeChannelKey(foldDiacritics(k))); ok {
			if s, okStr := v.(string); okStr && s != "" {
				return s
			}
		}
		rawLow := strings.ToLower(strings.TrimSpace(strings.Split(k, "@")[0]))
		if v, ok := trackedLogoCache.Load(rawLow); ok {
			if s, okStr := v.(string); okStr && s != "" {
				return s
			}
		}
	}
	return ""
}

func isTransparentCuratedLogo(raw string) bool {
	u := strings.ToLower(strings.TrimSpace(raw))
	if u == "" || strings.Contains(u, "default") || strings.Contains(u, "placeholder") {
		return false
	}
	if idx := strings.IndexAny(u, "?#"); idx > 0 {
		u = u[:idx]
	}
	return strings.Contains(u, "tv-logos") || strings.HasSuffix(u, ".png") || strings.HasSuffix(u, ".svg")
}

// PreferTransparentChannelLogo upgrades opaque/placeholder provider logos to curated transparent PNG TV logos when available.
func PreferTransparentChannelLogo(currentLogo, trackedLogo string, fallbackKeys ...string) string {
	cur := strings.TrimSpace(currentLogo)
	tr := strings.TrimSpace(trackedLogo)
	if tr != "" {
		if cur == "" || !strings.Contains(strings.ToLower(cur), "tv-logos") {
			return tr
		}
		return cur
	}
	if cur == "" || !isTransparentCuratedLogo(cur) {
		if l := LookupTrackedChannelLogo(fallbackKeys...); l != "" {
			return l
		}
	}
	return cur
}

// BackfillTrackedChannelLogos persists newly discovered EPG logos into tracked_channels and refreshes memory.
func BackfillTrackedChannelLogos(ctx context.Context, pool *pgxpool.Pool) {
	trackedMu.RLock()
	snapshot := append([]TrackedChannelSpec(nil), trackedList...)
	trackedMu.RUnlock()

	updated := false
	for i := range snapshot {
		sp := &snapshot[i]
		if sp.LogoURL != "" {
			continue
		}
		logo := LookupTrackedChannelLogo(sp.CanonicalKey, sp.HintBase, sp.EPGIDHint, sp.Name)
		if logo == "" {
			for _, mk := range sp.MatchKeys {
				if logo = LookupTrackedChannelLogo(mk); logo != "" {
					break
				}
			}
		}
		if logo != "" {
			sp.LogoURL = logo
			updated = true
			if pool != nil {
				_, _ = pool.Exec(ctx, `UPDATE tracked_channels SET logo_url = $1, updated_at = NOW() WHERE id = $2 AND logo_url = ''`, logo, sp.ID)
			}
		}
	}
	if updated {
		RefreshTrackedRegistryInMemory(snapshot)
	}
}
