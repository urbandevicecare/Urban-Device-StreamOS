package animeengine

import (
	"fmt"
	"html"
	"regexp"
	"strconv"
	"strings"
)

var (
	ahBannerRe          = regexp.MustCompile(`(?is)<a\s+href=['"]anime\.php\?([a-zA-Z0-9]+)['"][^>]*>\s*<img[^>]+class=['"][^'"]*bannerimg[^'"]*['"][^>]+src=['"](image\.php\?[a-zA-Z0-9]+)['"]`)
	ahChartBlockStartRe = regexp.MustCompile(`(?i)<div\s+class=['"]chart\s+bc1['"]>`)
	ahShowLinkRe        = regexp.MustCompile(`(?i)anime\.php\?([a-zA-Z0-9]+)`)
	ahCoverImgRe        = regexp.MustCompile(`(?i)<img[^>]+class=['"][^'"]*coverimg[^'"]*['"][^>]*>`)
	ahAttrSrcRe         = regexp.MustCompile(`(?i)src=(?:'([^']*)'|"([^"]*)")`)
	ahAttrAltRe         = regexp.MustCompile(`(?i)alt=(?:'([^']*)'|"([^"]*)")`)
	ahChartEpmRe        = regexp.MustCompile(`(?i)<div\s+class=['"]chartepm(?:['"]|\s[^'"]*['"])[^>]*>([^<]+)</div>`)
	ahChartEpRe         = regexp.MustCompile(`(?i)<div\s+class=['"]chartep(?:['"]|\s[^'"]*['"])[^>]*>([^<]+)</div>`)
	ahChartTitleRe      = regexp.MustCompile(`(?is)<div\s+class=['"]charttitle[^'"]*['"][^>]*>\s*<a[^>]*>([^<]+)</a>`)
	ahChartTimerRe      = regexp.MustCompile(`(?i)<div\s+class=['"]charttimer[^'"]*['"][^>]*>([^<]+)</div>`)

	ahGridBlockRe   = regexp.MustCompile(`(?is)<div\s+class=['"]similarimg['"]>.*?<a\s+href=['"]anime\.php\?([a-zA-Z0-9]+)['"][^>]*>\s*(<img[^>]+>)`)
	ahSimilarNameRe = regexp.MustCompile(`(?is)<div\s+class=['"]similarname[^'"]*['"][^>]*>\s*<a[^>]*>([^<]+)</a>`)

	ahPosterImgRe     = regexp.MustCompile(`(?i)<img[^>]+class=['"][^'"]*posterimg[^'"]*['"][^>]+src=['"]([^'"]+)['"]`)
	ahInfoTitleRe     = regexp.MustCompile(`(?is)<div\s+class=['"]infotitle[^'"]*['"][^>]*>(.*?)</div>`)
	ahInfoTitleJPRe   = regexp.MustCompile(`(?is)<div\s+class=['"]infotitlejp[^'"]*['"][^>]*>(.*?)</div>`)
	ahInfoDescRe      = regexp.MustCompile(`(?is)<div\s+class=['"]infodes[^'"]*['"][^>]*>(.*?)</div>`)
	ahInfoTagsBlockRe = regexp.MustCompile(`(?is)<div\s+class=['"]infotags[^'"]*['"][^>]*>(.*?)</div>\s*<div\s+class=['"]infoyear`)
	ahBoxItemRe       = regexp.MustCompile(`(?i)<div\s+class=['"]boxitem[^'"]*['"][^>]*>([^<]+)</div>`)
	ahInfoYearBlockRe = regexp.MustCompile(`(?is)<div\s+class=['"]infoyear[^'"]*['"][^>]*>(.*?)</div>\s*<div\s+class=['"]infobook`)
	ahYearRe          = regexp.MustCompile(`(?i)Year:\s*<div[^>]*>([^<]+)</div>`)
	ahScoreRe         = regexp.MustCompile(`(?i)Score:\s*<div[^>]*>([^<]+)</div>`)
	ahEpisodeRe       = regexp.MustCompile(`(?is)<a[^>]*id\s*=\s*["']([a-fA-F0-9]{16,64})["'][^>]*href\s*=\s*['"]gate\.php['"][^>]*>.*?class\s*=\s*['"][^'"]*watch2[^'"]*['"][^>]*>\s*([^<]+?)\s*</div>(?:\s*<div\s+class=['"]watch1[^'"]*['"][^>]*>([^<]*)</div>)?`)

	ahVideoVidBlockRe = regexp.MustCompile(`(?is)<video\b[^>]*\bid\s*=\s*['"]vid['"][^>]*>([\s\S]*?)</video>`)
	htmlCommentRe     = regexp.MustCompile(`<!--[\s\S]*?-->`)
	ahVideoSourceRe   = regexp.MustCompile(`(?i)<source[^>]+src=['"](https://[^'"]+video\.mp4[^'"]*)['"]`)

	ldArticleRe      = regexp.MustCompile(`(?i)<article\s+class=["']bs["'][^>]*>([\s\S]*?)</article>`)
	ldHrefRe         = regexp.MustCompile(`(?i)<a[^>]+href=["'](https://luciferdonghua\.in/[^"']+)["']`)
	ldTitleAttrRe    = regexp.MustCompile(`(?i)title=["']([^"']+)["']`)
	ldHeadlineRe     = regexp.MustCompile(`(?is)<h2[^>]*itemprop=["']headline["'][^>]*>(.*?)</h2>`)
	ldTypezRe        = regexp.MustCompile(`(?i)<div\s+class=["']typez[^"']*["'][^>]*>([^<]+)</div>`)
	ldEpxRe          = regexp.MustCompile(`(?i)<span\s+class=["']epx["'][^>]*>([^<]+)</span>`)
	ldImgSrcRe       = regexp.MustCompile(`(?i)<img[^>]+src=["']([^"']+)["']`)
	ldH1Re           = regexp.MustCompile(`(?is)<h1[^>]*>(.*?)</h1>`)
	ldThumbImgRe     = regexp.MustCompile(`(?i)<div\s+class=["']thumb["'][^>]*>[\s\S]*?<img[^>]+src=["']([^"']+)["']`)
	ldRatingRe       = regexp.MustCompile(`(?i)<strong>Rating\s*([0-9.]+)</strong>`)
	ldGenxedRe       = regexp.MustCompile(`(?i)<div\s+class=["']genxed["'][^>]*>([\s\S]*?)</div>`)
	ldGenreLinkRe    = regexp.MustCompile(`(?i)<a[^>]*>([^<]+)</a>`)
	ldEntryContentRe = regexp.MustCompile(`(?i)<div\s+class=["']entry-content["'][^>]*>([\s\S]*?)</div>`)
	ldPTagRe         = regexp.MustCompile(`(?i)<p>([\s\S]*?)</p>`)
	ldEpListItemRe   = regexp.MustCompile(`(?i)<li[^>]*data-index=["']\d+["'][^>]*>[\s\S]*?<a[^>]+href=["'](https://luciferdonghua\.in/[^"']+)["'][^>]*>[\s\S]*?<div\s+class=["']epl-num["'][^>]*>([^<]+)</div>[\s\S]*?<div\s+class=["']epl-title["'][^>]*>([^<]+)</div>`)

	ldMetaEmbedRe    = regexp.MustCompile(`(?i)<meta\s+itemprop=["']embedUrl["']\s+content=["'](https?://[^"']+)["']`)
	ldIframeSrcRe    = regexp.MustCompile(`(?i)<iframe[^>]+(?:data-src|src)=["'](https?://[^"']+)["']`)
	ldDMScriptRe     = regexp.MustCompile(`(?i)<script[^>]+src=["']https://geo\.dailymotion\.com/player/([a-zA-Z0-9]+)\.js["'][^>]+data-video=["']([a-zA-Z0-9]+)["']`)
	ldDurationMetaRe = regexp.MustCompile(`(?i)<meta\s+itemprop=["']duration["']\s+content=["']P(\d+)S["']`)
	ldMirrorOptRe    = regexp.MustCompile(`(?i)<option[^>]+value=["'](https://luciferdonghua\.in/[^"']+/v/\d+/?)["']`)

	ahHashRe        = regexp.MustCompile(`^[a-fA-F0-9]{16,64}$`)
	htmlTagRe       = regexp.MustCompile(`<[^>]+>`)
	multiSpaceRe    = regexp.MustCompile(`\s+`)
	leadingDigitsRe = regexp.MustCompile(`(\d+)`)
	wpResizeRe      = regexp.MustCompile(`([?&])resize=[^&]+&?`)
	titleNormRe     = regexp.MustCompile(`[^a-z0-9]+`)
	bracketRe             = regexp.MustCompile(`\[.*?\]`)
	parenAliasRe          = regexp.MustCompile(`\s*\([^)]*\)\s*`)
	yearParenRe           = regexp.MustCompile(`\((\d{4})\)`)
	ldReleasesHdrRe       = regexp.MustCompile(`(?is)<div[^>]+class=["'][^"']*releases[^"']*["'][^>]*>([\s\S]*?)</div>`)
	ldEpisodeNumRe        = regexp.MustCompile(`(?i)(?:episode|ep)\s*(\d+)`)
	ldEpSlugNumRe         = regexp.MustCompile(`(?i)-episode-(\d+)`)
	ldStripEpTailRe       = regexp.MustCompile(`(?i)\s*(?:season\s*\d+\s*)?(?:episode|ep)\s*\d+[\s\S]*$|\s*english\s*(?:sub|dub)[\s\S]*$`)
	seasonExplicitRe      = regexp.MustCompile(`(?i)(?:\bseason\s*(\d+)|(\d+)(?:st|nd|rd|th)\s+season\b|\b(first|second|third|fourth|fifth|sixth)\s+season\b|\bs(\d{1,2})(?:e\d+|\b))`)
	seasonFinalRe         = regexp.MustCompile(`(?i)\b(?:the\s+)?final\s+season\b`)
	seasonPartRe          = regexp.MustCompile(`(?i)\b(?:part|cour)\s*(iv|iii|ii|i|\d+)\b`)
	seasonTrailingRomanRe = regexp.MustCompile(`(?i)\s+(II|III|IV)(?:\s*[:\-–].*)?$`)
	trailingSeasonNumRe   = regexp.MustCompile(`(?i)(?:^|[\s!?:]+)(?:part|episode|ep|vol|volume|no\.?|#)\s*\d+$`)
	trailingDigitRe       = regexp.MustCompile(`\s+([2-9])$`)
	movieTitleRe          = regexp.MustCompile(`(?i)\b(?:movie|film|theatrical)\b`)
	specialTitleRe        = regexp.MustCompile(`(?i)\b(?:specials?|extras?|ova|ona)\b`)
	movieNoiseRe          = regexp.MustCompile(`(?i)\b(?:the\s+movie|movie|film|ova)\b`)
	franchiseDelimRe      = regexp.MustCompile(`(?i)(?::|\s+[-–—]\s+|\s+vs\.?\s+|\s+(?:the\s+)?(?:movie|film|specials?|extras?|ova|ona)\b)`)
	seasonSubtitleRe      = regexp.MustCompile(`(?i)(?:season\s*\d+(?:\s*&\s*\d+)?|(?:\d+(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth|final)\s+season)(?:\s*[-–:]\s*part\s*(?:iv|iii|ii|i|\d+))?\s*[:\-–]\s*(.+)$`)
	seriesBaseStripRe     = regexp.MustCompile(`(?i)(?:[:\-–—\s]+(?:season\s*\d+(?:\s*&\s*\d+)?|(?:\d+(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth)\s+season|(?:the\s+)?final\s+season|part\s*(?:iv|iii|ii|i|\d+)|cour\s*\d+|s\d+\b)[\s\S]*$|\s+(?:(?:the\s+)?final\s+season|(?:\d+(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth)\s+season)\b[\s\S]*$)`)
)

