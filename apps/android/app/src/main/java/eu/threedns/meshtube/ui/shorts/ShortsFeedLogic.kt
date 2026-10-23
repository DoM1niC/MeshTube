package eu.threedns.meshtube.ui.shorts

import androidx.compose.runtime.Immutable
import eu.threedns.meshtube.data.api.PublicVideo

/**
 * Ein Eintrag im Swipe-Feed. [key] ist NICHT die Video-ID: Der Feed endet nie – sind alle Shorts durch, rotiert der
 * Server die Sitzung und liefert sie erneut. Dieselbe ID darf also mehrfach in der Liste stehen; als Pager-Schlüssel
 * taugt nur ein eigener Zähler je Eintrag (im Web: `feedKey`).
 */
@Immutable
data class FeedEntry(val key: String, val video: PublicVideo)

/** Reine Regeln des Feeds (testbar, ohne Android). */
internal object ShortsFeedRules {
    /** Nachladen, sobald höchstens so viele Karten bis zum Ende übrig sind. */
    const val PRELOAD_DISTANCE = 3

    /** Wiederholungen nur gegen das Ende der Liste prüfen (nicht gegen alles – sonst stünde der Feed still). */
    const val RECENT_WINDOW = 24

    /** Nachladen nach einem Fehler: so viele Anläufe von selbst, danach erst wieder beim nächsten Wisch. */
    const val MAX_AUTO_RETRIES = 3

    /**
     * Eine nachgeladene Seite anhängen: Was in den letzten [RECENT_WINDOW] Einträgen schon steht, fällt weg – direkt
     * hintereinander soll dasselbe Short nicht zweimal laufen. Bestünde die Seite NUR aus solchen, wird sie trotzdem
     * angehängt: Ein Feed, der nicht mehr wächst, bliebe am letzten Short kleben.
     */
    fun newVideos(existing: List<FeedEntry>, incoming: List<PublicVideo>): List<PublicVideo> {
        val recent = existing.takeLast(RECENT_WINDOW).mapTo(HashSet()) { it.video.id }
        val fresh = incoming.filter { it.id !in recent }
        return fresh.ifEmpty { incoming }
    }

    /** Nachladen nötig? (aktive Karte nah am Ende) */
    fun needsMore(activeIndex: Int, size: Int): Boolean = activeIndex >= size - PRELOAD_DISTANCE

    /**
     * Ausschlussliste für Gäste: gemerkte plus schon geladene IDs, ohne Dubletten, die jüngsten [SeenList.MAX].
     */
    fun guestExclude(seen: List<String>, loaded: List<String>): List<String> =
        LinkedHashSet<String>().apply {
            addAll(seen)
            addAll(loaded)
        }.toList().takeLast(SeenList.MAX)

    /**
     * Ab wann ein Short als Aufruf zählt: nach 25 % der Laufzeit, höchstens nach 10 s – kurze Shorts zählen so schon
     * nach einem knappen Durchlauf. Unbekannte Dauer ⇒ 10 s.
     */
    fun viewThresholdMs(durationSeconds: Double?): Long {
        val seconds = durationSeconds ?: 0.0
        return if (seconds > 0) minOf(10_000L, Math.round(seconds * 250)) else 10_000L
    }

    /** Wartezeit vor dem n-ten automatischen Neuversuch (2 s, 4 s, 6 s). */
    fun retryDelayMs(attempt: Int): Long = attempt * 2_000L
}
