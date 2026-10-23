package eu.threedns.meshtube.ui.channel

import android.widget.Toast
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
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material.icons.outlined.Bolt
import androidx.compose.material.icons.outlined.CalendarToday
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Group
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material.icons.outlined.VideoLibrary
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.BlockChannelBody
import eu.threedns.meshtube.data.api.LiveStream
import eu.threedns.meshtube.data.api.PublicChannel
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.LiveBadge
import eu.threedns.meshtube.ui.components.LoadMoreEffect
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.Pager
import eu.threedns.meshtube.ui.components.RichText
import eu.threedns.meshtube.ui.components.ShortCard
import eu.threedns.meshtube.ui.components.SubscribeButton
import eu.threedns.meshtube.ui.components.VideoCard
import eu.threedns.meshtube.ui.components.VideoMenuSheet
import eu.threedns.meshtube.ui.components.openInstancePage
import eu.threedns.meshtube.ui.components.shareLink
import eu.threedns.meshtube.ui.home.CardSpacing
import eu.threedns.meshtube.ui.home.ListScaffold
import eu.threedns.meshtube.ui.home.PagerFooter
import eu.threedns.meshtube.ui.home.SectionHeader
import eu.threedns.meshtube.ui.home.ShortsShelf
import eu.threedns.meshtube.ui.home.VideoGrid
import eu.threedns.meshtube.ui.home.VideoShelf
import eu.threedns.meshtube.ui.home.fullItem
import eu.threedns.meshtube.ui.nav.Channel
import eu.threedns.meshtube.ui.nav.LiveWatch
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Navigator
import eu.threedns.meshtube.ui.nav.Shorts
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import kotlinx.coroutines.launch

private val TAB_LABELS = listOf(R.string.channel_tab_overview, R.string.channel_tab_videos, R.string.channel_tab_shorts, R.string.channel_tab_about)

/**
 * Kanalseite: Banner, Kanalbild (Live-Ring → Livestream), Name, Abonnenten, Abonnieren bzw. „Kanal bearbeiten“, kurze
 * Beschreibung; Reiter Übersicht / Videos / Shorts / Über. Shorts starten den Kanal-Lauf im Swipe-Feed (der ganze Kanal
 * in der Reihenfolge der Seite, siehe CLAUDE.md „Kanal-Einstieg“).
 */
