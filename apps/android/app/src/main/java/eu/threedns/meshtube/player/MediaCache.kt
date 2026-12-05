package eu.threedns.meshtube.player

import android.content.Context
import android.util.Base64
import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.TransferListener
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.CacheKeyFactory
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import eu.threedns.meshtube.util.bestEffort
import java.io.File
import java.util.concurrent.ConcurrentHashMap

/**
 * Zwischenspeicher für Video-Segmente (alle Player: Watch, Miniplayer, Shorts). Was einmal geladen wurde, kommt beim
 * Zurückspulen, beim erneuten Ansehen und in der Shorts-Schleife von der Platte – und ein Netzwechsel mitten im Video
 * trifft nur noch das, was noch nicht da ist.
 *
 * Bewusst NICHT zwischengespeichert ([cacheable]):
 *  - Playlists (`.m3u8`): Die geschützten tragen Zugriffstoken mit Ablauf, und eine gespeicherte Playlist führte nach
 *    Tagen zu Segmenten mit totem Token. Sie sind klein und kommen immer frisch.
 *  - Live ([liveHosts]): MediaMTX-Playlists ändern sich ständig, Segmente sieht niemand zweimal.
 *  - Der Remote-Proxy der eigenen Instanz (`/api/…`): signierte Adressen für Playlists UND Segmente.
 * Segmente sind unveränderlich (Server: `immutable`); der Schlüssel lässt den Token-Parameter `t` weg, sonst zählte
 * jede Sitzung als neues Video.
 */
@OptIn(UnstableApi::class)
object MediaCache {
    const val DIR = "media"
    private const val MAX_BYTES = 300L * 1024 * 1024

    @Volatile
    private var instance: SimpleCache? = null

    /** Hosts ([hostKey]), deren Medien live sind (MediaMTX) – trägt der PlayerManager beim Start eines Livestreams ein. */
    val liveHosts: MutableSet<String> = ConcurrentHashMap.newKeySet()

    /**
     * „host:port“ einer Adresse (null = ohne Host, etwa Dateien). MIT Port: MediaMTX läuft oft unter demselben Namen wie
     * die Instanz, nur auf einem anderen Port (`http://host:8888` neben `http://host:3000`) – nach dem ersten Livestream
     * galt sonst die ganze Instanz als „live“ (kein Zwischenspeicher mehr) und bekam die Kopfzeilen des Streams.
     */
    fun hostKey(uri: Uri): String? {
        val host = uri.host ?: return null
        val port = if (uri.port != -1) uri.port else if (uri.scheme.equals("http", ignoreCase = true)) 80 else 443
        return "$host:$port"
    }

    /** EIN SimpleCache je Verzeichnis und Prozess (ein zweiter würfe IllegalStateException). */
    fun get(context: Context): SimpleCache = instance ?: synchronized(this) {
        instance ?: SimpleCache(
            File(context.cacheDir, DIR),
            LeastRecentlyUsedCacheEvictor(MAX_BYTES),
            MediaDatabase.get(context),
        ).also { instance = it }
    }

    /** Belegter Platz in Bytes (für Einstellungen → Speicher). */
    fun size(context: Context): Long = runCatching { get(context).cacheSpace }.getOrDefault(0L)

    /** Alles entfernen – über den Cache selbst, nie durch Löschen des Ordners (der Index läge sonst daneben). */
    fun clear(context: Context) {
        val cache = get(context)
        cache.keys.toList().forEach { key -> bestEffort { cache.removeResource(key) } }
    }

    /**
     * Schlüssel ohne den Token-Parameter `t` – auch für die Offline-Videos (OfflineVideos), sonst fänden sie nichts.
     * Der Remote-Proxy der Instanz (`/api/v1/remote-media/hls?u=…&e=…&s=…`) bekommt die Adresse seines ZIELS als
     * Schlüssel: Ablauf und Signatur wechseln, und ob ein föderiertes Video direkt oder über den Proxy läuft, kann sich
     * zwischen Speichern und Abspielen ändern – beides fände sonst das Gespeicherte nicht.
     */
    val keyFactory = CacheKeyFactory { spec -> spec.key ?: proxyTarget(spec.uri) ?: withoutToken(spec.uri) }

    private const val REMOTE_PROXY_PATH = "/api/v1/remote-media/hls"

    private fun proxyTarget(uri: Uri): String? {
        if (uri.path != REMOTE_PROXY_PATH) return null
        val encoded = uri.getQueryParameter("u") ?: return null
        val target = runCatching { String(Base64.decode(encoded, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP), Charsets.UTF_8) }.getOrNull()
        return target?.takeIf { it.startsWith("http://") || it.startsWith("https://") }
    }

    /** Quelle für die Player: Segmente über den Zwischenspeicher, alles andere direkt über [upstream]. */
    fun dataSourceFactory(context: Context, upstream: DataSource.Factory): DataSource.Factory {
        val cached = CacheDataSource.Factory()
            .setCache(get(context))
            .setUpstreamDataSourceFactory(upstream)
            .setCacheKeyFactory(keyFactory)
            // Ist der Speicher kaputt oder voll gesperrt: lieber direkt laden als abbrechen.
            .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
        return DataSource.Factory { RoutingDataSource(cached.createDataSource(), upstream.createDataSource()) }
    }

    private fun cacheable(uri: Uri): Boolean {
        val scheme = uri.scheme
        if (scheme != "http" && scheme != "https") return false
        val path = uri.path.orEmpty()
        if (path.endsWith(".m3u8") || path.startsWith("/api/")) return false
        return hostKey(uri) !in liveHosts
    }

    private fun withoutToken(uri: Uri): String {
        if (uri.getQueryParameter("t") == null || uri.path?.startsWith("/media/") != true) return uri.toString()
        val builder = uri.buildUpon().clearQuery()
        uri.queryParameterNames.filter { it != "t" }.forEach { name -> uri.getQueryParameters(name).forEach { builder.appendQueryParameter(name, it) } }
        return builder.build().toString()
    }

    /** Entscheidet je Abruf (in [open]), ob er über den Zwischenspeicher läuft. */
    private class RoutingDataSource(private val cached: DataSource, private val direct: DataSource) : DataSource {
        private var active: DataSource? = null

        override fun addTransferListener(transferListener: TransferListener) {
            cached.addTransferListener(transferListener)
            direct.addTransferListener(transferListener)
        }

        override fun open(dataSpec: DataSpec): Long {
            val source = if (cacheable(dataSpec.uri)) cached else direct
            active = source
            return source.open(dataSpec)
        }

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int = checkNotNull(active).read(buffer, offset, length)

        override fun getUri(): Uri? = active?.uri

        override fun getResponseHeaders(): Map<String, List<String>> = active?.responseHeaders ?: emptyMap()

        override fun close() {
            try {
                active?.close()
            } finally {
                active = null
            }
        }
    }
}

/**
 * EINE Media3-Datenbank für die App (Index des Zwischenspeichers, der Offline-Videos und ihrer Downloads). Mehrere
 * Helfer auf derselben Datei könnten sich gegenseitig sperren.
 */
@OptIn(UnstableApi::class)
object MediaDatabase {
    @Volatile
    private var instance: StandaloneDatabaseProvider? = null

    fun get(context: Context): StandaloneDatabaseProvider = instance ?: synchronized(this) {
        instance ?: StandaloneDatabaseProvider(context.applicationContext).also { instance = it }
    }
}