func IsValidDetailURL(provider, rawURL string) bool {
	switch provider {
	case ProviderAH:
		return strings.HasPrefix(rawURL, AHBase) && strings.Contains(rawURL, "anime.php?")
	case ProviderLD:
		return strings.HasPrefix(rawURL, LDBase+"anime/")
	case ProviderAX:
		return strings.HasPrefix(rawURL, AXBase) && extractAnimeXinSlug(rawURL) != ""
	case ProviderHA:
		return ExtractHiAnimeShowSlug(rawURL) != ""
	default:
		return false
	}
}

func IsValidEpisodeTarget(provider, target string) bool {
	switch provider {
	case ProviderAH:
		return ahHashRe.MatchString(target)
	case ProviderLD:
		return strings.HasPrefix(target, LDBase) && !strings.Contains(target, " ")
	case ProviderAX:
		return strings.HasPrefix(target, AXBase) && !strings.Contains(target, " ")
	case ProviderHA:
		return ExtractHiAnimeWatchSlug(target) != ""
	default:
		return false
	}
}

func StripWpResize(rawURL string) string {
	cleaned := wpResizeRe.ReplaceAllString(rawURL, "$1")
	cleaned = strings.TrimRight(cleaned, "?&")
	return cleaned
}

func DecodeHTMLEntities(input string) string {
	if !strings.Contains(input, "&") {
		return input
	}
	return html.UnescapeString(input)
}