@Composable
fun ChannelScreen(route: Channel) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val handle = route.handle.removePrefix("@")
    val vm = viewModel(key = "channel:$handle") { ChannelViewModel(container, handle) }
    val user by container.account.user.collectAsStateWithLifecycle()
    val channel = vm.channel
    var menu by remember { mutableStateOf(false) }
    var confirmBlock by remember { mutableStateOf(false) }
    var menuVideo by remember { mutableStateOf<PublicVideo?>(null) }

    val pager: Pager<PublicVideo>? = when (vm.tab) {
        ChannelTabs.VIDEOS -> vm.videos
        ChannelTabs.SHORTS -> vm.shorts
        else -> null
    }
    if (pager != null) LoadMoreEffect(vm.gridState, pager)

    ListScaffold(
        title = channel?.name ?: "@$handle",
        actions = {
            if (channel != null) {
                IconButton(onClick = { shareLink(context, channelUrl(container, channel), channel.name) }) {
                    Icon(Icons.Outlined.Share, stringResource(R.string.channel_share))
                }
                Box {
                    IconButton(onClick = { menu = true }) {
                        Icon(Icons.Filled.MoreVert, stringResource(R.string.channel_more))
                    }
                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.channel_copy_handle)) },
                            leadingIcon = { Icon(Icons.Outlined.ContentCopy, null) },
                            onClick = {
                                menu = false
                                copyToClipboard(context, channel.name, fediverseHandle(container, channel), R.string.channel_handle_copied)
                            },
                        )
                        if (user != null && !vm.editable) {
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.menu_block_channel)) },
                                leadingIcon = { Icon(Icons.Outlined.Block, null) },
                                onClick = {
                                    menu = false
                                    confirmBlock = true
                                },
                            )
                        }
                    }
                }
            }
        },
    ) { padding ->
        PullToRefreshBox(
            isRefreshing = vm.refreshing,
            onRefresh = { vm.load(pull = true) },
            modifier = Modifier.fillMaxSize().padding(top = padding.calculateTopPadding()),
        ) {
            when {
                channel == null && vm.error != null -> ErrorBox(
                    vm.error,
                    onRetry = if ((vm.error as? ApiException)?.isNotFound == true) null else ({ vm.load() }),
                )
                channel == null -> LoadingBox()
                else -> VideoGrid(
                    state = vm.gridState,
                    contentPadding = PaddingValues(bottom = padding.calculateBottomPadding()),
                    minColumnWidth = if (vm.tab == ChannelTabs.SHORTS) 160.dp else 320.dp,
                    phoneColumns = if (vm.tab == ChannelTabs.SHORTS) 3 else 1,
                ) {
                    if (channel.bannerUrl != null) fullItem("banner") { ChannelBanner(channel.bannerUrl, Modifier.padding(top = 4.dp)) }
                    fullItem("info") {
                        ChannelInfo(
                            channel,
                            live = vm.live,
                            editable = vm.editable,
                            onAbout = { vm.selectTab(ChannelTabs.ABOUT) },
                            onEdit = { openInstancePage(container, context, scope, "/studio/channels/${channel.id}") },
                            onSubscribed = vm::onSubscribed,
                        )
                    }
                    fullItem("tabs") { ChannelTabRow(vm.tab, TAB_LABELS, vm::selectTab) }
                    when (vm.tab) {
                        ChannelTabs.OVERVIEW -> overview(vm, nav) { menuVideo = it }
                        ChannelTabs.VIDEOS -> videosTab(vm, nav) { menuVideo = it }
                        ChannelTabs.SHORTS -> shortsTab(vm, nav) { menuVideo = it }
                        else -> fullItem("about") { AboutTab(container, channel) }
                    }
                }
            }
        }
    }

    menuVideo?.let { VideoMenuSheet(it, onDismiss = { menuVideo = null }) }

    if (confirmBlock && channel != null) {
        AlertDialog(
            onDismissRequest = { confirmBlock = false },
            icon = { Icon(Icons.Outlined.Block, null) },
            title = { Text(stringResource(R.string.menu_block_title, channel.name)) },
            text = { Text(stringResource(R.string.menu_block_text)) },
            confirmButton = {
                TextButton(onClick = {
                    confirmBlock = false
                    scope.launch {
                        runCatching { container.api.blockChannel(BlockChannelBody(channelId = channel.id)) }
                            .onSuccess { Toast.makeText(context, context.getString(R.string.menu_block_done), Toast.LENGTH_SHORT).show() }
                            .onFailure { Toast.makeText(context, it.message ?: context.getString(R.string.common_error_unknown), Toast.LENGTH_SHORT).show() }
                    }
                }) { Text(stringResource(R.string.menu_block_confirm)) }
            },
            dismissButton = { TextButton(onClick = { confirmBlock = false }) { Text(stringResource(R.string.common_cancel)) } },
        )
    }
}

/** Öffentliche Adresse der Kanalseite (zum Teilen). */
private fun channelUrl(container: AppContainer, channel: PublicChannel) = container.apiClient.pageUrl("/channel/${channel.handle}")

/** „@kanal@meshtube.eu“ – so findet man den Kanal aus Mastodon, PeerTube & Co. */
private fun fediverseHandle(container: AppContainer, channel: PublicChannel): String {
    val host = container.apiClient.instanceUrl?.toUri()?.host
    return if (host != null) "@${channel.handle}@$host" else "@${channel.handle}"
}

