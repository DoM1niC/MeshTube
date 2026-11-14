package eu.threedns.meshtube.ui.party

import android.content.ClipData
import android.widget.Toast
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material.icons.outlined.PersonAdd
import androidx.compose.material.icons.outlined.QrCode2
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PartyChatMessage
import eu.threedns.meshtube.data.api.PartyMember
import eu.threedns.meshtube.data.api.PartyPlayback
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.party.PartyManager
import eu.threedns.meshtube.player.PlaybackItem
import eu.threedns.meshtube.ui.auth.QrCode
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.shareLink
import eu.threedns.meshtube.ui.components.rememberTvTextEntry
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvTextEntry
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Watch
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.launch

/**
 * Die Watch-Seite des Party-Videos ist zu sehen: Die Party gleicht den Player ab, solange die Seite mindestens
 * „gestartet“ ist (auch im Bild-im-Bild). Im Hintergrund ruht der Abgleich, zurück springt das Video an die Stelle
 * der anderen.
 */
@Composable
fun PartyAttachEffect(party: PartyManager) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(party, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            party.attach()
            try {
                awaitCancellation()
            } finally {
                party.detach()
            }
        }
    }
}

/** Einladungslink einer Party (`/party/<code>` auf der Instanz). */
private fun inviteUrl(container: AppContainer, code: String): String = container.apiClient.pageUrl("/party/$code")

/**
 * „Gemeinsam ansehen“ in der Aktionszeile der Watch-Seite (nur angemeldet, normale fertige Videos). Startet eine Party
 * ab der aktuellen Stelle; läuft sie schon auf diesem Video, lädt der Knopf ein – am Fernseher per QR-Code statt über
 * das Teilen-Menü (das gibt es dort nicht), gleich nach dem Start schon einmal von selbst.
 */
@Composable
fun PartyButton(video: PublicVideo) {
    val container = LocalContainer.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val user by container.account.user.collectAsStateWithLifecycle()
    if (user == null || video.isShort || !video.isReady) return
    val party = container.party
    val kind = if (video.remote) PlaybackItem.Kind.REMOTE else PlaybackItem.Kind.VIDEO
    val here = party.isPartyVideo(kind, video.id)
    var confirm by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var inviteQr by remember { mutableStateOf(false) }
    val started = stringResource(R.string.party_started)
    val failed = stringResource(R.string.party_failed)
    val inviteText = stringResource(R.string.party_invite_text, video.title)

    fun start() {
        busy = true
        scope.launch {
            try {
                val manager = container.player
                val current = manager.isCurrent(kind, video.id)
                val position = if (current) manager.player.currentPosition / 1000.0 else 0.0
                party.start(kind, video.id, position, playing = current && manager.player.playWhenReady)
                if (container.isTv) inviteQr = true else Toast.makeText(context, started, Toast.LENGTH_LONG).show()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Toast.makeText(context, e.message?.takeIf { it.isNotBlank() } ?: failed, Toast.LENGTH_SHORT).show()
            } finally {
                busy = false
            }
        }
    }

    FilledTonalButton(
        onClick = {
            val session = party.session
            when {
                here && session != null && container.isTv -> inviteQr = true
                here && session != null -> shareLink(context, inviteUrl(container, session.code), inviteText)
                party.active -> confirm = true
                else -> start()
            }
        },
        enabled = !busy,
        shapes = ButtonDefaults.shapes(),
    ) {
        Icon(if (here) Icons.Outlined.PersonAdd else Icons.Outlined.Groups, null, Modifier.size(18.dp))
        Spacer(Modifier.width(8.dp))
        Text(stringResource(if (here) R.string.party_invite else R.string.party_watch_together))
    }

    val session = party.session
    if (inviteQr && session != null) InviteQrDialog(inviteUrl(container, session.code), onDismiss = { inviteQr = false })

    if (confirm) {
        AlertDialog(
            onDismissRequest = { confirm = false },
            icon = { Icon(Icons.Outlined.Groups, null) },
            title = { Text(stringResource(R.string.party_switch_confirm_title)) },
            text = { Text(stringResource(R.string.party_switch_confirm_message)) },
            confirmButton = {
                TextButton(onClick = {
                    confirm = false
                    start()
                }) { Text(stringResource(R.string.party_start)) }
            },
            dismissButton = { TextButton(onClick = { confirm = false }) { Text(stringResource(R.string.common_cancel)) } },
        )
    }
}

