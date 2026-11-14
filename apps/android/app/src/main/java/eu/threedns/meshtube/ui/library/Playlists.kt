package eu.threedns.meshtube.ui.library

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.PlaylistPlay
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.PlaylistRemove
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material.icons.outlined.WatchLater
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import coil3.compose.AsyncImage
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.Playlist
import eu.threedns.meshtube.data.api.PlaylistDetail
import eu.threedns.meshtube.data.api.PlaylistPatchBody
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.MenuAction
import eu.threedns.meshtube.ui.components.NewPlaylistDialog
import eu.threedns.meshtube.ui.components.RichText
import eu.threedns.meshtube.ui.components.VideoMenuSheet
import eu.threedns.meshtube.ui.components.resolveUrl
import eu.threedns.meshtube.ui.components.restoring
import eu.threedns.meshtube.ui.components.shareLink
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.home.ListScaffold
import eu.threedns.meshtube.ui.home.isWideLayout
import eu.threedns.meshtube.ui.home.readableWidth
import eu.threedns.meshtube.ui.home.rememberToaster
import eu.threedns.meshtube.ui.home.videoKey
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.PlaylistScreen
import eu.threedns.meshtube.ui.nav.WatchLater
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import kotlinx.coroutines.launch

// ------------------------------------------------------------------------------------------------ Eigene Playlists

class PlaylistsViewModel(private val container: AppContainer) : ViewModel() {
    var playlists by mutableStateOf<List<Playlist>?>(null)
        private set
    var watchLater by mutableStateOf<List<PublicVideo>>(emptyList())
        private set
    var error by mutableStateOf<Throwable?>(null)
        private set
    var refreshing by mutableStateOf(false)
        private set

    init {
        load()
    }

    fun load(pull: Boolean = false) {
        viewModelScope.launch {
            refreshing = pull
            error = null
            runCatching { container.api.myPlaylists() }.onSuccess { playlists = it }.onFailure { error = it }
            runCatching { container.api.watchLater().items.map { it.asVideo } }.onSuccess { watchLater = it }
            refreshing = false
        }
    }

    suspend fun create(title: String, visibility: String): Playlist {
        val pl = container.api.createPlaylist(title, visibility)
        playlists = listOf(pl) + playlists.orEmpty()
        return pl
    }
}

