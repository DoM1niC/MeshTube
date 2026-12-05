package eu.threedns.meshtube.ui.shorts

import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.FeedPage
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.ui.nav.Shorts
import eu.threedns.meshtube.util.Strings
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.launch
import java.io.IOException

/**
 * Zustand des Shorts-Swipe-Feeds – genau wie `routes/shorts/[[id]]` im Web:
 * - Start mit `type=short&limit=24&browse=1` (+ Kanal-Lauf ab dem angetippten Short), der Start-Short wird vorn
 *   eingereiht, falls er fehlt.
 * - Nachladen mengenbasiert über Sitzung + Seitenzahl ([feedPage] erst nach Erfolg erhöhen – ein Neuversuch fragt
 *   dieselbe Seite noch einmal), Kanal-Lauf solange [channelCursor] != null.
 * - Wiederholungen werden angenommen (eigener Schlüssel je Eintrag), der Feed endet nie.
 * - Gäste schicken ihre Ausschlussliste ([ShortsSeen]) mit, Angemeldete melden Verweildauer und Aufrufe.
 *
 * [start] = null: Reiter „Shorts“ der Startseite (normaler Einstieg).
 */
class ShortsViewModel(private val container: AppContainer, private val start: Shorts?) : ViewModel() {
    private val api = container.api
    private val seen = ShortsSeen(container.context)

    var entries by mutableStateOf<List<FeedEntry>>(emptyList())
        private set
    var initialLoading by mutableStateOf(true)
        private set
    var initialError by mutableStateOf<Throwable?>(null)
        private set

    /** Der verlinkte Short ist nicht (mehr) sichtbar – dann wird NICHT stillschweigend ein fremder Feed gezeigt. */
    var startUnavailable by mutableStateOf(false)
        private set

    /** Der Link zeigt auf ein normales Video (z. B. umgewidmet): dorthin, wo es hingehört. */
    var redirectToWatch by mutableStateOf<String?>(null)
        private set

    /** Zuletzt aktive Karte – überlebt das Verlassen des Bildschirms (Kanal öffnen und zurück). */
    var activeIndex by mutableIntStateOf(0)
        private set

    /** Eigene Reaktion je Video ('like' | 'dislike' | null); fehlt der Schlüssel, ist sie noch nicht geladen. */
    val myReactions = mutableStateMapOf<String, String?>()

    /** Warnschirm bestätigt (je Video-ID). */
    val sensitiveConfirmed = mutableStateMapOf<String, Boolean>()

    /** Kommentare des Start-Shorts öffnen (aus einer Benachrichtigung), einmalig. */
    private var pendingCommentId: String? = start?.commentId

    private val _messages = MutableSharedFlow<String>(extraBufferCapacity = 4)

    /** Kurze Hinweise für einen Toast (Fehler beim Liken o. Ä.). */
    val messages: SharedFlow<String> = _messages.asSharedFlow()

    private val channel = start?.channel?.takeIf { it.isNotBlank() }
    private val channelSort = when (start?.channelSort) {
        "popular", "oldest" -> start.channelSort
        else -> "newest"
    }
    private val startId = start?.startId?.takeIf { it.isNotBlank() }

    private var session: String? = null
    private var feedPage = 1L
    private var hasNext = true
    private var channelCursor: Long? = null
    private var loadJob: Job? = null
    private var loadFailed = false
    private var loadAttempt = 0
    private var keySeq = 0

    private val loggedIn: Boolean get() = container.account.loggedIn

    // Rückmeldungen
    private var visit: ShortVisit? = null
    private val batch = EngagementBatch()
    private var flushJob: Job? = null
    private val viewsSent = HashSet<String>()
    private var foreground = true
    private val knownDurations = HashMap<String, Double>()
    private var reacting = false

    init {
        loadInitial()
    }

    private fun keyed(list: List<PublicVideo>): List<FeedEntry> = list.map { FeedEntry("${it.id}#${keySeq++}", it) }

    fun retry() {
        initialError = null
        startUnavailable = false
        loadInitial()
    }

