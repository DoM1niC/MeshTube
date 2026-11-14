package eu.threedns.meshtube.ui.live

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.LiveStream
import eu.threedns.meshtube.live.webrtc.WhepPlayer
import eu.threedns.meshtube.live.webrtc.WhepState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap

/** Live-Übersicht: wer gerade sendet (`/live/feed`). */
class LiveListViewModel(private val container: AppContainer) : ViewModel() {
    var items by mutableStateOf<List<LiveStream>>(emptyList())
        private set
    var loading by mutableStateOf(true)
        private set
    var refreshing by mutableStateOf(false)
        private set
    var error by mutableStateOf<Throwable?>(null)
        private set
    private var job: Job? = null

    init {
        load()
    }

    /** [pull] = Ziehen-Indikator statt großer Ladeanzeige; [silent] = im Hintergrund auffrischen (Zuschauerzahlen). */
    fun load(pull: Boolean = false, silent: Boolean = false) {
        if (job?.isActive == true) return
        job = viewModelScope.launch {
            if (!silent) {
                loading = !pull && items.isEmpty()
                refreshing = pull
            }
            try {
                items = container.api.liveFeed().items.filter { it.isLive }
                error = null
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!silent) error = e
            } finally {
                loading = false
                refreshing = false
            }
        }
    }
}

/**
 * Ein Livestream: Stand vom Server, Zuschauerzahl (alle 5 s per `/status`), Freischalten per Passwort und der Chat.
 * Ein per Passwort erworbenes Ticket überlebt das Verlassen der Seite (wie sessionStorage im Web), nicht aber den
 * Prozess.
 */
class LiveWatchViewModel(private val container: AppContainer, val handle: String) : ViewModel() {
    /** Die Seite lief schon (hier oder am Fernseher): „Zurück“ hierher schickt den Stream nicht erneut an den Fernseher. */
    var castOpened = false

    var stream by mutableStateOf<LiveStream?>(null)
        private set
    var loading by mutableStateOf(true)
        private set
    var error by mutableStateOf<Throwable?>(null)
        private set
    var viewers by mutableLongStateOf(0)
        private set
    var unlocking by mutableStateOf(false)
        private set
    var unlockFailed by mutableStateOf<String?>(null)
        private set

    /** Chat des Streams (entsteht, sobald die Stream-ID bekannt ist). */
    var chat by mutableStateOf<LiveChatClient?>(null)
        private set

    /**
     * WHEP-Wiedergabe für Streams OHNE HLS (per WHIP gesendet, kein HLS-Fallback erlaubt). Entsteht erst, wenn ein
     * solcher Stream kommt – WebRTC zu laden kostet Zeit und Speicher, die HLS-Zuschauer nie bezahlen sollen.
     */
    var whep by mutableStateOf<WhepPlayer?>(null)
        private set
    private var whepCreating: Job? = null

    /** WebRTC ließ sich auf diesem Gerät nicht laden – statt des Players ein Hinweis. */
    var whepUnavailable by mutableStateOf(false)
        private set

    /** Wohin WHEP gerade verbinden soll (null = gar nicht) und ob die Seite zu sehen ist. */
    private var whepTarget: String? = null
    private var whepVisible = false

    /** Adresse, mit der zuletzt verbunden wurde – ein Neuladen des Streams (5-s-Abgleich) verbindet nicht neu. */
    private var whepConnected: String? = null

    /**
     * Zählt hoch, sobald der Streamer nach einer Unterbrechung (Gnadenfrist, [LiveStream.reconnecting]) zurück ist –
     * die Seite startet daran die HLS-Wiedergabe neu. WHEP verbindet das ViewModel selbst neu.
     */
    var resumeSignal by mutableIntStateOf(0)
        private set

    private var lastFullLoad = 0L
    private var loadJob: Job? = null

    /** Ticket für Abfragen: das aktuelle Wiedergabe-Ticket, sonst das gemerkte aus dem Freischalten. */
    private val queryTicket: String? get() = stream?.playbackToken ?: tickets[handle]

    init {
        load()
        // Netzwechsel: Die WebRTC-Strecke hängt am alten Netz – gleich neu verbinden (HLS regelt das selbst).
        viewModelScope.launch { container.network.changes.collect { whep?.onNetworkChanged() } }
    }

