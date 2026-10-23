package eu.threedns.meshtube.ui.library

import android.widget.Toast
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.DeleteSweep
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.RemoveCircleOutline
import androidx.compose.material.icons.outlined.WatchLater
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.HistoryEntry
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.MenuAction
import eu.threedns.meshtube.ui.components.VideoMenuSheet
import eu.threedns.meshtube.ui.home.CenteredColumn
import eu.threedns.meshtube.ui.home.ListScaffold
import eu.threedns.meshtube.ui.home.LoginPrompt
import eu.threedns.meshtube.ui.home.readableWidth
import eu.threedns.meshtube.ui.home.videoKey
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.subscriptions.SubscriptionsManageScreen
import kotlinx.coroutines.launch
import java.time.ZoneId

/** Kennung von „Später ansehen“ als Liste (wie `list=watch-later` im Web). */
const val WATCH_LATER_LIST = "watch-later"

// ------------------------------------------------------------------------------------------------ Verlauf

class HistoryViewModel(private val container: AppContainer) : ViewModel() {
    val listState = LazyListState()
    var items by mutableStateOf<List<HistoryEntry>?>(null)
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
            runCatching { container.api.history().items }.onSuccess { items = it }.onFailure { error = it }
            refreshing = false
        }
    }

    /** Sofort weg; schlägt das Löschen fehl, kommt der Eintrag zurück. */
    fun remove(videoId: String, onError: (Throwable) -> Unit) {
        val before = items
        items = before?.filterNot { it.video.id == videoId }
        viewModelScope.launch {
            runCatching { container.api.removeFromHistory(videoId) }.onFailure {
                items = before
                onError(it)
            }
        }
    }

    fun clear(onResult: (Throwable?) -> Unit) {
        viewModelScope.launch {
            runCatching { container.api.clearHistory() }
                .onSuccess {
                    items = emptyList()
                    onResult(null)
                }
                .onFailure(onResult)
        }
    }
}

