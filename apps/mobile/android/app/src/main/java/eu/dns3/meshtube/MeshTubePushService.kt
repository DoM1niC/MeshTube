package eu.dns3.meshtube

import android.annotation.SuppressLint
import android.app.ActivityManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Process
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

/**
 * UnifiedPush-Empfänger (Connector 3.x). Wird vom Distributor (z. B. ntfy)
 * über die PUSH_EVENT-Intent-Filter-Deklaration im Manifest angebunden.
 *
 * Erwartetes Nachrichtenformat vom MeshTube-Server (JSON):
 *   { "title": "...", "body": "...", "url": "/watch/..." }
 * Klartext-Nachrichten (z. B. UnifiedPush-Testnachrichten) werden als Body
 * angezeigt.
 */
class MeshTubePushService : PushService() {

    companion object {
        const val CHANNEL_ID = "meshtube"
        private const val TAG = "MeshTubePush"
        // Feste notify-ID: Push-Notifications werden über den TAG (= In-App-
        // Benachrichtigungs-ID) unterschieden und damit gezielt schließbar.
        const val PUSH_NOTIFY_ID = 424242
    }

    override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {
        Log.i(TAG, "Neuer UnifiedPush-Endpoint erhalten")
        MeshTubeBridge.deliverPushEndpoint(this, endpoint.url)
    }

    override fun onMessage(message: PushMessage, instance: String) {
        val raw = try {
            String(message.content, Charsets.UTF_8)
        } catch (e: Exception) {
            ""
        }

        var title = "MeshTube"
        var body = raw
        var url: String? = null
        var notificationId: String? = null
        var commentId: String? = null
        try {
            val json = JSONObject(raw)
            // Dismiss-Signal: in der Glocke gelesene/gelöschte Benachrichtigungen
            // auch hier schließen — läuft bewusst VOR dem Vordergrund-Check
            // (gerade wenn der Nutzer die App offen hat, soll aufgeräumt werden).
            if (json.optString("type") == "dismiss") {
                handleDismiss(
                    json.optString("notificationId").takeIf { it.isNotEmpty() },
                    json.optBoolean("all", false) || json.optString("all") == "1",
                )
                return
            }
            title = json.optString("title").ifEmpty { title }
            body = json.optString("body").ifEmpty { body }
            url = json.optString("url").takeIf { it.isNotEmpty() }
            notificationId = json.optString("notificationId").takeIf { it.isNotEmpty() }
            commentId = json.optString("commentId").takeIf { it.isNotEmpty() }
        } catch (e: Exception) {
            // kein JSON → Klartext als Body anzeigen
        }
        // App ist gerade im Vordergrund → keine System-Notification; die
        // In-App-Glocke zeigt die Benachrichtigung ohnehin (Polling).
        if (isAppInForeground()) {
            Log.d(TAG, "App im Vordergrund — System-Notification unterdrückt")
            return
        }
        showNotification(title, body, url, notificationId, commentId)
    }

    // Schließt die System-Notification(s) zu bereits gelesenen/gelöschten
    // In-App-Benachrichtigungen. all=true räumt alle Push-Notifications ab
    // (nur die mit Tag — Foreground-Service-Notifications bleiben unberührt).
    private fun handleDismiss(notificationId: String?, all: Boolean) {
        val manager = NotificationManagerCompat.from(this)
        if (all) {
            try {
                val sm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                for (active in sm.activeNotifications) {
                    if (active.tag != null && active.id == PUSH_NOTIFY_ID) {
                        manager.cancel(active.tag, active.id)
                    }
                }
            } catch (e: Exception) {
                Log.w(TAG, "Dismiss-all fehlgeschlagen: ${e.message}")
            }
        } else if (notificationId != null) {
            manager.cancel(notificationId, PUSH_NOTIFY_ID)
        }
    }

