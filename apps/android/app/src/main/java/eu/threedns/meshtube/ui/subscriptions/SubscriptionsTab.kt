package eu.threedns.meshtube.ui.subscriptions

import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Bolt
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.Public
import androidx.compose.material.icons.outlined.Subscriptions
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.data.api.Subscription
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.VideoCard
import eu.threedns.meshtube.ui.components.VideoMenuSheet
import eu.threedns.meshtube.ui.home.CardSpacing
import eu.threedns.meshtube.ui.home.LocalGutter
import eu.threedns.meshtube.ui.home.LoginPrompt
import eu.threedns.meshtube.ui.home.SectionHeader
import eu.threedns.meshtube.ui.home.ShortsShelf
import eu.threedns.meshtube.ui.home.VideoGrid
import eu.threedns.meshtube.ui.home.bleed
import eu.threedns.meshtube.ui.home.fullItem
import eu.threedns.meshtube.ui.home.videoKey
import eu.threedns.meshtube.ui.nav.Channel
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.RemoteChannel
import eu.threedns.meshtube.ui.nav.Subscriptions
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

/**
 * Reiter „Abos“: Kanäle, Shorts und neue Videos der abonnierten Kanäle (lokal und föderiert gemischt, wie `/abos`
 * im Web). Lebt im ViewModel des Startseiten-Eintrags, damit Reiterwechsel und „Zurück“ nichts neu laden.
 */
class SubscriptionsViewModel(private val container: AppContainer) : ViewModel() {
    private val api get() = container.api

    val gridState = LazyGridState()

    var subscriptions by mutableStateOf<List<Subscription>?>(null)
        private set
    var shorts by mutableStateOf<List<PublicVideo>>(emptyList())
        private set

    /** Neue Videos (ohne Shorts – die stehen in der Reihe), null = noch nicht geladen. */
    var videos by mutableStateOf<List<PublicVideo>?>(null)
        private set
    var error by mutableStateOf<Throwable?>(null)
        private set
    var loading by mutableStateOf(false)
        private set
    var refreshing by mutableStateOf(false)
        private set

    /** Für wen zuletzt geladen wurde (anderes Konto → neu laden). */
    private var loadedFor: String? = null

    fun ensureLoaded(userId: String) {
        if (loadedFor == userId && subscriptions != null && videos != null) return
        loadedFor = userId
        subscriptions = null
        videos = null
        load()
    }

