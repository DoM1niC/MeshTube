package eu.threedns.meshtube.live.webrtc

import android.content.Context
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import org.webrtc.AudioSource
import org.webrtc.AudioTrack
import org.webrtc.Camera1Enumerator
import org.webrtc.Camera2Enumerator
import org.webrtc.CameraEnumerationAndroid
import org.webrtc.CameraEnumerator
import org.webrtc.CameraVideoCapturer
import org.webrtc.CandidatePairChangeEvent
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.RtpParameters
import org.webrtc.RtpReceiver
import org.webrtc.RtpSender
import org.webrtc.RtpTransceiver
import org.webrtc.SessionDescription
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoSource
import org.webrtc.VideoTrack
import java.util.concurrent.Executors
import kotlin.math.max
import kotlin.math.min

/**
 * Sende-Stufen. Die Kamera nimmt die nächstliegende Größe, die sie kann; die Bitrate ist die Obergrenze, unter der
 * WebRTC je nach Leitung selbst regelt (und bei Engpässen erst die Auflösung, dann die Bildrate senkt).
 */
enum class BroadcastQuality(val width: Int, val height: Int, val fps: Int, val maxBitrateBps: Int) {
    /** Schwaches Netz (Mobilfunk am Rand, volles WLAN). */
    SD(854, 480, 30, 1_000_000),

    /** Standard: gut genug für jedes Handy-Display, schafft auch eine mittelmäßige Leitung. */
    HD(1280, 720, 30, 2_500_000),

    /** Nur, wenn die Kamera es kann. */
    FULL_HD(1920, 1080, 30, 4_500_000),
}

/** Zustand des Sendens. */
sealed interface PublishState {
    /** Nicht live (Vorschau läuft, sofern die Kamera offen ist). */
    data object Idle : PublishState

    /** Erster Verbindungsaufbau. */
    data object Connecting : PublishState

    data object Live : PublishState

    /** Verbindung abgerissen, neuer Versuch läuft (mit frischem Ticket). */
    data class Reconnecting(val attempt: Int) : PublishState

    /** Aufgegeben – die Vorschau bleibt, „Live gehen“ startet neu. */
    data class Failed(val error: WebRtcException) : PublishState
}

/** Ticket fürs Senden: WHIP-Adresse + kurzlebiges Bearer-Token (`/live/studio/:id/publish-ticket`). */
data class PublishTicket(val whipUrl: String, val token: String)

/**
 * Live gehen per WHIP (WebRTC-HTTP Ingest) an MediaMTX – wie das Browser-Publishing im Web-Dashboard: Kamera (Camera2,
 * vorn/hinten) und Mikrofon, Non-Trickle-Offer per POST, H.264 bevorzugt. Dazu, was der Browser nicht braucht:
 * Wiederverbinden mit neuem Ticket, wenn die Leitung abreißt oder das Netz wechselt (Handy!), und ein DELETE auf die
 * Sitzung beim Beenden, damit MediaMTX den Stream sofort als beendet sieht statt erst nach dem ICE-Timeout.
 *
 * Aufbau: EINE Videoquelle (Kamera) und EINE Tonquelle für die ganze Lebensdauer; je Verbindung eigene Tracks darauf
 * (ein abgebrochener Versuch reißt so nichts mit, was die Vorschau braucht). Die Vorschau hängt an einem eigenen
 * Track derselben Quelle. Zustände nur auf dem Haupt-Thread ([scope]); Kamera und Abbau auf einem eigenen Thread, damit
 * blockierende Aufrufe (Kamera schließen, Verbindung abbauen) die Oberfläche nicht anhalten.
 */
