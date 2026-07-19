package eu.dns3.meshtube

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationManagerCompat
import java.net.HttpURLConnection
import java.net.URL

/**
 * Führt die Aktions-Buttons der Push-Notification (Gelesen / Liken) aus,
 * ohne die App zu öffnen: direkter API-Call mit dem gespiegelten
 * Session-Token aus dem PushStore. Danach wird die Notification geschlossen.
 */
class NotificationActionReceiver : BroadcastReceiver() {

    companion object {
        const val ACTION_READ = "eu.dns3.meshtube.NOTIF_READ"
        const val ACTION_LIKE = "eu.dns3.meshtube.NOTIF_LIKE"
        const val EXTRA_NOTIFICATION_ID = "notificationId"
        const val EXTRA_COMMENT_ID = "commentId"
        const val EXTRA_SYSTEM_ID = "systemNotificationId"
        private const val TAG = "MeshTubeNotifAction"
    }

    override fun onReceive(context: Context, intent: Intent) {
        val notificationId = intent.getStringExtra(EXTRA_NOTIFICATION_ID)
        val commentId = intent.getStringExtra(EXTRA_COMMENT_ID)
        val systemId = intent.getIntExtra(EXTRA_SYSTEM_ID, 0)
        val like = intent.action == ACTION_LIKE

        // Notification sofort schließen — die Aktion läuft im Hintergrund weiter.
        // Getaggte Notifications (Tag = In-App-ID) brauchen Tag + ID zum Schließen.
        if (systemId != 0) {
            val manager = NotificationManagerCompat.from(context)
            if (notificationId != null) manager.cancel(notificationId, systemId)
            else manager.cancel(systemId)
        }

        val baseUrl = PushStore.getBaseUrl(context)
        val token = PushStore.getToken(context)
        if (baseUrl == null || token == null) {
            Log.w(TAG, "Keine gespiegelte Session — Aktion wird verworfen")
            return
        }

        val pending = goAsync()
        Thread {
            // Gelesen ZUERST (auch beim Liken): so zeigt die Glocke den Eintrag
            // sofort als gelesen, selbst wenn die App direkt danach geöffnet
            // wird — und ein fehlschlagender Like-Call verhindert das Read nicht.
            try {
                if (notificationId != null) {
                    post(baseUrl, "/api/v1/notifications/$notificationId/read", token, null)
                }
            } catch (e: Exception) {
                Log.w(TAG, "Gelesen-Markierung fehlgeschlagen: ${e.message}")
            }
            try {
                if (like && commentId != null) {
                    post(baseUrl, "/api/v1/comments/$commentId/reaction", token, "{\"type\":\"like\"}")
                }
            } catch (e: Exception) {
                Log.w(TAG, "Like fehlgeschlagen: ${e.message}")
            }
            pending.finish()
        }.start()
    }

    private fun post(baseUrl: String, path: String, token: String, body: String?) {
        val url = URL(baseUrl.trimEnd('/') + path)
        val conn = url.openConnection() as HttpURLConnection
        try {
            conn.requestMethod = "POST"
            conn.setRequestProperty("Authorization", "Bearer $token")
            conn.connectTimeout = 8000
            conn.readTimeout = 8000
            if (body != null) {
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json")
                conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }
            val code = conn.responseCode
            if (code >= 400) Log.w(TAG, "API $path → HTTP $code")
        } finally {
            conn.disconnect()
        }
    }
}
