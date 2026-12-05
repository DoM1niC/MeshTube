package eu.threedns.meshtube.ui.studio.insights

import android.content.ClipData
import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.automirrored.outlined.Comment
import androidx.compose.material.icons.automirrored.outlined.Reply
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.ThumbUp
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.DeleteSweep
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.Public
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.ThumbUp
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconToggleButton
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.toClipEntry
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import coil3.compose.AsyncImage
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.Comment
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.LoadMoreEffect
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.Page
import eu.threedns.meshtube.ui.components.Pager
import eu.threedns.meshtube.ui.components.PopupMenuShape
import eu.threedns.meshtube.ui.components.RichText
import eu.threedns.meshtube.ui.components.resolveUrl
import eu.threedns.meshtube.ui.components.thumbVariant
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.home.CenteredColumn
import eu.threedns.meshtube.ui.home.ListScaffold
import eu.threedns.meshtube.ui.home.PagerFooter
import eu.threedns.meshtube.ui.home.readableWidth
import eu.threedns.meshtube.ui.home.rememberToaster
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Shorts
import eu.threedns.meshtube.ui.nav.StudioComments
import eu.threedns.meshtube.ui.nav.Watch
import eu.threedns.meshtube.ui.settings.ConfirmDialog
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Höchstlänge eines Kommentars (wie der Server: 1–2000 Zeichen). */
private const val MAX_COMMENT_LENGTH = 2000

/**
 * Kommentare zu den eigenen Videos (lokal und föderiert), wie /studio/comments im Web: Suche über Text, Konto und
 * Videotitel, Sortierung auf dem Server, Nachladen beim Scrollen. Antworten, „Gefällt mir“, Löschen und „alle
 * Kommentare dieses Kontos löschen“ wirken sofort in der Liste.
 */
/** [channelId] = nur die Kommentare eines Kanals (aus Studio → Kanal), null = alle eigenen. */
class StudioCommentsViewModel(private val container: AppContainer, private val channelId: String? = null) : ViewModel() {
    private val api get() = container.api

    var query by mutableStateOf("")
        private set
    var sort by mutableStateOf(StudioCommentSort.NEWEST)
        private set
    var total by mutableLongStateOf(0L)
        private set

    val listState = LazyListState()

    // Der Server blättert per Offset. Wird hier etwas gelöscht, rückt alles danach auf – ohne Ausgleich übersprünge
    // die nächste Seite genau so viele Kommentare.
    private var removedSinceLoad = 0

    val pager = Pager<StudioComment>(viewModelScope, key = { it.id }) { next ->
        if (next == null) removedSinceLoad = 0
        val offset = next?.toLongOrNull()?.let { (it - removedSinceLoad).coerceAtLeast(0) }
        val page = api.studioComments(query, offset, sort, channelId)
        removedSinceLoad = 0
        total = page.total
        Page(page.items, page.nextCursor?.toString())
    }

    /** Kommentar, unter dem gerade geantwortet wird (Eingabe direkt in seiner Karte). */
    var replyTo by mutableStateOf<String?>(null)
        private set
    var replyText by mutableStateOf(TextFieldValue(""))
    var sending by mutableStateOf(false)
        private set

    private var searchJob: Job? = null

    init {
        pager.refresh()
    }

    /** Suche mit kurzer Verzögerung – nicht bei jedem Buchstaben eine Anfrage. */
    fun onQueryChange(value: String) {
        query = value
        searchJob?.cancel()
        searchJob = viewModelScope.launch {
            delay(350)
            pager.refresh()
        }
    }

    fun searchNow() {
        searchJob?.cancel()
        pager.refresh()
    }

    fun selectSort(value: StudioCommentSort) {
        if (value == sort) return
        sort = value
        pager.refresh()
    }

    /** Antwort beginnen; unter einer Antwort mit @Erwähnung (es gibt nur eine Antwort-Ebene, wie im Kommentar-Sheet). */
    fun startReply(comment: StudioComment) {
        replyTo = comment.id
        val mention = if (comment.parentId != null) "@${comment.author.displayName} " else ""
        replyText = TextFieldValue(mention, TextRange(mention.length))
    }

    fun cancelReply() {
        replyTo = null
        replyText = TextFieldValue("")
    }

