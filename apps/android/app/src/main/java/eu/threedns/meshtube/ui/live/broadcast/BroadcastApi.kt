package eu.threedns.meshtube.ui.live.broadcast

import eu.threedns.meshtube.data.api.MeshTubeApi
import kotlinx.serialization.Serializable
import java.net.URLEncoder

/*
 * Endpunkte fürs Senden vom Handy, Feld für Feld wie apps/server/src/routes/live.ts (Studio-Routen). Bewusst hier statt
 * in Models.kt/MeshTubeApi.kt: Die gemeinsamen Dateien gehören dem Grundgerüst; das Live-Dashboard (ui/studio/live)
 * hat seine eigenen, ausführlicheren Modelle derselben Routen.
 */

private fun enc(s: String): String = URLEncoder.encode(s, "UTF-8").replace("+", "%20")

/** Ausschnitt aus `GET /live/studio/:channelId` – nur, was die Sende-Seite braucht. */
@Serializable
data class BroadcastStream(
    val id: String,
    val channelId: String,
    val status: String = "offline",
    val title: String = "",
    /** Konto darf streamen (Admin-Freigabe bei „nur ausgewählte“). */
    val canStream: Boolean = false,
    val viewers: Long = 0,
    val startedAt: Long? = null,
    val ingest: BroadcastIngest = BroadcastIngest(),
) {
    val isLive: Boolean get() = status == "live"
}

@Serializable
data class BroadcastIngest(val whipUrl: String = "", val streamPath: String = "")

/** `POST /live/studio/:channelId/publish-ticket` – kurzlebiges Ticket (120 s) fürs WHIP-Senden. */
@Serializable
data class PublishTicketResponse(val token: String, val whipUrl: String = "", val expiresIn: Int = 0)

/** Ausschnitt aus `GET /live/studio/:channelId/stats` (MediaMTX-Sicht: kommt der Stream an, wer schaut zu). */
@Serializable
data class BroadcastServerStats(
    val status: String = "offline",
    val ready: Boolean = false,
    val viewers: Long = 0,
    val startedAt: Long? = null,
    val width: Int? = null,
    val height: Int? = null,
)

suspend fun MeshTubeApi.broadcastStream(channelId: String): BroadcastStream = client.get("/live/studio/${enc(channelId)}")

suspend fun MeshTubeApi.publishTicket(channelId: String): PublishTicketResponse =
    client.postEmpty("/live/studio/${enc(channelId)}/publish-ticket")

suspend fun MeshTubeApi.broadcastStats(channelId: String): BroadcastServerStats = client.get("/live/studio/${enc(channelId)}/stats")

/**
 * Stream SOFORT beenden (`POST /live/studio/:channelId/end`): Der Server trennt den Sender und beendet ohne die
 * Gnadenfrist, in der er sonst ~30 s auf ein Wiederverbinden wartet. Antwort = Studio-Stand des Streams.
 */
suspend fun MeshTubeApi.endBroadcast(channelId: String): BroadcastStream = client.postEmpty("/live/studio/${enc(channelId)}/end")
