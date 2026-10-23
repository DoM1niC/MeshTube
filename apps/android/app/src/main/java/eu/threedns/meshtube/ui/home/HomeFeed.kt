package eu.threedns.meshtube.ui.home

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.runtime.key
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Bolt
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Public
import androidx.compose.material.icons.outlined.Sensors
import androidx.compose.material.icons.outlined.Subscriptions
import androidx.compose.material.icons.outlined.VideoLibrary
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.LoadMoreEffect
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.VideoCard
import eu.threedns.meshtube.ui.components.VideoMenuSheet
import eu.threedns.meshtube.ui.components.requireLogin
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Navigator
import eu.threedns.meshtube.ui.nav.Subscriptions
import eu.threedns.meshtube.ui.nav.Upload
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import kotlinx.coroutines.delay

/** Feed-Chips für Angemeldete, in der Reihenfolge der Anzeige. */
private val FEED_CHIPS = listOf(
    HomeFeeds.FOR_YOU to R.string.home_feed_for_you,
    HomeFeeds.NEWEST to R.string.home_feed_newest,
    HomeFeeds.SUBSCRIPTIONS to R.string.home_feed_subscriptions,
    HomeFeeds.CONTINUE to R.string.home_feed_continue,
)

/** Alle so viele Millisekunden „Jetzt live“ nachfragen, solange die Startseite zu sehen ist. */
private const val LIVE_POLL_MS = 15_000L

/**
 * Reiter „Start“: Feed (Für dich / Neueste / Abos / Weiterschauen, Kategorien-Chips), dazwischen Shorts-Reihe,
 * „Jetzt live“ und „Aus dem Fediverse“. [header] = erster Eintrag der Liste (Update-Hinweis), scrollt mit.
 * Auf dem Handy eine Spalte großer Karten, ab 600 dp ein Raster.
 */
@Composable
fun HomeFeed(contentPadding: PaddingValues, header: @Composable () -> Unit = {}) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val vm = viewModel { HomeFeedViewModel(container) }
    val user by container.account.user.collectAsStateWithLifecycle()
    val pager = vm.pager
    var menuVideo by remember { mutableStateOf<PublicVideo?>(null) }
    val direction = LocalLayoutDirection.current

    LoadMoreEffect(vm.gridState, pager)

    // „Jetzt live“ nachziehen, solange die Seite vorn ist (im Hintergrund ruht die Abfrage).
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(vm, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                delay(LIVE_POLL_MS)
                vm.refreshLive()
            }
        }
    }

    // Die Ziehen-Anzeige erscheint unter der Titelleiste, nicht dahinter.
    PullToRefreshBox(
        isRefreshing = pager.refreshing,
        onRefresh = { vm.refresh(pull = true) },
        modifier = Modifier
            .fillMaxSize()
            .padding(top = contentPadding.calculateTopPadding()),
    ) {
        VideoGrid(
            state = vm.gridState,
            contentPadding = PaddingValues(
                start = contentPadding.calculateStartPadding(direction),
                end = contentPadding.calculateEndPadding(direction),
                bottom = contentPadding.calculateBottomPadding(),
            ),
        ) { columns ->
            fullItem("header") { header() }
            fullItem("chips") { FeedChips(vm, loggedIn = user != null) }
            if (vm.live.isNotEmpty()) {
                fullItem("live") {
                    Column {
                        SectionHeader(stringResource(R.string.home_live_now), icon = Icons.Outlined.Sensors, iconTint = MeshTubeTheme.colors.live)
                        LiveShelf(vm.live, Modifier.padding(bottom = 16.dp))
                    }
                }
            }
            val items = pager.items
            when {
                items.isEmpty() && pager.error != null && !pager.loading -> fullItem("error") {
                    ErrorBox(pager.error, onRetry = { vm.refresh() }, modifier = Modifier.height(420.dp))
                }
                items.isEmpty() && !pager.loaded -> fullItem("loading") { LoadingBox(Modifier.height(360.dp)) }
                else -> {
                    val (first, second) = rowBreaks(columns, items.size)
                    videoItems(items.subList(0, first), nav) { menuVideo = it }
                    if (vm.shorts.isNotEmpty()) fullItem("shorts") { ShortsSection(vm) }
                    videoItems(items.subList(first, second), nav) { menuVideo = it }
                    if (vm.remote.isNotEmpty()) fullItem("remote") { RemoteSection(vm) }
                    videoItems(items.subList(second, items.size), nav) { menuVideo = it }
                    if (items.isEmpty() && pager.loaded && !pager.loading) fullItem("empty") { EmptyFeed(vm) }
                    fullItem("footer") { PagerFooter(pager) }
                }
            }
        }
    }

    menuVideo?.let { VideoMenuSheet(it, onDismiss = { menuVideo = null }) }
}

