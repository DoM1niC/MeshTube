package eu.threedns.meshtube.ui.upload

import android.content.Context
import android.content.res.AssetFileDescriptor
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.provider.OpenableColumns
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.VideoLibrary
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExposedDropdownMenu
import androidx.compose.material3.ExposedDropdownMenuAnchorType
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicChannel
import eu.threedns.meshtube.data.api.Quota
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.PopupMenuShape
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.upload.UploadRules
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Eine gewählte Videodatei mit dem, was sich ohne Hochladen herausfinden lässt. */
data class PickedFile(
    val uri: Uri,
    val name: String,
    /** Bytes; -1 = unbekannt (tus braucht die Länge, dann geht es nicht). */
    val size: Long,
    val mime: String?,
    /** Name für den Server mit passender Endung; null = Format nicht unterstützt. */
    val serverName: String?,
    val durationMs: Long?,
    /** Breite/Höhe wie angezeigt (Drehung schon eingerechnet). */
    val width: Int?,
    val height: Int?,
    val thumbnail: ImageBitmap?,
    /** Darf die App die Datei lesen? Nein, wenn die Freigabe des Teilens fehlt oder abgelaufen ist. */
    val readable: Boolean = true,
) {
    val portrait: Boolean get() = width != null && height != null && height > width
}

/** Name, Größe, Typ, Dauer, Format und ein Vorschaubild einer Content-URI (ohne die Datei zu kopieren). */
suspend fun inspectFile(context: Context, uri: Uri): PickedFile = withContext(Dispatchers.IO) {
    val resolver = context.contentResolver
    var name = ""
    var size = -1L
    bestEffort {
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                c.getColumnIndex(OpenableColumns.DISPLAY_NAME).takeIf { it >= 0 }?.let { if (!c.isNull(it)) name = c.getString(it) }
                c.getColumnIndex(OpenableColumns.SIZE).takeIf { it >= 0 }?.let { if (!c.isNull(it)) size = c.getLong(it) }
            }
        }
    }
    if (size <= 0) {
        size = runCatching { resolver.openAssetFileDescriptor(uri, "r")?.use { it.length } }.getOrNull()
            ?.takeIf { it != AssetFileDescriptor.UNKNOWN_LENGTH && it > 0 } ?: -1L
    }
    // Ohne Freigabe liefert der Anbieter weder Name noch Größe – dann ehrlich „kein Zugriff“ statt „falsches Format“.
    val readable = runCatching { resolver.openInputStream(uri)?.use { it.read(); true } ?: false }.getOrDefault(false)
    if (name.isBlank()) name = uri.lastPathSegment?.substringAfterLast('/').orEmpty().ifBlank { "video" }
    val mime = runCatching { resolver.getType(uri) }.getOrNull()

    var duration: Long? = null
    var width: Int? = null
    var height: Int? = null
    var thumbnail: ImageBitmap? = null
    val retriever = MediaMetadataRetriever()
    try {
        retriever.setDataSource(context, uri)
        duration = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
        val w = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull()
        val h = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull()
        val rotation = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)?.toIntOrNull() ?: 0
        if (w != null && h != null) {
            if (rotation == 90 || rotation == 270) {
                width = h
                height = w
            } else {
                width = w
                height = h
            }
        }
        val at = ((duration ?: 0L) / 10).coerceAtMost(1_000L) * 1000
        thumbnail = retriever.getScaledFrameAtTime(at, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, 480, 480)?.asImageBitmap()
    } catch (_: Exception) {
        // Keine Vorschau – kein Grund, den Upload zu verhindern (der Server prüft das Video ohnehin).
    } finally {
        bestEffort { retriever.release() }
    }
    PickedFile(uri, name, size, mime, UploadRules.serverFileName(name, mime), duration, width, height, thumbnail, readable)
}

