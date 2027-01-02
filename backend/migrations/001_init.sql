CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  auth_provider TEXT NOT NULL DEFAULT 'otp',
  external_sub TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  trakt_username TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS media_items (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  normalized_title TEXT NOT NULL,
  type TEXT NOT NULL,
  category TEXT NOT NULL,
  format TEXT NOT NULL,
  origin TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'local',
  detail_url TEXT NOT NULL DEFAULT '',
  badge TEXT NOT NULL DEFAULT '',
  genres TEXT[] NOT NULL DEFAULT '{}',
  rating TEXT NOT NULL DEFAULT '',
  year INT NOT NULL DEFAULT 2024,
  seasons_count INT NOT NULL DEFAULT 1,
  episodes_count INT NOT NULL DEFAULT 1,
  duration TEXT NOT NULL DEFAULT '',
  studio TEXT NOT NULL DEFAULT '',
  quality TEXT NOT NULL DEFAULT 'HD',
  description TEXT NOT NULL DEFAULT '',
  poster_url TEXT NOT NULL DEFAULT '',
  backdrop_url TEXT NOT NULL DEFAULT '',
  ambient_color TEXT NOT NULL DEFAULT 'rgba(88, 108, 148, 0.28)',
  tmdb_id INT NOT NULL DEFAULT 0,
  trakt_id INT NOT NULL DEFAULT 0,
  anilist_id INT NOT NULL DEFAULT 0,
  mal_id INT NOT NULL DEFAULT 0,
  tvmaze_id INT NOT NULL DEFAULT 0,
  trending_score DOUBLE PRECISION NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_media_items_norm_title ON media_items (normalized_title);
CREATE INDEX IF NOT EXISTS idx_media_items_trending ON media_items (trending_score DESC, year DESC);

CREATE TABLE IF NOT EXISTS media_sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  media_item_id TEXT NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
  season INT NOT NULL DEFAULT 1,
  episode INT NOT NULL DEFAULT 1,
  episode_title TEXT NOT NULL DEFAULT '',
  source_type TEXT NOT NULL CHECK (source_type IN ('iframe', 'direct_url', 'hls', 'video')),
  url TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  quality TEXT NOT NULL DEFAULT 'HD',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_media_sources_unique_url
  ON media_sources (media_item_id, season, episode, url);

CREATE TABLE IF NOT EXISTS watch_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  media_item_id TEXT NOT NULL,
  media_source_id UUID REFERENCES media_sources(id) ON DELETE SET NULL,
  channel_id TEXT NOT NULL DEFAULT '',
  season INT NOT NULL DEFAULT 1,
  episode INT NOT NULL DEFAULT 1,
  progress_seconds INT NOT NULL DEFAULT 0,
  duration_seconds INT NOT NULL DEFAULT 0,
  progress_pct INT NOT NULL DEFAULT 0,
  completed BOOLEAN NOT NULL DEFAULT FALSE,
  watch_count INT NOT NULL DEFAULT 1,
  last_watched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, media_item_id, season, episode)
);

CREATE TABLE IF NOT EXISTS channel_watch_history (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL,
  watch_count INT NOT NULL DEFAULT 1,
  last_watched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, channel_id)
);

CREATE TABLE IF NOT EXISTS user_lists (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  media_item_id TEXT NOT NULL,
  list_type TEXT NOT NULL CHECK (list_type IN ('mylist', 'favorite')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, media_item_id, list_type)
);

ALTER TABLE user_lists ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE user_lists DROP CONSTRAINT IF EXISTS user_lists_media_item_id_fkey;
ALTER TABLE watch_history DROP CONSTRAINT IF EXISTS watch_history_media_item_id_fkey;

