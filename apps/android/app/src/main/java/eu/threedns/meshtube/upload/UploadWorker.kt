package eu.threedns.meshtube.upload

import android.content.Context
import android.util.Log
import androidx.work.CoroutineWorker
import androidx.work.ForegroundInfo
import androidx.work.WorkerParameters
import eu.threedns.meshtube.MeshTubeApp
import eu.threedns.meshtube.R
import eu.threedns.meshtube.util.Strings

/**
 * Ein Upload als WorkManager-Arbeit: im Vordergrund (Diensttyp dataSync, Benachrichtigung mit Fortschritt und
 * „Abbrechen“), läuft auch weiter, wenn die App geschlossen wird. Die eigentliche Arbeit macht [UploadManager.transfer];
 * hier wird nur entschieden, ob es später weitergeht (Backoff) oder endgültig ist.
 */
class UploadWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    private val uploads get() = (applicationContext as MeshTubeApp).container.uploads

    override suspend fun getForegroundInfo(): ForegroundInfo {
        val item = inputData.getString(KEY_VIDEO_ID)?.let(uploads::item)
            ?: UploadItem(videoId = id.toString(), title = Strings.get(R.string.upload_title))
        return UploadNotifications.foregroundInfo(applicationContext, item, id)
    }

    override suspend fun doWork(): Result {
        val videoId = inputData.getString(KEY_VIDEO_ID) ?: return Result.failure()
        val item = uploads.item(videoId) ?: return Result.failure()
        if (!item.active) return Result.success()
        // Vordergrund ab Android 12 nur, solange die App das darf (meist: gerade gestartet). Sonst läuft die Arbeit als
        // normale weiter und setzt bei einer Unterbrechung später am Stand des Servers fort.
        runCatching { setForeground(UploadNotifications.foregroundInfo(applicationContext, item, id)) }
            .onFailure { Log.i(TAG, "Upload ohne Vordergrund: ${it.message}") }

        // Die Fortschrittsanzeige (ongoing) verschwindet von selbst nur, wenn sie die des Vordergrunddienstes war. Lief die
        // Arbeit ohne Vordergrund (Neustart im Hintergrund nach dem Backoff), postet update() sie selbst – dann blieb
        // „Wird hochgeladen … 100 %“ neben „Hochgeladen“ stehen. Deshalb am Ende in jedem Fall weg damit.
        try {
            return work(videoId)
        } finally {
            UploadNotifications.cancelProgress(applicationContext, videoId)
        }
    }

    private suspend fun work(videoId: String): Result {
        return when (val outcome = uploads.transfer(videoId) { UploadNotifications.update(applicationContext, it, id) }) {
            UploadManager.Outcome.Done -> {
                uploads.item(videoId)?.let { UploadNotifications.done(applicationContext, it) }
                Result.success()
            }
            is UploadManager.Outcome.Retry -> {
                if (runAttemptCount >= MAX_ATTEMPTS) {
                    uploads.markFailed(videoId, outcome.reason)
                    uploads.item(videoId)?.let { UploadNotifications.failed(applicationContext, it) }
                    Result.failure()
                } else {
                    uploads.markWaiting(videoId, outcome.reason)
                    Result.retry()
                }
            }
            is UploadManager.Outcome.Failed -> {
                uploads.markFailed(videoId, outcome.reason)
                uploads.item(videoId)?.let { UploadNotifications.failed(applicationContext, it) }
                Result.failure()
            }
        }
    }

    companion object {
        const val KEY_VIDEO_ID = "videoId"
        private const val TAG = "MeshTubeUpload"

        /** So oft (mit wachsendem Abstand ab 30 s) versucht es WorkManager, bevor der Upload als fehlgeschlagen gilt. */
        private const val MAX_ATTEMPTS = 12
    }
}
