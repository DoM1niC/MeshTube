package eu.threedns.meshtube.ui.offline

import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.DownloadDone
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.compose.AsyncImage
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.offline.OfflineItem
import eu.threedns.meshtube.offline.OfflinePreparation
import eu.threedns.meshtube.offline.OfflineVideos
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.resolveUrl
import eu.threedns.meshtube.ui.components.rememberFullSheetState
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Watch
import kotlinx.coroutines.CancellationException

/** Lässt sich das Video offline speichern? Fertige Videos und Shorts, lokal wie föderiert (nicht Live). */
fun offlineEligible(video: PublicVideo): Boolean = video.isReady && video.hlsUrl != null

/** Stand des Offline-Videos [id] (beobachtbar). */
@Composable
fun rememberOfflineItem(id: String): OfflineItem? {
    val items by LocalContainer.current.offline.items.collectAsStateWithLifecycle()
    return items[id]
}

/**
 * „Offline speichern“ in der Aktionszeile der Watch-Seite: zeigt den Stand (lädt … %, gespeichert, fehlgeschlagen) und
 * öffnet die Auswahl der Qualität bzw. das Verwalten.
 */
@Composable
fun OfflineButton(video: PublicVideo) {
    val container = LocalContainer.current
    if (container.isTv || !offlineEligible(video)) return
    val item = rememberOfflineItem(video.id)
    var sheet by remember { mutableStateOf(false) }
    FilledTonalButton(onClick = { sheet = true }, shapes = ButtonDefaults.shapes()) {
        when {
            item == null -> Icon(Icons.Outlined.Download, null, Modifier.size(18.dp))
            item.done -> Icon(Icons.Outlined.DownloadDone, null, Modifier.size(18.dp))
            item.failed -> Icon(Icons.Outlined.ErrorOutline, null, Modifier.size(18.dp))
            else -> CircularProgressIndicator(
                progress = { (item.percent.coerceAtLeast(0f) / 100f).coerceIn(0f, 1f) },
                modifier = Modifier.size(16.dp),
                strokeWidth = 2.dp,
            )
        }
        Spacer(Modifier.width(8.dp))
        Text(
            when {
                item == null -> stringResource(R.string.offline_save)
                item.done -> stringResource(R.string.offline_saved)
                item.failed -> stringResource(R.string.offline_retry)
                item.percent > 0f -> stringResource(R.string.offline_saving_percent, item.percent.toInt())
                else -> stringResource(R.string.offline_queued)
            },
        )
    }
    if (sheet) OfflineSheet(video, onDismiss = { sheet = false })
}

/**
 * Bottom-Sheet zu einem Video: noch nicht gespeichert → Qualität wählen (Stufen aus der Playlist, mit grober Größe);
 * sonst Stand und „Aus Downloads entfernen“ (bzw. erneut versuchen).
 */
@Composable
fun OfflineSheet(video: PublicVideo, onDismiss: () -> Unit) {
    val container = LocalContainer.current
    val offline = container.offline
    val item = rememberOfflineItem(video.id)
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberFullSheetState()) {
        Column(Modifier.navigationBarsPadding().padding(bottom = 12.dp).verticalScroll(rememberScrollState())) {
            Text(
                video.title,
                style = MaterialTheme.typography.titleSmall,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp),
            )
            if (item == null) {
                QualityChoice(video, offline, onDone = onDismiss)
            } else {
                Text(
                    statusText(item),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 24.dp, vertical = 4.dp),
                )
                if (item.active) {
                    LinearProgressIndicator(
                        progress = { (item.percent.coerceAtLeast(0f) / 100f).coerceIn(0f, 1f) },
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 8.dp),
                    )
                }
                if (item.failed) {
                    SheetRow(Icons.Outlined.Refresh, stringResource(R.string.offline_retry)) {
                        offline.retry(item.id)
                        onDismiss()
                    }
                }
                val removed = stringResource(R.string.offline_removed)
                val context = LocalContext.current
                SheetRow(Icons.Outlined.Delete, stringResource(if (item.done) R.string.offline_remove else R.string.offline_cancel)) {
                    offline.remove(item.id)
                    Toast.makeText(context, removed, Toast.LENGTH_SHORT).show()
                    onDismiss()
                }
            }
        }
    }
}

@Composable
private fun QualityChoice(video: PublicVideo, offline: OfflineVideos, onDone: () -> Unit) {
    val context = LocalContext.current
    var prep by remember { mutableStateOf<OfflinePreparation?>(null) }
    var failed by remember { mutableStateOf(false) }
    val started = stringResource(R.string.offline_started, video.title)
    LaunchedEffect(video.id) {
        try {
            prep = offline.prepare(video)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
        }
    }
    // Sheet zu, ohne zu wählen: den vorbereiteten Helfer freigeben (start() tut es selbst).
    var consumed by remember { mutableStateOf(false) }
    DisposableEffect(Unit) { onDispose { if (!consumed) prep?.let(offline::cancel) } }
    val p = prep
    when {
        failed -> Text(
            stringResource(R.string.offline_prepare_failed),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.error,
            modifier = Modifier.padding(horizontal = 24.dp, vertical = 12.dp),
        )
        p == null -> Row(Modifier.fillMaxWidth().padding(24.dp), verticalAlignment = Alignment.CenterVertically) {
            LoadingIndicator(Modifier.size(32.dp))
            Spacer(Modifier.width(12.dp))
            Text(stringResource(R.string.offline_preparing), style = MaterialTheme.typography.bodyMedium)
        }
        else -> {
            Text(
                stringResource(R.string.offline_quality_title),
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.primary,
                modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp),
            )
            // Vorschlag: die zuletzt gewählte Stufe bzw. die nächstkleinere.
            val suggested = p.qualities.firstOrNull { it.height <= offline.lastHeight } ?: p.qualities.last()
            p.qualities.forEach { q ->
                ListItem(
                    onClick = {
                        consumed = true
                        offline.start(p, q)
                        Toast.makeText(context, started, Toast.LENGTH_SHORT).show()
                        onDone()
                    },
                    leadingContent = { RadioButton(selected = q == suggested, onClick = null) },
                    supportingContent = if (q.estimatedBytes > 0) {
                        { Text(stringResource(R.string.offline_quality_size, Format.bytes(q.estimatedBytes))) }
                    } else {
                        null
                    },
                    colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                    modifier = Modifier.padding(horizontal = 8.dp),
                ) { Text(if (q.height > 0) stringResource(R.string.offline_quality_value, q.height) else stringResource(R.string.offline_quality_default)) }
            }
            Text(
                stringResource(R.string.offline_hint),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp),
            )
        }
    }
}

