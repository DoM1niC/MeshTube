package eu.threedns.meshtube.ui.shorts

import eu.threedns.meshtube.data.api.EngagementEvent
import eu.threedns.meshtube.data.api.PublicVideo

/**
 * Ein Besuch eines Shorts im Feed: von „wird gezeigt“ bis „weggewischt“. Gezählt wird nur die Zeit, in der die App
 * vorn ist ([pause]/[resume]) – sonst meldete ein Short, über dem man das Handy weggelegt hat, Stunden Verweildauer.
 * [playedMs] = tatsächlich abgespielte Zeit (der Ticker zählt nur, solange der Player läuft), [loops] = wie oft die
 * Endlosschleife neu begonnen hat.
 */
internal class ShortVisit(val entry: FeedEntry, now: Long) {
    private var dwellBefore = 0L
    private var resumedAt: Long? = now
    var playedMs = 0L
    var loops = 0
    var viewSent = false

    fun pause(now: Long) {
        val since = resumedAt ?: return
        dwellBefore += (now - since).coerceAtLeast(0)
        resumedAt = null
    }

    fun resume(now: Long) {
        if (resumedAt == null) resumedAt = now
    }

    fun dwellMs(now: Long): Long = dwellBefore + (resumedAt?.let { (now - it).coerceAtLeast(0) } ?: 0)
}

/**
 * Rückmeldungen an die Empfehlungen sammeln (wie der Shorts-Feed im Web): je verlassenem Short Verweildauer,
 * abgespielte Zeit und Schleifen. Gesendet wird gebündelt – bei [FLUSH_AT] Einträgen, nach [FLUSH_AFTER_MS] oder
 * wenn die App in den Hintergrund geht. `playedMs = 0` wird trotzdem gemeldet: Der Server wertet es nicht als
 * Ablehnung (Autoplay blockiert, Warnschirm), nur als Impression.
 */
internal class EngagementBatch {
    private val pending = ArrayList<EngagementEvent>()

    val isEmpty: Boolean get() = pending.isEmpty()

    /** Eintrag aufnehmen; true = jetzt senden. */
    fun add(event: EngagementEvent): Boolean {
        pending += event
        return pending.size >= FLUSH_AT
    }

    /** Alles Gesammelte herausnehmen (der Server nimmt höchstens [MAX_PER_REQUEST] je Anfrage). */
    fun drain(): List<List<EngagementEvent>> {
        val all = pending.toList()
        pending.clear()
        return all.chunked(MAX_PER_REQUEST)
    }

    companion object {
        const val FLUSH_AT = 8
        const val FLUSH_AFTER_MS = 5_000L
        const val MAX_PER_REQUEST = 50
        private const val MAX_MS = 600_000L
        private const val MAX_LOOPS = 50

        /** Ereignis zu einem Besuch (null bei 0 ms Verweildauer – dann war das Short nie wirklich zu sehen). */
        fun event(video: PublicVideo, dwellMs: Long, playedMs: Long, loops: Int, durationSeconds: Double?): EngagementEvent? {
            if (dwellMs <= 0) return null
            return EngagementEvent(
                videoId = video.id,
                remote = video.remote,
                dwellMs = dwellMs.coerceAtMost(MAX_MS),
                playedMs = playedMs.coerceIn(0, MAX_MS),
                loops = loops.coerceIn(0, MAX_LOOPS),
                durationSeconds = durationSeconds?.takeIf { it > 0 },
            )
        }
    }
}
