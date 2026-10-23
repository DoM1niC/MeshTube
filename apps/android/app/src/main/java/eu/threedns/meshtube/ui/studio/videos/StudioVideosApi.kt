package eu.threedns.meshtube.ui.studio.videos

import eu.threedns.meshtube.data.api.ApiClient
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.ImageUrl
import eu.threedns.meshtube.data.api.MeshTubeApi
import eu.threedns.meshtube.data.api.Ok
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.data.api.VideoChannelRef
import eu.threedns.meshtube.data.api.await
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonObject
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.net.URLEncoder

/*
 * Endpunkte und Modelle des Studio-Bereichs „Videos“ (apps/server/src/routes/videos.ts, collaborations.ts) – als
 * Erweiterungen von MeshTubeApi, damit die gemeinsame Datei unberührt bleibt.
 */

private fun enc(s: String): String = URLEncoder.encode(s, "UTF-8").replace("+", "%20")

private val TEXT_PLAIN = "text/plain; charset=utf-8".toMediaType()

/** GET /videos/mine – Offset-Blättern: [nextCursor] ist der Offset der nächsten Seite (null = Ende). */
@Serializable
data class StudioVideoPage(val items: List<PublicVideo> = emptyList(), val nextCursor: Long? = null)

/** Laufende bzw. fehlgeschlagene Transkription (Whisper auf dem Runner); [status]: pending | processing | failed. */
@Serializable
data class CaptionJob(val lang: String, val status: String, val progress: Double = 0.0) {
    val active: Boolean get() = status == "pending" || status == "processing"
}

@Serializable
data class CaptionJobs(val items: List<CaptionJob> = emptyList())

/** Mitglied des Nutzer-Kreises eines Videos (bzw. Treffer der Nutzersuche dafür). */
@Serializable
data class AudienceMember(val id: String, val displayName: String, val email: String = "", val avatarUrl: String? = null)

/** Mit-Produzent (Collab): eingeladener Kanal, 'pending' bis er zusagt, dann 'accepted'. */
@Serializable
data class VideoCollaborator(val channel: VideoChannelRef, val status: String = "pending", val createdAt: Long = 0) {
    val accepted: Boolean get() = status == "accepted"
}

@Serializable
private data class CollaboratorInviteBody(val handle: String)

@Serializable
private data class AudienceAddBody(val userId: String)

@Serializable
private data class CaptionAutoBody(val lang: String)

/** Studio-Liste: alle eigenen Videos außer Upload-Entwürfen. [sort]: createdAt | title | status | visibility. */
suspend fun MeshTubeApi.myVideos(
    cursor: Long?,
    sort: String,
    dir: String,
    query: String?,
    channelId: String?,
    type: String?,
): StudioVideoPage = client.get(
    "/videos/mine",
    mapOf("cursor" to cursor, "sort" to sort, "dir" to dir, "q" to query?.trim()?.ifEmpty { null }, "channel" to channelId, "type" to type),
)

/**
 * PATCH /videos/:id mit genau den Feldern aus [fields]. Als JsonObject statt Datenklasse: Ein `null` heißt hier
 * „zurücksetzen“ (keine Kategorie, nicht sensibel) und muss mitgehen, ein fehlendes Feld heißt „nicht ändern“.
 */
suspend fun MeshTubeApi.patchVideo(id: String, fields: JsonObject): PublicVideo =
    client.request("PATCH", "/videos/${enc(id)}", PublicVideo.serializer(), body = fields.toString().toRequestBody(ApiClient.JSON))

/** Eigenes Vorschaubild (roher Bild-Body); der Server rechnet es auf 1280×720 bzw. 720×1280 WebP um. */
suspend fun MeshTubeApi.uploadThumbnail(id: String, bytes: ByteArray, type: MediaType): ImageUrl =
    client.request("POST", "/videos/${enc(id)}/thumbnail", ImageUrl.serializer(), body = bytes.toRequestBody(type))

// ---------------------------------------------------------------- Untertitel

suspend fun MeshTubeApi.captionJobs(id: String): CaptionJobs = client.get("/videos/${enc(id)}/captions/jobs")

/** Spur hochladen bzw. ersetzen – WebVTT oder SRT als Text (der Server wandelt SRT um). */
suspend fun MeshTubeApi.uploadCaption(id: String, lang: String, text: String) {
    client.requestRaw("PUT", "/videos/${enc(id)}/captions/${enc(lang)}", body = text.toRequestBody(TEXT_PLAIN))
}

suspend fun MeshTubeApi.autoCaption(id: String, lang: String) {
    client.requestRaw("POST", "/videos/${enc(id)}/captions/auto", body = client.jsonBody(CaptionAutoBody.serializer(), CaptionAutoBody(lang)))
}

suspend fun MeshTubeApi.deleteCaption(id: String, lang: String): Ok = client.delete("/videos/${enc(id)}/captions/${enc(lang)}")

