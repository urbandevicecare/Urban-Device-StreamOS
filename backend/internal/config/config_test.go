package config

import "testing"

func TestMasterAdminEmailDefaultAndLegacyUpgrade(t *testing.T) {
	t.Setenv("MASTER_ADMIN_EMAIL", "")
	cfg := Load()
	if cfg.MasterAdminEmail != "urbandevice.care@gmail.com" {
		t.Fatalf("expected default MasterAdminEmail urbandevice.care@gmail.com, got %q", cfg.MasterAdminEmail)
	}

	t.Setenv("MASTER_ADMIN_EMAIL", "admin@streamos.local")
	cfgLegacy := Load()
	if cfgLegacy.MasterAdminEmail != "urbandevice.care@gmail.com" {
		t.Fatalf("expected legacy placeholder upgraded to urbandevice.care@gmail.com, got %q", cfgLegacy.MasterAdminEmail)
	}
}

func TestNormalizeSupabaseURLStripsRestV1(t *testing.T) {
	cases := map[string]string{
		"https://fjsrjwvcnuwffsnkhhks.supabase.co/rest/v1":  "https://fjsrjwvcnuwffsnkhhks.supabase.co",
		"https://fjsrjwvcnuwffsnkhhks.supabase.co/rest/v1/": "https://fjsrjwvcnuwffsnkhhks.supabase.co",
		"https://fjsrjwvcnuwffsnkhhks.supabase.co/auth/v1":  "https://fjsrjwvcnuwffsnkhhks.supabase.co",
		"https://fjsrjwvcnuwffsnkhhks.supabase.co/":         "https://fjsrjwvcnuwffsnkhhks.supabase.co",
	}
	for in, want := range cases {
		if got := NormalizeSupabaseURL(in); got != want {
			t.Fatalf("NormalizeSupabaseURL(%q) = %q, want %q", in, got, want)
		}
	}
}
