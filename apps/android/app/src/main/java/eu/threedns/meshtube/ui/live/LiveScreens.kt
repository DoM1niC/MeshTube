package eu.threedns.meshtube.ui.live

import android.app.Activity
import android.content.pm.ActivityInfo
import android.os.Build
import androidx.activity.compose.BackHandler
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Sensors
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import androidx.lifecycle.viewmodel.compose.viewModel
import coil3.compose.AsyncImage
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.LiveStream
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.LiveBadge
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.blurModifier
import eu.threedns.meshtube.ui.components.rememberObscuredModel
import eu.threedns.meshtube.ui.components.resolveUrl
import eu.threedns.meshtube.ui.nav.Channel
import eu.threedns.meshtube.ui.nav.LiveWatch
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import kotlinx.coroutines.delay

/** Live-Übersicht: alle laufenden Streams als Raster, Ziehen zum Aktualisieren. */
@Composable
fun LiveListScreen() {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val vm = viewModel { LiveListViewModel(container) }
    val lifecycleState by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val visible = lifecycleState.isAtLeast(Lifecycle.State.STARTED)

    // Zuschauerzahlen und neue Streams im Hintergrund nachziehen, solange die Seite zu sehen ist.
    LaunchedEffect(visible) {
        if (!visible) return@LaunchedEffect
        while (true) {
            delay(LIST_REFRESH_MS)
            vm.load(silent = true)
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.nav_live)) },
                navigationIcon = { IconButton(onClick = nav::back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back)) } },
            )
        },
    ) { padding ->
        PullToRefreshBox(
            isRefreshing = vm.refreshing,
            onRefresh = { vm.load(pull = true) },
            modifier = Modifier.padding(padding).fillMaxSize(),
        ) {
            when {
                vm.loading -> LoadingBox()
                vm.error != null && vm.items.isEmpty() -> Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                    ErrorBox(vm.error, { vm.load() })
                }
                vm.items.isEmpty() -> Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                    EmptyBox(
                        title = stringResource(R.string.live_empty_title),
                        text = stringResource(R.string.live_empty_text),
                        icon = Icons.Outlined.Sensors,
                    )
                }
                else -> LazyVerticalGrid(
                    columns = GridCells.Adaptive(minSize = 300.dp),
                    contentPadding = PaddingValues(16.dp),
                    horizontalArrangement = Arrangement.spacedBy(16.dp),
                    verticalArrangement = Arrangement.spacedBy(20.dp),
                    modifier = Modifier.fillMaxSize(),
                ) {
                    items(vm.items, key = { it.id }) { stream ->
                        LiveStreamCard(
                            stream,
                            onClick = { nav.open(LiveWatch(stream.channel.handle)) },
                            onChannel = { nav.open(Channel(stream.channel.handle)) },
                        )
                    }
                }
            }
        }
    }
}

private const val LIST_REFRESH_MS = 30_000L

/** Karte eines laufenden Streams: Standbild mit LIVE und Zuschauern, darunter Titel, Kanal und Kategorie. */
@Composable
private fun LiveStreamCard(stream: LiveStream, onClick: () -> Unit, onChannel: () -> Unit) {
    val colors = MeshTubeTheme.colors
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).clickable(onClick = onClick)) {
        Box(
            Modifier
                .fillMaxWidth()
                .aspectRatio(16f / 9f)
                .clip(RoundedCornerShape(12.dp))
                .background(colors.placeholder),
            contentAlignment = Alignment.Center,
        ) {
            val thumb = resolveUrl(stream.thumbnailUrl)
            if (thumb != null) {
                AsyncImage(thumb, null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
            } else {
                // Kein Standbild (geschützt oder noch keins): Kanalbild groß in der Mitte.
                ChannelAvatar(stream.channel.avatarUrl, stream.channel.name, 72.dp)
            }
            LiveBadge(Modifier.align(Alignment.TopStart).padding(8.dp))
            if (stream.locked || stream.access != "inherit") {
                Icon(
                    Icons.Outlined.Lock,
                    stringResource(R.string.live_locked),
                    tint = Color.White,
                    modifier = Modifier.align(Alignment.TopEnd).padding(8.dp).background(colors.scrim, CircleShape).padding(4.dp).size(16.dp),
                )
            }
            ViewersBadge(stream.viewers, Modifier.align(Alignment.BottomStart).padding(8.dp))
        }
        Row(Modifier.padding(top = 10.dp, bottom = 4.dp), verticalAlignment = Alignment.Top) {
            ChannelAvatar(
                stream.channel.avatarUrl,
                stream.channel.name,
                36.dp,
                live = true,
                modifier = Modifier.clip(CircleShape).clickable(onClick = onChannel),
            )
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    stream.title.ifBlank { stream.channel.name },
                    style = MaterialTheme.typography.titleMedium,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(stream.channel.name, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
                if (stream.category.isNotBlank()) {
                    Text(stream.category, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary, maxLines = 1)
                }
            }
        }
    }
}

