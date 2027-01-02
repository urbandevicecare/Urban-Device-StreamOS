package com.urbandevice.streamos

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import java.io.File
import java.io.FileNotFoundException

/**
 * Read-only ContentProvider exposing locally rendered 1280x720 HD launcher card JPEGs
 * stored in cacheDir/tv_launcher_cards to the external Android TV Launcher process.
 */
class TvLauncherCardProvider : ContentProvider() {

    override fun onCreate(): Boolean = true

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        if (!mode.equals("r", ignoreCase = true)) {
            throw SecurityException("Only read access is permitted")
        }
        val ctx = context ?: throw FileNotFoundException("Context unavailable")
        val fileName = uri.lastPathSegment
            ?: throw FileNotFoundException("Missing card filename")
        if (!SAFE_FILENAME_REGEX.matches(fileName)) {
            throw FileNotFoundException("Invalid card filename")
        }
        val cardsDir = File(ctx.cacheDir, CARDS_DIR_NAME)
        val canonicalDir = cardsDir.canonicalPath
        val targetFile = File(cardsDir, fileName)
        val canonicalTarget = targetFile.canonicalPath
        if (!canonicalTarget.startsWith(canonicalDir + File.separator)) {
            throw SecurityException("Path traversal blocked")
        }
        if (!targetFile.isFile) {
            throw FileNotFoundException("Card not found: $fileName")
        }
        return ParcelFileDescriptor.open(targetFile, ParcelFileDescriptor.MODE_READ_ONLY)
    }

    override fun getType(uri: Uri): String = "image/jpeg"

    override fun query(
        uri: Uri,
        projection: Array<out String>?,
        selection: String?,
        selectionArgs: Array<out String>?,
        sortOrder: String?
    ): Cursor? = null

    override fun insert(uri: Uri, values: ContentValues?): Uri? = null

    override fun update(
        uri: Uri,
        values: ContentValues?,
        selection: String?,
        selectionArgs: Array<out String>?
    ): Int = 0

    override fun delete(
        uri: Uri,
        selection: String?,
        selectionArgs: Array<out String>?
    ): Int = 0

    companion object {
        const val CARDS_DIR_NAME = "tv_launcher_cards"
        private val SAFE_FILENAME_REGEX = Regex("^[a-zA-Z0-9_-]{1,96}\\.jpg$")

        fun buildCardUri(packageName: String, fileName: String): Uri {
            return Uri.parse("content://$packageName.tvcardprovider/card/$fileName")
        }
    }
}
