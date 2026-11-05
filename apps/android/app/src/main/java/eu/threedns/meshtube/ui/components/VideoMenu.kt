package eu.threedns.meshtube.ui.components

import android.widget.Toast
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.PlaylistAdd
import androidx.compose.material.icons.outlined.AccountCircle
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Public
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material.icons.outlined.Cast
import androidx.compose.material.icons.outlined.AddToQueue
import androidx.compose.material.icons.outlined.DownloadDone
import androidx.compose.material.icons.outlined.DownloadForOffline
import androidx.compose.material.icons.outlined.Flag
import androidx.compose.material.icons.outlined.WatchLater
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.VideoDownloads
import eu.threedns.meshtube.data.api.BlockChannelBody
import eu.threedns.meshtube.data.api.Playlist
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.ui.cast.castRefOf
import eu.threedns.meshtube.ui.offline.OfflineSheet
import eu.threedns.meshtube.ui.offline.offlineEligible
import eu.threedns.meshtube.ui.offline.rememberOfflineItem
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.StudioVideo
import kotlinx.coroutines.launch

/** Zusätzlicher Eintrag im Video-Menü (z. B. „Aus dem Verlauf entfernen“). */
data class MenuAction(val icon: ImageVector, val label: String, val onClick: () -> Unit)

/**
 * Menü zu einem Video (⋮ oder langes Drücken) als Bottom-Sheet: Später ansehen, Zur Playlist, Teilen, Herunterladen
 * (wenn der Server es erlaubt), Kanal, Kanal blockieren; bei eigenen Videos zuerst „Bearbeiten“ (Studio). [extra] steht
 * ganz oben.
 *
 * Aufrufe, die das Schließen überdauern müssen (Später ansehen, Herunterladen, Blockieren), laufen im Scope des
 * Containers: Das Sheet
 * verlässt mit dem Schließen die Komposition, sein eigener Scope bräche den Aufruf mittendrin ab.
 */