func IsAllowedEmbedHost(rawURL string) bool {
	lower := strings.ToLower(rawURL)
	if !strings.HasPrefix(lower, "https://") && !strings.HasPrefix(lower, "http://") {
		return false
	}
	blocked := []string{
		"animexin.dev",
		"luciferdonghua.in",
		"t.co/",
		"blogspot.com",
		"doubleclick.net",
		"googlesyndication.com",
		"googleadservices.com",
		"embedsb.com",
		"streamsb.",
		"sbembed.",
		"sbfull.",
		"sbplay.",
		"watchsb.",
		"sblongvu.",
		"sbhight.",
		"sbbrisk.",
		"fembed.",
		"feurl.",
		"vanfem.",
		"vcdn.",
		"streamlare.",
		"goload.",
		"gogoplay.",
		"doodstream.",
		"d000d.",
		"ds2play.",
		"lulustream.",
		"luluvdo.",
	}
	for _, b := range blocked {
		if strings.Contains(lower, b) {
			return false
		}
	}
	return true
}

func resolveAhURL(relOrAbs string) string {
	if strings.HasPrefix(relOrAbs, "http://") || strings.HasPrefix(relOrAbs, "https://") {
		return relOrAbs
	}
	if strings.HasPrefix(relOrAbs, "/") {
		return "https://animeheaven.me" + relOrAbs
	}
	return AHBase + relOrAbs
}

func cleanText(raw string) string {
	noTags := htmlTagRe.ReplaceAllString(raw, " ")
	return strings.TrimSpace(multiSpaceRe.ReplaceAllString(DecodeHTMLEntities(noTags), " "))
}

func parseFirstInt(text string, fallback int) int {
	m := leadingDigitsRe.FindStringSubmatch(text)
	if len(m) < 2 {
		return fallback
	}
	v, err := strconv.Atoi(m[1])
	if err != nil {
		return fallback
	}
	return v
}

func NormalizeTitle(title string) string {
	return strings.TrimSpace(titleNormRe.ReplaceAllString(strings.ToLower(title), " "))
}

// CompactKey returns a lowercase alphanumeric-only key for space- and punctuation-insensitive title matching.
func CompactKey(title string) string {
	return strings.ReplaceAll(NormalizeTitle(title), " ", "")
}

func cleanTitleForGrouping(title string) string {
	clean := strings.ReplaceAll(title, "’", "'")
	clean = strings.ReplaceAll(clean, "‘", "'")
	clean = strings.ReplaceAll(clean, "“", "\"")
	clean = strings.ReplaceAll(clean, "”", "\"")
	clean = bracketRe.ReplaceAllString(clean, " ")
	clean = parenAliasRe.ReplaceAllString(clean, " ")
	return strings.TrimSpace(multiSpaceRe.ReplaceAllString(clean, " "))
}

type SeasonInfo struct {
	Season   int
	Part     int
	Label    string
	Subtitle string
}

func wordOrdinalToInt(word string) int {
	switch strings.ToLower(strings.TrimSpace(word)) {
	case "first":
		return 1
	case "second":
		return 2
	case "third":
		return 3
	case "fourth":
		return 4
	case "fifth":
		return 5
	case "sixth":
		return 6
	default:
		return 0
	}
}

func parseRomanOrInt(raw string) int {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "i":
		return 1
	case "ii":
		return 2
	case "iii":
		return 3
	case "iv":
		return 4
	default:
		return parseFirstInt(raw, 0)
	}
}

