package eu.threedns.meshtube.offline

import androidx.core.content.edit
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.StreamKey
import androidx.media3.common.TrackSelectionParameters
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.NoOpCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.offline.DefaultDownloadIndex
import androidx.media3.exoplayer.offline.DefaultDownloaderFactory
import androidx.media3.exoplayer.offline.Download
import androidx.media3.exoplayer.offline.DownloadHelper
import androidx.media3.exoplayer.offline.DownloadManager
import androidx.media3.exoplayer.offline.DownloadNotificationHelper
import androidx.media3.exoplayer.offline.DownloadService
import androidx.media3.exoplayer.scheduler.Requirements
import eu.threedns.meshtube.MainActivity
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.account.AccountManager
import eu.threedns.meshtube.data.api.ApiClient
import eu.threedns.meshtube.data.api.ApiJson
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.data.session.SessionStore
import eu.threedns.meshtube.data.settings.SettingsRepository
import eu.threedns.meshtube.player.MediaCache
import eu.threedns.meshtube.player.MediaDatabase
import eu.threedns.meshtube.player.PlaybackItem
import eu.threedns.meshtube.push.PushNotifierExtras
import eu.threedns.meshtube.util.Strings
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import okhttp3.OkHttpClient
import java.io.File
import java.io.IOException
import java.util.concurrent.Executors
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** Was zu einem Offline-Video gespeichert wird (Media3 `DownloadRequest.data`). */
@Serializable
data class OfflineMeta(val video: PublicVideo, val height: Int = 0, val estimatedBytes: Long = 0)

/** Ein Offline-Video und sein Stand. [percent] 0–100 (unbekannt: -1). */
data class OfflineItem(
    val id: String,
    val video: PublicVideo,
    val height: Int,
    val state: Int,
    val percent: Float,
    val bytes: Long,
    val estimatedBytes: Long,
    val updatedAt: Long,
    /** Gespeicherte Stufe (aus dem Auftrag) – für [OfflineVideos.streamKeys], ohne die Datenbank zu fragen. */
    val streamKeys: List<StreamKey> = emptyList(),
) {
    val done: Boolean get() = state == Download.STATE_COMPLETED
    val failed: Boolean get() = state == Download.STATE_FAILED
    val active: Boolean get() = state == Download.STATE_QUEUED || state == Download.STATE_DOWNLOADING || state == Download.STATE_RESTARTING
}

/** Eine wählbare Qualität (eine Stufe der HLS-Leiter) mit grob geschätzter Größe. */
data class OfflineQuality(val height: Int, val estimatedBytes: Long)

/**
 * Vorbereitetes Speichern: Die Playlists sind gelesen, die Stufen bekannt. [OfflineVideos.start] mit einer davon oder
 * [OfflineVideos.cancel] – beides gibt den Helfer wieder frei.
 */
@OptIn(UnstableApi::class)
class OfflinePreparation internal constructor(
    val video: PublicVideo,
    val qualities: List<OfflineQuality>,
    internal val helper: DownloadHelper,
)

/**
 * Videos für unterwegs: eine Stufe der HLS-Leiter in der App speichern und ohne Netz abspielen (wie die Downloads bei
 * YouTube). Media3-Downloads in einem eigenen Speicher unter filesDir (das System räumt cacheDir bei Platzmangel – das
 * dürfte gespeicherte Videos nicht treffen), Index in der gemeinsamen Media3-Datenbank, Vordergrunddienst
 * [OfflineDownloadService].
 *
 * Abspielen: Der gemeinsame Player liest JEDE Anfrage zuerst hier ([readThrough], nur lesend) – gespeicherte Playlists
 * und Segmente kommen von der Platte, alles andere wie bisher übers Netz. Für ein gespeichertes Video legt er sich auf
 * die gespeicherte Stufe fest ([streamKeys]), sonst wählte er offline eine, die nicht da ist. Schlüssel wie im
 * [MediaCache] ohne den Token `t`: Ein privates Video trägt bei jedem Abruf einen anderen.
 *
 * Gehört dem Konto und der Instanz: Wechselt eins davon (auch Abmelden), wird alles entfernt – sonst blieben private
 * Videos des vorigen Kontos auf dem Gerät. Gast → Anmeldung behält sie.
 */
