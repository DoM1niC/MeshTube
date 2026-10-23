package eu.threedns.meshtube.push

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/** FCM-Empfänger. PLATZHALTER des Grundgerüsts. */
class MeshTubeFcmService : FirebaseMessagingService() {
    // Veraltet seit firebase-messaging 25 zugunsten von onRegistered – das gibt es nur mit neuen Play-Diensten.
    @Deprecated("Bewusst weiter genutzt (ältere Play-Dienste, microG)")
    override fun onNewToken(token: String) {}
    override fun onMessageReceived(remoteMessage: RemoteMessage) {}
}