func InferSeasonInfo(showTitle, epTitle string, fallbackSeason int) SeasonInfo {
	if fallbackSeason <= 0 {
		fallbackSeason = 1
	}
	season := 0
	isFinal := false
	for _, src := range []string{epTitle, showTitle} {
		trimmed := strings.TrimSpace(src)
		if trimmed == "" {
			continue
		}
		if m := seasonExplicitRe.FindStringSubmatch(trimmed); len(m) >= 5 {
			switch {
			case m[1] != "":
				season = parseFirstInt(m[1], 0)
			case m[2] != "":
				season = parseFirstInt(m[2], 0)
			case m[3] != "":
				season = wordOrdinalToInt(m[3])
			case m[4] != "":
				season = parseFirstInt(m[4], 0)
			}
			if season > 0 {
				break
			}
		}
		if seasonFinalRe.MatchString(trimmed) {
			isFinal = true
			season = 4
			break
		}
	}
	if season <= 0 && !seasonPartRe.MatchString(showTitle) && !LooksLikeMovieTitle(showTitle) && !IsSpecialTitle(showTitle) {
		cleanRomanTarget := cleanTitleForGrouping(showTitle)
		if rm := seasonTrailingRomanRe.FindStringSubmatch(cleanRomanTarget); len(rm) >= 2 {
			if parsed := parseRomanOrInt(rm[1]); parsed >= 2 {
				season = parsed
			}
		} else if !strings.Contains(cleanRomanTarget, ":") && !trailingSeasonNumRe.MatchString(cleanRomanTarget) {
			if dm := trailingDigitRe.FindStringSubmatch(cleanRomanTarget); len(dm) >= 2 {
				if parsed := parseFirstInt(dm[1], 0); parsed >= 2 {
					season = parsed
				}
			}
		}
	}
	if season <= 0 {
		season = fallbackSeason
	}

	part := 0
	if pm := seasonPartRe.FindStringSubmatch(showTitle); len(pm) >= 2 {
		part = parseRomanOrInt(pm[1])
	}

	subtitle := ""
	if !LooksLikeMovieTitle(showTitle) {
		cleanTitle := strings.TrimSpace(yearParenRe.ReplaceAllString(showTitle, ""))
		if sm := seasonSubtitleRe.FindStringSubmatch(cleanTitle); len(sm) >= 2 {
			cand := strings.TrimSpace(bracketRe.ReplaceAllString(sm[1], ""))
			if cand != "" && !seasonPartRe.MatchString(cand) {
				subtitle = cand
			}
		}
	}

	label := fmt.Sprintf("Season %d", season)
	if isFinal {
		label = "Final Season"
	}
	if part > 1 {
		label = fmt.Sprintf("%s • Part %d", label, part)
	}
	return SeasonInfo{
		Season:   season,
		Part:     part,
		Label:    label,
		Subtitle: subtitle,
	}
}

func stripSeriesSeasonSuffixes(clean string, stripTrailingNum bool) string {
	out := strings.TrimSpace(seriesBaseStripRe.ReplaceAllString(clean, ""))
	out = strings.TrimRight(strings.TrimSpace(out), ":-–—")
	out = strings.TrimSpace(out)
	if stripTrailingNum && !seasonPartRe.MatchString(out) && !LooksLikeMovieTitle(out) && !IsSpecialTitle(out) {
		out = strings.TrimSpace(seasonTrailingRomanRe.ReplaceAllString(out, ""))
		if !strings.Contains(out, ":") && !trailingSeasonNumRe.MatchString(out) {
			out = strings.TrimSpace(trailingDigitRe.ReplaceAllString(out, ""))
		}
	}
	return strings.TrimRight(strings.TrimSpace(multiSpaceRe.ReplaceAllString(out, " ")), ":-–—")
}

// BaseSeriesKey extracts a canonical series key across multi-season titles so separate season entries can be grouped together.
func BaseSeriesKey(title string) string {
	clean := cleanTitleForGrouping(title)
	clean = stripSeriesSeasonSuffixes(clean, true)
	clean = strings.ReplaceAll(clean, "'", "")
	return NormalizeTitle(clean)
}

// CanonicalSeriesTitle returns a normalized human-readable series title stripped of season suffixes, bracket aliases, and release years.
func CanonicalSeriesTitle(title string) string {
	clean := cleanTitleForGrouping(title)
	if clean == "" {
		return strings.TrimSpace(title)
	}
	canonical := stripSeriesSeasonSuffixes(clean, !LooksLikeMovieTitle(clean) && !IsSpecialTitle(clean))
	if canonical == "" {
		return strings.TrimSpace(title)
	}
	return canonical
}

var genericFranchiseStopwords = map[string]bool{
	"the": true, "my": true, "one": true, "new": true, "super": true,
	"world": true, "story": true, "magic": true, "hero": true, "king": true,
	"love": true, "star": true, "blade": true, "dragon": true, "demon": true,
	"sword": true,
}

// FranchiseKey extracts a compact franchise identifier connecting sister series, sequels, specials, and movies.
func FranchiseKey(title string) string {
	clean := cleanTitleForGrouping(title)
	for _, loc := range franchiseDelimRe.FindAllStringIndex(clean, -1) {
		prefix := strings.TrimSpace(clean[:loc[0]])
		if len(CompactKey(strings.ReplaceAll(prefix, "'", ""))) >= 5 {
			clean = prefix
			break
		}
	}
	clean = strings.TrimSpace(seriesBaseStripRe.ReplaceAllString(clean, ""))
	clean = strings.TrimSpace(seasonTrailingRomanRe.ReplaceAllString(clean, ""))
	if !trailingSeasonNumRe.MatchString(clean) {
		clean = strings.TrimSpace(trailingDigitRe.ReplaceAllString(clean, ""))
	}
	clean = strings.ReplaceAll(clean, "'", "")
	key := CompactKey(clean)
	if len(key) < 5 || genericFranchiseStopwords[key] {
		return ""
	}
	return key
}

// MovieMatchKey returns a canonical compact key for deduplicating movie entries across providers.
func MovieMatchKey(title string) string {
	clean := cleanTitleForGrouping(title)
	clean = strings.ReplaceAll(clean, "'", "")
	clean = movieNoiseRe.ReplaceAllString(clean, " ")
	return CompactKey(clean)
}

// LooksLikeMovieTitle reports whether a title denotes a theatrical movie/film entry.
func LooksLikeMovieTitle(title string) bool {
	return movieTitleRe.MatchString(title)
}

