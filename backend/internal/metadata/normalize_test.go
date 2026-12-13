package metadata

import "testing"

func TestNormalizeTitleAndValidateURL(t *testing.T) {
	if got := NormalizeTitle("Shōgun: Season 1!"); got != "sh gun season 1" {
		t.Fatalf("unexpected NormalizeTitle: %q", got)
	}
	if !ValidateMediaURL("https://example.com/embed/123") {
		t.Fatal("expected https URL to pass")
	}
	if ValidateMediaURL("javascript:alert(1)") || ValidateMediaURL("ftp://bad.host/a") || ValidateMediaURL("") {
		t.Fatal("expected non-http(s) URLs to fail validation")
	}
}

func TestCleanSearchTitleAndYearStripsNoise(t *testing.T) {
	title, year := CleanSearchTitleAndYear("UK - Top Gun: Maverick (2022) [4K]")
	if title != "Top Gun: Maverick" || year != 2022 {
		t.Fatalf("expected clean title & year (Top Gun: Maverick, 2022), got (%q, %d)", title, year)
	}
	title2, year2 := CleanSearchTitleAndYear("4K | Spider-Man: Across the Spider-Verse 2023 UHD")
	if title2 != "Spider-Man: Across the Spider-Verse" || year2 != 2023 {
		t.Fatalf("expected clean title & year (Spider-Man: Across the Spider-Verse, 2023), got (%q, %d)", title2, year2)
	}
}
