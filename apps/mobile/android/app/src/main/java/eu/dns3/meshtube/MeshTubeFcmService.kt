package eu.dns3.meshtube

import android.util.Log
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/**
 * Firebase-Cloud-Messaging-Empfänger — die Play-Store-Alternative zu UnifiedPush
 * ([MeshTubePushService]). Nur aktiv, wenn eine google-services.json vorliegt und
 * das google-services-Gradle-Plugin greift; sonst bleibt der Dienst stumm.
 *
 * Der Server schickt bewusst NUR data-only-Nachrichten (kein notification-Objekt).
 * Grund: Bei notification-Payloads baut das FCM-SDK die Notification im
 * Hintergrund selbst — ohne unseren Tag — und onMessageReceived würde nicht
 * gerufen. Dann ließe sich die Notification später nicht gezielt schließen
 * (Gelesen/Dismiss). Data-only ruft onMessageReceived immer → [PushNotifier]
 * setzt Tag = In-App-Benachrichtigungs-ID.
 */
class MeshTubeFcmService : FirebaseMessagingService() {

    companion object {
        private const val TAG = "MeshTubeFcm"
    }

    override fun onNewToken(token: String) {
        Log.i(TAG, "Neues FCM-Token erhalten")
        MeshTubeBridge.deliverPushEndpoint(this, token, "fcm")
    }

    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        // data hat Vorrang; fällt der Server doch mal auf ein notification-Objekt
        // zurück, wenigstens dessen Felder übernehmen.
        val data = remoteMessage.data
        val message = if (data.isNotEmpty()) {
            PushNotifier.fromData(data)
        } else {
            val n = remoteMessage.notification
            PushNotifier.Message(
                type = null,
                title = n?.title ?: "MeshTube",
                body = n?.body ?: "",
                url = null,
                notificationId = null,
                commentId = null,
                all = false,
            )
        }
        PushNotifier.handle(this, message)
    }
}