// IsSpecialTitle reports whether a title denotes an OVA/ONA/special/extra entry.
func IsSpecialTitle(title string) bool {
	return specialTitleRe.MatchString(title)
}

func firstNonEmpty(a, b string) string {
	if strings.TrimSpace(a) != "" {
		return a
	}
	return b
}

func ParseAnimeHeavenBanners(htmlBody string) map[string]string {
	out := make(map[string]string)
	for _, m := range ahBannerRe.FindAllStringSubmatch(htmlBody, -1) {
		if len(m) >= 3 && strings.TrimSpace(m[1]) != "" && strings.TrimSpace(m[2]) != "" {
			out[m[1]] = AHBase + m[2]
		}
	}
	return out
}

func ParseAnimeHeavenChart(htmlBody string, isRecentFeed bool, banners map[string]string) []CatalogItem {
	locs := ahChartBlockStartRe.FindAllStringIndex(htmlBody, -1)
	if len(locs) == 0 {
		return nil
	}
	items := make([]CatalogItem, 0, len(locs))
	for idx, loc := range locs {
		start := loc[0]
		end := len(htmlBody)
		if idx+1 < len(locs) {
			end = locs[idx+1][0]
		}
		block := htmlBody[start:end]

		showM := ahShowLinkRe.FindStringSubmatch(block)
		if len(showM) < 2 {
			continue
		}
		showID := showM[1]

		imgTag := ahCoverImgRe.FindString(block)
		if imgTag == "" {
			continue
		}
		srcM := ahAttrSrcRe.FindStringSubmatch(imgTag)
		if len(srcM) < 3 {
			continue
		}
		imgRel := firstNonEmpty(srcM[1], srcM[2])
		if imgRel == "" {
			continue
		}
		posterURL := resolveAhURL(imgRel)

		altTitle := ""
		if altM := ahAttrAltRe.FindStringSubmatch(imgTag); len(altM) >= 3 {
			altTitle = firstNonEmpty(altM[1], altM[2])
		}
		linkTitle := ""
		if tM := ahChartTitleRe.FindStringSubmatch(block); len(tM) >= 2 {
			linkTitle = tM[1]
		}
		title := strings.TrimSpace(DecodeHTMLEntities(firstNonEmpty(linkTitle, altTitle)))
		if title == "" {
			continue
		}

		epmText, epText, timerText := "", "", ""
		if m := ahChartEpmRe.FindStringSubmatch(block); len(m) >= 2 {
			epmText = strings.TrimSpace(m[1])
		}
		if m := ahChartEpRe.FindStringSubmatch(block); len(m) >= 2 {
			epText = strings.TrimSpace(m[1])
		}
		if m := ahChartTimerRe.FindStringSubmatch(block); len(m) >= 2 {
			timerText = strings.TrimSpace(m[1])
		}

		epNum := 1
		if isRecentFeed {
			epNum = parseFirstInt(firstNonEmpty(epText, epmText), 1)
		}
		rankNum := idx + 1
		if !isRecentFeed {
			rankNum = parseFirstInt(epmText, idx+1)
		}

		duration := fmt.Sprintf("Trending #%d", rankNum)
		if isRecentFeed {
			label := firstNonEmpty(epText, firstNonEmpty(epmText, strconv.Itoa(epNum)))
			duration = "Ep " + label
		}

		desc := fmt.Sprintf("Currently #%d in trending anime.", rankNum)
		if isRecentFeed {
			if timerText != "" {
				desc = fmt.Sprintf("Latest episode %d released %s.", epNum, timerText)
			} else {
				desc = fmt.Sprintf("Latest episode %d available now.", epNum)
			}
		}

		banner := posterURL
		if b, ok := banners[showID]; ok && b != "" {
			banner = b
		}

		genre := "Anime • Popular"
		rating := fmt.Sprintf("★ Top %d", rankNum)
		badge := "Popular • HD"
		if isRecentFeed {
			genre = "Anime • Latest Release"
			rating = "★ New"
			badge = "New • HD"
		}

		items = append(items, CatalogItem{
			ID:        "ah_" + showID,
			Provider:  ProviderAH,
			Type:      "series",
			Title:     title,
			Genre:     genre,
			Rating:    rating,
			Duration:  duration,
			Desc:      desc,
			Poster:    posterURL,
			Banner:    banner,
			DetailURL: fmt.Sprintf("%sanime.php?%s", AHBase, showID),
			CurrentEp: epNum,
			TotalEps:  epNum,
			Badge:     badge,
		})
	}
	return DedupeByID(items)
}

func ParseAnimeHeavenGrid(htmlBody, itemType string) []CatalogItem {
	locs := ahGridBlockRe.FindAllStringSubmatchIndex(htmlBody, -1)
	if len(locs) == 0 {
		return nil
	}
	items := make([]CatalogItem, 0, len(locs))
	for i, loc := range locs {
		showID := htmlBody[loc[2]:loc[3]]
		imgTag := htmlBody[loc[4]:loc[5]]
		srcM := ahAttrSrcRe.FindStringSubmatch(imgTag)
		if len(srcM) < 3 {
			continue
		}
		imgRel := firstNonEmpty(srcM[1], srcM[2])
		if imgRel == "" {
			continue
		}
		posterURL := resolveAhURL(imgRel)

		altTitle := ""
		if altM := ahAttrAltRe.FindStringSubmatch(imgTag); len(altM) >= 3 {
			altTitle = firstNonEmpty(altM[1], altM[2])
		}

		tailStart := loc[1]
		tailEnd := min(len(htmlBody), tailStart+400)
		if i+1 < len(locs) {
			tailEnd = locs[i+1][0]
		}
		tail := htmlBody[tailStart:tailEnd]
		nameTitle := ""
		if nm := ahSimilarNameRe.FindStringSubmatch(tail); len(nm) >= 2 {
			nameTitle = nm[1]
		}
		title := strings.TrimSpace(DecodeHTMLEntities(firstNonEmpty(nameTitle, altTitle)))
		if title == "" {
			continue
		}

		resolvedType := itemType
		if resolvedType == "" {
			if LooksLikeMovieTitle(title) {
				resolvedType = "movie"
			} else {
				resolvedType = "series"
			}
		}
		isMovie := resolvedType == "movie"
		genre, duration, desc, badge := "Anime • Series", "Series", "Full anime series available to stream.", "HD • Sub"
		if isMovie {
			genre = "Anime Movie"
			duration = "Movie"
			desc = "Feature-length anime movie in HD."
			badge = "Movie • HD"
		}

		items = append(items, CatalogItem{
			ID:        "ah_" + showID,
			Provider:  ProviderAH,
			Type:      resolvedType,
			Title:     title,
			Genre:     genre,
			Rating:    "★ HD",
			Duration:  duration,
			Desc:      desc,
			Poster:    posterURL,
			Banner:    posterURL,
			DetailURL: fmt.Sprintf("%sanime.php?%s", AHBase, showID),
			CurrentEp: 1,
			TotalEps:  1,
			Badge:     badge,
		})
	}
	return DedupeByID(items)
}

