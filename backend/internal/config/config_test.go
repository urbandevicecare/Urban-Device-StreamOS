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
