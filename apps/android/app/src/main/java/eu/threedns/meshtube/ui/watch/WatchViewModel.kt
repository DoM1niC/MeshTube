package eu.threedns.meshtube.ui.watch

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.net.toUri
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.navigation3.runtime.NavKey
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.Caption
import eu.threedns.meshtube.data.api.Chapter
import eu.threedns.meshtube.data.api.Comment
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.data.api.RemoteChannel
import eu.threedns.meshtube.data.api.RemoteVideo
import eu.threedns.meshtube.player.PlaybackItem
import eu.threedns.meshtube.player.videoPlaybackItem
import eu.threedns.meshtube.ui.cast.castRefOf
import eu.threedns.meshtube.ui.nav.Watch
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Eine Liste, aus der das Video gestartet wurde (Playlist oder „Später ansehen“). */
data class WatchList(val id: String, val title: String?, val items: List<PublicVideo>)

/** „Als Nächstes“: das Video und die verbleibenden Sekunden des Countdowns. */
data class UpNextCountdown(val video: PublicVideo, val seconds: Int)

/**
 * Zustand der Watch-Seite: Video (lokal oder föderiert), Reaktion, Kanal, Empfehlungen, Liste, Kommentar-Vorschau
 * und das Weiterspielen.
 *
 * Autoplay hängt bewusst HIER und nicht in der Oberfläche: Läuft die App im Hintergrund (Bildschirm aus,
 * Hintergrundwiedergabe), wird nichts gezeichnet – das Ende-Ereignis des Players kommt trotzdem an, und das nächste
 * Video startet sofort (ohne Countdown, den ohnehin niemand sieht). Die Seite zieht die Navigation nach, sobald sie
 * wieder zu sehen ist ([pendingNav]). Bis dahin verfolgt [playingId], was aus dieser Seite heraus gerade läuft.
 */
class WatchViewModel(private val container: AppContainer, val route: Watch) : ViewModel() {
    sealed interface Load {
        data object Loading : Load
        data object NotFound : Load
        data class Failed(val error: Throwable) : Load
        data object Ready : Load
    }

    private val api get() = container.api
    private val player get() = container.player
    private val party get() = container.party
    private val cast get() = container.cast
    private val kind = if (route.remote) PlaybackItem.Kind.REMOTE else PlaybackItem.Kind.VIDEO

    /** Watch Party: Stand der Videowechsel beim Öffnen – nur spätere lassen die Seite umziehen ([PartyManager.pendingMove]). */
    val partySince: Long = container.party.moveMark()

    var load by mutableStateOf<Load>(Load.Loading)
        private set
    var video by mutableStateOf<PublicVideo?>(null)
        private set

    /** Föderiert: das Original (Quelle, Domain, Kapitel). */
    var remote by mutableStateOf<RemoteVideo?>(null)
        private set
    var chapters by mutableStateOf<List<Chapter>>(emptyList())
        private set

    var likes by mutableLongStateOf(0)
        private set
    var dislikes by mutableLongStateOf(0)
        private set
    var myReaction by mutableStateOf<String?>(null)
        private set
    private var reactionBusy = false

    var subscriberCount by mutableStateOf<Long?>(null)
        private set

    /** Föderierter Kanal (Folgen-Knopf); null = unbekannt bzw. lokal. */
    var remoteChannel by mutableStateOf<RemoteChannel?>(null)
        private set
    var remoteFollowBusy by mutableStateOf(false)
        private set

    var relatedFilter by mutableStateOf("alle")
        private set
    var related by mutableStateOf<List<PublicVideo>>(emptyList())
        private set
    var relatedLoading by mutableStateOf(false)
        private set
    var relatedError by mutableStateOf<Throwable?>(null)
        private set

    var list by mutableStateOf<WatchList?>(null)
        private set
    var listLeft by mutableStateOf(false)
        private set

    /** Was nach diesem Video käme (⏭, Countdown). */
    var upNext by mutableStateOf<PublicVideo?>(null)
        private set
    var countdown by mutableStateOf<UpNextCountdown?>(null)
        private set
    private var countdownJob: Job? = null

