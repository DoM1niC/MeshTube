package eu.threedns.meshtube.ui.studio.live

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.PersistableBundle
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import eu.threedns.meshtube.R
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.home.rememberToaster
import eu.threedns.meshtube.util.Strings
import java.text.DateFormat
import java.text.NumberFormat
import java.util.Date
import kotlin.math.abs
import kotlin.math.min

/*
 * Kleine Bausteine des Live-Dashboards: Hinweis-Karte, Schalter-Zeile, Personen-Zeile, kopierbarer Wert und das
 * Formatieren der Messwerte in der Sprache der App.
 */

/** Zahlen, Uhrzeiten und Bezeichnungen der Live-Messwerte. */
internal object LiveFormat {
    private fun locale() = Strings.locale.value

    /** Standardstufen für das p-Label; krumme Encoder-Maße (1082 statt 1080) schnappen bei ≤ 5 % Abweichung ein. */
    private val P_LADDER = listOf(4320, 2160, 1440, 1080, 720, 480, 360, 240, 144)

    /**
     * Ingest-Protokolle als Fachbegriff (keine Sprache, deshalb nicht übersetzt). [long] nennt bei WHIP das
     * Verfahren dahinter mit – in der Kachel ist dafür kein Platz.
     */
    fun protocol(value: String?, long: Boolean = false): String? = when (value) {
        "webrtc" -> if (long) "WHIP (WebRTC)" else "WHIP"
        "rtmp" -> "RTMP"
        "srt" -> "SRT"
        "rtsp" -> "RTSP"
        "moq" -> if (long) "MoQ (WebTransport)" else "MoQ"
        else -> null
    }

    /** „1080p“ – nach der KÜRZEREN Seite, damit Hochformat (Handy-Kamera) stimmt; mit Bildrate „1080p30“. */
    fun resolution(width: Int, height: Int, fps: Double? = null): String {
        val short = min(width, height)
        val matched = P_LADDER.firstOrNull { abs(short - it) <= it * 0.05 } ?: short
        val rate = fps?.takeIf { it > 0 }?.let { Math.round(it).toString() }.orEmpty()
        return "${matched}p$rate"
    }

    fun decimal(value: Double, digits: Int): String =
        NumberFormat.getNumberInstance(locale()).apply {
            minimumFractionDigits = digits
            maximumFractionDigits = digits
        }.format(value)

    fun integer(value: Long): String = NumberFormat.getIntegerInstance(locale()).format(value)

    /** Uhrzeit kurz („14:05“ bzw. „2:05 PM“). */
    fun clock(ms: Long): String = DateFormat.getTimeInstance(DateFormat.SHORT, locale()).format(Date(ms))

    /** Laufzeit als „01:02:03“ (wie die Kachel im Web). */
    fun uptime(seconds: Long): String {
        val s = seconds.coerceAtLeast(0)
        return "%02d:%02d:%02d".format(s / 3600, (s % 3600) / 60, s % 60)
    }
}

/**
 * In die Zwischenablage. [sensitive] markiert den Inhalt als geheim (Stream-Key): Android blendet ihn dann in der
 * Vorschau der Tastatur und im Bestätigungs-Popup aus. Ab Android 13 bestätigt das System selbst – sonst [onCopied].
 */
internal fun copyToClipboard(context: Context, label: String, text: String, sensitive: Boolean, onCopied: () -> Unit) {
    val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return
    val clip = ClipData.newPlainText(label, text)
    if (sensitive) {
        // Der Schlüssel heißt seit Android 13 ClipDescription.EXTRA_IS_SENSITIVE; ältere Systeme übergehen ihn still.
        clip.description.extras = PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
    }
    clipboard.setPrimaryClip(clip)
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) onCopied()
}

/** Hinweis-Karte (nicht freigeschaltet, Befund der Messung …); [critical] färbt sie als Fehler. */
@Composable
internal fun NoticeCard(text: String, icon: ImageVector, modifier: Modifier = Modifier, critical: Boolean = false) {
    val scheme = MaterialTheme.colorScheme
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = if (critical) scheme.errorContainer else scheme.secondaryContainer,
        contentColor = if (critical) scheme.onErrorContainer else scheme.onSecondaryContainer,
        modifier = modifier.fillMaxWidth(),
    ) {
        Row(Modifier.padding(14.dp), verticalAlignment = Alignment.Top) {
            Icon(icon, null, Modifier.size(20.dp))
            Spacer(Modifier.width(12.dp))
            Text(text, style = MaterialTheme.typography.bodyMedium)
        }
    }
}

/** Schalter mit Titel und Hinweis; die ganze Zeile schaltet um (auch per Steuerkreuz). */
@Composable
internal fun SwitchRow(title: String, hint: String?, checked: Boolean, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .toggleable(value = checked, enabled = enabled, role = Role.Switch, onValueChange = onChange)
            .padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge)
            if (!hint.isNullOrBlank()) {
                Text(hint, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        Spacer(Modifier.width(12.dp))
        Switch(checked = checked, onCheckedChange = null, enabled = enabled)
    }
}

/** Person bzw. Kanal mit Bild, Name, Zusatz und einer Aktion rechts. */
@Composable
internal fun PersonLine(name: String, detail: String?, avatarUrl: String?, onClick: (() -> Unit)? = null, trailing: @Composable () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ChannelAvatar(avatarUrl, name, 36.dp)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(name, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (!detail.isNullOrBlank()) {
                Text(
                    detail,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        trailing()
    }
}

/**
 * Wert zum Abschreiben bzw. Kopieren (Server-Adresse, Stream-Key). [secret]: verdeckt, bis man ihn aufdeckt, und als
 * geheim in die Zwischenablage. [display] zeigt etwas anderes als kopiert wird (Platzhalter ohne Key) – dann ist
 * Kopieren aus ([copyable] = false). Bewusst kein Textfeld: Am Fernseher fing ein Feld das Steuerkreuz.
 */
@Composable
internal fun CopyRow(
    label: String,
    value: String,
    modifier: Modifier = Modifier,
    secret: Boolean = false,
    copyable: Boolean = true,
    masked: (String) -> String = { "•".repeat(12) },
) {
    val context = LocalContext.current
    val toaster = rememberToaster()
    var revealed by rememberSaveable(label) { mutableStateOf(false) }
    val copied = stringResource(R.string.studio_live_copied)
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(label, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceContainerHighest, modifier = Modifier.fillMaxWidth()) {
            Row(Modifier.padding(start = 14.dp, end = 4.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                val shown = if (secret && !revealed) masked(value) else value
                SelectionContainer(Modifier.weight(1f).padding(vertical = 8.dp)) {
                    Text(shown, style = MaterialTheme.typography.bodyMedium, fontFamily = FontFamily.Monospace)
                }
                if (secret) {
                    IconButton(onClick = { revealed = !revealed }) {
                        Icon(
                            if (revealed) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility,
                            stringResource(if (revealed) R.string.studio_live_hide else R.string.studio_live_show),
                        )
                    }
                }
                IconButton(
                    onClick = { copyToClipboard(context, label, value, sensitive = secret) { toaster.show(copied) } },
                    enabled = copyable,
                ) { Icon(Icons.Outlined.ContentCopy, stringResource(R.string.studio_live_copy)) }
            }
        }
    }
}