/**
 * Party-Feld unter den Video-Infos: Mitglieder, Stand, Einladen, Steuerrecht (Gastgeber), Chat, Verlassen/Beenden.
 * Läuft die Party gerade auf einem anderen Video, nur der Hinweis mit „Zurück zur Party“.
 */
@Composable
fun PartyPanel(video: PublicVideo, modifier: Modifier = Modifier) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val party = container.party
    val session = party.session ?: return
    val playback = party.playback ?: return
    val kind = if (video.remote) PlaybackItem.Kind.REMOTE else PlaybackItem.Kind.VIDEO
    val here = party.isPartyVideo(kind, video.id)
    var confirmEnd by remember { mutableStateOf(false) }
    val failed = stringResource(R.string.party_failed)
    val onError: (Throwable) -> Unit = { e -> Toast.makeText(context, e.message?.takeIf { it.isNotBlank() } ?: failed, Toast.LENGTH_SHORT).show() }

    Surface(color = MaterialTheme.colorScheme.surfaceContainerLow, shape = RoundedCornerShape(16.dp), modifier = modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            PartyHeader(party.members.size, party.connected)
            if (!here) {
                Text(stringResource(R.string.party_elsewhere), style = MaterialTheme.typography.bodyMedium)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Button(onClick = { nav.openPlaying(watchOf(playback)) }, shapes = ButtonDefaults.shapes()) {
                        Text(stringResource(R.string.party_back_to_party))
                    }
                    TextButton(onClick = party::leave) { Text(stringResource(R.string.party_leave)) }
                }
                return@Column
            }
            MembersRow(party.members, party.hostId, party.myUserId)
            when {
                party.hold -> Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        stringResource(R.string.party_paused_local),
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.weight(1f).padding(end = 8.dp),
                    )
                    Button(onClick = party::rejoin, shapes = ButtonDefaults.shapes()) { Text(stringResource(R.string.party_rejoin)) }
                }
                !party.canControl -> Text(
                    stringResource(R.string.party_host_controls),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (party.isHost && video.visibility == "private") {
                Text(stringResource(R.string.party_private_hint), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
            }
            InviteButtons(session.code, video.title)
            if (party.isHost) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f).padding(end = 12.dp)) {
                        Text(stringResource(R.string.party_allow_all), style = MaterialTheme.typography.bodyLarge)
                        Text(
                            stringResource(R.string.party_allow_all_hint),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Switch(checked = party.controlMode == PartyManager.MODE_ALL, onCheckedChange = { party.setEveryoneControls(it, onError) })
                }
            }
            PartyChat(party)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton(onClick = party::leave) { Text(stringResource(R.string.party_leave)) }
                if (party.isHost) {
                    TextButton(
                        onClick = { confirmEnd = true },
                        colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
                    ) { Text(stringResource(R.string.party_end)) }
                }
            }
        }
    }

    if (confirmEnd) {
        AlertDialog(
            onDismissRequest = { confirmEnd = false },
            icon = { Icon(Icons.Outlined.Groups, null) },
            title = { Text(stringResource(R.string.party_end_confirm_title)) },
            text = { Text(stringResource(R.string.party_end_confirm_message)) },
            confirmButton = {
                TextButton(onClick = {
                    confirmEnd = false
                    party.end(onError)
                }) { Text(stringResource(R.string.party_end)) }
            },
            dismissButton = { TextButton(onClick = { confirmEnd = false }) { Text(stringResource(R.string.common_cancel)) } },
        )
    }
}

private fun watchOf(playback: PartyPlayback): Watch = Watch(playback.videoId, remote = playback.kind == "remote")

