package eu.threedns.meshtube.player

import android.content.ComponentName
import android.content.Context
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Looper
import android.util.Log
import androidx.core.net.toUri
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture
import eu.threedns.meshtube.data.api.ApiClient
import eu.threedns.meshtube.data.api.AuthInterceptor
import eu.threedns.meshtube.data.api.Caption
import eu.threedns.meshtube.data.api.MeshTubeApi
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.data.settings.SettingsRepository
import eu.threedns.meshtube.data.settings.VideoQuality
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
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
    private val scope: CoroutineScope,
) {
    private val _current = MutableStateFlow<PlaybackItem?>(null)
    val current: StateFlow<PlaybackItem?> = _current.asStateFlow()

    private val _isPlaying = MutableStateFlow(false)
    val isPlaying: StateFlow<Boolean> = _isPlaying.asStateFlow()

    /** Bild-im-Bild aktiv (setzt die Activity) – dann läuft die Wiedergabe beim Verlassen der App natürlich weiter. */
    @Volatile
    var inPip = false

    /** Kopfzeilen je Host: Live-Ticket bzw. „ohne Anmeldung“. */
    private val hostHeaders = ConcurrentHashMap<String, Map<String, String>>()

    private var controllerFuture: ListenableFuture<MediaController>? = null
    private var fallbackUsed = false
    private var trackerJob: Job? = null

    /** Gemeinsamer Player – nur auf dem Haupt-Thread anfassen. */
    val player: ExoPlayer by lazy {
        check(Looper.myLooper() == Looper.getMainLooper()) { "Player nur auf dem Haupt-Thread" }
        createPlayer(mediaSession = true).also { p ->
            p.addListener(object : Player.Listener {
                override fun onIsPlayingChanged(isPlaying: Boolean) {
                    _isPlaying.value = isPlaying
                }

                override fun onPlayerError(error: PlaybackException) {
                    handleError(error)
                }
            })
        }
    }

    init {
        // Hintergrundwiedergabe aus: beim Verlassen der App anhalten (außer im Bild-im-Bild).
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStop(owner: LifecycleOwner) {
                if (!settings.settings.value.backgroundPlayback && !inPip && _current.value != null) {
                    runCatching { player.pause() }
                }
            }
        })
        // Qualitätsgrenze folgt den Einstellungen.
        scope.launch {
            settings.settings.map { it.qualityWifi to it.qualityMobile }.distinctUntilChanged().collect {
                if (_current.value != null) applyQualityCap(player)
            }
        }
    }

    /**
     * Neuer Player mit derselben Netz-/Header-Logik. [mediaSession] = der gemeinsame (Audio-Fokus, „Kopfhörer raus“ →
     * Pause); Shorts-Player bekommen keinen Audio-Fokus-Wechsel bei jedem Wisch.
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
            .setMediaSourceFactory(mediaSourceFactory())
            .setLoadControl(loadControl)
            .setAudioAttributes(
                AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(),
                mediaSession,
            )
            .setHandleAudioBecomingNoisy(mediaSession)
            .setWakeMode(if (mediaSession) C.WAKE_MODE_NETWORK else C.WAKE_MODE_NONE)
            .setSeekBackIncrementMs(10_000)
            .setSeekForwardIncrementMs(10_000)
            .build()
            .also { applyQualityCap(it) }
    }

    /** HLS (und Dateien/Content-URIs) über OkHttp, mit den Kopfzeilen je Host. */
    fun mediaSourceFactory(): MediaSource.Factory {
        val okHttp = OkHttpDataSource.Factory(http)
        val resolving = ResolvingDataSource.Factory(okHttp) { spec: DataSpec ->
            val host = spec.uri.host ?: return@Factory spec
            val extra = hostHeaders[host] ?: return@Factory spec
            spec.withAdditionalHeaders(extra)
        }
        return DefaultMediaSourceFactory(DefaultDataSource.Factory(context, resolving))
    }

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
            MediaItem.SubtitleConfiguration.Builder(Uri.parse(captionUrl))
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
            .build()
    }

    private fun registerHeaders(item: PlaybackItem, url: String) {
        val host = Uri.parse(url).host ?: return
        if (item.isLive) {
            // Live: Ticket oder ausdrücklich ohne Anmeldung – nie der Session-Token.
            hostHeaders[host] = if (item.bearer != null) mapOf("Authorization" to "Bearer ${item.bearer}") else mapOf(AuthInterceptor.NO_AUTH to "1")
        } else {
            hostHeaders.remove(host)
        }
    }

    /** Wiedergabe starten (ersetzt, was gerade läuft). [startMs] = Position, ab der begonnen wird. */
    fun play(item: PlaybackItem, startMs: Long = 0, playWhenReady: Boolean = true) {
        val p = player
        fallbackUsed = false
        _current.value = item
        applyQualityCap(p)
        applyCaptionPreference(p)
        p.setMediaItem(mediaItem(item), if (item.isLive) C.TIME_UNSET else startMs)
        p.prepare()
        p.playWhenReady = playWhenReady
        ensureSession()
        startTracking(item)
    }

    /** Gleiches Element schon geladen? (Watch-Seite kommt aus dem Miniplayer zurück → nicht neu laden.) */
    fun isCurrent(kind: PlaybackItem.Kind, id: String): Boolean = _current.value?.let { it.kind == kind && it.id == id } == true

    /** Alles anhalten, Benachrichtigung weg, Miniplayer zu. */
    fun stop() {
        trackerJob?.cancel()
        _current.value?.let { flushProgress(it) }
        _current.value = null
        runCatching {
            player.stop()
            player.clearMediaItems()
        }
        controllerFuture?.let { MediaController.releaseFuture(it) }
        controllerFuture = null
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
        val metered = context.getSystemService(ConnectivityManager::class.java)?.isActiveNetworkMetered ?: false
        val cap = if (metered) s.qualityMobile else s.qualityWifi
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
        val fallback = item.fallbackUrl?.let { api.client.resolve(it) }
        if (item.kind == PlaybackItem.Kind.REMOTE && fallback != null && !fallbackUsed && error.errorCode in NETWORK_ERRORS) {
            fallbackUsed = true
            val position = player.currentPosition
            player.setMediaItem(mediaItem(item, fallback), position)
            player.prepare()
            player.play()
            scope.launch(Dispatchers.IO) { api.reportRemoteMedia(item.id) }
        }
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
                            runCatching { if (item.kind == PlaybackItem.Kind.REMOTE) api.remoteView(item.id) else api.view(item.id) }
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
            runCatching { api.saveProgress(item.id, position / 1000.0, duration?.let { it / 1000.0 }) }
        }
    }

    companion object {
        private const val TAG = "MeshTube"
        private const val TICK_MS = 1_000L
        private const val VIEW_AFTER_MS = 10_000L
        private const val PROGRESS_EVERY_MS = 10_000L

        private val NETWORK_ERRORS = setOf(
            PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
            PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS,
            PlaybackException.ERROR_CODE_IO_INVALID_HTTP_CONTENT_TYPE,
            PlaybackException.ERROR_CODE_IO_UNSPECIFIED,
            PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED,
        )
    }
}
