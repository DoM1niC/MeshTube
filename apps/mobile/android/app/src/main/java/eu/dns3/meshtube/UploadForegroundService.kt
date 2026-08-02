package eu.dns3.meshtube

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat

/**
 * Foreground-Service (Typ dataSync) mit Dauer-Notification, damit Android den
 * Prozess samt WebView-Upload nicht einfriert/killt, während ein tus-Upload
 * läuft und die App im Hintergrund ist.
 *
 * Start/Stop ausschließlich über MeshTubeBridge.startUploadForeground /
 * stopUploadForeground. Erneutes Starten mit denselben Extras aktualisiert nur
 * die Notification (onStartCommand läuft dann wieder durch) — so wandert der
 * Upload-Fortschritt in die Benachrichtigung, ohne einen zweiten Service.
 */
class UploadForegroundService : Service() {

    companion object {
        const val EXTRA_TITLE = "title"
        const val EXTRA_PROGRESS = "progress"
        const val CHANNEL_ID = "meshtube_upload"
        const val NOTIFICATION_ID = 2001
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val title = intent?.getStringExtra(EXTRA_TITLE) ?: "Video wird hochgeladen"
        val progress = intent?.getIntExtra(EXTRA_PROGRESS, -1) ?: -1
        ensureChannel()

        val notification = buildNotification(title, progress)

        // startForeground kann fehlschlagen (fehlende Permission, Hintergrund-
        // Beschränkung ab Android 12). Ein Absturz hier nähme dem Upload die
        // Grundlage UND die App gleich mit — dann lieber leise aufgeben.
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (e: Exception) {
            stopSelf(startId)
            return START_NOT_STICKY
        }
        return START_NOT_STICKY
    }

    /**
     * Android 15+ (API 35) deckelt dataSync-Dienste auf 6 Stunden pro Tag und
     * ruft danach onTimeout. Wer nicht selbst stoppt, bekommt eine ANR bzw. wird
     * gekillt. Uploads dauern keine 6 Stunden — aber ein hängengebliebener
     * Service (App-Absturz mitten im Upload) muss trotzdem sauber gehen.
     */
    override fun onTimeout(startId: Int, fgsType: Int) {
        stopSelf(startId)
    }

    private fun buildNotification(title: String, progress: Int): Notification {
        val tapIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(
                if (progress in 0..100) "$progress % — App nicht beenden"
                else "Upload läuft — App nicht beenden"
            )
            .setSmallIcon(R.drawable.ic_stat_meshtube)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(tapIntent)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)

        // Unbekannter Fortschritt (vor dem ersten Chunk) → unbestimmter Balken,
        // statt fälschlich „0 %" zu behaupten.
        if (progress in 0..100) builder.setProgress(100, progress, false)
        else builder.setProgress(0, 0, true)

        return builder.build()
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Uploads",
                NotificationManager.IMPORTANCE_LOW
            )
            channel.description = "Fortschritt laufender Video-Uploads"
            channel.setShowBadge(false)
            manager.createNotificationChannel(channel)
        }
    }
}