    fun sendReply(comment: StudioComment, onSent: () -> Unit, onError: (Throwable) -> Unit) {
        val text = replyText.text.trim()
        if (text.isEmpty() || sending) return
        sending = true
        viewModelScope.launch {
            try {
                // Der Server hängt Antworten auf Antworten selbst an den obersten Kommentar.
                val created = api.addComment(comment.video.id, text, comment.id)
                cancelReply()
                // Nur dort einfügen, wo sie der Server auch einsortieren würde: neueste zuerst, ohne Suche.
                if (sort == StudioCommentSort.NEWEST && query.isBlank()) {
                    pager.update { listOf(created.toStudio(comment.video)) + it }
                    total += 1
                }
                onSent()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                onError(e)
            } finally {
                sending = false
            }
        }
    }

    /**
     * „Gefällt mir“ umschalten. Die Liste kennt die eigene Reaktion anfangs nicht ([StudioComment.reactionKnown]):
     * Dann SETZT der erste Klick nur, danach schaltet jeder weitere um – mit dem Stand, den der Server zurückmeldet.
     */
    fun toggleLike(comment: StudioComment, onError: (Throwable) -> Unit) {
        val liked = comment.reactionKnown && comment.myReaction == "like"
        val optimistic = when {
            liked -> comment.copy(myReaction = null, likes = (comment.likes - 1).coerceAtLeast(0))
            comment.reactionKnown -> comment.copy(myReaction = "like", likes = comment.likes + 1)
            else -> comment.copy(myReaction = "like")
        }
        replace(comment.id) { optimistic }
        viewModelScope.launch {
            try {
                val result = api.reactStudioComment(comment.id, "like", toggle = liked)
                replace(comment.id) { it.copy(likes = result.likes, myReaction = result.myReaction, reactionKnown = true) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                replace(comment.id) { comment }
                onError(e)
            }
        }
    }

    /** Löschen (mit allen Antworten, wie der Server). */
    fun delete(comment: StudioComment, onDone: () -> Unit, onError: (Throwable) -> Unit) {
        viewModelScope.launch {
            try {
                api.deleteComment(comment.id)
                val before = pager.items.size
                pager.update { list -> list.filterNot { it.id == comment.id || it.parentId == comment.id } }
                val removed = before - pager.items.size
                removedSinceLoad += removed
                total = (total - removed).coerceAtLeast(0)
                if (replyTo == comment.id) cancelReply()
                onDone()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                onError(e)
            }
        }
    }

    /** Alle Kommentare des Autors auf den eigenen Videos löschen – danach von vorn, die Lücken sind überall. */
    fun purgeAuthor(comment: StudioComment, onDone: (Int) -> Unit, onError: (Throwable) -> Unit) {
        viewModelScope.launch {
            try {
                val result = api.purgeAuthorComments(comment.author.id)
                cancelReply()
                pager.refresh()
                onDone(result.deleted)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                onError(e)
            }
        }
    }

    private fun replace(id: String, transform: (StudioComment) -> StudioComment) {
        pager.update { list -> list.map { if (it.id == id) transform(it) else it } }
    }
}

/** Antwort des Servers ([Comment]) als Zeile der Studio-Liste. */
private fun Comment.toStudio(video: StudioCommentVideo) = StudioComment(
    id = id,
    text = text,
    createdAt = createdAt,
    parentId = parentId,
    likes = likes,
    author = StudioCommentAuthor(author.id, author.displayName, author.avatarUrl, author.domain),
    video = video,
    myReaction = myReaction,
    reactionKnown = true,
)

@Composable
internal fun StudioCommentsScreenImpl(route: StudioComments) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val user by container.account.user.collectAsStateWithLifecycle()
    val toaster = rememberToaster()
    val vm = if (user != null) viewModel { StudioCommentsViewModel(container, route.channelId) } else null
    var confirmDelete by remember { mutableStateOf<StudioComment?>(null) }
    var confirmPurge by remember { mutableStateOf<StudioComment?>(null) }

