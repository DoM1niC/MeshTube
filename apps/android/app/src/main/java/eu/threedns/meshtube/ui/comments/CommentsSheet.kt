package eu.threedns.meshtube.ui.comments

import android.content.ClipData
import android.widget.Toast
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.ThumbDown
import androidx.compose.material.icons.filled.ThumbUp
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Public
import androidx.compose.material.icons.outlined.ThumbDown
import androidx.compose.material.icons.outlined.ThumbUp
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconToggleButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.toClipEntry
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.Comment
import eu.threedns.meshtube.data.api.PublicUser
import eu.threedns.meshtube.player.PlaybackItem
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.LoadMoreEffect
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.LoadingFooter
import eu.threedns.meshtube.ui.components.PopupMenuShape
import eu.threedns.meshtube.ui.components.RichText
import eu.threedns.meshtube.ui.components.emoji.EmojiInputPanel
import eu.threedns.meshtube.ui.components.emoji.EmojiShortcodeSuggestions
import eu.threedns.meshtube.ui.components.emoji.EmojiToggleButton
import eu.threedns.meshtube.ui.components.emoji.rememberEmojiInputState
import eu.threedns.meshtube.ui.components.rememberFullSheetState
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Login
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private const val MAX_COMMENT_LENGTH = 2000

/** Wie viele Seiten nachgeladen werden, um einen Kommentar aus einer Benachrichtigung zu finden. */
private const val HIGHLIGHT_EXTRA_PAGES = 5

/** Kommentare als Bottom-Sheet in voller Höhe (Watch-Seite auf dem Handy bzw. hochkant, Shorts). */
@Composable
fun CommentsSheet(videoId: String, remote: Boolean, highlightCommentId: String? = null, onDismiss: () -> Unit, channelId: String? = null) {
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberFullSheetState()) {
        CommentsPanel(videoId, remote, highlightCommentId, onDismiss, Modifier.fillMaxHeight(), channelId)
    }
}

/**
 * Kopf, Liste und Eingabe der Kommentare – im [CommentsSheet] oder als Spalte neben dem Video (Watch-Seite auf breiten
 * Bildschirmen, wie YouTube auf dem Tablet: das Video bleibt sichtbar). [highlightCommentId] = aus einer
 * Benachrichtigung: Strang aufklappen, hinscrollen, kurz einfärben (notfalls ein paar Seiten nachladen, bis er
 * auftaucht). Zeitstempel in Kommentaren springen im gemeinsamen Player, sofern dort gerade dieses Video läuft.
 */