class WhipPublisher(
    context: Context,
    private val http: OkHttpClient,
    private val scope: CoroutineScope,
    /** Frisches Ticket je Verbindungsversuch. Fehler als [WebRtcException] (UNAUTHORIZED = endgültig). */
    private val ticket: suspend () -> PublishTicket,
) {
    private val appContext = context.applicationContext
    private val engine = WebRtcEngine.get(appContext)
    private val worker = Executors.newSingleThreadExecutor { r -> Thread(r, "MeshTube-Whip") }

    private val _state = MutableStateFlow<PublishState>(PublishState.Idle)
    val state: StateFlow<PublishState> = _state.asStateFlow()

    private val _stats = MutableStateFlow<PublishStats?>(null)

    /** Kennzahlen der laufenden Verbindung (alle 2 s), null = nicht verbunden. */
    val stats: StateFlow<PublishStats?> = _stats.asStateFlow()

    private val _micMuted = MutableStateFlow(false)
    val micMuted: StateFlow<Boolean> = _micMuted.asStateFlow()

    private val _cameraOff = MutableStateFlow(false)
    val cameraOff: StateFlow<Boolean> = _cameraOff.asStateFlow()

    private val _quality = MutableStateFlow(BroadcastQuality.HD)
    val quality: StateFlow<BroadcastQuality> = _quality.asStateFlow()

    private val _qualities = MutableStateFlow(listOf(BroadcastQuality.SD, BroadcastQuality.HD))

    /** Stufen, die die aktuelle Kamera kann (1080p nur, wenn sie es liefert). */
    val qualities: StateFlow<List<BroadcastQuality>> = _qualities.asStateFlow()

    private val _frontCamera = MutableStateFlow(true)

    /** Frontkamera aktiv – die Vorschau wird dann gespiegelt (wie ein Spiegel; gesendet wird ungespiegelt). */
    val frontCamera: StateFlow<Boolean> = _frontCamera.asStateFlow()

    private val _cameraError = MutableStateFlow<String?>(null)

    /** Kamera ließ sich nicht öffnen oder wurde getrennt (andere App, Sperre) – Text fürs Log/Hinweis. */
    val cameraError: StateFlow<String?> = _cameraError.asStateFlow()

    /** Zeitpunkt, seit dem ununterbrochen gesendet wird (für die Laufzeit), null = nicht live. */
    private val _liveSince = MutableStateFlow<Long?>(null)
    val liveSince: StateFlow<Long?> = _liveSince.asStateFlow()

    /** Kann dieses Gerät H.264 senden? Sonst bleiben HLS-Zuschauer und Standbild schwarz (Hinweis in der Oberfläche). */
    val canSendH264: Boolean get() = engine.canSendH264

    private val enumerator: CameraEnumerator =
        if (Camera2Enumerator.isSupported(appContext)) Camera2Enumerator(appContext) else Camera1Enumerator(true)
    private val cameras: List<String> = runCatching { enumerator.deviceNames.toList() }.getOrDefault(emptyList())

    /** Gibt es überhaupt eine Kamera? (Fernseher, manche Tablets: nein.) */
    val hasCamera: Boolean = cameras.isNotEmpty()

    /** Vorn UND hinten – sonst gibt es nichts umzuschalten. */
    val canSwitchCamera: Boolean = cameras.any { enumerator.isFrontFacing(it) } && cameras.any { enumerator.isBackFacing(it) }

    private var cameraName: String? = cameras.firstOrNull { enumerator.isFrontFacing(it) } ?: cameras.firstOrNull()

    private val textureHelper: SurfaceTextureHelper = SurfaceTextureHelper.create("MeshTube-Capture", engine.egl.eglBaseContext)
    private val videoSource: VideoSource = engine.factory.createVideoSource(false)
    private val audioSource: AudioSource = engine.factory.createAudioSource(MediaConstraints())
    private val previewTrack: VideoTrack = engine.factory.createVideoTrack("preview", videoSource)

    /** Ausgang der Vorschau für die Bildfläche ([WebRtcVideo]). */
    val preview = ProxyVideoSink()

    /** GL-Kontext für die Bildfläche. */
    val eglContext: org.webrtc.EglBase.Context get() = engine.egl.eglBaseContext

    /** Nur auf dem [worker]-Thread anfassen. */
    private var capturer: CameraVideoCapturer? = null

    /** Gerade offen (oder im Öffnen) – Haupt-Thread. */
    private var cameraWanted = false

    /** Live gewünscht (zwischen „Live gehen“ und „Beenden“) – Haupt-Thread. */
    private var wantLive = false
    private var session: Session? = null
    private var sessionCounter = 0
    private var connectJob: Job? = null
    private var statsJob: Job? = null
    private var disconnectTimer: Job? = null
    private var released = false
    private val meter = RateMeter()

    private class Session(
        val id: Int,
        val pc: PeerConnection,
        val videoSender: RtpSender,
        val videoTrack: VideoTrack,
        val audioTrack: AudioTrack,
        val location: String?,
        val token: String,
    )

    init {
        previewTrack.addSink(preview)
        _frontCamera.value = cameraName?.let { enumerator.isFrontFacing(it) } == true
        updateQualities()
    }

    /**
     * Arbeit auf dem Kamera-/Abbau-Thread. Nach [release] still verworfen – ein später Rückruf (Kamerawechsel, Fehler)
     * darf nicht mit RejectedExecutionException abstürzen.
     */
    private fun onWorker(block: () -> Unit) {
        runCatching { worker.execute(block) }
    }

    // ---------------------------------------------------------------- Kamera

    /** Kamera öffnen (Vorschau). Ohne Erlaubnis oder Kamera passiert nichts. */
    fun startCamera() {
        if (released || cameraWanted || cameraName == null) return
        cameraWanted = true
        _cameraError.value = null
        val name = cameraName ?: return
        val q = _quality.value
        onWorker {
            if (capturer != null) return@onWorker
            val created = runCatching { enumerator.createCapturer(name, cameraEvents) }.getOrNull()
            if (created == null) {
                scope.launch { _cameraError.value = "createCapturer($name)" }
                return@onWorker
            }
            runCatching {
                created.initialize(textureHelper, appContext, videoSource.capturerObserver)
                created.startCapture(q.width, q.height, q.fps)
                capturer = created
            }.onFailure { e ->
                runCatching { created.dispose() }
                scope.launch { _cameraError.value = e.message ?: "startCapture" }
            }
        }
    }

    /**
     * Kamera schließen (Bildschirm verlassen, App im Hintergrund OHNE Stream) – nicht während des Sendens: Da hält der
     * Vordergrund-Dienst sie bewusst offen.
     */
    fun stopCamera() {
        if (!cameraWanted || wantLive) return
        cameraWanted = false
        onWorker { closeCapturer() }
    }

    /**
     * Zurück im Vordergrund: Wurde die Kamera unterwegs getrennt (andere App, System), neu öffnen – während des
     * Sendens ebenso, sonst liefe nur noch Ton.
     */
    fun resumeCamera() {
        if (released) return
        if (!cameraWanted) {
            startCamera()
            return
        }
        if (_cameraError.value == null) return
        _cameraError.value = null
        val name = cameraName ?: return
        val q = _quality.value
        onWorker {
            closeCapturer()
            val created = runCatching { enumerator.createCapturer(name, cameraEvents) }.getOrNull() ?: return@onWorker
            runCatching {
                created.initialize(textureHelper, appContext, videoSource.capturerObserver)
                created.startCapture(q.width, q.height, q.fps)
                capturer = created
            }.onFailure { e ->
                runCatching { created.dispose() }
                scope.launch { _cameraError.value = e.message ?: "startCapture" }
            }
        }
    }

    private fun closeCapturer() {
        val c = capturer ?: return
        capturer = null
        runCatching { c.stopCapture() }
        runCatching { c.dispose() }
    }

    /** Vorn ↔ hinten. */
    fun switchCamera() {
        if (!canSwitchCamera || released) return
        val front = _frontCamera.value
        val next = cameras.firstOrNull { if (front) enumerator.isBackFacing(it) else enumerator.isFrontFacing(it) } ?: return
        onWorker {
            val c = capturer
            if (c == null) {
                scope.launch {
                    cameraName = next
                    _frontCamera.value = !front
                    updateQualities()
                }
                return@onWorker
            }
            c.switchCamera(object : CameraVideoCapturer.CameraSwitchHandler {
                override fun onCameraSwitchDone(isFrontCamera: Boolean) {
                    scope.launch {
                        cameraName = next
                        _frontCamera.value = isFrontCamera
                        updateQualities()
                    }
                }

                override fun onCameraSwitchError(errorDescription: String?) = WebRtcEngine.log("Kamerawechsel: $errorDescription")
            }, next)
        }
    }

    private val cameraEvents = object : CameraVideoCapturer.CameraEventsHandler {
        override fun onCameraError(errorDescription: String?) {
            WebRtcEngine.log("Kamera: $errorDescription")
            scope.launch { _cameraError.value = errorDescription ?: "camera" }
        }

        override fun onCameraDisconnected() {
            scope.launch { _cameraError.value = "disconnected" }
        }

        override fun onCameraFreezed(errorDescription: String?) = WebRtcEngine.log("Kamera hängt: $errorDescription")
        override fun onCameraOpening(cameraName: String?) = Unit
        override fun onFirstFrameAvailable() = Unit
        override fun onCameraClosed() = Unit
    }

    /** 1080p nur anbieten, wenn die aktuelle Kamera es (mit 30 Bildern/s) liefert. */
    private fun updateQualities() {
        val name = cameraName
        val formats = name?.let { runCatching { enumerator.getSupportedFormats(it) }.getOrNull() }.orEmpty()
        val list = BroadcastQuality.entries.filter { q -> q != BroadcastQuality.FULL_HD || formats.any { it.fits(q) } }
        _qualities.value = list
        if (_quality.value !in list) setQuality(BroadcastQuality.HD)
    }

    private fun CameraEnumerationAndroid.CaptureFormat.fits(q: BroadcastQuality): Boolean =
        max(width, height) >= q.width && min(width, height) >= q.height && framerate.max >= q.fps * 1000

    /** Stufe wechseln – auch während des Sendens (ohne Neuverbindung: Kamera-Format und Bitrate-Obergrenze). */
    fun setQuality(q: BroadcastQuality) {
        if (released) return
        _quality.value = q
        onWorker { runCatching { capturer?.changeCaptureFormat(q.width, q.height, q.fps) } }
        session?.let { applyEncoding(it.videoSender, q) }
    }

    fun setMicMuted(muted: Boolean) {
        _micMuted.value = muted
        session?.audioTrack?.setEnabled(!muted)
    }

    /**
     * Kamera aus: Der Track sendet Schwarzbilder, die Kamera läuft weiter. Sie ganz anzuhalten hieße, dass gar keine
     * Bilder mehr kommen – dann stockt bei MediaMTX die HLS-Ausgabe (die Zuschauer ohne WebRTC sähen ein Standbild
     * und verlören den Ton).
     */
    fun setCameraOff(off: Boolean) {
        _cameraOff.value = off
        session?.videoTrack?.setEnabled(!off)
    }

    // ---------------------------------------------------------------- Senden

    /** Live gehen. Scheitert der erste Aufbau, endet es in [PublishState.Failed] (kein stilles Dauerprobieren). */
    fun goLive() {
        if (released || wantLive) return
        wantLive = true
        _state.value = PublishState.Connecting
        connectJob?.cancel()
        connectJob = scope.launch {
            try {
                connect()
            } catch (e: CancellationException) {
                throw e
            } catch (e: WebRtcException) {
                fail(e)
            } catch (e: Exception) {
                fail(WebRtcException(WebRtcException.Reason.CONNECTION, e.message))
            }
        }
    }

    /** Beenden: Sitzung bei MediaMTX löschen, Verbindung abbauen. Die Vorschau bleibt. */
    fun stop() {
        wantLive = false
        connectJob?.cancel()
        connectJob = null
        closeSession()
        _liveSince.value = null
        _state.value = PublishState.Idle
    }

    /**
     * Netzwechsel (WLAN ↔ Mobilfunk): Die ICE-Verbindung hängt an der alten Schnittstelle und stirbt ohnehin – sofort
     * neu verbinden, statt erst den Abbruch abzuwarten.
     */
    fun onNetworkChanged() {
        if (!wantLive) return
        val s = _state.value
        if (s is PublishState.Live || s is PublishState.Reconnecting || s is PublishState.Connecting) reconnect(immediate = true)
    }

    /** Alles freigeben (Kamera, Mikrofon, Quellen). Danach ist der Publisher nicht mehr zu gebrauchen. */
    fun release() {
        if (released) return
        stop()
        released = true
        cameraWanted = false
        preview.target = null
        onWorker {
            closeCapturer()
            runCatching { previewTrack.dispose() }
            runCatching { videoSource.dispose() }
            runCatching { audioSource.dispose() }
            runCatching { textureHelper.dispose() }
        }
        worker.shutdown()
    }

    private suspend fun connect() {
        val t = ticket()
        val id = ++sessionCounter
        val gathered = CompletableDeferred<Unit>()
        val pc = engine.newPeerConnection(Observer(id, gathered))
            ?: throw WebRtcException(WebRtcException.Reason.CONNECTION, "createPeerConnection")
        val videoTrack = engine.factory.createVideoTrack("camera$id", videoSource).apply { setEnabled(!_cameraOff.value) }
        val audioTrack = engine.factory.createAudioTrack("mic$id", audioSource).apply { setEnabled(!_micMuted.value) }
        val init = { RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.SEND_ONLY, listOf(STREAM_ID)) }
        val video = pc.addTransceiver(videoTrack, init())
        pc.addTransceiver(audioTrack, init())
        engine.preferH264(video)
        val s = Session(id, pc, video.sender, videoTrack, audioTrack, null, t.token)
        session = s
        try {
            val offer = pc.createOfferAwait()
            pc.setLocalAwait(offer)
            awaitGathering(gathered)
            val local = pc.localDescription?.description ?: offer.description
            val answer = postOffer(http, t.whipUrl, local, t.token)
            // Ab jetzt gibt es eine Sitzung bei MediaMTX – mit Location, damit stop() sie löschen kann.
            session = Session(id, pc, video.sender, videoTrack, audioTrack, answer.location, t.token)
            pc.setRemoteAwait(SessionDescription(SessionDescription.Type.ANSWER, Sdp.withoutVideoOrientation(answer.sdp)))
            applyEncoding(video.sender, _quality.value)
            // Startwert der Bandbreitenschätzung: sonst beginnt WebRTC bei ~300 kbit/s und braucht Sekunden bis zur
            // eingestellten Qualität – die ersten Sekunden des Streams wären verwaschen.
            runCatching { pc.setBitrate(MIN_BITRATE_BPS, START_BITRATE_BPS, _quality.value.maxBitrateBps) }
        } catch (e: Throwable) {
            if (session?.id == id) closeSession()
            throw e
        }
        watchConnecting(id)
    }

    /** Kommt die Verbindung nach dem Answer nicht binnen Frist zustande (ICE hängt), gilt sie als gescheitert. */
    private fun watchConnecting(id: Int) {
        disconnectTimer?.cancel()
        disconnectTimer = scope.launch {
            delay(CONNECT_TIMEOUT_MS)
            if (session?.id == id && _state.value !is PublishState.Live) onLost(id)
        }
    }

    private fun applyEncoding(sender: RtpSender, q: BroadcastQuality) {
        runCatching {
            val params = sender.parameters
            params.degradationPreference = RtpParameters.DegradationPreference.BALANCED
            params.encodings.forEach { e ->
                e.maxBitrateBps = q.maxBitrateBps
                e.maxFramerate = q.fps
            }
            sender.setParameters(params)
        }.onFailure { WebRtcEngine.log("Bitrate nicht gesetzt: ${it.message}") }
    }

    private fun onConnectionState(id: Int, state: PeerConnection.PeerConnectionState) {
        if (session?.id != id || !wantLive) return
        when (state) {
            PeerConnection.PeerConnectionState.CONNECTED -> {
                disconnectTimer?.cancel()
                if (_liveSince.value == null) _liveSince.value = System.currentTimeMillis()
                _state.value = PublishState.Live
                startStats(id)
            }
            // ICE darf sich kurz erholen (Funkloch, Tunnel); danach als Abbruch werten – wie im Web (7 s).
            PeerConnection.PeerConnectionState.DISCONNECTED -> {
                disconnectTimer?.cancel()
                disconnectTimer = scope.launch {
                    delay(DISCONNECT_GRACE_MS)
                    if (session?.id == id && session?.pc?.connectionState() != PeerConnection.PeerConnectionState.CONNECTED) onLost(id)
                }
            }
            PeerConnection.PeerConnectionState.FAILED, PeerConnection.PeerConnectionState.CLOSED -> onLost(id)
            else -> Unit
        }
    }

    private fun onLost(id: Int) {
        if (session?.id != id || !wantLive) return
        reconnect(immediate = false)
    }

    /**
     * Neu verbinden: alte Sitzung löschen, mit wachsendem Abstand (1 → 15 s) und jeweils frischem Ticket probieren, bis
     * es klappt oder der Nutzer beendet. Nur ein abgelehntes Ticket (keine Freigabe mehr) beendet endgültig.
     */
    private fun reconnect(immediate: Boolean) {
        connectJob?.cancel()
        closeSession()
        connectJob = scope.launch {
            var attempt = 0
            while (isActive && wantLive) {
                attempt++
                _state.value = PublishState.Reconnecting(attempt)
                if (!(immediate && attempt == 1)) delay(backoff(attempt))
                try {
                    connect()
                    return@launch
                } catch (e: CancellationException) {
                    throw e
                } catch (e: WebRtcException) {
                    if (e.reason in FATAL) {
                        fail(e)
                        return@launch
                    }
                    WebRtcEngine.log("Neuverbindung $attempt gescheitert: ${e.message}")
                } catch (e: Exception) {
                    WebRtcEngine.log("Neuverbindung $attempt gescheitert: ${e.message}")
                }
            }
        }
    }

    private fun backoff(attempt: Int): Long = (1_000L shl (attempt - 1).coerceAtMost(4)).coerceAtMost(15_000L)

    private fun fail(e: WebRtcException) {
        wantLive = false
        closeSession()
        _liveSince.value = null
        _state.value = PublishState.Failed(e)
    }

    private fun startStats(id: Int) {
        statsJob?.cancel()
        meter.reset()
        statsJob = scope.launch {
            while (isActive) {
                val s = session?.takeIf { it.id == id } ?: break
                val report = runCatching { s.pc.statsAwait() }.getOrNull()
                if (report != null && session?.id == id) _stats.value = publishStats(report, meter)
                delay(STATS_MS)
            }
        }
    }

    /** Sitzung beenden: DELETE an MediaMTX, Verbindung und Tracks abbauen (auf dem Worker – dispose() blockiert). */
    private fun closeSession() {
        statsJob?.cancel()
        statsJob = null
        disconnectTimer?.cancel()
        disconnectTimer = null
        _stats.value = null
        val s = session ?: return
        session = null
        deleteSession(http, s.location, s.token)
        onWorker {
            runCatching { s.pc.dispose() }
            runCatching { s.videoTrack.dispose() }
            runCatching { s.audioTrack.dispose() }
        }
    }

    /** Ereignisse der Verbindung kommen auf dem Signal-Thread von WebRTC – auf den Haupt-Thread umleiten. */
    private inner class Observer(private val id: Int, private val gathered: CompletableDeferred<Unit>) : PeerConnection.Observer {
        override fun onIceGatheringChange(state: PeerConnection.IceGatheringState?) {
            if (state == PeerConnection.IceGatheringState.COMPLETE) gathered.complete(Unit)
        }

        override fun onConnectionChange(newState: PeerConnection.PeerConnectionState?) {
            newState ?: return
            scope.launch { onConnectionState(id, newState) }
        }

        override fun onSignalingChange(state: PeerConnection.SignalingState?) = Unit
        override fun onIceConnectionChange(state: PeerConnection.IceConnectionState?) = Unit
        override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
        override fun onIceCandidate(candidate: IceCandidate?) = Unit
        override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>?) = Unit
        override fun onSelectedCandidatePairChanged(event: CandidatePairChangeEvent?) = Unit
        override fun onAddStream(stream: MediaStream?) = Unit
        override fun onRemoveStream(stream: MediaStream?) = Unit
        override fun onDataChannel(channel: DataChannel?) = Unit
        override fun onRenegotiationNeeded() = Unit
        override fun onAddTrack(receiver: RtpReceiver?, streams: Array<out MediaStream>?) = Unit
    }

    private companion object {
        const val STREAM_ID = "meshtube"
        const val STATS_MS = 2_000L
        const val DISCONNECT_GRACE_MS = 7_000L
        const val CONNECT_TIMEOUT_MS = 15_000L
        const val MIN_BITRATE_BPS = 300_000
        const val START_BITRATE_BPS = 1_200_000

        /** Damit ist ein neuer Versuch zwecklos – endgültig aufgeben statt endlos zu probieren. */
        val FATAL = setOf(WebRtcException.Reason.UNAUTHORIZED, WebRtcException.Reason.NOT_CONFIGURED, WebRtcException.Reason.DEVICE)
    }
}
