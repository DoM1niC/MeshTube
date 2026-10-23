package eu.threedns.meshtube.push

/** Über welchen Weg Push-Nachrichten kommen – rein, ohne Android (getestet). */
object PushRoute {
    enum class Via { NONE, UNIFIED_PUSH, FCM }

    /**
     * UnifiedPush hat IMMER Vorrang: Ist ein Verteiler wie ntfy installiert ([unifiedPush]), läuft Push über ihn (welchen,
     * wählt man in den Einstellungen). FCM ist nur der Ausweg und nur mit nutzbaren Google-Play-Diensten
     * ([fcmAvailable]): wenn es keinen Verteiler gibt – oder solange der Verteiler die Anmeldung ablehnt
     * ([unifiedPushFailed]); liefert er wieder eine Adresse, übernimmt er. Ohne Play-Dienste bleibt es beim Verteiler mit
     * „fehlgeschlagen“ bzw. bei nichts.
     */
    fun choose(unifiedPush: Boolean, unifiedPushFailed: Boolean, fcmAvailable: Boolean): Via = when {
        unifiedPush && !unifiedPushFailed -> Via.UNIFIED_PUSH
        fcmAvailable -> Via.FCM
        unifiedPush -> Via.UNIFIED_PUSH
        else -> Via.NONE
    }
}
