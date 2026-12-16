export interface Episode {
  season: number
  ep: number
  title: string
  description?: string
  duration: string
  progress: number
  airDate?: string
  comingSoon?: boolean
}

export interface TitleItem {
  id: string
  title: string
  type: string
  category: 'anime' | 'series' | 'movies'
  format: 'series' | 'movie'
  origin: 'anime' | 'real'
  badge?: string
  badgeType?: 'new'
  releaseDate?: string
  availabilityStatus?: string
  isComingSoon?: boolean
  priorityTags?: string[]
  latestEpisode?: number
  latestReleaseAt?: string
  genres: string[]
  rating: string
  year: number
  seasonsCount?: number
  episodesCount: number
  duration?: string
  studio: string
  quality: string
  desc: string
  poster: string
  backdrop: string
  ambient: string
  suggestions: string[]
  episodes?: Episode[]
}

export interface SportGame {
  id: string
  title: string
  subtitle: string
  status: 'live' | 'upcoming' | 'ended'
  cssClass: string
  ambient: string
  league?: string
  replayDaysAgo?: number
  score?: string
  channelName?: string
}

export interface ChannelItem {
  id: string
  name: string
  logoText: string
  logoClass: string
  dot: 'green' | 'red'
  active: boolean
  category?: 'Sports' | 'News' | 'Anime' | 'Movies' | 'Entertainment' | 'Documentary' | 'Kids' | 'Music'
  popular?: boolean
  nowPlaying?: string
  nextUp?: string
  number?: number
}

export interface TvGuideProgram {
  id: string
  channelId: string
  channelName: string
  channelLogoText: string
  channelLogoClass: string
  title: string
  timeSlot: string
  category: 'Movie' | 'Series' | 'Anime' | 'Live Event' | 'Documentary'
  description: string
  isLiveNow?: boolean
  ambient: string
  backdrop: string
}

export interface ContinueWatchingItem {
  id: string
  label: string
  remaining: string
  progress: number
}

function buildEpisodes(
  season: number,
  count: number,
  duration: string,
  overrides: Record<number, Partial<Episode>> = {},
): Episode[] {
  return Array.from({ length: count }, (_, idx) => {
    const ep = idx + 1
    const base: Episode = {
      season,
      ep,
      title: `Episode ${ep}`,
      duration,
      progress: 0,
    }
    return { ...base, ...overrides[ep] }
  })
}

