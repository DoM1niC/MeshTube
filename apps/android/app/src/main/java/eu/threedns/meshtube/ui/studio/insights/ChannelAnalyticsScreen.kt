package eu.threedns.meshtube.ui.studio.insights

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
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Comment
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.BarChart
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.Group
import androidx.compose.material.icons.outlined.Insights
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.Sensors
import androidx.compose.material.icons.outlined.ThumbUp
import androidx.compose.material.icons.outlined.VideoLibrary
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearWavyProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import coil3.compose.AsyncImage
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicChannel
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.LiveBadge
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.openInstancePage
import eu.threedns.meshtube.ui.components.resolveUrl
import eu.threedns.meshtube.ui.components.thumbVariant
import eu.threedns.meshtube.ui.home.CenteredColumn
import eu.threedns.meshtube.ui.home.ListScaffold
import eu.threedns.meshtube.ui.home.LoginPrompt
import eu.threedns.meshtube.ui.home.rememberToaster
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Shorts
import eu.threedns.meshtube.ui.nav.StudioAnalytics
import eu.threedns.meshtube.ui.nav.StudioChannel
import eu.threedns.meshtube.ui.nav.StudioComments
import eu.threedns.meshtube.ui.nav.StudioVideoAnalytics
import eu.threedns.meshtube.ui.nav.Watch
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import eu.threedns.meshtube.ui.upload.ChannelPicker
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** Breite, bis zu der die Statistik mitwächst – darüber stünden Kacheln und Diagramm verloren auf einem Fernseher. */
internal val InsightsMaxWidth = 1100.dp

/**
 * Kanalstatistik wie /studio/analytics im Web: eigene Kanäle zur Auswahl, Zeitraum, Kennzahlen, Verlauf, Top-Inhalte
 * und – falls eingerichtet – der Livestream. Die Antworten je Kanal und Zeitraum bleiben im Speicher: Zwischen den
 * Chips hin- und herzuschalten zeigt den letzten Stand sofort und lädt nur im Hintergrund nach.
 */
class ChannelAnalyticsViewModel(private val container: AppContainer, initialChannelId: String?) : ViewModel() {
    var channels by mutableStateOf<List<PublicChannel>?>(null)
        private set
    var channelId by mutableStateOf(initialChannelId)
        private set
    var range by mutableStateOf(AnalyticsRangeKey.DEFAULT)
        private set
    var metric by mutableStateOf(ActivityMetric.VIEWS)

    /** Angezeigte Statistik; gehört immer zu [dataChannelId] (beim Kanalwechsel bleibt nichts Fremdes stehen). */
    var data by mutableStateOf<ChannelAnalytics?>(null)
        private set
    private var dataChannelId: String? = null
    private var dataRange: AnalyticsRangeKey? = null
    var loading by mutableStateOf(false)
        private set
    var refreshing by mutableStateOf(false)
        private set
    var error by mutableStateOf<Throwable?>(null)
        private set

    val listState = LazyListState()
    private val cache = HashMap<Pair<String, AnalyticsRangeKey>, ChannelAnalytics>()
    private var job: Job? = null

    // Zähler statt Job-Vergleich: Ein abgebrochener Aufruf räumt sonst in seinem finally den Ladezustand des neuen ab.
    private var request = 0

    init {
        loadChannels()
    }

    fun loadChannels(pull: Boolean = false) {
        job?.cancel()
        val token = ++request
        job = viewModelScope.launch {
            loading = !pull
            refreshing = pull
            error = null
            try {
                val list = container.api.myChannels()
                channels = list
                // Vorgabe aus der Route nur, wenn es wirklich ein eigener Kanal ist – sonst der erste.
                if (list.none { it.id == channelId }) channelId = list.firstOrNull()?.id
                if (channelId != null) fetch(token, pull) else {
                    loading = false
                    refreshing = false
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (token == request) {
                    error = e
                    loading = false
                    refreshing = false
                }
            }
        }
    }

    fun selectChannel(id: String) {
        if (id == channelId) return
        channelId = id
        load()
    }

    fun selectRange(key: AnalyticsRangeKey) {
        if (key == range) return
        range = key
        load()
    }

    /** Neu laden (Pull-to-Refresh, „Erneut versuchen“); ohne Kanalliste zuerst die. */
    fun refresh(pull: Boolean = false) {
        if (channels == null) loadChannels(pull) else load(pull)
    }

    private fun load(pull: Boolean = false) {
        val id = channelId ?: return
        job?.cancel()
        val token = ++request
        val cached = cache[id to range]
        if (cached != null) {
            data = cached
            dataChannelId = id
            dataRange = range
        } else if (dataChannelId != id) {
            data = null
        }
        job = viewModelScope.launch {
            loading = true
            refreshing = pull
            error = null
            try {
                fetch(token, pull)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (token == request) {
                    error = e
                    loading = false
                    refreshing = false
                    // Die Chips zeigen wieder den Zeitraum der sichtbaren Zahlen – sonst stünde „12 Monate“ über 28 Tagen.
                    if (data != null && dataChannelId == id) dataRange?.let { range = it }
                }
            }
        }
    }

    private suspend fun fetch(token: Int, pull: Boolean) {
        val id = channelId ?: return
        val key = range
        loading = true
        refreshing = pull
        val result = container.api.channelAnalytics(id, key)
        if (token != request) return
        cache[id to key] = result
        data = result
        dataChannelId = id
        dataRange = key
        loading = false
        refreshing = false
    }
}

@Composable
internal fun ChannelAnalyticsScreenImpl(route: StudioAnalytics) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val user by container.account.user.collectAsStateWithLifecycle()
    val vm = if (user != null) viewModel { ChannelAnalyticsViewModel(container, route.channelId) } else null

