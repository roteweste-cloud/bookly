package de.lireo.bookly

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.view.LayoutInflater
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

data class ReleaseMeta(
    val versionCode: Int,
    val versionName: String,
    val apkUrl: String,
    val sha256: String,
    val notes: String
)

class UpdateManager(
    private val activity: AppCompatActivity,
    private val scope: CoroutineScope
) {
    private var pendingRelease: ReleaseMeta? = null
    private var dismissedVersionCode: Int = -1
    private var checking = false

    fun checkForUpdates(manual: Boolean) {
        if (checking) return
        checking = true
        scope.launch {
            try {
                val meta = withContext(Dispatchers.IO) { fetchReleaseMeta() }
                if (meta != null && meta.versionCode > BuildConfig.VERSION_CODE) {
                    if (manual || meta.versionCode != dismissedVersionCode) {
                        showUpdateDialog(meta)
                    }
                } else if (manual) {
                    Toast.makeText(
                        activity,
                        activity.getString(R.string.update_up_to_date, BuildConfig.VERSION_NAME),
                        Toast.LENGTH_SHORT
                    ).show()
                }
            } catch (_: Exception) {
                if (manual) {
                    Toast.makeText(activity, R.string.update_check_failed, Toast.LENGTH_SHORT).show()
                }
            } finally {
                checking = false
            }
        }
    }

    fun onResumeAfterPermissionCheck() {
        val pending = pendingRelease ?: return
        if (activity.packageManager.canRequestPackageInstalls()) {
            pendingRelease = null
            downloadAndInstall(pending)
        }
    }

    private fun fetchReleaseMeta(): ReleaseMeta? {
        val conn = (URL(BuildConfig.UPDATE_META_URL).openConnection() as HttpURLConnection).apply {
            connectTimeout = 10_000
            readTimeout = 10_000
            instanceFollowRedirects = true
            setRequestProperty("Accept", "application/json")
            setRequestProperty("Cache-Control", "no-cache")
        }
        return try {
            if (conn.responseCode !in 200..299) return null
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            val json = JSONObject(body)
            val versionCode = json.optInt("versionCode", 0)
            val versionName = json.optString("versionName", "")
            val apkUrl = json.optString("apkUrl", "")
            val sha256 = json.optString("sha256", "").lowercase()
            val notes = json.optString("notes", "").trim()
            if (versionCode <= 0 || versionName.isBlank() || !apkUrl.startsWith(BuildConfig.ALLOWED_APK_PREFIX)) {
                null
            } else {
                ReleaseMeta(versionCode, versionName, apkUrl, sha256, notes)
            }
        } finally {
            conn.disconnect()
        }
    }

    private fun showUpdateDialog(meta: ReleaseMeta) {
        if (activity.isFinishing || activity.isDestroyed) return
        val message = buildString {
            append("Version v${meta.versionName} ist verfügbar (installiert: v${BuildConfig.VERSION_NAME}).")
            if (meta.notes.isNotBlank()) {
                append("\n\n")
                append(meta.notes.take(600))
            }
        }
        MaterialAlertDialogBuilder(activity)
            .setTitle(R.string.update_available_title)
            .setMessage(message)
            .setPositiveButton(R.string.update_now) { _, _ ->
                startUpdateFlow(meta)
            }
            .setNegativeButton(R.string.update_later) { _, _ ->
                dismissedVersionCode = meta.versionCode
            }
            .show()
    }

    private fun startUpdateFlow(meta: ReleaseMeta) {
        if (!activity.packageManager.canRequestPackageInstalls()) {
            pendingRelease = meta
            MaterialAlertDialogBuilder(activity)
                .setTitle(R.string.update_permission_title)
                .setMessage(R.string.update_permission_message)
                .setPositiveButton(R.string.update_open_settings) { _, _ ->
                    val intent = Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:${activity.packageName}")
                    )
                    activity.startActivity(intent)
                }
                .setNegativeButton(R.string.update_later) { _, _ ->
                    pendingRelease = null
                }
                .show()
            return
        }
        downloadAndInstall(meta)
    }

    private fun downloadAndInstall(meta: ReleaseMeta) {
        val view = LayoutInflater.from(activity).inflate(R.layout.dialog_update_progress, null)
        val statusText = view.findViewById<TextView>(R.id.update_status_text)
        val progressBar = view.findViewById<ProgressBar>(R.id.update_progress_bar)
        val percentText = view.findViewById<TextView>(R.id.update_percent_text)

        val dialog: AlertDialog = MaterialAlertDialogBuilder(activity)
            .setTitle("Bookly v${meta.versionName}")
            .setView(view)
            .setCancelable(false)
            .show()

        scope.launch {
            try {
                val apkFile = withContext(Dispatchers.IO) {
                    val dir = File(activity.cacheDir, "updates").apply { mkdirs() }
                    dir.listFiles()?.forEach { it.delete() }
                    val target = File(dir, "bookly-v${meta.versionName}.apk")

                    val conn = (URL(meta.apkUrl).openConnection() as HttpURLConnection).apply {
                        connectTimeout = 15_000
                        readTimeout = 30_000
                        instanceFollowRedirects = true
                    }
                    try {
                        if (conn.responseCode !in 200..299) {
                            throw IllegalStateException("HTTP ${conn.responseCode}")
                        }
                        val total = conn.contentLengthLong
                        val digest = MessageDigest.getInstance("SHA-256")
                        val buffer = ByteArray(16 * 1024)
                        var downloaded = 0L

                        conn.inputStream.use { input ->
                            target.outputStream().use { output ->
                                while (true) {
                                    val read = input.read(buffer)
                                    if (read == -1) break
                                    output.write(buffer, 0, read)
                                    digest.update(buffer, 0, read)
                                    downloaded += read
                                    if (total > 0) {
                                        val pct = ((downloaded * 100) / total).toInt().coerceIn(0, 100)
                                        withContext(Dispatchers.Main) {
                                            progressBar.isIndeterminate = false
                                            progressBar.progress = pct
                                            percentText.text = "$pct %"
                                        }
                                    } else {
                                        withContext(Dispatchers.Main) {
                                            progressBar.isIndeterminate = true
                                        }
                                    }
                                }
                            }
                        }

                        withContext(Dispatchers.Main) {
                            statusText.setText(R.string.update_verifying)
                        }

                        if (meta.sha256.isNotBlank()) {
                            val actualHash = digest.digest().joinToString("") { "%02x".format(it) }
                            if (!actualHash.equals(meta.sha256, ignoreCase = true)) {
                                target.delete()
                                throw SecurityException(activity.getString(R.string.update_hash_mismatch))
                            }
                        }
                        target
                    } finally {
                        conn.disconnect()
                    }
                }

                dialog.dismiss()
                installApk(apkFile)
            } catch (e: Exception) {
                dialog.dismiss()
                Toast.makeText(
                    activity,
                    activity.getString(R.string.update_download_failed, e.message ?: "Unbekannt"),
                    Toast.LENGTH_LONG
                ).show()
            }
        }
    }

    private fun installApk(apkFile: File) {
        val uri = FileProvider.getUriForFile(
            activity,
            "${activity.packageName}.fileprovider",
            apkFile
        )
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        activity.startActivity(intent)
    }
}