@Composable
private fun SheetRow(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, onClick: () -> Unit) {
    ListItem(
        onClick = onClick,
        leadingContent = { Icon(icon, null) },
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
        modifier = Modifier.padding(horizontal = 8.dp),
    ) { Text(label) }
}

/** Ein Satz zum Stand: „720p · 85 MB“, „Wird gespeichert … 40 %“, „Wartet“, „Fehlgeschlagen“. */
@Composable
private fun statusText(item: OfflineItem): String {
    val quality = if (item.height > 0) stringResource(R.string.offline_quality_value, item.height) else null
    return when {
        item.done -> listOfNotNull(quality, Format.bytes(item.bytes)).joinToString(" · ")
        item.failed -> stringResource(R.string.offline_failed)
        item.percent > 0f -> listOfNotNull(quality, stringResource(R.string.offline_saving_percent, item.percent.toInt())).joinToString(" · ")
        else -> listOfNotNull(quality, stringResource(R.string.offline_queued)).joinToString(" · ")
    }
}

/** „Du“ → Downloads: gespeicherte und ladende Videos, antippen spielt (auch ohne Netz), Mülleimer entfernt. */
@Composable
fun DownloadsScreen() {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val offline = container.offline
    val items by offline.items.collectAsStateWithLifecycle()
    val list = remember(items) { items.values.sortedByDescending { it.updatedAt } }
    var manage by remember { mutableStateOf<OfflineItem?>(null) }
    val used = remember(items) { offline.usedBytes() }
    Scaffold(
        topBar = {
            TopAppBar(
                navigationIcon = { IconButton(onClick = nav::back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back)) } },
                title = {
                    Column {
                        Text(stringResource(R.string.offline_title))
                        if (list.isNotEmpty()) {
                            Text(
                                pluralStringResource(R.plurals.offline_count, list.size, list.size) + " · " + Format.bytes(used),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                },
            )
        },
    ) { padding ->
        if (list.isEmpty()) {
            Box(Modifier.padding(padding).fillMaxSize()) {
                EmptyBox(
                    title = stringResource(R.string.offline_empty_title),
                    text = stringResource(R.string.offline_empty_text),
                    icon = Icons.Outlined.Download,
                )
            }
            return@Scaffold
        }
        LazyColumn(Modifier.padding(padding).fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
            items(list, key = { it.id }) { item ->
                DownloadRow(
                    item = item,
                    // Auch Shorts über die Watch-Seite: Sie spielt sie hochkant und fällt ohne Netz auf die gespeicherten
                    // Daten zurück – der Swipe-Feed bräuchte dafür den Server.
                    onOpen = { nav.open(Watch(item.id, remote = item.video.remote)) },
                    onManage = { manage = item },
                )
            }
        }
    }
    manage?.let { item -> OfflineSheet(item.video, onDismiss = { manage = null }) }
}

@Composable
private fun DownloadRow(item: OfflineItem, onOpen: () -> Unit, onManage: () -> Unit) {
    val video = item.video
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(onClick = onOpen)
            .padding(start = 16.dp, end = 4.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier
                .width(140.dp)
                .aspectRatio(16f / 9f)
                .clip(RoundedCornerShape(10.dp))
                .background(Color.Black),
        ) {
            AsyncImage(resolveUrl(video.thumbnailUrl), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
            video.durationSeconds?.takeIf { it > 0 }?.let { d ->
                Text(
                    Format.duration(d),
                    color = Color.White,
                    style = MaterialTheme.typography.labelSmall,
                    modifier = Modifier
                        .align(Alignment.BottomEnd)
                        .padding(4.dp)
                        .background(Color.Black.copy(alpha = 0.7f), RoundedCornerShape(4.dp))
                        .padding(horizontal = 4.dp, vertical = 1.dp),
                )
            }
            if (item.done) {
                Icon(
                    Icons.Outlined.CheckCircle,
                    null,
                    tint = Color.White,
                    modifier = Modifier.align(Alignment.TopEnd).padding(4.dp).size(18.dp),
                )
            }
        }
        Column(Modifier.weight(1f).padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(video.title, style = MaterialTheme.typography.bodyLarge, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text(video.channel.name, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
            Text(
                statusText(item),
                style = MaterialTheme.typography.bodySmall,
                color = if (item.failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
            )
            if (item.active) {
                LinearProgressIndicator(
                    progress = { (item.percent.coerceAtLeast(0f) / 100f).coerceIn(0f, 1f) },
                    modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
                )
            }
        }
        IconButton(onClick = onManage) { Icon(Icons.Outlined.Delete, stringResource(R.string.offline_remove)) }
    }
}
