package eu.threedns.meshtube.ui.studio.channels

import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Comment
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.BarChart
import androidx.compose.material.icons.outlined.CloudDownload
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material.icons.outlined.Handshake
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearWavyProgressIndicator
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicChannel
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.PopupMenuShape
import eu.threedns.meshtube.ui.components.SettingsGroup
import eu.threedns.meshtube.ui.components.SettingsGroupTitle
import eu.threedns.meshtube.ui.components.SettingsNote
import eu.threedns.meshtube.ui.components.SettingsRow
import eu.threedns.meshtube.ui.components.SettingsSegment
import eu.threedns.meshtube.ui.components.settingsItemSurface
import eu.threedns.meshtube.ui.home.CenteredColumn
import eu.threedns.meshtube.ui.home.ListScaffold
import eu.threedns.meshtube.ui.home.readableWidth
import eu.threedns.meshtube.ui.home.rememberToaster
import eu.threedns.meshtube.ui.nav.Channel
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.StudioAnalytics
import eu.threedns.meshtube.ui.nav.StudioChannel
import eu.threedns.meshtube.ui.nav.StudioCollabs
import eu.threedns.meshtube.ui.nav.StudioComments
import eu.threedns.meshtube.ui.nav.StudioSubscribers
import kotlinx.coroutines.delay

/**
 * Studio → Kanäle (wie /studio/channels im Web): eigene Kanäle und die, die man bearbeiten darf; „Neuer Kanal“; dazu
 * der Kanal-Import (im Web unter /upload → „Ganzen Kanal importieren“) samt Stand der letzten Importe – ohne diese
 * Liste erführe niemand, was aus einem Import wurde, denn alles Weitere passiert im Runner.
 */
