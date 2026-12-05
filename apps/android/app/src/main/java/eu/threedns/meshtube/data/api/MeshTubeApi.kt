package eu.threedns.meshtube.data.api

import eu.threedns.meshtube.util.bestEffort
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody
import java.net.URLEncoder

/**
 * Alle Endpunkte, die die App benutzt – eine Funktion je Aufruf, Pfade und Parameter wie im Server
 * (apps/server/src/routes). Bildschirme rufen nur hier auf, nie [ApiClient.request] direkt.
 */
class MeshTubeApi(val client: ApiClient) {
    private fun enc(s: String): String = URLEncoder.encode(s, "UTF-8").replace("+", "%20")

    // ------------------------------------------------------------ Instanz

    suspend fun instanceConfigRaw(): String = client.requestRaw("GET", "/instance/config")
    suspend fun categories(ranked: Boolean = true): List<Category> =
        client.request("GET", "/categories", ListSerializer(Category.serializer()), mapOf("ranked" to ranked))
    suspend fun emotes(): List<Emote> = client.request("GET", "/emotes", ListSerializer(Emote.serializer()))

    // ------------------------------------------------------------ Anmeldung

    suspend fun login(identifier: String, password: String): AuthResponse =
        client.post<LoginBody, AuthResponse>("/auth/login", LoginBody(identifier.trim(), password))
    suspend fun register(body: RegisterBody): AuthResponse = client.post<RegisterBody, AuthResponse>("/auth/register", body)
    suspend fun logout(): Ok = client.postEmpty("/auth/logout")
    suspend fun meRaw(): String = client.requestRaw("GET", "/auth/me")
    suspend fun requestPasswordReset(email: String): PasswordResetResult =
        client.post<EmailBody, PasswordResetResult>("/auth/password-reset/request", EmailBody(email.trim()))
    suspend fun exchangeAppCode(code: String, verifier: String): AuthResponse =
        client.post<AppExchangeBody, AuthResponse>("/auth/app/exchange", AppExchangeBody(code, verifier))
    suspend fun webSession(next: String?): WebSessionLink = client.post<WebSessionBody, WebSessionLink>("/auth/web-session", WebSessionBody(next))

    /** Adresse für den SSO-Start im Browser; [challenge] = base64url(sha256(verifier)). */
    fun oidcLoginUrl(challenge: String): String = client.url("/auth/oidc/login", mapOf("app" to "1", "challenge" to challenge)).toString()

    suspend fun deviceStart(name: String?): DeviceStart = client.post<DeviceStartBody, DeviceStart>("/auth/device", DeviceStartBody(name))

    /** Gerätelogin abfragen: null = noch nicht bestätigt (202), sonst die Sitzung. Abgelehnt/abgelaufen = [ApiException]. */
    suspend fun deviceToken(deviceCode: String): AuthResponse? {
        val text = client.requestRaw("POST", "/auth/device/token", body = client.jsonBody(DeviceTokenBody.serializer(), DeviceTokenBody(deviceCode)))
        // Leere oder HTML-Antwort (Proxy, Captive Portal) = noch nichts da – nie eine ungefangene SerializationException.
        val obj = runCatching { client.json.parseToJsonElement(text) }.getOrNull() as? JsonObject ?: return null
        return if (obj.containsKey("sessionToken")) client.decode(AuthResponse.serializer(), text) else null
    }

    suspend fun deviceLookup(code: String): DeviceLoginInfo = client.get("/auth/device/${enc(code)}")
    suspend fun deviceApprove(code: String): Ok = client.postEmpty("/auth/device/${enc(code)}/approve")
    suspend fun deviceDeny(code: String): Ok = client.postEmpty("/auth/device/${enc(code)}/deny")
    suspend fun castLinkLookup(code: String): CastLinkCode = client.get("/cast/link-codes/${enc(code)}")
    suspend fun castLinkConfirm(code: String): Ok = client.postEmpty("/cast/link-codes/${enc(code)}/confirm")
    /** Fernseher, die dieses Konto steuern darf (eigenes Konto dort angemeldet oder per Code gekoppelt). */
    suspend fun castScreens(): CastScreenList = client.get("/cast/screens")
    /** Kopplung lösen (nur 'linked'). */
    suspend fun castUnlink(screenId: String): Ok = client.delete("/cast/screens/${enc(screenId)}/link")

    // ------------------------------------------------------------ Konto

