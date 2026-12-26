package com.youtubetv.web

import android.app.Activity
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.KeyEvent
import android.webkit.WebView
import android.widget.Toast

/**
 * Handles Android TV remote D-Pad, Media keys, Hub Switcher triggers, and Back navigation.
 * Translates Android TV key events to Cobalt/HTML5 Leanback inputs.
 */
class KeyHandler(
    private val activity: Activity,
    private var webView: WebView
) {
    var onOpenSidebar: ((toggle: Boolean) -> Unit)? = null
    var onBackIntercept: (() -> Boolean)? = null
    var isOfflineOverlayOpen: (() -> Boolean)? = null
    var isStreamOsActive: (() -> Boolean)? = null
    var isMusicModeActive: (() -> Boolean)? = null

    fun updateWebView(newWebView: WebView) {
        this.webView = newWebView
    }

    private var lastBackPressTime: Long = 0L
    private var backToast: Toast? = null
    private var lastDpadStepMs: Long = 0L
    private var lastDpadKeyCode: Int = 0

    private val mainHandler = Handler(Looper.getMainLooper())
    private var backLongPressTriggered = false
    private val backLongPressRunnable = Runnable {
        backLongPressTriggered = true
        lastBackPressTime = 0L
        backToast?.cancel()
        onOpenSidebar?.invoke(false)
    }

    /**
     * Cancels any pending long-press callbacks (e.g., on pause/destroy).
     */
    fun cancelPending() {
        mainHandler.removeCallbacks(backLongPressRunnable)
        backLongPressTriggered = false
    }

    /**
     * Dispatches key events from MainActivity.dispatchKeyEvent.
     * Returns true if event was consumed.
     */
    fun handleKeyEvent(event: KeyEvent): Boolean {
        val keyCode = event.keyCode
        val action = event.action

        when (keyCode) {
            KeyEvent.KEYCODE_MENU,
            KeyEvent.KEYCODE_TV_MEDIA_CONTEXT_MENU,
            KeyEvent.KEYCODE_INFO,
            KeyEvent.KEYCODE_GUIDE,
            KeyEvent.KEYCODE_BOOKMARK,
            KeyEvent.KEYCODE_PROG_BLUE -> {
                if (action == KeyEvent.ACTION_UP) {
                    onOpenSidebar?.invoke(true)
                }
                return true
            }

            KeyEvent.KEYCODE_BACK -> {
                if (action == KeyEvent.ACTION_DOWN) {
                    if (event.repeatCount == 0) {
                        backLongPressTriggered = false
                        mainHandler.removeCallbacks(backLongPressRunnable)
                        mainHandler.postDelayed(backLongPressRunnable, LONG_PRESS_BACK_MS)
                    }
                    return true
                } else if (action == KeyEvent.ACTION_UP) {
                    mainHandler.removeCallbacks(backLongPressRunnable)
                    if (backLongPressTriggered) {
                        backLongPressTriggered = false
                        return true
                    }
                    if (onBackIntercept?.invoke() == true) {
                        lastBackPressTime = 0L
                    } else {
                        handleBackPress()
                    }
                    return true
                }
                return true
            }

            KeyEvent.KEYCODE_DPAD_CENTER -> {
                if (isOfflineOverlayOpen?.invoke() == true) {
                    return false
                }
                if (isStreamOsActive?.invoke() == true) {
                    return dispatchStreamOsActivate(action, event)
                }
                if (isMusicModeActive?.invoke() == true) {
                    return dispatchMusicActivate(action, event)
                }
                // Remap DPAD_CENTER to KEYCODE_ENTER (scanCode = 0) for reliable selection in Leanback
                val remappedEvent = KeyEvent(
                    event.downTime,
                    event.eventTime,
                    action,
                    KeyEvent.KEYCODE_ENTER,
                    event.repeatCount,
                    event.metaState,
                    event.deviceId,
                    0,
                    event.flags,
                    event.source
                )
                webView.dispatchKeyEvent(remappedEvent)
                return true
            }

            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE,
            KeyEvent.KEYCODE_MEDIA_PLAY,
            KeyEvent.KEYCODE_MEDIA_PAUSE -> {
                if (action == KeyEvent.ACTION_UP) {
                    togglePlayPause()
                }
                return true
            }

            KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> {
                if (action == KeyEvent.ACTION_UP) {
                    seekRelative(10)
                }
                return true
            }

            KeyEvent.KEYCODE_MEDIA_REWIND -> {
                if (action == KeyEvent.ACTION_UP) {
                    seekRelative(-10)
                }
                return true
            }

            // Directional D-pad: on StreamOS use deterministic JS spatial nav so WebView never raw-scrolls
            // and virtual remotes (Google Home) always get symmetric DOWN/UP consumption without stuck repeats.
            KeyEvent.KEYCODE_DPAD_RIGHT,
            KeyEvent.KEYCODE_DPAD_UP,
            KeyEvent.KEYCODE_DPAD_DOWN,
            KeyEvent.KEYCODE_DPAD_LEFT -> {
                if (isOfflineOverlayOpen?.invoke() == true) {
                    return false
                }
                if (isStreamOsActive?.invoke() == true || isMusicModeActive?.invoke() == true) {
                    if (action == KeyEvent.ACTION_UP || event.isCanceled) {
                        if (lastDpadKeyCode == keyCode) {
                            lastDpadKeyCode = 0
                        }
                        return true
                    }
                    if (action == KeyEvent.ACTION_DOWN) {
                        val now = SystemClock.elapsedRealtime()
                        if (event.repeatCount == 0) {
                            lastDpadKeyCode = keyCode
                            lastDpadStepMs = now
                        } else {
                            // Throttle repeats and guard against runaway virtual-remote stuck repeats
                            if (event.repeatCount > 120 || now - lastDpadStepMs < DPAD_REPEAT_INTERVAL_MS) {
                                return true
                            }
                            lastDpadStepMs = now
                        }
                        val dir = when (keyCode) {
                            KeyEvent.KEYCODE_DPAD_UP -> "up"
                            KeyEvent.KEYCODE_DPAD_DOWN -> "down"
                            KeyEvent.KEYCODE_DPAD_LEFT -> "left"
                            else -> "right"
                        }
                        val fn = if (isMusicModeActive?.invoke() == true) "__ytm_dpad" else "__streamos_dpad"
                        webView.evaluateJavascript("window.$fn && window.$fn('$dir');", null)
                    }
                    return true
                }
                webView.dispatchKeyEvent(event)
                return true
            }

            KeyEvent.KEYCODE_ENTER,
            KeyEvent.KEYCODE_NUMPAD_ENTER,
            KeyEvent.KEYCODE_BUTTON_A -> {
                if (isOfflineOverlayOpen?.invoke() == true) {
                    return false
                }
                if (isStreamOsActive?.invoke() == true) {
                    return dispatchStreamOsActivate(action, event)
                }
                if (isMusicModeActive?.invoke() == true) {
                    return dispatchMusicActivate(action, event)
                }
                webView.dispatchKeyEvent(event)
                return true
            }

            else -> return false
        }
    }

    /**
     * Activates the focused StreamOS element directly in JS so cross-origin iframe focus-steal
     * after closing a video never causes dead DPAD_CENTER / ENTER clicks. Falls back to native
     * KEYCODE_ENTER only for editable controls (<input>/<select>/<textarea>).
     */
    private fun dispatchStreamOsActivate(action: Int, event: KeyEvent): Boolean {
        return dispatchJsActivate("window.__streamos_activate ? window.__streamos_activate() : 'native'", action, event)
    }

    private fun dispatchMusicActivate(action: Int, event: KeyEvent): Boolean {
        return dispatchJsActivate("window.__ytm_activate ? window.__ytm_activate() : 'native'", action, event)
    }

    private fun dispatchJsActivate(jsExpr: String, action: Int, event: KeyEvent): Boolean {
        // Activate on key DOWN (not UP): saves the whole press duration (~80-150 ms) of perceived latency.
        if (action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
            webView.evaluateJavascript(jsExpr) { res ->
                if (res?.trim('"') == "native") {
                    val now = SystemClock.uptimeMillis()
                    webView.dispatchKeyEvent(
                        KeyEvent(now, now, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ENTER, 0, event.metaState, event.deviceId, 0, 0, event.source)
                    )
                    webView.dispatchKeyEvent(
                        KeyEvent(now, now, KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ENTER, 0, event.metaState, event.deviceId, 0, 0, event.source)
                    )
                }
            }
        }
        return true
    }

    /**
     * Back button logic (single IPC round-trip for instant response):
     * 1. If Anime Hub player or custom modal is open -> close it immediately.
     * 2. If in a YouTube TV sub-view or dialog -> send synthetic Escape to go back.
     * 3. At root (home screen):
     *    - 1st Back: moves YouTube focus to sidebar (unless already there/account picker).
     *    - 2nd Back within 2000ms: opens YouTube's sidebar (or switches from StreamOS back to YouTube).
     */
    private fun handleBackPress() {
        val jsBack = """
            (function() {
                if (typeof window.handleBack === 'function' && window.handleBack()) {
                    window.__yt_root_back_ts = 0;
                    return 'handled';
                }
                const hash = window.location.hash || '';
                const isSubView = hash.startsWith('#/watch') ||
                    hash.includes('search') ||
                    hash.includes('results') ||
                    hash.includes('shorts') ||
                    hash.includes('settings');
                const hasDialog = !!document.querySelector('ytlr-dialog, ytlr-overlay-stage[open], [role="dialog"]');
                if (isSubView || hasDialog) {
                    window.__yt_root_back_ts = 0;
                    document.dispatchEvent(new KeyboardEvent('keydown', {
                        key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true
                    }));
                    document.dispatchEvent(new KeyboardEvent('keyup', {
                        key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true
                    }));
                    return 'handled';
                }
                const now = Date.now();
                if (window.__yt_root_back_ts && (now - window.__yt_root_back_ts) < $DOUBLE_BACK_DELAY_MS) {
                    window.__yt_root_back_ts = 0;
                    return 'open_sidebar';
                }
                window.__yt_root_back_ts = now;
                const isYoutubeHost = window.location.hostname.includes('youtube.com');
                if (isYoutubeHost) {
                    if (window.location.hostname.toLowerCase() === 'music.youtube.com') {
                        return 'prime_music';
                    }
                    const active = document.activeElement;
                    const inGuideOrPicker = !!(
                        document.querySelector('ytlr-guide-response:not(.jrEMd)') ||
                        (active && active.closest(
                            'ytlr-guide-entry-renderer, ytlr-who-is-watching, ytlr-account-selector, ytlr-tile-renderer'
                        ))
                    );
                    if (!inGuideOrPicker) {
                        document.dispatchEvent(new KeyboardEvent('keydown', {
                            key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true
                        }));
                        document.dispatchEvent(new KeyboardEvent('keyup', {
                            key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true
                        }));
                    }
                    return 'prime_youtube';
                }
                return 'prime';
            })();
        """.trimIndent()

        webView.evaluateJavascript(jsBack) { result ->
            when (result?.trim('"')) {
                "handled" -> lastBackPressTime = 0L
                "open_sidebar" -> {
                    backToast?.cancel()
                    lastBackPressTime = 0L
                    onOpenSidebar?.invoke(false)
                }
                "prime_music" -> {
                    val currentTime = SystemClock.elapsedRealtime()
                    if (currentTime - lastBackPressTime < DOUBLE_BACK_DELAY_MS) {
                        backToast?.cancel()
                        lastBackPressTime = 0L
                        onOpenSidebar?.invoke(false)
                    } else {
                        lastBackPressTime = currentTime
                        backToast?.cancel()
                        backToast = Toast.makeText(activity, "Press Back again for YouTube TV", Toast.LENGTH_SHORT)
                        backToast?.show()
                    }
                }
                "prime_youtube" -> {
                    val currentTime = SystemClock.elapsedRealtime()
                    if (currentTime - lastBackPressTime < DOUBLE_BACK_DELAY_MS) {
                        backToast?.cancel()
                        lastBackPressTime = 0L
                        onOpenSidebar?.invoke(false)
                    } else {
                        lastBackPressTime = currentTime
                        backToast?.cancel()
                        backToast = Toast.makeText(activity, "Press Back again for Live TV & Entertainment", Toast.LENGTH_SHORT)
                        backToast?.show()
                    }
                }
                else -> {
                    val currentTime = SystemClock.elapsedRealtime()
                    if (currentTime - lastBackPressTime < DOUBLE_BACK_DELAY_MS) {
                        backToast?.cancel()
                        lastBackPressTime = 0L
                        onOpenSidebar?.invoke(false)
                    } else {
                        lastBackPressTime = currentTime
                        backToast?.cancel()
                        backToast = Toast.makeText(activity, R.string.exit_prompt, Toast.LENGTH_SHORT)
                        backToast?.show()
                    }
                }
            }
        }
    }

    /**
     * Toggles play/pause state of the active HTML5 video element.
     */
    private fun togglePlayPause() {
        val js = """
            (function() {
                if (typeof window.hubTogglePlayPause === 'function') {
                    window.hubTogglePlayPause();
                    return;
                }
                const video = document.querySelector('video');
                if (video) {
                    if (video.paused) {
                        video.play();
                    } else {
                        video.pause();
                    }
                }
            })();
        """.trimIndent()
        webView.evaluateJavascript(js, null)
    }

    /**
     * Seeks relative by seconds (positive or negative).
     */
    private fun seekRelative(seconds: Int) {
        val js = """
            (function() {
                if (typeof window.hubSeekRelative === 'function') {
                    window.hubSeekRelative($seconds);
                    return;
                }
                const video = document.querySelector('video');
                if (video && !isNaN(video.duration)) {
                    video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + ($seconds)));
                }
            })();
        """.trimIndent()
        webView.evaluateJavascript(js, null)
    }

    companion object {
        private const val DOUBLE_BACK_DELAY_MS = 2000L
        private const val LONG_PRESS_BACK_MS = 500L
        private const val DPAD_REPEAT_INTERVAL_MS = 90L
    }
}
