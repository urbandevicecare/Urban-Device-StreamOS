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