    ListScaffold(title = stringResource(R.string.studio_comments)) { padding ->
        if (vm == null) {
            InsightsLoginPrompt(Modifier.padding(padding))
            return@ListScaffold
        }
        Column(Modifier.fillMaxSize().padding(top = padding.calculateTopPadding())) {
            CenteredColumn(Modifier.weight(1f)) {
                Column(Modifier.readableWidth()) {
                    CommentsFilterBar(vm)
                    PullToRefreshBox(
                        isRefreshing = vm.pager.refreshing,
                        onRefresh = { vm.pager.refresh(pull = true) },
                        modifier = Modifier.fillMaxSize(),
                    ) {
                        CommentsList(
                            vm,
                            myId = user?.id,
                            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = padding.calculateBottomPadding() + 24.dp),
                            onOpen = { c ->
                                // Gezielt zum Kommentar: Watch-Seite bzw. Shorts öffnen die Kommentare und heben ihn hervor.
                                nav.open(if (c.video.isShort) Shorts(startId = c.video.id, commentId = c.id) else Watch(c.video.id, commentId = c.id))
                            },
                            onDelete = { confirmDelete = it },
                            onPurge = { confirmPurge = it },
                        )
                    }
                }
            }
        }
    }

    val deleting = confirmDelete
    if (deleting != null && vm != null) {
        ConfirmDialog(
            title = stringResource(R.string.studio_insights_delete_title),
            text = stringResource(R.string.studio_insights_delete_text, deleting.authorLabel),
            confirm = stringResource(R.string.common_delete),
            icon = Icons.Outlined.Delete,
            onConfirm = {
                vm.delete(deleting, onDone = { toaster.show(R.string.studio_insights_deleted) }, onError = { toaster.error(it) })
            },
            onDismiss = { confirmDelete = null },
        )
    }
    val purging = confirmPurge
    if (purging != null && vm != null) {
        val resources = LocalResources.current
        ConfirmDialog(
            title = stringResource(R.string.studio_insights_purge_title),
            text = stringResource(R.string.studio_insights_purge_text, purging.authorLabel),
            confirm = stringResource(R.string.studio_insights_purge_confirm),
            icon = Icons.Outlined.DeleteSweep,
            onConfirm = {
                vm.purgeAuthor(
                    purging,
                    onDone = { n -> toaster.show(resources.getQuantityString(R.plurals.studio_insights_purged, n, n)) },
                    onError = { toaster.error(it) },
                )
            },
            onDismiss = { confirmPurge = null },
        )
    }
}

/** Suche, Sortierung und Anzahl über der Liste (bleiben beim Scrollen stehen – auch für die Fernbedienung erreichbar). */
@Composable
private fun CommentsFilterBar(vm: StudioCommentsViewModel) {
    val focus = LocalFocusManager.current
    Column(Modifier.fillMaxWidth().padding(top = 8.dp)) {
        OutlinedTextField(
            value = vm.query,
            onValueChange = vm::onQueryChange,
            placeholder = { Text(stringResource(R.string.studio_insights_comments_search), maxLines = 1, overflow = TextOverflow.Ellipsis) },
            leadingIcon = { Icon(Icons.Outlined.Search, null) },
            trailingIcon = if (vm.query.isNotEmpty()) {
                {
                    IconButton(onClick = {
                        vm.onQueryChange("")
                        vm.searchNow()
                    }) { Icon(Icons.Outlined.Close, stringResource(R.string.studio_insights_comments_clear)) }
                }
            } else {
                null
            },
            singleLine = true,
            shape = RoundedCornerShape(28.dp),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search).tvSafe(),
            keyboardActions = KeyboardActions(onSearch = {
                vm.searchNow()
                focus.clearFocus()
            }),
            colors = TextFieldDefaults.colors(
                focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                focusedIndicatorColor = Color.Transparent,
                unfocusedIndicatorColor = Color.Transparent,
            ),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).tvDpadExit(),
        )
        Row(
            Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            StudioCommentSort.entries.forEach { option ->
                FilterChip(selected = vm.sort == option, onClick = { vm.selectSort(option) }, label = { Text(stringResource(option.label)) })
            }
        }
        if (vm.pager.loaded) {
            Text(
                pluralStringResource(
                    R.plurals.studio_insights_comments_count,
                    vm.total.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(),
                    InsightsFormat.integer(vm.total),
                ),
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(start = 20.dp, end = 20.dp, bottom = 8.dp),
            )
        }
    }
}

@Composable
private fun CommentsList(
    vm: StudioCommentsViewModel,
    myId: String?,
    contentPadding: PaddingValues,
    onOpen: (StudioComment) -> Unit,
    onDelete: (StudioComment) -> Unit,
    onPurge: (StudioComment) -> Unit,
) {
    val pager = vm.pager
    val toaster = rememberToaster()
    LoadMoreEffect(vm.listState, pager)
    val items = pager.items
    when {
        items.isEmpty() && pager.error != null && !pager.loading -> ErrorBox(pager.error, onRetry = { pager.refresh() })
        items.isEmpty() && (!pager.loaded || pager.loading) -> LoadingBox()
        items.isEmpty() -> EmptyBox(
            if (vm.query.isBlank()) stringResource(R.string.studio_insights_comments_empty) else stringResource(R.string.studio_insights_comments_no_match, vm.query.trim()),
            if (vm.query.isBlank()) stringResource(R.string.studio_insights_comments_empty_hint) else null,
            icon = Icons.AutoMirrored.Outlined.Comment,
        )
        else -> LazyColumn(
            state = vm.listState,
            modifier = Modifier.fillMaxSize(),
            contentPadding = contentPadding,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            items(items, key = { it.id }, contentType = { "comment" }) { comment ->
                StudioCommentCard(
                    comment = comment,
                    vm = vm,
                    canPurge = comment.author.id != "remote" && comment.author.id != myId,
                    onOpen = { onOpen(comment) },
                    onDelete = { onDelete(comment) },
                    onPurge = { onPurge(comment) },
                    onError = { toaster.error(it) },
                    onSent = { toaster.show(R.string.studio_insights_reply_sent) },
                    modifier = Modifier.animateItem(),
                )
            }
            item("footer") { PagerFooter(pager) }
        }
    }
}