@OptIn(UnstableApi::class)
class OfflineVideos(
    private val context: Context,
    private val http: OkHttpClient,
    private val apiClient: ApiClient,
    private val session: SessionStore,
    private val account: AccountManager,
    private val settings: SettingsRepository,
    private val scope: CoroutineScope,
) {
    private val _items = MutableStateFlow<Map<String, OfflineItem>>(emptyMap())

    /** Alle Offline-Videos nach Video-ID (neueste zuerst über [OfflineItem.updatedAt]). */
    val items: StateFlow<Map<String, OfflineItem>> = _items.asStateFlow()

    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val notifications by lazy { DownloadNotificationHelper(context, OfflineDownloadService.CHANNEL) }
    private var progressJob: Job? = null

    /** Eigener Speicher ohne Verdrängung (die Videos bleiben, bis man sie entfernt). */
    val cache: SimpleCache by lazy { SimpleCache(File(context.filesDir, DIR), NoOpCacheEvictor(), MediaDatabase.get(context)) }

    private val upstream: DataSource.Factory by lazy { OkHttpDataSource.Factory(http) }

    private val listener = object : DownloadManager.Listener {
        override fun onDownloadChanged(downloadManager: DownloadManager, download: Download, finalException: Exception?) {
            val before = _items.value[download.request.id]
            update(download)
            if (download.state == Download.STATE_COMPLETED && before != null && before.state != Download.STATE_COMPLETED) notifyDone(download)
            if (download.state == Download.STATE_DOWNLOADING) watchProgress()
        }

        override fun onDownloadRemoved(downloadManager: DownloadManager, download: Download) {
            _items.value = _items.value - download.request.id
        }
    }

    /** Der Download-Manager (auch für den Dienst). Auf dem Haupt-Thread anlegen – er bindet sich an dessen Looper. */
    val manager: DownloadManager by lazy {
        val cacheSource = CacheDataSource.Factory()
            .setCache(cache)
            .setUpstreamDataSourceFactory(upstream)
            .setCacheKeyFactory(MediaCache.keyFactory)
        DownloadManager(context, DefaultDownloadIndex(MediaDatabase.get(context)), DefaultDownloaderFactory(cacheSource, Executors.newFixedThreadPool(2)))
            .apply {
                maxParallelDownloads = 2
                addListener(listener)
                scope.launch {
                    settings.settings.map { it.offlineWifiOnly }.distinctUntilChanged().collect { wifi ->
                        requirements = Requirements(if (wifi) Requirements.NETWORK_UNMETERED else Requirements.NETWORK)
                    }
                }
            }
    }

    /** Beim Start: gespeicherten Stand laden und auf Konto-/Instanzwechsel achten. */
    fun start() {
        manager
        scope.launch {
            val all = withContext(Dispatchers.IO) {
                runCatching {
                    buildList { manager.downloadIndex.getDownloads().use { c -> while (c.moveToNext()) add(c.download) } }
                }.getOrDefault(emptyList())
            }
            _items.value = all.mapNotNull(::toItem).associateBy { it.id }
            if (all.any { it.state == Download.STATE_DOWNLOADING || it.state == Download.STATE_QUEUED }) watchProgress()
        }
        // Konto UND Instanz: Ein Gast, der die Instanz wechselt, behält sein Konto (keins) – die Videos der vorigen
        // Instanz blieben sonst bis zum nächsten Start liegen.
        scope.launch {
            combine(session.session.map { it.instanceUrl }, account.user.map { it?.id }) { instance, userId -> instance to userId }
                .distinctUntilChanged()
                .collect { (instance, userId) -> checkOwner(instance, userId) }
        }
    }

    private fun checkOwner(instance: String?, userId: String?) {
        val hadOwner = prefs.contains(KEY_INSTANCE)
        val storedInstance = prefs.getString(KEY_INSTANCE, null)
        val storedUser = prefs.getString(KEY_USER, null)
        val foreign = hadOwner && (storedInstance != instance || (storedUser != null && storedUser != userId))
        if (foreign) removeAll()
        prefs.edit {
            putString(KEY_INSTANCE, instance)
            putString(KEY_USER, userId)
        }
    }

    // ---------------------------------------------------------------- Abfragen

    fun item(id: String): OfflineItem? = _items.value[id]

    /** Gespeichertes Video (fertig): Metadaten für die Watch-Seite ohne Netz. */
    fun video(id: String): PublicVideo? = _items.value[id]?.takeIf { it.done }?.video

    /** Wiedergabe: auf die gespeicherte Stufe festlegen (nur fertige Videos, lokal wie föderiert – nie Live). */
    fun streamKeys(kind: PlaybackItem.Kind, id: String): List<StreamKey>? {
        if (kind == PlaybackItem.Kind.LIVE) return null
        val item = _items.value[id]?.takeIf { it.done } ?: return null
        if (item.video.remote != (kind == PlaybackItem.Kind.REMOTE)) return null
        // Aus dem Stand im Speicher – der Aufruf kommt bei jedem Start der Wiedergabe auf dem Haupt-Thread.
        return item.streamKeys.takeIf { it.isNotEmpty() }
    }

    /** Quelle für den Player: erst der Offline-Speicher (nur lesend), sonst [upstream]. */
    fun readThrough(upstream: DataSource.Factory): DataSource.Factory = CacheDataSource.Factory()
        .setCache(cache)
        .setUpstreamDataSourceFactory(upstream)
        .setCacheWriteDataSinkFactory(null)
        .setCacheKeyFactory(MediaCache.keyFactory)
        .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)

    /** Belegter Platz (Bytes). */
    fun usedBytes(): Long = runCatching { cache.cacheSpace }.getOrDefault(0L)

    // ---------------------------------------------------------------- Speichern

    /** Playlists lesen und die Stufen anbieten (höchste zuerst). Wirft bei Netz- oder Formatfehlern. */
    suspend fun prepare(video: PublicVideo): OfflinePreparation {
        val url = apiClient.resolve(video.hlsUrl) ?: throw IOException("no stream")
        val mediaItem = MediaItem.Builder().setUri(url).setMimeType(MimeTypes.APPLICATION_M3U8).build()
        val helper = DownloadHelper.Factory()
            .setRenderersFactory(DefaultRenderersFactory(context))
            .setDataSourceFactory(upstream)
            .create(mediaItem)
        suspendCancellableCoroutine { cont ->
            cont.invokeOnCancellation { helper.release() }
            helper.prepare(
                object : DownloadHelper.Callback {
                    override fun onPrepared(helper: DownloadHelper, tracksInfoAvailable: Boolean) {
                        if (cont.isActive) cont.resume(Unit)
                    }

                    override fun onPrepareError(helper: DownloadHelper, e: IOException) {
                        helper.release()
                        if (cont.isActive) cont.resumeWithException(e)
                    }
                },
            )
        }
        val duration = video.durationSeconds ?: 0.0
        val byHeight = sortedMapOf<Int, Long>(compareByDescending { it })
        for (period in 0 until helper.periodCount) {
            for (group in helper.getTracks(period).groups) {
                if (group.type != C.TRACK_TYPE_VIDEO) continue
                for (i in 0 until group.length) {
                    val format = group.getTrackFormat(i)
                    if (format.height <= 0) continue
                    val bitrate = listOf(format.averageBitrate, format.bitrate, format.peakBitrate).firstOrNull { it > 0 } ?: 0
                    val bytes = (bitrate / 8.0 * duration).toLong()
                    byHeight[format.height] = maxOf(byHeight[format.height] ?: 0L, bytes)
                }
            }
        }
        if (byHeight.isEmpty()) byHeight[0] = 0L
        return OfflinePreparation(video, byHeight.map { (h, b) -> OfflineQuality(h, b) }, helper)
    }

    /** Mit der Stufe [quality] speichern (merkt sie als Vorschlag fürs nächste Mal). */
    fun start(prep: OfflinePreparation, quality: OfflineQuality) {
        val helper = prep.helper
        try {
            if (quality.height > 0) {
                val params = TrackSelectionParameters.DEFAULT.buildUpon()
                    .setMaxVideoSize(Int.MAX_VALUE, quality.height)
                    .setMinVideoSize(0, quality.height)
                    .setForceHighestSupportedBitrate(true)
                    .build()
                for (period in 0 until helper.periodCount) {
                    helper.clearTrackSelections(period)
                    helper.addTrackSelection(period, params)
                }
            }
            val meta = OfflineMeta(prep.video, quality.height, quality.estimatedBytes)
            val request = helper.getDownloadRequest(prep.video.id, ApiJson.encodeToString(OfflineMeta.serializer(), meta).encodeToByteArray())
            DownloadService.sendAddDownload(context, OfflineDownloadService::class.java, request, false)
            prefs.edit { putInt(KEY_LAST_HEIGHT, quality.height) }
        } finally {
            helper.release()
        }
    }

    fun cancel(prep: OfflinePreparation) = prep.helper.release()

    /** Zuletzt gewählte Stufe (Vorschlag in der Auswahl). */
    val lastHeight: Int get() = prefs.getInt(KEY_LAST_HEIGHT, DEFAULT_HEIGHT)

    /** Gescheitert: noch einmal (derselbe Auftrag – Media3 setzt ihn fort). */
    fun retry(id: String) {
        val request = runCatching { manager.downloadIndex.getDownload(id)?.request }.getOrNull() ?: return
        DownloadService.sendAddDownload(context, OfflineDownloadService::class.java, request, false)
    }

    fun remove(id: String) {
        _items.value = _items.value - id
        DownloadService.sendRemoveDownload(context, OfflineDownloadService::class.java, id, false)
    }

    fun removeAll() {
        _items.value = emptyMap()
        // Der Dienst lässt sich nur im Vordergrund starten. Scheitert das (Sitzung im Hintergrund abgelaufen), direkt
        // am Manager entfernen – sonst blieben die Videos des vorigen Kontos liegen und stünden beim nächsten Start wieder da.
        runCatching { DownloadService.sendRemoveAllDownloads(context, OfflineDownloadService::class.java, false) }
            .onFailure { bestEffort { manager.removeAllDownloads() } }
    }

    // ---------------------------------------------------------------- intern

    private fun toItem(download: Download): OfflineItem? {
        val meta = runCatching { ApiJson.decodeFromString(OfflineMeta.serializer(), download.request.data.decodeToString()) }.getOrNull() ?: return null
        return OfflineItem(
            id = download.request.id,
            video = meta.video,
            height = meta.height,
            state = download.state,
            percent = download.percentDownloaded,
            bytes = download.bytesDownloaded,
            estimatedBytes = meta.estimatedBytes,
            updatedAt = download.updateTimeMs,
            streamKeys = download.request.streamKeys,
        )
    }

    private fun update(download: Download) {
        if (download.state == Download.STATE_REMOVING) {
            _items.value = _items.value - download.request.id
            return
        }
        val item = toItem(download) ?: return
        _items.value = _items.value + (item.id to item)
    }

    /** Fortschritt meldet Media3 nicht als Ereignis – solange etwas lädt, jede Sekunde nachsehen. */
    private fun watchProgress() {
        if (progressJob?.isActive == true) return
        progressJob = scope.launch {
            while (isActive) {
                val current = manager.currentDownloads
                current.forEach(::update)
                if (current.none { it.state == Download.STATE_DOWNLOADING || it.state == Download.STATE_QUEUED }) break
                delay(PROGRESS_MS)
            }
        }
    }

    private fun notifyDone(download: Download) {
        val title = item(download.request.id)?.video?.title ?: return
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        val notification = notifications.buildDownloadCompletedNotification(
            context,
            android.R.drawable.stat_sys_download_done,
            openDownloads(context),
            Strings.get(R.string.offline_done_notification, title),
        )
        bestEffort { manager.notify(DONE_NOTIFICATION_BASE + (download.request.id.hashCode() and 0x0FFF), notification) }
    }

    companion object {
        const val DIR = "offline"
        private const val PREFS = "offline_videos"
        private const val KEY_INSTANCE = "instance"
        private const val KEY_USER = "user"
        private const val KEY_LAST_HEIGHT = "last_height"
        private const val DEFAULT_HEIGHT = 720
        private const val PROGRESS_MS = 1_000L
        private const val DONE_NOTIFICATION_BASE = 9000

        /** Benachrichtigung antippen → Downloads in der App. */
        fun openDownloads(context: Context): PendingIntent {
            val intent = Intent(context, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .setAction(PushNotifierExtras.ACTION_OPEN)
                .putExtra(PushNotifierExtras.EXTRA_URL, "/downloads")
            return PendingIntent.getActivity(context, 0x0FF1, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        }
    }
}