func ParseAnimeHeavenDetails(detailURL, htmlBody string) ShowDetails {
	showID := "unknown"
	if m := ahShowLinkRe.FindStringSubmatch(detailURL); len(m) >= 2 {
		showID = m[1]
	}
	poster := ""
	if m := ahPosterImgRe.FindStringSubmatch(htmlBody); len(m) >= 2 {
		poster = resolveAhURL(m[1])
	}
	title := ""
	if m := ahInfoTitleRe.FindStringSubmatch(htmlBody); len(m) >= 2 {
		title = strings.TrimSpace(DecodeHTMLEntities(m[1]))
	}
	desc := ""
	if m := ahInfoDescRe.FindStringSubmatch(htmlBody); len(m) >= 2 {
		desc = cleanText(m[1])
	}
	if desc == "" {
		desc = "Stream in HD with English subtitles."
	}

	var tags []string
	if tb := ahInfoTagsBlockRe.FindStringSubmatch(htmlBody); len(tb) >= 2 {
		for _, bm := range ahBoxItemRe.FindAllStringSubmatch(tb[1], -1) {
			if len(bm) >= 2 {
				t := strings.TrimSpace(DecodeHTMLEntities(bm[1]))
				if t != "" {
					tags = append(tags, t)
					if len(tags) == 3 {
						break
					}
				}
			}
		}
	}
	genre := "Anime • Sub"
	if len(tags) > 0 {
		genre = "Anime • " + strings.Join(tags, ", ")
	}

	year, rawScore := "", ""
	if yb := ahInfoYearBlockRe.FindStringSubmatch(htmlBody); len(yb) >= 2 {
		if ym := ahYearRe.FindStringSubmatch(yb[1]); len(ym) >= 2 {
			year = strings.TrimSpace(ym[1])
		}
		if sm := ahScoreRe.FindStringSubmatch(yb[1]); len(sm) >= 2 {
			rawScore = strings.TrimSpace(sm[1])
		}
	}
	rating := "★ HD"
	if rawScore != "" && rawScore != "?" {
		rating = "★ " + rawScore
	}

	showSeasonInfo := InferSeasonInfo(title, "", 1)
	maxSeason := showSeasonInfo.Season

	var episodes []EpisodeItem
	maxEp := 1
	for _, m := range ahEpisodeRe.FindAllStringSubmatch(htmlBody, -1) {
		if len(m) < 4 {
			continue
		}
		hash := m[1]
		epLabel := strings.TrimSpace(DecodeHTMLEntities(m[2]))
		timeAgo := strings.TrimSpace(DecodeHTMLEntities(m[3]))
		num := parseFirstInt(epLabel, 1)
		if num > maxEp {
			maxEp = num
		}
		epTitle := "Episode " + epLabel
		if title != "" {
			epTitle = fmt.Sprintf("%s - Episode %s", title, epLabel)
		}
		epSeasonInfo := InferSeasonInfo(title, epTitle, showSeasonInfo.Season)
		if epSeasonInfo.Season > maxSeason {
			maxSeason = epSeasonInfo.Season
		}
		episodes = append(episodes, EpisodeItem{
			Season:      epSeasonInfo.Season,
			SeasonLabel: epSeasonInfo.Label,
			Number:      epLabel,
			NumericNum:  num,
			Title:       epTitle,
			Target:      hash,
			TimeAgo:     timeAgo,
		})
	}

	return ShowDetails{
		ID:           "ah_" + showID,
		Provider:     ProviderAH,
		DetailURL:    detailURL,
		Title:        title,
		Desc:         desc,
		Genre:        genre,
		Rating:       rating,
		Year:         year,
		Poster:       poster,
		Banner:       poster,
		SeasonsCount: max(1, maxSeason),
		TotalEps:     maxEp,
		Episodes:     episodes,
	}
}

// IsAnimeHeavenDecoyURL detects AnimeHeaven's 3-second anti-bot/honeypot redirect clip
// (e.g. ?74073c8cd9cc129bd13fc7407fa81220&6162a8cdcd9b9c5d6162a8cdcd9b9c5d) whose first query
// param doesn't match the requested episode key or uses a doubled 16+16 hex decoy token.
func IsAnimeHeavenDecoyURL(rawURL string, expectedKey string) bool {
	qIdx := strings.IndexByte(rawURL, '?')
	if qIdx < 0 || qIdx+1 >= len(rawURL) {
		return false
	}
	query := rawURL[qIdx+1:]
	parts := strings.Split(query, "&")
	first := strings.TrimSpace(parts[0])
	if strings.HasSuffix(strings.ToLower(first), "3c8cd9cc129bd13fc7407fa81220") {
		return true
	}
	if expectedKey != "" && first != "" && !strings.EqualFold(first, strings.TrimSpace(expectedKey)) {
		return true
	}
	if len(parts) >= 2 {
		tok := strings.TrimSpace(parts[1])
		if len(tok) == 32 && tok[:16] == tok[16:] {
			return true
		}
	}
	return false
}

