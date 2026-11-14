package eu.threedns.meshtube.ui.cast

import android.os.SystemClock
import android.widget.Toast
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.VolumeOff
import androidx.compose.material.icons.automirrored.filled.VolumeUp
import androidx.compose.material.icons.filled.Cast
import androidx.compose.material.icons.filled.CastConnected
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Forward10
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Replay10
import androidx.compose.material.icons.filled.SkipNext
import androidx.compose.material.icons.filled.SkipPrevious
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material.icons.outlined.Cast
import androidx.compose.material.icons.outlined.Dialpad
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material.icons.outlined.Tv
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import eu.threedns.meshtube.R
import eu.threedns.meshtube.cast.CastManager
import eu.threedns.meshtube.data.api.CastItemRef
import eu.threedns.meshtube.data.api.CastScreenInfo
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.SettingsGroup
import eu.threedns.meshtube.ui.components.SettingsNote
import eu.threedns.meshtube.ui.components.SettingsRow
import eu.threedns.meshtube.ui.components.ValueSlider
import eu.threedns.meshtube.ui.components.resolveUrl
import eu.threedns.meshtube.ui.components.rememberFullSheetState
import eu.threedns.meshtube.ui.nav.ConnectDevice
import eu.threedns.meshtube.ui.nav.LiveWatch
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Watch
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Verweis auf ein Video der Watch-Seite (lokal oder föderiert). */
fun castRefOf(video: PublicVideo): CastItemRef =
    CastItemRef(if (video.remote) CastManager.KIND_REMOTE else CastManager.KIND_VIDEO, video.id)

/** Verweis auf einen Livestream (Kanal-Handle). */
fun castRefOfLive(handle: String): CastItemRef = CastItemRef(CastManager.KIND_LIVE, handle.removePrefix("@"))

/**
 * Cast-Symbol (Player-Leiste, Live-Kopf): öffnet die Auswahl der Fernseher – mit [item], das danach dort läuft.
 * Unsichtbar, solange es keinen steuerbaren Fernseher gibt (wie im Web).
 */
@Composable
fun CastIconButton(item: CastItemRef?, startAt: () -> Double? = { null }, list: String? = null, tint: Color = Color.Unspecified) {
    val cast = LocalContainer.current.cast
    if (!cast.available) return
    val session = cast.session
    IconButton(onClick = { cast.openPicker(item, startAt(), list) }) {
        Icon(
            if (session != null) Icons.Filled.CastConnected else Icons.Filled.Cast,
            if (session != null) stringResource(R.string.cast_connected_button, session.name) else stringResource(R.string.cast_button),
            tint = if (session != null) MaterialTheme.colorScheme.primary else tint.takeIf { it != Color.Unspecified } ?: androidx.compose.material3.LocalContentColor.current,
        )
    }
}

/**
 * Auswahl der Fernseher als Bottom-Sheet – einmal über allen Seiten (MainActivity), geöffnet über
 * [CastManager.openPicker]. Steht schon eine Verbindung, oben „Verbunden mit …“ und Trennen.
 */
@Composable
fun CastPickerHost() {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val cast = container.cast
    val request = cast.picker ?: return
    val session = cast.session
    ModalBottomSheet(onDismissRequest = cast::closePicker, sheetState = rememberFullSheetState()) {
        Column(Modifier.navigationBarsPadding().padding(bottom = 12.dp).verticalScroll(rememberScrollState())) {
            Text(
                stringResource(R.string.cast_picker_title),
                style = MaterialTheme.typography.titleMedium,
                modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp),
            )
            if (session != null) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Filled.CastConnected, null, tint = MaterialTheme.colorScheme.primary)
                    Spacer(Modifier.width(12.dp))
                    Text(
                        stringResource(R.string.cast_connected_to, session.name),
                        style = MaterialTheme.typography.bodyLarge,
                        modifier = Modifier.weight(1f),
                    )
                    TextButton(onClick = {
                        cast.closePicker()
                        cast.disconnect()
                    }) { Text(stringResource(R.string.cast_disconnect)) }
                }
                HorizontalDivider(Modifier.padding(vertical = 8.dp))
            }
            when {
                !cast.loaded && cast.screens.isEmpty() -> Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
                    LoadingIndicator()
                }
                cast.screens.isEmpty() -> Column(Modifier.padding(horizontal = 24.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(stringResource(R.string.cast_picker_empty), style = MaterialTheme.typography.bodyLarge)
                    Text(
                        stringResource(R.string.cast_picker_empty_hint),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                else -> cast.screens.forEach { screen ->
                    val connected = session?.screenId == screen.id
                    ListItem(
                        onClick = {
                            cast.closePicker()
                            cast.connect(screen.id, request)
                        },
                        enabled = screen.online || connected,
                        leadingContent = { Icon(if (connected) Icons.Filled.CastConnected else Icons.Outlined.Tv, null) },
                        supportingContent = { Text(screenSubtitle(screen)) },
                        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                        modifier = Modifier.padding(horizontal = 8.dp),
                    ) { Text(screen.name, fontWeight = if (connected) FontWeight.SemiBold else null) }
                }
            }
            ListItem(
                onClick = {
                    cast.closePicker()
                    nav.open(ConnectDevice())
                },
                leadingContent = { Icon(Icons.Outlined.Dialpad, null) },
                colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                modifier = Modifier.padding(horizontal = 8.dp),
            ) { Text(stringResource(R.string.cast_link_tv)) }
        }
    }
}

