package animeengine

import (
	"context"
	"encoding/base64"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
)

var (
	axHrefRe           = regexp.MustCompile(`(?i)<a[^>]+href=["'](https://animexin\.dev/[^"']+)["']`)
	axEpListItemRe     = regexp.MustCompile(`(?i)<li[^>]*data-index=["']\d+["'][^>]*>[\s\S]*?<a[^>]+href=["'](https://animexin\.dev/[^"']+)["'][^>]*>[\s\S]*?<div\s+class=["']epl-num["'][^>]*>([^<]+)</div>[\s\S]*?<div\s+class=["']epl-title["'][^>]*>([^<]+)</div>`)
	axMirrorOptionRe   = regexp.MustCompile(`(?is)<option[^>]+value=["']([A-Za-z0-9+/=_-]{20,})["'][^>]*>([^<]*)</option>`)
	axEmbedIframeSrcRe = regexp.MustCompile(`(?i)<iframe[^>]+(?:data-src|src)=["']((?:https?:)?//[^"']+)["']`)
	axStripEpTailRe    = regexp.MustCompile(`(?i)\s*(?:season\s*\d+\s*)?(?:episode|ep)\s*\d+[\s\S]*$|\s*(?:indonesia[\s,]*)?english\s*(?:sub|dub)[\s\S]*$`)
	dmLegacyEmbedRe    = regexp.MustCompile(`(?i)^https?://(?:www\.)?dailymotion\.com/embed/video/([A-Za-z0-9]+)`)
	dmGeoGenericRe     = regexp.MustCompile(`(?i)^https?://geo\.dailymotion\.com/player\.html\?`)
	dmVideoParamRe     = regexp.MustCompile(`(?:^|[?&])video=([A-Za-z0-9]+)`)
)

var axUtilitySlugs = map[string]bool{
	"anime":      true,
	"blog":       true,
	"category":   true,
	"tag":        true,
	"page":       true,
	"author":     true,
	"schedule":   true,
	"bookmark":   true,
	"wp-content": true,
	"wp-json":    true,
	"feed":       true,
}

func extractAnimeXinSlug(rawURL string) string {
	trimmed := strings.TrimSpace(rawURL)
	if !strings.HasPrefix(strings.ToLower(trimmed), strings.ToLower(AXBase)) {
		return ""
	}
	path := trimmed[len(AXBase):]
	if idx := strings.IndexAny(path, "?#"); idx >= 0 {
		path = path[:idx]
	}
	path = strings.Trim(path, "/")
	if strings.HasPrefix(strings.ToLower(path), "anime/") {
		path = strings.Trim(path[len("anime/"):], "/")
	}
	if path == "" || strings.Contains(path, "/") {
		return ""
	}
	lower := strings.ToLower(path)
	if axUtilitySlugs[lower] || strings.Contains(lower, "-episode-") {
		return ""
	}
	return path
}

func ParseAnimeXinListings(htmlBody, defaultType string, isPopular bool) []CatalogItem {
	var items []CatalogItem
	for _, m := range ldArticleRe.FindAllStringSubmatch(htmlBody, -1) {
		if len(m) < 2 {
			continue
		}
		block := m[1]
		hrefM := axHrefRe.FindStringSubmatch(block)
		if len(hrefM) < 2 {
			continue
		}
		slug := extractAnimeXinSlug(hrefM[1])
		if slug == "" {
			continue
		}

		typeBadge, epxBadge := "", ""
		if tm := ldTypezRe.FindStringSubmatch(block); len(tm) >= 2 {
			typeBadge = strings.TrimSpace(tm[1])
		}
		if em := ldEpxRe.FindStringSubmatch(block); len(em) >= 2 {
			epxBadge = strings.TrimSpace(em[1])
		}

		rawHeadline, rawAttr := "", ""
		if hm := ldHeadlineRe.FindStringSubmatch(block); len(hm) >= 2 {
			rawHeadline = hm[1]
		}
		if am := ldTitleAttrRe.FindStringSubmatch(block); len(am) >= 2 {
			rawAttr = am[1]
		}
		title := cleanText(firstNonEmpty(rawHeadline, rawAttr))
		if title == "" {
			continue
		}

		isMovie := strings.EqualFold(typeBadge, "Movie") || defaultType == "movie" || LooksLikeMovieTitle(title)
		if defaultType == "series" && isMovie {
			continue
		}

		imgRaw := ""
		if im := ldImgSrcRe.FindStringSubmatch(block); len(im) >= 2 {
			imgRaw = im[1]
		}
		if imgRaw == "" {
			continue
		}
		poster := StripWpResize(imgRaw)

		itemType := "series"
		genre := "Donghua • Latest"
		statusLabel := firstNonEmpty(epxBadge, "Series")
		desc := "Watch all episodes in HD with English subtitles."
		badge := "HD • Sub"
		if isMovie {
			itemType = "movie"
			genre = "Donghua Movie"
			statusLabel = firstNonEmpty(epxBadge, "Movie")
			desc = "Full-length donghua movie available in HD."
			badge = "Movie • HD"
		} else if isPopular {
			genre = "Donghua • Popular"
		}
		rating := "★ Updated"
		if isPopular {
			rating = "★ Popular"
		}

		items = append(items, CatalogItem{
			ID:          "ax_" + slug,
			Provider:    ProviderAX,
			Type:        itemType,
			Title:       title,
			Genre:       genre,
			Rating:      rating,
			Duration:    statusLabel,
			Desc:        desc,
			Poster:      poster,
			Banner:      poster,
			DetailURL:   AXBase + slug + "/",
			CurrentEp:   parseFirstInt(epxBadge, 1),
			TotalEps:    max(1, parseFirstInt(epxBadge, 1)),
			Badge:       badge,
			ReleaseYear: ParseReleaseYear(title),
		})
	}
	return DedupeByID(items)
}