export const CATALOG: TitleItem[] = [
  {
    id: 'berserk',
    title: 'BERSERK: THE ECLIPSE SAGA',
    type: 'Anime',
    category: 'anime',
    format: 'series',
    origin: 'anime',
    genres: ['Dark Fantasy', 'Action'],
    rating: 'TV-MA',
    year: 2024,
    seasonsCount: 1,
    episodesCount: 12,
    studio: 'Studio Eclipse',
    quality: '4K HDR • Dolby Atmos',
    desc: 'A relentless warrior battles demonic forces in a doomed world.',
    poster: '/static/assets/posters/berserk.jpg',
    backdrop: '/static/assets/hero_berserk_clean.jpg',
    ambient: 'rgba(92, 108, 148, 0.28)',
    suggestions: ['vinland', 'aot', 'csm', 'demon_slayer', 'solo_leveling'],
    episodes: [
      { season: 1, ep: 1, title: 'The Black Swordsman', duration: '24m', progress: 0 },
      { season: 1, ep: 2, title: 'Band of the Hawk', duration: '24m', progress: 0 },
      { season: 1, ep: 3, title: 'Eclipse of the Crimson Sun', duration: '26m', progress: 0 },
      { season: 1, ep: 4, title: 'Brand of Sacrifice', duration: '24m', progress: 0 },
    ],
  },
  {
    id: 'solo_leveling',
    title: 'Solo Leveling',
    type: 'Anime',
    category: 'anime',
    format: 'series',
    origin: 'anime',
    badge: 'DUB',
    genres: ['Action', 'Fantasy'],
    rating: 'TV-MA',
    year: 2025,
    seasonsCount: 2,
    episodesCount: 25,
    studio: 'A-1 Pictures',
    quality: '4K • Sub & Dub',
    desc: 'The weakest hunter of all mankind discovers a mysterious system that allows him to level up without limits.',
    poster: '/static/assets/posters/solo_leveling.jpg',
    backdrop: '/static/assets/posters/solo_leveling_banner.jpg',
    ambient: 'rgba(56, 102, 184, 0.3)',
    suggestions: ['demon_slayer', 'jjk', 'renegade', 'soul_land', 'berserk'],
    episodes: [
      ...buildEpisodes(1, 12, '24m', {
        1: { title: "I'm Used to It", progress: 100 },
        2: { title: 'If I Had One More Chance', progress: 100 },
      }),
      ...buildEpisodes(2, 13, '24m', {
        1: { title: "You Aren't E-Rank, Are You?", progress: 100 },
        2: { title: 'I Suppose You Are Not Aware', progress: 100 },
        3: { title: 'Still a Long Way to Go', progress: 100 },
        4: { title: 'Need to Stop Faking', progress: 68 },
        5: { title: 'This Is What We Are Trained to Do', progress: 0 },
      }),
    ],
  },
  {
    id: 'severance',
    title: 'Severance',
    type: 'Series',
    category: 'series',
    format: 'series',
    origin: 'real',
    genres: ['Sci-Fi', 'Thriller'],
    rating: 'TV-MA',
    year: 2025,
    seasonsCount: 2,
    episodesCount: 19,
    studio: 'Apple TV+',
    quality: '4K Dolby Vision',
    desc: 'Mark leads a team of office workers whose memories have been surgically divided between their work and personal lives.',
    poster: '/static/assets/posters/severance.jpg',
    backdrop: '/static/assets/posters/severance.jpg',
    ambient: 'rgba(42, 118, 128, 0.28)',
    suggestions: ['tlou', 'fallout', 'shogun', 'bladerunner', 'oppenheimer'],
    episodes: [
      ...buildEpisodes(1, 9, '50m', {
        1: { title: 'Good News About Hell', progress: 100 },
        9: { title: 'The We We Are', progress: 100 },
      }),
      ...buildEpisodes(2, 10, '52m', {
        1: { title: 'Hello, Ms. Cobel', progress: 100 },
        2: { title: 'Goodbye, Mrs. Selvig', progress: 42 },
        3: { title: 'Who Is Alive?', progress: 0 },
        4: { title: "Woe's Hollow", progress: 0 },
      }),
    ],
  },
  {
    id: 'soul_land',
    title: 'Soul Land II',
    type: 'Donghua',
    category: 'anime',
    format: 'series',
    origin: 'anime',
    genres: ['Martial Arts', 'Fantasy'],
    rating: 'TV-14',
    year: 2024,
    seasonsCount: 1,
    episodesCount: 80,
    studio: 'Sparkly Key',
    quality: '4K • Subtitled',
    desc: 'A new generation of Shrek Seven Devils rises as martial soul technology reshapes the Douluo continent.',
    poster: '/static/assets/posters/soul_land.jpg',
    backdrop: '/static/assets/posters/soul_land.jpg',
    ambient: 'rgba(84, 96, 185, 0.28)',
    suggestions: ['renegade', 'solo_leveling', 'demon_slayer', 'bleach', 'frieren'],
    episodes: buildEpisodes(1, 80, '22m', {
      1: { title: 'Arrival at Shrek Academy', progress: 100 },
      75: { title: 'Sea God Fate', progress: 100 },
      76: { title: 'Blade of the Polar North', progress: 82 },
      77: { title: 'Return to Shrek Academy', progress: 0 },
    }),
  },
  {
    id: 'arcane',
    title: 'Arcane',
    type: 'Series',
    category: 'series',
    format: 'series',
    origin: 'anime',
    genres: ['Animation', 'Steampunk', 'Drama'],
    rating: 'TV-14',
    year: 2024,
    seasonsCount: 2,
    episodesCount: 18,
    studio: 'Fortiche',
    quality: '4K HDR',
    desc: 'Amidst the escalating conflict between utopian Piltover and oppressed Zaun, two sisters fight on opposite sides.',
    poster: '/static/assets/posters/arcane.jpg',
    backdrop: '/static/assets/posters/arcane.jpg',
    ambient: 'rgba(156, 48, 92, 0.3)',
    suggestions: ['aot', 'spiderman', 'csm', 'tlou', 'bladerunner'],
    episodes: [
      { season: 2, ep: 4, title: 'Paint the Town Blue', duration: '41m', progress: 100 },
      { season: 2, ep: 5, title: 'Blisters and Bedrock', duration: '43m', progress: 55 },
      { season: 2, ep: 6, title: 'The Message Hidden Within the Pattern', duration: '44m', progress: 0 },
    ],
  },
  {
    id: 'demon_slayer',
    title: 'Demon Slayer: Infinity Castle',
    type: 'Anime',
    category: 'anime',
    format: 'movie',
    origin: 'anime',
    badge: 'NEW',
    badgeType: 'new',
    genres: ['Dark Fantasy', 'Action'],
    rating: 'R',
    year: 2025,
    episodesCount: 1,
    duration: '2h 25m',
    studio: 'ufotable',
    quality: '4K IMAX Enhanced',
    desc: 'Tanjiro and the Hashira descend into Muzan Kibutsuji’s shifting Infinity Castle for the decisive final battle.',
    poster: '/static/assets/posters/demon_slayer.jpg',
    backdrop: '/static/assets/posters/demon_slayer_banner.jpg',
    ambient: 'rgba(30, 118, 92, 0.3)',
    suggestions: ['jjk', 'aot', 'solo_leveling', 'bleach', 'csm'],
  },
  {
    id: 'jjk',
    title: 'Jujutsu Kaisen S3',
    type: 'Anime',
    category: 'anime',
    format: 'series',
    origin: 'anime',
    badge: 'NEW',
    badgeType: 'new',
    genres: ['Supernatural', 'Action'],
    rating: 'TV-MA',
    year: 2025,
    seasonsCount: 3,
    episodesCount: 47,
    studio: 'MAPPA',
    quality: '4K • Sub & Dub',
    desc: 'In the aftermath of the Shibuya Incident, sorcerers are forced into the deadly Culling Game.',
    poster: '/static/assets/posters/jjk.jpg',
    backdrop: '/static/assets/posters/jjk.jpg',
    ambient: 'rgba(132, 46, 74, 0.3)',
    suggestions: ['csm', 'demon_slayer', 'bleach', 'solo_leveling', 'aot'],
    episodes: [
      ...buildEpisodes(1, 24, '24m', { 1: { title: 'Ryomen Sukuna', progress: 100 } }),
      ...buildEpisodes(2, 23, '24m', { 1: { title: 'Hidden Inventory', progress: 100 } }),
      ...buildEpisodes(3, 12, '24m', {
        1: { title: 'Culling Game Begins', progress: 0 },
        2: { title: 'Tokyo Colony No. 1', progress: 0 },
        3: { title: 'Execution', progress: 0 },
      }),
    ],
  },
  {
    id: 'aot',
    title: 'Attack on Titan: Final',
    type: 'Anime',
    category: 'anime',
    format: 'series',
    origin: 'anime',
    badge: 'SUB',
    genres: ['Dark Fantasy', 'Drama'],
    rating: 'TV-MA',
    year: 2024,
    seasonsCount: 4,
    episodesCount: 89,
    studio: 'MAPPA',
    quality: '4K HDR',
    desc: 'With the Rumbling unleashed across the world, former allies and enemies unite to stop Eren Yeager.',
    poster: '/static/assets/posters/aot.jpg',
    backdrop: '/static/assets/posters/aot.jpg',
    ambient: 'rgba(138, 86, 44, 0.3)',
    suggestions: ['vinland', 'berserk', 'demon_slayer', 'jjk', 'arcane'],
    episodes: [
      ...buildEpisodes(1, 25, '24m'),
      ...buildEpisodes(2, 12, '24m'),
      ...buildEpisodes(3, 22, '24m'),
      ...buildEpisodes(4, 30, '24m', {
        28: { title: 'The Dawn of Humanity' },
        29: { title: 'The Final Chapters: Part 1', duration: '61m' },
        30: { title: 'The Final Chapters: Part 2', duration: '85m' },
      }),
    ],
  },
  {
    id: 'csm',
    title: 'Chainsaw Man',
    type: 'Anime',
    category: 'anime',
    format: 'series',
    origin: 'anime',
    genres: ['Action', 'Horror'],
    rating: 'TV-MA',
    year: 2024,
    seasonsCount: 1,
    episodesCount: 12,
    studio: 'MAPPA',
    quality: '4K • Sub & Dub',
    desc: 'Denji merges with his pet chainsaw devil Pochita to hunt devils for Public Safety.',
    poster: '/static/assets/posters/csm.jpg',
    backdrop: '/static/assets/posters/csm.jpg',
    ambient: 'rgba(168, 52, 42, 0.3)',
    suggestions: ['jjk', 'berserk', 'aot', 'demon_slayer', 'arcane'],
    episodes: [
      { season: 1, ep: 1, title: 'Dog & Chainsaw', duration: '24m', progress: 0 },
      { season: 1, ep: 2, title: 'Arrival in Tokyo', duration: '24m', progress: 0 },
      { season: 1, ep: 3, title: 'Meowy’s Whereabouts', duration: '24m', progress: 0 },
    ],
  },
  {
    id: 'vinland',
    title: 'Vinland Saga S2',
    type: 'Anime',
    category: 'anime',
    format: 'series',
    origin: 'anime',
    badge: 'NEW',
    badgeType: 'new',
    genres: ['Historical', 'Drama'],
    rating: 'TV-MA',
    year: 2024,
    seasonsCount: 2,
    episodesCount: 48,
    studio: 'MAPPA',
    quality: '4K HDR',
    desc: 'A new millennium begins in the southern part of the Jutland peninsula in Denmark as Thorfinn seeks redemption.',
    poster: '/static/assets/posters/vinland.jpg',
    backdrop: '/static/assets/posters/vinland_banner.jpg',
    ambient: 'rgba(66, 108, 86, 0.28)',
    suggestions: ['berserk', 'shogun', 'aot', 'frieren', 'tlou'],
    episodes: [
      { season: 2, ep: 1, title: 'Slave', duration: '24m', progress: 0 },
      { season: 2, ep: 2, title: 'Ketil’s Farm', duration: '24m', progress: 0 },
      { season: 2, ep: 3, title: 'Snake', duration: '24m', progress: 0 },
    ],
  },
  {
    id: 'renegade',
    title: 'Renegade Immortal',
    type: 'Donghua',
    category: 'anime',
    format: 'series',
    origin: 'anime',
    genres: ['Xianxia', 'Action'],
    rating: 'TV-14',
    year: 2024,
    seasonsCount: 1,
    episodesCount: 64,
    studio: 'Build Dream',
    quality: '4K • Subtitled',
    desc: 'Wang Lin defies the heavens and walks a ruthless path of cultivation to rewrite his fate.',
    poster: '/static/assets/posters/renegade.jpg',
    backdrop: '/static/assets/posters/renegade.jpg',
    ambient: 'rgba(128, 86, 56, 0.28)',
    suggestions: ['soul_land', 'solo_leveling', 'bleach', 'berserk', 'jjk'],
    episodes: [
      { season: 1, ep: 1, title: 'Leaving Home', duration: '22m', progress: 0 },
      { season: 1, ep: 2, title: 'Heng Yue Sect', duration: '22m', progress: 0 },
    ],
  },
  {
    id: 'frieren',
    title: "Frieren: Beyond Journey's End",
    type: 'Anime',
    category: 'anime',
    format: 'series',
    origin: 'anime',
    genres: ['Adventure', 'Fantasy', 'Romance'],
    rating: 'TV-14',
    year: 2024,
    seasonsCount: 1,
    episodesCount: 28,
    studio: 'Madhouse',
    quality: '4K • Sub & Dub',
    desc: 'After a ten-year quest to defeat the Demon King, the elven mage Frieren embarks on a quiet journey to understand humanity.',
    poster: '/static/assets/posters/frieren.jpg',
    backdrop: '/static/assets/posters/frieren_banner.jpg',
    ambient: 'rgba(84, 134, 152, 0.28)',
    suggestions: ['suzume', 'spirited', 'vinland', 'dune', 'arcane'],
    episodes: [
      { season: 1, ep: 1, title: "The Journey's End", duration: '26m', progress: 0 },
      { season: 1, ep: 2, title: "It Didn't Have to Be Magic...", duration: '24m', progress: 0 },
      { season: 1, ep: 3, title: 'Killing Magic', duration: '24m', progress: 0 },
    ],
  },
  {
    id: 'suzume',
    title: 'Suzume',
    type: 'Anime Film',
    category: 'movies',
    format: 'movie',
    origin: 'anime',
    genres: ['Fantasy', 'Adventure', 'Romance'],
    rating: 'PG',
    year: 2023,
    episodesCount: 1,
    duration: '2h 02m',
    studio: 'CoMix Wave Films',
    quality: '4K HDR',
    desc: 'A 17-year-old girl helps a mysterious young man close doors from another dimension that are releasing disasters across Japan.',
    poster: '/static/assets/posters/suzume.jpg',
    backdrop: '/static/assets/posters/suzume.jpg',
    ambient: 'rgba(54, 126, 178, 0.28)',
    suggestions: ['spirited', 'frieren', 'demon_slayer', 'spiderman', 'dune'],
  },
  {
    id: 'bleach',
    title: 'Bleach: TYBW',
    type: 'Anime',
    category: 'anime',
    format: 'series',
    origin: 'anime',
    genres: ['Action', 'Supernatural'],
    rating: 'TV-MA',
    year: 2024,
    seasonsCount: 3,
    episodesCount: 40,
    studio: 'Pierrot Films',
    quality: '4K • Sub & Dub',
    desc: 'Ichigo Kurosaki and the Soul Society face the ancient Quincy army of Yhwach in the Thousand-Year Blood War.',
    poster: '/static/assets/posters/bleach.jpg',
    backdrop: '/static/assets/posters/bleach.jpg',
    ambient: 'rgba(154, 62, 42, 0.28)',
    suggestions: ['jjk', 'demon_slayer', 'solo_leveling', 'aot', 'renegade'],
    episodes: [
      { season: 3, ep: 1, title: 'The Blood Warfare', duration: '24m', progress: 0 },
      { season: 3, ep: 2, title: 'Foundation Stones', duration: '24m', progress: 0 },
    ],
  },
  {
    id: 'shogun',
    title: 'Shōgun',
    type: 'Series',
    category: 'series',
    format: 'series',
    origin: 'real',
    genres: ['Drama', 'Historical'],
    rating: 'TV-MA',
    year: 2024,
    seasonsCount: 1,
    episodesCount: 10,
    studio: 'FX',
    quality: '4K Dolby Vision',
    desc: 'In 1600s Japan, Lord Yoshii Toranaga fights for his life as his enemies on the Council of Regents unite against him.',
    poster: '/static/assets/posters/shogun.jpg',
    backdrop: '/static/assets/posters/shogun.jpg',
    ambient: 'rgba(148, 48, 42, 0.28)',
    suggestions: ['vinland', 'tlou', 'severance', 'dune', 'oppenheimer'],
    episodes: [
      { season: 1, ep: 1, title: 'Anjin', duration: '70m', progress: 0 },
      { season: 1, ep: 2, title: 'Servants of Two Masters', duration: '60m', progress: 0 },
      { season: 1, ep: 3, title: 'Tomorrow Is Tomorrow', duration: '58m', progress: 0 },
    ],
  },
  {
    id: 'tlou',
    title: 'The Last of Us',
    type: 'Series',
    category: 'series',
    format: 'series',
    origin: 'real',
    genres: ['Sci-Fi', 'Drama'],
    rating: 'TV-MA',
    year: 2025,
    seasonsCount: 2,
    episodesCount: 16,
    studio: 'HBO',
    quality: '4K Dolby Vision',
    desc: 'After a global pandemic destroys civilization, a hardened survivor takes charge of a 14-year-old girl.',
    poster: '/static/assets/posters/tlou.jpg',
    backdrop: '/static/assets/posters/tlou.jpg',
    ambient: 'rgba(72, 92, 64, 0.28)',
    suggestions: ['fallout', 'severance', 'shogun', 'arcane', 'bladerunner'],
    episodes: [
      { season: 1, ep: 1, title: "When You're Lost in the Darkness", duration: '81m', progress: 0 },
      { season: 1, ep: 2, title: 'Infected', duration: '53m', progress: 0 },
    ],
  },
  {
    id: 'fallout',
    title: 'Fallout',
    type: 'Series',
    category: 'series',
    format: 'series',
    origin: 'real',
    genres: ['Action', 'Sci-Fi'],
    rating: 'TV-MA',
    year: 2024,
    seasonsCount: 1,
    episodesCount: 8,
    studio: 'Prime Video',
    quality: '4K HDR',
    desc: 'In a future post-apocalyptic Los Angeles, citizens must live in underground bunkers to protect themselves from radiation.',
    poster: '/static/assets/posters/fallout.jpg',
    backdrop: '/static/assets/posters/fallout.jpg',
    ambient: 'rgba(136, 114, 42, 0.28)',
    suggestions: ['tlou', 'severance', 'bladerunner', 'dune', 'arcane'],
    episodes: [
      { season: 1, ep: 1, title: 'The End', duration: '74m', progress: 0 },
      { season: 1, ep: 2, title: 'The Target', duration: '65m', progress: 0 },
    ],
  },
  {
    id: 'dune',
    title: 'Dune: Part Two',
    type: 'Movie',
    category: 'movies',
    format: 'movie',
    origin: 'real',
    genres: ['Sci-Fi', 'Adventure'],
    rating: 'PG-13',
    year: 2024,
    episodesCount: 1,
    duration: '2h 46m',
    studio: 'Legendary',
    quality: '4K IMAX • Atmos',
    desc: 'Paul Atreides unites with Chani and the Fremen while seeking revenge against the conspirators who destroyed his family.',
    poster: '/static/assets/posters/dune.jpg',
    backdrop: '/static/assets/posters/dune.jpg',
    ambient: 'rgba(196, 118, 44, 0.3)',
    suggestions: ['bladerunner', 'oppenheimer', 'shogun', 'spiderman', 'aot'],
  },
  {
    id: 'oppenheimer',
    title: 'Oppenheimer',
    type: 'Movie',
    category: 'movies',
    format: 'movie',
    origin: 'real',
    genres: ['Drama', 'History'],
    rating: 'R',
    year: 2023,
    episodesCount: 1,
    duration: '3h 00m',
    studio: 'Universal',
    quality: '4K IMAX',
    desc: 'The story of American scientist J. Robert Oppenheimer and his role in the development of the atomic bomb.',
    poster: '/static/assets/posters/oppenheimer.jpg',
    backdrop: '/static/assets/posters/oppenheimer.jpg',
    ambient: 'rgba(192, 86, 36, 0.3)',
    suggestions: ['dune', 'bladerunner', 'shogun', 'severance', 'tlou'],
  },
  {
    id: 'spiderman',
    title: 'Spider-Man: Spider-Verse',
    type: 'Movie',
    category: 'movies',
    format: 'movie',
    origin: 'anime',
    genres: ['Animation', 'Action'],
    rating: 'PG',
    year: 2023,
    episodesCount: 1,
    duration: '2h 20m',
    studio: 'Sony Pictures',
    quality: '4K Dolby Vision',
    desc: 'Miles Morales catapults across the Multiverse, where he encounters a team of Spider-People charged with protecting its existence.',
    poster: '/static/assets/posters/spiderman.jpg',
    backdrop: '/static/assets/posters/spiderman.jpg',
    ambient: 'rgba(174, 48, 78, 0.3)',
    suggestions: ['arcane', 'suzume', 'spirited', 'demon_slayer', 'dune'],
  },
  {
    id: 'spirited',
    title: 'Spirited Away',
    type: 'Anime Film',
    category: 'movies',
    format: 'movie',
    origin: 'anime',
    genres: ['Fantasy', 'Animation', 'Romance'],
    rating: 'PG',
    year: 2001,
    episodesCount: 1,
    duration: '2h 05m',
    studio: 'Studio Ghibli',
    quality: '4K Remastered',
    desc: 'During her family’s move to the suburbs, a sullen 10-year-old girl wanders into a world ruled by gods, witches, and spirits.',
    poster: '/static/assets/posters/spirited.jpg',
    backdrop: '/static/assets/posters/spirited.jpg',
    ambient: 'rgba(46, 128, 118, 0.28)',
    suggestions: ['suzume', 'frieren', 'spiderman', 'demon_slayer', 'vinland'],
  },
  {
    id: 'bladerunner',
    title: 'Blade Runner 2049',
    type: 'Movie',
    category: 'movies',
    format: 'movie',
    origin: 'real',
    genres: ['Sci-Fi', 'Neo-Noir'],
    rating: 'R',
    year: 2017,
    episodesCount: 1,
    duration: '2h 44m',
    studio: 'Alcon Entertainment',
    quality: '4K Dolby Atmos',
    desc: "Young Blade Runner K's discovery of a long-buried secret leads him to track down former Blade Runner Rick Deckard.",
    poster: '/static/assets/posters/bladerunner.jpg',
    backdrop: '/static/assets/posters/bladerunner.jpg',
    ambient: 'rgba(186, 94, 42, 0.3)',
    suggestions: ['dune', 'oppenheimer', 'severance', 'arcane', 'tlou'],
  },
]