/** Kanalbild, Name, Handle, Zahlen, Abonnieren bzw. Bearbeiten, zwei Zeilen Beschreibung. */
@Composable
private fun ChannelInfo(
    channel: PublicChannel,
    live: LiveStream?,
    editable: Boolean,
    onAbout: () -> Unit,
    onEdit: () -> Unit,
    onSubscribed: (Boolean) -> Unit,
) {
    val nav = LocalNavigator.current
    val isLive = channel.live || live != null
    Column(Modifier.fillMaxWidth().padding(top = 16.dp, bottom = 8.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            ChannelAvatar(
                channel.avatarUrl,
                channel.name,
                80.dp,
                live = isLive,
                modifier = if (isLive) Modifier.clip(CircleShape).clickable { nav.open(LiveWatch(channel.handle)) } else Modifier,
            )
            Spacer(Modifier.width(16.dp))
            Column(Modifier.weight(1f)) {
                Text(channel.name, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text("@${channel.handle}", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                val stats = listOfNotNull(channel.subscriberCount?.let(Format::subscribers), channel.videoCount?.let(Format::videos))
                if (stats.isNotEmpty()) {
                    Text(stats.joinToString(" · "), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
        if (channel.description.isNotBlank()) {
            Row(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).clickable(onClick = onAbout).padding(vertical = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    channel.description.lineSequence().map { it.trim().trimStart('#', '>', '-', '*', ' ') }.filter { it.isNotEmpty() }.joinToString(" "),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, stringResource(R.string.channel_tab_about), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            if (editable) {
                FilledTonalButton(onClick = onEdit, shapes = ButtonDefaults.shapes()) {
                    Icon(Icons.Outlined.Edit, null, Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(stringResource(R.string.channel_edit))
                }
            }
            // Der eigene Kanal zeigt keinen Abonnieren-Knopf (SubscribeButton prüft das selbst).
            SubscribeButton(channel.id, onChange = onSubscribed)
        }
    }
}

/** Übersicht: Live-Hinweis, Neueste, Shorts, Beliebteste – Anrisse mit „Alle“ zum jeweiligen Reiter. */
private fun LazyGridScope.overview(vm: ChannelViewModel, nav: Navigator, onMenu: (PublicVideo) -> Unit) {
    vm.live?.let { stream -> fullItem("live") { LiveHint(stream) { nav.open(LiveWatch(vm.handle)) } } }
    if (!vm.overviewLoaded) {
        fullItem("loading") { LoadingBox(Modifier.height(240.dp)) }
        return
    }
    if (vm.latest.isEmpty() && vm.shortsPreview.isEmpty()) {
        fullItem("empty") { EmptyBox(stringResource(R.string.channel_no_videos), icon = Icons.Outlined.VideoLibrary, modifier = Modifier.height(280.dp)) }
        return
    }
    if (vm.latest.isNotEmpty()) {
        fullItem("latest") {
            Column {
                SectionHeader(stringResource(R.string.channel_latest), onAction = { vm.selectTab(ChannelTabs.VIDEOS) })
                VideoShelf(vm.latest, onOpen = { nav.openVideo(it) }, onMenu = onMenu, showChannel = false)
            }
        }
    }
    if (vm.shortsPreview.isNotEmpty()) {
        fullItem("shorts") {
            Column {
                SectionHeader(stringResource(R.string.channel_tab_shorts), icon = Icons.Outlined.Bolt, onAction = { vm.selectTab(ChannelTabs.SHORTS) })
                ShortsShelf(vm.shortsPreview, onOpen = { nav.open(Shorts(startId = it.id, channel = vm.handle, channelSort = "newest")) }, onMenu = onMenu)
            }
        }
    }
    // Bei wenigen Videos wäre „Beliebteste“ nur dieselbe Reihe noch einmal.
    if (vm.popular.isNotEmpty() && vm.popular.map { it.id }.toSet() != vm.latest.map { it.id }.toSet()) {
        fullItem("popular") {
            Column(Modifier.padding(bottom = 8.dp)) {
                SectionHeader(stringResource(R.string.channel_popular), onAction = {
                    vm.selectSort("popular")
                    vm.selectTab(ChannelTabs.VIDEOS)
                })
                VideoShelf(vm.popular, onOpen = { nav.openVideo(it) }, onMenu = onMenu, showChannel = false)
            }
        }
    }
}

private fun LazyGridScope.videosTab(vm: ChannelViewModel, nav: Navigator, onMenu: (PublicVideo) -> Unit) {
    fullItem("sort") { SortChips(vm.sort, vm::selectSort) }
    val pager = vm.videos
    listBody(pager, R.string.channel_no_videos)
    items(pager.items, key = { "v:" + it.id }, contentType = { "video" }) { video ->
        VideoCard(video, onClick = { nav.openVideo(video) }, onMenu = { onMenu(video) }, showChannel = false, modifier = CardSpacing)
    }
    fullItem("footer") { PagerFooter(pager) }
}

private fun LazyGridScope.shortsTab(vm: ChannelViewModel, nav: Navigator, onMenu: (PublicVideo) -> Unit) {
    fullItem("sort") { SortChips(vm.sort, vm::selectSort) }
    val pager = vm.shorts
    listBody(pager, R.string.channel_no_shorts)
    items(pager.items, key = { "s:" + it.id }, contentType = { "short" }) { video ->
        ShortCard(
            video,
            onClick = { nav.open(Shorts(startId = video.id, channel = vm.handle, channelSort = vm.sort)) },
            onMenu = { onMenu(video) },
            modifier = Modifier.padding(bottom = 8.dp),
        )
    }
    fullItem("footer") { PagerFooter(pager) }
}

/** Laden, Fehler oder „leer“ einer Reiter-Liste (solange sie keine Einträge hat). */
private fun LazyGridScope.listBody(pager: Pager<PublicVideo>, empty: Int) {
    if (pager.items.isNotEmpty()) return
    when {
        pager.error != null && !pager.loading -> fullItem("list-error") { ErrorBox(pager.error, onRetry = { pager.refresh() }, modifier = Modifier.height(320.dp)) }
        !pager.loaded || pager.loading -> fullItem("list-loading") { LoadingBox(Modifier.height(240.dp)) }
        else -> fullItem("list-empty") { EmptyBox(stringResource(empty), icon = Icons.Outlined.VideoLibrary, modifier = Modifier.height(280.dp)) }
    }
}

/** „Jetzt live“ auf der Kanalseite – antippen öffnet den Stream. */
@Composable
private fun LiveHint(stream: LiveStream, onClick: () -> Unit) {
    Card(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth().padding(top = 12.dp),
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerHigh),
    ) {
        Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
            LiveBadge()
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    stream.title.ifBlank { stringResource(R.string.channel_live_now) },
                    style = MaterialTheme.typography.titleSmall,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    pluralStringResource(R.plurals.home_live_viewers, stream.viewers.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), Format.compact(stream.viewers)),
                    style = MaterialTheme.typography.bodySmall,
                    color = MeshTubeTheme.colors.live,
                )
            }
            Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null)
        }
    }
}

/** Reiter „Über“: Beschreibung (Markdown), Links, Beitrittsdatum, Zahlen, Teilen und Handle kopieren. */
@Composable
private fun AboutTab(container: AppContainer, channel: PublicChannel) {
    val context = LocalContext.current
    Column(Modifier.fillMaxWidth().padding(bottom = 24.dp)) {
        AboutTitle(stringResource(R.string.channel_about_description))
        if (channel.description.isNotBlank()) {
            RichText(channel.description, markdown = true, style = MaterialTheme.typography.bodyMedium)
        } else {
            Text(stringResource(R.string.channel_no_description), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (channel.links.isNotEmpty()) {
            AboutTitle(stringResource(R.string.channel_links))
            channel.links.forEach { ChannelLinkRow(it) }
        }
        AboutTitle(stringResource(R.string.channel_details))
        if (channel.createdAt > 0) AboutLine(Icons.Outlined.CalendarToday, stringResource(R.string.channel_created_on, Format.date(channel.createdAt)))
        channel.subscriberCount?.let { AboutLine(Icons.Outlined.Group, Format.subscribers(it)) }
        channel.videoCount?.let { AboutLine(Icons.Outlined.VideoLibrary, Format.videos(it)) }
        val handle = fediverseHandle(container, channel)
        AboutLine(Icons.Outlined.Info, handle) { copyToClipboard(context, channel.name, handle, R.string.channel_handle_copied) }
        Spacer(Modifier.height(12.dp))
        FilledTonalButton(onClick = { shareLink(context, channelUrl(container, channel), channel.name) }, shapes = ButtonDefaults.shapes()) {
            Icon(Icons.Outlined.Share, null, Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
            Text(stringResource(R.string.channel_share))
        }
    }
}
