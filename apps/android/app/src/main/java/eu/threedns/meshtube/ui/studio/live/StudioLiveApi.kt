package eu.threedns.meshtube.ui.studio.live

import eu.threedns.meshtube.data.api.MeshTubeApi
import eu.threedns.meshtube.data.api.Ok
import eu.threedns.meshtube.ui.studio.channels.AudienceMember
import eu.threedns.meshtube.ui.studio.channels.HandleBody
import eu.threedns.meshtube.ui.studio.channels.UserIdBody
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.serializer
import java.net.URLEncoder

/*
 * Endpunkte und Modelle des Live-Dashboards als Erweiterungen von MeshTubeApi (die gemeinsame Datei bleibt
 * unangetastet). Vorbild: apps/server/src/routes/live.ts (Studio-Routen) und routes/chat.ts (Moderation per REST),
 * die Typen wie StudioLiveStream/LiveIngestHealth in packages/shared.
 *
 * Statistik, Messung und der Stream selbst gehen mit `Cache-Control: no-store`: Der API-Client hält GET-Antworten für
 * offline bereit (OfflineCacheInterceptor) – ein Dashboard, das ohne Netz eine Stunden alte Antwort „live, 120
 * Zuschauer“ zeigte, wäre schlimmer als eine ehrliche Fehlermeldung.
 */

private fun enc(s: String): String = URLEncoder.encode(s, "UTF-8").replace("+", "%20")

private val NO_STORE = mapOf("Cache-Control" to "no-store")

// ---------------------------------------------------------------- Modelle

/** Ingest-Adressen der Instanz (leer = nicht konfiguriert). Der geheime Key steckt NICHT darin. */
@Serializable
data class StudioLiveIngest(
    val rtmpUrl: String = "",
    /** MediaMTX-Pfad = Kanal-Handle; der OBS-„Stream Key“ lautet `<streamPath>?pass=<KEY>`. */
    val streamPath: String = "",
    val whipUrl: String = "",
    val whepUrl: String = "",
    val hlsUrl: String = "",
    /** MoQ-Veröffentlichung: eine Seite von MediaMTX selbst (im Browser öffnen). */
    val moqUrl: String = "",
    val moqReadUrl: String = "",
)

/** Studio-Sicht auf den Stream eines eigenen Kanals (`GET /live/studio/:channelId`). */
@Serializable
data class StudioLiveStream(
    val id: String,
    val channelId: String,
    val status: String = "offline",
    val title: String = "",
    val description: String = "",
    val category: String = "",
    val tags: List<String> = emptyList(),
    val recordVod: Boolean = false,
    val hasKey: Boolean = false,
    /** Darf das eigene KONTO streamen (Instanz-Berechtigung)? */
    val canStream: Boolean = false,
    val viewers: Long = 0,
    val startedAt: Long? = null,
    /** inherit | registered | circle | password */
    val access: String = "inherit",
    val hasPassword: Boolean = false,
    /** Sichtbarkeit des KANALS (public | registered | private | circle). */
    val channelAudience: String = "public",
    val clearChatOnEnd: Boolean = false,
    val hlsFallback: Boolean = false,
    val anonymousChat: Boolean = false,
    /** webrtc | rtmp | srt | rtsp | moq; null = offline bzw. noch nicht ermittelt. */
    val ingestProtocol: String? = null,
    /**
     * Sender kurz weg (Netzwechsel, Encoder verbindet neu), der Stream gilt aber noch als laufend – die Gnadenfrist des
     * Servers (~30 s). Ältere Server kennen das Feld nicht: dann false.
     */
    val reconnecting: Boolean = false,
    val ingest: StudioLiveIngest = StudioLiveIngest(),
) {
    val isLive: Boolean get() = status == "live"
}

@Serializable
data class StreamKeyResponse(val key: String)

/** Live-Statistik aus der MediaMTX-Control-API; die Bitrate rechnet die App aus zwei [bytesReceived]-Ständen. */
@Serializable
data class LiveStudioStats(
    val status: String = "offline",
    val ready: Boolean = false,
    val tracks: List<String> = emptyList(),
    val bytesReceived: Long = 0,
    val viewers: Long = 0,
    val width: Int? = null,
    val height: Int? = null,
    val fps: Double? = null,
    /** Zeitpunkt, zu dem [bytesReceived] gemessen wurde (Server-Uhr). */
    val sampledAt: Long = 0,
    val startedAt: Long? = null,
    /** Gnadenfrist läuft (siehe [StudioLiveStream.reconnecting]). */
    val reconnecting: Boolean = false,
)