/**
 * Eine Karte: oben das kommentierte Video, darunter Autor (föderiert als `name@instanz`), Zeit und Text, unten
 * „Gefällt mir“ und „Antworten“. Antippen springt zum Kommentar im Video, langes Drücken (auch per Fernbedienung)
 * öffnet dasselbe Menü wie ⋮.
 */
@Composable
private fun StudioCommentCard(
    comment: StudioComment,
    vm: StudioCommentsViewModel,
    canPurge: Boolean,
    onOpen: () -> Unit,
    onDelete: () -> Unit,
    onPurge: () -> Unit,
    onError: (Throwable) -> Unit,
    onSent: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val nav = LocalNavigator.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    val toaster = rememberToaster()
    var menu by remember { mutableStateOf(false) }
    val replying = vm.replyTo == comment.id
    val video = comment.video

    Surface(modifier.fillMaxWidth(), shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surfaceContainerLow) {
        Column(
            Modifier
                .combinedClickable(onClick = onOpen, onLongClick = { menu = true })
                .padding(start = 16.dp, top = 12.dp, bottom = 8.dp, end = 4.dp),
        ) {
            // Kommentiertes Video
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    Modifier
                        .width(72.dp)
                        .aspectRatio(16f / 9f)
                        .clip(RoundedCornerShape(8.dp))
                        .background(MeshTubeTheme.colors.placeholder),
                ) {
                    AsyncImage(
                        thumbVariant(resolveUrl(video.thumbnailUrl), 320),
                        contentDescription = null,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize(),
                    )
                }
                Text(
                    video.title,
                    style = MaterialTheme.typography.labelLarge,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f).padding(horizontal = 12.dp),
                )
                if (video.isShort) ShortTag()
                Box {
                    IconButton(onClick = { menu = true }) {
                        Icon(Icons.Filled.MoreVert, stringResource(R.string.studio_insights_comment_actions, comment.authorLabel))
                    }
                    CommentMenu(
                        expanded = menu,
                        onDismiss = { menu = false },
                        canPurge = canPurge,
                        onOpen = onOpen,
                        onReply = { vm.startReply(comment) },
                        onCopy = {
                            scope.launch {
                                bestEffort { clipboard.setClipEntry(ClipData.newPlainText(comment.author.displayName, comment.text).toClipEntry()) }
                                toaster.show(R.string.studio_insights_copied)
                            }
                        },
                        onDelete = onDelete,
                        onPurge = onPurge,
                    )
                }
            }

            // Autor und Zeit
            Row(Modifier.padding(top = 10.dp, end = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                ChannelAvatar(comment.author.avatarUrl, comment.author.displayName, 28.dp)
                Spacer(Modifier.width(10.dp))
                Text(
                    comment.authorLabel,
                    style = MaterialTheme.typography.labelLarge,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (comment.isRemoteAuthor) {
                    Spacer(Modifier.width(4.dp))
                    Icon(
                        Icons.Outlined.Public,
                        stringResource(R.string.video_federated),
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(14.dp),
                    )
                }
                Text(
                    " · " + Format.relative(comment.createdAt),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                )
            }

            // Text (Links, Zeitmarken, #Tags, @Erwähnungen); Zeitmarken springen im Video an die Stelle.
            if (comment.parentId != null) {
                Text(
                    stringResource(R.string.studio_insights_reply_badge),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier
                        .padding(top = 8.dp)
                        .clip(RoundedCornerShape(50))
                        .background(MaterialTheme.colorScheme.surfaceContainerHighest)
                        .padding(horizontal = 8.dp, vertical = 2.dp),
                )
            }
            RichText(
                comment.text,
                style = MaterialTheme.typography.bodyMedium,
                maxLines = 12,
                onTimestamp = if (video.isShort) null else { seconds -> nav.open(Watch(video.id, startSeconds = seconds)) },
                modifier = Modifier.padding(top = 6.dp, end = 12.dp),
            )

            // Aktionen
            Row(verticalAlignment = Alignment.CenterVertically) {
                val liked = comment.myReaction == "like"
                IconToggleButton(checked = liked, onCheckedChange = { vm.toggleLike(comment, onError) }) {
                    Icon(if (liked) Icons.Filled.ThumbUp else Icons.Outlined.ThumbUp, stringResource(R.string.studio_insights_like), Modifier.size(18.dp))
                }
                if (comment.likes > 0) {
                    Text(Format.compact(comment.likes), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                Spacer(Modifier.width(8.dp))
                TextButton(onClick = { if (replying) vm.cancelReply() else vm.startReply(comment) }) {
                    Text(stringResource(R.string.studio_insights_reply))
                }
            }

            if (replying) ReplyComposer(vm, comment, onSent, onError)
        }
    }
}

@Composable
private fun CommentMenu(
    expanded: Boolean,
    onDismiss: () -> Unit,
    canPurge: Boolean,
    onOpen: () -> Unit,
    onReply: () -> Unit,
    onCopy: () -> Unit,
    onDelete: () -> Unit,
    onPurge: () -> Unit,
) {
    DropdownMenu(expanded = expanded, onDismissRequest = onDismiss, shape = PopupMenuShape) {
        MenuEntry(R.string.studio_insights_go_to_video, Icons.Outlined.PlayArrow, onDismiss, action = onOpen)
        MenuEntry(R.string.studio_insights_reply, Icons.AutoMirrored.Outlined.Reply, onDismiss, action = onReply)
        MenuEntry(R.string.studio_insights_copy, Icons.Outlined.ContentCopy, onDismiss, action = onCopy)
        MenuEntry(R.string.studio_insights_delete, Icons.Outlined.Delete, onDismiss, danger = true, action = onDelete)
        if (canPurge) MenuEntry(R.string.studio_insights_purge, Icons.Outlined.DeleteSweep, onDismiss, danger = true, action = onPurge)
    }
}

@Composable
private fun MenuEntry(@StringRes label: Int, icon: ImageVector, onDismiss: () -> Unit, danger: Boolean = false, action: () -> Unit) {
    val tint = if (danger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant
    DropdownMenuItem(
        text = { Text(stringResource(label), color = if (danger) MaterialTheme.colorScheme.error else Color.Unspecified) },
        leadingIcon = { Icon(icon, null, tint = tint) },
        onClick = {
            onDismiss()
            action()
        },
    )
}

/** Antwort direkt unter dem Kommentar: Feld mit Fokus, Senden, Abbrechen. */
@Composable
private fun ReplyComposer(vm: StudioCommentsViewModel, comment: StudioComment, onSent: () -> Unit, onError: (Throwable) -> Unit) {
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { bestEffort { focus.requestFocus() } }
    Column(Modifier.fillMaxWidth().padding(end = 12.dp, bottom = 4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = vm.replyText,
                onValueChange = { if (it.text.length <= MAX_COMMENT_LENGTH) vm.replyText = it },
                placeholder = { Text(stringResource(R.string.studio_insights_reply_placeholder, comment.author.displayName), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                maxLines = 5,
                enabled = !vm.sending,
                shape = RoundedCornerShape(24.dp),
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences).tvSafe(),
                colors = TextFieldDefaults.colors(
                    focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                    unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                    disabledContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                    focusedIndicatorColor = Color.Transparent,
                    unfocusedIndicatorColor = Color.Transparent,
                    disabledIndicatorColor = Color.Transparent,
                ),
                modifier = Modifier.weight(1f).focusRequester(focus).tvDpadExit(),
            )
            Spacer(Modifier.width(8.dp))
            FilledIconButton(
                onClick = { vm.sendReply(comment, onSent, onError) },
                enabled = vm.replyText.text.isNotBlank() && !vm.sending,
            ) {
                if (vm.sending) {
                    LoadingIndicator(Modifier.size(24.dp))
                } else {
                    Icon(Icons.AutoMirrored.Filled.Send, stringResource(R.string.studio_insights_reply_send))
                }
            }
        }
        TextButton(onClick = vm::cancelReply, modifier = Modifier.align(Alignment.End)) { Text(stringResource(R.string.common_cancel)) }
    }
}
