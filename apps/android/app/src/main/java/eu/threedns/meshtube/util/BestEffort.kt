package eu.threedns.meshtube.util

/**
 * Versuchen und einen Fehler bewusst übergehen – Aufräumen, Abmelden am Server, Meldungen ohne Rückfrage. Ersetzt das
 * nackte `runCatching { … }` als Anweisung: Seit Kotlin 2.5 meldet der Compiler dessen verworfenes Ergebnis (98
 * Warnungen), und hier ist genau das gewollt. Semantik wie `runCatching` (fängt alles, auch Abbrüche).
 */
inline fun <T> bestEffort(block: () -> T) {
    val _ = runCatching(block)
}
