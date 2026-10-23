package eu.threedns.meshtube.ui.studio.channels

import eu.threedns.meshtube.data.api.ImageUrl
import eu.threedns.meshtube.data.api.MeshTubeApi
import eu.threedns.meshtube.data.api.Ok
import eu.threedns.meshtube.data.api.PublicChannel
import eu.threedns.meshtube.data.api.VideoChannelRef
import kotlinx.serialization.Serializable
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import java.net.URLEncoder

/*
 * Endpunkte und Modelle des Studio-Bereichs „Kanäle“ (Kanäle, Abonnenten, Zusammenarbeit) – als Erweiterungen von
 * MeshTubeApi, damit die gemeinsame Datei unangetastet bleibt. Vorbild: apps/server/src/routes/channels.ts,
 * collaborations.ts, live.ts (Mit-Streamer) und videos.ts (Kanal-Import).
 *
 * Request-Bodies gehen über ApiBodyJson: Felder mit Standardwert fallen weg, wenn sie ihn haben. Deshalb tragen
 * Pflichtfelder hier KEINEN Standardwert (sonst verschwände etwa `platform = "other"` aus dem Body und der Server
 * lehnte den Link ab), optionale dagegen `= null` (Zod `.optional()` nimmt kein `null`).
 */

private fun enc(s: String): String = URLEncoder.encode(s, "UTF-8").replace("+", "%20")

// ---------------------------------------------------------------- Kanäle

/** Link eines Kanals für PATCH/POST – [label] nur bei `other` (sonst weglassen, nicht `null` schicken). */
@Serializable
data class ChannelLinkBody(val platform: String, val url: String, val label: String? = null)

@Serializable
data class ChannelCreateBody(
    val name: String,
    val description: String,
    /** null = der Server leitet es aus dem Namen ab. */
    val handle: String? = null,
)

/** Teil-Update: nur gesetzte Felder gehen raus. */
@Serializable
data class ChannelPatchBody(
    val name: String? = null,
    val handle: String? = null,
    val description: String? = null,
    val links: List<ChannelLinkBody>? = null,
    /** public | registered | private | circle */
    val audience: String? = null,
)

/** Antwort von `GET /channels/handle-available`: [reason] = `invalid` | `taken` | null. */
@Serializable
data class HandleAvailability(val available: Boolean = false, val reason: String? = null)

@Serializable
data class HandleBody(val handle: String)

@Serializable
data class UserIdBody(val userId: String)

/** Mitglied des Nutzer-Kreises (Kanal-Sichtbarkeit `circle`) bzw. Suchtreffer dafür. */
@Serializable
data class AudienceMember(val id: String, val displayName: String, val email: String = "", val avatarUrl: String? = null)

/** Bearbeiter eines geteilten Kanals. */
@Serializable
data class ChannelEditorEntry(val userId: String, val displayName: String, val avatarUrl: String? = null, val since: Long = 0)

@Serializable
data class RefederateResult(val delivered: Int = 0, val videos: Int = 0, val totalVideos: Int = 0)

/** Kanal-Synchronisation (fortlaufender Import einer Quelle). */
@Serializable
data class ChannelSyncConfig(
    val channelId: String = "",
    val sourceUrl: String = "",
    /** ytdlp | mastodon – erkennt der Server selbst. */
    val source: String = "ytdlp",
    val enabled: Boolean = true,
    val syncMetadata: Boolean = true,
    val intervalMinutes: Int = 60,
    val syncSince: Long? = null,
    /** all | videos | shorts */
    val contentKind: String = "all",
    /** 0 = unbegrenzt */
    val maxVideos: Int = 0,
    val lastSyncedAt: Long? = null,
    val lastError: String? = null,
    val lastVideosQueued: Int = 0,
)

/** PUT /channels/:id/sync – alles ausdrücklich (auch `syncSince: null` = kein Startdatum). */
@Serializable
data class ChannelSyncBody(
    val url: String,
    val enabled: Boolean,
    val syncMetadata: Boolean,
    val intervalMinutes: Int,
    val syncSince: Long?,
    val contentKind: String,
    val maxVideos: Int,
)

/** „Jetzt synchronisieren“: queued | busy | gone. */
@Serializable
data class SyncRunResult(val result: String = "queued")

