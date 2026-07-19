package eu.dns3.meshtube

import android.util.Log
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

/**
 * UnifiedPush-Empfänger (Connector 3.x). Wird vom Distributor (z. B. ntfy)
 * über die PUSH_EVENT-Intent-Filter-Deklaration im Manifest angebunden.
 *
 * Die eigentliche Notification-Logik (Anzeige, Dismiss, Aktions-Buttons) liegt
 * in [PushNotifier] und wird mit dem FCM-Weg ([MeshTubeFcmService]) geteilt.
 */
class MeshTubePushService : PushService() {

    companion object {
        private const val TAG = "MeshTubePush"
    }

    override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {
        Log.i(TAG, "Neuer UnifiedPush-Endpoint erhalten")
        MeshTubeBridge.deliverPushEndpoint(this, endpoint.url, "unifiedpush")
    }

    override fun onMessage(message: PushMessage, instance: String) {
        val raw = try {
            String(message.content, Charsets.UTF_8)
        } catch (e: Exception) {
            ""
        }
        PushNotifier.handle(this, PushNotifier.parse(raw))
    }

    override fun onUnregistered(instance: String) {
        Log.i(TAG, "UnifiedPush deregistriert")
        MeshTubeBridge.deliverPushEndpoint(this, null, "unifiedpush")
    }

    override fun onRegistrationFailed(reason: FailedReason, instance: String) {
        Log.w(TAG, "UnifiedPush-Registrierung fehlgeschlagen: $reason")
    }
}
