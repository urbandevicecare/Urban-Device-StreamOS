package com.youtubetv.web

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.widget.Toast
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Checks GitHub Releases for newer StreamOS Android TV APKs, downloads them into
 * cache storage with progress reporting, and triggers Android's in-place package installer.
 */
class AppUpdateManager {

    data class ReleaseInfo(
        val version: String,
        val tagName: String,
        val apkUrl: String,
        val releaseNotes: String,
        val hash: String? = null
    )

    private val executor: ExecutorService = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())

    fun checkForUpdate(
        currentVersion: String,
        standalone: Boolean,
        origin: String,
        onResult: (ReleaseInfo?, String?) -> Unit
    ) {
        executor.execute {
            try {
                val companion=standalone && origin.startsWith("https://")
                val url = URL(if(companion) "$origin/release" else if (standalone) "https://api.github.com/repos/sharlmon/StreamOS/releases/latest" else RELEASES_API_URL)
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 10_000
                    readTimeout = 10_000
                    setRequestProperty("Accept", "application/vnd.github+json")
                    setRequestProperty("User-Agent", "StreamOS-AndroidTV/$currentVersion")
                }
                try {
                    val code = conn.responseCode
                    if (code !in 200..299) {
                        postResult(onResult, null, "Update check failed (HTTP $code)")
                        return@execute
                    }
                    val body = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                    val release = if(companion) {
                        val meta=org.json.JSONObject(body)
                        val version=meta.getString("version")
                        val hash=meta.getString("sha256")
                        require(hash.matches(Regex("[a-f0-9]{64}")))
                        if(isNewerVersion(version,currentVersion))
                            ReleaseInfo(version,version,"$origin/standalone.apk",meta.optString("notes").take(1500),hash)
                        else null
                    } else parseReleaseJson(body, currentVersion)
                    postResult(onResult, release, null)
                } finally {
                    conn.disconnect()
                }
            } catch (e: Exception) {
                postResult(onResult, null, e.message ?: "Unable to check for updates")
            }
        }
    }

    fun downloadApk(
        context: Context,
        release: ReleaseInfo,
        onProgress: (Int) -> Unit,
        onComplete: (File?, String?) -> Unit
    ) {
        val trustedOrigin=context.getSharedPreferences("playback",0).getString("companion","").orEmpty()
        fun allowed(url:String):Boolean = if (release.hash!=null)
            trustedOrigin.startsWith("https://") && url=="$trustedOrigin/standalone.apk" else isAllowedDownloadUrl(url)
        if (!allowed(release.apkUrl)) {
            mainHandler.post { onComplete(null, "Untrusted update download URL") }
            return
        }
        executor.execute {
            try {
                val updatesDir = File(context.cacheDir, "updates").apply { mkdirs() }
                updatesDir.listFiles()?.forEach { existing ->
                    if (existing.isFile && existing.name.endsWith(".apk", ignoreCase = true)) {
                        existing.delete()
                    }
                }
                val safeVersion = release.version.replace(Regex("[^a-zA-Z0-9._-]"), "_")
                val destFile = File(updatesDir, "StreamOS-AndroidTV-$safeVersion.apk")

                var currentUrl = release.apkUrl
                var conn: HttpURLConnection? = null
                try {
                    var redirects = 0
                    while (true) {
                        if (!allowed(currentUrl)) {
                            mainHandler.post { onComplete(null, "Untrusted redirect URL") }
                            return@execute
                        }
                        val nextConn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                            requestMethod = "GET"
                            connectTimeout = 15_000
                            readTimeout = 30_000
                            instanceFollowRedirects = false
                            setRequestProperty("User-Agent", "StreamOS-AndroidTV/${release.version}")
                        }
                        conn = nextConn
                        val code = nextConn.responseCode
                        if (code in 300..399) {
                            val loc = nextConn.getHeaderField("Location")
                            nextConn.disconnect()
                            if (loc.isNullOrBlank() || redirects >= 5) {
                                mainHandler.post { onComplete(null, "Too many redirects while downloading update") }
                                return@execute
                            }
                            currentUrl = URL(URL(currentUrl), loc).toString()
                            redirects++
                            continue
                        }
                        if (code !in 200..299) {
                            mainHandler.post { onComplete(null, "Download failed (HTTP $code)") }
                            return@execute
                        }
                        break
                    }

                    val activeConn = conn ?: run {
                        mainHandler.post { onComplete(null, "Download connection failed") }
                        return@execute
                    }
                    val totalBytes = activeConn.contentLengthLong
                    var downloaded = 0L
                    var lastPct = -1

                    activeConn.inputStream.use { input ->
                        FileOutputStream(destFile).use { output ->
                            val buf = ByteArray(16 * 1024)
                            while (true) {
                                val read = input.read(buf)
                                if (read == -1) break
                                check(downloaded+read<=128L*1024*1024)
                                output.write(buf, 0, read)
                                downloaded += read
                                if (totalBytes > 0) {
                                    val pct = ((downloaded * 100L) / totalBytes).toInt().coerceIn(0, 100)
                                    if (pct != lastPct && (pct == 100 || pct - lastPct >= 5)) {
                                        lastPct = pct
                                        mainHandler.post { onProgress(pct) }
                                    }
                                }
                            }
                            output.flush()
                        }
                    }

                    if (!destFile.isFile || destFile.length() == 0L) {
                        mainHandler.post { onComplete(null, "Downloaded APK file is empty") }
                        return@execute
                    }
                    if(release.hash!=null) {
                        val digest=java.security.MessageDigest.getInstance("SHA-256")
                        destFile.inputStream().use { input ->
                            val chunk=ByteArray(32768)
                            while(true) {
                                val n=input.read(chunk)
                                if(n<0) break
                                digest.update(chunk,0,n)
                            }
                        }
                        val actual=digest.digest().joinToString("") { "%02x".format(it.toInt() and 255) }
                        if(actual!=release.hash) {
                            destFile.delete()
                            mainHandler.post { onComplete(null,"Update checksum mismatch") }
                            return@execute
                        }
                    }
                    mainHandler.post { onComplete(destFile, null) }
                } finally {
                    conn?.disconnect()
                }
            } catch (e: Exception) {
                mainHandler.post { onComplete(null, e.message ?: "Failed to download update") }
            }
        }
    }

    /**
     * Launches Android's package installer for [apkFile], or requests "Install unknown apps"
     * permission on Android 8+ when not yet granted. Returns true if installer launched,
     * false if waiting for the user to grant permission in Settings.
     */
    @Suppress("DEPRECATION")
    fun installApk(activity: Activity, apkFile: File): Boolean {
        val valid = runCatching {
            val pm=activity.packageManager
            val flags=android.content.pm.PackageManager.GET_SIGNATURES
            val installed=pm.getPackageInfo(activity.packageName,flags)
            val candidate=pm.getPackageArchiveInfo(apkFile.absolutePath,flags) ?: return@runCatching false
            val signers=installed.signatures?.toSet().orEmpty()
            signers.isNotEmpty() && candidate.signatures?.toSet()==signers &&
                candidate.packageName==activity.packageName && candidate.versionCode>installed.versionCode
        }.getOrDefault(false)
        if (!valid) {
            Toast.makeText(activity,"Update rejected. Check the version, package and signature.",Toast.LENGTH_LONG).show()
            return true
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !activity.packageManager.canRequestPackageInstalls()
        ) {
            Toast.makeText(
                activity,
                "Allow 'Install unknown apps' for StreamOS to complete the update.",
                Toast.LENGTH_LONG
            ).show()
            val permIntent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${activity.packageName}")
            )
            activity.startActivity(permIntent)
            return false
        }

        val uri = FileProvider.getUriForFile(
            activity,
            "${activity.packageName}.fileprovider",
            apkFile
        )
        val installIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        activity.startActivity(installIntent)
        return true
    }

    fun shutdown() {
        executor.shutdownNow()
    }

    private fun postResult(
        cb: (ReleaseInfo?, String?) -> Unit,
        release: ReleaseInfo?,
        err: String?
    ) {
        mainHandler.post { cb(release, err) }
    }

    companion object {
        const val RELEASES_API_URL =
            "https://api.github.com/repos/urbandevicecare/Urban-Device-StreamOS/releases/latest"

        fun isNewerVersion(latestTag: String, currentVersion: String): Boolean {
            val latestParts = parseNumericVersion(latestTag)
            val currentParts = parseNumericVersion(currentVersion)
            if (latestParts.isEmpty() || currentParts.isEmpty()) return false
            val maxLen = maxOf(latestParts.size, currentParts.size)
            for (i in 0 until maxLen) {
                val l = latestParts.getOrElse(i) { 0 }
                val c = currentParts.getOrElse(i) { 0 }
                if (l > c) return true
                if (l < c) return false
            }
            return false
        }

        fun isAllowedDownloadUrl(url: String): Boolean {
            val trimmed = url.trim()
            if (!trimmed.startsWith("https://", ignoreCase = true)) return false
            val host = try {
                URIHost(trimmed)
            } catch (_: Exception) {
                null
            } ?: return false
            return host == "github.com" ||
                host == "objects.githubusercontent.com" ||
                host == "release-assets.githubusercontent.com"
        }

        fun parseReleaseJson(json: String, currentVersion: String): ReleaseInfo? {
            if (json.isBlank()) return null
            val root = try {
                SimpleJsonParser(json).parseObject()
            } catch (_: Exception) {
                null
            } ?: return null

            if (root["draft"] == true || root["prerelease"] == true) {
                return null
            }
            val tagName = (root["tag_name"] as? String)?.trim().orEmpty()
            if (tagName.isEmpty() || !isNewerVersion(tagName, currentVersion)) {
                return null
            }

            val assets = root["assets"] as? List<*> ?: return null
            var apkUrl = ""
            for (item in assets) {
                val asset = item as? Map<*, *> ?: continue
                val name = asset["name"] as? String ?: ""
                val downloadUrl = (asset["browser_download_url"] as? String)?.trim().orEmpty()
                if (name.endsWith(".apk", ignoreCase = true) && isAllowedDownloadUrl(downloadUrl)) {
                    apkUrl = downloadUrl
                    break
                }
            }
            if (apkUrl.isEmpty()) return null

            val cleanVersion = tagName.trimStart('v', 'V')
            val notes = (root["body"] as? String)?.trim().orEmpty()
            return ReleaseInfo(
                version = cleanVersion,
                tagName = tagName,
                apkUrl = apkUrl,
                releaseNotes = notes
            )
        }

        private class SimpleJsonParser(private val src: String) {
            private var pos = 0

            fun parseObject(): Map<String, Any?>? {
                skipWs()
                if (pos >= src.length || src[pos] != '{') return null
                return readObject()
            }

            private fun readValue(): Any? {
                skipWs()
                if (pos >= src.length) throw IllegalStateException("Unexpected EOF")
                return when (src[pos]) {
                    '{' -> readObject()
                    '[' -> readArray()
                    '"' -> readString()
                    't' -> expectLiteral("true", true)
                    'f' -> expectLiteral("false", false)
                    'n' -> expectLiteral("null", null)
                    '-', in '0'..'9' -> readNumber()
                    else -> throw IllegalStateException("Unexpected char at $pos")
                }
            }

            private fun readObject(): Map<String, Any?> {
                pos++ // '{'
                val map = LinkedHashMap<String, Any?>()
                skipWs()
                if (pos < src.length && src[pos] == '}') {
                    pos++
                    return map
                }
                while (pos < src.length) {
                    skipWs()
                    val key = readString()
                    skipWs()
                    if (pos >= src.length || src[pos] != ':') throw IllegalStateException("Expected ':'")
                    pos++
                    map[key] = readValue()
                    skipWs()
                    if (pos < src.length && src[pos] == ',') {
                        pos++
                        continue
                    }
                    if (pos < src.length && src[pos] == '}') {
                        pos++
                        return map
                    }
                    throw IllegalStateException("Malformed object")
                }
                throw IllegalStateException("Unterminated object")
            }

            private fun readArray(): List<Any?> {
                pos++ // '['
                val list = ArrayList<Any?>()
                skipWs()
                if (pos < src.length && src[pos] == ']') {
                    pos++
                    return list
                }
                while (pos < src.length) {
                    list.add(readValue())
                    skipWs()
                    if (pos < src.length && src[pos] == ',') {
                        pos++
                        continue
                    }
                    if (pos < src.length && src[pos] == ']') {
                        pos++
                        return list
                    }
                    throw IllegalStateException("Malformed array")
                }
                throw IllegalStateException("Unterminated array")
            }

            private fun readString(): String {
                if (pos >= src.length || src[pos] != '"') throw IllegalStateException("Expected '\"'")
                pos++
                val sb = StringBuilder()
                while (pos < src.length) {
                    val ch = src[pos++]
                    when (ch) {
                        '"' -> return sb.toString()
                        '\\' -> {
                            if (pos >= src.length) throw IllegalStateException("Unterminated escape")
                            when (val esc = src[pos++]) {
                                '"', '\\', '/' -> sb.append(esc)
                                'b' -> sb.append('\b')
                                'f' -> sb.append('\u000C')
                                'n' -> sb.append('\n')
                                'r' -> sb.append('\r')
                                't' -> sb.append('\t')
                                'u' -> {
                                    if (pos + 4 > src.length) throw IllegalStateException("Bad unicode")
                                    val code = src.substring(pos, pos + 4).toInt(16)
                                    sb.append(code.toChar())
                                    pos += 4
                                }
                                else -> sb.append(esc)
                            }
                        }
                        else -> sb.append(ch)
                    }
                }
                throw IllegalStateException("Unterminated string")
            }

            private fun readNumber(): String {
                val start = pos
                while (pos < src.length && src[pos] in "0123456789.-+eE") pos++
                return src.substring(start, pos)
            }

            private fun expectLiteral(lit: String, value: Any?): Any? {
                if (!src.startsWith(lit, pos)) throw IllegalStateException("Expected $lit")
                pos += lit.length
                return value
            }

            private fun skipWs() {
                while (pos < src.length && src[pos].isWhitespace()) pos++
            }
        }

        private fun parseNumericVersion(raw: String): List<Int> {
            val cleaned = raw.trim().trimStart('v', 'V').substringBefore('-')
            if (cleaned.isBlank()) return emptyList()
            return cleaned.split('.').mapNotNull { seg ->
                seg.trim().toIntOrNull()
            }
        }

        private fun URIHost(rawUrl: String): String? {
            val parsed = java.net.URI(rawUrl)
            return parsed.host?.lowercase()
        }
    }
}
