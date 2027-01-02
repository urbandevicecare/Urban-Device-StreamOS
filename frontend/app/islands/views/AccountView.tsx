import { useEffect, useState } from 'hono/jsx'
import {
  ApiClient,
  type AdminChannelDTO,
  type AdminChannelSummary,
  type AdminEpisodeHealthDTO,
  type AdminMediaHealthDTO,
  type AdminNotificationDTO,
  type ApiMediaItem,
  type AuthUser,
  type TraktAdminSettings,
  type TraktDeviceCodeResponse,
  type TraktProfileResponse,
  type UserIPTVSourceDTO,
  type UserInviteDTO,
} from '../../data/apiClient'
import { formatLinkedViuAccount, upsertUserIPTVSource } from '../../data/viuShared'
import {
  loadPreferredStreamQuality,
  savePreferredStreamQuality,
  STREAM_QUALITY_OPTIONS,
  type StreamQualityPreference,
} from '../../data/qualityPreference'
import {
  loadHomeSectionPrefs,
  saveHomeSectionPrefs,
  type HomeSectionPrefs,
} from '../../data/shelfBuilder'
import { isTvEnvironment } from '../../data/tvEnv'
import {
  ALL_CONFIGURABLE_PAGES,
  defaultUserPreferences,
  getRegionLabel,
  ONBOARDING_PAGE_OPTIONS,
  REGION_OPTIONS,
  resolveEffectiveRegion,
  type ConfigurablePageKey,
  type UserOnboardingPreferences,
} from '../../data/userPreferences'

interface AccountViewProps {
  user: AuthUser | null
  supabaseEnabled: boolean
  supabaseUrl?: string
  traktEnabled?: boolean
  traktOAuthEnabled?: boolean
  catalog: ApiMediaItem[]
  topGenres: string[]
  loginPrompt?: string
  userPrefs?: UserOnboardingPreferences | null
  onUpdateUserPrefs?: (next: UserOnboardingPreferences) => void | Promise<void>
  onOpenSetupWizard?: () => void
  onAuthChange: (user: AuthUser | null) => void
  onTraktConfigChange?: () => void
  onCatalogRefresh: () => Promise<void>
}