    ListScaffold(
        title = stringResource(R.string.studio_insights_channel_title),
        actions = {
            val id = vm?.channelId
            if (id != null) {
                IconButton(onClick = { nav.open(StudioComments(id)) }) {
                    Icon(Icons.AutoMirrored.Outlined.Comment, stringResource(R.string.studio_insights_to_comments))
                }
            }
        },
    ) { padding ->
        if (vm == null) {
            InsightsLoginPrompt(Modifier.padding(padding))
            return@ListScaffold
        }
        val channels = vm.channels
        val data = vm.data
        PullToRefreshBox(
            isRefreshing = vm.refreshing,
            onRefresh = { vm.refresh(pull = true) },
            modifier = Modifier.fillMaxSize().padding(top = padding.calculateTopPadding()),
        ) {
            when {
                channels == null && vm.error != null -> ErrorBox(vm.error, onRetry = { vm.refresh() })
                channels == null -> LoadingBox()
                channels.isEmpty() -> EmptyBox(
                    stringResource(R.string.studio_insights_no_channel),
                    stringResource(R.string.studio_insights_no_channel_text),
                    icon = Icons.Outlined.VideoLibrary,
                    action = stringResource(R.string.studio_insights_create_channel) to { nav.open(StudioChannel()) },
                )
                data == null && vm.error != null -> ErrorBox(vm.error, onRetry = { vm.refresh() })
                else -> ChannelAnalyticsList(vm, channels, data, PaddingValues(bottom = padding.calculateBottomPadding() + 24.dp))
            }
        }
    }
}

@Composable
private fun ChannelAnalyticsList(vm: ChannelAnalyticsViewModel, channels: List<PublicChannel>, data: ChannelAnalytics?, contentPadding: PaddingValues) {
    val nav = LocalNavigator.current
    val toaster = rememberToaster()
    // Ein Fehler beim Umschalten (Daten des vorigen Zeitraums stehen noch da) als kurze Meldung statt Fehlerseite.
    val error = vm.error
    if (error != null && data != null) {
        LaunchedEffect(error) { toaster.error(error) }
    }
    CenteredColumn {
        LazyColumn(
            state = vm.listState,
            modifier = Modifier.widthIn(max = InsightsMaxWidth).fillMaxWidth(),
            contentPadding = contentPadding,
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            if (channels.size > 1) {
                item("channel") {
                    Box(Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp)) {
                        ChannelPicker(channels, vm.channelId, onSelect = vm::selectChannel)
                    }
                }
            }
            item("range") {
                Column {
                    RangeChips(vm.range, vm::selectRange, Modifier.padding(top = if (channels.size > 1) 0.dp else 8.dp))
                    // Fester Platz für die Ladeanzeige, damit beim Umschalten nichts springt.
                    Box(Modifier.fillMaxWidth().height(10.dp).padding(horizontal = 16.dp)) {
                        if (vm.loading && data != null) LinearWavyProgressIndicator(Modifier.fillMaxWidth())
                    }
                }
            }
            if (data == null) {
                item("placeholder") { StatGridPlaceholder(6) }
                item("loading") { LoadingBox(Modifier.height(240.dp)) }
                return@LazyColumn
            }
            item("tiles") { ChannelTiles(data.totals) }
            item("chart") {
                ActivityChartCard(data.activity, data.range, vm.metric, onMetric = { vm.metric = it })
            }
            item("top") {
                TopContentCard(data.topVideos, onOpenStats = { nav.open(StudioVideoAnalytics(it.id)) }, onPlay = { video ->
                    nav.open(if (video.isShort) Shorts(startId = video.id) else Watch(video.id))
                })
            }
            val live = data.livestream
            if (live != null) item("live") { LivestreamCard(live, vm.channelId) }
        }
    }
}

@Composable
private fun ChannelTiles(totals: ChannelTotals) {
    StatGrid(
        listOf(
            StatTile(stringResource(R.string.studio_insights_tile_views), Format.compact(totals.views), Icons.Outlined.Visibility),
            StatTile(stringResource(R.string.studio_insights_tile_watch_hours), InsightsFormat.decimal(totals.watchHours), Icons.Outlined.Schedule),
            StatTile(stringResource(R.string.studio_insights_tile_subscribers), Format.compact(totals.subscribers), Icons.Outlined.Group),
            StatTile(stringResource(R.string.studio_insights_tile_likes), Format.compact(totals.likes), Icons.Outlined.ThumbUp),
            StatTile(stringResource(R.string.studio_insights_tile_comments), Format.compact(totals.comments), Icons.Outlined.ChatBubbleOutline),
            StatTile(
                stringResource(R.string.studio_insights_tile_videos_shorts),
                "${Format.compact(totals.videos)} / ${Format.compact(totals.shorts)}",
                Icons.Outlined.VideoLibrary,
            ),
        ),
    )
}