/** Wiedergabeverlauf nach Tagen; Einträge wegwischen oder über ⋮ entfernen, „Verlauf löschen“ in der Leiste. */
@Composable
fun HistoryScreen() {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val user by container.account.user.collectAsStateWithLifecycle()
    var confirmClear by remember { mutableStateOf(false) }
    var menuVideo by remember { mutableStateOf<PublicVideo?>(null) }
    val vm = if (user != null) viewModel { HistoryViewModel(container) } else null

    fun toastError(e: Throwable) = Toast.makeText(context, e.message ?: context.getString(R.string.library_remove_failed), Toast.LENGTH_SHORT).show()

    ListScaffold(
        title = stringResource(R.string.library_history),
        actions = {
            if (vm != null && !vm.items.isNullOrEmpty()) {
                IconButton(onClick = { confirmClear = true }) { Icon(Icons.Outlined.DeleteSweep, stringResource(R.string.library_history_clear)) }
            }
        },
    ) { padding ->
        if (vm == null) {
            GuestPrompt(padding, stringResource(R.string.library_history_login_title), stringResource(R.string.library_history_login_text))
            return@ListScaffold
        }
        val items = vm.items
        PullToRefreshBox(
            isRefreshing = vm.refreshing,
            onRefresh = { vm.load(pull = true) },
            modifier = Modifier.fillMaxSize().padding(top = padding.calculateTopPadding()),
        ) {
            when {
                items == null && vm.error != null -> ErrorBox(vm.error, onRetry = { vm.load() })
                items == null -> LoadingBox()
                items.isEmpty() -> EmptyBox(
                    stringResource(R.string.library_history_empty_title),
                    stringResource(R.string.library_history_empty_text),
                    icon = Icons.Outlined.History,
                )
                else -> CenteredColumn {
                    val groups = remember(items) { groupByDay(items, ZoneId.systemDefault()) { it.watchedAt } }
                    LazyColumn(
                        state = vm.listState,
                        modifier = Modifier.readableWidth(),
                        contentPadding = PaddingValues(start = 12.dp, end = 12.dp, bottom = padding.calculateBottomPadding() + 16.dp),
                    ) {
                        groups.forEach { group ->
                            item(key = "d:${group.day}", contentType = "day") {
                                Text(
                                    dayLabel(group.day),
                                    style = MaterialTheme.typography.titleMedium,
                                    modifier = Modifier.padding(start = 4.dp, top = 16.dp, bottom = 8.dp),
                                )
                            }
                            items(group.items, key = { "h:" + it.video.id }, contentType = { "video" }) { entry ->
                                DismissibleVideoRow(
                                    entry.video,
                                    onClick = { nav.openVideo(entry.video) },
                                    onRemove = { vm.remove(entry.video.id, ::toastError) },
                                    onMenu = { menuVideo = entry.video },
                                    modifier = Modifier.animateItem(),
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    menuVideo?.let { video ->
        VideoMenuSheet(
            video,
            onDismiss = { menuVideo = null },
            extra = listOf(
                MenuAction(Icons.Outlined.RemoveCircleOutline, stringResource(R.string.library_history_remove)) {
                    vm?.remove(video.id, ::toastError)
                },
            ),
        )
    }

    if (confirmClear && vm != null) {
        AlertDialog(
            onDismissRequest = { confirmClear = false },
            icon = { Icon(Icons.Outlined.DeleteSweep, null) },
            title = { Text(stringResource(R.string.library_history_clear_title)) },
            text = { Text(stringResource(R.string.library_history_clear_text)) },
            confirmButton = {
                TextButton(onClick = {
                    confirmClear = false
                    vm.clear { e ->
                        val text = if (e == null) context.getString(R.string.library_history_cleared) else e.message ?: context.getString(R.string.common_error_unknown)
                        Toast.makeText(context, text, Toast.LENGTH_SHORT).show()
                    }
                }) { Text(stringResource(R.string.common_delete)) }
            },
            dismissButton = { TextButton(onClick = { confirmClear = false }) { Text(stringResource(R.string.common_cancel)) } },
        )
    }
}

// ------------------------------------------------------------------------------------------------ Später ansehen

class WatchLaterViewModel(private val container: AppContainer) : ViewModel() {
    val listState = LazyListState()
    var items by mutableStateOf<List<PublicVideo>?>(null)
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
            runCatching { container.api.watchLater().items.map { it.asVideo } }.onSuccess { items = it }.onFailure { error = it }
            refreshing = false
        }
    }

    fun remove(video: PublicVideo, onError: (Throwable) -> Unit) {
        val before = items
        items = before?.filterNot { videoKey(it) == videoKey(video) }
        viewModelScope.launch {
            runCatching { container.api.removeWatchLater(video.id) }.onFailure {
                items = before
                onError(it)
            }
        }
    }
}

/** „Später ansehen“: Liste mit „Alle abspielen“, Einträge wegwischen oder über ⋮ entfernen. */
@Composable
fun WatchLaterScreen() {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val user by container.account.user.collectAsStateWithLifecycle()
    var menuVideo by remember { mutableStateOf<PublicVideo?>(null) }
    val vm = if (user != null) viewModel { WatchLaterViewModel(container) } else null

    fun toastError(e: Throwable) = Toast.makeText(context, e.message ?: context.getString(R.string.library_remove_failed), Toast.LENGTH_SHORT).show()

    ListScaffold(title = stringResource(R.string.library_watch_later)) { padding ->
        if (vm == null) {
            GuestPrompt(padding, stringResource(R.string.library_watch_later_login_title), stringResource(R.string.library_watch_later_login_text))
            return@ListScaffold
        }
        val items = vm.items
        PullToRefreshBox(
            isRefreshing = vm.refreshing,
            onRefresh = { vm.load(pull = true) },
            modifier = Modifier.fillMaxSize().padding(top = padding.calculateTopPadding()),
        ) {
            when {
                items == null && vm.error != null -> ErrorBox(vm.error, onRetry = { vm.load() })
                items == null -> LoadingBox()
                items.isEmpty() -> EmptyBox(stringResource(R.string.library_watch_later_empty), icon = Icons.Outlined.WatchLater)
                else -> CenteredColumn {
                    LazyColumn(
                        state = vm.listState,
                        modifier = Modifier.readableWidth(),
                        contentPadding = PaddingValues(start = 12.dp, end = 12.dp, bottom = padding.calculateBottomPadding() + 16.dp),
                    ) {
                        item("head") {
                            Row(
                                Modifier.fillMaxWidth().padding(start = 4.dp, top = 8.dp, bottom = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    pluralStringResource(R.plurals.library_video_count, items.size, items.size),
                                    style = MaterialTheme.typography.titleMedium,
                                )
                                PlayAllButton { nav.openFromList(items.first(), WATCH_LATER_LIST) }
                            }
                        }
                        items(items, key = { "w:" + videoKey(it) }, contentType = { "video" }) { video ->
                            DismissibleVideoRow(
                                video,
                                onClick = { nav.openFromList(video, WATCH_LATER_LIST) },
                                onRemove = { vm.remove(video, ::toastError) },
                                onMenu = { menuVideo = video },
                                modifier = Modifier.animateItem(),
                            )
                        }
                    }
                }
            }
        }
    }

    menuVideo?.let { video ->
        VideoMenuSheet(
            video,
            onDismiss = { menuVideo = null },
            extra = listOf(
                MenuAction(Icons.Outlined.RemoveCircleOutline, stringResource(R.string.library_watch_later_remove)) {
                    vm?.remove(video, ::toastError)
                },
            ),
        )
    }
}

/** „Alle abspielen“ (gefüllter Knopf mit ▶). */
@Composable
fun PlayAllButton(modifier: Modifier = Modifier, enabled: Boolean = true, onClick: () -> Unit) {
    Button(onClick = onClick, enabled = enabled, shapes = ButtonDefaults.shapes(), modifier = modifier) {
        Icon(Icons.Outlined.PlayArrow, null, Modifier.size(18.dp))
        Spacer(Modifier.width(6.dp))
        Text(stringResource(R.string.library_play_all))
    }
}

/** Gäste: Anmelde-Hinweis mitten auf der Seite. */
@Composable
fun GuestPrompt(padding: PaddingValues, title: String, text: String) {
    Box(
        Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(16.dp),
        contentAlignment = Alignment.Center,
    ) { LoginPrompt(title, text, Icons.Outlined.History) }
}

/** Alle Abos verwalten (Route „Subscriptions“) – die Fassung steht unter ui/subscriptions. */
@Composable
fun SubscriptionsListScreen() = SubscriptionsManageScreen()