@Composable
fun VideoMenuSheet(video: PublicVideo, onDismiss: () -> Unit, extra: List<MenuAction> = emptyList()) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val appContext = context.applicationContext
    val user by container.account.user.collectAsStateWithLifecycle()
    var playlists by remember { mutableStateOf(false) }
    var offlineSheet by remember { mutableStateOf(false) }
    var reportSheet by remember { mutableStateOf(false) }
    val offlineItem = rememberOfflineItem(video.id)
    var confirmBlock by remember { mutableStateOf(false) }
    // Eigene Kanäle aus dem gemeinsamen Stand (MyChannels): „Bearbeiten“ steht sofort da, auch offline.
    val mine by container.myChannels.list.collectAsStateWithLifecycle()
    val own = user != null && !video.remote && mine?.any { it.id == video.channel.id } == true
    val sheet = rememberFullSheetState()
    val watchLaterDone = stringResource(R.string.menu_watch_later_done)
    val blockDone = stringResource(R.string.menu_block_done)
    val downloadStarted = stringResource(R.string.menu_download_started)
    val downloadFailed = stringResource(R.string.menu_download_failed)

    fun toast(text: String) = Toast.makeText(appContext, text, Toast.LENGTH_SHORT).show()

    if (reportSheet) {
        ReportSheet(video, onDismiss = {
            reportSheet = false
            onDismiss()
        })
        return
    }

    if (offlineSheet) {
        OfflineSheet(video, onDismiss = {
            offlineSheet = false
            onDismiss()
        })
        return
    }

    if (playlists) {
        SaveToPlaylistSheet(video, onDismiss = {
            playlists = false
            onDismiss()
        })
        return
    }

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheet) {
        Column(Modifier.navigationBarsPadding().padding(bottom = 8.dp).verticalScroll(rememberScrollState())) {
            Text(
                video.title,
                style = MaterialTheme.typography.titleSmall,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp),
            )
            HorizontalDivider(Modifier.padding(vertical = 4.dp))
            extra.forEach { action -> MenuRow(action.icon, action.label) { onDismiss(); action.onClick() } }
            if (own) {
                MenuRow(Icons.Outlined.Edit, stringResource(R.string.menu_edit)) {
                    onDismiss()
                    nav.open(StudioVideo(video.id))
                }
            }
            // Mit einem Fernseher verbunden: dort abspielen bzw. in seine Warteschlange (nur lokale, normale Videos –
            // die Warteschlange ist die der Watch-Seite).
            val castSession = container.cast.session
            if (castSession != null && video.isReady) {
                val ref = castRefOf(video)
                MenuRow(Icons.Outlined.Cast, stringResource(R.string.cast_play_on_tv, castSession.name)) {
                    onDismiss()
                    container.cast.load(ref)
                }
                if (!video.remote && !video.isShort) {
                    MenuRow(Icons.Outlined.AddToQueue, stringResource(R.string.cast_add_to_queue)) {
                        onDismiss()
                        container.cast.enqueue(ref)
                    }
                }
            }
            MenuRow(Icons.Outlined.WatchLater, stringResource(R.string.menu_watch_later)) {
                if (!requireLogin(container, nav)) return@MenuRow onDismiss()
                container.scope.launch {
                    runCatching { container.api.addWatchLater(video.id, video.remote) }
                        .onSuccess { toast(watchLaterDone) }
                        .onFailure { toast(it.message ?: "") }
                }
                onDismiss()
            }
            MenuRow(Icons.AutoMirrored.Outlined.PlaylistAdd, stringResource(R.string.menu_save_playlist)) {
                if (!requireLogin(container, nav)) return@MenuRow onDismiss()
                playlists = true
            }
            MenuRow(Icons.Outlined.Share, stringResource(R.string.common_share)) {
                onDismiss()
                shareLink(context, videoShareUrl(container, video), video.title)
            }
            // Offline speichern (in der App, auch ohne Netz abspielbar) – unabhängig vom Herunterladen der Datei.
            if (!container.isTv && offlineEligible(video)) {
                MenuRow(
                    if (offlineItem?.done == true) Icons.Outlined.DownloadDone else Icons.Outlined.DownloadForOffline,
                    stringResource(if (offlineItem == null) R.string.offline_save else if (offlineItem.done) R.string.offline_remove else R.string.offline_title),
                ) { offlineSheet = true }
            }
            // Instanz- und Uploader-Schalter, der Inhaber darf immer – das rechnet der Server ins Flag.
            if (video.downloadable) {
                MenuRow(Icons.Outlined.Download, stringResource(R.string.menu_download)) {
                    container.scope.launch {
                        toast(if (VideoDownloads.enqueue(container, video)) downloadStarted else downloadFailed)
                    }
                    onDismiss()
                }
            }
            MenuRow(Icons.Outlined.AccountCircle, stringResource(R.string.menu_go_channel)) {
                onDismiss()
                nav.openChannel(video)
            }
            if (user != null && !own) {
                MenuRow(Icons.Outlined.Block, stringResource(R.string.menu_block_channel)) { confirmBlock = true }
            }
            if (reportable(video, own)) {
                MenuRow(Icons.Outlined.Flag, stringResource(R.string.report_menu)) {
                    if (!requireLogin(container, nav)) return@MenuRow onDismiss()
                    reportSheet = true
                }
            }
        }
    }

    if (confirmBlock) {
        AlertDialog(
            onDismissRequest = { confirmBlock = false },
            icon = { Icon(Icons.Outlined.Block, null) },
            title = { Text(stringResource(R.string.menu_block_title, video.channel.name)) },
            text = { Text(stringResource(R.string.menu_block_text)) },
            confirmButton = {
                TextButton(onClick = {
                    confirmBlock = false
                    container.scope.launch {
                        val body = if (video.remote) BlockChannelBody(remoteActorId = video.channel.id) else BlockChannelBody(channelId = video.channel.id)
                        runCatching { container.api.blockChannel(body) }
                            .onSuccess { toast(blockDone) }
                            .onFailure { toast(it.message ?: "") }
                    }
                    onDismiss()
                }) { Text(stringResource(R.string.menu_block_confirm)) }
            },
            dismissButton = { TextButton(onClick = { confirmBlock = false }) { Text(stringResource(R.string.common_cancel)) } },
        )
    }
}

@Composable
private fun MenuRow(icon: ImageVector, label: String, onClick: () -> Unit) {
    ListItem(
        onClick = onClick,
        leadingContent = { Icon(icon, null) },
        colors = ListItemDefaults.colors(containerColor = androidx.compose.ui.graphics.Color.Transparent),
        modifier = Modifier.padding(horizontal = 8.dp),
    ) { Text(label) }
}

/**
 * „Speichern in …“: eigene Playlists mit Häkchen (enthält das Video schon?), Antippen fügt hinzu bzw. entfernt;
 * darunter „Neue Playlist“.
 */
