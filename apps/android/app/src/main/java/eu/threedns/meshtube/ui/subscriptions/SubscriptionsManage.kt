package eu.threedns.meshtube.ui.subscriptions

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.PersonAdd
import androidx.compose.material.icons.outlined.PersonRemove
import androidx.compose.material.icons.outlined.Public
import androidx.compose.material.icons.outlined.Subscriptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicChannel
import eu.threedns.meshtube.data.api.RemoteChannelSummary
import eu.threedns.meshtube.data.api.Subscription
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.SubscribeButton
import eu.threedns.meshtube.ui.components.errorText
import eu.threedns.meshtube.ui.components.restoring
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.home.CenteredColumn
import eu.threedns.meshtube.ui.home.ListScaffold
import eu.threedns.meshtube.ui.home.LoginPrompt
import eu.threedns.meshtube.ui.home.readableWidth
import eu.threedns.meshtube.ui.home.rememberToaster
import eu.threedns.meshtube.ui.nav.Channel
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.RemoteChannel
import kotlinx.coroutines.launch

/** Alle Abos (lokal und föderiert) zum Verwalten. */
class SubscriptionsManageViewModel(private val container: AppContainer) : ViewModel() {
    var items by mutableStateOf<List<Subscription>?>(null)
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
            runCatching { container.api.subscriptions() }
                .onSuccess { list -> items = list.sortedBy { (it.channel?.name ?: it.remote?.name ?: "").lowercase() } }
                .onFailure { error = it }
            refreshing = false
        }
    }

    /** Föderiertes Abo beenden; die Zeile verschwindet sofort, bei einem Fehler kommt sie zurück. */
    fun unsubscribeRemote(remote: RemoteChannelSummary, onResult: (Throwable?) -> Unit) {
        val removed = items?.withIndex()?.filter { it.value.remote?.id == remote.id }.orEmpty()
        items = items?.filterNot { it.remote?.id == remote.id }
        viewModelScope.launch {
            runCatching { container.api.unsubscribeRemote(remote.id) }
                .onSuccess { onResult(null) }
                .onFailure {
                    items = items?.restoring(removed) { s -> s.id }
                    onResult(it)
                }
        }
    }

    /** `name@domain` bzw. Actor-URL abonnieren → Name des Kanals (für die Meldung). */
    suspend fun subscribeRemote(handle: String): String? {
        val name = remoteSubscribeName(container.api.subscribeRemote(handle))
        load()
        return name
    }
}

/** Alle Abos mit Glocke und „Abo beenden“, föderierte entfernen, Fediverse-Kanal per Handle abonnieren. */
@Composable
fun SubscriptionsManageScreen() {
    val container = LocalContainer.current
    val user by container.account.user.collectAsStateWithLifecycle()
    var adding by remember { mutableStateOf(false) }

    ListScaffold(
        title = stringResource(R.string.subs_manage_title),
        actions = {
            if (user != null) {
                IconButton(onClick = { adding = true }) { Icon(Icons.Outlined.PersonAdd, stringResource(R.string.subs_add_remote)) }
            }
        },
    ) { padding ->
        if (user == null) {
            Box(
                Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(16.dp),
                contentAlignment = Alignment.Center,
            ) {
                LoginPrompt(stringResource(R.string.subs_login_title), stringResource(R.string.subs_login_text), Icons.Outlined.Subscriptions)
            }
        } else {
            val vm = viewModel { SubscriptionsManageViewModel(container) }
            ManageList(vm, padding)
            if (adding) AddRemoteDialog(vm, onDismiss = { adding = false })
        }
    }
}

@Composable
private fun ManageList(vm: SubscriptionsManageViewModel, padding: PaddingValues) {
    val toaster = rememberToaster()
    val nav = LocalNavigator.current
    var confirm by remember { mutableStateOf<RemoteChannelSummary?>(null) }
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
                stringResource(R.string.subs_empty_title),
                stringResource(R.string.subs_empty_text),
                icon = Icons.Outlined.Subscriptions,
            )
            else -> CenteredColumn {
                LazyColumn(
                    Modifier.readableWidth(),
                    contentPadding = PaddingValues(bottom = padding.calculateBottomPadding() + 16.dp),
                ) {
                    items(items, key = { it.id }) { sub ->
                        val channel = sub.channel
                        val remote = sub.remote
                        when {
                            channel != null -> LocalRow(channel) { nav.open(Channel(channel.handle)) }
                            remote != null -> RemoteRow(remote, onOpen = { nav.open(RemoteChannel(remote.id)) }, onRemove = { confirm = remote })
                        }
                    }
                }
            }
        }
    }

    confirm?.let { remote ->
        AlertDialog(
            onDismissRequest = { confirm = null },
            icon = { Icon(Icons.Outlined.PersonRemove, null) },
            title = { Text(stringResource(R.string.subs_unsubscribe_title)) },
            text = { Text(stringResource(R.string.subs_unsubscribe_text, remote.name, remoteHandle(remote))) },
            confirmButton = {
                TextButton(onClick = {
                    confirm = null
                    vm.unsubscribeRemote(remote) { e ->
                        if (e == null) toaster.show(R.string.subs_unsubscribed, remote.name) else toaster.error(e)
                    }
                }) { Text(stringResource(R.string.subscribe_unsubscribe)) }
            },
            dismissButton = { TextButton(onClick = { confirm = null }) { Text(stringResource(R.string.common_cancel)) } },
        )
    }
}