@Composable
fun CommentsPanel(
    videoId: String,
    remote: Boolean,
    highlightCommentId: String?,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    /** Kanal des Videos (spart die Nachfrage, wer löschen darf). */
    channelId: String? = null,
) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val user by container.account.user.collectAsStateWithLifecycle()
    val current by container.player.current.collectAsStateWithLifecycle()
    val state = remember(videoId, remote) { CommentsState(container, videoId, remote, scope, channelId) }
    val listState = rememberLazyListState()
    var confirmDelete by remember { mutableStateOf<Comment?>(null) }
    var highlighted by remember { mutableStateOf<String?>(null) }
    var highlightHandled by remember { mutableStateOf(false) }
    var extraPages by remember { mutableIntStateOf(0) }
    val pager = state.pager

    LaunchedEffect(state) { state.start() }
    LoadMoreEffect(listState, pager)

    val playingHere = current?.let { it.id == videoId && it.kind == (if (remote) PlaybackItem.Kind.REMOTE else PlaybackItem.Kind.VIDEO) } == true
    val onTimestamp: ((Long) -> Unit)? = if (playingHere) {
        { s ->
            container.player.player.seekTo(s * 1000)
            container.player.player.play()
        }
    } else {
        null
    }
    val headerItems = if (remote) 1 else 0

    // Hervorgehobener Kommentar: sobald er geladen ist, Strang auf, hinscrollen, 4 s einfärben.
    LaunchedEffect(pager.items, pager.loading, pager.loaded) {
        val target = highlightCommentId ?: return@LaunchedEffect
        if (highlightHandled || pager.loading || !pager.loaded) return@LaunchedEffect
        val index = pager.items.indexOfFirst { c -> c.id == target || c.replies.any { it.id == target } }
        if (index < 0) {
            if (!pager.endReached && extraPages < HIGHLIGHT_EXTRA_PAGES) {
                extraPages++
                pager.loadMore()
            } else {
                highlightHandled = true
            }
            return@LaunchedEffect
        }
        highlightHandled = true
        val parent = pager.items[index]
        if (parent.id != target) state.expanded[parent.id] = true
        bestEffort { listState.animateScrollToItem(index + headerItems) }
        highlighted = target
    }
    // Eigener Effekt: Ein Nachladen während der 4 s bräche sonst das Zurücksetzen ab (Kommentar bliebe eingefärbt).
    LaunchedEffect(highlighted) {
        if (highlighted != null) {
            delay(4_000)
            highlighted = null
        }
    }

    val unknownError = stringResource(R.string.common_error_unknown)
    val saveFailed = stringResource(R.string.comments_save_failed)
    val deleteFailed = stringResource(R.string.comments_delete_failed)
    val reactionFailed = stringResource(R.string.comments_reaction_failed)
    val deletedText = stringResource(R.string.comments_deleted)

    fun toast(text: String?) = Toast.makeText(context, text ?: unknownError, Toast.LENGTH_SHORT).show()

    /** Meldung des Servers (schon übersetzt) oder ein eigener Satz. */
    fun failed(e: Throwable, fallback: String) = toast(e.message?.takeIf { it.isNotBlank() } ?: fallback)

    Column(modifier) {
        Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.comments_title), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
            if (state.total > 0) {
                Text(
                    Format.compact(state.total),
                    style = MaterialTheme.typography.titleMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(start = 8.dp),
                )
            }
            Spacer(Modifier.weight(1f))
            IconButton(onClick = onDismiss) { Icon(Icons.Filled.Close, stringResource(R.string.comments_close)) }
        }
        HorizontalDivider()
        Box(Modifier.weight(1f).fillMaxWidth()) {
            when {
                pager.error != null && pager.items.isEmpty() -> ErrorBox(pager.error, onRetry = { pager.refresh() })
                !pager.loaded && pager.items.isEmpty() -> LoadingBox()
                pager.items.isEmpty() -> EmptyBox(stringResource(R.string.comments_empty), icon = Icons.Outlined.ChatBubbleOutline)
                else -> LazyColumn(state = listState, modifier = Modifier.fillMaxWidth()) {
                    if (remote) {
                        item(key = "federated-note") {
                            Row(Modifier.padding(horizontal = 20.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                                Icon(Icons.Outlined.Public, null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                                Spacer(Modifier.width(8.dp))
                                Text(
                                    stringResource(R.string.comments_federated_note),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                    items(pager.items, key = { it.id }) { comment ->
                        CommentThread(
                            comment = comment,
                            state = state,
                            user = user,
                            highlighted = highlighted,
                            onTimestamp = onTimestamp,
                            onDelete = { confirmDelete = it },
                            onError = { failed(it, reactionFailed) },
                        )
                    }
                    if (pager.loading) item(key = "loading") { LoadingFooter() }
                }
            }
        }
        HorizontalDivider()
        Composer(
            state = state,
            user = user,
            onSignIn = {
                onDismiss()
                nav.open(Login())
            },
            onError = { failed(it, saveFailed) },
        )
    }

    confirmDelete?.let { c ->
        val replies = if (c.parentId == null) c.replies.size else 0
        AlertDialog(
            onDismissRequest = { confirmDelete = null },
            icon = { Icon(Icons.Outlined.Delete, null) },
            title = { Text(stringResource(R.string.comments_delete_title)) },
            text = {
                Text(
                    if (replies > 0) pluralStringResource(R.plurals.comments_delete_message_replies, replies, replies)
                    else stringResource(R.string.comments_delete_message),
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    confirmDelete = null
                    state.delete(
                        c,
                        onError = { failed(it, deleteFailed) },
                        onDone = { toast(deletedText) },
                    )
                }) { Text(stringResource(R.string.comments_delete)) }
            },
            dismissButton = { TextButton(onClick = { confirmDelete = null }) { Text(stringResource(R.string.common_cancel)) } },
        )
    }
}

/** Top-Level-Kommentar mit aufklappbaren Antworten. */
@Composable
private fun CommentThread(
    comment: Comment,
    state: CommentsState,
    user: PublicUser?,
    highlighted: String?,
    onTimestamp: ((Long) -> Unit)?,
    onDelete: (Comment) -> Unit,
    onError: (Throwable) -> Unit,
) {
    Column(Modifier.fillMaxWidth()) {
        CommentItem(comment, state, user, highlighted == comment.id, 36.dp, onTimestamp, onDelete, onError)
        val replies = comment.replies
        if (replies.isNotEmpty()) {
            val open = state.expanded[comment.id] == true
            TextButton(
                onClick = { state.expanded[comment.id] = !open },
                modifier = Modifier.padding(start = 60.dp),
            ) {
                Icon(if (open) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore, null, Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text(if (open) stringResource(R.string.comments_hide_replies) else pluralStringResource(R.plurals.comments_show_replies, replies.size, replies.size))
            }
            if (open) {
                Column(Modifier.padding(start = 48.dp)) {
                    replies.forEach { reply ->
                        CommentItem(reply, state, user, highlighted == reply.id, 26.dp, onTimestamp, onDelete, onError)
                    }
                }
            }
        }
    }
}

@Composable
private fun CommentItem(
    comment: Comment,
    state: CommentsState,
    user: PublicUser?,
    highlighted: Boolean,
    avatarSize: Dp,
    onTimestamp: ((Long) -> Unit)?,
    onDelete: (Comment) -> Unit,
    onError: (Throwable) -> Unit,
) {
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var menu by remember { mutableStateOf(false) }
    val background by animateColorAsState(
        if (highlighted) MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.6f) else Color.Transparent,
        animationSpec = tween(600),
        label = "highlight",
    )
    val canEdit = state.canEdit(comment, user)
    val canDelete = state.canDelete(comment, user)

    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 8.dp, vertical = 2.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(background)
            .padding(start = 8.dp, top = 8.dp, bottom = 4.dp),
    ) {
        ChannelAvatar(comment.author.avatarUrl, comment.author.displayName, avatarSize)
        Column(Modifier.weight(1f).padding(start = 12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                val name = comment.author.domain?.let { "${comment.author.displayName}@$it" } ?: comment.author.displayName
                Text(
                    name,
                    style = MaterialTheme.typography.labelLarge,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                val edited = stringResource(R.string.comments_edited)
                Text(
                    buildString {
                        append(" · ")
                        append(Format.relative(comment.createdAt))
                        if (comment.editedAt != null) {
                            append(' ')
                            append(edited)
                        }
                    },
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                )
            }
            RichText(comment.text, style = MaterialTheme.typography.bodyMedium, onTimestamp = onTimestamp, modifier = Modifier.padding(top = 2.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (!state.remote) {
                    val liked = comment.myReaction == "like"
                    val disliked = comment.myReaction == "dislike"
                    IconToggleButton(checked = liked, onCheckedChange = {
                        if (user == null) nav.open(Login()) else state.react(comment, "like", onError)
                    }) {
                        Icon(if (liked) Icons.Filled.ThumbUp else Icons.Outlined.ThumbUp, stringResource(R.string.comments_like), Modifier.size(18.dp))
                    }
                    if (comment.likes > 0) {
                        Text(Format.compact(comment.likes), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    IconToggleButton(checked = disliked, onCheckedChange = {
                        if (user == null) nav.open(Login()) else state.react(comment, "dislike", onError)
                    }) {
                        Icon(if (disliked) Icons.Filled.ThumbDown else Icons.Outlined.ThumbDown, stringResource(R.string.comments_dislike), Modifier.size(18.dp))
                    }
                }
                TextButton(onClick = {
                    if (user == null) {
                        nav.open(Login())
                    } else {
                        state.editing = null
                        state.replyTo = comment
                    }
                }) { Text(stringResource(R.string.comments_reply)) }
            }
        }
        Box {
            IconButton(onClick = { menu = true }) { Icon(Icons.Filled.MoreVert, stringResource(R.string.comments_options), Modifier.size(20.dp)) }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }, shape = PopupMenuShape) {
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.comments_copy)) },
                    leadingIcon = { Icon(Icons.Outlined.ContentCopy, null) },
                    onClick = {
                        menu = false
                        scope.launch {
                            bestEffort { clipboard.setClipEntry(ClipData.newPlainText(comment.author.displayName, comment.text).toClipEntry()) }
                            Toast.makeText(context, R.string.comments_copied, Toast.LENGTH_SHORT).show()
                        }
                    },
                )
                if (canEdit) {
                    DropdownMenuItem(
                        text = { Text(stringResource(R.string.comments_edit)) },
                        leadingIcon = { Icon(Icons.Outlined.Edit, null) },
                        onClick = {
                            menu = false
                            state.replyTo = null
                            state.editing = comment
                        },
                    )
                }
                if (canDelete) {
                    DropdownMenuItem(
                        text = { Text(stringResource(R.string.comments_delete)) },
                        leadingIcon = { Icon(Icons.Outlined.Delete, null) },
                        onClick = {
                            menu = false
                            onDelete(comment)
                        },
                    )
                }
            }
        }
    }
}