    suspend fun setDisplayName(name: String): PublicUser = client.patch<DisplayNameBody, PublicUser>("/users/me", DisplayNameBody(name.trim()))
    suspend fun changePassword(current: String, new: String): Ok =
        client.post<PasswordChangeBody, Ok>("/users/me/password", PasswordChangeBody(current, new))
    suspend fun setLocale(locale: String): LocaleResult = client.patch<LocaleBody, LocaleResult>("/users/me/locale", LocaleBody(locale))
    suspend fun setSensitivePrefs(prefs: SensitivePrefs): SensitivePrefsResult =
        client.patch<SensitivePrefs, SensitivePrefsResult>("/users/me/sensitive-prefs", prefs)
    suspend fun uploadAvatar(body: RequestBody): ImageUrl = client.request("POST", "/users/me/avatar", ImageUrl.serializer(), body = body)
    suspend fun resetInterests(): Ok = client.delete("/users/me/interests")
    suspend fun hiddenFeed(): HiddenFeed = client.get("/users/me/hidden-feed")
    suspend fun hideInFeed(kind: String, value: String): HiddenFeed = client.post<HiddenFeedBody, HiddenFeed>("/users/me/hidden-feed", HiddenFeedBody(kind, value))
    suspend fun unhideInFeed(kind: String, value: String): HiddenFeed =
        client.request("DELETE", "/users/me/hidden-feed", HiddenFeed.serializer(), body = client.jsonBody(HiddenFeedBody.serializer(), HiddenFeedBody(kind, value)))
    suspend fun blockedChannels(): List<BlockedChannel> =
        client.request("GET", "/users/me/blocked-channels", ListSerializer(BlockedChannel.serializer()))
    suspend fun blockChannel(body: BlockChannelBody): List<BlockedChannel> =
        client.request("POST", "/users/me/blocked-channels", ListSerializer(BlockedChannel.serializer()), body = client.jsonBody(BlockChannelBody.serializer(), body))
    suspend fun unblockChannel(body: BlockChannelBody): List<BlockedChannel> =
        client.request("DELETE", "/users/me/blocked-channels", ListSerializer(BlockedChannel.serializer()), body = client.jsonBody(BlockChannelBody.serializer(), body))

    // ------------------------------------------------------------ Feeds

    /**
     * GET /videos/feed. [feed]: 'neu' | 'fuer-dich' | 'abos' | 'weiterschauen' (nur angemeldet). Für „Für dich“ und den
     * Shorts-Swipe ([browse]) blättert [page] mit [session]; sonst [cursor] (Zeitstempel).
     */
    suspend fun feed(
        type: String,
        feed: String? = null,
        cursor: Long? = null,
        page: Long? = null,
        session: String? = null,
        limit: Int = 24,
        category: String? = null,
        browse: Boolean = false,
        channel: String? = null,
        channelSort: String? = null,
        channelAnchor: String? = null,
        channelCursor: Long? = null,
        exclude: List<String> = emptyList(),
    ): FeedPage = client.get(
        "/videos/feed",
        mapOf(
            "type" to type, "feed" to feed, "cursor" to cursor, "page" to page, "session" to session, "limit" to limit,
            "category" to category, "browse" to browse, "channel" to channel, "channelSort" to channelSort,
            "channelAnchor" to channelAnchor, "channelCursor" to channelCursor, "exclude" to exclude.takeLast(250),
        ),
    )

    suspend fun homeRemote(limit: Int = 12): ItemsRemoteVideos = client.get("/videos/home-remote", mapOf("limit" to limit))
    suspend fun liveFeed(): LiveFeed = client.get("/live/feed")
    suspend fun engagement(events: List<EngagementEvent>): Ok = client.post<EngagementBody, Ok>("/feed/engagement", EngagementBody(events))

    // ------------------------------------------------------------ Videos

    suspend fun video(id: String): PublicVideo = client.get("/videos/${enc(id)}")
    suspend fun videoStats(id: String): VideoStats = client.get("/videos/${enc(id)}/stats")
    suspend fun related(id: String, filter: String = "alle", tag: String? = null): ItemsVideos =
        client.get("/videos/${enc(id)}/related", mapOf("filter" to filter, "tag" to tag))
    suspend fun nextChannelVideo(handle: String, after: String, type: String = "video", sort: String = "newest"): NextVideo =
        client.get("/channels/${enc(handle)}/videos/next", mapOf("after" to after, "type" to type, "sort" to sort))
    suspend fun captions(id: String): Captions = client.get("/videos/${enc(id)}/captions")
    suspend fun view(id: String): Ok = client.postEmpty("/videos/${enc(id)}/view")
    suspend fun progress(id: String): Progress = client.get("/videos/${enc(id)}/progress")
    suspend fun saveProgress(id: String, position: Double, duration: Double?): Ok =
        client.post<ProgressBody, Ok>("/videos/${enc(id)}/progress", ProgressBody(position, duration))
    suspend fun myReaction(id: String): MyReaction = client.get("/videos/${enc(id)}/reaction")
    suspend fun react(id: String, type: String?): ReactionResult = client.post<ReactionBody, ReactionResult>("/videos/${enc(id)}/reaction", ReactionBody(type))

