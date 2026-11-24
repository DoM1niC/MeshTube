package eu.threedns.meshtube.ui.live

import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.automirrored.outlined.Chat
import androidx.compose.material.icons.outlined.AddReaction
import androidx.compose.material.icons.outlined.AlternateEmail
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.EmojiEmotions
import androidx.compose.material.icons.outlined.Group
import androidx.compose.material.icons.outlined.HourglassBottom
import androidx.compose.material.icons.outlined.PushPin
import androidx.compose.material.icons.outlined.Shield
import androidx.compose.material.icons.outlined.Timer
import androidx.compose.material.icons.outlined.VerifiedUser
import androidx.compose.material.icons.outlined.Videocam
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SmallFloatingActionButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.core.graphics.toColorInt
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.compose.AsyncImage
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ChatMember
import eu.threedns.meshtube.data.api.ChatMessage
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.emoji.EmojiInputPanel
import eu.threedns.meshtube.ui.components.emoji.EmojiInputState
import eu.threedns.meshtube.ui.components.emoji.EmojiShortcodeSuggestions
import eu.threedns.meshtube.ui.components.emoji.EmojiToggleButton
import eu.threedns.meshtube.ui.components.emoji.rememberEmojiInputState
import eu.threedns.meshtube.ui.components.rememberFullSheetState
import eu.threedns.meshtube.ui.components.rememberTvTextEntry
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvTextEntry
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Login
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.format.TextStyle
import java.time.temporal.ChronoUnit
import java.util.Locale

/**
 * Livechat als Panel (unter dem Player bzw. daneben): Verlauf mit automatischem Mitlaufen und „Neue Nachrichten“-Pille,
 * angepinnte Nachricht oben, Eingabe für Angemeldete (500 Zeichen, Slow-Mode-Hinweis), für Gäste Lesemodus mit
 * Anmelden-Hinweis bzw. – wenn der Streamer es erlaubt – Mitschreiben unter einem Gastnamen. Langes Drücken auf eine
 * Nachricht: Reaktionen, Erwähnen und (für Moderatoren) Löschen, Timeout, Bann, Anpinnen.
 */
@Composable
internal fun LiveChatPanel(
    chat: LiveChatClient,
    modifier: Modifier = Modifier,
    // Von außen, wenn der Bildschirm darauf reagiert (Sende-Seite: Das Chatblatt wächst mit offenem Fach wie mit Tastatur).
    emoji: EmojiInputState = rememberEmojiInputState(),
) {
    val container = LocalContainer.current
    val context = LocalContext.current
    val user by container.account.user.collectAsStateWithLifecycle()
    val emotes = rememberEmotes()
    // Mit Cursor (TextFieldValue): Emojis aus dem Fach und `:name`-Vorschläge setzen dort ein, wo man gerade schreibt.
    var draft by rememberSaveable(chat.streamId, stateSaver = TextFieldValue.Saver) { mutableStateOf(TextFieldValue("")) }
    var actionsFor by remember { mutableStateOf<ChatMessage?>(null) }
    var emotePicker by remember { mutableStateOf(false) }
    var membersOpen by remember { mutableStateOf(false) }
    // Flüster-Modus: Ziel gesetzt ⇒ die Eingabe geht privat an diese Person statt in den Chat.
    var whisperTo by remember(chat.streamId) { mutableStateOf<WhisperTarget?>(null) }
    val mention = { name: String -> draft = draftAtEnd((draft.text.trimEnd() + " @$name ").trimStart().take(ChatCommands.MAX_LENGTH)) }

    LaunchedEffect(chat) {
        chat.errors.collect { Toast.makeText(context, it, Toast.LENGTH_SHORT).show() }
    }

    Column(modifier) {
        ChatHeader(chat, onMembers = { membersOpen = true })
        HorizontalDivider()
        chat.pinned?.let { PinnedMessage(it, emotes, canUnpin = chat.canModerate, onUnpin = { chat.unpin() }) }
        // Aktionen nur, wo es welche gibt: Lesende Gäste bekämen sonst ein leeres Menü.
        ChatList(
            chat,
            emotes,
            Modifier.weight(1f),
            // Flüstern antippen = antworten (nur Angemeldete können flüstern).
            onWhisperReply = { target -> if (user != null) whisperTo = target },
        ) { if (user != null || chat.guestName != null || chat.canModerate) actionsFor = it }
        HorizontalDivider()
        when {
            user != null || chat.guestName != null -> ChatComposer(
                draft = draft,
                onDraft = { if (it.text.length <= ChatCommands.MAX_LENGTH) draft = it },
                connected = chat.connected,
                slowMode = chat.slowMode,
                guestName = chat.guestName.takeIf { user == null },
                hasEmotes = emotes.isNotEmpty(),
                onEmotes = { emotePicker = true },
                emoji = emoji,
                whisperTo = whisperTo?.displayName,
                onCancelWhisper = { whisperTo = null },
                onSend = {
                    val target = whisperTo
                    val sent = if (target != null) chat.sendWhisper(target.userId, draft.text) else chat.sendMessage(draft.text)
                    if (sent) {
                        draft = TextFieldValue("")
                    } else {
                        Toast.makeText(context, R.string.live_chat_not_connected, Toast.LENGTH_SHORT).show()
                    }
                },
            )
            chat.anonymousChat -> GuestJoin(chat)
            else -> ReadOnlyHint()
        }
    }

    actionsFor?.let { message ->
        MessageActions(
            chat = chat,
            message = message,
            loggedIn = user != null,
            onMention = { mention(message.displayName) },
            onWhisper = if (user != null && message.userId != chat.myUserId && message.role != "guest") {
                { whisperTo = WhisperTarget(message.userId, message.displayName) }
            } else {
                null
            },
            onDismiss = { actionsFor = null },
        )
    }
    if (membersOpen) {
        MembersSheet(
            chat = chat,
            // Erwähnen kann, wer schreiben darf; Flüstern nur mit Konto.
            canMention = user != null || chat.guestName != null,
            canWhisper = user != null,
            onMention = mention,
            onWhisper = { whisperTo = it },
            onDismiss = { membersOpen = false },
        )
    }
    if (emotePicker) {
        EmotePicker(emotes, onDismiss = { emotePicker = false }) { code ->
            draft = draftAtEnd((draft.text.trimEnd() + " :$code: ").trimStart().take(ChatCommands.MAX_LENGTH))
            emotePicker = false
        }
    }
}