CREATE TABLE IF NOT EXISTS live_channels (
  id TEXT PRIMARY KEY,
  tvg_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  logo_url TEXT NOT NULL DEFAULT '',
  group_title TEXT NOT NULL DEFAULT 'General',
  language TEXT NOT NULL DEFAULT 'English',
  stream_url TEXT NOT NULL UNIQUE,
  is_alive BOOLEAN NOT NULL DEFAULT TRUE,
  latency_ms INT NOT NULL DEFAULT 0,
  playlist_file TEXT NOT NULL DEFAULT '',
  popularity_score INT NOT NULL DEFAULT 0,
  last_checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Incremental health tracking & auto-deactivation columns (idempotent)
ALTER TABLE live_channels ADD COLUMN IF NOT EXISTS admin_disabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE live_channels ADD COLUMN IF NOT EXISTS health_status TEXT NOT NULL DEFAULT 'online';
ALTER TABLE live_channels ADD COLUMN IF NOT EXISTS fail_count INT NOT NULL DEFAULT 0;
ALTER TABLE live_channels ADD COLUMN IF NOT EXISTS last_error TEXT NOT NULL DEFAULT '';
ALTER TABLE live_channels ADD COLUMN IF NOT EXISTS last_played_ok_at TIMESTAMPTZ;

ALTER TABLE media_items ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE media_items ADD COLUMN IF NOT EXISTS admin_disabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE media_items ADD COLUMN IF NOT EXISTS health_status TEXT NOT NULL DEFAULT 'online';
ALTER TABLE media_items ADD COLUMN IF NOT EXISTS fail_count INT NOT NULL DEFAULT 0;
ALTER TABLE media_items ADD COLUMN IF NOT EXISTS last_error TEXT NOT NULL DEFAULT '';
ALTER TABLE media_items ADD COLUMN IF NOT EXISTS last_checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE media_items ADD COLUMN IF NOT EXISTS last_played_ok_at TIMESTAMPTZ;

ALTER TABLE media_sources ADD COLUMN IF NOT EXISTS fail_count INT NOT NULL DEFAULT 0;
ALTER TABLE media_sources ADD COLUMN IF NOT EXISTS last_error TEXT NOT NULL DEFAULT '';
ALTER TABLE media_sources ADD COLUMN IF NOT EXISTS last_checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE TABLE IF NOT EXISTS epg_programs (
  id BIGSERIAL PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES live_channels(id) ON DELETE CASCADE,
  xmltv_channel_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  icon_url TEXT NOT NULL DEFAULT '',
  start_time TIMESTAMPTZ NOT NULL,
  end_time TIMESTAMPTZ NOT NULL,
  UNIQUE (channel_id, start_time)
);

CREATE INDEX IF NOT EXISTS idx_epg_programs_ch_time ON epg_programs (channel_id, start_time, end_time);

-- Freshness & Priority Tagging for Anime/Donghua & Catalog
ALTER TABLE media_items ADD COLUMN IF NOT EXISTS priority_tags TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE media_items ADD COLUMN IF NOT EXISTS latest_episode INT NOT NULL DEFAULT 0;
ALTER TABLE media_items ADD COLUMN IF NOT EXISTS latest_release_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_media_items_priority ON media_items (trending_score DESC, latest_release_at DESC NULLS LAST, updated_at DESC);

-- Runtime App Settings & Optional Trakt OAuth Token Storage
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS trakt_access_token TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS trakt_refresh_token TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS trakt_token_expires_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS trakt_connected_at TIMESTAMPTZ;

-- Trakt Cross-ID Bridge, Regional Tags, User Ratings & Recommendation Dismissals
ALTER TABLE media_items ADD COLUMN IF NOT EXISTS imdb_id TEXT NOT NULL DEFAULT '';
ALTER TABLE media_items ADD COLUMN IF NOT EXISTS tvdb_id INT NOT NULL DEFAULT 0;
ALTER TABLE media_items ADD COLUMN IF NOT EXISTS is_african BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE media_items ADD COLUMN IF NOT EXISTS is_local_origin BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE media_items ADD COLUMN IF NOT EXISTS is_netflix BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE media_items ADD COLUMN IF NOT EXISTS is_netflix_top_rated BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE media_items ADD COLUMN IF NOT EXISTS origin_country TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS user_ratings (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  media_item_id TEXT NOT NULL,
  rating INT NOT NULL CHECK (rating BETWEEN 1 AND 10),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, media_item_id)
);

CREATE TABLE IF NOT EXISTS user_dismissed_recs (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  media_item_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, media_item_id)
);

ALTER TABLE user_ratings DROP CONSTRAINT IF EXISTS user_ratings_media_item_id_fkey;
ALTER TABLE user_dismissed_recs DROP CONSTRAINT IF EXISTS user_dismissed_recs_media_item_id_fkey;

-- Per-Episode Health Tracking (Auto-Hide / Auto-Delete Missing & Broken Episodes)
CREATE TABLE IF NOT EXISTS episode_health (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  media_item_id TEXT NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
  season INT NOT NULL DEFAULT 1,
  episode INT NOT NULL DEFAULT 1,
  episode_title TEXT NOT NULL DEFAULT '',
  target TEXT NOT NULL DEFAULT '',
  is_hidden BOOLEAN NOT NULL DEFAULT FALSE,
  admin_disabled BOOLEAN NOT NULL DEFAULT FALSE,
  health_status TEXT NOT NULL DEFAULT 'online',
  fail_count INT NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  deleted_at TIMESTAMPTZ,
  last_checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_played_ok_at TIMESTAMPTZ,
  UNIQUE (media_item_id, season, episode)
);

CREATE INDEX IF NOT EXISTS idx_episode_health_status
  ON episode_health (is_hidden, admin_disabled, health_status, last_checked_at DESC);

-- Admin Backend Alerts (Missing/Hidden/Deleted Episodes & Offline Live TV Channels)
CREATE TABLE IF NOT EXISTS admin_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'warning',
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  media_item_id TEXT NOT NULL DEFAULT '',
  season INT NOT NULL DEFAULT 0,
  episode INT NOT NULL DEFAULT 0,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_notifications_unread
  ON admin_notifications (is_read ASC, created_at DESC);

