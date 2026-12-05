package eu.threedns.meshtube.live.webrtc

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import androidx.core.content.ContextCompat
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import org.webrtc.AudioTrack
import org.webrtc.CandidatePairChangeEvent
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaStream
import org.webrtc.MediaStreamTrack
import org.webrtc.PeerConnection
import org.webrtc.RtpReceiver
import org.webrtc.RtpTransceiver
import org.webrtc.SessionDescription
import org.webrtc.VideoTrack
import java.util.concurrent.Executors

/**
 * Läuft gerade irgendwo eine WHEP-Wiedergabe? Für Bild-im-Bild: Die Activity prüft vor dem Wechsel nur, ob der
 * gemeinsame Player spielt – mit `|| WebRtcPlayback.playing.value` dort ginge es auch für WebRTC-Streams.
 */
object WebRtcPlayback {
    private val players = mutableSetOf<Any>()
    private val _playing = MutableStateFlow(false)
    val playing: StateFlow<Boolean> = _playing.asStateFlow()

    private val _shown = MutableStateFlow<WhepPlayer?>(null)

    /**
     * Der WHEP-Player, dessen Bild gerade zu sehen ist (null = keiner) – für Play/Pause im Bild-im-Bild-Fenster. Dort
     * gibt es keine MediaSession wie beim gemeinsamen Player, und ohne eigene Aktion bliebe nach einer Pause (eine
     * andere App nimmt den Audio-Fokus) nur ein stehendes Bild. Hängt an der Ansicht, nicht an der Verbindung: Liegt
     * die Live-Seite nur noch im Verlauf, gehört das Fenster einem anderen Video.
     */
    val shown: StateFlow<WhepPlayer?> = _shown.asStateFlow()

    @Synchronized
    internal fun report(player: Any, playing: Boolean) {
        if (playing) players.add(player) else players.remove(player)
        _playing.value = players.isNotEmpty()
    }

    fun show(player: WhepPlayer) {
        _shown.value = player
    }

    fun hide(player: WhepPlayer) {
        _shown.compareAndSet(player, null)
    }

    /** Play/Pause aus dem Bild-im-Bild-Fenster. */
    fun toggle() {
        val player = _shown.value ?: return
        if (player.paused.value || player.state.value is WhepState.Failed) player.resume() else player.pause()
    }
}

/** Zustand der WHEP-Wiedergabe. */
sealed interface WhepState {
    /** Nicht verbunden (noch nicht gestartet oder angehalten). */
    data object Idle : WhepState

    data object Connecting : WhepState

    data object Playing : WhepState

    /** Abgebrochen oder gar nicht zustande gekommen – „Erneut versuchen“. */
    data class Failed(val error: WebRtcException) : WhepState
}

/**
 * Livestream ansehen per WHEP (WebRTC-HTTP Egress) von MediaMTX – wie `whepPlay` im Web: recvonly Video + Audio,
 * Non-Trickle-Offer per POST, das Wiedergabe-Ticket geschützter Streams als Bearer. Reißt der Netzweg ab (Netzwechsel,
 * „failed“, „disconnected“, das sich nicht erholt), zuerst ein ICE-Neustart in derselben Sitzung ([iceRestart]) – erst
 * wenn der nicht trägt (Sitzung weg, Fehler, kein CONNECTED binnen 10 s), Neuaufbau mit frischem Ticket. Ohne
 * Sitzungsadresse wie früher: „disconnected“ länger als 7 s gilt als Abbruch.
 *
 * Anhalten = trennen (live gibt es nichts zu puffern), Weiter = neu verbinden. Ton über das WebRTC-Tonmodul als
 * Medienwiedergabe; Audio-Fokus wie beim Player: Andere Apps verstummen, ein Anruf hält an, Kopfhörer raus ebenso.
 * Zustände nur auf dem Haupt-Thread ([scope]).
 */
