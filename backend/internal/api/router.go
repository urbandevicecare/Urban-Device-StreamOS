package api

import (
	"net/http"

	"streamflix-api/internal/auth"
)

func NewRouter(s *Server) http.Handler {
	mux := http.NewServeMux()

	// Health
	mux.HandleFunc("GET /api/v1/health", s.HandleHealth)

	// Auth & Profile
	mux.HandleFunc("POST /api/v1/auth/otp/request", s.HandleOTPRequest)
	mux.HandleFunc("POST /api/v1/auth/otp/verify", s.HandleOTPVerify)
	mux.HandleFunc("POST /api/v1/auth/supabase", s.HandleSupabaseAuth)
	mux.HandleFunc("GET /api/v1/auth/me", s.HandleAuthMe)
	mux.HandleFunc("POST /api/v1/auth/logout", s.HandleLogout)
	mux.Handle("PATCH /api/v1/profile", auth.RequireAuth(http.HandlerFunc(s.HandleProfileUpdate)))
	mux.Handle("GET /api/v1/user/preferences", auth.RequireAuth(http.HandlerFunc(s.HandleGetUserPreferences)))
	mux.Handle("PUT /api/v1/user/preferences", auth.RequireApproved(http.HandlerFunc(s.HandleSaveUserPreferences)))
	mux.Handle("GET /api/v1/invites", auth.RequireAuth(http.HandlerFunc(s.HandleListInvites)))
	mux.Handle("POST /api/v1/invites", auth.RequireApproved(http.HandlerFunc(s.HandleCreateInvite)))
	mux.Handle("DELETE /api/v1/invites/{id}", auth.RequireAuth(http.HandlerFunc(s.HandleDeleteInvite)))
	mux.HandleFunc("GET /api/v1/invites/validate", s.HandleValidateInvite)

	// Catalog & Playable Sources
	mux.HandleFunc("GET /api/v1/catalog", s.HandleCatalog)
	mux.HandleFunc("GET /api/v1/catalog/curated", s.HandleCuratedCatalog)
	mux.HandleFunc("GET /api/v1/trakt/trending", s.HandleTraktTrendingPreview)
	mux.HandleFunc("GET /api/v1/catalog/{id}", s.HandleCatalogDetail)

	// Ported AnimeCatalogEngine (AnimeHeaven + LuciferDonghua)
	mux.HandleFunc("GET /api/v1/anime/catalog", s.HandleAnimeCatalog)
	mux.HandleFunc("GET /api/v1/anime/search", s.HandleAnimeSearch)
	mux.HandleFunc("GET /api/v1/anime/details", s.HandleAnimeDetails)
	mux.HandleFunc("GET /api/v1/anime/stream", s.HandleAnimeStream)
	mux.HandleFunc("GET /api/v1/anime/skip-times", s.HandleAnimeSkipTimes)
	mux.HandleFunc("GET /api/v1/free-streams/sources", s.HandleFreeStreamSources)
	mux.HandleFunc("GET /api/v1/free-streams/season", s.HandleFreeStreamSeason)
	mux.HandleFunc("GET /api/v1/free-streams/search", s.HandleFreeStreamSearch)
	mux.HandleFunc("GET /api/v1/free-streams/discover", s.HandleFreeStreamDiscover)
	mux.HandleFunc("GET /api/v1/media/episode-info", s.HandleMediaEpisodeInfo)
	mux.HandleFunc("GET /api/v1/stream/proxy", s.HandleStreamProxy)
	mux.HandleFunc("GET /api/v1/image/proxy", s.HandleImageProxy)
	mux.HandleFunc("POST /api/v1/stream/abr/start", s.HandleABRStart)
	mux.HandleFunc("GET /api/v1/stream/abr/{sessionId}/{file...}", s.HandleABRServeFile)

	// Private Per-User IPTV & Viu (BYO M3U / Xtream / SkyCast / Viu, strictly isolated per account)
	mux.Handle("GET /api/v1/user/iptv/sources", auth.RequireAuth(http.HandlerFunc(s.HandleListUserIPTVSources)))
	mux.Handle("POST /api/v1/user/iptv/sources", auth.RequireAuth(http.HandlerFunc(s.HandleAddUserIPTVSource)))
	mux.Handle("PATCH /api/v1/user/iptv/sources/{id}/password", auth.RequireAuth(http.HandlerFunc(s.HandleUpdateUserViuPassword)))
	mux.Handle("DELETE /api/v1/user/iptv/sources/{id}", auth.RequireAuth(http.HandlerFunc(s.HandleDeleteUserIPTVSource)))
	mux.Handle("GET /api/v1/user/iptv/playlist", auth.RequireAuth(http.HandlerFunc(s.HandleGetUserIPTVPlaylist)))
	mux.Handle("GET /api/v1/user/iptv/epg", auth.RequireAuth(http.HandlerFunc(s.HandleGetUserIPTVEPG)))
	mux.Handle("GET /api/v1/user/iptv/search", auth.RequireAuth(http.HandlerFunc(s.HandleUserIPTVSearch)))
	mux.Handle("POST /api/v1/user/iptv/resolve-titles", auth.RequireAuth(http.HandlerFunc(s.HandleUserIPTVResolveTitles)))
	mux.HandleFunc("GET /api/v1/user/iptv/stream", s.HandleUserIPTVStream)
	mux.Handle("GET /api/v1/user/viu/play", auth.RequireAuth(http.HandlerFunc(s.HandleViuPlayResolve)))
	mux.Handle("GET /api/v1/user/viu/seasons/{code}", auth.RequireAuth(http.HandlerFunc(s.HandleViuSeriesSeasons)))
	mux.Handle("GET /api/v1/user/xtream/series/play", auth.RequireAuth(http.HandlerFunc(s.HandleXtreamSeriesPlayResolve)))
	mux.HandleFunc("GET /api/v1/subtitles", s.HandleGetSubtitles)
	mux.HandleFunc("GET /api/v1/subtitles/vtt", s.HandleSubtitleVTTProxy)

	// Watch History, Lists & Recommendations
	mux.Handle("POST /api/v1/history/progress", auth.RequireApproved(http.HandlerFunc(s.HandleHistoryProgress)))
	mux.Handle("GET /api/v1/history/continue", auth.RequireAuth(http.HandlerFunc(s.HandleHistoryContinue)))
	mux.Handle("GET /api/v1/history/show/{mediaId}", auth.RequireAuth(http.HandlerFunc(s.HandleShowProgress)))
	mux.Handle("POST /api/v1/history/episode-watched", auth.RequireApproved(http.HandlerFunc(s.HandleSetEpisodeWatched)))
	mux.Handle("DELETE /api/v1/history/{mediaId}", auth.RequireAuth(http.HandlerFunc(s.HandleHistoryDelete)))
	mux.Handle("GET /api/v1/lists", auth.RequireAuth(http.HandlerFunc(s.HandleListsGet)))
	mux.Handle("POST /api/v1/lists/toggle", auth.RequireAuth(http.HandlerFunc(s.HandleListsToggle)))
	mux.Handle("GET /api/v1/ratings/{mediaId}", auth.RequireAuth(http.HandlerFunc(s.HandleGetRating)))
	mux.Handle("POST /api/v1/ratings", auth.RequireAuth(http.HandlerFunc(s.HandleSetRating)))
	mux.HandleFunc("GET /api/v1/recommendations", s.HandleRecommendations)
	mux.Handle("POST /api/v1/recommendations/dismiss", auth.RequireAuth(http.HandlerFunc(s.HandleDismissRecommendation)))

	// Optional Trakt OAuth (PKCE + Device Flow), Sync & Profile (requires approved user)
	mux.Handle("POST /api/v1/trakt/oauth/start", auth.RequireApproved(http.HandlerFunc(s.HandleTraktOAuthStart)))
	mux.Handle("POST /api/v1/trakt/oauth/exchange", auth.RequireApproved(http.HandlerFunc(s.HandleTraktOAuthExchange)))
	mux.Handle("POST /api/v1/trakt/device/code", auth.RequireApproved(http.HandlerFunc(s.HandleTraktDeviceCode)))
	mux.Handle("POST /api/v1/trakt/device/poll", auth.RequireApproved(http.HandlerFunc(s.HandleTraktDevicePoll)))
	mux.Handle("POST /api/v1/trakt/disconnect", auth.RequireApproved(http.HandlerFunc(s.HandleTraktDisconnect)))
	mux.Handle("POST /api/v1/trakt/sync", auth.RequireApproved(http.HandlerFunc(s.HandleTraktSyncNow)))
	mux.Handle("POST /api/v1/trakt/scrobble", auth.RequireApproved(http.HandlerFunc(s.HandleTraktScrobble)))
	mux.Handle("GET /api/v1/trakt/profile", auth.RequireApproved(http.HandlerFunc(s.HandleTraktProfile)))
	mux.Handle("GET /api/v1/trakt/lists", auth.RequireApproved(http.HandlerFunc(s.HandleTraktCustomLists)))

	// Live TV, Sports Replays/Highlights & Playback Health Detector
	mux.HandleFunc("GET /api/v1/livetv/channels", s.HandleLiveTVChannels)
	mux.HandleFunc("GET /api/v1/livetv/epg", s.HandleLiveTVEPG)
	mux.HandleFunc("GET /api/v1/livetv/popular-upcoming", s.HandleLiveTVPopularUpcoming)
	mux.HandleFunc("GET /api/v1/livetv/program-meta", s.HandleLiveTVProgramMeta)
	mux.HandleFunc("GET /api/v1/sports/replays", s.HandleSportsReplays)
	mux.HandleFunc("GET /api/v1/sports/replays/stream", s.HandleSportsReplayStream)
	mux.HandleFunc("GET /api/v1/sports/highlights", s.HandleSportsHighlights)
	mux.HandleFunc("GET /api/v1/sports/highlights/stream", s.HandleSportsHighlightStream)
	mux.HandleFunc("GET /api/v1/sports/proxy", s.HandleSportsProxy)
	mux.Handle("GET /api/v1/sports/preferences", auth.RequireAuth(http.HandlerFunc(s.HandleGetSportsPreferences)))
	mux.Handle("POST /api/v1/sports/favorite-teams/toggle", auth.RequireAuth(http.HandlerFunc(s.HandleToggleFavoriteTeam)))
	mux.Handle("POST /api/v1/sports/reminders/toggle", auth.RequireAuth(http.HandlerFunc(s.HandleToggleMatchReminder)))
	mux.HandleFunc("GET /api/v1/tv-launcher/trending", s.HandleTvLauncherTrending)
	mux.HandleFunc("POST /api/v1/health/playback", s.HandleReportPlaybackHealth)

	// Master Admin Only & Signed Email Quick-Approve
	mux.HandleFunc("GET /api/v1/admin/users/quick-approve", s.HandleAdminQuickApprove)
	mux.HandleFunc("POST /api/v1/admin/users/quick-approve", s.HandleAdminQuickApprove)
	mux.Handle("GET /api/v1/admin/users", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminListUsers)))
	mux.Handle("PATCH /api/v1/admin/users/{id}", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminUpdateUser)))
	mux.Handle("DELETE /api/v1/admin/users/{id}", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminDeleteUser)))
	mux.Handle("POST /api/v1/admin/media", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminUpsertMedia)))
	mux.Handle("GET /api/v1/admin/media/health", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminListMediaHealth)))
	mux.Handle("PATCH /api/v1/admin/media/{id}", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminUpdateMediaHealth)))
	mux.Handle("DELETE /api/v1/admin/media/{id}", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminDeleteMedia)))
	mux.Handle("POST /api/v1/admin/media/purge-offline", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminPurgeOfflineMedia)))
	mux.Handle("GET /api/v1/admin/episodes/health", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminListEpisodeHealth)))
	mux.Handle("PATCH /api/v1/admin/episodes/{id}", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminUpdateEpisodeHealth)))
	mux.Handle("DELETE /api/v1/admin/episodes/{id}", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminDeleteEpisodeHealth)))
	mux.Handle("POST /api/v1/admin/episodes/verify", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminVerifyEpisodes)))
	mux.Handle("POST /api/v1/admin/episodes/purge-offline", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminPurgeOfflineEpisodes)))
	mux.Handle("GET /api/v1/admin/notifications", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminListNotifications)))
	mux.Handle("POST /api/v1/admin/notifications/read", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminMarkNotificationsRead)))
	mux.Handle("POST /api/v1/admin/sources", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminAddSource)))
	mux.Handle("DELETE /api/v1/admin/sources/{id}", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminDeleteSource)))
	mux.Handle("GET /api/v1/admin/channels", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminListChannels)))
	mux.Handle("PATCH /api/v1/admin/channels/{id}", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminUpdateChannel)))
	mux.Handle("POST /api/v1/admin/channels/{id}/probe", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminProbeChannel)))
	mux.Handle("DELETE /api/v1/admin/channels/{id}", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminDeleteChannel)))
	mux.Handle("POST /api/v1/admin/channels/verify-all", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminVerifyAllChannels)))
	mux.Handle("POST /api/v1/admin/channels/purge-offline", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminPurgeOfflineChannels)))
	mux.Handle("GET /api/v1/admin/tracked-channels", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminListTrackedChannels)))
	mux.Handle("POST /api/v1/admin/tracked-channels", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminUpsertTrackedChannel)))
	mux.Handle("DELETE /api/v1/admin/tracked-channels/{id}", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminDeleteTrackedChannel)))
	mux.Handle("POST /api/v1/admin/sync/trending", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminSyncTrending)))
	mux.Handle("POST /api/v1/admin/sync/anime", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminSyncAnime)))
	mux.Handle("POST /api/v1/admin/sync/iptv", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminSyncIPTV)))
	mux.Handle("POST /api/v1/admin/sync/epg", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminSyncEPG)))
	mux.Handle("GET /api/v1/admin/epg/audit", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminAuditEPG)))
	mux.Handle("POST /api/v1/admin/sync/sports", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminSyncSports)))
	mux.Handle("POST /api/v1/admin/catalog/verify-all", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminVerifyCatalogAll)))
	mux.Handle("POST /api/v1/admin/catalog/check-upcoming", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminCheckUpcomingAvailability)))
	mux.Handle("GET /api/v1/admin/settings/trakt", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminGetTraktSettings)))
	mux.Handle("PUT /api/v1/admin/settings/trakt", auth.RequireAdmin(http.HandlerFunc(s.HandleAdminSaveTraktSettings)))

	handler := auth.CORS(s.Cfg.AllowedOrigins)(
		auth.OptionalAuth(s.Cfg.JWTSecret)(
			auth.CSRFProtect(mux),
		),
	)
	return handler
}