/** Eingabezeile unten: neuer Kommentar, Antwort oder Bearbeitung; Gäste sehen den Anmelde-Hinweis. */
@Composable
private fun Composer(state: CommentsState, user: PublicUser?, onSignIn: () -> Unit, onError: (Throwable) -> Unit) {
    val scope = rememberCoroutineScope()
    val focus = remember { FocusRequester() }
    var text by rememberSaveable(stateSaver = TextFieldValue.Saver) { mutableStateOf(TextFieldValue("")) }

    // Antworten/Bearbeiten: Text vorbelegen und Tastatur öffnen.
    LaunchedEffect(state.replyTo, state.editing) {
        val edit = state.editing
        val reply = state.replyTo
        when {
            edit != null -> text = TextFieldValue(edit.text, TextRange(edit.text.length))
            reply != null && reply.parentId != null -> {
                val mention = "@${reply.author.displayName} "
                text = TextFieldValue(mention, TextRange(mention.length))
            }
            reply != null -> Unit
            else -> return@LaunchedEffect
        }
        bestEffort { focus.requestFocus() }
    }

    if (user == null) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.comments_sign_in_hint), style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
            TextButton(onClick = onSignIn) { Text(stringResource(R.string.common_sign_in)) }
        }
        return
    }

    val emoji = rememberEmojiInputState()
    val setText: (TextFieldValue) -> Unit = { if (it.text.length <= MAX_COMMENT_LENGTH) text = it }
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp)) {
        // `:name` am Cursor → Emoji-Vorschläge über dem Feld (wie im Web).
        EmojiShortcodeSuggestions(text, setText, Modifier.padding(bottom = 6.dp))
        val context = state.editing?.let { stringResource(R.string.comments_editing) }
            ?: state.replyTo?.let { stringResource(R.string.comments_replying_to, it.author.displayName) }
        if (context != null) {
            Row(Modifier.fillMaxWidth().padding(start = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    context,
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.primary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                TextButton(onClick = {
                    state.replyTo = null
                    state.editing = null
                    text = TextFieldValue("")
                }) { Text(stringResource(R.string.comments_cancel_reply)) }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            ChannelAvatar(user.avatarUrl, user.displayName, 32.dp)
            OutlinedTextField(
                value = text,
                onValueChange = setText,
                placeholder = {
                    Text(stringResource(if (state.replyTo != null) R.string.comments_reply_placeholder else R.string.comments_add_placeholder))
                },
                trailingIcon = { EmojiToggleButton(emoji) },
                interactionSource = emoji.interactionSource,
                maxLines = 5,
                shape = RoundedCornerShape(24.dp),
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences).tvSafe(),
                colors = TextFieldDefaults.colors(
                    focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                    unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                    focusedIndicatorColor = Color.Transparent,
                    unfocusedIndicatorColor = Color.Transparent,
                ),
                modifier = Modifier.weight(1f).padding(horizontal = 10.dp).focusRequester(focus).tvDpadExit(),
            )
            FilledIconButton(
                onClick = {
                    scope.launch {
                        state.send(text.text)
                            .onSuccess { text = TextFieldValue("") }
                            .onFailure(onError)
                    }
                },
                enabled = text.text.isNotBlank() && !state.sending,
            ) {
                Icon(
                    Icons.AutoMirrored.Filled.Send,
                    stringResource(if (state.editing != null) R.string.comments_save else R.string.comments_send),
                )
            }
        }
        EmojiInputPanel(emoji, text, setText, Modifier.padding(top = 8.dp), bleed = 12.dp)
    }
}