export const SPORTS_GAMES: SportGame[] = [
  {
    id: 'pl-live',
    title: 'Premier League Live',
    subtitle: "Arsenal vs Liverpool • 67'",
    status: 'live',
    cssClass: 'sport-pl',
    ambient: 'rgba(16, 135, 92, 0.32)',
    league: 'Premier League',
    score: '2 - 1',
    channelName: 'Premier Sports',
  },
  {
    id: 'cl-today',
    title: 'Champions League',
    subtitle: 'Real Madrid vs Bayern • 8:45 PM',
    status: 'upcoming',
    cssClass: 'sport-cl',
    ambient: 'rgba(32, 74, 178, 0.32)',
    league: 'UEFA Champions League',
    channelName: 'ESPN HD',
  },
  {
    id: 'f1-japan',
    title: 'Formula 1: Japan GP',
    subtitle: 'Suzuka Circuit • Qualifying',
    status: 'upcoming',
    cssClass: 'sport-f1',
    ambient: 'rgba(148, 36, 48, 0.32)',
    league: 'Formula 1',
    channelName: 'Sky Sports F1',
  },
  {
    id: 'nba-playoffs',
    title: 'NBA Playoffs',
    subtitle: 'Celtics vs Knicks • 10:00 PM',
    status: 'upcoming',
    cssClass: 'sport-nba',
    ambient: 'rgba(42, 82, 168, 0.3)',
    league: 'NBA',
    channelName: 'TNT Sports',
  },
  {
    id: 'replay-el-clasico',
    title: 'LaLiga Replay: El Clásico',
    subtitle: 'Barcelona vs Real Madrid • Full Match Replay',
    status: 'ended',
    cssClass: 'sport-cl',
    ambient: 'rgba(32, 74, 178, 0.28)',
    league: 'LaLiga',
    replayDaysAgo: 1,
    score: '3 - 2',
    channelName: 'Premier Sports',
  },
  {
    id: 'replay-ufc',
    title: 'UFC 312 Main Event Replay',
    subtitle: 'Championship Bout • 5 Rounds',
    status: 'ended',
    cssClass: 'sport-f1',
    ambient: 'rgba(148, 36, 48, 0.28)',
    league: 'UFC',
    replayDaysAgo: 2,
    score: 'TKO R4',
    channelName: 'TNT Sports',
  },
  {
    id: 'replay-nba-west',
    title: 'NBA West Semis Replay',
    subtitle: 'Nuggets vs Thunder • Overtime Thriller',
    status: 'ended',
    cssClass: 'sport-nba',
    ambient: 'rgba(42, 82, 168, 0.28)',
    league: 'NBA',
    replayDaysAgo: 4,
    score: '124 - 121',
    channelName: 'ESPN HD',
  },
  {
    id: 'replay-pl-derby',
    title: 'North London Derby Replay',
    subtitle: 'Arsenal vs Tottenham • Extended Highlights',
    status: 'ended',
    cssClass: 'sport-pl',
    ambient: 'rgba(16, 135, 92, 0.28)',
    league: 'Premier League',
    replayDaysAgo: 6,
    score: '2 - 0',
    channelName: 'Premier Sports',
  },
]

