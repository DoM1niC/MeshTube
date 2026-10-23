package eu.threedns.meshtube.push

import android.os.Handler
import android.os.Looper
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import eu.threedns.meshtube.MeshTubeApp

/**
 * Firebase Cloud Messaging – der Ausweg ohne UnifiedPush-Verteiler. Der Server schickt NUR Daten-Nachrichten (kein
 * notification-Objekt): Sonst baute das FCM-SDK die Benachrichtigung im Hintergrund selbst, ohne unseren Tag, und sie
 * ließe sich später nicht gezielt schließen (Gelesen/Dismiss). Daten-Nachrichten rufen [onMessageReceived] immer.
 */
class MeshTubeFcmService : FirebaseMessagingService() {
    private val main = Handler(Looper.getMainLooper())
    private val push get() = (application as MeshTubeApp).container.push

    // Veraltet seit firebase-messaging 25 zugunsten von onRegistered – das gibt es nur mit neuen Play-Diensten und nicht
    // mit microG (siehe FcmClient).
    @Deprecated("Bewusst weiter genutzt (ältere Play-Dienste, microG)")
    override fun onNewToken(token: String) {
        main.post { push.onFcmToken(token) }
    }

    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        val data = remoteMessage.data
        val message = if (data.isNotEmpty()) {
            PushMessage.fromData(data)
        } else {
            // Fällt ein Server doch auf ein notification-Objekt zurück: wenigstens dessen Text.
            val n = remoteMessage.notification ?: return
            PushMessage(title = n.title.orEmpty(), body = n.body.orEmpty())
        }
        PushNotifier.handle(this, message)
    }
}