    /**
     * Alles laden. Beim Ziehen zusätzlich die föderierten Kanäle aus ihren Outboxen nachziehen lassen (dauert, weil
     * der Server jede Instanz fragt) – im Hintergrund, die Anzeige wartet nicht darauf; kam etwas Neues, folgt der
     * Feed von selbst.
     */
    fun load(pull: Boolean = false) {
        if (loading || refreshing) {
            // Ziehen während des ersten Ladens: Der laufende Vorgang IST die Aktualisierung – sein Ende nimmt den
            // Indikator wieder weg (ohne das bliebe `isRefreshing` false, während die Geste schon „lädt“ zeigt).
            if (pull) refreshing = true
            return
        }
        viewModelScope.launch {
            loading = !pull
            refreshing = pull
            error = null
            try {
                coroutineScope {
                    val subs = async { api.subscriptions() }
                    val feed = async { loadFeed() }
                    val sh = async { runCatching { api.feed("short", feed = "abos", limit = 12).items }.getOrDefault(emptyList()) }
                    // Live-Kanäle zuerst (wie die Kanalreihe im Web), sonst in der Reihenfolge des Servers (neueste Abos).
                    subscriptions = subs.await().sortedByDescending { it.channel?.live == true }
                    val (longs, remoteShorts) = feed.await()
                    videos = longs
                    shorts = zip(sh.await(), remoteShorts)
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e
            } finally {
                loading = false
                refreshing = false
            }
            if (pull) pullRemote()
        }
    }

    /** Abo-Feed: Videos für die Liste, föderierte Shorts für die Reihe (lokale Shorts kommen aus dem Shorts-Feed). */
    private suspend fun loadFeed(): Pair<List<PublicVideo>, List<PublicVideo>> {
        val all = api.subscriptionFeed().items.mapNotNull(api::decodeFeedItem)
        return all.filterNot { it.isShort }.distinctBy(::videoKey) to all.filter { it.isShort && it.remote }
    }

    /**
     * Reißverschluss statt Sortierung: Beide Quellen kommen dran, und die Reihenfolge innerhalb einer Quelle bleibt,
     * wie der Server sie gedacht hat (die lokalen Shorts sind schon nach Kanal-Vielfalt gemischt).
     */
    private fun zip(local: List<PublicVideo>, remote: List<PublicVideo>): List<PublicVideo> = buildList {
        for (i in 0 until maxOf(local.size, remote.size)) {
            local.getOrNull(i)?.let(::add)
            remote.getOrNull(i)?.let(::add)
        }
    }.distinctBy(::videoKey)

    private suspend fun pullRemote() {
        val result = runCatching { api.refreshRemoteSubscriptions() }.getOrNull() ?: return
        if (result.refreshed > 0) {
            runCatching { loadFeed() }.onSuccess { (longs, remoteShorts) ->
                videos = longs
                shorts = zip(shorts.filterNot { it.remote }, remoteShorts)
            }
        }
    }
}

/** Reiter „Abos“: Kanalreihe, neue Videos und Shorts der abonnierten Kanäle (lokal + föderiert). */
@Composable
fun SubscriptionsTab(contentPadding: PaddingValues) {
    val container = LocalContainer.current
    val user by container.account.user.collectAsStateWithLifecycle()
    val u = user
    if (u == null) {
        Box(
            Modifier
                .fillMaxSize()
                .padding(contentPadding)
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            contentAlignment = Alignment.Center,
        ) {
            LoginPrompt(
                stringResource(R.string.subs_login_title),
                stringResource(R.string.subs_login_text),
                Icons.Outlined.Subscriptions,
            )
        }
        return
    }
    val vm = viewModel { SubscriptionsViewModel(container) }
    LaunchedEffect(u.id) { vm.ensureLoaded(u.id) }
    SubscriptionsContent(vm, contentPadding)
}

@Composable
private fun SubscriptionsContent(vm: SubscriptionsViewModel, contentPadding: PaddingValues) {
    val nav = LocalNavigator.current
    val direction = LocalLayoutDirection.current
    var menuVideo by remember { mutableStateOf<PublicVideo?>(null) }
    val subs = vm.subscriptions
    val videos = vm.videos

    PullToRefreshBox(
        isRefreshing = vm.refreshing,
        onRefresh = { vm.load(pull = true) },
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
        ) {
            when {
                subs == null && vm.error != null -> fullItem("error") {
                    ErrorBox(vm.error, onRetry = { vm.load() }, modifier = Modifier.height(420.dp))
                }
                subs == null -> fullItem("loading") { LoadingBox(Modifier.height(360.dp)) }
                subs.isEmpty() -> fullItem("empty") { NoSubscriptions() }
                else -> {
                    fullItem("channels") { ChannelRow(subs) }
                    if (vm.shorts.isNotEmpty()) {
                        fullItem("shorts") {
                            Column(Modifier.padding(bottom = 16.dp)) {
                                SectionHeader(stringResource(R.string.home_shorts_from_subs), icon = Icons.Outlined.Bolt)
                                ShortsShelf(vm.shorts, onOpen = { nav.openVideo(it) })
                            }
                        }
                    }
                    // Kanäle da, Feed gescheitert: Sonst stünde nur die Kanalreihe da – ohne Meldung, ohne neuen Versuch.
                    if (videos == null && vm.error != null) {
                        fullItem("feed-error") { ErrorBox(vm.error, onRetry = { vm.load() }, modifier = Modifier.height(320.dp)) }
                    }
                    if (videos != null) {
                        if (videos.isEmpty()) {
                            fullItem("no-videos") {
                                Text(
                                    stringResource(R.string.home_empty_subscriptions),
                                    style = MaterialTheme.typography.bodyLarge,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    textAlign = TextAlign.Center,
                                    modifier = Modifier.fillMaxWidth().padding(vertical = 48.dp),
                                )
                            }
                        } else {
                            fullItem("videos-title") { SectionHeader(stringResource(R.string.subs_latest)) }
                            items(videos, key = { "v:" + videoKey(it) }, contentType = { "video" }) { video ->
                                VideoCard(
                                    video,
                                    onClick = { nav.openVideo(video) },
                                    onChannelClick = { nav.openChannel(video) },
                                    onMenu = { menuVideo = video },
                                    modifier = CardSpacing,
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    menuVideo?.let { VideoMenuSheet(it, onDismiss = { menuVideo = null }) }
}

/** Waagerechte Reihe der abonnierten Kanäle (Live-Ring), „Alle“ führt zur Verwaltung der Abos. */
@Composable
private fun ChannelRow(subs: List<Subscription>) {
    val nav = LocalNavigator.current
    val gutter = LocalGutter.current
    Column(Modifier.padding(bottom = 8.dp)) {
        SectionHeader(
            stringResource(R.string.subs_channels),
            action = stringResource(R.string.home_show_all),
            onAction = { nav.open(Subscriptions) },
        )
        LazyRow(
            Modifier.bleed(gutter),
            contentPadding = PaddingValues(horizontal = gutter),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            items(subs, key = { it.id }) { sub ->
                val channel = sub.channel
                val remote = sub.remote
                when {
                    channel != null -> ChannelBubble(channel.name, channel.avatarUrl, channel.live) { nav.open(Channel(channel.handle)) }
                    remote != null -> ChannelBubble(remote.name, remote.avatarUrl, live = false, federated = true) { nav.open(RemoteChannel(remote.id)) }
                }
            }
        }
    }
}

@Composable
private fun ChannelBubble(name: String, avatarUrl: String?, live: Boolean, federated: Boolean = false, onClick: () -> Unit) {
    Column(
        Modifier
            .width(80.dp)
            .clip(RoundedCornerShape(16.dp))
            .clickable(onClick = onClick)
            .padding(vertical = 6.dp, horizontal = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box {
            ChannelAvatar(avatarUrl, name, 60.dp, live = live)
            if (federated) {
                Icon(
                    Icons.Outlined.Public,
                    stringResource(R.string.video_federated),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.align(Alignment.BottomEnd).size(16.dp),
                )
            }
        }
        Spacer(Modifier.height(6.dp))
        Text(
            name,
            style = MaterialTheme.typography.labelMedium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center,
        )
    }
}

/** Noch keine Abos: zur Startseite (Kanäle entdecken) oder einen Fediverse-Kanal abonnieren. */
@Composable
private fun NoSubscriptions() {
    val nav = LocalNavigator.current
    val back = LocalOnBackPressedDispatcherOwner.current?.onBackPressedDispatcher
    Column(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 24.dp, vertical = 64.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(Icons.Outlined.Subscriptions, null, Modifier.size(56.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(stringResource(R.string.subs_empty_title), style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
        Text(
            stringResource(R.string.subs_empty_text),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        // „Zurück“ führt auf diesem Reiter zur Startseite (HomeScreen) – derselbe Weg wie die Geste.
        if (back != null) {
            Button(onClick = { back.onBackPressed() }, shapes = ButtonDefaults.shapes()) {
                Icon(Icons.Outlined.Home, null, Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text(stringResource(R.string.subs_to_home))
            }
        }
        OutlinedButton(onClick = { nav.open(Subscriptions) }, shapes = ButtonDefaults.shapes()) {
            Icon(Icons.Outlined.Public, null, Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
            Text(stringResource(R.string.subs_add_remote))
        }
    }
}