    var commentsTotal by mutableLongStateOf(0)
        private set
    var firstComment by mutableStateOf<Comment?>(null)
        private set

    /** Ziel, auf das die Seite umschalten soll, sobald sie zu sehen ist (Autoplay, ⏭/⏮). */
    var pendingNav by mutableStateOf<NavKey?>(null)
        private set

    /**
     * Kommentare offen: dann kein automatisches Weiterspielen mitten im Schreiben (wie im Web). Aus einer
     * Benachrichtigung (`openComments`/`commentId`) gleich offen.
     */
    var commentsOpen by mutableStateOf(route.openComments || route.commentId != null)

    /** Hervorzuhebender Kommentar – nur beim ersten Öffnen. */
    var highlightComment by mutableStateOf(route.commentId)

    /** Warnschirm für sensible Inhalte bestätigt („Trotzdem ansehen“). */
    var sensitiveConfirmed by mutableStateOf(false)

    /** Zählt hoch, wenn die Kommentar-Vorschau neu geladen werden soll. */
    var commentsVersion by mutableIntStateOf(0)
        private set

    private var playingId: String = route.videoId
    private var startApplied = false
    private var startJob: Job? = null

    /** Einmal je Seite: Watch Party mitnehmen (per Link geöffnet – „Zurück“ zu dieser Seite schickt nichts mehr). */
    private var partyAnnounced = false

    /**
     * Die Seite wurde schon geöffnet (abgespielt bzw. an den Fernseher geschickt). Mit einem Fernseher verbunden, startet
     * nur das ERSTE Öffnen das Video dort (wie im Web: Link ja, „Zurück“ nein) – kehrt man zu einer Seite zurück, bleibt
     * am Fernseher, was dort läuft.
     */
    private var opened = false

    /** „Hier ansehen“: ab dieser Stelle (ms) weiter – die Position des Fernsehers. */
    private var startOverrideMs: Long? = null

    val listActive: Boolean get() = list != null && !listLeft
    val listIndex: Int get() = list?.items?.indexOfFirst { it.id == video?.id } ?: -1
    val listPrevious: PublicVideo?
        get() = if (!listActive) null else list?.items?.let { items -> items.take(listIndex.coerceAtLeast(0)).lastOrNull { !it.isShort } }

    /** Untertitel und Fortsetzstelle, die schon mit dem Video losgelaufen sind ([load]). Steht VOR init – load() läuft dort schon. */
    private class EarlyStart(val id: String, val captions: Deferred<List<Caption>>, val resume: Deferred<Long?>)

    private var early: EarlyStart? = null

    init {
        load()
        viewModelScope.launch {
            player.ended.collect { item ->
                // Nur die Seite, der die Wiedergabe gehört: Liegen zwei Seiten desselben Videos im Stapel (etwa A →
                // Kanal → A), reagierte sonst auch die verdeckte – zwei Countdowns, doppeltes „nächstes Video“.
                if (item.id == playingId && item.kind != PlaybackItem.Kind.LIVE && player.owner === this@WatchViewModel) onEnded(item)
            }
        }
    }

