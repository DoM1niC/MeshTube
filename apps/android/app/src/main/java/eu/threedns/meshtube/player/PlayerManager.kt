package eu.threedns.meshtube.player

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.net.toUri
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DecoderReuseEvaluation
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.mediacodec.MediaCodecDecoderException
import androidx.media3.exoplayer.mediacodec.MediaCodecRenderer
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.source.MediaSource
import eu.threedns.meshtube.offline.OfflineVideos
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture
import eu.threedns.meshtube.data.NetworkMonitor
import eu.threedns.meshtube.data.api.ApiClient
import eu.threedns.meshtube.data.api.AuthInterceptor
import eu.threedns.meshtube.data.api.Caption
import eu.threedns.meshtube.data.api.MeshTubeApi
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.data.settings.SettingsRepository
import eu.threedns.meshtube.data.settings.VideoQuality
import eu.threedns.meshtube.util.TvSupport
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import java.util.Collections
import java.util.WeakHashMap
import java.util.concurrent.ConcurrentHashMap

/** Was der gemeinsame Player gerade spielt. */
data class PlaybackItem(
    val kind: Kind,
    /** Video-ID bzw. Kanal-Handle (Live). */
    val id: String,
    val title: String,
    val subtitle: String,
    /** Absolute Adressen (schon über [ApiClient.resolve] aufgelöst). */
    val url: String,
    val artworkUrl: String? = null,
    /** Föderiert: Ausweg über den Proxy der eigenen Instanz, wenn die Gegenseite (CORS, Netz) scheitert. */
    val fallbackUrl: String? = null,
    /** Live: Wiedergabe-Ticket – als `Authorization: Bearer` an jede Anfrage an den MediaMTX-Host. */
    val bearer: String? = null,
    val durationSeconds: Double? = null,
    val captions: List<Caption> = emptyList(),
    /** Das Video selbst (Watch-Seite, Miniplayer). null bei Live. */
    val video: PublicVideo? = null,
    /** Aus einer Liste gestartet (Playlist-ID oder „watch-later“). */
    val playlistId: String? = null,
) {
    enum class Kind { VIDEO, REMOTE, LIVE }

    val isLive: Boolean get() = kind == Kind.LIVE
}

/**
 * Element für ein normales bzw. föderiertes Video ([PublicVideo.remote]) – Watch-Seite und Watch Party (die im Miniplayer
 * selbst das Video wechselt). null = (noch) nicht abspielbar.
 */
fun videoPlaybackItem(client: ApiClient, v: PublicVideo, captions: List<Caption> = emptyList(), playlistId: String? = null): PlaybackItem? {
    val url = client.resolve(v.hlsUrl) ?: return null
    return PlaybackItem(
        kind = if (v.remote) PlaybackItem.Kind.REMOTE else PlaybackItem.Kind.VIDEO,
        id = v.id,
        title = v.title,
        subtitle = v.channel.name,
        url = url,
        artworkUrl = client.resolve(v.thumbnailUrl),
        fallbackUrl = v.hlsFallbackUrl,
        durationSeconds = v.durationSeconds,
        captions = captions,
        video = v,
        playlistId = playlistId,
    )
}

/**
 * EIN Player für Videos und Live (Watch-Seite, Miniplayer, Bild-im-Bild, Hintergrund): Die Wiedergabe läuft weiter,
 * wenn man die Watch-Seite verlässt – wie bei YouTube. Der [PlaybackService] legt eine MediaSession darüber
 * (Benachrichtigung, Sperrbildschirm, Bluetooth-Tasten); Shorts haben eigene, schlanke Player ([createPlayer]) ohne
 * Session, wie im Web.
 *
 * Netz: alles über den gemeinsamen OkHttp-Client – der Bearer der Sitzung geht dabei NUR an die eigene Instanz
 * ([AuthInterceptor]). Für Live setzt [hostHeaders] das Ticket bzw. unterdrückt den Bearer ganz: Den Session-Token
 * bekommt MediaMTX nie zu sehen, auch nicht, wenn es unter derselben Domain läuft.
 */
