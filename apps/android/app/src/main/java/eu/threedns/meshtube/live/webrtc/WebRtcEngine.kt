package eu.threedns.meshtube.live.webrtc

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaRecorder
import android.util.Log
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.HardwareVideoEncoderFactory
import org.webrtc.MediaStreamTrack
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpCapabilities
import org.webrtc.RtpTransceiver
import org.webrtc.VideoFrame
import org.webrtc.VideoSink
import org.webrtc.audio.JavaAudioDeviceModule

/**
 * EINE WebRTC-Grundausstattung für den ganzen Prozess: GL-Kontext (EglBase), Ton-Modul und PeerConnectionFactory.
 * Entsteht erst beim ersten Gebrauch (Live gehen, WHEP-Wiedergabe) – das Laden der nativen Bibliothek kostet Zeit und
 * Speicher, die wer nur Videos schaut nie bezahlen soll. Danach bleibt sie bis zum Prozessende: Eine Fabrik je
 * Verbindung neu aufzubauen hieße jedes Mal Threads, Codec-Listen und das Ton-Modul neu anzulegen.
 */
object WebRtcEngine {
    @Volatile
    private var instance: Engine? = null

    fun get(context: Context): Engine = instance ?: synchronized(this) {
        instance ?: Engine(context.applicationContext).also { instance = it }
    }

    class Engine internal constructor(context: Context) {
        /**
         * Gemeinsamer GL-Kontext: Kamera-Textur, Hardware-Encoder, Hardware-Decoder und Renderer teilen ihn – so laufen
         * die Bilder als Textur durch, ohne Umweg über den Hauptspeicher.
         */
        val egl: EglBase = EglBase.create()

        private val audio: JavaAudioDeviceModule

        val factory: PeerConnectionFactory

        /**
         * Codecs, die dieses Gerät in HARDWARE kodiert (Reihenfolge H.264, H.265, AV1). Leer = WebRTC fällt auf VP8
         * (Software) zurück – siehe [preferCodec].
         */
        val sendCodecs: List<BroadcastCodec>

