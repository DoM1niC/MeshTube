package eu.threedns.meshtube.ui.tag

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Bolt
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material.icons.outlined.Tag
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.LoadMoreEffect
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.Page
import eu.threedns.meshtube.ui.components.Pager
import eu.threedns.meshtube.ui.components.VideoCard
import eu.threedns.meshtube.ui.components.VideoMenuSheet
import eu.threedns.meshtube.ui.components.shareLink
import eu.threedns.meshtube.ui.home.CardSpacing
import eu.threedns.meshtube.ui.home.ListScaffold
import eu.threedns.meshtube.ui.home.PagerFooter
import eu.threedns.meshtube.ui.home.SectionHeader
import eu.threedns.meshtube.ui.home.ShortsShelf
import eu.threedns.meshtube.ui.home.VideoGrid
import eu.threedns.meshtube.ui.home.fullItem
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Tag
import kotlinx.coroutines.launch
import java.net.URLEncoder

/** Videos (blätterbar) und Shorts (erste Seite als Reihe) eines Tags. */
class TagViewModel(private val container: AppContainer, val name: String) : ViewModel() {
    private val api get() = container.api
    val gridState = LazyGridState()

    var shorts by mutableStateOf<List<PublicVideo>>(emptyList())
        private set

    val videos = Pager<PublicVideo>(viewModelScope, key = { it.id }) { next ->
        val page = api.tagVideos(name, type = "video", cursor = next?.toLongOrNull())
        Page(page.items, page.nextCursor?.toString())
    }

    init {
        refresh()
    }

    fun refresh(pull: Boolean = false) {
        videos.refresh(pull)
        viewModelScope.launch {
            runCatching { api.tagVideos(name, type = "short").items }.onSuccess { shorts = it }
        }
    }
}

/** Tag-Seite „#name“: oben die Shorts als Reihe, darunter die Videos mit Nachladen. */
@Composable
fun TagScreen(route: Tag) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val name = route.name.removePrefix("#").lowercase()
    val vm = viewModel(key = "tag:$name") { TagViewModel(container, name) }
    val pager = vm.videos
    var menuVideo by remember { mutableStateOf<PublicVideo?>(null) }
    LoadMoreEffect(vm.gridState, pager)

    ListScaffold(
        title = "#$name",
        actions = {
            IconButton(onClick = {
                shareLink(context, container.apiClient.pageUrl("/tag/" + URLEncoder.encode(name, "UTF-8").replace("+", "%20")), "#$name")
            }) { Icon(Icons.Outlined.Share, stringResource(R.string.common_share)) }
        },
    ) { padding ->
        PullToRefreshBox(
            isRefreshing = pager.refreshing,
            onRefresh = { vm.refresh(pull = true) },
            modifier = Modifier.fillMaxSize().padding(top = padding.calculateTopPadding()),
        ) {
            VideoGrid(state = vm.gridState, contentPadding = PaddingValues(bottom = padding.calculateBottomPadding())) {
                if (vm.shorts.isNotEmpty()) {
                    fullItem("shorts") {
                        Column(Modifier.padding(bottom = 16.dp)) {
                            SectionHeader(stringResource(R.string.home_shorts), icon = Icons.Outlined.Bolt)
                            ShortsShelf(vm.shorts, onOpen = { nav.openVideo(it) }, onMenu = { menuVideo = it })
                        }
                    }
                }
                val items = pager.items
                when {
                    items.isEmpty() && pager.error != null && !pager.loading -> fullItem("error") {
                        ErrorBox(pager.error, onRetry = { vm.refresh() }, modifier = Modifier.height(400.dp))
                    }
                    items.isEmpty() && !pager.loaded -> fullItem("loading") { LoadingBox(Modifier.height(320.dp)) }
                    items.isEmpty() && vm.shorts.isEmpty() -> fullItem("empty") {
                        EmptyBox(stringResource(R.string.tag_empty), icon = Icons.Outlined.Tag, modifier = Modifier.height(360.dp))
                    }
                    else -> {
                        if (items.isNotEmpty()) fullItem("videos") { SectionHeader(stringResource(R.string.tag_videos)) }
                        items(items, key = { "v:" + it.id }, contentType = { "video" }) { video ->
                            VideoCard(
                                video,
                                onClick = { nav.openVideo(video) },
                                onChannelClick = { nav.openChannel(video) },
                                onMenu = { menuVideo = video },
                                modifier = CardSpacing,
                            )
                        }
                        fullItem("footer") { PagerFooter(pager) }
                    }
                }
            }
        }
    }

    menuVideo?.let { VideoMenuSheet(it, onDismiss = { menuVideo = null }) }
}
