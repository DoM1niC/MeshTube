package eu.threedns.meshtube.ui.studio.channels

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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Handshake
import androidx.compose.material.icons.outlined.PersonRemove
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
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
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.LiveBadge
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.SettingsGroup
import eu.threedns.meshtube.ui.components.SettingsGroupTitle
import eu.threedns.meshtube.ui.components.SettingsItem
import eu.threedns.meshtube.ui.components.SettingsNote
import eu.threedns.meshtube.ui.components.SettingsSegment
import eu.threedns.meshtube.ui.components.resolveUrl
import eu.threedns.meshtube.ui.components.settingsItemSurface
import eu.threedns.meshtube.ui.components.thumbVariant
import eu.threedns.meshtube.ui.home.CenteredColumn
import eu.threedns.meshtube.ui.home.ListScaffold
import eu.threedns.meshtube.ui.home.readableWidth
import eu.threedns.meshtube.ui.home.rememberToaster
import eu.threedns.meshtube.ui.nav.LiveWatch
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Watch
import eu.threedns.meshtube.ui.settings.ConfirmDialog
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import eu.threedns.meshtube.util.Strings
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.launch

/**
 * Zusammenarbeit (wie /studio/collabs im Web): offene Einladungen als Mit-Produzent eines Videos und zum gemeinsamen
 * Streamen annehmen oder ablehnen. Dazu – sofern die Instanz Livestreaming anbietet – die Mit-Streamer der eigenen
 * Kanäle (im Web im Live-Dashboard, das in der App im Browser bleibt): sehen, einladen, beenden.
 */
class CollabsViewModel(private val container: AppContainer) : ViewModel() {
    var invites by mutableStateOf<List<CollabInvite>?>(null)
        private set
    var liveInvites by mutableStateOf<List<LiveCollabInvite>>(emptyList())
        private set
    var error by mutableStateOf<Throwable?>(null)
        private set
    var refreshing by mutableStateOf(false)
        private set

    /** Gerade beantwortete Einladung (Schlüssel wie im Web) – sperrt die Knöpfe gegen Doppeltipps. */
    var busy by mutableStateOf<String?>(null)
        private set

    var channels by mutableStateOf<List<PublicChannel>>(emptyList())
        private set
    val coStreamers = mutableStateMapOf<String, List<LiveCollaborator>>()
    val inviteHandles = mutableStateMapOf<String, String>()
    var inviting by mutableStateOf<String?>(null)
        private set

    private val _messages = MutableSharedFlow<String>(extraBufferCapacity = 4)
    val messages = _messages.asSharedFlow()

    fun load(pull: Boolean = false) {
        if (pull) refreshing = true
        error = null
        viewModelScope.launch {
            // Zwei Tabellen, zwei Endpunkte (video_collaborators / live_stream_collaborators).
            val video = async { runCatching { container.api.collabInvites() } }
            val live = async { runCatching { container.api.liveCollabInvites() } }
            // Steht schon eine Liste da, bleibt sie – der Fehler kommt dann als Meldung statt als Fehlerseite.
            video.await().onSuccess { invites = it }.onFailure { if (invites == null) error = it else _messages.tryEmit(messageOf(it)) }
            live.await().onSuccess { liveInvites = it }
            refreshing = false
        }
        if (container.account.config.value?.livestreaming == true) loadCoStreamers()
    }

    private fun loadCoStreamers() {
        viewModelScope.launch {
            val list = runCatching { container.api.myChannels() }.getOrNull() ?: return@launch
            list.map { channel -> async { channel.id to runCatching { container.api.liveCollaborators(channel.id) }.getOrNull() } }
                .awaitAll()
                .forEach { (id, collabs) -> if (collabs != null) coStreamers[id] = collabs }
            // Nur Kanäle, deren Liste sich laden ließ – ein Fehler soll nicht wie „keine Mit-Streamer“ aussehen.
            channels = list.filter { it.id in coStreamers }
        }
    }

    fun respond(invite: CollabInvite, accept: Boolean) {
        val key = "${invite.videoId}:${invite.invitedChannel.id}"
        if (busy != null) return
        busy = key
        viewModelScope.launch {
            runCatching { container.api.respondCollab(invite.videoId, invite.invitedChannel.id, accept) }
                .onSuccess {
                    invites = invites?.filterNot { it.videoId == invite.videoId && it.invitedChannel.id == invite.invitedChannel.id }
                    _messages.tryEmit(Strings.get(if (accept) R.string.studio_channels_collab_accepted else R.string.studio_channels_collab_declined))
                }
                .onFailure { _messages.tryEmit(messageOf(it)) }
            busy = null
        }
    }