-- Private Per-User BYO IPTV Sources (M3U / Xtream Codes, strictly isolated per user)
CREATE TABLE IF NOT EXISTS user_iptv_sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT 'My IPTV',
  source_kind TEXT NOT NULL DEFAULT 'm3u',
  m3u_url TEXT NOT NULL DEFAULT '',
  xtream_host TEXT NOT NULL DEFAULT '',
  xtream_username TEXT NOT NULL DEFAULT '',
  xtream_password TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_iptv_sources_user
  ON user_iptv_sources (user_id, created_at DESC);

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS invited_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS user_invites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  inviter_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  invited_email TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked')),
  accepted_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_invites_inviter
  ON user_invites (inviter_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_invites_email
  ON user_invites (LOWER(invited_email), created_at DESC);

CREATE TABLE IF NOT EXISTS tracked_channels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  canonical_key TEXT NOT NULL,
  part_group TEXT NOT NULL,
  channel_type TEXT NOT NULL DEFAULT 'linear',
  region TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT '',
  sport_category TEXT NOT NULL DEFAULT '',
  epg_id_hint TEXT NOT NULL DEFAULT '',
  logo_url TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  priority_rank INT NOT NULL DEFAULT 100,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tracked_channels_group ON tracked_channels (is_active, priority_rank ASC, part_group);

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS username TEXT NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower
  ON users (LOWER(username))
  WHERE username <> '';

CREATE TABLE IF NOT EXISTS shared_viu_accounts (
  normalized_username TEXT PRIMARY KEY,
  viu_username TEXT NOT NULL,
  viu_password TEXT NOT NULL,
  session_token TEXT NOT NULL DEFAULT '',
  updated_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_iptv_sources_viu_norm_user
  ON user_iptv_sources (LOWER(BTRIM(xtream_username)))
  WHERE source_kind = 'viu' AND is_active = TRUE;

INSERT INTO shared_viu_accounts (normalized_username, viu_username, viu_password, session_token, updated_at)
SELECT DISTINCT ON (LOWER(BTRIM(xtream_username)))
  LOWER(BTRIM(xtream_username)),
  BTRIM(xtream_username),
  xtream_password,
  m3u_url,
  updated_at
FROM user_iptv_sources
WHERE source_kind = 'viu'
  AND is_active = TRUE
  AND BTRIM(xtream_username) <> ''
ORDER BY LOWER(BTRIM(xtream_username)), updated_at DESC, created_at DESC
ON CONFLICT (normalized_username) DO NOTHING;

ALTER TABLE media_items
  ADD COLUMN IF NOT EXISTS release_date TEXT NOT NULL DEFAULT '';

ALTER TABLE media_items
  ADD COLUMN IF NOT EXISTS availability_status TEXT NOT NULL DEFAULT 'available';

ALTER TABLE media_items
  ADD COLUMN IF NOT EXISTS availability_checked_at TIMESTAMPTZ;

ALTER TABLE media_items
  ADD COLUMN IF NOT EXISTS availability_expired_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_media_items_availability
  ON media_items (availability_status, is_active, release_date);

CREATE TABLE IF NOT EXISTS cinehd_unavailable (
  tmdb_id INT NOT NULL,
  format TEXT NOT NULL,
  fail_count INT NOT NULL DEFAULT 1,
  last_reason TEXT NOT NULL DEFAULT '',
  last_failed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (tmdb_id, format)
);

CREATE INDEX IF NOT EXISTS idx_cinehd_unavailable_expires
  ON cinehd_unavailable (format, expires_at);

CREATE TABLE IF NOT EXISTS user_favorite_teams (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  team_key TEXT NOT NULL,
  team_name TEXT NOT NULL,
  team_logo TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, team_key)
);

CREATE TABLE IF NOT EXISTS user_match_reminders (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  fixture_id TEXT NOT NULL,
  match_title TEXT NOT NULL,
  competition TEXT NOT NULL DEFAULT '',
  home_team TEXT NOT NULL DEFAULT '',
  away_team TEXT NOT NULL DEFAULT '',
  channel_id TEXT NOT NULL DEFAULT '',
  channel_name TEXT NOT NULL DEFAULT '',
  kickoff_at TIMESTAMPTZ NOT NULL,
  email_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  notified_15m_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, fixture_id)
);

CREATE INDEX IF NOT EXISTS idx_user_match_reminders_due
  ON user_match_reminders (kickoff_at ASC)
  WHERE notified_15m_at IS NULL;

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  onboarding_completed BOOLEAN NOT NULL DEFAULT FALSE,
  onboarding_skipped BOOLEAN NOT NULL DEFAULT FALSE,
  prefs_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