@Composable
internal fun ChannelListScreen() {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val user by container.account.user.collectAsStateWithLifecycle()
    val vm = viewModel { ChannelListViewModel(container) }
    val toaster = rememberToaster()
    var importSheet by rememberSaveable { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf<PublicChannel?>(null) }

    LaunchedEffect(vm) { vm.messages.collect { toaster.show(it) } }
    // Auch beim Zurückkommen aus dem Editor neu laden (Name, Bild, gelöscht …) – der Stand bleibt dabei stehen.
    LaunchedEffect(user?.id) { if (user != null) vm.load() }
    // Solange ein Import läuft, alle 5 s nachfragen – aber nur, solange der Bildschirm zu sehen ist.
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val importsOpen = vm.importsOpen
    LaunchedEffect(importsOpen) {
        if (!importsOpen) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                delay(5_000)
                vm.loadImports()
            }
        }
    }

    ListScaffold(
        title = stringResource(R.string.studio_channels),
        actions = {
            IconButton(onClick = { nav.open(StudioSubscribers()) }) { Icon(Icons.Outlined.Groups, stringResource(R.string.studio_subscribers)) }
            IconButton(onClick = { nav.open(StudioCollabs) }) { Icon(Icons.Outlined.Handshake, stringResource(R.string.studio_collabs)) }
        },
        floatingActionButton = {
            if (user != null) {
                ExtendedFloatingActionButton(
                    onClick = { nav.open(StudioChannel()) },
                    icon = { Icon(Icons.Outlined.Add, null) },
                    text = { Text(stringResource(R.string.studio_channels_new)) },
                )
            }
        },
    ) { padding ->
        val channels = vm.channels
        val error = vm.error
        PullToRefreshBox(
            isRefreshing = vm.refreshing,
            onRefresh = { vm.load(pull = true) },
            modifier = Modifier.fillMaxSize().padding(top = padding.calculateTopPadding()),
        ) {
            when {
                user == null -> StudioSignInBox()
                channels == null && error != null -> ErrorBox(error, onRetry = { vm.load() })
                channels == null -> LoadingBox()
                else -> CenteredColumn {
                    LazyColumn(
                        Modifier.readableWidth(),
                        // Platz für den schwebenden Knopf, damit er die letzte Zeile nicht verdeckt.
                        contentPadding = PaddingValues(bottom = padding.calculateBottomPadding() + 96.dp),
                    ) {
                        item(key = "title") { SettingsGroupTitle(stringResource(R.string.studio_channels_mine)) }
                        if (channels.isEmpty()) {
                            item(key = "empty") {
                                SettingsGroup(padTop = false) { SettingsNote(stringResource(R.string.studio_channels_none), indent = false) }
                            }
                        }
                        itemsIndexed(channels, key = { _, c -> c.id }) { index, channel ->
                            SettingsSegment(index, channels.size) {
                                ChannelRow(
                                    channel = channel,
                                    counts = vm.counts[channel.id],
                                    deleting = vm.deleting == channel.id,
                                    onOpen = { nav.open(StudioChannel(channel.id)) },
                                    onDelete = { confirmDelete = channel },
                                )
                            }
                        }
                        item(key = "import") {
                            SettingsGroup(stringResource(R.string.studio_channels_import_title)) {
                                SettingsRow(
                                    title = stringResource(R.string.studio_channels_import_action),
                                    subtitle = stringResource(R.string.studio_channels_import_summary),
                                    icon = Icons.Outlined.CloudDownload,
                                    onClick = { importSheet = true },
                                )
                            }
                        }
                        if (vm.imports.isNotEmpty()) {
                            item(key = "imports") { SettingsGroupTitle(stringResource(R.string.studio_channels_import_jobs)) }
                            itemsIndexed(vm.imports, key = { _, job -> "job:" + job.id }) { index, job ->
                                SettingsSegment(index, vm.imports.size) {
                                    ImportJobRow(job, onOpenChannel = { nav.open(StudioChannel(it.id)) })
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (importSheet) ChannelImportSheet(vm, onDismiss = { importSheet = false })
    confirmDelete?.let { channel ->
        DeleteChannelDialog(
            name = channel.name,
            handle = channel.handle,
            onConfirm = { vm.delete(channel) },
            onDismiss = { confirmDelete = null },
        )
    }
}

/** Ein Kanal: Bild, Name, @handle, Rolle und Zähler, Abzeichen; ⋮ bzw. langes Drücken für weitere Wege. */
@Composable
private fun ChannelRow(
    channel: PublicChannel,
    counts: PublicChannel?,
    deleting: Boolean,
    onOpen: () -> Unit,
    onDelete: () -> Unit,
) {
    val nav = LocalNavigator.current
    var menu by remember { mutableStateOf(false) }
    val owner = channel.isOwner != false
    Row(
        settingsItemSurface()
            .combinedClickable(onClick = onOpen, onLongClick = { menu = true })
            .padding(start = 16.dp, end = 4.dp, top = 12.dp, bottom = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ChannelAvatar(channel.avatarUrl, channel.name, 48.dp, live = channel.live)
        Spacer(Modifier.width(16.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(channel.name, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                "@${channel.handle}",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            val meta = buildList {
                add(stringResource(if (owner) R.string.studio_channels_role_owner else R.string.studio_channels_role_editor))
                counts?.subscriberCount?.let { add(Format.subscribers(it)) }
                counts?.videoCount?.let { add(Format.videos(it)) }
            }
            Text(
                meta.joinToString(" · "),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            if (channel.isDefault || channel.synced == true || !owner) {
                FlowRow(Modifier.padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    if (channel.isDefault) Pill(stringResource(R.string.studio_channels_badge_default))
                    if (!owner) {
                        Pill(
                            stringResource(R.string.studio_channels_role_editor),
                            container = MaterialTheme.colorScheme.tertiaryContainer,
                            content = MaterialTheme.colorScheme.onTertiaryContainer,
                        )
                    }
                    if (channel.synced == true) {
                        Pill(
                            stringResource(R.string.studio_channels_badge_synced),
                            container = MaterialTheme.colorScheme.primaryContainer,
                            content = MaterialTheme.colorScheme.onPrimaryContainer,
                        )
                    }
                }
            }
        }
        if (deleting) {
            LoadingIndicator(Modifier.padding(horizontal = 8.dp).size(32.dp))
        } else {
            Box {
                IconButton(onClick = { menu = true }) { Icon(Icons.Filled.MoreVert, stringResource(R.string.video_menu)) }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }, shape = PopupMenuShape) {
                    // Jede Wahl schließt das Menü zuerst – sonst stünde es nach dem Zurückkommen noch offen da.
                    val pick: (() -> Unit) -> () -> Unit = { action -> { menu = false; action() } }
                    MenuItem(Icons.Outlined.Visibility, stringResource(R.string.studio_channels_view), onClick = pick { nav.open(Channel(channel.handle)) })
                    MenuItem(Icons.Outlined.Edit, stringResource(R.string.menu_edit), onClick = pick(onOpen))
                    MenuItem(Icons.Outlined.BarChart, stringResource(R.string.studio_analytics), onClick = pick { nav.open(StudioAnalytics(channel.id)) })
                    MenuItem(Icons.Outlined.Groups, stringResource(R.string.studio_subscribers), onClick = pick { nav.open(StudioSubscribers(channel.id)) })
                    MenuItem(Icons.AutoMirrored.Outlined.Comment, stringResource(R.string.studio_comments), onClick = pick { nav.open(StudioComments(channel.id)) })
                    // Wie im Web: Den Standard-Kanal löscht man nie, fremde Kanäle (als Bearbeiter) auch nicht.
                    if (!channel.isDefault && owner) {
                        MenuItem(Icons.Outlined.Delete, stringResource(R.string.common_delete), danger = true, onClick = pick(onDelete))
                    }
                }
            }
        }
    }
}

@Composable
private fun MenuItem(icon: androidx.compose.ui.graphics.vector.ImageVector, text: String, danger: Boolean = false, onClick: () -> Unit) {
    val color = if (danger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface
    DropdownMenuItem(
        text = { Text(text, color = color) },
        leadingIcon = { Icon(icon, null, tint = if (danger) color else MaterialTheme.colorScheme.onSurfaceVariant) },
        onClick = onClick,
    )
}

/** Stand eines Kanal-Imports: wartet / läuft / fertig (mit Kanal) / fehlgeschlagen (mit Grund). */
@Composable
private fun ImportJobRow(job: ChannelImportJob, onOpenChannel: (ChannelMini) -> Unit) {
    val channel = job.channel
    val scheme = MaterialTheme.colorScheme
    Column(
        settingsItemSurface()
            .then(if (channel != null) Modifier.clickable { onOpenChannel(channel) } else Modifier)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            when (job.status) {
                "failed" -> Pill(stringResource(R.string.studio_channels_job_failed), container = scheme.errorContainer, content = scheme.onErrorContainer)
                "done" -> Pill(stringResource(R.string.studio_channels_job_done), container = scheme.tertiaryContainer, content = scheme.onTertiaryContainer)
                "processing" -> Pill(stringResource(R.string.studio_channels_job_running), container = scheme.primaryContainer, content = scheme.onPrimaryContainer)
                else -> Pill(stringResource(R.string.studio_channels_job_pending), container = scheme.primaryContainer, content = scheme.onPrimaryContainer)
            }
            if (job.contentKind == "shorts") Pill(stringResource(R.string.studio_channels_kind_badge_shorts), container = scheme.surfaceContainerHighest, content = scheme.onSurfaceVariant)
            if (job.contentKind == "videos") Pill(stringResource(R.string.studio_channels_kind_badge_videos), container = scheme.surfaceContainerHighest, content = scheme.onSurfaceVariant)
            Text(Format.relative(job.createdAt), style = MaterialTheme.typography.labelSmall, color = scheme.onSurfaceVariant)
        }
        Text(job.sourceUrl, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        when {
            job.status == "done" -> {
                val total = job.videosTotal ?: 0
                val queued = pluralStringResource(R.plurals.studio_channels_job_queued, total, job.videosQueued ?: 0, total)
                Text(
                    if (channel != null) stringResource(R.string.studio_channels_job_result, channel.name, queued) else queued,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
            job.status == "failed" -> Text(
                job.error?.takeIf { it.isNotBlank() } ?: stringResource(R.string.common_error_unknown),
                style = MaterialTheme.typography.bodyMedium,
                color = scheme.error,
            )
            else -> {
                Spacer(Modifier.height(2.dp))
                LinearWavyProgressIndicator(Modifier.fillMaxWidth())
            }
        }
    }
}