    fun respondLive(invite: LiveCollabInvite, accept: Boolean) {
        val key = "live:${invite.streamId}:${invite.invitedChannel.id}"
        if (busy != null) return
        busy = key
        viewModelScope.launch {
            runCatching { container.api.respondLiveCollab(invite.streamId, invite.invitedChannel.id, accept) }
                .onSuccess {
                    liveInvites = liveInvites.filterNot { it.streamId == invite.streamId && it.invitedChannel.id == invite.invitedChannel.id }
                    _messages.tryEmit(Strings.get(if (accept) R.string.studio_channels_collab_accepted else R.string.studio_channels_collab_declined))
                }
                .onFailure { _messages.tryEmit(messageOf(it)) }
            busy = null
        }
    }

    fun inviteCoStreamer(channelId: String) {
        val handle = normalizeHandleInput(inviteHandles[channelId].orEmpty())
        if (handle.isEmpty() || inviting != null) return
        inviting = channelId
        viewModelScope.launch {
            runCatching { container.api.inviteLiveCollaborator(channelId, handle) }
                .onSuccess {
                    coStreamers[channelId] = it
                    inviteHandles[channelId] = ""
                    _messages.tryEmit(Strings.get(R.string.studio_channels_costream_invited))
                }
                .onFailure { _messages.tryEmit(messageOf(it)) }
            inviting = null
        }
    }

    fun removeCoStreamer(channelId: String, collab: LiveCollaborator) {
        viewModelScope.launch {
            runCatching { container.api.removeLiveCollaborator(channelId, collab.channel.id) }
                .onSuccess { coStreamers[channelId] = coStreamers[channelId].orEmpty().filterNot { it.channel.id == collab.channel.id } }
                .onFailure { _messages.tryEmit(messageOf(it)) }
        }
    }
}

