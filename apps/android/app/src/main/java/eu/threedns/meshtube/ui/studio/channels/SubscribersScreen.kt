package eu.threedns.meshtube.ui.studio.channels

import android.content.ClipData
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material.icons.outlined.Public
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicChannel
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.LoadMoreEffect
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.Page
import eu.threedns.meshtube.ui.components.Pager
import eu.threedns.meshtube.ui.components.SettingsSegment
import eu.threedns.meshtube.ui.components.openBrowser
import eu.threedns.meshtube.ui.components.settingsItemSurface
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.home.CenteredColumn
import eu.threedns.meshtube.ui.home.ListScaffold
import eu.threedns.meshtube.ui.home.PagerFooter
import eu.threedns.meshtube.ui.home.readableWidth
import eu.threedns.meshtube.ui.home.rememberToaster
import eu.threedns.meshtube.ui.nav.Channel
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Abonnenten der eigenen Kanäle: lokale Abos und föderierte Follower in EINER Liste (der Server mischt und sortiert,
 * neueste zuerst). Suche und Kanalfilter rechnet ebenfalls der Server – sonst stimmte die Zählung über mehrere Seiten nicht.
 */
class SubscribersViewModel(private val container: AppContainer, initialChannel: String?) : ViewModel() {
    var query by mutableStateOf("")
        private set

    /** null = alle Kanäle. */
    var channelId by mutableStateOf(initialChannel)
        private set
    var channels by mutableStateOf<List<PublicChannel>>(emptyList())
        private set
    var total by mutableLongStateOf(0L)
        private set

    val pager = Pager(viewModelScope, key = StudioSubscriber::id) { next ->
        val page = container.api.studioSubscribers(query.trim(), channelId, next?.toLongOrNull())
        total = page.total
        Page(page.items, page.nextCursor?.toString())
    }
    private var searchJob: Job? = null

    init {
        pager.refresh()
        viewModelScope.launch {
            runCatching { container.api.myChannels() }.onSuccess { channels = it }
        }
    }

    fun onQuery(value: String) {
        query = value.take(100)
        searchJob?.cancel()
        searchJob = viewModelScope.launch {
            delay(250)
            pager.refresh()
        }
    }

    fun selectChannel(id: String?) {
        if (id == channelId) return
        channelId = id
        pager.refresh()
    }
}

