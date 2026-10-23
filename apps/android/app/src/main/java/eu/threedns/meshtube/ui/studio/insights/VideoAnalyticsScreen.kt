package eu.threedns.meshtube.ui.studio.insights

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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Comment
import androidx.compose.material.icons.outlined.BarChart
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Group
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.TaskAlt
import androidx.compose.material.icons.outlined.ThumbUp
import androidx.compose.material.icons.outlined.Timer
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearWavyProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.VideoThumbnail
import eu.threedns.meshtube.ui.home.CenteredColumn
import eu.threedns.meshtube.ui.home.ListScaffold
import eu.threedns.meshtube.ui.home.isWideLayout
import eu.threedns.meshtube.ui.home.rememberToaster
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.StudioAnalytics
import eu.threedns.meshtube.ui.nav.StudioVideo
import eu.threedns.meshtube.ui.nav.StudioVideoAnalytics
import eu.threedns.meshtube.ui.nav.Watch
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

/**
 * Statistik eines Videos (`/videos/:id/analytics`): Kopf mit Vorschaubild, Titel und den Wegen zum Video und zum
 * Bearbeiten, Zeitraum, Kennzahlen und Verlauf. Das Video selbst kommt einmal über `/videos/:id` (Vorschaubild,
 * Sichtbarkeit, Status – die Statistik-Antwort hat davon nur den Titel).
 */
class VideoAnalyticsViewModel(private val container: AppContainer, private val videoId: String) : ViewModel() {
    var video by mutableStateOf<PublicVideo?>(null)
        private set
    var range by mutableStateOf(AnalyticsRangeKey.DEFAULT)
        private set
    var metric by mutableStateOf(ActivityMetric.VIEWS)
    var data by mutableStateOf<VideoAnalytics?>(null)
        private set
    private var dataRange: AnalyticsRangeKey? = null
    var loading by mutableStateOf(false)
        private set
    var refreshing by mutableStateOf(false)
        private set
    var error by mutableStateOf<Throwable?>(null)
        private set

    val listState = LazyListState()
    private val cache = HashMap<AnalyticsRangeKey, VideoAnalytics>()
    private var job: Job? = null
    private var request = 0

    init {
        load()
    }

    fun selectRange(key: AnalyticsRangeKey) {
        if (key == range) return
        range = key
        cache[key]?.let {
            data = it
            dataRange = key
        }
        load()
    }

    fun load(pull: Boolean = false) {
        job?.cancel()
        val token = ++request
        val key = range
        job = viewModelScope.launch {
            loading = true
            refreshing = pull
            error = null
            try {
                coroutineScope {
                    // Kopfdaten nur beim ersten Mal (bzw. beim Ziehen) – ein Zeitraumwechsel ändert daran nichts.
                    val head = if (video == null || pull) async { runCatching { container.api.video(videoId) }.getOrNull() } else null
                    val stats = container.api.videoAnalytics(videoId, key)
                    val fresh = head?.await()
                    if (token != request) return@coroutineScope
                    if (fresh != null) video = fresh
                    cache[key] = stats
                    data = stats
                    dataRange = key
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (token == request) {
                    error = e
                    // Chips zurück auf den Zeitraum der sichtbaren Zahlen.
                    if (data != null) dataRange?.let { range = it }
                }
            } finally {
                if (token == request) {
                    loading = false
                    refreshing = false
                }
            }
        }
    }
}

@Composable
internal fun VideoAnalyticsScreenImpl(route: StudioVideoAnalytics) {
    val container = LocalContainer.current
    val user by container.account.user.collectAsStateWithLifecycle()
    val vm = if (user != null) viewModel(key = route.videoId) { VideoAnalyticsViewModel(container, route.videoId) } else null

    ListScaffold(title = stringResource(R.string.studio_insights_video_title)) { padding ->
        if (vm == null) {
            InsightsLoginPrompt(Modifier.padding(padding))
            return@ListScaffold
        }
        val data = vm.data
        PullToRefreshBox(
            isRefreshing = vm.refreshing,
            onRefresh = { vm.load(pull = true) },
            modifier = Modifier.fillMaxSize().padding(top = padding.calculateTopPadding()),
        ) {
            when {
                data == null && vm.error != null -> ErrorBox(vm.error, onRetry = { vm.load() })
                data == null -> LoadingBox()
                else -> VideoAnalyticsList(vm, route.videoId, data, PaddingValues(bottom = padding.calculateBottomPadding() + 24.dp))
            }
        }
    }
}

@Composable
private fun VideoAnalyticsList(vm: VideoAnalyticsViewModel, videoId: String, data: VideoAnalytics, contentPadding: PaddingValues) {
    val toaster = rememberToaster()
    val error = vm.error
    if (error != null) LaunchedEffect(error) { toaster.error(error) }
    CenteredColumn {
        LazyColumn(
            state = vm.listState,
            modifier = Modifier.widthIn(max = InsightsMaxWidth).fillMaxWidth(),
            contentPadding = contentPadding,
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            item("head") { VideoHeader(vm.video, videoId, data) }
            item("range") {
                Column {
                    RangeChips(vm.range, vm::selectRange)
                    Box(Modifier.fillMaxWidth().height(10.dp).padding(horizontal = 16.dp)) {
                        if (vm.loading) LinearWavyProgressIndicator(Modifier.fillMaxWidth())
                    }
                }
            }
            item("tiles") { VideoTiles(data) }
            item("chart") { ActivityChartCard(data.activity, data.range, vm.metric, onMetric = { vm.metric = it }) }
            item("note") {
                Text(
                    stringResource(R.string.studio_insights_viewers_note),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 32.dp),
                )
            }
        }
    }
}

