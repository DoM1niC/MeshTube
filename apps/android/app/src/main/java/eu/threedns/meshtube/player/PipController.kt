package eu.threedns.meshtube.player

import android.util.Rational
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Bild-im-Bild zwischen Activity und Bildschirmen: Die Watch- bzw. Live-Seite meldet, ob ein Wechsel gerade passt
 * ([eligible], Seitenverhältnis), die Activity entscheidet beim Verlassen der App (onUserLeaveHint, ab Android 12
 * automatisch) und meldet [inPip] zurück – dann zeigt die Seite nur noch das Video.
 */
object PipController {
    private val _inPip = MutableStateFlow(false)
    val inPip: StateFlow<Boolean> = _inPip.asStateFlow()

    private val _eligible = MutableStateFlow(false)

    /** Ein Bildschirm mit laufendem Video ist vorn – Verlassen der App führt ins Bild-im-Bild. */
    val eligible: StateFlow<Boolean> = _eligible.asStateFlow()

    private val _aspect = MutableStateFlow(Rational(16, 9))

    /**
     * [aspect] zum Beobachten: Die Activity muss die Bild-im-Bild-Parameter auch dann neu setzen, wenn sich NUR das
     * Seitenverhältnis ändert (die Bildgröße kommt oft erst nach „spielt“) – sonst öffnete das automatische Bild-im-Bild
     * ein Hochkant-Video im 16:9-Fenster.
     */
    val aspectChanges: StateFlow<Rational> = _aspect.asStateFlow()

    /** Seitenverhältnis des Videos (Android erlaubt 1:2,39 bis 2,39:1). */
    val aspect: Rational get() = _aspect.value

    /** Ansprüche je Seite (Haupt-Thread). Der zuletzt eingetragene bestimmt das Seitenverhältnis. */
    private val claims = LinkedHashMap<Any, Rational>()

    /**
     * [owner] (die Seite) meldet, ob bei ihr gerade ein Wechsel ins Bild-im-Bild passt. Als Anspruch je Seite statt als
     * ein Schalter: Beim Wechsel Watch → Watch steht die alte Seite noch während der Übergangsanimation, und ihr
     * „nicht mehr“ beim Verschwinden schaltete das Bild-im-Bild der neuen Seite ab (HOME pausierte dann nur noch).
     */
    fun setEligible(owner: Any, on: Boolean, width: Int = 16, height: Int = 9) {
        if (on) {
            claims.remove(owner)
            claims[owner] = rational(width, height)
        } else {
            claims.remove(owner)
        }
        claims.values.lastOrNull()?.let { _aspect.value = it }
        _eligible.value = claims.isNotEmpty()
    }

    private fun rational(width: Int, height: Int): Rational {
        if (width <= 0 || height <= 0) return Rational(16, 9)
        val r = width.toFloat() / height
        return when {
            r > 2.39f -> Rational(239, 100)
            r < 1 / 2.39f -> Rational(100, 239)
            else -> Rational(width, height)
        }
    }

    /** Nur die Activity. */
    fun onModeChanged(inPictureInPicture: Boolean) {
        _inPip.value = inPictureInPicture
    }
}