export const INITIAL_CHANNELS: ChannelItem[] = [
  {
    id: 'ps1',
    name: 'Premier Sports',
    logoText: 'PREMIER SPORTS 1',
    logoClass: 'ch-ps1',
    dot: 'green',
    active: true,
    category: 'Sports',
    popular: true,
    nowPlaying: 'Arsenal vs Liverpool (Live)',
    nextUp: 'Matchday Extra • 9:00 PM',
    number: 101,
  },
  {
    id: 'bbc',
    name: 'BBC News',
    logoText: 'BBC NEWS',
    logoClass: 'ch-bbc',
    dot: 'red',
    active: true,
    category: 'News',
    popular: true,
    nowPlaying: 'World News Tonight',
    nextUp: 'Global Briefing • 9:00 PM',
    number: 102,
  },
  {
    id: 'animax',
    name: 'Animax HD',
    logoText: 'ANIMAX',
    logoClass: 'ch-animax',
    dot: 'green',
    active: true,
    category: 'Anime',
    popular: true,
    nowPlaying: 'Solo Leveling S2 Marathon',
    nextUp: 'Frieren: Beyond Journey’s End • 9:30 PM',
    number: 103,
  },
  {
    id: 'disc',
    name: 'Discovery',
    logoText: 'Discovery',
    logoClass: 'ch-disc',
    dot: 'green',
    active: true,
    category: 'Documentary',
    popular: true,
    nowPlaying: 'Planet Earth III: Oceans',
    nextUp: 'Cosmic Horizons • 9:30 PM',
    number: 104,
  },
  {
    id: 'cn',
    name: 'Cartoon Network',
    logoText: 'CN',
    logoClass: 'ch-cn',
    dot: 'green',
    active: true,
    category: 'Kids',
    popular: true,
    nowPlaying: 'Adventure Time: Distant Lands',
    nextUp: 'Regular Show • 9:00 PM',
    number: 105,
  },
  {
    id: 'espn',
    name: 'ESPN HD',
    logoText: 'ESPN',
    logoClass: 'ch-espn',
    dot: 'green',
    active: false,
    category: 'Sports',
    popular: true,
    nowPlaying: 'SportsCenter Live',
    nextUp: 'Champions League Pre-Show • 8:30 PM',
    number: 106,
  },
]

