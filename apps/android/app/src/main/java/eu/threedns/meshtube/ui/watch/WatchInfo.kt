package eu.threedns.meshtube.ui.watch

import android.widget.Toast
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.automirrored.outlined.PlaylistAdd
import androidx.compose.material.icons.filled.ThumbDown
import androidx.compose.material.icons.filled.ThumbUp
import androidx.compose.material.icons.outlined.Category
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.MoreHoriz
import androidx.compose.material.icons.outlined.Public
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material.icons.outlined.ThumbDown
import androidx.compose.material.icons.outlined.ThumbUp
import androidx.compose.material.icons.outlined.Timer
import androidx.compose.material.icons.outlined.WatchLater
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.PopupMenuShape
import eu.threedns.meshtube.ui.components.RichText
import eu.threedns.meshtube.ui.components.SaveToPlaylistSheet
import eu.threedns.meshtube.ui.components.SubscribeButton
import eu.threedns.meshtube.ui.components.VideoMenuSheet
import eu.threedns.meshtube.ui.components.openBrowser
import eu.threedns.meshtube.ui.components.requireLogin
import eu.threedns.meshtube.ui.components.shareLink
import eu.threedns.meshtube.ui.components.videoShareUrl
import eu.threedns.meshtube.ui.nav.Channel
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Tag
import eu.threedns.meshtube.ui.offline.OfflineButton
import eu.threedns.meshtube.ui.party.PartyButton
import kotlinx.coroutines.launch

/**
 * Alles unter dem Player bis zur Kommentar-Vorschau: Titel (antippen klappt die Beschreibung auf), Aufrufe und
 * Datum, Aktionsleiste, Kanalzeile, Beschreibungskarte. [positionSeconds] liefert die aktuelle Stelle für „Ab … teilen“.
 */
