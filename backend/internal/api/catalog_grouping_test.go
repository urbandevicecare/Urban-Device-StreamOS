package api

import (
	"testing"

	"streamflix-api/internal/animeengine"
)

func TestAssembleSeasonGroupsBlueLockUnifiedAndDeduplicated(t *testing.T) {
	cur := MediaItemDTO{
		ID:            "ah_mv1ee",
		Title:         "Blue Lock",
		Provider:      "ah",
		Format:        "series",
		DetailURL:     "https://animeheaven.me/anime.php?mv1ee",
		EpisodesCount: 24,
	}
	candidates := []rawMediaCandidate{
		{
			ID:            "ha_blue-lock-season-2-jkfxhs",
			Title:         "Blue Lock Season 2",
			Format:        "series",
			Provider:      "ha",
			DetailURL:     "https://hianimes.se/anime/blue-lock-season-2-jkfxhs",
			EpisodesCount: 14,
		},
		{
			ID:            "ah_adead",
			Title:         "Blue Lock vs. U-20 Japan",
			Format:        "series",
			Provider:      "ah",
			DetailURL:     "https://animeheaven.me/anime.php?adead",
			EpisodesCount: 14,
		},
		{
			ID:            "ah_97wef",
			Title:         "Blue Lock Movie: EPISODE Nagi",
			Format:        "movie",
			Provider:      "ah",
			DetailURL:     "https://animeheaven.me/anime.php?97wef",
			EpisodesCount: 1,
		},
	}

	groups := AssembleSeasonGroups(cur, candidates, nil)
	if len(groups) != 2 {
		t.Fatalf("expected exactly 2 seasons (Season 1 & deduplicated Season 2, excluding movie), got %d: %+v", len(groups), groups)
	}
	if groups[0].SeasonNumber != 1 || groups[0].EpisodesCount != 24 || !groups[0].IsCurrent {
		t.Fatalf("expected Season 1 first, got %+v", groups[0])
	}
	if groups[1].SeasonNumber != 2 || groups[1].EpisodesCount != 14 || groups[1].Subtitle != "U-20 Japan" {
		t.Fatalf("expected Season 2 merged with U-20 Japan subtitle and 14 eps, got %+v", groups[1])
	}
}

func TestAssembleSeasonGroupsDeduplicatesCrossProviderSeasonsAndArcs(t *testing.T) {
	cur := MediaItemDTO{
		ID:            "ah_03wgk",
		Title:         "The Apothecary Diaries",
		Provider:      "ah",
		Format:        "series",
		DetailURL:     "https://animeheaven.me/anime.php?03wgk",
		EpisodesCount: 24,
	}
	candidates := []rawMediaCandidate{
		{ID: "ah_us0bt", Title: "The Apothecary Diaries 2nd Season", Format: "series", Provider: "ah", DetailURL: "https://animeheaven.me/anime.php?us0bt", EpisodesCount: 24},
		{ID: "ah_igk5o", Title: "The Apothecary Diaries 3rd Season", Format: "series", Provider: "ah", DetailURL: "https://animeheaven.me/anime.php?igk5o", EpisodesCount: 11},
		{ID: "ha_the-apothecary-diaries-season-3-d6ielq", Title: "The Apothecary Diaries Season 3", Format: "series", Provider: "ha", DetailURL: "https://hianimes.se/anime/the-apothecary-diaries-season-3-d6ielq", EpisodesCount: 11},
	}

	groups := AssembleSeasonGroups(cur, candidates, nil)
	if len(groups) != 3 {
		t.Fatalf("expected 3 deduplicated seasons for Apothecary Diaries, got %d: %+v", len(groups), groups)
	}
	if groups[0].SeasonNumber != 1 || groups[1].SeasonNumber != 2 || groups[2].SeasonNumber != 3 {
		t.Fatalf("unexpected season order: %+v", groups)
	}

	trCur := MediaItemDTO{
		ID:            "ah_btyiu",
		Title:         "Tokyo Revengers",
		Provider:      "ah",
		Format:        "series",
		DetailURL:     "https://animeheaven.me/anime.php?btyiu",
		EpisodesCount: 24,
	}
	trCandidates := []rawMediaCandidate{
		{ID: "ah_wu6oz", Title: "Tokyo Revengers: Christmas Showdown Arc", Format: "series", Provider: "ah", DetailURL: "https://animeheaven.me/anime.php?wu6oz", EpisodesCount: 13},
		{ID: "ah_8w70z", Title: "Tokyo Revengers: Tenjiku-hen", Format: "series", Provider: "ah", DetailURL: "https://animeheaven.me/anime.php?8w70z", EpisodesCount: 13},
		{ID: "ah_kybuw", Title: "Tokyo Revengers: Battle of Three Deities", Format: "series", Provider: "ah", DetailURL: "https://animeheaven.me/anime.php?kybuw", EpisodesCount: 11},
		{ID: "ha_tokyo-revengers:-war-of-the-three-titan-arc-7111ox", Title: "Tokyo Revengers: War of the Three Titan Arc", Format: "series", Provider: "ha", DetailURL: "https://hianimes.se/anime/tokyo-revengers:-war-of-the-three-titan-arc-7111ox", EpisodesCount: 11},
	}
	trGroups := AssembleSeasonGroups(trCur, trCandidates, nil)
	if len(trGroups) != 4 {
		t.Fatalf("expected 4 Tokyo Revengers seasons (cross-provider 11-ep arc deduplicated), got %d: %+v", len(trGroups), trGroups)
	}
}