/** Ein Messpunkt der Ingest-Messung (Raten, keine Zählerstände). */
@Serializable
data class LiveIngestSample(
    val at: Long,
    val kbps: Double = 0.0,
    val lossPercent: Double = 0.0,
    val jitterMs: Double = 0.0,
    val viewers: Long = 0,
)

/** Was auf dem Weg zum Server ankommt (`GET /live/studio/:channelId/health`). */
@Serializable
data class LiveIngestHealth(
    val online: Boolean = false,
    val protocol: String? = null,
    /** User-Agent des Senders, z. B. „OBS-Studio/32.2.2“. */
    val encoder: String = "",
    val codecs: List<String> = emptyList(),
    /** null = MediaMTX konnte die Auflösung NICHT aus dem Bitstrom lesen. */
    val width: Int? = null,
    val height: Int? = null,
    val kbps: Double = 0.0,
    val lossPercent: Double = 0.0,
    val jitterMs: Double = 0.0,
    val viewers: Long = 0,
    val samples: List<LiveIngestSample> = emptyList(),
    /** packet-loss | packet-loss-critical | jitter | no-video | bitstream-unreadable */
    val warnings: List<String> = emptyList(),
)

/** Moderator eines Kanals (gilt für den Chat aller seiner Streams). */
@Serializable
data class LiveChatModerator(val userId: String, val displayName: String, val avatarUrl: String? = null)

/** Aktive Chat-Sperre (Timeout oder Bann); [userId] ist bei Gästen `guest:<id>`. */
@Serializable
data class LiveChatRestriction(
    val id: String,
    val userId: String,
    val displayName: String = "",
    val guest: Boolean = false,
    /** timeout | ban */
    val type: String = "timeout",
    val expiresAt: Long? = null,
    val reason: String? = null,
    val createdAt: Long = 0,
)

/** Ein Weiterleitungsziel (Multistreaming). Die URL steht ohne Schlüssel da – der verlässt den Server nie wieder. */
@Serializable
data class LiveDestination(
    val id: String,
    val name: String = "",
    val url: String = "",
    val hasKey: Boolean = false,
    val enabled: Boolean = true,
    /** offline | idle | forwarding | error | unknown (wie MediaMTX es meldet) */
    val state: String = "unknown",
    val lastError: String? = null,
    val outboundBytes: Long = 0,
    /** Läuft über die Ton-Brücke: Quelle Opus, Ziel bekommt AAC (Bild unverändert kopiert). */
    val audioConversion: Boolean = false,
)

/** Ziele eines Kanals; [enabled] = die Instanz erlaubt Multistreaming (Admin-Einstellung). */
@Serializable
data class LiveDestinationList(
    val enabled: Boolean = false,
    val max: Int = 5,
    /** Die Instanz wandelt Opus-Ton für RTMP-Ziele nach AAC um (sonst gilt der Opus-Hinweis). */
    val audioConversion: Boolean = false,
    val items: List<LiveDestination> = emptyList(),
)

/** Neues Ziel; fehlender Schlüssel fällt weg (ApiBodyJson lässt Standardwerte aus). */
@Serializable
private data class CreateLiveDestinationBody(val name: String, val url: String, val streamKey: String? = null)

@Serializable
private data class SlowModeBody(val seconds: Int)

@Serializable
data class SlowModeResponse(val slowMode: Int = 0)

// ================================================================ Aufrufe

suspend fun MeshTubeApi.studioLiveStream(channelId: String): StudioLiveStream =
    client.request("GET", "/live/studio/${enc(channelId)}", serializer<StudioLiveStream>(), headers = NO_STORE)

/**
 * Felder des Streams ändern. [patch] als freies JSON, weil der Server beim Passwort DREI Zustände unterscheidet:
 * fehlt = unverändert, `null` = löschen, Text = neu setzen – mit einer Datenklasse fiele `null` als Standardwert weg.
 */
suspend fun MeshTubeApi.patchStudioLiveStream(channelId: String, patch: JsonObject): StudioLiveStream =
    client.patch<JsonObject, StudioLiveStream>("/live/studio/${enc(channelId)}", patch)

/** Neuen Stream-Key erzeugen (der alte wird sofort ungültig); der Klartext kommt nur hier. */
suspend fun MeshTubeApi.rotateStreamKey(channelId: String): StreamKeyResponse = client.postEmpty("/live/studio/${enc(channelId)}/key")

suspend fun MeshTubeApi.studioLiveStats(channelId: String): LiveStudioStats =
    client.request("GET", "/live/studio/${enc(channelId)}/stats", serializer<LiveStudioStats>(), headers = NO_STORE)

