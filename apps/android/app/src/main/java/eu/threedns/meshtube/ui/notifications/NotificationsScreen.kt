package eu.threedns.meshtube.ui.notifications

import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.DeleteSweep
import androidx.compose.material.icons.outlined.DoneAll
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.NotificationsNone
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import coil3.compose.AsyncImage
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.Notification
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.LiveBadge
import eu.threedns.meshtube.ui.components.LoadMoreEffect
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.Page
import eu.threedns.meshtube.ui.components.Pager
import eu.threedns.meshtube.ui.components.PopupMenuShape
import eu.threedns.meshtube.ui.components.openInstancePage
import eu.threedns.meshtube.ui.components.resolveUrl
import eu.threedns.meshtube.ui.components.restoring
import eu.threedns.meshtube.ui.components.thumbVariant
import eu.threedns.meshtube.ui.home.CenteredColumn
import eu.threedns.meshtube.ui.home.ListScaffold
import eu.threedns.meshtube.ui.home.LoginPrompt
import eu.threedns.meshtube.ui.home.PagerFooter
import eu.threedns.meshtube.ui.home.readableWidth
import eu.threedns.meshtube.ui.home.rememberToaster
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.launch

/**
 * Benachrichtigungen mit Nachladen. Gelesen/gelöscht wird sofort in der Liste (wie im Web), der Server folgt; die
 * Glocke ([eu.threedns.meshtube.data.NotificationBadge]) zieht dabei mit, statt auf ihre nächste Abfrage zu warten.
 */
class NotificationsViewModel(private val container: AppContainer) : ViewModel() {
    private val api get() = container.api
    private val badge get() = container.notificationBadge

    val listState = LazyListState()

    val pager = Pager<Notification>(viewModelScope, key = { it.id }) { next ->
        val page = api.notifications(cursor = next?.toLongOrNull())
        // Die erste Seite bringt die Zahl der ungelesenen mit – genauer als der letzte Stand der Glocke.
        if (next == null) badge.set(page.unread)
        Page(page.items, page.nextCursor?.toString())
    }

    init {
        pager.refresh()
    }

    /** Antippen = gelesen (einzeln, ohne auf den Server zu warten). */
    fun markRead(n: Notification) {
        if (n.readAt != null) return
        val now = System.currentTimeMillis()
        pager.update { list -> list.map { if (it.id == n.id) it.copy(readAt = now) else it } }
        badge.set(badge.unread.value - 1)
        viewModelScope.launch { bestEffort { api.markRead(n.id) } }
    }

    fun markAllRead(onError: (Throwable) -> Unit) {
        val now = System.currentTimeMillis()
        val marked = pager.items.filter { it.readAt == null }.mapTo(HashSet()) { it.id }
        pager.update { list -> list.map { if (it.readAt == null) it.copy(readAt = now) else it } }
        badge.set(0)
        viewModelScope.launch {
            runCatching { api.markAllRead() }.onFailure { e ->
                // Nicht angekommen: die eben markierten wieder ungelesen, die Glocke zählt nach.
                pager.update { list -> list.map { if (it.id in marked && it.readAt == now) it.copy(readAt = null) else it } }
                badge.refresh()
                onError(e)
            }
        }
    }

    fun delete(n: Notification, onError: (Throwable) -> Unit) {
        val removed = pager.items.withIndex().filter { it.value.id == n.id }
        pager.update { list -> list.filterNot { it.id == n.id } }
        if (n.readAt == null) badge.set(badge.unread.value - 1)
        viewModelScope.launch {
            runCatching { api.deleteNotification(n.id) }.onFailure {
                // Nur diese eine zurück: Der alte Stand verwürfe inzwischen nachgeladene Seiten (der Zeiger ist schon weiter).
                pager.update { list -> list.restoring(removed) { x -> x.id } }
                badge.refresh()
                onError(it)
            }
        }
    }

    fun deleteAll(onError: (Throwable) -> Unit) {
        pager.update { emptyList() }
        badge.set(0)
        viewModelScope.launch {
            runCatching { api.deleteAllNotifications() }.onFailure {
                pager.refresh()
                badge.refresh()
                onError(it)
            }
        }
    }
}