/** Wem gerade geflüstert wird. */
private data class WhisperTarget(val userId: String, val displayName: String)

@Composable
private fun ChatHeader(chat: LiveChatClient, onMembers: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 4.dp, bottom = 4.dp).heightIn(min = 40.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(stringResource(R.string.live_chat_title), style = MaterialTheme.typography.titleSmall)
        Spacer(Modifier.width(8.dp))
        Box(
            Modifier
                .size(8.dp)
                .background(if (chat.connected) MeshTubeTheme.colors.watched else MaterialTheme.colorScheme.outline, CircleShape),
        )
        Spacer(Modifier.weight(1f))
        // Antippen öffnet die Teilnehmerliste (wie das Personen-Symbol im Web).
        Row(
            Modifier
                .clip(RoundedCornerShape(50))
                .clickable(onClickLabel = stringResource(R.string.live_chat_members_title), onClick = onMembers)
                .padding(horizontal = 8.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Outlined.Group, stringResource(R.string.live_chat_members_title), Modifier.size(18.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            chat.memberCount?.let { count ->
                Spacer(Modifier.width(4.dp))
                Text(
                    pluralStringResource(R.plurals.live_chat_members, count, count),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

/**
 * Teilnehmerliste wie im Web (Twitch-Stil): nach Rolle gruppiert, Antippen erwähnt, das Sprechblasen-Symbol flüstert.
 * Kommt vom Server nur auf Anfrage – solange das Blatt offen ist, alle 15 s neu.
 */
@Composable
private fun MembersSheet(
    chat: LiveChatClient,
    canMention: Boolean,
    canWhisper: Boolean,
    onMention: (String) -> Unit,
    onWhisper: (WhisperTarget) -> Unit,
    onDismiss: () -> Unit,
) {
    DisposableEffect(chat) {
        chat.watchMembers(true)
        onDispose { chat.watchMembers(false) }
    }
    LaunchedEffect(chat) {
        while (true) {
            delay(MEMBERS_REFRESH_MS)
            chat.requestMembers()
        }
    }
    val data = chat.members
    val groups = remember(data) {
        val list = data?.members.orEmpty()
        listOf(
            R.string.live_chat_role_streamer to "streamer",
            R.string.live_chat_role_admin to "admin",
            R.string.live_chat_members_moderators to "moderator",
            R.string.live_chat_members_viewers to "user",
        ).mapNotNull { (label, role) -> list.filter { it.role == role }.takeIf { it.isNotEmpty() }?.let { label to it } }
    }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberFullSheetState()) {
        Column(Modifier.navigationBarsPadding()) {
            Text(
                stringResource(R.string.live_chat_members_title),
                style = MaterialTheme.typography.titleMedium,
                modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp),
            )
            when {
                data == null -> Box(Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) { LoadingIndicator() }
                data.members.isEmpty() -> Text(
                    stringResource(R.string.live_chat_members_empty),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 24.dp, vertical = 16.dp),
                )
                else -> LazyColumn(Modifier.fillMaxWidth(), contentPadding = PaddingValues(bottom = 16.dp)) {
                    groups.forEach { (label, members) ->
                        item(key = "h$label") {
                            Text(
                                stringResource(R.string.live_chat_members_group, stringResource(label), members.size),
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(start = 24.dp, end = 24.dp, top = 12.dp, bottom = 4.dp),
                            )
                        }
                        items(members, key = { it.userId }) { member ->
                            MemberRow(
                                member = member,
                                onMention = if (canMention) {
                                    {
                                        onMention(member.displayName)
                                        onDismiss()
                                    }
                                } else {
                                    null
                                },
                                onWhisper = if (canWhisper && member.userId != chat.myUserId) {
                                    {
                                        onWhisper(WhisperTarget(member.userId, member.displayName))
                                        onDismiss()
                                    }
                                } else {
                                    null
                                },
                            )
                        }
                    }
                    if (data.truncated) {
                        item(key = "truncated") {
                            Text(
                                pluralStringResource(R.plurals.live_chat_members_truncated, data.total, data.total),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(horizontal = 24.dp, vertical = 12.dp),
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun MemberRow(member: ChatMember, onMention: (() -> Unit)?, onWhisper: (() -> Unit)?) {
    ListItem(
        onClick = { onMention?.invoke() },
        enabled = onMention != null,
        leadingContent = { ChannelAvatar(member.avatarUrl, member.displayName, 36.dp) },
        trailingContent = onWhisper?.let { whisper ->
            {
                IconButton(onClick = whisper) {
                    Icon(Icons.AutoMirrored.Outlined.Chat, stringResource(R.string.live_chat_whisper_to_label, member.displayName))
                }
            }
        },
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
        modifier = Modifier.padding(horizontal = 8.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            RoleBadge(member.role)
            Text(member.displayName, color = nameColor(member.color), fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

private const val MEMBERS_REFRESH_MS = 15_000L

@Composable
private fun PinnedMessage(message: ChatMessage, emotes: Map<String, String>, canUnpin: Boolean, onUnpin: () -> Unit) {
    Surface(color = MaterialTheme.colorScheme.secondaryContainer, modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.padding(start = 12.dp, end = 4.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.PushPin, stringResource(R.string.live_chat_pinned), Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
            ChatText(
                message.text,
                emotes,
                prefix = buildAnnotatedString { withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(message.displayName + ": ") } },
                modifier = Modifier.weight(1f),
            )
            if (canUnpin) {
                IconButton(onClick = onUnpin) { Icon(Icons.Outlined.Delete, stringResource(R.string.live_chat_unpin)) }
            }
        }
    }
}

@Composable
private fun ChatList(
    chat: LiveChatClient,
    emotes: Map<String, String>,
    modifier: Modifier,
    onWhisperReply: (WhisperTarget) -> Unit,
    onActions: (ChatMessage) -> Unit,
) {
    val listState = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val items = chat.items
    var newCount by remember { mutableIntStateOf(0) }
    var initialScroll by remember { mutableStateOf(false) }

    // Liest der Nutzer am Ende mit? Während des weichen Nachrückens liegt die Liste kurz NICHT am Ende – das
    // allein heißt also nichts. Verlassen hat man das Ende erst, wenn man selbst zurückgescrollt hat.
    var follow by remember { mutableStateOf(true) }
    LaunchedEffect(listState) {
        snapshotFlow { listState.canScrollForward to listState.lastScrolledBackward }.collect { (forward, backward) ->
            if (!forward) {
                // Unten angekommen: Pille weg.
                follow = true
                newCount = 0
            } else if (backward) {
                follow = false
            }
        }
    }
    // Tastatur oder Emoji-Fach gehen auf: Die Liste wird niedriger, das Ende rutschte sonst unter den Rand.
    LaunchedEffect(listState) {
        var height = 0
        snapshotFlow { listState.layoutInfo.viewportSize.height }.collect { now ->
            if (now < height && follow && listState.layoutInfo.totalItemsCount > 0) {
                listState.scrollToItem(listState.layoutInfo.totalItemsCount - 1)
            }
            height = now
        }
    }
    // Mitlaufen, solange man unten liest; wer hochgescrollt hat, bekommt stattdessen die Pille.
    val lastKey = items.lastOrNull()?.key
    // Schlüssel des vorigen Stands: Rückt nach einer Löschung ein ÄLTERER Eintrag ans Ende, ist das keine neue Nachricht.
    val seen = remember { HashSet<String>() }
    LaunchedEffect(lastKey) {
        if (lastKey == null) {
            // Chat geleert: Die Liste ist weg, „unten angekommen“ meldet niemand mehr.
            newCount = 0
            return@LaunchedEffect
        }
        if (initialScroll && lastKey in seen) return@LaunchedEffect
        val info = listState.layoutInfo
        val lastVisible = info.visibleItemsInfo.lastOrNull()?.index ?: -1
        val nearEnd = info.totalItemsCount == 0 || lastVisible >= info.totalItemsCount - 2
        // Eigene Nachricht (Text, Emoji, Flüstern): immer hin, auch wenn man gerade weiter oben las –
        // sonst verschwindet das Gesendete unter dem Rand und es sieht aus, als sei nichts passiert.
        val own = when (val last = items.last()) {
            is ChatItem.Msg -> last.message.userId == chat.myUserId
            is ChatItem.Whisper -> last.whisper.fromUserId == chat.myUserId
            is ChatItem.Sys -> false
        }
        if (own) follow = true
        if (!initialScroll) {
            initialScroll = true
            listState.scrollToItem(items.lastIndex)
        } else if (own || follow || nearEnd) {
            // Neue Nachricht: weich nachrücken wie bei Twitch/Kick. Nach einem Schwall (App war im Hintergrund)
            // wäre der Weg zu lang – dann springen.
            if (info.totalItemsCount - 1 - lastVisible > 8) listState.scrollToItem(items.lastIndex)
            else listState.animateScrollToItem(items.lastIndex)
        } else {
            newCount++
        }
    }
    // Nach dem Effekt oben (der noch den vorigen Stand braucht) nachziehen.
    LaunchedEffect(items) {
        seen.clear()
        items.mapTo(seen) { it.key }
    }

    val dayLabels = remember(items) { chatDayLabels(items) }

    Box(modifier.fillMaxWidth()) {
        when {
            items.isEmpty() && chat.connecting -> LoadingIndicator(Modifier.align(Alignment.Center))
            items.isEmpty() -> Text(
                stringResource(R.string.live_chat_empty),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.align(Alignment.Center).padding(24.dp),
            )
            else -> LazyColumn(state = listState, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(vertical = 6.dp)) {
                items(items, key = { it.key }) { item ->
                    // animateItem: Neue Zeilen blenden ein, nach einer Löschung rücken die übrigen weich zusammen.
                    Column(Modifier.animateItem()) {
                        dayLabels[item.key]?.let { DaySeparator(it) }
                        ChatRow(chat, item, emotes, onWhisperReply, onActions)
                    }
                }
            }
        }
        if (newCount > 0) {
            SmallFloatingActionButton(
                onClick = {
                    newCount = 0
                    scope.launch { listState.animateScrollToItem(items.lastIndex.coerceAtLeast(0)) }
                },
                containerColor = MaterialTheme.colorScheme.primary,
                contentColor = MaterialTheme.colorScheme.onPrimary,
                modifier = Modifier.align(Alignment.BottomCenter).padding(8.dp),
            ) {
                Text(
                    pluralStringResource(R.plurals.live_chat_new_messages, newCount, newCount),
                    style = MaterialTheme.typography.labelLarge,
                    modifier = Modifier.padding(horizontal = 12.dp),
                )
            }
        }
        if (!chat.connected && !chat.connecting) {
            Text(
                stringResource(R.string.live_chat_reconnecting),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onErrorContainer,
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .padding(8.dp)
                    .background(MaterialTheme.colorScheme.errorContainer, RoundedCornerShape(50))
                    .padding(horizontal = 12.dp, vertical = 4.dp),
            )
        }
    }
}

/**
 * Tages-Trenner wie im Web (`daySeparators` in LiveChat.svelte): Schlüssel des ersten Eintrags eines Tages →
 * Beschriftung. Vor dem allerersten Eintrag nur, wenn er nicht von heute ist; Systemzeilen tragen keine Zeit.
 * In den letzten sechs Tagen der Wochentag, davor das Datum – bewusst ohne „Heute“/„Gestern“, die Zeile bleibt stehen.
 */
private fun chatDayLabels(items: List<ChatItem>): Map<String, String> {
    val zone = ZoneId.systemDefault()
    val today = LocalDate.now(zone)
    var day = today
    var labels: HashMap<String, String>? = null
    for (item in items) {
        if (item is ChatItem.Sys) continue
        val itemDay = Instant.ofEpochMilli(item.time).atZone(zone).toLocalDate()
        if (itemDay == day) continue
        day = itemDay
        val age = ChronoUnit.DAYS.between(itemDay, today)
        val label = if (age in 0..6) {
            itemDay.dayOfWeek.getDisplayName(TextStyle.FULL, Locale.getDefault())
        } else {
            itemDay.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL))
        }
        (labels ?: HashMap<String, String>().also { labels = it })[item.key] = label
    }
    return labels ?: emptyMap()
}

@Composable
private fun DaySeparator(label: String) {
    Box(Modifier.fillMaxWidth().padding(vertical = 6.dp), contentAlignment = Alignment.Center) {
        Surface(shape = CircleShape, color = MaterialTheme.colorScheme.surfaceContainerHighest) {
            Text(
                label,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 3.dp),
            )
        }
    }
}

@Composable
private fun ChatRow(
    chat: LiveChatClient,
    item: ChatItem,
    emotes: Map<String, String>,
    onWhisperReply: (WhisperTarget) -> Unit,
    onActions: (ChatMessage) -> Unit,
) {
    when (item) {
        is ChatItem.Msg -> MessageRow(chat, item.message, emotes, onActions)
        is ChatItem.Sys -> Text(
            systemText(item.event),
            style = MaterialTheme.typography.bodySmall,
            fontStyle = FontStyle.Italic,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
        )
        is ChatItem.Whisper -> {
            val w = item.whisper
            val incoming = w.toUserId == chat.myUserId
            Text(
                stringResource(
                    if (incoming) R.string.live_chat_whisper_from else R.string.live_chat_whisper_to,
                    if (incoming) w.fromDisplayName else w.toDisplayName,
                    w.text,
                ),
                style = MaterialTheme.typography.bodyLarge,
                fontStyle = FontStyle.Italic,
                color = MaterialTheme.colorScheme.tertiary,
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(onClickLabel = stringResource(R.string.live_chat_whisper_reply)) {
                        onWhisperReply(
                            if (incoming) WhisperTarget(w.fromUserId, w.fromDisplayName) else WhisperTarget(w.toUserId, w.toDisplayName),
                        )
                    }
                    .padding(horizontal = 16.dp, vertical = 4.dp),
            )
        }
    }
}

@Composable
private fun systemText(event: ChatEvent.System): String = when (event.kind) {
    "banned" -> stringResource(R.string.live_chat_sys_banned, event.target, event.actor)
    "unbanned" -> stringResource(R.string.live_chat_sys_unbanned, event.target, event.actor)
    "timeout" -> stringResource(R.string.live_chat_sys_timeout, event.target, event.actor, event.minutes)
    else -> event.text
}

/** Namensfarbe des Servers (für dunklen Grund gewählt) – im hellen Design abgedunkelt, damit sie lesbar bleibt. */
@Composable
private fun nameColor(hex: String): Color {
    val base = runCatching { Color(hex.toColorInt()) }.getOrDefault(MaterialTheme.colorScheme.primary)
    return if (MeshTubeTheme.isDark) base else lerp(base, Color.Black, 0.35f)
}

@Composable
private fun MessageRow(chat: LiveChatClient, message: ChatMessage, emotes: Map<String, String>, onActions: (ChatMessage) -> Unit) {
    val color = nameColor(message.color)
    val action = ChatTextParser.action(message.text)
    val prefix = remember(message.displayName, color, action != null) {
        buildAnnotatedString {
            withStyle(SpanStyle(color = color, fontWeight = FontWeight.SemiBold)) { append(message.displayName) }
            append(if (action != null) " " else ": ")
        }
    }
    Column(
        Modifier
            .fillMaxWidth()
            .combinedClickable(onClick = { onActions(message) }, onLongClick = { onActions(message) })
            .padding(horizontal = 16.dp, vertical = 3.dp),
    ) {
        Row(verticalAlignment = Alignment.Top) {
            RoleBadge(message.role)
            ChatText(
                action ?: message.text,
                emotes,
                prefix = prefix,
                italic = action != null,
                modifier = Modifier.weight(1f),
            )
        }
        val reactions = message.reactions.filterValues { it > 0 }.entries.sortedWith(compareByDescending<Map.Entry<String, Int>> { it.value }.thenBy { it.key })
        if (reactions.isNotEmpty()) {
            FlowRow(Modifier.padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                reactions.forEach { (emoji, count) ->
                    val mine = message.myReaction == emoji
                    Surface(
                        shape = RoundedCornerShape(50),
                        color = if (mine) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
                        modifier = Modifier.clip(RoundedCornerShape(50)).clickable(enabled = chat.canReact) { chat.react(message.id, emoji) },
                    ) {
                        Text(
                            "$emoji $count",
                            style = MaterialTheme.typography.labelMedium,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                        )
                    }
                }
            }
        }
    }
}

/** Abzeichen vor dem Namen: Streamer, Moderator, Admin bzw. „Gast“. */
@Composable
private fun RoleBadge(role: String) {
    val (icon, label, tint) = when (role) {
        "streamer" -> Triple(Icons.Outlined.Videocam, R.string.live_chat_role_streamer, MeshTubeTheme.colors.live)
        "moderator" -> Triple(Icons.Outlined.Shield, R.string.live_chat_role_moderator, MaterialTheme.colorScheme.tertiary)
        "admin" -> Triple(Icons.Outlined.VerifiedUser, R.string.live_chat_role_admin, MaterialTheme.colorScheme.primary)
        "guest" -> {
            Text(
                stringResource(R.string.live_chat_role_guest),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier
                    .padding(top = 2.dp, end = 4.dp)
                    .background(MaterialTheme.colorScheme.surfaceContainerHighest, RoundedCornerShape(4.dp))
                    .padding(horizontal = 4.dp),
            )
            return
        }
        else -> return
    }
    Icon(icon, stringResource(label), tint = tint, modifier = Modifier.padding(top = 2.dp, end = 4.dp).size(16.dp))
}

@Composable
private fun ChatComposer(
    draft: TextFieldValue,
    onDraft: (TextFieldValue) -> Unit,
    connected: Boolean,
    slowMode: Int,
    guestName: String?,
    hasEmotes: Boolean,
    onEmotes: () -> Unit,
    emoji: EmojiInputState,
    whisperTo: String?,
    onCancelWhisper: () -> Unit,
    onSend: () -> Unit,
) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp)) {
        // `:name` am Cursor → Emoji-Vorschläge über der Eingabe (wie im Web).
        EmojiShortcodeSuggestions(draft, onDraft, Modifier.padding(bottom = 6.dp))
        if (whisperTo != null) {
            // Unmissverständlich zeigen, an WEN es privat geht – sonst landete eine private Nachricht im offenen Chat.
            Surface(
                color = MaterialTheme.colorScheme.tertiaryContainer,
                contentColor = MaterialTheme.colorScheme.onTertiaryContainer,
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp),
            ) {
                Row(Modifier.padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.AutoMirrored.Outlined.Chat, null, Modifier.size(16.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(
                        stringResource(R.string.live_chat_whisper_to_label, whisperTo),
                        style = MaterialTheme.typography.labelLarge,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    IconButton(onClick = onCancelWhisper) { Icon(Icons.Outlined.Close, stringResource(R.string.live_chat_whisper_cancel)) }
                }
            }
        }
        if (guestName != null || slowMode > 0) {
            Row(Modifier.padding(start = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                if (guestName != null) {
                    Text(
                        stringResource(R.string.live_chat_guest_as, guestName),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.weight(1f),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                } else {
                    Spacer(Modifier.weight(1f))
                }
                if (slowMode > 0) {
                    Icon(Icons.Outlined.HourglassBottom, null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    Spacer(Modifier.width(2.dp))
                    Text(
                        stringResource(R.string.live_chat_slow_mode, slowMode),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        // Fernseher: erst auf OK schreibbar – sonst klappt die Tastatur schon beim Darüberwandern auf.
        val tvEntry = rememberTvTextEntry()
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = draft,
                onValueChange = onDraft,
                readOnly = tvEntry.readOnly,
                placeholder = {
                    Text(
                        if (whisperTo != null) stringResource(R.string.live_chat_whisper_placeholder, whisperTo) else stringResource(R.string.live_chat_placeholder),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                },
                shape = RoundedCornerShape(24.dp),
                maxLines = 4,
                // Wie im Web EINE Pille: Emoji-Fach und – falls die Instanz welche hat – ihre Emotes.
                trailingIcon = {
                    Row {
                        if (hasEmotes) IconButton(onClick = onEmotes) { Icon(Icons.Outlined.AddReaction, stringResource(R.string.live_chat_emotes)) }
                        EmojiToggleButton(emoji)
                    }
                },
                interactionSource = emoji.interactionSource,
                supportingText = if (draft.text.length > ChatCommands.MAX_LENGTH - 100) {
                    { Text("${draft.text.length}/${ChatCommands.MAX_LENGTH}") }
                } else {
                    null
                },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send).tvSafe(),
                keyboardActions = KeyboardActions(onSend = { if (draft.text.isNotBlank()) onSend() }),
                modifier = Modifier.weight(1f).heightIn(min = 48.dp).tvDpadExit().tvTextEntry(tvEntry),
            )
            Spacer(Modifier.width(8.dp))
            FilledIconButton(
                onClick = onSend,
                enabled = connected && draft.text.isNotBlank(),
                shapes = IconButtonDefaults.shapes(),
                modifier = Modifier.size(48.dp),
            ) { Icon(Icons.AutoMirrored.Filled.Send, stringResource(R.string.live_chat_send)) }
        }
        EmojiInputPanel(emoji, draft, onDraft, Modifier.padding(top = 8.dp), bleed = 12.dp)
    }
}

/** Text als Entwurf mit dem Cursor am Ende (nach „Erwähnen“ bzw. einem Emote). */
private fun draftAtEnd(text: String) = TextFieldValue(text, TextRange(text.length))

/** Gäste ohne Gäste-Chat: lesen ja, schreiben nach dem Anmelden. */
@Composable
private fun ReadOnlyHint() {
    val nav = LocalNavigator.current
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(
            stringResource(R.string.live_chat_read_only),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.weight(1f),
        )
        Spacer(Modifier.width(8.dp))
        Button(onClick = { nav.open(Login()) }, shapes = ButtonDefaults.shapes()) { Text(stringResource(R.string.common_sign_in)) }
    }
}

/** Gäste-Chat erlaubt: unter selbst gewähltem Namen mitschreiben (2–30 Zeichen) – oder anmelden. */
@Composable
private fun GuestJoin(chat: LiveChatClient) {
    val nav = LocalNavigator.current
    var name by rememberSaveable { mutableStateOf(chat.storedGuestName().orEmpty()) }
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp)) {
        Text(
            stringResource(R.string.live_chat_guest_intro),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(start = 4.dp, bottom = 4.dp),
        )
        val tvEntry = rememberTvTextEntry()
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = name,
                onValueChange = { name = it.take(GUEST_NAME_MAX) },
                readOnly = tvEntry.readOnly,
                placeholder = { Text(stringResource(R.string.live_chat_guest_name)) },
                singleLine = true,
                shape = RoundedCornerShape(24.dp),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done).tvSafe(),
                keyboardActions = KeyboardActions(onDone = { if (name.trim().length >= GUEST_NAME_MIN) chat.joinAsGuest(name) }),
                modifier = Modifier.weight(1f).tvDpadExit().tvTextEntry(tvEntry),
            )
            Spacer(Modifier.width(8.dp))
            Button(
                onClick = { chat.joinAsGuest(name) },
                enabled = chat.connected && name.trim().length >= GUEST_NAME_MIN,
                shapes = ButtonDefaults.shapes(),
            ) { Text(stringResource(R.string.live_chat_guest_join)) }
        }
        TextButton(onClick = { nav.open(Login()) }) { Text(stringResource(R.string.live_chat_or_sign_in)) }
    }
}

private const val GUEST_NAME_MIN = 2
private const val GUEST_NAME_MAX = 30

/** Ziel einer Moderation? Streamer und Admins sind unantastbar, Moderatoren nur für Streamer/Admins. */
private fun moderatable(myRole: String?, target: ChatMessage): Boolean = when (target.role) {
    "user", "guest" -> true
    "moderator" -> myRole == "streamer" || myRole == "admin"
    else -> false
}

@Composable
private fun MessageActions(
    chat: LiveChatClient,
    message: ChatMessage,
    loggedIn: Boolean,
    onMention: () -> Unit,
    onWhisper: (() -> Unit)?,
    onDismiss: () -> Unit,
) {
    val emotes = rememberEmotes()
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberFullSheetState()) {
        Column(Modifier.navigationBarsPadding().padding(bottom = 8.dp)) {
            ChatText(
                message.text,
                emotes,
                prefix = buildAnnotatedString {
                    withStyle(SpanStyle(color = nameColor(message.color), fontWeight = FontWeight.SemiBold)) { append(message.displayName + ": ") }
                },
                modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp),
            )
            if (loggedIn) {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
                    horizontalArrangement = Arrangement.SpaceEvenly,
                ) {
                    ChatCommands.REACTIONS.forEach { emoji ->
                        val mine = message.myReaction == emoji
                        Surface(
                            shape = CircleShape,
                            color = if (mine) MaterialTheme.colorScheme.primaryContainer else Color.Transparent,
                            modifier = Modifier.clip(CircleShape).clickable {
                                chat.react(message.id, emoji)
                                onDismiss()
                            },
                        ) {
                            Text(emoji, style = MaterialTheme.typography.headlineSmall, modifier = Modifier.padding(8.dp))
                        }
                    }
                }
            }
            HorizontalDivider(Modifier.padding(vertical = 4.dp))
            if (loggedIn || chat.guestName != null) {
                ActionRow(Icons.Outlined.AlternateEmail, stringResource(R.string.live_chat_mention)) {
                    onMention()
                    onDismiss()
                }
            }
            onWhisper?.let { whisper ->
                ActionRow(Icons.AutoMirrored.Outlined.Chat, stringResource(R.string.live_chat_whisper)) {
                    whisper()
                    onDismiss()
                }
            }
            if (chat.canModerate) {
                ActionRow(Icons.Outlined.PushPin, stringResource(R.string.live_chat_pin)) {
                    chat.pin(message.id)
                    onDismiss()
                }
                ActionRow(Icons.Outlined.Delete, stringResource(R.string.live_chat_delete)) {
                    chat.delete(message.id)
                    onDismiss()
                }
                if (message.userId != chat.myUserId && moderatable(chat.role, message)) {
                    ChatCommands.TIMEOUTS.forEach { seconds ->
                        ActionRow(Icons.Outlined.Timer, stringResource(R.string.live_chat_timeout, timeoutLabel(seconds))) {
                            chat.timeout(message.userId, seconds)
                            onDismiss()
                        }
                    }
                    ActionRow(Icons.Outlined.Block, stringResource(R.string.live_chat_ban)) {
                        chat.ban(message.userId)
                        onDismiss()
                    }
                }
            }
        }
    }
}

@Composable
private fun timeoutLabel(seconds: Int): String = when (seconds) {
    60 -> stringResource(R.string.live_chat_timeout_1m)
    600 -> stringResource(R.string.live_chat_timeout_10m)
    3600 -> stringResource(R.string.live_chat_timeout_1h)
    else -> stringResource(R.string.live_chat_timeout_24h)
}

@Composable
private fun ActionRow(icon: ImageVector, label: String, onClick: () -> Unit) {
    ListItem(
        onClick = onClick,
        leadingContent = { Icon(icon, null) },
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
        modifier = Modifier.padding(horizontal = 8.dp),
    ) { Text(label) }
}

/** Emotes der Instanz zum Einfügen (`:code:`). */
@Composable
private fun EmotePicker(emotes: Map<String, String>, onDismiss: () -> Unit, onPick: (String) -> Unit) {
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberFullSheetState()) {
        Column(Modifier.navigationBarsPadding()) {
            Text(
                stringResource(R.string.live_chat_emotes),
                style = MaterialTheme.typography.titleMedium,
                modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp),
            )
            LazyVerticalGrid(
                columns = GridCells.Adaptive(56.dp),
                contentPadding = PaddingValues(16.dp),
                modifier = Modifier.fillMaxWidth().height(280.dp),
            ) {
                items(emotes.entries.sortedBy { it.key }, key = { it.key }) { (code, url) ->
                    Box(
                        Modifier.size(56.dp).clip(RoundedCornerShape(12.dp)).clickable { onPick(code) },
                        contentAlignment = Alignment.Center,
                    ) {
                        AsyncImage(url, contentDescription = ":$code:", modifier = Modifier.size(36.dp))
                    }
                }
            }
        }
    }
}
