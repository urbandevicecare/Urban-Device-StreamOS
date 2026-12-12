package db

import (
	"context"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"
)

var nonAlnumRe = regexp.MustCompile(`[^a-z0-9]+`)

func NormalizeTitle(t string) string {
	return strings.TrimSpace(nonAlnumRe.ReplaceAllString(strings.ToLower(t), " "))
}

type seedTitle struct {
	ID            string
	Title         string
	Type          string
	Category      string
	Format        string
	Origin        string
	Badge         string
	Genres        []string
	Rating        string
	Year          int
	SeasonsCount  int
	EpisodesCount int
	Duration      string
	Studio        string
	Quality       string
	Desc          string
	Poster        string
	Backdrop      string
	Ambient       string
	TrendingScore float64
	SampleHLS     string
}

var initialCatalog = []seedTitle{
	{
		ID: "berserk", Title: "BERSERK: THE ECLIPSE SAGA", Type: "Anime", Category: "anime", Format: "series", Origin: "anime",
		Genres: []string{"Dark Fantasy", "Action"}, Rating: "TV-MA", Year: 2024, SeasonsCount: 1, EpisodesCount: 12,
		Studio: "Studio Eclipse", Quality: "4K HDR • Dolby Atmos",
		Desc: "A relentless warrior battles demonic forces in a doomed world.",
		Poster: "/static/assets/hero_berserk_clean.jpg", Backdrop: "/static/assets/hero_berserk_clean.jpg", Ambient: "rgba(92, 108, 148, 0.28)",
		TrendingScore: 95, SampleHLS: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
	},
	{
		ID: "solo_leveling", Title: "Solo Leveling", Type: "Anime", Category: "anime", Format: "series", Origin: "anime", Badge: "DUB",
		Genres: []string{"Action", "Fantasy"}, Rating: "TV-MA", Year: 2025, SeasonsCount: 2, EpisodesCount: 25,
		Studio: "A-1 Pictures", Quality: "4K • Sub & Dub",
		Desc: "The weakest hunter of all mankind discovers a mysterious system that allows him to level up without limits.",
		Poster: "/static/assets/poster_solo.jpg", Backdrop: "/static/assets/poster_solo.jpg", Ambient: "rgba(56, 102, 184, 0.3)",
		TrendingScore: 98, SampleHLS: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
	},
	{
		ID: "demon_slayer", Title: "Demon Slayer: Kimetsu no Yaiba", Type: "Anime", Category: "anime", Format: "series", Origin: "anime", Badge: "NEW",
		Genres: []string{"Action", "Dark Fantasy"}, Rating: "TV-MA", Year: 2024, SeasonsCount: 4, EpisodesCount: 63,
		Studio: "ufotable", Quality: "4K HDR",
		Desc: "Tanjiro Kamado battles demons to cure his sister Nezuko and avenge his family.",
		Poster: "/static/assets/poster_ds.jpg", Backdrop: "/static/assets/poster_ds.jpg", Ambient: "rgba(174, 48, 78, 0.3)",
		TrendingScore: 94, SampleHLS: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
	},
	{
		ID: "frieren", Title: "Frieren: Beyond Journey's End", Type: "Anime", Category: "anime", Format: "series", Origin: "anime",
		Genres: []string{"Fantasy", "Adventure", "Drama"}, Rating: "TV-14", Year: 2024, SeasonsCount: 1, EpisodesCount: 28,
		Studio: "Madhouse", Quality: "4K • Sub & Dub",
		Desc: "An elven mage reflects on mortality and embarks on a new journey after defeating the Demon King.",
		Poster: "/static/assets/series_frieren.jpg", Backdrop: "/static/assets/series_frieren.jpg", Ambient: "rgba(72, 134, 152, 0.3)",
		TrendingScore: 93, SampleHLS: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
	},
	{
		ID: "jjk", Title: "Jujutsu Kaisen", Type: "Anime", Category: "anime", Format: "series", Origin: "anime",
		Genres: []string{"Action", "Dark Fantasy"}, Rating: "TV-MA", Year: 2024, SeasonsCount: 2, EpisodesCount: 47,
		Studio: "MAPPA", Quality: "4K HDR",
		Desc: "Yuji Itadori enters the world of Jujutsu Sorcerers after swallowing a cursed talisman.",
		Poster: "/static/assets/poster_jjk.jpg", Backdrop: "/static/assets/poster_jjk.jpg", Ambient: "rgba(122, 62, 158, 0.3)",
		TrendingScore: 92, SampleHLS: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
	},
	{
		ID: "vinland", Title: "Vinland Saga", Type: "Anime", Category: "anime", Format: "series", Origin: "anime",
		Genres: []string{"Action", "Historical", "Drama"}, Rating: "TV-MA", Year: 2023, SeasonsCount: 2, EpisodesCount: 48,
		Studio: "MAPPA", Quality: "4K",
		Desc: "Thorfinn seeks vengeance and later redemption across 11th-century Europe.",
		Poster: "/static/assets/poster_vinland.jpg", Backdrop: "/static/assets/poster_vinland.jpg", Ambient: "rgba(84, 118, 96, 0.28)",
		TrendingScore: 88, SampleHLS: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
	},
	{
		ID: "soul_land", Title: "Soul Land II: The Peerless Tang Sect", Type: "Donghua", Category: "anime", Format: "series", Origin: "anime", Badge: "3D",
		Genres: []string{"Fantasy", "Action", "Martial Arts"}, Rating: "TV-14", Year: 2025, SeasonsCount: 1, EpisodesCount: 80,
		Studio: "Sparkly Key", Quality: "4K 60fps",
		Desc: "Ten thousand years after the founding of the Tang Sect, a new generation rises on Douluo Continent.",
		Poster: "/static/assets/poster_soulland.jpg", Backdrop: "/static/assets/poster_soulland.jpg", Ambient: "rgba(64, 118, 178, 0.3)",
		TrendingScore: 87, SampleHLS: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
	},
	{
		ID: "renegade", Title: "Renegade Immortal", Type: "Donghua", Category: "anime", Format: "series", Origin: "anime",
		Genres: []string{"Xianxia", "Action"}, Rating: "TV-14", Year: 2024, SeasonsCount: 1, EpisodesCount: 64,
		Studio: "Build Dream", Quality: "4K",
		Desc: "Wang Lin defies fate and cultivates immortality in a brutal cultivation world.",
		Poster: "/static/assets/poster_renegade.jpg", Backdrop: "/static/assets/poster_renegade.jpg", Ambient: "rgba(92, 108, 148, 0.28)",
		TrendingScore: 86, SampleHLS: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
	},
	{
		ID: "shogun", Title: "Shōgun", Type: "Series", Category: "series", Format: "series", Origin: "real",
		Genres: []string{"Historical", "Drama"}, Rating: "TV-MA", Year: 2024, SeasonsCount: 1, EpisodesCount: 10,
		Studio: "FX Productions", Quality: "4K Dolby Vision",
		Desc: "In 1600 Japan, Lord Yoshii Toranaga fights for survival as a mysterious European ship washes ashore.",
		Poster: "/static/assets/series_shogun.jpg", Backdrop: "/static/assets/series_shogun.jpg", Ambient: "rgba(148, 56, 48, 0.3)",
		TrendingScore: 96, SampleHLS: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
	},
	{
		ID: "severance", Title: "Severance", Type: "Series", Category: "series", Format: "series", Origin: "real",
		Genres: []string{"Sci-Fi", "Thriller"}, Rating: "TV-MA", Year: 2025, SeasonsCount: 2, EpisodesCount: 19,
		Studio: "Fifth Season", Quality: "4K Dolby Vision",
		Desc: "Mark leads a team of office workers whose memories have been surgically divided between work and personal lives.",
		Poster: "/static/assets/series_severance.jpg", Backdrop: "/static/assets/series_severance.jpg", Ambient: "rgba(56, 112, 148, 0.3)",
		TrendingScore: 97, SampleHLS: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
	},
	{
		ID: "arcane", Title: "Arcane", Type: "Series", Category: "series", Format: "series", Origin: "anime",
		Genres: []string{"Action", "Sci-Fi", "Drama"}, Rating: "TV-14", Year: 2024, SeasonsCount: 2, EpisodesCount: 18,
		Studio: "Fortiche", Quality: "4K Dolby Vision",
		Desc: "Amidst the escalating conflict between Piltover and Zaun, sisters Vi and Jinx find themselves on rival sides.",
		Poster: "/static/assets/series_arcane.jpg", Backdrop: "/static/assets/series_arcane.jpg", Ambient: "rgba(118, 64, 156, 0.3)",
		TrendingScore: 95, SampleHLS: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
	},
	{
		ID: "tlou", Title: "The Last of Us", Type: "Series", Category: "series", Format: "series", Origin: "real",
		Genres: []string{"Drama", "Thriller", "Sci-Fi"}, Rating: "TV-MA", Year: 2025, SeasonsCount: 2, EpisodesCount: 16,
		Studio: "HBO", Quality: "4K Dolby Vision",
		Desc: "Joel and Ellie navigate a devastated post-pandemic America in search of hope.",
		Poster: "/static/assets/ser_tlou.jpg", Backdrop: "/static/assets/ser_tlou.jpg", Ambient: "rgba(98, 114, 72, 0.28)",
		TrendingScore: 91, SampleHLS: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
	},
	{
		ID: "fallout", Title: "Fallout", Type: "Series", Category: "series", Format: "series", Origin: "real",
		Genres: []string{"Sci-Fi", "Action"}, Rating: "TV-MA", Year: 2024, SeasonsCount: 1, EpisodesCount: 8,
		Studio: "Kilter Films", Quality: "4K HDR",
		Desc: "In a retro-futuristic wasteland, a Vault dweller ventures to the surface in search of her father.",
		Poster: "/static/assets/ser_fallout.jpg", Backdrop: "/static/assets/ser_fallout.jpg", Ambient: "rgba(128, 110, 56, 0.28)",
		TrendingScore: 90, SampleHLS: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
	},
	{
		ID: "dune", Title: "Dune: Part Two", Type: "Movie", Category: "movies", Format: "movie", Origin: "real",
		Genres: []string{"Sci-Fi", "Action", "Adventure"}, Rating: "PG-13", Year: 2024, SeasonsCount: 1, EpisodesCount: 1, Duration: "2h 46m",
		Studio: "Legendary Pictures", Quality: "4K Dolby Vision",
		Desc: "Paul Atreides unites with Chani and the Fremen while seeking revenge against the conspirators who destroyed his family.",
		Poster: "/static/assets/fav_dune.jpg", Backdrop: "/static/assets/fav_dune.jpg", Ambient: "rgba(180, 128, 62, 0.3)",
		TrendingScore: 96, SampleHLS: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
	},
	{
		ID: "oppenheimer", Title: "Oppenheimer", Type: "Movie", Category: "movies", Format: "movie", Origin: "real",
		Genres: []string{"Drama", "Historical"}, Rating: "R", Year: 2023, SeasonsCount: 1, EpisodesCount: 1, Duration: "3h 00m",
		Studio: "Syncopy", Quality: "4K IMAX",
		Desc: "The story of American scientist J. Robert Oppenheimer and his role in the development of the atomic bomb.",
		Poster: "/static/assets/mov_oppenheimer.jpg", Backdrop: "/static/assets/mov_oppenheimer.jpg", Ambient: "rgba(192, 86, 36, 0.3)",
		TrendingScore: 93, SampleHLS: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
	},
	{
		ID: "spiderman", Title: "Spider-Man: Spider-Verse", Type: "Movie", Category: "movies", Format: "movie", Origin: "anime",
		Genres: []string{"Animation", "Action"}, Rating: "PG", Year: 2023, SeasonsCount: 1, EpisodesCount: 1, Duration: "2h 20m",
		Studio: "Sony Pictures", Quality: "4K Dolby Vision",
		Desc: "Miles Morales catapults across the Multiverse with a team of Spider-People.",
		Poster: "/static/assets/mov_spiderman.jpg", Backdrop: "/static/assets/mov_spiderman.jpg", Ambient: "rgba(174, 48, 78, 0.3)",
		TrendingScore: 91, SampleHLS: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
	},
	{
		ID: "spirited", Title: "Spirited Away", Type: "Anime Film", Category: "movies", Format: "movie", Origin: "anime",
		Genres: []string{"Fantasy", "Animation", "Romance"}, Rating: "PG", Year: 2001, SeasonsCount: 1, EpisodesCount: 1, Duration: "2h 05m",
		Studio: "Studio Ghibli", Quality: "4K Remastered",
		Desc: "A 10-year-old girl wanders into a world ruled by gods, witches, and spirits.",
		Poster: "/static/assets/mov_spirited.jpg", Backdrop: "/static/assets/mov_spirited.jpg", Ambient: "rgba(46, 128, 118, 0.28)",
		TrendingScore: 89, SampleHLS: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
	},
	{
		ID: "bladerunner", Title: "Blade Runner 2049", Type: "Movie", Category: "movies", Format: "movie", Origin: "real",
		Genres: []string{"Sci-Fi", "Thriller"}, Rating: "R", Year: 2017, SeasonsCount: 1, EpisodesCount: 1, Duration: "2h 44m",
		Studio: "Alcon Entertainment", Quality: "4K Dolby Atmos",
		Desc: "Young Blade Runner K's discovery of a long-buried secret leads him to track down former Blade Runner Rick Deckard.",
		Poster: "/static/assets/mov_bladerunner.jpg", Backdrop: "/static/assets/mov_bladerunner.jpg", Ambient: "rgba(186, 94, 42, 0.3)",
		TrendingScore: 88, SampleHLS: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
	},
	{
		ID: "suzume", Title: "Suzume", Type: "Anime Film", Category: "movies", Format: "movie", Origin: "anime",
		Genres: []string{"Fantasy", "Adventure", "Romance"}, Rating: "PG", Year: 2023, SeasonsCount: 1, EpisodesCount: 1, Duration: "2h 02m",
		Studio: "CoMix Wave", Quality: "4K HDR",
		Desc: "A modern action adventure road story where a 17-year-old girl helps a mysterious young man close doors across Japan.",
		Poster: "/static/assets/poster_suzume.jpg", Backdrop: "/static/assets/poster_suzume.jpg", Ambient: "rgba(64, 118, 178, 0.28)",
		TrendingScore: 87, SampleHLS: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
	},
}