/** Benachrichtigungen (Glocke): ungelesene hervorgehoben, antippen öffnet das Ziel, wegwischen löscht. */
@Composable
fun NotificationsScreen() {
    val container = LocalContainer.current
    val user by container.account.user.collectAsStateWithLifecycle()
    var menu by remember { mutableStateOf(false) }
    var confirmDeleteAll by remember { mutableStateOf(false) }
    val toaster = rememberToaster()
    val vm = if (user != null) viewModel { NotificationsViewModel(container) } else null

    fun toastError(e: Throwable) = toaster.error(e, R.string.common_error_unknown)

    // Beim Verlassen die Glocke genau nachzählen (Push-Nachrichten können inzwischen dazugekommen sein).
    DisposableEffect(Unit) { onDispose { container.notificationBadge.refresh() } }

    ListScaffold(
        title = stringResource(R.string.nav_notifications),
        actions = {
            if (vm != null && vm.pager.items.isNotEmpty()) {
                IconButton(onClick = { vm.markAllRead(::toastError) }) {
                    Icon(Icons.Outlined.DoneAll, stringResource(R.string.notifications_mark_all_read))
                }
                Box {
                    IconButton(onClick = { menu = true }) { Icon(Icons.Filled.MoreVert, stringResource(R.string.notifications_more)) }
                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }, shape = PopupMenuShape) {
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.notifications_mark_all_read)) },
                            leadingIcon = { Icon(Icons.Outlined.DoneAll, null) },
                            onClick = {
                                menu = false
                                vm.markAllRead(::toastError)
                            },
                        )
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.notifications_delete_all)) },
                            leadingIcon = { Icon(Icons.Outlined.DeleteSweep, null) },
                            onClick = {
                                menu = false
                                confirmDeleteAll = true
                            },
                        )
                    }
                }
            }
        },
    ) { padding ->
        if (vm == null) {
            Box(
                Modifier.fillMaxSize().padding(padding).verticalScroll(rememberScrollState()).padding(16.dp),
                contentAlignment = Alignment.Center,
            ) {
                LoginPrompt(stringResource(R.string.notifications_login_title), stringResource(R.string.notifications_login_text), Icons.Outlined.Notifications)
            }
        } else {
            NotificationList(vm, padding, ::toastError)
        }
    }

    if (confirmDeleteAll && vm != null) {
        AlertDialog(
            onDismissRequest = { confirmDeleteAll = false },
            icon = { Icon(Icons.Outlined.DeleteSweep, null) },
            title = { Text(stringResource(R.string.notifications_delete_all_title)) },
            text = { Text(stringResource(R.string.notifications_delete_all_text)) },
            confirmButton = {
                TextButton(onClick = {
                    confirmDeleteAll = false
                    vm.deleteAll(::toastError)
                }) { Text(stringResource(R.string.notifications_delete_all)) }
            },
            dismissButton = { TextButton(onClick = { confirmDeleteAll = false }) { Text(stringResource(R.string.common_cancel)) } },
        )
    }
}

@Composable
private fun NotificationList(vm: NotificationsViewModel, padding: PaddingValues, onError: (Throwable) -> Unit) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val pager = vm.pager
    LoadMoreEffect(vm.listState, pager)

    fun open(n: Notification) {
        vm.markRead(n)
        when (val action = notificationAction(n)) {
            is NotificationAction.Open -> nav.open(action.key)
            is NotificationAction.Browser -> openInstancePage(container, context, scope, action.path)
            NotificationAction.None -> Unit
        }
    }

    PullToRefreshBox(
        isRefreshing = pager.refreshing,
        onRefresh = { pager.refresh(pull = true) },
        modifier = Modifier.fillMaxSize().padding(top = padding.calculateTopPadding()),
    ) {
        val items = pager.items
        when {
            items.isEmpty() && pager.error != null && !pager.loading -> ErrorBox(pager.error, onRetry = { pager.refresh() })
            items.isEmpty() && (!pager.loaded || pager.loading) -> LoadingBox()
            items.isEmpty() -> EmptyBox(
                stringResource(R.string.notifications_empty),
                stringResource(R.string.notifications_empty_hint),
                icon = Icons.Outlined.NotificationsNone,
            )
            else -> CenteredColumn {
                LazyColumn(
                    state = vm.listState,
                    modifier = Modifier.readableWidth(),
                    contentPadding = PaddingValues(start = 8.dp, end = 8.dp, top = 4.dp, bottom = padding.calculateBottomPadding() + 16.dp),
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    items(items, key = { it.id }, contentType = { "notification" }) { n ->
                        NotificationRow(
                            n,
                            onOpen = { open(n) },
                            onMarkRead = { vm.markRead(n) },
                            onDelete = { vm.delete(n, onError) },
                            modifier = Modifier.animateItem(),
                        )
                    }
                    item("footer") { PagerFooter(pager) }
                }
            }
        }
    }
}

/**
 * Eine Benachrichtigung: Punkt und Fläche für ungelesen, Bild des Auslösers, Text mit Auszug und Zeit, rechts das
 * Vorschaubild bzw. LIVE. Wegwischen löscht; langes Drücken (auch per Fernbedienung) bietet Gelesen/Löschen an.
 */