@Composable
private fun screenSubtitle(screen: CastScreenInfo): String = listOf(
    stringResource(if (screen.online) R.string.cast_online else R.string.cast_offline),
    stringResource(if (screen.relation == "linked") R.string.cast_relation_linked else R.string.cast_relation_account),
).joinToString(" · ")

/**
 * Fernbedienung an der Stelle des Players (Watch-, Live-Seite), solange eine Verbindung steht: was dort läuft, Leiste,
 * Play/Pause, ±10 s, ⏮/⏭, Lautstärke, Stopp. Läuft dort etwas anderes als [item], ein Knopf „Auf … abspielen“.
 * [onPlayHere] = „Hier ansehen“ (trennt und spielt ab der Position des Fernsehers hier weiter).
 */
@Composable
fun CastRemote(
    item: CastItemRef,
    fallbackTitle: String,
    fallbackThumbnail: String?,
    onBack: (() -> Unit)?,
    onPlayHere: ((Double) -> Unit)?,
    modifier: Modifier = Modifier,
    startAt: () -> Double? = { null },
    list: String? = null,
) {
    val cast = LocalContainer.current.cast
    val session = cast.session ?: return
    DisposableEffect(cast) {
        cast.remoteShown()
        onDispose { cast.remoteHidden() }
    }
    val state = session.state
    val onTv = state?.item?.ref == item
    val showing = cast.showing(item)
    val loadingHere = session.loading == item && !(onTv && state.status != "loading")
    val failedHere = onTv && state.status == "error"
    val controllable = session.ready && session.online && onTv && !failedHere && state.status != "idle"
    val live = item.kind == CastManager.KIND_LIVE
    val colors = MeshTubeTheme.colors

    // Position am Fernseher beim Spielen mehrmals je Sekunde hochgerechnet (der Fernseher meldet nur alle paar Sekunden).
    var now by remember { mutableLongStateOf(SystemClock.elapsedRealtime()) }
    LaunchedEffect(state?.status) {
        if (state?.status != "playing") return@LaunchedEffect
        while (true) {
            now = SystemClock.elapsedRealtime()
            delay(250)
        }
    }
    val position = cast.position(session, now)
    val duration = state?.duration ?: 0.0
    var drag by remember { mutableStateOf<Float?>(null) }
    val thumb = (state?.item?.takeIf { onTv && !it.restricted }?.thumbnailUrl) ?: fallbackThumbnail

    Box(modifier.background(Color.Black)) {
        if (thumb != null) {
            AsyncImage(resolveUrl(thumb), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop, alpha = 0.35f)
        }
        Box(
            Modifier.fillMaxSize().background(
                Brush.verticalGradient(listOf(Color.Black.copy(alpha = 0.5f), Color.Black.copy(alpha = 0.3f), Color.Black.copy(alpha = 0.85f))),
            ),
        )
        CompositionLocalProvider(androidx.compose.material3.LocalContentColor provides colors.onVideo) {
            if (onBack != null) {
                IconButton(onClick = onBack, modifier = Modifier.align(Alignment.TopStart).padding(4.dp)) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back))
                }
            }
            Row(Modifier.align(Alignment.TopEnd).padding(4.dp), verticalAlignment = Alignment.CenterVertically) {
                if (onPlayHere != null) {
                    TextButton(onClick = { onPlayHere(if (onTv) position else 0.0) }) {
                        Icon(Icons.Outlined.PhoneAndroid, null, Modifier.size(18.dp), tint = colors.onVideo)
                        Spacer(Modifier.width(6.dp))
                        Text(stringResource(R.string.cast_play_here), color = colors.onVideo)
                    }
                }
                CastIconButton(item, startAt, list, tint = colors.onVideo)
                IconButton(onClick = cast::disconnect) { Icon(Icons.Filled.Close, stringResource(R.string.cast_disconnect)) }
            }
            Column(
                Modifier.align(Alignment.Center).padding(horizontal = 24.dp).padding(bottom = if (controllable) 56.dp else 0.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Icon(Icons.Filled.CastConnected, null, Modifier.size(36.dp), tint = MaterialTheme.colorScheme.primary)
                val message: String? = when {
                    !session.ready -> stringResource(R.string.cast_connecting)
                    !session.online -> stringResource(R.string.cast_offline)
                    failedHere -> stringResource(if (state.error == "NOT_AVAILABLE") R.string.cast_error_tv_no_access else R.string.cast_error_playback)
                    loadingHere -> stringResource(R.string.cast_loading_on_tv, session.name)
                    onTv && state.error == "CONFIRM_ON_TV" -> stringResource(R.string.cast_confirm_on_tv)
                    showing -> stringResource(R.string.cast_playing_on, session.name)
                    else -> null
                }
                if (message != null) {
                    if (loadingHere) LoadingIndicator(Modifier.size(28.dp), color = colors.onVideo)
                    Text(message, style = MaterialTheme.typography.titleSmall, textAlign = TextAlign.Center)
                    if (!session.online && session.ready) {
                        Text(stringResource(R.string.cast_offline_hint), style = MaterialTheme.typography.bodySmall, textAlign = TextAlign.Center)
                    }
                    state?.item?.takeIf { onTv && !it.restricted && it.title.isNotBlank() && it.title != fallbackTitle }?.let {
                        Text(it.title, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                } else {
                    val other = state?.item?.takeIf { !onTv && state.status != "idle" }
                    Text(
                        when {
                            other == null -> stringResource(R.string.cast_tv_idle, session.name)
                            other.restricted -> stringResource(R.string.cast_tv_busy_restricted, session.name)
                            else -> stringResource(R.string.cast_tv_busy, session.name, other.title)
                        },
                        style = MaterialTheme.typography.bodyMedium,
                        textAlign = TextAlign.Center,
                    )
                    Button(onClick = { cast.load(item, startAt(), list) }, shapes = ButtonDefaults.shapes()) {
                        Icon(Icons.Filled.Cast, null, Modifier.size(18.dp))
                        Spacer(Modifier.width(8.dp))
                        Text(stringResource(R.string.cast_play_on_tv, session.name))
                    }
                }
            }
            if (controllable) {
                Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp)) {
                    if (live) {
                        Text(
                            stringResource(R.string.cast_live),
                            style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.Bold,
                            color = Color.White,
                            modifier = Modifier.padding(start = 8.dp).background(MeshTubeTheme.colors.live, RoundedCornerShape(4.dp)).padding(horizontal = 6.dp, vertical = 2.dp),
                        )
                    } else if (state.canSeek && duration > 0) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(Format.duration((drag?.toDouble() ?: position).toLong()), style = MaterialTheme.typography.labelSmall)
                            ValueSlider(
                                value = (drag ?: position.toFloat()).coerceIn(0f, duration.toFloat()),
                                onValueChange = { drag = it },
                                onValueChangeFinished = {
                                    drag?.let { cast.seek(it.toDouble()) }
                                    drag = null
                                },
                                valueRange = 0f..duration.toFloat().coerceAtLeast(1f),
                                colors = SliderDefaults.colors(inactiveTrackColor = Color.White.copy(alpha = 0.3f)),
                                modifier = Modifier.weight(1f).padding(horizontal = 8.dp).height(32.dp),
                            )
                            Text(Format.duration(duration.toLong()), style = MaterialTheme.typography.labelSmall)
                        }
                    }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        if (state.canPrevious) RemoteButton(Icons.Filled.SkipPrevious, R.string.player_previous, cast::previous)
                        if (state.canSeek) RemoteButton(Icons.Filled.Replay10, R.string.player_seek_back) { cast.skip(-10.0) }
                        val playing = state.status == "playing" || state.status == "buffering"
                        RemoteButton(
                            if (playing) Icons.Filled.Pause else Icons.Filled.PlayArrow,
                            if (playing) R.string.player_pause else R.string.player_play,
                        ) { if (playing) cast.pause() else cast.play() }
                        if (state.canSeek) RemoteButton(Icons.Filled.Forward10, R.string.player_seek_forward) { cast.skip(10.0) }
                        if (state.canNext) RemoteButton(Icons.Filled.SkipNext, R.string.player_next, cast::next)
                        Spacer(Modifier.weight(1f))
                        VolumeControl(state.volume, state.muted)
                        RemoteButton(Icons.Filled.Stop, R.string.cast_stop, cast::stopPlayback)
                    }
                }
            }
        }
    }
}