// ---------------------------------------------------------------- Kanal-Import

@Serializable
data class ChannelImportBody(val url: String, val maxVideos: Int, val keepInSync: Boolean, val contentKind: String)

@Serializable
data class ChannelImportStarted(val id: String = "", val status: String = "pending")

@Serializable
data class ChannelMini(val id: String, val handle: String = "", val name: String = "")

/** Ein Kanal-Import (Studio): pending | processing | done | failed. */
@Serializable
data class ChannelImportJob(
    val id: String,
    val sourceUrl: String = "",
    val status: String = "pending",
    val contentKind: String = "all",
    val error: String? = null,
    val videosTotal: Int? = null,
    val videosQueued: Int? = null,
    val createdAt: Long = 0,
    val channel: ChannelMini? = null,
) {
    val open: Boolean get() = status == "pending" || status == "processing"
}

// ---------------------------------------------------------------- Abonnenten

/** Abonnent eines eigenen Kanals: `local` (Konto hier) oder `remote` (folgt per ActivityPub). */
@Serializable
data class StudioSubscriber(
    val id: String,
    val kind: String = "local",
    val name: String = "",
    /** lokal „@handle“ (Standard-Kanal des Abonnenten), föderiert „name@domain“. */
    val handle: String? = null,
    val avatarUrl: String? = null,
    /** lokal `/channel/@handle`, föderiert die Profil-URL der fremden Instanz. */
    val profileUrl: String? = null,
    val domain: String? = null,
    val channel: ChannelMini,
    val subscribedAt: Long = 0,
) {
    val remote: Boolean get() = kind == "remote"
}

@Serializable
data class StudioSubscriberList(val items: List<StudioSubscriber> = emptyList(), val nextCursor: Long? = null, val total: Long = 0)

// ---------------------------------------------------------------- Zusammenarbeit

/** Offene Einladung als Mit-Produzent eines Videos. */
@Serializable
data class CollabInvite(
    val videoId: String,
    val videoTitle: String = "",
    val thumbnailUrl: String? = null,
    val ownerChannel: VideoChannelRef,
    val invitedChannel: VideoChannelRef,
    val createdAt: Long = 0,
)

/** Offene Einladung zum gemeinsamen Streamen. */
@Serializable
data class LiveCollabInvite(
    val streamId: String,
    val streamTitle: String = "",
    val ownerChannel: VideoChannelRef,
    val invitedChannel: VideoChannelRef,
    val createdAt: Long = 0,
)

/** Mit-Streamer eines eigenen Kanals: pending (wartet auf Zusage) | accepted. */
@Serializable
data class LiveCollaborator(val channel: VideoChannelRef, val status: String = "pending", val createdAt: Long = 0)

@Serializable
data class AcceptBody(val accept: Boolean)

@Serializable
data class LiveRespondBody(val channelId: String, val accept: Boolean)

// ================================================================ Aufrufe

suspend fun MeshTubeApi.channelById(id: String): PublicChannel = client.get("/channels/by-id/${enc(id)}")

suspend fun MeshTubeApi.createChannel(body: ChannelCreateBody): PublicChannel =
    client.post<ChannelCreateBody, PublicChannel>("/channels", body)

suspend fun MeshTubeApi.patchChannel(id: String, body: ChannelPatchBody): PublicChannel =
    client.patch<ChannelPatchBody, PublicChannel>("/channels/${enc(id)}", body)

suspend fun MeshTubeApi.deleteChannel(id: String): Ok = client.delete("/channels/${enc(id)}")

suspend fun MeshTubeApi.handleAvailable(handle: String, exclude: String?): HandleAvailability =
    client.get("/channels/handle-available", mapOf("handle" to handle, "exclude" to exclude))

/** Avatar oder Banner hochladen ([kind] = avatar | banner); der Server re-encodiert zu WebP in fester Größe. */
suspend fun MeshTubeApi.uploadChannelImage(id: String, kind: String, jpeg: ByteArray): ImageUrl =
    client.request("POST", "/channels/${enc(id)}/$kind", ImageUrl.serializer(), body = jpeg.toRequestBody("image/jpeg".toMediaType()))

suspend fun MeshTubeApi.refederateChannel(id: String): RefederateResult = client.postEmpty("/channels/${enc(id)}/federate")

