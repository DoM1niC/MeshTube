package eu.threedns.meshtube.ui.shorts

import android.util.Log
import androidx.compose.runtime.Stable
import androidx.compose.runtime.mutableStateListOf
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.player.PlaybackItem
import kotlinx.coroutines.launch

/**
 * Drei Player für den Swipe-Feed: der aktuelle, der nächste (vorgeladen, damit er beim Wischen sofort läuft) und der
 * vorige (zurückwischen ohne Neuladen). Karte `i` gehört immer zu Platz `i mod 3` – damit belegen vorige, aktuelle und
 * nächste Karte stets drei verschiedene Plätze, und beim Weiterwischen wird nur der frei gewordene neu beladen.
 *
 * Die Player kommen aus [eu.threedns.meshtube.player.PlayerManager.createPlayer]: gleiche Netz-/Kopfzeilen-Logik wie
 * Videos (Bearer nur an die eigene Instanz), aber ohne MediaSession und Audio-Fokus – ein Wisch soll keine
 * Medien-Benachrichtigung erzeugen. Nur auf dem Haupt-Thread benutzen.
 */
@Stable
class ShortsPlayerPool(private val container: AppContainer) {
    private val players: List<ExoPlayer> = List(SLOTS) { slot ->
        container.player.createPlayer().apply {
            repeatMode = Player.REPEAT_MODE_ONE
            addListener(SlotListener(slot))
        }
    }

    /** Was je Platz geladen ist ([loadKey]); als Compose-Zustand, damit die Karten ihre Bildfläche erst dann zeigen. */
    private val loaded = mutableStateListOf<String?>(*arrayOfNulls(SLOTS))

    /** Wiedergabe des Platzes gescheitert (auch nach dem Ausweichen) – die Karte bietet „Erneut versuchen“ an. */
    private val failed = mutableStateListOf(*BooleanArray(SLOTS).toTypedArray())
    private val entries = arrayOfNulls<FeedEntry>(SLOTS)
    private val fallbackUsed = BooleanArray(SLOTS)
    private val loops = IntArray(SLOTS)
    private var activeSlot = -1
    private var released = false

    fun playerFor(index: Int): ExoPlayer = players[index.mod(SLOTS)]

    /** Hält Platz `index mod 3` gerade genau diese Karte? */
    fun holds(index: Int, entry: FeedEntry): Boolean = loaded[index.mod(SLOTS)] == loadKey(entry)

    fun failed(index: Int, entry: FeedEntry): Boolean = holds(index, entry) && failed[index.mod(SLOTS)]

    /** Nach einem Fehler erneut laden (prepare() setzt den Fehlerzustand des Players zurück). */
    fun retry(index: Int) {
        val slot = index.mod(SLOTS)
        failed[slot] = false
        players[slot].prepare()
    }

    /** Schleifen des Platzes seit dem Laden (für die Empfehlungen). */
    fun loops(index: Int): Int = loops[index.mod(SLOTS)]

    /** Karte [index] auf ihren Platz laden, falls dort etwas anderes liegt; null bzw. nicht fertig = Platz leeren. */
    fun assign(index: Int, entry: FeedEntry?) {
        if (released || index < 0) return
        val slot = index.mod(SLOTS)
        val video = entry?.video
        val url = video?.takeIf { it.isReady }?.hlsUrl?.let { container.apiClient.resolve(it) }
        val key = if (entry != null && url != null) loadKey(entry) else null
        if (loaded[slot] == key) return
        val player = players[slot]
        entries[slot] = entry?.takeIf { key != null }
        fallbackUsed[slot] = false
        failed[slot] = false
        loops[slot] = 0
        if (entry == null || url == null) {
            player.stop()
            player.clearMediaItems()
        } else {
            player.playWhenReady = false
            player.setMediaItem(mediaItem(url, entry))
            player.prepare()
        }
        loaded[slot] = key
    }