    // ------------------------------------------------------------ Föderierte Videos

    suspend fun remoteVideo(id: String): RemoteVideo = client.get("/subscriptions/remote-videos/${enc(id)}")
    suspend fun remoteRelated(id: String, filter: String = "alle"): ItemsVideos =
        client.get("/subscriptions/remote-videos/${enc(id)}/related", mapOf("filter" to filter))
    suspend fun remoteView(id: String): Ok = client.postEmpty("/subscriptions/remote-videos/${enc(id)}/view")
    suspend fun remoteMyReaction(id: String): MyReaction = client.get("/subscriptions/remote-videos/${enc(id)}/reaction")
    suspend fun remoteReact(id: String, type: String): RemoteReactionResult =
        client.post<ReactionBody, RemoteReactionResult>("/subscriptions/remote-videos/${enc(id)}/reaction", ReactionBody(type))
    suspend fun reportRemoteMedia(videoId: String) {
        bestEffort { client.requestRaw("POST", "/remote-media/report", body = client.jsonBody(RemoteMediaReport.serializer(), RemoteMediaReport(videoId))) }
    }

    // ------------------------------------------------------------ Kommentare

    suspend fun comments(videoId: String, cursor: Long? = null, limit: Int = 20): CommentPage =
        client.get("/videos/${enc(videoId)}/comments", mapOf("cursor" to cursor, "limit" to limit))
    suspend fun addComment(videoId: String, text: String, parentId: String? = null): Comment =
        client.post<CommentBody, Comment>("/videos/${enc(videoId)}/comments", CommentBody(text, parentId))
    suspend fun editComment(id: String, text: String): Comment = client.patch<CommentEditBody, Comment>("/comments/${enc(id)}", CommentEditBody(text))
    suspend fun deleteComment(id: String): Ok = client.delete("/comments/${enc(id)}")
    suspend fun reactComment(id: String, type: String): ReactionResult =
        client.post<CommentReactionBody, ReactionResult>("/comments/${enc(id)}/reaction", CommentReactionBody(type))
    suspend fun remoteComments(videoId: String): CommentPage = client.get("/subscriptions/remote-videos/${enc(videoId)}/comments")
    suspend fun addRemoteComment(videoId: String, text: String, parentId: String? = null): Comment =
        client.post<CommentBody, Comment>("/subscriptions/remote-videos/${enc(videoId)}/comments", CommentBody(text, parentId))
    suspend fun deleteRemoteComment(videoId: String, commentId: String): Ok =
        client.delete("/subscriptions/remote-videos/${enc(videoId)}/comments/${enc(commentId)}")

    // ------------------------------------------------------------ Kanäle und Abos

    suspend fun channel(handle: String): PublicChannel = client.get("/channels/${enc(handle.removePrefix("@"))}")
    suspend fun channelVideos(handle: String, type: String = "video", sort: String = "newest", cursor: Long? = null, limit: Int = 24): FeedPage =
        client.get("/channels/${enc(handle.removePrefix("@"))}/videos", mapOf("type" to type, "sort" to sort, "cursor" to cursor, "limit" to limit))
    suspend fun myChannels(): List<PublicChannel> = client.request("GET", "/channels/mine", ListSerializer(PublicChannel.serializer()))
    suspend fun subscriptionStatus(channelId: String): SubscriptionStatus = client.get("/subscriptions/status/${enc(channelId)}")
    suspend fun subscribe(channelId: String): SubscribeResult = client.postEmpty("/subscriptions/channel/${enc(channelId)}")
    suspend fun unsubscribe(channelId: String): SubscribeResult = client.delete("/subscriptions/channel/${enc(channelId)}")
    suspend fun setNotifyLevel(channelId: String, level: String): SubscribeResult =
        client.patch<NotifyLevelBody, SubscribeResult>("/subscriptions/channel/${enc(channelId)}", NotifyLevelBody(level))
    suspend fun subscriptions(): List<Subscription> = client.request("GET", "/subscriptions", ListSerializer(Subscription.serializer()))
    suspend fun subscriptionFeed(): SubscriptionFeed = client.get("/subscriptions/feed")
    suspend fun subscribeRemote(handle: String): JsonObject = client.post<RemoteSubscribeBody, JsonObject>("/subscriptions/remote", RemoteSubscribeBody(handle.trim()))
    suspend fun unsubscribeRemote(id: String): Ok = client.delete("/subscriptions/remote/${enc(id)}")
    suspend fun remoteChannel(id: String): RemoteChannel = client.get("/subscriptions/remote-channels/${enc(id)}")
    suspend fun remoteChannelVideos(id: String, type: String = "video", cursor: Long? = null): CursorPage<RemoteVideo> =
        client.request(
            "GET",
            "/subscriptions/remote-channels/${enc(id)}/videos",
            CursorPage.serializer(RemoteVideo.serializer()),
            mapOf("type" to type, "cursor" to cursor),
        )

