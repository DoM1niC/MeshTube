package eu.threedns.meshtube.ui.library

import android.os.SystemClock
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.AdminPanelSettings
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Upload
import androidx.compose.material.icons.outlined.VideoLibrary
import androidx.compose.material.icons.outlined.WatchLater
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.Playlist
import eu.threedns.meshtube.data.api.PublicChannel
import eu.threedns.meshtube.data.api.PublicUser
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.SettingsGroup
import eu.threedns.meshtube.ui.components.SettingsRow
import eu.threedns.meshtube.ui.components.VideoMenuSheet
import eu.threedns.meshtube.ui.components.errorText
import eu.threedns.meshtube.ui.components.openInstancePage
import eu.threedns.meshtube.ui.components.settingsItemSurface
import eu.threedns.meshtube.ui.home.LoginPrompt
import eu.threedns.meshtube.ui.home.SectionHeader
import eu.threedns.meshtube.ui.home.VideoShelf
import eu.threedns.meshtube.ui.home.bleed
import eu.threedns.meshtube.ui.home.LocalGutter
import eu.threedns.meshtube.ui.nav.Channel
import eu.threedns.meshtube.ui.nav.Downloads
import eu.threedns.meshtube.ui.nav.History
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.PlaylistScreen
import eu.threedns.meshtube.ui.nav.Playlists
import eu.threedns.meshtube.ui.nav.Settings
import eu.threedns.meshtube.ui.nav.StudioHome
import eu.threedns.meshtube.ui.nav.Uploads
import eu.threedns.meshtube.ui.nav.WatchLater
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

/** Inhalte des Reiters „Du“. Jeder Abschnitt lädt für sich: Fehlt einer, stehen die anderen trotzdem da. */
class LibraryViewModel(private val container: AppContainer) : ViewModel() {
    private val api get() = container.api

    val listState = LazyListState()

    var history by mutableStateOf<List<PublicVideo>?>(null)
        private set
    var watchLater by mutableStateOf<List<PublicVideo>?>(null)
        private set
    var playlists by mutableStateOf<List<Playlist>?>(null)
        private set
    var channels by mutableStateOf<List<PublicChannel>?>(null)
        private set
    var error by mutableStateOf<Throwable?>(null)
        private set
    var refreshing by mutableStateOf(false)
        private set

    private var loadedFor: String? = null
    private var loadedAt = 0L

    /**
     * Beim Öffnen des Reiters: für ein anderes Konto von vorn, sonst still nachladen, wenn der letzte Stand älter als
     * eine halbe Minute ist (nach einem Video steht es so schon im Verlauf).
     */
    fun enter(userId: String) {
        if (loadedFor != userId) {
            loadedFor = userId
            history = null
            watchLater = null
            playlists = null
            channels = null
            load()
        } else if (SystemClock.elapsedRealtime() - loadedAt > STALE_MS) {
            load()
        }
    }

    fun load(pull: Boolean = false) {
        viewModelScope.launch {
            refreshing = pull
            var failure: Throwable? = null
            coroutineScope {
                val h = async { runCatching { api.history().items.map { it.video } } }
                val w = async { runCatching { api.watchLater().items.map { it.asVideo } } }
                val p = async { runCatching { api.myPlaylists() } }
                // Erster Aufruf aus dem gemeinsamen Stand, Ziehen zum Aktualisieren holt frisch (und frischt ihn auf).
                val c = async { runCatching { if (pull) container.myChannels.reload() else container.myChannels.get() } }
                h.await().onSuccess { history = it }.onFailure { failure = it }
                w.await().onSuccess { watchLater = it }.onFailure { failure = it }
                p.await().onSuccess { playlists = it }.onFailure { failure = it }
                c.await().onSuccess { channels = it }.onFailure { failure = it }
            }
            error = failure
            if (failure == null) loadedAt = SystemClock.elapsedRealtime()
            refreshing = false
        }
    }

    companion object {
        private const val STALE_MS = 30_000L
    }
}

