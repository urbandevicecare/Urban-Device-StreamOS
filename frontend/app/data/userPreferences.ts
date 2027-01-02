import type { BrowseNavTab } from './browseProps.ts'
import type { TitleItem } from './catalog.ts'
import {
  balanceAnimeProviders,
  computeAdaptiveTasteWeight,
  computePersonalTasteBonus,
  resolveAnimeProviderBucket,
  scoreTitleForTaste,
  type ScorableTitle,
  type TasteProfile,
  type WatchPrefs,
} from './personalization.ts'
import { saveHomeSectionPrefs } from './shelfBuilder.ts'

export type ConfigurablePageKey = 'movies' | 'series' | 'anime' | 'channels' | 'sports'

export type RegionCode =
  | 'auto'
  | 'ke_ea'
  | 'za'
  | 'ng_wa'
  | 'uk'
  | 'us'
  | 'eu'
  | 'in'
  | 'asia'
  | 'global'

export const ALL_CONFIGURABLE_PAGES: readonly ConfigurablePageKey[] = [
  'movies',
  'series',
  'anime',
  'channels',
  'sports',
] as const

export interface RegionOption {
  code: RegionCode
  label: string
  shortLabel: string
}

export const REGION_OPTIONS: readonly RegionOption[] = [
  { code: 'auto', label: 'Auto-Detect Region', shortLabel: 'Auto' },
  { code: 'ke_ea', label: 'Kenya & East Africa', shortLabel: 'East Africa' },
  { code: 'za', label: 'South Africa', shortLabel: 'South Africa' },
  { code: 'ng_wa', label: 'Nigeria & West Africa', shortLabel: 'West Africa' },
  { code: 'uk', label: 'United Kingdom', shortLabel: 'UK' },
  { code: 'us', label: 'United States & Canada', shortLabel: 'US / CA' },
  { code: 'eu', label: 'Europe', shortLabel: 'Europe' },
  { code: 'in', label: 'India & South Asia', shortLabel: 'India' },
  { code: 'asia', label: 'East Asia', shortLabel: 'East Asia' },
  { code: 'global', label: 'Global (No Regional Boost)', shortLabel: 'Global' },
] as const

const ALLOWED_REGIONS = new Set<string>(REGION_OPTIONS.map((r) => r.code))

export interface UserOnboardingPreferences {
  onboardingCompleted: boolean
  onboardingSkipped: boolean
  enabledPages: ConfigurablePageKey[]
  preferredGenres: string[]
  likedTitleIds: string[]
  preferredSports: string[]
  preferredLeagues: string[]
  favoriteTeams: string[]
  pinnedChannelIds: string[]
  showAnimeOnHome: boolean
  region: RegionCode
  includeLocalContent: boolean
}

export const USER_PREFS_STORAGE_PREFIX = 'streamos:user-prefs:v1'
export const USER_PREFS_EVENT = 'streamos:user-prefs-changed'
const PINNED_CHANNELS_STORAGE_KEY = 'streamos_pinned_channels_v1'

export interface OnboardingPageOption {
  key: ConfigurablePageKey
  label: string
  subtitle: string
}

export const ONBOARDING_PAGE_OPTIONS: readonly OnboardingPageOption[] = [
  { key: 'movies', label: 'Movies', subtitle: 'Blockbusters, cinema & 4K films' },
  { key: 'series', label: 'Series', subtitle: 'Dramas, comedies & binge-worthy shows' },
  { key: 'anime', label: 'Anime & Donghua', subtitle: 'Japanese anime & Chinese donghua' },
  { key: 'channels', label: 'Live TV', subtitle: '24/7 news, entertainment & EPG guide' },
  { key: 'sports', label: 'Sports', subtitle: 'Live football, F1, NBA, boxing & PPV' },
] as const

export const ONBOARDING_GENRES_BY_CATEGORY: Record<'movies' | 'series' | 'anime', readonly string[]> = {
  movies: [
    'Action',
    'Thriller',
    'Sci-Fi',
    'Crime',
    'Documentary',
    'Drama',
    'Comedy',
    'Horror',
    'Romance',
    'Adventure',
    'Mystery',
    'History',
    'Biography',
    'Western',
    'Superhero',
    'Psychological',
    'Animation',
    'Heist',
    'Family',
    'War',
    'Musical',
    'Fantasy',
    'Noir',
    'Cyberpunk',
    'Stand-Up',
    'Zombies',
    'Vampires',
    'Space Opera',
    'African Cinema',
    'Bollywood & South Asian',
    'Sports',
  ],
  series: [
    'Drama',
    'Crime',
    'Sci-Fi',
    'Comedy',
    'Mystery',
    'Thriller',
    'Action',
    'Fantasy',
    'Reality',
    'History',
    'Medical',
    'True Crime',
    'K-Drama',
    'J-Drama',
    'Political',
    'Legal',
    'Sitcom',
    'Docuseries',
    'Supernatural',
    'Period Drama',
    'African Drama',
    'Mini-Series',
    'Mystery Box',
    'Family',
    'Stand-Up',
  ],
  anime: [
    'Action',
    'Fantasy',
    'Adventure',
    'Martial Arts',
    'Cultivation',
    'Shounen',
    'Seinen',
    'Josei',
    'Isekai',
    'Dark Fantasy',
    'Mecha',
    'Cyberpunk',
    'Sci-Fi',
    'Romance',
    'Mystery',
    'Slice of Life',
    'Sports Anime',
    'Donghua',
    'Supernatural',
    'Comedy',
    'Thriller',
    'Psychological',
  ],
}

export const ONBOARDING_SPORTS_OPTIONS: readonly string[] = [
  'Football',
  'Basketball',
  'Formula 1',
  'Boxing',
  'MMA / UFC',
  'Tennis',
  'Rugby',
  'Cricket',
  'Athletics',
  'Golf',
  'MotoGP',
  'NFL',
  'Cycling',
  'Baseball',
  'Ice Hockey',
  'Snooker',
  'Volleyball',
  'Esports',
] as const

export const ONBOARDING_LEAGUES_BY_SPORT: Record<string, readonly string[]> = {
  Football: [
    'Premier League',
    'UEFA Champions League',
    'La Liga',
    'Serie A',
    'Bundesliga',
    'Ligue 1',
    'Europa League',
    'FA Cup',
    'Carabao Cup',
    'CAF Champions League',
    'FKF Premier League',
    'PSL South Africa',
    'MLS',
    'Saudi Pro League',
  ],
  Basketball: ['NBA', 'WNBA', 'EuroLeague', 'BAL (Basketball Africa League)'],
  'Formula 1': ['Formula 1', 'Formula 2'],
  MotoGP: ['MotoGP'],
  'MMA / UFC': ['UFC', 'PFL', 'Bellator'],
  Boxing: ['Championship Boxing', 'DAZN Boxing'],
  Tennis: ['ATP Tour', 'WTA Tour', 'Wimbledon', 'US Open', 'Roland Garros'],
  Rugby: ['Six Nations', 'Rugby Championship', 'Super Rugby', 'URC', 'Premiership Rugby'],
  Cricket: ['IPL', 'ICC Cricket World Cup', 'T20 World Cup', 'The Ashes'],
  NFL: ['NFL'],
  'Ice Hockey': ['NHL'],
  Baseball: ['MLB'],
  Golf: ['PGA Tour', 'DP World Tour'],
  Athletics: ['Diamond League', 'World Athletics'],
  Cycling: ['Tour de France'],
  Snooker: ['World Snooker Tour'],
  Volleyball: ['FIVB Nations League'],
  Esports: ['LEC / Worlds', 'CS2 Majors'],
}

export const ONBOARDING_LEAGUE_OPTIONS: readonly string[] = Array.from(
  new Set(Object.values(ONBOARDING_LEAGUES_BY_SPORT).flat()),
)