class WhepPlayer(
    context: Context,
    private val http: OkHttpClient,
    private val scope: CoroutineScope,
) {
    private val appContext = context.applicationContext
    private val engine = WebRtcEngine.get(appContext)
    private val worker = Executors.newSingleThreadExecutor { r -> Thread(r, "MeshTube-Whep") }

    private val _state = MutableStateFlow<WhepState>(WhepState.Idle)
    val state: StateFlow<WhepState> = _state.asStateFlow()

    private val _muted = MutableStateFlow(false)
    val muted: StateFlow<Boolean> = _muted.asStateFlow()

    private val _stats = MutableStateFlow<PlaybackStats?>(null)
    val stats: StateFlow<PlaybackStats?> = _stats.asStateFlow()

    /** Verbindung ist durch den Nutzer bzw. das System angehalten (Pause, Audio-Fokus weg) – kein Auto-Neustart. */
    private val _paused = MutableStateFlow(false)
    val paused: StateFlow<Boolean> = _paused.asStateFlow()

    private val _restarting = MutableStateFlow(false)

    /**
     * ICE-Neustart läuft (Netzwechsel, Aussetzer): Das Bild kann kurz stehen, die Wiedergabe gilt aber weiter als
     * laufend ([state] bleibt Playing – Bild-im-Bild und „Bildschirm an“ sollen deswegen nicht umschalten).
     */
    val restarting: StateFlow<Boolean> = _restarting.asStateFlow()

    /** GL-Kontext für die Bildfläche. */
    val eglContext: org.webrtc.EglBase.Context get() = engine.egl.eglBaseContext

    /** Ausgang des empfangenen Bildes für die Bildfläche ([WebRtcVideo]). */
    val output = ProxyVideoSink()
    private var session: Session? = null
    private var counter = 0
    private var connectJob: Job? = null
    private var disconnectTimer: Job? = null
    private var statsJob: Job? = null

    /** Laufender ICE-Neustart – höchstens einer zur Zeit. */
    private var restartJob: Job? = null

    /** Während eines Neustarts wechselte das Netz erneut: danach gleich noch einmal. */
    private var restartAgain = false

    /** Neustart wartet auf ein Netz – höchstens so lange, wie MediaMTX die Sitzung hält. */
    private var offlineTimer: Job? = null
    private var released = false
    private val meter = RateMeter()

    /** Was zuletzt verbunden war (für [resume] und Netzwechsel). */
    private var url: String? = null
    private var ticket: (() -> String?)? = null

    private class Session(
        val id: Int,
        val pc: PeerConnection,
        val signals: IceSignals,
        val audio: AudioTrack?,
        val location: String?,
        val ticket: String?,
    )

    private val audioManager = appContext.getSystemService(AudioManager::class.java)
    private val focusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
        .setAudioAttributes(
            AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MOVIE).build(),
        )
        .setOnAudioFocusChangeListener { change -> scope.launch { onFocusChange(change) } }
        .build()
    private var hasFocus = false

    /** Ton vorübergehend weg (Navigationsansage, kurzer Hinweiston) – danach von selbst wieder an. */
    private var duckedByFocus = false

    private val noisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) scope.launch { pause() }
        }
    }
    private var noisyRegistered = false

    /**
     * Mit [whepUrl] verbinden (ersetzt eine bestehende Verbindung). [ticket] wird bei JEDEM Aufbau frisch gelesen – es
     * wird alle paar Minuten erneuert und gehört deshalb nicht zur Quelle.
     */
    fun play(whepUrl: String, ticket: () -> String?) {
        if (released) return
        url = whepUrl
        this.ticket = ticket
        _paused.value = false
        connect()
    }

    /** Anhalten = trennen (beim Weiterspielen verbindet [resume] neu, am Live-Rand). */
    fun pause() {
        _paused.value = true
        disconnect()
    }

    /** Nach [pause] bzw. nach einem Fehler erneut verbinden. */
    fun resume() {
        if (released || url == null) return
        _paused.value = false
        connect()
    }

    /** Trennen, ohne es als Pause des Nutzers zu werten (Seite im Hintergrund). */
    fun stop() {
        disconnect()
    }

    /**
     * Netzwechsel: Die ICE-Verbindung hängt am alten Netz – sofort per ICE-Neustart umziehen; läuft gerade ein Aufbau
     * oder ist er gescheitert, neu verbinden.
     */
    fun onNetworkChanged() {
        val s = _state.value
        if (url == null || _paused.value) return
        when {
            canRestartIce() -> restartIce()
            s is WhepState.Playing || s is WhepState.Connecting || s is WhepState.Failed -> connect()
        }
    }

    fun setMuted(muted: Boolean) {
        _muted.value = muted
        applyVolume()
    }

    fun release() {
        if (released) return
        disconnect()
        released = true
        output.target = null
        worker.shutdown()
    }

    private fun setState(next: WhepState) {
        _state.value = next
        WebRtcPlayback.report(this, next == WhepState.Playing)
    }

    private fun applyVolume() {
        val audio = session?.audio ?: return
        bestEffort { audio.setEnabled(!_muted.value && !duckedByFocus) }
    }

    private fun connect() {
        val target = url ?: return
        connectJob?.cancel()
        closeSession()
        setState(WhepState.Connecting)
        requestFocus()
        connectJob = scope.launch {
            try {
                open(target, ticket?.invoke())
            } catch (e: CancellationException) {
                throw e
            } catch (e: WebRtcException) {
                failed(e)
            } catch (e: Exception) {
                failed(WebRtcException(WebRtcException.Reason.CONNECTION, e.message))
            }
        }
    }

    private suspend fun open(target: String, token: String?) {
        val id = ++counter
        val signals = IceSignals()
        val pc = engine.newPeerConnection(Observer(id, signals))
            ?: throw WebRtcException(WebRtcException.Reason.CONNECTION, "createPeerConnection")
        val recv = RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.RECV_ONLY)
        val video = pc.addTransceiver(MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO, recv)
        val audio = pc.addTransceiver(MediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO, recv)
        // Bei recvonly stehen die Empfangs-Tracks schon jetzt fest – die Bildfläche hängt sich über den Proxy an.
        (video.receiver.track() as? VideoTrack)?.addSink(output)
        val audioTrack = audio.receiver.track() as? AudioTrack
        session = Session(id, pc, signals, audioTrack, null, token)
        applyVolume()
        try {
            val offer = pc.createOfferAwait()
            // Stereo ist ein Extra: Lehnt libwebrtc das angepasste Offer ab (strengere Regeln gegen SDP-Änderungen in
            // künftigen Versionen), geht es mit dem unveränderten weiter – lieber Mono als gar kein Ton.
            val stereo = SessionDescription(offer.type, Sdp.withStereoOpus(offer.description))
            val local = try {
                pc.setLocalAwait(stereo)
                stereo
            } catch (e: WebRtcException) {
                WebRtcEngine.log("Stereo-Offer abgelehnt: ${e.message}")
                pc.setLocalAwait(offer)
                offer
            }
            signals.awaitGathered()
            val answer = postOffer(http, target, pc.localDescription?.description ?: local.description, token)
            session = Session(id, pc, signals, audioTrack, answer.location, token)
            pc.setRemoteAwait(SessionDescription(SessionDescription.Type.ANSWER, answer.sdp))
        } catch (e: Throwable) {
            if (session?.id == id) closeSession()
            throw e
        }
        // ICE kommt nicht zustande (Firewall, UDP gesperrt): nicht ewig „Verbinde …“ zeigen.
        disconnectTimer?.cancel()
        disconnectTimer = scope.launch {
            delay(CONNECT_TIMEOUT_MS)
            if (session?.id == id && _state.value !is WhepState.Playing) {
                failed(WebRtcException(WebRtcException.Reason.CONNECTION, "ICE-Timeout"))
            }
        }
    }

    private fun onConnectionState(id: Int, state: PeerConnection.PeerConnectionState) {
        if (session?.id != id) return
        val restarting = restartJob?.isActive == true
        when (state) {
            PeerConnection.PeerConnectionState.CONNECTED -> {
                disconnectTimer?.cancel()
                offlineTimer?.cancel()
                setState(WhepState.Playing)
                if (statsJob?.isActive != true) startStats(id)
            }
            // Während eines Neustarts gehören Aussetzer zu ihm (er hat seine eigene Frist).
            PeerConnection.PeerConnectionState.DISCONNECTED -> if (!restarting) {
                disconnectTimer?.cancel()
                disconnectTimer = scope.launch {
                    delay(if (canRestartIce()) DISCONNECT_RESTART_MS else DISCONNECT_GRACE_MS)
                    if (session?.id != id || session?.pc?.connectionState() == PeerConnection.PeerConnectionState.CONNECTED) return@launch
                    if (canRestartIce()) restartIce() else failed(WebRtcException(WebRtcException.Reason.CONNECTION, "disconnected"))
                }
            }
            PeerConnection.PeerConnectionState.FAILED -> if (!restarting) {
                if (canRestartIce()) restartIce() else failed(WebRtcException(WebRtcException.Reason.CONNECTION, state.name))
            }
            PeerConnection.PeerConnectionState.CLOSED -> failed(WebRtcException(WebRtcException.Reason.CONNECTION, state.name))
            else -> Unit
        }
    }

    /** Lief die Wiedergabe schon und nannte MediaMTX eine Sitzungsadresse? Nur dann lohnt ein ICE-Neustart. */
    private fun canRestartIce(): Boolean =
        session?.location != null && _state.value == WhepState.Playing && connectJob?.isActive != true && !_paused.value

    /**
     * ICE-Neustart der laufenden Wiedergabe – wie beim Senden ([WhipPublisher]): höchstens einer zur Zeit, ohne Netz
     * warten (höchstens [OFFLINE_WAIT_MS]), trägt er nicht, Neuaufbau mit frischem Ticket. Das neue Offer bekommt
     * wieder Stereo-Opus, sonst liefe der Ton danach in Mono.
     */
    private fun restartIce() {
        val s = session ?: return
        val location = s.location ?: return
        if (released) return
        if (restartJob?.isActive == true) {
            restartAgain = true
            return
        }
        disconnectTimer?.cancel()
        _restarting.value = true
        if (!hasActiveNetwork(appContext)) {
            WebRtcEngine.log("ICE-Neustart (WHEP) wartet auf ein Netz")
            if (offlineTimer?.isActive != true) {
                offlineTimer = scope.launch {
                    delay(OFFLINE_WAIT_MS)
                    if (session?.id == s.id && s.pc.connectionState() != PeerConnection.PeerConnectionState.CONNECTED) {
                        failed(WebRtcException(WebRtcException.Reason.NETWORK, "offline"))
                    }
                }
            }
            return
        }
        offlineTimer?.cancel()
        restartAgain = false
        restartJob = scope.launch {
            val ok = iceRestart(http, s.pc, location, s.signals, isCurrent = { session?.id == s.id }, mungeOffer = Sdp::withStereoOpus)
            if (session?.id != s.id) return@launch
            restartJob = null
            when {
                !ok -> {
                    WebRtcEngine.log("ICE-Neustart (WHEP) trägt nicht – Neuaufbau")
                    connect()
                }
                restartAgain -> restartIce()
                else -> _restarting.value = false
            }
        }
    }

    private fun failed(e: WebRtcException) {
        closeSession()
        abandonFocus()
        setState(WhepState.Failed(e))
    }

    private fun disconnect() {
        connectJob?.cancel()
        connectJob = null
        closeSession()
        abandonFocus()
        setState(WhepState.Idle)
    }

    private fun startStats(id: Int) {
        statsJob?.cancel()
        meter.reset()
        statsJob = scope.launch {
            while (isActive) {
                val s = session?.takeIf { it.id == id } ?: break
                val report = runCatching { s.pc.statsAwait() }.getOrNull()
                if (report != null && session?.id == id) _stats.value = playbackStats(report, meter)
                delay(STATS_MS)
            }
        }
    }

    private fun closeSession() {
        statsJob?.cancel()
        statsJob = null
        disconnectTimer?.cancel()
        disconnectTimer = null
        // Ein laufender Neustart endet mit (vor dem Freigeben der Verbindung – er griffe sonst auf eine tote zu).
        restartJob?.cancel()
        restartJob = null
        restartAgain = false
        offlineTimer?.cancel()
        offlineTimer = null
        _restarting.value = false
        _stats.value = null
        val s = session ?: return
        session = null
        deleteSession(http, s.location, s.ticket)
        bestEffort { worker.execute { bestEffort { s.pc.dispose() } } }
    }

    // ---------------------------------------------------------------- Audio-Fokus

    private fun requestFocus() {
        if (!hasFocus) {
            hasFocus = runCatching { audioManager?.requestAudioFocus(focusRequest) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED }.getOrDefault(false)
        }
        if (!noisyRegistered) {
            noisyRegistered = runCatching {
                ContextCompat.registerReceiver(
                    appContext,
                    noisyReceiver,
                    IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
                    ContextCompat.RECEIVER_NOT_EXPORTED,
                )
            }.isSuccess
        }
    }

    private fun abandonFocus() {
        if (hasFocus) bestEffort { audioManager?.abandonAudioFocusRequest(focusRequest) }
        hasFocus = false
        duckedByFocus = false
        if (noisyRegistered) bestEffort { appContext.unregisterReceiver(noisyReceiver) }
        noisyRegistered = false
    }

    private fun onFocusChange(change: Int) {
        when (change) {
            // Eine andere App spielt jetzt (Musik, Video): anhalten wie der Player, nicht darüber weiterreden.
            AudioManager.AUDIOFOCUS_LOSS -> {
                hasFocus = false
                pause()
            }
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT, AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
                duckedByFocus = true
                applyVolume()
            }
            AudioManager.AUDIOFOCUS_GAIN -> {
                duckedByFocus = false
                applyVolume()
            }
        }
    }

    /** Ereignisse kommen auf dem Signal-Thread von WebRTC – auf den Haupt-Thread umleiten. */
    private inner class Observer(private val id: Int, private val signals: IceSignals) : PeerConnection.Observer {
        override fun onIceGatheringChange(state: PeerConnection.IceGatheringState?) = signals.onGatheringChange(state)

        override fun onConnectionChange(newState: PeerConnection.PeerConnectionState?) {
            newState ?: return
            scope.launch { onConnectionState(id, newState) }
        }

        override fun onSelectedCandidatePairChanged(event: CandidatePairChangeEvent?) = signals.onSelectedPairChanged()

        override fun onSignalingChange(state: PeerConnection.SignalingState?) = Unit
        override fun onIceConnectionChange(state: PeerConnection.IceConnectionState?) = Unit
        override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
        override fun onIceCandidate(candidate: IceCandidate?) = Unit
        override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>?) = Unit
        override fun onAddStream(stream: MediaStream?) = Unit
        override fun onRemoveStream(stream: MediaStream?) = Unit
        override fun onDataChannel(channel: DataChannel?) = Unit
        override fun onRenegotiationNeeded() = Unit
        override fun onAddTrack(receiver: RtpReceiver?, streams: Array<out MediaStream>?) = Unit
    }

    private companion object {
        const val STATS_MS = 2_000L
        const val DISCONNECT_GRACE_MS = 7_000L
        const val DISCONNECT_RESTART_MS = 1_500L
        const val OFFLINE_WAIT_MS = 20_000L
        const val CONNECT_TIMEOUT_MS = 15_000L
    }
}
