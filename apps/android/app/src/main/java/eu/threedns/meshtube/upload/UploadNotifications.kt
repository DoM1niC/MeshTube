package eu.threedns.meshtube.upload

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.work.ForegroundInfo
import androidx.work.WorkManager
import eu.threedns.meshtube.MainActivity
import eu.threedns.meshtube.R
import eu.threedns.meshtube.push.PushNotifierExtras
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.util.Strings
import eu.threedns.meshtube.util.bestEffort
import java.util.UUID

/**
 * Benachrichtigungen der Uploads: Fortschritt (zugleich die des Vordergrund-Dienstes, mit „Abbrechen“) und das Ergebnis.
 * Eigener, leiser Kanal – ein Fortschrittsbalken soll nicht klingeln.
 */
internal object UploadNotifications {
    const val CHANNEL = "uploads"
    private const val RESULT_TAG = "upload_result"

    /** Feste ID je Video: Fortschritt und Ergebnis ersetzen sich nicht gegenseitig (Ergebnis trägt einen Tag). */
    fun idFor(videoId: String): Int = 7000 + (videoId.hashCode() and 0x0FFF)

    fun ensureChannel(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val channel = NotificationChannel(CHANNEL, Strings.get(R.string.upload_channel), NotificationManager.IMPORTANCE_LOW)
            .apply { description = Strings.get(R.string.upload_channel_desc) }
        bestEffort { manager.createNotificationChannel(channel) }
    }

    private fun openApp(context: Context, path: String?, requestCode: Int): PendingIntent {
        val intent = Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (path != null) intent.setAction(PushNotifierExtras.ACTION_OPEN).putExtra(PushNotifierExtras.EXTRA_URL, path)
        return PendingIntent.getActivity(context, requestCode, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    fun progress(context: Context, item: UploadItem, workId: UUID): Notification {
        ensureChannel(context)
        val percent = (item.progress * 100).toInt()
        val text = if (item.size > 0) {
            Strings.get(R.string.upload_notif_progress, Format.bytes(item.sent), Format.bytes(item.size), percent)
        } else {
            Strings.get(R.string.upload_notif_starting)
        }
        return NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle(Strings.get(if (item.status == UploadStatus.WAITING) R.string.upload_notif_waiting else R.string.upload_notif_uploading, item.title))
            .setContentText(text)
            .setProgress(100, percent, item.size <= 0)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setContentIntent(openApp(context, "/uploads", idFor(item.videoId)))
            .addAction(0, Strings.get(R.string.upload_cancel), WorkManager.getInstance(context).createCancelPendingIntent(workId))
            .build()
    }

    fun foregroundInfo(context: Context, item: UploadItem, workId: UUID): ForegroundInfo {
        val notification = progress(context, item, workId)
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ForegroundInfo(idFor(item.videoId), notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            ForegroundInfo(idFor(item.videoId), notification)
        }
    }

    @SuppressLint("MissingPermission") // über areNotificationsEnabled() abgesichert
    fun update(context: Context, item: UploadItem, workId: UUID) {
        val manager = NotificationManagerCompat.from(context)
        if (!manager.areNotificationsEnabled()) return
        bestEffort { manager.notify(idFor(item.videoId), progress(context, item, workId)) }
    }

    /** Fortschrittsanzeige eines Uploads entfernen (Ende der Arbeit, siehe UploadWorker). */
    fun cancelProgress(context: Context, videoId: String) {
        bestEffort { NotificationManagerCompat.from(context).cancel(idFor(videoId)) }
    }

    /** Fertig hochgeladen: Antippen öffnet das Video (es zeigt dort den Stand der Verarbeitung). */
    @SuppressLint("MissingPermission")
    fun done(context: Context, item: UploadItem) {
        val manager = NotificationManagerCompat.from(context)
        if (!manager.areNotificationsEnabled()) return
        ensureChannel(context)
        val notification = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_upload_done)
            .setContentTitle(Strings.get(R.string.upload_notif_done, item.title))
            .setContentText(Strings.get(R.string.upload_notif_done_text))
            .setAutoCancel(true)
            .setContentIntent(openApp(context, "/watch/${item.videoId}", idFor(item.videoId) + 1))
            .build()
        bestEffort { manager.notify(RESULT_TAG, idFor(item.videoId), notification) }
    }

    @SuppressLint("MissingPermission")
    fun failed(context: Context, item: UploadItem) {
        val manager = NotificationManagerCompat.from(context)
        if (!manager.areNotificationsEnabled()) return
        ensureChannel(context)
        val notification = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_notify_error)
            .setContentTitle(Strings.get(R.string.upload_notif_failed, item.title))
            .setContentText(item.error.orEmpty())
            .setStyle(NotificationCompat.BigTextStyle().bigText(item.error.orEmpty()))
            .setAutoCancel(true)
            .setContentIntent(openApp(context, "/uploads", idFor(item.videoId) + 2))
            .build()
        bestEffort { manager.notify(RESULT_TAG, idFor(item.videoId), notification) }
    }

    fun cancelResult(context: Context, videoId: String) {
        NotificationManagerCompat.from(context).cancel(RESULT_TAG, idFor(videoId))
    }
}