export const ONBOARDING_TEAMS_BY_LEAGUE: Record<string, readonly string[]> = {
  'Premier League': [
    'Arsenal',
    'Liverpool',
    'Manchester City',
    'Manchester United',
    'Chelsea',
    'Tottenham Hotspur',
    'Newcastle United',
    'Aston Villa',
    'Brighton',
    'West Ham',
  ],
  'La Liga': ['Real Madrid', 'Barcelona', 'Atletico Madrid', 'Sevilla', 'Athletic Club', 'Real Sociedad'],
  'Serie A': ['Inter Milan', 'AC Milan', 'Juventus', 'Napoli', 'AS Roma', 'Lazio', 'Atalanta'],
  Bundesliga: ['Bayern Munich', 'Borussia Dortmund', 'Bayer Leverkusen', 'RB Leipzig'],
  'Ligue 1': ['PSG', 'Marseille', 'Monaco', 'Lyon'],
  'CAF Champions League': ['Al Ahly', 'Zamalek', 'Wydad AC', 'Mamelodi Sundowns', 'Simba SC', 'Young Africans'],
  'FKF Premier League': ['Gor Mahia', 'AFC Leopards', 'Tusker FC', 'Kenya Police FC'],
  'PSL South Africa': ['Kaizer Chiefs', 'Orlando Pirates', 'Mamelodi Sundowns'],
  'Saudi Pro League': ['Al-Nassr', 'Al-Hilal', 'Al-Ittihad'],
  MLS: ['Inter Miami', 'LAFC', 'LA Galaxy'],
  NBA: [
    'Lakers',
    'Celtics',
    'Warriors',
    'Bucks',
    'Nuggets',
    'Heat',
    'Bulls',
    'Knicks',
    'Suns',
    'Mavericks',
    '76ers',
    'Spurs',
  ],
  'Formula 1': ['Red Bull Racing', 'Ferrari', 'Mercedes F1', 'McLaren', 'Aston Martin F1', 'Alpine F1'],
  Rugby: ['Springboks', 'All Blacks', 'England Rugby', 'Ireland Rugby', 'France Rugby', 'Kenya Simbas'],
  Cricket: ['India Cricket', 'England Cricket', 'Australia Cricket', 'South Africa Cricket', 'Mumbai Indians', 'Chennai Super Kings'],
  NFL: ['Kansas City Chiefs', 'San Francisco 49ers', 'Dallas Cowboys', 'Philadelphia Eagles', 'Buffalo Bills', 'Baltimore Ravens'],
}

export const ONBOARDING_POPULAR_TEAMS: readonly string[] = Array.from(
  new Set(Object.values(ONBOARDING_TEAMS_BY_LEAGUE).flat()),
)

export const RELATED_GENRE_MAP: Record<string, readonly string[]> = {
  Action: ['Adventure', 'Thriller', 'Superhero', 'Heist', 'Martial Arts', 'Crime'],
  'Sci-Fi': ['Fantasy', 'Mystery', 'Thriller', 'Cyber & Dystopian', 'Mecha', 'Adventure'],
  Thriller: ['Mystery', 'Crime', 'Psychological', 'True Crime', 'Horror', 'Action'],
  Drama: ['Period Drama', 'Romance', 'Biography', 'History', 'African Drama', 'K-Drama', 'Mini-Series'],
  Comedy: ['Sitcom', 'Romance', 'Family', 'Slice of Life', 'Adventure'],
  Horror: ['Psychological', 'Thriller', 'Supernatural', 'Mystery'],
  Romance: ['Drama', 'K-Drama', 'Comedy', 'Period Drama', 'Slice of Life', 'Musical'],
  Crime: ['Thriller', 'Mystery', 'True Crime', 'Heist', 'Legal', 'Drama'],
  Adventure: ['Action', 'Fantasy', 'Sci-Fi', 'Family', 'Shounen', 'Isekai'],
  Documentary: ['Docuseries', 'True Crime', 'History', 'Biography'],
  Fantasy: ['Adventure', 'Supernatural', 'Dark Fantasy', 'Sci-Fi', 'Isekai', 'Cultivation'],
  Mystery: ['Thriller', 'Crime', 'Psychological', 'True Crime', 'Supernatural'],
  Animation: ['Family', 'Adventure', 'Fantasy', 'Comedy', 'Shounen', 'Donghua 3D'],
  Family: ['Animation', 'Comedy', 'Adventure', 'Musical'],
  War: ['History', 'Action', 'Drama', 'Biography'],
  History: ['Period Drama', 'War', 'Biography', 'Documentary', 'Political'],
  Biography: ['Drama', 'History', 'Documentary', 'African Cinema'],
  Western: ['Action', 'Drama', 'Adventure', 'History'],
  Musical: ['Romance', 'Comedy', 'Family', 'Bollywood & South Asian'],
  Superhero: ['Action', 'Sci-Fi', 'Adventure', 'Fantasy'],
  Heist: ['Crime', 'Thriller', 'Action', 'Mystery'],
  Psychological: ['Thriller', 'Mystery', 'Horror', 'Crime', 'Seinen'],
  'African Cinema': ['African Drama', 'Drama', 'Comedy', 'Crime', 'Biography'],
  'Bollywood & South Asian': ['Romance', 'Musical', 'Drama', 'Action'],
  'K-Drama': ['Romance', 'Drama', 'Thriller', 'Comedy', 'Slice of Life'],
  Political: ['Drama', 'Thriller', 'History', 'Crime', 'Legal'],
  Medical: ['Drama', 'Thriller', 'Mystery'],
  Legal: ['Crime', 'Drama', 'Political', 'Thriller'],
  Sitcom: ['Comedy', 'Family', 'Romance'],
  Docuseries: ['Documentary', 'True Crime', 'History', 'Biography'],
  'True Crime': ['Crime', 'Mystery', 'Docuseries', 'Thriller'],
  Supernatural: ['Fantasy', 'Horror', 'Mystery', 'Dark Fantasy'],
  'Period Drama': ['History', 'Drama', 'Romance', 'Biography'],
  'African Drama': ['African Cinema', 'Drama', 'Crime', 'Romance'],
  'Mini-Series': ['Drama', 'Thriller', 'Crime', 'True Crime', 'History'],
  'Martial Arts': ['Cultivation', 'Donghua 3D', 'Action', 'Shounen', 'Fantasy'],
  Cultivation: ['Martial Arts', 'Donghua 3D', 'Fantasy', 'Action', 'Shounen'],
  Shounen: ['Action', 'Adventure', 'Fantasy', 'Sports Anime', 'Martial Arts'],
  Seinen: ['Psychological', 'Dark Fantasy', 'Thriller', 'Action', 'Crime'],
  Isekai: ['Fantasy', 'Adventure', 'Comedy', 'Supernatural', 'Action'],
  'Dark Fantasy': ['Fantasy', 'Seinen', 'Supernatural', 'Horror', 'Action'],
  Mecha: ['Sci-Fi', 'Action', 'Seinen', 'Thriller'],
  'Slice of Life': ['Comedy', 'Romance', 'Drama', 'Sports Anime'],
  'Sports Anime': ['Shounen', 'Slice of Life', 'Drama', 'Action'],
  'Donghua 3D': ['Cultivation', 'Martial Arts', 'Fantasy', 'Action', 'Adventure'],
}

export function defaultUserPreferences(): UserOnboardingPreferences {
  return {
    onboardingCompleted: false,
    onboardingSkipped: false,
    enabledPages: [...ALL_CONFIGURABLE_PAGES],
    preferredGenres: [],
    likedTitleIds: [],
    preferredSports: [],
    preferredLeagues: [],
    favoriteTeams: [],
    pinnedChannelIds: [],
    showAnimeOnHome: false,
    region: 'auto',
    includeLocalContent: true,
  }
}

function normalizeStringList(raw: unknown, max: number): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const val = item.trim()
    if (!val) continue
    const key = val.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(val)
    if (out.length >= max) break
  }
  return out
}

export function normalizeUserPreferences(raw: Partial<UserOnboardingPreferences> | null | undefined): UserOnboardingPreferences {
  const base = defaultUserPreferences()
  if (!raw) return base
  const allowed = new Set<string>(ALL_CONFIGURABLE_PAGES)
  const pages = normalizeStringList(raw.enabledPages, ALL_CONFIGURABLE_PAGES.length)
    .map((p) => p.toLowerCase())
    .filter((p): p is ConfigurablePageKey => allowed.has(p))
  const rawRegion = typeof raw.region === 'string' ? raw.region.trim().toLowerCase() : 'auto'
  const region: RegionCode = ALLOWED_REGIONS.has(rawRegion) ? (rawRegion as RegionCode) : 'auto'
  return {
    onboardingCompleted: Boolean(raw.onboardingCompleted),
    onboardingSkipped: Boolean(raw.onboardingSkipped),
    enabledPages: pages.length > 0 ? pages : [...ALL_CONFIGURABLE_PAGES],
    preferredGenres: normalizeStringList(raw.preferredGenres, 24),
    likedTitleIds: normalizeStringList(raw.likedTitleIds, 30),
    preferredSports: normalizeStringList(raw.preferredSports, 12),
    preferredLeagues: normalizeStringList(raw.preferredLeagues, 16),
    favoriteTeams: normalizeStringList(raw.favoriteTeams, 20),
    pinnedChannelIds: normalizeStringList(raw.pinnedChannelIds, 30),
    showAnimeOnHome: Boolean(raw.showAnimeOnHome),
    region,
    includeLocalContent: typeof raw.includeLocalContent === 'boolean' ? raw.includeLocalContent : true,
  }
}

