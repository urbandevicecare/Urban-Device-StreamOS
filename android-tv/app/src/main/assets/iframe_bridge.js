(function () {
  'use strict';

  if (window.__streamos_iframe_bridge_v1) return;
  window.__streamos_iframe_bridge_v1 = true;

  // Never alter top-level YouTube or subframes hosted inside YouTube TV Leanback (managed by adblock.js);
  // DO allow YouTube /embed/ subframes hosted inside StreamOS to bind to our YouTube HUD controls.
  const hostNow = String((window.location && window.location.hostname) || '').toLowerCase();
  const isYouTubeHostNow = hostNow.includes('youtube.com') || hostNow.includes('youtube-nocookie.com');
  let isHostedInsideYouTubeTv = false;
  try {
    if (
      window.top &&
      window.top !== window &&
      window.top.location &&
      String(window.top.location.hostname || '').toLowerCase().includes('youtube.com')
    ) {
      isHostedInsideYouTubeTv = true;
    }
  } catch (_) {
    if (typeof document !== 'undefined' && String(document.referrer).includes('youtube.com/tv')) {
      isHostedInsideYouTubeTv = true;
    }
  }
  if ((window === window.top && isYouTubeHostNow) || isHostedInsideYouTubeTv) {
    return;
  }

  // Clean Stereo Guard for non-YouTube pages (top-level StreamOS & non-YouTube embeds)
  // Allows AC-3 / E-AC-3 / multichannel when hardware surround output is available.
  if (!isYouTubeHostNow) {
    try {
      const hwSurround = Boolean(window.__yt_hw_caps && window.__yt_hw_caps.hwSurround === true);
      const SURROUND_RE = /(?:^|[",\s;=])(ec-3|ec\+3|eac3|ac-3|ac3)(?:[",\s;]|$)/i;
      const ALWAYS_UNSUPPORTED_RE = /(?:^|[",\s;=])(ac-4(?:\.[^",\s;]+)?|dtsc|dtse|dtsx|dts|iamf|mlpa|mp4a\.40\.42)(?:[",\s;]|$)/i;
      const MULTI_CH_RE = /;\s*channels\s*=\s*"?([3-9]|\d{2,})/i;
      const isSurroundOrUnsupported = function (mime) {
        if (typeof mime !== 'string') return false;
        if (ALWAYS_UNSUPPORTED_RE.test(mime)) return true;
        if (hwSurround) return false;
        return SURROUND_RE.test(mime) || MULTI_CH_RE.test(mime);
      };
      if (typeof window.MediaSource === 'function' && typeof window.MediaSource.isTypeSupported === 'function') {
        const origMse = window.MediaSource.isTypeSupported.bind(window.MediaSource);
        window.MediaSource.isTypeSupported = function (mime) {
          if (isSurroundOrUnsupported(mime)) return false;
          return origMse(mime);
        };
      }
      if (typeof HTMLMediaElement !== 'undefined' && HTMLMediaElement.prototype && typeof HTMLMediaElement.prototype.canPlayType === 'function') {
        const origCpt = HTMLMediaElement.prototype.canPlayType;
        HTMLMediaElement.prototype.canPlayType = function (mime) {
          if (isSurroundOrUnsupported(mime)) return '';
          return origCpt.call(this, mime);
        };
      }
      if (navigator && navigator.mediaCapabilities && typeof navigator.mediaCapabilities.decodingInfo === 'function') {
        const origDec = navigator.mediaCapabilities.decodingInfo.bind(navigator.mediaCapabilities);
        navigator.mediaCapabilities.decodingInfo = async function (cfg) {
          const audio = cfg && cfg.audio;
          if (audio) {
            const ch = parseInt(String(audio.channels || '2'), 10);
            if ((!hwSurround && (audio.spatialRendering === true || (Number.isFinite(ch) && ch > 2))) || isSurroundOrUnsupported(audio.contentType)) {
              return { supported: false, smooth: false, powerEfficient: false };
            }
          }
          return origDec(cfg);
        };
      }
    } catch (_) {}
  }

  // Only activate embed UI hiding, popup blocking, autoplay & telemetry hooks inside subframes
  if (window === window.top) return;

  // Block popunder / popup ad windows & target="_blank" redirects inside third-party video embeds
  const AD_POPUP_HOST_RE =
    /(?:popads|popcash|propellerads|adsterra|highperformanceformat|topcreativeformat|effectivegatecpm|exoclick|realsrv|juicyads|trafficjunky|hilltopads|onclkds|clickadu|monetag|adtng|doubleclick|googlesyndication|tsyndicate|acscdn|rokavitynagejy|xadsmart)/i;
  const BLOCKED_SCHEME_RE = /^(?:intent|market|tel|sms|mailto):/i;

  function isPopupOrAdTarget(href, target) {
    if (String(target || '').toLowerCase() === '_blank') return true;
    const urlStr = String(href || '').trim();
    if (!urlStr) return false;
    if (BLOCKED_SCHEME_RE.test(urlStr)) return true;
    return AD_POPUP_HOST_RE.test(urlStr);
  }

  function noopWindowOpen() {
    return null;
  }

  try {
    Object.defineProperty(window, 'open', {
      value: noopWindowOpen,
      writable: false,
      configurable: false,
    });
  } catch (_) {
    try {
      window.open = noopWindowOpen;
    } catch (_) {}
  }

  try {
    if (typeof Window !== 'undefined' && Window.prototype) {
      Object.defineProperty(Window.prototype, 'open', {
        value: noopWindowOpen,
        writable: false,
        configurable: false,
      });
    }
  } catch (_) {}

  try {
    if (typeof HTMLAnchorElement !== 'undefined' && HTMLAnchorElement.prototype && HTMLAnchorElement.prototype.click) {
      const origAnchorClick = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        if (isPopupOrAdTarget(this.href || this.getAttribute('href'), this.target)) {
          return;
        }
        return origAnchorClick.apply(this, arguments);
      };
    }
    if (typeof HTMLFormElement !== 'undefined' && HTMLFormElement.prototype && HTMLFormElement.prototype.submit) {
      const origFormSubmit = HTMLFormElement.prototype.submit;
      HTMLFormElement.prototype.submit = function () {
        if (isPopupOrAdTarget(this.action || this.getAttribute('action'), this.target)) {
          return;
        }
        return origFormSubmit.apply(this, arguments);
      };
    }
  } catch (_) {}

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    const blockBlankNavigation = function (ev) {
      try {
        let node = ev && ev.target;
        while (node && node.nodeType === 1) {
          if (node.tagName === 'A') {
            if (isPopupOrAdTarget(node.href || node.getAttribute('href'), node.target)) {
              ev.preventDefault();
              if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
              return;
            }
          } else if (node.tagName === 'FORM') {
            if (isPopupOrAdTarget(node.action || node.getAttribute('action'), node.target)) {
              ev.preventDefault();
              if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
              return;
            }
          }
          node = node.parentElement;
        }
      } catch (_) {}
    };
    document.addEventListener('click', blockBlankNavigation, true);
    document.addEventListener('auxclick', blockBlankNavigation, true);
    document.addEventListener('submit', blockBlankNavigation, true);
  }

  const trackedVideos = new Set();
  const shadowRoots = new Set();
  const styledShadowRoots = new Set();
  const adStyledShadowRoots = new Set();
  let activeVideo = null;
  let lastEmitTs = 0;
  let nativeUiHidden = false;
  let adOnlyCssInjected = false;
  let autoStartActive = true;
  let userMuted = false;
  let clickedStartOverlay = false;
  let pendingPlayCmd = false;

  const AD_ONLY_CSS =
    '.ytp-ad-overlay-container,.ytp-ad-message-container,.video-ads,.ytp-ad-progress-list,' +
    '.ytp-ad-preview-container,.ytp-ad-skip-button-container,.dmp_Ad,' +
    'ins.adsbygoogle,[class*="popunder"],[id*="popunder"],[class*="ad-overlay"],[class*="ad-banner"],' +
    'a[target="_blank"][style*="fixed"],a[target="_blank"][style*="absolute"]{opacity:0!important;pointer-events:none!important;}';

  const HIDE_CONTROLS_CSS =
    '.vjs-control-bar,.jw-controls,.jw-controlbar,.plyr__controls,' +
    '.art-bottom,.art-mask,.art-control,.shaka-controls-container,[data-media-controls],' +
    '.dmp_Controls,.dmp_TopBar,.audio_player_controls,' +
    '.controls_vod,.controls_layer_1,.controls_bottom_left,.controls_bottom_center,.controls_bottom_right,.seek_bar,.button_play,.player_banner,' +
    '[class*="control-bar"],[class*="ControlBar"],[class*="controls_"]{opacity:0!important;pointer-events:none!important;}' +
    '.vjs-big-play-button,.jw-display,.plyr__control--overlaid,.dmp_StartScreen,.shaka-play-button{opacity:0!important;}' +
    'body,html{cursor:none!important;}';

  function stripSubframeAdsAndOverlays() {
    if (typeof document === 'undefined') return;
    try {
      const player = document.querySelector('.html5-video-player');
      if (player && (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting'))) {
        const adVid = player.querySelector('video');
        if (adVid && Number.isFinite(adVid.duration) && adVid.duration > 0) {
          adVid.currentTime = adVid.duration;
        }
        const skipBtns = player.querySelectorAll(
          '.ytp-ad-skip-button,.ytp-ad-skip-button-modern,.ytp-skip-ad-button,.ytp-ad-skip-button-slot'
        );
        for (let i = 0; i < skipBtns.length; i++) {
          if (skipBtns[i] && typeof skipBtns[i].click === 'function') skipBtns[i].click();
        }
      }
      // Remove invisible click-hijack popunder overlay traps & ad banners injected by video hosts
      const traps = document.querySelectorAll(
        'body > div[style*="214748364"], body > a[style*="214748364"], a[target="_blank"], .adsbox, ins.adsbygoogle, .player-msg, .dmp_Ad, [class*="ad-overlay"], [class*="ad-banner"], [class*="popunder"], [id*="popunder"], [id^="ad_"], [id^="ads_"], [id*="-ad-"]'
      );
      for (let i = 0; i < traps.length; i++) {
        const el = traps[i];
        if (!el) continue;
        if (el.tagName === 'A' && typeof el.removeAttribute === 'function') {
          el.removeAttribute('target');
          if (!el.querySelector('video, iframe') && el.parentNode && AD_POPUP_HOST_RE.test(el.href || '')) {
            el.parentNode.removeChild(el);
            continue;
          }
        }
        if (!el.querySelector('video, iframe') && el.parentNode) {
          el.parentNode.removeChild(el);
        }
      }
    } catch (_) {}
  }

  function injectAdStyleIntoRoot(root) {
    if (!root || adStyledShadowRoots.has(root)) return;
    try {
      const style = document.createElement('style');
      style.id = '__streamos_ad_only';
      style.textContent = AD_ONLY_CSS;
      root.appendChild(style);
      adStyledShadowRoots.add(root);
    } catch (_) {}
  }

  function injectAdOnlyStyleOnce() {
    if (!adOnlyCssInjected) {
      const target = document.head || document.documentElement;
      if (target) {
        adOnlyCssInjected = true;
        try {
          const style = document.createElement('style');
          style.id = '__streamos_ad_only';
          style.textContent = AD_ONLY_CSS;
          target.appendChild(style);
        } catch (_) {}
      }
    }
    shadowRoots.forEach(injectAdStyleIntoRoot);
  }

  function injectCleanStyleIntoRoot(root) {
    if (!root || styledShadowRoots.has(root)) return;
    try {
      const style = document.createElement('style');
      style.id = '__streamos_clean_embed';
      style.textContent = HIDE_CONTROLS_CSS;
      root.appendChild(style);
      styledShadowRoots.add(root);
    } catch (_) {}
  }

  // Capture open and closed Shadow DOM roots created by embed players (Dailymotion, Plyr, JW, etc.)
  if (typeof Element !== 'undefined' && Element.prototype && Element.prototype.attachShadow) {
    const origAttachShadow = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const root = origAttachShadow.call(this, init);
      shadowRoots.add(root);
      injectAdStyleIntoRoot(root);
      if (nativeUiHidden) {
        injectCleanStyleIntoRoot(root);
      }
      return root;
    };
  }

  function hideEmbedChromeOnce() {
    injectAdOnlyStyleOnce();
    if (!nativeUiHidden) {
      const target = document.head || document.documentElement;
      if (target) {
        nativeUiHidden = true;
        try {
          const style = document.createElement('style');
          style.id = '__streamos_clean_embed';
          style.textContent = HIDE_CONTROLS_CSS;
          target.appendChild(style);
        } catch (_) {}
      }
    }
    shadowRoots.forEach(injectCleanStyleIntoRoot);
  }

  function showEmbedChromeAgain() {
    nativeUiHidden = false;
    try {
      const existing = document.getElementById('__streamos_clean_embed');
      if (existing && existing.parentNode) {
        existing.parentNode.removeChild(existing);
      }
    } catch (_) {}
    shadowRoots.forEach(function (root) {
      try {
        const s = typeof root.getElementById === 'function'
          ? root.getElementById('__streamos_clean_embed')
          : (typeof root.querySelector === 'function' ? root.querySelector('#__streamos_clean_embed') : null);
        if (s && s.parentNode) s.parentNode.removeChild(s);
        styledShadowRoots.delete(root);
      } catch (_) {}
    });
  }

  function emitTelemetry(v, reqId, force) {
    if (!v) return;
    const now = Date.now();
    if (!force && now - lastEmitTs < 350) return;
    lastEmitTs = now;

    const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
    const cur = Number.isFinite(v.currentTime) && v.currentTime >= 0 ? v.currentTime : 0;
    let bufferedEnd = 0;
    try {
      if (v.buffered && v.buffered.length > 0) {
        bufferedEnd = v.buffered.end(v.buffered.length - 1);
      }
    } catch (_) {}

    let subtitleTracks = [];
    try {
      if (v.textTracks && v.textTracks.length > 0) {
        for (let i = 0; i < v.textTracks.length; i++) {
          const t = v.textTracks[i];
          if (!t) continue;
          const kind = String(t.kind || '').toLowerCase();
          if (kind && kind !== 'subtitles' && kind !== 'captions') continue;
          subtitleTracks.push({
            index: i,
            label: t.label || t.language || 'Track ' + (i + 1),
            language: t.language || '',
            active: t.mode === 'showing',
          });
        }
      }
    } catch (_) {}

    try {
      window.top.postMessage(
        {
          __streamos_iframe_telemetry: {
            ready: true,
            paused: Boolean(v.paused),
            ended: Boolean(v.ended),
            currentTime: cur,
            duration: dur,
            bufferedEnd: bufferedEnd,
            muted: Boolean(v.muted),
            volume: Number.isFinite(v.volume) ? v.volume : 1,
            subtitleTracks: subtitleTracks,
            reqId: reqId || '',
            ts: now,
          },
        },
        '*'
      );
    } catch (_) {}
  }

  function ensureUnmuted(v) {
    if (!v || userMuted) return;
    try {
      if (v.muted) v.muted = false;
      if (Number.isFinite(v.volume) && v.volume === 0) v.volume = 1;
    } catch (_) {}
  }

  function querySelectorAcrossRoots(sel) {
    try {
      const direct = typeof document !== 'undefined' && typeof document.querySelector === 'function'
        ? document.querySelector(sel)
        : null;
      if (direct) return direct;
    } catch (_) {}
    let found = null;
    shadowRoots.forEach(function (root) {
      if (found || !root || typeof root.querySelector !== 'function') return;
      try {
        const hit = root.querySelector(sel);
        if (hit) found = hit;
      } catch (_) {}
    });
    return found;
  }

  function isAdVideoElement(el) {
    if (!el || el.tagName !== 'VIDEO') return true;
    try {
      const title = String(el.title || (typeof el.getAttribute === 'function' ? el.getAttribute('title') : '') || '');
      if (/advertisement/i.test(title)) return true;
      if (typeof el.closest === 'function' && el.closest('.ima_slot, [class*="ima_"], .video-ads, .ad-container, .dmp_Ad')) {
        return true;
      }
    } catch (_) {}
    return false;
  }

  function isVideoUnloaded(v) {
    if (!v) return true;
    return !v.currentSrc && !v.src && (v.readyState || 0) === 0;
  }

  let startOverlayAttempts = 0;
  let sentNeedTapForMissingVideo = false;
  function tryClickStartOverlay() {
    if (startOverlayAttempts >= 6 || !autoStartActive || typeof document === 'undefined') return false;
    const selectors = [
      'button.button_play',
      '.video_button_action',
      '.controls_play_button',
      '.dmp_StartScreen button',
      '.dmp_StartScreen',
      '.dmp_PlaybackButton',
      'button[aria-label*="Play" i]',
      'button[aria-label*="Start" i]',
      'button[title*="Play" i]',
      '[data-testid="play-button"]',
      '[data-player-play]',
      '.video-play-btn',
      '.vjs-big-play-button',
      '.vjs-poster',
      '.jw-icon-playback',
      '.jw-icon-display',
      '.jw-display-icon-container',
      '.plyr__control--overlaid',
      '.plyr__poster',
      '.art-state button',
      '.art-icon-state',
      '.art-video-player',
      '.shaka-play-button',
      '.play-btn',
      '.play-button',
      '[class*="play-btn" i]',
      '[class*="playButton" i]',
      '.vp_video_stub',
      '.vid-card_cnt',
      '.vp-layer-stub',
      '.bigPlayUI',
      '[class*="bigPlay"]',
      '.video_box_msg',
      '.videoplayer_thumb',
    ];
    for (let i = 0; i < selectors.length; i++) {
      try {
        const btn = querySelectorAcrossRoots(selectors[i]);
        if (
          btn &&
          btn.tagName !== 'A' &&
          (typeof btn.closest !== 'function' || !btn.closest('a[href], [target="_blank"]')) &&
          typeof btn.click === 'function'
        ) {
          startOverlayAttempts += 1;
          clickedStartOverlay = startOverlayAttempts >= 6;
          btn.click();
          return true;
        }
      } catch (_) {}
    }
    return false;
  }

  function safePlay(v, reqId, allowMutedFallback) {
    if (!v) return;
    if (v.ended) {
      try {
        v.currentTime = 0;
      } catch (_) {}
    }
    ensureUnmuted(v);
    try {
      const p = v.play();
      if (p && typeof p.then === 'function') {
        p.then(function () {
          ensureUnmuted(v);
          emitTelemetry(v, reqId, true);
        }).catch(function () {
          if (allowMutedFallback !== false) {
            try {
              v.muted = true;
              const p2 = v.play();
              if (p2 && typeof p2.catch === 'function') p2.catch(function () {});
            } catch (_) {}
          }
          try {
            window.top.postMessage({ __streamos_iframe_need_tap: true }, '*');
          } catch (_) {}
          emitTelemetry(v, reqId, true);
        });
      }
    } catch (_) {}
  }

  function bindMediaElement(el) {
    if (isAdVideoElement(el) || trackedVideos.has(el)) return;
    trackedVideos.add(el);
    if (
      !activeVideo ||
      activeVideo.isConnected === false ||
      isAdVideoElement(activeVideo) ||
      (!el.paused && activeVideo.paused) ||
      ((el.currentSrc || el.src) && !(activeVideo.currentSrc || activeVideo.src))
    ) {
      activeVideo = el;
    }

    const immediateEvents = [
      'loadedmetadata',
      'durationchange',
      'canplay',
      'play',
      'playing',
      'pause',
      'seeked',
      'progress',
      'volumechange',
      'ended',
    ];
    let lastTimeUpdateTelemetryAt = 0;
    for (let i = 0; i < immediateEvents.length; i++) {
      const evName = immediateEvents[i];
      el.addEventListener(
        evName,
        function () {
          if (isAdVideoElement(el)) return;
          if (el.currentSrc || el.src || el.readyState >= 1) {
            activeVideo = el;
          }
          if (autoStartActive && !userMuted) {
            if (evName === 'play' || evName === 'playing') {
              ensureUnmuted(el);
            }
            if ((evName === 'loadedmetadata' || evName === 'canplay') && el.paused && !el.ended) {
              safePlay(el, '', false);
            }
          }
          emitTelemetry(el, '', true);
        },
        { passive: true }
      );
    }
    el.addEventListener(
      'timeupdate',
      function () {
        if (isAdVideoElement(el)) return;
        if (el.currentSrc || el.src || el.readyState >= 1) {
          activeVideo = el;
        }
        const now = Date.now();
        if (now - lastTimeUpdateTelemetryAt >= 500) {
          lastTimeUpdateTelemetryAt = now;
          emitTelemetry(el, '', false);
        }
      },
      { passive: true }
    );

    if ((autoStartActive || pendingPlayCmd) && el.paused && (el.readyState >= 1 || el.currentSrc || el.src)) {
      pendingPlayCmd = false;
      safePlay(el, '', false);
    }
    emitTelemetry(el, '', true);
  }

  // Hook HTMLMediaElement prototype at document_start so even detached/closed-shadow videos register
  if (typeof HTMLMediaElement !== 'undefined' && HTMLMediaElement.prototype) {
    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      bindMediaElement(this);
      if (autoStartActive && !userMuted && this.tagName === 'VIDEO') {
        ensureUnmuted(this);
      }
      return origPlay.apply(this, arguments);
    };

    const origLoad = HTMLMediaElement.prototype.load;
    HTMLMediaElement.prototype.load = function () {
      bindMediaElement(this);
      return origLoad.apply(this, arguments);
    };
  }

  function scanForVideos() {
    if (typeof document === 'undefined') return;
    injectAdOnlyStyleOnce();
    const docVideos = document.querySelectorAll('video');
    for (let i = 0; i < docVideos.length; i++) {
      bindMediaElement(docVideos[i]);
    }
    shadowRoots.forEach(function (root) {
      try {
        const sVideos = root.querySelectorAll('video');
        for (let j = 0; j < sVideos.length; j++) {
          bindMediaElement(sVideos[j]);
        }
      } catch (_) {}
    });
  }

  function pickBestVideo() {
    scanForVideos();
    let best = null;
    let bestScore = -1;
    trackedVideos.forEach(function (v) {
      if (!v || v.isConnected === false || isAdVideoElement(v)) return;
      let score = 0;
      if (!v.paused) score += 200;
      if (v.currentSrc || v.src || (v.readyState || 0) >= 1) score += 120;
      if (Number.isFinite(v.duration) && v.duration > 10) score += 80;
      if (typeof v.getBoundingClientRect === 'function') {
        try {
          const rect = v.getBoundingClientRect();
          if (rect && rect.width > 0 && rect.height > 0) {
            score += 60 + Math.min(50, (rect.width * rect.height) / 20000);
          }
        } catch (_) {}
      }
      score += ((v.videoWidth || 0) * (v.videoHeight || 0)) / 10000;
      if (v.id === 'video') score += 25;
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    });
    if (best) activeVideo = best;
    return best;
  }

  function relayToChildFrames(cmdObj) {
    const hop = Number(cmdObj.hop) || 0;
    if (hop >= 4) return;
    const forwarded = {
      __streamos_iframe_cmd: Object.assign({}, cmdObj, { hop: hop + 1 }),
    };
    for (let i = 0; i < window.frames.length; i++) {
      try {
        window.frames[i].postMessage(forwarded, '*');
      } catch (_) {}
    }
  }

  function tryVendorPlayerPlay() {
    try {
      if (typeof window.jwplayer === 'function') {
        const jw = window.jwplayer();
        if (jw && typeof jw.play === 'function') {
          jw.play(true);
          return true;
        }
      }
    } catch (_) {}
    return false;
  }

  function trySafeCenterClick() {
    try {
      if (typeof document === 'undefined' || typeof document.elementFromPoint !== 'function') return false;
      const w = Number(window.innerWidth) || 0;
      const h = Number(window.innerHeight) || 0;
      if (w <= 0 || h <= 0) return false;
      const el = document.elementFromPoint(w / 2, h / 2);
      if (!el || el.tagName === 'A' || el.tagName === 'BODY' || el.tagName === 'HTML') return false;
      if (typeof el.closest === 'function' && el.closest('a[href], [target="_blank"]')) return false;
      if (typeof el.click === 'function') {
        el.click();
        return true;
      }
    } catch (_) {}
    return false;
  }

  function executeCommand(cmdObj) {
    if (!cmdObj || typeof cmdObj.cmd !== 'string') return;
    relayToChildFrames(cmdObj);

    if (cmdObj.hideNativeUi === true) {
      hideEmbedChromeOnce();
    } else if (cmdObj.hideNativeUi === false) {
      showEmbedChromeAgain();
    }

    const v = pickBestVideo();
    if (!v || (isVideoUnloaded(v) && (cmdObj.cmd === 'play' || cmdObj.cmd === 'toggle'))) {
      if (cmdObj.cmd === 'play' || cmdObj.cmd === 'toggle') {
        autoStartActive = true;
        pendingPlayCmd = true;
        startOverlayAttempts = 0;
        clickedStartOverlay = false;
        const jwStarted = tryVendorPlayerPlay();
        const overlayClicked = tryClickStartOverlay();
        if (!jwStarted && !overlayClicked) {
          trySafeCenterClick();
          try {
            window.top.postMessage({ __streamos_iframe_need_tap: true }, '*');
          } catch (_) {}
        }
      }
      return;
    }

    const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 1e9;
    switch (cmdObj.cmd) {
      case 'play':
        autoStartActive = true;
        pendingPlayCmd = false;
        userMuted = false;
        safePlay(v, cmdObj.reqId, true);
        if (v.paused) {
          startOverlayAttempts = 0;
          clickedStartOverlay = false;
          tryClickStartOverlay();
          setTimeout(function () {
            if (autoStartActive && v.paused && !v.ended) {
              try {
                window.top.postMessage({ __streamos_iframe_need_tap: true }, '*');
              } catch (_) {}
            }
          }, 450);
        }
        break;
      case 'pause':
        autoStartActive = false;
        pendingPlayCmd = false;
        try {
          v.pause();
        } catch (_) {}
        break;
      case 'toggle':
        if (v.paused || v.ended) {
          autoStartActive = true;
          safePlay(v, cmdObj.reqId, true);
          if (v.paused) {
            startOverlayAttempts = 0;
            clickedStartOverlay = false;
            tryClickStartOverlay();
            setTimeout(function () {
              if (autoStartActive && v.paused && !v.ended) {
                try {
                  window.top.postMessage({ __streamos_iframe_need_tap: true }, '*');
                } catch (_) {}
              }
            }, 450);
          }
        } else {
          autoStartActive = false;
          try {
            v.pause();
          } catch (_) {}
        }
        break;
      case 'seekRelative': {
        const delta = Number(cmdObj.value) || 0;
        const target = Math.max(0, Math.min(dur, (v.currentTime || 0) + delta));
        try {
          v.currentTime = target;
        } catch (_) {}
        break;
      }
      case 'seekTo': {
        const target = Math.max(0, Math.min(dur, Number(cmdObj.value) || 0));
        try {
          v.currentTime = target;
        } catch (_) {}
        break;
      }
      case 'muteToggle':
        userMuted = !v.muted;
        v.muted = userMuted;
        if (!v.muted && v.volume === 0) {
          v.volume = 1;
        }
        break;
      case 'unmute':
        userMuted = false;
        v.muted = false;
        if (v.volume === 0) v.volume = 1;
        break;
      case 'setSubtitleTrack': {
        const subIdx = Number(cmdObj.value);
        try {
          if (v.textTracks && v.textTracks.length > 0) {
            for (let i = 0; i < v.textTracks.length; i++) {
              const t = v.textTracks[i];
              if (!t) continue;
              t.mode = Number.isFinite(subIdx) && subIdx >= 0 && i === subIdx ? 'showing' : 'disabled';
            }
          }
        } catch (_) {}
        break;
      }
      case 'ping':
        break;
      default:
        return;
    }

    emitTelemetry(v, cmdObj.reqId, true);
    setTimeout(function () {
      emitTelemetry(v, cmdObj.reqId, true);
    }, 120);
  }

  window.addEventListener('message', function (ev) {
    const data = ev && ev.data;
    if (!data || typeof data !== 'object') return;
    if (data.__streamos_iframe_cmd) {
      executeCommand(data.__streamos_iframe_cmd);
    }
  });

  // Prevent third-party embeds from swallowing D-Pad / Media keys when YouTube HUD locks the iframe
  const FORWARDED_DPAD_KEYS = new Set([
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'Enter',
    'Escape',
    'MediaPlayPause',
  ]);
  window.addEventListener(
    'keydown',
    function (ev) {
      if (!nativeUiHidden || !ev || !FORWARDED_DPAD_KEYS.has(ev.key)) return;
      ev.preventDefault();
      if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
      try {
        window.top.postMessage({ __streamos_iframe_key: ev.key }, '*');
      } catch (_) {}
    },
    true
  );

  let idleSweepCount = 0;
  let startupObserver = null;
  function runAutoStartTick() {
    const v = pickBestVideo();
    if (v && !v.paused && !v.ended && (v.currentTime || 0) > 0.2) {
      if (startupObserver) {
        try {
          startupObserver.disconnect();
        } catch (_) {}
        startupObserver = null;
      }
      return;
    }
    if (!autoStartActive) return;
    if (v && !isVideoUnloaded(v) && v.paused && !v.ended) {
      safePlay(v, '', false);
    }
    if (isVideoUnloaded(v) || (v && v.paused && !clickedStartOverlay)) {
      tryVendorPlayerPlay();
      tryClickStartOverlay();
    }
  }
  const fastStartupDelays = [250, 650, 1300, 2200];
  for (let i = 0; i < fastStartupDelays.length; i++) {
    setTimeout(runAutoStartTick, fastStartupDelays[i]);
  }
  if (typeof MutationObserver === 'function' && typeof document !== 'undefined') {
    try {
      startupObserver = new MutationObserver(function () {
        scanForVideos();
        if (autoStartActive) {
          const cur = pickBestVideo();
          if (isVideoUnloaded(cur)) {
            tryClickStartOverlay();
          } else if (cur && !cur.paused && !cur.ended) {
            try {
              startupObserver.disconnect();
            } catch (_) {}
            startupObserver = null;
          }
        }
      });
      const rootNode = document.documentElement || document.body;
      if (rootNode) {
        startupObserver.observe(rootNode, { childList: true, subtree: true });
        setTimeout(function () {
          if (startupObserver) {
            try {
              startupObserver.disconnect();
            } catch (_) {}
            startupObserver = null;
          }
        }, 12000);
      }
    } catch (_) {}
  }

  const scanTimer = setInterval(function () {
    const playingSteadily = !!(activeVideo && !isAdVideoElement(activeVideo) && !activeVideo.paused && !activeVideo.ended && (activeVideo.currentTime || 0) > 1.5);
    if (!playingSteadily || idleSweepCount < 3) {
      stripSubframeAdsAndOverlays();
      idleSweepCount++;
    }
    const v = pickBestVideo();
    if (window.cinesrcPlayer && typeof window.cinesrcPlayer.play === 'function' && !window.cinesrcPlayer.__streamosPatched) {
      try {
        const origPlay = window.cinesrcPlayer.play;
        window.cinesrcPlayer.play = function () {
          try {
            const res = origPlay.apply(this, arguments);
            if (res && typeof res.catch === 'function') {
              res.catch(function () {});
            }
          } catch (_) {}
        };
        window.cinesrcPlayer.__streamosPatched = true;
      } catch (_) {}
    }
    if (autoStartActive) {
      if (v && !isVideoUnloaded(v) && v.paused && !v.ended) {
        safePlay(v, '', false);
      }
      if (isVideoUnloaded(v) || (v.paused && !clickedStartOverlay)) {
        if (isVideoUnloaded(v) && idleSweepCount <= 4) {
          startOverlayAttempts = 0;
          clickedStartOverlay = false;
          tryVendorPlayerPlay();
        }
        const clicked = tryClickStartOverlay();
        if (isVideoUnloaded(v) && !clicked && !sentNeedTapForMissingVideo) {
          sentNeedTapForMissingVideo = true;
          try {
            window.top.postMessage({ __streamos_iframe_need_tap: true }, '*');
          } catch (_) {}
        }
      }
    }
    if (v && !isVideoUnloaded(v)) {
      emitTelemetry(v, '', false);
    }
  }, 1500);

  window.addEventListener(
    'unload',
    function () {
      clearInterval(scanTimer);
      if (startupObserver) {
        try {
          startupObserver.disconnect();
        } catch (_) {}
        startupObserver = null;
      }
    },
    { once: true }
  );

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scanForVideos, { once: true });
  } else {
    scanForVideos();
  }
})();
