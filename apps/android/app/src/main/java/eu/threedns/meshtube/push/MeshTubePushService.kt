package eu.threedns.meshtube.push

import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

/** UnifiedPush-Empfänger (Connector 3.x). PLATZHALTER des Grundgerüsts. */
class MeshTubePushService : PushService() {
    override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {}
    override fun onMessage(message: PushMessage, instance: String) {}
    override fun onUnregistered(instance: String) {}
    override fun onRegistrationFailed(reason: FailedReason, instance: String) {}
}