@Composable
private fun PartyHeader(count: Int, connected: Boolean) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Outlined.Groups, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(22.dp))
        Text(
            stringResource(R.string.party_title),
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.padding(start = 8.dp),
        )
        Text(
            " · " + pluralStringResource(R.plurals.party_members_count, count, count),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            modifier = Modifier.weight(1f),
        )
        Box(
            Modifier
                .size(8.dp)
                .background(if (connected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline, CircleShape),
        )
        Text(
            stringResource(if (connected) R.string.party_in_sync else R.string.party_connecting),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(start = 6.dp),
        )
    }
}

@Composable
private fun MembersRow(members: List<PartyMember>, hostId: String?, me: String?) {
    val you = stringResource(R.string.party_you)
    val host = stringResource(R.string.party_host)
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        members.forEach { m ->
            Row(
                Modifier
                    .background(MaterialTheme.colorScheme.surfaceContainerHigh, RoundedCornerShape(50))
                    .padding(start = 4.dp, end = 12.dp, top = 4.dp, bottom = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ChannelAvatar(m.avatarUrl, m.name, 24.dp)
                val label = buildString {
                    append(m.name)
                    if (m.id == me) append(" ($you)")
                    if (m.id == hostId) append(" · $host")
                }
                Text(label, style = MaterialTheme.typography.labelLarge, maxLines = 1, modifier = Modifier.padding(start = 6.dp))
            }
        }
    }
}

@Composable
private fun InviteButtons(code: String, title: String) {
    val container = LocalContainer.current
    val context = LocalContext.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    val url = inviteUrl(container, code)
    val inviteText = stringResource(R.string.party_invite_text, title)
    val copied = stringResource(R.string.party_link_copied)
    if (container.isTv) {
        // Fernseher: kein Teilen-Menü, keine Zwischenablage – der Code zum Abscannen.
        var qr by remember { mutableStateOf(false) }
        FilledTonalButton(onClick = { qr = true }, shapes = ButtonDefaults.shapes()) {
            Icon(Icons.Outlined.QrCode2, null, Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
            Text(stringResource(R.string.party_invite))
        }
        if (qr) InviteQrDialog(url, onDismiss = { qr = false })
        return
    }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        FilledTonalButton(onClick = { shareLink(context, url, inviteText) }, shapes = ButtonDefaults.shapes()) {
            Icon(Icons.Outlined.PersonAdd, null, Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
            Text(stringResource(R.string.party_invite))
        }
        OutlinedButton(
            onClick = {
                scope.launch {
                    clipboard.setClipEntry(ClipEntry(ClipData.newPlainText(inviteText, url)))
                    Toast.makeText(context, copied, Toast.LENGTH_SHORT).show()
                }
            },
            shapes = ButtonDefaults.shapes(),
        ) {
            Icon(Icons.Outlined.ContentCopy, null, Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
            Text(stringResource(R.string.party_copy_link))
        }
    }
}

/** Einladen am Fernseher: QR-Code des Einladungslinks (die anderen scannen ihn mit dem Handy) und der Link zum Abtippen. */
@Composable
private fun InviteQrDialog(url: String, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        icon = { Icon(Icons.Outlined.Groups, null) },
        title = { Text(stringResource(R.string.party_invite)) },
        text = {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(16.dp)) {
                Text(stringResource(R.string.party_invite_qr_hint), style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center)
                QrCode(url, 200.dp, contentDescription = stringResource(R.string.party_invite_qr))
                Text(url, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, textAlign = TextAlign.Center)
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.common_close)) } },
    )
}

