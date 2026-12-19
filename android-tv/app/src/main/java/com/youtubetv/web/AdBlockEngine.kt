package com.youtubetv.web

import android.content.Context
import android.net.Uri
import android.util.Log
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.nio.charset.StandardCharsets

/**
 * AdBlockEngine handles:
 * 1. Low-level HTTP / HTTPS request filtering (Layer 2)
 * 2. In-memory caching and injection of the adblock.js script (Layer 1)
 */
class AdBlockEngine(private val context: Context) {

    private var cachedAdBlockJs: String? = null
    private var cachedIframeBridgeJs: String? = null
    private var lastCapsJson: String? = null
    private var cachedFullScript: String? = null

    init {
        loadScript()
    }

    private fun loadScript() {
        try {
            context.assets.open("adblock.js").use { inputStream: InputStream ->
                val bytes = inputStream.readBytes()
                cachedAdBlockJs = String(bytes, StandardCharsets.UTF_8)
            }
            Log.d(TAG, "adblock.js successfully loaded into memory (${cachedAdBlockJs?.length} chars).")
        } catch (e: Exception) {
            Log.e(TAG, "Failed to load adblock.js from assets: ${e.message}", e)
        }
        try {
            context.assets.open("iframe_bridge.js").use { inputStream: InputStream ->
                val bytes = inputStream.readBytes()
                cachedIframeBridgeJs = String(bytes, StandardCharsets.UTF_8)
            }
            Log.d(TAG, "iframe_bridge.js loaded into memory (${cachedIframeBridgeJs?.length} chars).")
        } catch (e: Exception) {
            Log.e(TAG, "Failed to load iframe_bridge.js from assets: ${e.message}", e)
        }
    }

    /**
     * Returns the cross-origin subframe media bridge script injected into embedded video players.
     */
    fun getIframeBridgeScript(): String? = cachedIframeBridgeJs

    /**
     * Returns the iframe bridge script prepended with runtime hardware capabilities.
     */
    fun buildIframeBridgeScript(hwCapsJson: String): String? {
        val base = cachedIframeBridgeJs ?: return null
        return "window.__yt_hw_caps = $hwCapsJson;\n$base"
    }

    /**
     * Returns the full injection script prepended with runtime hardware codec capabilities.
     */
    fun buildInjectionScript(hwCapsJson: String): String? {
        val base = cachedAdBlockJs ?: return null
        if (hwCapsJson == lastCapsJson && cachedFullScript != null) {
            return cachedFullScript
        }
        val combined = "window.__yt_hw_caps = $hwCapsJson;\n$base"
        lastCapsJson = hwCapsJson
        cachedFullScript = combined
        return combined
    }

    /**
     * Injects the ad-blocking JS into the WebView if not already present on the current document.
     */
    fun inject(webView: WebView, hwCapsJson: String = "{}") {
        val script = buildInjectionScript(hwCapsJson) ?: return
        webView.evaluateJavascript(script, null)
    }

    /**
     * Intercepts network requests from WebViewClient.shouldInterceptRequest.
     * Returns an empty 200 OK WebResourceResponse for ad/tracking endpoints,
     * or null to allow native Chromium network handling.
     */
    fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse? {
        val uri: Uri = request.url ?: return null
        val host = uri.host?.lowercase() ?: ""
        val path = uri.path?.lowercase() ?: ""

        if (isBlockedAdUrl(host, path)) {
            Log.d(TAG, "Blocked ad network request: ${uri.host}${uri.path}")
            val origin = request.requestHeaders?.get("Origin")
                ?: request.requestHeaders?.get("origin")
            val requestedHeaders = request.requestHeaders?.get("Access-Control-Request-Headers")
                ?: request.requestHeaders?.get("access-control-request-headers")
            return createEmptyResponse(origin, requestedHeaders)
        }

        return null
    }

    private fun createEmptyResponse(origin: String?, requestedHeaders: String?): WebResourceResponse {
        val emptyStream = ByteArrayInputStream(ByteArray(0))
        val allowHeaders = if (!requestedHeaders.isNullOrBlank()) {
            requestedHeaders
        } else {
            "x-goog-visitor-id, content-type, authorization"
        }
        val headers = if (!origin.isNullOrBlank()) {
            mapOf(
                "Access-Control-Allow-Origin" to origin,
                "Access-Control-Allow-Credentials" to "true",
                "Access-Control-Allow-Headers" to allowHeaders,
                "Access-Control-Allow-Methods" to "GET, POST, OPTIONS",
                "Vary" to "Origin",
                "Content-Type" to "text/plain; charset=UTF-8"
            )
        } else {
            mapOf(
                "Access-Control-Allow-Origin" to "*",
                "Access-Control-Allow-Headers" to allowHeaders,
                "Content-Type" to "text/plain; charset=UTF-8"
            )
        }
        return WebResourceResponse(
            "text/plain",
            "UTF-8",
            204,
            "No Content",
            headers,
            emptyStream
        )
    }