export const ALL_LIVE_CHANNELS: ChannelItem[] = [
  ...INITIAL_CHANNELS,
  { id: 'hbo', name: 'HBO Cinema', logoText: 'HBO', logoClass: 'ch-bbc', dot: 'green', active: true, category: 'Movies', popular: true, nowPlaying: 'Dune: Part Two', nextUp: 'Oppenheimer • 10:15 PM', number: 107 },
  { id: 'sky-f1', name: 'Sky Sports F1', logoText: 'SKY F1', logoClass: 'ch-ps1', dot: 'green', active: true, category: 'Sports', popular: true, nowPlaying: 'Japan GP Track Walk', nextUp: 'Qualifying Live • 9:15 PM', number: 108 },
  { id: 'fx', name: 'FX Drama', logoText: 'FX', logoClass: 'ch-disc', dot: 'green', active: true, category: 'Entertainment', popular: true, nowPlaying: 'Shōgun • Episode 01', nextUp: 'Severance Preview • 9:45 PM', number: 109 },
  { id: 'crunchy', name: 'Crunchyroll TV', logoText: 'CR TV', logoClass: 'ch-animax', dot: 'green', active: true, category: 'Anime', popular: true, nowPlaying: 'Jujutsu Kaisen: Shibuya', nextUp: 'Demon Slayer • 9:30 PM', number: 110 },
  { id: 'tnt', name: 'TNT Sports', logoText: 'TNT', logoClass: 'ch-espn', dot: 'green', active: true, category: 'Sports', popular: false, nowPlaying: 'NBA Tip-Off Show', nextUp: 'Celtics vs Knicks • 10:00 PM', number: 111 },
  { id: 'natgeo', name: 'National Geographic', logoText: 'NAT GEO', logoClass: 'ch-disc', dot: 'green', active: true, category: 'Documentary', popular: false, nowPlaying: 'Free Solo', nextUp: 'Cosmos • 10:00 PM', number: 112 },
  { id: 'amc', name: 'AMC Showcase', logoText: 'AMC', logoClass: 'ch-bbc', dot: 'green', active: true, category: 'Movies', popular: false, nowPlaying: 'Blade Runner 2049', nextUp: 'Mad Max: Fury Road • 11:00 PM', number: 113 },
  { id: 'toonami', name: 'Toonami', logoText: 'TOONAMI', logoClass: 'ch-cn', dot: 'green', active: true, category: 'Anime', popular: false, nowPlaying: 'Attack on Titan: Final Chapters', nextUp: 'Chainsaw Man • 10:30 PM', number: 114 },
  { id: 'cnn', name: 'CNN International', logoText: 'CNN', logoClass: 'ch-bbc', dot: 'red', active: true, category: 'News', popular: false, nowPlaying: 'Connect the World', nextUp: 'Global Markets • 9:30 PM', number: 115 },
  { id: 'euronews', name: 'Euronews', logoText: 'EURONEWS', logoClass: 'ch-ps1', dot: 'red', active: true, category: 'News', popular: false, nowPlaying: 'Europe Tonight', nextUp: 'Tech & Culture • 10:00 PM', number: 116 },
  { id: 'sony-max', name: 'Sony Movies', logoText: 'SONY MAX', logoClass: 'ch-espn', dot: 'green', active: true, category: 'Movies', popular: false, nowPlaying: 'Spider-Man: Spider-Verse', nextUp: 'Spirited Away • 10:45 PM', number: 117 },
  { id: 'ghibli-ch', name: 'Studio Classics', logoText: 'CLASSICS', logoClass: 'ch-animax', dot: 'green', active: true, category: 'Anime', popular: false, nowPlaying: 'Suzume', nextUp: 'Spirited Away • 10:30 PM', number: 118 },
  { id: 'apple-tv-ch', name: 'StreamFlix Originals', logoText: 'ORIGINALS', logoClass: 'ch-disc', dot: 'green', active: true, category: 'Entertainment', popular: false, nowPlaying: 'Severance S2 • Ep 01', nextUp: 'The Last of Us • 9:50 PM', number: 119 },
  { id: 'bein', name: 'beIN Sports 1', logoText: 'beIN 1', logoClass: 'ch-ps1', dot: 'green', active: true, category: 'Sports', popular: false, nowPlaying: 'LaLiga Post-Match', nextUp: 'PSG vs Lyon • 11:00 PM', number: 120 },
  { id: 'arte', name: 'ARTE Culture', logoText: 'ARTE', logoClass: 'ch-cn', dot: 'green', active: true, category: 'Documentary', popular: false, nowPlaying: 'Architecture of Tomorrow', nextUp: 'Cinema Legends • 10:15 PM', number: 121 },
  { id: 'bloomberg', name: 'Bloomberg TV', logoText: 'BLOOMBERG', logoClass: 'ch-bbc', dot: 'red', active: true, category: 'News', popular: false, nowPlaying: 'Wall Street Week', nextUp: 'Asia Open • 11:00 PM', number: 122 },
  { id: 'syfy', name: 'SYFY HD', logoText: 'SYFY', logoClass: 'ch-animax', dot: 'green', active: true, category: 'Entertainment', popular: false, nowPlaying: 'Arcane: Act II', nextUp: 'Blade Runner 2049 • 11:30 PM', number: 123 },
  { id: 'dazn', name: 'DAZN Combat', logoText: 'DAZN', logoClass: 'ch-espn', dot: 'green', active: true, category: 'Sports', popular: false, nowPlaying: 'Fight Night Countdown', nextUp: 'Main Card Replay • 10:30 PM', number: 124 },
]

