package api

import (
	"strings"
	"testing"
)

func TestAssembleSeasonGroupsOrdersAndLinksSiblingSeasons(t *testing.T) {
	cur := MediaItemDTO{
		ID:            "ah_tx0yl",
		Title:         "As a Reincarnated Aristocrat, I’ll Use My Appraisal Skill to Rise in the World Season 3",
		Provider:      "ah",
		Format:        "series",
		DetailURL:     "https://animeheaven.me/anime.php?tx0yl",
		SeasonsCount:  3,
		EpisodesCount: 12,
	}
	candidates := []rawMediaCandidate{
		{
			ID:            "ah_pltkk",
			Title:         "As a Reincarnated Aristocrat, I'll Use My Appraisal Skill to Rise in the World Season 2",
			Provider:      "ah",
			DetailURL:     "https://animeheaven.me/anime.php?pltkk",
			EpisodesCount: 12,
		},
		{
			ID:            "ah_e2s5d",
			Title:         "As a Reincarnated Aristocrat, I’ll Use My Appraisal Skill to Rise in the World",
			Provider:      "ah",
			DetailURL:     "https://animeheaven.me/anime.php?e2s5d",
			EpisodesCount: 12,
		},
		{
			ID:            "ah_unrelated",
			Title:         "Solo Leveling Season 2: Arise from the Shadow",
			Provider:      "ah",
			DetailURL:     "https://animeheaven.me/anime.php?ab3hd",
			EpisodesCount: 13,
		},
	}

	groups := AssembleSeasonGroups(cur, candidates, map[string]int{"ah_tx0yl": 1})
	if len(groups) != 3 {
		t.Fatalf("expected 3 season groups, got %d: %+v", len(groups), groups)
	}
	if groups[0].SeasonNumber != 1 || groups[1].SeasonNumber != 2 || groups[2].SeasonNumber != 3 {
		t.Fatalf("expected seasons ordered 1,2,3; got %+v", groups)
	}
	if !groups[2].IsCurrent || groups[2].EpisodesCount != 11 {
		t.Fatalf("expected current season 3 marked current with 11 visible episodes after 1 hidden, got %+v", groups[2])
	}
}

func TestAssembleSeasonGroupsSplitsCombinedSwallowedStarS2And3(t *testing.T) {
	cur := MediaItemDTO{
		ID:            "ld_swallowed-star-season-4-new",
		Title:         "Swallowed Star Season 4 (2023)",
		Provider:      "ld",
		Format:        "series",
		DetailURL:     "https://luciferdonghua.in/anime/swallowed-star-season-4-new/",
		EpisodesCount: 169,
	}
	candidates := []rawMediaCandidate{
		{
			ID:            "ld_swallowed-star-season-2",
			Title:         "Swallowed Star Season 2 & 3",
			Provider:      "ld",
			DetailURL:     "https://luciferdonghua.in/anime/swallowed-star-season-2/",
			EpisodesCount: 60,
		},
		{
			ID:            "ld_swallowed-star-movie-1",
			Title:         "Swallowed Star [Movie]: Blood Luo",
			Provider:      "ld",
			DetailURL:     "https://luciferdonghua.in/anime/movie/",
			EpisodesCount: 1,
		},
	}

	groups := AssembleSeasonGroups(cur, candidates, nil)
	if len(groups) != 3 {
		t.Fatalf("expected Seasons 2, 3, 4 (excluding movie!), got %d: %+v", len(groups), groups)
	}
	if groups[0].SeasonNumber != 2 || groups[0].MinEp != 1 || groups[0].MaxEp != 26 ||
		groups[1].SeasonNumber != 3 || groups[1].MinEp != 27 ||
		groups[2].SeasonNumber != 4 || !groups[2].IsCurrent {
		t.Fatalf("unexpected Swallowed Star groups: %+v", groups)
	}
}

func TestShouldTreatReasonAsMissing(t *testing.T) {
	for _, positive := range []string{"no_playable_stream", "resolve_failed: http 404", "missing_episode"} {
		if !shouldTreatReasonAsMissing(positive) {
			t.Fatalf("expected %q to count as missing/broken episode", positive)
		}
	}
	for _, negative := range []string{
		"hls_fatal_error",
		"",
		"user_aborted",
		"playback_timeout_12s",
		"buffering_stalled",
		"MEDIA_ERR_NETWORK",
		"context deadline exceeded",
	} {
		if shouldTreatReasonAsMissing(negative) {
			t.Fatalf("expected %q NOT to trigger missing episode strike", negative)
		}
	}
}

func TestBuildPendingAccountApprovalEmail(t *testing.T) {
	subj, body, _ := buildPendingAccountApprovalEmail("newuser@example.com", "Alex", "google", "", "")
	if !strings.Contains(subj, "newuser@example.com") {
		t.Fatalf("expected subject to include user email, got %q", subj)
	}
	if !strings.Contains(body, "Alex") || !strings.Contains(body, "google") || !strings.Contains(body, "Admin -> Users") {
		t.Fatalf("expected body to include user details and approval instructions, got %q", body)
	}
}