/** Kanal-Auswahl für Upload und Import. */
@Composable
fun ChannelPicker(channels: List<PublicChannel>, selected: String?, onSelect: (String) -> Unit, enabled: Boolean = true) {
    var expanded by remember { mutableStateOf(false) }
    val current = channels.firstOrNull { it.id == selected }
    ExposedDropdownMenuBox(expanded = expanded, onExpandedChange = { if (enabled) expanded = it }) {
        OutlinedTextField(
            value = current?.let { "${it.name} (@${it.handle})" }.orEmpty(),
            onValueChange = {},
            readOnly = true,
            enabled = enabled,
            singleLine = true,
            label = { Text(stringResource(R.string.upload_channel_label)) },
            leadingIcon = current?.let { { ChannelAvatar(it.avatarUrl, it.name, 28.dp) } },
            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded) },
            modifier = Modifier.fillMaxWidth().menuAnchor(ExposedDropdownMenuAnchorType.PrimaryNotEditable, enabled).tvDpadExit(),
            keyboardOptions = KeyboardOptions.Default.tvSafe(),
        )
        ExposedDropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }, shape = PopupMenuShape) {
            channels.forEach { channel ->
                DropdownMenuItem(
                    text = { Text("${channel.name} (@${channel.handle})") },
                    leadingIcon = { ChannelAvatar(channel.avatarUrl, channel.name, 28.dp) },
                    onClick = {
                        onSelect(channel.id)
                        expanded = false
                    },
                )
            }
        }
    }
}

/** Auswahl aus festen Werten (Kategorie, sensibel) als Aufklappfeld. */
@Composable
fun <T> ValuePicker(label: String, options: List<Pair<T, String>>, selected: T, onSelect: (T) -> Unit, enabled: Boolean = true) {
    var expanded by remember { mutableStateOf(false) }
    ExposedDropdownMenuBox(expanded = expanded, onExpandedChange = { if (enabled) expanded = it }) {
        OutlinedTextField(
            value = options.firstOrNull { it.first == selected }?.second.orEmpty(),
            onValueChange = {},
            readOnly = true,
            enabled = enabled,
            singleLine = true,
            label = { Text(label) },
            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded) },
            modifier = Modifier.fillMaxWidth().menuAnchor(ExposedDropdownMenuAnchorType.PrimaryNotEditable, enabled).tvDpadExit(),
            keyboardOptions = KeyboardOptions.Default.tvSafe(),
        )
        ExposedDropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }, shape = PopupMenuShape) {
            options.forEach { (value, text) ->
                DropdownMenuItem(text = { Text(text) }, onClick = {
                    onSelect(value)
                    expanded = false
                })
            }
        }
    }
}

/** Belegter Speicher (gesamt und heute) – -1 = unbegrenzt. */
@Composable
fun QuotaUsage(quota: Quota, modifier: Modifier = Modifier) {
    Column(modifier) {
        QuotaLine(stringResource(R.string.upload_quota_total), quota.usedBytes, quota.quotaBytes)
        if (quota.dailyQuotaBytes >= 0) {
            Spacer(Modifier.height(10.dp))
            QuotaLine(stringResource(R.string.upload_quota_daily), quota.dailyUsedBytes, quota.dailyQuotaBytes)
        }
        if (quota.maxUploadBytes > 0) {
            Spacer(Modifier.height(8.dp))
            Text(
                stringResource(R.string.upload_quota_max, Format.bytes(quota.maxUploadBytes)),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun QuotaLine(label: String, used: Long, total: Long) {
    Text(
        if (total < 0) {
            stringResource(R.string.upload_quota_unlimited, label, Format.bytes(used.coerceAtLeast(0)))
        } else {
            stringResource(R.string.upload_quota_line, label, Format.bytes(used.coerceAtLeast(0)), Format.bytes(total))
        },
        style = MaterialTheme.typography.bodyMedium,
    )
    if (total > 0) {
        Spacer(Modifier.height(4.dp))
        LinearProgressIndicator(
            progress = { (used.toFloat() / total).coerceIn(0f, 1f) },
            modifier = Modifier.fillMaxWidth(),
            color = if (used >= total) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
        )
    }
}

/** Platzhalter-Symbol, wo (noch) kein Vorschaubild ist. */
@Composable
fun VideoPlaceholderIcon(modifier: Modifier = Modifier) {
    Icon(Icons.Outlined.VideoLibrary, null, modifier, tint = MaterialTheme.colorScheme.onSurfaceVariant)
}
