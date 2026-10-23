package eu.threedns.meshtube.ui.auth

import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import eu.threedns.meshtube.ui.theme.MeshTubeTheme

/**
 * QR-Code in den Farben des Designs – aber immer dunkle Punkte auf hellem Grund: Invertierte Codes (hell auf dunkel)
 * lesen viele Kamera-Apps nicht. Ein Pixel je Modul, scharf hochskaliert (kein Weichzeichnen).
 */
@Composable
fun QrCode(text: String, size: Dp, modifier: Modifier = Modifier, contentDescription: String? = null) {
    val scheme = MaterialTheme.colorScheme
    val dark = MeshTubeTheme.isDark
    val background = if (dark) scheme.inverseSurface else scheme.surfaceContainerLowest
    val modules = if (dark) scheme.inverseOnSurface else scheme.onSurface
    val bitmap = remember(text, background, modules) {
        runCatching {
            val matrix = QRCodeWriter().encode(
                text,
                BarcodeFormat.QR_CODE,
                0,
                0,
                mapOf(EncodeHintType.MARGIN to 0, EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.M),
            )
            val on = modules.toArgb()
            val off = background.toArgb()
            val pixels = IntArray(matrix.width * matrix.height) { i -> if (matrix.get(i % matrix.width, i / matrix.width)) on else off }
            Bitmap.createBitmap(pixels, matrix.width, matrix.height, Bitmap.Config.ARGB_8888).asImageBitmap()
        }.getOrNull()
    } ?: return
    Box(
        modifier
            .clip(RoundedCornerShape(16.dp))
            .background(background)
            .padding(12.dp),
    ) {
        Image(
            bitmap,
            contentDescription = contentDescription,
            contentScale = ContentScale.Fit,
            filterQuality = FilterQuality.None,
            modifier = Modifier.size(size),
        )
    }
}
