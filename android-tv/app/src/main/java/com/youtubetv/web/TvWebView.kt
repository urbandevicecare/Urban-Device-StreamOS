package com.youtubetv.web

import android.content.Context
import android.graphics.Rect
import android.util.AttributeSet
import android.view.View
import android.view.WindowInsets
import android.webkit.WebView

/**
 * Custom WebView tuned for Android TV Leanback living-room UIs.
 *
 * When [lockScrollToOrigin] is enabled (used for https://www.youtube.com/tv),
 * prevents Chromium focus-scrolling or over-scrolling from shifting the fixed
 * 100vh YouTube TV viewport vertically (which would clip the top of the UI and
 * leave a black strip at the bottom).
 */
class TvWebView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0
) : WebView(context, attrs, defStyleAttr) {

    var allowBackgroundPlayback: Boolean = false

    var lockScrollToOrigin: Boolean = false
        set(value) {
            field = value
            if (value && (scrollX != 0 || scrollY != 0)) {
                super.scrollTo(0, 0)
            }
        }

    override fun onWindowVisibilityChanged(visibility: Int) {
        if (allowBackgroundPlayback && visibility != View.VISIBLE) {
            // Keep Chromium's page visibility state visible so HTML5 audio keeps playing
            // after the user leaves the Activity (Home button or Hide to Background).
            super.onWindowVisibilityChanged(View.VISIBLE)
            return
        }
        super.onWindowVisibilityChanged(visibility)
    }

    override fun scrollTo(x: Int, y: Int) {
        if (lockScrollToOrigin) {
            if (scrollX != 0 || scrollY != 0) {
                super.scrollTo(0, 0)
            }
            return
        }
        super.scrollTo(x, y)
    }

    override fun scrollBy(x: Int, y: Int) {
        if (lockScrollToOrigin) {
            return
        }
        super.scrollBy(x, y)
    }

    override fun overScrollBy(
        deltaX: Int,
        deltaY: Int,
        scrollX: Int,
        scrollY: Int,
        scrollRangeX: Int,
        scrollRangeY: Int,
        maxOverScrollX: Int,
        maxOverScrollY: Int,
        isTouchEvent: Boolean
    ): Boolean {
        if (lockScrollToOrigin) {
            return false
        }
        return super.overScrollBy(
            deltaX, deltaY, scrollX, scrollY,
            scrollRangeX, scrollRangeY, maxOverScrollX, maxOverScrollY, isTouchEvent
        )
    }

    override fun onOverScrolled(
        scrollX: Int,
        scrollY: Int,
        clampedX: Boolean,
        clampedY: Boolean
    ) {
        if (lockScrollToOrigin) {
            if (this.scrollX != 0 || this.scrollY != 0) {
                super.scrollTo(0, 0)
            }
            return
        }
        super.onOverScrolled(scrollX, scrollY, clampedX, clampedY)
    }

    override fun onScrollChanged(l: Int, t: Int, oldl: Int, oldt: Int) {
        if (lockScrollToOrigin && (l != 0 || t != 0)) {
            super.scrollTo(0, 0)
            return
        }
        super.onScrollChanged(l, t, oldl, oldt)
    }

    override fun computeScroll() {
        super.computeScroll()
        if (lockScrollToOrigin && (scrollX != 0 || scrollY != 0)) {
            super.scrollTo(0, 0)
        }
    }

    override fun requestChildRectangleOnScreen(
        child: View,
        rectangle: Rect,
        immediate: Boolean
    ): Boolean {
        if (lockScrollToOrigin) {
            return false
        }
        return super.requestChildRectangleOnScreen(child, rectangle, immediate)
    }

    override fun onApplyWindowInsets(insets: WindowInsets): WindowInsets {
        setPadding(0, 0, 0, 0)
        translationX = 0f
        translationY = 0f
        return insets
    }
}
