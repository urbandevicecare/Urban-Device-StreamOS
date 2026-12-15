package config

import (
	"bufio"
	"net"
	"os"
	"strings"
)

type Config struct {
	DisableProviderJobs    bool
	Host                   string
	Port                   string
	AppEnv                 string
	DatabaseURL            string
	RedisURL               string
	JWTSecret              string
	MasterAdminEmail       string
	SupabaseURL            string
	SupabaseAnonKey        string
	SupabaseJWTSecret      string
	TMDBAPIKey             string
	TraktClientID          string
	TraktClientSecret      string
	SMTPHost               string
	SMTPPort               string
	SMTPUser               string
	SMTPPass               string
	SMTPFrom               string
	SMTPInsecureSkipVerify bool
	PlaylistsDir           string
	AllowedOrigins         []string
}

// ListenAddr returns the host:port the HTTP server binds to.
// Defaults to loopback; containers set HOST=0.0.0.0.
func (c Config) ListenAddr() string {
	return net.JoinHostPort(c.Host, c.Port)
}

func (c Config) IsProd() bool {
	return strings.EqualFold(c.AppEnv, "production")
}

// SMTPEnabled reports whether an SMTP server and sender address are configured.
func (c Config) SMTPEnabled() bool {
	return c.SMTPHost != "" && c.SMTPFrom != ""
}

// NormalizeSupabaseURL strips accidental REST/Auth path suffixes so OAuth uses the base project URL.
func NormalizeSupabaseURL(raw string) string {
	u := strings.TrimRight(strings.TrimSpace(raw), "/")
	if u == "" {
		return ""
	}
	lower := strings.ToLower(u)
	for _, suffix := range []string{"/rest/v1", "/auth/v1", "/storage/v1"} {
		if strings.HasSuffix(lower, suffix) {
			u = strings.TrimRight(u[:len(u)-len(suffix)], "/")
			break
		}
	}
	return u
}

func Load() Config {
	loadDotEnv(".env")

	originsRaw := envOr("ALLOWED_ORIGINS", "http://localhost:8787,http://127.0.0.1:8787,http://localhost:5173")
	var origins []string
	for _, o := range strings.Split(originsRaw, ",") {
		if trimmed := strings.TrimSpace(o); trimmed != "" {
			origins = append(origins, trimmed)
		}
	}

	// Existing installations retain their owner. New private instances opt in explicitly.
	masterAdmin := envOr("STREAMOS_OWNER_EMAIL", "urbandevice.care@gmail.com")

	return Config{
		DisableProviderJobs:    envBool("STREAMOS_DISABLE_PROVIDER_JOBS"),
		Host:                   envOr("HOST", "127.0.0.1"),
		Port:                   envOr("PORT", "8080"),
		AppEnv:                 envOr("APP_ENV", "development"),
		DatabaseURL:            envOr("DATABASE_URL", "postgres://slyb.@127.0.0.1:5432/streamflix?sslmode=disable"),
		RedisURL:               strings.TrimSpace(os.Getenv("REDIS_URL")),
		JWTSecret:              envOr("JWT_SECRET", "dev-streamos-local-secret-change-in-prod"),
		MasterAdminEmail:       masterAdmin,
		SupabaseURL:            NormalizeSupabaseURL(os.Getenv("SUPABASE_URL")),
		SupabaseAnonKey:        strings.TrimSpace(os.Getenv("SUPABASE_ANON_KEY")),
		SupabaseJWTSecret:      strings.TrimSpace(os.Getenv("SUPABASE_JWT_SECRET")),
		TMDBAPIKey:             strings.TrimSpace(os.Getenv("TMDB_API_KEY")),
		TraktClientID:          strings.TrimSpace(os.Getenv("TRAKT_CLIENT_ID")),
		TraktClientSecret:      strings.TrimSpace(os.Getenv("TRAKT_CLIENT_SECRET")),
		SMTPHost:               strings.TrimSpace(os.Getenv("SMTP_HOST")),
		SMTPPort:               envOr("SMTP_PORT", "587"),
		SMTPUser:               strings.TrimSpace(os.Getenv("SMTP_USER")),
		SMTPPass:               strings.TrimSpace(os.Getenv("SMTP_PASS")),
		SMTPFrom:               envOr("SMTP_FROM", strings.TrimSpace(os.Getenv("SMTP_USER"))),
		SMTPInsecureSkipVerify: envBool("SMTP_INSECURE_SKIP_VERIFY"),
		PlaylistsDir:           envOr("PLAYLISTS_DIR", "./playlists"),
		AllowedOrigins:         origins,
	}
}

func envBool(key string) bool {
	v := strings.TrimSpace(os.Getenv(key))
	return strings.EqualFold(v, "true") || v == "1"
}

func envOr(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func loadDotEnv(path string) {
	f, err := os.Open(path)
	if err != nil {
		return
	}
	defer f.Close()

	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		key := strings.TrimSpace(k)
		val := strings.Trim(strings.TrimSpace(v), `"'`)
		if key != "" && os.Getenv(key) == "" {
			_ = os.Setenv(key, val)
		}
	}
}
