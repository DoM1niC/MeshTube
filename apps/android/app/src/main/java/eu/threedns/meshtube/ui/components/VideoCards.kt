package eu.threedns.meshtube.ui.components

import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.outlined.Public
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.compose.AsyncImage
import coil3.compose.LocalPlatformContext
import coil3.request.ImageRequest
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.theme.MeshTubeTheme

/** Relative Medien-Adresse des Servers absolut machen (siehe ApiClient.resolve). */
@Composable
fun resolveUrl(url: String?): String? {
    val client = LocalContainer.current.apiClient
    return remember(url, client.instanceUrl) { client.resolve(url) }
}

/**
 * Kleinere Variante eines Video-Vorschaubilds (`?w=320|640`, wie `#lib/thumbs.ts` im Web) – nur für Standbilder der
 * eigenen Instanz (`/media/videos/<id>/thumbs/…`); fremde Bilder bleiben, wie sie sind.
 */
fun thumbVariant(url: String?, width: Int): String? {
    if (url == null || "/media/videos/" !in url || "/thumbs/" !in url || "w=" in url) return url
    val w = if (width <= 320) 320 else 640
    return url + (if ('?' in url) "&w=$w" else "?w=$w")
}

/**
 * Warnschirm für sensible Inhalte: 'hide' | 'blur' | 'warn' | 'show'. Konto (je Art, dann Standard) vor Instanz –
 * wie `sensitive.svelte.ts` im Web.
 */
@Composable
fun sensitivePolicy(video: PublicVideo): String {
    if (video.sensitiveType == null) return "show"
    val container = LocalContainer.current
    val user by container.account.user.collectAsStateWithLifecycle()
    val config by container.account.config.collectAsStateWithLifecycle()
    val prefs = user?.sensitivePrefs
    val byType = when (video.sensitiveType) {
        "violent" -> prefs?.violent
        "sexual" -> prefs?.sexual
        else -> null
    }
    return byType ?: prefs?.default ?: config?.sensitiveDefaultPolicy ?: "warn"
}

/** Vorschaubild 16:9 mit Dauer, LIVE, Fortschritt „schon gesehen“; sensible Inhalte verschwommen. */
@Composable
fun VideoThumbnail(
    video: PublicVideo,
    modifier: Modifier = Modifier,
    corner: Dp = 12.dp,
    widthHint: Int = 640,
    showProgress: Boolean = true,
) {
    val colors = MeshTubeTheme.colors
    val policy = sensitivePolicy(video)
    val hidden = policy == "blur" || policy == "warn" || policy == "hide"
    Box(
        modifier
            .aspectRatio(16f / 9f)
            .clip(RoundedCornerShape(corner))
            .background(colors.placeholder),
    ) {
        AsyncImage(
            model = rememberObscuredModel(thumbVariant(resolveUrl(video.thumbnailUrl), widthHint), hidden),
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = Modifier
                .fillMaxSize()
                .blurModifier(hidden),
        )
        if (hidden) SensitiveOverlay()
        val duration = video.durationSeconds
        if (video.channel.live && video.status != "ready") {
            LiveBadge(Modifier.align(Alignment.BottomEnd).padding(6.dp))
        } else if (duration != null && duration > 0) {
            DurationBadge(Format.duration(duration), Modifier.align(Alignment.BottomEnd).padding(6.dp))
        }
        if (video.remote) {
            Icon(
                Icons.Outlined.Public,
                stringResource(R.string.video_federated),
                tint = Color.White,
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(6.dp)
                    .background(colors.scrim, CircleShape)
                    .padding(3.dp)
                    .size(14.dp),
            )
        }
        val watched = video.watchedSeconds
        if (showProgress && watched != null && duration != null && duration > 0) {
            LinearProgressIndicator(
                progress = { (watched / duration).toFloat().coerceIn(0f, 1f) },
                modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(3.dp),
                color = colors.watched,
                trackColor = Color.White.copy(alpha = 0.35f),
                drawStopIndicator = {},
                gapSize = 0.dp,
            )
        }
    }
}