    /** Abo-Feed zerlegt: lokale und föderierte Einträge als [PublicVideo] (föderiert mit `remote = true`). */
    fun decodeFeedItem(item: SubscriptionFeedItem): PublicVideo? = runCatching {
        if (item.remote) client.json.decodeFromJsonElement(RemoteVideo.serializer(), item.video).toPublic()
        else client.json.decodeFromJsonElement(PublicVideo.serializer(), item.video)
    }.getOrNull()

    // ------------------------------------------------------------ Suche und Tags

    suspend fun search(
        q: String,
        type: String? = null,
        duration: String? = null,
        date: String? = null,
        sort: String? = null,
        category: String? = null,
    ): SearchResult = client.get("/search", mapOf("q" to q, "type" to type, "duration" to duration, "date" to date, "sort" to sort, "category" to category))
    suspend fun searchSuggest(q: String): SearchSuggest = client.get("/search/suggest", mapOf("q" to q.ifBlank { null }))
    suspend fun tagSuggest(q: String): List<String> = client.request("GET", "/tags/suggest", ListSerializer(String.serializer()), mapOf("q" to q))
    suspend fun tagVideos(name: String, type: String = "video", cursor: Long? = null, limit: Int = 24): FeedPage =
        client.get("/tags/${enc(name)}/videos", mapOf("type" to type, "cursor" to cursor, "limit" to limit))

    // ------------------------------------------------------------ Bibliothek

    suspend fun history(): History = client.get("/history")
    suspend fun clearHistory(): Ok = client.delete("/history")
    suspend fun removeFromHistory(videoId: String): Ok = client.delete("/history/${enc(videoId)}")
    suspend fun watchLater(): PlaylistEntries = client.get("/playlists/watch-later")
    suspend fun addWatchLater(videoId: String, remote: Boolean = false): Ok =
        client.post<PlaylistAddBody, Ok>("/playlists/watch-later/videos", PlaylistAddBody(videoId, if (remote) "remote" else "local"))
    suspend fun removeWatchLater(videoId: String): Ok = client.delete("/playlists/watch-later/videos/${enc(videoId)}")
    suspend fun myPlaylists(videoId: String? = null): List<Playlist> =
        client.request("GET", "/playlists/mine", ListSerializer(Playlist.serializer()), mapOf("videoId" to videoId))
    suspend fun createPlaylist(title: String, visibility: String = "private", description: String? = null): Playlist =
        client.post<PlaylistCreateBody, Playlist>("/playlists", PlaylistCreateBody(title.trim(), description, visibility))
    suspend fun playlist(id: String): PlaylistDetail = client.get("/playlists/${enc(id)}")
    suspend fun updatePlaylist(id: String, body: PlaylistPatchBody): Playlist = client.patch<PlaylistPatchBody, Playlist>("/playlists/${enc(id)}", body)
    suspend fun deletePlaylist(id: String): Ok = client.delete("/playlists/${enc(id)}")
    suspend fun addToPlaylist(id: String, videoId: String, remote: Boolean = false): Ok =
        client.post<PlaylistAddBody, Ok>("/playlists/${enc(id)}/videos", PlaylistAddBody(videoId, if (remote) "remote" else "local"))
    suspend fun removeFromPlaylist(id: String, videoId: String): Ok = client.delete("/playlists/${enc(id)}/videos/${enc(videoId)}")

    // ------------------------------------------------------------ Benachrichtigungen