class PlayerManager(
    private val context: Context,
    private val http: OkHttpClient,
    private val settings: SettingsRepository,
    private val api: MeshTubeApi,
    private val network: NetworkMonitor,
    private val scope: CoroutineScope,
) {
    private val _current = MutableStateFlow<PlaybackItem?>(null)
    val current: StateFlow<PlaybackItem?> = _current.asStateFlow()

    /**
     * Wie viele große Player-Flächen (Watch, Live) gerade eingebunden sind ([VideoOutputHost]). Solange eine da ist,
     * bleibt der Miniplayer aus: Beim Öffnen eines Videos steht die vorige Seite während der Übergangsanimation noch,
     * startete dort die Wiedergabe, schaltete sich IHR Miniplayer ein, holte sich die Bildausgabe – und gab sie beim
     * Verschwinden wieder ab. Auf der Watch-Seite blieb dann das erste Bild stehen, während der Ton weiterlief.
     */
    private val _outputHosts = MutableStateFlow(0)
    val outputHosts: StateFlow<Int> = _outputHosts.asStateFlow()

    fun addOutputHost() = _outputHosts.update { it + 1 }

    fun removeOutputHost() = _outputHosts.update { (it - 1).coerceAtLeast(0) }

    private val _isPlaying = MutableStateFlow(false)
    val isPlaying: StateFlow<Boolean> = _isPlaying.asStateFlow()

    private val _backgroundPaused = MutableStateFlow(false)

    /**
     * Die App hat die Wiedergabe beim Verlassen SELBST angehalten (Hintergrundwiedergabe aus, Fernseher-HOME, Bild-im-Bild
     * weggewischt) – bis sie wieder sichtbar ist oder jemand von Hand weiterspielt. Die Watch Party liest daraus: Diese
     * Pause ist kein Befehl an alle, und der Abgleich darf das Video im Hintergrund nicht wieder anwerfen.
     */
    val backgroundPaused: StateFlow<Boolean> = _backgroundPaused.asStateFlow()

    private val _ended = MutableSharedFlow<PlaybackItem>(extraBufferCapacity = 4)

    /**
     * Ein Element ist bis zum Ende gelaufen (Autoplay der Watch-Seite). Ein Ereignis statt eines Zustands: Wer gerade
     * zuhört, entscheidet – auch wenn die App im Hintergrund läuft (Bildschirm aus, Hintergrundwiedergabe).
     */
    val ended: SharedFlow<PlaybackItem> = _ended.asSharedFlow()

    private val _error = MutableStateFlow<PlaybackException?>(null)

    /** Fehler, den der Player nicht selbst behoben hat (der Ausweg über den Proxy zählt nicht) – „Erneut versuchen“. */
    val error: StateFlow<PlaybackException?> = _error.asStateFlow()

    private val _speed = MutableStateFlow(1f)

    /**
     * Wiedergabegeschwindigkeit. Bleibt für die folgenden Videos stehen (wie bei YouTube innerhalb einer Sitzung);
     * Live läuft immer mit 1×.
     */
    val speed: StateFlow<Float> = _speed.asStateFlow()

    private val _quality = MutableStateFlow<Int?>(null)

    /** Von Hand gewählte Qualität (Bildhöhe) des laufenden Videos; null = automatisch (bis zur Grenze der Einstellungen). */
    val quality: StateFlow<Int?> = _quality.asStateFlow()

    /** Die Seite (ViewModel), der die laufende Wiedergabe gehört – nur sie reagiert auf das Ende. Haupt-Thread. */
    var owner: Any? = null

    /** Schub (2×) gesperrt – setzt die Watch Party, solange sie den Player abgleicht. */
    var boostBlocked: () -> Boolean = { false }

    /** Die Watch-Seite ist im Vollbild (von Hand) – Autoplay/⏭ geben das an die nächste Seite weiter. Haupt-Thread. */
    var watchFullscreen = false

    /** Bild-im-Bild aktiv (setzt die Activity) – dann läuft die Wiedergabe beim Verlassen der App natürlich weiter. */
    @Volatile
    var inPip = false

    /** Kopfzeilen je Host und Port ([MediaCache.hostKey]): Live-Ticket bzw. „ohne Anmeldung“. */
    private val hostHeaders = ConcurrentHashMap<String, Map<String, String>>()

    /** Host des Livestreams im gemeinsamen Player, dessen Kopfzeilen gerade gelten ([clearLiveHeaders]). Haupt-Thread. */
    private var liveHeaderKey: String? = null

    private var controllerFuture: ListenableFuture<MediaController>? = null
    private var fallbackUsed = false
    private var trackerJob: Job? = null
    private var stallJob: Job? = null

    /** Wie oft der Player für das laufende Element schon neu aufgebaut wurde ([onStalled]). */
    private var rebuilds = 0

    /** Nach [MAX_REBUILDS] Neuaufbauten aufgegeben ([onStalled]) – „Erneut versuchen“ baut dann neu auf. */
    private var stalled = false

    /** Video-Decoder des gemeinsamen Players und sein Format (für [blockStalledDecoder]). Haupt-Thread. */
    private var videoDecoder: String? = null
    private var videoMime: String? = null

    /** Letzte Antwort des Wiedergabe-Threads auf eine Testnachricht (siehe [startStallWatch]). */
    @Volatile
    private var pongAt = 0L

    /** Listener, die jeden gemeinsamen Player begleiten – auch einen neu aufgebauten ([addSharedListener]). */
    private val sharedListeners = mutableListOf<Player.Listener>()

    /** Ein neu aufgebauter gemeinsamer Player ([rebuildPlayer]) – die MediaSession ([PlaybackService]) zieht um. */
    var onPlayerReplaced: ((ExoPlayer) -> Unit)? = null

    /** Lange gedrückt (2×): Die gewählte Geschwindigkeit bleibt in [speed], der Schub gilt nur, solange der Finger liegt. */
    private var boosting = false

    /** Zeitpunkt, zu dem das Bild-im-Bild endete (siehe init). */
    @Volatile
    private var pipClosedAt = 0L

    private val isTv: Boolean by lazy { TvSupport.isTelevision(context) }

    /**
     * Alle Player dieses Prozesses (gemeinsamer + Shorts) – für Einstellungen, die allen gelten (Qualitätsgrenze). Steht
     * VOR den init-Blöcken: Deren Sammler laufen auf Main.immediate schon beim Erzeugen los und lesen die Menge sofort.
     */
    private val createdPlayers: MutableSet<ExoPlayer> = Collections.newSetFromMap(WeakHashMap())

    /** Der erste gemeinsame Player – entsteht beim ersten Zugriff, ohne Zustandsänderung (auch mitten in einer Komposition). */
    private var initial: ExoPlayer? = null

    /**
     * Der Ersatz nach einem Hänger ([rebuildPlayer]) als Compose-Zustand: [player] liest ihn mit, damit Bildflächen und
     * [rememberPlayerUiState] auf den neuen Player umziehen.
     */
    private var replacement by mutableStateOf<ExoPlayer?>(null)

    /** Gemeinsamer Player – nur auf dem Haupt-Thread anfassen. Nach einem Hänger ein neuer ([rebuildPlayer]). */
    val player: ExoPlayer
        get() = replacement ?: initial ?: createSharedPlayer().also { initial = it }

    private fun createSharedPlayer(): ExoPlayer {
        check(Looper.myLooper() == Looper.getMainLooper()) { "Player nur auf dem Haupt-Thread" }
        return createPlayer(mediaSession = true).also { p ->
            // Ein ersetzter Player meldet sich beim Freigeben noch einmal (Zeitüberschreitung, Pause) – nur der aktuelle zählt.
            p.addListener(object : Player.Listener {
                override fun onIsPlayingChanged(isPlaying: Boolean) {
                    if (p === player) _isPlaying.value = isPlaying
                }

                // Vor den geteilten Listenern (hier zuerst angemeldet): Weiterspielen hebt die Hintergrund-Pause auf.
                override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
                    if (p === player && playWhenReady) _backgroundPaused.value = false
                }

                override fun onPlayerError(error: PlaybackException) {
                    if (p === player) handleError(error)
                }

                override fun onPlaybackStateChanged(playbackState: Int) {
                    if (p !== player) return
                    when (playbackState) {
                        Player.STATE_READY -> _error.value = null
                        Player.STATE_ENDED -> {
                            val item = _current.value ?: return
                            // Stand sichern, solange das Element noch „aktuell“ ist (Autoplay ersetzt es gleich).
                            flushProgress(item)
                            _ended.tryEmit(item)
                        }
                        else -> Unit
                    }
                }
            })
            p.addAnalyticsListener(object : AnalyticsListener {
                override fun onVideoInputFormatChanged(eventTime: AnalyticsListener.EventTime, format: Format, decoderReuseEvaluation: DecoderReuseEvaluation?) {
                    if (p === player) videoMime = format.sampleMimeType
                }

                override fun onVideoDecoderInitialized(eventTime: AnalyticsListener.EventTime, decoderName: String, initializedTimestampMs: Long, initializationDurationMs: Long) {
                    if (p === player) videoDecoder = decoderName
                }
            })
        }
    }

    /** Listener für den gemeinsamen Player, der auch nach einem Neuaufbau ([rebuildPlayer]) dranbleibt. Haupt-Thread. */
    fun addSharedListener(listener: Player.Listener) {
        sharedListeners += listener
        player.addListener(listener)
    }

    init {
        // Hintergrundwiedergabe aus: beim Verlassen der App anhalten (außer im Bild-im-Bild). Wurde das Bild-im-Bild
        // gerade weggewischt, endet die Wiedergabe in jedem Fall (wie bei YouTube): Wer das Fenster schließt, will
        // nichts mehr hören – auch wenn die Hintergrundwiedergabe an ist.
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStop(owner: LifecycleOwner) {
                if (_current.value == null || inPip) return
                val pipJustClosed = System.currentTimeMillis() - pipClosedAt < PIP_CLOSE_WINDOW_MS
                // Fernseher: HOME hält immer an – dort gibt es den Schalter für die Hintergrundwiedergabe nicht, und Ton
                // auf dem Startbildschirm des Fernsehers will niemand.
                if (pipJustClosed || isTv || !settings.settings.value.backgroundPlayback) {
                    if (player.playWhenReady) _backgroundPaused.value = true
                    bestEffort { player.pause() }
                }
            }

            override fun onStart(owner: LifecycleOwner) {
                pipClosedAt = 0
                _backgroundPaused.value = false
            }

            // Bild-im-Bild wieder aufgezogen (nicht geschlossen): Die Activity wird RESUMED, nach dem Schließen dagegen
            // gestoppt. Ohne das hielt ein Verlassen der App in den 3 s danach trotz Hintergrundwiedergabe an.
            override fun onResume(owner: LifecycleOwner) {
                pipClosedAt = 0
            }
        })
        scope.launch {
            var wasInPip = false
            PipController.inPip.collect { now ->
                if (wasInPip && !now) pipClosedAt = System.currentTimeMillis()
                wasInPip = now
            }
        }
        // Qualitätsgrenze folgt den Einstellungen UND dem Netz: Wer vom WLAN ins Mobilnetz wechselt, bekommt ab dem
        // nächsten Segment die Mobil-Grenze (vorher blieb die WLAN-Qualität bis zum nächsten Video stehen).
        scope.launch {
            combine(settings.settings.map { it.qualityWifi to it.qualityMobile }.distinctUntilChanged(), network.state.map { it.metered }.distinctUntilChanged()) { _, _ -> }
                .collect { createdPlayers.toList().forEach { p -> bestEffort { applyQualityCap(p) } } }
        }
        // Netz wieder da: Brach die Wiedergabe an einem Netzfehler ab, geht sie von selbst an derselben Stelle weiter.
        scope.launch {
            network.state.map { it.online }.distinctUntilChanged().collect { online ->
                val error = _error.value
                if (online && error != null && error.errorCode in NETWORK_ERRORS && _current.value != null) retry()
            }
        }
    }


    /**
     * Neuer Player mit derselben Netz-/Header-Logik. [mediaSession] = der gemeinsame (größerer Puffer, Netz-Wakelock).
     * ALLE Player fordern Audio-Fokus an und halten bei „Kopfhörer raus“ an – auch die Shorts: Ohne Fokus liefen sie
     * über Spotify & Co. weiter, und Anrufe oder Navigationsansagen hielten sie nicht an. Beim Wischen wechselt der
     * Fokus zwischen den Shorts-Playern; der eben verlassene ist ohnehin pausiert.
     */
    fun createPlayer(mediaSession: Boolean = false): ExoPlayer {
        val loadControl = DefaultLoadControl.Builder()
            // Shorts sollen schnell starten; Videos dürfen etwas mehr puffern.
            .setBufferDurationsMs(
                if (mediaSession) 15_000 else 5_000,
                if (mediaSession) 50_000 else 20_000,
                if (mediaSession) 1_500 else 800,
                if (mediaSession) 3_000 else 1_500,
            )
            .build()
        return ExoPlayer.Builder(context)
            // Decoder, die versagt haben, überspringen (siehe [blockFailedDecoder]); scheitert schon das Starten eines
            // Decoders, nimmt ExoPlayer selbst den nächsten.
            .setRenderersFactory(DefaultRenderersFactory(context).setEnableDecoderFallback(true).setMediaCodecSelector(codecSelector))
            .setMediaSourceFactory(mediaSourceFactory())
            .setLoadControl(loadControl)
            .setAudioAttributes(
                AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(),
                true,
            )
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(if (mediaSession) C.WAKE_MODE_NETWORK else C.WAKE_MODE_NONE)
            .setSeekBackIncrementMs(10_000)
            .setSeekForwardIncrementMs(10_000)
            .build()
            .also {
                applyQualityCap(it)
                createdPlayers.add(it)
            }
    }

    /** Decoder, die in diesem Prozess schon versagt haben – alle Player (auch Shorts) überspringen sie. */
    private val blockedDecoders: MutableSet<String> = ConcurrentHashMap.newKeySet()

    private val codecSelector = MediaCodecSelector { mimeType, secure, tunneling ->
        MediaCodecSelector.DEFAULT.getDecoderInfos(mimeType, secure, tunneling).filterNot { it.name in blockedDecoders }
    }

    /**
     * Ein Decoder ist mitten in der Wiedergabe ausgestiegen (Hardware-Decoder mancher Geräte, der Emulator-Decoder
     * c2.goldfish.*): ihn sperren. true = es gibt ihn jetzt nicht mehr, ein erneutes `prepare()` nimmt den nächsten
     * (meist den Software-Decoder) – statt das Video mit „Wiedergabe fehlgeschlagen“ aufzugeben. Auch true, wenn ein
     * anderer Player ihn gerade schon gesperrt hat: Im Shorts-Feed scheitern die vorgeladenen Player gleichzeitig am
     * selben Decoder, und nur der erste hätte sonst neu angesetzt. Eine Schleife entsteht nicht – einen gesperrten
     * Decoder wählt nach `prepare()` niemand mehr.
     */
    fun blockFailedDecoder(error: PlaybackException): Boolean {
        if (error.errorCode != PlaybackException.ERROR_CODE_DECODING_FAILED &&
            error.errorCode != PlaybackException.ERROR_CODE_DECODER_INIT_FAILED
        ) {
            return false
        }
        var cause: Throwable? = error
        var name: String? = null
        while (cause != null && name == null) {
            name = when (cause) {
                is MediaCodecDecoderException -> cause.codecInfo?.name
                is MediaCodecRenderer.DecoderInitializationException -> cause.codecInfo?.name
                else -> null
            }
            cause = cause.cause
        }
        if (name == null) return false
        if (blockedDecoders.add(name)) Log.w(TAG, "Decoder $name versagt – nächster Versuch ohne ihn")
        return true
    }

    /**
     * HLS (und Dateien/Content-URIs) über OkHttp, mit den Kopfzeilen je Host; Segmente über den [MediaCache]. Ladefehler
     * werden geduldiger wiederholt als üblich ([LOAD_RETRIES], bis 5 s Abstand): Ein Netzwechsel dauert ein paar Sekunden,
     * der Puffer überbrückt sie – vorher brach die Wiedergabe nach drei schnellen Versuchen ab.
     */
    fun mediaSourceFactory(): MediaSource.Factory {
        val okHttp = OkHttpDataSource.Factory(http)
        val resolving = ResolvingDataSource.Factory(okHttp) { spec: DataSpec ->
            val host = MediaCache.hostKey(spec.uri) ?: return@Factory spec
            val extra = hostHeaders[host] ?: return@Factory spec
            spec.withAdditionalHeaders(extra)
        }
        val cached = MediaCache.dataSourceFactory(context, resolving)
        // Gespeicherte Offline-Videos zuerst von der Platte (nur lesend); [offline] kommt erst nach dem Bau des Players.
        val withOffline = DataSource.Factory { (offline?.readThrough(cached) ?: cached).createDataSource() }
        return DefaultMediaSourceFactory(DefaultDataSource.Factory(context, withOffline))
            .setLoadErrorHandlingPolicy(DefaultLoadErrorHandlingPolicy(LOAD_RETRIES))
    }

    /** Offline-Videos (setzt der AppContainer nach dem Bau): Quelle und gespeicherte Stufe je Video. */
    var offline: OfflineVideos? = null

    /** MediaItem mit Metadaten (Benachrichtigung) und Untertiteln. */
    fun mediaItem(item: PlaybackItem, url: String = item.url): MediaItem {
        registerHeaders(item, url)
        val metadata = MediaMetadata.Builder()
            .setTitle(item.title)
            .setArtist(item.subtitle)
            .setArtworkUri(item.artworkUrl?.toUri())
            .setIsPlayable(true)
            .build()
        val subtitles = item.captions.mapNotNull { c ->
            val captionUrl = api.client.resolve(c.url) ?: return@mapNotNull null
            MediaItem.SubtitleConfiguration.Builder(captionUrl.toUri())
                .setMimeType(MimeTypes.TEXT_VTT)
                .setLanguage(c.lang)
                .setLabel(c.label)
                .build()
        }
        return MediaItem.Builder()
            .setMediaId("${item.kind}:${item.id}")
            .setUri(url)
            // Der Proxy für föderierte Videos endet nicht auf .m3u8 – Typ ausdrücklich angeben.
            .setMimeType(MimeTypes.APPLICATION_M3U8)
            .setMediaMetadata(metadata)
            .setSubtitleConfigurations(subtitles)
            .apply { if (item.isLive) setLiveConfiguration(MediaItem.LiveConfiguration.Builder().setTargetOffsetMs(4_000).build()) }
            // Offline gespeichert: nur die gespeicherte Stufe (ohne Netz wählte der Player sonst eine, die nicht da ist).
            .apply { offline?.streamKeys(item.kind, item.id)?.let { setStreamKeys(it) } }
            .build()
    }

    /**
     * Live: neues Wiedergabe-Ticket (Passwort freigegeben, Ticket erneuert) ohne Neustart übernehmen – die Kopfzeilen
     * für den MediaMTX-Host gelten ab der nächsten Anfrage (Playlist-Abruf, Segment).
     */
    fun updateLiveTicket(item: PlaybackItem) {
        val now = _current.value ?: return
        if (!now.isLive || now.id != item.id) return
        registerHeaders(item, item.url)
        _current.value = now.copy(bearer = item.bearer)
    }

    private fun registerHeaders(item: PlaybackItem, url: String) {
        val host = MediaCache.hostKey(url.toUri()) ?: return
        if (item.isLive) {
            MediaCache.liveHosts.add(host)
            // Live: Ticket oder ausdrücklich ohne Anmeldung – nie der Session-Token.
            hostHeaders[host] = if (item.bearer != null) mapOf("Authorization" to "Bearer ${item.bearer}") else mapOf(AuthInterceptor.NO_AUTH to "1")
            liveHeaderKey = host
        } else {
            hostHeaders.remove(host)
            if (liveHeaderKey == host) liveHeaderKey = null
        }
    }

    /**
     * Kopfzeilen des beendeten Livestreams verwerfen. Sie gelten für ALLE Player (auch die Shorts): Lief MediaMTX unter
     * der Adresse der Instanz, gingen deren Segmente sonst weiter mit dem Live-Ticket bzw. ohne Anmeldung raus, bis
     * zufällig ein normales Video im gemeinsamen Player startete.
     */
    private fun clearLiveHeaders() {
        liveHeaderKey?.let { hostHeaders.remove(it) }
        liveHeaderKey = null
    }

    /** Wiedergabe starten (ersetzt, was gerade läuft). [startMs] = Position, ab der begonnen wird. */
    fun play(item: PlaybackItem, startMs: Long = 0, playWhenReady: Boolean = true) = start(item, startMs, playWhenReady, rebuilds = 0)

    /** [play]; [rebuilds] = wie oft der Player für dieses Element schon neu aufgebaut wurde ([onStalled]). */
    private fun start(item: PlaybackItem, startMs: Long, playWhenReady: Boolean, rebuilds: Int) {
        val p = player
        fallbackUsed = false
        stalled = false
        this.rebuilds = rebuilds
        _error.value = null
        // Direkt zum nächsten Video gewechselt (ohne Pause oder Ende): Stand des bisherigen sichern, solange der Player
        // noch an dessen Stelle steht – sonst fehlten „Weiterschauen“ bis zu 10 s. Am Ende ist er schon gesichert.
        _current.value
            ?.takeIf { (it.kind != item.kind || it.id != item.id) && p.playbackState != Player.STATE_ENDED }
            ?.let { flushProgress(it) }
        _current.value = item
        // Kopfzeilen eines vorigen Livestreams gelten nicht weiter (mediaItem() trägt die des neuen gleich ein).
        clearLiveHeaders()
        // Die Handwahl der Qualität gilt nur für ein Video (die Spuren des nächsten sind andere).
        _quality.value = null
        p.trackSelectionParameters = p.trackSelectionParameters.buildUpon()
            .clearOverridesOfType(C.TRACK_TYPE_VIDEO)
            .clearOverridesOfType(C.TRACK_TYPE_TEXT)
            .build()
        applyQualityCap(p)
        applyCaptionPreference(p)
        boosting = false
        p.playbackParameters = PlaybackParameters(if (item.isLive) 1f else _speed.value)
        p.setMediaItem(mediaItem(item), if (item.isLive) C.TIME_UNSET else startMs)
        p.prepare()
        p.playWhenReady = playWhenReady
        ensureSession()
        startTracking(item)
        startStallWatch(item)
    }

    /** Gleiches Element schon geladen? (Watch-Seite kommt aus dem Miniplayer zurück → nicht neu laden.) */
    fun isCurrent(kind: PlaybackItem.Kind, id: String): Boolean = _current.value?.let { it.kind == kind && it.id == id } == true

    /** Alles anhalten, Benachrichtigung weg, Miniplayer zu. */
    fun stop() {
        trackerJob?.cancel()
        stallJob?.cancel()
        stalled = false
        _current.value?.let { flushProgress(it) }
        _current.value = null
        bestEffort {
            player.stop()
            player.clearMediaItems()
        }
        clearLiveHeaders()
        controllerFuture?.let { MediaController.releaseFuture(it) }
        controllerFuture = null
        _error.value = null
        _quality.value = null
        boosting = false
        // Ohne Element räumt Media3 die Benachrichtigung selbst ab; der Dienst endet hier zusätzlich ausdrücklich, damit
        // nichts im Vordergrund hängen bleibt (die Medien-Steuerung des Systems kann noch verbunden sein).
        bestEffort { context.stopService(Intent(context, PlaybackService::class.java)) }
    }

    /** Nach einem Fehler noch einmal versuchen (an derselben Stelle). */
    fun retry() {
        val item = _current.value ?: return
        _error.value = null
        if (stalled) {
            // Der Player hängt (siehe [startStallWatch]) – ein prepare() käme bei ihm nie an.
            rebuildPlayer(item, rebuilds = 0)
            return
        }
        player.prepare()
        player.playWhenReady = true
    }

    /** Geschwindigkeit setzen (0,25–2); gilt auch für die folgenden Videos. */
    fun setSpeed(speed: Float) {
        val s = speed.coerceIn(0.25f, 2f)
        _speed.value = s
        if (_current.value?.isLive != true && !boosting) player.playbackParameters = PlaybackParameters(s)
    }

    /**
     * Lange gedrückt: vorübergehend 2× (wie YouTube); beim Loslassen zurück zur gewählten Geschwindigkeit. Nicht in einer
     * Watch Party ([boostBlocked]): Dort ist das Tempo ein Befehl an alle, ein Schub liefe jedem davon.
     */
    fun setBoost(on: Boolean) {
        if (_current.value?.isLive == true || boosting == on || (on && boostBlocked())) return
        boosting = on
        player.playbackParameters = PlaybackParameters(if (on) BOOST_SPEED else _speed.value)
    }

    /**
     * Qualität von Hand: [height] = Bildhöhe einer Spur des laufenden Videos, null = automatisch. Über eine
     * TrackSelectionOverride (sie gilt vor der Grenze aus den Einstellungen); gibt es die Höhe nicht (mehr), bleibt es
     * bei automatisch.
     */
    fun setQuality(height: Int?) {
        val p = player
        val builder = p.trackSelectionParameters.buildUpon().clearOverridesOfType(C.TRACK_TYPE_VIDEO)
        val target = height?.let { h ->
            p.currentTracks.groups.firstNotNullOfOrNull { group ->
                if (group.type != C.TRACK_TYPE_VIDEO) return@firstNotNullOfOrNull null
                (0 until group.length)
                    .filter { group.isTrackSupported(it) && group.getTrackFormat(it).height == h }
                    // Bei zwei Spuren gleicher Höhe die mit der höheren Bitrate.
                    .maxByOrNull { group.getTrackFormat(it).bitrate }
                    ?.let { group to it }
            }
        }
        if (target == null) {
            _quality.value = null
            p.trackSelectionParameters = builder.build()
        } else {
            _quality.value = height
            p.trackSelectionParameters = builder.setOverrideForType(TrackSelectionOverride(target.first.mediaTrackGroup, target.second)).build()
        }
    }

    /** Qualitätsstufen, die das laufende Video anbietet (beste zuerst) – für die Qualitätswahl. */
    fun qualityOptions(): List<QualityOption> = QualityLadder.options(
        player.currentTracks.groups.filter { it.type == C.TRACK_TYPE_VIDEO }.flatMap { group ->
            (0 until group.length).filter { group.isTrackSupported(it) }.map { group.getTrackFormat(it).let { f -> f.width to f.height } }
        },
    )

    /** Stufe der gerade gespielten Spur (für „Automatisch · 720p“), null = noch unbekannt. */
    fun playingQuality(): QualityOption? = runCatching {
        player.videoFormat?.let { f -> QualityLadder.options(listOf(f.width to f.height)).firstOrNull() }
    }.getOrNull()

    /**
     * Untertitel wählen: [language] = Sprache einer Untertitel-Spur, null = aus. „An/aus“ wandert in die Einstellungen
     * (wie bei YouTube: Wer sie einmal einschaltet, bekommt sie beim nächsten Video wieder).
     */
    fun setCaption(language: String?) {
        val p = player
        val builder = p.trackSelectionParameters.buildUpon().clearOverridesOfType(C.TRACK_TYPE_TEXT)
        if (language == null) {
            builder.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
        } else {
            builder.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false).setPreferredTextLanguage(language)
            for (group in p.currentTracks.groups) {
                if (group.type != C.TRACK_TYPE_TEXT) continue
                val index = (0 until group.length).firstOrNull { group.getTrackFormat(it).language == language } ?: continue
                builder.setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, index))
                break
            }
        }
        p.trackSelectionParameters = builder.build()
        val on = language != null
        if (settings.settings.value.captions != on) scope.launch { bestEffort { settings.setCaptions(on) } }
    }

    /** Sprache der gerade gezeigten Untertitel, null = aus. */
    fun captionLanguage(): String? {
        val p = player
        if (C.TRACK_TYPE_TEXT in p.trackSelectionParameters.disabledTrackTypes) return null
        return p.currentTracks.groups.firstNotNullOfOrNull { g ->
            if (g.type != C.TRACK_TYPE_TEXT || !g.isSelected) return@firstNotNullOfOrNull null
            (0 until g.length).firstOrNull { g.isTrackSelected(it) }?.let { g.getTrackFormat(it).language }
        }
    }

    /**
     * MediaSession-Dienst anbinden: Ein verbundener Controller hält den [PlaybackService] am Leben; Media3 schaltet ihn
     * beim Abspielen selbst in den Vordergrund (Benachrichtigung).
     */
    private fun ensureSession() {
        if (controllerFuture != null) return
        val token = SessionToken(context, ComponentName(context, PlaybackService::class.java))
        controllerFuture = MediaController.Builder(context, token).buildAsync()
    }

    /** Höchste Auflösung je nach Netz (WLAN/Mobil, Einstellungen → Wiedergabe). */
    fun applyQualityCap(p: ExoPlayer) {
        val s = settings.settings.value
        val cap = if (network.state.value.metered) s.qualityMobile else s.qualityWifi
        p.trackSelectionParameters = p.trackSelectionParameters.buildUpon()
            .apply {
                if (cap == VideoQuality.AUTO) clearVideoSizeConstraints() else setMaxVideoSize(Int.MAX_VALUE, cap)
            }
            .build()
    }

    private fun applyCaptionPreference(p: ExoPlayer) {
        val on = settings.settings.value.captions
        p.trackSelectionParameters = p.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, !on)
            .setPreferredTextLanguage(if (on) eu.threedns.meshtube.util.Strings.serverLanguage else null)
            .build()
    }

    /** Föderiert und die Gegenseite scheitert (CORS ist hier egal, aber Netz/Zertifikat nicht): einmal über den Proxy. */
    private fun handleError(error: PlaybackException) {
        val item = _current.value ?: return
        Log.w(TAG, "Wiedergabefehler ${error.errorCodeName}: ${error.message}")
        if (error.errorCode == PlaybackException.ERROR_CODE_TIMEOUT) {
            // ExoPlayer hat vergeblich auf seinen Wiedergabe-Thread gewartet (Bildfläche abgeben) – er hängt; ein
            // prepare() („Erneut versuchen“) käme bei ihm nie an.
            onStalled(item, error)
            return
        }
        if (blockFailedDecoder(error)) {
            // Gleiche Stelle, anderer Decoder.
            player.prepare()
            player.play()
            return
        }
        if (item.isLive && error.errorCode == PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW) {
            // Zu lange pausiert: Das gepufferte Stück ist aus dem Live-Fenster von MediaMTX gefallen. Wie ExoPlayer es
            // empfiehlt zum Live-Rand springen und weiter – statt „Wiedergabe fehlgeschlagen“.
            player.seekToDefaultPosition()
            player.prepare()
            player.play()
            return
        }
        val fallback = item.fallbackUrl?.let { api.client.resolve(it) }
        if (item.kind == PlaybackItem.Kind.REMOTE && fallback != null && !fallbackUsed && error.errorCode in NETWORK_ERRORS) {
            fallbackUsed = true
            val position = player.currentPosition
            player.setMediaItem(mediaItem(item, fallback), position)
            player.prepare()
            player.play()
            scope.launch(Dispatchers.IO) { api.reportRemoteMedia(item.id) }
            return
        }
        _error.value = error
    }

    // ---------------------------------------------------------------- Hänger

    /**
     * Hänger erkennen, solange [item] läuft und puffern will. ExoPlayer selbst gibt dabei nie auf: Liefert ein
     * Hardware-Decoder kein Bild oder blockiert er einen Aufruf (flush/release), bleibt der Player für immer im Puffern –
     * und weil Renderer samt Decoder zum gemeinsamen Player gehören, danach auch jedes weitere Video, bis die App neu
     * startet (gesehen bei einem remuxten Fernseh-Mitschnitt: H.264 Baseline, fünf Slices je Bild, unsinnige
     * HRD-Angaben; ffmpeg, Emulator- und Software-Decoder spielen ihn). Zwei Anzeichen, beide [STALL_MS] lang:
     *  - Der Wiedergabe-Thread beantwortet keine Nachricht mehr – er steckt in einem Decoder-Aufruf fest.
     *  - Es liegen [STALL_BUFFER_MS] Daten bereit, und trotzdem geht es nicht los – der Decoder liefert nichts.
     * Dann [onStalled].
     */
    private fun startStallWatch(item: PlaybackItem) {
        stallJob?.cancel()
        stallJob = scope.launch {
            var bufferedSince = 0L
            var pingSentAt = 0L
            while (isActive) {
                delay(TICK_MS)
                if (_current.value !== item) break
                val p = player
                if (!p.playWhenReady || p.playbackState != Player.STATE_BUFFERING || p.playerError != null) {
                    bufferedSince = 0
                    pingSentAt = 0
                    continue
                }
                val now = SystemClock.elapsedRealtime()
                val threadStuck = pingSentAt != 0L && pongAt < pingSentAt && now - pingSentAt >= STALL_MS
                if (pingSentAt == 0L || pongAt >= pingSentAt) {
                    pingSentAt = now
                    // Ohne eigenen Looper läuft die Nachricht auf dem Wiedergabe-Thread – kommt sie nicht an, steckt er fest.
                    p.createMessage { _, _ -> pongAt = SystemClock.elapsedRealtime() }.send()
                }
                if (p.totalBufferedDuration < STALL_BUFFER_MS) {
                    bufferedSince = 0
                } else if (bufferedSince == 0L) {
                    bufferedSince = now
                }
                val decoderStuck = bufferedSince != 0L && now - bufferedSince >= STALL_MS
                if (threadStuck) {
                    onStalled(item, PlaybackException("Wiedergabe-Thread hängt", null, PlaybackException.ERROR_CODE_TIMEOUT))
                    break
                }
                if (decoderStuck) {
                    onStalled(item, PlaybackException("Decoder liefert kein Bild", null, PlaybackException.ERROR_CODE_DECODING_FAILED))
                    break
                }
            }
        }
    }

    /** Der Player hängt: neu aufbauen – nach [MAX_REBUILDS] Versuchen ein Fehler mit „Erneut versuchen“ statt des ewigen Spinners. */
    private fun onStalled(item: PlaybackItem, error: PlaybackException) {
        if (rebuilds < MAX_REBUILDS) {
            Log.w(TAG, "${error.message} – Player neu aufbauen (${rebuilds + 1}/$MAX_REBUILDS)")
            rebuildPlayer(item, rebuilds + 1)
        } else {
            Log.w(TAG, "${error.message} – aufgegeben")
            stalled = true
            _error.value = error
        }
    }

    /**
     * Neuer gemeinsamer Player an derselben Stelle – der alte hängt ([startStallWatch]). Sein Video-Decoder wird gesperrt,
     * damit der neue einen anderen nimmt (meist den Software-Decoder). `release()` wartet nur kurz auf den alten
     * Wiedergabe-Thread; steckt der in einem Decoder-Aufruf fest, bleibt er eben zurück.
     */
    private fun rebuildPlayer(item: PlaybackItem, rebuilds: Int) {
        val old = player
        val position = old.currentPosition
        blockStalledDecoder()
        videoDecoder = null
        videoMime = null
        sharedListeners.forEach { old.removeListener(it) }
        createdPlayers.remove(old)
        val fresh = createSharedPlayer()
        initial = null
        replacement = fresh
        onPlayerReplaced?.invoke(fresh)
        bestEffort { old.release() }
        start(item, position, playWhenReady = true, rebuilds)
        // Erst jetzt: Die Watch Party nähme den Neustart sonst als „Play“ des Nutzers und schickte ihn an alle.
        sharedListeners.forEach { fresh.addListener(it) }
    }

    /** Den Video-Decoder des hängenden Players sperren ([blockedDecoders]) – nur, wenn es für das Format noch einen anderen gibt. */
    private fun blockStalledDecoder() {
        val name = videoDecoder ?: return
        val mime = videoMime ?: return
        val alternatives = runCatching { MediaCodecSelector.DEFAULT.getDecoderInfos(mime, false, false) }.getOrDefault(emptyList())
            .count { it.name != name && it.name !in blockedDecoders }
        if (alternatives > 0 && blockedDecoders.add(name)) Log.w(TAG, "Decoder $name hängt – nächster Versuch ohne ihn")
    }

    // ---------------------------------------------------------------- Aufrufe und Fortschritt

    /**
     * Wie im Web: Aufruf nach 10 s Wiedergabe (einmal je Start), Position alle 10 s und beim Anhalten (für
     * „Weiterschauen“ und den Verlauf). Läuft hier statt auf der Watch-Seite, weil die Wiedergabe sie überlebt
     * (Miniplayer, Hintergrund).
     */
    private fun startTracking(item: PlaybackItem) {
        trackerJob?.cancel()
        if (item.isLive) return
        trackerJob = scope.launch {
            var playedMs = 0L
            var viewSent = false
            var sinceSave = 0L
            var wasPlaying = false
            while (isActive) {
                delay(TICK_MS)
                if (_current.value !== item) break
                val playing = runCatching { player.isPlaying }.getOrDefault(false)
                if (playing) {
                    playedMs += TICK_MS
                    sinceSave += TICK_MS
                    if (!viewSent && playedMs >= VIEW_AFTER_MS) {
                        viewSent = true
                        launch(Dispatchers.IO) {
                            bestEffort { if (item.kind == PlaybackItem.Kind.REMOTE) api.remoteView(item.id) else api.view(item.id) }
                        }
                    }
                    if (sinceSave >= PROGRESS_EVERY_MS) {
                        sinceSave = 0
                        flushProgress(item)
                    }
                } else if (wasPlaying) {
                    // Gerade angehalten (Pause, Ende): Stand sichern.
                    flushProgress(item)
                }
                wasPlaying = playing
            }
        }
    }

    private fun flushProgress(item: PlaybackItem) {
        // Nur lokale Videos haben einen Fortschritt am Server (ohne Anmeldung lehnt er still ab).
        if (item.kind != PlaybackItem.Kind.VIDEO) return
        val position = runCatching { player.currentPosition }.getOrNull() ?: return
        val duration = runCatching { player.duration }.getOrNull()?.takeIf { it > 0 }
        if (position <= 0) return
        scope.launch(Dispatchers.IO) {
            bestEffort { api.saveProgress(item.id, position / 1000.0, duration?.let { it / 1000.0 }) }
        }
    }

    companion object {
        private const val TAG = "MeshTube"
        private const val TICK_MS = 1_000L
        private const val VIEW_AFTER_MS = 10_000L
        private const val PROGRESS_EVERY_MS = 10_000L
        private const val PIP_CLOSE_WINDOW_MS = 3_000L

        /** So lange darf der Player trotz Daten im Puffer (bzw. ohne Antwort des Wiedergabe-Threads) stehen ([startStallWatch]). */
        private const val STALL_MS = 6_000L

        /** Ab so viel Vorrat müsste es längst laufen (ExoPlayer startet ab 1,5 s, nach einem Aussetzer ab 3 s). */
        private const val STALL_BUFFER_MS = 5_000L

        /** Neuaufbauten je Element, bevor ein Fehler kommt (erster: Hardware-Decoder gesperrt, zweiter: falls es zwei gibt). */
        private const val MAX_REBUILDS = 2

        /** Geschwindigkeit, solange lange gedrückt wird. */
        const val BOOST_SPEED = 2f

        /** Wählbare Geschwindigkeiten (Einstellungen im Player). */
        val SPEEDS = listOf(0.25f, 0.5f, 0.75f, 1f, 1.25f, 1.5f, 1.75f, 2f)

        /** Versuche je Ladevorgang, bevor die Wiedergabe mit einem Fehler endet (Standard von Media3: 3). */
        private const val LOAD_RETRIES = 8

        private val NETWORK_ERRORS = setOf(
            PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT,
            PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
            PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS,
            PlaybackException.ERROR_CODE_IO_INVALID_HTTP_CONTENT_TYPE,
            PlaybackException.ERROR_CODE_IO_UNSPECIFIED,
            PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED,
        )
    }
}