suspend fun MeshTubeApi.studioLiveHealth(channelId: String): LiveIngestHealth =
    client.request("GET", "/live/studio/${enc(channelId)}/health", serializer<LiveIngestHealth>(), headers = NO_STORE)

/**
 * Stream SOFORT beenden: Der Server trennt den Sender (auch OBS) und beendet ohne die Gnadenfrist, in der er sonst auf
 * ein Wiederverbinden wartet.
 */
suspend fun MeshTubeApi.endStudioLiveStream(channelId: String): StudioLiveStream = client.postEmpty("/live/studio/${enc(channelId)}/end")

// ---------------------------------------------------------------- Multistreaming (nur mit Sitzung, nie per API-Token)

suspend fun MeshTubeApi.liveDestinations(channelId: String): LiveDestinationList =
    client.request("GET", "/live/studio/${enc(channelId)}/destinations", serializer<LiveDestinationList>(), headers = NO_STORE)

suspend fun MeshTubeApi.createLiveDestination(channelId: String, name: String, url: String, streamKey: String?): LiveDestinationList =
    client.post<CreateLiveDestinationBody, LiveDestinationList>(
        "/live/studio/${enc(channelId)}/destinations",
        CreateLiveDestinationBody(name, url, streamKey),
    )

/**
 * Ziel ändern. [patch] als freies JSON, weil der Schlüssel DREI Zustände hat: fehlt = unverändert, `null` = löschen,
 * Text = neu setzen.
 */
suspend fun MeshTubeApi.patchLiveDestination(channelId: String, id: String, patch: JsonObject): LiveDestinationList =
    client.patch<JsonObject, LiveDestinationList>("/live/studio/${enc(channelId)}/destinations/${enc(id)}", patch)

suspend fun MeshTubeApi.deleteLiveDestination(channelId: String, id: String): LiveDestinationList =
    client.delete("/live/studio/${enc(channelId)}/destinations/${enc(id)}")

// ---------------------------------------------------------------- Kreis des Streams (access = circle)

suspend fun MeshTubeApi.liveAudienceMembers(channelId: String): List<AudienceMember> =
    client.request("GET", "/live/studio/${enc(channelId)}/audience-members", ListSerializer(AudienceMember.serializer()), headers = NO_STORE)

suspend fun MeshTubeApi.searchLiveAudience(channelId: String, q: String): List<AudienceMember> =
    client.request("GET", "/live/studio/${enc(channelId)}/audience-search", ListSerializer(AudienceMember.serializer()), mapOf("q" to q))

suspend fun MeshTubeApi.addLiveAudienceMember(channelId: String, userId: String): Ok =
    client.post<UserIdBody, Ok>("/live/studio/${enc(channelId)}/audience-members", UserIdBody(userId))

suspend fun MeshTubeApi.removeLiveAudienceMember(channelId: String, userId: String): Ok =
    client.delete("/live/studio/${enc(channelId)}/audience-members/${enc(userId)}")

// ---------------------------------------------------------------- Chat-Moderation (REST statt WebSocket)

suspend fun MeshTubeApi.chatModerators(channelId: String): List<LiveChatModerator> =
    client.request("GET", "/chat/channel/${enc(channelId)}/moderators", ListSerializer(LiveChatModerator.serializer()), headers = NO_STORE)

suspend fun MeshTubeApi.addChatModerator(channelId: String, handle: String): Ok =
    client.post<HandleBody, Ok>("/chat/channel/${enc(channelId)}/moderators", HandleBody(handle))

suspend fun MeshTubeApi.removeChatModerator(channelId: String, userId: String): Ok =
    client.delete("/chat/channel/${enc(channelId)}/moderators/${enc(userId)}")

suspend fun MeshTubeApi.chatRestrictions(streamId: String): List<LiveChatRestriction> =
    client.request("GET", "/chat/${enc(streamId)}/restrictions", ListSerializer(LiveChatRestriction.serializer()), headers = NO_STORE)

suspend fun MeshTubeApi.chatUnban(streamId: String, userId: String): Ok =
    client.post<UserIdBody, Ok>("/chat/${enc(streamId)}/mod/unban", UserIdBody(userId))

/** Slow-Mode setzen (0 = aus, höchstens 120 s); der Server verteilt den neuen Wert an alle offenen Chats. */
suspend fun MeshTubeApi.chatSlowMode(streamId: String, seconds: Int): SlowModeResponse =
    client.post<SlowModeBody, SlowModeResponse>("/chat/${enc(streamId)}/mod/slowmode", SlowModeBody(seconds))

suspend fun MeshTubeApi.chatClear(streamId: String): Ok = client.postEmpty("/chat/${enc(streamId)}/mod/clear")