func ParseAnimeHeavenGateStreams(htmlBody string) StreamResolution {
	return ParseAnimeHeavenGateStreamsForKey(htmlBody, "")
}

func ParseAnimeHeavenGateStreamsForKey(htmlBody string, expectedKey string) StreamResolution {
	withoutComments := htmlCommentRe.ReplaceAllString(htmlBody, "")
	seen := make(map[string]bool)
	var urls []string
	collect := func(chunk string) {
		for _, m := range ahVideoSourceRe.FindAllStringSubmatch(chunk, -1) {
			if len(m) < 2 {
				continue
			}
			u := strings.TrimSpace(DecodeHTMLEntities(m[1]))
			if !strings.HasPrefix(u, "https://") || seen[u] {
				continue
			}
			if IsAnimeHeavenDecoyURL(u, expectedKey) {
				continue
			}
			seen[u] = true
			urls = append(urls, u)
		}
	}
	if vidBlock := ahVideoVidBlockRe.FindStringSubmatch(withoutComments); len(vidBlock) >= 2 {
		collect(vidBlock[1])
	}
	collect(withoutComments)
	return StreamResolution{
		StreamType:  "video",
		URLs:        urls,
		DurationSec: 0,
	}
}

func ParseLuciferListings(htmlBody, defaultType string, isPopular bool) []CatalogItem {
	var items []CatalogItem
	for _, m := range ldArticleRe.FindAllStringSubmatch(htmlBody, -1) {
		if len(m) < 2 {
			continue
		}
		block := m[1]
		hrefM := ldHrefRe.FindStringSubmatch(block)
		if len(hrefM) < 2 {
			continue
		}
		href := strings.TrimSpace(hrefM[1])
		if !strings.HasPrefix(href, LDBase+"anime/") {
			continue
		}
		slug := strings.TrimRight(strings.TrimPrefix(href, LDBase+"anime/"), "/")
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
		isMovie := strings.EqualFold(typeBadge, "Movie") || defaultType == "movie"
		if defaultType == "series" && strings.EqualFold(typeBadge, "Movie") {
			continue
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
		desc := "Watch all episodes in HD with subtitles."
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
			ID:          "ld_" + slug,
			Provider:    ProviderLD,
			Type:        itemType,
			Title:       title,
			Genre:       genre,
			Rating:      rating,
			Duration:    statusLabel,
			Desc:        desc,
			Poster:      poster,
			Banner:      poster,
			DetailURL:   href,
			CurrentEp:   parseFirstInt(epxBadge, 1),
			TotalEps:    max(1, parseFirstInt(epxBadge, 1)),
			Badge:       badge,
			ReleaseYear: ParseReleaseYear(title),
		})
	}
	return DedupeByID(items)
}

func ParseReleaseYear(title string) int {
	matches := yearParenRe.FindAllStringSubmatch(title, -1)
	for i := len(matches) - 1; i >= 0; i-- {
		if len(matches[i]) >= 2 {
			if y, err := strconv.Atoi(matches[i][1]); err == nil && y >= 1980 && y <= 2030 {
				return y
			}
		}
	}
	return 0
}

type LuciferSectionHit struct {
	NormalizedTitle string
	EpisodeNum      int
	EpisodeURL      string
}

