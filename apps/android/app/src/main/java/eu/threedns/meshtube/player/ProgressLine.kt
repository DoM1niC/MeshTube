package eu.threedns.meshtube.player

import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color

/**
 * Dünne Fortschrittslinie (Player bei ausgeblendeter Steuerung, Miniplayer, Shorts). [fraction] wird erst beim
 * ZEICHNEN gelesen: Die Position tickt mehrmals je Sekunde – im Inhalt gelesen setzte sich jedes Mal der ganze
 * Player bzw. Miniplayer neu zusammen (und `fillMaxWidth(fraction)` maß das Layout neu), so zeichnet nur die Linie.
 */
@Composable
fun ProgressLine(fraction: () -> Float, track: Color, color: Color, modifier: Modifier = Modifier) {
    Box(
        modifier.drawBehind {
            drawRect(track)
            drawRect(color, size = Size(size.width * fraction().coerceIn(0f, 1f), size.height))
        },
    )
}
