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

/**
 * Gemeinsame Notification-Logik für beide Push-Wege (UnifiedPush über
 * [MeshTubePushService] und FCM über [MeshTubeFcmService]). Der Server schickt in
 * beiden Fällen denselben JSON-Payload; die Anzeige, das Dismiss-Aufräumen und die
 * Aktions-Buttons (Gelesen/Liken) sind identisch — hier einmal gebündelt.
 *
 * Erwartetes Nachrichtenformat (JSON bzw. FCM-data-Map):
 *   { "title": "...", "body": "...", "url": "/watch/...", "notificationId"?, "commentId"? }
 * Dismiss-Signal:
 *   { "type": "dismiss", "notificationId"? , "all"? }
 */
object PushNotifier {
    const val CHANNEL_ID = "meshtube"
    private const val TAG = "MeshTubePush"

    // Feste notify-ID: Push-Notifications werden über den TAG (= In-App-
    // Benachrichtigungs-ID) unterschieden und damit gezielt schließbar.
    const val PUSH_NOTIFY_ID = 424242

    /** Felder einer eingegangenen Push-Nachricht (aus JSON oder FCM-data). */
    data class Message(
        val type: String?,
        val title: String,
        val body: String,
        val url: String?,
        val notificationId: String?,
        val commentId: String?,
        val all: Boolean,
    )

    /** Rohtext (UnifiedPush-Body) parsen — JSON oder Klartext. */
    fun parse(raw: String): Message {
        return try {
            val json = org.json.JSONObject(raw)
            Message(
                type = json.optString("type").takeIf { it.isNotEmpty() },
                title = json.optString("title").ifEmpty { "MeshTube" },
                body = json.optString("body").ifEmpty { raw },
                url = json.optString("url").takeIf { it.isNotEmpty() },
                notificationId = json.optString("notificationId").takeIf { it.isNotEmpty() },
                commentId = json.optString("commentId").takeIf { it.isNotEmpty() },
                all = json.optBoolean("all", false) || json.optString("all") == "1",
            )
        } catch (e: Exception) {
            // kein JSON → Klartext als Body anzeigen
            Message(null, "MeshTube", raw, null, null, null, false)
        }
    }

    /** FCM-data-Map (nur Strings) in eine [Message] übernehmen. */
    fun fromData(data: Map<String, String>): Message {
        return Message(
            type = data["type"]?.takeIf { it.isNotEmpty() },
            title = data["title"]?.takeIf { it.isNotEmpty() } ?: "MeshTube",
            body = data["body"] ?: "",
            url = data["url"]?.takeIf { it.isNotEmpty() },
            notificationId = data["notificationId"]?.takeIf { it.isNotEmpty() },
            commentId = data["commentId"]?.takeIf { it.isNotEmpty() },
            all = data["all"] == "1" || data["all"] == "true",
        )
    }

    /**
     * Zentrale Zustellung: räumt bei einem Dismiss-Signal auf, unterdrückt im
     * Vordergrund (die In-App-Glocke zeigt es ohnehin) und zeigt sonst die
     * System-Notification.
     */
    fun handle(context: Context, message: Message) {
        // Dismiss läuft bewusst VOR dem Vordergrund-Check — auch bei offener App aufräumen.
        if (message.type == "dismiss") {
            handleDismiss(context, message.notificationId, message.all)
            return
        }
        if (isAppInForeground(context)) {
            Log.d(TAG, "App im Vordergrund — System-Notification unterdrückt")
            return
        }
        show(context, message)
    }

    // Schließt die System-Notification(s) zu bereits gelesenen/gelöschten
    // In-App-Benachrichtigungen. all=true räumt alle Push-Notifications ab
    // (nur die mit Tag — Foreground-Service-Notifications bleiben unberührt).
    private fun handleDismiss(context: Context, notificationId: String?, all: Boolean) {
        val manager = NotificationManagerCompat.from(context)
        if (all) {
            try {
                val sm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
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

    @SuppressLint("MissingPermission") // wird über areNotificationsEnabled() abgesichert
    private fun show(context: Context, message: Message) {
        ensureChannel(context)

        val intent = Intent(context, MainActivity::class.java)
        intent.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        if (message.url != null) {
            // MeshTubeBridge.handleOnNewIntent liest das Extra und feuert
            // 'meshtube:push-open' mit der Ziel-URL in die WebView
            intent.putExtra(MeshTubeBridge.EXTRA_PUSH_URL, message.url)
        }
        val requestCode = (System.currentTimeMillis() and 0x7FFFFFFF).toInt()
        val pending = PendingIntent.getActivity(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        val builder = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_meshtube)
            .setContentTitle(message.title)
            .setContentText(message.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message.body))
            .setAutoCancel(true)
            .setContentIntent(pending)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)

        // Aktions-Buttons (Gelesen / Liken) — ausgeführt vom
        // NotificationActionReceiver ohne die App zu öffnen. Getaggte
        // Notifications (mit In-App-ID) werden über Tag+PUSH_NOTIFY_ID
        // geschlossen, ungetaggte über die requestCode-ID.
        val systemId = if (message.notificationId != null) PUSH_NOTIFY_ID else requestCode
        if (message.notificationId != null) {
            builder.addAction(0, "Gelesen", actionIntent(
                context, NotificationActionReceiver.ACTION_READ, requestCode + 1, systemId,
                message.notificationId, message.commentId,
            ))
        }
        if (message.commentId != null) {
            builder.addAction(0, "👍 Liken", actionIntent(
                context, NotificationActionReceiver.ACTION_LIKE, requestCode + 2, systemId,
                message.notificationId, message.commentId,
            ))
        }

        val manager = NotificationManagerCompat.from(context)
        if (manager.areNotificationsEnabled()) {
            // Tag = In-App-Benachrichtigungs-ID → per Dismiss-Push gezielt schließbar
            // (und dedupliziert bei doppelter Zustellung). Ohne ID wie bisher.
            if (message.notificationId != null) {
                manager.notify(message.notificationId, PUSH_NOTIFY_ID, builder.build())
            } else {
                manager.notify(requestCode, builder.build())
            }
        } else {
            Log.w(TAG, "Notifications deaktiviert — Push-Nachricht wird nicht angezeigt")
        }
    }

    private fun actionIntent(
        context: Context,
        action: String,
        requestCode: Int,
        systemNotificationId: Int,
        notificationId: String?,
        commentId: String?,
    ): PendingIntent {
        val intent = Intent(context, NotificationActionReceiver::class.java)
        intent.action = action
        intent.putExtra(NotificationActionReceiver.EXTRA_NOTIFICATION_ID, notificationId)
        intent.putExtra(NotificationActionReceiver.EXTRA_COMMENT_ID, commentId)
        // notify-ID zum Schließen der Notification nach der Aktion
        intent.putExtra(NotificationActionReceiver.EXTRA_SYSTEM_ID, systemNotificationId)
        return PendingIntent.getBroadcast(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
    }

    // true, wenn der eigene Prozess gerade eine sichtbare Vordergrund-Activity hat
    private fun isAppInForeground(context: Context): Boolean {
        val am = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        return am.runningAppProcesses?.any {
            it.pid == Process.myPid() &&
                it.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
        } == true
    }

    private fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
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
