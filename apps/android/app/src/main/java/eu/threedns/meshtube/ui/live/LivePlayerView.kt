package eu.threedns.meshtube.ui.live

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.Chat
import androidx.compose.material.icons.outlined.SpeakerNotesOff
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.outlined.Fullscreen
import androidx.compose.material.icons.outlined.FullscreenExit
import androidx.compose.material.icons.automirrored.outlined.VolumeOff
import androidx.compose.material.icons.automirrored.outlined.VolumeUp
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.media3.common.C
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.ui.compose.PlayerSurface
import androidx.media3.ui.compose.SURFACE_TYPE_SURFACE_VIEW
import androidx.media3.ui.compose.modifiers.resizeWithContentScale
import androidx.media3.ui.compose.state.rememberPresentationState
import coil3.compose.AsyncImage
import eu.threedns.meshtube.R
import eu.threedns.meshtube.live.webrtc.WebRtcPlayback
import eu.threedns.meshtube.live.webrtc.WebRtcVideo
import eu.threedns.meshtube.live.webrtc.WhepPlayer
import eu.threedns.meshtube.live.webrtc.WhepState
import eu.threedns.meshtube.player.cutoutPadding
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.resolveUrl
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import kotlinx.coroutines.delay

/**
 * Wiedergabe eines Livestreams im gemeinsamen Player (läuft im Miniplayer, Hintergrund und Bild-im-Bild weiter) mit
 * schlanker Live-Steuerung: Pause/Weiter, LIVE-Punkt bzw. „Zum Live-Rand“, Zuschauer, Vollbild und – im Vollbild – der
 * Chat-Schalter. Antippen blendet die Steuerung ein; sie verschwindet nach ein paar Sekunden von selbst.
 */
