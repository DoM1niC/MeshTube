package eu.threedns.meshtube.ui.channel

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.PrimaryTabRow
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import coil3.compose.AsyncImage
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ChannelLink
import eu.threedns.meshtube.ui.components.openBrowser
import eu.threedns.meshtube.ui.components.resolveUrl
import eu.threedns.meshtube.ui.home.LocalGutter
import eu.threedns.meshtube.ui.home.bleed
import eu.threedns.meshtube.ui.theme.MeshTubeTheme

/** Banner im Format des Uploads (1920 × 600, wie im Web), abgerundet. */
@Composable
fun ChannelBanner(url: String?, modifier: Modifier = Modifier) {
    val resolved = resolveUrl(url) ?: return
    AsyncImage(
        model = resolved,
        contentDescription = null,
        contentScale = ContentScale.Crop,
        modifier = modifier
            .fillMaxWidth()
            .aspectRatio(1920f / 600f)
            .clip(RoundedCornerShape(16.dp))
            .background(MeshTubeTheme.colors.placeholder),
    )
}

/** Reiterleiste der Kanalseite; scrollt mit dem Inhalt (kein fester Kopf). */
@Composable
fun ChannelTabRow(selected: Int, labels: List<Int>, onSelect: (Int) -> Unit) {
    PrimaryTabRow(
        selectedTabIndex = selected,
        modifier = Modifier.bleed(LocalGutter.current),
        containerColor = MaterialTheme.colorScheme.background,
    ) {
        labels.forEachIndexed { index, label ->
            // Nicht gewählte Reiter gedämpft – M3 färbt sie sonst wie den gewählten (unselectedContentColor = selected).
            Tab(
                selected = selected == index,
                onClick = { onSelect(index) },
                text = { Text(stringResource(label), maxLines = 1) },
                selectedContentColor = MaterialTheme.colorScheme.primary,
                unselectedContentColor = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

/** Sortier-Chips Neueste / Beliebt / Älteste. */
@Composable
fun SortChips(selected: String, onSelect: (String) -> Unit, modifier: Modifier = Modifier) {
    val gutter = LocalGutter.current
    LazyRow(
        modifier.bleed(gutter).padding(vertical = 12.dp),
        contentPadding = PaddingValues(horizontal = gutter),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        items(CHANNEL_SORTS, key = { it }) { value ->
            FilterChip(
                selected = selected == value,
                onClick = { onSelect(value) },
                label = {
                    Text(
                        stringResource(
                            when (value) {
                                "popular" -> R.string.channel_sort_popular
                                "oldest" -> R.string.channel_sort_oldest
                                else -> R.string.channel_sort_newest
                            },
                        ),
                    )
                },
            )
        }
    }
}

/** Ein Link des Kanals mit Symbol, Plattform und Adresse; öffnet im Browser bzw. im Mailprogramm. */
@Composable
fun ChannelLinkRow(link: ChannelLink) {
    val context = LocalContext.current
    val display = ChannelLinks.display(link)
    val title = if (link.platform == "other") link.label?.takeIf { it.isNotBlank() } ?: display else stringResource(ChannelLinks.labelRes(link.platform))
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .clickable { openLink(context, ChannelLinks.href(link)) }
            .padding(horizontal = 8.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(ChannelLinks.icon(link.platform), null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.width(16.dp))
        Column(Modifier.weight(1f)) {
            if (!title.equals(display, ignoreCase = true)) Text(title, style = MaterialTheme.typography.titleSmall)
            Text(display, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.primary, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** Zeile „Symbol + Text“ im Reiter „Über“ (Beitrittsdatum, Zähler). */
@Composable
fun AboutLine(icon: ImageVector, text: String, onClick: (() -> Unit)? = null) {
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = 8.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.width(16.dp))
        Text(text, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
    }
}

/** Überschrift eines Blocks im Reiter „Über“. */
@Composable
fun AboutTitle(text: String) {
    Text(text, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 20.dp, bottom = 8.dp))
}

/** http(s) im Custom Tab, `mailto:` direkt an das Mailprogramm. */
fun openLink(context: Context, href: String) {
    if (href.startsWith("mailto:", ignoreCase = true)) {
        try {
            context.startActivity(Intent(Intent.ACTION_SENDTO, href.toUri()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(context, R.string.channel_no_mail_app, Toast.LENGTH_SHORT).show()
        }
    } else {
        openBrowser(context, href)
    }
}

/** Text in die Zwischenablage (Fediverse-Handle, Kanal-Link) mit kurzer Bestätigung. */
fun copyToClipboard(context: Context, label: String, text: String, @androidx.annotation.StringRes done: Int) {
    val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return
    clipboard.setPrimaryClip(ClipData.newPlainText(label, text))
    // Ab Android 13 zeigt das System selbst eine Bestätigung.
    if (android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.TIRAMISU) {
        Toast.makeText(context, done, Toast.LENGTH_SHORT).show()
    }
}
