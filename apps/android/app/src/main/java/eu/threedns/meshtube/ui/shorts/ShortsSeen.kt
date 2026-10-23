package eu.threedns.meshtube.ui.shorts

import android.content.Context
import androidx.core.content.edit

/**
 * Gedächtnis des Shorts-Feeds für GÄSTE (wie `#lib/shortsSeen.ts` im Web). Angemeldete haben ein Gedächtnis am Server
 * (feed_impressions); ohne Konto war der Feed bei jedem Einstieg derselbe. Deshalb führt die App die Liste selbst und
 * schickt sie als `exclude` mit – der Server mischt den Rest zufällig. Bewusst schlicht: SharedPreferences, kein Server.
 */
class ShortsSeen(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** Zuletzt ausgelieferte IDs, neueste zuletzt (abgelaufene fallen weg). */
    fun ids(now: Long = System.currentTimeMillis()): List<String> = SeenList.parse(prefs.getString(KEY, null), now).map { it.id }

    /** Ausgelieferte Shorts vormerken. */
    fun remember(ids: List<String>, now: Long = System.currentTimeMillis()) {
        if (ids.isEmpty()) return
        val merged = SeenList.merge(SeenList.parse(prefs.getString(KEY, null), now), ids, now)
        prefs.edit { putString(KEY, SeenList.encode(merged)) }
    }

    private companion object {
        const val PREFS = "shorts_seen"
        const val KEY = "seen"
    }
}

/** Reine Listenlogik (testbar): Einträge „id@zeit“, je Zeile einer. */
internal object SeenList {
    data class Entry(val id: String, val at: Long)

    /** Nach dieser Zeit darf ein Short wieder auftauchen. */
    const val TTL_MS = 6 * 60 * 60_000L

    /** Deckel, damit die Adresse der Anfrage nicht ausufert (der Server nimmt höchstens 300). */
    const val MAX = 250

    fun parse(raw: String?, now: Long): List<Entry> {
        if (raw.isNullOrBlank()) return emptyList()
        val cutoff = now - TTL_MS
        return raw.lineSequence().mapNotNull { line ->
            val at = line.substringAfterLast('@', "").toLongOrNull() ?: return@mapNotNull null
            val id = line.substringBeforeLast('@')
            if (id.isBlank() || at <= cutoff) null else Entry(id, at)
        }.toList()
    }

    /** Neue IDs hinten anhängen (schon bekannte bleiben, wo sie sind), höchstens [MAX]. */
    fun merge(existing: List<Entry>, ids: List<String>, now: Long): List<Entry> {
        val known = existing.mapTo(HashSet()) { it.id }
        val fresh = ids.filter { it.isNotBlank() && known.add(it) }.map { Entry(it, now) }
        return (existing + fresh).takeLast(MAX)
    }

    fun encode(entries: List<Entry>): String = entries.joinToString("\n") { "${it.id}@${it.at}" }
}