    private fun loadInitial() {
        initialLoading = true
        viewModelScope.launch {
            val exclude = if (!loggedIn) seen.ids() else emptyList()
            val first = try {
                api.feed(
                    type = "short",
                    limit = PAGE_SIZE,
                    browse = true,
                    channel = channel,
                    channelSort = if (channel != null) channelSort else null,
                    channelAnchor = if (channel != null) startId else null,
                    exclude = exclude,
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // Ohne Start-Short gibt es nichts zu zeigen; mit ihm wenigstens diesen (das Nachladen versucht es erneut).
                if (startId == null) {
                    initialError = e
                    initialLoading = false
                    return@launch
                }
                FeedPage(nextCursor = 1)
            }
            var items = first.items
            session = first.session
            channelCursor = if (channel != null) first.channelCursor else null
            hasNext = first.nextCursor != null
            if (!loggedIn) seen.remember(items.map { it.id })

            if (startId != null && items.none { it.id == startId }) {
                when (val found = loadStartShort(startId)) {
                    is StartShort.Found -> items = listOf(found.video) + items
                    is StartShort.NotAShort -> {
                        redirectToWatch = startId
                        initialLoading = false
                        return@launch
                    }
                    is StartShort.Unavailable -> {
                        if (found.error?.isNetwork == true) initialError = found.error else startUnavailable = true
                        initialLoading = false
                        return@launch
                    }
                }
            }
            entries = keyed(items)
            activeIndex = startId?.let { id -> entries.indexOfFirst { it.video.id == id } }?.takeIf { it >= 0 } ?: 0
            initialLoading = false
            beginVisit(activeIndex)
            maybeLoadMore()
        }
    }

    private sealed interface StartShort {
        data class Found(val video: PublicVideo) : StartShort
        data object NotAShort : StartShort
        data class Unavailable(val error: ApiException?) : StartShort
    }

    /** Deep-Link-Short einzeln laden: lokal, sonst föderiert (bzw. umgekehrt, wenn der Link „föderiert“ sagt). */
    private suspend fun loadStartShort(id: String): StartShort {
        var lastError: ApiException? = null
        suspend fun local(): StartShort? = try {
            val video = api.video(id)
            if (!video.isShort) StartShort.NotAShort else StartShort.Found(video)
        } catch (e: ApiException) {
            lastError = e
            null
        } catch (e: IOException) {
            // Verbindung mitten in der Antwort abgerissen (kein ApiException): wie „kein Netz“.
            lastError = ApiException(0, "NETWORK", e.message.orEmpty())
            null
        }
        suspend fun remote(): StartShort? = try {
            val video = api.remoteVideo(id)
            if (video.isShort && video.hlsUrl != null) StartShort.Found(video.toPublic()) else null
        } catch (e: ApiException) {
            if (lastError?.isNetwork != true) lastError = e
            null
        } catch (e: IOException) {
            lastError = ApiException(0, "NETWORK", e.message.orEmpty())
            null
        }
        val result = if (start?.remote == true) remote() ?: local() else local() ?: remote()
        return result ?: StartShort.Unavailable(lastError?.takeIf { it.isNetwork })
    }

    // ---------------------------------------------------------------- Blättern und Nachladen

    /** Die sichtbare Karte hat gewechselt (Pager). */
    fun onActiveChanged(index: Int) {
        if (index == activeIndex && visit?.entry?.key == entries.getOrNull(index)?.key) return
        endVisit()
        activeIndex = index
        // Jeder Wisch gibt das Nachladen wieder frei – ein alter Fehlschlag darf den Feed nicht beenden.
        if (loadFailed && loadAttempt > ShortsFeedRules.MAX_AUTO_RETRIES) {
            loadAttempt = 0
            loadFailed = false
        }
        beginVisit(index)
        maybeLoadMore()
    }

    private fun maybeLoadMore() {
        if (!hasNext || loadFailed || loadJob?.isActive == true || entries.isEmpty()) return
        if (!ShortsFeedRules.needsMore(activeIndex, entries.size)) return
        val requested = feedPage + 1
        loadJob = viewModelScope.launch {
            val inChannel = channel != null && channelCursor != null
            try {
                val page = api.feed(
                    type = "short",
                    limit = PAGE_SIZE,
                    browse = true,
                    page = requested,
                    session = session,
                    channel = if (inChannel) channel else null,
                    channelSort = if (inChannel) channelSort else null,
                    channelAnchor = if (inChannel) startId else null,
                    channelCursor = if (inChannel) channelCursor else null,
                    exclude = if (!loggedIn) ShortsFeedRules.guestExclude(seen.ids(), entries.map { it.video.id }) else emptyList(),
                )
                if (channel != null) channelCursor = page.channelCursor
                entries = entries + keyed(ShortsFeedRules.newVideos(entries, page.items))
                // Sicherheitsnetz: Eine leere Antwort beendet das Nachladen, statt es sofort wieder auszulösen.
                hasNext = page.items.isNotEmpty() && page.nextCursor != null
                session = page.session ?: session
                feedPage = requested
                loadAttempt = 0
                if (!loggedIn) seen.remember(page.items.map { it.id })
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                failLoad()
                return@launch
            }
            // Kurze Seite: gleich weiter, falls das Ende noch immer nah ist.
            maybeLoadMore()
        }
    }

    /** Kurz sperren und es von selbst erneut versuchen; nach drei Anläufen erst wieder beim nächsten Wisch. */
    private fun failLoad() {
        loadFailed = true
        loadAttempt++
        if (loadAttempt > ShortsFeedRules.MAX_AUTO_RETRIES) return
        viewModelScope.launch {
            delay(ShortsFeedRules.retryDelayMs(loadAttempt))
            loadFailed = false
            maybeLoadMore()
        }
    }

    // ---------------------------------------------------------------- Einträge ändern

    private fun updateVideo(id: String, transform: (PublicVideo) -> PublicVideo) {
        entries = entries.map { if (it.video.id == id) it.copy(video = transform(it.video)) else it }
    }

    /** Karte in Verarbeitung (eigener Short): alle 3 s nachsehen, bis er fertig ist – dann spielt er an Ort und Stelle. */
    suspend fun watchPending(entry: FeedEntry) {
        while (true) {
            delay(PENDING_POLL_MS)
            val fresh = try {
                api.video(entry.video.id)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiException) {
                if (e.isNotFound) {
                    // Inzwischen gelöscht: Karte entfernen (nicht die aktive Position verschieben). War sie die aktive,
                    // rückt die nächste an ihre Stelle – die Seite des Pagers bleibt gleich und meldet keinen Wechsel,
                    // also hier den Besuch des nachgerückten Shorts beginnen (sonst kein Aufruf, keine Rückmeldung).
                    val wasActive = entries.getOrNull(activeIndex)?.key == entry.key
                    entries = entries.filterNot { it.key == entry.key }
                    if (wasActive && entries.isNotEmpty()) onActiveChanged(activeIndex.coerceAtMost(entries.lastIndex))
                    return
                }
                continue
            } catch (_: IOException) {
                continue
            }
            if (!fresh.isShort) {
                redirectToWatch = fresh.id
                return
            }
            entries = entries.map { if (it.key == entry.key) it.copy(video = fresh) else it }
            if (fresh.isReady) {
                if (entries.getOrNull(activeIndex)?.key == entry.key) beginVisit(activeIndex)
                return
            }
        }
    }

    /** Zähler des aktiven Shorts auffrischen (Aufrufe, Likes) – föderierte ändern sich nur per Föderation. */
    suspend fun refreshStats(video: PublicVideo) {
        if (video.remote) return
        val stats = runCatching { api.videoStats(video.id) }.getOrNull() ?: return
        updateVideo(video.id) { it.copy(views = stats.views, likes = stats.likes, dislikes = stats.dislikes, commentsCount = stats.commentsCount) }
    }

    // ---------------------------------------------------------------- Reaktionen

    fun loadReaction(video: PublicVideo) {
        if (!loggedIn || video.id in myReactions) return
        viewModelScope.launch {
            val mine = runCatching { if (video.remote) api.remoteMyReaction(video.id) else api.myReaction(video.id) }.getOrNull() ?: return@launch
            myReactions[video.id] = mine.myReaction
        }
    }

    /** Like/Dislike umschalten (gleicher Typ erneut = zurücknehmen; der Server schaltet um). */
    fun react(video: PublicVideo, type: String) {
        if (reacting) return
        reacting = true
        viewModelScope.launch {
            try {
                if (video.remote) {
                    val r = api.remoteReact(video.id, type)
                    myReactions[video.id] = r.myReaction
                    updateVideo(video.id) { it.copy(likes = r.likesCount, dislikes = r.dislikesCount) }
                } else {
                    val r = api.react(video.id, type)
                    myReactions[video.id] = r.myReaction
                    updateVideo(video.id) { it.copy(likes = r.likes, dislikes = r.dislikes) }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _messages.tryEmit(e.message.orEmpty())
            } finally {
                reacting = false
            }
        }
    }

    /** Doppeltipp: liked immer (nimmt nie zurück); schon geliked → nur die Herz-Animation. */
    fun likeFromDoubleTap(video: PublicVideo) {
        if (myReactions[video.id] == "like") return
        if (video.id in myReactions) {
            react(video, "like")
            return
        }
        // Eigene Reaktion noch unbekannt (nicht geladen oder Laden gescheitert): erst nachsehen. Der Server schaltet um –
        // ohne das nähme ein Doppeltipp ein bestehendes Like zurück.
        viewModelScope.launch {
            val mine = runCatching { if (video.remote) api.remoteMyReaction(video.id) else api.myReaction(video.id) }.getOrNull()
            if (mine == null) {
                _messages.tryEmit(Strings.get(R.string.common_error_network_text))
                return@launch
            }
            myReactions[video.id] = mine.myReaction
            if (mine.myReaction != "like") react(video, "like")
        }
    }

    fun confirmSensitive(video: PublicVideo) {
        sensitiveConfirmed[video.id] = true
    }

    /**
     * Kommentar-Ziel aus der Benachrichtigung – nur für den Start-Short und nur einmal (beim ersten Aufruf wird es
     * verbraucht, auch wenn der Short föderiert ist: dort gibt es keine Hervorhebung, und es soll nicht später an
     * einem fremden Short aufgehen).
     */
    fun takePendingComment(video: PublicVideo): String? {
        val target = pendingCommentId ?: return null
        pendingCommentId = null
        return target.takeIf { video.id == startId && !video.remote }
    }

    /** Kategorie künftig nicht mehr im Feed; die noch kommenden passenden Shorts fallen gleich heraus. */
    fun hideCategory(video: PublicVideo, done: () -> Unit) {
        val category = video.category ?: return
        viewModelScope.launch {
            runCatching { api.hideInFeed("category", category.id) }
                .onSuccess {
                    entries = entries.filterIndexed { i, e -> i <= activeIndex || e.video.category?.id != category.id }
                    done()
                }
                .onFailure { _messages.tryEmit(it.message.orEmpty()) }
        }
    }

    fun hideTag(tag: String, done: () -> Unit) {
        viewModelScope.launch {
            runCatching { api.hideInFeed("tag", tag) }
                .onSuccess {
                    entries = entries.filterIndexed { i, e -> i <= activeIndex || tag !in e.video.tags }
                    done()
                }
                .onFailure { _messages.tryEmit(it.message.orEmpty()) }
        }
    }

    // ---------------------------------------------------------------- Aufrufe und Verweildauer

    private fun now(): Long = SystemClock.elapsedRealtime()

    private fun beginVisit(index: Int) {
        val entry = entries.getOrNull(index) ?: return
        if (!entry.video.isReady) return
        visit = ShortVisit(entry, now()).also { if (!foreground) it.pause(now()) }
    }

    /**
     * Vom Ticker der aktiven Karte: [playingMs] seit dem letzten Aufruf abgespielt, [loops] Schleifen bisher. Sendet
     * den Aufruf einmal je Short nach [ShortsFeedRules.viewThresholdMs].
     */
    fun onPlaybackTick(key: String, playingMs: Long, loops: Int, durationSeconds: Double?) {
        val v = visit?.takeIf { it.entry.key == key } ?: return
        v.playedMs += playingMs
        v.loops = loops
        val video = v.entry.video
        if (!v.viewSent && v.playedMs >= ShortsFeedRules.viewThresholdMs(video.durationSeconds ?: durationSeconds)) {
            v.viewSent = true
            if (viewsSent.add(video.id)) {
                container.scope.launch { bestEffort { if (video.remote) api.remoteView(video.id) else api.view(video.id) } }
            }
        }
        if (durationSeconds != null && video.durationSeconds == null) knownDurations[key] = durationSeconds
    }

    private fun endVisit() {
        val v = visit ?: return
        visit = null
        if (!loggedIn) return
        val video = v.entry.video
        val duration = video.durationSeconds ?: knownDurations.remove(v.entry.key)
        val event = EngagementBatch.event(video, v.dwellMs(now()), v.playedMs, v.loops, duration) ?: return
        if (batch.add(event)) {
            flushEngagement()
        } else if (flushJob?.isActive != true) {
            flushJob = viewModelScope.launch {
                delay(EngagementBatch.FLUSH_AFTER_MS)
                flushEngagement()
            }
        }
    }

    /** Offene Rückmeldungen senden – im App-Bereich, damit sie das Schließen des Bildschirms überleben. */
    fun flushEngagement() {
        flushJob?.cancel()
        flushJob = null
        if (batch.isEmpty) return
        val chunks = batch.drain()
        if (!loggedIn) return
        container.scope.launch { chunks.forEach { bestEffort { api.engagement(it) } } }
    }

    /** App bzw. Bildschirm in den Hintergrund: Uhr anhalten und Gesammeltes senden. */
    fun onBackground() {
        foreground = false
        visit?.pause(now())
        flushEngagement()
    }

    fun onForeground() {
        foreground = true
        visit?.resume(now())
    }

    /** Bildschirm verlassen (Kanal geöffnet, Reiter gewechselt): Besuch abschließen und senden. */
    fun onLeave() {
        endVisit()
        flushEngagement()
    }

    /** Zurück auf dem Bildschirm: Der Besuch der aktiven Karte beginnt neu. */
    fun onReturn() {
        if (visit == null && entries.isNotEmpty()) beginVisit(activeIndex)
    }

    /** Die drei Player des Feeds – erst beim ersten Zeigen angelegt, freigegeben mit dem ViewModel. */
    private var poolOrNull: ShortsPlayerPool? = null
    val pool: ShortsPlayerPool get() = poolOrNull ?: ShortsPlayerPool(container).also { poolOrNull = it }

    override fun onCleared() {
        endVisit()
        flushEngagement()
        poolOrNull?.release()
        poolOrNull = null
    }

    private companion object {
        const val PAGE_SIZE = 24
        const val PENDING_POLL_MS = 3_000L
    }
}
