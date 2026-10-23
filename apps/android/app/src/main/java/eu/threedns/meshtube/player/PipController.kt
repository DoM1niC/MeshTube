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

    /** Seitenverhältnis des Videos (Android erlaubt 1:2,39 bis 2,39:1). */
    @Volatile
    var aspect: Rational = Rational(16, 9)
        private set

    fun setEligible(on: Boolean, width: Int = 16, height: Int = 9) {
        if (width > 0 && height > 0) {
            val r = width.toFloat() / height
            aspect = when {
                r > 2.39f -> Rational(239, 100)
                r < 1 / 2.39f -> Rational(100, 239)
                else -> Rational(width, height)
            }
        }
        _eligible.value = on
    }

    /** Nur die Activity. */
    fun onModeChanged(inPictureInPicture: Boolean) {
        _inPip.value = inPictureInPicture
    }
}