func ParseLuciferHomepageSections(htmlBody string) (popularToday []LuciferSectionHit, latestRelease []LuciferSectionHit) {
	locs := ldReleasesHdrRe.FindAllStringSubmatchIndex(htmlBody, -1)
	for i, loc := range locs {
		heading := strings.ToLower(cleanText(htmlBody[loc[2]:loc[3]]))
		isPop := strings.Contains(heading, "popular today")
		isLatest := strings.Contains(heading, "latest release")
		if !isPop && !isLatest {
			continue
		}
		chunkEnd := min(len(htmlBody), loc[1]+20000)
		if i+1 < len(locs) && locs[i+1][0] < chunkEnd {
			chunkEnd = locs[i+1][0]
		}
		chunk := htmlBody[loc[1]:chunkEnd]
		for _, m := range ldArticleRe.FindAllStringSubmatch(chunk, -1) {
			if len(m) < 2 {
				continue
			}
			block := m[1]
			hrefM := ldHrefRe.FindStringSubmatch(block)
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
			baseTitle := strings.TrimSpace(ldStripEpTailRe.ReplaceAllString(fullTitle, ""))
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

func ParseAnimeHeavenHome(htmlBody string) []CatalogItem {
	banners := ParseAnimeHeavenBanners(htmlBody)
	chart := ParseAnimeHeavenChart(htmlBody, true, banners)
	grid := ParseAnimeHeavenGrid(htmlBody, "")
	return DedupeByID(append(chart, grid...))
}

func ParseLuciferDetails(detailURL, htmlBody string) ShowDetails {
	slug := strings.TrimRight(strings.TrimPrefix(detailURL, LDBase+"anime/"), "/")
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
	isCombinedS23 := strings.Contains(strings.ToLower(title), "season 2 & 3") || strings.Contains(strings.ToLower(title), "season 2&3")

	var episodes []EpisodeItem
	maxEp := 1
	for _, m := range ldEpListItemRe.FindAllStringSubmatch(htmlBody, -1) {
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
		// Normalize cumulative [253] bracket labels and off-by-one upstream epl-num typos using title/slug hints.
		if !strings.Contains(strings.ToLower(cleanLabel), "part") && !strings.Contains(cleanLabel, ".") {
			titleNum := 0
			if em := ldEpisodeNumRe.FindStringSubmatch(epTitle); len(em) >= 2 {
				titleNum = parseFirstInt(em[1], 0)
			}
			slugNum := 0
			if sm := ldEpSlugNumRe.FindStringSubmatch(epURL); len(sm) >= 2 {
				slugNum = parseFirstInt(sm[1], 0)
			}
			switch {
			case titleNum > 0 && titleNum != num && (strings.Contains(epTitle, fmt.Sprintf("[%d]", num)) || titleNum == num+1):
				num = titleNum
				cleanLabel = strconv.Itoa(titleNum)
			case slugNum > 0 && slugNum == num+1 && !strings.Contains(epURL, fmt.Sprintf("-part-%d", slugNum)):
				num = slugNum
				cleanLabel = strconv.Itoa(slugNum)
			}
		}
		if num > maxEp {
			maxEp = num
		}
		if epTitle == "" {
			epTitle = "Episode " + cleanLabel
		}
		epSeasonInfo := InferSeasonInfo(title, epTitle, showSeasonInfo.Season)
		if isCombinedS23 && epSeasonInfo.Season == 2 && num > 26 {
			epSeasonInfo.Season = 3
			epSeasonInfo.Label = "Season 3"
		}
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
		ID:           "ld_" + slug,
		Provider:     ProviderLD,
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

func ParseLuciferEpisodeStream(htmlBody string) (*StreamResolution, []string) {
	mirrorSeen := make(map[string]bool)
	var mirrors []string
	for _, m := range ldMirrorOptRe.FindAllStringSubmatch(htmlBody, -1) {
		if len(m) >= 2 {
			u := strings.TrimSpace(m[1])
			if !mirrorSeen[u] {
				mirrorSeen[u] = true
				mirrors = append(mirrors, u)
			}
		}
	}

	pembedStart := strings.Index(htmlBody, `id="pembed"`)
	if pembedStart < 0 {
		pembedStart = strings.Index(htmlBody, `id='pembed'`)
	}
	if pembedStart < 0 {
		return nil, mirrors
	}

	navIdx := strings.Index(htmlBody[pembedStart:], `class="item video-nav"`)
	if navIdx < 0 {
		navIdx = strings.Index(htmlBody[pembedStart:], `class="mobius"`)
	}
	pembedEnd := min(len(htmlBody), pembedStart+4000)
	if navIdx > 0 {
		pembedEnd = pembedStart + navIdx
	}
	pembedHTML := htmlBody[pembedStart:pembedEnd]

	durationSec := 0
	if dm := ldDurationMetaRe.FindStringSubmatch(pembedHTML); len(dm) >= 2 {
		durationSec, _ = strconv.Atoi(dm[1])
	}

	urlSeen := make(map[string]bool)
	var urls []string
	addURL := func(u string) {
		u = NormalizeDailymotionEmbedURL(u)
		if u != "" && !urlSeen[u] {
			urlSeen[u] = true
			urls = append(urls, u)
		}
	}

	for _, m := range ldMetaEmbedRe.FindAllStringSubmatch(pembedHTML, -1) {
		if len(m) >= 2 {
			u := strings.TrimSpace(DecodeHTMLEntities(m[1]))
			if IsAllowedEmbedHost(u) {
				addURL(u)
			}
		}
	}
	for _, m := range ldIframeSrcRe.FindAllStringSubmatch(pembedHTML, -1) {
		if len(m) >= 2 {
			u := strings.TrimSpace(DecodeHTMLEntities(m[1]))
			if IsAllowedEmbedHost(u) {
				addURL(u)
			}
		}
	}
	for _, m := range ldDMScriptRe.FindAllStringSubmatch(pembedHTML, -1) {
		if len(m) >= 3 {
			addURL(fmt.Sprintf("https://geo.dailymotion.com/player/%s.html?video=%s", m[1], m[2]))
		}
	}

	if len(urls) == 0 {
		return nil, mirrors
	}
	return &StreamResolution{
		StreamType:  "iframe",
		URLs:        urls,
		DurationSec: durationSec,
	}, mirrors
}

func InterleaveTwo(first, second []CatalogItem) []CatalogItem {
	out := make([]CatalogItem, 0, len(first)+len(second))
	n := max(len(first), len(second))
	for i := 0; i < n; i++ {
		if i < len(first) {
			out = append(out, first[i])
		}
		if i < len(second) {
			out = append(out, second[i])
		}
	}
	return out
}

func DedupeByID(items []CatalogItem) []CatalogItem {
	seen := make(map[string]bool, len(items))
	out := make([]CatalogItem, 0, len(items))
	for _, item := range items {
		if !seen[item.ID] {
			seen[item.ID] = true
			out = append(out, item)
		}
	}
	return out
}

func MergeAndInterleave(primaryA, primaryB []CatalogItem, maxSize int) []CatalogItem {
	out := make([]CatalogItem, 0, min(maxSize, len(primaryA)+len(primaryB)))
	seenIDs := make(map[string]bool)
	seenTitles := make(map[string]bool)

	idxA, idxB := 0, 0
	pickA := true
	for len(out) < maxSize && (idxA < len(primaryA) || idxB < len(primaryB)) {
		fromA := (pickA && idxA < len(primaryA)) || idxB >= len(primaryB)
		var cand CatalogItem
		if fromA {
			cand = primaryA[idxA]
			idxA++
		} else {
			cand = primaryB[idxB]
			idxB++
		}
		if seenIDs[cand.ID] {
			continue
		}
		seenIDs[cand.ID] = true
		norm := NormalizeTitle(cand.Title)
		if norm != "" && seenTitles[norm] {
			continue
		}
		if norm != "" {
			seenTitles[norm] = true
		}
		out = append(out, cand)
		pickA = !fromA
	}
	return out
}