func ParseAnimeXinHomepageSections(htmlBody string) (popularToday []LuciferSectionHit, latestRelease []LuciferSectionHit) {
	locs := ldReleasesHdrRe.FindAllStringSubmatchIndex(htmlBody, -1)
	for i, loc := range locs {
		heading := strings.ToLower(cleanText(htmlBody[loc[2]:loc[3]]))
		isPop := strings.Contains(heading, "popular today")
		isLatest := strings.Contains(heading, "latest release")
		if !isPop && !isLatest {
			continue
		}
		chunkEnd := min(len(htmlBody), loc[1]+24000)
		if i+1 < len(locs) && locs[i+1][0] < chunkEnd {
			chunkEnd = locs[i+1][0]
		}
		chunk := htmlBody[loc[1]:chunkEnd]
		for _, m := range ldArticleRe.FindAllStringSubmatch(chunk, -1) {
			if len(m) < 2 {
				continue
			}
			block := m[1]
			hrefM := axHrefRe.FindStringSubmatch(block)
			if len(hrefM) < 2 {
				continue
			}
			href := strings.TrimSpace(hrefM[1])
			rawTitle := ""
			if hm := ldHeadlineRe.FindStringSubmatch(block); len(hm) >= 2 {
				rawTitle = hm[1]
			}
			if rawTitle == "" {
				if am := ldTitleAttrRe.FindStringSubmatch(block); len(am) >= 2 {
					rawTitle = am[1]
				}
			}
			fullTitle := cleanText(rawTitle)
			if fullTitle == "" {
				continue
			}
			epNum := 1
			if em := ldEpisodeNumRe.FindStringSubmatch(fullTitle); len(em) >= 2 {
				epNum, _ = strconv.Atoi(em[1])
			} else if sm := ldEpSlugNumRe.FindStringSubmatch(href); len(sm) >= 2 {
				epNum, _ = strconv.Atoi(sm[1])
			}
			baseTitle := strings.TrimSpace(axStripEpTailRe.ReplaceAllString(fullTitle, ""))
			norm := NormalizeTitle(baseTitle)
			if norm == "" {
				continue
			}
			hit := LuciferSectionHit{
				NormalizedTitle: norm,
				EpisodeNum:      max(1, epNum),
				EpisodeURL:      href,
			}
			if isPop {
				popularToday = append(popularToday, hit)
			}
			if isLatest {
				latestRelease = append(latestRelease, hit)
			}
		}
	}
	return popularToday, latestRelease
}