func TestConsolidateCatalogSeriesAndFranchiseRelations(t *testing.T) {
	items := []MediaItemDTO{
		{ID: "ah_mv1ee", Title: "Blue Lock", Format: "series", Category: "anime", Provider: "ah", DetailURL: "https://animeheaven.me/anime.php?mv1ee", EpisodesCount: 24, TrendingScore: 95},
		{ID: "ha_blue-lock-season-2-jkfxhs", Title: "Blue Lock Season 2", Format: "series", Category: "anime", Provider: "ha", DetailURL: "https://hianimes.se/anime/blue-lock-season-2-jkfxhs", EpisodesCount: 14, TrendingScore: 88},
		{ID: "ah_97wef", Title: "Blue Lock Movie: EPISODE Nagi", Format: "movie", Category: "movies", Provider: "ah", DetailURL: "https://animeheaven.me/anime.php?97wef", EpisodesCount: 1, TrendingScore: 84},
		{ID: "ha_blue-lock:-episode-nagi-m8rncc", Title: "Blue Lock: Episode Nagi", Format: "movie", Category: "movies", Provider: "ha", DetailURL: "https://hianimes.se/anime/blue-lock:-episode-nagi-m8rncc", EpisodesCount: 1, TrendingScore: 80},
		{ID: "ld_battle-through-the-heavens-season-5-new", Title: "Battle Through The Heavens Season 5", Format: "series", Category: "anime", Provider: "ld", DetailURL: "https://luciferdonghua.in/anime/btth-s5/", EpisodesCount: 219, TrendingScore: 92},
		{ID: "ld_battle-through-the-heavens-season-1", Title: "Battle Through The Heavens Season 1", Format: "series", Category: "anime", Provider: "ld", DetailURL: "https://luciferdonghua.in/anime/btth-s1/", EpisodesCount: 12, TrendingScore: 70},
		{ID: "ld_battle-through-the-heavens-the-battle-of-two-emperors-movie", Title: "Battle Through the Heavens: The Battle of Two Emperors [Movie]", Format: "movie", Category: "movies", Provider: "ld", DetailURL: "https://luciferdonghua.in/anime/btth-movie/", EpisodesCount: 1, TrendingScore: 75},
		{ID: "ld_battle-through-the-heavens-special", Title: "Battle Through The Heavens Special", Format: "series", Category: "anime", Provider: "ld", DetailURL: "https://luciferdonghua.in/anime/btth-special/", EpisodesCount: 2, TrendingScore: 68},
		{ID: "ld_soul-land-s-2", Title: "Soul Land (Douluo Dalu) Season 2", Format: "series", Category: "anime", Provider: "ld", DetailURL: "https://luciferdonghua.in/anime/sl-s2/", EpisodesCount: 237, TrendingScore: 90},
		{ID: "ld_soul-land-2-the-peerless-tang-sect-new-2023", Title: "Soul Land 2: The Peerless Tang Sect (2023)", Format: "series", Category: "anime", Provider: "ld", DetailURL: "https://luciferdonghua.in/anime/sl2/", EpisodesCount: 183, TrendingScore: 89},
		{ID: "ld_soul-land-sword-dao-movie-douluo-dalu-jiandao-chen-xin", Title: "Soul Land: Sword Dao [Movie] – Douluo Dalu: Jiandao Chen Xin", Format: "series", Category: "anime", Provider: "ld", DetailURL: "https://luciferdonghua.in/anime/sl-movie/", EpisodesCount: 1, TrendingScore: 76},
	}

	consolidated := ConsolidateCatalogSeries(items)

	findByID := func(id string) (MediaItemDTO, bool) {
		for _, it := range consolidated {
			if it.ID == id {
				return it, true
			}
		}
		return MediaItemDTO{}, false
	}

	bl, ok := findByID("ah_mv1ee")
	if !ok || bl.SeasonsCount != 2 {
		t.Fatalf("expected consolidated Blue Lock with 2 seasons, got ok=%v %+v", ok, bl)
	}
	if _, dupExists := findByID("ha_blue-lock-season-2-jkfxhs"); dupExists {
		t.Fatalf("expected Blue Lock Season 2 collapsed into ah_mv1ee")
	}
	if _, colonDup := findByID("ha_blue-lock:-episode-nagi-m8rncc"); colonDup {
		t.Fatalf("expected duplicate ha_ colon-slug Episode Nagi movie dropped in favor of ah_97wef")
	}

	btth, ok := findByID("ld_battle-through-the-heavens-season-1")
	if !ok || btth.Title != "Battle Through The Heavens" || btth.SeasonsCount != 2 || btth.TrendingScore != 92 {
		t.Fatalf("expected BTTH consolidated on Season 1 rep with normalized title & max TrendingScore, got %+v", btth)
	}

	slMovie, ok := findByID("ld_soul-land-sword-dao-movie-douluo-dalu-jiandao-chen-xin")
	if !ok || slMovie.Format != "movie" {
		t.Fatalf("expected Soul Land movie repaired to format=movie, got %+v", slMovie)
	}

	blMovs, blSisters := BuildFranchiseRelations(bl, map[string]bool{"ah_mv1ee": true, "ah_adead": true}, items)
	if len(blMovs) != 1 || blMovs[0].ID != "ah_97wef" {
		t.Fatalf("expected Blue Lock related movie ah_97wef, got %+v", blMovs)
	}
	if len(blSisters) != 1 || blSisters[0].ID != "ah_97wef" {
		t.Fatalf("expected merged alternate Season 2 ha_blue-lock-season-2-jkfxhs excluded and only ah_97wef returned, got %+v", blSisters)
	}

	btthMovs, btthSisters := BuildFranchiseRelations(btth, map[string]bool{"ld_battle-through-the-heavens-season-1": true, "ld_battle-through-the-heavens-season-5-new": true}, items)
	if len(btthMovs) != 1 || btthMovs[0].ID != "ld_battle-through-the-heavens-the-battle-of-two-emperors-movie" {
		t.Fatalf("expected BTTH related movie, got %+v", btthMovs)
	}
	if len(btthSisters) != 2 {
		t.Fatalf("expected BTTH sister titles (Special + Movie), got %+v", btthSisters)
	}

	sl1 := items[8]
	slMovs, slSisters := BuildFranchiseRelations(sl1, map[string]bool{"ld_soul-land-s-2": true}, items)
	if len(slMovs) != 1 || slMovs[0].ID != "ld_soul-land-sword-dao-movie-douluo-dalu-jiandao-chen-xin" {
		t.Fatalf("expected Soul Land related movie, got %+v", slMovs)
	}
	if len(slSisters) != 2 || slSisters[0].ID != "ld_soul-land-2-the-peerless-tang-sect-new-2023" {
		t.Fatalf("expected Soul Land sister titles (Soul Land 2 + Movie), got %+v", slSisters)
	}
}