export const TV_GUIDE_PROGRAMS: TvGuideProgram[] = [
  {
    id: 'guide-dune',
    channelId: 'hbo',
    channelName: 'HBO Cinema',
    channelLogoText: 'HBO',
    channelLogoClass: 'ch-bbc',
    title: 'Dune: Part Two',
    timeSlot: 'NOW',
    category: 'Movie',
    description: 'Paul Atreides unites with the Fremen on a mythic journey across Arrakis.',
    isLiveNow: true,
    ambient: 'rgba(180, 128, 62, 0.3)',
    backdrop: '/static/assets/fav_dune.jpg',
  },
  {
    id: 'guide-shogun',
    channelId: 'fx',
    channelName: 'FX Drama',
    channelLogoText: 'FX',
    channelLogoClass: 'ch-disc',
    title: 'Shōgun — Anjin',
    timeSlot: 'NOW',
    category: 'Series',
    description: 'Lord Toranaga navigates deadly court intrigue in feudal Japan.',
    isLiveNow: true,
    ambient: 'rgba(148, 56, 48, 0.3)',
    backdrop: '/static/assets/series_shogun.jpg',
  },
  {
    id: 'guide-frieren',
    channelId: 'animax',
    channelName: 'Animax HD',
    channelLogoText: 'ANIMAX',
    channelLogoClass: 'ch-animax',
    title: 'Frieren: Beyond Journey’s End',
    timeSlot: '9:30 PM',
    category: 'Anime',
    description: 'An elven mage reflects on mortality and new companions after the Demon King’s defeat.',
    ambient: 'rgba(72, 134, 152, 0.3)',
    backdrop: '/static/assets/series_frieren.jpg',
  },
  {
    id: 'guide-oppenheimer',
    channelId: 'hbo',
    channelName: 'HBO Cinema',
    channelLogoText: 'HBO',
    channelLogoClass: 'ch-bbc',
    title: 'Oppenheimer (4K Broadcast)',
    timeSlot: '10:15 PM',
    category: 'Movie',
    description: 'Christopher Nolan’s Academy Award-winning portrait of J. Robert Oppenheimer.',
    ambient: 'rgba(192, 86, 36, 0.3)',
    backdrop: '/static/assets/mov_oppenheimer.jpg',
  },
  {
    id: 'guide-severance',
    channelId: 'apple-tv-ch',
    channelName: 'StreamFlix Originals',
    channelLogoText: 'ORIGINALS',
    channelLogoClass: 'ch-disc',
    title: 'Severance • S2 Special',
    timeSlot: '9:50 PM',
    category: 'Series',
    description: 'Lumon Industries employees uncover the truth behind the severed floor.',
    ambient: 'rgba(56, 112, 148, 0.3)',
    backdrop: '/static/assets/series_severance.jpg',
  },
  {
    id: 'guide-demon',
    channelId: 'crunchy',
    channelName: 'Crunchyroll TV',
    channelLogoText: 'CR TV',
    channelLogoClass: 'ch-animax',
    title: 'Demon Slayer: Hashira Training',
    timeSlot: '9:30 PM',
    category: 'Anime',
    description: 'Tanjiro and the Corps prepare for the final battle against Muzan Kibutsuji.',
    ambient: 'rgba(174, 48, 78, 0.3)',
    backdrop: '/static/assets/poster_ds.jpg',
  },
]