/** Kopf: Vorschaubild, Titel, Sichtbarkeit/Datum und die Wege zum Video, zum Bearbeiten und zur Kanalstatistik. */
@Composable
private fun VideoHeader(video: PublicVideo?, videoId: String, data: VideoAnalytics) {
    val nav = LocalNavigator.current
    val wide = isWideLayout()
    Surface(
        modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 8.dp),
        shape = RoundedCornerShape(24.dp),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
    ) {
        Column(Modifier.padding(16.dp)) {
            Row(verticalAlignment = Alignment.Top) {
                if (video != null) {
                    VideoThumbnail(video, Modifier.width(if (wide) 280.dp else 136.dp), corner = 14.dp, widthHint = if (wide) 640 else 320, showProgress = false)
                    Spacer(Modifier.width(16.dp))
                }
                Column(Modifier.weight(1f)) {
                    Text(
                        video?.title ?: data.title,
                        style = if (wide) MaterialTheme.typography.titleLarge else MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 3,
                        overflow = TextOverflow.Ellipsis,
                    )
                    val meta = video?.let { videoStatusLine(it) }
                    if (meta != null) {
                        Text(
                            meta,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(top = 4.dp),
                        )
                    }
                    if (data.isShort) ShortTag(Modifier.padding(top = 6.dp))
                }
            }
            Spacer(Modifier.height(12.dp))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                FilledTonalButton(
                    onClick = { video?.let { nav.openVideo(it) } },
                    enabled = video?.isReady == true,
                    shapes = ButtonDefaults.shapes(),
                ) {
                    Icon(Icons.Outlined.PlayArrow, null, Modifier.size(ButtonDefaults.IconSize))
                    Spacer(Modifier.width(ButtonDefaults.IconSpacing))
                    Text(stringResource(R.string.studio_insights_watch))
                }
                OutlinedButton(onClick = { nav.open(StudioVideo(videoId)) }, shapes = ButtonDefaults.shapes()) {
                    Icon(Icons.Outlined.Edit, null, Modifier.size(ButtonDefaults.IconSize))
                    Spacer(Modifier.width(ButtonDefaults.IconSpacing))
                    Text(stringResource(R.string.studio_insights_edit))
                }
                // Kommentare öffnen geht nur auf der Watch-Seite gezielt; Shorts haben dafür keinen Einstieg ohne Kommentar.
                if (video != null && video.isReady && !video.isShort) {
                    OutlinedButton(onClick = { nav.open(Watch(videoId, openComments = true)) }, shapes = ButtonDefaults.shapes()) {
                        Icon(Icons.AutoMirrored.Outlined.Comment, null, Modifier.size(ButtonDefaults.IconSize))
                        Spacer(Modifier.width(ButtonDefaults.IconSpacing))
                        Text(stringResource(R.string.studio_insights_show_comments))
                    }
                }
                if (video != null) {
                    OutlinedButton(onClick = { nav.open(StudioAnalytics(video.channel.id)) }, shapes = ButtonDefaults.shapes()) {
                        Icon(Icons.Outlined.BarChart, null, Modifier.size(ButtonDefaults.IconSize))
                        Spacer(Modifier.width(ButtonDefaults.IconSpacing))
                        Text(stringResource(R.string.studio_insights_channel_stats))
                    }
                }
            }
        }
    }
}

/** „Öffentlich · 12. Okt. 2026“ bzw. der Verarbeitungsstand, solange das Video nicht fertig ist. */
@Composable
private fun videoStatusLine(video: PublicVideo): String {
    val visibility = stringResource(
        when (video.visibility) {
            "private" -> R.string.visibility_private
            "unlisted" -> R.string.visibility_unlisted
            "circle" -> R.string.studio_insights_visibility_circle
            else -> R.string.visibility_public
        },
    )
    val state = when (video.status) {
        "ready" -> {
            val published = video.publishedAt
            if (published != null && published > System.currentTimeMillis()) {
                stringResource(R.string.studio_insights_scheduled, Format.dateTime(published))
            } else {
                Format.date(published ?: video.createdAt)
            }
        }
        "failed" -> stringResource(R.string.studio_insights_status_failed)
        else -> stringResource(R.string.studio_insights_status_processing)
    }
    return "$visibility · $state"
}

@Composable
private fun VideoTiles(data: VideoAnalytics) {
    StatGrid(
        listOf(
            StatTile(stringResource(R.string.studio_insights_tile_views), Format.compact(data.views), Icons.Outlined.Visibility),
            StatTile(stringResource(R.string.studio_insights_tile_viewers), Format.compact(data.viewers), Icons.Outlined.Group),
            StatTile(stringResource(R.string.studio_insights_tile_avg_watch), Format.duration(data.avgWatchSeconds), Icons.Outlined.Timer),
            StatTile(stringResource(R.string.studio_insights_tile_completion), InsightsFormat.percent(data.completionRate), Icons.Outlined.TaskAlt),
            StatTile(
                stringResource(R.string.studio_insights_tile_likes_dislikes),
                "${Format.compact(data.likes)} / ${Format.compact(data.dislikes)}",
                Icons.Outlined.ThumbUp,
            ),
            StatTile(stringResource(R.string.studio_insights_tile_comments), Format.compact(data.comments), Icons.Outlined.ChatBubbleOutline),
        ),
    )
}