    suspend fun notifications(cursor: Long? = null, limit: Int = 20): NotificationPage =
        client.get("/notifications", mapOf("cursor" to cursor, "limit" to limit))
    suspend fun unreadCount(): UnreadCount = client.get("/notifications/unread-count")
    suspend fun markRead(id: String): Ok = client.postEmpty("/notifications/${enc(id)}/read")
    suspend fun markAllRead(): Ok = client.postEmpty("/notifications/read-all")
    suspend fun deleteNotification(id: String): Ok = client.delete("/notifications/${enc(id)}")
    suspend fun deleteAllNotifications(): Ok = client.delete("/notifications")
    suspend fun notificationPrefs(): NotificationPrefs = client.get("/notifications/prefs")
    suspend fun setNotificationPrefs(prefs: NotificationPrefs): NotificationPrefs =
        client.patch<NotificationPrefs, NotificationPrefs>("/notifications/prefs", prefs)

    suspend fun registerPush(kind: String, endpoint: String): Ok =
        client.post<PushSubscriptionBody, Ok>("/push/subscriptions", PushSubscriptionBody(kind, endpoint))
    suspend fun pushStatus(endpoint: String): PushStatus = client.get("/push/subscriptions/status", mapOf("endpoint" to endpoint))
    suspend fun unregisterPush(endpoint: String): Ok =
        client.request("DELETE", "/push/subscriptions", Ok.serializer(), body = client.jsonBody(PushEndpointBody.serializer(), PushEndpointBody(endpoint)))

    // ------------------------------------------------------------ Upload

    suspend fun quota(): Quota = client.get("/videos/quota")
    suspend fun createVideo(body: CreateVideoBody): PublicVideo = client.post<CreateVideoBody, PublicVideo>("/videos", body)
    suspend fun updateVideo(id: String, body: UpdateVideoBody): PublicVideo = client.patch<UpdateVideoBody, PublicVideo>("/videos/${enc(id)}", body)
    suspend fun deleteVideo(id: String): Ok = client.delete("/videos/${enc(id)}")
    suspend fun transcodeProgress(id: String): TranscodeProgress = client.get("/videos/${enc(id)}/transcode-progress")
    suspend fun importVideo(channelId: String, url: String): PublicVideo = client.post<ImportBody, PublicVideo>("/videos/import", ImportBody(channelId, url.trim()))

    /** Video melden (nur lokale; zweimal offen → 409 ALREADY_REPORTED). */
    suspend fun reportVideo(id: String, body: ReportBody): Ok = client.post<ReportBody, Ok>("/videos/${enc(id)}/report", body)

    // ------------------------------------------------------------ Watch Party

    suspend fun createParty(body: CreatePartyBody): PartyInfo = client.post<CreatePartyBody, PartyEnvelope>("/parties", body).party
    suspend fun partyPreview(code: String): PartyPreview = client.get<PartyPreviewEnvelope>("/parties/code/${enc(code)}").party
    suspend fun joinParty(code: String): PartyInfo = client.postEmpty<PartyEnvelope>("/parties/join/${enc(code)}").party
    /** Stand einer Party (nur Mitglieder; beendet → 410, weg → 404). */
    suspend fun party(id: String): PartyInfo = client.get<PartyEnvelope>("/parties/${enc(id)}").party
    suspend fun setPartyControlMode(id: String, mode: String): Ok =
        client.patch<PartyControlModeBody, Ok>("/parties/${enc(id)}", PartyControlModeBody(mode))
    suspend fun leaveParty(id: String): Ok = client.postEmpty("/parties/${enc(id)}/leave")
    suspend fun endParty(id: String): Ok = client.delete("/parties/${enc(id)}")

    // ------------------------------------------------------------ Live

    suspend fun live(handle: String, ticket: String? = null): LiveStream = client.get("/live/${enc(handle.removePrefix("@"))}", mapOf("ticket" to ticket))
    suspend fun liveStatus(handle: String, ticket: String? = null): LiveStatus =
        client.get("/live/${enc(handle.removePrefix("@"))}/status", mapOf("ticket" to ticket))
    suspend fun unlockLive(handle: String, password: String): LiveStream =
        client.post<UnlockBody, LiveStream>("/live/${enc(handle.removePrefix("@"))}/unlock", UnlockBody(password))

    companion object {
        val IMAGE_WEBP = "image/webp".toMediaType()
        val IMAGE_JPEG = "image/jpeg".toMediaType()
    }
}

@kotlinx.serialization.Serializable
data class RemoteMediaReport(val videoId: String)
