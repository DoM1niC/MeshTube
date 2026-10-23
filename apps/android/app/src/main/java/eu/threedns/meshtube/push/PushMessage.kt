package eu.threedns.meshtube.push

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull

/**
 * Eine Push-Nachricht des Servers – dieselben Felder auf beiden Wegen: UnifiedPush schickt das JSON roh, FCM eine
 * Data-Map aus Strings (`services/push.ts`). Rein, ohne Android (getestet).
 *
 * Normal: `{kind?, title, body, url, image?, notificationId?, commentId?}`. Aufräumen: `{type:"dismiss",
 * notificationId?, all?}` – schließt die Benachrichtigung zu einem anderswo gelesenen Eintrag. Ältere Server kennen
 * `kind` und `image` nicht; dann gilt „Sonstiges“ und es gibt kein Bild.
 */
data class PushMessage(
    val type: String? = null,
    /** 'new-video' | 'new-short' | 'live' | 'comment' | 'mention' | 'vod-ready' | 'collab' | null */
    val kind: String? = null,
    val title: String = "",
    val body: String = "",
    /** Relativer Pfad der Web-Oberfläche (`/watch/<id>?comment=<cid>#kommentare`). */
    val url: String? = null,
    /** ABSOLUTE Adresse eines Vorschaubilds (nur bei öffentlichen Videos). */
    val image: String? = null,
    val notificationId: String? = null,
    val commentId: String? = null,
    /** Bei „dismiss“: alle Push-Benachrichtigungen schließen. */
    val all: Boolean = false,
) {
    val isDismiss: Boolean get() = type == "dismiss"

    /** Android-Kanal für diese Art ([PushChannels]). */
    val channel: String get() = PushChannels.forKind(kind)

    companion object {
        private val json = Json { ignoreUnknownKeys = true; isLenient = true }

        /** UnifiedPush: Rohtext – JSON oder (sehr alte Server, fremde Absender) Klartext als Text der Nachricht. */
        fun parse(raw: String): PushMessage {
            val obj = runCatching { json.parseToJsonElement(raw) as? JsonObject }.getOrNull()
                ?: return PushMessage(body = raw.trim())
            fun str(key: String): String? = (obj[key] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotBlank() }
            val all = (obj["all"] as? JsonPrimitive)?.let { it.booleanOrNull ?: (it.contentOrNull == "1") } ?: false
            return PushMessage(
                type = str("type"),
                kind = str("kind"),
                title = str("title").orEmpty(),
                body = str("body").orEmpty(),
                url = str("url"),
                image = str("image")?.takeIf(::isHttpUrl),
                notificationId = str("notificationId"),
                commentId = str("commentId"),
                all = all,
            )
        }

        /** FCM: Data-Map (nur Strings, `all` als "1"/"true"). */
        fun fromData(data: Map<String, String>): PushMessage {
            fun str(key: String): String? = data[key]?.takeIf { it.isNotBlank() }
            return PushMessage(
                type = str("type"),
                kind = str("kind"),
                title = str("title").orEmpty(),
                body = str("body").orEmpty(),
                url = str("url"),
                image = str("image")?.takeIf(::isHttpUrl),
                notificationId = str("notificationId"),
                commentId = str("commentId"),
                all = data["all"] == "1" || data["all"] == "true",
            )
        }

        /** Nur echte http(s)-Adressen laden – ein Bild-Feld ist kein Weg, die App irgendetwas anderes öffnen zu lassen. */
        private fun isHttpUrl(url: String): Boolean = url.startsWith("https://") || url.startsWith("http://")
    }
}

/**
 * Benachrichtigungskanäle je Art: Neue Videos, Live, Kommentare & Erwähnungen, Sonstiges. So kann man in Android etwa
 * Live-Alarme lauter stellen oder Kommentare stummschalten, ohne alles abzuschalten.
 */
object PushChannels {
    const val VIDEOS = "push_videos"
    const val LIVE = "push_live"
    const val COMMENTS = "push_comments"

    /** Kanal-ID der alten App: Wer dort Ton oder Wichtigkeit eingestellt hatte, behält das für „Sonstiges“. */
    const val OTHER = "meshtube"

    val ALL = listOf(VIDEOS, LIVE, COMMENTS, OTHER)

    fun forKind(kind: String?): String = when (kind) {
        "new-video", "new-short" -> VIDEOS
        "live" -> LIVE
        "comment", "mention" -> COMMENTS
        else -> OTHER
    }
}