    override fun onUnregistered(instance: String) {
        Log.i(TAG, "UnifiedPush deregistriert")
        MeshTubeBridge.deliverPushEndpoint(this, null)
    }

    override fun onRegistrationFailed(reason: FailedReason, instance: String) {
        Log.w(TAG, "UnifiedPush-Registrierung fehlgeschlagen: $reason")
    }

    @SuppressLint("MissingPermission") // wird über areNotificationsEnabled() abgesichert
    private fun showNotification(
        title: String,
        body: String,
        url: String?,
        notificationId: String? = null,
        commentId: String? = null,
    ) {
        ensureChannel()

        val intent = Intent(this, MainActivity::class.java)
        intent.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        if (url != null) {
            // MeshTubeBridge.handleOnNewIntent liest das Extra und feuert
            // 'meshtube:push-open' mit der Ziel-URL in die WebView
            intent.putExtra(MeshTubeBridge.EXTRA_PUSH_URL, url)
        }
        val requestCode = (System.currentTimeMillis() and 0x7FFFFFFF).toInt()
        val pending = PendingIntent.getActivity(
            this,
            requestCode,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_meshtube)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setContentIntent(pending)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)

        // Aktions-Buttons (Gelesen / Liken) — ausgeführt vom
        // NotificationActionReceiver ohne die App zu öffnen. Getaggte
        // Notifications (mit In-App-ID) werden über Tag+PUSH_NOTIFY_ID
        // geschlossen, ungetaggte über die requestCode-ID.
        val systemId = if (notificationId != null) PUSH_NOTIFY_ID else requestCode
        if (notificationId != null) {
            builder.addAction(0, "Gelesen", actionIntent(
                NotificationActionReceiver.ACTION_READ, requestCode + 1, systemId, notificationId, commentId,
            ))
        }
        if (commentId != null) {
            builder.addAction(0, "👍 Liken", actionIntent(
                NotificationActionReceiver.ACTION_LIKE, requestCode + 2, systemId, notificationId, commentId,
            ))
        }

        val manager = NotificationManagerCompat.from(this)
        if (manager.areNotificationsEnabled()) {
            // Tag = In-App-Benachrichtigungs-ID → per Dismiss-Push gezielt schließbar
            // (und dedupliziert bei doppelter Zustellung). Ohne ID wie bisher.
            if (notificationId != null) {
                manager.notify(notificationId, PUSH_NOTIFY_ID, builder.build())
            } else {
                manager.notify(requestCode, builder.build())
            }
        } else {
            Log.w(TAG, "Notifications deaktiviert — Push-Nachricht wird nicht angezeigt")
        }
    }

    private fun actionIntent(
        action: String,
        requestCode: Int,
        systemNotificationId: Int,
        notificationId: String?,
        commentId: String?,
    ): PendingIntent {
        val intent = Intent(this, NotificationActionReceiver::class.java)
        intent.action = action
        intent.putExtra(NotificationActionReceiver.EXTRA_NOTIFICATION_ID, notificationId)
        intent.putExtra(NotificationActionReceiver.EXTRA_COMMENT_ID, commentId)
        // notify-ID zum Schließen der Notification nach der Aktion
        intent.putExtra(NotificationActionReceiver.EXTRA_SYSTEM_ID, systemNotificationId)
        return PendingIntent.getBroadcast(
            this,
            requestCode,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
    }

    // true, wenn der eigene Prozess gerade eine sichtbare Vordergrund-Activity hat
    private fun isAppInForeground(): Boolean {
        val am = getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        return am.runningAppProcesses?.any {
            it.pid == Process.myPid() &&
                it.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
        } == true
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val channel = NotificationChannel(
                CHANNEL_ID,
                "MeshTube",
                NotificationManager.IMPORTANCE_DEFAULT
            )
            channel.description = "Benachrichtigungen von MeshTube (neue Videos, Antworten …)"
            manager.createNotificationChannel(channel)
        }
    }
}