    fun load() {
        // Lokales Video, das noch nicht läuft: Untertitel und Fortsetzstelle schon GLEICHZEITIG mit dem Video holen –
        // nacheinander kosteten sie bis zum ersten Bild ein, zwei Netz-Umläufe mehr.
        if (!route.remote && early == null && !player.isCurrent(kind, route.videoId)) {
            early = EarlyStart(route.videoId, captionsAsync(route.videoId), resumeAsync(route.videoId))
        }
        viewModelScope.launch {
            // Zurück aus dem Miniplayer (bzw. Autoplay): Das Video ist schon bekannt – sofort zeigen, frisch nachladen.
            val cached = player.current.value?.takeIf { it.kind == kind && it.id == route.videoId }?.video
            if (video == null && cached != null) {
                apply(cached, Chapters.parse(cached.description, cached.durationSeconds))
                load = Load.Ready
            } else if (video == null) {
                load = Load.Loading
            }
            try {
                if (route.remote) {
                    val r = api.remoteVideo(route.videoId)
                    remote = r
                    val v = r.toPublic()
                    apply(v, r.chapters.ifEmpty { Chapters.parse(v.description, v.durationSeconds) })
                } else {
                    val v = api.video(route.videoId)
                    apply(v, Chapters.parse(v.description, v.durationSeconds))
                }
                load = Load.Ready
                launch { loadReaction() }
                launch { loadChannel() }
                launch { loadRelated(relatedFilter) }
                launch { loadList() }
                launch { loadCommentsPreview() }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                // Mit dem bekannten Stand weiter, falls es einen gibt (kurz kein Netz); sonst das offline gespeicherte
                // Video (ohne Netz unterwegs) oder die Meldung.
                val saved = if (video == null && !(e is ApiException && e.isNotFound)) container.offline.video(route.videoId) else null
                if (saved != null) {
                    apply(saved, Chapters.parse(saved.description, saved.durationSeconds))
                    load = Load.Ready
                } else if (video == null) {
                    load = if (e is ApiException && e.isNotFound) Load.NotFound else Load.Failed(e)
                }
            }
        }
    }

    private fun apply(v: PublicVideo, chapterList: List<Chapter>) {
        video = v
        chapters = chapterList
        likes = v.likes
        dislikes = v.dislikes
        commentsTotal = v.commentsCount
    }

    // ---------------------------------------------------------------- Wiedergabe

    /**
     * Wiedergabe sicherstellen (Seite sichtbar, Warnschirm bestätigt). Läuft das Video schon (zurück aus dem
     * Miniplayer), bleibt alles, wie es ist; sonst beginnt es bei `?t=`, an der gemerkten Stelle oder vorn.
     */
    fun ensurePlayback() {
        val v = video ?: return
        if (!v.isReady || v.hlsUrl == null) return
        // Mit einem Fernseher verbunden: Dort läuft es, hier steht die Fernbedienung.
        if (cast.session != null) return
        opened = true
        if (!partyAnnounced) {
            partyAnnounced = true
            party.announceVideo(kind, v)
        }
        if (player.isCurrent(kind, v.id)) {
            playingId = v.id
            player.owner = this
            val start = route.startSeconds
            if (!startApplied && start != null) player.player.seekTo(start * 1000)
            startApplied = true
            return
        }
        if (startJob?.isActive == true) return
        startJob = viewModelScope.launch { startPlayback(v, applyRouteStart = !startApplied, playlistId = route.playlistId.takeIf { !listLeft }) }
    }

    /** Mit einem Fernseher verbunden: das Video dort starten – nur beim ersten Öffnen der Seite (siehe [opened]). */
    fun castOnOpen() {
        val v = video ?: return
        if (!v.isReady || v.hlsUrl == null || opened) return
        opened = true
        val ref = castRefOf(v)
        if (cast.showing(ref)) return
        cast.load(ref, route.startSeconds?.toDouble(), castList())
    }

    /** Listen-Parameter für den Fernseher (er spielt die Liste dann der Reihe nach weiter). */
    fun castList(): String? = route.playlistId?.takeIf { !listLeft }?.let { "list=$it" }

    /** „Hier ansehen“: trennen und ab [seconds] (Position des Fernsehers) hier weiterspielen. */
    fun playHere(seconds: Double) {
        startOverrideMs = (seconds * 1000).toLong().takeIf { it > 0 }
        sensitiveConfirmed = true
        cast.disconnect()
    }