suspend fun MeshTubeApi.transferChannel(id: String, handle: String): Ok =
    client.post<HandleBody, Ok>("/channels/${enc(id)}/transfer", HandleBody(handle))

suspend fun MeshTubeApi.channelEditors(id: String): List<ChannelEditorEntry> = client.get("/channels/${enc(id)}/editors")

suspend fun MeshTubeApi.addChannelEditor(id: String, handle: String): List<ChannelEditorEntry> =
    client.post<HandleBody, List<ChannelEditorEntry>>("/channels/${enc(id)}/editors", HandleBody(handle))

suspend fun MeshTubeApi.removeChannelEditor(id: String, userId: String): Ok = client.delete("/channels/${enc(id)}/editors/${enc(userId)}")

suspend fun MeshTubeApi.audienceMembers(id: String): List<AudienceMember> = client.get("/channels/${enc(id)}/audience-members")

suspend fun MeshTubeApi.searchAudienceUsers(id: String, q: String): List<AudienceMember> =
    client.get("/channels/${enc(id)}/audience-members/search", mapOf("q" to q))

suspend fun MeshTubeApi.addAudienceMember(id: String, userId: String): List<AudienceMember> =
    client.post<UserIdBody, List<AudienceMember>>("/channels/${enc(id)}/audience-members", UserIdBody(userId))

suspend fun MeshTubeApi.removeAudienceMember(id: String, userId: String): Ok =
    client.delete("/channels/${enc(id)}/audience-members/${enc(userId)}")

/** null = für den Kanal ist keine Synchronisation eingerichtet. */
suspend fun MeshTubeApi.channelSync(id: String): ChannelSyncConfig? = client.get("/channels/${enc(id)}/sync")

suspend fun MeshTubeApi.saveChannelSync(id: String, body: ChannelSyncBody): ChannelSyncConfig =
    client.put<ChannelSyncBody, ChannelSyncConfig>("/channels/${enc(id)}/sync", body)

suspend fun MeshTubeApi.deleteChannelSync(id: String): Ok = client.delete("/channels/${enc(id)}/sync")

suspend fun MeshTubeApi.runChannelSync(id: String): SyncRunResult = client.postEmpty("/channels/${enc(id)}/sync/run")

suspend fun MeshTubeApi.startChannelImport(body: ChannelImportBody): ChannelImportStarted =
    client.post<ChannelImportBody, ChannelImportStarted>("/channels/import", body)

suspend fun MeshTubeApi.myChannelImports(): List<ChannelImportJob> = client.get("/channels/import/mine")

suspend fun MeshTubeApi.studioSubscribers(q: String?, channelId: String?, cursor: Long?): StudioSubscriberList =
    client.get("/channels/subscribers", mapOf("q" to q?.ifBlank { null }, "channelId" to channelId, "cursor" to cursor))

suspend fun MeshTubeApi.collabInvites(): List<CollabInvite> = client.get("/collaborations/invites")

suspend fun MeshTubeApi.respondCollab(videoId: String, channelId: String, accept: Boolean): Ok =
    client.post<AcceptBody, Ok>("/videos/${enc(videoId)}/collaborators/${enc(channelId)}/respond", AcceptBody(accept))

suspend fun MeshTubeApi.liveCollabInvites(): List<LiveCollabInvite> = client.get("/live/collab-invites")

suspend fun MeshTubeApi.respondLiveCollab(streamId: String, channelId: String, accept: Boolean): Ok =
    client.post<LiveRespondBody, Ok>("/live/collab-invites/${enc(streamId)}", LiveRespondBody(channelId, accept))

suspend fun MeshTubeApi.liveCollaborators(channelId: String): List<LiveCollaborator> =
    client.get("/live/studio/${enc(channelId)}/collaborators")

suspend fun MeshTubeApi.inviteLiveCollaborator(channelId: String, handle: String): List<LiveCollaborator> =
    client.post<HandleBody, List<LiveCollaborator>>("/live/studio/${enc(channelId)}/collaborators", HandleBody(handle))

suspend fun MeshTubeApi.removeLiveCollaborator(channelId: String, collabChannelId: String): Ok =
    client.delete("/live/studio/${enc(channelId)}/collaborators/${enc(collabChannelId)}")
