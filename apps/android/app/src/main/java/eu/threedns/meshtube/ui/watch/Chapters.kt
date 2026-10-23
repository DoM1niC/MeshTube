package eu.threedns.meshtube.ui.watch

import eu.threedns.meshtube.data.api.Chapter

/**
 * Kapitel aus einer Videobeschreibung (YouTube-Konvention: „0:00 Intro“, „1:02:33 - Thema“), wie
 * `apps/web/src/lib/chapters.ts`. Gültig nur, wenn mindestens zwei Zeilen passen, die erste bei 0:00 beginnt und die
 * Zeiten streng aufsteigen – sonst sind es bloß zufällige Zeitangaben im Text. Föderierte Videos bringen ihre Kapitel
 * mit (PeerTube), die haben Vorrang.
 */
object Chapters {
    private val LINE = Regex("""^\s*[-–•·]?\s*\(?(\d{1,2}(?::\d{1,2}){1,2})\)?\s*[-–—:·|]?\s+(\S.*?)\s*$""")

    fun parse(description: String?, durationSeconds: Double? = null): List<Chapter> {
        if (description.isNullOrBlank()) return emptyList()
        val out = mutableListOf<Chapter>()
        for (line in description.split('\n')) {
            val m = LINE.matchEntire(line.trimEnd('\r')) ?: continue
            val start = toSeconds(m.groupValues[1]) ?: continue
            if (durationSeconds != null && durationSeconds > 0 && start >= durationSeconds) continue
            out += Chapter(start.toDouble(), m.groupValues[2].take(100))
        }
        if (out.size < 2 || out[0].start != 0.0) return emptyList()
        for (i in 1 until out.size) if (out[i].start <= out[i - 1].start) return emptyList()
        return out
    }

    private fun toSeconds(stamp: String): Long? {
        val p = stamp.split(':').map { it.toLongOrNull() ?: return null }
        return if (p.size == 3) p[0] * 3600 + p[1] * 60 + p[2] else p[0] * 60 + p[1]
    }
}