        init {
            PeerConnectionFactory.initialize(
                PeerConnectionFactory.InitializationOptions.builder(context).createInitializationOptions(),
            )
            audio = JavaAudioDeviceModule.builder(context)
                // Ansehen (WHEP) ist Medienwiedergabe, kein Telefonat: Lautstärketasten regeln die Medienlautstärke,
                // und der Ton kommt aus dem Lautsprecher statt aus der Hörmuschel.
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE)
                        .build(),
                )
                // Senden: das normale Mikrofon statt der Sprach-Strecke für Telefonate – die beschneidet und filtert
                // auf vielen Geräten stark. Rauschunterdrückung und Pegel macht WebRTC selbst (Software).
                .setAudioSource(MediaRecorder.AudioSource.MIC)
                .setUseHardwareAcousticEchoCanceler(false)
                .setUseHardwareNoiseSuppressor(false)
                // OBS & Co. senden oft Stereo – nicht auf Mono zusammenlegen.
                .setUseStereoOutput(true)
                .setAudioRecordErrorCallback(object : JavaAudioDeviceModule.AudioRecordErrorCallback {
                    override fun onWebRtcAudioRecordInitError(message: String?) = log("Mikrofon: $message")
                    override fun onWebRtcAudioRecordStartError(code: JavaAudioDeviceModule.AudioRecordStartErrorCode?, message: String?) =
                        log("Mikrofon-Start: $code $message")
                    override fun onWebRtcAudioRecordError(message: String?) = log("Mikrofon: $message")
                })
                .setAudioTrackErrorCallback(object : JavaAudioDeviceModule.AudioTrackErrorCallback {
                    override fun onWebRtcAudioTrackInitError(message: String?) = log("Ton: $message")
                    override fun onWebRtcAudioTrackStartError(code: JavaAudioDeviceModule.AudioTrackStartErrorCode?, message: String?) =
                        log("Ton-Start: $code $message")
                    override fun onWebRtcAudioTrackError(message: String?) = log("Ton: $message")
                })
                .createAudioDeviceModule()
            // Hardware-Encoder/-Decoder (MediaCodec) mit Software-Rückfall (libvpx, dav1d bzw. der Software-Decoder des
            // Systems für H.264). H.264 High nur zusätzlich – bevorzugt wird Constrained Baseline (siehe preferH264).
            val encoders = DefaultVideoEncoderFactory(egl.eglBaseContext, true, true)
            factory = PeerConnectionFactory.builder()
                .setAudioDeviceModule(audio)
                .setVideoEncoderFactory(encoders)
                .setVideoDecoderFactory(DefaultVideoDecoderFactory(egl.eglBaseContext))
                .createPeerConnectionFactory()
            // Ab Android 10 entscheidet MediaCodecInfo.isHardwareAccelerated – die Hardware-Fabrik listet nur solche.
            // (Die gemeinsame Fabrik oben nennt auch Software-AV1; das schafft auf dem Handy kein Live-Bild.)
            val hardware = runCatching { HardwareVideoEncoderFactory(egl.eglBaseContext, true, true).supportedCodecs }
                .getOrDefault(emptyArray())
                .mapTo(HashSet()) { it.name.uppercase() }
            sendCodecs = BroadcastCodec.entries.filter { it.sdpName in hardware }
        }

        /**
         * Neue Verbindung wie im Browser (`new RTCPeerConnection()`): ohne STUN/TURN – MediaMTX nennt seine Adressen im
         * Answer, und die eigenen Host-Kandidaten genügen ihm (es antwortet an die Adresse, von der die Pakete kommen).
         * Kandidaten werden nur einmal gesammelt (Non-Trickle, das ganze Offer geht in EINEM POST raus).
         */
        fun newPeerConnection(observer: PeerConnection.Observer): PeerConnection? {
            val config = PeerConnection.RTCConfiguration(emptyList()).apply {
                sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
                continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_ONCE
                bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
                rtcpMuxPolicy = PeerConnection.RtcpMuxPolicy.REQUIRE
            }
            return factory.createPeerConnection(config, observer)
        }

        /**
         * Gewählten Codec zuerst, H.264 als Ausweg dahinter – wie `preferH264` im Web: MediaMTX kann VP8 nicht nach HLS
         * ausspielen; mit VP8 blieben der HLS-Fallback der Zuschauer und das Live-Standbild schwarz. Kennt MediaMTX den
         * gewählten Codec nicht (ältere Version), nimmt es so den nächsten. Unter den H.264-Varianten zuerst
         * packetization-mode=1 und Constrained Baseline (42e0…): die versteht jede Gegenstelle, High nur als Ausweg.
         * Ohne Hardware-Encoder (manche Geräte, der Emulator) bleibt die Standard-Reihenfolge – reines WebRTC geht trotzdem.
         */
        fun preferCodec(transceiver: RtpTransceiver, codec: BroadcastCodec) {
            val caps: RtpCapabilities = factory.getRtpSenderCapabilities(MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO) ?: return
            val wanted = listOf(codec, BroadcastCodec.H264).distinct().filter { it in sendCodecs }
            if (wanted.isEmpty()) return
            val first = wanted.flatMap { c -> caps.codecs.filter { it.name.equals(c.sdpName, ignoreCase = true) }.sortedWith(h264Order) }
            if (first.isEmpty()) return
            runCatching { transceiver.setCodecPreferences(first + caps.codecs.filter { it !in first }) }
                .onFailure { log("Codec-Reihenfolge nicht gesetzt: ${it.message}") }
        }

        private val h264Order = compareBy<RtpCapabilities.CodecCapability>(
            { it.name.equals(H264, ignoreCase = true) && it.parameters["packetization-mode"] != "1" },
            { it.name.equals(H264, ignoreCase = true) && it.parameters["profile-level-id"]?.lowercase()?.startsWith("42") != true },
        )
    }

    private const val H264 = "H264"
    internal const val TAG = "MeshTube-WebRTC"

    internal fun log(message: String) {
        Log.w(TAG, message)
    }
}

/**
 * Zwischenstück zwischen Track und Bildfläche: Der Track bekommt EINMAL diese Senke, die Oberfläche hängt sich an und
 * ab ([target]) – auch wenn sie neu entsteht (Vollbild, Bild-im-Bild, Drehen), ohne den Track anzufassen. Frames kommen
 * auf WebRTC-Threads; die Bildfläche selbst ist dafür gebaut (SurfaceViewRenderer verwirft Frames nach release()).
 */
class ProxyVideoSink : VideoSink {
    @Volatile
    var target: VideoSink? = null

    /**
     * [sink] abhängen – aber nur, wenn er noch dran ist: Beim Wechsel (Vollbild ↔ Seite) entsteht die neue Fläche,
     * bevor die alte verschwindet; deren Abmelden darf die neue nicht abhängen.
     */
    @Synchronized
    fun detach(sink: VideoSink) {
        if (target === sink) target = null
    }

    override fun onFrame(frame: VideoFrame) {
        target?.onFrame(frame)
    }
}
