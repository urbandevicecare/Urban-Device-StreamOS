(function () {
  'use strict';

  if (window.__streamos_iframe_bridge_v1) return;
  window.__streamos_iframe_bridge_v1 = true;

  // Only activate inside subframes hosted outside YouTube TV Leanback
  if (window === window.top) return;
  try {
    if (window.top && window.top.location && String(window.top.location.hostname).includes('youtube.com')) {
      return;
    }
  } catch (_) {
    if (typeof document !== 'undefined' && String(document.referrer).includes('youtube.com/tv')) {
      return;
    }
  }

  const trackedVideos = new Set();
  const shadowRoots = new Set();
  let activeVideo = null;
  let lastEmitTs = 0;
  let nativeUiHidden = false;

  // Capture open and closed Shadow DOM roots created by embed players (Dailymotion, Plyr, JW, etc.)
  if (typeof Element !== 'undefined' && Element.prototype && Element.prototype.attachShadow) {
    const origAttachShadow = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const root = origAttachShadow.call(this, init);
      shadowRoots.add(root);
      return root;
    };
  }

  function hideEmbedChromeOnce() {
    if (nativeUiHidden || !document.head) return;
    nativeUiHidden = true;
    const style = document.createElement('style');
    style.id = '__streamos_clean_embed';
    style.textContent =
      '.vjs-control-bar,.jw-controls,.jw-display,.plyr__controls,.dmp_Controls,.dmp_TopBar,[class*="control-bar"]{opacity:0!important;pointer-events:none!important;}' +
      'body,html{cursor:none!important;}';
    document.head.appendChild(style);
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
            reqId: reqId || '',
            ts: now,
          },
        },
        '*'
      );
    } catch (_) {}
  }

  function bindMediaElement(el) {
    if (!el || el.tagName !== 'VIDEO' || trackedVideos.has(el)) return;
    trackedVideos.add(el);
    activeVideo = el;

    const immediateEvents = [
      'loadedmetadata',
      'durationchange',
      'canplay',
      'play',
      'playing',
      'pause',
      'seeked',
      'volumechange',
      'ended',
    ];
    for (let i = 0; i < immediateEvents.length; i++) {
      el.addEventListener(
        immediateEvents[i],
        function () {
          activeVideo = el;
          emitTelemetry(el, '', true);
        },
        { passive: true }
      );
    }
    el.addEventListener(
      'timeupdate',
      function () {
        activeVideo = el;
        emitTelemetry(el, '', false);
      },
      { passive: true }
    );

    emitTelemetry(el, '', true);
  }

  // Hook HTMLMediaElement prototype at document_start so even detached/closed-shadow videos register
  if (typeof HTMLMediaElement !== 'undefined' && HTMLMediaElement.prototype) {
    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      bindMediaElement(this);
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
    if (activeVideo && activeVideo.isConnected !== false) {
      return activeVideo;
    }
    let best = null;
    let bestScore = -1;
    trackedVideos.forEach(function (v) {
      let score = 0;
      if (!v.paused) score += 100;
      if (Number.isFinite(v.duration) && v.duration > 10) score += 50;
      score += ((v.videoWidth || 0) * (v.videoHeight || 0)) / 10000;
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

  function safePlay(v, reqId) {
    if (!v) return;
    if (v.ended) {
      try {
        v.currentTime = 0;
      } catch (_) {}
    }
    try {
      const p = v.play();
      if (p && typeof p.then === 'function') {
        p.then(function () {
          emitTelemetry(v, reqId, true);
        }).catch(function () {
          // Retry muted if autoplay policy blocked unmuted play, and ask native host for center tap
          try {
            v.muted = true;
            const p2 = v.play();
            if (p2 && typeof p2.catch === 'function') p2.catch(function () {});
          } catch (_) {}
          try {
            window.top.postMessage({ __streamos_iframe_need_tap: true }, '*');
          } catch (_) {}
          emitTelemetry(v, reqId, true);
        });
      }
    } catch (_) {}
  }

  function executeCommand(cmdObj) {
    if (!cmdObj || typeof cmdObj.cmd !== 'string') return;
    relayToChildFrames(cmdObj);

    const v = pickBestVideo();
    if (!v) return;

    if (cmdObj.hideNativeUi) {
      hideEmbedChromeOnce();
    }

    const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 1e9;
    switch (cmdObj.cmd) {
      case 'play':
        safePlay(v, cmdObj.reqId);
        break;
      case 'pause':
        try {
          v.pause();
        } catch (_) {}
        break;
      case 'toggle':
        if (v.paused || v.ended) {
          safePlay(v, cmdObj.reqId);
        } else {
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
        v.muted = !v.muted;
        if (!v.muted && v.volume === 0) {
          v.volume = 1;
        }
        break;
      case 'unmute':
        v.muted = false;
        if (v.volume === 0) v.volume = 1;
        break;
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

  const scanTimer = setInterval(function () {
    const v = pickBestVideo();
    if (v) {
      emitTelemetry(v, '', false);
    }
  }, 1000);

  window.addEventListener(
    'unload',
    function () {
      clearInterval(scanTimer);
    },
    { once: true }
  );

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scanForVideos, { once: true });
  } else {
    scanForVideos();
  }
})();