@Composable
fun SaveToPlaylistSheet(video: PublicVideo, onDismiss: () -> Unit) {
    val container = LocalContainer.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var lists by remember { mutableStateOf<List<Playlist>?>(null) }
    var error by remember { mutableStateOf<Throwable?>(null) }
    var create by remember { mutableStateOf(false) }
    val resources = LocalResources.current

    fun load() {
        scope.launch {
            runCatching { container.api.myPlaylists(video.id) }.onSuccess { lists = it; error = null }.onFailure { error = it }
        }
    }
    LaunchedEffect(video.id) { load() }

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberFullSheetState()) {
        Column(Modifier.navigationBarsPadding().padding(bottom = 8.dp)) {
            Text(stringResource(R.string.menu_save_playlist), style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp))
            when {
                error != null -> ErrorBox(error, ::load, Modifier.height(240.dp))
                lists == null -> LoadingBox(Modifier.height(160.dp))
                else -> LazyColumn(Modifier.fillMaxWidth().height(if (lists!!.size > 5) 360.dp else (lists!!.size * 64 + 8).dp)) {
                    items(lists!!, key = { it.id }) { pl ->
                        val contains = pl.containsVideo == true
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .clickable {
                                    scope.launch {
                                        runCatching {
                                            if (contains) container.api.removeFromPlaylist(pl.id, video.id)
                                            else container.api.addToPlaylist(pl.id, video.id, video.remote)
                                        }.onSuccess {
                                            lists = lists?.map { if (it.id == pl.id) it.copy(containsVideo = !contains) else it }
                                            Toast.makeText(
                                                context,
                                                resources.getString(if (contains) R.string.menu_playlist_removed else R.string.menu_playlist_added, pl.title),
                                                Toast.LENGTH_SHORT,
                                            ).show()
                                        }.onFailure { Toast.makeText(context, it.message, Toast.LENGTH_SHORT).show() }
                                    }
                                }
                                .padding(horizontal = 16.dp, vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Checkbox(checked = contains, onCheckedChange = null, modifier = Modifier.padding(8.dp))
                            Column(Modifier.weight(1f)) {
                                Text(pl.title, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            Icon(
                                if (pl.visibility == "private") Icons.Outlined.Lock else Icons.Outlined.Public,
                                null,
                                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(end = 8.dp),
                            )
                        }
                    }
                }
            }
            HorizontalDivider(Modifier.padding(vertical = 4.dp))
            MenuRow(Icons.Outlined.Add, stringResource(R.string.menu_new_playlist)) { create = true }
        }
    }

    if (create) {
        NewPlaylistDialog(onDismiss = { create = false }) { title, visibility ->
            create = false
            scope.launch {
                runCatching {
                    val pl = container.api.createPlaylist(title, visibility)
                    container.api.addToPlaylist(pl.id, video.id, video.remote)
                    pl
                }.onSuccess {
                    Toast.makeText(context, resources.getString(R.string.menu_playlist_added, it.title), Toast.LENGTH_SHORT).show()
                    onDismiss()
                }.onFailure { Toast.makeText(context, it.message, Toast.LENGTH_SHORT).show() }
            }
        }
    }
}

/** Neue Playlist: Titel und Sichtbarkeit (privat, nicht gelistet, öffentlich). */
@Composable
fun NewPlaylistDialog(onDismiss: () -> Unit, onCreate: (title: String, visibility: String) -> Unit) {
    var title by remember { mutableStateOf("") }
    var visibility by remember { mutableStateOf("private") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.menu_new_playlist)) },
        text = {
            Column {
                OutlinedTextField(
                    value = title,
                    onValueChange = { title = it.take(120) },
                    label = { Text(stringResource(R.string.playlist_title)) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth().tvDpadExit(),
                    keyboardOptions = KeyboardOptions.Default.tvSafe(),
                )
                Spacer(Modifier.height(12.dp))
                listOf(
                    "private" to R.string.visibility_private,
                    "unlisted" to R.string.visibility_unlisted,
                    "public" to R.string.visibility_public,
                ).forEach { (value, label) ->
                    Row(
                        Modifier.fillMaxWidth().clickable { visibility = value }.padding(vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        androidx.compose.material3.RadioButton(selected = visibility == value, onClick = null)
                        Spacer(Modifier.width(12.dp))
                        Text(stringResource(label))
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = { onCreate(title.trim(), visibility) }, enabled = title.isNotBlank()) { Text(stringResource(R.string.common_create)) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.common_cancel)) } },
    )
}

/** Bottom-Sheet ohne halb geöffnete Stufe (Menüs, Listen): öffnet ganz, schließt ganz. */
@Composable
fun rememberFullSheetState() = rememberBottomSheetState(SheetValue.Hidden, enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded))
