package eu.threedns.meshtube.push

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationManagerCompat
import eu.threedns.meshtube.MeshTubeApp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Knöpfe der Push-Benachrichtigung (Gelesen / 👍 Liken) – ohne die App zu öffnen, mit der Sitzung der App
 * (`container.api`, Bearer nur an die eigene Instanz). Die Benachrichtigung schließt sofort, der Aufruf läuft danach.
 */
class NotificationActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val notificationId = intent.getStringExtra(EXTRA_NOTIFICATION_ID)
        val commentId = intent.getStringExtra(EXTRA_COMMENT_ID)
        val systemId = intent.getIntExtra(EXTRA_SYSTEM_ID, 0)
        val like = intent.action == ACTION_LIKE

        if (systemId != 0) {
            val manager = NotificationManagerCompat.from(context)
            if (notificationId != null) manager.cancel(notificationId, systemId) else manager.cancel(systemId)
        }

        val container = (context.applicationContext as MeshTubeApp).container
        if (!container.account.loggedIn) {
            Log.w(TAG, "Nicht angemeldet – Aktion verworfen")
            return
        }
        val pending = goAsync()
        container.scope.launch(Dispatchers.IO) {
            try {
                // Höchstens ~9 s: Android gibt einem Empfänger mit goAsync() etwa 10 s.
                withTimeoutOrNull(TIMEOUT_MS) {
                    // Gelesen ZUERST (auch beim Liken): So zeigt die Glocke den Eintrag sofort als gelesen, und ein
                    // fehlschlagender Like verhindert das nicht.
                    if (notificationId != null) {
                        runCatching { container.api.markRead(notificationId) }.onFailure { Log.w(TAG, "Gelesen: ${it.message}") }
                    }
                    if (like && commentId != null) {
                        runCatching { container.api.likeComment(commentId) }.onFailure { Log.w(TAG, "Liken: ${it.message}") }
                    }
                }
                container.notificationBadge.refresh()
            } finally {
                pending.finish()
            }
        }
    }

    companion object {
        const val ACTION_READ = "eu.threedns.meshtube.NOTIF_READ"
        const val ACTION_LIKE = "eu.threedns.meshtube.NOTIF_LIKE"
        const val EXTRA_NOTIFICATION_ID = "notificationId"
        const val EXTRA_COMMENT_ID = "commentId"
        const val EXTRA_SYSTEM_ID = "systemNotificationId"
        private const val TAG = "MeshTubePush"
        private const val TIMEOUT_MS = 9_000L
    }
}
