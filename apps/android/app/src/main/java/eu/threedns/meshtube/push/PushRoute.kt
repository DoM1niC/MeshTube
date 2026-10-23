package eu.threedns.meshtube.push

/** Über welchen Weg Push-Nachrichten kommen – rein, ohne Android (getestet). */
object PushRoute {
    enum class Via { NONE, UNIFIED_PUSH, FCM }

    /**
     * Rangfolge wie bei MeshUp: UnifiedPush (ein Verteiler wie ntfy ist installiert bzw. gewählt) vor FCM (eingerichtet und
     * Play-Dienste da) vor nichts. Schlägt die Anmeldung beim Verteiler fehl, springt FCM ein, solange der Verteiler keine
     * Adresse liefert; ohne FCM bleibt es beim Verteiler mit „fehlgeschlagen“.
     */
    fun choose(unifiedPush: Boolean, unifiedPushFailed: Boolean, fcmAvailable: Boolean): Via = when {
        unifiedPush && !unifiedPushFailed -> Via.UNIFIED_PUSH
        fcmAvailable -> Via.FCM
        unifiedPush -> Via.UNIFIED_PUSH
        else -> Via.NONE
    }
}