/** Eigene Playlists als Raster (vorn „Später ansehen“), „Neue Playlist“ unten rechts. */
@Composable
fun PlaylistsScreen() {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val toaster = rememberToaster()
    val scope = rememberCoroutineScope()
    val user by container.account.user.collectAsStateWithLifecycle()
    var create by remember { mutableStateOf(false) }
    val vm = if (user != null) viewModel { PlaylistsViewModel(container) } else null

    ListScaffold(
        title = stringResource(R.string.library_playlists),
        floatingActionButton = {
            if (vm != null) {
                ExtendedFloatingActionButton(
                    onClick = { create = true },
                    icon = { Icon(Icons.Outlined.Add, null) },
                    text = { Text(stringResource(R.string.menu_new_playlist)) },
                )
            }
        },
    ) { padding ->
        if (vm == null) {
            GuestPrompt(padding, stringResource(R.string.library_playlists_login_title), stringResource(R.string.library_playlists_login_text))
            return@ListScaffold
        }
        val playlists = vm.playlists
        PullToRefreshBox(
            isRefreshing = vm.refreshing,
            onRefresh = { vm.load(pull = true) },
            modifier = Modifier.fillMaxSize().padding(top = padding.calculateTopPadding()),
        ) {
            when {
                playlists == null && vm.error != null -> ErrorBox(vm.error, onRetry = { vm.load() })
                playlists == null -> LoadingBox()
                else -> LazyVerticalGrid(
                    columns = GridCells.Adaptive(if (isWideLayout()) 220.dp else 160.dp),
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = padding.calculateBottomPadding() + 96.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    item("watch-later") {
                        PlaylistTile(
                            title = stringResource(R.string.library_watch_later),
                            count = vm.watchLater.size,
                            coverUrl = vm.watchLater.firstOrNull()?.thumbnailUrl,
                            onClick = { nav.open(WatchLater) },
                            subtitle = stringResource(R.string.visibility_private),
                            placeholderIcon = Icons.Outlined.WatchLater,
                        )
                    }
                    items(playlists, key = { it.id }) { pl ->
                        PlaylistTile(
                            title = pl.title,
                            count = pl.itemCount,
                            coverUrl = pl.coverUrl,
                            onClick = { nav.open(PlaylistScreen(pl.id)) },
                            subtitle = visibilityLabel(pl.visibility) + " · " + pluralStringResource(R.plurals.library_video_count, pl.itemCount, pl.itemCount),
                        )
                    }
                    if (playlists.isEmpty()) {
                        item("hint", span = { androidx.compose.foundation.lazy.grid.GridItemSpan(maxLineSpan) }) {
                            Column(Modifier.padding(vertical = 32.dp, horizontal = 8.dp)) {
                                Text(stringResource(R.string.library_playlists_empty_title), style = MaterialTheme.typography.titleMedium)
                                Text(
                                    stringResource(R.string.library_playlists_empty_text),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    if (create && vm != null) {
        NewPlaylistDialog(onDismiss = { create = false }) { title, visibility ->
            create = false
            scope.launch {
                runCatching { vm.create(title, visibility) }
                    .onSuccess { toaster.show(R.string.library_playlist_created) }
                    .onFailure { toaster.error(it) }
            }
        }
    }
}

// ------------------------------------------------------------------------------------------------ Eine Playlist

class PlaylistDetailViewModel(private val container: AppContainer, val id: String) : ViewModel() {
    val listState = LazyListState()
    var detail by mutableStateOf<PlaylistDetail?>(null)
        private set
    var error by mutableStateOf<Throwable?>(null)
        private set
    var refreshing by mutableStateOf(false)
        private set

    init {
        load()
    }

    fun load(pull: Boolean = false) {
        viewModelScope.launch {
            refreshing = pull
            error = null
            runCatching { container.api.playlist(id) }.onSuccess { detail = it }.onFailure { error = it }
            refreshing = false
        }
    }

    fun remove(video: PublicVideo, onError: (Throwable) -> Unit) {
        val before = detail ?: return
        val removed = before.items.withIndex().filter { videoKey(it.value.asVideo) == videoKey(video) }
        val items = before.items.filterNot { videoKey(it.asVideo) == videoKey(video) }
        detail = before.copy(items = items, playlist = before.playlist.copy(itemCount = items.size))
        viewModelScope.launch {
            runCatching { container.api.removeFromPlaylist(id, video.id) }.onFailure {
                // Nur diesen Eintrag zurück – der Stand von vorhin brächte inzwischen Entferntes wieder.
                detail = detail?.let { d ->
                    val restored = d.items.restoring(removed) { e -> videoKey(e.asVideo) }
                    d.copy(items = restored, playlist = d.playlist.copy(itemCount = restored.size))
                }
                onError(it)
            }
        }
    }

    suspend fun save(title: String, description: String, visibility: String) {
        val updated = container.api.updatePlaylist(id, PlaylistPatchBody(title = title, description = description, visibility = visibility))
        detail = detail?.let { d ->
            // Antwort ohne Besitzer/Anzahl? Dann die bekannten Werte behalten.
            d.copy(playlist = d.playlist.copy(title = updated.title, description = updated.description, visibility = updated.visibility))
        }
    }

    suspend fun delete() {
        container.api.deletePlaylist(id)
    }
}

/**
 * Eine Playlist: Kopf mit Titelbild, Titel, Besitzer, Anzahl, Sichtbarkeit und Beschreibung, „Alle abspielen“ und
 * Teilen; der Besitzer kann Einträge entfernen, Titel/Sichtbarkeit ändern und die Playlist löschen. Breit: Kopf links,
 * Liste rechts (wie YouTube auf dem Tablet).
 */
@Composable
fun PlaylistDetailScreen(route: PlaylistScreen) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val toaster = rememberToaster()
    val vm = viewModel(key = "playlist:${route.id}") { PlaylistDetailViewModel(container, route.id) }
    var menuVideo by remember { mutableStateOf<PublicVideo?>(null) }
    var editing by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }
    val detail = vm.detail
    val wide = isWideLayout()
    // Auf Bildschirmebene: Ein Ablauf aus einem Dialog heraus überlebt so dessen Schließen.
    val scope = rememberCoroutineScope()

    fun toastError(e: Throwable) = toaster.error(e, R.string.library_remove_failed)

    ListScaffold(title = detail?.playlist?.title ?: stringResource(R.string.library_playlist)) { padding ->
        PullToRefreshBox(
            isRefreshing = vm.refreshing,
            onRefresh = { vm.load(pull = true) },
            modifier = Modifier.fillMaxSize().padding(top = padding.calculateTopPadding()),
        ) {
            when {
                detail == null && vm.error != null -> ErrorBox(
                    vm.error,
                    onRetry = if ((vm.error as? ApiException)?.isNotFound == true) null else ({ vm.load() }),
                )
                detail == null -> LoadingBox()
                else -> {
                    val owner = detail.playlist.isOwner
                    val header = @Composable {
                        PlaylistHeader(
                            detail,
                            onPlayAll = { nav.playAll(detail.items.map { it.asVideo }, detail.playlist.id) },
                            onShare = {
                                if (detail.playlist.visibility == "private") {
                                    toaster.showLong(R.string.library_playlist_private_share)
                                } else {
                                    shareLink(context, container.apiClient.pageUrl("/playlist/${detail.playlist.id}"), detail.playlist.title)
                                }
                            },
                            onEdit = if (owner) ({ editing = true }) else null,
                            onDelete = if (owner) ({ confirmDelete = true }) else null,
                        )
                    }
                    val bottom = padding.calculateBottomPadding() + 16.dp
                    if (wide) {
                        Row(Modifier.fillMaxSize()) {
                            Column(
                                Modifier
                                    .width(380.dp)
                                    .fillMaxHeight()
                                    .verticalScroll(rememberScrollState())
                                    .padding(start = 24.dp, end = 8.dp, top = 8.dp, bottom = bottom),
                            ) { header() }
                            PlaylistEntries(vm, detail, owner, Modifier.weight(1f), PaddingValues(start = 8.dp, end = 24.dp, bottom = bottom), null, ::toastError) { menuVideo = it }
                        }
                    } else {
                        PlaylistEntries(vm, detail, owner, Modifier.fillMaxSize(), PaddingValues(start = 12.dp, end = 12.dp, bottom = bottom), header, ::toastError) { menuVideo = it }
                    }
                }
            }
        }
    }

    val d = detail
    menuVideo?.let { video ->
        VideoMenuSheet(
            video,
            onDismiss = { menuVideo = null },
            extra = if (d?.playlist?.isOwner == true) {
                listOf(MenuAction(Icons.Outlined.PlaylistRemove, stringResource(R.string.library_playlist_remove)) { vm.remove(video, ::toastError) })
            } else {
                emptyList()
            },
        )
    }
    if (editing && d != null) {
        EditPlaylistDialog(d.playlist, vm, onDismiss = { editing = false })
    }
    if (confirmDelete && d != null) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            icon = { Icon(Icons.Outlined.Delete, null) },
            title = { Text(stringResource(R.string.library_playlist_delete_title)) },
            text = { Text(stringResource(R.string.library_playlist_delete_text, d.playlist.title)) },
            confirmButton = {
                TextButton(onClick = {
                    confirmDelete = false
                    scope.launch {
                        runCatching { vm.delete() }
                            .onSuccess {
                                toaster.show(R.string.library_playlist_deleted)
                                nav.back()
                            }
                            .onFailure { toastError(it) }
                    }
                }) { Text(stringResource(R.string.common_delete)) }
            },
            dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text(stringResource(R.string.common_cancel)) } },
        )
    }
}

@Composable
private fun PlaylistEntries(
    vm: PlaylistDetailViewModel,
    detail: PlaylistDetail,
    owner: Boolean,
    modifier: Modifier,
    contentPadding: PaddingValues,
    header: (@Composable () -> Unit)?,
    onError: (Throwable) -> Unit,
    onMenu: (PublicVideo) -> Unit,
) {
    val nav = LocalNavigator.current
    Box(modifier, contentAlignment = Alignment.TopCenter) {
        LazyColumn(state = vm.listState, modifier = Modifier.readableWidth().fillMaxHeight(), contentPadding = contentPadding) {
            if (header != null) item("header") { Box(Modifier.padding(horizontal = 4.dp, vertical = 8.dp)) { header() } }
            if (detail.items.isEmpty()) {
                item("empty") {
                    EmptyBox(
                        stringResource(R.string.library_playlist_empty_title),
                        stringResource(R.string.library_playlist_empty_text),
                        icon = Icons.AutoMirrored.Outlined.PlaylistPlay,
                        modifier = Modifier.height(320.dp),
                    )
                }
            }
            itemsIndexed(detail.items, key = { _, entry -> "p:" + videoKey(entry.asVideo) }) { index, entry ->
                val video = entry.asVideo
                DismissibleVideoRow(
                    video,
                    onClick = { nav.openFromList(video, detail.playlist.id) },
                    onRemove = if (owner) ({ vm.remove(video, onError) }) else null,
                    onMenu = { onMenu(video) },
                    modifier = Modifier.animateItem(),
                    leading = {
                        Text(
                            (index + 1).toString(),
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.width(28.dp).padding(top = 28.dp),
                        )
                    },
                )
            }
        }
    }
}

@Composable
private fun PlaylistHeader(
    detail: PlaylistDetail,
    onPlayAll: () -> Unit,
    onShare: () -> Unit,
    onEdit: (() -> Unit)?,
    onDelete: (() -> Unit)?,
) {
    val pl = detail.playlist
    var expanded by rememberSaveable { mutableStateOf(false) }
    val cover = resolveUrl(pl.coverUrl ?: detail.items.firstOrNull()?.asVideo?.thumbnailUrl)
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(
            Modifier
                .widthIn(max = 520.dp)
                .fillMaxWidth()
                .aspectRatio(16f / 9f)
                .clip(RoundedCornerShape(16.dp))
                .background(MeshTubeTheme.colors.placeholder),
            contentAlignment = Alignment.Center,
        ) {
            if (cover != null) {
                AsyncImage(cover, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
            } else {
                Icon(Icons.AutoMirrored.Outlined.PlaylistPlay, null, Modifier.size(48.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        Text(pl.title, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
        pl.owner?.let { owner ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                ChannelAvatar(owner.avatarUrl, owner.displayName, 24.dp)
                Spacer(Modifier.width(8.dp))
                Text(owner.displayName, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(visibilityIcon(pl.visibility), null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.width(6.dp))
            Text(
                visibilityLabel(pl.visibility) + " · " + pluralStringResource(R.plurals.library_video_count, detail.items.size, detail.items.size),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (pl.description.isNotBlank()) {
            RichText(
                pl.description,
                markdown = true,
                maxLines = if (expanded) Int.MAX_VALUE else 3,
                style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.clickable { expanded = !expanded },
            )
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            PlayAllButton(enabled = detail.items.isNotEmpty(), onClick = onPlayAll)
            FilledTonalIconButton(onClick = onShare) { Icon(Icons.Outlined.Share, stringResource(R.string.common_share)) }
            if (onEdit != null) FilledTonalIconButton(onClick = onEdit) { Icon(Icons.Outlined.Edit, stringResource(R.string.library_playlist_edit)) }
            if (onDelete != null) FilledTonalIconButton(onClick = onDelete) { Icon(Icons.Outlined.Delete, stringResource(R.string.library_playlist_delete)) }
        }
    }
}

/** Titel, Beschreibung und Sichtbarkeit ändern. */
@Composable
private fun EditPlaylistDialog(playlist: Playlist, vm: PlaylistDetailViewModel, onDismiss: () -> Unit) {
    val toaster = rememberToaster()
    val scope = rememberCoroutineScope()
    var title by remember { mutableStateOf(playlist.title) }
    var description by remember { mutableStateOf(playlist.description) }
    var visibility by remember { mutableStateOf(playlist.visibility) }
    var busy by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        title = { Text(stringResource(R.string.library_playlist_edit)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                OutlinedTextField(
                    value = title,
                    onValueChange = { title = it.take(120) },
                    label = { Text(stringResource(R.string.playlist_title)) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth().tvDpadExit(),
                    keyboardOptions = KeyboardOptions.Default.tvSafe(),
                )
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(
                    value = description,
                    // Der Server nimmt höchstens 1000 Zeichen (routes/playlists.ts).
                    onValueChange = { description = it.take(1000) },
                    label = { Text(stringResource(R.string.library_playlist_description)) },
                    minLines = 2,
                    maxLines = 6,
                    modifier = Modifier.fillMaxWidth().tvDpadExit(),
                    keyboardOptions = KeyboardOptions.Default.tvSafe(),
                )
                Spacer(Modifier.height(8.dp))
                listOf("private", "unlisted", "public").forEach { value ->
                    Row(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).clickable { visibility = value }.padding(vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        RadioButton(selected = visibility == value, onClick = null)
                        Spacer(Modifier.width(12.dp))
                        Icon(visibilityIcon(value), null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                        Spacer(Modifier.width(8.dp))
                        Text(visibilityLabel(value))
                    }
                }
            }
        },
        confirmButton = {
            TextButton(
                enabled = title.isNotBlank() && !busy,
                onClick = {
                    busy = true
                    scope.launch {
                        runCatching { vm.save(title.trim(), description.trim(), visibility) }
                            .onSuccess {
                                toaster.show(R.string.library_playlist_saved)
                                onDismiss()
                            }
                            .onFailure { toaster.error(it) }
                        busy = false
                    }
                },
            ) { Text(stringResource(R.string.common_save)) }
        },
        dismissButton = { TextButton(onClick = onDismiss, enabled = !busy) { Text(stringResource(R.string.common_cancel)) } },
    )
}