func SeedInitialData(ctx context.Context, pool *pgxpool.Pool, masterAdminEmail string) error {
	if masterAdminEmail != "" {
		normalizedAdmin := strings.ToLower(strings.TrimSpace(masterAdminEmail))
		_, err := pool.Exec(ctx, `
			INSERT INTO users (email, display_name, auth_provider, role, status)
			VALUES ($1, 'Master Admin', 'otp', 'admin', 'approved')
			ON CONFLICT (email) DO UPDATE SET role = 'admin', status = 'approved'
		`, normalizedAdmin)
		if err != nil {
			return err
		}
		if _, err := pool.Exec(ctx, `
			UPDATE users SET role = 'user'
			WHERE email = 'admin@streamos.local' AND email <> $1
		`, normalizedAdmin); err != nil {
			return err
		}
	}

	// Remove any legacy placeholder mux.dev test streams so only real playable sources are served
	if _, err := pool.Exec(ctx, `DELETE FROM media_sources WHERE url LIKE '%test-streams.mux.dev%'`); err != nil {
		return err
	}

	for _, t := range initialCatalog {
		_, err := pool.Exec(ctx, `
			INSERT INTO media_items (
				id, title, normalized_title, type, category, format, origin, provider,
				badge, genres, rating, year, seasons_count, episodes_count, duration,
				studio, quality, description, poster_url, backdrop_url, ambient_color, trending_score
			) VALUES (
				$1,$2,$3,$4,$5,$6,$7,'local',$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21
			)
			ON CONFLICT (id) DO NOTHING
		`,
			t.ID, t.Title, NormalizeTitle(t.Title), t.Type, t.Category, t.Format, t.Origin,
			t.Badge, t.Genres, t.Rating, t.Year, t.SeasonsCount, t.EpisodesCount, t.Duration,
			t.Studio, t.Quality, t.Desc, t.Poster, t.Backdrop, t.Ambient, t.TrendingScore,
		)
		if err != nil {
			return err
		}
	}
	return nil
}
