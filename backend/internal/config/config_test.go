package config

import "testing"

func TestMasterAdminEmailIsCanonicalAdmin(t *testing.T) {
	for _, envVal := range []string{"", "admin@streamos.local", "old-admin@example.com", "urbandevice.care@gmail.com"} {
		t.Setenv("MASTER_ADMIN_EMAIL", envVal)
		cfg := Load()
		if cfg.MasterAdminEmail != "urbandevice.care@gmail.com" {
			t.Fatalf("expected MasterAdminEmail urbandevice.care@gmail.com for env=%q, got %q", envVal, cfg.MasterAdminEmail)
		}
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