export function detectUserRegion(timeZone?: string, language?: string): Exclude<RegionCode, 'auto'> {
  let tz = (timeZone ?? '').trim()
  let lang = (language ?? '').trim().toLowerCase()
  if (!tz && typeof Intl !== 'undefined') {
    try {
      tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''
    } catch {
      tz = ''
    }
  }
  if (!lang && typeof navigator !== 'undefined') {
    lang = (navigator.language || '').toLowerCase()
  }
  const tzLow = tz.toLowerCase()
  if (/nairobi|kampala|dar_es_salaam|addis_ababa|kigali|mogadishu|bujumbura|juba/.test(tzLow)) return 'ke_ea'
  if (/johannesburg|cape_town|maseru|mbabane|gaborone|windhoek|harare|lusaka|maputo/.test(tzLow)) return 'za'
  if (/lagos|accra|abidjan|dakar|douala|kinshasa/.test(tzLow)) return 'ng_wa'
  if (/london|belfast|guernsey|jersey|isle_of_man/.test(tzLow)) return 'uk'
  if (/^america\//.test(tzLow)) return 'us'
  if (/kolkata|calcutta|karachi|dhaka|colombo|kathmandu/.test(tzLow)) return 'in'
  if (/tokyo|seoul|shanghai|hong_kong|taipei|singapore|manila|bangkok|jakarta|kuala_lumpur/.test(tzLow)) return 'asia'
  if (/^europe\//.test(tzLow)) return 'eu'

  if (lang.endsWith('-ke') || lang.endsWith('-tz') || lang.endsWith('-ug') || lang.startsWith('sw')) return 'ke_ea'
  if (lang.endsWith('-za')) return 'za'
  if (lang.endsWith('-ng') || lang.endsWith('-gh')) return 'ng_wa'
  if (lang.endsWith('-gb')) return 'uk'
  if (lang.endsWith('-us') || lang.endsWith('-ca')) return 'us'
  if (lang.endsWith('-in')) return 'in'
  if (/^(ja|ko|zh)/.test(lang)) return 'asia'
  return 'global'
}

export function resolveEffectiveRegion(
  prefs?: Pick<UserOnboardingPreferences, 'region'> | null,
): Exclude<RegionCode, 'auto'> {
  if (!prefs || !prefs.region || prefs.region === 'auto') {
    return detectUserRegion()
  }
  return prefs.region
}

export function getRegionLabel(code: RegionCode): string {
  return REGION_OPTIONS.find((r) => r.code === code)?.label ?? 'Global'
}

const REGION_ITEM_PATTERNS: Record<Exclude<RegionCode, 'auto' | 'global'>, { countries: RegExp; text: RegExp }> = {
  ke_ea: {
    countries: /^(?:KE|TZ|UG|RW|ET|SO|SS|BI|ZA|NG|GH)$/i,
    text: /\b(?:kenya|kenyan|nairobi|mombasa|swahili|kiswahili|east\s*africa|tanzania|uganda|rwanda|ethiopia|maisha\s*magic|citizen\s*tv|inooro|ramogi|africa|african)\b/i,
  },
  za: {
    countries: /^(?:ZA|BW|NA|ZW|ZM|KE|NG)$/i,
    text: /\b(?:south\s*africa|mzansi|johannesburg|cape\s*town|sabc|m-?net|zulu|xhosa|afrikaans|africa|african)\b/i,
  },
  ng_wa: {
    countries: /^(?:NG|GH|SN|CI|CM|ZA|KE)$/i,
    text: /\b(?:nigeria|nigerian|nollywood|lagos|abuja|ghana|ghanaian|accra|yoruba|igbo|hausa|africa\s*magic|africa|african)\b/i,
  },
  uk: {
    countries: /^(?:GB|UK|IE)$/i,
    text: /\b(?:british|united\s*kingdom|london|england|scotland|wales|bbc|itv|channel\s*4|sky\s*originals?|ireland|irish)\b/i,
  },
  us: {
    countries: /^(?:US|CA)$/i,
    text: /\b(?:american|united\s*states|new\s*york|los\s*angeles|hollywood|canada|canadian|hbo|fx|nbc|cbs|abc|fox)\b/i,
  },
  eu: {
    countries: /^(?:FR|DE|ES|IT|NL|BE|SE|NO|DK|FI|PL|PT|AT|CH|IE)$/i,
    text: /\b(?:french|france|german|germany|spanish|spain|italian|italy|dutch|nordic|scandinavian|polish|european|canal\+|arte)\b/i,
  },
  in: {
    countries: /^(?:IN|PK|BD|LK|NP)$/i,
    text: /\b(?:indian|bollywood|tollywood|kollywood|hindi|tamil|telugu|malayalam|punjabi|mumbai|delhi|pakistan|bengali)\b/i,
  },
  asia: {
    countries: /^(?:JP|KR|CN|HK|TW|TH|SG|ID|MY|PH)$/i,
    text: /\b(?:korean|k-?drama|japanese|chinese|c-?drama|donghua|taiwanese|thai|singapore|hong\s*kong|filipino|asian)\b/i,
  },
}

const REGION_CHANNEL_PATTERNS: Record<Exclude<RegionCode, 'auto' | 'global'>, RegExp> = {
  ke_ea: /\b(?:ke|ken|kenya|ea|tz|ug|swahili|citizen\s*tv|ntv|ktn|k24|tv47|kbc|inooro|ramogi|kameme|maisha\s*magic|pearl\s*magic|azam|tbc|nbs|supersport)\b/i,
  za: /\b(?:za|sa|south\s*africa|sabc|e\.?tv|mzansi|kyknet|m-?net|supersport|channel\s*o)\b/i,
  ng_wa: /\b(?:ng|gh|nigeria|ghana|africa\s*magic|tvc|channels\s*tv|arise|ait|hip\s*tv|supersport)\b/i,
  uk: /\b(?:uk|gb|bbc|itv|channel\s*4|channel\s*5|sky\s*(?:news|sports|cinema|atlantic|max|witness)|tnt\s*sports|dave|film4)\b/i,
  us: /\b(?:us|usa|cnn|fox|msnbc|cnbc|nbc|cbs|abc|espn|hbo|showtime|starz|amc|fx|usa\s*network|comedy\s*central|tnt|tbs|bravo)\b/i,
  eu: /\b(?:eu|euronews|arte|france\s*24|dw|rai|rtl|zdf|ard|canal\+|movistar|eurosport)\b/i,
  in: /\b(?:india|star\s*(?:plus|gold|sports)|sony\s*(?:tv|ten|sab|max)|zee|colors|aaj\s*tak|ndtv|republic)\b/i,
  asia: /\b(?:nhk|kbs|sbs|mbc|tvn|cctv|cgtn|cna|tvb|aniplus|animax)\b/i,
}

export function isItemLocalForRegion(
  item: Pick<TitleItem, 'genres' | 'badge' | 'studio' | 'desc' | 'origin'> & { originCountry?: string },
  region: Exclude<RegionCode, 'auto'>,
): boolean {
  if (region === 'global') return false
  const spec = REGION_ITEM_PATTERNS[region]
  if (!spec) return false
  if (item.originCountry && spec.countries.test(item.originCountry.trim())) return true
  const hay = `${(item.genres ?? []).join(' ')} ${item.badge ?? ''} ${item.studio ?? ''} ${item.desc ?? ''}`
  return spec.text.test(hay)
}

export function isChannelLocalForRegion(
  ch: { name?: string; category?: string },
  region: Exclude<RegionCode, 'auto'>,
): boolean {
  if (region === 'global') return false
  const re = REGION_CHANNEL_PATTERNS[region]
  if (!re) return false
  return re.test(`${ch.name ?? ''} ${ch.category ?? ''}`)
}

const GENRE_SYNONYM_GROUPS: readonly (readonly string[])[] = [
  ['fantasy', 'dark fantasy', 'magic', 'supernatural', 'isekai', 'mythology'],
  ['romance', 'romantic', 'rom-com', 'melodrama'],
  ['drama', 'k-drama', 'kdrama', 'j-drama', 'c-drama', 'slice of life'],
  ['animation', 'animated', 'anime', 'donghua'],
  ['action', 'adventure', 'martial arts', 'superhero'],
  ['sci-fi', 'science fiction', 'scifi', 'cyberpunk', 'space opera'],
  ['thriller', 'suspense', 'psychological', 'horror'],
  ['crime', 'mystery', 'detective', 'noir', 'heist'],
  ['comedy', 'sitcom', 'stand-up', 'family'],
  ['documentary', 'docuseries', 'docs', 'true crime', 'biography', 'history'],
  ['shounen', 'shonen', 'seinen', 'josei'],
  ['cultivation', 'xianxia', 'wuxia', 'martial arts', 'martial', 'donghua'],
]

function expandGenreTokens(raw: string): string[] {
  const low = raw.trim().toLowerCase()
  if (!low) return []
  for (const grp of GENRE_SYNONYM_GROUPS) {
    if (grp.some((tok) => low.includes(tok) || tok.includes(low))) {
      return [...new Set([low, ...grp])]
    }
  }
  return [low]
}

export function itemMatchesAnyGenre(
  item: Pick<TitleItem, 'genres' | 'badge' | 'type'>,
  genres: readonly string[],
): boolean {
  if (genres.length === 0) return true
  const hay = `${(item.genres ?? []).join(' ')} ${item.badge ?? ''} ${item.type ?? ''}`.toLowerCase()
  return genres.some((g) => expandGenreTokens(g).some((tok) => hay.includes(tok)))
}

/**
 * Non-destructively puts items matching `preferredGenres` first while preserving
 * all remaining items (e.g. Viu curated-header shelves like "Noteworthy").
 */
export function orderByPreferredGenresFirst<T extends Pick<TitleItem, 'genres' | 'badge' | 'type'>>(
  items: readonly T[],
  preferredGenres: readonly string[],
): T[] {
  if (!preferredGenres || preferredGenres.length === 0 || items.length <= 1) return [...items]
  const matching: T[] = []
  const nonMatching: T[] = []
  for (const item of items) {
    if (itemMatchesAnyGenre(item, preferredGenres)) matching.push(item)
    else nonMatching.push(item)
  }
  return matching.length > 0 ? [...matching, ...nonMatching] : [...items]
}

/**
 * Prevents pages from being saturated by genres the user did not select:
 * if enough genre-matched items exist (>= minStrictCount), returns only matched items;
 * otherwise puts all matched items first so sparse catalogs stay populated.
 */
export function prioritizeAndFilterByPreferredGenres<T extends Pick<TitleItem, 'genres' | 'badge' | 'type'>>(
  items: readonly T[],
  preferredGenres: readonly string[],
  minStrictCount = 24,
): T[] {
  if (!preferredGenres || preferredGenres.length === 0 || items.length === 0) return [...items]
  const matching: T[] = []
  const nonMatching: T[] = []
  for (const item of items) {
    if (itemMatchesAnyGenre(item, preferredGenres)) matching.push(item)
    else nonMatching.push(item)
  }
  if (matching.length >= minStrictCount) return matching
  return matching.length > 0 ? [...matching, ...nonMatching] : [...items]
}

function isFreshReleaseItem(item: ScorableTitle, currentYear: number): boolean {
  const tags = item.priorityTags ?? []
  if (tags.includes('latest_release') || tags.includes('new_series') || tags.includes('popular_today')) return true
  if (/\b(?:new|latest|recent|airing|ep\s*\d+)\b/i.test(item.badge ?? '')) return true
  return typeof item.year === 'number' && item.year >= currentYear - 1
}

function parseItemNumericRating(raw?: string): number {
  const m = String(raw ?? '').match(/(\d+(?:\.\d+)?)/)
  if (!m) return 0
  const n = Number.parseFloat(m[1])
  return Number.isFinite(n) && n <= 10 ? n : 0
}

/**
 * Composes an adaptive row balancing Personalized Core, Fresh/New Releases, and Genre-Diverse Discovery:
 * - Personalized users: 55% personalized core (round-robined across chosen genres with per-genre cap),
 *   30% fresh/new releases (preferring chosen genres), 15% high-rated adjacent discovery.
 * - Cold-start users: 50% fresh/new, 35% popular, 15% diverse genre discovery (capped at 3 per genre).
 */
export function composeBalancedAdaptiveRow<T extends ScorableTitle>(
  items: readonly T[],
  opts?: {
    profile?: TasteProfile | null
    preferredGenres?: readonly string[]
    limit?: number
    currentYear?: number
  },
): T[] {
  if (items.length <= 1) return [...items]
  const limit = opts?.limit ?? 20
  const currentYear = opts?.currentYear ?? new Date().getUTCFullYear()
  const profile = opts?.profile ?? null
  const preferredGenres = (opts?.preferredGenres ?? []).filter((g) => g.trim().length > 0)
  const targetGenres = preferredGenres.length > 0 ? preferredGenres : (profile?.topGenres ?? [])
  const tasteWeight = computeAdaptiveTasteWeight(profile)
  const isPersonalized = tasteWeight >= 0.25 || preferredGenres.length > 0

  const deduped: T[] = []
  const seenIds = new Set<string>()
  for (const it of items) {
    if (!it?.id || seenIds.has(it.id)) continue
    seenIds.add(it.id)
    deduped.push(it)
  }

  const scoreFresh = (it: T) =>
    (isFreshReleaseItem(it, currentYear) ? 100 : 0) +
    (it.year >= currentYear ? 25 : it.year === currentYear - 1 ? 15 : 0) +
    (targetGenres.length > 0 && itemMatchesAnyGenre(it, targetGenres) ? 40 : 0) +
    Math.min(30, (it.trendingScore ?? 0) * 0.2) +
    (profile ? computePersonalTasteBonus(it, profile) * 0.15 : 0)

  const scorePersonal = (it: T) =>
    (profile ? scoreTitleForTaste(it, profile, currentYear) * 10 + computePersonalTasteBonus(it, profile) * 0.6 : 0) +
    (preferredGenres.length > 0 && itemMatchesAnyGenre(it, preferredGenres) ? 220 : 0) +
    (isFreshReleaseItem(it, currentYear) ? 25 : 0) +
    Math.min(30, (it.trendingScore ?? 0) * 0.2)

  const scoreDiscovery = (it: T) =>
    parseItemNumericRating(it.rating) * 12 +
    Math.min(40, (it.trendingScore ?? 0) * 0.28) +
    (isFreshReleaseItem(it, currentYear) ? 10 : 0)

  const freshPool = [...deduped].filter((it) => isFreshReleaseItem(it, currentYear)).sort((a, b) => scoreFresh(b) - scoreFresh(a))
  const personalRaw = [...deduped].sort((a, b) => scorePersonal(b) - scorePersonal(a))
  const discoveryPool = [...deduped].sort((a, b) => scoreDiscovery(b) - scoreDiscovery(a))

  // Distribute personalized slots proportionally across multiple target genres so one genre never monopolizes the row.
  const personalBuckets: T[][] =
    targetGenres.length >= 2
      ? targetGenres.map((g) => personalRaw.filter((it) => itemMatchesAnyGenre(it, [g])))
      : [personalRaw]
  const personalOrdered: T[] = []
  const personalSeen = new Set<string>()
  let round = 0
  while (personalOrdered.length < deduped.length) {
    let added = false
    for (const bucket of personalBuckets) {
      while (round < bucket.length && personalSeen.has(bucket[round].id)) {
        bucket.splice(round, 1)
      }
      if (round < bucket.length) {
        const pick = bucket[round]
        personalSeen.add(pick.id)
        personalOrdered.push(pick)
        added = true
      }
    }
    if (!added) break
    round += 1
  }
  for (const it of personalRaw) {
    if (!personalSeen.has(it.id)) {
      personalSeen.add(it.id)
      personalOrdered.push(it)
    }
  }

  const personalizedQuota = isPersonalized ? Math.round(limit * 0.55) : Math.round(limit * 0.35)
  const freshQuota = isPersonalized ? Math.round(limit * 0.30) : Math.round(limit * 0.50)
  const discoveryQuota = Math.max(0, limit - personalizedQuota - freshQuota)

  const genreCap = isPersonalized
    ? targetGenres.length >= 2
      ? Math.max(4, Math.ceil(limit * 0.45))
      : limit
    : Math.max(3, Math.ceil(limit * 0.30))

  const result: T[] = []
  const used = new Set<string>()
  const genreUseCount = new Map<string, number>()

  const canTake = (it: T, ignoreCap = false): boolean => {
    if (used.has(it.id)) return false
    if (ignoreCap) return true
    const primary = (it.genres?.[0] ?? '').trim().toLowerCase()
    if (!primary) return true
    return (genreUseCount.get(primary) ?? 0) < genreCap
  }
  const commit = (it: T) => {
    used.add(it.id)
    const primary = (it.genres?.[0] ?? '').trim().toLowerCase()
    if (primary) genreUseCount.set(primary, (genreUseCount.get(primary) ?? 0) + 1)
    result.push(it)
  }

  const pullFrom = (pool: T[], ignoreCap = false): boolean => {
    for (const it of pool) {
      if (canTake(it, ignoreCap)) {
        commit(it)
        return true
      }
    }
    return false
  }

  // Interleaving pattern matching target ratios (~55/30/15 personalized vs ~50/35/15 cold-start)
  const pattern: ReadonlyArray<'p' | 'f' | 'd'> = isPersonalized
    ? ['p', 'f', 'p', 'p', 'f', 'd', 'p', 'f', 'p', 'd']
    : ['f', 'p', 'f', 'f', 'p', 'd', 'f', 'p', 'f', 'd']

  let pTaken = 0
  let fTaken = 0
  let dTaken = 0
  for (let i = 0; result.length < limit && i < limit * 3; i++) {
    const slot = pattern[i % pattern.length]
    if (slot === 'p' && pTaken < personalizedQuota) {
      if (pullFrom(personalOrdered)) pTaken += 1
    } else if (slot === 'f' && fTaken < freshQuota) {
      if (pullFrom(freshPool)) fTaken += 1
    } else if (slot === 'd' && dTaken < discoveryQuota) {
      if (pullFrom(discoveryPool)) dTaken += 1
    }
  }

  // Backfill any remaining slots gracefully while preserving order.
  for (const pool of [personalOrdered, freshPool, discoveryPool]) {
    while (result.length < limit && pullFrom(pool, false)) {
      // keep filling within cap
    }
  }
  for (const pool of [personalOrdered, freshPool, discoveryPool]) {
    while (result.length < limit && pullFrom(pool, true)) {
      // backfill ignoring cap if pool is very small
    }
  }

  return balanceAnimeProviders(result, profile?.donghuaAffinity)
}

const LEAGUE_ALIAS_MAP: Record<string, RegExp> = {
  'premier league': /\b(?:premier\s*league|epl|english\s*premier)\b/i,
  'uefa champions league': /\b(?:champions\s*league|ucl)\b/i,
  'la liga': /\b(?:la\s*liga|laliga|spanish\s*league)\b/i,
  'serie a': /\b(?:serie\s*a)\b/i,
  'bundesliga': /\b(?:bundesliga)\b/i,
  'europa league': /\b(?:europa\s*league|uel|conference\s*league)\b/i,
  'nba': /\b(?:nba|basketball)\b/i,
  'formula 1': /\b(?:formula\s*1|f1|grand\s*prix|motorsport)\b/i,
  'ufc': /\b(?:ufc|mma|fight\s*night)\b/i,
}

const SPORT_ALIAS_MAP: Record<string, RegExp> = {
  football: /\b(?:football|soccer|premier\s*league|epl|champions\s*league|ucl|la\s*liga|serie\s*a|bundesliga|europa|fa\s*cup|carabao|world\s*cup|super\s*sport|sky\s*sports|tnt\s*sports|bein)\b/i,
  basketball: /\b(?:basketball|nba|euroleague|wnba|hoops)\b/i,
  'formula 1': /\b(?:formula\s*1|f1|grand\s*prix|motorsport|racing|motogp)\b/i,
  boxing: /\b(?:boxing|heavyweight|title\s*fight|ppv|dazn)\b/i,
  'mma / ufc': /\b(?:ufc|mma|bellator|pfl|fight\s*night)\b/i,
  tennis: /\b(?:tennis|wimbledon|us\s*open|french\s*open|australian\s*open|atp|wta)\b/i,
  rugby: /\b(?:rugby|six\s*nations|super\s*rugby|premiership\s*rugby)\b/i,
  cricket: /\b(?:cricket|ipl|test\s*match|odi|t20|ashes)\b/i,
}

export interface SportsMatchCandidate {
  title?: string
  league?: string
  competition?: string
  homeTeam?: string
  awayTeam?: string
  channelName?: string
}

export function hasUserSportsRestrictions(
  prefs?: Pick<UserOnboardingPreferences, 'preferredSports' | 'preferredLeagues' | 'favoriteTeams'> | null,
): boolean {
  if (!prefs) return false
  return (
    prefs.preferredSports.length > 0 ||
    prefs.preferredLeagues.length > 0 ||
    prefs.favoriteTeams.length > 0
  )
}

export function matchesUserSportsPreferences(
  item: SportsMatchCandidate,
  prefs?: Pick<UserOnboardingPreferences, 'preferredSports' | 'preferredLeagues' | 'favoriteTeams'> | null,
): { matched: boolean; priority: number } {
  if (!hasUserSportsRestrictions(prefs) || !prefs) {
    return { matched: true, priority: 0 }
  }
  const hay = `${item.title ?? ''} ${item.league ?? ''} ${item.competition ?? ''} ${item.homeTeam ?? ''} ${item.awayTeam ?? ''} ${item.channelName ?? ''}`.toLowerCase()
  const compactHay = hay.replace(/[^a-z0-9]/g, '')

  for (const team of prefs.favoriteTeams) {
    const key = team.toLowerCase().replace(/[^a-z0-9]/g, '')
    if (key.length >= 3 && compactHay.includes(key)) {
      return { matched: true, priority: 300 }
    }
  }
  for (const league of prefs.preferredLeagues) {
    const low = league.trim().toLowerCase()
    const re = LEAGUE_ALIAS_MAP[low]
    if ((re && re.test(hay)) || (low.length >= 3 && hay.includes(low))) {
      return { matched: true, priority: 200 }
    }
  }
  for (const sport of prefs.preferredSports) {
    const low = sport.trim().toLowerCase()
    const re = SPORT_ALIAS_MAP[low]
    if ((re && re.test(hay)) || (low.length >= 3 && hay.includes(low))) {
      return { matched: true, priority: 100 }
    }
  }
  return { matched: false, priority: 0 }
}

/**
 * Strictly filters & ranks sports fixtures, highlights, replays, and channels by user sports/league/team
 * preferences so unselected leagues/replays are not forced onto the user when restrictions exist.
 */
export function filterAndRankSportsByPreferences<T>(
  items: readonly T[],
  extractor: (item: T) => SportsMatchCandidate,
  prefs?: Pick<UserOnboardingPreferences, 'preferredSports' | 'preferredLeagues' | 'favoriteTeams'> | null,
  allowFallbackOnEmpty = false,
): T[] {
  if (!hasUserSportsRestrictions(prefs) || items.length === 0) return [...items]
  const scored: Array<{ item: T; priority: number; idx: number }> = []
  items.forEach((item, idx) => {
    const m = matchesUserSportsPreferences(extractor(item), prefs)
    if (m.matched) scored.push({ item, priority: m.priority, idx })
  })
  if (scored.length === 0) {
    return allowFallbackOnEmpty ? [...items] : []
  }
  scored.sort((a, b) => (b.priority !== a.priority ? b.priority - a.priority : a.idx - b.idx))
  return scored.map((s) => s.item)
}

function storageKeyForUser(userId?: string): string {
  const clean = (userId ?? '').trim()
  return clean ? `${USER_PREFS_STORAGE_PREFIX}:${clean}` : USER_PREFS_STORAGE_PREFIX
}

export function loadLocalUserPreferences(userId?: string): UserOnboardingPreferences | null {
  if (typeof window === 'undefined') return null
  try {
    const raw =
      window.localStorage.getItem(storageKeyForUser(userId)) ??
      (userId ? window.localStorage.getItem(USER_PREFS_STORAGE_PREFIX) : null)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<UserOnboardingPreferences>
    return normalizeUserPreferences(parsed)
  } catch {
    return null
  }
}

export function saveLocalUserPreferences(
  prefs: UserOnboardingPreferences,
  userId?: string,
): UserOnboardingPreferences {
  const normalized = normalizeUserPreferences(prefs)
  if (typeof window === 'undefined') return normalized
  try {
    const json = JSON.stringify(normalized)
    window.localStorage.setItem(storageKeyForUser(userId), json)
    window.localStorage.setItem(USER_PREFS_STORAGE_PREFIX, json)
    if (normalized.pinnedChannelIds.length > 0) {
      window.localStorage.setItem(PINNED_CHANNELS_STORAGE_KEY, JSON.stringify(normalized.pinnedChannelIds))
    }
  } catch {
    // Ignore storage quota or privacy mode errors
  }
  saveHomeSectionPrefs({ showAnimeOnHome: normalized.showAnimeOnHome })
  try {
    window.dispatchEvent(new CustomEvent<UserOnboardingPreferences>(USER_PREFS_EVENT, { detail: normalized }))
  } catch {
    // Ignore non-DOM environments
  }
  return normalized
}

export function shouldShowOnboardingWizard(
  user: { status?: string } | null | undefined,
  prefs: UserOnboardingPreferences | null | undefined,
): boolean {
  if (!user || user.status !== 'approved') return false
  if (!prefs) return false
  return !prefs.onboardingCompleted && !prefs.onboardingSkipped
}

export function isConfigurablePageEnabled(
  page: ConfigurablePageKey,
  enabledPages: readonly ConfigurablePageKey[] | null | undefined,
): boolean {
  if (!enabledPages || enabledPages.length === 0) return true
  return enabledPages.includes(page)
}

export function filterVisibleNavTabs<T extends readonly [BrowseNavTab, string]>(
  tabs: readonly T[],
  enabledPages: readonly ConfigurablePageKey[] | null | undefined,
): T[] {
  if (!enabledPages || enabledPages.length === 0) return [...tabs]
  const allowed = new Set<string>(enabledPages)
  return tabs.filter(([key]) => {
    if (key === 'all' || key === 'mylist' || key === 'account') return true
    return allowed.has(key)
  })
}

/**
 * Seeds WatchPrefs with strong initial weights from the user's onboarding choices
 * so personalization kicks in immediately across every page.
 */
export function applyOnboardingToWatchPrefs(
  base: WatchPrefs,
  prefs: UserOnboardingPreferences | null | undefined,
  catalog: readonly TitleItem[],
): WatchPrefs {
  if (!prefs) return base
  const hasAnySignal =
    prefs.preferredGenres.length > 0 ||
    prefs.likedTitleIds.length > 0 ||
    prefs.preferredSports.length > 0 ||
    prefs.preferredLeagues.length > 0 ||
    prefs.pinnedChannelIds.length > 0 ||
    (prefs.enabledPages.length > 0 && prefs.enabledPages.length < ALL_CONFIGURABLE_PAGES.length)
  if (!hasAnySignal) return base

  const next: WatchPrefs = {
    genreCounts: { ...base.genreCounts },
    channelCounts: { ...base.channelCounts },
    leagueCounts: { ...base.leagueCounts },
    originCounts: { ...base.originCounts },
    animeProviderCounts: {
      ah: base.animeProviderCounts?.ah ?? 0,
      ld: base.animeProviderCounts?.ld ?? 0,
    },
  }

  for (const g of prefs.preferredGenres) {
    const clean = g.trim()
    if (clean) next.genreCounts[clean] = (next.genreCounts[clean] ?? 0) + 4
  }

  const byId = new Map<string, TitleItem>()
  for (const item of catalog) {
    if (item?.id) byId.set(item.id, item)
  }

  for (const id of prefs.likedTitleIds) {
    const item = byId.get(id)
    if (!item) continue
    for (const g of item.genres ?? []) {
      next.genreCounts[g] = (next.genreCounts[g] ?? 0) + 3
    }
    next.originCounts[item.origin] = (next.originCounts[item.origin] ?? 0) + 3
    const bucket = resolveAnimeProviderBucket(item as { provider?: string; studio?: string })
    if (bucket === 'ah') {
      next.animeProviderCounts = { ah: (next.animeProviderCounts?.ah ?? 0) + 3, ld: next.animeProviderCounts?.ld ?? 0 }
    } else if (bucket === 'ld') {
      next.animeProviderCounts = { ah: next.animeProviderCounts?.ah ?? 0, ld: (next.animeProviderCounts?.ld ?? 0) + 3 }
    }
  }

  const hasAnime = prefs.enabledPages.includes('anime')
  const hasRealVod = prefs.enabledPages.includes('movies') || prefs.enabledPages.includes('series')
  if (hasAnime && !hasRealVod) {
    next.originCounts.anime = (next.originCounts.anime ?? 0) + 4
  } else if (hasRealVod && !hasAnime) {
    next.originCounts.real = (next.originCounts.real ?? 0) + 4
  }

  for (const league of [...prefs.preferredLeagues, ...prefs.preferredSports]) {
    const clean = league.trim()
    if (clean) next.leagueCounts[clean] = (next.leagueCounts[clean] ?? 0) + 4
  }

  for (const chId of prefs.pinnedChannelIds) {
    const clean = chId.trim()
    if (clean) next.channelCounts[clean] = (next.channelCounts[clean] ?? 0) + 4
  }

  return next
}

export function getAvailableGenresForPages(enabledPages: readonly ConfigurablePageKey[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const key of ['movies', 'series', 'anime'] as const) {
    if (!enabledPages.includes(key)) continue
    for (const g of ONBOARDING_GENRES_BY_CATEGORY[key]) {
      const k = g.toLowerCase()
      if (seen.has(k)) continue
      seen.add(k)
      out.push(g)
    }
  }
  return out
}

export function getExpandedGenresForPages(
  enabledPages: readonly ConfigurablePageKey[],
  catalog?: readonly TitleItem[],
): string[] {
  const out = getAvailableGenresForPages(enabledPages)
  const seen = new Set(out.map((g) => g.toLowerCase()))
  if (!catalog || catalog.length === 0) return out

  const wantMovies = enabledPages.includes('movies')
  const wantSeries = enabledPages.includes('series')
  const wantAnime = enabledPages.includes('anime')

  const extraCounts = new Map<string, { label: string; count: number }>()
  for (const item of catalog) {
    if (!item?.genres || item.genres.length === 0) continue
    const matches =
      item.origin === 'anime' ? wantAnime : item.format === 'movie' ? wantMovies : wantSeries
    if (!matches) continue
    for (const raw of item.genres) {
      const clean = (raw ?? '').replace(/\s+/g, ' ').trim()
      if (!clean || clean.length < 3 || clean.length > 26 || /[^a-zA-Z0-9 &'/-]/.test(clean)) continue
      const key = clean.toLowerCase()
      if (seen.has(key)) continue
      const prev = extraCounts.get(key)
      if (prev) prev.count += 1
      else extraCounts.set(key, { label: clean, count: 1 })
    }
  }

  const extras = Array.from(extraCounts.values())
    .filter((e) => e.count >= 2)
    .sort((a, b) => b.count - a.count)
    .slice(0, 28)
  for (const e of extras) {
    const key = e.label.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      out.push(e.label)
    }
  }
  return out
}

export function pickNextAdaptiveGenre(
  pool: readonly string[],
  visible: readonly string[],
  selected: readonly string[],
  lastPicked?: string,
): string | null {
  const blocked = new Set([...visible, ...selected].map((g) => g.toLowerCase()))
  const candidates = pool.filter((g) => !blocked.has(g.toLowerCase()))
  if (candidates.length === 0) return null

  const lastRelated = new Set((lastPicked ? (RELATED_GENRE_MAP[lastPicked] ?? []) : []).map((g) => g.toLowerCase()))
  const selectedRelated = new Set<string>()
  for (const s of selected) {
    for (const rel of RELATED_GENRE_MAP[s] ?? []) {
      selectedRelated.add(rel.toLowerCase())
    }
  }

  let best = candidates[0]
  let bestScore = -1
  candidates.forEach((g, idx) => {
    const low = g.toLowerCase()
    let score = 0
    if (lastRelated.has(low)) score += 20
    if (selectedRelated.has(low)) score += 8
    // Mildly prefer earlier curated entries when tied
    score += Math.max(0, 2 - idx * 0.01)
    if (score > bestScore) {
      bestScore = score
      best = g
    }
  })
  return best
}

export function buildOnboardingTitleDeck<T extends TitleItem>(
  catalog: readonly T[],
  enabledPages: readonly ConfigurablePageKey[],
  preferredGenres: readonly string[],
  regionalOpts?: { region?: RegionCode; includeLocalContent?: boolean; maxDeck?: number },
): T[] {
  const wantMovies = enabledPages.includes('movies')
  const wantSeries = enabledPages.includes('series')
  const wantAnime = enabledPages.includes('anime')
  if (!wantMovies && !wantSeries && !wantAnime) return []

  const maxDeck = regionalOpts?.maxDeck ?? 120
  const includeLocal = regionalOpts?.includeLocalContent !== false
  const effectiveRegion: Exclude<RegionCode, 'auto'> =
    regionalOpts?.region && regionalOpts.region !== 'auto' ? regionalOpts.region : detectUserRegion()
  const genreSet = new Set(preferredGenres.map((g) => g.toLowerCase()))
  const relatedSet = new Set<string>()
  for (const pg of preferredGenres) {
    for (const rel of RELATED_GENRE_MAP[pg] ?? []) {
      relatedSet.add(rel.toLowerCase())
    }
  }

  const filtered = catalog.filter((item) => {
    if (!item?.id || !item.title || !(item.poster || item.backdrop)) return false
    if (item.origin === 'anime') return wantAnime
    if (item.format === 'movie') return wantMovies
    if (item.format === 'series') return wantSeries
    return wantMovies || wantSeries
  })

  const scored = filtered.map((item) => {
    let score = 0
    for (const g of item.genres ?? []) {
      const low = g.toLowerCase()
      if (genreSet.has(low)) score += 5
      else if (relatedSet.has(low)) score += 2
    }
    if (includeLocal && isItemLocalForRegion(item as TitleItem & { originCountry?: string }, effectiveRegion)) {
      score += 2.5
    }
    const ts = (item as { trendingScore?: number }).trendingScore
    if (typeof ts === 'number' && ts > 0) score += Math.min(10, ts / 15)
    if (item.year >= 2023) score += 2
    return { item, score }
  })
  scored.sort((a, b) => b.score - a.score)

  const localBucket: T[] = []
  const movies: T[] = []
  const series: T[] = []
  const anime: T[] = []
  const seenTitle = new Set<string>()
  for (const { item } of scored) {
    const tk = item.title.trim().toLowerCase()
    if (seenTitle.has(tk)) continue
    seenTitle.add(tk)
    if (
      includeLocal &&
      localBucket.length < 18 &&
      isItemLocalForRegion(item as TitleItem & { originCountry?: string }, effectiveRegion)
    ) {
      localBucket.push(item)
      continue
    }
    if (item.origin === 'anime') anime.push(item)
    else if (item.format === 'movie') movies.push(item)
    else series.push(item)
  }

  const buckets = [localBucket, movies, series, anime].filter((b) => b.length > 0)
  const out: T[] = []
  let idx = 0
  while (out.length < maxDeck) {
    let added = false
    for (const b of buckets) {
      if (idx < b.length && out.length < maxDeck) {
        out.push(b[idx])
        added = true
      }
    }
    if (!added) break
    idx += 1
  }
  return out
}

export function pickOnboardingSeedTitles<T extends TitleItem>(
  catalog: readonly T[],
  enabledPages: readonly ConfigurablePageKey[],
  preferredGenres: readonly string[],
  limit = 16,
  regionalOpts?: { region?: RegionCode; includeLocalContent?: boolean },
): T[] {
  return buildOnboardingTitleDeck(catalog, enabledPages, preferredGenres, {
    ...regionalOpts,
    maxDeck: limit,
  })
}

export function pickNextAdaptiveTitle<T extends TitleItem>(
  deck: readonly T[],
  visibleIds: ReadonlySet<string>,
  selectedIds: ReadonlySet<string>,
  likedItems: readonly T[],
  lastPickedItem?: T | null,
): T | null {
  const blockedTitles = new Set<string>()
  for (const it of deck) {
    if (visibleIds.has(it.id) || selectedIds.has(it.id)) {
      blockedTitles.add(it.title.trim().toLowerCase())
    }
  }
  const candidates = deck.filter(
    (it) =>
      !visibleIds.has(it.id) &&
      !selectedIds.has(it.id) &&
      !blockedTitles.has(it.title.trim().toLowerCase()),
  )
  if (candidates.length === 0) return null

  const lastGenres = new Set((lastPickedItem?.genres ?? []).map((g) => g.toLowerCase()))
  const likedGenreFreq = new Map<string, number>()
  const likedOriginFreq = new Map<string, number>()
  const likedFormatFreq = new Map<string, number>()
  for (const li of likedItems) {
    for (const g of li.genres ?? []) {
      const k = g.toLowerCase()
      likedGenreFreq.set(k, (likedGenreFreq.get(k) ?? 0) + 1)
    }
    likedOriginFreq.set(li.origin, (likedOriginFreq.get(li.origin) ?? 0) + 1)
    likedFormatFreq.set(li.format, (likedFormatFreq.get(li.format) ?? 0) + 1)
  }

  let best = candidates[0]
  let bestScore = -1
  candidates.forEach((cand, idx) => {
    let score = 0
    for (const g of cand.genres ?? []) {
      const low = g.toLowerCase()
      if (lastGenres.has(low)) score += 16
      score += Math.min(8, (likedGenreFreq.get(low) ?? 0) * 3)
    }
    if (lastPickedItem) {
      if (cand.origin === lastPickedItem.origin) score += 10
      if (cand.format === lastPickedItem.format) score += 6
      if (lastPickedItem.studio && cand.studio && cand.studio.toLowerCase() === lastPickedItem.studio.toLowerCase()) {
        score += 5
      }
    }
    score += Math.min(6, (likedOriginFreq.get(cand.origin) ?? 0) * 2)
    score += Math.min(4, (likedFormatFreq.get(cand.format) ?? 0) * 1.5)
    const ts = (cand as { trendingScore?: number }).trendingScore
    if (typeof ts === 'number' && ts > 0) score += Math.min(4, ts / 30)
    score += Math.max(0, 1.5 - idx * 0.01)
    if (score > bestScore) {
      bestScore = score
      best = cand
    }
  })
  return best
}

function findSportForLeague(leagueName: string): string | null {
  const low = leagueName.toLowerCase()
  for (const [sport, leagues] of Object.entries(ONBOARDING_LEAGUES_BY_SPORT)) {
    if (leagues.some((l) => l.toLowerCase() === low)) return sport
  }
  return null
}

function findLeaguesForTeam(teamName: string): string[] {
  const low = teamName.toLowerCase()
  const out: string[] = []
  for (const [league, teams] of Object.entries(ONBOARDING_TEAMS_BY_LEAGUE)) {
    if (teams.some((t) => t.toLowerCase() === low)) out.push(league)
  }
  return out
}

export function getAdaptiveLeaguesPool(selectedSports: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (l: string) => {
    const k = l.toLowerCase()
    if (seen.has(k)) return
    seen.add(k)
    out.push(l)
  }
  for (const sport of selectedSports) {
    for (const l of ONBOARDING_LEAGUES_BY_SPORT[sport] ?? []) push(l)
  }
  for (const l of ONBOARDING_LEAGUE_OPTIONS) push(l)
  return out
}

export function pickNextAdaptiveLeague(
  selectedSports: readonly string[],
  visible: readonly string[],
  selected: readonly string[],
  lastPicked?: string,
): string | null {
  const pool = getAdaptiveLeaguesPool(selectedSports)
  const blocked = new Set([...visible, ...selected].map((l) => l.toLowerCase()))
  const candidates = pool.filter((l) => !blocked.has(l.toLowerCase()))
  if (candidates.length === 0) return null

  const lastSport = lastPicked ? findSportForLeague(lastPicked) : null
  const sportSet = new Set(selectedSports.map((s) => s.toLowerCase()))
  let best = candidates[0]
  let bestScore = -1
  candidates.forEach((cand, idx) => {
    let score = 0
    const sp = findSportForLeague(cand)
    if (sp && lastSport && sp.toLowerCase() === lastSport.toLowerCase()) score += 20
    if (sp && sportSet.has(sp.toLowerCase())) score += 10
    score += Math.max(0, 2 - idx * 0.01)
    if (score > bestScore) {
      bestScore = score
      best = cand
    }
  })
  return best
}

export function getAdaptiveTeamsPool(
  selectedSports: readonly string[],
  selectedLeagues: readonly string[],
): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (t: string) => {
    const k = t.toLowerCase()
    if (seen.has(k)) return
    seen.add(k)
    out.push(t)
  }
  for (const league of selectedLeagues) {
    for (const t of ONBOARDING_TEAMS_BY_LEAGUE[league] ?? []) push(t)
  }
  for (const sport of selectedSports) {
    for (const league of ONBOARDING_LEAGUES_BY_SPORT[sport] ?? []) {
      for (const t of ONBOARDING_TEAMS_BY_LEAGUE[league] ?? []) push(t)
    }
  }
  for (const t of ONBOARDING_POPULAR_TEAMS) push(t)
  return out
}

export function pickNextAdaptiveTeam(
  selectedSports: readonly string[],
  selectedLeagues: readonly string[],
  visible: readonly string[],
  selected: readonly string[],
  lastPicked?: string,
): string | null {
  const pool = getAdaptiveTeamsPool(selectedSports, selectedLeagues)
  const blocked = new Set([...visible, ...selected].map((t) => t.toLowerCase()))
  const candidates = pool.filter((t) => !blocked.has(t.toLowerCase()))
  if (candidates.length === 0) return null

  const lastLeagues = new Set((lastPicked ? findLeaguesForTeam(lastPicked) : []).map((l) => l.toLowerCase()))
  const selLeagues = new Set(selectedLeagues.map((l) => l.toLowerCase()))
  const selSports = new Set(selectedSports.map((s) => s.toLowerCase()))

  let best = candidates[0]
  let bestScore = -1
  candidates.forEach((cand, idx) => {
    let score = 0
    const leagues = findLeaguesForTeam(cand)
    for (const l of leagues) {
      const low = l.toLowerCase()
      if (lastLeagues.has(low)) score += 24
      if (selLeagues.has(low)) score += 12
      const sp = findSportForLeague(l)
      if (sp && selSports.has(sp.toLowerCase())) score += 6
    }
    score += Math.max(0, 2 - idx * 0.01)
    if (score > bestScore) {
      bestScore = score
      best = cand
    }
  })
  return best
}

export interface AdaptiveChannelLike {
  id: string
  name: string
  category?: string
  groupTitle?: string
  nowPlaying?: string
  popularityScore?: number
}

export function buildAdaptiveChannelDeck<T extends AdaptiveChannelLike>(
  channels: readonly T[],
  opts: {
    enabledPages: readonly ConfigurablePageKey[]
    preferredSports: readonly string[]
    preferredGenres: readonly string[]
    region: Exclude<RegionCode, 'auto'>
    includeLocalContent: boolean
    maxDeck?: number
  },
): T[] {
  const maxDeck = opts.maxDeck ?? 120
  const wantSports = opts.enabledPages.includes('sports')
  const wantMovies = opts.enabledPages.includes('movies')
  const wantSeries = opts.enabledPages.includes('series')
  const sportTokens = opts.preferredSports.map((s) => s.toLowerCase())
  const genreTokens = opts.preferredGenres.map((g) => g.toLowerCase())

  const scored = channels.map((ch) => {
    const hay = `${ch.name} ${ch.category ?? ''} ${ch.groupTitle ?? ''} ${ch.nowPlaying ?? ''}`.toLowerCase()
    let score = (ch.popularityScore ?? 0) * 0.25
    if (opts.includeLocalContent && opts.region !== 'global' && isChannelLocalForRegion(ch, opts.region)) {
      score += 45
    }
    if (wantSports && /sport|sky\s*sport|tnt\s*sport|bein|espn|super\s*sport|dazn|nba|f1/.test(hay)) {
      score += 20
      for (const tok of sportTokens) {
        if (tok.length >= 3 && hay.includes(tok)) score += 25
      }
    }
    if ((wantMovies || wantSeries) && /movie|cinema|hbo|showtime|starz|film|drama|series|ent/.test(hay)) {
      score += 14
    }
    for (const g of genreTokens) {
      if (g.length >= 4 && hay.includes(g)) score += 10
    }
    return { ch, score }
  })
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, maxDeck).map((s) => s.ch)
}

export function pickNextAdaptiveChannel<T extends AdaptiveChannelLike>(
  deck: readonly T[],
  visibleIds: ReadonlySet<string>,
  selectedIds: ReadonlySet<string>,
  pinnedChannels: readonly T[],
  lastPicked?: T | null,
): T | null {
  const candidates = deck.filter((ch) => !visibleIds.has(ch.id) && !selectedIds.has(ch.id))
  if (candidates.length === 0) return null

  const lastCat = (lastPicked?.category ?? '').toLowerCase()
  const lastGroup = (lastPicked?.groupTitle ?? '').toLowerCase()
  const catFreq = new Map<string, number>()
  for (const ch of pinnedChannels) {
    const c = (ch.category ?? '').toLowerCase()
    if (c) catFreq.set(c, (catFreq.get(c) ?? 0) + 1)
  }

  let best = candidates[0]
  let bestScore = -1
  candidates.forEach((ch, idx) => {
    let score = 0
    const cat = (ch.category ?? '').toLowerCase()
    const grp = (ch.groupTitle ?? '').toLowerCase()
    if (lastCat && cat === lastCat) score += 18
    if (lastGroup && grp === lastGroup) score += 12
    score += Math.min(8, (catFreq.get(cat) ?? 0) * 3)
    score += Math.max(0, 2 - idx * 0.01)
    if (score > bestScore) {
      bestScore = score
      best = ch
    }
  })
  return best
}

/**
 * Selects region-appropriate local titles honoring the user's `region` and `includeLocalContent` settings.
 * Returns [] when local highlighting is turned off or region is `global`.
 */
export function selectRegionalItemsForUser<T extends ScorableTitle & { originCountry?: string }>(
  items: readonly T[],
  opts: {
    region: Exclude<RegionCode, 'auto'>
    includeLocalContent: boolean
    limit?: number
    excludeKeys?: ReadonlySet<string>
    profile?: TasteProfile | null
  },
): T[] {
  if (!opts.includeLocalContent || opts.region === 'global') return []
  const limit = opts.limit ?? 20
  const seen = new Set<string>()
  const matched: T[] = []
  for (const item of items) {
    if (!item?.id || seen.has(item.id)) continue
    if (!isItemLocalForRegion(item, opts.region)) continue
    const normTitle = item.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    const key = `${item.format || 'series'}:${normTitle}`
    if (opts.excludeKeys?.has(key) || (normTitle && opts.excludeKeys?.has(normTitle))) continue
    seen.add(item.id)
    matched.push(item)
  }
  const subRegionBoost = (item: T): number => {
    const hay = `${item.originCountry ?? ''} ${(item.genres ?? []).join(' ')} ${item.badge ?? ''} ${item.desc ?? ''}`.toLowerCase()
    if (opts.region === 'ke_ea' && /\b(?:ke|kenya|kenyan|nairobi|swahili|maisha\s*magic|east\s*africa)\b/.test(hay)) return 80
    if (opts.region === 'za' && /\b(?:za|south\s*africa|mzansi|sabc|m-?net|zulu|afrikaans)\b/.test(hay)) return 80
    if (opts.region === 'ng_wa' && /\b(?:ng|nigeria|nigerian|nollywood|lagos|ghana|yoruba|igbo)\b/.test(hay)) return 80
    return 0
  }
  matched.sort((a, b) => {
    const aPlay = a.provider === 'trakt_preview' ? 0 : 1
    const bPlay = b.provider === 'trakt_preview' ? 0 : 1
    if (bPlay !== aPlay) return bPlay - aPlay
    const aScore = subRegionBoost(a) + (a.trendingScore ?? 0) + (opts.profile ? computePersonalTasteBonus(a, opts.profile) * 0.25 : 0)
    const bScore = subRegionBoost(b) + (b.trendingScore ?? 0) + (opts.profile ? computePersonalTasteBonus(b, opts.profile) * 0.25 : 0)
    return bScore - aScore
  })
  return matched.slice(0, limit)
}