func ParseAnimeXinDetails(detailURL, htmlBody string) ShowDetails {
	slug := extractAnimeXinSlug(detailURL)
	if slug == "" {
		slug = strings.Trim(strings.TrimPrefix(strings.TrimPrefix(detailURL, AXBase), "anime/"), "/")
	}
	title := ""
	if m := ldH1Re.FindStringSubmatch(htmlBody); len(m) >= 2 {
		title = cleanText(m[1])
	}
	poster := ""
	if m := ldThumbImgRe.FindStringSubmatch(htmlBody); len(m) >= 2 && m[1] != "" {
		poster = StripWpResize(m[1])
	}
	rating := "★ HD"
	if m := ldRatingRe.FindStringSubmatch(htmlBody); len(m) >= 2 && strings.TrimSpace(m[1]) != "" {
		rating = "★ " + strings.TrimSpace(m[1])
	}

	var genres []string
	if gb := ldGenxedRe.FindStringSubmatch(htmlBody); len(gb) >= 2 {
		for _, gm := range ldGenreLinkRe.FindAllStringSubmatch(gb[1], -1) {
			if len(gm) >= 2 {
				g := cleanText(gm[1])
				if g != "" {
					genres = append(genres, g)
					if len(genres) == 3 {
						break
					}
				}
			}
		}
	}
	genre := "Donghua • Sub"
	if len(genres) > 0 {
		genre = "Donghua • " + strings.Join(genres, ", ")
	}

	var descParts []string
	if cb := ldEntryContentRe.FindStringSubmatch(htmlBody); len(cb) >= 2 {
		for _, pm := range ldPTagRe.FindAllStringSubmatch(cb[1], -1) {
			if len(pm) >= 2 {
				p := cleanText(pm[1])
				if p != "" && !strings.HasPrefix(strings.ToLower(p), "watch online") {
					descParts = append(descParts, p)
				}
			}
		}
	}
	desc := strings.Join(descParts, " ")
	if desc == "" {
		desc = "Watch in HD with English subtitles."
	}

	showSeasonInfo := InferSeasonInfo(title, "", 1)
	maxSeason := showSeasonInfo.Season
	var episodes []EpisodeItem
	maxEp := 1
	for _, m := range axEpListItemRe.FindAllStringSubmatch(htmlBody, -1) {
		if len(m) < 4 {
			continue
		}
		epURL := strings.TrimSpace(m[1])
		epNumRaw := cleanText(m[2])
		epTitle := cleanText(m[3])
		cleanLabel := strings.TrimSpace(bracketRe.ReplaceAllString(epNumRaw, ""))
		if cleanLabel == "" {
			cleanLabel = epNumRaw
		}
		num := parseFirstInt(cleanLabel, 1)
		if !strings.Contains(strings.ToLower(cleanLabel), "part") && !strings.Contains(cleanLabel, ".") {
			if em := ldEpisodeNumRe.FindStringSubmatch(epTitle); len(em) >= 2 {
				if titleNum := parseFirstInt(em[1], 0); titleNum > 0 && titleNum != num && (strings.Contains(epTitle, "["+strconv.Itoa(num)+"]") || titleNum == num+1) {
					num = titleNum
					cleanLabel = strconv.Itoa(titleNum)
				}
			} else if sm := ldEpSlugNumRe.FindStringSubmatch(epURL); len(sm) >= 2 {
				if slugNum := parseFirstInt(sm[1], 0); slugNum > 0 && slugNum == num+1 && !strings.Contains(epURL, "-part-"+strconv.Itoa(slugNum)) {
					num = slugNum
					cleanLabel = strconv.Itoa(slugNum)
				}
			}
		}
		if num > maxEp {
			maxEp = num
		}
		if epTitle == "" {
			epTitle = "Episode " + cleanLabel
		}
		epSeasonInfo := InferSeasonInfo(title, epTitle, showSeasonInfo.Season)
		if epSeasonInfo.Season > maxSeason {
			maxSeason = epSeasonInfo.Season
		}
		episodes = append(episodes, EpisodeItem{
			Season:      epSeasonInfo.Season,
			SeasonLabel: epSeasonInfo.Label,
			Number:      cleanLabel,
			NumericNum:  num,
			Title:       epTitle,
			Target:      epURL,
		})
	}

	return ShowDetails{
		ID:           "ax_" + slug,
		Provider:     ProviderAX,
		DetailURL:    detailURL,
		Title:        title,
		Desc:         desc,
		Genre:        genre,
		Rating:       rating,
		Year:         strconv.Itoa(max(2020, ParseReleaseYear(title))),
		Poster:       poster,
		Banner:       poster,
		SeasonsCount: max(1, maxSeason),
		TotalEps:     maxEp,
		Episodes:     episodes,
	}
}

