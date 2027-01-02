/**
 * YoutubeTVWeb - High Performance Ad-Block & Hardware Playback Guard (Living Room / Leanback)
 * 1. Hardware Codec Guard: Prevents software-only AV1/VP9/HEVC & 4K oversubscription on TV hardware.
 * 2. Fast JSON Pruning: Substring-gated ad payload stripping from /player, /browse, and /next.
 * 3. Event-Driven Ad Skip & Fixed 100vh Viewport Guard on YouTube TV.
 */
(function() {
    'use strict';
    if (window.__yt_adblock_injected) return;
    window.__yt_adblock_injected = true;

    // Disable forced-colors / high-contrast media queries so Chromium WebView & YouTube TV JS
    // never paint solid black text backplates behind titles/descriptions or gray out controls.
    try {
        if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
            const origMatchMedia = window.matchMedia.bind(window);
            const CONTRAST_MEDIA_RE = /forced-colors\s*:\s*active|prefers-contrast\s*:\s*(?:more|high)|inverted-colors\s*:\s*inverted/i;
            window.matchMedia = function(query) {
                const mql = origMatchMedia(query);
                if (typeof query === 'string' && CONTRAST_MEDIA_RE.test(query)) {
                    return {
                        matches: false,
                        media: query,
                        onchange: null,
                        addListener() {},
                        removeListener() {},
                        addEventListener() {},
                        removeEventListener() {},
                        dispatchEvent() { return false; }
                    };
                }
                return mql;
            };
        }
    } catch (e) {
    }

    const HW_CAPS = window.__yt_hw_caps || {
        hwAv1: false,
        hwVp9: false,
        hwHevc: false,
        hwSurround: false,
        maxWidth: 1920,
        maxHeight: 1080,
        maxFps: 30,
        backgroundPlay: false,
        audioOnly: false
    };

    const MAX_VIDEO_WIDTH = Math.min(HW_CAPS.maxWidth || 1920, 1920);
    const MAX_VIDEO_HEIGHT = Math.min(HW_CAPS.maxHeight || 1080, 1080);
    const MAX_VIDEO_FPS = HW_CAPS.maxFps || 30;

    // Audio policy. false = never rewrite loudness metadata, DRC flags or audio format lists,
    // so YouTube's own loudness controller always sees a coherent stream description.
    // The MSE codec guard below still steers playback to hardware-friendly stereo AAC-LC.
    const AUDIO_TAMPER = false;

    let bgPlayEnabled = !!HW_CAPS.backgroundPlay;
    let audioOnlyEnabled = !!HW_CAPS.audioOnly;
    try {
        if (typeof window !== 'undefined' && window.AndroidHub &&
            typeof window.AndroidHub.getPlaybackModesJson === 'function') {
            const liveModes = JSON.parse(window.AndroidHub.getPlaybackModesJson());
            if (liveModes && typeof liveModes === 'object') {
                if (typeof liveModes.backgroundPlay === 'boolean') bgPlayEnabled = liveModes.backgroundPlay;
                if (typeof liveModes.audioOnly === 'boolean') audioOnlyEnabled = liveModes.audioOnly;
            }
        }
    } catch (e) {
    }

    function isYouTubeMusicPage() {
        return typeof window !== 'undefined' &&
            !!window.location &&
            String(window.location.hostname || '').toLowerCase() === 'music.youtube.com';
    }

    function isEffectiveBgPlay() {
        return bgPlayEnabled && (isYouTubeTvPage() || isYouTubeMusicPage());
    }

    function isEffectiveAudioOnly() {
        return audioOnlyEnabled && isYouTubeMusicPage();
    }

    // 0a. Background Playback Visibility Guard (strictly scoped to YouTube Music)
    try {
        const docProto = typeof Document !== 'undefined' ? Document.prototype : null;
        const hiddenDesc = docProto && Object.getOwnPropertyDescriptor(docProto, 'hidden');
        const visDesc = docProto && Object.getOwnPropertyDescriptor(docProto, 'visibilityState');
        if (hiddenDesc && hiddenDesc.get) {
            Object.defineProperty(document, 'hidden', {
                get: function() {
                    return isEffectiveBgPlay() ? false : hiddenDesc.get.call(this);
                },
                configurable: true
            });
        }
        if (visDesc && visDesc.get) {
            Object.defineProperty(document, 'visibilityState', {
                get: function() {
                    return isEffectiveBgPlay() ? 'visible' : visDesc.get.call(this);
                },
                configurable: true
            });
        }
        const swallowBgVisibility = function(ev) {
            if (isEffectiveBgPlay()) {
                ev.stopImmediatePropagation();
            }
        };
        document.addEventListener('visibilitychange', swallowBgVisibility, true);
        document.addEventListener('webkitvisibilitychange', swallowBgVisibility, true);
        window.addEventListener('visibilitychange', swallowBgVisibility, true);
        window.addEventListener('pagehide', swallowBgVisibility, true);
    } catch (e) {
    }

    // 0. Hardware Codec, Clean Stereo Audio, Frame-Rate & Display Resolution Guard
    // Forces hardware-accelerated H.264 (avc1) <=1080p@30fps and hardware-friendly stereo AAC-LC
    // (mp4a.40.2 <=2ch, 256k itag 141 > 128k itag 140), while blocking surround passthrough
    // (ac-3/ec-3/ac-4/5.1/Atmos), software WebM/MP4 Opus (251), SBR HE-AAC (mp4a.40.5),
    // xHE-AAC (mp4a.40.42), Vorbis, FLAC/ALAC, and low-bitrate (<96kbps) audio tracks.
    const AVC_HEX_RE = /avc1\.[0-9a-f]{4}([0-9a-f]{2})/i;
    const SURROUND_AC3_RE = /(?:^|[",\s;=])(ec-3|ec\+3|eac3|ac-3|ac3)(?:[",\s;]|$)/i;
    const ALWAYS_BLOCKED_AUDIO_RE = /(?:^|[",\s;=])(ac-4(?:\.[^",\s;]+)?|dtsc|dtse|dtsx|dts|iamf|mlpa)(?:[",\s;]|$)/i;
    const NON_AAC_LC_AUDIO_RE = /(?:^|[",\s;=])(opus|vorbis|flac|alac|mp4a\.40\.5|mp4a\.40\.29|mp4a\.40\.42)(?:[",\s;]|$)/i;
    const AAC_LC_CODEC_RE = /mp4a\.40\.0?2(?![0-9])/i;
    const SURROUND_AUDIO_ITAGS = new Set([256, 258, 325, 327, 328, 338, 380]);
    const COBALT_PARAM_KEYS_RE = /^(width|height|framerate|bitrate|eotf|cryptoblockformat|decode-to-texture|experimental|tunnelmode|spatialrendering|min_bitrate|max_bitrate)\s*=/i;

    // Tracks stereo non-Dolby fallback codecs ONLY when a stream has zero stereo AAC-LC tracks,
    // ensuring sanitizeStreamingAudio's stereo fallback stays playable in MSE/canPlayType/decodingInfo.
    const fallbackAllowedAudioCodecs = new Set();

    function isYouTubeTvPage() {
        return typeof window !== 'undefined' &&
            !!window.location &&
            String(window.location.hostname || '').includes('youtube.com') &&
            String(window.location.pathname || '').startsWith('/tv');
    }

    // Request sustained 'playback' AudioContext buffer depth on YouTube TV & Music so
    // WebAudio (wa) loudness scaling does not underrun/crackle under tiny 'interactive' buffers.
    function createPlaybackAudioContextProxy(OrigAC) {
        if (typeof OrigAC !== 'function' || OrigAC.__ytPlaybackLatencyWrapped) return OrigAC;
        const wrapped = new Proxy(OrigAC, {
            construct: function(target, args, newTarget) {
                let nextArgs = args;
                try {
                    if (!args || args.length === 0 || args[0] === undefined) {
                        nextArgs = [{ latencyHint: 'playback' }];
                    } else if (args[0] && typeof args[0] === 'object' &&
                        (args[0].latencyHint === undefined || args[0].latencyHint === 'interactive')) {
                        nextArgs = [Object.assign({}, args[0], { latencyHint: 'playback' })].concat(Array.prototype.slice.call(args, 1));
                    }
                    return Reflect.construct(target, nextArgs, newTarget);
                } catch (e) {
                    return Reflect.construct(target, args || [], newTarget);
                }
            }
        });
        try {
            Object.defineProperty(wrapped, '__ytPlaybackLatencyWrapped', { value: true });
        } catch (e) {
        }
        return wrapped;
    }

    // Direct Audio (bypass Web Audio "wa") is ON by default on YouTube TV/Music to prevent
    // WebView WebAudio render-thread underruns, pauses, and crackle.
    // Toggle from StreamOS Settings or localStorage.streamos_no_webaudio = '0' / '1'.
    const NO_WEBAUDIO = (function () {
        try {
            const val = window.localStorage.getItem('streamos_no_webaudio');
            return val === null ? true : val !== '0';
        } catch (e) {
            return true;
        }
    })();
    const ALLOW_OPUS = (function () {
        try { return window.localStorage.getItem('streamos_allow_opus') === '1'; } catch (e) { return false; }
    })();
    if (NO_WEBAUDIO && typeof window !== 'undefined' && (isYouTubeTvPage() || isYouTubeMusicPage())) {
        try {
            Object.defineProperty(window, 'AudioContext', { value: undefined, writable: true, configurable: true });
            Object.defineProperty(window, 'webkitAudioContext', { value: undefined, writable: true, configurable: true });
        } catch (e) {
        }
    }

    if (!NO_WEBAUDIO && typeof window !== 'undefined' && (isYouTubeTvPage() || isYouTubeMusicPage())) {
        try {
            const origAc = window.AudioContext;
            if (typeof origAc === 'function') {
                const proxiedAc = createPlaybackAudioContextProxy(origAc);
                window.AudioContext = proxiedAc;
                if (window.webkitAudioContext === origAc) {
                    window.webkitAudioContext = proxiedAc;
                }
            }
            if (typeof window.webkitAudioContext === 'function' && window.webkitAudioContext !== window.AudioContext) {
                window.webkitAudioContext = createPlaybackAudioContextProxy(window.webkitAudioContext);
            }
        } catch (e) {
        }
    }

    function parseChannelCount(val) {
        if (val === undefined || val === null || val === '') return 0;
        if (typeof val === 'number') return isFinite(val) ? val : 0;
        const s = String(val).trim().replace(/^["']|["']$/g, '');
        if (!/^\d+(?:\.\d+)*$/.test(s)) return 0;
        const parts = s.split('.');
        let total = 0;
        for (let i = 0; i < parts.length; i++) {
            total += parseInt(parts[i], 10);
        }
        return total;
    }

    function isBlockedAudioCodecMime(mime) {
        if (!mime || typeof mime !== 'string') return false;
        const m = mime.toLowerCase();
        if (ALWAYS_BLOCKED_AUDIO_RE.test(m)) {
            return true;
        }
        if (!HW_CAPS.hwSurround && SURROUND_AC3_RE.test(m)) {
            return true;
        }
        const nonAacMatch = m.match(NON_AAC_LC_AUDIO_RE);
        if (nonAacMatch) {
            const codec = nonAacMatch[1].toLowerCase();
            if (!(ALLOW_OPUS && codec === 'opus') && !fallbackAllowedAudioCodecs.has(codec)) {
                return true;
            }
        }
        // Force fMP4 stereo AAC-LC (140/141); block WebM audio unless non-AAC stereo fallback or ALLOW_OPUS is active
        if (m.startsWith('audio/webm') && !(ALLOW_OPUS && !m.includes('vorbis')) && !fallbackAllowedAudioCodecs.has('audio/webm')) {
            return true;
        }
        return false;
    }

    function isBlockedCodecMime(mime) {
        if (!mime || typeof mime !== 'string') return false;
        const m = mime.toLowerCase();
        if (isBlockedAudioCodecMime(m)) {
            return true;
        }
        if (!HW_CAPS.hwAv1 && (m.includes('av01') || m.includes('av1'))) {
            return true;
        }
        if (!HW_CAPS.hwVp9 && (m.includes('vp09') || m.includes('vp9'))) {
            return true;
        }
        if (!HW_CAPS.hwHevc && (m.includes('hev1') || m.includes('hvc1') || m.includes('hevc'))) {
            return true;
        }
        // Reject H.264 Level >= 4.2 (0x2a = 42 = 1080p60 / 4K HFR) when capped at <=30fps
        if (MAX_VIDEO_FPS <= 30) {
            const avcMatch = m.match(AVC_HEX_RE);
            if (avcMatch && parseInt(avcMatch[1], 16) >= 0x2a) {
                return true;
            }
        }
        return false;
    }

    function checkAndStripCobaltMseParams(mime) {
        if (!mime || typeof mime !== 'string') return { allowed: false, cleanMime: '' };
        const m = mime.toLowerCase();
        // Reject Cobalt's deliberate invalid feature-probe values and WebGL decode-to-texture
        // so YouTube TV trusts MSE limits and uses zero-copy hardware punch-out video.
        if (m.includes('catavision') || m.includes('invalidformat') ||
            m.includes('decode-to-texture=nope') || m.includes('decode-to-texture=true') ||
            m.includes('experimental=invalid') ||
            /;\s*spatialrendering\s*=\s*"?(?:true|1)"?/i.test(m)) {
            return { allowed: false, cleanMime: '' };
        }
        const maxW = isEffectiveAudioOnly() ? 256 : MAX_VIDEO_WIDTH;
        const maxH = isEffectiveAudioOnly() ? 240 : MAX_VIDEO_HEIGHT;

        const wMatch = m.match(/;\s*width\s*=\s*"?(\d+)/);
        if (wMatch && parseInt(wMatch[1], 10) > maxW) return { allowed: false, cleanMime: '' };

        const hMatch = m.match(/;\s*height\s*=\s*"?(\d+)/);
        if (hMatch && parseInt(hMatch[1], 10) > maxH) return { allowed: false, cleanMime: '' };

        const fpsMatch = m.match(/;\s*framerate\s*=\s*"?(\d+(?:\.\d+)?)/);
        if (fpsMatch && parseFloat(fpsMatch[1]) > MAX_VIDEO_FPS) return { allowed: false, cleanMime: '' };

        const brMatch = m.match(/;\s*bitrate\s*=\s*"?(\d+)/);
        if (brMatch && parseInt(brMatch[1], 10) > 20000000) return { allowed: false, cleanMime: '' };

        const chMatch = m.match(/;\s*channels\s*=\s*"?(\d+(?:\.\d+)*)"?/);
        if (!HW_CAPS.hwSurround && chMatch && parseChannelCount(chMatch[1]) > 2) {
            return { allowed: false, cleanMime: '' };
        }

        if (m.indexOf(';') === -1) {
            return { allowed: true, cleanMime: mime };
        }
        const parts = mime.split(';');
        const kept = [];
        for (let i = 0; i < parts.length; i++) {
            const trimmed = parts[i].trim();
            if (i === 0 || !COBALT_PARAM_KEYS_RE.test(trimmed)) {
                kept.push(parts[i]);
            }
        }
        return { allowed: true, cleanMime: kept.join(';') };
    }

    if (typeof window.MediaSource === 'function' && typeof window.MediaSource.isTypeSupported === 'function') {
        const origIsTypeSupported = window.MediaSource.isTypeSupported.bind(window.MediaSource);
        window.MediaSource.isTypeSupported = function(mimeType) {
            if (isBlockedCodecMime(mimeType)) {
                return false;
            }
            const cobaltCheck = checkAndStripCobaltMseParams(mimeType);
            if (!cobaltCheck.allowed) {
                return false;
            }
            return origIsTypeSupported(cobaltCheck.cleanMime);
        };
    }

    if (typeof HTMLMediaElement !== 'undefined' && HTMLMediaElement.prototype &&
        typeof HTMLMediaElement.prototype.canPlayType === 'function') {
        const origCanPlayType = HTMLMediaElement.prototype.canPlayType;
        HTMLMediaElement.prototype.canPlayType = function(mimeType) {
            if (isBlockedCodecMime(mimeType)) {
                return '';
            }
            const cobaltCheck = checkAndStripCobaltMseParams(mimeType);
            if (!cobaltCheck.allowed) {
                return '';
            }
            return origCanPlayType.call(this, cobaltCheck.cleanMime);
        };
    }

    if (navigator.mediaCapabilities && typeof navigator.mediaCapabilities.decodingInfo === 'function') {
        const origDecodingInfo = navigator.mediaCapabilities.decodingInfo.bind(navigator.mediaCapabilities);
        navigator.mediaCapabilities.decodingInfo = async function(config) {
            let cleanConfig = config;
            const audioCfg = config && config.audio;
            if (audioCfg) {
                if (audioCfg.spatialRendering === true) {
                    return { supported: false, smooth: false, powerEfficient: false };
                }
                if (!HW_CAPS.hwSurround && parseChannelCount(audioCfg.channels) > 2) {
                    return { supported: false, smooth: false, powerEfficient: false };
                }
                if (audioCfg.contentType) {
                    if (isBlockedCodecMime(audioCfg.contentType)) {
                        return { supported: false, smooth: false, powerEfficient: false };
                    }
                    const audioCheck = checkAndStripCobaltMseParams(audioCfg.contentType);
                    if (!audioCheck.allowed) {
                        return { supported: false, smooth: false, powerEfficient: false };
                    }
                    if (audioCheck.cleanMime !== audioCfg.contentType) {
                        cleanConfig = Object.assign({}, cleanConfig, {
                            audio: Object.assign({}, audioCfg, { contentType: audioCheck.cleanMime })
                        });
                    }
                }
            }
            const videoCfg = config && config.video;
            if (videoCfg) {
                if (videoCfg.contentType) {
                    if (isBlockedCodecMime(videoCfg.contentType)) {
                        return { supported: false, smooth: false, powerEfficient: false };
                    }
                    const videoCheck = checkAndStripCobaltMseParams(videoCfg.contentType);
                    if (!videoCheck.allowed) {
                        return { supported: false, smooth: false, powerEfficient: false };
                    }
                    if (videoCheck.cleanMime !== videoCfg.contentType) {
                        cleanConfig = Object.assign({}, cleanConfig, {
                            video: Object.assign({}, videoCfg, { contentType: videoCheck.cleanMime })
                        });
                    }
                }
                if (videoCfg.framerate && Number(videoCfg.framerate) > MAX_VIDEO_FPS + 1) {
                    return { supported: false, smooth: false, powerEfficient: false };
                }
                if ((videoCfg.width && videoCfg.width > MAX_VIDEO_WIDTH) ||
                    (videoCfg.height && videoCfg.height > MAX_VIDEO_HEIGHT)) {
                    return { supported: false, smooth: false, powerEfficient: false };
                }
                const info = await origDecodingInfo(cleanConfig);
                if (isEffectiveAudioOnly() &&
                    ((videoCfg.width && videoCfg.width > 256) ||
                     (videoCfg.height && videoCfg.height > 240))) {
                    return {
                        supported: info ? info.supported : true,
                        smooth: false,
                        powerEfficient: false
                    };
                }
                return info;
            }
            return origDecodingInfo(cleanConfig);
        };
    }

    // 0b. Crisp High-Res Thumbnail & Cover Upgrade for YouTube TV
    // - Strips downscaling ?sqp= params from hq720 thumbnails for true 1280x720 output
    // - Upgrades low-res default/mqdefault/hqdefault/sddefault thumbs to hq720 with safe 404 & 120x90 fallback
    // - Upgrades low-res yt3.ggpht.com / yt3.googleusercontent.com / lh3.googleusercontent.com avatars, posters & banners
    // - Covers <img> .src, setAttribute('src'), CSS background/background-image (ytlr-img), and JSON thumbnails[]
    const YT_THUMB_LOW_RE = /^((?:https?:)?\/\/i\d*\.ytimg\.com\/vi(_webp)?\/([^/]+)\/)(?:default|mqdefault|hqdefault|sddefault)(_live)?\.(jpg|webp)(?:\?.*)?$/i;
    const YT_THUMB_HQ720_SQP_RE = /^((?:https?:)?\/\/i\d*\.ytimg\.com\/vi(_webp)?\/([^/]+)\/)(hq720(_live)?)\.(jpg|webp)\?.+$/i;
    const YT_THUMB_HQ720_CLEAN_RE = /^((?:https?:)?\/\/i\d*\.ytimg\.com\/vi(_webp)?\/([^/]+)\/)(hq720(_live)?)\.(jpg|webp)$/i;
    const YT_AVATAR_RE = /^((?:https?:)?\/\/(?:yt3\.ggpht\.com|yt3\.googleusercontent\.com|lh3\.googleusercontent\.com)\/[^=]+=(?:[^?\s]*?-)?)s(\d+)(-.*)?$/i;
    const YT_BANNER_W_RE = /^((?:https?:)?\/\/(?:yt3\.ggpht\.com|yt3\.googleusercontent\.com|lh3\.googleusercontent\.com)\/[^=]+=(?:[^?\s]*?-)?)w(\d+)(-fcrop64=.*)$/i;
    const YT_COVER_WH_RE = /^((?:https?:)?\/\/(?:yt3\.ggpht\.com|yt3\.googleusercontent\.com|lh3\.googleusercontent\.com)\/[^=]+=(?:[^?\s]*?-)?)w(\d+)-h(\d+)(-.*)?$/i;
    const CSS_URL_RE = /url\(\s*(['"]?)((?:https?:)?\/\/[^'")\s]+)\1\s*\)/i;

    const failedHdThumbKeys = new Set();
    const verifiedHdThumbKeys = new Set();
    const strippedThumbFallbackMap = new Map();
    const MAX_THUMB_CACHE = 500;

    function rememberThumbKey(set, key) {
        if (!key) return;
        if (set.size >= MAX_THUMB_CACHE) {
            set.clear();
        }
        set.add(key);
    }

    function rememberStrippedFallback(upgradedUrl, origUrl) {
        if (!upgradedUrl || !origUrl || upgradedUrl === origUrl) return;
        if (strippedThumbFallbackMap.size >= MAX_THUMB_CACHE) {
            strippedThumbFallbackMap.clear();
        }
        strippedThumbFallbackMap.set(upgradedUrl, origUrl);
    }

    function analyzeYtThumbUrl(url) {
        if (typeof url !== 'string' || url.length < 20) {
            return { upgraded: url, key: '', safeDirect: true, targetWidth: 0, targetHeight: 0 };
        }
        const m720 = url.match(YT_THUMB_HQ720_SQP_RE);
        if (m720) {
            const key = `${m720[3]}:${m720[2] ? 'w' : 'j'}${m720[5] ? ':l' : ''}`;
            if (failedHdThumbKeys.has(key)) {
                return { upgraded: url, key, safeDirect: true, targetWidth: 0, targetHeight: 0 };
            }
            const upgraded = `${m720[1]}${m720[4]}.${m720[6]}`;
            rememberStrippedFallback(upgraded, url);
            return {
                upgraded,
                key,
                safeDirect: verifiedHdThumbKeys.has(key),
                targetWidth: 1280,
                targetHeight: 720
            };
        }
        const mLow = url.match(YT_THUMB_LOW_RE);
        if (mLow) {
            const live = mLow[4] || '';
            const key = `${mLow[3]}:${mLow[2] ? 'w' : 'j'}${live ? ':l' : ''}`;
            if (failedHdThumbKeys.has(key)) {
                return { upgraded: url, key, safeDirect: true, targetWidth: 0, targetHeight: 0 };
            }
            const upgraded = `${mLow[1]}hq720${live}.${mLow[5]}`;
            rememberStrippedFallback(upgraded, url);
            return {
                upgraded,
                key,
                safeDirect: verifiedHdThumbKeys.has(key),
                targetWidth: 1280,
                targetHeight: 720
            };
        }
        const mBanner = url.match(YT_BANNER_W_RE);
        if (mBanner) {
            const curW = parseInt(mBanner[2], 10);
            if (curW > 0 && curW < 1280) {
                return {
                    upgraded: `${mBanner[1]}w1280${mBanner[3]}`,
                    key: '',
                    safeDirect: true,
                    targetWidth: 1280,
                    targetHeight: 0
                };
            }
            return { upgraded: url, key: '', safeDirect: true, targetWidth: 0, targetHeight: 0 };
        }
        const mCover = url.match(YT_COVER_WH_RE);
        if (mCover) {
            const curW = parseInt(mCover[2], 10);
            const curH = parseInt(mCover[3], 10);
            const maxDim = Math.max(curW, curH);
            if (curW > 0 && curH > 0 && maxDim < 720) {
                const scale = 720 / maxDim;
                const newW = Math.round(curW * scale);
                const newH = Math.round(curH * scale);
                return {
                    upgraded: `${mCover[1]}w${newW}-h${newH}${mCover[4] || ''}`,
                    key: '',
                    safeDirect: true,
                    targetWidth: newW,
                    targetHeight: newH
                };
            }
            return { upgraded: url, key: '', safeDirect: true, targetWidth: 0, targetHeight: 0 };
        }
        const mAvatar = url.match(YT_AVATAR_RE);
        if (mAvatar) {
            const curS = parseInt(mAvatar[2], 10);
            // Never downgrade s0 (Google FIFE original-resolution sentinel)
            if (curS > 0 && curS < 512) {
                return {
                    upgraded: `${mAvatar[1]}s512${mAvatar[3] || ''}`,
                    key: '',
                    safeDirect: true,
                    targetWidth: 512,
                    targetHeight: 512
                };
            }
        }
        return { upgraded: url, key: '', safeDirect: true, targetWidth: 0, targetHeight: 0 };
    }

    function upgradeYtThumbUrl(url) {
        return analyzeYtThumbUrl(url).upgraded;
    }

    let nativeImgSrcSet = null;
    let nativeImgSrcGet = null;

    function bindImgFallbackListeners(img) {
        if (img.__ytThumbListenersBound) return;
        img.__ytThumbListenersBound = true;
        img.addEventListener('error', function onThumbErr() {
            if (this.__ytThumbUpgraded && this.__ytThumbOrig &&
                nativeImgSrcGet && nativeImgSrcGet.call(this) === this.__ytThumbUpgraded) {
                rememberThumbKey(failedHdThumbKeys, this.__ytThumbKey);
                const orig = this.__ytThumbOrig;
                this.__ytThumbUpgraded = '';
                nativeImgSrcSet.call(this, orig);
            }
        });
        img.addEventListener('load', function onThumbLoad() {
            if (!this.__ytThumbUpgraded || !nativeImgSrcGet ||
                nativeImgSrcGet.call(this) !== this.__ytThumbUpgraded) {
                return;
            }
            if (this.naturalWidth === 120 && this.naturalHeight === 90 && this.__ytThumbOrig) {
                // YouTube serves a 120x90 grey placeholder when hq720 is unavailable on legacy SD videos
                rememberThumbKey(failedHdThumbKeys, this.__ytThumbKey);
                const orig = this.__ytThumbOrig;
                this.__ytThumbUpgraded = '';
                nativeImgSrcSet.call(this, orig);
            } else if (this.naturalWidth >= 640) {
                rememberThumbKey(verifiedHdThumbKeys, this.__ytThumbKey);
            }
        });
    }

    function applyUpgradedImgSrc(img, val) {
        if (typeof val !== 'string') {
            img.__ytThumbOrig = '';
            img.__ytThumbUpgraded = '';
            img.__ytThumbKey = '';
            return nativeImgSrcSet.call(img, val);
        }
        const info = analyzeYtThumbUrl(val);
        if (info.upgraded !== val) {
            img.__ytThumbOrig = val;
            img.__ytThumbUpgraded = info.upgraded;
            img.__ytThumbKey = info.key;
            bindImgFallbackListeners(img);
            return nativeImgSrcSet.call(img, info.upgraded);
        }
        // Protect already-stripped hq720 URLs (e.g. from upgradeThumbArray in JSON) so 404/120x90 still recovers
        const mClean720 = val.match(YT_THUMB_HQ720_CLEAN_RE);
        if (mClean720) {
            const key = `${mClean720[3]}:${mClean720[2] ? 'w' : 'j'}${mClean720[5] ? ':l' : ''}`;
            const fallbackUrl = strippedThumbFallbackMap.get(val) ||
                `${mClean720[1]}hqdefault${mClean720[5] || ''}.${mClean720[6]}`;
            if (failedHdThumbKeys.has(key)) {
                img.__ytThumbOrig = '';
                img.__ytThumbUpgraded = '';
                img.__ytThumbKey = '';
                return nativeImgSrcSet.call(img, fallbackUrl);
            }
            if (!verifiedHdThumbKeys.has(key)) {
                img.__ytThumbOrig = fallbackUrl;
                img.__ytThumbUpgraded = val;
                img.__ytThumbKey = key;
                bindImgFallbackListeners(img);
                return nativeImgSrcSet.call(img, val);
            }
        }
        img.__ytThumbOrig = '';
        img.__ytThumbUpgraded = '';
        img.__ytThumbKey = '';
        return nativeImgSrcSet.call(img, val);
    }

    try {
        const imgSrcDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
        if (imgSrcDesc && imgSrcDesc.set && imgSrcDesc.get) {
            nativeImgSrcSet = imgSrcDesc.set;
            nativeImgSrcGet = imgSrcDesc.get;
            Object.defineProperty(HTMLImageElement.prototype, 'src', {
                get: function() {
                    return nativeImgSrcGet.call(this);
                },
                set: function(val) {
                    return applyUpgradedImgSrc(this, val);
                },
                configurable: true,
                enumerable: true
            });
        }
        const origSetAttr = Element.prototype.setAttribute;
        if (typeof origSetAttr === 'function' && nativeImgSrcSet) {
            Element.prototype.setAttribute = function(name, value) {
                if (this instanceof HTMLImageElement && typeof name === 'string' &&
                    name.toLowerCase() === 'src' && typeof value === 'string') {
                    applyUpgradedImgSrc(this, value);
                    return;
                }
                return origSetAttr.call(this, name, value);
            };
        }
    } catch (e) {
    }

    // Hook CSS background / background-image (used heavily by YouTube TV ytlr-img / ytlr-thumbnail-details)
    const pendingBgProbes = new Map();
    function probeAndApplyCssBg(styleDecl, origBgVal, origUrl, upgradedUrl, key, applyNative) {
        const swap = () => {
            try {
                const currentImg = styleDecl.backgroundImage || '';
                const currentBg = styleDecl.background || '';
                if (currentImg.indexOf(origUrl) !== -1 || currentBg.indexOf(origUrl) !== -1) {
                    applyNative(origBgVal.replace(origUrl, upgradedUrl));
                }
            } catch (e) {
            }
        };
        if (verifiedHdThumbKeys.has(key)) {
            swap();
            return;
        }
        if (failedHdThumbKeys.has(key) || !nativeImgSrcSet) {
            return;
        }
        let entry = pendingBgProbes.get(upgradedUrl);
        if (entry) {
            entry.cbs.push(swap);
            return;
        }
        try {
            const probe = document.createElement('img');
            entry = { probe, cbs: [swap] };
            pendingBgProbes.set(upgradedUrl, entry);
            probe.addEventListener('load', () => {
                const currentEntry = pendingBgProbes.get(upgradedUrl);
                pendingBgProbes.delete(upgradedUrl);
                const cbs = currentEntry ? currentEntry.cbs : [];
                if (probe.naturalWidth >= 640) {
                    rememberThumbKey(verifiedHdThumbKeys, key);
                    for (let i = 0; i < cbs.length; i++) cbs[i]();
                } else {
                    rememberThumbKey(failedHdThumbKeys, key);
                }
            }, { once: true });
            probe.addEventListener('error', () => {
                pendingBgProbes.delete(upgradedUrl);
                rememberThumbKey(failedHdThumbKeys, key);
            }, { once: true });
            nativeImgSrcSet.call(probe, upgradedUrl);
        } catch (e) {
            pendingBgProbes.delete(upgradedUrl);
        }
    }

    function rewriteCssBgValue(styleDecl, val, applyNative) {
        if (typeof val !== 'string' || val.indexOf('url(') === -1) {
            return applyNative(val);
        }
        const m = val.match(CSS_URL_RE);
        if (!m) {
            return applyNative(val);
        }
        const origUrl = m[2];
        const info = analyzeYtThumbUrl(origUrl);
        if (info.upgraded === origUrl) {
            // If an already-stripped hq720 URL previously failed on this video, revert to known fallback
            const mClean = origUrl.match(YT_THUMB_HQ720_CLEAN_RE);
            if (mClean) {
                const key = `${mClean[3]}:${mClean[2] ? 'w' : 'j'}${mClean[5] ? ':l' : ''}`;
                const fallbackUrl = strippedThumbFallbackMap.get(origUrl) ||
                    `${mClean[1]}hqdefault${mClean[5] || ''}.${mClean[6]}`;
                if (failedHdThumbKeys.has(key)) {
                    return applyNative(val.replace(origUrl, fallbackUrl));
                }
                if (!verifiedHdThumbKeys.has(key) && nativeImgSrcSet && !pendingBgProbes.has(origUrl)) {
                    try {
                        const probe = document.createElement('img');
                        pendingBgProbes.set(origUrl, { probe, cbs: [] });
                        probe.addEventListener('load', () => {
                            pendingBgProbes.delete(origUrl);
                            if (probe.naturalWidth === 120 && probe.naturalHeight === 90) {
                                rememberThumbKey(failedHdThumbKeys, key);
                                try {
                                    const currentImg = styleDecl.backgroundImage || '';
                                    const currentBg = styleDecl.background || '';
                                    if (currentImg.indexOf(origUrl) !== -1 || currentBg.indexOf(origUrl) !== -1) {
                                        applyNative(val.replace(origUrl, fallbackUrl));
                                    }
                                } catch (e) {
                                }
                            } else if (probe.naturalWidth >= 640) {
                                rememberThumbKey(verifiedHdThumbKeys, key);
                            }
                        }, { once: true });
                        probe.addEventListener('error', () => {
                            pendingBgProbes.delete(origUrl);
                            rememberThumbKey(failedHdThumbKeys, key);
                            try {
                                const currentImg = styleDecl.backgroundImage || '';
                                const currentBg = styleDecl.background || '';
                                if (currentImg.indexOf(origUrl) !== -1 || currentBg.indexOf(origUrl) !== -1) {
                                    applyNative(val.replace(origUrl, fallbackUrl));
                                }
                            } catch (e) {
                            }
                        }, { once: true });
                        nativeImgSrcSet.call(probe, origUrl);
                    } catch (e) {
                        pendingBgProbes.delete(origUrl);
                    }
                }
            }
            return applyNative(val);
        }
        if (info.safeDirect) {
            return applyNative(val.replace(origUrl, info.upgraded));
        }
        const res = applyNative(val);
        probeAndApplyCssBg(styleDecl, val, origUrl, info.upgraded, info.key, applyNative);
        return res;
    }

    try {
        const cssProto = typeof CSSStyleDeclaration !== 'undefined' ? CSSStyleDeclaration.prototype : null;
        if (cssProto) {
            const origSetProp = cssProto.setProperty;
            if (typeof origSetProp === 'function') {
                cssProto.setProperty = function(prop, value, priority) {
                    if (typeof prop === 'string' && typeof value === 'string') {
                        const lowerProp = prop.toLowerCase();
                        if (lowerProp === 'background-image' || lowerProp === 'background') {
                            return rewriteCssBgValue(this, value, (v) => origSetProp.call(this, prop, v, priority));
                        }
                    }
                    return origSetProp.call(this, prop, value, priority);
                };
            }
            const bgDesc = Object.getOwnPropertyDescriptor(cssProto, 'backgroundImage');
            if (bgDesc && bgDesc.set && bgDesc.get) {
                Object.defineProperty(cssProto, 'backgroundImage', {
                    get: function() {
                        return bgDesc.get.call(this);
                    },
                    set: function(val) {
                        return rewriteCssBgValue(this, val, (v) => bgDesc.set.call(this, v));
                    },
                    configurable: true,
                    enumerable: true
                });
            }
            const bgShorthandDesc = Object.getOwnPropertyDescriptor(cssProto, 'background');
            if (bgShorthandDesc && bgShorthandDesc.set && bgShorthandDesc.get) {
                Object.defineProperty(cssProto, 'background', {
                    get: function() {
                        return bgShorthandDesc.get.call(this);
                    },
                    set: function(val) {
                        return rewriteCssBgValue(this, val, (v) => bgShorthandDesc.set.call(this, v));
                    },
                    configurable: true,
                    enumerable: true
                });
            }
        }
    } catch (e) {
    }

    const AD_KEYS = [
        'adPlacements',
        'playerAds',
        'adSlots',
        'adBreakHeartbeatParams'
    ];

    const SKIP_SUBTREES = new Set([
        'streamingData',
        'dashManifest',
        'hlsManifestUrl',
        'account',
        'auth',
        'captions',
        'storyboards',
        'microformat',
        'videoDetails',
        'playbackTracking',
        'annotations',
        'responseContext',
        'frameworkUpdates',
        'topbar',
        'header',
        'footer',
        'engagementPanels',
        'playerConfig',
        'playabilityStatus',
        'attestation',
        'heartbeatParams',
        'cards',
        'endscreen',
        'overlay'
    ]);

    const MAX_PRUNE_DEPTH = 16;

    function hasAdStringHint(text) {
        if (typeof text !== 'string' || text.length < 10) return false;
        return text.indexOf('adPlacements') !== -1 ||
            text.indexOf('playerAds') !== -1 ||
            text.indexOf('adSlots') !== -1 ||
            text.indexOf('adBreakHeartbeatParams') !== -1 ||
            text.indexOf('adSlotRenderer') !== -1 ||
            text.indexOf('promotedSparklesWebRenderer') !== -1 ||
            text.indexOf('inFeedAdLayoutRenderer') !== -1;
    }

    function isAdRendererWrapper(item) {
        return !!(item && typeof item === 'object' && (
            'adSlotRenderer' in item ||
            'promotedSparklesWebRenderer' in item ||
            'inFeedAdLayoutRenderer' in item
        ));
    }

    function hasAnyAdKeys(obj) {
        if (!obj || typeof obj !== 'object') return false;
        for (let i = 0; i < AD_KEYS.length; i++) {
            if (AD_KEYS[i] in obj) return true;
        }
        return 'playerResponse' in obj || 'contents' in obj;
    }

    function pruneAdsFromObject(obj, depth) {
        if (!obj || typeof obj !== 'object') return obj;
        const d = depth || 0;
        if (d > MAX_PRUNE_DEPTH) return obj;

        if (Array.isArray(obj)) {
            let writeIdx = 0;
            for (let i = 0; i < obj.length; i++) {
                const elem = obj[i];
                if (isAdRendererWrapper(elem)) {
                    continue;
                }
                obj[writeIdx++] = pruneAdsFromObject(elem, d + 1);
            }
            if (writeIdx !== obj.length) {
                obj.length = writeIdx;
            }
            return obj;
        }

        for (let i = 0; i < AD_KEYS.length; i++) {
            const key = AD_KEYS[i];
            if (key in obj) {
                delete obj[key];
            }
        }

        if (obj.playerResponse && typeof obj.playerResponse === 'object') {
            for (let i = 0; i < AD_KEYS.length; i++) {
                const key = AD_KEYS[i];
                if (key in obj.playerResponse) {
                    delete obj.playerResponse[key];
                }
            }
        }

        for (const prop in obj) {
            if (Object.prototype.hasOwnProperty.call(obj, prop) && !SKIP_SUBTREES.has(prop)) {
                const val = obj[prop];
                if (typeof val === 'object' && val !== null) {
                    pruneAdsFromObject(val, d + 1);
                }
            }
        }

        return obj;
    }

    function hasStreamingAudioHint(text) {
        if (typeof text !== 'string') return false;
        if (!AUDIO_TAMPER) {
            return text.indexOf('"streamingData"') !== -1;
        }
        return (
            text.indexOf('"adaptiveFormats"') !== -1 ||
            text.indexOf('"streamingData"') !== -1 ||
            text.indexOf('"audioConfig"') !== -1
        );
    }

    function hasThumbStringHint(text) {
        return typeof text === 'string' && (
            text.indexOf('ytimg.com/vi') !== -1 ||
            text.indexOf('yt3.') !== -1 ||
            text.indexOf('lh3.googleusercontent.com') !== -1
        );
    }

    const DRC_XTAGS_PLAIN_RE = /(?:^|[:;,])(?:drc=1|acont=drc)(?:$|[:;,])/i;
    const DRC_URL_PARAM_RE = /(?:[?&#:;]|%26|%3f|%3a)(?:drc(?:=|%3d|%253d)1|acont(?:=|%3d|%253d)drc)(?:[&#:;]|%26|%3a|$)/i;
    const XTAGS_EXTRACT_RE = /(?:[?&]|%26|%3f)xtags(?:=|%3d|%253d)([^&#%]+(?:%(?!26|3f)[0-9a-f]{2}[^&#%]*)*)/i;
    const BASE64_XTAGS_RE = /^[A-Za-z0-9+/_-]{8,}={0,2}$/;

    function hasDrcXtagsToken(raw) {
        if (typeof raw !== 'string' || raw.length < 4) return false;
        let s = raw;
        for (let pass = 0; pass < 2 && s.indexOf('%') !== -1; pass++) {
            try {
                const dec = decodeURIComponent(s);
                if (dec === s) break;
                s = dec;
            } catch (e) {
                break;
            }
        }
        if (DRC_XTAGS_PLAIN_RE.test(s)) return true;
        if (typeof atob === 'function' && BASE64_XTAGS_RE.test(s)) {
            try {
                let b64 = s.replace(/-/g, '+').replace(/_/g, '/');
                while (b64.length % 4 !== 0) b64 += '=';
                const bin = atob(b64);
                if (/acont[\s\S]{1,14}drc/i.test(bin) || /[\x02-\x06]drc(?:\x12|\x00|$)/i.test(bin)) {
                    return true;
                }
            } catch (e) {
            }
        }
        return false;
    }

    function hasDrcUrlOrCipherHint(str) {
        if (typeof str !== 'string' || str.length < 6) return false;
        if (DRC_URL_PARAM_RE.test(str)) return true;
        const m = str.match(XTAGS_EXTRACT_RE);
        if (m && m[1] && hasDrcXtagsToken(m[1])) return true;
        if (str.indexOf('url=') !== -1 && str.indexOf('%') !== -1) {
            try {
                const urlPartMatch = str.match(/(?:^|&)url=([^&]+)/);
                if (urlPartMatch && urlPartMatch[1]) {
                    const decodedUrl = decodeURIComponent(urlPartMatch[1]);
                    if (DRC_URL_PARAM_RE.test(decodedUrl)) return true;
                    const xm = decodedUrl.match(/[?&]xtags=([^&#]+)/i);
                    if (xm && xm[1] && hasDrcXtagsToken(xm[1])) return true;
                }
            } catch (e) {
            }
        }
        return false;
    }

    function isDrcAudioFormat(f) {
        if (!f || typeof f !== 'object') return false;
        if (f.isDrc === true || f.drc === true) return true;
        if (typeof f.xtags === 'string' && hasDrcXtagsToken(f.xtags)) return true;
        if (f.audioTrack && typeof f.audioTrack === 'object') {
            if (typeof f.audioTrack.id === 'string' && /(?:^|[.:_-])drc(?:$|[.:_-])/i.test(f.audioTrack.id)) {
                return true;
            }
            if (typeof f.audioTrack.displayName === 'string' && /(?:\bdrc\b|stable\s*volume)/i.test(f.audioTrack.displayName)) {
                return true;
            }
            if (typeof f.audioTrack.audioTrackType === 'string' && /drc/i.test(f.audioTrack.audioTrackType)) {
                return true;
            }
        }
        if (hasDrcUrlOrCipherHint(f.xtags)) return true;
        if (hasDrcUrlOrCipherHint(f.url)) return true;
        if (hasDrcUrlOrCipherHint(f.signatureCipher)) return true;
        if (hasDrcUrlOrCipherHint(f.cipher)) return true;
        return false;
    }

    function getAudioTrackGroupKey(f) {
        if (f && f.audioTrack && typeof f.audioTrack === 'object') {
            const rawId = typeof f.audioTrack.id === 'string' && f.audioTrack.id
                ? f.audioTrack.id
                : (typeof f.audioTrack.displayName === 'string' ? f.audioTrack.displayName : '');
            if (rawId) {
                const cleaned = rawId.trim().toLowerCase().replace(/[.:_\s-]*\bdrc\b(?:[.:_\s-].*)?$/i, '');
                return cleaned || 'default';
            }
        }
        return 'default';
    }

    function getAudioBaseLanguageKey(grp) {
        if (!grp || grp === 'default') return 'default';
        const m = String(grp).match(/^([a-z]{2,3}(?:-[a-z0-9]{2,4})?)(?:[.:_-].*)?$/i);
        return m && m[1] ? m[1].toLowerCase() : grp;
    }

    function scoreAudioCandidate(f) {
        const br = Number(f.averageBitrate || f.bitrate || 0);
        const sr = f.audioSampleRate ? parseInt(String(f.audioSampleRate), 10) : 0;
        const isHighQuality = (br >= 96000 || (br === 0 && f.audioQuality !== 'AUDIO_QUALITY_LOW')) &&
            (sr === 0 || sr >= 44100);
        const premiumBitrateBonus = br >= 224000 ? 100000 : 0;
        const native48kBonus = sr >= 48000 ? 50000 : 0;
        return (isHighQuality ? 100000000 : 0) +
            premiumBitrateBonus +
            native48kBonus +
            (Number.isFinite(br) ? br : 0);
    }

    function sanitizeAudioConfig(cfg) {
        if (!AUDIO_TAMPER) return;
        if (!cfg || typeof cfg !== 'object') return;
        // Only disable Stable Volume DRC; preserve loudnessDb so Leanback Web Audio
        // applies a flat, linear gain offset without rhythmic pumping.
        if ('drc' in cfg) {
            cfg.drc = false;
        }
    }

    function isStereoNonDolbyFormat(f) {
        if (!f || typeof f !== 'object' || typeof f.mimeType !== 'string') return false;
        const m = f.mimeType.toLowerCase();
        if (!m.startsWith('audio/')) return false;
        if (ALWAYS_BLOCKED_AUDIO_RE.test(m)) return false;
        if (!HW_CAPS.hwSurround && SURROUND_AC3_RE.test(m)) return false;
        if (!HW_CAPS.hwSurround && parseChannelCount(f.audioChannels) > 2) return false;
        if (!HW_CAPS.hwSurround && f.itag !== undefined && SURROUND_AUDIO_ITAGS.has(Number(f.itag))) return false;
        if (!HW_CAPS.hwSurround && f.spatialAudioType) return false;
        return true;
    }

    function isCleanStereoAacFormat(f) {
        if (!isStereoNonDolbyFormat(f)) return false;
        const m = f.mimeType.toLowerCase();
        if (!m.startsWith('audio/mp4') || !AAC_LC_CODEC_RE.test(m)) return false;
        if (NON_AAC_LC_AUDIO_RE.test(m)) return false;
        return true;
    }

    function isHighClarityStereoFormat(f) {
        return isCleanStereoAacFormat(f);
    }

    function registerFallbackAudioMime(mime) {
        if (typeof mime !== 'string') return;
        const m = mime.toLowerCase();
        const codecMatch = m.match(NON_AAC_LC_AUDIO_RE);
        if (codecMatch) {
            fallbackAllowedAudioCodecs.add(codecMatch[1].toLowerCase());
        }
        if (m.startsWith('audio/webm')) {
            fallbackAllowedAudioCodecs.add('audio/webm');
        }
    }

    function selectStabilizedAudioFormats(formats, predicate, onKeepMime) {
        const defaultGroups = new Set();
        const defaultBaseLangs = new Set();
        const nonDrcGroups = new Set();
        const nonDrcBaseLangs = new Set();
        let hasAnyNonDrc = false;

        for (let i = 0; i < formats.length; i++) {
            const f = formats[i];
            if (!f || typeof f.mimeType !== 'string' || !f.mimeType.toLowerCase().startsWith('audio/')) continue;
            const grp = getAudioTrackGroupKey(f);
            const baseLang = getAudioBaseLanguageKey(grp);
            if (f.audioTrack && f.audioTrack.audioIsDefault === true) {
                defaultGroups.add(grp);
                defaultBaseLangs.add(baseLang);
            }
            if (!predicate(f)) continue;
            if (!isDrcAudioFormat(f)) {
                nonDrcGroups.add(grp);
                nonDrcBaseLangs.add(baseLang);
                hasAnyNonDrc = true;
            }
        }

        const bestFormatByGroup = new Map();
        const bestScoreByGroup = new Map();

        for (let i = 0; i < formats.length; i++) {
            const f = formats[i];
            if (!f || typeof f.mimeType !== 'string' || !f.mimeType.toLowerCase().startsWith('audio/')) continue;
            if (!predicate(f)) continue;
            const grp = getAudioTrackGroupKey(f);
            const baseLang = getAudioBaseLanguageKey(grp);
            const isDrc = isDrcAudioFormat(f);
            if (isDrc && (nonDrcGroups.has(grp) || nonDrcBaseLangs.has(baseLang) || (grp === 'default' && hasAnyNonDrc))) {
                continue;
            }
            const score = scoreAudioCandidate(f) + (isDrc ? 0 : 1000000000);
            const prevScore = bestScoreByGroup.get(grp);
            if (prevScore === undefined || score > prevScore) {
                bestScoreByGroup.set(grp, score);
                bestFormatByGroup.set(grp, f);
            }
        }

        const chosenSet = new Set(bestFormatByGroup.values());
        const filtered = [];
        for (let i = 0; i < formats.length; i++) {
            const f = formats[i];
            const m = (f && typeof f.mimeType === 'string') ? f.mimeType.toLowerCase() : '';
            if (!m.startsWith('audio/')) {
                filtered.push(f);
                continue;
            }
            if (!chosenSet.has(f)) continue;
            const grp = getAudioTrackGroupKey(f);
            const baseLang = getAudioBaseLanguageKey(grp);
            if ((defaultGroups.has(grp) || defaultBaseLangs.has(baseLang)) && f.audioTrack && typeof f.audioTrack === 'object') {
                f.audioTrack.audioIsDefault = true;
            }
            delete f.loudnessDb;
            delete f.trackAbsoluteLoudnessLkfs;
            delete f.isDrc;
            delete f.drc;
            if (onKeepMime) onKeepMime(m);
            filtered.push(f);
        }
        return filtered;
    }

    // Read-only: decides whether the non-AAC fallback codecs must be allowed for this video.
    function detectAudioFallbackNeed(sd) {
        if (!sd || !Array.isArray(sd.adaptiveFormats)) return;
        let hasAnyAudio = false;
        let hasCleanAac = false;
        for (let i = 0; i < sd.adaptiveFormats.length; i++) {
            const f = sd.adaptiveFormats[i];
            if (!f || typeof f.mimeType !== 'string' || !f.mimeType.toLowerCase().startsWith('audio/')) continue;
            hasAnyAudio = true;
            if (isCleanStereoAacFormat(f)) { hasCleanAac = true; break; }
        }
        if (!hasAnyAudio) return;
        fallbackAllowedAudioCodecs.clear();
        if (hasCleanAac) return;
        for (let i = 0; i < sd.adaptiveFormats.length; i++) {
            const f = sd.adaptiveFormats[i];
            if (f && typeof f.mimeType === 'string' && f.mimeType.toLowerCase().startsWith('audio/') && isStereoNonDolbyFormat(f)) {
                registerFallbackAudioMime(f.mimeType);
            }
        }
    }

    function sanitizeStreamingDataObject(sd) {
        if (!sd || typeof sd !== 'object') return;
        if (!AUDIO_TAMPER) { detectAudioFallbackNeed(sd); return; }
        // Under SABR, mutating adaptiveFormats desyncs Leanback's MSE buffer tracker
        // from the server's binary UMP stream.
        if (typeof sd.serverAbrStreamingUrl === 'string' && sd.serverAbrStreamingUrl.length > 0) {
            return;
        }
        if (Array.isArray(sd.formats)) {
            for (let i = 0; i < sd.formats.length; i++) {
                const muxed = sd.formats[i];
                if (muxed && typeof muxed === 'object') {
                    delete muxed.loudnessDb;
                    delete muxed.trackAbsoluteLoudnessLkfs;
                }
            }
        }
        if (!Array.isArray(sd.adaptiveFormats) || sd.adaptiveFormats.length === 0) {
            return;
        }
        const formats = sd.adaptiveFormats;
        let nonDrcHighClarityCount = 0;
        let highClarityCount = 0;
        let nonDrcCleanAacCount = 0;
        let cleanAacCount = 0;
        let nonDrcStereoFallbackCount = 0;
        let stereoFallbackCount = 0;

        for (let i = 0; i < formats.length; i++) {
            const f = formats[i];
            if (!f || typeof f.mimeType !== 'string') continue;
            if (!f.mimeType.toLowerCase().startsWith('audio/')) continue;
            const drc = isDrcAudioFormat(f);
            if (isHighClarityStereoFormat(f)) {
                highClarityCount++;
                if (!drc) nonDrcHighClarityCount++;
            }
            if (isCleanStereoAacFormat(f)) {
                cleanAacCount++;
                if (!drc) nonDrcCleanAacCount++;
            }
            if (isStereoNonDolbyFormat(f)) {
                stereoFallbackCount++;
                if (!drc) nonDrcStereoFallbackCount++;
            }
        }

        if (nonDrcHighClarityCount > 0) {
            fallbackAllowedAudioCodecs.clear();
            sd.adaptiveFormats = selectStabilizedAudioFormats(formats, isHighClarityStereoFormat, registerFallbackAudioMime);
        } else if (nonDrcCleanAacCount > 0) {
            fallbackAllowedAudioCodecs.clear();
            sd.adaptiveFormats = selectStabilizedAudioFormats(formats, isCleanStereoAacFormat, null);
        } else if (nonDrcStereoFallbackCount > 0) {
            fallbackAllowedAudioCodecs.clear();
            sd.adaptiveFormats = selectStabilizedAudioFormats(formats, isStereoNonDolbyFormat, registerFallbackAudioMime);
        } else if (highClarityCount > 0) {
            fallbackAllowedAudioCodecs.clear();
            sd.adaptiveFormats = selectStabilizedAudioFormats(formats, isHighClarityStereoFormat, registerFallbackAudioMime);
        } else if (cleanAacCount > 0) {
            fallbackAllowedAudioCodecs.clear();
            sd.adaptiveFormats = selectStabilizedAudioFormats(formats, isCleanStereoAacFormat, null);
        } else if (stereoFallbackCount > 0) {
            fallbackAllowedAudioCodecs.clear();
            sd.adaptiveFormats = selectStabilizedAudioFormats(formats, isStereoNonDolbyFormat, registerFallbackAudioMime);
        }
    }

    const AUDIO_SANITIZE_SKIP_KEYS = new Set([
        'dashManifest',
        'hlsManifestUrl',
        'captions',
        'storyboards',
        'playbackTracking',
        'annotations',
        'responseContext',
        'frameworkUpdates',
        'topbar',
        'header',
        'footer',
        'attestation',
        'heartbeatParams',
        'cards',
        'endscreen',
        'loggingDirectives',
        'trackingParams'
    ]);
    const MAX_AUDIO_SANITIZE_DEPTH = AUDIO_TAMPER ? 10 : 2;

    function sanitizeStreamingAudio(obj, depth) {
        if (!obj || typeof obj !== 'object') return;
        const d = depth || 0;
        if (d > MAX_AUDIO_SANITIZE_DEPTH) return;

        if (Array.isArray(obj)) {
            for (let i = 0; i < obj.length; i++) {
                const item = obj[i];
                if (item && typeof item === 'object') {
                    sanitizeStreamingAudio(item, d + 1);
                }
            }
            return;
        }

        if (obj.streamingData && typeof obj.streamingData === 'object') {
            sanitizeStreamingDataObject(obj.streamingData);
            if (!AUDIO_TAMPER) return;
        }
        if (!AUDIO_TAMPER) {
            if (obj.playerResponse && typeof obj.playerResponse === 'object') {
                sanitizeStreamingAudio(obj.playerResponse, d + 1);
            }
            return;
        }
        if (obj.audioConfig && typeof obj.audioConfig === 'object') {
            sanitizeAudioConfig(obj.audioConfig);
        }
        if (obj.playerConfig && typeof obj.playerConfig === 'object' && obj.playerConfig.audioConfig) {
            sanitizeAudioConfig(obj.playerConfig.audioConfig);
        }

        for (const prop in obj) {
            if (!Object.prototype.hasOwnProperty.call(obj, prop) ||
                prop === 'streamingData' ||
                prop === 'audioConfig' ||
                AUDIO_SANITIZE_SKIP_KEYS.has(prop)) {
                continue;
            }
            const val = obj[prop];
            if (val && typeof val === 'object') {
                sanitizeStreamingAudio(val, d + 1);
            }
        }
    }

    function disableOutgoingDrcFlag(body) {
        if (!AUDIO_TAMPER) return body;
        if (typeof body !== 'string') {
            return body;
        }
        if (body.indexOf('drcEnabled') === -1 && body.indexOf('enableDrc') === -1 && body.indexOf('stableVolumeEnabled') === -1) {
            return body;
        }
        return body
            .replace(/"drcEnabled"\s*:\s*true/g, '"drcEnabled":false')
            .replace(/"enableDrc"\s*:\s*true/g, '"enableDrc":false')
            .replace(/"stableVolumeEnabled"\s*:\s*true/g, '"stableVolumeEnabled":false');
    }

    function stripOutgoingDrcBinaryBody(body) {
        if (!AUDIO_TAMPER) return body;
        if (!body || typeof TextDecoder !== 'function' || typeof TextEncoder !== 'function') {
            return body;
        }
        try {
            const view = body instanceof Uint8Array
                ? body
                : (typeof ArrayBuffer !== 'undefined' && body instanceof ArrayBuffer ? new Uint8Array(body) : null);
            if (!view) return body;
            const decoded = new TextDecoder().decode(view);
            const cleaned = disableOutgoingDrcFlag(decoded);
            if (cleaned !== decoded) {
                return new TextEncoder().encode(cleaned);
            }
        } catch (e) {
        }
        return body;
    }

    const THUMB_SKIP_KEYS = new Set([
        'streamingData',
        'dashManifest',
        'hlsManifestUrl',
        'captions',
        'storyboards',
        'playbackTracking',
        'responseContext',
        'attestation',
        'heartbeatParams',
        'playerConfig',
        'playabilityStatus',
        'loggingDirectives',
        'trackingParams'
    ]);
    const MAX_THUMB_DEPTH = 24;

    function upgradeThumbArray(arr) {
        if (!Array.isArray(arr) || arr.length === 0) return;
        let best = null;
        let bestScore = -1;

        for (let i = 0; i < arr.length; i++) {
            const entry = arr[i];
            if (!entry || typeof entry.url !== 'string') continue;
            const url = entry.url;
            if (YT_THUMB_HQ720_SQP_RE.test(url) || YT_THUMB_LOW_RE.test(url)) {
                const info = analyzeYtThumbUrl(url);
                if (info.upgraded !== url) {
                    entry.url = info.upgraded;
                    entry.width = Math.max(entry.width || 0, 1280);
                    entry.height = Math.max(entry.height || 0, 720);
                }
            } else if (YT_BANNER_W_RE.test(url) || YT_COVER_WH_RE.test(url) || YT_AVATAR_RE.test(url)) {
                const info = analyzeYtThumbUrl(url);
                if (info.upgraded !== url) {
                    entry.url = info.upgraded;
                    if (info.targetWidth > 0 && (!entry.width || entry.width < info.targetWidth)) {
                        const prevW = entry.width || 0;
                        entry.width = info.targetWidth;
                        if (info.targetHeight > 0) {
                            entry.height = info.targetHeight;
                        } else if (prevW > 0 && entry.height) {
                            entry.height = Math.round(entry.height * (info.targetWidth / prevW));
                        }
                    }
                }
            }
            const isHq720 = /\/hq720(?:_live)?\.(?:jpg|webp)(?:\?|$)/i.test(entry.url);
            const score = (entry.width || 0) + (isHq720 ? 10000 : 0);
            if (score > bestScore) {
                bestScore = score;
                best = entry;
            }
        }

        if (best && best.url && (best.width || 0) >= 480) {
            for (let i = 0; i < arr.length; i++) {
                const entry = arr[i];
                if (!entry || typeof entry.url !== 'string') continue;
                if ((entry.width || 0) < (best.width || 0)) {
                    entry.url = best.url;
                    if (best.width) entry.width = best.width;
                    if (best.height) entry.height = best.height;
                }
            }
        }
    }

    function upgradeThumbnailsInObject(obj, depth) {
        if (!obj || typeof obj !== 'object') return;
        const d = depth || 0;
        if (d > MAX_THUMB_DEPTH) return;

        if (Array.isArray(obj)) {
            for (let i = 0; i < obj.length; i++) {
                const elem = obj[i];
                if (elem && typeof elem === 'object') {
                    upgradeThumbnailsInObject(elem, d + 1);
                }
            }
            return;
        }

        for (const prop in obj) {
            if (!Object.prototype.hasOwnProperty.call(obj, prop) || THUMB_SKIP_KEYS.has(prop)) {
                continue;
            }
            const val = obj[prop];
            if (!val || typeof val !== 'object') continue;
            if (prop === 'thumbnails' && Array.isArray(val)) {
                upgradeThumbArray(val);
            } else {
                upgradeThumbnailsInObject(val, d + 1);
            }
        }
    }

    // 1. Clean 3-Item StreamOS Sidebar Guide Injection + Multi-Level Settings Sub-Menu
    const STREAMOS_GUIDE_ITEMS = [
        { id: 'live_tv', iconType: 'TV', getLabel: () => 'Live TV & Entertainment' },
        { id: 'streamos_settings', iconType: 'SETTINGS', getLabel: () => 'StreamOS Settings' }
    ];
    let streamOsSettingsOpen = false;
    let streamOsSettingsFocusIdx = 0;
    let streamOsSettingsOverlayEl = null;

    function hasGuideStringHint(text) {
        return typeof text === 'string' && text.includes('"guideSectionRenderer"');
    }

    function isSettingsGuideEntry(item) {
        const ger = item && item.guideEntryRenderer;
        if (!ger) return false;
        const title = ger.formattedTitle && ger.formattedTitle.simpleText;
        if (title && matchStreamOsGuideLabel(title)) return false;
        const iconType = ger.icon && ger.icon.iconType;
        const nav = ger.navigationEndpoint;
        return iconType === 'SETTINGS' || !!(nav && nav.applicationSettingsEndpoint);
    }

    function matchStreamOsGuideLabel(label) {
        if (!label || typeof label !== 'string') return '';
        const text = label.trim();
        if (text === 'Live TV & Entertainment') return 'live_tv';
        if (text === 'StreamOS Settings') return 'streamos_settings';
        return '';
    }

    function getStreamOsServerUrlLabel() {
        try {
            const hub = typeof window !== 'undefined' ? window.AndroidHub : null;
            if (hub && typeof hub.getStreamOsUrl === 'function') {
                return String(hub.getStreamOsUrl() || '').trim() || 'Default server';
            }
        } catch (e) {
        }
        return 'Configure StreamOS endpoint';
    }

    function getStreamOsSettingsItems() {
        return [
            {
                id: 'server_url',
                title: 'StreamOS Server URL',
                subtitle: getStreamOsServerUrlLabel(),
                description: 'Configure the StreamOS web endpoint opened when switching to Live TV & Entertainment.',
                badge: 'Edit',
                active: false
            },
            {
                id: 'bg_play',
                title: 'Background Play',
                subtitle: 'YouTube TV & Music',
                description: 'Keep audio playing with a live notification bar when you leave the app on YouTube TV or YouTube Music. Auto-stops when another app requests audio.',
                badge: bgPlayEnabled ? 'On' : 'Off',
                active: bgPlayEnabled
            },
            {
                id: 'audio_only',
                title: 'Music Only',
                subtitle: 'YouTube Music audio-only mode',
                description: 'Hide the video surface on music.youtube.com to reduce bandwidth and keep focus on audio playback.',
                badge: audioOnlyEnabled ? 'On' : 'Off',
                active: audioOnlyEnabled
            },
            {
                id: 'no_webaudio',
                title: 'Direct Audio (No WebAudio)',
                subtitle: 'Fixes crackle & pauses (reloads)',
                description: 'Bypass WebAudio routing so 1080p/4K streams output straight through the TV hardware audio decoder.',
                badge: NO_WEBAUDIO ? 'On' : 'Off',
                active: NO_WEBAUDIO
            },
            {
                id: 'allow_opus',
                title: 'Allow Opus 48 kHz Audio',
                subtitle: 'A/B test Opus vs AAC-LC (reloads)',
                description: 'Allow 48 kHz Opus audio streams instead of forcing AAC-LC. Reloads YouTube TV to apply.',
                badge: ALLOW_OPUS ? 'On' : 'Off',
                active: ALLOW_OPUS
            },
            {
                id: 'update_app',
                title: 'Update App',
                subtitle: 'Check for latest YouTube+ release',
                description: 'Check GitHub releases for a newer YouTube+ Android TV APK and download it directly.',
                badge: 'Check',
                active: false
            }
        ];
    }

    function renderStreamOsSettingsOverlay() {
        if (!streamOsSettingsOverlayEl || typeof document === 'undefined') return;
        const items = getStreamOsSettingsItems();
        if (streamOsSettingsFocusIdx < 0) streamOsSettingsFocusIdx = 0;
        if (streamOsSettingsFocusIdx >= items.length) streamOsSettingsFocusIdx = items.length - 1;

        while (streamOsSettingsOverlayEl.firstChild) {
            streamOsSettingsOverlayEl.removeChild(streamOsSettingsOverlayEl.firstChild);
        }

        // Native YouTube TV 2-column full-screen settings layout (#0f0f0f surface, flat rows + right detail pane)
        const panel = document.createElement('div');
        panel.setAttribute('data-streamos-settings-panel', '1');
        panel.style.cssText =
            'width:100%;height:100%;display:flex;box-sizing:border-box;' +
            'background:#0f0f0f;color:#f1f1f1;font-family:Roboto,Arial,sans-serif;';

        const leftCol = document.createElement('div');
        leftCol.style.cssText =
            'width:38%;max-width:440px;min-width:300px;height:100%;box-sizing:border-box;' +
            'padding:52px 24px 44px 64px;display:flex;flex-direction:column;overflow-y:auto;';

        const heading = document.createElement('div');
        heading.textContent = 'YouTube+ Settings';
        heading.style.cssText = 'font-size:28px;font-weight:500;letter-spacing:-0.01em;color:#f1f1f1;margin:0 0 28px 16px;';
        leftCol.appendChild(heading);

        const list = document.createElement('div');
        list.style.cssText = 'display:flex;flex-direction:column;gap:4px;';

        items.forEach((item, idx) => {
            const focused = idx === streamOsSettingsFocusIdx;
            const row = document.createElement('button');
            row.type = 'button';
            row.setAttribute('data-streamos-setting-id', item.id);
            row.setAttribute('data-focused', focused ? '1' : '0');
            row.style.cssText =
                'display:flex;align-items:center;justify-content:space-between;gap:14px;width:100%;text-align:left;' +
                'padding:15px 18px;border-radius:10px;cursor:pointer;outline:none;border:0;box-sizing:border-box;' +
                'background:' + (focused ? '#f1f1f1' : 'transparent') + ';' +
                'color:' + (focused ? '#0f0f0f' : '#c8c8c8') + ';';

            const rowTitle = document.createElement('span');
            rowTitle.textContent = item.title;
            rowTitle.style.cssText =
                'font-size:17px;font-weight:' + (focused ? '500' : '400') + ';line-height:1.25;' +
                'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';

            const badge = document.createElement('span');
            badge.textContent = item.badge;
            badge.style.cssText =
                'flex-shrink:0;font-size:14px;font-weight:500;' +
                'color:' + (focused ? '#0f0f0f' : (item.active ? '#f1f1f1' : '#888888')) + ';';

            row.appendChild(rowTitle);
            row.appendChild(badge);
            row.addEventListener('click', (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                streamOsSettingsFocusIdx = idx;
                executeStreamOsGuideAction(item.id);
            });
            list.appendChild(row);
        });

        leftCol.appendChild(list);

        const activeItem = items[streamOsSettingsFocusIdx];
        const detailCol = document.createElement('div');
        detailCol.setAttribute('data-streamos-settings-detail', '1');
        detailCol.style.cssText =
            'flex:1;height:100%;box-sizing:border-box;padding:108px 72px 48px 52px;' +
            'border-left:1px solid rgba(255,255,255,0.08);display:flex;flex-direction:column;justify-content:flex-start;';

        const detailTitle = document.createElement('div');
        detailTitle.textContent = activeItem.title;
        detailTitle.style.cssText = 'font-size:32px;font-weight:500;line-height:1.2;color:#f1f1f1;';
        detailCol.appendChild(detailTitle);

        const detailStatus = document.createElement('div');
        detailStatus.textContent =
            activeItem.id === 'server_url'
                ? 'Current: ' + activeItem.subtitle
                : activeItem.id === 'update_app'
                    ? activeItem.subtitle
                    : 'Status: ' + (activeItem.active ? 'Enabled' : 'Disabled');
        detailStatus.style.cssText = 'font-size:15px;font-weight:500;color:' + (activeItem.active ? '#4ade80' : '#aaaaaa') + ';margin-top:12px;';
        detailCol.appendChild(detailStatus);

        const detailDesc = document.createElement('div');
        detailDesc.textContent = activeItem.description || activeItem.subtitle;
        detailDesc.style.cssText = 'font-size:17px;line-height:1.5;color:#aaaaaa;margin-top:20px;max-width:540px;';
        detailCol.appendChild(detailDesc);

        const detailHint = document.createElement('div');
        detailHint.textContent = 'Press OK to select  •  Press Back or Left to close';
        detailHint.style.cssText = 'font-size:13px;color:#717171;margin-top:32px;';
        detailCol.appendChild(detailHint);

        panel.appendChild(leftCol);
        panel.appendChild(detailCol);
        streamOsSettingsOverlayEl.appendChild(panel);
    }

    function openStreamOsSettingsModal() {
        if (typeof document === 'undefined' || !document.body) return;
        if (!streamOsSettingsOverlayEl) {
            const overlay = document.createElement('div');
            overlay.id = 'streamos-settings-overlay';
            overlay.style.cssText =
                'position:fixed;inset:0;z-index:2147483640;display:flex;background:#0f0f0f;';
            overlay.addEventListener('click', (ev) => {
                if (ev.target === overlay) closeStreamOsSettingsModal();
            });
            document.body.appendChild(overlay);
            streamOsSettingsOverlayEl = overlay;
        }
        streamOsSettingsOverlayEl.style.display = 'flex';
        streamOsSettingsOpen = true;
        renderStreamOsSettingsOverlay();
    }

    function closeStreamOsSettingsModal() {
        streamOsSettingsOpen = false;
        if (streamOsSettingsOverlayEl) {
            streamOsSettingsOverlayEl.style.display = 'none';
        }
    }

    window.__yt_openStreamOsSettings = function(toggle) {
        if (toggle && streamOsSettingsOpen) {
            closeStreamOsSettingsModal();
            return 'closed';
        }
        openStreamOsSettingsModal();
        return 'open';
    };

    function syncStreamOsGuideLabels() {
        if (streamOsSettingsOpen) {
            renderStreamOsSettingsOverlay();
        }
    }

    function buildStreamOsGuideEntries() {
        const out = [];
        for (let i = 0; i < STREAMOS_GUIDE_ITEMS.length; i++) {
            const spec = STREAMOS_GUIDE_ITEMS[i];
            const ger = {
                icon: { iconType: spec.iconType },
                formattedTitle: { simpleText: spec.getLabel() },
                navigationEndpoint: { commandExecutorCommand: { commands: [] } }
            };
            out.push({ guideEntryRenderer: ger });
        }
        return out;
    }

    function injectStreamOsGuideItems(data) {
        if (isYouTubeMusicPage() || !data || typeof data !== 'object' || data.__streamOsGuideInjected) return;
        const hasFooter = !!(data.footer && data.footer.guideSectionRenderer && Array.isArray(data.footer.guideSectionRenderer.items));
        const hasItems = Array.isArray(data.items);
        if (!hasFooter && !hasItems) return;

        let targetItems = null;
        let settingsIdx = -1;

        if (hasFooter) {
            const footerItems = data.footer.guideSectionRenderer.items;
            for (let i = 0; i < footerItems.length; i++) {
                if (isSettingsGuideEntry(footerItems[i])) {
                    targetItems = footerItems;
                    settingsIdx = i;
                    break;
                }
            }
        }

        if (!targetItems && hasItems) {
            for (let s = 0; s < data.items.length; s++) {
                const sec = data.items[s] && data.items[s].guideSectionRenderer;
                if (!sec || !Array.isArray(sec.items)) continue;
                for (let i = 0; i < sec.items.length; i++) {
                    if (isSettingsGuideEntry(sec.items[i])) {
                        targetItems = sec.items;
                        settingsIdx = i;
                        break;
                    }
                }
                if (targetItems) break;
            }
        }

        if (!targetItems && hasFooter) {
            targetItems = data.footer.guideSectionRenderer.items;
            settingsIdx = targetItems.length - 1;
        }
        if (!targetItems) return;

        const alreadyInjected = targetItems.some((it) => {
            const title = it && it.guideEntryRenderer && it.guideEntryRenderer.formattedTitle &&
                it.guideEntryRenderer.formattedTitle.simpleText;
            return title === 'Live TV & Entertainment' || title === 'StreamOS Settings';
        });

        if (!alreadyInjected) {
            if (settingsIdx >= 0 && targetItems[settingsIdx] && targetItems[settingsIdx].guideEntryRenderer) {
                targetItems[settingsIdx].guideEntryRenderer.dividerStyle = 'GUIDE_ENTRY_RENDERER_DIVIDER_STYLE_PADDED_BAR';
            }
            const customEntries = buildStreamOsGuideEntries();
            const insertAt = settingsIdx >= 0 ? settingsIdx + 1 : targetItems.length;
            Array.prototype.splice.apply(targetItems, [insertAt, 0].concat(customEntries));
        }

        if (hasItems && data.items.length > 0) {
            let hasScrollSection = false;
            for (let s = 0; s < data.items.length; s++) {
                const sec = data.items[s] && data.items[s].guideSectionRenderer;
                if (sec && sec.overflowBehavior === 'OVERFLOW_BEHAVIOR_VERTICAL_SCROLL') {
                    hasScrollSection = true;
                    break;
                }
            }
            if (!hasScrollSection && data.items[0] && data.items[0].guideSectionRenderer) {
                data.items[0].guideSectionRenderer.overflowBehavior = 'OVERFLOW_BEHAVIOR_VERTICAL_SCROLL';
            }
        }

        try {
            Object.defineProperty(data, '__streamOsGuideInjected', {
                value: true,
                configurable: true
            });
        } catch (e) {
            data.__streamOsGuideInjected = true;
        }
    }

    function executeStreamOsGuideAction(action) {
        const hub = typeof window !== 'undefined' ? window.AndroidHub : null;
        if (action === 'streamos_settings') {
            openStreamOsSettingsModal();
            return;
        }
        if (action === 'no_webaudio') {
            try { window.localStorage.setItem('streamos_no_webaudio', NO_WEBAUDIO ? '0' : '1'); } catch (e) {}
            closeStreamOsSettingsModal();
            if (typeof window !== 'undefined' && window.location && typeof window.location.reload === 'function') {
                window.location.reload();
            }
            return;
        }
        if (action === 'allow_opus') {
            try { window.localStorage.setItem('streamos_allow_opus', ALLOW_OPUS ? '0' : '1'); } catch (e) {}
            closeStreamOsSettingsModal();
            if (typeof window !== 'undefined' && window.location && typeof window.location.reload === 'function') {
                window.location.reload();
            }
            return;
        }
        if (!hub) return;
        if (action === 'music') {
            closeStreamOsSettingsModal();
            if (typeof hub.switchToYouTubeMusic === 'function') hub.switchToYouTubeMusic();
        } else if (action === 'live_tv') {
            closeStreamOsSettingsModal();
            if (typeof hub.switchToLiveTv === 'function') hub.switchToLiveTv();
        } else if (action === 'server_url') {
            closeStreamOsSettingsModal();
            if (typeof hub.configureStreamOsUrl === 'function') hub.configureStreamOsUrl();
        } else if (action === 'bg_play') {
            if (typeof hub.toggleBackgroundPlay === 'function') {
                const next = hub.toggleBackgroundPlay();
                if (typeof next === 'boolean') {
                    bgPlayEnabled = next;
                    syncStreamOsGuideLabels();
                }
            }
        } else if (action === 'audio_only') {
            if (typeof hub.toggleAudioOnly === 'function') {
                const next = hub.toggleAudioOnly();
                if (typeof next === 'boolean') {
                    audioOnlyEnabled = next;
                    applyAudioOnlyState(true);
                    syncStreamOsGuideLabels();
                }
            }
        } else if (action === 'update_app') {
            closeStreamOsSettingsModal();
            if (typeof hub.checkForUpdates === 'function') hub.checkForUpdates();
        }
    }

    function handleStreamOsSettingsKey(dirOrAction) {
        if (!streamOsSettingsOpen) return false;
        const items = getStreamOsSettingsItems();
        if (dirOrAction === 'up') {
            streamOsSettingsFocusIdx = (streamOsSettingsFocusIdx - 1 + items.length) % items.length;
            renderStreamOsSettingsOverlay();
            return true;
        }
        if (dirOrAction === 'down') {
            streamOsSettingsFocusIdx = (streamOsSettingsFocusIdx + 1) % items.length;
            renderStreamOsSettingsOverlay();
            return true;
        }
        if (dirOrAction === 'left' || dirOrAction === 'back') {
            closeStreamOsSettingsModal();
            return true;
        }
        if (dirOrAction === 'activate') {
            const target = items[streamOsSettingsFocusIdx];
            if (target) executeStreamOsGuideAction(target.id);
            return true;
        }
        return true;
    }

    // 1. Hook JSON.parse - fast substring pre-check skips non-matching JSONs in <0.01ms
    // Deduplicates strings just sanitized by XHR.responseText to prevent redundant second DFS stalls.
    const sanitizedXhrTexts = new Set();
    const sanitizedResponseObjects = typeof WeakSet === 'function' ? new WeakSet() : null;

    function rememberSanitizedXhrText(text) {
        if (typeof text !== 'string' || !text) return;
        if (sanitizedXhrTexts.size >= 8) {
            sanitizedXhrTexts.clear();
        }
        sanitizedXhrTexts.add(text);
    }

    const originalJsonParse = JSON.parse;
    JSON.parse = function(text, reviver) {
        const result = originalJsonParse.call(this, text, reviver);
        if (result && typeof result === 'object' && typeof text === 'string') {
            if (sanitizedXhrTexts.has(text)) {
                sanitizedXhrTexts.delete(text);
                return result;
            }
            if (hasAdStringHint(text)) {
                pruneAdsFromObject(result, 0);
            }
            if (hasStreamingAudioHint(text)) {
                sanitizeStreamingAudio(result);
            }
            if (hasThumbStringHint(text)) {
                upgradeThumbnailsInObject(result, 0);
            }
            if (hasGuideStringHint(text)) {
                injectStreamOsGuideItems(result);
            }
        }
        return result;
    };

    // 2. Hook Fetch API synchronously (zero Promise overhead for googlevideo.com media chunks)
    function sanitizePayloadForFetch(data, isGuideEndpoint, isPlayerEndpoint) {
        if (!data || typeof data !== 'object') return data;
        if (isGuideEndpoint) {
            injectStreamOsGuideItems(data);
        } else {
            if (hasAnyAdKeys(data)) {
                pruneAdsFromObject(data, 0);
            }
            if (AUDIO_TAMPER || isPlayerEndpoint) {
                sanitizeStreamingAudio(data);
            }
            upgradeThumbnailsInObject(data, 0);
        }
        return data;
    }

    function wrapSanitizedFetchResponse(response, isGuideEndpoint, isPlayerEndpoint) {
        if (!response || typeof response !== 'object') return response;
        if (typeof response.clone === 'function') {
            const origClone = response.clone;
            response.clone = function() {
                return wrapSanitizedFetchResponse(origClone.call(this), isGuideEndpoint, isPlayerEndpoint);
            };
        }
        if (typeof response.json === 'function') {
            const originalJson = response.json;
            response.json = async function() {
                const data = await originalJson.apply(this);
                return sanitizePayloadForFetch(data, isGuideEndpoint, isPlayerEndpoint);
            };
        }
        if (typeof response.text === 'function') {
            const originalText = response.text;
            response.text = async function() {
                const text = await originalText.apply(this);
                if (typeof text !== 'string' || !text) return text;
                const needsAd = !isGuideEndpoint && hasAdStringHint(text);
                const needsAudio = AUDIO_TAMPER && !isGuideEndpoint && hasStreamingAudioHint(text);
                const needsThumb = !isGuideEndpoint && hasThumbStringHint(text);
                const needsGuide = isGuideEndpoint || hasGuideStringHint(text);
                if (!needsAd && !needsAudio && !needsThumb && !needsGuide) {
                    return text;
                }
                try {
                    const parsed = originalJsonParse(text);
                    sanitizePayloadForFetch(parsed, isGuideEndpoint, isPlayerEndpoint);
                    const sanitized = JSON.stringify(parsed);
                    rememberSanitizedXhrText(sanitized);
                    return sanitized;
                } catch (e) {
                    return text;
                }
            };
        }
        return response;
    }

    const originalFetch = window.fetch;
    if (typeof originalFetch === 'function') {
        window.fetch = function(resource, init) {
            const url = (typeof resource === 'string') ? resource : (resource && resource.url ? resource.url : '');
            const isGuideEndpoint = !!(url && url.includes('/guide'));
            const isPlayerEndpoint = !!(url && (url.includes('/player') || url.includes('/get_watch') || url.includes('/reel')));
            const isTargetEndpoint = url && (
                isGuideEndpoint ||
                isPlayerEndpoint ||
                url.includes('/browse') ||
                url.includes('/search') ||
                url.includes('/next')
            );
            if (!isTargetEndpoint) {
                return originalFetch.apply(this, arguments);
            }
            if (isPlayerEndpoint && init && init.body !== undefined) {
                let cleanedBody = init.body;
                if (typeof init.body === 'string') {
                    cleanedBody = disableOutgoingDrcFlag(init.body);
                } else {
                    cleanedBody = stripOutgoingDrcBinaryBody(init.body);
                }
                if (cleanedBody !== init.body) {
                    return originalFetch.call(this, resource, Object.assign({}, init, { body: cleanedBody }))
                        .then((response) => wrapSanitizedFetchResponse(response, isGuideEndpoint, isPlayerEndpoint));
                }
            } else if (isPlayerEndpoint && !init && typeof Request !== 'undefined' && resource instanceof Request && typeof resource.clone === 'function' && typeof resource.text === 'function') {
                const method = String(resource.method || 'GET').toUpperCase();
                if (method === 'POST' || method === 'PUT') {
                    return resource.clone().text().then((bodyText) => {
                        const cleanedBody = disableOutgoingDrcFlag(bodyText);
                        const nextReq = cleanedBody !== bodyText ? new Request(resource, { body: cleanedBody }) : resource;
                        return originalFetch.call(this, nextReq);
                    }).then((response) => wrapSanitizedFetchResponse(response, isGuideEndpoint, isPlayerEndpoint));
                }
            }
            return originalFetch.apply(this, arguments).then((response) => wrapSanitizedFetchResponse(response, isGuideEndpoint, isPlayerEndpoint));
        };
    }

    // 3. Hook XMLHttpRequest with substring pre-check & caching
    const originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(method, url) {
        this.__url = url;
        this.__ytLastRawLen = -1;
        this.__ytPrunedText = null;
        return originalOpen.apply(this, arguments);
    };

    const originalSend = XMLHttpRequest.prototype.send;
    if (typeof originalSend === 'function') {
        XMLHttpRequest.prototype.send = function(body) {
            if (typeof this.__url === 'string' &&
                (this.__url.includes('/player') || this.__url.includes('/get_watch') || this.__url.includes('/reel'))) {
                if (typeof body === 'string') {
                    const cleaned = disableOutgoingDrcFlag(body);
                    if (cleaned !== body) return originalSend.call(this, cleaned);
                } else if (body) {
                    const cleanedBin = stripOutgoingDrcBinaryBody(body);
                    if (cleanedBin !== body) return originalSend.call(this, cleanedBin);
                }
            }
            return originalSend.apply(this, arguments);
        };
    }

    const originalResponseTextGetter = Object.getOwnPropertyDescriptor(
        XMLHttpRequest.prototype,
        'responseText'
    );

    if (originalResponseTextGetter && originalResponseTextGetter.get) {
        Object.defineProperty(XMLHttpRequest.prototype, 'responseText', {
            get: function() {
                const originalText = originalResponseTextGetter.get.apply(this);
                if (typeof originalText === 'string' && this.__url && typeof this.__url === 'string') {
                    const isGuide = this.__url.includes('/guide');
                    const isTarget = isGuide ||
                        this.__url.includes('/player') ||
                        this.__url.includes('/browse') ||
                        this.__url.includes('/search') ||
                        this.__url.includes('/next') ||
                        this.__url.includes('/get_watch') ||
                        this.__url.includes('/reel');
                    if (isTarget) {
                        if (this.__ytLastRawLen === originalText.length && this.__ytPrunedText !== null) {
                            return this.__ytPrunedText;
                        }
                        const needsAd = !isGuide && hasAdStringHint(originalText);
                        const needsAudio = AUDIO_TAMPER && !isGuide && hasStreamingAudioHint(originalText);
                        const needsThumb = !isGuide && hasThumbStringHint(originalText);
                        const needsGuide = isGuide || hasGuideStringHint(originalText);
                        if (!needsAd && !needsAudio && !needsThumb && !needsGuide) {
                            this.__ytLastRawLen = originalText.length;
                            this.__ytPrunedText = originalText;
                            return originalText;
                        }
                        try {
                            const parsed = originalJsonParse(originalText);
                            if (needsAd) pruneAdsFromObject(parsed, 0);
                            if (needsAudio) sanitizeStreamingAudio(parsed);
                            if (needsThumb) upgradeThumbnailsInObject(parsed, 0);
                            if (needsGuide) injectStreamOsGuideItems(parsed);
                            const sanitized = JSON.stringify(parsed);
                            this.__ytLastRawLen = originalText.length;
                            this.__ytPrunedText = sanitized;
                            rememberSanitizedXhrText(sanitized);
                            return sanitized;
                        } catch (e) {
                            return originalText;
                        }
                    }
                }
                return originalText;
            },
            configurable: true,
            enumerable: true
        });
    }

    const originalResponseGetter = Object.getOwnPropertyDescriptor(
        XMLHttpRequest.prototype,
        'response'
    );

    if (originalResponseGetter && originalResponseGetter.get) {
        Object.defineProperty(XMLHttpRequest.prototype, 'response', {
            get: function() {
                const resp = originalResponseGetter.get.apply(this);
                if (resp && typeof resp === 'object' && this.responseType === 'json' &&
                    this.__url && typeof this.__url === 'string') {
                    const isGuide = this.__url.includes('/guide');
                    const isPlayer = this.__url.includes('/player') ||
                        this.__url.includes('/get_watch') ||
                        this.__url.includes('/reel');
                    const isTarget = isGuide ||
                        isPlayer ||
                        this.__url.includes('/browse') ||
                        this.__url.includes('/search') ||
                        this.__url.includes('/next');
                    if (isTarget && (!sanitizedResponseObjects || !sanitizedResponseObjects.has(resp))) {
                        if (sanitizedResponseObjects) sanitizedResponseObjects.add(resp);
                        if (isGuide) {
                            injectStreamOsGuideItems(resp);
                        } else {
                            if (hasAnyAdKeys(resp)) {
                                pruneAdsFromObject(resp, 0);
                            }
                            if (AUDIO_TAMPER || isPlayer) {
                                sanitizeStreamingAudio(resp);
                            }
                            upgradeThumbnailsInObject(resp, 0);
                        }
                    }
                }
                return resp;
            },
            configurable: true,
            enumerable: true
        });
    }

    // 4. Lightweight Event-Driven Ad Skipper (stops interval once MutationObserver attaches)
    let cachedPlayer = null;
    let lastAdSeekAt = 0;
    function skipResidualAd() {
        const player = cachedPlayer || document.querySelector('.html5-video-player');
        if (!player) return;

        const isAdShowing = player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting');
        if (!isAdShowing) return;

        const video = player.querySelector('video');
        // Seek at most once per 1.5s: this runs on every class mutation and repeated
        // seeks-to-end flush the MSE audio buffer (audible blips at ad boundaries).
        if (video && !isNaN(video.duration) && video.duration > 0 && isFinite(video.duration)) {
            const nowMs = Date.now();
            if (nowMs - lastAdSeekAt > 1500) {
                lastAdSeekAt = nowMs;
                video.currentTime = video.duration;
            }
        }

        const skipButtons = player.querySelectorAll(
            '.ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-skip-ad-button, .ytp-ad-skip-button-slot, .videoAdUiSkipButton'
        );
        for (let i = 0; i < skipButtons.length; i++) {
            const btn = skipButtons[i];
            if (btn && typeof btn.click === 'function') {
                btn.click();
            }
        }
    }

    let playerObserverInstalled = false;
    let attachIntervalId = null;
    let wiredAudioVideo = null;
    let lastQualityModeKey = '';

    function applyAudioOnlyVisuals(video) {
        if (!video || !video.style) return;
        if (isEffectiveAudioOnly()) {
            video.style.setProperty('opacity', '0', 'important');
            video.style.setProperty('visibility', 'hidden', 'important');
        } else {
            video.style.removeProperty('opacity');
            video.style.removeProperty('visibility');
        }
    }

    function applyAudioOnlyState(forceQualitySync) {
        const player = cachedPlayer || document.querySelector('.html5-video-player');
        const video = (player && player.querySelector('video')) || document.querySelector('video');
        applyAudioOnlyVisuals(video);

        if (!player) return;
        const effectiveAudio = isEffectiveAudioOnly();
        const srcKey = (video && video.currentSrc) ? video.currentSrc : 'default';
        const modeKey = `${effectiveAudio ? 'audio' : 'video'}:${srcKey}`;
        if (!forceQualitySync && modeKey === lastQualityModeKey) {
            return;
        }
        lastQualityModeKey = modeKey;

        try {
            if (effectiveAudio) {
                if (typeof player.setPlaybackQualityRange === 'function') {
                    player.setPlaybackQualityRange('tiny', 'tiny');
                }
                if (typeof player.setPlaybackQuality === 'function') {
                    player.setPlaybackQuality('tiny');
                }
            } else if (forceQualitySync) {
                const maxCap = MAX_VIDEO_HEIGHT >= 1080 ? 'hd1080' : 'hd720';
                if (typeof player.setPlaybackQualityRange === 'function') {
                    player.setPlaybackQualityRange('small', maxCap);
                }
            }
        } catch (e) {
        }
    }

    window.__yt_setPlaybackModes = function(opts) {
        if (!opts || typeof opts !== 'object') return;
        let labelsChanged = false;
        if (typeof opts.backgroundPlay === 'boolean' && opts.backgroundPlay !== bgPlayEnabled) {
            bgPlayEnabled = opts.backgroundPlay;
            labelsChanged = true;
        }
        if (typeof opts.audioOnly === 'boolean' && opts.audioOnly !== audioOnlyEnabled) {
            audioOnlyEnabled = opts.audioOnly;
            applyAudioOnlyState(true);
            labelsChanged = true;
        }
        if (labelsChanged) {
            syncStreamOsGuideLabels();
        }
    };

    window.__yt_openSidebar = function(toggle) {
        const isYtTv = window.location.hostname.includes('youtube.com') &&
            window.location.pathname.startsWith('/tv');
        if (!isYtTv) return 'not_youtube';

        const guide = document.querySelector('ytlr-guide-response');
        const isGuideFocused = !!(guide && !guide.classList.contains('jrEMd') && !guide.closest('.poMHrb'));
        if (toggle && isGuideFocused) {
            document.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, which: 39, bubbles: true, cancelable: true
            }));
            document.dispatchEvent(new KeyboardEvent('keyup', {
                key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, which: 39, bubbles: true, cancelable: true
            }));
            return 'closed';
        }
        if (isGuideFocused) {
            return 'open';
        }

        const hash = window.location.hash || '';
        const isWatch = hash.startsWith('#/watch');
        const hasDialog = !!document.querySelector('ytlr-dialog, ytlr-overlay-stage[open], [role="dialog"]');

        const triggerGuideFocus = function() {
            const g = document.querySelector('ytlr-guide-response');
            if (g && !g.closest('.poMHrb')) {
                g.dispatchEvent(new CustomEvent('focus-guide', { bubbles: true, cancelable: true }));
            }
            const stillUnfocused = !g || g.classList.contains('jrEMd');
            if (stillUnfocused) {
                document.dispatchEvent(new KeyboardEvent('keydown', {
                    key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true
                }));
                document.dispatchEvent(new KeyboardEvent('keyup', {
                    key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true
                }));
            }
        };

        if (isWatch || hasDialog) {
            document.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true
            }));
            document.dispatchEvent(new KeyboardEvent('keyup', {
                key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true
            }));
            setTimeout(triggerGuideFocus, 180);
        } else {
            triggerGuideFocus();
        }
        return 'opened';
    };

    let suppressNextEnterKeyUp = false;
    function getFocusedStreamOsGuideEntry() {
        const guide = document.querySelector('ytlr-guide-response');
        if (!guide || guide.classList.contains('jrEMd') || guide.closest('.poMHrb')) return null;
        const active = document.activeElement;
        const entry = (active && active.closest && active.closest('ytlr-guide-entry-renderer')) ||
            guide.querySelector('ytlr-guide-entry-renderer[aria-hidden="false"]');
        if (!entry) return null;
        const label = (entry.getAttribute('aria-label') || entry.textContent || '').trim();
        const action = matchStreamOsGuideLabel(label);
        return action ? { entry, action } : null;
    }

    if (typeof window !== 'undefined' && isYouTubeTvPage()) {
        window.handleBack = function() {
            if (streamOsSettingsOpen) {
                closeStreamOsSettingsModal();
                return true;
            }
            return false;
        };
        document.addEventListener('keydown', function(ev) {
            if (streamOsSettingsOpen) {
                const k = ev.key;
                const kc = ev.keyCode;
                if (k === 'ArrowUp' || kc === 38) {
                    ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation();
                    handleStreamOsSettingsKey('up');
                    return;
                }
                if (k === 'ArrowDown' || kc === 40) {
                    ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation();
                    handleStreamOsSettingsKey('down');
                    return;
                }
                if (k === 'ArrowLeft' || kc === 37 || k === 'Escape' || kc === 27) {
                    ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation();
                    handleStreamOsSettingsKey('back');
                    return;
                }
                if (k === 'Enter' || kc === 13) {
                    ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation();
                    if (!ev.repeat) {
                        suppressNextEnterKeyUp = true;
                        setTimeout(() => { suppressNextEnterKeyUp = false; }, 400);
                        handleStreamOsSettingsKey('activate');
                    }
                    return;
                }
                if (k === 'ArrowRight' || kc === 39) {
                    ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation();
                    return;
                }
            }
            if (ev.keyCode !== 13 && ev.key !== 'Enter') return;
            const matched = getFocusedStreamOsGuideEntry();
            if (!matched) return;
            ev.preventDefault();
            ev.stopPropagation();
            ev.stopImmediatePropagation();
            if (ev.repeat) return;
            suppressNextEnterKeyUp = true;
            setTimeout(() => { suppressNextEnterKeyUp = false; }, 400);
            executeStreamOsGuideAction(matched.action);
        }, true);

        document.addEventListener('keyup', function(ev) {
            if (ev.keyCode !== 13 && ev.key !== 'Enter') return;
            if (suppressNextEnterKeyUp) {
                suppressNextEnterKeyUp = false;
                ev.preventDefault();
                ev.stopPropagation();
                ev.stopImmediatePropagation();
            }
        }, true);

        document.addEventListener('click', function(ev) {
            const target = ev.target;
            const entry = target && target.closest ? target.closest('ytlr-guide-entry-renderer') : null;
            if (!entry) return;
            const label = (entry.getAttribute('aria-label') || entry.textContent || '').trim();
            const action = matchStreamOsGuideLabel(label);
            if (!action) return;
            ev.preventDefault();
            ev.stopPropagation();
            ev.stopImmediatePropagation();
            executeStreamOsGuideAction(action);
        }, true);
    }

    function attachPlayerObserver() {
        if (playerObserverInstalled) return;
        const player = document.querySelector('.html5-video-player');
        if (!player) return;
        cachedPlayer = player;
        playerObserverInstalled = true;
        if (attachIntervalId !== null) {
            clearInterval(attachIntervalId);
            attachIntervalId = null;
        }

        let lastNowPlayingSig = '';
        function extractVideoIdFromUrl() {
            try {
                const raw = (window.location.search || '') + '&' + (window.location.hash || '');
                const m = raw.match(/[?&#]v=([A-Za-z0-9_-]{11})/);
                return m ? m[1] : '';
            } catch (e) {
                return '';
            }
        }
        function reportNowPlayingToAndroid(videoEl) {
            try {
                if (!window.AndroidHub || typeof window.AndroidHub.updateNowPlaying !== 'function') return;
                const ms = navigator.mediaSession && navigator.mediaSession.metadata;
                let title = (ms && ms.title) ? String(ms.title).trim() : '';
                if (!title) {
                    const el = document.querySelector('.ytlr-video-title, .title.ytmusic-player-bar, h1');
                    if (el && el.textContent) title = el.textContent.trim();
                }
                if (!title && document.title) {
                    title = document.title.replace(/\s*-\s*YouTube(?:\s+Music)?\s*$/i, '').trim();
                }
                let subtitle = (ms && ms.artist) ? String(ms.artist).trim() : '';
                if (!subtitle) {
                    const ownerEl = document.querySelector('.ytlr-video-owner-renderer, .byline.ytmusic-player-bar');
                    if (ownerEl && ownerEl.textContent) subtitle = ownerEl.textContent.trim().replace(/\s+/g, ' ');
                }
                let artworkUrl = '';
                if (ms && Array.isArray(ms.artwork) && ms.artwork.length > 0) {
                    let bestArea = -1;
                    for (let i = 0; i < ms.artwork.length; i++) {
                        const entry = ms.artwork[i];
                        if (!entry || !entry.src) continue;
                        let area = 0;
                        const sz = String(entry.sizes || '').match(/(\d+)x(\d+)/);
                        if (sz) area = parseInt(sz[1], 10) * parseInt(sz[2], 10);
                        if (area >= bestArea) {
                            bestArea = area;
                            artworkUrl = String(entry.src).trim();
                        }
                    }
                }
                if (!artworkUrl) {
                    const vid = extractVideoIdFromUrl();
                    if (vid) artworkUrl = 'https://i.ytimg.com/vi/' + vid + '/hqdefault.jpg';
                }
                const isPlaying = Boolean(videoEl && !videoEl.paused && !videoEl.ended && videoEl.readyState >= 2);
                const sig = title + '|' + subtitle + '|' + artworkUrl + '|' + isPlaying;
                if (sig === lastNowPlayingSig) return;
                lastNowPlayingSig = sig;
                window.AndroidHub.updateNowPlaying(title, subtitle, artworkUrl, isPlaying);
            } catch (e) {
            }
        }

        const bindVideoEl = (v) => {
            if (!v || v === wiredAudioVideo) return;
            wiredAudioVideo = v;
            v.addEventListener('loadedmetadata', () => {
                if (isEffectiveAudioOnly()) applyAudioOnlyState(false);
                reportNowPlayingToAndroid(v);
            }, { passive: true });
            v.addEventListener('play', () => reportNowPlayingToAndroid(v), { passive: true });
            v.addEventListener('pause', () => reportNowPlayingToAndroid(v), { passive: true });
            v.addEventListener('ended', () => reportNowPlayingToAndroid(v), { passive: true });
            v.addEventListener('durationchange', () => reportNowPlayingToAndroid(v), { passive: true });
            reportNowPlayingToAndroid(v);
        };

        const observer = new MutationObserver(() => {
            skipResidualAd();
            const currentVideo = player.querySelector('video');
            if (currentVideo && currentVideo !== wiredAudioVideo) {
                bindVideoEl(currentVideo);
                if (isEffectiveAudioOnly()) applyAudioOnlyState(false);
            } else if (isEffectiveAudioOnly()) {
                applyAudioOnlyVisuals(currentVideo);
            }
        });
        observer.observe(player, {
            attributes: true,
            attributeFilter: ['class'],
            childList: true
        });

        bindVideoEl(player.querySelector('video'));

        skipResidualAd();
        if (isEffectiveAudioOnly()) applyAudioOnlyState(false);
    }

    attachIntervalId = setInterval(() => {
        if (!playerObserverInstalled) {
            attachPlayerObserver();
        } else {
            clearInterval(attachIntervalId);
            attachIntervalId = null;
        }
    }, 1000);

    // 5. CSP-Safe Style & YouTube TV Fixed Viewport Guard
    function findCspNonce() {
        const styles = document.querySelectorAll('style');
        for (let i = 0; i < styles.length; i++) {
            const n = styles[i].nonce || styles[i].getAttribute('nonce');
            if (n) return n;
        }
        const scripts = document.querySelectorAll('script');
        for (let i = 0; i < scripts.length; i++) {
            const n = scripts[i].nonce || scripts[i].getAttribute('nonce');
            if (n) return n;
        }
        return '';
    }

    function resetScrollOrigin(ev) {
        if (ev && ev.target &&
            ev.target !== document &&
            ev.target !== document.documentElement &&
            ev.target !== document.body &&
            ev.target !== window) {
            return;
        }
        if (window.scrollX !== 0 || window.scrollY !== 0) {
            window.scrollTo(0, 0);
        }
        if (document.documentElement && (document.documentElement.scrollTop !== 0 || document.documentElement.scrollLeft !== 0)) {
            document.documentElement.scrollTop = 0;
            document.documentElement.scrollLeft = 0;
        }
        if (document.body && (document.body.scrollTop !== 0 || document.body.scrollLeft !== 0)) {
            document.body.scrollTop = 0;
            document.body.scrollLeft = 0;
        }
    }

    let noForcedColorsSheet = null;
    function applyAdoptedNoForcedColorsSheet(root) {
        try {
            const target = root || document;
            if (!target || typeof CSSStyleSheet === 'undefined' || target.adoptedStyleSheets === undefined) return;
            if (!noForcedColorsSheet) {
                noForcedColorsSheet = new CSSStyleSheet();
                noForcedColorsSheet.replaceSync(
                    ':host, :root, html, body, *, *::before, *::after { forced-color-adjust: none !important; -webkit-forced-color-adjust: none !important; } ' +
                    ':root, html, body { color-scheme: dark !important; }'
                );
            }
            if (!target.adoptedStyleSheets.includes(noForcedColorsSheet)) {
                target.adoptedStyleSheets = [...target.adoptedStyleSheets, noForcedColorsSheet];
            }
        } catch (e) {
        }
    }

    try {
        if (typeof Element !== 'undefined' && Element.prototype && typeof Element.prototype.attachShadow === 'function' &&
            !Element.prototype.attachShadow.__ytNoForcedColorsWrapped) {
            const origAttachShadow = Element.prototype.attachShadow;
            const wrappedAttachShadow = function(init) {
                const shadow = origAttachShadow.call(this, init);
                if (shadow && (!init || init.mode !== 'closed')) {
                    applyAdoptedNoForcedColorsSheet(shadow);
                }
                return shadow;
            };
            Object.defineProperty(wrappedAttachShadow, '__ytNoForcedColorsWrapped', { value: true });
            Element.prototype.attachShadow = wrappedAttachShadow;
        }
    } catch (e) {
    }

    function applyTvViewportLock() {
        applyAdoptedNoForcedColorsSheet(document);
        const docEl = document.documentElement;
        if (docEl && docEl.style) {
            docEl.style.setProperty('forced-color-adjust', 'none', 'important');
            docEl.style.setProperty('-webkit-forced-color-adjust', 'none', 'important');
            docEl.style.setProperty('color-scheme', 'dark', 'important');
        }
        if (document.body && document.body.style) {
            document.body.style.setProperty('forced-color-adjust', 'none', 'important');
            document.body.style.setProperty('-webkit-forced-color-adjust', 'none', 'important');
            document.body.style.setProperty('color-scheme', 'dark', 'important');
        }

        const isYouTubeTv = isYouTubeTvPage();
        if (!isYouTubeTv) return;

        // CSSOM property writes bypass style-src inline-tag CSP restrictions cleanly.
        // overflow: clip prevents Blink focus/scrollIntoView from scrolling html/body by -80px.
        if (docEl && docEl.style) {
            docEl.style.setProperty('margin', '0', 'important');
            docEl.style.setProperty('padding', '0', 'important');
            docEl.style.setProperty('overflow', 'hidden', 'important');
            docEl.style.setProperty('overflow', 'clip', 'important');
            docEl.style.setProperty('overscroll-behavior', 'none', 'important');
        }
        if (document.body && document.body.style) {
            document.body.style.setProperty('margin', '0', 'important');
            document.body.style.setProperty('padding', '0', 'important');
            document.body.style.setProperty('overflow', 'hidden', 'important');
            document.body.style.setProperty('overflow', 'clip', 'important');
            document.body.style.setProperty('overscroll-behavior', 'none', 'important');
        }
        resetScrollOrigin();
    }

    function injectStyle() {
        applyTvViewportLock();
        applyAdoptedNoForcedColorsSheet(document);

        const nonce = findCspNonce();
        // Only inject <style> when a valid CSP nonce is available (or on non-CSP pages)
        if (!nonce && (window.location.hostname.includes('youtube.com') || window.location.hostname.includes('youtube-nocookie.com'))) {
            return;
        }

        const css = `
            :root, html, body, *, *::before, *::after {
                forced-color-adjust: none !important;
                -webkit-forced-color-adjust: none !important;
            }
            :root, html, body {
                color-scheme: dark !important;
            }
            .ytp-ad-overlay-container,
            .ytp-ad-message-container,
            .video-ads,
            .ytp-ad-progress-list,
            .ytp-ad-preview-container,
            .ytp-ad-skip-button-container,
            ytm-promoted-sparkles-web-renderer,
            ytd-promoted-video-renderer,
            ytd-compact-promoted-video-renderer,
            ytlr-ad-slot-renderer {
                display: none !important;
                visibility: hidden !important;
                opacity: 0 !important;
                pointer-events: none !important;
            }
            video {
                background-color: transparent !important;
            }
        `;

        const style = document.createElement('style');
        style.type = 'text/css';
        if (nonce) {
            style.setAttribute('nonce', nonce);
        }
        style.appendChild(document.createTextNode(css));
        if (document.head) {
            document.head.appendChild(style);
        }
    }

    function install() {
        injectStyle();
        attachPlayerObserver();
    }

    if (document.head && document.body) {
        install();
    } else {
        applyTvViewportLock();
        document.addEventListener('DOMContentLoaded', install, { once: true });
    }

    if (isYouTubeTvPage()) {
        try {
            if (window.ytInitialPlayerResponse && typeof window.ytInitialPlayerResponse === 'object') {
                sanitizeStreamingAudio(window.ytInitialPlayerResponse);
            }
            let initialPr = window.ytInitialPlayerResponse;
            Object.defineProperty(window, 'ytInitialPlayerResponse', {
                get: function() { return initialPr; },
                set: function(val) {
                    if (val && typeof val === 'object') {
                        sanitizeStreamingAudio(val);
                    }
                    initialPr = val;
                },
                configurable: true,
                enumerable: true
            });
        } catch (e) {
        }
        document.addEventListener('scroll', resetScrollOrigin, { capture: true, passive: true });
        window.addEventListener('scroll', resetScrollOrigin, { passive: true });
    }

    // 6. YouTube Music TV Experience (music.youtube.com): Floating Switcher, Clean CSS & 2D D-Pad Spatial Nav
    if (isYouTubeMusicPage()) {
        let currentYtmFocus = null;

        const injectMusicTvUi = () => {
            if (typeof document === 'undefined' || !document.head || !document.body) return;
            if (!document.getElementById('ytm-tv-style')) {
                const st = document.createElement('style');
                st.id = 'ytm-tv-style';
                st.textContent =
                    'html,body{cursor:none!important;}' +
                    'ytmusic-mealbar-promo-renderer,ytmusic-statement-banner-renderer,.ytmusic-promo-banner-renderer{display:none!important;}' +
                    '[data-ytm-focus="1"]{outline:3px solid #ffffff!important;outline-offset:2px!important;border-radius:8px!important;position:relative!important;z-index:10!important;}' +
                    '#ytm-tv-topbar{position:fixed;top:12px;right:18px;z-index:2147483000;display:flex;gap:8px;align-items:center;background:rgba(10,12,18,0.82);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border:1px solid rgba(255,255,255,0.16);border-radius:10px;padding:6px 8px;}' +
                    '#ytm-tv-topbar button{background:rgba(255,255,255,0.08);color:#fff;border:1px solid rgba(255,255,255,0.12);border-radius:7px;padding:7px 12px;font-size:13px;font-weight:600;cursor:pointer;font-family:Roboto,Inter,sans-serif;}' +
                    '#ytm-tv-topbar button[data-ytm-focus="1"]{background:#fff;color:#0b0d12;}';
                document.head.appendChild(st);
            }
            if (!document.getElementById('ytm-tv-topbar')) {
                const bar = document.createElement('div');
                bar.id = 'ytm-tv-topbar';
                const mkBtn = (label, onClick) => {
                    const b = document.createElement('button');
                    b.type = 'button';
                    b.textContent = label;
                    b.addEventListener('click', (ev) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        onClick();
                    });
                    return b;
                };
                bar.appendChild(mkBtn('YouTube TV', () => {
                    if (window.AndroidHub && typeof window.AndroidHub.switchToYouTubeTV === 'function') {
                        window.AndroidHub.switchToYouTubeTV();
                    }
                }));
                bar.appendChild(mkBtn('Live TV', () => {
                    if (window.AndroidHub && typeof window.AndroidHub.switchToLiveTv === 'function') {
                        window.AndroidHub.switchToLiveTv();
                    }
                }));
                bar.appendChild(mkBtn('Settings', () => openStreamOsSettingsModal()));
                document.body.appendChild(bar);
            }
        };

        const collectYtmCandidates = () => {
            const selector = [
                '#ytm-tv-topbar button',
                'ytmusic-guide-entry-renderer',
                'ytmusic-search-box input',
                'ytmusic-chip-cloud-chip-renderer a',
                'ytmusic-two-row-item-renderer a.ytmusic-two-row-item-renderer',
                'ytmusic-two-row-item-renderer .image-wrapper',
                'ytmusic-responsive-list-item-renderer',
                'ytmusic-player-bar tp-yt-paper-icon-button',
                'ytmusic-player-bar button',
                'a[href]',
                'button'
            ].join(',');
            const raw = document.querySelectorAll(selector);
            const seen = new Set();
            const out = [];
            for (let i = 0; i < raw.length; i++) {
                const el = raw[i];
                if (!el || seen.has(el)) continue;
                if (el.closest && el.closest('#streamos-settings-overlay')) continue;
                if (el.disabled || el.getAttribute('aria-hidden') === 'true') continue;
                const r = el.getBoundingClientRect();
                if (r.width < 12 || r.height < 12) continue;
                if (r.bottom < -400 || r.top > window.innerHeight + 600) continue;
                seen.add(el);
                out.push({ el, rect: r });
            }
            return out;
        };

        const setYtmFocus = (el) => {
            if (currentYtmFocus && currentYtmFocus !== el) {
                currentYtmFocus.removeAttribute('data-ytm-focus');
            }
            currentYtmFocus = el;
            if (!el) return;
            el.setAttribute('data-ytm-focus', '1');
            try {
                if (typeof el.focus === 'function') el.focus({ preventScroll: true });
            } catch (e) {
            }
            try {
                if (typeof el.scrollIntoView === 'function') {
                    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                }
            } catch (e) {
            }
        };

        window.__ytm_dpad = function(dir) {
            if (streamOsSettingsOpen) {
                return handleStreamOsSettingsKey(dir);
            }
            injectMusicTvUi();
            const candidates = collectYtmCandidates();
            if (candidates.length === 0) return false;
            if (!currentYtmFocus || !document.contains(currentYtmFocus)) {
                const preferred = candidates.find((c) => !c.el.closest('#ytm-tv-topbar')) || candidates[0];
                setYtmFocus(preferred.el);
                return true;
            }
            const origin = currentYtmFocus.getBoundingClientRect();
            const ox = origin.left + origin.width / 2;
            const oy = origin.top + origin.height / 2;
            let best = null;
            let bestScore = Infinity;

            for (let i = 0; i < candidates.length; i++) {
                const c = candidates[i];
                if (c.el === currentYtmFocus) continue;
                const cx = c.rect.left + c.rect.width / 2;
                const cy = c.rect.top + c.rect.height / 2;
                const dx = cx - ox;
                const dy = cy - oy;
                let primary = 0;
                let perp = 0;
                if (dir === 'right') {
                    if (dx <= 6) continue;
                    primary = dx; perp = Math.abs(dy);
                } else if (dir === 'left') {
                    if (dx >= -6) continue;
                    primary = -dx; perp = Math.abs(dy);
                } else if (dir === 'down') {
                    if (dy <= 6) continue;
                    primary = dy; perp = Math.abs(dx);
                } else if (dir === 'up') {
                    if (dy >= -6) continue;
                    primary = -dy; perp = Math.abs(dx);
                } else {
                    continue;
                }
                const score = primary + perp * 2.5;
                if (score < bestScore) {
                    bestScore = score;
                    best = c.el;
                }
            }
            if (best) {
                setYtmFocus(best);
                return true;
            }
            return false;
        };

        window.__ytm_activate = function() {
            if (streamOsSettingsOpen) {
                handleStreamOsSettingsKey('activate');
                return 'activated';
            }
            if (!currentYtmFocus || !document.contains(currentYtmFocus)) {
                return 'none';
            }
            const tag = String(currentYtmFocus.tagName || '').toUpperCase();
            if (tag === 'INPUT' || tag === 'TEXTAREA') {
                return 'native';
            }
            try {
                const innerPlay = currentYtmFocus.querySelector &&
                    currentYtmFocus.querySelector('ytmusic-play-button-renderer, a[href], button');
                if (currentYtmFocus.tagName === 'YTMUSIC-RESPONSIVE-LIST-ITEM-RENDERER' && innerPlay && typeof innerPlay.click === 'function') {
                    innerPlay.click();
                } else if (typeof currentYtmFocus.click === 'function') {
                    currentYtmFocus.click();
                }
                return 'activated';
            } catch (e) {
                return 'none';
            }
        };

        window.handleBack = function() {
            if (streamOsSettingsOpen) {
                closeStreamOsSettingsModal();
                return true;
            }
            const closeBtn = document.querySelector('ytmusic-player-page .toggle-player-page-button, tp-yt-paper-dialog[aria-hidden="false"] .close-button');
            const playerPage = document.querySelector('ytmusic-player-page');
            if (playerPage && playerPage.hasAttribute('player-page-open_')) {
                if (closeBtn && typeof closeBtn.click === 'function') {
                    closeBtn.click();
                    return true;
                }
            }
            if (window.history && window.history.length > 1 && window.location.pathname && window.location.pathname !== '/') {
                window.history.back();
                return true;
            }
            return false;
        };

        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', injectMusicTvUi, { once: true });
        } else {
            injectMusicTvUi();
        }
    }

    if (typeof window !== 'undefined' && window.__yt_test_expose === true) {
        window.__yt_audio_test = {
            isDrcAudioFormat,
            getAudioTrackGroupKey,
            sanitizeAudioConfig,
            sanitizeStreamingDataObject,
            sanitizeStreamingAudio,
            disableOutgoingDrcFlag,
            upgradeThumbnailsInObject
        };
    }
})();