/** Top-Inhalte nach Aufrufen: Antippen öffnet die Statistik des Videos, ▶ das Video selbst. */
@Composable
private fun TopContentCard(videos: List<TopVideo>, onOpenStats: (TopVideo) -> Unit, onPlay: (TopVideo) -> Unit) {
    InsightsCard(title = stringResource(R.string.studio_insights_top_content), icon = Icons.Outlined.Insights, contentPadding = 8.dp) {
        if (videos.isEmpty()) {
            Text(
                stringResource(R.string.studio_insights_no_content),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.fillMaxWidth().padding(vertical = 24.dp, horizontal = 12.dp),
            )
            return@InsightsCard
        }
        videos.forEachIndexed { index, video ->
            if (index > 0) HorizontalDivider(Modifier.padding(horizontal = 12.dp), color = MaterialTheme.colorScheme.outlineVariant)
            TopVideoRow(index + 1, video, onClick = { onOpenStats(video) }, onPlay = { onPlay(video) })
        }
    }
}

@Composable
private fun TopVideoRow(rank: Int, video: TopVideo, onClick: () -> Unit, onPlay: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            rank.toString(),
            style = MaterialTheme.typography.titleSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.width(22.dp),
        )
        Box(
            Modifier
                .width(96.dp)
                .aspectRatio(16f / 9f)
                .clip(RoundedCornerShape(10.dp))
                .background(MeshTubeTheme.colors.placeholder),
        ) {
            AsyncImage(
                thumbVariant(resolveUrl(video.thumbnailUrl), 320),
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
        }
        Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
            Text(video.title, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(top = 2.dp)) {
                Text(
                    Format.views(video.views),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (video.isShort) {
                    Spacer(Modifier.width(8.dp))
                    ShortTag()
                }
            }
        }
        IconButton(onClick = onPlay) {
            Icon(Icons.Outlined.PlayArrow, stringResource(R.string.studio_insights_play_video, video.title))
        }
    }
}

/** Livestream: Status, Chat-Nachrichten, letzter Stream und die Chat-Aktivität der letzten 28 Tage (immer tageweise). */
@Composable
private fun LivestreamCard(live: LivestreamActivity, channelId: String?) {
    val container = LocalContainer.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    InsightsCard(
        title = stringResource(R.string.studio_insights_livestream),
        icon = Icons.Outlined.Sensors,
        trailing = if (live.isLive) ({ LiveBadge() }) else null,
    ) {
        val last = live.lastEndedAt ?: live.lastStartedAt
        StatGrid(
            listOf(
                StatTile(
                    stringResource(R.string.studio_insights_live_status),
                    stringResource(if (live.isLive) R.string.studio_insights_live_now else R.string.studio_insights_live_offline),
                ),
                StatTile(stringResource(R.string.studio_insights_chat_messages), Format.compact(live.totalMessages)),
                StatTile(
                    stringResource(R.string.studio_insights_last_stream),
                    if (live.lastStartedAt != null && last != null) Format.relative(last) else "–",
                ),
            ),
            horizontalPadding = 0.dp,
        )
        Spacer(Modifier.height(16.dp))
        Text(
            stringResource(R.string.studio_insights_chat_activity),
            style = MaterialTheme.typography.titleSmall,
            modifier = Modifier.padding(horizontal = 4.dp),
        )
        Spacer(Modifier.height(8.dp))
        AnalyticsChart(
            points = live.chatActivity.map { ChartPoint(it.day, it.count.toDouble()) },
            bucket = AnalyticsBucket.DAY,
            metricLabel = stringResource(R.string.studio_insights_chat_messages),
            formatValue = messagesValue(),
            emptyText = stringResource(R.string.studio_insights_no_chat_activity),
            height = 180.dp,
        )
        if (channelId != null) {
            // Das Live-Dashboard bleibt im Browser (WHIP-Senden, Schlüssel, Chat-Moderation) – hier nur der Weg dorthin.
            TextButton(
                onClick = { openInstancePage(container, context, scope, "/studio/live/$channelId") },
                modifier = Modifier.padding(top = 8.dp),
            ) {
                Icon(Icons.AutoMirrored.Outlined.OpenInNew, null, Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text(stringResource(R.string.studio_insights_open_live_dashboard))
            }
        }
    }
}

/** Gäste: Statistik und Kommentare gibt es nur mit Konto. */
@Composable
internal fun InsightsLoginPrompt(modifier: Modifier = Modifier) {
    Box(
        modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        contentAlignment = Alignment.Center,
    ) {
        LoginPrompt(stringResource(R.string.studio_insights_login_title), stringResource(R.string.studio_insights_login_text), Icons.Outlined.BarChart)
    }
}