@Composable
internal fun LivePlayerView(
    player: Player,
    posterUrl: String?,
    viewers: Long,
    fullscreen: Boolean,
    inPip: Boolean,
    onToggleFullscreen: () -> Unit,
    onBack: (() -> Unit)?,
    chatVisible: Boolean?,
    onToggleChat: () -> Unit,
    /** Streamer kurz weg (Gnadenfrist): statt eines Fehlers „wird gleich fortgesetzt“ – die Seite startet neu. */
    reconnecting: Boolean,
    /** Wiedergabe gescheitert – die Seite fragt nach, ob der Streamer nur kurz weg ist. */
    onPlaybackError: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = MeshTubeTheme.colors
    var playing by remember(player) { mutableStateOf(player.isPlaying) }
    var playWhenReady by remember(player) { mutableStateOf(player.playWhenReady) }
    var buffering by remember(player) { mutableStateOf(player.playbackState == Player.STATE_BUFFERING) }
    var error by remember(player) { mutableStateOf<PlaybackException?>(player.playerError) }
    var controls by remember { mutableStateOf(true) }
    var interaction by remember { mutableIntStateOf(0) }
    var behindLive by remember { mutableStateOf(false) }

    DisposableEffect(player) {
        val listener = object : Player.Listener {
            override fun onIsPlayingChanged(isPlaying: Boolean) {
                playing = isPlaying
            }

            override fun onPlayWhenReadyChanged(ready: Boolean, reason: Int) {
                playWhenReady = ready
                // Von außen angehalten (andere App nimmt den Ton, Kopfhörer raus): Bedienung zeigen statt stehendem Bild.
                if (!ready && reason != Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST) controls = true
            }

            override fun onPlaybackStateChanged(state: Int) {
                buffering = state == Player.STATE_BUFFERING
                if (state == Player.STATE_READY) error = null
            }

            override fun onPlayerErrorChanged(e: PlaybackException?) {
                error = e
            }
        }
        player.addListener(listener)
        onDispose { player.removeListener(listener) }
    }

    LaunchedEffect(error) { if (error != null) onPlaybackError() }

    // Abstand zum Live-Rand: wer pausiert oder zurückliegt, bekommt „Zum Live-Rand“ statt des roten Punkts.
    LaunchedEffect(player) {
        while (true) {
            val offset = player.currentLiveOffset
            behindLive = player.isCurrentMediaItemLive && offset != C.TIME_UNSET && offset > LIVE_EDGE_SLACK_MS
            delay(1_000)
        }
    }
    // Steuerung blendet sich bei laufender Wiedergabe nach ein paar Sekunden aus.
    LaunchedEffect(controls, interaction, playing) {
        if (controls && playing) {
            delay(CONTROLS_HIDE_MS)
            controls = false
        }
    }

    fun togglePlay() {
        if (player.playWhenReady) {
            player.pause()
        } else {
            // Live geht nach einer Pause am Rand weiter (wie im Web), nicht an der alten Stelle: Die liegt nach einer
            // Weile außerhalb des Live-Fensters und endete in einem Fehler.
            player.seekToDefaultPosition()
            if (player.playbackState == Player.STATE_IDLE || player.playerError != null) player.prepare()
            player.play()
        }
        interaction++
    }

    Box(
        modifier
            .background(Color.Black)
            .onKeyEvent { event ->
                if (event.type != KeyEventType.KeyDown) return@onKeyEvent false
                when (event.key) {
                    Key.DirectionCenter, Key.Enter, Key.NumPadEnter, Key.MediaPlayPause, Key.Spacebar -> {
                        if (!controls) controls = true else togglePlay()
                        true
                    }
                    else -> {
                        controls = true
                        interaction++
                        false
                    }
                }
            }
            .focusable()
            .pointerInput(Unit) {
                detectTapGestures(
                    onTap = {
                        controls = !controls
                        interaction++
                    },
                    onDoubleTap = { onToggleFullscreen() },
                )
            },
        contentAlignment = Alignment.Center,
    ) {
        val presentation = rememberPresentationState(player)
        PlayerSurface(
            player = player,
            surfaceType = SURFACE_TYPE_SURFACE_VIEW,
            modifier = Modifier.resizeWithContentScale(ContentScale.Fit, presentation.videoSizeDp),
        )
        if (presentation.coverSurface) {
            val poster = resolveUrl(posterUrl)
            if (poster != null) AsyncImage(poster, null, contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize())
        }
        // Streamer kurz weg: Solange noch Gepuffertes läuft, weiterspielen; danach „wird gleich fortgesetzt“.
        val waiting = reconnecting && playWhenReady && (error != null || !playing)
        if (waiting) {
            ReconnectingNotice(inPip)
        } else if (error == null && (buffering || presentation.coverSurface) && playWhenReady) {
            LoadingIndicator(color = Color.White)
        }

        error?.takeIf { !waiting }?.let {
            Column(
                Modifier.background(colors.scrim, RoundedCornerShape(16.dp)).padding(20.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Icon(Icons.Outlined.WarningAmber, null, tint = Color.White)
                Text(stringResource(R.string.live_playback_failed), color = Color.White, style = MaterialTheme.typography.titleSmall)
                Button(onClick = {
                    player.prepare()
                    player.play()
                }, shapes = ButtonDefaults.shapes()) { Text(stringResource(R.string.common_retry)) }
            }
        }

        AnimatedVisibility(visible = controls && !inPip && error == null && !waiting, enter = fadeIn(), exit = fadeOut(), modifier = Modifier.fillMaxSize()) {
            Box(Modifier.fillMaxSize().background(colors.scrim.copy(alpha = 0.35f)).cutoutPadding(fullscreen)) {
                if (onBack != null) {
                    IconButton(onClick = onBack, modifier = Modifier.align(Alignment.TopStart).padding(4.dp)) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back), tint = Color.White)
                    }
                }
                FilledIconButton(
                    onClick = ::togglePlay,
                    colors = IconButtonDefaults.filledIconButtonColors(containerColor = colors.scrim, contentColor = Color.White),
                    shapes = IconButtonDefaults.shapes(),
                    modifier = Modifier.align(Alignment.Center).size(64.dp),
                ) {
                    Icon(
                        if (playWhenReady) Icons.Filled.Pause else Icons.Filled.PlayArrow,
                        stringResource(if (playWhenReady) R.string.live_pause else R.string.live_play),
                        Modifier.size(36.dp),
                    )
                }
                Row(
                    Modifier.align(Alignment.BottomStart).fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    LiveEdgePill(behind = behindLive || !playWhenReady) {
                        player.seekToDefaultPosition()
                        player.play()
                        interaction++
                    }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Outlined.Visibility, null, tint = Color.White, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text(
                            pluralStringResource(R.plurals.live_viewers, viewers.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), Format.compact(viewers)),
                            color = Color.White,
                            style = MaterialTheme.typography.labelMedium,
                        )
                    }
                    Spacer(Modifier.weight(1f))
                    if (chatVisible != null) {
                        IconButton(onClick = {
                            onToggleChat()
                            interaction++
                        }) {
                            Icon(
                                if (chatVisible) Icons.Outlined.SpeakerNotesOff else Icons.AutoMirrored.Outlined.Chat,
                                stringResource(if (chatVisible) R.string.live_hide_chat else R.string.live_show_chat),
                                tint = Color.White,
                            )
                        }
                    }
                    IconButton(onClick = onToggleFullscreen) {
                        Icon(
                            if (fullscreen) Icons.Outlined.FullscreenExit else Icons.Outlined.Fullscreen,
                            stringResource(if (fullscreen) R.string.live_exit_fullscreen else R.string.live_fullscreen),
                            tint = Color.White,
                        )
                    }
                }
            }
        }
    }
}

