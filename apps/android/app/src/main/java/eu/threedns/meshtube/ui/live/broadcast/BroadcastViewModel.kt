package eu.threedns.meshtube.ui.live.broadcast

import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.PublicChannel
import eu.threedns.meshtube.live.webrtc.PublishState
import eu.threedns.meshtube.live.webrtc.PublishTicket
import eu.threedns.meshtube.live.webrtc.WebRtcException
import eu.threedns.meshtube.live.webrtc.WhipPublisher
import eu.threedns.meshtube.ui.live.LiveChatClient
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.IOException

/**
 * Live gehen vom Handy für [channelId]: Stream-Daten (Titel, Freigabe), der [WhipPublisher] (entsteht erst nach der
 * Kamera-/Mikrofon-Erlaubnis), Zuschauerzahl vom Server, Chat. Lebt so lange wie der Eintrag im Verlauf – der
 * Publisher läuft also weiter, wenn man während des Streams kurz die App wechselt (der Vordergrund-Dienst hält Kamera
 * und Mikrofon offen), und wird beim Verlassen der Seite sauber abgebaut ([onCleared]: DELETE an MediaMTX, Kamera frei).
 */
class BroadcastViewModel(private val container: AppContainer, val channelId: String) : ViewModel() {
    var stream by mutableStateOf<BroadcastStream?>(null)
        private set
    var channel by mutableStateOf<PublicChannel?>(null)
        private set
    var loading by mutableStateOf(true)
        private set
    var error by mutableStateOf<Throwable?>(null)
        private set

    /** Kamera/Mikrofon – erst nach der Erlaubnis (sonst öffnete WebRTC beim Anlegen schon Quellen ohne Zugriff). */
    var publisher by mutableStateOf<WhipPublisher?>(null)
        private set
    var serverStats by mutableStateOf<BroadcastServerStats?>(null)
        private set
    var chat by mutableStateOf<LiveChatClient?>(null)
        private set

    private var creating: Job? = null
    private var loadJob: Job? = null

    init {
        load()
        // Netzwechsel: neu verbinden, statt den Abbruch abzuwarten (die alte Strecke ist ohnehin tot).
        viewModelScope.launch { container.network.changes.collect { publisher?.onNetworkChanged() } }
    }

    fun load(silent: Boolean = false) {
        if (loadJob?.isActive == true) return
        loadJob = viewModelScope.launch {
            if (!silent) {
                loading = stream == null
                error = null
            }
            try {
                val next = container.api.broadcastStream(channelId)
                stream = next
                if (chat?.streamId != next.id) {
                    chat?.stop()
                    // Der Streamer ist angemeldet – ein Wiedergabe-Ticket braucht er für den eigenen Chat nicht.
                    chat = LiveChatClient(container, next.id, viewModelScope) { null }
                }
                if (channel == null) {
                    channel = runCatching { container.myChannels.get().firstOrNull { it.id == channelId } }.getOrNull()
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!silent || stream == null) error = e
            } finally {
                loading = false
            }
        }
    }

    /** Erlaubnis da: Publisher anlegen (WebRTC einmalig laden – nicht auf dem Haupt-Thread) und Kamera öffnen. */
    fun ensurePublisher() {
        if (publisher != null || creating?.isActive == true) {
            publisher?.startCamera()
            return
        }
        creating = viewModelScope.launch {
            // Seite verlassen, während der Publisher noch entsteht: Der Block läuft trotzdem zu Ende – das fertige Objekt
            // (Kamera-Thread, Bild- und Tonquelle) freigeben, statt es liegen zu lassen.
            var built: WhipPublisher? = null
            val created = try {
                withContext(Dispatchers.Default) {
                    WhipPublisher(container.context, container.http, viewModelScope) { fetchTicket() }.also { built = it }
                }
            } catch (e: CancellationException) {
                built?.release()
                throw e
            } catch (e: Throwable) {
                // Native Bibliothek lässt sich nicht laden (exotische CPU) – ehrlich melden statt abzustürzen.
                error = e
                return@launch
            }
            publisher = created
            created.startCamera()
            observe(created)
        }
    }