func isAnimeXinIndonesianOnlyLabel(label string) bool {
	lower := strings.ToLower(label)
	hasIndo := strings.Contains(lower, "indonesia") || strings.Contains(lower, "indo")
	hasEngOrAll := strings.Contains(lower, "english") || strings.Contains(lower, "eng") || strings.Contains(lower, "all sub")
	return hasIndo && !hasEngOrAll
}

func animeXinMirrorPriority(label, embedURL string) int {
	lowerLabel := strings.ToLower(label)
	lowerURL := strings.ToLower(embedURL)
	isEng := strings.Contains(lowerLabel, "english") || strings.Contains(lowerLabel, "eng")
	isAllSub := strings.Contains(lowerLabel, "all sub")
	isDM := strings.Contains(lowerURL, "dailymotion.com")

	switch {
	case isDM && isEng:
		return 0
	case isDM && (isAllSub || !isAnimeXinIndonesianOnlyLabel(label)):
		return 1
	case strings.Contains(lowerURL, "ok.ru") || strings.Contains(lowerURL, "rumble.com") || strings.Contains(lowerURL, "odysee.com"):
		return 2
	case strings.Contains(lowerURL, "mega.nz") || strings.Contains(lowerURL, "play.d.tube") || strings.Contains(lowerURL, "my3cloud"):
		return 4
	default:
		return 3
	}
}

// NormalizeDailymotionEmbedURL rewrites legacy dailymotion.com/embed/video/<id> and player-ID-less
// geo.dailymotion.com/player.html?video=<id> URLs (which Dailymotion rejects with 403) to the
// working player-ID embed endpoint.
func NormalizeDailymotionEmbedURL(raw string) string {
	u := strings.TrimSpace(raw)
	if m := dmLegacyEmbedRe.FindStringSubmatch(u); len(m) >= 2 {
		return "https://geo.dailymotion.com/player/xhojl.html?video=" + m[1]
	}
	if dmGeoGenericRe.MatchString(u) {
		if m := dmVideoParamRe.FindStringSubmatch(u); len(m) >= 2 {
			return "https://geo.dailymotion.com/player/xhojl.html?video=" + m[1]
		}
	}
	return u
}

func normalizeAnimeXinEmbedURL(raw string) string {
	u := strings.TrimSpace(DecodeHTMLEntities(raw))
	if strings.HasPrefix(u, "//") {
		u = "https:" + u
	}
	return NormalizeDailymotionEmbedURL(u)
}

func ParseAnimeXinEpisodeStream(htmlBody string) *StreamResolution {
	type mirrorCand struct {
		label string
		url   string
		prio  int
	}

	durationSec := 0
	if dm := ldDurationMetaRe.FindStringSubmatch(htmlBody); len(dm) >= 2 {
		durationSec, _ = strconv.Atoi(dm[1])
	}

	seen := make(map[string]bool)
	var cands []mirrorCand
	addCand := func(label, rawURL string) {
		u := normalizeAnimeXinEmbedURL(rawURL)
		if u == "" || seen[u] || !IsAllowedEmbedHost(u) {
			return
		}
		seen[u] = true
		cands = append(cands, mirrorCand{
			label: label,
			url:   u,
			prio:  animeXinMirrorPriority(label, u),
		})
	}

	for _, m := range axMirrorOptionRe.FindAllStringSubmatch(htmlBody, -1) {
		if len(m) < 3 {
			continue
		}
		b64 := strings.TrimSpace(m[1])
		label := cleanText(m[2])
		if isAnimeXinIndonesianOnlyLabel(label) {
			continue
		}
		decoded, err := base64.StdEncoding.DecodeString(b64)
		if err != nil {
			decoded, err = base64.RawStdEncoding.DecodeString(b64)
			if err != nil {
				continue
			}
		}
		if sm := axEmbedIframeSrcRe.FindStringSubmatch(string(decoded)); len(sm) >= 2 {
			addCand(label, sm[1])
		}
	}

	if len(cands) == 0 {
		pembedStart := strings.Index(htmlBody, `id="pembed"`)
		if pembedStart < 0 {
			pembedStart = strings.Index(htmlBody, `id='pembed'`)
		}
		if pembedStart >= 0 {
			pembedEnd := min(len(htmlBody), pembedStart+4000)
			if sm := axEmbedIframeSrcRe.FindStringSubmatch(htmlBody[pembedStart:pembedEnd]); len(sm) >= 2 {
				addCand("", sm[1])
			}
		}
	}

	if len(cands) == 0 {
		return nil
	}

	sort.SliceStable(cands, func(i, j int) bool {
		return cands[i].prio < cands[j].prio
	})

	urls := make([]string, 0, len(cands))
	for _, c := range cands {
		urls = append(urls, c.url)
	}
	return &StreamResolution{
		StreamType:  "iframe",
		URLs:        urls,
		DurationSec: durationSec,
	}
}

