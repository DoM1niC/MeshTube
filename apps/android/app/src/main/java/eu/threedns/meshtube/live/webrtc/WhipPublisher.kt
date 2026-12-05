package eu.threedns.meshtube.live.webrtc

import android.content.Context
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
import org.webrtc.AudioSource
import org.webrtc.AudioTrack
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

/** Zustand des Sendens. */
sealed interface PublishState {
    /** Nicht live (Vorschau läuft, sofern die Kamera offen ist). */
    data object Idle : PublishState

    /** Erster Verbindungsaufbau. */
    data object Connecting : PublishState

    data object Live : PublishState

    /**
     * Verbindung abgerissen. [attempt] 0 = ICE-Neustart in derselben Sitzung (der Stream bleibt bei MediaMTX stehen),
     * ab 1 = Neuaufbau mit frischem Ticket.
     */
    data class Reconnecting(val attempt: Int) : PublishState

    /** Aufgegeben – die Vorschau bleibt, „Live gehen“ startet neu. */
    data class Failed(val error: WebRtcException) : PublishState
}

/** Ticket fürs Senden: WHIP-Adresse + kurzlebiges Bearer-Token (`/live/studio/:id/publish-ticket`). */
data class PublishTicket(val whipUrl: String, val token: String)

/** Zoom der aktuellen Kameraseite: Bereich und Stufen zum Antippen (0,5×, 1×, 2× …). */
data class ZoomInfo(val min: Float, val max: Float, val presets: List<Float>)