    private suspend fun startPlayback(v: PublicVideo, applyRouteStart: Boolean, playlistId: String?) {
        val client = container.apiClient
        if (client.resolve(v.hlsUrl) == null) return
        // Beides parallel (bzw. schon seit load() unterwegs), nicht nacheinander.
        val pre = early?.takeIf { it.id == v.id }
        val captionsJob = if (v.remote) null else pre?.captions ?: captionsAsync(v.id)
        val resumeJob = if (v.remote || v.isShort) null else pre?.resume ?: resumeAsync(v.id)
        val captions: List<Caption> = captionsJob?.await().orEmpty()
        val start = route.startSeconds?.takeIf { applyRouteStart && v.id == route.videoId }
        // Watch Party: an der Stelle der anderen und NICHT selbst loslaufen – ob es spielt, entscheidet der Abgleich (ein
        // Start von hier aus ginge sonst als „Play“ an alle).
        val inParty = party.isPartyVideo(kind, v.id)
        val override = startOverrideMs?.takeIf { v.id == route.videoId }
        startOverrideMs = null
        val startMs = when {
            inParty -> party.positionMs()
            override != null -> override
            start != null -> start * 1000
            else -> resumeJob?.await() ?: 0L
        }
        startApplied = true
        playingId = v.id
        player.owner = this
        val item = videoPlaybackItem(client, v, captions, playlistId) ?: return
        player.play(item, startMs, playWhenReady = !inParty)
    }

    private fun captionsAsync(id: String): Deferred<List<Caption>> =
        viewModelScope.async { runCatching { api.captions(id).items }.getOrDefault(emptyList()) }

    /** Gemerkte Stelle (ms) – nur angemeldet und mit „Fortsetzen“; null = vorn beginnen. */
    private fun resumeAsync(id: String): Deferred<Long?> = viewModelScope.async {
        if (!container.account.loggedIn || !container.settings.settings.value.resumePlayback) return@async null
        runCatching { api.progress(id) }.getOrNull()?.takeIf { !it.completed && it.position > 5 }?.let { (it.position * 1000).toLong() }
    }