@Composable
private fun RemoteButton(icon: ImageVector, label: Int, onClick: () -> Unit) {
    IconButton(onClick = onClick) { Icon(icon, stringResource(label)) }
}

@Composable
private fun VolumeControl(volume: Double, muted: Boolean) {
    val cast = LocalContainer.current.cast
    var drag by remember { mutableStateOf<Float?>(null) }
    val volumeLabel = stringResource(R.string.cast_volume)
    IconButton(onClick = { cast.setMuted(!muted) }) {
        Icon(
            if (muted || volume <= 0.0) Icons.AutoMirrored.Filled.VolumeOff else Icons.AutoMirrored.Filled.VolumeUp,
            stringResource(if (muted) R.string.cast_unmute else R.string.cast_mute),
        )
    }
    ValueSlider(
        value = drag ?: if (muted) 0f else volume.toFloat(),
        onValueChange = { drag = it },
        onValueChangeFinished = {
            drag?.let { cast.setVolume(it.toDouble()) }
            drag = null
        },
        colors = SliderDefaults.colors(inactiveTrackColor = Color.White.copy(alpha = 0.3f)),
        modifier = Modifier.widthIn(max = 96.dp).width(96.dp).height(32.dp).semantics { contentDescription = volumeLabel },
    )
}

/** Warteschlange am Fernseher unter der Fernbedienung (nur, wenn dort etwas wartet). */
@Composable
fun CastQueue(modifier: Modifier = Modifier) {
    val nav = LocalNavigator.current
    val cast = LocalContainer.current.cast
    val queue = cast.session?.state?.queue.orEmpty()
    if (queue.isEmpty()) return
    Surface(color = MaterialTheme.colorScheme.surfaceContainer, shape = RoundedCornerShape(16.dp), modifier = modifier.fillMaxWidth()) {
        Column(Modifier.padding(vertical = 8.dp)) {
            Row(Modifier.padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.cast_queue_title), style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                TextButton(onClick = cast::clearQueue) { Text(stringResource(R.string.cast_queue_clear)) }
            }
            queue.forEach { entry ->
                Row(
                    Modifier
                        .fillMaxWidth()
                        .clickable(enabled = !entry.restricted) { nav.open(Watch(entry.id, remote = entry.kind == CastManager.KIND_REMOTE)) }
                        .padding(start = 16.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(Modifier.width(96.dp).aspectRatio(16f / 9f).background(Color.Black, RoundedCornerShape(8.dp))) {
                        entry.thumbnailUrl?.takeIf { !entry.restricted }?.let {
                            AsyncImage(resolveUrl(it), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                        }
                    }
                    Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
                        Text(
                            entry.title.takeIf { !entry.restricted }.orEmpty().ifBlank { "…" },
                            style = MaterialTheme.typography.bodyMedium,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                        if (!entry.restricted && entry.channelName.isNotBlank()) {
                            Text(entry.channelName, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
                        }
                    }
                    IconButton(onClick = { cast.dequeue(entry.id) }) { Icon(Icons.Filled.Close, stringResource(R.string.cast_queue_remove)) }
                }
            }
        }
    }
}

/**
 * Leiste über dem Miniplayer auf allen anderen Seiten: „Läuft auf …“ mit Play/Pause und Trennen; Antippen öffnet die
 * Fernbedienung (die Watch- bzw. Live-Seite dessen, was dort läuft).
 */
@Composable
fun CastStrip(modifier: Modifier = Modifier) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val cast = container.cast
    val session = cast.session
    val shown = remember { arrayOfNulls<CastManager.Session>(1) }
    session?.let { shown[0] = it }
    AnimatedVisibility(
        visible = session != null && cast.remotesVisible == 0 && !container.isTv,
        enter = expandVertically(expandFrom = Alignment.Bottom) + fadeIn(),
        exit = shrinkVertically(shrinkTowards = Alignment.Bottom) + fadeOut(),
        modifier = modifier,
    ) {
        val s = shown[0] ?: return@AnimatedVisibility
        val tvState = s.state
        val item = tvState?.item?.takeIf { tvState.status != "idle" }
        Surface(color = MaterialTheme.colorScheme.secondaryContainer, contentColor = MaterialTheme.colorScheme.onSecondaryContainer) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .height(52.dp)
                    .clickable {
                        when {
                            item == null || item.restricted -> cast.openPicker()
                            item.kind == CastManager.KIND_LIVE -> nav.openPlaying(LiveWatch(item.id))
                            else -> nav.openPlaying(Watch(item.id, remote = item.kind == CastManager.KIND_REMOTE))
                        }
                    }
                    .padding(start = 16.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Filled.CastConnected, null, Modifier.size(20.dp))
                Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
                    Text(
                        item?.takeIf { !it.restricted }?.title ?: stringResource(R.string.cast_connected_to, s.name),
                        style = MaterialTheme.typography.labelLarge,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (item != null) {
                        Text(stringResource(R.string.cast_playing_on, s.name), style = MaterialTheme.typography.labelSmall, maxLines = 1)
                    }
                }
                if (item != null && s.ready && s.online) {
                    val playing = tvState.status == "playing" || tvState.status == "buffering"
                    IconButton(onClick = { if (playing) cast.pause() else cast.play() }) {
                        Icon(
                            if (playing) Icons.Filled.Pause else Icons.Filled.PlayArrow,
                            stringResource(if (playing) R.string.player_pause else R.string.player_play),
                        )
                    }
                }
                IconButton(onClick = cast::disconnect) { Icon(Icons.Filled.Close, stringResource(R.string.cast_disconnect)) }
            }
        }
    }
}