@Composable
fun WatchInfo(
    vm: WatchViewModel,
    video: PublicVideo,
    positionSeconds: () -> Long?,
    onTimestamp: (Long) -> Unit,
    modifier: Modifier = Modifier,
) {
    var expanded by rememberSaveable(video.id) { mutableStateOf(false) }
    Column(modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable { expanded = !expanded }.padding(top = 12.dp)) {
            Text(
                video.title,
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.SemiBold,
                maxLines = if (expanded) Int.MAX_VALUE else 2,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.size(4.dp))
            val time = video.publishedAt ?: video.createdAt.takeIf { it > 0 }
            Text(
                if (time != null) stringResource(R.string.watch_meta, Format.views(video.views), Format.relative(time)) else Format.views(video.views),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            vm.remoteDomain()?.let { domain ->
                Row(Modifier.padding(top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Outlined.Public, null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    Spacer(Modifier.width(4.dp))
                    Text(
                        stringResource(R.string.watch_federated_from, domain),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        ChannelRow(vm, video)
        ActionsRow(vm, video, positionSeconds)
        DescriptionCard(vm, video, expanded, onExpand = { expanded = it }, onTimestamp = onTimestamp)
    }
}

@Composable
private fun ChannelRow(vm: WatchViewModel, video: PublicVideo) {
    val nav = LocalNavigator.current
    val container = LocalContainer.current
    val context = LocalContext.current
    Row(verticalAlignment = Alignment.CenterVertically) {
        Row(
            Modifier.weight(1f).clip(RoundedCornerShape(24.dp)).clickable { nav.openChannel(video) }.padding(vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ChannelAvatar(video.channel.avatarUrl, video.channel.name, 40.dp, live = video.channel.live)
            Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
                Text(video.channel.name, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                val sub = when {
                    video.remote -> vm.remoteChannel?.let { ch -> ch.domain?.let { "${ch.handle}@$it" } ?: ch.handle }
                    else -> vm.subscriberCount?.let { Format.subscribers(it) } ?: "@${video.channel.handle}"
                }
                if (sub != null) {
                    Text(sub, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        if (!video.remote) {
            SubscribeButton(video.channel.id, onChange = vm::onSubscribed)
        } else {
            val ch = vm.remoteChannel
            if (ch != null) {
                val onClick = {
                    if (requireLogin(container, nav)) {
                        vm.toggleRemoteFollow { e -> Toast.makeText(context, e.message, Toast.LENGTH_SHORT).show() }
                    }
                }
                if (ch.isFollowing) {
                    FilledTonalButton(onClick = onClick, enabled = !vm.remoteFollowBusy, shapes = ButtonDefaults.shapes()) { Text(stringResource(R.string.watch_following)) }
                } else {
                    Button(onClick = onClick, enabled = !vm.remoteFollowBusy, shapes = ButtonDefaults.shapes()) { Text(stringResource(R.string.watch_follow)) }
                }
            }
        }
    }
}

@Composable
private fun ActionsRow(vm: WatchViewModel, video: PublicVideo, positionSeconds: () -> Long?) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var shareMenu by remember { mutableStateOf(false) }
    var saveSheet by remember { mutableStateOf(false) }
    var moreSheet by remember { mutableStateOf(false) }
    val reactionFailed = stringResource(R.string.watch_reaction_failed)

    fun react(type: String) {
        if (!requireLogin(container, nav)) return
        vm.react(type) { e -> Toast.makeText(context, e.message?.takeIf { it.isNotBlank() } ?: reactionFailed, Toast.LENGTH_SHORT).show() }
    }

    Row(
        Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        LikeDislikePill(
            liked = vm.myReaction == "like",
            disliked = vm.myReaction == "dislike",
            likes = vm.likes,
            dislikes = vm.dislikes,
            onLike = { react("like") },
            onDislike = { react("dislike") },
        )
        Box {
            FilledTonalButton(onClick = { shareMenu = true }, shapes = ButtonDefaults.shapes()) {
                Icon(Icons.Outlined.Share, null, Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text(stringResource(R.string.watch_share))
            }
            DropdownMenu(expanded = shareMenu, onDismissRequest = { shareMenu = false }, shape = PopupMenuShape) {
                val url = videoShareUrl(container, video)
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.watch_share_link)) },
                    leadingIcon = { Icon(Icons.Outlined.Link, null) },
                    onClick = {
                        shareMenu = false
                        shareLink(context, url, video.title)
                    },
                )
                val at = positionSeconds()?.takeIf { it >= 5 && !video.isShort }
                if (at != null) {
                    DropdownMenuItem(
                        text = { Text(stringResource(R.string.watch_share_at, Format.duration(at))) },
                        leadingIcon = { Icon(Icons.Outlined.Timer, null) },
                        onClick = {
                            shareMenu = false
                            shareLink(context, url + (if ('?' in url) "&" else "?") + "t=$at", video.title)
                        },
                    )
                }
            }
        }
        PartyButton(video)
        OfflineButton(video)
        FilledTonalButton(onClick = { if (requireLogin(container, nav)) saveSheet = true }, shapes = ButtonDefaults.shapes()) {
            Icon(Icons.AutoMirrored.Outlined.PlaylistAdd, null, Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
            Text(stringResource(R.string.watch_save))
        }
        FilledTonalButton(
            onClick = {
                if (!requireLogin(container, nav)) return@FilledTonalButton
                scope.launch {
                    runCatching { container.api.addWatchLater(video.id, video.remote) }
                        .onSuccess { Toast.makeText(context, R.string.menu_watch_later_done, Toast.LENGTH_SHORT).show() }
                        .onFailure { Toast.makeText(context, it.message, Toast.LENGTH_SHORT).show() }
                }
            },
            shapes = ButtonDefaults.shapes(),
        ) {
            Icon(Icons.Outlined.WatchLater, null, Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
            Text(stringResource(R.string.watch_watch_later))
        }
        val origin = vm.remote?.watchUrl
        if (origin != null) {
            FilledTonalButton(onClick = { openBrowser(context, origin) }, shapes = ButtonDefaults.shapes()) {
                Icon(Icons.AutoMirrored.Outlined.OpenInNew, null, Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text(stringResource(R.string.watch_view_on_origin))
            }
        }
        FilledTonalIconButton(onClick = { moreSheet = true }) {
            Icon(Icons.Outlined.MoreHoriz, stringResource(R.string.watch_more))
        }
    }

    if (saveSheet) SaveToPlaylistSheet(video, onDismiss = { saveSheet = false })
    if (moreSheet) VideoMenuSheet(video, onDismiss = { moreSheet = false })
}

/**
 * Like und Dislike als EINE Pille mit Trennstrich (wie bei YouTube): Beide Hälften behalten ihre Form, ob gewählt oder
 * nicht – die gewählte Seite zeigt das gefüllte Symbol. (Die verbundenen M3-Schaltflächen lösten sich im gewählten
 * Zustand zur eigenen runden Pille und standen mit Abstand nebeneinander.)
 */
@Composable
private fun LikeDislikePill(liked: Boolean, disliked: Boolean, likes: Long, dislikes: Long, onLike: () -> Unit, onDislike: () -> Unit) {
    Surface(
        shape = CircleShape,
        color = MaterialTheme.colorScheme.secondaryContainer,
        contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
    ) {
        Row(Modifier.height(40.dp), verticalAlignment = Alignment.CenterVertically) {
            Row(
                Modifier
                    .fillMaxHeight()
                    .toggleable(value = liked, role = Role.Checkbox, onValueChange = { onLike() })
                    .padding(start = 16.dp, end = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(if (liked) Icons.Filled.ThumbUp else Icons.Outlined.ThumbUp, stringResource(R.string.watch_like), Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text(Format.compact(likes), style = MaterialTheme.typography.labelLarge)
            }
            VerticalDivider(Modifier.height(24.dp), color = LocalContentColor.current.copy(alpha = 0.3f))
            Row(
                Modifier
                    .fillMaxHeight()
                    .toggleable(value = disliked, role = Role.Checkbox, onValueChange = { onDislike() })
                    .padding(start = 12.dp, end = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(if (disliked) Icons.Filled.ThumbDown else Icons.Outlined.ThumbDown, stringResource(R.string.watch_dislike), Modifier.size(18.dp))
                if (dislikes > 0) {
                    Spacer(Modifier.width(8.dp))
                    Text(Format.compact(dislikes), style = MaterialTheme.typography.labelLarge)
                }
            }
        }
    }
}

@Composable
private fun DescriptionCard(
    vm: WatchViewModel,
    video: PublicVideo,
    expanded: Boolean,
    onExpand: (Boolean) -> Unit,
    onTimestamp: (Long) -> Unit,
) {
    val nav = LocalNavigator.current
    val hasDescription = video.description.isNotBlank()
    Surface(
        onClick = { onExpand(true) },
        enabled = !expanded,
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surfaceContainer,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.animateContentSize().padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (!expanded) {
                if (hasDescription) {
                    RichText(video.description, markdown = true, maxLines = 3, style = MaterialTheme.typography.bodyMedium)
                } else {
                    Text(stringResource(R.string.watch_no_description), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                Text(stringResource(R.string.common_show_more), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
                return@Column
            }
            if (hasDescription) {
                RichText(video.description, markdown = true, style = MaterialTheme.typography.bodyMedium, onTimestamp = onTimestamp)
            } else {
                Text(stringResource(R.string.watch_no_description), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (video.tags.isNotEmpty() || video.category != null) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    video.category?.let { cat ->
                        AssistChip(
                            onClick = {},
                            enabled = false,
                            label = { Text(cat.name) },
                            leadingIcon = { Icon(Icons.Outlined.Category, stringResource(R.string.watch_category), Modifier.size(18.dp)) },
                        )
                    }
                    video.tags.forEach { tag ->
                        AssistChip(onClick = { nav.open(Tag(tag)) }, label = { Text("#$tag") })
                    }
                }
            }
            if (video.collaborators.isNotEmpty()) {
                Text(stringResource(R.string.watch_collaboration), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                video.collaborators.forEach { c ->
                    Row(
                        Modifier.fillMaxWidth().clip(CircleShape).clickable { nav.open(Channel(c.handle)) }.padding(vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        ChannelAvatar(c.avatarUrl, c.name, 28.dp)
                        Spacer(Modifier.width(10.dp))
                        Text(c.name, style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
            if (vm.chapters.isNotEmpty()) {
                Text(stringResource(R.string.player_chapters), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                vm.chapters.forEach { c ->
                    Row(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).clickable { onTimestamp(c.start.toLong()) }.padding(vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            Format.duration(c.start.toLong()),
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.width(64.dp),
                        )
                        Text(c.title, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
            TextButton(onClick = { onExpand(false) }, modifier = Modifier.align(Alignment.End)) { Text(stringResource(R.string.common_show_less)) }
        }
    }
}
