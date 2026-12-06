package config

import (
	"bufio"
	"os"
	"strings"
)

type Config struct {
	Port              string
	AppEnv            string
	DatabaseURL       string
	RedisURL          string
	JWTSecret         string
	MasterAdminEmail  string
	SupabaseURL       string
	SupabaseAnonKey   string
	SupabaseJWTSecret string
	TMDBAPIKey        string
	TraktClientID     string
	TraktClientSecret string
	PlaylistsDir      string
	AllowedOrigins    []string
}

func (c Config) IsProd() bool {
	return strings.EqualFold(c.AppEnv, "production")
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

	return Config{
		Port:              envOr("PORT", "8080"),
		AppEnv:            envOr("APP_ENV", "development"),
		DatabaseURL:       envOr("DATABASE_URL", "postgres://slyb.@127.0.0.1:5432/streamflix?sslmode=disable"),
		RedisURL:          strings.TrimSpace(os.Getenv("REDIS_URL")),
		JWTSecret:         envOr("JWT_SECRET", "dev-streamos-local-secret-change-in-prod"),
		MasterAdminEmail:  strings.ToLower(envOr("MASTER_ADMIN_EMAIL", "admin@streamos.local")),
		SupabaseURL:       strings.TrimRight(strings.TrimSpace(os.Getenv("SUPABASE_URL")), "/"),
		SupabaseAnonKey:   strings.TrimSpace(os.Getenv("SUPABASE_ANON_KEY")),
		SupabaseJWTSecret: strings.TrimSpace(os.Getenv("SUPABASE_JWT_SECRET")),
		TMDBAPIKey:        strings.TrimSpace(os.Getenv("TMDB_API_KEY")),
		TraktClientID:     strings.TrimSpace(os.Getenv("TRAKT_CLIENT_ID")),
		TraktClientSecret: strings.TrimSpace(os.Getenv("TRAKT_CLIENT_SECRET")),
		PlaylistsDir:      envOr("PLAYLISTS_DIR", "./playlists"),
		AllowedOrigins:    origins,
	}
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