export default function AccountView({
  user,
  supabaseEnabled,
  supabaseUrl,
  traktEnabled = false,
  traktOAuthEnabled = false,
  catalog,
  topGenres,
  loginPrompt,
  userPrefs,
  onUpdateUserPrefs,
  onOpenSetupWizard,
  onAuthChange,
  onTraktConfigChange,
  onCatalogRefresh,
}: AccountViewProps) {
  const [email, setEmail] = useState('')
  const [otpSent, setOtpSent] = useState(false)
  const [devCode, setDevCode] = useState('')
  const [code, setCode] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [authMsg, setAuthMsg] = useState('')
  const [busy, setBusy] = useState(false)

  // Profile fields
  const [profName, setProfName] = useState(user?.displayName ?? '')
  const [profUsername, setProfUsername] = useState(user?.username ?? '')
  const [profTrakt, setProfTrakt] = useState(user?.traktUsername ?? '')

  // Master Admin state (strictly disabled on TV APK / TV browsers)
  const isTvUi = isTvEnvironment()
  const isAdmin = Boolean(!isTvUi && user && user.role === 'admin' && user.status === 'approved')
  const [adminUsers, setAdminUsers] = useState<AuthUser[]>([])
  const [adminStatusMsg, setAdminStatusMsg] = useState('')
  const [selectedMediaId, setSelectedMediaId] = useState(catalog[0]?.id ?? 'berserk')
  const [sourceType, setSourceType] = useState<'iframe' | 'hls' | 'direct_url'>('iframe')
  const [sourceUrl, setSourceUrl] = useState('')
  const [sourceLabel, setSourceLabel] = useState('Primary Stream')
  const [newMediaTitle, setNewMediaTitle] = useState('')
  const [newMediaCategory, setNewMediaCategory] = useState<'movies' | 'series' | 'anime'>('movies')

  // Live TV, Episode & Video Health Trackers (Master Admin only)
  const [adminChannels, setAdminChannels] = useState<AdminChannelDTO[]>([])
  const [channelSummary, setChannelSummary] = useState<AdminChannelSummary>({ total: 0, online: 0, offline: 0, disabled: 0 })
  const [channelFilter, setChannelFilter] = useState<'all' | 'online' | 'offline'>('all')
  const [channelSearch, setChannelSearch] = useState('')
  const [adminMediaHealth, setAdminMediaHealth] = useState<AdminMediaHealthDTO[]>([])
  const [mediaFilter, setMediaFilter] = useState<'offline' | 'all'>('offline')
  const [adminEpisodeHealth, setAdminEpisodeHealth] = useState<AdminEpisodeHealthDTO[]>([])
  const [epFilter, setEpFilter] = useState<'offline' | 'all'>('offline')
  const [adminNotifications, setAdminNotifications] = useState<AdminNotificationDTO[]>([])
  const [unreadNotifCount, setUnreadNotifCount] = useState(0)

  // Optional Trakt Integration State
  const [traktDevice, setTraktDevice] = useState<TraktDeviceCodeResponse | null>(null)
  const [traktProfile, setTraktProfile] = useState<TraktProfileResponse | null>(null)
  const [traktSettings, setTraktSettings] = useState<TraktAdminSettings | null>(null)
  const [traktCidInput, setTraktCidInput] = useState('')
  const [traktSecInput, setTraktSecInput] = useState('')
  const [traktCuratedInput, setTraktCuratedInput] = useState('')
  const [traktTestConn, setTraktTestConn] = useState(true)

  // Private per-user BYO IPTV (M3U / Xtream Codes)
  const [iptvSources, setIptvSources] = useState<UserIPTVSourceDTO[]>([])
  const [iptvKind, setIptvKind] = useState<'xtream' | 'm3u' | 'viu'>('xtream')
  const [iptvLabel, setIptvLabel] = useState('')
  const [iptvM3uUrl, setIptvM3uUrl] = useState('')
  const [iptvHost, setIptvHost] = useState('')
  const [iptvUser, setIptvUser] = useState('')
  const [iptvPass, setIptvPass] = useState('')
  const [iptvMsg, setIptvMsg] = useState('')
  const [editingViuId, setEditingViuId] = useState<string | null>(null)
  const [editingViuPassword, setEditingViuPassword] = useState('')

  // Categorized navigation tabs for Account, Connections, Invites, and Admin Console
  const [activeSection, setActiveSection] = useState<'profile' | 'connections' | 'invites' | 'admin'>('profile')
  const [adminTab, setAdminTab] = useState<'users' | 'catalog' | 'health'>('users')
  const [healthTab, setHealthTab] = useState<'channels' | 'videos' | 'episodes'>('channels')
  const [preferredQuality, setPreferredQuality] = useState<StreamQualityPreference>(() => loadPreferredStreamQuality())
  const [homePrefs, setHomePrefs] = useState<HomeSectionPrefs>(() => loadHomeSectionPrefs())
  const [adminCatalogSearch, setAdminCatalogSearch] = useState('')

  // Private email-tied invite system (7-day expiry)
  const [inviteToken, setInviteToken] = useState('')
  const [inviteInfo, setInviteInfo] = useState<{ valid: boolean; invitedEmail?: string; inviterName?: string; expiresAt?: string; reason?: string } | null>(null)
  const [invitesList, setInvitesList] = useState<UserInviteDTO[]>([])
  const [inviteEmailInput, setInviteEmailInput] = useState('')
  const [inviteMsg, setInviteMsg] = useState('')
  const [copiedInviteId, setCopiedInviteId] = useState('')

  useEffect(() => {
    setProfName(user?.displayName ?? '')
    setProfUsername(user?.username ?? '')
    setProfTrakt(user?.traktUsername ?? '')
  }, [user?.id, user?.username, user?.displayName, user?.traktUsername])

  const loadAdminUsers = async () => {
    if (!isAdmin) return
    try {
      const res = await ApiClient.adminListUsers()
      setAdminUsers(res.users ?? [])
    } catch {
      // Ignore if unauthorized
    }
  }

  const loadHealthTrackers = async () => {
    if (!isAdmin) return
    try {
      const [chRes, medRes, epRes, notifRes] = await Promise.all([
        ApiClient.adminListChannels(),
        ApiClient.adminListMediaHealth(),
        ApiClient.adminListEpisodeHealth(),
        ApiClient.adminListNotifications(),
      ])
      setAdminChannels(chRes.channels ?? [])
      if (chRes.summary) setChannelSummary(chRes.summary)
      setAdminMediaHealth(medRes.items ?? [])
      setAdminEpisodeHealth(epRes.episodes ?? [])
      setAdminNotifications(notifRes.notifications ?? [])
      setUnreadNotifCount(notifRes.unreadCount ?? 0)
    } catch {
      // Ignore if unauthorized
    }
  }

  const loadTraktProfile = async () => {
    if (!user || user.status !== 'approved' || !user.traktConnected) {
      setTraktProfile(null)
      return
    }
    try {
      const res = await ApiClient.traktGetProfile()
      setTraktProfile(res)
    } catch {
      // Ignore if offline or unconfigured
    }
  }

  const loadAdminTraktSettings = async () => {
    if (!isAdmin) return
    try {
      const res = await ApiClient.adminGetTraktSettings()
      setTraktSettings(res)
      setTraktCuratedInput(res.curatedList ?? '')
    } catch {
      // Ignore if unauthorized
    }
  }

  useEffect(() => {
    if (isAdmin) {
      void loadAdminUsers()
      void loadHealthTrackers()
      void loadAdminTraktSettings()
    }
  }, [isAdmin])

  useEffect(() => {
    if (user?.status === 'approved' && user.traktConnected && (traktEnabled || traktOAuthEnabled)) {
      void loadTraktProfile()
    } else {
      setTraktProfile(null)
    }
    if (user && user.status !== 'rejected') {
      void ApiClient.getUserIPTVSources()
        .then((res) => {
          if (res.ok && Array.isArray(res.sources)) setIptvSources(res.sources)
        })
        .catch(() => {})
      void ApiClient.listInvites(isAdmin)
        .then((res) => {
          if (res.ok && Array.isArray(res.invites)) setInvitesList(res.invites)
        })
        .catch(() => {})
    } else {
      setIptvSources([])
      setInvitesList([])
    }
  }, [user?.id, user?.status, user?.traktConnected, traktEnabled, traktOAuthEnabled, isAdmin])

  useEffect(() => {
    if (user || typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    const tok = (params.get('invite') || '').trim()
    if (!tok) return
    setInviteToken(tok)
    try {
      window.sessionStorage.setItem('streamos_pending_invite', tok)
    } catch {
      // Ignore storage error
    }
    void ApiClient.validateInvite(tok)
      .then((res) => {
        setInviteInfo(res)
        if (res.valid && res.invitedEmail) {
          setEmail(res.invitedEmail)
        }
      })
      .catch(() => {})
  }, [user?.id])

  useEffect(() => {
    if (user?.status !== 'approved') return
    const params = new URLSearchParams(window.location.search)
    const oauthCode = params.get('code')
    const oauthState = params.get('state')
    if (!oauthCode || !oauthState) return

    window.history.replaceState({}, '', window.location.pathname)
    setActiveSection('connections')
    setBusy(true)
    setAuthMsg('Completing Trakt.tv authorization…')
    void ApiClient.traktExchangeOAuth(oauthCode, oauthState)
      .then(async (res) => {
        setAuthMsg(
          res.traktUsername ? `Connected Trakt.tv as @${res.traktUsername}! Syncing watchlist & history…` : 'Connected Trakt.tv!',
        )
        onTraktConfigChange?.()
        await Promise.all([loadTraktProfile(), onCatalogRefresh()])
      })
      .catch((err) => {
        setAuthMsg(err instanceof Error ? err.message : 'Unable to complete Trakt connection')
      })
      .finally(() => {
        setBusy(false)
      })
  }, [user?.id, user?.status])

  useEffect(() => {
    const devCode = traktDevice?.device_code
    if (!devCode) return
    const ms = Math.max(3, traktDevice.interval || 5) * 1000
    const timer = window.setInterval(() => {
      void ApiClient.traktPollDeviceAuth(devCode)
        .then(async (res) => {
          if (res.status === 'connected') {
            setTraktDevice(null)
            setAuthMsg(
              res.traktUsername ? `Connected Trakt.tv as @${res.traktUsername}! Syncing watchlist & history…` : 'Connected Trakt.tv!',
            )
            onTraktConfigChange?.()
            await Promise.all([loadTraktProfile(), onCatalogRefresh()])
          } else if (res.status === 'expired' || res.status === 'denied' || res.status === 'invalid' || res.status === 'already_used') {
            setTraktDevice(null)
            setAuthMsg(`Trakt device authorization ${res.status}.`)
          }
        })
        .catch(() => {})
    }, ms)
    return () => window.clearInterval(timer)
  }, [traktDevice?.device_code])

  const handleRequestOTP = async (e: Event) => {
    e.preventDefault()
    if (!email.trim()) return
    setBusy(true)
    setAuthMsg('')
    try {
      const res = await ApiClient.requestOTP(email.trim())
      setOtpSent(true)
      if (res.devCode) {
        setDevCode(res.devCode)
        setCode(res.devCode)
      }
      setAuthMsg('Enter the 6-digit login code sent to your email.')
    } catch (err) {
      setAuthMsg(err instanceof Error ? err.message : 'Failed to request code')
    } finally {
      setBusy(false)
    }
  }

  const handleVerifyOTP = async (e: Event) => {
    e.preventDefault()
    if (!email.trim() || !code.trim()) return
    setBusy(true)
    setAuthMsg('')
    try {
      const res = await ApiClient.verifyOTP(email.trim(), code.trim(), displayName.trim(), inviteToken || undefined)
      try {
        window.sessionStorage.removeItem('streamos_pending_invite')
      } catch {
        // Ignore storage error
      }
      onAuthChange(res.user)
      setOtpSent(false)
      setCode('')
      setDevCode('')
      setAuthMsg('')
    } catch (err) {
      setAuthMsg(err instanceof Error ? err.message : 'Invalid code')
    } finally {
      setBusy(false)
    }
  }

  const handleLogout = async () => {
    setBusy(true)
    try {
      await ApiClient.logout()
      onAuthChange(null)
    } finally {
      setBusy(false)
    }
  }

  const handleSaveProfile = async (e: Event) => {
    e.preventDefault()
    setBusy(true)
    setAuthMsg('')
    try {
      const res = await ApiClient.updateProfile(profName, profTrakt, profUsername)
      onAuthChange(res.user)
      setAuthMsg('Profile updated.')
    } catch (err) {
      setAuthMsg(err instanceof Error ? err.message : 'Update failed')
    } finally {
      setBusy(false)
    }
  }

  const handleSocialLogin = async (provider: 'google' | 'github') => {
    if (!supabaseUrl) return
    const cleanBase = supabaseUrl.replace(/\/(?:rest|auth|storage)\/v1\/?$/i, '').replace(/\/+$/, '')
    if (inviteToken) {
      try {
        window.sessionStorage.setItem('streamos_pending_invite', inviteToken)
      } catch {
        // Ignore storage error
      }
    }
    setBusy(true)
    setAuthMsg('')
    try {
      const ctrl = new AbortController()
      const timer = window.setTimeout(() => ctrl.abort(), 3500)
      try {
        await fetch(`${cleanBase}/auth/v1/health`, {
          mode: 'no-cors',
          cache: 'no-store',
          signal: ctrl.signal,
        })
      } finally {
        window.clearTimeout(timer)
      }
    } catch {
      setBusy(false)
      setAuthMsg('Google Sign-In is temporarily unavailable (auth project offline/paused). Please sign in with Email & Password or unpause the Supabase project.')
      return
    }
    setBusy(false)
    const redirectTo = encodeURIComponent(`${window.location.origin}/account`)
    window.location.href = `${cleanBase}/auth/v1/authorize?provider=${provider}&redirect_to=${redirectTo}`
  }

  const handleCreateInvite = async (e: Event) => {
    e.preventDefault()
    const target = inviteEmailInput.trim()
    if (!target) return
    setBusy(true)
    setInviteMsg('')
    try {
      const res = await ApiClient.createInvite(target)
      setInvitesList((prev) => [res.invite, ...prev])
      setInviteEmailInput('')
      setInviteMsg(`7-day private invite created for ${res.invite.invitedEmail}.`)
    } catch (err) {
      setInviteMsg(err instanceof Error ? err.message : 'Unable to create invite')
    } finally {
      setBusy(false)
    }
  }

  const handleRevokeInvite = async (id: string) => {
    setBusy(true)
    setInviteMsg('')
    try {
      await ApiClient.deleteInvite(id)
      setInvitesList((prev) => prev.filter((x) => x.id !== id))
      setInviteMsg('Invite removed.')
    } catch (err) {
      setInviteMsg(err instanceof Error ? err.message : 'Failed to revoke invite')
    } finally {
      setBusy(false)
    }
  }

  const handleCopyInviteLink = async (inv: UserInviteDTO) => {
    try {
      await navigator.clipboard.writeText(inv.inviteUrl)
      setCopiedInviteId(inv.id)
      window.setTimeout(() => setCopiedInviteId(''), 2000)
    } catch {
      setInviteMsg(`Invite Link: ${inv.inviteUrl}`)
    }
  }

  const handleApproveUser = async (id: string, status: 'approved' | 'rejected') => {
    try {
      await ApiClient.adminUpdateUser(id, status)
      await loadAdminUsers()
      setAdminStatusMsg(`User ${status}.`)
    } catch (err) {
      setAdminStatusMsg(err instanceof Error ? err.message : 'Action failed')
    }
  }

  const handleDeleteUser = async (id: string) => {
    try {
      await ApiClient.adminDeleteUser(id)
      await loadAdminUsers()
      setAdminStatusMsg('User deleted.')
    } catch (err) {
      setAdminStatusMsg(err instanceof Error ? err.message : 'Delete failed')
    }
  }

  const handleAddSource = async (e: Event) => {
    e.preventDefault()
    if (!sourceUrl.trim()) return
    setBusy(true)
    setAdminStatusMsg('')
    try {
      await ApiClient.adminAddSource({
        mediaItemId: selectedMediaId,
        sourceType,
        url: sourceUrl.trim(),
        label: sourceLabel.trim() || 'Stream',
      })
      setSourceUrl('')
      await onCatalogRefresh()
      setAdminStatusMsg('Source link added & catalog updated.')
    } catch (err) {
      setAdminStatusMsg(err instanceof Error ? err.message : 'Failed to add source')
    } finally {
      setBusy(false)
    }
  }

  const handleCreateTitle = async (e: Event) => {
    e.preventDefault()
    if (!newMediaTitle.trim()) return
    setBusy(true)
    setAdminStatusMsg('')
    try {
      const res = await ApiClient.adminUpsertMedia({
        title: newMediaTitle.trim(),
        type: newMediaCategory === 'movies' ? 'Movie' : newMediaCategory === 'anime' ? 'Anime' : 'Series',
        category: newMediaCategory,
        format: newMediaCategory === 'movies' ? 'movie' : 'series',
        origin: newMediaCategory === 'anime' ? 'anime' : 'real',
        genres: [newMediaCategory === 'anime' ? 'Action' : 'Drama'],
        year: 2025,
      })
      setNewMediaTitle('')
      setSelectedMediaId(res.id)
      await onCatalogRefresh()
      setAdminStatusMsg(`Created "${res.id}". Now attach a playable source link below.`)
    } catch (err) {
      setAdminStatusMsg(err instanceof Error ? err.message : 'Failed to create title')
    } finally {
      setBusy(false)
    }
  }

  const runSync = async (kind: 'trending' | 'anime' | 'iptv' | 'epg') => {
    setBusy(true)
    setAdminStatusMsg(`Running ${kind} sync...`)
    try {
      if (kind === 'trending') {
        const res = await ApiClient.adminSyncTrending()
        setAdminStatusMsg(`Trending sync complete: ${res.report.matchedCount} playable matches boosted.`)
      } else if (kind === 'anime') {
        const res = await ApiClient.adminSyncAnime()
        const r = res.result
        setAdminStatusMsg(
          r
            ? `Synced ${r.totalSynced} titles (AnimeHeaven: ${r.ahCount}, LuciferDonghua: ${r.ldCount}), ${r.newEpisodesDetected} new episodes, ${r.sourcesUpdated} sources updated.`
            : `AnimeCatalogEngine synced ${res.syncedCount} shows/movies.`,
        )
      } else if (kind === 'epg') {
        const res = await ApiClient.adminSyncEPG()
        setAdminStatusMsg(
          `XMLTV EPG synced: ${res.report.feedsFetched} feeds, ${res.report.matchedChannels} channels matched, ${res.report.programsStored} programs stored.`,
        )
      } else {
        const res = await ApiClient.adminSyncIPTV()
        setAdminStatusMsg(`IPTV sync complete: ${res.validation.verified} live channels verified & saved.`)
      }
      await onCatalogRefresh()
      await loadHealthTrackers()
    } catch (err) {
      setAdminStatusMsg(err instanceof Error ? err.message : 'Sync failed')
    } finally {
      setBusy(false)
    }
  }

  const handleToggleChannel = async (ch: AdminChannelDTO) => {
    setBusy(true)
    try {
      const nextActive = ch.adminDisabled || !ch.isAlive
      await ApiClient.adminUpdateChannel(ch.id, nextActive)
      await Promise.all([loadHealthTrackers(), onCatalogRefresh()])
      setAdminStatusMsg(`Channel "${ch.name}" ${nextActive ? 'activated' : 'deactivated'}.`)
    } catch (err) {
      setAdminStatusMsg(err instanceof Error ? err.message : 'Channel update failed')
    } finally {
      setBusy(false)
    }
  }

  const handleProbeChannel = async (ch: AdminChannelDTO) => {
    setBusy(true)
    setAdminStatusMsg(`Testing ${ch.name}...`)
    try {
      const res = await ApiClient.adminProbeChannel(ch.id)
      await Promise.all([loadHealthTrackers(), onCatalogRefresh()])
      setAdminStatusMsg(
        res.probe.ok
          ? `${ch.name} is ONLINE (${res.probe.latencyMs}ms).`
          : `${ch.name} failed probe: ${res.probe.reason || 'offline'}`,
      )
    } catch (err) {
      setAdminStatusMsg(err instanceof Error ? err.message : 'Probe failed')
    } finally {
      setBusy(false)
    }
  }

  const handleDeleteChannel = async (ch: AdminChannelDTO) => {
    setBusy(true)
    try {
      await ApiClient.adminDeleteChannel(ch.id)
      await Promise.all([loadHealthTrackers(), onCatalogRefresh()])
      setAdminStatusMsg(`Deleted channel "${ch.name}".`)
    } catch (err) {
      setAdminStatusMsg(err instanceof Error ? err.message : 'Delete failed')
    } finally {
      setBusy(false)
    }
  }

  const handleVerifyAllChannels = async () => {
    setBusy(true)
    setAdminStatusMsg('Re-verifying all Live TV channels (CORS + segment check)...')
    try {
      const res = await ApiClient.adminVerifyAllChannels()
      await Promise.all([loadHealthTrackers(), onCatalogRefresh()])
      setAdminStatusMsg(
        `Verified ${res.summary.total} channels: ${res.summary.online} online, ${res.summary.offline} offline, ${res.summary.deleted} auto-deleted.`,
      )
    } catch (err) {
      setAdminStatusMsg(err instanceof Error ? err.message : 'Verification failed')
    } finally {
      setBusy(false)
    }
  }

  const handlePurgeOfflineChannels = async () => {
    setBusy(true)
    try {
      const res = await ApiClient.adminPurgeOfflineChannels()
      await Promise.all([loadHealthTrackers(), onCatalogRefresh()])
      setAdminStatusMsg(`Purged ${res.deletedCount} offline Live TV channels from database & playlist.`)
    } catch (err) {
      setAdminStatusMsg(err instanceof Error ? err.message : 'Purge failed')
    } finally {
      setBusy(false)
    }
  }

  const handleToggleMedia = async (item: AdminMediaHealthDTO) => {
    setBusy(true)
    try {
      const nextActive = !item.isActive || item.adminDisabled
      await ApiClient.adminUpdateMediaHealth(item.id, nextActive)
      await Promise.all([loadHealthTrackers(), onCatalogRefresh()])
      setAdminStatusMsg(`"${item.title}" ${nextActive ? 're-enabled' : 'deactivated & hidden'}.`)
    } catch (err) {
      setAdminStatusMsg(err instanceof Error ? err.message : 'Update failed')
    } finally {
      setBusy(false)
    }
  }

  const handleDeleteMedia = async (item: AdminMediaHealthDTO) => {
    setBusy(true)
    try {
      await ApiClient.adminDeleteMedia(item.id)
      await Promise.all([loadHealthTrackers(), onCatalogRefresh()])
      setAdminStatusMsg(`Deleted "${item.title}" from catalog.`)
    } catch (err) {
      setAdminStatusMsg(err instanceof Error ? err.message : 'Delete failed')
    } finally {
      setBusy(false)
    }
  }

  const handlePurgeOfflineMedia = async () => {
    setBusy(true)
    try {
      const res = await ApiClient.adminPurgeOfflineMedia()
      await Promise.all([loadHealthTrackers(), onCatalogRefresh()])
      setAdminStatusMsg(`Purged ${res.deletedCount} offline/broken videos from database.`)
    } catch (err) {
      setAdminStatusMsg(err instanceof Error ? err.message : 'Purge failed')
    } finally {
      setBusy(false)
    }
  }

  const handleVerifyEpisodes = async () => {
    setBusy(true)
    try {
      const res = await ApiClient.adminVerifyEpisodes()
      await loadHealthTrackers()
      setAdminStatusMsg(
        `Episode Check Complete: ${res.summary.online} online, ${res.summary.hidden} hidden, ${res.summary.deleted} auto-deleted.`,
      )
    } catch (err) {
      setAdminStatusMsg(err instanceof Error ? err.message : 'Episode verify failed')
    } finally {
      setBusy(false)
    }
  }

  const handleToggleEpisode = async (ep: AdminEpisodeHealthDTO) => {
    setBusy(true)
    try {
      const nextActive = ep.isHidden || ep.adminDisabled || ep.healthStatus !== 'online'
      await ApiClient.adminUpdateEpisodeHealth(ep.id, nextActive)
      await loadHealthTrackers()
      setAdminStatusMsg(`${ep.mediaTitle} (S${ep.season} E${ep.episode}) ${nextActive ? 'restored online' : 'hidden'}.`)
    } catch (err) {
      setAdminStatusMsg(err instanceof Error ? err.message : 'Update failed')
    } finally {
      setBusy(false)
    }
  }

  const handleDeleteEpisodeHealth = async (ep: AdminEpisodeHealthDTO) => {
    setBusy(true)
    try {
      await ApiClient.adminDeleteEpisodeHealth(ep.id)
      await loadHealthTrackers()
      setAdminStatusMsg(`Removed tracking & dead sources for ${ep.mediaTitle} (S${ep.season} E${ep.episode}).`)
    } catch (err) {
      setAdminStatusMsg(err instanceof Error ? err.message : 'Delete failed')
    } finally {
      setBusy(false)
    }
  }

  const handlePurgeOfflineEpisodes = async () => {
    setBusy(true)
    try {
      const res = await ApiClient.adminPurgeOfflineEpisodes()
      await loadHealthTrackers()
      setAdminStatusMsg(`Purged ${res.deletedCount} offline/deleted missing episode records & dead sources.`)
    } catch (err) {
      setAdminStatusMsg(err instanceof Error ? err.message : 'Purge failed')
    } finally {
      setBusy(false)
    }
  }

  const handleMarkNotificationsRead = async (id?: string) => {
    try {
      await ApiClient.adminMarkNotificationsRead(id ? { id } : { all: true })
      await loadHealthTrackers()
    } catch {
      // Ignore transient error
    }
  }

  const handleAddUserIPTV = async (e: Event) => {
    e.preventDefault()
    setBusy(true)
    setIptvMsg('')
    try {
      const defaultLabel = iptvKind === 'viu' ? 'My Viu Account' : iptvKind === 'xtream' ? 'My Xtream IPTV' : 'My M3U IPTV'
      const res = await ApiClient.addUserIPTVSource({
        label: iptvLabel.trim() || defaultLabel,
        sourceKind: iptvKind,
        m3uUrl: iptvKind === 'm3u' ? iptvM3uUrl.trim() : undefined,
        xtreamHost: iptvKind === 'xtream' ? iptvHost.trim() : undefined,
        xtreamUsername: iptvKind === 'xtream' || iptvKind === 'viu' ? iptvUser.trim() : undefined,
        xtreamPassword: iptvKind === 'xtream' || iptvKind === 'viu' ? iptvPass.trim() : undefined,
      })
      setIptvSources((prev) => upsertUserIPTVSource(prev, res.source))
      setIptvM3uUrl('')
      setIptvPass('')
      const syncNote = res.sharedPasswordPropagated
        ? ` Shared password updated across ${res.source.linkedAccountsCount || 1} connected account(s).`
        : ''
      setIptvMsg(`Connected! Merged ${res.liveCount} live channels & ${res.vodCount} VOD items into your catalog.${syncNote}`)
      await onCatalogRefresh()
    } catch (err) {
      setIptvMsg(err instanceof Error ? err.message : 'Unable to connect IPTV playlist')
    } finally {
      setBusy(false)
    }
  }

  const handleUpdateViuPassword = async (e: Event, src: UserIPTVSourceDTO) => {
    e.preventDefault()
    const nextPassword = editingViuPassword.trim()
    if (!nextPassword) {
      setIptvMsg('Please enter the new Viu password.')
      return
    }
    setBusy(true)
    setIptvMsg('')
    try {
      const res = await ApiClient.updateUserViuPassword(src.id, nextPassword)
      setIptvSources((prev) => upsertUserIPTVSource(prev, res.source))
      setEditingViuId(null)
      setEditingViuPassword('')
      const count = res.updatedAccountsCount || res.source.linkedAccountsCount || 1
      setIptvMsg(`Viu password updated for ${count} connected ${count === 1 ? 'account' : 'accounts'}.`)
      await onCatalogRefresh()
    } catch (err) {
      setIptvMsg(err instanceof Error ? err.message : 'Failed to update Viu password')
    } finally {
      setBusy(false)
    }
  }

  const handleDeleteUserIPTV = async (id: string) => {
    setBusy(true)
    setIptvMsg('')
    try {
      await ApiClient.deleteUserIPTVSource(id)
      setIptvSources((prev) => prev.filter((s) => s.id !== id))
      if (editingViuId === id) {
        setEditingViuId(null)
        setEditingViuPassword('')
      }
      setIptvMsg('IPTV source removed.')
      await onCatalogRefresh()
    } catch (err) {
      setIptvMsg(err instanceof Error ? err.message : 'Failed to remove IPTV source')
    } finally {
      setBusy(false)
    }
  }

  const handleStartTraktConnect = async () => {
    setBusy(true)
    setAuthMsg('')
    try {
      const redirectUri = `${window.location.origin}/account`
      const res = await ApiClient.traktStartOAuth(redirectUri)
      window.location.href = res.authorizeUrl
    } catch (err) {
      setAuthMsg(err instanceof Error ? err.message : 'Unable to start Trakt connection')
      setBusy(false)
    }
  }

  const handleSyncTraktNow = async () => {
    setBusy(true)
    setAuthMsg('Syncing Trakt watchlist, favorites, and progress…')
    try {
      const res = await ApiClient.traktSyncNow()
      setAuthMsg(
        `Synced from Trakt (@${res.traktUsername || 'connected'}): +${res.importedWatchlist} My List, +${res.importedFavorites} Favorites, +${res.importedProgress} Progress.`,
      )
      await Promise.all([loadTraktProfile(), onCatalogRefresh()])
    } catch (err) {
      setAuthMsg(err instanceof Error ? err.message : 'Trakt sync failed')
    } finally {
      setBusy(false)
    }
  }

  const handleDisconnectTrakt = async () => {
    setBusy(true)
    try {
      await ApiClient.traktDisconnect()
      setTraktProfile(null)
      setTraktDevice(null)
      onTraktConfigChange?.()
      setAuthMsg('Disconnected Trakt.tv account.')
    } catch (err) {
      setAuthMsg(err instanceof Error ? err.message : 'Disconnect failed')
    } finally {
      setBusy(false)
    }
  }

  const handleSaveTraktSettings = async (e: Event) => {
    e.preventDefault()
    setBusy(true)
    setAdminStatusMsg('')
    try {
      const res = await ApiClient.adminSaveTraktSettings({
        clientId: traktCidInput.trim(),
        clientSecret: traktSecInput.trim(),
        curatedList: traktCuratedInput.trim(),
        testConnection: traktTestConn,
      })
      setTraktSettings(res)
      setTraktCidInput('')
      setTraktSecInput('')
      setTraktCuratedInput(res.curatedList ?? '')
      onTraktConfigChange?.()
      await onCatalogRefresh()
      setAdminStatusMsg(
        `Saved Trakt settings (${res.oauthEnabled ? 'Full OAuth + Public API' : res.configured ? 'Public API only' : 'Unconfigured'}, source=${res.source}).`,
      )
    } catch (err) {
      setAdminStatusMsg(err instanceof Error ? err.message : 'Failed to save Trakt credentials')
    } finally {
      setBusy(false)
    }
  }

  const handleClearTraktSettings = async () => {
    setBusy(true)
    setAdminStatusMsg('')
    try {
      const res = await ApiClient.adminSaveTraktSettings({ clear: true })
      setTraktSettings(res)
      setTraktCidInput('')
      setTraktSecInput('')
      setTraktCuratedInput('')
      onTraktConfigChange?.()
      await onCatalogRefresh()
      setAdminStatusMsg('Cleared stored Trakt credentials.')
    } catch (err) {
      setAdminStatusMsg(err instanceof Error ? err.message : 'Failed to clear Trakt credentials')
    } finally {
      setBusy(false)
    }
  }

  const visibleChannels = adminChannels.filter((ch) => {
    if (channelSearch.trim()) {
      const q = channelSearch.trim().toLowerCase()
      if (!ch.name.toLowerCase().includes(q) && !ch.category.toLowerCase().includes(q)) {
        return false
      }
    }
    if (channelFilter === 'online') return ch.isAlive && !ch.adminDisabled && ch.healthStatus === 'online'
    if (channelFilter === 'offline') return !ch.isAlive || ch.adminDisabled || ch.healthStatus !== 'online'
    return true
  })

  const visibleMediaHealth = adminMediaHealth.filter((m) =>
    mediaFilter === 'offline' ? !m.isActive || m.adminDisabled || m.healthStatus !== 'online' : true,
  )

  const visibleEpisodeHealth = adminEpisodeHealth.filter((ep) =>
    epFilter === 'offline' ? ep.isHidden || ep.adminDisabled || ep.healthStatus !== 'online' : true,
  )

  const avatarInitial = (user?.displayName || user?.email || 'U').trim().charAt(0).toUpperCase() || 'U'
  const connectionsCount = iptvSources.length + (user?.traktConnected ? 1 : 0)
  const unavailableSources = iptvSources.filter((s) => s.status === 'unavailable')

  if (!user) {
    return (
      <div class="page-stack">
        <div class="auth-shell">
          <section class="account-panel auth-card">
            <div class="auth-card-head">
              <div class="eyebrow-tag">STREAMOS ACCOUNT</div>
              <h1 class="auth-title">Welcome Back</h1>
              <p class="auth-subtitle">
                Sign in to sync watch history, lists, Trakt progress, and private Viu or SkyCast feeds across TV &amp; web.
              </p>
            </div>

            {loginPrompt && <div class="account-feedback">{loginPrompt}</div>}

            {inviteInfo && (
              <div class={inviteInfo.valid ? 'invite-status-banner valid' : 'invite-status-banner invalid'}>
                {inviteInfo.valid
                  ? `Invited by ${inviteInfo.inviterName || 'a member'} • Locked to ${inviteInfo.invitedEmail} (valid until ${inviteInfo.expiresAt ? new Date(inviteInfo.expiresAt).toLocaleDateString() : '7 days'})`
                  : `Invite unavailable (${inviteInfo.reason || 'invalid'}). Only valid invites tied to your email address are accepted.`}
              </div>
            )}

            {!otpSent ? (
              <form class="auth-input-stack" onSubmit={handleRequestOTP}>
                <label class="auth-field">
                  <span class="auth-field-label">Email address</span>
                  <input
                    type="email"
                    required
                    readOnly={Boolean(inviteInfo?.valid && inviteInfo.invitedEmail)}
                    class="search-input auth-full-input"
                    placeholder="you@example.com"
                    value={email}
                    onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
                  />
                </label>
                <label class="auth-field">
                  <span class="auth-field-label">Display name (optional)</span>
                  <input
                    type="text"
                    class="search-input auth-full-input"
                    placeholder="How should we greet you?"
                    value={displayName}
                    onInput={(e) => setDisplayName((e.target as HTMLInputElement).value)}
                  />
                </label>
                <button type="submit" class="btn-primary auth-submit-btn" disabled={busy}>
                  {busy ? 'Sending Code…' : 'Continue with Email Code'}
                </button>
              </form>
            ) : (
              <form class="auth-input-stack" onSubmit={handleVerifyOTP}>
                <label class="auth-field">
                  <span class="auth-field-label">Enter the 6-digit code sent to {email}</span>
                  <input
                    type="text"
                    required
                    class="search-input auth-full-input"
                    placeholder="000000"
                    value={code}
                    onInput={(e) => setCode((e.target as HTMLInputElement).value)}
                  />
                </label>
                <button type="submit" class="btn-primary auth-submit-btn" disabled={busy}>
                  {busy ? 'Verifying…' : 'Verify & Sign In'}
                </button>
                <button type="button" class="btn-ghost auth-submit-btn" onClick={() => setOtpSent(false)}>
                  Use a Different Email
                </button>
              </form>
            )}

            {devCode && (
              <div class="dev-code-hint">
                Dev OTP Code: <strong>{devCode}</strong>
              </div>
            )}

            {supabaseEnabled && supabaseUrl && (
              <>
                <div class="auth-divider">
                  <span>or continue with</span>
                </div>
                <div class="auth-social-grid">
                  <button type="button" class="btn-secondary auth-social-btn" onClick={() => handleSocialLogin('google')}>
                    Google
                  </button>
                  <button type="button" class="btn-secondary auth-social-btn" onClick={() => handleSocialLogin('github')}>
                    GitHub
                  </button>
                </div>
              </>
            )}

            {authMsg && <div class="account-feedback">{authMsg}</div>}
          </section>
        </div>
      </div>
    )
  }

  return (
    <div class="page-stack settings-shell">
      {/* Minimal Account Header + Underline Tab Switcher */}
      <section class="account-panel settings-header-panel">
        <div class="account-profile-header">
          <div class="account-identity">
            <div class="account-avatar" aria-hidden="true">
              {avatarInitial}
            </div>
            <div>
              <h1 class="account-heading">{user.displayName || (user.username ? `@${user.username}` : user.email)}</h1>
              <div class="account-meta-row">
                <span class="account-email-text">{user.email}</span>
                {user.username && <span class="account-username-badge">@{user.username}</span>}
                <span class={`status-badge ${user.status}`}>{user.status.toUpperCase()}</span>
                {isAdmin && <span class="status-badge admin">MASTER ADMIN</span>}
              </div>
            </div>
          </div>
          <button type="button" class="btn-secondary compact-btn" onClick={handleLogout} disabled={busy}>
            Sign Out
          </button>
        </div>

        <nav
          class="settings-tabs"
          role="tablist"
          aria-label="Settings Sections"
          onKeyDown={(e) => {
            const order: Array<'profile' | 'connections' | 'invites' | 'admin'> = isAdmin
              ? ['profile', 'connections', 'invites', 'admin']
              : ['profile', 'connections', 'invites']
            const idx = order.indexOf(activeSection)
            if (e.key === 'ArrowRight' && idx !== -1) {
              e.preventDefault()
              const next = order[(idx + 1) % order.length]
              setActiveSection(next)
              document.getElementById(`settings-tab-${next}`)?.focus()
            } else if (e.key === 'ArrowLeft' && idx !== -1) {
              e.preventDefault()
              const prev = order[(idx - 1 + order.length) % order.length]
              setActiveSection(prev)
              document.getElementById(`settings-tab-${prev}`)?.focus()
            }
          }}
        >
          <button
            id="settings-tab-profile"
            type="button"
            role="tab"
            aria-selected={activeSection === 'profile'}
            aria-controls="settings-panel-profile"
            tabIndex={activeSection === 'profile' ? 0 : -1}
            class={`settings-tab${activeSection === 'profile' ? ' active' : ''}`}
            onClick={() => setActiveSection('profile')}
          >
            Account
          </button>
          <button
            id="settings-tab-connections"
            type="button"
            role="tab"
            aria-selected={activeSection === 'connections'}
            aria-controls="settings-panel-connections"
            tabIndex={activeSection === 'connections' ? 0 : -1}
            class={`settings-tab${activeSection === 'connections' ? ' active' : ''}`}
            onClick={() => setActiveSection('connections')}
          >
            Sources
            {unavailableSources.length > 0 ? (
              <span class="settings-tab-badge alert" title="Unavailable provider connection">
                ! {unavailableSources.length}
              </span>
            ) : (
              connectionsCount > 0 && <span class="settings-tab-badge">{connectionsCount}</span>
            )}
          </button>
          <button
            id="settings-tab-invites"
            type="button"
            role="tab"
            aria-selected={activeSection === 'invites'}
            aria-controls="settings-panel-invites"
            tabIndex={activeSection === 'invites' ? 0 : -1}
            class={`settings-tab${activeSection === 'invites' ? ' active' : ''}`}
            onClick={() => setActiveSection('invites')}
          >
            Invites
            {invitesList.filter((x) => x.status === 'pending').length > 0 && (
              <span class="settings-tab-badge">{invitesList.filter((x) => x.status === 'pending').length}</span>
            )}
          </button>
          {isAdmin && (
            <button
              id="settings-tab-admin"
              type="button"
              role="tab"
              aria-selected={activeSection === 'admin'}
              aria-controls="settings-panel-admin"
              tabIndex={activeSection === 'admin' ? 0 : -1}
              class={`settings-tab${activeSection === 'admin' ? ' active' : ''}`}
              onClick={() => setActiveSection('admin')}
            >
              Admin
              {unreadNotifCount > 0 && <span class="settings-tab-badge alert">{unreadNotifCount}</span>}
            </button>
          )}
        </nav>

        {authMsg && <div class="account-feedback">{authMsg}</div>}
      </section>

      {/* Section 1: Account & Playback Preferences */}
      {activeSection === 'profile' && (
        <section id="settings-panel-profile" role="tabpanel" aria-labelledby="settings-tab-profile" class="account-panel">
          <div class="settings-section-head">
            <div class="eyebrow-tag">PROFILE &amp; IDENTITY</div>
            <h2 class="section-title">Personal Details</h2>
          </div>

          {user.status !== 'approved' ? (
            <div class="pending-notice">
              You&apos;re on the waitlist! Your account is awaiting approval — please check your email for further instructions.
            </div>
          ) : (
            <form class="account-form" onSubmit={handleSaveProfile}>
              <input
                type="text"
                class="search-input account-input"
                placeholder="Display Name"
                value={profName}
                onInput={(e) => setProfName((e.target as HTMLInputElement).value)}
              />
              <input
                type="text"
                class="search-input account-input"
                placeholder="StreamOS Username (e.g. @alex)"
                value={profUsername}
                onInput={(e) => setProfUsername((e.target as HTMLInputElement).value)}
              />
              {(traktEnabled || traktOAuthEnabled) && (
                <input
                  type="text"
                  class="search-input account-input"
                  placeholder="Public Trakt Username (optional)"
                  value={profTrakt}
                  onInput={(e) => setProfTrakt((e.target as HTMLInputElement).value)}
                />
              )}
              <button type="submit" class="btn-primary compact-btn" disabled={busy}>
                Save Profile
              </button>
            </form>
          )}

          <div class="settings-quality-block">
            <div class="settings-section-head">
              <div class="eyebrow-tag">STREAMING QUALITY</div>
              <div class="admin-user-sub">
                Choose automatic network-speed switching or lock a preferred stream resolution across Live TV and VOD.
              </div>
            </div>
            <div class="settings-quality-options" role="radiogroup" aria-label="Preferred Stream Quality">
              {STREAM_QUALITY_OPTIONS.map((opt) => (
                <button
                  key={`sq-${opt.key}`}
                  type="button"
                  role="radio"
                  aria-checked={preferredQuality === opt.key}
                  class={`settings-square-opt${preferredQuality === opt.key ? ' active' : ''}`}
                  onClick={() => {
                    savePreferredStreamQuality(opt.key)
                    setPreferredQuality(opt.key)
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div class="settings-quality-block">
            <div class="settings-section-head">
              <div class="eyebrow-tag">HOME SECTIONS</div>
              <div class="admin-user-sub">
                Choose which optional discovery rows appear on your Home page.
              </div>
            </div>
            <div class="settings-quality-options" role="radiogroup" aria-label="Anime & Donghua on Home">
              <button
                type="button"
                role="radio"
                aria-checked={!homePrefs.showAnimeOnHome}
                class={`settings-square-opt${!homePrefs.showAnimeOnHome ? ' active' : ''}`}
                onClick={() => {
                  const next: HomeSectionPrefs = { showAnimeOnHome: false }
                  saveHomeSectionPrefs(next)
                  setHomePrefs(next)
                }}
              >
                Hide Anime on Home
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={homePrefs.showAnimeOnHome}
                class={`settings-square-opt${homePrefs.showAnimeOnHome ? ' active' : ''}`}
                onClick={() => {
                  const next: HomeSectionPrefs = { showAnimeOnHome: true }
                  saveHomeSectionPrefs(next)
                  setHomePrefs(next)
                }}
              >
                Show Anime on Home
              </button>
            </div>
          </div>

          {onUpdateUserPrefs && (
            <div class="settings-quality-block">
              <div class="settings-section-head">
                <div class="eyebrow-tag">PAGES &amp; PERSONALIZATION</div>
                <div class="admin-user-sub">
                  Show or hide pages across your navigation menu and Home screen. Hidden pages can be re-enabled anytime.
                </div>
              </div>
              <div class="settings-quality-options" role="group" aria-label="Visible pages">
                {ONBOARDING_PAGE_OPTIONS.map((opt) => {
                  const activePages: readonly ConfigurablePageKey[] =
                    userPrefs?.enabledPages && userPrefs.enabledPages.length > 0
                      ? userPrefs.enabledPages
                      : ALL_CONFIGURABLE_PAGES
                  const isEnabled = activePages.includes(opt.key)
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      aria-pressed={isEnabled}
                      class={`settings-square-opt${isEnabled ? ' active' : ''}`}
                      onClick={() => {
                        const base: UserOnboardingPreferences = userPrefs ?? {
                          ...defaultUserPreferences(),
                          onboardingCompleted: true,
                          showAnimeOnHome: homePrefs.showAnimeOnHome,
                        }
                        const current = base.enabledPages.length > 0 ? base.enabledPages : [...ALL_CONFIGURABLE_PAGES]
                        let nextPages: ConfigurablePageKey[]
                        if (current.includes(opt.key)) {
                          if (current.length <= 1) return
                          nextPages = current.filter((p) => p !== opt.key)
                        } else {
                          nextPages = [...current, opt.key]
                        }
                        void onUpdateUserPrefs({
                          ...base,
                          enabledPages: nextPages,
                        })
                      }}
                    >
                      {isEnabled ? `✓ ${opt.label}` : `+ ${opt.label}`}
                    </button>
                  )
                })}
              </div>
              {((userPrefs?.preferredGenres?.length ?? 0) > 0 || (userPrefs?.favoriteTeams?.length ?? 0) > 0) && (
                <div class="admin-user-sub" style="margin-top: 8px">
                  {[
                    userPrefs?.preferredGenres?.length ? `Genres: ${userPrefs.preferredGenres.slice(0, 5).join(', ')}` : '',
                    userPrefs?.favoriteTeams?.length ? `Teams: ${userPrefs.favoriteTeams.slice(0, 5).join(', ')}` : '',
                  ]
                    .filter(Boolean)
                    .join(' • ')}
                </div>
              )}
              <div style="margin-top: 12px">
                <div class="admin-user-sub" style="margin-bottom: 6px">
                  Local &amp; Regional Spotlight ({getRegionLabel(resolveEffectiveRegion(userPrefs))})
                </div>
                <div class="settings-quality-options" role="group" aria-label="Region and local content">
                  <button
                    type="button"
                    aria-pressed={userPrefs?.includeLocalContent !== false}
                    class={`settings-square-opt${userPrefs?.includeLocalContent !== false ? ' active' : ''}`}
                    onClick={() => {
                      const base: UserOnboardingPreferences = userPrefs ?? {
                        ...defaultUserPreferences(),
                        onboardingCompleted: true,
                        showAnimeOnHome: homePrefs.showAnimeOnHome,
                      }
                      void onUpdateUserPrefs({
                        ...base,
                        includeLocalContent: base.includeLocalContent === false,
                      })
                    }}
                  >
                    {userPrefs?.includeLocalContent !== false ? '✓ Local Content ON' : 'Local Content OFF'}
                  </button>
                  {REGION_OPTIONS.slice(0, 6).map((opt) => {
                    const active = (userPrefs?.region ?? 'auto') === opt.code
                    return (
                      <button
                        key={opt.code}
                        type="button"
                        aria-pressed={active}
                        class={`settings-square-opt${active ? ' active' : ''}`}
                        onClick={() => {
                          const base: UserOnboardingPreferences = userPrefs ?? {
                            ...defaultUserPreferences(),
                            onboardingCompleted: true,
                            showAnimeOnHome: homePrefs.showAnimeOnHome,
                          }
                          void onUpdateUserPrefs({
                            ...base,
                            region: opt.code,
                          })
                        }}
                      >
                        {opt.shortLabel}
                      </button>
                    )
                  })}
                </div>
              </div>
              {onOpenSetupWizard && (
                <div style="margin-top: 10px">
                  <button
                    type="button"
                    class="btn-secondary compact-btn"
                    onClick={onOpenSetupWizard}
                  >
                    Re-run Setup Wizard
                  </button>
                </div>
              )}
            </div>
          )}

          {topGenres.length > 0 && (
            <div class="taste-dna-row">
              <span class="taste-dna-label">Your Taste Profile:</span>
              {topGenres.map((g) => (
                <span key={g} class="taste-dna-pill">
                  {g}
                </span>
              ))}
            </div>
          )}

          <div class="privacy-warning-card" role="note">
            <div class="privacy-warning-title">Private Access Only — Do Not Share Publicly</div>
            <p class="privacy-warning-copy">
              Please do not post the StreamOS website link online, share it on social media, forums, or public group chats, or advertise our services. StreamOS is strictly private and invite-only — invite only trusted contacts directly through your account Invites tab. Public sharing may result in immediate account suspension.
            </p>
          </div>
        </section>
      )}

      {/* Section 2: External Connections (SkyCast / Xtream / M3U / Viu & Trakt.tv) */}
      {activeSection === 'connections' && (
        <div id="settings-panel-connections" role="tabpanel" aria-labelledby="settings-tab-connections" class="settings-section-grid">
          <section class="account-panel">
            <div class="trakt-connect-head">
              <div>
                <div class="eyebrow-tag">MOVIES, SERIES &amp; LIVE CHANNELS</div>
                <h2 class="section-title">Private IPTV &amp; Viu Accounts</h2>
                <div class="admin-user-sub">
                  Connect your personal SkyCast, Xtream, M3U, or Viu account to stream real movies, series, and live TV for your account only.
                </div>
              </div>
              <div class="admin-sync-actions">
                <button
                  type="button"
                  class={iptvKind === 'xtream' ? 'btn-primary compact-btn' : 'btn-secondary compact-btn'}
                  onClick={() => setIptvKind('xtream')}
                >
                  Xtream / SkyCast
                </button>
                <button
                  type="button"
                  class={iptvKind === 'm3u' ? 'btn-primary compact-btn' : 'btn-secondary compact-btn'}
                  onClick={() => setIptvKind('m3u')}
                >
                  M3U URL
                </button>
                <button
                  type="button"
                  class={iptvKind === 'viu' ? 'btn-primary compact-btn' : 'btn-secondary compact-btn'}
                  onClick={() => setIptvKind('viu')}
                >
                  Viu Account
                </button>
              </div>
            </div>

            <form class="iptv-connect-grid" onSubmit={(e) => void handleAddUserIPTV(e)}>
              <label class="auth-field">
                <span class="auth-field-label">Account Label</span>
                <input
                  type="text"
                  class="search-input auth-full-input"
                  placeholder={iptvKind === 'viu' ? 'My Viu' : 'SkyCast'}
                  value={iptvLabel}
                  onInput={(e) => setIptvLabel((e.target as HTMLInputElement).value)}
                />
              </label>
              {iptvKind === 'xtream' ? (
                <>
                  <label class="auth-field">
                    <span class="auth-field-label">Server URL (or paste full get.php link)</span>
                    <input
                      type="url"
                      class="search-input auth-full-input"
                      placeholder="http://cf.business-cloud-8.ru"
                      value={iptvHost}
                      onInput={(e) => {
                        const raw = (e.target as HTMLInputElement).value
                        try {
                          if (raw.toLowerCase().includes('/get.php') && raw.includes('username=')) {
                            const parsed = new URL(raw.trim())
                            const u = parsed.searchParams.get('username') || ''
                            const p = parsed.searchParams.get('password') || ''
                            if (u && p) {
                              setIptvHost(`${parsed.protocol}//${parsed.host}`)
                              setIptvUser(u)
                              setIptvPass(p)
                              return
                            }
                          }
                        } catch {
                          // Treat as partial URL while typing
                        }
                        setIptvHost(raw)
                      }}
                      required
                    />
                  </label>
                  <label class="auth-field">
                    <span class="auth-field-label">Username</span>
                    <input
                      type="text"
                      class="search-input auth-full-input"
                      placeholder="Username"
                      value={iptvUser}
                      onInput={(e) => setIptvUser((e.target as HTMLInputElement).value)}
                      required
                    />
                  </label>
                  <label class="auth-field">
                    <span class="auth-field-label">Password</span>
                    <input
                      type="password"
                      class="search-input auth-full-input"
                      placeholder="Password"
                      value={iptvPass}
                      onInput={(e) => setIptvPass((e.target as HTMLInputElement).value)}
                      required
                    />
                  </label>
                </>
              ) : iptvKind === 'viu' ? (
                <>
                  <label class="auth-field">
                    <span class="auth-field-label">Viu Username / Email</span>
                    <input
                      type="text"
                      class="search-input auth-full-input"
                      placeholder="Viu username or email"
                      value={iptvUser}
                      onInput={(e) => setIptvUser((e.target as HTMLInputElement).value)}
                      required
                    />
                  </label>
                  <label class="auth-field">
                    <span class="auth-field-label">Viu Password</span>
                    <input
                      type="password"
                      class="search-input auth-full-input"
                      placeholder="Password"
                      value={iptvPass}
                      onInput={(e) => setIptvPass((e.target as HTMLInputElement).value)}
                      required
                    />
                  </label>
                </>
              ) : (
                <label class="auth-field iptv-field-wide">
                  <span class="auth-field-label">M3U / SkyCast Playlist URL</span>
                  <input
                    type="url"
                    class="search-input auth-full-input"
                    placeholder="http://.../get.php?username=...&password=..."
                    value={iptvM3uUrl}
                    onInput={(e) => setIptvM3uUrl((e.target as HTMLInputElement).value)}
                    required
                  />
                </label>
              )}
              <div class="iptv-submit-wrap">
                <button type="submit" class="btn-primary compact-btn auth-submit-btn" disabled={busy}>
                  {busy ? 'Connecting…' : iptvKind === 'viu' ? 'Connect Viu' : 'Connect IPTV'}
                </button>
              </div>
            </form>

            {iptvSources.length > 0 && (
              <div class="admin-tracker-list">
                {iptvSources.map((src) => {
                  const isUnavailable = src.status === 'unavailable'
                  const isViu = src.sourceKind === 'viu'
                  const linkedAccounts = isViu && Array.isArray(src.linkedAccounts) ? src.linkedAccounts : []
                  const linkedCount = isViu ? Math.max(src.linkedAccountsCount || 0, linkedAccounts.length) : 0
                  const isEditingViu = isViu && editingViuId === src.id
                  return (
                    <div key={src.id} class={`admin-tracker-row${isUnavailable ? ' has-provider-alert' : ''}`}>
                      <div class="viu-source-main">
                        <div class="admin-user-email">
                          <span>{src.label}</span>{' '}
                          <span class={`status-badge ${isUnavailable ? 'offline' : 'online'}`}>
                            {String(src.sourceKind || 'iptv').toUpperCase()} • {isUnavailable ? 'UNAVAILABLE' : 'ONLINE'}
                          </span>
                          {isViu && linkedCount > 0 && (
                            <span
                              class="status-badge viu-shared-badge"
                              title="StreamOS accounts sharing this Viu login"
                            >
                              {linkedCount} {linkedCount === 1 ? 'ACCOUNT CONNECTED' : 'ACCOUNTS CONNECTED'}
                            </span>
                          )}
                        </div>
                        <div class="admin-user-sub">
                          {isViu
                            ? `Viu • ${src.xtreamUsername || 'Connected'}`
                            : src.sourceKind === 'xtream'
                              ? `Xtream • ${src.xtreamHost} (${src.xtreamUsername})`
                              : `M3U • ${src.m3uUrl}`}
                        </div>
                        {isViu && linkedAccounts.length > 0 && (
                          <div class="viu-linked-accounts" aria-label="Connected StreamOS accounts">
                            {linkedAccounts.map((acct) => {
                              const formatted = formatLinkedViuAccount(acct)
                              return (
                                <span
                                  key={acct.userId}
                                  class={`viu-linked-chip${acct.isCurrent ? ' is-current' : ''}`}
                                  title={acct.email}
                                >
                                  <span class="viu-linked-primary">{formatted.primary}</span>
                                  {formatted.secondary && <span class="viu-linked-email">{formatted.secondary}</span>}
                                  {acct.isCurrent && <span class="viu-linked-you">(You)</span>}
                                </span>
                              )
                            })}
                          </div>
                        )}
                        {isUnavailable && src.statusMessage && (
                          <div class="provider-health-alert-text" role="alert">
                            ⚠ {src.statusMessage}
                          </div>
                        )}
                        {isEditingViu && (
                          <form class="viu-password-inline-form" onSubmit={(e) => void handleUpdateViuPassword(e, src)}>
                            <input
                              type="password"
                              class="search-input viu-password-inline-input"
                              placeholder="New Viu Password"
                              value={editingViuPassword}
                              onInput={(e) => setEditingViuPassword((e.target as HTMLInputElement).value)}
                              required
                              autoFocus
                            />
                            <button type="submit" class="btn-primary compact-btn" disabled={busy}>
                              {busy ? 'Updating…' : linkedCount > 1 ? 'Update for All' : 'Save Password'}
                            </button>
                            <button
                              type="button"
                              class="btn-secondary compact-btn"
                              disabled={busy}
                              onClick={() => {
                                setEditingViuId(null)
                                setEditingViuPassword('')
                              }}
                            >
                              Cancel
                            </button>
                            <div class="viu-password-inline-hint">
                              Verified live against Viu and synced across all {linkedCount || 1} connected account
                              {(linkedCount || 1) === 1 ? '' : 's'}.
                            </div>
                          </form>
                        )}
                      </div>
                      <div class="viu-row-actions">
                        {isViu && !isEditingViu && (
                          <button
                            type="button"
                            class="viu-update-pill"
                            disabled={busy}
                            onClick={() => {
                              setEditingViuId(src.id)
                              setEditingViuPassword('')
                            }}
                          >
                            Update Password
                          </button>
                        )}
                        <button
                          type="button"
                          class="saved-remove-pill"
                          disabled={busy}
                          onClick={() => void handleDeleteUserIPTV(src.id)}
                        >
                          Disconnect
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
            {iptvMsg && <div class="account-feedback">{iptvMsg}</div>}
          </section>

          {user.status === 'approved' && (traktEnabled || traktOAuthEnabled) && (
            <section class="account-panel">
              <div class="admin-tracker-header">
                <div>
                  <div class="eyebrow-tag">WATCHLIST &amp; SCROBBLING</div>
                  <h2 class="section-title">Trakt.tv Sync</h2>
                  <div class="admin-user-sub">
                    {user.traktConnected
                      ? `Connected via OAuth as @${user.traktUsername || traktProfile?.traktUsername || 'trakt'}`
                      : traktOAuthEnabled
                        ? 'Link your Trakt account via TV/Web code to sync Watchlist, Favorites, Continue Watching & Scrobbling.'
                        : 'Public Trakt Watchlist username mode is active.'}
                  </div>
                </div>
                <div class="admin-sync-actions">
                  {traktOAuthEnabled && !user.traktConnected && !traktDevice && (
                    <button type="button" class="btn-primary compact-btn" disabled={busy} onClick={() => void handleStartTraktConnect()}>
                      Connect Trakt.tv
                    </button>
                  )}
                  {user.traktConnected && (
                    <>
                      <button type="button" class="btn-secondary compact-btn" disabled={busy} onClick={() => void handleSyncTraktNow()}>
                        Sync Now
                      </button>
                      <button type="button" class="saved-remove-pill" disabled={busy} onClick={() => void handleDisconnectTrakt()}>
                        Disconnect
                      </button>
                    </>
                  )}
                </div>
              </div>

              {traktDevice && (
                <div class="dev-code-hint">
                  Open{' '}
                  <a href={traktDevice.verification_url} target="_blank" rel="noreferrer">
                    {traktDevice.verification_url}
                  </a>{' '}
                  and enter code <strong>{traktDevice.user_code}</strong>. Waiting for approval…{' '}
                  <button type="button" class="btn-ghost compact-btn" onClick={() => setTraktDevice(null)}>
                    Cancel
                  </button>
                </div>
              )}

              {user.traktConnected && traktProfile?.stats && (
                <div class="taste-dna-row">
                  <span class="taste-dna-label">Trakt Stats:</span>
                  <span class="taste-dna-pill">{traktProfile.stats.moviesWatched} Movies</span>
                  <span class="taste-dna-pill">{traktProfile.stats.episodesWatched} Episodes</span>
                  <span class="taste-dna-pill">
                    {Math.round((traktProfile.stats.moviesMinutes + traktProfile.stats.episodesMinutes) / 60)}h Watched
                  </span>
                </div>
              )}

              {user.traktConnected && traktProfile?.upcoming && traktProfile.upcoming.length > 0 && (
                <div class="admin-tracker-list">
                  <div class="admin-user-sub">Airing This Week From Your Trakt Shows:</div>
                  {traktProfile.upcoming.slice(0, 6).map((up, idx) => (
                    <div key={`${up.showTraktId}-${up.season}-${up.episode}-${idx}`} class="admin-tracker-row">
                      <div>
                        <div class="admin-user-email">
                          {up.showTitle} • S{up.season}E{up.episode}
                        </div>
                        <div class="admin-user-sub">
                          {up.episodeTitle || 'Episode'} • {up.firstAired?.slice(0, 10)}
                        </div>
                      </div>
                      {up.mediaItemId && (
                        <a href={`/title/${up.mediaItemId}`} class="btn-secondary compact-btn">
                          Watch
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* Section 2b: Private Email-Tied Invites (7-day expiry) */}
      {activeSection === 'invites' && (
        <section id="settings-panel-invites" role="tabpanel" aria-labelledby="settings-tab-invites" class="account-panel">
          <div class="settings-section-head">
            <div class="eyebrow-tag">PRIVATE INVITATIONS • 7-DAY EXPIRY</div>
            <h2 class="section-title">Invite a Trusted Contact</h2>
            <div class="admin-user-sub">
              Each invite link is permanently tied to the recipient&apos;s email address, tracks your account as the inviter, and automatically expires after 7 days.
            </div>
          </div>

          <div class="privacy-warning-card" role="note">
            <div class="privacy-warning-title">Confidentiality Reminder — Keep Links Private</div>
            <p class="privacy-warning-copy">
              Never share this website URL publicly, on social media, or in advertisements. Invites must only be sent to people you personally know using their email address below.
            </p>
          </div>

          {user.status !== 'approved' ? (
            <div class="pending-notice">
              Invites unlock once your account is approved by the Master Admin.
            </div>
          ) : (
            <form class="account-form" onSubmit={(e) => void handleCreateInvite(e)}>
              <input
                type="email"
                required
                class="search-input account-input"
                placeholder="friend@example.com"
                value={inviteEmailInput}
                onInput={(e) => setInviteEmailInput((e.target as HTMLInputElement).value)}
              />
              <button type="submit" class="btn-primary compact-btn" disabled={busy}>
                {busy ? 'Creating…' : 'Create 7-Day Invite'}
              </button>
            </form>
          )}

          {inviteMsg && <div class="account-feedback">{inviteMsg}</div>}

          <div class="admin-tracker-list">
            {invitesList.length === 0 ? (
              <div class="admin-user-sub">No invitations sent yet.</div>
            ) : (
              invitesList.map((inv) => {
                const badgeClass =
                  inv.status === 'accepted'
                    ? 'online'
                    : inv.status === 'pending'
                      ? 'pending'
                      : 'offline'
                return (
                  <div key={inv.id} class="admin-tracker-row">
                    <div class="admin-tracker-info">
                      <div class="admin-user-email">
                        <span>{inv.invitedEmail}</span>
                        <span class={`status-badge ${badgeClass}`}>{inv.status.toUpperCase()}</span>
                      </div>
                      <div class="admin-user-sub">
                        Expires {new Date(inv.expiresAt).toLocaleDateString()}
                        {isAdmin && inv.inviterEmail ? ` • Invited by ${inv.inviterEmail}` : ''}
                        {inv.acceptedAt ? ` • Joined ${new Date(inv.acceptedAt).toLocaleDateString()}` : ''}
                      </div>
                    </div>
                    <div class="admin-user-actions">
                      {inv.status === 'pending' && (
                        <button
                          type="button"
                          class="btn-secondary compact-btn"
                          onClick={() => void handleCopyInviteLink(inv)}
                        >
                          {copiedInviteId === inv.id ? 'Copied!' : 'Copy Link'}
                        </button>
                      )}
                      <button
                        type="button"
                        class="saved-remove-pill"
                        disabled={busy}
                        onClick={() => void handleRevokeInvite(inv.id)}
                      >
                        {inv.status === 'pending' ? 'Revoke' : 'Remove'}
                      </button>
                    </div>
                  </div>
                )
              })
            )}
          </div>
        </section>
      )}

      {/* Section 3: Master Admin Console — strictly gated & categorized */}
      {isAdmin && activeSection === 'admin' && (
        <section id="settings-panel-admin" role="tabpanel" aria-labelledby="settings-tab-admin" class="account-panel admin-panel">
          <div class="section-header">
            <div>
              <div class="eyebrow-tag">MASTER ADMIN CONSOLE</div>
              <h2 class="section-title">Platform Administration</h2>
            </div>
            <div class="admin-sync-actions">
              <button type="button" class="btn-secondary compact-btn" disabled={busy} onClick={() => runSync('trending')}>
                Sync Trending
              </button>
              <button type="button" class="btn-secondary compact-btn" disabled={busy} onClick={() => runSync('anime')}>
                Sync Anime
              </button>
              <button type="button" class="btn-secondary compact-btn" disabled={busy} onClick={() => runSync('iptv')}>
                Verify IPTV
              </button>
              <button type="button" class="btn-secondary compact-btn" disabled={busy} onClick={() => runSync('epg')}>
                Sync EPG
              </button>
            </div>
          </div>

          <div class="admin-subtabs" role="tablist" aria-label="Admin Categories">
            <button
              type="button"
              class={`filter-btn${adminTab === 'users' ? ' active' : ''}`}
              onClick={() => setAdminTab('users')}
            >
              Users &amp; Alerts{unreadNotifCount > 0 ? ` (${unreadNotifCount})` : ''}
            </button>
            <button
              type="button"
              class={`filter-btn${adminTab === 'catalog' ? ' active' : ''}`}
              onClick={() => setAdminTab('catalog')}
            >
              Catalog &amp; Trakt Keys
            </button>
            <button
              type="button"
              class={`filter-btn${adminTab === 'health' ? ' active' : ''}`}
              onClick={() => setAdminTab('health')}
            >
              Health Monitors
            </button>
          </div>

          {adminStatusMsg && <div class="account-feedback">{adminStatusMsg}</div>}

          {adminTab === 'users' && (
            <div class="admin-grid">
              {/* Backend Health Notifications */}
              <div class="admin-card">
                <div class="admin-tracker-header">
                  <div>
                    <h3 class="admin-card-title">System Alerts ({unreadNotifCount} unread)</h3>
                    <div class="admin-user-sub">
                      Automatic alerts when broken episodes or channels are quarantined.
                    </div>
                  </div>
                  {unreadNotifCount > 0 && (
                    <button
                      type="button"
                      class="btn-secondary compact-btn"
                      disabled={busy}
                      onClick={() => void handleMarkNotificationsRead()}
                    >
                      Mark All Read
                    </button>
                  )}
                </div>
                <div class="admin-user-list">
                  {adminNotifications.length === 0 ? (
                    <div class="admin-user-sub">No backend alerts yet.</div>
                  ) : (
                    adminNotifications.slice(0, 20).map((n) => (
                      <div key={n.id} class={`admin-tracker-row${n.isRead ? '' : ' is-unread'}`}>
                        <div class="admin-tracker-info">
                          <div class="admin-user-email">
                            <span>{n.title}</span>
                            <span class={`status-badge ${n.severity === 'critical' ? 'offline' : n.severity === 'warning' ? 'pending' : 'online'}`}>
                              {n.kind}
                            </span>
                          </div>
                          <div class="admin-user-sub">
                            {n.message} • {new Date(n.createdAt).toLocaleString()}
                          </div>
                        </div>
                        {!n.isRead && (
                          <div class="admin-user-actions">
                            <button
                              type="button"
                              class="btn-secondary compact-btn"
                              onClick={() => void handleMarkNotificationsRead(n.id)}
                            >
                              Mark Read
                            </button>
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Users Approval & Management */}
              <div class="admin-card">
                <h3 class="admin-card-title">Users &amp; Approvals ({adminUsers.length})</h3>
                <div class="admin-user-list">
                  {adminUsers.map((u) => (
                    <div key={u.id} class="admin-user-row">
                      <div>
                        <div class="admin-user-email">
                          {u.email} <span class={`status-badge ${u.status}`}>{u.status}</span>
                        </div>
                        <div class="admin-user-sub">
                          {u.displayName || 'User'}
                          {u.username ? ` (@${u.username})` : ''} • {u.role} • {u.authProvider}
                          {u.invitedByEmail ? ` • Invited by ${u.invitedByEmail}` : ''}
                        </div>
                      </div>
                      <div class="admin-user-actions">
                        {u.status !== 'approved' && (
                          <button type="button" class="btn-primary compact-btn" onClick={() => handleApproveUser(u.id, 'approved')}>
                            Approve
                          </button>
                        )}
                        {u.status === 'pending' && (
                          <button type="button" class="btn-secondary compact-btn" onClick={() => handleApproveUser(u.id, 'rejected')}>
                            Reject
                          </button>
                        )}
                        {u.id !== user?.id && (
                          <button type="button" class="saved-remove-pill" onClick={() => handleDeleteUser(u.id)}>
                            Delete
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {adminTab === 'catalog' && (
            <div class="admin-grid">
              {/* Catalog & Player Link / Iframe Manager */}
              <div class="admin-card">
                <h3 class="admin-card-title">Add Title &amp; Attach Stream Source</h3>
                <form class="admin-stack-form" onSubmit={handleCreateTitle}>
                  <div class="admin-inline-row">
                    <input
                      type="text"
                      class="search-input"
                      placeholder="New Title Name"
                      value={newMediaTitle}
                      onInput={(e) => setNewMediaTitle((e.target as HTMLInputElement).value)}
                    />
                    <div class="settings-inline-strip" role="radiogroup" aria-label="New Title Category">
                      {(['movies', 'series', 'anime'] as const).map((cat) => (
                        <button
                          key={`new-cat-${cat}`}
                          type="button"
                          role="radio"
                          aria-checked={newMediaCategory === cat}
                          class={`settings-square-opt${newMediaCategory === cat ? ' active' : ''}`}
                          onClick={() => setNewMediaCategory(cat)}
                        >
                          {cat.charAt(0).toUpperCase() + cat.slice(1)}
                        </button>
                      ))}
                    </div>
                    <button type="submit" class="btn-secondary compact-btn" disabled={busy}>
                      Create Title
                    </button>
                  </div>
                </form>

                <form class="admin-stack-form" onSubmit={handleAddSource}>
                  <input
                    type="search"
                    class="search-input"
                    placeholder="Filter titles to attach link…"
                    aria-label="Filter catalog titles"
                    value={adminCatalogSearch}
                    onInput={(e) => setAdminCatalogSearch((e.target as HTMLInputElement).value)}
                  />
                  <div class="settings-title-picker" role="listbox" aria-label="Select catalog title">
                    {catalog
                      .filter((item) => {
                        const qLow = adminCatalogSearch.trim().toLowerCase()
                        if (!qLow) return true
                        return (item.title ?? '').toLowerCase().includes(qLow) || (item.category ?? '').toLowerCase().includes(qLow)
                      })
                      .slice(0, 30)
                      .map((item) => (
                        <button
                          key={`pick-${item.id}`}
                          type="button"
                          role="option"
                          aria-selected={selectedMediaId === item.id}
                          class={`settings-title-pick-item${selectedMediaId === item.id ? ' active' : ''}`}
                          onClick={() => setSelectedMediaId(item.id)}
                        >
                          <span>{item.title}</span>
                          <span class="admin-user-sub">{item.category}</span>
                        </button>
                      ))}
                  </div>
                  <div class="admin-inline-row">
                    <div class="settings-inline-strip" role="radiogroup" aria-label="Stream Source Type">
                      {([
                        { id: 'iframe', label: 'Iframe Embed' },
                        { id: 'hls', label: 'HLS (.m3u8)' },
                        { id: 'direct_url', label: 'Direct URL' },
                      ] as const).map((stOpt) => (
                        <button
                          key={`st-${stOpt.id}`}
                          type="button"
                          role="radio"
                          aria-checked={sourceType === stOpt.id}
                          class={`settings-square-opt${sourceType === stOpt.id ? ' active' : ''}`}
                          onClick={() => setSourceType(stOpt.id)}
                        >
                          {stOpt.label}
                        </button>
                      ))}
                    </div>
                    <input
                      type="text"
                      class="search-input"
                      placeholder="Label (e.g. Server 1)"
                      value={sourceLabel}
                      onInput={(e) => setSourceLabel((e.target as HTMLInputElement).value)}
                    />
                  </div>
                  <input
                    type="url"
                    required
                    class="search-input"
                    placeholder="https://... (player iframe URL, .m3u8, or MP4)"
                    value={sourceUrl}
                    onInput={(e) => setSourceUrl((e.target as HTMLInputElement).value)}
                  />
                  <button type="submit" class="btn-primary compact-btn" disabled={busy}>
                    Attach Source Link
                  </button>
                </form>
              </div>

              {/* Optional Trakt.tv Credentials Settings Card */}
              <div class="admin-card">
                <div class="admin-tracker-header">
                  <div>
                    <h3 class="admin-card-title">Trakt.tv API Credentials</h3>
                    <div class="admin-user-sub">
                      Status:{' '}
                      <strong>
                        {traktSettings?.oauthEnabled
                          ? 'Full OAuth Enabled'
                          : traktSettings?.configured
                            ? 'Public API Only'
                            : 'Not Configured'}
                      </strong>{' '}
                      • Source: {traktSettings?.source || 'none'}
                      {traktSettings?.clientIdMasked ? ` • ID: ${traktSettings.clientIdMasked}` : ''}
                    </div>
                  </div>
                  {traktSettings?.configured && (
                    <button type="button" class="saved-remove-pill" disabled={busy} onClick={() => void handleClearTraktSettings()}>
                      Clear Keys
                    </button>
                  )}
                </div>

                <form class="admin-stack-form" onSubmit={handleSaveTraktSettings}>
                  <input
                    type="text"
                    class="search-input"
                    placeholder={traktSettings?.clientIdMasked ? `Trakt Client ID (current: ${traktSettings.clientIdMasked})` : 'Trakt Client ID'}
                    value={traktCidInput}
                    onInput={(e) => setTraktCidInput((e.target as HTMLInputElement).value)}
                  />
                  <input
                    type="password"
                    class="search-input"
                    placeholder={traktSettings?.clientSecretSet ? 'Trakt Client Secret (stored — leave blank to keep)' : 'Trakt Client Secret (optional for OAuth)'}
                    value={traktSecInput}
                    onInput={(e) => setTraktSecInput((e.target as HTMLInputElement).value)}
                  />
                  <input
                    type="text"
                    class="search-input"
                    placeholder="Pinned Curated Trakt List (e.g. popular or username/list-slug)"
                    value={traktCuratedInput}
                    onInput={(e) => setTraktCuratedInput((e.target as HTMLInputElement).value)}
                  />
                  <label class="admin-user-sub">
                    <input
                      type="checkbox"
                      checked={traktTestConn}
                      onChange={(e) => setTraktTestConn((e.target as HTMLInputElement).checked)}
                    />{' '}
                    Test connection with Trakt before saving
                  </label>
                  <button type="submit" class="btn-primary compact-btn" disabled={busy}>
                    Save Trakt Credentials
                  </button>
                </form>
              </div>
            </div>
          )}

          {adminTab === 'health' && (
            <div class="page-stack">
              <div class="filter-pill health-switcher">
                <button
                  type="button"
                  class={`filter-btn${healthTab === 'channels' ? ' active' : ''}`}
                  onClick={() => setHealthTab('channels')}
                >
                  Live TV ({channelSummary.total})
                </button>
                <button
                  type="button"
                  class={`filter-btn${healthTab === 'videos' ? ' active' : ''}`}
                  onClick={() => setHealthTab('videos')}
                >
                  Videos ({visibleMediaHealth.length})
                </button>
                <button
                  type="button"
                  class={`filter-btn${healthTab === 'episodes' ? ' active' : ''}`}
                  onClick={() => setHealthTab('episodes')}
                >
                  Episodes ({visibleEpisodeHealth.length})
                </button>
              </div>

              {healthTab === 'channels' && (
                <div class="admin-card admin-tracker-card">
                  <div class="admin-tracker-header">
                    <div>
                      <h3 class="admin-card-title">Live TV Channel Health ({channelSummary.total})</h3>
                      <div class="admin-tracker-summary">
                        <span class="status-badge online">ONLINE: {channelSummary.online}</span>
                        <span class="status-badge offline">OFFLINE: {channelSummary.offline}</span>
                        <span class="status-badge disabled">DISABLED: {channelSummary.disabled}</span>
                      </div>
                    </div>
                    <div class="admin-sync-actions">
                      <button type="button" class="btn-secondary compact-btn" disabled={busy} onClick={handleVerifyAllChannels}>
                        Re-verify All
                      </button>
                      <button type="button" class="saved-remove-pill" disabled={busy} onClick={handlePurgeOfflineChannels}>
                        Purge Offline
                      </button>
                    </div>
                  </div>

                  <div class="admin-tracker-toolbar">
                    <div class="filter-pill">
                      {(['all', 'online', 'offline'] as const).map((f) => (
                        <button
                          key={f}
                          type="button"
                          class={`filter-btn${channelFilter === f ? ' active' : ''}`}
                          onClick={() => setChannelFilter(f)}
                        >
                          {f === 'all' ? 'All' : f === 'online' ? 'Online' : 'Offline / Disabled'}
                        </button>
                      ))}
                    </div>
                    <input
                      type="search"
                      class="search-input admin-tracker-search"
                      placeholder="Filter channels by name or category…"
                      value={channelSearch}
                      onInput={(e) => setChannelSearch((e.target as HTMLInputElement).value)}
                    />
                  </div>

                  <div class="admin-tracker-list">
                    {visibleChannels.length === 0 ? (
                      <div class="admin-user-sub">No channels match this filter.</div>
                    ) : (
                      visibleChannels.map((ch) => {
                        const statusClass = ch.adminDisabled ? 'disabled' : ch.isAlive ? 'online' : 'offline'
                        const statusLabel = ch.adminDisabled ? 'DISABLED' : ch.isAlive ? 'ONLINE' : 'OFFLINE'
                        return (
                          <div key={ch.id} class="admin-tracker-row">
                            <div class="admin-tracker-info">
                              <div class="admin-user-email">
                                <span>{ch.name}</span>
                                <span class={`status-badge ${statusClass}`}>{statusLabel}</span>
                                {ch.latencyMs > 0 && <span class="admin-latency-pill">{ch.latencyMs}ms</span>}
                              </div>
                              <div class="admin-user-sub">
                                {ch.category} • {ch.playlistFile || 'manual'}
                                {ch.failCount > 0 ? ` • fails=${ch.failCount}` : ''}
                                {ch.lastError && <span class="admin-err-text"> • {ch.lastError}</span>}
                              </div>
                            </div>
                            <div class="admin-user-actions">
                              <button type="button" class="btn-secondary compact-btn" disabled={busy} onClick={() => void handleProbeChannel(ch)}>
                                Test
                              </button>
                              <button
                                type="button"
                                class="btn-secondary compact-btn"
                                disabled={busy}
                                onClick={() => void handleToggleChannel(ch)}
                              >
                                {ch.adminDisabled || !ch.isAlive ? 'Activate' : 'Deactivate'}
                              </button>
                              <button type="button" class="saved-remove-pill" disabled={busy} onClick={() => void handleDeleteChannel(ch)}>
                                Delete
                              </button>
                            </div>
                          </div>
                        )
                      })
                    )}
                  </div>
                </div>
              )}

              {healthTab === 'videos' && (
                <div class="admin-card admin-tracker-card">
                  <div class="admin-tracker-header">
                    <div>
                      <h3 class="admin-card-title">Video &amp; VOD Playback Health ({visibleMediaHealth.length})</h3>
                      <div class="admin-user-sub">
                        Repeatedly failing videos are automatically quarantined and removed after 3 strikes.
                      </div>
                    </div>
                    <div class="admin-sync-actions">
                      <div class="filter-pill">
                        {(['offline', 'all'] as const).map((f) => (
                          <button
                            key={f}
                            type="button"
                            class={`filter-btn${mediaFilter === f ? ' active' : ''}`}
                            onClick={() => setMediaFilter(f)}
                          >
                            {f === 'offline' ? 'Offline / Disabled' : 'All Videos'}
                          </button>
                        ))}
                      </div>
                      <button type="button" class="saved-remove-pill" disabled={busy} onClick={handlePurgeOfflineMedia}>
                        Purge Offline
                      </button>
                    </div>
                  </div>

                  <div class="admin-tracker-list">
                    {visibleMediaHealth.length === 0 ? (
                      <div class="admin-user-sub">All tracked videos are healthy and playable.</div>
                    ) : (
                      visibleMediaHealth.map((m) => {
                        const statusClass = m.adminDisabled ? 'disabled' : m.isActive ? 'online' : 'offline'
                        const statusLabel = m.adminDisabled ? 'DISABLED' : m.isActive ? 'ONLINE' : 'OFFLINE'
                        return (
                          <div key={m.id} class="admin-tracker-row">
                            <div class="admin-tracker-info">
                              <div class="admin-user-email">
                                <span>{m.title}</span>
                                <span class={`status-badge ${statusClass}`}>{statusLabel}</span>
                              </div>
                              <div class="admin-user-sub">
                                {m.category} • {m.provider} • sources={m.activeSourceCount}
                                {m.failCount > 0 ? ` • fails=${m.failCount}` : ''}
                                {m.lastError && <span class="admin-err-text"> • {m.lastError}</span>}
                              </div>
                            </div>
                            <div class="admin-user-actions">
                              <button
                                type="button"
                                class="btn-secondary compact-btn"
                                disabled={busy}
                                onClick={() => void handleToggleMedia(m)}
                              >
                                {m.adminDisabled || !m.isActive ? 'Activate' : 'Deactivate'}
                              </button>
                              <button type="button" class="saved-remove-pill" disabled={busy} onClick={() => void handleDeleteMedia(m)}>
                                Delete
                              </button>
                            </div>
                          </div>
                        )
                      })
                    )}
                  </div>
                </div>
              )}

              {healthTab === 'episodes' && (
                <div class="admin-card admin-tracker-card">
                  <div class="admin-tracker-header">
                    <div>
                      <h3 class="admin-card-title">Episode Playback Health ({visibleEpisodeHealth.length})</h3>
                      <div class="admin-user-sub">
                        Broken episodes are automatically hidden on failure and logged to System Alerts.
                      </div>
                    </div>
                    <div class="admin-sync-actions">
                      <div class="filter-pill">
                        {(['offline', 'all'] as const).map((f) => (
                          <button
                            key={f}
                            type="button"
                            class={`filter-btn${epFilter === f ? ' active' : ''}`}
                            onClick={() => setEpFilter(f)}
                          >
                            {f === 'offline' ? 'Hidden / Missing' : 'All Episodes'}
                          </button>
                        ))}
                      </div>
                      <button type="button" class="btn-secondary compact-btn" disabled={busy} onClick={() => void handleVerifyEpisodes()}>
                        Verify Episodes
                      </button>
                      <button type="button" class="saved-remove-pill" disabled={busy} onClick={() => void handlePurgeOfflineEpisodes()}>
                        Purge Offline
                      </button>
                    </div>
                  </div>

                  <div class="admin-tracker-list">
                    {visibleEpisodeHealth.length === 0 ? (
                      <div class="admin-user-sub">No hidden or missing episodes detected right now.</div>
                    ) : (
                      visibleEpisodeHealth.map((ep) => {
                        const statusClass =
                          ep.adminDisabled ? 'disabled' : ep.healthStatus === 'online' ? 'online' : 'offline'
                        const statusLabel = ep.healthStatus.toUpperCase()
                        return (
                          <div key={ep.id} class="admin-tracker-row">
                            <div class="admin-tracker-info">
                              <div class="admin-user-email">
                                <span>
                                  {ep.mediaTitle} • S{ep.season} E{ep.episode}
                                </span>
                                <span class={`status-badge ${statusClass}`}>{statusLabel}</span>
                              </div>
                              <div class="admin-user-sub">
                                {ep.provider || 'local'}
                                {ep.episodeTitle ? ` • ${ep.episodeTitle}` : ''}
                                {ep.failCount > 0 ? ` • fails=${ep.failCount}` : ''}
                                {ep.lastError && <span class="admin-err-text"> • {ep.lastError}</span>}
                              </div>
                            </div>
                            <div class="admin-user-actions">
                              <button
                                type="button"
                                class="btn-secondary compact-btn"
                                disabled={busy}
                                onClick={() => void handleToggleEpisode(ep)}
                              >
                                {ep.isHidden || ep.adminDisabled ? 'Restore' : 'Hide'}
                              </button>
                              <button
                                type="button"
                                class="saved-remove-pill"
                                disabled={busy}
                                onClick={() => void handleDeleteEpisodeHealth(ep)}
                              >
                                Delete
                              </button>
                            </div>
                          </div>
                        )
                      })
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  )
}
