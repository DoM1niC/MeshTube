package eu.threedns.meshtube.push

/** Vertrag zwischen Push-Benachrichtigung und MainActivity. */
object PushNotifierExtras {
    /** Relativer Pfad der Web-Oberfläche (`/watch/<id>`), den das Antippen öffnet. */
    const val EXTRA_URL = "meshtube_push_url"

    /**
     * Aktion des Intents beim Antippen – eine eigene, damit MainActivity ihn weder als Link (VIEW) noch als Teilen (SEND)
     * deutet, sondern [EXTRA_URL] liest.
     */
    const val ACTION_OPEN = "eu.threedns.meshtube.OPEN_PUSH"
}
