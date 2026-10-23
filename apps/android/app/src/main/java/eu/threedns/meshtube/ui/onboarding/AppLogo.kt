package eu.threedns.meshtube.ui.onboarding

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.toBitmap
import eu.threedns.meshtube.R

/**
 * App-Symbol als Bild. Nicht über painterResource: Ab Android 8 ist `ic_launcher_round` ein Adaptive Icon (XML), und
 * painterResource kann nur Vektoren und Rastergrafiken – es bräche ab. Der Drawable-Weg kann beides.
 */
@Composable
fun AppLogo(modifier: Modifier = Modifier, size: Dp = 88.dp) {
    val context = LocalContext.current
    val px = with(LocalDensity.current) { size.roundToPx() }.coerceAtLeast(1)
    val bitmap = remember(px) {
        ContextCompat.getDrawable(context, R.mipmap.ic_launcher_round)?.toBitmap(px, px)?.asImageBitmap()
    } ?: return
    Image(bitmap, contentDescription = null, modifier = modifier.size(size).clip(CircleShape))
}
