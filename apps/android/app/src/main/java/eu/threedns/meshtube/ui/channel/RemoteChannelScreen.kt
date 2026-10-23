package eu.threedns.meshtube.ui.channel

import android.widget.Toast
import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Public
import androidx.compose.material.icons.outlined.VideoLibrary
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.data.api.RemoteChannel as RemoteChannelData
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.LoadMoreEffect
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.Page
import eu.threedns.meshtube.ui.components.Pager
import eu.threedns.meshtube.ui.components.RichText
import eu.threedns.meshtube.ui.components.ShortCard
import eu.threedns.meshtube.ui.components.VideoCard
import eu.threedns.meshtube.ui.components.VideoMenuSheet
import eu.threedns.meshtube.ui.components.openBrowser
import eu.threedns.meshtube.ui.components.requireLogin
import eu.threedns.meshtube.ui.home.CardSpacing
import eu.threedns.meshtube.ui.home.ListScaffold
import eu.threedns.meshtube.ui.home.PagerFooter
import eu.threedns.meshtube.ui.home.VideoGrid
import eu.threedns.meshtube.ui.home.fullItem
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.RemoteChannel
import kotlinx.coroutines.launch

private const val REMOTE_VIDEOS = 0
private const val REMOTE_SHORTS = 1
private const val REMOTE_ABOUT = 2

private val REMOTE_TABS = listOf(R.string.channel_tab_videos, R.string.channel_tab_shorts, R.string.channel_tab_about)

/** Föderierter Kanal (PeerTube o. Ä.): Kopf, Folgen, Videos/Shorts mit Nachladen. */
class RemoteChannelViewModel(private val container: AppContainer, val id: String) : ViewModel() {
    private val api get() = container.api
    val gridState = LazyGridState()

    var channel by mutableStateOf<RemoteChannelData?>(null)
        private set
    var error by mutableStateOf<Throwable?>(null)
        private set
    var refreshing by mutableStateOf(false)
        private set
    var busy by mutableStateOf(false)
        private set
    var tab by mutableIntStateOf(REMOTE_VIDEOS)
        private set

    val videos = createPager("video")
    val shorts = createPager("short")
    private var shortsStarted = false

    init {
        load()
        videos.refresh()
    }

    private fun createPager(type: String) = Pager<PublicVideo>(viewModelScope, key = { it.id }) { next ->
        val page = api.remoteChannelVideos(id, type = type, cursor = next?.toLongOrNull())
        Page(page.items.map { it.toPublic() }, page.nextCursor?.toString())
    }

    fun load(pull: Boolean = false) {
        viewModelScope.launch {
            refreshing = pull
            error = null
            runCatching { api.remoteChannel(id) }.onSuccess { channel = it }.onFailure { error = it }
            refreshing = false
            if (pull) {
                videos.refresh()
                if (shortsStarted) shorts.refresh()
            }
        }
    }

    fun selectTab(index: Int) {
        tab = index
        if (index == REMOTE_SHORTS && !shortsStarted) {
            shortsStarted = true
            shorts.refresh()
        }
    }

    /** Folgen bzw. entfolgen. Folgen über die Actor-Adresse – kein WebFinger-Umweg (wie im Web). */
    fun toggleFollow(onError: (Throwable) -> Unit) {
        val c = channel ?: return
        if (busy) return
        busy = true
        viewModelScope.launch {
            runCatching {
                if (c.isFollowing) api.unsubscribeRemote(c.id) else api.subscribeRemote(c.uri.ifBlank { c.handle })
            }.onSuccess {
                channel = c.copy(isFollowing = !c.isFollowing)
            }.onFailure(onError)
            busy = false
        }
    }
}