@Composable
internal fun CollabsScreen() {
    val container = LocalContainer.current
    val user by container.account.user.collectAsStateWithLifecycle()
    val config by container.account.config.collectAsStateWithLifecycle()
    val vm = viewModel { CollabsViewModel(container) }
    val toaster = rememberToaster()
    var confirmRemove by remember { mutableStateOf<Pair<String, LiveCollaborator>?>(null) }
    LaunchedEffect(vm) { vm.messages.collect { toaster.show(it) } }
    LaunchedEffect(user?.id) { if (user != null) vm.load() }

    ListScaffold(title = stringResource(R.string.studio_collabs)) { padding ->
        val invites = vm.invites
        val error = vm.error
        PullToRefreshBox(
            isRefreshing = vm.refreshing,
            onRefresh = { vm.load(pull = true) },
            modifier = Modifier.fillMaxSize().padding(top = padding.calculateTopPadding()),
        ) {
            when {
                user == null -> StudioSignInBox()
                invites == null && error != null -> ErrorBox(error, onRetry = { vm.load() })
                invites == null -> LoadingBox()
                else -> CenteredColumn {
                    LazyColumn(Modifier.readableWidth(), contentPadding = PaddingValues(bottom = padding.calculateBottomPadding() + 24.dp)) {
                        item(key = "intro") {
                            Text(
                                stringResource(R.string.studio_channels_collab_intro),
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(horizontal = 32.dp, vertical = 8.dp),
                            )
                        }
                        item(key = "invites-title") { SettingsGroupTitle(stringResource(R.string.studio_channels_collab_invites)) }
                        val total = vm.liveInvites.size + invites.size
                        if (total == 0) {
                            item(key = "none") {
                                SettingsGroup(padTop = false) {
                                    SettingsItem {
                                        Row(verticalAlignment = Alignment.CenterVertically) {
                                            Icon(Icons.Outlined.Handshake, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                                            Spacer(Modifier.width(16.dp))
                                            Column {
                                                Text(stringResource(R.string.studio_channels_collab_none), style = MaterialTheme.typography.bodyLarge)
                                                Text(
                                                    stringResource(R.string.studio_channels_collab_none_text),
                                                    style = MaterialTheme.typography.bodyMedium,
                                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        // Live-Einladungen zuerst: Ein Stream ist flüchtig, eine Video-Collab kann warten.
                        itemsIndexed(vm.liveInvites, key = { _, i -> "live:${i.streamId}:${i.invitedChannel.id}" }) { index, invite ->
                            SettingsSegment(index, total) { LiveInviteRow(vm, invite) }
                        }
                        itemsIndexed(invites, key = { _, i -> "video:${i.videoId}:${i.invitedChannel.id}" }) { index, invite ->
                            SettingsSegment(vm.liveInvites.size + index, total) { VideoInviteRow(vm, invite) }
                        }
                        if (config?.livestreaming == true && vm.channels.isNotEmpty()) {
                            item(key = "costream-title") { SettingsGroupTitle(stringResource(R.string.studio_channels_costream)) }
                            item(key = "costream-hint") {
                                Text(
                                    stringResource(R.string.studio_channels_costream_hint),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.padding(start = 32.dp, end = 32.dp, bottom = 8.dp),
                                )
                            }
                            vm.channels.forEach { channel ->
                                item(key = "costream:${channel.id}") {
                                    CoStreamersGroup(vm, channel, onRemove = { confirmRemove = channel.id to it })
                                }
                            }
                        }
                        item(key = "video-hint") {
                            Text(
                                stringResource(R.string.studio_channels_collab_video_hint),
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

    confirmRemove?.let { (channelId, collab) ->
        ConfirmDialog(
            title = stringResource(R.string.studio_channels_costream_remove_title),
            text = stringResource(R.string.studio_channels_costream_remove_text, collab.channel.name),
            confirm = stringResource(R.string.studio_channels_remove),
            onConfirm = { vm.removeCoStreamer(channelId, collab) },
            onDismiss = { confirmRemove = null },
        )
    }
}

/** Annehmen/Ablehnen nebeneinander, rechtsbündig. */
@Composable
private fun RespondButtons(enabled: Boolean, onRespond: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
        OutlinedButton(onClick = { onRespond(false) }, enabled = enabled, shapes = ButtonDefaults.shapes()) {
            Text(stringResource(R.string.studio_channels_collab_decline))
        }
        Button(onClick = { onRespond(true) }, enabled = enabled, shapes = ButtonDefaults.shapes()) {
            Text(stringResource(R.string.studio_channels_collab_accept))
        }
    }
}

@Composable
private fun VideoInviteRow(vm: CollabsViewModel, invite: CollabInvite) {
    val nav = LocalNavigator.current
    Column(settingsItemSurface().padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(Modifier.clip(RoundedCornerShape(12.dp)).clickable { nav.open(Watch(invite.videoId)) }, verticalAlignment = Alignment.CenterVertically) {
            Box(
                Modifier
                    .width(128.dp)
                    .aspectRatio(16f / 9f)
                    .clip(RoundedCornerShape(10.dp))
                    .background(MeshTubeTheme.colors.placeholder),
            ) {
                val thumb = resolveUrl(thumbVariant(invite.thumbnailUrl, 320))
                if (thumb != null) AsyncImage(thumb, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
            }
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(invite.videoTitle, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text(
                    stringResource(R.string.studio_channels_collab_video_text, invite.ownerChannel.name, invite.invitedChannel.name),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        RespondButtons(enabled = vm.busy == null) { vm.respond(invite, it) }
    }
}

@Composable
private fun LiveInviteRow(vm: CollabsViewModel, invite: LiveCollabInvite) {
    val nav = LocalNavigator.current
    Column(settingsItemSurface().padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(
            Modifier.clip(RoundedCornerShape(12.dp)).clickable { nav.open(LiveWatch(invite.ownerChannel.handle)) },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                Modifier
                    .width(128.dp)
                    .aspectRatio(16f / 9f)
                    .clip(RoundedCornerShape(10.dp))
                    .background(MeshTubeTheme.colors.live.copy(alpha = 0.15f)),
                contentAlignment = Alignment.Center,
            ) { LiveBadge() }
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(invite.streamTitle.ifBlank { invite.ownerChannel.name }, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text(
                    stringResource(R.string.studio_channels_collab_live_text, invite.ownerChannel.name, invite.invitedChannel.name),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        RespondButtons(enabled = vm.busy == null) { vm.respondLive(invite, it) }
    }
}

/** Mit-Streamer eines eigenen Kanals: einladen per @handle, Liste mit Stand (wartet/zugesagt) und Entfernen. */
@Composable
private fun CoStreamersGroup(vm: CollabsViewModel, channel: PublicChannel, onRemove: (LiveCollaborator) -> Unit) {
    val collabs = vm.coStreamers[channel.id]
    SettingsGroup(padTop = false, modifier = Modifier.padding(bottom = 12.dp)) {
        SettingsItem {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    ChannelAvatar(channel.avatarUrl, channel.name, 32.dp)
                    Spacer(Modifier.width(12.dp))
                    Text(channel.name, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                HandleActionRow(
                    value = vm.inviteHandles[channel.id].orEmpty(),
                    onValueChange = { vm.inviteHandles[channel.id] = it },
                    label = stringResource(R.string.studio_channels_costream_handle),
                    button = stringResource(R.string.studio_channels_costream_invite),
                    busy = vm.inviting == channel.id,
                    onSubmit = { vm.inviteCoStreamer(channel.id) },
                )
            }
        }
        when {
            collabs == null -> SettingsItem { LoadingIndicator(Modifier.size(32.dp).align(Alignment.CenterHorizontally)) }
            collabs.isEmpty() -> SettingsNote(stringResource(R.string.studio_channels_costream_none), indent = false)
            else -> collabs.forEach { collab ->
                val status = stringResource(if (collab.status == "accepted") R.string.studio_channels_costream_accepted else R.string.studio_channels_costream_pending)
                PersonRow(
                    name = collab.channel.name,
                    detail = "@${collab.channel.handle} · $status",
                    avatarUrl = collab.channel.avatarUrl,
                    action = {
                        IconButton(onClick = { onRemove(collab) }) {
                            Icon(Icons.Outlined.PersonRemove, stringResource(R.string.studio_channels_remove), tint = MaterialTheme.colorScheme.error)
                        }
                    },
                )
            }
        }
    }
}