export const INITIAL_CONTINUE_WATCHING: ContinueWatchingItem[] = [
  { id: 'solo_leveling', label: 'Solo Leveling S2 • Ep 04', remaining: '18m left', progress: 68 },
  { id: 'severance', label: 'Severance • S2 Ep 02', remaining: '32m left', progress: 42 },
  { id: 'soul_land', label: 'Soul Land II • Ep 76', remaining: '8m left', progress: 82 },
  { id: 'arcane', label: 'Arcane • S2 Ep 05', remaining: '14m left', progress: 55 },
]

export function getTitleById(id: string): TitleItem | undefined {
  return CATALOG.find((item) => item.id === id)
}

export function getActiveSportsGames(games: SportGame[] = SPORTS_GAMES): SportGame[] {
  return games.filter((g) => g.status === 'live' || g.status === 'upcoming')
}

export function getRecentSportsReplays(games: SportGame[] = SPORTS_GAMES, maxDays = 7): SportGame[] {
  return games
    .filter((g) => g.status === 'ended' && typeof g.replayDaysAgo === 'number' && g.replayDaysAgo <= maxDays)
    .sort((a, b) => (a.replayDaysAgo ?? 99) - (b.replayDaysAgo ?? 99))
}

export function getActiveContinueWatching(items: ContinueWatchingItem[] = INITIAL_CONTINUE_WATCHING): ContinueWatchingItem[] {
  return items.filter((item) => item.progress > 0 && item.progress < 100)
}