@Composable
internal fun SubscribersScreen(channelId: String?) {
    val container = LocalContainer.current
    val user by container.account.user.collectAsStateWithLifecycle()
    val vm = viewModel { SubscribersViewModel(container, channelId) }
    val pager = vm.pager
    val listState = rememberLazyListState()
    LoadMoreEffect(listState, pager)

    ListScaffold(title = stringResource(R.string.studio_subscribers)) { padding ->
        if (user == null) {
            Box(Modifier.padding(padding)) { StudioSignInBox() }
            return@ListScaffold
        }
        Column(Modifier.fillMaxSize().padding(top = padding.calculateTopPadding())) {
            CenteredColumn(Modifier.weight(1f)) {
                Column(Modifier.readableWidth()) {
                    Filters(vm)
                    PullToRefreshBox(
                        isRefreshing = pager.refreshing,
                        onRefresh = { pager.refresh(pull = true) },
                        modifier = Modifier.fillMaxSize(),
                    ) {
                        when {
                            !pager.loaded && pager.error != null -> ErrorBox(pager.error, onRetry = { pager.refresh() })
                            !pager.loaded -> LoadingBox()
                            pager.items.isEmpty() -> EmptyBox(
                                stringResource(R.string.studio_channels_subs_none),
                                stringResource(R.string.studio_channels_subs_none_text),
                                icon = Icons.Outlined.Groups,
                            )
                            else -> LazyColumn(
                                Modifier.fillMaxSize(),
                                state = listState,
                                contentPadding = PaddingValues(bottom = padding.calculateBottomPadding() + 16.dp),
                            ) {
                                item(key = "count") {
                                    Text(
                                        pluralStringResource(R.plurals.studio_channels_subs_count, vm.total.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), vm.total),
                                        style = MaterialTheme.typography.labelLarge,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.padding(start = 32.dp, end = 32.dp, top = 4.dp, bottom = 8.dp),
                                    )
                                }
                                val items = pager.items
                                itemsIndexed(items, key = { _, s -> s.id }) { index, sub ->
                                    SettingsSegment(index, items.size) { SubscriberRow(sub) }
                                }
                                item(key = "footer") { PagerFooter(pager) }
                                item(key = "privacy") {
                                    val instance = container.account.config.collectAsStateWithLifecycle().value?.instanceName.orEmpty()
                                    Text(
                                        stringResource(R.string.studio_channels_subs_privacy, instance),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.padding(horizontal = 32.dp, vertical = 16.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/** Suche und – bei mehreren Kanälen – Kanalfilter als Chips. */
@Composable
private fun Filters(vm: SubscribersViewModel) {
    OutlinedTextField(
        value = vm.query,
        onValueChange = vm::onQuery,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).tvDpadExit(),
        singleLine = true,
        leadingIcon = { Icon(Icons.Outlined.Search, null) },
        trailingIcon = {
            if (vm.query.isNotEmpty()) {
                IconButton(onClick = { vm.onQuery("") }) { Icon(Icons.Outlined.Close, stringResource(R.string.studio_channels_clear)) }
            }
        },
        placeholder = { Text(stringResource(R.string.studio_channels_subs_search), maxLines = 1, overflow = TextOverflow.Ellipsis) },
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search, autoCorrectEnabled = false).tvSafe(),
    )
    // Der vorbelegte Kanal (Route) soll auch sichtbar sein, wenn die Liste der eigenen Kanäle noch lädt.
    if (vm.channels.size > 1) {
        LazyRow(
            contentPadding = PaddingValues(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.padding(bottom = 8.dp),
        ) {
            item(key = "all") {
                FilterChip(
                    selected = vm.channelId == null,
                    onClick = { vm.selectChannel(null) },
                    label = { Text(stringResource(R.string.studio_channels_all_channels)) },
                )
            }
            items(vm.channels, key = { it.id }) { channel ->
                FilterChip(
                    selected = vm.channelId == channel.id,
                    onClick = { vm.selectChannel(channel.id) },
                    label = { Text(channel.name, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                    leadingIcon = { ChannelAvatar(channel.avatarUrl, channel.name, 20.dp) },
                )
            }
        }
    }
}

/**
 * Ein Abonnent: lokal → seine Kanalseite in der App, föderiert → sein Profil auf der fremden Instanz im Browser.
 * Das Kopier-Symbol legt die Profil-URL in die Zwischenablage (lokal absolut, damit sie außerhalb funktioniert).
 */
@Composable
private fun SubscriberRow(sub: StudioSubscriber) {
    val nav = LocalNavigator.current
    val container = LocalContainer.current
    val context = LocalContext.current
    val clipboard = LocalClipboard.current
    val toaster = rememberToaster()
    val scope = rememberCoroutineScope()
    val profile = sub.profileUrl
    val absolute = profile?.let { if (sub.remote) it else container.apiClient.pageUrl(it) }
    val open: (() -> Unit)? = when {
        profile == null -> null
        sub.remote -> ({ openBrowser(context, profile) })
        else -> sub.handle?.removePrefix("@")?.let { handle -> { nav.open(Channel(handle)) } }
    }
    Row(
        settingsItemSurface()
            .then(if (open != null) Modifier.clickable(onClick = open) else Modifier)
            .padding(start = 16.dp, end = 4.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ChannelAvatar(sub.avatarUrl, sub.name, 44.dp)
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(sub.name, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                if (sub.remote) {
                    Spacer(Modifier.width(6.dp))
                    Icon(Icons.Outlined.Public, stringResource(R.string.studio_channels_subs_federated), Modifier.size(16.dp), tint = MaterialTheme.colorScheme.primary)
                }
            }
            sub.handle?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Text(
                stringResource(R.string.studio_channels_subs_to, sub.channel.name) + " · " + Format.date(sub.subscribedAt),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (sub.remote && profile != null) {
            Icon(Icons.AutoMirrored.Outlined.OpenInNew, null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (absolute != null) {
            IconButton(onClick = {
                scope.launch {
                    clipboard.setClipEntry(ClipEntry(ClipData.newPlainText(sub.name, absolute)))
                    toaster.show(R.string.studio_channels_subs_copied)
                }
            }) { Icon(Icons.Outlined.ContentCopy, stringResource(R.string.studio_channels_subs_copy)) }
        }
    }
}