func TestCollapseVerifiedSearchItemsRemovesDuplicatesAndNormalizes(t *testing.T) {
	items := []animeengine.CatalogItem{
		{ID: "ah_mv1ee", Provider: "ah", Type: "series", Title: "Blue Lock", TotalEps: 24},
		{ID: "ah_adead", Provider: "ah", Type: "series", Title: "Blue Lock vs. U-20 Japan", TotalEps: 14},
		{ID: "ha_blue-lock-season-2-jkfxhs", Provider: "ha", Type: "series", Title: "Blue Lock Season 2", TotalEps: 14},
		{ID: "ah_97wef", Provider: "ah", Type: "movie", Title: "Blue Lock Movie: EPISODE Nagi", TotalEps: 1},
		{ID: "ha_blue-lock:-episode-nagi-m8rncc", Provider: "ha", Type: "movie", Title: "Blue Lock: Episode Nagi", TotalEps: 1},
	}

	got := collapseVerifiedSearchItems(items)
	if len(got) != 2 {
		t.Fatalf("expected 2 clean Blue Lock search items (1 unified series + 1 movie), got %d: %+v", len(got), got)
	}
	if got[0].ID != "ah_mv1ee" || got[1].ID != "ah_97wef" {
		t.Fatalf("unexpected collapsed search results: %+v", got)
	}
}
