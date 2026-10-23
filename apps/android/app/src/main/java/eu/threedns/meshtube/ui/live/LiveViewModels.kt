package eu.threedns.meshtube.ui.live

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.LiveStream
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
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

    private var lastFullLoad = 0L
    private var loadJob: Job? = null

    /** Ticket für Abfragen: das aktuelle Wiedergabe-Ticket, sonst das gemerkte aus dem Freischalten. */
    private val queryTicket: String? get() = stream?.playbackToken ?: tickets[handle]

    init {
        load()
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
        stream = next
        viewers = next.viewers
        lastFullLoad = System.currentTimeMillis()
        if (chat?.streamId != next.id) {
            chat?.stop()
            chat = LiveChatClient(container, next.id, viewModelScope) { stream?.playbackToken ?: tickets[handle] }
        }
    }

    /**
     * Leichter Abgleich (alle 5 s, solange sichtbar): Zuschauerzahl; wechselt der Status (live ↔ offline, gesperrt)
     * oder fehlt noch die Wiedergabe-Adresse, wird der ganze Stream neu geladen. Alle paar Minuten ohnehin – das
     * Wiedergabe-Ticket läuft nach Stunden ab und wird so still erneuert.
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
        val changed = status.locked != current.locked || (!status.locked && status.status != current.status)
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
            } finally {
                unlocking = false
            }
        }
    }

    override fun onCleared() {
        chat?.stop()
    }

    private companion object {
        const val FULL_RELOAD_MS = 5 * 60_000L
        val tickets = ConcurrentHashMap<String, String>()
    }
}
