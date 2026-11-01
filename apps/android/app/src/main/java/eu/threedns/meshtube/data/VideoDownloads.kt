package eu.threedns.meshtube.data

import android.app.DownloadManager
import android.os.Build
import android.os.Environment
import androidx.core.net.toUri
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.data.api.ApiClient
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.data.api.await
import okhttp3.Request

/**
 * Original eines Videos über den DownloadManager des Systems herunterladen: läuft im Hintergrund weiter, zeigt
 * Fortschritt und landet unter „Downloads“. Ob es erlaubt ist, sagt der Server in [PublicVideo.downloadable]
 * (Instanz- und Uploader-Schalter, der Inhaber darf immer). Die Anmeldung geht als Kopfzeile mit – private Videos
 * und der Download des Inhabers brauchen sie.
 */
object VideoDownloads {
    /** false, wenn der DownloadManager den Auftrag nicht annimmt. */
    suspend fun enqueue(container: AppContainer, video: PublicVideo): Boolean {
        // Anwendungs-Context: Aufrufer laufen in Coroutinen, die keine Activity festhalten dürfen.
        val context = container.context
        val manager = context.getSystemService(DownloadManager::class.java) ?: return false
        val url = container.apiClient.url("/videos/${video.id}/download").toString()
        // Der Name kommt vom Server (Titel + echte Endung).
        val name = container.apiClient.downloadFileName(url) ?: "${fileSafe(video.title)}.mp4"
        val request = DownloadManager.Request(url.toUri())
            .setTitle(video.title)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
        container.session.session.value.token?.let { request.addRequestHeader("Authorization", "Bearer $it") }
        // Ab Android 10 ohne Speicher-Berechtigung in den öffentlichen Ordner; davor in den App-Ordner.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
        } else {
            request.setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, name)
        }
        return runCatching { manager.enqueue(request) }.isSuccess
    }

    private fun fileSafe(title: String): String = title.replace(Regex("[\\\\/:*?\"<>|]+"), "").trim().take(80).ifEmpty { "video" }
}

/**
 * Dateiname des Originals für den Download (Content-Disposition einer HEAD-Anfrage, `filename*` bevorzugt) – der
 * Server baut ihn aus Titel und echter Endung; ohne Antwort null.
 */
private suspend fun ApiClient.downloadFileName(url: String): String? {
    val response = runCatching { http.newCall(Request.Builder().url(url).head().build()).await() }.getOrNull() ?: return null
    return response.use { r ->
        if (!r.isSuccessful) return null
        val header = r.header("Content-Disposition") ?: return null
        val extended = Regex("filename\\*=UTF-8''([^;]+)", RegexOption.IGNORE_CASE).find(header)?.groupValues?.get(1)
        val plain = Regex("filename=\"([^\"]+)\"", RegexOption.IGNORE_CASE).find(header)?.groupValues?.get(1)
        (extended?.let { runCatching { java.net.URLDecoder.decode(it, "UTF-8") }.getOrNull() } ?: plain)
            ?.replace(Regex("[\\\\/:*?\"<>|]"), "")
            ?.trim()
            ?.ifEmpty { null }
    }
}