    companion object {
        private const val TAG = "AdBlockEngine"

        fun isBlockedAdUrl(hostRaw: String, pathRaw: String): Boolean {
            val host = hostRaw.lowercase()
            val path = pathRaw.lowercase()

            // 1. Critical Playback & Auth Whitelist: Never block streaming media, core TV APIs, or Google Auth
            if (host.contains("googlevideo.com") ||
                host.contains("i.ytimg.com") ||
                host.contains("ytimg.com") ||
                host.contains("accounts.google.com") ||
                host.contains("oauth2.googleapis.com") ||
                host.contains("myaccount.google.com") ||
                host.contains("play.google.com") ||
                path.startsWith("/youtubei/v1/player") && !path.contains("ad_break") ||
                (path.startsWith("/youtubei/v1/") && !path.contains("/ad") && !path.contains("ad_break"))
            ) {
                return false
            }

            // 2. Blacklisted Ad Telemetry, VAST/IMA & Popunder Domains / Paths
            val isAdHost = host.contains("doubleclick.net") ||
                host.contains("googlesyndication.com") ||
                host.contains("googleadservices.com") ||
                host.contains("adservice.google.com") ||
                host.contains("pagead2.googlesyndication.com") ||
                host.contains("pubads.g.doubleclick.net") ||
                host.contains("2mdn.net") ||
                host.contains("imasdk.googleapis.com") ||
                host.contains("adtrafficquality.google") ||
                host.contains("fundingchoicesmessages.google.com") ||
                host.contains("popads.net") ||
                host.contains("popcash.net") ||
                host.contains("propellerads") ||
                host.contains("adsterra") ||
                host.contains("highperformanceformat.com") ||
                host.contains("topcreativeformat.com") ||
                host.contains("effectivegatecpm.com") ||
                host.contains("exoclick.com") ||
                host.contains("realsrv.com") ||
                host.contains("juicyads.com") ||
                host.contains("trafficjunky") ||
                host.contains("hilltopads") ||
                host.contains("onclkds") ||
                host.contains("clickadu") ||
                host.contains("monetag") ||
                host.contains("adtng.com") ||
                host.contains("adnxs.com") ||
                host.contains("criteo.") ||
                host.contains("taboola.com") ||
                host.contains("outbrain.com") ||
                host.contains("mgid.com") ||
                host.contains("rubiconproject.com") ||
                host.contains("pubmatic.com") ||
                host.contains("openx.net") ||
                host.contains("adform.net") ||
                host.contains("bidswitch.net") ||
                host.contains("smartadserver.com") ||
                host.contains("casalemedia.com") ||
                host.contains("3lift.com") ||
                host.contains("sharethrough.com") ||
                host.contains("yandexadexchange") ||
                host.contains("sxlzbz.com") ||
                host.contains("sarlykghatti.com") ||
                host.contains("olykoeklarkers.com") ||
                host.contains("rokavitynagejy.com") ||
                host.contains("greatdexchange.com") ||
                host.contains("xadsmart.com") ||
                host.contains("qctcqajzfygc.com") ||
                host.contains("djdupymqzephe.com") ||
                host.contains("glimmersmugglingsullen.com") ||
                host.contains("mayhapmonisms.com") ||
                host.contains("woofbeginner.com") ||
                host.contains("tsyndicate.com") ||
                host.contains("acscdn.com") ||
                host.contains("acloudimages.com") ||
                host.contains("d2pf0ys5xus6n.cloudfront.net") ||
                (host.contains("doodcdn.io") && path.contains("/ads"))

            val isAdPath = path.contains("/api/stats/ads") ||
                path.contains("/api/stats/playback/ad") ||
                path.contains("/pagead/") ||
                path.contains("/ptracking") ||
                path.contains("/get_midroll_info") ||
                path.contains("/youtubei/v1/player/ad_break") ||
                path.contains("/popunder") ||
                path.contains("/prebid") ||
                path.contains("/vast/") ||
                path.endsWith("/vast.xml") ||
                path.endsWith("/pop.js") ||
                path.endsWith("/afr.php") ||
                path.endsWith("/apu.php") ||
                path.endsWith("/xads.js") ||
                path.endsWith("/ads/ad.js")

            return isAdHost || isAdPath
        }

        fun isBlockedNavigationScheme(schemeRaw: String?): Boolean {
            val scheme = schemeRaw?.trim()?.lowercase().orEmpty()
            if (scheme.isEmpty()) return false
            return scheme != "http" && scheme != "https" && scheme != "about" && scheme != "data" && scheme != "blob"
        }
    }
}