/** Reiter „Du“: Konto, Verlauf, Playlists, Später ansehen, eigene Kanäle, Einstellungen. */
@Composable
fun LibraryTab(contentPadding: PaddingValues) {
    val container = LocalContainer.current
    val user by container.account.user.collectAsStateWithLifecycle()
    val u = user
    if (u == null) {
        GuestLibrary(contentPadding)
        return
    }
    val vm = viewModel { LibraryViewModel(container) }
    LaunchedEffect(u.id) { vm.enter(u.id) }
    var menuVideo by remember { mutableStateOf<PublicVideo?>(null) }
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    PullToRefreshBox(
        isRefreshing = vm.refreshing,
        onRefresh = { vm.load(pull = true) },
        modifier = Modifier.fillMaxSize().padding(top = contentPadding.calculateTopPadding()),
    ) {
        LazyColumn(
            state = vm.listState,
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(bottom = contentPadding.calculateBottomPadding() + 24.dp),
        ) {
            item("profile") { ProfileHeader(u) }
            item("settings") {
                SettingsGroup(padTop = false) {
                    SettingsRow(stringResource(R.string.library_settings), icon = Icons.Outlined.Settings, onClick = { nav.open(Settings) })
                    if (!container.isTv) DownloadsRow()
                }
            }
            vm.error?.let { e ->
                item("error") {
                    Text(
                        errorText(e),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier.padding(horizontal = 32.dp, vertical = 12.dp),
                    )
                }
            }
            item("history") {
                Section {
                    SectionHeader(
                        stringResource(R.string.library_history),
                        icon = Icons.Outlined.History,
                        onAction = { nav.open(History) },
                    )
                    val history = vm.history
                    when {
                        history == null -> Spacer(Modifier.height(120.dp))
                        history.isEmpty() -> Hint(stringResource(R.string.library_history_empty_text))
                        else -> VideoShelf(history.take(20), onOpen = { nav.openVideo(it) }, onMenu = { menuVideo = it }, cardWidth = 176.dp)
                    }
                }
            }
            item("playlists") {
                Section {
                    SectionHeader(
                        stringResource(R.string.library_playlists),
                        icon = Icons.Outlined.VideoLibrary,
                        onAction = { nav.open(Playlists) },
                    )
                    PlaylistRow(vm.watchLater, vm.playlists)
                }
            }
            val channels = vm.channels
            if (!channels.isNullOrEmpty()) {
                item("channels") {
                    SettingsGroup(stringResource(R.string.library_channels)) {
                        channels.forEach { channel -> ChannelLine(channel) { nav.open(Channel(channel.handle)) } }
                    }
                }
            }
            item("more") {
                SettingsGroup {
                    SettingsRow(
                        stringResource(R.string.library_uploads),
                        stringResource(R.string.library_uploads_summary),
                        icon = Icons.Outlined.Upload,
                        onClick = { nav.open(Uploads) },
                    )
                    SettingsRow(
                        stringResource(R.string.library_studio),
                        stringResource(R.string.library_studio_summary),
                        icon = Icons.Outlined.VideoLibrary,
                        onClick = { nav.open(StudioHome) },
                    )
                    if (u.isAdmin) {
                        SettingsRow(
                            stringResource(R.string.library_admin),
                            stringResource(R.string.library_admin_summary),
                            icon = Icons.Outlined.AdminPanelSettings,
                            onClick = { openInstancePage(container, context, scope, "/admin") },
                        ) { Icon(Icons.AutoMirrored.Outlined.OpenInNew, null, tint = MaterialTheme.colorScheme.onSurfaceVariant) }
                    }
                }
            }
        }
    }

    menuVideo?.let { VideoMenuSheet(it, onDismiss = { menuVideo = null }) }
}

/** „Downloads“ (Offline-Videos) mit Anzahl bzw. „Ohne Netz ansehen“. */
@Composable
private fun DownloadsRow() {
    val nav = LocalNavigator.current
    val items by LocalContainer.current.offline.items.collectAsStateWithLifecycle()
    SettingsRow(
        stringResource(R.string.offline_title),
        if (items.isEmpty()) stringResource(R.string.offline_library_summary) else pluralStringResource(R.plurals.offline_count, items.size, items.size),
        icon = Icons.Outlined.Download,
        onClick = { nav.open(Downloads) },
    )
}

