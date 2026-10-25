package eu.threedns.meshtube.data.api

import kotlinx.serialization.Serializable

/*
 * Watch Party (gemeinsam ansehen) – Formen wie in packages/shared (PartyInfo, PartyPlayback, …), Routen
 * apps/server/src/routes/watchParties.ts. Doku: docs/watch-party.md.
 */

/**
 * Stand der Wiedergabe – der EINZIGE, den der Server hält. [position] gilt zum Zeitpunkt [at] (Server-Uhr, ms); spielend
 * läuft sie mit [rate] weiter. [seq] zählt jeden Befehl hoch (ältere Stände verwerfen, gleiche = Abgleich annehmen).
 */
@Serializable
data class PartyPlayback(
    /** 'video' | 'remote' */
    val kind: String = "video",
    val videoId: String,
    val playing: Boolean = false,
    val position: Double = 0.0,
    val at: Long = 0,
    val rate: Double = 1.0,
    val seq: Long = 0,
)

@Serializable
data class PartyMember(val id: String, val name: String = "", val avatarUrl: String? = null)

/** [members] = gerade verbunden. [controlMode] 'host' | 'all'. */
@Serializable
data class PartyInfo(
    val id: String,
    val code: String,
    val hostId: String,
    val controlMode: String = "host",
    val playback: PartyPlayback,
    val members: List<PartyMember> = emptyList(),
    val createdAt: Long = 0,
)

@Serializable
data class PartyPreviewVideo(
    val kind: String = "video",
    val id: String,
    val title: String = "",
    val thumbnailUrl: String? = null,
    val channelName: String = "",
    val durationSeconds: Double? = null,
)

/** Einladung (`/party/<code>`): [video] null = für den Betrachter nicht sichtbar. */
@Serializable
data class PartyPreview(
    val id: String,
    val code: String,
    val host: PartyMember,
    val video: PartyPreviewVideo? = null,
    val onlineCount: Int = 0,
    val joined: Boolean = false,
)

@Serializable
data class PartyChatMessage(val id: String, val user: PartyMember, val text: String, val at: Long = 0)

@Serializable
data class PartyEnvelope(val party: PartyInfo)

@Serializable
data class PartyPreviewEnvelope(val party: PartyPreview)

@Serializable
data class CreatePartyBody(val kind: String, val videoId: String, val position: Double, val playing: Boolean)

@Serializable
data class PartyControlModeBody(val controlMode: String)
