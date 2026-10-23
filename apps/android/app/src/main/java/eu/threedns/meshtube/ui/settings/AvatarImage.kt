package eu.threedns.meshtube.ui.settings

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import androidx.core.graphics.createBitmap
import androidx.core.graphics.scale
import java.io.ByteArrayOutputStream
import kotlin.math.min
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType

/**
 * Profilbild vorbereiten: quadratisch aus der Mitte zuschneiden, auf [SIZE] px verkleinern und so lange komprimieren,
 * bis es höchstens [MAX_BYTES] groß ist. Der Server re-encodiert ohnehin zu 256×256 WebP – große Fotos (12 MP, 5 MB)
 * müssen also gar nicht erst über die Leitung.
 */
internal object AvatarImage {
    const val SIZE = 512
    const val MAX_BYTES = 1024 * 1024

    data class Prepared(val bytes: ByteArray, val type: MediaType)

    fun prepare(context: Context, uri: Uri): Prepared {
        val source = ImageDecoder.createSource(context.contentResolver, uri)
        val decoded = ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
            // Schon beim Lesen verkleinern (Zweierpotenzen), aber nie unter die Zielgröße.
            val short = min(info.size.width, info.size.height)
            var sample = 1
            while (short / (sample * 2) >= SIZE) sample *= 2
            decoder.setTargetSampleSize(sample)
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        }
        val side = min(decoded.width, decoded.height)
        val square = Bitmap.createBitmap(decoded, (decoded.width - side) / 2, (decoded.height - side) / 2, side, side)
        val scaled = if (side > SIZE) square.scale(SIZE, SIZE) else square
        // WebP behält Transparenz; JPEG (vor Android 11) bekommt einen weißen Grund statt eines schwarzen.
        val webp = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
        val image = if (webp || !scaled.hasAlpha()) {
            scaled
        } else {
            createBitmap(scaled.width, scaled.height).also {
                Canvas(it).apply {
                    drawColor(android.graphics.Color.WHITE)
                    drawBitmap(scaled, 0f, 0f, null)
                }
            }
        }
        var quality = 90
        var bytes: ByteArray
        do {
            bytes = ByteArrayOutputStream().use { out ->
                if (webp) {
                    image.compress(Bitmap.CompressFormat.WEBP_LOSSY, quality, out)
                } else {
                    image.compress(Bitmap.CompressFormat.JPEG, quality, out)
                }
                out.toByteArray()
            }
            quality -= 10
        } while (bytes.size > MAX_BYTES && quality >= 30)
        return Prepared(bytes, (if (webp) "image/webp" else "image/jpeg").toMediaType())
    }
}