    /**
     * Quelle der WHEP-Wiedergabe: [url] = WHEP-Adresse (nur wenn es KEIN HLS gibt), [visible] = Seite zu sehen
     * (bzw. Bild-im-Bild). Unsichtbar wird getrennt – live gibt es nichts nachzuholen, und eine offene WebRTC-Sitzung
     * zählte bei MediaMTX als Zuschauer. Eine Pause des Nutzers bleibt stehen, bis er selbst weiterspielt.
     */
    fun setWhepSource(url: String?, visible: Boolean) {
        whepTarget = url
        whepVisible = visible
        val player = whep
        if (url == null || !visible) {
            player?.stop()
            whepConnected = null
            return
        }
        if (player == null) {
            if (whepUnavailable || whepCreating?.isActive == true) return
            whepCreating = viewModelScope.launch {
                // Seite verlassen, während der Player noch entsteht: Der Block läuft trotzdem zu Ende – das fertige Objekt
                // (eigener Thread) freigeben, statt es liegen zu lassen.
                var built: WhepPlayer? = null
                val created = try {
                    withContext(Dispatchers.Default) { WhepPlayer(container.context, container.http, viewModelScope).also { built = it } }
                } catch (e: CancellationException) {
                    built?.release()
                    throw e
                } catch (e: Throwable) {
                    // WebRTC lässt sich nicht laden (exotische CPU): ehrlich sagen statt endlos „Verbinde …“.
                    android.util.Log.w("MeshTube", "WebRTC nicht verfügbar: ${e.message}")
                    whepUnavailable = true
                    return@launch
                }
                whep = created
                // Scheitert WHEP, den Stream neu laden: Hat der Streamer inzwischen HLS erlaubt, übernimmt das.
                launch { created.state.collect { if (it is WhepState.Failed) load(silent = true) } }
                setWhepSource(whepTarget, whepVisible)
            }
            return
        }
        if (player.paused.value) return
        val state = player.state.value
        if (whepConnected != url || state is WhepState.Idle) {
            whepConnected = url
            player.play(url) { stream?.playbackToken ?: tickets[handle] }
        }
    }

    fun load(silent: Boolean = false) {
        if (loadJob?.isActive == true) return
        loadJob = viewModelScope.launch {
            if (!silent) {
                loading = stream == null
                error = null
            }
            try {
                apply(container.api.live(handle, queryTicket))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // Im Hintergrund nur Fehler zeigen, wenn noch gar nichts da ist (sonst bleibt der letzte Stand).
                if (!silent || stream == null) error = e
            } finally {
                loading = false
            }
        }
    }

    private fun apply(next: LiveStream) {
        // Abgelaufenes Ticket: Der Server meldet wieder „gesperrt“ – dann taugt das gemerkte nichts mehr.
        if (next.locked && next.lockReason == "password") tickets.remove(handle)
        val resumed = stream?.reconnecting == true && !next.reconnecting && next.isLive && !next.locked
        stream = next
        if (resumed) onStreamerBack()
        viewers = next.viewers
        lastFullLoad = System.currentTimeMillis()
        if (chat?.streamId != next.id) {
            chat?.stop()
            chat = LiveChatClient(container, next.id, viewModelScope) { stream?.playbackToken ?: tickets[handle] }
        }
    }

    /**
     * Streamer nach der Gnadenfrist zurück: WHEP neu verbinden (ein Versuch während der Pause scheiterte mit „kein
     * Sender“), HLS startet die Seite über [resumeSignal] neu. Eine Pause des Nutzers bleibt stehen.
     */
    private fun onStreamerBack() {
        resumeSignal++
        val player = whep ?: return
        if (whepTarget != null && whepVisible && !player.paused.value && player.state.value !is WhepState.Playing) player.resume()
    }

    /**
     * Wiedergabe gescheitert (HLS-Fehler): Stream im Hintergrund neu laden – ist der Streamer nur kurz weg, sagt der
     * Server das ([LiveStream.reconnecting]), und die Seite zeigt „wird gleich fortgesetzt“ statt eines Fehlers.
     */
    fun onPlaybackError() {
        if (stream?.isLive == true) load(silent = true)
    }

    /**
     * Leichter Abgleich (alle 5 s, solange sichtbar): Zuschauerzahl; wechselt der Status (live ↔ offline, gesperrt,
     * Unterbrechung) oder fehlt noch die Wiedergabe-Adresse, wird der ganze Stream neu geladen – während einer
     * Unterbrechung bei jedem Takt, damit die Rückkehr des Streamers sofort auffällt (ältere Server melden sie im
     * Status nicht). Alle paar Minuten ohnehin – das Wiedergabe-Ticket läuft nach Stunden ab und wird so still erneuert.
     */
    suspend fun poll() {
        val current = stream ?: return load(silent = true)
        val status = try {
            container.api.liveStatus(handle, queryTicket)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return
        }
        val changed = status.locked != current.locked ||
            (!status.locked && (status.status != current.status || status.reconnecting != current.reconnecting))
        val waitingForUrl = current.isLive && !current.locked && current.hlsUrl == null && current.whepUrl == null
        if (changed || waitingForUrl || System.currentTimeMillis() - lastFullLoad > FULL_RELOAD_MS) {
            load(silent = true)
        } else {
            viewers = status.viewers
        }
    }

    fun unlock(password: String, wrongPassword: String) {
        if (password.isBlank() || unlocking) return
        unlocking = true
        unlockFailed = null
        viewModelScope.launch {
            try {
                val next = container.api.unlockLive(handle, password)
                next.playbackToken?.let { tickets[handle] = it }
                apply(next)
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiException) {
                unlockFailed = if (e.code == "WRONG_PASSWORD") wrongPassword else e.message
            } catch (e: IOException) {
                unlockFailed = e.message.orEmpty()
            } finally {
                unlocking = false
            }
        }
    }

    override fun onCleared() {
        chat?.stop()
        whep?.release()
    }

    private companion object {
        const val FULL_RELOAD_MS = 5 * 60_000L
        val tickets = ConcurrentHashMap<String, String>()
    }
}
