package eu.threedns.meshtube.ui.settings

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.BlockChannelBody
import eu.threedns.meshtube.data.api.BlockedChannel
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.settingsItemSurface
import eu.threedns.meshtube.ui.components.SettingsSegment
import eu.threedns.meshtube.ui.nav.Channel
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.RemoteChannel
import kotlinx.coroutines.launch

class BlockedChannelsViewModel(private val container: AppContainer) : ViewModel() {
    var items by mutableStateOf<List<BlockedChannel>?>(null)
        private set
    var error by mutableStateOf<Throwable?>(null)
        private set
    var busy by mutableStateOf<String?>(null)
        private set

    init {
        load()
    }

    fun load() {
        error = null
        viewModelScope.launch {
            runCatching { container.api.blockedChannels() }.onSuccess { items = it }.onFailure { error = it }
        }
    }

    /** Freigeben; der Server antwortet mit der neuen Liste. [onError] bekommt den Fehlertext. */
    fun unblock(channel: BlockedChannel, onError: (String) -> Unit) {
        busy = channel.id
        viewModelScope.launch {
            val body = if (channel.kind == "remote") BlockChannelBody(remoteActorId = channel.id) else BlockChannelBody(channelId = channel.id)
            runCatching { container.api.unblockChannel(body) }
                .onSuccess { items = it }
                .onFailure { onError(errorMessage(it)) }
            busy = null
        }
    }
}

/** Blockierte Kanäle (lokal und föderiert): Antippen öffnet den Kanal, „Freigeben“ hebt die Sperre auf. */
@Composable
fun BlockedChannelsScreen() {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val vm = viewModel { BlockedChannelsViewModel(container) }
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    Scaffold(
        topBar = {
            TopAppBar(
                navigationIcon = { IconButton(onClick = nav::back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back)) } },
                title = { Text(stringResource(R.string.settings_blocked_channels)) },
            )
        },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        val items = vm.items
        val error = vm.error
        Box(Modifier.padding(padding).fillMaxSize()) {
            when {
                items == null && error != null -> ErrorBox(error, onRetry = vm::load)
                items == null -> LoadingBox()
                items.isEmpty() -> EmptyBox(
                    stringResource(R.string.settings_blocked_none),
                    stringResource(R.string.settings_blocked_channels_summary),
                    icon = Icons.Outlined.Block,
                )
                else -> LazyColumn(Modifier.fillMaxSize()) {
                    item {
                        Text(
                            stringResource(R.string.settings_blocked_channels_summary),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 32.dp, vertical = 12.dp),
                        )
                    }
                    itemsIndexed(items, key = { _, c -> c.kind + c.id }) { index, channel ->
                        SettingsSegment(index, items.size) {
                            BlockedRow(
                                channel,
                                busy = vm.busy == channel.id,
                                onOpen = { if (channel.kind == "remote") nav.open(RemoteChannel(channel.id)) else nav.open(Channel(channel.handle)) },
                                onUnblock = { vm.unblock(channel) { message -> scope.launch { snackbar.showSnackbar(message) } } },
                            )
                        }
                    }
                    item { Spacer(Modifier.height(24.dp)) }
                }
            }
        }
    }
}

/** Eine Zeile: Kanalbild, Name, @handle (föderiert mit Hinweis) und „Freigeben“. */
@Composable
private fun BlockedRow(channel: BlockedChannel, busy: Boolean, onOpen: () -> Unit, onUnblock: () -> Unit) {
    Row(
        settingsItemSurface()
            .clickable(onClick = onOpen)
            .padding(start = 16.dp, end = 8.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ChannelAvatar(channel.avatarUrl, channel.name, 40.dp)
        Spacer(Modifier.width(16.dp))
        Column(Modifier.weight(1f)) {
            Text(channel.name, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                if (channel.kind == "remote") stringResource(R.string.settings_blocked_remote, channel.handle) else "@${channel.handle}",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        TextButton(onClick = onUnblock, enabled = !busy) { Text(stringResource(R.string.settings_unblock)) }
    }
}