@Composable
private fun BoxScope.SensitiveOverlay() {
    Box(Modifier.matchParentSize().background(Color.Black.copy(alpha = 0.35f)), contentAlignment = Alignment.Center) {
        Icon(Icons.Outlined.VisibilityOff, stringResource(R.string.video_sensitive), tint = Color.White, modifier = Modifier.size(28.dp))
    }
}

@Composable
fun DurationBadge(text: String, modifier: Modifier = Modifier) {
    Text(
        text,
        color = Color.White,
        fontSize = 12.sp,
        fontWeight = FontWeight.Medium,
        modifier = modifier
            .background(MeshTubeTheme.colors.scrim, RoundedCornerShape(4.dp))
            .padding(horizontal = 4.dp, vertical = 1.dp),
    )
}

@Composable
fun LiveBadge(modifier: Modifier = Modifier) {
    val colors = MeshTubeTheme.colors
    Text(
        stringResource(R.string.video_live),
        color = colors.onLive,
        fontSize = 11.sp,
        fontWeight = FontWeight.Bold,
        modifier = modifier
            .background(colors.live, RoundedCornerShape(4.dp))
            .padding(horizontal = 5.dp, vertical = 1.dp),
    )
}

/** Rundes Kanal-/Profilbild; ohne Bild der erste Buchstabe auf ruhiger Fläche. [live] = roter Ring. */
@Composable
fun ChannelAvatar(url: String?, name: String, size: Dp = 36.dp, live: Boolean = false, modifier: Modifier = Modifier) {
    val colors = MeshTubeTheme.colors
    val resolved = resolveUrl(url)
    Box(
        modifier
            .size(size)
            .then(if (live) Modifier.border(2.dp, colors.live, CircleShape).padding(3.dp) else Modifier)
            .clip(CircleShape)
            .background(MaterialTheme.colorScheme.secondaryContainer),
        contentAlignment = Alignment.Center,
    ) {
        if (resolved != null) {
            AsyncImage(resolved, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        } else {
            Text(
                name.trim().take(1).uppercase(),
                color = MaterialTheme.colorScheme.onSecondaryContainer,
                fontSize = (size.value * 0.42f).sp,
                fontWeight = FontWeight.SemiBold,
            )
        }
    }
}

/** „Kanal · 1,2 Tsd. Aufrufe · vor 3 Tagen“. */
@Composable
fun videoMeta(video: PublicVideo, showChannel: Boolean = true): String {
    val parts = buildList {
        if (showChannel) add(video.channel.name)
        add(Format.views(video.views))
        val time = video.publishedAt ?: video.createdAt.takeIf { it > 0 }
        if (time != null) add(Format.relative(time))
    }
    return parts.joinToString(" · ")
}

/**
 * Große Videokarte (Startseite, Suche, Abos): Vorschaubild über volle Breite, darunter Kanalbild, Titel (2 Zeilen),
 * Kanal und Aufrufe, rechts das ⋮-Menü. Langes Drücken öffnet ebenfalls das Menü.
 */
@Composable
fun VideoCard(
    video: PublicVideo,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    onChannelClick: (() -> Unit)? = null,
    onMenu: (() -> Unit)? = null,
    showChannel: Boolean = true,
) {
    Column(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .combinedClickable(onClick = onClick, onLongClick = onMenu),
    ) {
        VideoThumbnail(video, Modifier.fillMaxWidth())
        Row(Modifier.padding(top = 10.dp, bottom = 4.dp), verticalAlignment = Alignment.Top) {
            if (showChannel) {
                ChannelAvatar(
                    video.channel.avatarUrl,
                    video.channel.name,
                    36.dp,
                    live = video.channel.live,
                    modifier = Modifier
                        .padding(end = 12.dp)
                        .then(if (onChannelClick != null) Modifier.clip(CircleShape).combinedClickable(onClick = onChannelClick) else Modifier),
                )
            }
            Column(Modifier.weight(1f)) {
                Text(video.title, style = MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Spacer(Modifier.height(2.dp))
                Text(
                    videoMeta(video, showChannel),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (onMenu != null) {
                IconButton(onClick = onMenu, modifier = Modifier.size(36.dp)) {
                    Icon(Icons.Filled.MoreVert, stringResource(R.string.video_menu), Modifier.size(20.dp))
                }
            }
        }
    }
}

/** Kompakte Zeile (Verlauf, Playlists, Empfehlungen im Querformat): Bild links, Text rechts. */
@Composable
fun VideoRow(
    video: PublicVideo,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    onMenu: (() -> Unit)? = null,
    thumbWidth: Dp = 168.dp,
    leading: (@Composable () -> Unit)? = null,
) {
    Row(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .combinedClickable(onClick = onClick, onLongClick = onMenu)
            .padding(vertical = 4.dp),
        verticalAlignment = Alignment.Top,
    ) {
        if (leading != null) leading()
        VideoThumbnail(video, Modifier.width(thumbWidth), corner = 10.dp, widthHint = 320)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(video.title, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.height(4.dp))
            Text(video.channel.name, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
            Text(videoMeta(video, showChannel = false), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
        }
        if (onMenu != null) {
            IconButton(onClick = onMenu, modifier = Modifier.size(32.dp)) {
                Icon(Icons.Filled.MoreVert, stringResource(R.string.video_menu), Modifier.size(18.dp))
            }
        }
    }
}

/** Short-Kachel 9:16 mit Titel und Aufrufen über dem Bild (Shorts-Reihe, Kanalseite). */
@Composable
fun ShortCard(video: PublicVideo, onClick: () -> Unit, modifier: Modifier = Modifier, onMenu: (() -> Unit)? = null) {
    val colors = MeshTubeTheme.colors
    val policy = sensitivePolicy(video)
    val hidden = policy != "show"
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = colors.placeholder,
        modifier = modifier
            .aspectRatio(9f / 16f)
            .clip(RoundedCornerShape(14.dp))
            .combinedClickable(onClick = onClick, onLongClick = onMenu),
    ) {
        Box {
            AsyncImage(
                model = rememberObscuredModel(thumbVariant(resolveUrl(video.thumbnailUrl), 320), hidden),
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .fillMaxSize()
                    .blurModifier(hidden),
            )
            if (hidden) SensitiveOverlay()
            Box(
                Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = 0.75f))))
                    .padding(start = 10.dp, end = 10.dp, top = 28.dp, bottom = 10.dp),
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(video.title, color = Color.White, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Text(Format.views(video.views), color = colors.onVideoVariant, style = MaterialTheme.typography.labelSmall, maxLines = 1)
                }
            }
            if (onMenu != null) {
                IconButton(onClick = onMenu, modifier = Modifier.align(Alignment.TopEnd).size(36.dp)) {
                    Icon(Icons.Filled.MoreVert, stringResource(R.string.video_menu), tint = Color.White, modifier = Modifier.size(18.dp))
                }
            }
        }
    }
}

/**
 * Bildquelle für ein Bild, das unkenntlich sein soll (sensible Inhalte, Hintergründe hinter Warnschirmen). Ab Android 12
 * verwischt `Modifier.blur` (siehe [blurModifier]); darunter gibt es kein blur – dort wird das Bild winzig dekodiert
 * (16×9 Pixel) und hochskaliert, erkennbar ist dann nichts mehr. Vorher lag auf Android 9–11 (und vielen Fernsehern)
 * nur ein leichter Schleier über dem klar sichtbaren Bild.
 */
@Composable
fun rememberObscuredModel(url: String?, obscured: Boolean): Any? {
    if (!obscured || url == null || Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) return url
    val context = LocalPlatformContext.current
    return remember(url) {
        ImageRequest.Builder(context).data(url).size(TINY_WIDTH, TINY_HEIGHT).memoryCacheKey("$url#obscured").build()
    }
}

/** Unschärfe ab Android 12 (darunter übernimmt [rememberObscuredModel]). */
fun Modifier.blurModifier(obscured: Boolean, radius: Dp = 24.dp): Modifier =
    if (obscured && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) blur(radius) else this

private const val TINY_WIDTH = 16
private const val TINY_HEIGHT = 9