@Composable
internal fun ViewersBadge(viewers: Long, modifier: Modifier = Modifier) {
    Row(
        modifier.background(MeshTubeTheme.colors.scrim, RoundedCornerShape(4.dp)).padding(horizontal = 6.dp, vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Outlined.Visibility, null, tint = Color.White, modifier = Modifier.size(14.dp))
        Spacer(Modifier.width(4.dp))
        Text(
            pluralStringResource(R.plurals.live_viewers, viewers.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), Format.compact(viewers)),
            color = Color.White,
            style = MaterialTheme.typography.labelSmall,
        )
    }
}

/** Ein Livestream: Player (oder Schloss/Offline/Hinweis), Infos und Livechat. */
@Composable
fun LiveWatchScreen(route: LiveWatch) {
    val container = LocalContainer.current
    val vm = viewModel { LiveWatchViewModel(container, route.handle.removePrefix("@")) }
    val stream = vm.stream
    when {
        stream == null && vm.loading -> LoadingBox(Modifier.background(MaterialTheme.colorScheme.background))
        stream == null -> LiveErrorScreen(vm)
        else -> LiveWatchContent(vm, stream)
    }
}

@Composable
private fun LiveErrorScreen(vm: LiveWatchViewModel) {
    val nav = LocalNavigator.current
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("@${vm.handle}") },
                navigationIcon = { IconButton(onClick = nav::back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back)) } },
            )
        },
    ) { padding ->
        val error = vm.error
        if (error is eu.threedns.meshtube.data.api.ApiException && error.isNotFound) {
            EmptyBox(
                title = stringResource(R.string.live_not_found_title),
                text = stringResource(R.string.live_not_found_text),
                icon = Icons.Outlined.Sensors,
                modifier = Modifier.padding(padding),
            )
        } else {
            ErrorBox(error, { vm.load() }, Modifier.padding(padding))
        }
    }
}

/**
 * Vollbild: System-Leisten aus, auf dem Handy quer drehen. Beim Verlassen alles zurück (auch wenn der Bildschirm
 * mitten im Vollbild verschwindet).
 */
@Composable
internal fun FullscreenEffect(enabled: Boolean, isTv: Boolean) {
    val view = androidx.compose.ui.platform.LocalView.current
    val activity = view.context as? Activity ?: return
    DisposableEffect(enabled) {
        val window = activity.window
        val controller = androidx.core.view.WindowCompat.getInsetsController(window, view)
        if (enabled) {
            controller.systemBarsBehavior = androidx.core.view.WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(androidx.core.view.WindowInsetsCompat.Type.systemBars())
            // Nur Handys drehen (Tablet/Fernseher bleiben, wie sie stehen – dort passt das Video ohnehin).
            if (!isTv && activity.resources.configuration.smallestScreenWidthDp < PHONE_MAX_DP) {
                activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_USER_LANDSCAPE
            }
        }
        onDispose {
            if (enabled) {
                controller.show(androidx.core.view.WindowInsetsCompat.Type.systemBars())
                activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            }
        }
    }
}

private const val PHONE_MAX_DP = 600

/** Rückt die Zurück-Geste im Vollbild erst aus dem Vollbild heraus. */
@Composable
internal fun FullscreenBack(enabled: Boolean, onExit: () -> Unit) {
    BackHandler(enabled = enabled, onBack = onExit)
}

/** Unscharfes Hintergrundbild für Zustandsflächen (offline, gesperrt) – ab Android 12, sonst abgedunkelt. */
@Composable
internal fun BlurredBackdrop(url: String?) {
    val resolved = resolveUrl(url) ?: return
    AsyncImage(
        rememberObscuredModel(resolved, obscured = true),
        null,
        contentScale = ContentScale.Crop,
        modifier = Modifier
            .fillMaxSize()
            .blurModifier(obscured = true),
    )
    Box(Modifier.fillMaxSize().background(MeshTubeTheme.colors.scrim))
}
