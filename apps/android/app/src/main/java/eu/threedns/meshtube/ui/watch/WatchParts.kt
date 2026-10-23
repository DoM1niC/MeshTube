package eu.threedns.meshtube.ui.watch

import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.SkipNext
import androidx.compose.material.icons.filled.SkipPrevious
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.HourglassTop
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.LinearWavyProgressIndicator
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.ui.components.VideoThumbnail
import eu.threedns.meshtube.ui.components.blurModifier
import eu.threedns.meshtube.ui.components.rememberObscuredModel
import eu.threedns.meshtube.ui.components.resolveUrl
import eu.threedns.meshtube.ui.components.thumbVariant
import eu.threedns.meshtube.ui.theme.MeshTubeTheme

/**
 * Platzhalter für ein Video, das (noch) nicht abspielbar ist – wie `VideoProcessingState.svelte`: Warteschlange bzw.
 * Verarbeitung mit Fortschritt (die Seite fragt alle 3 s nach), fehlgeschlagen, nie fertig hochgeladen, kein Stream.
 */
@Composable
fun ProcessingState(video: PublicVideo, modifier: Modifier = Modifier) {
    val colors = MeshTubeTheme.colors
    Column(
        modifier.padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        when (video.status) {
            "uploading" -> StateText(Icons.Outlined.CloudOff, stringResource(R.string.watch_upload_incomplete), stringResource(R.string.watch_upload_incomplete_hint))
            "failed" -> StateText(Icons.Outlined.ErrorOutline, stringResource(R.string.watch_failed), stringResource(R.string.watch_failed_hint))
            "queued", "processing" -> {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (video.status == "queued") {
                        Icon(Icons.Outlined.HourglassTop, null, tint = colors.onVideo, modifier = Modifier.size(22.dp))
                    } else {
                        LoadingIndicator(Modifier.size(32.dp), color = colors.onVideo)
                    }
                    Spacer(Modifier.width(8.dp))
                    Text(
                        stringResource(if (video.status == "queued") R.string.watch_queued else R.string.watch_processing),
                        color = colors.onVideo,
                        style = MaterialTheme.typography.titleMedium,
                    )
                }
                if (video.status == "processing") {
                    val progress = (video.processingProgress ?: 0.0).toFloat().coerceIn(0f, 100f)
                    Row(Modifier.widthIn(max = 320.dp), verticalAlignment = Alignment.CenterVertically) {
                        LinearWavyProgressIndicator(progress = { (progress / 100f).coerceAtLeast(0.02f) }, modifier = Modifier.weight(1f))
                        Text(
                            stringResource(R.string.watch_processing_percent, progress.toInt()),
                            color = colors.onVideoVariant,
                            style = MaterialTheme.typography.labelLarge,
                            modifier = Modifier.padding(start = 12.dp),
                        )
                    }
                }
                Text(
                    stringResource(R.string.watch_processing_hint),
                    color = colors.onVideoVariant,
                    style = MaterialTheme.typography.bodyMedium,
                    textAlign = TextAlign.Center,
                )
            }
            else -> StateText(Icons.Outlined.CloudOff, stringResource(R.string.watch_no_stream), null)
        }
    }
}

@Composable
private fun StateText(icon: androidx.compose.ui.graphics.vector.ImageVector, title: String, text: String?) {
    val colors = MeshTubeTheme.colors
    Icon(icon, null, tint = colors.onVideo, modifier = Modifier.size(36.dp))
    Text(title, color = colors.onVideo, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
    if (text != null) Text(text, color = colors.onVideoVariant, style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center)
}

/**
 * Warnschirm vor sensiblen Inhalten (Policy des Kontos bzw. der Instanz ≠ „show“): verschwommenes Vorschaubild,
 * Art des Inhalts, „Trotzdem ansehen“. Bei „hide“ mit deutlicherem Hinweis – wer so etwas verstecken lässt, landet
 * hier nur über einen Link.
 */
@Composable
fun SensitiveGate(video: PublicVideo, policy: String, onConfirm: () -> Unit, modifier: Modifier = Modifier) {
    val colors = MeshTubeTheme.colors
    Box(modifier) {
        AsyncImage(
            model = rememberObscuredModel(thumbVariant(resolveUrl(video.thumbnailUrl), 320), obscured = true),
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = Modifier
                .fillMaxSize()
                .blurModifier(obscured = true, radius = 32.dp),
        )
        Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.65f)))
        Column(
            Modifier.align(Alignment.Center).padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(Icons.Outlined.VisibilityOff, null, tint = colors.onVideo, modifier = Modifier.size(36.dp))
            Text(
                stringResource(
                    when (video.sensitiveType) {
                        "violent" -> R.string.watch_sensitive_violent
                        "sexual" -> R.string.watch_sensitive_sexual
                        else -> R.string.watch_sensitive_other
                    },
                ),
                color = colors.onVideo,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                stringResource(if (policy == "hide") R.string.watch_sensitive_hidden_message else R.string.watch_sensitive_message),
                color = colors.onVideoVariant,
                style = MaterialTheme.typography.bodyMedium,
                textAlign = TextAlign.Center,
                modifier = Modifier.widthIn(max = 420.dp),
            )
            Spacer(Modifier.height(4.dp))
            Button(onClick = onConfirm, shapes = ButtonDefaults.shapes()) { Text(stringResource(R.string.watch_sensitive_watch_anyway)) }
        }
    }
}