/** „Stream wird gleich fortgesetzt …“ – der Streamer ist kurz weg, der Server wartet auf ihn (Gnadenfrist). */
@Composable
private fun ReconnectingNotice(inPip: Boolean) {
    val colors = MeshTubeTheme.colors
    Column(
        Modifier.padding(16.dp).background(colors.scrim, RoundedCornerShape(16.dp)).padding(20.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        LoadingIndicator(color = Color.White)
        Text(
            stringResource(R.string.live_reconnecting),
            color = Color.White,
            style = MaterialTheme.typography.titleSmall,
            textAlign = TextAlign.Center,
        )
        if (!inPip) {
            Text(
                stringResource(R.string.live_reconnecting_text),
                color = colors.onVideoVariant,
                style = MaterialTheme.typography.bodySmall,
                textAlign = TextAlign.Center,
            )
        }
    }
}

/** Roter Punkt + „LIVE“ am Live-Rand; zurückliegend grau und antippbar („Zum Live-Rand“). */
@Composable
private fun LiveEdgePill(behind: Boolean, onJump: () -> Unit) {
    val colors = MeshTubeTheme.colors
    Row(
        Modifier
            .clip(RoundedCornerShape(50))
            .background(colors.scrim)
            .then(if (behind) Modifier.clickable(onClick = onJump) else Modifier)
            .padding(horizontal = 10.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(8.dp).background(if (behind) colors.onVideoVariant else colors.live, CircleShape))
        Spacer(Modifier.width(6.dp))
        Text(
            stringResource(if (behind) R.string.live_go_live_edge else R.string.video_live),
            color = Color.White,
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.Bold,
        )
    }
}

/** Ab diesem Abstand (über dem Ziel von 4 s) gilt man als „nicht mehr live“. */
private const val LIVE_EDGE_SLACK_MS = 12_000L
private const val CONTROLS_HIDE_MS = 3_500L

/**
 * Wiedergabe per WHEP (WebRTC) – für Streams ohne HLS. Gleiche Bedienung wie [LivePlayerView], aber: Pause = trennen,
 * Weiter = neu verbinden (am Live-Rand, etwas anderes gibt es bei WebRTC nicht), dazu ein Ton-Schalter. Läuft nicht im
 * Miniplayer und nicht im Hintergrund weiter (der gemeinsame Player bleibt HLS vorbehalten); unsichtbar wird getrennt.
 */
@Composable
internal fun WhepPlayerView(
    player: WhepPlayer,
    posterUrl: String?,
    viewers: Long,
    /** Streamer kurz weg (Gnadenfrist): statt „Verbindung fehlgeschlagen“ „wird gleich fortgesetzt“. */
    reconnecting: Boolean,
    fullscreen: Boolean,
    inPip: Boolean,
    onToggleFullscreen: () -> Unit,
    onBack: (() -> Unit)?,
    chatVisible: Boolean?,
    onToggleChat: () -> Unit,
    onVideoSize: (Int, Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = MeshTubeTheme.colors
    val state by player.state.collectAsStateWithLifecycle()
    val paused by player.paused.collectAsStateWithLifecycle()
    val muted by player.muted.collectAsStateWithLifecycle()
    val restarting by player.restarting.collectAsStateWithLifecycle()
    var hasFrame by remember(player) { mutableStateOf(false) }
    var controls by remember { mutableStateOf(true) }
    var interaction by remember { mutableIntStateOf(0) }
    val playing = state == WhepState.Playing

    // Solange das Bild zu sehen ist: Play/Pause im Bild-im-Bild-Fenster (MainActivity) steuert diesen Player.
    DisposableEffect(player) {
        WebRtcPlayback.show(player)
        onDispose { WebRtcPlayback.hide(player) }
    }

    LaunchedEffect(controls, interaction, playing) {
        if (controls && playing) {
            delay(CONTROLS_HIDE_MS)
            controls = false
        }
    }
    // Angehalten ohne eigenes Zutun (eine andere App nimmt den Ton, Kopfhörer raus): Bedienung zeigen – sonst bliebe
    // ein stehendes Bild ohne Hinweis, dass es nur angehalten ist.
    LaunchedEffect(paused) { if (paused) controls = true }

    fun togglePlay() {
        if (paused || state is WhepState.Failed) player.resume() else player.pause()
        interaction++
    }

    Box(
        modifier
            .background(Color.Black)
            .onKeyEvent { event ->
                if (event.type != KeyEventType.KeyDown) return@onKeyEvent false
                when (event.key) {
                    Key.DirectionCenter, Key.Enter, Key.NumPadEnter, Key.MediaPlayPause, Key.Spacebar -> {
                        if (!controls) controls = true else togglePlay()
                        true
                    }
                    else -> {
                        controls = true
                        interaction++
                        false
                    }
                }
            }
            .focusable()
            .pointerInput(Unit) {
                detectTapGestures(
                    onTap = {
                        controls = !controls
                        interaction++
                    },
                    onDoubleTap = { onToggleFullscreen() },
                )
            },
        contentAlignment = Alignment.Center,
    ) {
        WebRtcVideo(
            eglContext = player.eglContext,
            output = player.output,
            modifier = Modifier.fillMaxSize(),
            onFirstFrame = { hasFrame = true },
            onVideoSize = onVideoSize,
        )
        if (!hasFrame) {
            val poster = resolveUrl(posterUrl)
            if (poster != null) AsyncImage(poster, null, contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize())
        }
        // Streamer kurz weg: Das ViewModel verbindet neu, sobald er zurück ist – bis dahin kein Fehler.
        val waiting = reconnecting && !paused && !playing
        if (waiting) {
            ReconnectingNotice(inPip)
        } else if (state == WhepState.Connecting || (playing && (!hasFrame || restarting))) {
            // Auch während eines ICE-Neustarts (Netzwechsel): Das Bild kann kurz stehen.
            LoadingIndicator(color = Color.White)
        }

        (state as? WhepState.Failed)?.takeIf { !waiting }?.let {
            Column(
                Modifier.padding(16.dp).background(colors.scrim, RoundedCornerShape(16.dp)).padding(20.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Icon(Icons.Outlined.WarningAmber, null, tint = Color.White)
                Text(stringResource(R.string.live_broadcast_whep_failed), color = Color.White, style = MaterialTheme.typography.titleSmall)
                if (!inPip) {
                    Text(
                        stringResource(R.string.live_broadcast_whep_failed_text),
                        color = colors.onVideoVariant,
                        style = MaterialTheme.typography.bodySmall,
                        textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                    )
                    Button(onClick = { player.resume() }, shapes = ButtonDefaults.shapes()) { Text(stringResource(R.string.common_retry)) }
                }
            }
        }

        val showControls = controls && !inPip && state !is WhepState.Failed && !waiting
        AnimatedVisibility(visible = showControls, enter = fadeIn(), exit = fadeOut(), modifier = Modifier.fillMaxSize()) {
            Box(Modifier.fillMaxSize().background(colors.scrim.copy(alpha = 0.35f)).cutoutPadding(fullscreen)) {
                if (onBack != null) {
                    IconButton(onClick = onBack, modifier = Modifier.align(Alignment.TopStart).padding(4.dp)) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back), tint = Color.White)
                    }
                }
                FilledIconButton(
                    onClick = ::togglePlay,
                    colors = IconButtonDefaults.filledIconButtonColors(containerColor = colors.scrim, contentColor = Color.White),
                    shapes = IconButtonDefaults.shapes(),
                    modifier = Modifier.align(Alignment.Center).size(64.dp),
                ) {
                    Icon(
                        if (paused) Icons.Filled.PlayArrow else Icons.Filled.Pause,
                        stringResource(if (paused) R.string.live_play else R.string.live_pause),
                        Modifier.size(36.dp),
                    )
                }
                Row(
                    Modifier.align(Alignment.BottomStart).fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    // Live-Rand ist bei WebRTC immer – nach einer Pause verbindet „Weiter“ frisch.
                    LiveEdgePill(behind = paused) { togglePlay() }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Outlined.Visibility, null, tint = Color.White, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text(
                            pluralStringResource(R.plurals.live_viewers, viewers.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), Format.compact(viewers)),
                            color = Color.White,
                            style = MaterialTheme.typography.labelMedium,
                        )
                    }
                    Spacer(Modifier.weight(1f))
                    IconButton(onClick = {
                        player.setMuted(!muted)
                        interaction++
                    }) {
                        Icon(
                            if (muted) Icons.AutoMirrored.Outlined.VolumeOff else Icons.AutoMirrored.Outlined.VolumeUp,
                            stringResource(if (muted) R.string.live_broadcast_whep_unmute else R.string.live_broadcast_whep_mute),
                            tint = Color.White,
                        )
                    }
                    if (chatVisible != null) {
                        IconButton(onClick = {
                            onToggleChat()
                            interaction++
                        }) {
                            Icon(
                                if (chatVisible) Icons.Outlined.SpeakerNotesOff else Icons.AutoMirrored.Outlined.Chat,
                                stringResource(if (chatVisible) R.string.live_hide_chat else R.string.live_show_chat),
                                tint = Color.White,
                            )
                        }
                    }
                    IconButton(onClick = onToggleFullscreen) {
                        Icon(
                            if (fullscreen) Icons.Outlined.FullscreenExit else Icons.Outlined.Fullscreen,
                            stringResource(if (fullscreen) R.string.live_exit_fullscreen else R.string.live_fullscreen),
                            tint = Color.White,
                        )
                    }
                }
            }
        }
    }
}
