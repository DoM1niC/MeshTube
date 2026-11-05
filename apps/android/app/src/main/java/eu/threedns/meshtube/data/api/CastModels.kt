package eu.threedns.meshtube.data.api

import kotlinx.serialization.Serializable

/*
 * „Auf dem Fernseher abspielen“ (Cast) – Formen wie in packages/shared (Abschnitt „Cast“), Routen
 * apps/server/src/routes/cast.ts. Doku: docs/cast.md. Die App ist hier nur Fernbedienung (Handy-Seite).
 */

/** Was am Fernseher laufen soll – nur ein Verweis. [kind] 'video' | 'remote' | 'live' (live: [id] = Kanal-Handle). */
@Serializable
data class CastItemRef(val kind: String, val id: String)

/**
 * Vom Server mit den Rechten DIESES Geräts aufgelöstes Element. [restricted] = am Fernseher läuft etwas, das dieses
 * Konto nicht sehen darf (Titel und Bild fehlen dann).
 */
@Serializable
data class CastItem(
    val kind: String,
    val id: String,
    val title: String = "",
    val thumbnailUrl: String? = null,
    val channelName: String = "",
    val channelHandle: String? = null,
    val durationSeconds: Double? = null,
    val isShort: Boolean = false,
    val restricted: Boolean = false,
) {
    val ref: CastItemRef get() = CastItemRef(kind, id)
}

/**
 * Zustand des Fernsehers. [status] idle | loading | playing | paused | buffering | ended | error; [currentTime] gilt
 * zum Eingang der Meldung und läuft beim Spielen weiter (CastManager.position). [error] NOT_AVAILABLE |
 * PLAYBACK_FAILED | CONFIRM_ON_TV.
 */
@Serializable
data class CastState(
    val status: String = "idle",
    val item: CastItem? = null,
    val currentTime: Double = 0.0,
    val duration: Double = 0.0,
    val volume: Double = 1.0,
    val muted: Boolean = false,
    val queue: List<CastItem> = emptyList(),
    val canSeek: Boolean = false,
    val canNext: Boolean = false,
    val canPrevious: Boolean = false,
    val error: String? = null,
)

/** Ein steuerbarer Fernseher. [relation] 'account' (dort mit diesem Konto angemeldet) | 'linked' (per Code gekoppelt). */
@Serializable
data class CastScreenInfo(
    val id: String,
    val name: String,
    val online: Boolean = false,
    val relation: String = "account",
    val lastSeenAt: Long = 0,
)

@Serializable
data class CastScreenList(val items: List<CastScreenInfo> = emptyList())