/**
 * Kommentar-Vorschau auf der Watch-Seite (wie YouTube): „Kommentare 12“ und der neueste Kommentar, ohne Kommentare
 * ein Eingabe-Hinweis. Antippen öffnet das Sheet.
 */
@Composable
fun CommentsPreview(total: Long, first: Comment?, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val container = LocalContainer.current
    val user by container.account.user.collectAsStateWithLifecycle()
    Surface(
        onClick = onClick,
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surfaceContainer,
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.comments_title), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                if (total > 0) {
                    Text(
                        Format.compact(total),
                        style = MaterialTheme.typography.titleSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(start = 6.dp),
                    )
                }
            }
            if (first != null) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    ChannelAvatar(first.author.avatarUrl, first.author.displayName, 24.dp)
                    RichText(
                        first.text,
                        style = MaterialTheme.typography.bodyMedium,
                        maxLines = 2,
                        modifier = Modifier.weight(1f).padding(start = 10.dp),
                    )
                }
            } else {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    val u = user
                    if (u != null) ChannelAvatar(u.avatarUrl, u.displayName, 24.dp)
                    Surface(
                        shape = CircleShape,
                        color = MaterialTheme.colorScheme.surfaceContainerHighest,
                        modifier = Modifier.weight(1f).padding(start = if (u != null) 10.dp else 0.dp).height(32.dp),
                    ) {
                        Box(Modifier.padding(horizontal = 12.dp), contentAlignment = Alignment.CenterStart) {
                            Text(
                                stringResource(R.string.comments_preview_add),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
        }
    }
}