/**
 * Live gehen per WHIP (WebRTC-HTTP Ingest) an MediaMTX – wie das Browser-Publishing im Web-Dashboard: Kamera (Camera2,
 * vorn/hinten, mit Zoom über alle Linsen) und Mikrofon, Non-Trickle-Offer per POST, Codec nach Wahl (H.264, sonst
 * H.265/AV1, wenn das Gerät sie in Hardware kodiert). Reißt die Leitung ab oder wechselt das Netz (Handy!), zuerst ein
 * ICE-Neustart in derselben Sitzung ([iceRestart]: PATCH an die `Location`) – MediaMTX sieht den Sender dann gar nicht
 * erst verschwinden. Erst wenn der nicht trägt, Neuaufbau mit neuem Ticket. Beim Beenden ein DELETE auf die Sitzung,
 * damit MediaMTX den Stream sofort als beendet sieht statt erst nach dem ICE-Timeout.
 *
 * Aufbau: EINE Videoquelle (Kamera) und EINE Tonquelle für die ganze Lebensdauer; je Verbindung eigene Tracks darauf
 * (ein abgebrochener Versuch reißt so nichts mit, was die Vorschau braucht). Die Vorschau bekommt die Kamerabilder
 * direkt ([ZoomCamera]), nicht über die Quelle – deren Anpassungen an den Encoder sähe man sonst als Springen.
 * Zustände nur auf dem Haupt-Thread ([scope]); Abbau auf einem eigenen Thread, damit blockierende Aufrufe (Verbindung
 * abbauen, Kamera schließen) die Oberfläche nicht anhalten. Auflösung, Bildrate, Codec und Bitraten bleiben gemerkt.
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
    private val store = BroadcastSettingsStore(appContext)

    private val _state = MutableStateFlow<PublishState>(PublishState.Idle)
    val state: StateFlow<PublishState> = _state.asStateFlow()

    private val _stats = MutableStateFlow<PublishStats?>(null)

    /** Kennzahlen der laufenden Verbindung (alle 2 s), null = nicht verbunden. */
    val stats: StateFlow<PublishStats?> = _stats.asStateFlow()

    private val _micMuted = MutableStateFlow(false)
    val micMuted: StateFlow<Boolean> = _micMuted.asStateFlow()

    private val _cameraOff = MutableStateFlow(false)
    val cameraOff: StateFlow<Boolean> = _cameraOff.asStateFlow()

    /** Codecs, die dieses Gerät in Hardware sendet (leer = nur VP8 in Software). */
    val codecs: List<BroadcastCodec> = engine.sendCodecs

    private val _settings = MutableStateFlow(store.load().let { s -> if (s.codec in codecs) s else s.copy(codec = codecs.firstOrNull() ?: BroadcastCodec.H264) })

    /** Auflösung, Bildrate, Codec, Bitraten – gemerkt über das Senden hinaus. */
    val settings: StateFlow<BroadcastSettings> = _settings.asStateFlow()

    private val _qualities = MutableStateFlow(listOf(BroadcastQuality.SD, BroadcastQuality.HD))

    /** Stufen, die die aktuelle Kamera kann (1080p nur, wenn sie es liefert). */
    val qualities: StateFlow<List<BroadcastQuality>> = _qualities.asStateFlow()

    private val _frameRates = MutableStateFlow(listOf(30))

    /** Bildraten, die die Kamera bei der gewählten Auflösung fest liefern kann. */
    val frameRates: StateFlow<List<Int>> = _frameRates.asStateFlow()

    private val _frontCamera = MutableStateFlow(true)

    /** Frontkamera aktiv – die Vorschau wird dann gespiegelt (wie ein Spiegel; gesendet wird ungespiegelt). */
    val frontCamera: StateFlow<Boolean> = _frontCamera.asStateFlow()

    private val _zoom = MutableStateFlow(1f)

    /** Eingestellter Zoom (1 = Hauptkamera). */
    val zoom: StateFlow<Float> = _zoom.asStateFlow()

    private val _zoomInfo = MutableStateFlow<ZoomInfo?>(null)

    /** Zoombereich der aktuellen Seite, null = kein Zoom möglich. */
    val zoomInfo: StateFlow<ZoomInfo?> = _zoomInfo.asStateFlow()

    private val _cameraError = MutableStateFlow<String?>(null)

    /** Kamera ließ sich nicht öffnen oder wurde getrennt (andere App, Sperre) – Text fürs Log/Hinweis. */
    val cameraError: StateFlow<String?> = _cameraError.asStateFlow()

    /** Zeitpunkt, seit dem ununterbrochen gesendet wird (für die Laufzeit), null = nicht live. */
    private val _liveSince = MutableStateFlow<Long?>(null)
    val liveSince: StateFlow<Long?> = _liveSince.asStateFlow()

    /** Kann dieses Gerät einen HLS-tauglichen Codec senden? Sonst bleiben HLS-Zuschauer und Standbild schwarz (Hinweis). */
    val canSendH264: Boolean get() = codecs.isNotEmpty()

    /** Ausgang der Vorschau für die Bildfläche ([WebRtcVideo]). */
    val preview = ProxyVideoSink()

    private val textureHelper: SurfaceTextureHelper = SurfaceTextureHelper.create("MeshTube-Capture", engine.egl.eglBaseContext)
    private val videoSource: VideoSource = engine.factory.createVideoSource(false)
    private val audioSource: AudioSource = engine.factory.createAudioSource(MediaConstraints())

    private val camera = ZoomCamera(
        appContext,
        preview,
        object : ZoomCamera.Listener {
            override fun onStarted(side: CameraSide, zoom: Float) {
                scope.launch {
                    _cameraError.value = null
                    showSide(side)
                    _zoom.value = zoom
                }
            }

            override fun onZoom(zoom: Float) {
                scope.launch { _zoom.value = zoom }
            }

            override fun onError(message: String) {
                WebRtcEngine.log("Kamera: $message")
                scope.launch { _cameraError.value = message }
            }
        },
    )

    /** Gibt es überhaupt eine Kamera? (Fernseher, manche Tablets: nein.) */
    val hasCamera: Boolean = camera.sides.isNotEmpty()

    /** Vorn UND hinten – sonst gibt es nichts umzuschalten. */
    val canSwitchCamera: Boolean = camera.sides.any { it.front } && camera.sides.any { !it.front }

    /** GL-Kontext für die Bildfläche. */
    val eglContext: org.webrtc.EglBase.Context get() = engine.egl.eglBaseContext

    /** Gerade offen (oder im Öffnen) – Haupt-Thread. */
    private var cameraWanted = false

    /** Hauptkamera der aktuellen Seite (für die Auswahl von Auflösung und Bildrate). Vor `init` – das setzt sie. */
    private var cameraLens: CameraLens? = null

    /**
     * Was der Nutzer gewählt hat – auch wenn die aktuelle Kamera es nicht kann (Frontkamera ohne 1080p/60 fps). Gilt
     * dann die nächstbeste Stufe, und zurück auf der anderen Kamera wieder der Wunsch; gemerkt wird nur der Wunsch.
     */
    private var wantedQuality = _settings.value.quality
    private var wantedFps = _settings.value.fps

    /** Live gewünscht (zwischen „Live gehen“ und „Beenden“) – Haupt-Thread. */
    private var wantLive = false
    private var session: Session? = null
    private var sessionCounter = 0
    private var connectJob: Job? = null
    private var statsJob: Job? = null
    private var disconnectTimer: Job? = null

    /** Laufender ICE-Neustart – höchstens einer zur Zeit. */
    private var restartJob: Job? = null

    /** Während eines Neustarts wechselte das Netz erneut: danach gleich noch einmal (die Kandidaten sind veraltet). */
    private var restartAgain = false

    /** Neustart wartet auf ein Netz – so lange, wie MediaMTX die Sitzung hält, danach Neuaufbau. */
    private var offlineTimer: Job? = null
    private var released = false
    private val meter = RateMeter()

    private class Session(
        val id: Int,
        val pc: PeerConnection,
        val signals: IceSignals,
        val videoSender: RtpSender,
        val videoTrack: VideoTrack,
        val audioTrack: AudioTrack,
        val location: String?,
        val token: String,
    )

    init {
        camera.initialize(textureHelper, appContext, videoSource.capturerObserver)
        camera.initialSide?.let { showSide(it) }
    }

    /**
     * Arbeit auf dem Abbau-Thread. Nach [release] still verworfen – ein später Rückruf darf nicht mit
     * RejectedExecutionException abstürzen.
     */
    private fun onWorker(block: () -> Unit) {
        bestEffort { worker.execute(block) }
    }

    // ---------------------------------------------------------------- Kamera

    /** Kamera öffnen (Vorschau). Ohne Erlaubnis oder Kamera passiert nichts. */
    fun startCamera() {
        if (released || cameraWanted || !hasCamera) return
        cameraWanted = true
        _cameraError.value = null
        val s = _settings.value
        camera.startCapture(s.quality.width, s.quality.height, s.fps)
    }

    /**
     * Kamera schließen (Bildschirm verlassen, App im Hintergrund OHNE Stream) – nicht während des Sendens: Da hält der
     * Vordergrund-Dienst sie bewusst offen.
     */
    fun stopCamera() {
        if (!cameraWanted || wantLive) return
        cameraWanted = false
        camera.stopCapture()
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
        camera.restart()
    }

    /** Vorn ↔ hinten (der Zoom beginnt dort bei 1×). */
    fun switchCamera() {
        if (!canSwitchCamera || released) return
        camera.selectSide(!_frontCamera.value)
    }

    /** Zoom setzen (Stufe antippen); die Kamera grenzt ihn auf ihren Bereich ein. */
    fun setZoom(value: Float) {
        val info = _zoomInfo.value ?: return
        val clamped = value.coerceIn(info.min, info.max)
        // Sofort anzeigen, die Kamera zieht nach (und meldet den tatsächlichen Wert).
        _zoom.value = clamped
        camera.setZoom(clamped)
    }

    /** Pinch: um [factor] vergrößern bzw. verkleinern. */
    fun zoomBy(factor: Float) = setZoom(_zoom.value * factor)

    /** Seite übernehmen: Spiegelung der Vorschau, Zoombereich, was Auflösung und Bildrate hier hergeben. */
    private fun showSide(side: CameraSide) {
        _frontCamera.value = side.front
        _zoomInfo.value = if (side.canZoom) ZoomInfo(side.zoomMin, side.zoomMax, side.presets) else null
        val lens = side.primary
        val list = BroadcastQuality.entries.filter { q -> q != BroadcastQuality.FULL_HD || lens.supports(q.width, q.height, 30) }
        _qualities.value = list
        cameraLens = lens
        val quality = if (wantedQuality in list) wantedQuality else BroadcastQuality.HD
        applySettings(_settings.value.copy(quality = quality, fps = fitFps(lens, quality, wantedFps)), persist = false)
    }

    /** [wanted] Bilder/s, wenn die Kamera sie bei [q] fest liefert, sonst 30 (bzw. die nächstkleinere). */
    private fun fitFps(lens: CameraLens?, q: BroadcastQuality, wanted: Int): Int {
        val rates = lens?.frameRates(q.width, q.height)?.ifEmpty { null } ?: listOf(30)
        _frameRates.value = rates
        return when {
            wanted in rates -> wanted
            30 in rates -> 30
            else -> rates.lastOrNull { it < wanted } ?: rates.first()
        }
    }

    /** Auflösung wechseln – auch während des Sendens (ohne Neuverbindung: Kamera-Format und Bitrate-Obergrenze). */
    fun setQuality(q: BroadcastQuality) {
        if (released || q !in _qualities.value) return
        wantedQuality = q
        applySettings(_settings.value.copy(quality = q, fps = fitFps(cameraLens, q, wantedFps)))
    }

    /** Bildrate wechseln – auch während des Sendens. */
    fun setFrameRate(fps: Int) {
        if (released || fps !in _frameRates.value) return
        wantedFps = fps
        applySettings(_settings.value.copy(fps = fps))
    }

    /** Eigene Bitrate für [q] (kbit/s), null = zurück zur Vorgabe. Gilt sofort. */
    fun setBitrate(q: BroadcastQuality, kbps: Int?) {
        if (released) return
        val current = _settings.value
        val bitrates = if (kbps == null) current.bitrates - q else current.bitrates + (q to kbps.coerceIn(q.minKbps, q.maxKbps))
        applySettings(current.copy(bitrates = bitrates))
    }

    /** Codec fürs nächste Live gehen (eine laufende Verbindung bleibt, wie sie ausgehandelt ist). */
    fun setCodec(codec: BroadcastCodec) {
        if (released || codec !in codecs) return
        applySettings(_settings.value.copy(codec = codec))
    }

    /** Übernehmen: Kamera-Format und Encoder nachziehen; [persist] = eine Wahl des Nutzers (sonst nur angepasst). */
    private fun applySettings(next: BroadcastSettings, persist: Boolean = true) {
        val previous = _settings.value
        _settings.value = next
        if (persist) store.save(next.copy(quality = wantedQuality, fps = wantedFps))
        if (next.quality != previous.quality || next.fps != previous.fps) {
            camera.changeCaptureFormat(next.quality.width, next.quality.height, next.fps)
        }
        session?.let { s ->
            applyEncoding(s.videoSender, next)
            if (next.bitrateKbps() != previous.bitrateKbps()) bestEffort { s.pc.setBitrate(MIN_BITRATE_BPS, null, next.bitrateKbps() * 1000) }
        }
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
     * per ICE-Neustart auf das neue Netz umziehen, statt erst den Abbruch abzuwarten. Läuft gerade ein Auf- oder
     * Neuaufbau, diesen sofort neu beginnen (wie bisher).
     */
    fun onNetworkChanged() {
        if (!wantLive) return
        val s = _state.value
        when {
            canRestartIce() -> restartIce()
            s is PublishState.Live || s is PublishState.Reconnecting || s is PublishState.Connecting -> reconnect(immediate = true)
        }
    }

    /** Alles freigeben (Kamera, Mikrofon, Quellen). Danach ist der Publisher nicht mehr zu gebrauchen. */
    fun release() {
        if (released) return
        stop()
        released = true
        cameraWanted = false
        preview.target = null
        onWorker {
            camera.dispose()
            bestEffort { videoSource.dispose() }
            bestEffort { audioSource.dispose() }
            bestEffort { textureHelper.dispose() }
        }
        worker.shutdown()
    }

    private suspend fun connect() {
        val t = ticket()
        val id = ++sessionCounter
        val signals = IceSignals()
        val pc = engine.newPeerConnection(Observer(id, signals))
            ?: throw WebRtcException(WebRtcException.Reason.CONNECTION, "createPeerConnection")
        val videoTrack = engine.factory.createVideoTrack("camera$id", videoSource).apply { setEnabled(!_cameraOff.value) }
        val audioTrack = engine.factory.createAudioTrack("mic$id", audioSource).apply { setEnabled(!_micMuted.value) }
        val init = { RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.SEND_ONLY, listOf(STREAM_ID)) }
        val video = pc.addTransceiver(videoTrack, init())
        pc.addTransceiver(audioTrack, init())
        engine.preferCodec(video, _settings.value.codec)
        val s = Session(id, pc, signals, video.sender, videoTrack, audioTrack, null, t.token)
        session = s
        try {
            val offer = pc.createOfferAwait()
            pc.setLocalAwait(offer)
            signals.awaitGathered()
            val local = pc.localDescription?.description ?: offer.description
            val answer = postOffer(http, t.whipUrl, local, t.token)
            // Ab jetzt gibt es eine Sitzung bei MediaMTX – mit Location, damit ein ICE-Neustart sie erreicht und stop()
            // sie löschen kann.
            session = Session(id, pc, signals, video.sender, videoTrack, audioTrack, answer.location, t.token)
            pc.setRemoteAwait(SessionDescription(SessionDescription.Type.ANSWER, Sdp.withoutVideoOrientation(answer.sdp)))
            val settings = _settings.value
            applyEncoding(video.sender, settings)
            // Startwert der Bandbreitenschätzung: sonst beginnt WebRTC bei ~300 kbit/s und braucht Sekunden bis zur
            // eingestellten Qualität – die ersten Sekunden des Streams wären verwaschen.
            val max = settings.bitrateKbps() * 1000
            bestEffort { pc.setBitrate(MIN_BITRATE_BPS, START_BITRATE_BPS.coerceAtMost(max), max) }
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

    /**
     * Obergrenzen an den Encoder. Die Auflösung bleibt die gewählte (MAINTAIN_RESOLUTION): Reicht die Leitung oder
     * die Rechenkraft nicht, senkt WebRTC Bildrate und Schärfe statt die Auflösung zu stufen – jede Stufe hieße einen
     * Auflösungswechsel mitten im Stream (HLS und Aufnahme vertragen das schlecht), und auf heiß laufenden Handys
     * (Pixel) wechselte sie im Sekundentakt.
     */
    private fun applyEncoding(sender: RtpSender, s: BroadcastSettings) {
        runCatching {
            val params = sender.parameters
            params.degradationPreference = RtpParameters.DegradationPreference.MAINTAIN_RESOLUTION
            params.encodings.forEach { e ->
                e.maxBitrateBps = s.bitrateKbps() * 1000
                e.maxFramerate = s.fps
            }
            sender.setParameters(params)
        }.onFailure { WebRtcEngine.log("Bitrate nicht gesetzt: ${it.message}") }
    }

    private fun onConnectionState(id: Int, state: PeerConnection.PeerConnectionState) {
        if (session?.id != id || !wantLive) return
        val restarting = restartJob?.isActive == true
        when (state) {
            PeerConnection.PeerConnectionState.CONNECTED -> {
                disconnectTimer?.cancel()
                offlineTimer?.cancel()
                if (_liveSince.value == null) _liveSince.value = System.currentTimeMillis()
                // Während eines ICE-Neustarts entscheidet der Neustart selbst, ob der neue Weg trägt.
                if (!restarting) _state.value = PublishState.Live
                if (statsJob?.isActive != true) startStats(id)
            }
            // Während eines Neustarts gehören Aussetzer zu ihm (er hat seine eigene Frist).
            PeerConnection.PeerConnectionState.DISCONNECTED -> if (!restarting) {
                // Kurz Luft lassen (ein einzelner Aussetzer heilt sich oft selbst), dann ICE-Neustart; ohne Sitzung zum
                // Neustarten wie früher eine Frist und danach Neuaufbau – wie im Web (7 s).
                disconnectTimer?.cancel()
                disconnectTimer = scope.launch {
                    delay(if (canRestartIce()) DISCONNECT_RESTART_MS else DISCONNECT_GRACE_MS)
                    if (session?.id != id || session?.pc?.connectionState() == PeerConnection.PeerConnectionState.CONNECTED) return@launch
                    if (canRestartIce()) restartIce() else onLost(id)
                }
            }
            PeerConnection.PeerConnectionState.FAILED -> if (!restarting) {
                if (canRestartIce()) restartIce() else onLost(id)
            }
            PeerConnection.PeerConnectionState.CLOSED -> onLost(id)
            else -> Unit
        }
    }

    private fun onLost(id: Int) {
        if (session?.id != id || !wantLive) return
        reconnect(immediate = false)
    }

    /**
     * Lässt sich die laufende Sitzung per ICE-Neustart retten? Nur, wenn MediaMTX eine Sitzungsadresse genannt hat und
     * gerade gesendet wurde (bzw. schon ein Neustart dran ist) – während eines Auf- oder Neuaufbaus nicht, der ist
     * ohnehin frisch.
     */
    private fun canRestartIce(): Boolean {
        val s = session ?: return false
        val state = _state.value
        return wantLive && s.location != null && connectJob?.isActive != true &&
            (state == PublishState.Live || state == PublishState.Reconnecting(ICE_RESTART))
    }

    /**
     * ICE-Neustart der laufenden Sitzung (Auslöser: Netzwechsel, ICE „disconnected“/„failed“). Höchstens einer zur
     * Zeit; kommt währenddessen der nächste Netzwechsel, folgt gleich danach noch einer. Ohne Netz wartet er auf das
     * nächste ([onNetworkChanged]) – höchstens [OFFLINE_WAIT_MS], länger hält MediaMTX die Sitzung nicht. Trägt er nicht
     * (Sitzung weg, Fehler, kein CONNECTED binnen 10 s), Neuaufbau mit frischem Ticket.
     */
    private fun restartIce() {
        val s = session ?: return
        val location = s.location ?: return
        if (!wantLive || released) return
        if (restartJob?.isActive == true) {
            restartAgain = true
            return
        }
        disconnectTimer?.cancel()
        _state.value = PublishState.Reconnecting(ICE_RESTART)
        if (!hasActiveNetwork(appContext)) {
            WebRtcEngine.log("ICE-Neustart wartet auf ein Netz")
            if (offlineTimer?.isActive != true) {
                offlineTimer = scope.launch {
                    delay(OFFLINE_WAIT_MS)
                    if (session?.id == s.id && s.pc.connectionState() != PeerConnection.PeerConnectionState.CONNECTED) onLost(s.id)
                }
            }
            return
        }
        offlineTimer?.cancel()
        restartAgain = false
        restartJob = scope.launch {
            val ok = iceRestart(http, s.pc, location, s.signals, isCurrent = { session?.id == s.id })
            if (session?.id != s.id || !wantLive) return@launch
            restartJob = null
            when {
                !ok -> {
                    WebRtcEngine.log("ICE-Neustart trägt nicht – Neuaufbau")
                    reconnect(immediate = true)
                }
                restartAgain -> restartIce()
                else -> {
                    disconnectTimer?.cancel()
                    _state.value = PublishState.Live
                }
            }
        }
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
        // Ein laufender Neustart endet mit (vor dem Freigeben der Verbindung – er greift sonst auf eine tote zu).
        restartJob?.cancel()
        restartJob = null
        restartAgain = false
        offlineTimer?.cancel()
        offlineTimer = null
        _stats.value = null
        val s = session ?: return
        session = null
        deleteSession(http, s.location, s.token)
        onWorker {
            bestEffort { s.pc.dispose() }
            bestEffort { s.videoTrack.dispose() }
            bestEffort { s.audioTrack.dispose() }
        }
    }

    /** Ereignisse der Verbindung kommen auf dem Signal-Thread von WebRTC – auf den Haupt-Thread umleiten. */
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
        const val STREAM_ID = "meshtube"
        const val STATS_MS = 2_000L
        const val DISCONNECT_GRACE_MS = 7_000L

        /** „disconnected“ so lange abwarten, bevor der ICE-Neustart beginnt (ein Aussetzer heilt sich oft selbst). */
        const val DISCONNECT_RESTART_MS = 1_500L

        /** Ohne Netz höchstens so lange auf ein neues warten – pion gibt die Sitzung nach ~30 s ohne ICE auf. */
        const val OFFLINE_WAIT_MS = 20_000L

        /** [PublishState.Reconnecting.attempt] für den ICE-Neustart in derselben Sitzung. */
        const val ICE_RESTART = 0
        const val CONNECT_TIMEOUT_MS = 15_000L
        const val MIN_BITRATE_BPS = 300_000
        const val START_BITRATE_BPS = 1_200_000

        /** Damit ist ein neuer Versuch zwecklos – endgültig aufgeben statt endlos zu probieren. */
        val FATAL = setOf(WebRtcException.Reason.UNAUTHORIZED, WebRtcException.Reason.NOT_CONFIGURED, WebRtcException.Reason.DEVICE)
    }
}