    /** Ein nicht fertiges Video erneut abfragen (Verarbeitung läuft). Ändert sich der Stand, wird er übernommen. */
    suspend fun refreshProcessing() {
        val current = video ?: return
        try {
            val fresh = api.video(current.id)
            if (fresh != current) {
                video = fresh
                chapters = Chapters.parse(fresh.description, fresh.durationSeconds)
                if (fresh.status != current.status) commentsTotal = fresh.commentsCount
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            // Auch ein Abbruch mitten in der Antwort (kein ApiException) darf den Takt nicht beenden – nächster Versuch.
            if (e is ApiException && e.isNotFound) load = Load.NotFound
        }
    }

    // ---------------------------------------------------------------- Autoplay

    private fun onEnded(item: PlaybackItem) {
        if (!container.settings.settings.value.autoplayNext) return
        // Watch Party: Weiter geht es nur beim Gastgeber – sein nächstes Video nimmt die Party mit.
        if (party.isPartyVideo(item.kind, item.id) && !party.isHost) return
        val ended = item.video ?: return
        viewModelScope.launch {
            val next = if (ended.id == video?.id) upNext ?: resolveNext(ended) else resolveNext(ended)
            next ?: return@launch
            val visible = ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
            if (!visible) {
                // Im Hintergrund sieht niemand einen Countdown: gleich weiter.
                advance(next)
                return@launch
            }
            if (commentsOpen) return@launch
            countdownJob?.cancel()
            countdownJob = launch {
                for (s in COUNTDOWN_SECONDS downTo 1) {
                    countdown = UpNextCountdown(next, s)
                    delay(1_000)
                }
                countdown = null
                advance(next)
            }
        }
    }

    fun cancelCountdown() {
        countdownJob?.cancel()
        countdownJob = null
        countdown = null
    }

    fun playCountdownNow() {
        val next = countdown?.video ?: return
        cancelCountdown()
        advance(next)
    }

    /** ⏭ */
    fun playNext() {
        cancelCountdown()
        upNext?.let { advance(it) }
    }

    /** ⏮ (nur in einer Liste) */
    fun playPrevious() {
        cancelCountdown()
        listPrevious?.let { advance(it) }
    }

    /** Zum nächsten Video: sofort abspielen (auch im Hintergrund) und die Seite umschalten lassen. */
    private fun advance(next: PublicVideo) {
        val playlistId = route.playlistId.takeIf { listActive && list?.items?.any { it.id == next.id } == true }
        viewModelScope.launch {
            bestEffort { startPlayback(next, applyRouteStart = false, playlistId = playlistId) }
            pendingNav = Watch(next.id, remote = next.remote, playlistId = playlistId)
        }
    }

    fun consumeNav() {
        pendingNav = null
    }

    /**
     * Reihenfolge wie im Web: aus einer Liste gestartet → nächster Listeneintrag; sonst das nächste Video desselben
     * Kanals; sonst die erste Empfehlung. Shorts nie (die laufen im Swipe-Feed).
     */
    private suspend fun resolveNext(from: PublicVideo): PublicVideo? {
        if (listActive) {
            list?.let { l -> UpNext.fromList(l.items, from.id)?.let { return it } }
        }
        val inChannel = runCatching {
            if (from.remote) {
                UpNext.fromList(api.remoteChannelVideos(from.channel.id, "video").items.map { it.toPublic() }, from.id, wrapToFirst = true)
            } else {
                api.nextChannelVideo(from.channel.handle, from.id, "video").item?.takeIf { !it.isShort && it.id != from.id }
            }
        }.getOrNull()
        if (inChannel != null) return inChannel
        val candidates = if (from.id == video?.id && related.isNotEmpty()) {
            related
        } else {
            runCatching { if (from.remote) api.remoteRelated(from.id).items else api.related(from.id).items }.getOrDefault(emptyList())
        }
        return UpNext.fromRelated(candidates, from.id)
    }

    private suspend fun refreshUpNext() {
        val v = video ?: return
        upNext = resolveNext(v)
    }

    // ---------------------------------------------------------------- Liste

    fun leaveList() {
        listLeft = true
        viewModelScope.launch { refreshUpNext() }
    }

    private suspend fun loadList() {
        val id = route.playlistId
        if (id == null) {
            refreshUpNext()
            return
        }
        try {
            list = if (id == WATCH_LATER) {
                WatchList(id, null, api.watchLater().items.map { it.asVideo })
            } else {
                val detail = api.playlist(id)
                WatchList(id, detail.playlist.title, detail.items.map { it.asVideo })
            }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (_: Exception) {
            // Liste nicht ladbar (gelöscht, privat): einfach ohne Liste weiter.
            list = null
        }
        refreshUpNext()
    }

    // ---------------------------------------------------------------- Reaktion, Kanal, Empfehlungen, Kommentare

    private suspend fun loadReaction() {
        if (!container.account.loggedIn) return
        myReaction = runCatching { if (route.remote) api.remoteMyReaction(route.videoId) else api.myReaction(route.videoId) }.getOrNull()?.myReaction
    }

    /** Like/Dislike umschalten (gleiche Reaktion erneut = zurücknehmen); optimistisch, Fehler → [onError]. */
    fun react(type: String, onError: (Throwable) -> Unit) {
        if (reactionBusy) return
        reactionBusy = true
        val before = Triple(likes, dislikes, myReaction)
        if (myReaction == type) {
            myReaction = null
            if (type == "like") likes = (likes - 1).coerceAtLeast(0) else dislikes = (dislikes - 1).coerceAtLeast(0)
        } else {
            if (myReaction == "like") likes = (likes - 1).coerceAtLeast(0)
            if (myReaction == "dislike") dislikes = (dislikes - 1).coerceAtLeast(0)
            myReaction = type
            if (type == "like") likes++ else dislikes++
        }
        viewModelScope.launch {
            try {
                if (route.remote) {
                    val r = api.remoteReact(route.videoId, type)
                    likes = r.likesCount
                    dislikes = r.dislikesCount
                    myReaction = r.myReaction
                } else {
                    val r = api.react(route.videoId, type)
                    likes = r.likes
                    dislikes = r.dislikes
                    myReaction = r.myReaction
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                likes = before.first
                dislikes = before.second
                myReaction = before.third
                onError(e)
            } finally {
                reactionBusy = false
            }
        }
    }

    private suspend fun loadChannel() {
        val v = video ?: return
        if (v.remote) {
            remoteChannel = runCatching { api.remoteChannel(v.channel.id) }.getOrNull()
        } else {
            subscriberCount = runCatching { api.channel(v.channel.handle).subscriberCount }.getOrNull()
        }
    }

    /** Abonnieren-Knopf des lokalen Kanals hat umgeschaltet: Zahl nachziehen. */
    fun onSubscribed(subscribed: Boolean) {
        subscriberCount = subscriberCount?.let { (it + if (subscribed) 1 else -1).coerceAtLeast(0) }
    }

    /** Föderiertem Kanal folgen bzw. entfolgen. */
    fun toggleRemoteFollow(onError: (Throwable) -> Unit) {
        val ch = remoteChannel ?: return
        if (remoteFollowBusy) return
        remoteFollowBusy = true
        viewModelScope.launch {
            try {
                if (ch.isFollowing) api.unsubscribeRemote(ch.id) else api.subscribeRemote(ch.uri.ifEmpty { "${ch.handle}@${ch.domain.orEmpty()}" })
                remoteChannel = ch.copy(isFollowing = !ch.isFollowing)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                onError(e)
            } finally {
                remoteFollowBusy = false
            }
        }
    }

    fun selectRelated(filter: String) {
        if (filter == relatedFilter && related.isNotEmpty()) return
        relatedFilter = filter
        viewModelScope.launch { loadRelated(filter) }
    }

    fun retryRelated() {
        viewModelScope.launch { loadRelated(relatedFilter) }
    }

    private suspend fun loadRelated(filter: String) {
        relatedLoading = true
        relatedError = null
        try {
            val items = if (route.remote) api.remoteRelated(route.videoId, filter).items else api.related(route.videoId, filter).items
            if (filter == relatedFilter) related = items.filter { it.id != route.videoId }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            if (filter == relatedFilter) relatedError = e
        } finally {
            if (filter == relatedFilter) relatedLoading = false
        }
    }

    fun reloadCommentsPreview() {
        commentsVersion++
        viewModelScope.launch { loadCommentsPreview() }
    }

    private suspend fun loadCommentsPreview() {
        val page = runCatching {
            if (route.remote) api.remoteComments(route.videoId) else api.comments(route.videoId, limit = 1)
        }.getOrNull() ?: return
        firstComment = page.items.firstOrNull()
        commentsTotal = if (route.remote) maxOf(page.total, page.items.sumOf { 1L + it.replies.size }) else page.total
    }

    override fun onCleared() {
        countdownJob?.cancel()
        if (player.owner === this) player.owner = null
    }

    /** Föderiert: Domain der Quelle (für „Föderiertes Video von …“). */
    fun remoteDomain(): String? {
        val r = remote ?: return null
        return runCatching { (r.watchUrl ?: r.uri).toUri().host }.getOrNull()?.takeIf { it.isNotEmpty() }
    }

    companion object {
        const val WATCH_LATER = "watch-later"
        private const val COUNTDOWN_SECONDS = 5
    }
}

/** Auswahl des nächsten Videos (reine Logik, siehe UpNextTest). */
object UpNext {
    /**
     * Nächster Eintrag einer Liste nach [currentId], ohne Shorts und nicht fertige Videos. [wrapToFirst]: Steht das
     * Video nicht in der Liste (föderierter Kanal, nur erste Seite geladen), das erste andere.
     */
    fun fromList(items: List<PublicVideo>, currentId: String, wrapToFirst: Boolean = false): PublicVideo? {
        val index = items.indexOfFirst { it.id == currentId }
        if (index < 0) return if (wrapToFirst) items.firstOrNull { playable(it, currentId) } else null
        return items.drop(index + 1).firstOrNull { playable(it, currentId) }
    }

    /** Erste Empfehlung, die als Video auf der Watch-Seite laufen kann. */
    fun fromRelated(items: List<PublicVideo>, currentId: String): PublicVideo? = items.firstOrNull { playable(it, currentId) }

    private fun playable(v: PublicVideo, currentId: String) = !v.isShort && v.id != currentId && v.isReady
}