/** Abschnitt mit Seitenrand; waagerechte Reihen darin ragen bis an den Bildschirmrand. */
@Composable
private fun Section(content: @Composable () -> Unit) {
    Column(Modifier.padding(horizontal = LocalGutter.current).padding(top = 8.dp)) { content() }
}

@Composable
private fun Hint(text: String) {
    Text(
        text,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(bottom = 8.dp),
    )
}

/** Kopf: Profilbild, Name, Konto und Instanz. */
@Composable
private fun ProfileHeader(user: PublicUser) {
    val container = LocalContainer.current
    val config by container.account.config.collectAsStateWithLifecycle()
    val host = remember(container.apiClient.instanceUrl) { container.apiClient.instanceUrl?.toUri()?.host }
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 20.dp, vertical = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ChannelAvatar(user.avatarUrl, user.displayName, 72.dp)
        Spacer(Modifier.width(16.dp))
        Column(Modifier.weight(1f)) {
            Text(user.displayName, style = MaterialTheme.typography.headlineSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            val account = user.username?.let { "@$it" } ?: user.email
            if (account.isNotBlank()) {
                Text(account, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            val instance = listOfNotNull(config?.instanceName, host).distinct().joinToString(" · ")
            if (instance.isNotEmpty()) {
                Text(instance, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

/** „Später ansehen“ und die eigenen Playlists als Reihe. */
@Composable
private fun PlaylistRow(watchLater: List<PublicVideo>?, playlists: List<Playlist>?) {
    val nav = LocalNavigator.current
    val gutter = LocalGutter.current
    LazyRow(
        Modifier.bleed(gutter),
        contentPadding = PaddingValues(horizontal = gutter),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item("watch-later") {
            PlaylistTile(
                title = stringResource(R.string.library_watch_later),
                count = watchLater?.size ?: 0,
                coverUrl = watchLater?.firstOrNull()?.thumbnailUrl,
                onClick = { nav.open(WatchLater) },
                modifier = Modifier.width(PlaylistTileWidth),
                placeholderIcon = Icons.Outlined.WatchLater,
            )
        }
        items(playlists.orEmpty(), key = { it.id }) { pl ->
            PlaylistTile(
                title = pl.title,
                count = pl.itemCount,
                coverUrl = pl.coverUrl,
                onClick = { nav.open(PlaylistScreen(pl.id)) },
                modifier = Modifier.width(PlaylistTileWidth),
                subtitle = visibilityLabel(pl.visibility),
            )
        }
    }
}

/** Eigener Kanal als Zeile der Gruppe (Bild, Name, Handle und Videos). */
@Composable
private fun ChannelLine(channel: PublicChannel, onClick: () -> Unit) {
    Row(
        settingsItemSurface()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ChannelAvatar(channel.avatarUrl, channel.name, 40.dp, live = channel.live)
        Spacer(Modifier.width(16.dp))
        Column(Modifier.weight(1f)) {
            Text(channel.name, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            val count = channel.videoCount
            Text(
                if (count != null) "@${channel.handle} · ${Format.videos(count)}" else "@${channel.handle}",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Icon(Icons.Outlined.ChevronRight, null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(20.dp))
    }
}

/** Gäste: Anmelden und die Einstellungen (Instanz wechseln, Darstellung …). */
@Composable
private fun GuestLibrary(contentPadding: PaddingValues) {
    val nav = LocalNavigator.current
    LazyColumn(
        Modifier.fillMaxSize(),
        contentPadding = PaddingValues(
            top = contentPadding.calculateTopPadding() + 16.dp,
            bottom = contentPadding.calculateBottomPadding() + 24.dp,
        ),
    ) {
        item("login") {
            Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp), contentAlignment = Alignment.Center) {
                LoginPrompt(
                    stringResource(R.string.library_login_title),
                    stringResource(R.string.library_login_text),
                    Icons.Outlined.VideoLibrary,
                )
            }
        }
        item("settings") {
            SettingsGroup {
                SettingsRow(stringResource(R.string.library_settings), icon = Icons.Outlined.Settings, onClick = { nav.open(Settings) })
                if (!LocalContainer.current.isTv) DownloadsRow()
            }
        }
    }
}
