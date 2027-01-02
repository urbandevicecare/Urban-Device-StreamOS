package com.urbandevice.streamos

import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL

/**
 * Extracts direct MP4/HLS replay URLs on the Android TV's residential network when
 * datacenter IPs are blocked by upstream embed hosts (Dood clones, Mixdrop, Vidara).
 */
object SportsStreamResolver {
    private const val UA =
        "Mozilla/5.0 (Linux; Android 13; Android TV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    private const val TIMEOUT_MS = 3500

    private val DOOD_HOSTS = listOf("my3cloud.com", "playmogo.com", "dood", "ds2play", "d000d", "dooodster", "doply")
    private val DOOD_PASS_RE = Regex("""['"](/pass_md5/[^'"]+)['"]""")
    private val DOOD_TOKEN_RE = Regex("""\?token=([a-zA-Z0-9_-]+)""")
    private val PACKER_RE = Regex("""eval\(function\(p,a,c,k,e,d\)\{.*?\}\('(.*?)',(\d+),(\d+),'(.*?)'\.split\('\|'\)(?:,0,\{\})?\)\)""", RegexOption.DOT_MATCHES_ALL)
    private val PACKER_WORD_RE = Regex("""\b[a-zA-Z0-9_]+\b""")
    private val MD_WURL_RE = Regex("""MDCore\.wurl\s*=\s*["']([^"']+)["']""")
    private val IFRAME_SRC_RE = Regex("""<iframe[^>]+src=["']([^"']+)["']""", RegexOption.IGNORE_CASE)
    private val STREAMRUBY_SRC_RE = Regex("""sources\s*:\s*\[\s*\{\s*file\s*:\s*["'](https?://[^"']+)["']""", setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))
    private val VIXEO_CONFIG_RE = Regex("""data-config=["']([^"']+)["']""")
    private val VIXEO_SOURCE_RE = Regex(""""source"\s*:\s*"([^"]+)"""")
    private val VIXEO_MP4_RE = Regex(""""isMp4"\s*:\s*true""")

    fun resolve(rawUrl: String): String {
        val clean = rawUrl.trim()
        val uri = try {
            URI(clean)
        } catch (_: Exception) {
            return errorJson("invalid_url")
        }
        val scheme = uri.scheme?.lowercase() ?: return errorJson("invalid_url")
        val host = uri.host?.lowercase() ?: return errorJson("invalid_url")
        if (scheme != "http" && scheme != "https") return errorJson("invalid_url")

        val parts = when {
            host.contains("streamruby") -> extractStreamRuby(clean, uri)
            host.contains("vixeo") -> extractVixeo(clean, uri)
            DOOD_HOSTS.any { host.contains(it) } -> extractDood(clean, uri)
            host.contains("mixdrop") || host.contains("mxdrop") -> extractMixdrop(clean, uri)
            host.contains("vidara") || host.contains("goqbiqgfas") -> extractVidara(clean, uri)
            else -> emptyList()
        }
        if (parts.isEmpty()) return errorJson("no_direct_stream")

        val arr = JSONArray()
        for (p in parts) {
            arr.put(
                JSONObject().apply {
                    put("label", p.first)
                    put("streamType", p.second)
                    put("url", p.third)
                }
            )
        }
        return JSONObject().apply {
            put("ok", true)
            put("parts", arr)
        }.toString()
    }

    internal fun parseDoodHtml(html: String, baseOrigin: String, passFetcher: (String) -> String?): List<Triple<String, String, String>> {
        val passMatch = DOOD_PASS_RE.find(html) ?: return emptyList()
        val passPath = passMatch.groupValues[1]
        val token = DOOD_TOKEN_RE.find(html)?.groupValues?.getOrNull(1) ?: ""
        val prefix = passFetcher(baseOrigin.trimEnd('/') + passPath)?.trim().orEmpty()
        if (!prefix.startsWith("http://") && !prefix.startsWith("https://")) return emptyList()
        val nonce = (1..10).map { "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789".random() }.joinToString("")
        val suffix = if (token.isNotBlank()) "?token=$token&expiry=${System.currentTimeMillis()}" else ""
        return listOf(Triple("Full Match", "direct_url", "$prefix$nonce$suffix"))
    }

    internal fun parseMixdropHtml(html: String): List<Triple<String, String, String>> {
        val sb = StringBuilder()
        for (m in PACKER_RE.findAll(html)) {
            val payload = m.groupValues[1]
            val radix = m.groupValues[2].toIntOrNull() ?: continue
            if (radix < 2 || radix > 62) continue
            val dict = m.groupValues[4].split('|')
            val decoded = PACKER_WORD_RE.replace(payload) { mr ->
                val idx = decodeBaseRadix(mr.value, radix)
                if (idx in dict.indices && dict[idx].isNotEmpty()) dict[idx] else mr.value
            }
            sb.append(decoded).append('\n')
        }
        val match = MD_WURL_RE.find(sb.toString() + "\n" + html) ?: return emptyList()
        var wurl = match.groupValues[1].trim()
        if (wurl.startsWith("//")) wurl = "https:$wurl"
        if (!wurl.startsWith("http://") && !wurl.startsWith("https://")) return emptyList()
        return listOf(Triple("Full Match", "direct_url", wurl))
    }

    internal fun parseStreamRubyHtml(html: String): List<Triple<String, String, String>> {
        val m = STREAMRUBY_SRC_RE.find(html) ?: return emptyList()
        val url = m.groupValues[1].trim()
        val streamType = if (url.contains(".mp4", ignoreCase = true) && !url.contains(".m3u8", ignoreCase = true)) {
            "direct_url"
        } else {
            "hls"
        }
        return listOf(Triple("Full Match", streamType, url))
    }

    internal fun parseVixeoHtml(html: String): List<Triple<String, String, String>> {
        val m = VIXEO_CONFIG_RE.find(html) ?: return emptyList()
        val cfgBytes = decodeBase64(m.groupValues[1].trim()) ?: return emptyList()
        val cfgStr = String(cfgBytes, Charsets.UTF_8)
        val hexClean = (VIXEO_SOURCE_RE.find(cfgStr)?.groupValues?.getOrNull(1) ?: "")
            .replace("|", "")
            .trim()
        if (hexClean.length < 10 || hexClean.length % 2 != 0) return emptyList()
        val raw = ByteArray(hexClean.length / 2)
        for (i in raw.indices) {
            val b = hexClean.substring(i * 2, i * 2 + 2).toIntOrNull(16) ?: return emptyList()
            raw[i] = b.toByte()
        }
        val streamUrl = String(raw, Charsets.UTF_8).reversed().trim()
        if (!streamUrl.startsWith("http://") && !streamUrl.startsWith("https://")) return emptyList()
        val isMp4 = VIXEO_MP4_RE.containsMatchIn(cfgStr) ||
            (streamUrl.contains(".mp4", ignoreCase = true) && !streamUrl.contains(".m3u8", ignoreCase = true))
        return listOf(Triple("Full Match", if (isMp4) "direct_url" else "hls", streamUrl))
    }

    private fun extractStreamRuby(rawUrl: String, uri: URI): List<Triple<String, String, String>> {
        val origin = "${uri.scheme}://${uri.authority}"
        val cleanPath = uri.path.orEmpty().trim('/')
        val targetUrl = if (cleanPath.startsWith("e/")) {
            val id = cleanPath.removePrefix("e/").let { if (it.endsWith(".html")) it else "$it.html" }
            "$origin/$id"
        } else {
            rawUrl
        }
        val html = httpGet(targetUrl, mapOf("Referer" to "https://fullmatchreplays.net/")) ?: return emptyList()
        return parseStreamRubyHtml(html)
    }

    private fun extractVixeo(rawUrl: String, uri: URI): List<Triple<String, String, String>> {
        val html = httpGet(rawUrl, mapOf("Referer" to "https://fullmatchshows.com/")) ?: return emptyList()
        return parseVixeoHtml(html)
    }

    private fun extractDood(rawUrl: String, uri: URI): List<Triple<String, String, String>> {
        val segs = uri.path.orEmpty().trim('/').split('/')
        val origin = "${uri.scheme}://${uri.authority}"
        val embedUrl = if (segs.size == 2 && (segs[0] == "d" || segs[0] == "f") && segs[1].isNotBlank()) {
            "$origin/e/${segs[1]}"
        } else {
            rawUrl
        }
        val html = httpGet(embedUrl, mapOf("Referer" to "$origin/")) ?: return emptyList()
        return parseDoodHtml(html, origin) { passUrl ->
            httpGet(passUrl, mapOf("Referer" to embedUrl))
        }
    }

    private fun extractMixdrop(rawUrl: String, uri: URI): List<Triple<String, String, String>> {
        val segs = uri.path.orEmpty().trim('/').split('/')
        val origin = "${uri.scheme}://${uri.authority}"
        val embedUrl = if (segs.size == 2 && segs[0] == "f" && segs[1].isNotBlank()) {
            "$origin/e/${segs[1]}"
        } else {
            rawUrl
        }
        val html = httpGet(embedUrl, mapOf("Referer" to "$origin/")) ?: return emptyList()
        return parseMixdropHtml(html)
    }

    private fun extractVidara(rawUrl: String, uri: URI): List<Triple<String, String, String>> {
        val segs = uri.path.orEmpty().trim('/').split('/')
        val filecode = segs.lastOrNull()?.takeIf { it.isNotBlank() } ?: return emptyList()
        val origin = "${uri.scheme}://${uri.authority}"
        var embedUrl = rawUrl
        if (!segs.contains("e")) {
            val pageHtml = httpGet(rawUrl, mapOf("Referer" to "$origin/")).orEmpty()
            val ifr = IFRAME_SRC_RE.find(pageHtml)?.groupValues?.getOrNull(1)
            embedUrl = if (ifr != null && ifr.contains("/e/")) ifr else "$origin/e/$filecode"
        }
        val embUri = try { URI(embedUrl) } catch (_: Exception) { return emptyList() }
        val apiOrigin = "${embUri.scheme}://${embUri.authority}"
        val payload = JSONObject().apply {
            put("filecode", filecode)
            put("device", "web")
            put("codecs", JSONArray())
        }.toString()
        val resp = httpPostJson("$apiOrigin/api/stream", payload, embedUrl, apiOrigin) ?: return emptyList()
        val streamingUrl = try {
            JSONObject(resp).optString("streaming_url", "")
        } catch (_: Exception) {
            ""
        }
        if (streamingUrl.isBlank()) return emptyList()
        val streamType = if (streamingUrl.contains(".mp4", ignoreCase = true) && !streamingUrl.contains(".m3u8", ignoreCase = true)) {
            "direct_url"
        } else {
            "hls"
        }
        return listOf(Triple("Full Match", streamType, streamingUrl))
    }

    private fun httpGet(url: String, headers: Map<String, String>): String? {
        return try {
            val conn = (URL(url).openConnection() as HttpURLConnection).apply {
                connectTimeout = TIMEOUT_MS
                readTimeout = TIMEOUT_MS
                requestMethod = "GET"
                setRequestProperty("User-Agent", UA)
                headers.forEach { (k, v) -> setRequestProperty(k, v) }
            }
            conn.use {
                if (conn.responseCode in 200..299) {
                    conn.inputStream.bufferedReader().use { it.readText() }
                } else {
                    null
                }
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun httpPostJson(url: String, jsonBody: String, referer: String, origin: String): String? {
        return try {
            val conn = (URL(url).openConnection() as HttpURLConnection).apply {
                connectTimeout = TIMEOUT_MS
                readTimeout = TIMEOUT_MS
                requestMethod = "POST"
                doOutput = true
                setRequestProperty("User-Agent", UA)
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Referer", referer)
                setRequestProperty("Origin", origin)
            }
            conn.use {
                OutputStreamWriter(conn.outputStream).use { it.write(jsonBody) }
                if (conn.responseCode in 200..299) {
                    conn.inputStream.bufferedReader().use { it.readText() }
                } else {
                    null
                }
            }
        } catch (_: Exception) {
            null
        }
    }

    private inline fun <T> HttpURLConnection.use(block: () -> T): T {
        return try {
            block()
        } finally {
            disconnect()
        }
    }

    private fun decodeBase64(input: String): ByteArray? {
        val alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
        val clean = input.filter { it in alphabet || it == '=' }
        if (clean.isEmpty() || clean.length % 4 != 0) return null
        val out = ArrayList<Byte>((clean.length * 3) / 4)
        var i = 0
        while (i < clean.length) {
            val c0 = alphabet.indexOf(clean[i])
            val c1 = alphabet.indexOf(clean[i + 1])
            val c2 = if (clean[i + 2] == '=') -1 else alphabet.indexOf(clean[i + 2])
            val c3 = if (clean[i + 3] == '=') -1 else alphabet.indexOf(clean[i + 3])
            if (c0 < 0 || c1 < 0) return null
            val triple = (c0 shl 18) or (c1 shl 12) or ((if (c2 < 0) 0 else c2) shl 6) or (if (c3 < 0) 0 else c3)
            out.add(((triple ushr 16) and 0xFF).toByte())
            if (c2 >= 0) out.add(((triple ushr 8) and 0xFF).toByte())
            if (c3 >= 0) out.add((triple and 0xFF).toByte())
            i += 4
        }
        return out.toByteArray()
    }

    private fun decodeBaseRadix(tok: String, radix: Int): Int {
        var valAcc = 0
        for (c in tok) {
            val d = when (c) {
                in '0'..'9' -> c - '0'
                in 'a'..'z' -> (c - 'a') + 10
                in 'A'..'Z' -> (c - 'A') + 36
                else -> return -1
            }
            if (d >= radix) return -1
            valAcc = valAcc * radix + d
        }
        return valAcc
    }

    private fun errorJson(msg: String): String =
        JSONObject().apply {
            put("ok", false)
            put("error", msg)
        }.toString()
}