// ---------------------------------------------------------------- Nutzer-Kreis (visibility = circle)

suspend fun MeshTubeApi.audienceMembers(id: String): List<AudienceMember> =
    client.request("GET", "/videos/${enc(id)}/audience-members", ListSerializer(AudienceMember.serializer()))

suspend fun MeshTubeApi.searchAudience(id: String, query: String): List<AudienceMember> =
    client.request("GET", "/videos/${enc(id)}/audience-members/search", ListSerializer(AudienceMember.serializer()), mapOf("q" to query))

/** Fügt hinzu und liefert die neue Liste. */
suspend fun MeshTubeApi.addAudienceMember(id: String, userId: String): List<AudienceMember> = client.request(
    "POST",
    "/videos/${enc(id)}/audience-members",
    ListSerializer(AudienceMember.serializer()),
    body = client.jsonBody(AudienceAddBody.serializer(), AudienceAddBody(userId)),
)

suspend fun MeshTubeApi.removeAudienceMember(id: String, userId: String): Ok =
    client.delete("/videos/${enc(id)}/audience-members/${enc(userId)}")

// ---------------------------------------------------------------- Mit-Produzenten

suspend fun MeshTubeApi.videoCollaborators(id: String): List<VideoCollaborator> =
    client.request("GET", "/videos/${enc(id)}/collaborators", ListSerializer(VideoCollaborator.serializer()))

suspend fun MeshTubeApi.inviteCollaborator(id: String, handle: String): Ok =
    client.post<CollaboratorInviteBody, Ok>("/videos/${enc(id)}/collaborators", CollaboratorInviteBody(handle.trim().removePrefix("@")))

suspend fun MeshTubeApi.removeCollaborator(id: String, channelId: String): Ok =
    client.delete("/videos/${enc(id)}/collaborators/${enc(channelId)}")

// ---------------------------------------------------------------- Dateien

/**
 * Bild der Instanz als Bytes laden (erzeugte Vorschaubilder, um eines davon als eigenes zu setzen). Über den
 * gemeinsamen Client: Der Bearer geht nur an die eigene Instanz bzw. ihre Medien-Domain.
 */
suspend fun ApiClient.fetchBytes(url: String): ByteArray {
    val response = try {
        http.newCall(Request.Builder().url(url).build()).await()
    } catch (e: IOException) {
        throw ApiException(0, "NETWORK", e.message ?: "")
    }
    return withContext(Dispatchers.IO) {
        response.use { r ->
            if (!r.isSuccessful) throw ApiException(r.code, "HTTP_${r.code}", "HTTP ${r.code}")
            r.body.bytes()
        }
    }
}

/**
 * Dateiname des Originals für den Download (Content-Disposition einer HEAD-Anfrage, `filename*` bevorzugt) – der
 * Server baut ihn aus Titel und echter Endung; ohne Antwort null.
 */
suspend fun ApiClient.downloadFileName(url: String): String? {
    val response = runCatching { http.newCall(Request.Builder().url(url).head().build()).await() }.getOrNull() ?: return null
    return response.use { r ->
        if (!r.isSuccessful) return null
        val header = r.header("Content-Disposition") ?: return null
        val extended = Regex("filename\\*=UTF-8''([^;]+)", RegexOption.IGNORE_CASE).find(header)?.groupValues?.get(1)
        val plain = Regex("filename=\"([^\"]+)\"", RegexOption.IGNORE_CASE).find(header)?.groupValues?.get(1)
        (extended?.let { runCatching { java.net.URLDecoder.decode(it, "UTF-8") }.getOrNull() } ?: plain)
            ?.replace(Regex("[\\\\/:*?\"<>|]"), "")
            ?.trim()
            ?.ifEmpty { null }
    }
}

/**
 * Änderungen aus dem Video-Editor an die Studio-Liste melden (gleicher Prozess, beide Bildschirme können gleichzeitig
 * im Stapel liegen): Sonst stünde nach „Speichern“ und „Zurück“ der alte Titel in der Liste, bis man neu lädt.
 */
object StudioVideoEvents {
    private val _updated = MutableSharedFlow<PublicVideo>(extraBufferCapacity = 8)
    private val _deleted = MutableSharedFlow<String>(extraBufferCapacity = 8)

    val updated: SharedFlow<PublicVideo> = _updated.asSharedFlow()
    val deleted: SharedFlow<String> = _deleted.asSharedFlow()

    fun videoUpdated(video: PublicVideo) {
        _updated.tryEmit(video)
    }

    fun videoDeleted(id: String) {
        _deleted.tryEmit(id)
    }
}

/** Status, in dem der Runner noch arbeitet (Fortschritt abfragen). */
val PublicVideo.inProgress: Boolean get() = status == "queued" || status == "processing"

/** Für später geplant (bis dahin wie privat). */
fun PublicVideo.scheduled(now: Long = System.currentTimeMillis()): Boolean = publishedAt.let { it != null && it > now }
