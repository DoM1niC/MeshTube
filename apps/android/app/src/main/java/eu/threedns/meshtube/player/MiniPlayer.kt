package eu.threedns.meshtube.player

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Replay
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.media3.ui.compose.ContentFrame
import androidx.media3.ui.compose.SURFACE_TYPE_TEXTURE_VIEW
import coil3.compose.AsyncImage
import eu.threedns.meshtube.R
import eu.threedns.meshtube.ui.components.LiveBadge
import eu.threedns.meshtube.ui.nav.LiveWatch
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Watch
import eu.threedns.meshtube.ui.cast.CastStrip
import eu.threedns.meshtube.ui.party.PartyStrip
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/**
 * Miniplayer über der unteren Leiste, solange etwas läuft und die Watch-Seite nicht vorn ist: kleines Bild, Titel und
 * Kanal, Play/Pause, Schließen; antippen (oder nach oben wischen) öffnet das Video wieder, nach unten wischen beendet
 * die Wiedergabe. Oben eine dünne Fortschrittslinie. Auf Fernsehern gibt es keinen (wie im Web) – dort endet die
 * Wiedergabe mit dem Verlassen der Watch-Seite.
 */
@Composable
fun MiniPlayer(modifier: Modifier = Modifier) {
    val container = LocalContainer.current
    val manager = container.player
    val current by manager.current.collectAsStateWithLifecycle()
    // Eine Watch- bzw. Live-Seite ist eingebunden (auch noch bzw. schon während der Übergangsanimation): Sie hat die
    // Bildausgabe, der Miniplayer darf sie ihr nicht wegnehmen (siehe PlayerManager.outputHosts).
    val hosts by manager.outputHosts.collectAsStateWithLifecycle()
    // Beim Ausblenden noch den letzten Inhalt zeigen (sonst fiele er vor der Animation leer zusammen).
    val shown = remember { arrayOfNulls<PlaybackItem>(1) }
    current?.let { shown[0] = it }
    Column(modifier) {
        // Mit einem Fernseher verbunden, keine Fernbedienung zu sehen: „Läuft auf …“.
        CastStrip()
        // Watch Party läuft, ihre Seite ist nicht zu sehen: „Zurück zur Party“ über dem Miniplayer.
        PartyStrip()
        AnimatedVisibility(
            visible = current != null && hosts == 0 && !container.isTv,
            enter = expandVertically(expandFrom = Alignment.Top) + fadeIn(),
            exit = shrinkVertically(shrinkTowards = Alignment.Top) + fadeOut(),
        ) {
            shown[0]?.let { MiniPlayerContent(it, manager) }
        }
    }
}

@Composable
private fun MiniPlayerContent(item: PlaybackItem, manager: PlayerManager) {
    val nav = LocalNavigator.current
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val state = rememberPlayerUiState(manager.player)
    val drag = remember { Animatable(0f) }
    val dismissPx = with(density) { 56.dp.toPx() }
    val openLabel = stringResource(R.string.player_mini_open)

    fun open() {
        nav.openPlaying(
            when (item.kind) {
                PlaybackItem.Kind.LIVE -> LiveWatch(item.id)
                PlaybackItem.Kind.REMOTE -> Watch(item.id, remote = true)
                PlaybackItem.Kind.VIDEO -> Watch(item.id, playlistId = item.playlistId)
            },
        )
    }

    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        modifier = Modifier
            .fillMaxWidth()
            .offset { IntOffset(0, drag.value.roundToInt()) }
            .alpha((1f - drag.value.coerceAtLeast(0f) / (dismissPx * 2)).coerceIn(0.2f, 1f))
            .draggable(
                state = rememberDraggableState { delta -> scope.launch { drag.snapTo((drag.value + delta).coerceIn(-dismissPx, dismissPx * 2)) } },
                orientation = Orientation.Vertical,
                onDragStopped = {
                    when {
                        drag.value > dismissPx -> {
                            manager.stop()
                            drag.snapTo(0f)
                        }
                        drag.value < -dismissPx / 2 -> {
                            drag.snapTo(0f)
                            open()
                        }
                        else -> drag.animateTo(0f)
                    }
                },
            ),
    ) {
        Column {
            // Fortschritt als dünne Linie oben (Live: keine).
            if (!item.isLive && state.durationMs > 0) {
                val fraction = (state.positionMs.toFloat() / state.durationMs).coerceIn(0f, 1f)
                Box(Modifier.fillMaxWidth().height(2.dp).background(MaterialTheme.colorScheme.outlineVariant)) {
                    Box(Modifier.fillMaxHeight().fillMaxWidth(fraction).background(MaterialTheme.colorScheme.primary))
                }
            }
            Row(
                Modifier
                    .fillMaxWidth()
                    .height(64.dp)
                    .clickable(onClickLabel = openLabel, onClick = ::open)
                    .padding(start = 8.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    Modifier
                        .width(96.dp)
                        .height(54.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(Color.Black),
                ) {
                    // TextureView: lässt sich (anders als SurfaceView) mit runden Ecken beschneiden und verschieben. Beim
                    // Ausblenden wegen einer Watch-Seite nur noch das Vorschaubild – kein neues Anmelden der Bildausgabe.
                    val hosts by manager.outputHosts.collectAsStateWithLifecycle()
                    if (hosts == 0) {
                        ContentFrame(manager.player, Modifier.fillMaxSize(), SURFACE_TYPE_TEXTURE_VIEW, ContentScale.Fit, true) {
                            Box(Modifier.fillMaxSize().background(Color.Black)) {
                                AsyncImage(item.artworkUrl, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                            }
                        }
                    } else {
                        AsyncImage(item.artworkUrl, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                    }
                }
                Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
                    Text(item.title, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        if (item.isLive) {
                            LiveBadge(Modifier.padding(end = 6.dp))
                        }
                        Text(
                            item.subtitle,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                IconButton(onClick = {
                    val p = manager.player
                    when {
                        state.ended -> {
                            p.seekTo(0)
                            p.play()
                        }
                        p.playbackState == androidx.media3.common.Player.STATE_IDLE -> manager.retry()
                        p.playWhenReady -> p.pause()
                        else -> p.play()
                    }
                }) {
                    val (icon, label) = when {
                        state.ended -> Icons.Filled.Replay to R.string.player_replay
                        state.playWhenReady -> Icons.Filled.Pause to R.string.player_pause
                        else -> Icons.Filled.PlayArrow to R.string.player_play
                    }
                    Icon(icon, stringResource(label))
                }
                IconButton(onClick = { manager.stop() }) { Icon(Icons.Filled.Close, stringResource(R.string.player_mini_close)) }
            }
        }
    }
}

/**
 * Meldet eine große Player-Fläche (Watch, Live) beim [PlayerManager] an, solange sie eingebunden ist – dann bleibt der
 * Miniplayer aus und nimmt ihr die Bildausgabe nicht weg.
 */
@Composable
fun VideoOutputHost(manager: PlayerManager) {
    DisposableEffect(manager) {
        manager.addOutputHost()
        onDispose { manager.removeOutputHost() }
    }
}