/** Einstellungen → Gerät verbinden: Liste der Fernseher mit Status; per Code gekoppelte lassen sich entfernen. */
@Composable
fun CastScreensGroup() {
    val container = LocalContainer.current
    val cast = container.cast
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var confirm by remember { mutableStateOf<CastScreenInfo?>(null) }
    val removed = stringResource(R.string.cast_settings_removed)
    LaunchedEffect(cast) { cast.refreshScreens() }
    SettingsGroup(title = stringResource(R.string.cast_settings_title)) {
        if (cast.screens.isEmpty()) {
            SettingsRow(stringResource(R.string.cast_settings_empty), icon = Icons.Outlined.Cast)
        }
        cast.screens.forEach { screen ->
            SettingsRow(
                title = screen.name,
                subtitle = screenSubtitle(screen) + if (screen.relation != "linked") " · " + stringResource(R.string.cast_settings_account_note) else "",
                icon = Icons.Outlined.Tv,
                iconTint = if (screen.online) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                trailing = if (screen.relation == "linked") {
                    { FilledTonalButton(onClick = { confirm = screen }, shapes = ButtonDefaults.shapes()) { Text(stringResource(R.string.cast_settings_remove)) } }
                } else {
                    null
                },
            )
        }
    }
    SettingsNote(stringResource(R.string.cast_settings_hint))
    confirm?.let { screen ->
        AlertDialog(
            onDismissRequest = { confirm = null },
            icon = { Icon(Icons.Outlined.Tv, null) },
            text = { Text(stringResource(R.string.cast_settings_remove_confirm, screen.name)) },
            confirmButton = {
                TextButton(onClick = {
                    confirm = null
                    scope.launch {
                        try {
                            container.api.castUnlink(screen.id)
                            Toast.makeText(context, removed, Toast.LENGTH_SHORT).show()
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            Toast.makeText(context, e.message, Toast.LENGTH_SHORT).show()
                        }
                        cast.refreshScreens()
                    }
                }) { Text(stringResource(R.string.cast_settings_remove)) }
            },
            dismissButton = { TextButton(onClick = { confirm = null }) { Text(stringResource(R.string.common_cancel)) } },
        )
    }
}
