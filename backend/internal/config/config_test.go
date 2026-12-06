package config

import "testing"

func TestListenAddrDefaultsToLoopback(t *testing.T) {
	t.Setenv("HOST", "")
	t.Setenv("PORT", "")
	cfg := Load()
	if got := cfg.ListenAddr(); got != "127.0.0.1:8080" {
		t.Fatalf("ListenAddr() = %q, want 127.0.0.1:8080", got)
	}
}

func TestListenAddrHonoursHostAndPort(t *testing.T) {
	t.Setenv("HOST", "0.0.0.0")
	t.Setenv("PORT", "9090")
	cfg := Load()
	if got := cfg.ListenAddr(); got != "0.0.0.0:9090" {
		t.Fatalf("ListenAddr() = %q, want 0.0.0.0:9090", got)
	}
}

func TestListenAddrIPv6(t *testing.T) {
	cfg := Config{Host: "::", Port: "8080"}
	if got := cfg.ListenAddr(); got != "[::]:8080" {
		t.Fatalf("ListenAddr() = %q, want [::]:8080", got)
	}
}

func TestSMTPConfigDefaultsAndFallback(t *testing.T) {
	t.Setenv("SMTP_HOST", "")
	t.Setenv("SMTP_PORT", "")
	t.Setenv("SMTP_USER", "")
	t.Setenv("SMTP_FROM", "")
	t.Setenv("SMTP_INSECURE_SKIP_VERIFY", "")

	cfg := Load()
	if cfg.SMTPEnabled() {
		t.Fatal("SMTPEnabled() = true when SMTP_HOST and SMTP_FROM are empty")
	}
	if cfg.SMTPPort != "587" {
		t.Fatalf("SMTPPort = %q, want 587", cfg.SMTPPort)
	}
	if cfg.SMTPInsecureSkipVerify {
		t.Fatal("SMTPInsecureSkipVerify = true when unset")
	}

	t.Setenv("SMTP_HOST", "mail.example.com")
	t.Setenv("SMTP_USER", "noreply@example.com")
	t.Setenv("SMTP_INSECURE_SKIP_VERIFY", "TRUE")

	cfg = Load()
	if !cfg.SMTPEnabled() {
		t.Fatal("SMTPEnabled() = false when SMTP_HOST and SMTP_USER fallback are set")
	}
	if cfg.SMTPFrom != "noreply@example.com" {
		t.Fatalf("SMTPFrom = %q, want noreply@example.com", cfg.SMTPFrom)
	}
	if !cfg.SMTPInsecureSkipVerify {
		t.Fatal("SMTPInsecureSkipVerify = false for TRUE")
	}

	t.Setenv("SMTP_INSECURE_SKIP_VERIFY", "1")
	if !Load().SMTPInsecureSkipVerify {
		t.Fatal("SMTPInsecureSkipVerify = false for 1")
	}
}