/** Große Videokarten; Kanalbild öffnet den Kanal, ⋮ bzw. langes Drücken das Menü. */
private fun LazyGridScope.videoItems(videos: List<PublicVideo>, nav: Navigator, onMenu: (PublicVideo) -> Unit) {
    items(videos, key = { "v:" + it.id }, contentType = { "video" }) { video ->
        VideoCard(
            video,
            onClick = { nav.openVideo(video) },
            onChannelClick = { nav.openChannel(video) },
            onMenu = { onMenu(video) },
            modifier = CardSpacing,
        )
    }
}

@Composable
private fun FeedChips(vm: HomeFeedViewModel, loggedIn: Boolean) {
    val gutter = LocalGutter.current
    // Eigener Zustand je Anmeldestand: Kommen die Chips für Angemeldete dazu (Konto lädt nach), hielte Compose die
    // Position am bisher ersten Chip „Neueste“ fest – „Für dich“ stünde dann links außerhalb.
    val chipsState = key(loggedIn) { rememberLazyListState() }
    LazyRow(
        Modifier
            .bleed(gutter)
            .padding(top = 4.dp, bottom = 12.dp),
        state = chipsState,
        contentPadding = PaddingValues(horizontal = gutter),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        // Gäste haben nur den chronologischen Feed (die anderen brauchen ein Konto).
        val feeds = if (loggedIn) FEED_CHIPS else FEED_CHIPS.filter { it.first == HomeFeeds.NEWEST }
        items(feeds, key = { "f:" + it.first }) { (key, label) ->
            FilterChip(
                selected = vm.category == null && vm.feed == key,
                onClick = { vm.select(key) },
                label = { Text(stringResource(label)) },
            )
        }
        items(vm.categories, key = { "c:" + it.slug }) { category ->
            FilterChip(
                selected = vm.category == category.slug,
                onClick = { vm.select(HomeFeeds.NEWEST, category.slug) },
                label = { Text(categoryLabel(category)) },
            )
        }
    }
}

@Composable
private fun ShortsSection(vm: HomeFeedViewModel) {
    val nav = LocalNavigator.current
    Column(Modifier.padding(bottom = 20.dp)) {
        SectionHeader(
            stringResource(if (vm.feed == HomeFeeds.SUBSCRIPTIONS) R.string.home_shorts_from_subs else R.string.home_shorts),
            icon = Icons.Outlined.Bolt,
        )
        ShortsShelf(vm.shorts, onOpen = { nav.openVideo(it) })
    }
}

@Composable
private fun RemoteSection(vm: HomeFeedViewModel) {
    val nav = LocalNavigator.current
    val longs = vm.remote.filterNot { it.isShort }
    val shorts = vm.remote.filter { it.isShort }
    Column(Modifier.padding(bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        SectionHeader(
            stringResource(if (vm.feed == HomeFeeds.SUBSCRIPTIONS) R.string.home_fediverse_subs else R.string.home_fediverse),
            icon = Icons.Outlined.Public,
        )
        if (longs.isNotEmpty()) VideoShelf(longs, onOpen = { nav.openVideo(it) })
        if (shorts.isNotEmpty()) ShortsShelf(shorts, onOpen = { nav.openVideo(it) })
    }
}

/** Leerer Feed – je nach Chip mit passendem Weg weiter (wie die Startseite im Web). */
@Composable
private fun EmptyFeed(vm: HomeFeedViewModel) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val modifier = Modifier.height(360.dp)
    when {
        vm.category != null -> EmptyBox(
            stringResource(R.string.home_empty_category),
            icon = Icons.Outlined.VideoLibrary,
            action = stringResource(R.string.home_show_all_videos) to { vm.select(HomeFeeds.NEWEST) },
            modifier = modifier,
        )
        vm.feed == HomeFeeds.CONTINUE -> EmptyBox(
            stringResource(R.string.home_empty_continue),
            stringResource(R.string.home_empty_continue_hint),
            icon = Icons.Outlined.History,
            modifier = modifier,
        )
        vm.feed == HomeFeeds.SUBSCRIPTIONS -> if (vm.remote.isEmpty()) {
            EmptyBox(
                stringResource(R.string.home_empty_subscriptions),
                icon = Icons.Outlined.Subscriptions,
                action = stringResource(R.string.home_subscribe_channels) to { nav.open(Subscriptions) },
                modifier = modifier,
            )
        }
        // „Für dich“ lässt eigene und gerade gesehene Videos aus – leer heißt hier nicht, dass es keine Videos gibt.
        vm.feed == HomeFeeds.FOR_YOU -> EmptyBox(
            stringResource(R.string.home_empty_for_you),
            stringResource(R.string.home_empty_for_you_hint),
            icon = Icons.Outlined.VideoLibrary,
            action = stringResource(R.string.home_show_all_videos) to { vm.select(HomeFeeds.NEWEST) },
            modifier = modifier,
        )
        else -> EmptyBox(
            stringResource(R.string.home_empty),
            stringResource(R.string.home_empty_hint),
            icon = Icons.Outlined.VideoLibrary,
            action = stringResource(R.string.home_upload) to { if (requireLogin(container, nav)) nav.open(Upload()) },
            modifier = modifier,
        )
    }
}
