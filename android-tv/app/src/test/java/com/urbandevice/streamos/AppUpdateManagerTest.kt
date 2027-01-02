package com.urbandevice.streamos

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AppUpdateManagerTest {

    @Test
    fun isNewerVersionComparesSemanticVersionsCorrectly() {
        assertTrue(AppUpdateManager.isNewerVersion("v1.3.1", "1.3.0"))
        assertTrue(AppUpdateManager.isNewerVersion("v2.0.0", "1.9.9"))
        assertTrue(AppUpdateManager.isNewerVersion("1.3", "1.2.9"))
        assertFalse(AppUpdateManager.isNewerVersion("v1.3.0", "1.3.0"))
        assertFalse(AppUpdateManager.isNewerVersion("v1.2.9", "1.3.0"))
        assertFalse(AppUpdateManager.isNewerVersion("", "1.3.0"))
    }

    @Test
    fun isAllowedDownloadUrlAllowsOnlyOfficialGitHubHttpsHosts() {
        assertEquals(
            "https://api.github.com/repos/urbandevicecare/StreamOS/releases/latest",
            AppUpdateManager.RELEASES_API_URL
        )
        assertTrue(
            AppUpdateManager.isAllowedDownloadUrl(
                "https://github.com/urbandevicecare/StreamOS/releases/download/v1.3.0/StreamOS-AndroidTV-v1.3.0.apk"
            )
        )
        assertTrue(
            AppUpdateManager.isAllowedDownloadUrl(
                "https://objects.githubusercontent.com/github-production-release-asset/123/app.apk"
            )
        )
        assertTrue(
            AppUpdateManager.isAllowedDownloadUrl(
                "https://release-assets.githubusercontent.com/github-production-release-asset/123/app.apk"
            )
        )

        assertFalse(AppUpdateManager.isAllowedDownloadUrl("http://github.com/test.apk"))
        assertFalse(AppUpdateManager.isAllowedDownloadUrl("https://evil.com/app.apk"))
        assertFalse(AppUpdateManager.isAllowedDownloadUrl("https://github.com.evil.com/app.apk"))
        assertFalse(AppUpdateManager.isAllowedDownloadUrl(""))
    }

    @Test
    fun parseReleaseJsonExtractsNewerApkAndRejectsOlderOrUntrustedReleases() {
        val newerJson = """
            {
              "tag_name": "v1.3.1",
              "draft": false,
              "prerelease": false,
              "body": "- Improved ExoPlayer buffering\n- Updated EPG layout",
              "assets": [
                {
                  "name": "checksums.txt",
                  "browser_download_url": "https://github.com/urbandevicecare/StreamOS/releases/download/v1.3.1/checksums.txt"
                },
                {
                  "name": "StreamOS-AndroidTV-v1.3.1.apk",
                  "browser_download_url": "https://github.com/urbandevicecare/StreamOS/releases/download/v1.3.1/StreamOS-AndroidTV-v1.3.1.apk"
                }
              ]
            }
        """.trimIndent()

        val info = AppUpdateManager.parseReleaseJson(newerJson, "1.3.0")
        assertNotNull(info)
        assertEquals("1.3.1", info?.version)
        assertEquals("v1.3.1", info?.tagName)
        assertTrue(info?.apkUrl?.endsWith("StreamOS-AndroidTV-v1.3.1.apk") == true)

        assertNull(AppUpdateManager.parseReleaseJson(newerJson, "1.3.1"))
        assertNull(AppUpdateManager.parseReleaseJson(newerJson, "1.4.0"))

        val untrustedAssetJson = """
            {
              "tag_name": "v1.3.1",
              "assets": [
                {
                  "name": "StreamOS-AndroidTV-v1.3.1.apk",
                  "browser_download_url": "https://evil.example.com/app.apk"
                }
              ]
            }
        """.trimIndent()
        assertNull(AppUpdateManager.parseReleaseJson(untrustedAssetJson, "1.3.0"))

        val noApkJson = """
            {
              "tag_name": "v1.3.1",
              "assets": [
                {
                  "name": "source.zip",
                  "browser_download_url": "https://github.com/test/source.zip"
                }
              ]
            }
        """.trimIndent()
        assertNull(AppUpdateManager.parseReleaseJson(noApkJson, "1.3.0"))
    }
}