/** Föderierter Kanal: Kopf mit Fediverse-Kennzeichen, Folgen/Entfolgen, Ursprungsseite; Reiter Videos/Shorts/Über. */
@Composable
fun RemoteChannelScreen(route: RemoteChannel) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val vm = viewModel(key = "remote-channel:${route.id}") { RemoteChannelViewModel(container, route.id) }
    val channel = vm.channel
    var menuVideo by remember { mutableStateOf<PublicVideo?>(null) }
    val pager = if (vm.tab == REMOTE_SHORTS) vm.shorts else vm.videos
    LoadMoreEffect(vm.gridState, pager)

    ListScaffold(title = channel?.name ?: stringResource(R.string.channel_remote)) { padding ->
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
                    minColumnWidth = if (vm.tab == REMOTE_SHORTS) 160.dp else 320.dp,
                    phoneColumns = if (vm.tab == REMOTE_SHORTS) 3 else 1,
                ) {
                    if (channel.bannerUrl != null) fullItem("banner") { ChannelBanner(channel.bannerUrl, Modifier.padding(top = 4.dp)) }
                    fullItem("info") {
                        RemoteInfo(
                            channel,
                            busy = vm.busy,
                            onFollow = {
                                if (requireLogin(container, nav)) {
                                    vm.toggleFollow { e ->
                                        Toast.makeText(context, e.message ?: context.getString(R.string.common_error_unknown), Toast.LENGTH_SHORT).show()
                                    }
                                }
                            },
                        )
                    }
                    fullItem("tabs") { ChannelTabRow(vm.tab, REMOTE_TABS, vm::selectTab) }
                    if (vm.tab == REMOTE_ABOUT) {
                        fullItem("about") { RemoteAbout(channel) }
                    } else {
                        if (pager.items.isEmpty()) {
                            fullItem("state") {
                                when {
                                    pager.error != null && !pager.loading -> ErrorBox(pager.error, onRetry = { pager.refresh() }, modifier = Modifier.height(320.dp))
                                    !pager.loaded || pager.loading -> LoadingBox(Modifier.height(240.dp))
                                    else -> EmptyBox(
                                        stringResource(if (vm.tab == REMOTE_SHORTS) R.string.channel_no_shorts else R.string.channel_no_videos),
                                        icon = Icons.Outlined.VideoLibrary,
                                        modifier = Modifier.height(280.dp),
                                    )
                                }
                            }
                        }
                        if (vm.tab == REMOTE_SHORTS) {
                            items(pager.items, key = { "s:" + it.id }, contentType = { "short" }) { video ->
                                ShortCard(video, onClick = { nav.openVideo(video) }, onMenu = { menuVideo = video }, modifier = Modifier.padding(top = 8.dp))
                            }
                        } else {
                            items(pager.items, key = { "v:" + it.id }, contentType = { "video" }) { video ->
                                VideoCard(
                                    video,
                                    onClick = { nav.openVideo(video) },
                                    onMenu = { menuVideo = video },
                                    showChannel = false,
                                    modifier = Modifier.padding(top = 12.dp).then(CardSpacing),
                                )
                            }
                        }
                        fullItem("footer") { PagerFooter(pager) }
                    }
                }
            }
        }
    }

    menuVideo?.let { VideoMenuSheet(it, onDismiss = { menuVideo = null }) }
}

@Composable
private fun RemoteInfo(channel: RemoteChannelData, busy: Boolean, onFollow: () -> Unit) {
    val context = LocalContext.current
    Column(Modifier.fillMaxWidth().padding(top = 16.dp, bottom = 8.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            ChannelAvatar(channel.avatarUrl, channel.name, 80.dp)
            Spacer(Modifier.width(16.dp))
            Column(Modifier.weight(1f)) {
                Text(channel.name, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text("@${channel.handle}", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                channel.videoCount?.let { Text(Format.videos(it), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            AssistChip(
                onClick = { copyToClipboard(context, channel.name, "@${channel.handle}", R.string.channel_handle_copied) },
                label = { Text(stringResource(R.string.channel_federated)) },
                leadingIcon = { Icon(Icons.Outlined.Public, null, Modifier.size(18.dp)) },
                trailingIcon = { Icon(Icons.Outlined.ContentCopy, stringResource(R.string.channel_copy_handle), Modifier.size(16.dp)) },
            )
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            if (channel.isFollowing) {
                FilledTonalButton(onClick = onFollow, enabled = !busy, shapes = ButtonDefaults.shapes()) { Text(stringResource(R.string.subscribe_unsubscribe)) }
            } else {
                Button(onClick = onFollow, enabled = !busy, shapes = ButtonDefaults.shapes()) { Text(stringResource(R.string.subscribe)) }
            }
            if (channel.uri.isNotBlank()) {
                OutlinedButton(onClick = { openBrowser(context, channel.uri) }, shapes = ButtonDefaults.shapes()) {
                    Icon(Icons.AutoMirrored.Outlined.OpenInNew, null, Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(
                        if (channel.domain.isNullOrBlank()) stringResource(R.string.channel_view_origin_plain)
                        else stringResource(R.string.channel_view_origin, channel.domain),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

@Composable
private fun RemoteAbout(channel: RemoteChannelData) {
    Column(Modifier.fillMaxWidth().padding(bottom = 24.dp)) {
        AboutTitle(stringResource(R.string.channel_about_description))
        if (channel.description.isNotBlank()) {
            RichText(channel.description, markdown = true, style = MaterialTheme.typography.bodyMedium)
        } else {
            Text(stringResource(R.string.channel_no_description), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