@Composable
private fun NotificationRow(n: Notification, onOpen: () -> Unit, onMarkRead: () -> Unit, onDelete: () -> Unit, modifier: Modifier = Modifier) {
    val state = rememberSwipeToDismissBoxState()
    var menu by remember { mutableStateOf(false) }
    val unread = n.readAt == null
    SwipeToDismissBox(
        state = state,
        modifier = modifier,
        backgroundContent = {
            if (state.dismissDirection != SwipeToDismissBoxValue.Settled) {
                Box(
                    Modifier
                        .fillMaxSize()
                        .clip(RoundedCornerShape(16.dp))
                        .background(MaterialTheme.colorScheme.errorContainer)
                        .padding(horizontal = 24.dp),
                    contentAlignment = if (state.dismissDirection == SwipeToDismissBoxValue.StartToEnd) Alignment.CenterStart else Alignment.CenterEnd,
                ) {
                    Icon(Icons.Outlined.Delete, stringResource(R.string.notifications_delete), tint = MaterialTheme.colorScheme.onErrorContainer)
                }
            }
        },
        onDismiss = { onDelete() },
    ) {
        Box {
            Row(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(16.dp))
                    .background(if (unread) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.background)
                    .combinedClickable(onClick = onOpen, onLongClick = { menu = true })
                    .padding(horizontal = 8.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.width(14.dp), contentAlignment = Alignment.Center) {
                    if (unread) Box(Modifier.size(8.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primary))
                }
                ChannelAvatar(n.actor?.avatarUrl, n.actor?.name ?: "?", 44.dp, live = n.type == "live")
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text(
                        notificationText(n),
                        style = MaterialTheme.typography.bodyMedium,
                        color = if (unread) MaterialTheme.colorScheme.onSecondaryContainer else MaterialTheme.colorScheme.onSurface,
                        maxLines = 3,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (n.createdAt > 0) {
                        Spacer(Modifier.height(2.dp))
                        Text(Format.relative(n.createdAt), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                Spacer(Modifier.width(10.dp))
                val thumb = thumbVariant(resolveUrl(n.video?.thumbnailUrl), 320)
                when {
                    n.type == "live" -> LiveBadge()
                    thumb != null -> AsyncImage(
                        thumb,
                        contentDescription = null,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier
                            .width(if (n.video?.isShort == true) 40.dp else 88.dp)
                            .height(if (n.video?.isShort == true) 64.dp else 50.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .background(MeshTubeTheme.colors.placeholder),
                    )
                }
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }, shape = PopupMenuShape) {
                if (unread) {
                    DropdownMenuItem(
                        text = { Text(stringResource(R.string.notifications_mark_read)) },
                        leadingIcon = { Icon(Icons.Outlined.DoneAll, null) },
                        onClick = {
                            menu = false
                            onMarkRead()
                        },
                    )
                }
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.notifications_delete)) },
                    leadingIcon = { Icon(Icons.Outlined.Delete, null) },
                    onClick = {
                        menu = false
                        onDelete()
                    },
                )
            }
        }
    }
}

/** Text je Art wie in der Glocke des Webs: Name des Auslösers fett, dann was passiert ist (mit Titel bzw. Auszug). */
@Composable
private fun notificationText(n: Notification): AnnotatedString {
    val title = n.video?.title.orEmpty()
    val excerpt = n.excerpt.orEmpty()
    val channel = n.actor?.name ?: stringResource(R.string.notifications_some_channel)
    val someone = n.actor?.name ?: stringResource(R.string.notifications_someone)
    val (actor, rest) = when (n.type) {
        "live" -> channel to stringResource(R.string.notifications_is_live)
        "vod-ready" -> null to stringResource(R.string.notifications_vod_ready, title)
        "new-video" -> channel to stringResource(if (n.video?.isShort == true) R.string.notifications_new_short else R.string.notifications_new_video, title)
        // Live-Einladungen hängen an keinem Video – mit dem Video-Text bliebe der Titel leer.
        "collab-invite" -> channel to if (n.video != null) stringResource(R.string.notifications_collab_invite, title) else stringResource(R.string.notifications_live_collab_invite)
        "collab-accepted" -> channel to if (n.video != null) stringResource(R.string.notifications_collab_accepted, title) else stringResource(R.string.notifications_live_collab_accepted)
        "video-comment" -> someone to stringResource(R.string.notifications_video_comment, excerpt)
        "comment-mention" -> someone to stringResource(R.string.notifications_comment_mention, excerpt)
        else -> someone to stringResource(R.string.notifications_comment_reply, excerpt)
    }
    return buildAnnotatedString {
        if (actor != null) {
            withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(actor) }
            append(' ')
        }
        append(rest)
    }
}