/** Zurück-Knopf auf schwarzem Grund (Platzhalter ohne Player-Steuerung). */
@Composable
fun BoxScope.BackOnVideo(onBack: () -> Unit) {
    IconButton(onClick = onBack, modifier = Modifier.align(Alignment.TopStart).padding(4.dp)) {
        Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back), tint = MeshTubeTheme.colors.onVideo)
    }
}

/** „Als Nächstes in 5 s“ über dem Player nach dem Ende – Abbrechen oder sofort abspielen. */
@Composable
fun UpNextCard(countdown: UpNextCountdown, onCancel: () -> Unit, onPlay: () -> Unit, modifier: Modifier = Modifier) {
    val colors = MeshTubeTheme.colors
    Surface(color = colors.scrim, contentColor = colors.onVideo, shape = RoundedCornerShape(16.dp), modifier = modifier.widthIn(max = 420.dp)) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                AsyncImage(
                    model = thumbVariant(resolveUrl(countdown.video.thumbnailUrl), 320),
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.width(112.dp).height(63.dp).clip(RoundedCornerShape(8.dp)).background(colors.placeholder),
                )
                Column(Modifier.weight(1f).padding(start = 12.dp)) {
                    Text(stringResource(R.string.watch_up_next_in, countdown.seconds), style = MaterialTheme.typography.labelMedium, color = colors.onVideoVariant)
                    Text(countdown.video.title, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Text(countdown.video.channel.name, style = MaterialTheme.typography.bodySmall, color = colors.onVideoVariant, maxLines = 1)
                }
            }
            LinearProgressIndicator(
                progress = { 1f - (countdown.seconds - 1) / 5f },
                modifier = Modifier.fillMaxWidth(),
                drawStopIndicator = {},
            )
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton(onClick = onCancel) { Text(stringResource(R.string.common_cancel), color = colors.onVideo) }
                Spacer(Modifier.width(8.dp))
                FilledTonalButton(onClick = onPlay, shapes = ButtonDefaults.shapes()) {
                    Icon(Icons.Filled.PlayArrow, null, Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(stringResource(R.string.watch_up_next_play))
                }
            }
        }
    }
}

/**
 * Die Liste, aus der das Video läuft (Playlist, „Später ansehen“): Titel, Position, ⏮/⏭, aufklappbar mit dem
 * aktuellen Eintrag markiert, ✕ verlässt die Liste (Autoplay folgt dann wieder Kanal und Empfehlungen).
 */
@Composable
fun ListPanel(
    list: WatchList,
    currentIndex: Int,
    expanded: Boolean,
    onToggle: () -> Unit,
    hasPrevious: Boolean,
    onPrevious: () -> Unit,
    hasNext: Boolean,
    onNext: () -> Unit,
    onLeave: () -> Unit,
    onOpen: (PublicVideo) -> Unit,
    modifier: Modifier = Modifier,
) {
    Surface(color = MaterialTheme.colorScheme.surfaceContainer, shape = RoundedCornerShape(16.dp), modifier = modifier.fillMaxWidth()) {
        Column {
            Row(
                Modifier.fillMaxWidth().clickable(onClick = onToggle).padding(start = 16.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(
                        list.title ?: stringResource(R.string.watch_list_watch_later),
                        style = MaterialTheme.typography.titleSmall,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (currentIndex >= 0) {
                        Text(
                            stringResource(R.string.watch_list_position, currentIndex + 1, list.items.size),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                IconButton(onClick = onPrevious, enabled = hasPrevious) { Icon(Icons.Filled.SkipPrevious, stringResource(R.string.player_previous)) }
                IconButton(onClick = onNext, enabled = hasNext) { Icon(Icons.Filled.SkipNext, stringResource(R.string.player_next)) }
                IconButton(onClick = onToggle) {
                    Icon(
                        if (expanded) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore,
                        stringResource(if (expanded) R.string.watch_list_collapse else R.string.watch_list_expand),
                    )
                }
                IconButton(onClick = onLeave) { Icon(Icons.Filled.Close, stringResource(R.string.watch_list_leave)) }
            }
            if (expanded) {
                val state = rememberLazyListState(initialFirstVisibleItemIndex = (currentIndex - 1).coerceAtLeast(0))
                LazyColumn(state = state, modifier = Modifier.fillMaxWidth().heightIn(max = 360.dp)) {
                    itemsIndexed(list.items, key = { i, v -> "$i:${v.id}" }) { index, v ->
                        val current = index == currentIndex
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .background(if (current) MaterialTheme.colorScheme.secondaryContainer else Color.Transparent)
                                .clickable(enabled = !current) { onOpen(v) }
                                .padding(horizontal = 12.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Box(Modifier.width(24.dp), contentAlignment = Alignment.Center) {
                                if (current) {
                                    Icon(Icons.Filled.PlayArrow, null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.primary)
                                } else {
                                    Text("${index + 1}", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                            }
                            VideoThumbnail(v, Modifier.width(100.dp), corner = 8.dp, widthHint = 320, showProgress = false)
                            Column(Modifier.weight(1f).padding(start = 10.dp)) {
                                Text(v.title, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                Text(v.channel.name, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
                            }
                        }
                    }
                }
            }
        }
    }
}