    /** Zustand des Publishers in die Benachrichtigung des Dienstes spiegeln; endet das Senden, endet der Dienst. */
    private fun observe(p: WhipPublisher) {
        viewModelScope.launch {
            combine(p.state, p.liveSince) { s, since -> s to since }.collect { (s, since) ->
                when (s) {
                    PublishState.Idle, is PublishState.Failed -> {
                        BroadcastSession.end()
                        serverStats = null
                    }
                    else -> BroadcastSession.update(
                        BroadcastSession.Info(title = streamTitle(), reconnecting = s is PublishState.Reconnecting, since = since),
                    )
                }
            }
        }
    }

    private fun streamTitle(): String = stream?.title?.takeIf { it.isNotBlank() } ?: channel?.name.orEmpty()

    /** Frisches Ticket je Verbindungsversuch (120 s gültig). Fehler so, wie der Publisher sie einordnet. */
    private suspend fun fetchTicket(): PublishTicket {
        val response = try {
            container.api.publishTicket(channelId)
        } catch (e: ApiException) {
            throw when {
                e.isNetwork -> WebRtcException(WebRtcException.Reason.NETWORK, e.message)
                e.status == 401 || e.status == 403 || e.status == 404 ->
                    WebRtcException(WebRtcException.Reason.UNAUTHORIZED, e.message, e.status, serverMessage = e.message)
                else -> WebRtcException(WebRtcException.Reason.REJECTED, e.message, e.status, serverMessage = e.message)
            }
        } catch (e: IOException) {
            throw WebRtcException(WebRtcException.Reason.NETWORK, e.message)
        }
        val url = container.apiClient.resolve(response.whipUrl)
        if (url.isNullOrBlank()) throw WebRtcException(WebRtcException.Reason.NOT_CONFIGURED)
        return PublishTicket(url, response.token)
    }

    fun goLive() {
        val p = publisher ?: return
        // Läuft im gemeinsamen Player noch etwas (Miniplayer), hörte das Mikrofon es mit – anhalten wie jeder neue Inhalt.
        if (container.player.current.value != null) container.player.stop()
        BroadcastSession.begin(
            container.context,
            channelId,
            BroadcastSession.Info(title = streamTitle(), reconnecting = false, since = null),
            onStop = ::stop,
        )
        p.goLive()
    }

    /**
     * „Stream beenden“ (Knopf, Benachrichtigung, Zurück mit Bestätigung): WHIP-Sitzung schließen und dem Server sagen,
     * dass es Absicht war – sonst hielte er den Stream noch ~30 s als „wird gleich fortgesetzt“ offen.
     */
    fun stop() {
        val wasSending = publisher?.let { isSending(it.state.value) } == true
        publisher?.stop()
        BroadcastSession.end()
        serverStats = null
        if (wasSending) endOnServer()
    }

    private fun isSending(state: PublishState) = state != PublishState.Idle && state !is PublishState.Failed

    /**
     * Auf dem App-Scope, nicht im ViewModel: Nach „Beenden“ + Zurück wird das ViewModel sofort abgeräumt, die Anfrage
     * soll trotzdem rausgehen. Scheitert sie, endet der Stream eben nach der Gnadenfrist – nur ins Log.
     */
    private fun endOnServer() {
        container.scope.launch {
            try {
                container.api.endBroadcast(channelId)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w("MeshTube", "Stream beenden am Server gescheitert: ${e.message}")
            }
        }
    }

    /** Zuschauer/Status vom Server (alle paar Sekunden, solange live und die Seite zu sehen ist). */
    suspend fun pollStats() {
        try {
            serverStats = container.api.broadcastStats(channelId)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // MediaMTX/Instanz kurz nicht erreichbar – der letzte Stand bleibt.
        }
    }

    override fun onCleared() {
        chat?.stop()
        // Seite weg, während gesendet wird (ohne „Beenden“): Der Publisher ist danach endgültig fort – ebenso sofort
        // beenden, statt die Zuschauer 30 s auf eine Rückkehr warten zu lassen.
        val wasSending = publisher?.let { isSending(it.state.value) } == true
        publisher?.release()
        BroadcastSession.end()
        if (wasSending) endOnServer()
    }
}
