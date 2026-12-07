package com.youtubetv.web

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AppUpdateManagerTest {

    @Test
    fun isNewerVersionComparesSemanticVersionsCorrectly() {
        assertTrue(AppUpdateManager.isNewerVersion("v1.2.3", "1.2.2"))
        assertTrue(AppUpdateManager.isNewerVersion("v2.0.0", "1.9.9"))
        assertTrue(AppUpdateManager.isNewerVersion("1.3", "1.2.9"))
        assertFalse(AppUpdateManager.isNewerVersion("v1.2.2", "1.2.2"))
        assertFalse(AppUpdateManager.isNewerVersion("v1.2.1", "1.2.2"))
        assertFalse(AppUpdateManager.isNewerVersion("", "1.2.2"))
    }

    @Test
    fun isAllowedDownloadUrlAllowsOnlyOfficialGitHubHttpsHosts() {
        assertTrue(
            AppUpdateManager.isAllowedDownloadUrl(
                "https://github.com/urbandevicecare/Urban-Device-StreamOS/releases/download/v1.2.3/StreamOS.apk"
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
              "tag_name": "v1.2.3",
              "draft": false,
              "prerelease": false,
              "body": "- Fixed 3s YouTube audio drops\n- Added in-app updater",
              "assets": [
                {
                  "name": "checksums.txt",
                  "browser_download_url": "https://github.com/urbandevicecare/Urban-Device-StreamOS/releases/download/v1.2.3/checksums.txt"
                },
                {
                  "name": "StreamOS-AndroidTV-v1.2.3.apk",
                  "browser_download_url": "https://github.com/urbandevicecare/Urban-Device-StreamOS/releases/download/v1.2.3/StreamOS-AndroidTV-v1.2.3.apk"
                }
              ]
            }
        """.trimIndent()

        val info = AppUpdateManager.parseReleaseJson(newerJson, "1.2.2")
        assertNotNull(info)
        assertEquals("1.2.3", info?.version)
        assertEquals("v1.2.3", info?.tagName)
        assertTrue(info?.apkUrl?.endsWith("StreamOS-AndroidTV-v1.2.3.apk") == true)

        assertNull(AppUpdateManager.parseReleaseJson(newerJson, "1.2.3"))
        assertNull(AppUpdateManager.parseReleaseJson(newerJson, "1.3.0"))

        val untrustedAssetJson = """
            {
              "tag_name": "v1.2.3",
              "assets": [
                {
                  "name": "StreamOS-AndroidTV-v1.2.3.apk",
                  "browser_download_url": "https://evil.example.com/app.apk"
                }
              ]
            }
        """.trimIndent()
        assertNull(AppUpdateManager.parseReleaseJson(untrustedAssetJson, "1.2.2"))

        val noApkJson = """
            {
              "tag_name": "v1.2.3",
              "assets": [
                {
                  "name": "source.zip",
                  "browser_download_url": "https://github.com/test/source.zip"
                }
              ]
            }
        """.trimIndent()
        assertNull(AppUpdateManager.parseReleaseJson(noApkJson, "1.2.2"))
    }
}
