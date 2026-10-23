package eu.threedns.meshtube.player

/**
 * Eine wählbare Qualitätsstufe: [height] = Bildhöhe der Spur (damit wählt der Player), [label] = wie YouTube nach der
 * KÜRZEREN Seite benannt – ein Hochkant-Video in 1080×1920 heißt „1080p“, nicht „1920p“.
 */
data class QualityOption(val height: Int, val label: String)

/** Qualitätsstufen aus den Video-Spuren eines HLS-Streams (reine Logik, ohne Player – siehe Unit-Test). */
object QualityLadder {
    /**
     * [sizes] = (Breite, Höhe) je Spur. Ohne unbekannte Größen (0, Audio), ohne doppelte Höhen, beste zuerst.
     * Fehlt die Breite (manche Playlists nennen nur die Höhe), zählt die Höhe allein.
     */
    fun options(sizes: List<Pair<Int, Int>>): List<QualityOption> = sizes
        .filter { (_, h) -> h > 0 }
        .distinctBy { (_, h) -> h }
        .sortedByDescending { (_, h) -> h }
        .map { (w, h) -> QualityOption(h, label(w, h)) }

    /** „720p“ – nach der kürzeren Seite; ohne Breite nach der Höhe. */
    fun label(width: Int, height: Int): String = "${if (width > 0) minOf(width, height) else height}p"
}
