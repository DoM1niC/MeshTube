package eu.threedns.meshtube.ui.library

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.PlaylistPlay
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Public
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.VideoRow
import eu.threedns.meshtube.ui.components.resolveUrl
import eu.threedns.meshtube.ui.components.thumbVariant
import eu.threedns.meshtube.ui.nav.Navigator
import eu.threedns.meshtube.ui.nav.Shorts
import eu.threedns.meshtube.ui.nav.Watch
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/** Einträge eines Tages (Verlauf: „Heute“, „Gestern“, Datum). */
data class DayGroup<T>(val day: LocalDate, val items: List<T>)

/** Nach Kalendertag gruppieren, Reihenfolge wie geliefert (neueste zuerst). */
fun <T> groupByDay(items: List<T>, zone: ZoneId, time: (T) -> Long): List<DayGroup<T>> {
    val groups = LinkedHashMap<LocalDate, MutableList<T>>()
    items.forEach { item ->
        val day = Instant.ofEpochMilli(time(item)).atZone(zone).toLocalDate()
        groups.getOrPut(day) { mutableListOf() }.add(item)
    }
    return groups.map { (day, list) -> DayGroup(day, list) }
}

/** „Heute“, „Gestern“ oder das Datum. */
@Composable
fun dayLabel(day: LocalDate, today: LocalDate = LocalDate.now()): String = when (day) {
    today -> stringResource(R.string.library_today)
    today.minusDays(1) -> stringResource(R.string.library_yesterday)
    else -> Format.date(day.atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli())
}

/**
 * Aus einer Liste abspielen (Playlist, „Später ansehen“): Videos auf der Watch-Seite mit der Liste (Autoplay und ⏭
 * folgen ihr), Shorts im Swipe-Feed – die Watch-Seite spielt nur normale Videos, wie im Web.
 */
fun Navigator.openFromList(video: PublicVideo, listId: String) {
    if (video.isShort) open(Shorts(startId = video.id, remote = video.remote))
    else open(Watch(video.id, remote = video.remote, playlistId = listId))
}

/**
 * „Alle abspielen“: ab dem ersten normalen Video (Autoplay und ⏭ folgen dann der Liste); besteht die Liste nur aus
 * Shorts, ab dem ersten im Swipe-Feed.
 */
fun Navigator.playAll(videos: List<PublicVideo>, listId: String) {
    val first = videos.firstOrNull { !it.isShort } ?: videos.firstOrNull() ?: return
    openFromList(first, listId)
}

/**
 * Videozeile, die sich nach links wegwischen lässt (Verlauf, Später ansehen, eigene Playlist). Für die Fernbedienung
 * steht dasselbe im Menü (⋮) – wischen kann man dort nicht.
 */
@Composable
fun DismissibleVideoRow(
    video: PublicVideo,
    onClick: () -> Unit,
    onRemove: (() -> Unit)?,
    onMenu: () -> Unit,
    modifier: Modifier = Modifier,
    leading: (@Composable () -> Unit)? = null,
) {
    val state = rememberSwipeToDismissBoxState()
    SwipeToDismissBox(
        state = state,
        backgroundContent = {
            if (state.dismissDirection == SwipeToDismissBoxValue.EndToStart) {
                Box(
                    Modifier
                        .fillMaxSize()
                        .clip(RoundedCornerShape(12.dp))
                        .background(MaterialTheme.colorScheme.errorContainer)
                        .padding(horizontal = 24.dp),
                    contentAlignment = Alignment.CenterEnd,
                ) {
                    Icon(Icons.Outlined.Delete, stringResource(R.string.common_delete), tint = MaterialTheme.colorScheme.onErrorContainer)
                }
            }
        },
        modifier = modifier,
        enableDismissFromStartToEnd = false,
        enableDismissFromEndToStart = onRemove != null,
        gesturesEnabled = onRemove != null,
        onDismiss = { value -> if (value == SwipeToDismissBoxValue.EndToStart) onRemove?.invoke() },
    ) {
        Box(Modifier.background(MaterialTheme.colorScheme.background)) {
            VideoRow(video, onClick = onClick, onMenu = onMenu, leading = leading)
        }
    }
}

/** Icon zur Sichtbarkeit einer Playlist. */
fun visibilityIcon(visibility: String): ImageVector = when (visibility) {
    "private" -> Icons.Outlined.Lock
    "unlisted" -> Icons.Outlined.VisibilityOff
    else -> Icons.Outlined.Public
}

@Composable
fun visibilityLabel(visibility: String): String = stringResource(
    when (visibility) {
        "private" -> R.string.visibility_private
        "unlisted" -> R.string.visibility_unlisted
        else -> R.string.visibility_public
    },
)

/**
 * Kachel einer Playlist: Titelbild mit Anzahl (wie die Playlist-Karten bei YouTube), darunter Titel und Zusatzzeile.
 * Ohne Titelbild ein ruhiges Symbol ([placeholderIcon]).
 */
@Composable
fun PlaylistTile(
    title: String,
    count: Int,
    coverUrl: String?,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    placeholderIcon: ImageVector = Icons.AutoMirrored.Outlined.PlaylistPlay,
) {
    val colors = MeshTubeTheme.colors
    Column(
        modifier
            .clip(RoundedCornerShape(12.dp))
            .clickable(onClick = onClick),
    ) {
        // Angedeuteter Stapel über dem Bild: Es ist eine Liste, nicht ein einzelnes Video.
        Box(
            Modifier
                .padding(horizontal = 12.dp)
                .fillMaxWidth()
                .height(4.dp)
                .clip(RoundedCornerShape(topStart = 6.dp, topEnd = 6.dp))
                .background(MaterialTheme.colorScheme.surfaceContainerHighest),
        )
        Spacer(Modifier.height(2.dp))
        Box(
            Modifier
                .fillMaxWidth()
                .aspectRatio(16f / 9f)
                .clip(RoundedCornerShape(12.dp))
                .background(colors.placeholder),
            contentAlignment = Alignment.Center,
        ) {
            val cover = thumbVariant(resolveUrl(coverUrl), 320)
            if (cover != null) {
                AsyncImage(cover, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
            } else {
                Icon(placeholderIcon, null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(36.dp))
            }
            Row(
                Modifier
                    .align(Alignment.BottomEnd)
                    .padding(6.dp)
                    .background(colors.scrim, RoundedCornerShape(4.dp))
                    .padding(horizontal = 6.dp, vertical = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Icon(Icons.AutoMirrored.Outlined.PlaylistPlay, null, tint = Color.White, modifier = Modifier.size(14.dp))
                Text(count.toString(), color = Color.White, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Medium)
            }
        }
        Column(Modifier.padding(top = 8.dp, bottom = 4.dp)) {
            Text(title, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text(
                subtitle ?: pluralStringResource(R.plurals.library_video_count, count, count),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/** Breite einer Playlist-Kachel in einer waagerechten Reihe. */
val PlaylistTileWidth = 200.dp
