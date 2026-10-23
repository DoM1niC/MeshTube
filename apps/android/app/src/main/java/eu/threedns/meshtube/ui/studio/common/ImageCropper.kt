package eu.threedns.meshtube.ui.studio.common

import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import kotlin.math.roundToInt

// PLATZHALTER des Studio-Gerüsts (Agent „Kanäle“ baut den Zuschnitt mit Verschieben/Zoomen): Signatur bleibt.

/**
 * Bild für Avatar, Banner oder Vorschaubild zuschneiden: [aspect] = Breite/Höhe des Ausschnitts (1f Avatar, 1920f/600f
 * Banner, 16f/9f Vorschaubild), [circle] zeigt beim Avatar eine runde Maske. [onCropped] bekommt das Ergebnis als
 * JPEG (höchstens [maxWidth] breit) – der Server re-encodiert ohnehin zu WebP in fester Zielgröße.
 */
@Composable
fun ImageCropDialog(
    uri: Uri,
    aspect: Float,
    circle: Boolean = false,
    maxWidth: Int = 1920,
    onCropped: (ByteArray) -> Unit,
    onDismiss: () -> Unit,
) {
    val context = LocalContext.current
    LaunchedEffect(uri) {
        val bytes = runCatching {
            withContext(Dispatchers.IO) {
                val source = ImageDecoder.createSource(context.contentResolver, uri)
                val bitmap = ImageDecoder.decodeBitmap(source) { decoder, _, _ -> decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE }
                centerCrop(bitmap, aspect, maxWidth)
            }
        }.getOrNull()
        if (bytes != null) onCropped(bytes) else onDismiss()
    }
}

private fun centerCrop(bitmap: Bitmap, aspect: Float, maxWidth: Int): ByteArray {
    val (w, h) = if (bitmap.width.toFloat() / bitmap.height > aspect) {
        (bitmap.height * aspect).roundToInt() to bitmap.height
    } else {
        bitmap.width to (bitmap.width / aspect).roundToInt()
    }
    val cropped = Bitmap.createBitmap(bitmap, (bitmap.width - w) / 2, (bitmap.height - h) / 2, w, h)
    val scaled = if (w > maxWidth) Bitmap.createScaledBitmap(cropped, maxWidth, (maxWidth / aspect).roundToInt(), true) else cropped
    return ByteArrayOutputStream().use { out ->
        scaled.compress(Bitmap.CompressFormat.JPEG, 92, out)
        out.toByteArray()
    }
}