func (e *Engine) resolveAnimeXinWithMirrors(ctx context.Context, episodeURL, proxySecret string) *StreamResolution {
	epHTML := e.safeFetch(ctx, episodeURL, map[string]string{"Referer": AXBase})
	if epHTML == "" {
		return nil
	}
	parsed := ParseAnimeXinEpisodeStream(epHTML)
	if parsed == nil || len(parsed.URLs) == 0 {
		return nil
	}

	candidates := parsed.URLs
	resolvedURLs := make([]string, len(candidates))
	alive := make([]bool, len(candidates))
	var wg sync.WaitGroup
	for idx, rawURL := range candidates {
		wg.Add(1)
		go func(i int, target string) {
			defer wg.Done()
			if extracted, handled := e.resolvePopunderHostToDirectOrDrop(ctx, target, proxySecret, 0); handled {
				if extracted != "" {
					resolvedURLs[i] = extracted
					alive[i] = true
				}
				return
			}
			resolvedURLs[i] = target
			alive[i] = e.prober(ctx, target)
		}(idx, rawURL)
	}
	wg.Wait()

	finalSeen := make(map[string]bool, len(candidates))
	finalURLs := make([]string, 0, len(candidates))
	for idx := range candidates {
		u := resolvedURLs[idx]
		if alive[idx] && u != "" && !finalSeen[u] {
			finalSeen[u] = true
			finalURLs = append(finalURLs, u)
		}
	}
	if len(finalURLs) == 0 {
		return nil
	}

	primaryType := "iframe"
	lowerFirst := strings.ToLower(finalURLs[0])
	if strings.Contains(lowerFirst, "/api/v1/sports/proxy?") || strings.Contains(lowerFirst, ".m3u8") {
		primaryType = "hls"
	} else if strings.Contains(lowerFirst, ".mp4") {
		primaryType = "direct_url"
	}

	return &StreamResolution{
		StreamType:  primaryType,
		URLs:        finalURLs,
		DurationSec: parsed.DurationSec,
	}
}

func (e *Engine) resolveAnimeXinCrossSearch(ctx context.Context, showTitle string, wantEp int, proxySecret string) *StreamResolution {
	title := strings.TrimSpace(showTitle)
	if title == "" {
		return nil
	}
	wantNorm := NormalizeTitle(title)
	wantBase := BaseSeriesKey(title)
	wantMovie := wantEp <= 1 && LooksLikeMovieTitle(title)

	queries := cleanAnimeGGSearchQueries(title)
	for _, q := range queries {
		if ctx.Err() != nil {
			return nil
		}
		searchHTML := e.safeFetch(ctx, AXBase+"?s="+strings.ReplaceAll(q, " ", "+"), map[string]string{"Referer": AXBase})
		if searchHTML == "" {
			continue
		}
		items := ParseAnimeXinListings(searchHTML, "auto", false)
		for _, cand := range items {
			isCandMovie := cand.Type == "movie" || LooksLikeMovieTitle(cand.Title)
			if isCandMovie && !wantMovie {
				continue
			}
			candNorm := NormalizeTitle(cand.Title)
			candBase := BaseSeriesKey(cand.Title)
			matched := (wantNorm != "" && wantNorm == candNorm) ||
				(wantBase != "" && candBase != "" && wantBase == candBase) ||
				(len(wantNorm) >= 6 && strings.Contains(candNorm, wantNorm))
			if !matched {
				continue
			}
			details, err := e.LoadShowDetails(ctx, ProviderAX, cand.DetailURL)
			if err != nil || details == nil || len(details.Episodes) == 0 {
				continue
			}
			var chosen *EpisodeItem
			for i := range details.Episodes {
				if details.Episodes[i].NumericNum == wantEp {
					chosen = &details.Episodes[i]
					break
				}
			}
			if chosen == nil {
				continue
			}
			if res := e.resolveAnimeXinWithMirrors(ctx, chosen.Target, proxySecret); res != nil && len(res.URLs) > 0 {
				return res
			}
		}
	}
	return nil
}