    /**
     * Nur Karte [index] spielt ([play]), alle anderen stehen. Wer die aktive Rolle verliert, springt an den Anfang –
     * zurückgewischt beginnt ein Short von vorn (wie bei YouTube).
     */
    fun setActive(index: Int, play: Boolean) {
        if (released) return
        val slot = if (index >= 0) index.mod(SLOTS) else -1
        if (slot != activeSlot) {
            if (activeSlot >= 0) players[activeSlot].apply {
                playWhenReady = false
                if (mediaItemCount > 0) seekTo(0)
            }
            activeSlot = slot
            if (slot >= 0) loops[slot] = 0
        }
        players.forEachIndexed { i, p -> if (i != slot) p.playWhenReady = false }
        if (slot >= 0) players[slot].playWhenReady = play
    }

    fun setMuted(muted: Boolean) {
        players.forEach { it.volume = if (muted) 0f else 1f }
    }

    /**
     * Feed verlassen (Reiter gewechselt, Bildschirm verdeckt): anhalten und leeren, aber NICHT freigeben. stop() gibt
     * die Decoder auf dem Wiedergabe-Thread frei, ohne den Haupt-Thread zu blockieren; release() wartete je Player bis
     * zu 500 ms – beim häufigsten Wechsel der App (Start ↔ Shorts) dreimal. Zurück lädt [assign] neu.
     */
    fun park() {
        if (released) return
        players.forEach { p ->
            p.playWhenReady = false
            p.stop()
            p.clearMediaItems()
        }
        for (slot in 0 until SLOTS) {
            loaded[slot] = null
            failed[slot] = false
            entries[slot] = null
            fallbackUsed[slot] = false
            loops[slot] = 0
        }
        activeSlot = -1
    }

    /** Endgültig (ViewModel weg). */
    fun release() {
        if (released) return
        released = true
        players.forEach { it.release() }
    }

    private fun mediaItem(url: String, entry: FeedEntry): MediaItem = MediaItem.Builder()
        .setUri(url)
        .setMediaId(entry.key)
        // Der Proxy für föderierte Videos endet nicht auf .m3u8 – Typ ausdrücklich angeben.
        .setMimeType(MimeTypes.APPLICATION_M3U8)
        // Offline gespeichert: nur die gespeicherte Stufe (die Player lesen zuerst aus dem Offline-Speicher).
        .apply {
            val kind = if (entry.video.remote) PlaybackItem.Kind.REMOTE else PlaybackItem.Kind.VIDEO
            container.offline.streamKeys(kind, entry.video.id)?.let { setStreamKeys(it) }
        }
        .build()

    /**
     * Schleifen zählen und bei föderierten Shorts einmal auf den Proxy der eigenen Instanz ausweichen, wenn die
     * Gegenseite nicht ausliefert – sonst bliebe die Karte schwarz.
     */
    private inner class SlotListener(private val slot: Int) : Player.Listener {
        override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
            if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT) loops[slot]++
        }

        override fun onPlayerError(error: PlaybackException) {
            val entry = entries[slot] ?: return
            Log.w(TAG, "Short ${entry.video.id}: ${error.errorCodeName}")
            if (container.player.blockFailedDecoder(error)) {
                // Decoder ausgestiegen: mit dem nächsten weiter (siehe PlayerManager.blockFailedDecoder).
                players[slot].prepare()
                return
            }
            val fallback = entry.video.hlsFallbackUrl?.let { container.apiClient.resolve(it) }
            val player = players[slot]
            if (entry.video.remote && fallback != null && !fallbackUsed[slot]) {
                fallbackUsed[slot] = true
                val play = player.playWhenReady
                player.setMediaItem(mediaItem(fallback, entry))
                player.prepare()
                player.playWhenReady = play
                container.scope.launch { container.api.reportRemoteMedia(entry.video.id) }
            } else {
                // Nicht von selbst neu laden: Eine dauerhaft kaputte Quelle liefe sonst in einer Fehlerschleife.
                failed[slot] = true
            }
        }
    }

    companion object {
        const val SLOTS = 3
        private const val TAG = "MeshTube"

        /** Schlüssel des geladenen Inhalts: Karte + Adresse (eine fertig gewordene Karte bekommt erst dann eine). */
        fun loadKey(entry: FeedEntry): String = entry.key + "|" + entry.video.hlsUrl
    }
}
