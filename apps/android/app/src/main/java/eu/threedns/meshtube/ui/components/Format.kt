package eu.threedns.meshtube.ui.components

import android.icu.text.CompactDecimalFormat
import android.text.format.DateUtils
import eu.threedns.meshtube.R
import eu.threedns.meshtube.util.Strings
import java.text.DateFormat
import java.util.Date
import java.util.Locale

/** Zahlen, Größen, Dauer und Zeitangaben in der Sprache der App (außerhalb von Compose nutzbar). */
object Format {
    private fun locale(): Locale = Strings.locale.value

    /** „1,2 Mio.“ bzw. „1.2M“ – kurze Zahl für Aufrufe, Likes, Abonnenten. */
    fun compact(n: Long): String {
        if (n < 1000) return n.toString()
        return runCatching { CompactDecimalFormat.getInstance(locale(), CompactDecimalFormat.CompactStyle.SHORT).format(n) }
            .getOrDefault(n.toString())
    }

    fun compact(n: Int): String = compact(n.toLong())

    /** „1.234 Aufrufe“ / „1 Aufruf“ (Pluralform aus den Ressourcen). */
    fun views(n: Long): String = Strings.plural(R.plurals.format_views, n.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), compact(n))

    fun subscribers(n: Long): String = Strings.plural(R.plurals.format_subscribers, n.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), compact(n))

    fun videos(n: Long): String = Strings.plural(R.plurals.format_videos, n.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), compact(n))

    /** Dauer als „4:05“ bzw. „1:02:03“. */
    fun duration(seconds: Long): String {
        val s = seconds.coerceAtLeast(0)
        val h = s / 3600
        val m = (s % 3600) / 60
        val sec = s % 60
        return if (h > 0) "%d:%02d:%02d".format(h, m, sec) else "%d:%02d".format(m, sec)
    }

    fun duration(seconds: Double?): String = duration((seconds ?: 0.0).toLong())

    /** Millisekunden (Player-Position) als „4:05“. */
    fun position(ms: Long): String = duration(ms / 1000)

    /** „vor 3 Tagen“ – relativ zu jetzt, im Satz klein geschrieben. */
    fun relative(timeMs: Long, now: Long = System.currentTimeMillis()): String {
        // Auch „aus der Zukunft“: Geräteuhr und Server gehen selten auf die Sekunde gleich (sonst „in 0 Min.“).
        if (now - timeMs < DateUtils.MINUTE_IN_MILLIS) return Strings.get(R.string.format_just_now)
        // Steht mitten in einer Zeile („3 Aufrufe · vor 1 Std.“): Android schreibt „Vor …“ groß.
        return DateUtils.getRelativeTimeSpanString(timeMs, now, DateUtils.MINUTE_IN_MILLIS, DateUtils.FORMAT_ABBREV_RELATIVE)
            .toString()
            .replaceFirstChar { it.lowercase(locale()) }
    }

    /** Datum mit Uhrzeit („23.10.2026, 14:05“). */
    fun dateTime(timeMs: Long): String =
        DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT, locale()).format(Date(timeMs))

    fun date(timeMs: Long): String = DateFormat.getDateInstance(DateFormat.MEDIUM, locale()).format(Date(timeMs))

    /** Größe in B/kB/MB/GB. */
    fun bytes(bytes: Long): String = when {
        bytes < 1024 -> Strings.get(R.string.format_size_bytes, bytes)
        bytes < 1024 * 1024 -> Strings.get(R.string.format_size_kb, bytes / 1024.0)
        bytes < 1024L * 1024 * 1024 -> Strings.get(R.string.format_size_mb, bytes / (1024.0 * 1024))
        else -> Strings.get(R.string.format_size_gb, bytes / (1024.0 * 1024 * 1024))
    }
}
