package eu.threedns.meshtube.ui.components.emoji

import android.content.Context
import android.graphics.Paint
import android.icu.text.BreakIterator
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.core.content.edit
import eu.threedns.meshtube.R
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Ein Emoji mit Kategorie und Suchbegriffen (deutsch + englisch aus Unicode CLDR, Umlaute als ae/oe/ue/ss). Das erste
 * Wort ist das Kürzel für `:name:` – wie im Web (apps/web/src/lib/emojiData.ts).
 */
data class EmojiEntry(val emoji: String, val group: Int, val words: List<String>) {
    val code: String get() = words.firstOrNull().orEmpty()
}

/**
 * Alle Emojis aus `assets/emoji.tsv` (erzeugt aus der Palette des Webs: `node apps/android/scripts/gen-emoji-asset.mjs`)
 * – nur, was die Schrift des Geräts darstellen kann (ältere Android-Versionen kennen die neuesten Emojis nicht).
 */
object EmojiCatalog {
    /** Namen der Kategorien 0 bis 8 (Reihenfolge wie in der Datei). */
    val GROUPS = listOf(
        R.string.emoji_group_smileys,
        R.string.emoji_group_people,
        R.string.emoji_group_animals,
        R.string.emoji_group_food,
        R.string.emoji_group_travel,
        R.string.emoji_group_activities,
        R.string.emoji_group_objects,
        R.string.emoji_group_symbols,
        R.string.emoji_group_flags,
    )

    @Volatile
    private var cache: List<EmojiEntry>? = null

    /** Schon geladen? (für die :name-Vorschläge, die nicht warten sollen) */
    val loaded: List<EmojiEntry>? get() = cache

    suspend fun load(context: Context): List<EmojiEntry> = cache ?: withContext(Dispatchers.IO) {
        val paint = Paint()
        context.applicationContext.assets.open("emoji.tsv").bufferedReader().useLines { lines ->
            lines.mapNotNull { line ->
                val p = line.split('\t')
                if (p.size < 3 || !paint.hasGlyph(p[1])) return@mapNotNull null
                EmojiEntry(p[1], p[0].toIntOrNull() ?: return@mapNotNull null, p[2].split(' ').filter { it.isNotEmpty() })
            }.toList()
        }.also { cache = it }
    }

    /** Suche wie in der Tastatur: Wortanfang vor „enthält“, in der Reihenfolge der Palette. */
    fun search(all: List<EmojiEntry>, query: String, limit: Int = 64): List<EmojiEntry> {
        val q = normalize(query)
        if (q.isEmpty()) return emptyList()
        val prefix = ArrayList<EmojiEntry>()
        val other = ArrayList<EmojiEntry>()
        for (e in all) {
            if (prefix.size >= limit) break
            when {
                e.words.any { it.startsWith(q) } -> prefix += e
                other.size < limit && e.words.any { it.contains(q) } -> other += e
            }
        }
        return (prefix + other).take(limit)
    }

    /** Kürzel-Treffer für `:name` (wie im Web): exakte Wörter zuerst, dann Wortanfänge; ab 2 Zeichen. */
    fun matchShortcode(all: List<EmojiEntry>, query: String, limit: Int = 8): List<EmojiEntry> {
        val q = normalize(query)
        if (q.length < 2) return emptyList()
        val exact = ArrayList<EmojiEntry>()
        val prefix = ArrayList<EmojiEntry>()
        for (e in all) {
            if (exact.size >= limit) break
            when {
                q in e.words -> exact += e
                prefix.size < limit && e.words.any { it.startsWith(q) } -> prefix += e
            }
        }
        return (exact + prefix).take(limit)
    }

    /** Wie die Suchbegriffe: klein, Umlaute ausgeschrieben – „fröhlich“ findet „froehlich“. */
    private fun normalize(s: String): String = s.trim().lowercase()
        .replace("ä", "ae").replace("ö", "oe").replace("ü", "ue").replace("ß", "ss")
}

/** Zuletzt verwendete Emojis, neueste zuerst (geräteweit, wie bei MeshUp). */
object EmojiRecents {
    private const val MAX = 32

    private fun prefs(context: Context) = context.getSharedPreferences("emoji", Context.MODE_PRIVATE)

    fun load(context: Context): List<String> =
        prefs(context).getString("recent", null)?.split(' ')?.filter { it.isNotEmpty() }.orEmpty()

    fun add(context: Context, emoji: String) {
        val list = (listOf(emoji) + load(context).filter { it != emoji }).take(MAX)
        prefs(context).edit { putString("recent", list.joinToString(" ")) }
    }
}

/** Ein angefangenes `:name` direkt vor dem Cursor: ab [start] (dem Doppelpunkt), gesuchter Teil [query]. */
data class ShortcodeQuery(val start: Int, val query: String)

object EmojiShortcodes {
    // Davor Zeilenanfang oder Leerzeichen, danach 2–30 Buchstaben/Ziffern – so löst weder „:“ allein noch eine Uhrzeit
    // wie 12:30 aus (deren „:“ steht nach einer Ziffer). Wie MentionTextarea im Web.
    private val PATTERN = Regex("""(?:^|\s):([a-z0-9_+\-]{2,30})$""", RegexOption.IGNORE_CASE)

    fun find(value: TextFieldValue): ShortcodeQuery? {
        if (!value.selection.collapsed) return null
        val before = value.text.substring(0, value.selection.start.coerceIn(0, value.text.length))
        val m = PATTERN.find(before) ?: return null
        val query = m.groupValues[1]
        return ShortcodeQuery(before.length - query.length - 1, query)
    }

    /** `:name` durch das Emoji ersetzen, Cursor dahinter. */
    fun apply(value: TextFieldValue, q: ShortcodeQuery, emoji: String): TextFieldValue {
        val end = value.selection.start
        val text = value.text.substring(0, q.start) + emoji + value.text.substring(end)
        return TextFieldValue(text, TextRange(q.start + emoji.length))
    }

    /** Emoji an der Cursorposition einfügen (Fach). */
    fun insert(value: TextFieldValue, emoji: String): TextFieldValue {
        val start = value.selection.min.coerceIn(0, value.text.length)
        val end = value.selection.max.coerceIn(0, value.text.length)
        val text = value.text.substring(0, start) + emoji + value.text.substring(end)
        return TextFieldValue(text, TextRange(start + emoji.length))
    }

    /** Ein Zeichen (Graphem – auch ein Emoji aus mehreren Codepoints) vor dem Cursor löschen (Rücktaste im Fach). */
    fun backspace(value: TextFieldValue): TextFieldValue {
        if (!value.selection.collapsed) {
            return TextFieldValue(value.text.removeRange(value.selection.min, value.selection.max), TextRange(value.selection.min))
        }
        val end = value.selection.start
        if (end <= 0) return value
        // ICU kennt erweiterte Graphem-Cluster: 👨‍👩‍👧 oder 👍🏽 verschwinden mit EINEM Tipp, nicht Codepoint für Codepoint.
        val it = BreakIterator.getCharacterInstance()
        it.setText(value.text)
        val start = it.preceding(end).takeIf { p -> p != BreakIterator.DONE } ?: (end - 1)
        return TextFieldValue(value.text.removeRange(start, end), TextRange(start))
    }
}