/** „@kanal@peertube.example“ – der Handle allein sagt bei föderierten Kanälen nicht, wo sie zu Hause sind. */
private fun remoteHandle(remote: RemoteChannelSummary): String =
    if (remote.domain.isNullOrBlank() || remote.handle.contains('@')) remote.handle else "${remote.handle}@${remote.domain}"

@Composable
private fun LocalRow(channel: PublicChannel, onOpen: () -> Unit) {
    ListItem(
        onClick = onOpen,
        leadingContent = { ChannelAvatar(channel.avatarUrl, channel.name, 48.dp, live = channel.live) },
        supportingContent = {
            val subs = channel.subscriberCount
            Text(
                if (subs != null) "@${channel.handle} · ${Format.subscribers(subs)}" else "@${channel.handle}",
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        },
        trailingContent = { SubscribeButton(channel.id) },
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
    ) { Text(channel.name, maxLines = 1, overflow = TextOverflow.Ellipsis) }
}

@Composable
private fun RemoteRow(remote: RemoteChannelSummary, onOpen: () -> Unit, onRemove: () -> Unit) {
    ListItem(
        onClick = onOpen,
        leadingContent = { ChannelAvatar(remote.avatarUrl, remote.name, 48.dp) },
        overlineContent = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Outlined.Public, null, Modifier.padding(end = 4.dp).size(14.dp))
                Text(stringResource(R.string.subs_fediverse))
            }
        },
        supportingContent = { Text("@" + remoteHandle(remote), maxLines = 1, overflow = TextOverflow.Ellipsis) },
        trailingContent = {
            IconButton(onClick = onRemove) {
                Icon(Icons.Outlined.PersonRemove, stringResource(R.string.subs_unsubscribe_named, remote.name))
            }
        },
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
    ) { Text(remote.name, maxLines = 1, overflow = TextOverflow.Ellipsis) }
}

/** Fediverse-Kanal abonnieren: `name@domain` oder die Adresse des Actors. */
@Composable
private fun AddRemoteDialog(vm: SubscriptionsManageViewModel, onDismiss: () -> Unit) {
    val toaster = rememberToaster()
    val scope = rememberCoroutineScope()
    var handle by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<Throwable?>(null) }
    val errorMessage = error?.let { errorText(it) }

    fun submit() {
        val h = handle.trim().removePrefix("@")
        if (h.length < 3 || busy) return
        busy = true
        error = null
        scope.launch {
            runCatching { vm.subscribeRemote(h) }
                .onSuccess { name ->
                    toaster.show(R.string.subs_subscribed, name ?: h)
                    onDismiss()
                }
                .onFailure { error = it }
            busy = false
        }
    }

    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        icon = { Icon(Icons.Outlined.Public, null) },
        title = { Text(stringResource(R.string.subs_add_remote)) },
        text = {
            Column {
                Text(stringResource(R.string.subs_add_remote_hint), style = MaterialTheme.typography.bodyMedium)
                OutlinedTextField(
                    value = handle,
                    onValueChange = { handle = it.take(255); error = null },
                    label = { Text(stringResource(R.string.subs_add_remote_label)) },
                    placeholder = { Text(stringResource(R.string.subs_add_remote_placeholder)) },
                    singleLine = true,
                    enabled = !busy,
                    isError = errorMessage != null,
                    supportingText = errorMessage?.let { msg -> { Text(msg) } },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Done, autoCorrectEnabled = false).tvSafe(),
                    keyboardActions = KeyboardActions(onDone = { submit() }),
                    modifier = Modifier.fillMaxWidth().padding(top = 12.dp).tvDpadExit(),
                )
            }
        },
        confirmButton = {
            TextButton(onClick = ::submit, enabled = !busy && handle.trim().length >= 3) { Text(stringResource(R.string.subscribe)) }
        },
        dismissButton = { TextButton(onClick = onDismiss, enabled = !busy) { Text(stringResource(R.string.common_cancel)) } },
    )
}
