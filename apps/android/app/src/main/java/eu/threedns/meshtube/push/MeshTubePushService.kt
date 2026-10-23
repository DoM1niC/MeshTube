package eu.threedns.meshtube.push

import android.os.Handler
import android.os.Looper
import eu.threedns.meshtube.MeshTubeApp
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage as UnifiedPushMessage

/**
 * Ereignisse vom UnifiedPush-Verteiler (Connector 3.x, angebunden über den PUSH_EVENT-Filter im Manifest). Adressen und
 * Fehler gehen an den [PushManager] (Haupt-Thread), Nachrichten an den [PushNotifier]. Der Server schickt das JSON roh,
 * ohne Web-Push-Verschlüsselung.
 */
class MeshTubePushService : PushService() {
    private val main = Handler(Looper.getMainLooper())
    private val push get() = (application as MeshTubeApp).container.push

    override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {
        if (instance != PushManager.INSTANCE) return
        main.post { push.onNewEndpoint(endpoint.url) }
    }

    override fun onMessage(message: UnifiedPushMessage, instance: String) {
        val raw = runCatching { String(message.content, Charsets.UTF_8) }.getOrDefault("")
        if (raw.isBlank()) return
        PushNotifier.handle(this, PushMessage.parse(raw))
    }

    override fun onUnregistered(instance: String) {
        if (instance != PushManager.INSTANCE) return
        main.post { push.onUnregistered() }
    }

    override fun onRegistrationFailed(reason: FailedReason, instance: String) {
        if (instance != PushManager.INSTANCE) return
        main.post { push.onRegistrationFailed(reason.name) }
    }
}