/** Chat der Party: die letzten Nachrichten (rollt mit) und die Eingabe – höchstens 300 Zeichen. */
@Composable
private fun PartyChat(party: PartyManager) {
    val messages = party.chat
    val listState = rememberLazyListState()
    var draft by rememberSaveable { mutableStateOf("") }
    val tvEntry = rememberTvTextEntry()
    // Am letzten Eintrag hängen, nicht an der Anzahl: Die Liste ist auf 100 gedeckelt, danach bliebe die Größe gleich.
    val lastId = messages.lastOrNull()?.id
    LaunchedEffect(lastId) { if (messages.isNotEmpty()) listState.animateScrollToItem(messages.lastIndex) }

    fun send() {
        if (party.sendChat(draft)) draft = ""
    }

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(stringResource(R.string.party_chat), style = MaterialTheme.typography.titleSmall)
        if (messages.isEmpty()) {
            Text(
                stringResource(R.string.party_chat_empty),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        } else {
            LazyColumn(state = listState, modifier = Modifier.fillMaxWidth().heightIn(max = 220.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                items(messages, key = { it.id }) { m -> ChatLine(m, isHost = m.user.id == party.hostId) }
            }
        }
        OutlinedTextField(
            value = draft,
            onValueChange = { if (it.length <= PartyManager.CHAT_MAX_LENGTH) draft = it },
            placeholder = { Text(stringResource(R.string.party_chat_placeholder)) },
            // Einzeilig: Enter bzw. der Knopf der Tastatur schickt ab (mehrzeilig fügte Enter nur einen Umbruch ein).
            singleLine = true,
            readOnly = tvEntry.readOnly,
            shape = RoundedCornerShape(24.dp),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send).tvSafe(),
            keyboardActions = KeyboardActions(onSend = { send() }),
            trailingIcon = {
                IconButton(onClick = ::send, enabled = draft.isNotBlank() && party.connected) {
                    Icon(Icons.AutoMirrored.Filled.Send, stringResource(R.string.party_send))
                }
            },
            modifier = Modifier.fillMaxWidth().tvDpadExit().tvTextEntry(tvEntry),
        )
    }
}

@Composable
private fun ChatLine(message: PartyChatMessage, isHost: Boolean) {
    val nameColor = if (isHost) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface
    Row(verticalAlignment = Alignment.Top) {
        ChannelAvatar(message.user.avatarUrl, message.user.name, 22.dp)
        Text(
            buildAnnotatedString {
                withStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = nameColor)) { append(message.user.name) }
                append("  ")
                append(message.text)
            },
            style = MaterialTheme.typography.bodyMedium,
            modifier = Modifier.padding(start = 8.dp),
        )
    }
}

/**
 * Leiste über dem Miniplayer, solange eine Party läuft, aber keine Watch-Seite ihres Videos zu sehen ist: „Watch Party
 * läuft · 3 dabei – Zurück zur Party“, ✕ verlässt sie. Auch am Fernseher (dort ohne Miniplayer: Wer die Watch-Seite
 * verlässt, hält an – die Leiste führt zurück an die Stelle der anderen).
 */
@Composable
fun PartyStrip(modifier: Modifier = Modifier) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val party = container.party
    val playback = party.playback
    // Beim Ausblenden den letzten Stand weiter zeigen (sonst fiele der Inhalt vor der Animation leer zusammen).
    val shown = remember { arrayOfNulls<PartyPlayback>(1) }
    playback?.let { shown[0] = it }
    AnimatedVisibility(
        visible = party.session != null && playback != null && party.attachedCount == 0,
        enter = expandVertically(expandFrom = Alignment.Bottom) + fadeIn(),
        exit = shrinkVertically(shrinkTowards = Alignment.Bottom) + fadeOut(),
        modifier = modifier,
    ) {
        val pb = shown[0] ?: return@AnimatedVisibility
        Surface(color = MaterialTheme.colorScheme.primaryContainer, contentColor = MaterialTheme.colorScheme.onPrimaryContainer) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .height(44.dp)
                    .clickable { nav.openPlaying(watchOf(pb)) }
                    .padding(start = 16.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Outlined.Groups, null, Modifier.size(20.dp))
                val count = party.members.size
                Text(
                    stringResource(R.string.party_running) + " · " + pluralStringResource(R.plurals.party_members_count, count, count),
                    style = MaterialTheme.typography.labelLarge,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f).padding(horizontal = 10.dp),
                )
                Text(stringResource(R.string.party_back_to_party), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
                IconButton(onClick = party::leave) { Icon(Icons.Filled.Close, stringResource(R.string.party_leave)) }
            }
        }
    }
}
