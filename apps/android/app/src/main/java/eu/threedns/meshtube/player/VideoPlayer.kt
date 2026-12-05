package eu.threedns.meshtube.player

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Cast
import androidx.compose.material.icons.filled.ClosedCaption
import androidx.compose.material.icons.filled.FastForward
import androidx.compose.material.icons.filled.FastRewind
import androidx.compose.material.icons.filled.Fullscreen
import androidx.compose.material.icons.filled.FullscreenExit
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Replay
import androidx.compose.material.icons.filled.SkipNext
import androidx.compose.material.icons.filled.SkipPrevious
import androidx.compose.material.icons.outlined.ClosedCaptionOff
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.PictureInPictureAlt
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.media3.common.C
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.ui.compose.ContentFrame
import androidx.media3.ui.compose.SURFACE_TYPE_SURFACE_VIEW
import coil3.compose.AsyncImage
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.Chapter
import eu.threedns.meshtube.data.api.Storyboard
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.LiveBadge
import eu.threedns.meshtube.ui.components.thumbVariant
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.delay

/** Rückmeldung beim Doppeltippen: Richtung, aufaddierte Sekunden, Auslöser für die Animation. */
private data class SeekFeedback(val forward: Boolean, val seconds: Int, val key: Long)

private const val SEEK_STEP_MS = 10_000L
private const val HIDE_AFTER_MS = 3_000L

/**
 * Eigener Compose-Player über dem gemeinsamen ExoPlayer ([PlayerManager.player]) – Bild über media3-ui-compose
 * ([ContentFrame]), die Steuerung in Material 3: Play/Pause, Zeitleiste mit Puffer, Zeit/Dauer, Doppeltippen links
 * und rechts spult ±10 s, lange drücken = 2×, Steuerung blendet nach 3 s aus, Ladeanzeige beim Puffern, Fehler mit
 * „Erneut versuchen“, Vollbild, Einstellungen (Qualität, Geschwindigkeit, Untertitel, Kapitel), Bild-im-Bild.
 * Fernseher: Steuerkreuz auf dem Bild (OK = Steuerung zeigen bzw. Play/Pause, ←/→ = spulen) und Medientasten.
 *
 * [overlay] liegt über allem (z. B. „Als Nächstes“-Karte der Watch-Seite) und bekommt mit, ob die Steuerung zu sehen ist.
 */
@Composable
fun VideoPlayer(
    manager: PlayerManager,
    modifier: Modifier = Modifier,
    fullscreen: Boolean = false,
    onFullscreenChange: ((Boolean) -> Unit)? = null,
    title: String? = null,
    poster: String? = null,
    chapters: List<Chapter> = emptyList(),
    /** Vorschaubilder beim Spulen (URL aufgelöst); null = nur Zeit in der Blase. */
    storyboard: Storyboard? = null,
    live: Boolean = false,
    onMinimize: (() -> Unit)? = null,
    hasPrevious: Boolean = false,
    onPrevious: () -> Unit = {},
    hasNext: Boolean = false,
    onNext: () -> Unit = {},
    showPipButton: Boolean = true,
    focusRequester: FocusRequester? = null,
    pip: Boolean = false,
    /** Steuerung ausblenden, solange ein eigenes Overlay die Fläche braucht (Autoplay-Countdown). */
    hideControls: Boolean = false,
    /** Cast-Symbol oben (Auswahl der Fernseher); null = keins (kein steuerbarer Fernseher, Fernseher selbst). */
    onCast: (() -> Unit)? = null,
    overlay: @Composable BoxScope.(controlsVisible: Boolean) -> Unit = {},
) {
    val player = manager.player
    VideoOutputHost(manager)
    val state = rememberPlayerUiState(player)
    val error by manager.error.collectAsStateWithLifecycle()
    val colors = MeshTubeTheme.colors
    val context = LocalContext.current
    val haptics = LocalHapticFeedback.current
    val focusManager = LocalFocusManager.current
    val pipSupported = remember(context) { context.supportsPip() }
    val focus = focusRequester ?: remember { FocusRequester() }

    var controlsVisible by remember { mutableStateOf(true) }
    var interaction by remember { mutableIntStateOf(0) }
    var scrubbing by remember { mutableStateOf(false) }
    var settingsOpen by remember { mutableStateOf(false) }
    var boosting by remember { mutableStateOf(false) }
    var seekFeedback by remember { mutableStateOf<SeekFeedback?>(null) }
    var selfFocused by remember { mutableStateOf(false) }
    var childFocused by remember { mutableStateOf(false) }

    fun showControls() {
        controlsVisible = true
        interaction++
    }

    // Ausblenden nach 3 s – nur während der Wiedergabe; in der Pause, beim Ziehen und im Menü bleibt sie stehen.
    LaunchedEffect(controlsVisible, state.isPlaying, interaction, scrubbing, settingsOpen) {
        if (controlsVisible && state.isPlaying && !scrubbing && !settingsOpen) {
            delay(HIDE_AFTER_MS)
            controlsVisible = false
        }
    }
    LaunchedEffect(state.ended) { if (state.ended) controlsVisible = true }
    // Fernseher: Lag der Fokus auf einem Knopf, der mit der Steuerung verschwindet, geht er zurück aufs Bild.
    LaunchedEffect(controlsVisible) { if (!controlsVisible && childFocused) bestEffort { focus.requestFocus() } }
    LaunchedEffect(seekFeedback?.key) {
        if (seekFeedback != null) {
            delay(800)
            seekFeedback = null
        }
    }

    fun seekBy(deltaMs: Long) {
        val duration = player.duration.takeIf { it != C.TIME_UNSET && it > 0 }
        val target = (player.currentPosition + deltaMs).coerceAtLeast(0).let { if (duration != null) it.coerceAtMost(duration) else it }
        player.seekTo(target)
    }

    fun togglePlay() {
        when {
            player.playbackState == Player.STATE_ENDED -> {
                player.seekTo(0)
                player.play()
            }
            player.playbackState == Player.STATE_IDLE -> manager.retry()
            player.playWhenReady -> player.pause()
            else -> player.play()
        }
    }

    fun doubleTapSeek(forward: Boolean) {
        val previous = seekFeedback
        val seconds = if (previous != null && previous.forward == forward) previous.seconds + 10 else 10
        seekBy(if (forward) SEEK_STEP_MS else -SEEK_STEP_MS)
        seekFeedback = SeekFeedback(forward, seconds, System.nanoTime())
        if (controlsVisible) interaction++
    }

    val description = stringResource(R.string.player_video)
    Box(
        modifier
            .background(Color.Black)
            .semantics { contentDescription = description }
            .focusRequester(focus)
            .onFocusChanged {
                selfFocused = it.isFocused
                childFocused = it.hasFocus && !it.isFocused
            }
            .onKeyEvent { event ->
                if (event.type != KeyEventType.KeyDown) return@onKeyEvent false
                // Jede Taste (auch auf den Knöpfen) hält die Steuerung offen; sie bubbelt bis hierher.
                if (controlsVisible) interaction++
                when (event.key) {
                    Key.MediaPlayPause -> {
                        togglePlay()
                        showControls()
                        true
                    }
                    Key.MediaPlay -> {
                        player.play()
                        true
                    }
                    Key.MediaPause -> {
                        player.pause()
                        showControls()
                        true
                    }
                    Key.MediaFastForward -> {
                        if (!live) seekBy(SEEK_STEP_MS)
                        showControls()
                        true
                    }
                    Key.MediaRewind -> {
                        if (!live) seekBy(-SEEK_STEP_MS)
                        showControls()
                        true
                    }
                    // Steuerkreuz nur, solange das Bild selbst den Fokus hat – auf den Knöpfen bewegt es den Fokus.
                    Key.DirectionCenter, Key.Enter, Key.NumPadEnter -> {
                        if (!selfFocused) return@onKeyEvent false
                        if (!controlsVisible) showControls() else togglePlay()
                        true
                    }
                    Key.DirectionLeft, Key.DirectionRight -> {
                        if (!selfFocused || live) return@onKeyEvent false
                        seekBy(if (event.key == Key.DirectionRight) SEEK_STEP_MS else -SEEK_STEP_MS)
                        showControls()
                        true
                    }
                    // ↑/↓ auf dem Bild: erst die Steuerung zeigen, dann in die Knöpfe (die Geometrie fände sie nicht,
                    // weil sie IM Bild liegen statt darüber oder darunter).
                    Key.DirectionUp, Key.DirectionDown -> {
                        if (!selfFocused) return@onKeyEvent false
                        if (!controlsVisible) {
                            showControls()
                        } else {
                            focusManager.moveFocus(FocusDirection.Enter)
                        }
                        true
                    }
                    else -> false
                }
            }
            .focusable(),
    ) {
        ContentFrame(player, Modifier.fillMaxSize(), SURFACE_TYPE_SURFACE_VIEW, ContentScale.Fit, false) {
            Box(Modifier.fillMaxSize().background(Color.Black)) {
                if (poster != null) {
                    // Erst die kleine Variante – die Karte davor hat sie meist schon geladen, sie steht sofort da –,
                    // darüber das Original, sobald es kommt. Sonst bliebe die Fläche schwarz, bis 1280 px geladen sind.
                    thumbVariant(poster, 640)?.takeIf { it != poster }?.let { small ->
                        AsyncImage(small, null, Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
                    }
                    AsyncImage(poster, null, Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
                }
            }
        }

        Subtitles(state, controlsVisible, Modifier.align(Alignment.BottomCenter))

        // Bild-im-Bild: nur das Bild (dieselbe Fläche, der Übergang bleibt ohne Schwarzbild), keine Bedienung.
        if (!pip) {
            // Gesten: antippen = Steuerung zeigen/verbergen, doppelt = spulen, lange = 2×. Für Screenreader dieselben
            // Wege als Aktionen (Doppeltippen erreicht man mit TalkBack nicht).
            val showLabel = stringResource(R.string.player_controls_show)
            val backLabel = stringResource(R.string.player_seek_back)
            val forwardLabel = stringResource(R.string.player_seek_forward)
            Box(
                Modifier
                    .fillMaxSize()
                    .semantics {
                        onClick(showLabel) {
                            showControls()
                            true
                        }
                        if (!live) {
                            customActions = listOf(
                                CustomAccessibilityAction(backLabel) {
                                    seekBy(-SEEK_STEP_MS)
                                    true
                                },
                                CustomAccessibilityAction(forwardLabel) {
                                    seekBy(SEEK_STEP_MS)
                                    true
                                },
                            )
                        }
                    }
                    .pointerInput(live) {
                        detectTapGestures(
                            onTap = { offset ->
                                val feedback = seekFeedback
                                val forward = offset.x > size.width / 2
                                // Nach einem Doppeltippen spult jedes weitere Tippen auf derselben Seite weiter (YouTube).
                                if (!live && feedback != null && feedback.forward == forward) {
                                    doubleTapSeek(forward)
                                } else if (controlsVisible) {
                                    controlsVisible = false
                                } else {
                                    showControls()
                                }
                            },
                            onDoubleTap = if (live) null else { offset -> doubleTapSeek(offset.x > size.width / 2) },
                            onLongPress = if (live) {
                                null
                            } else {
                                { _ ->
                                    if (player.isPlaying) {
                                        boosting = true
                                        manager.setBoost(true)
                                        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                    }
                                }
                            },
                            onPress = {
                                tryAwaitRelease()
                                if (boosting) {
                                    boosting = false
                                    manager.setBoost(false)
                                }
                            },
                        )
                    },
            )

            SeekFeedbackOverlay(seekFeedback)

            AnimatedVisibility(
                visible = controlsVisible && error == null && !hideControls,
                enter = fadeIn(),
                exit = fadeOut(),
                modifier = Modifier.matchParentSize(),
            ) {
                CompositionLocalProvider(androidx.compose.material3.LocalContentColor provides colors.onVideo) {
                    Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.42f))) {
                        TopControls(
                            modifier = Modifier.align(Alignment.TopCenter),
                            fullscreen = fullscreen,
                            title = title,
                            onMinimize = onMinimize,
                            hasCaptions = state.hasCaptions,
                            captionsOn = state.captionsOn,
                            onCaptions = {
                                interaction++
                                if (state.captionsOn) {
                                    manager.setCaption(null)
                                } else {
                                    val first = player.currentTracks.groups.firstOrNull { it.type == C.TRACK_TYPE_TEXT }
                                    manager.setCaption(first?.getTrackFormat(0)?.language)
                                }
                            },
                            showPip = showPipButton && pipSupported,
                            onPip = { context.findActivity()?.enterPip() },
                            onSettings = { settingsOpen = true },
                            onCast = onCast?.let { cast -> { interaction++; cast() } },
                        )
                        CenterControls(
                            modifier = Modifier.align(Alignment.Center),
                            state = state,
                            hasPrevious = hasPrevious,
                            onPrevious = onPrevious,
                            hasNext = hasNext,
                            onNext = onNext,
                            onToggle = {
                                togglePlay()
                                interaction++
                            },
                        )
                        BottomControls(
                            modifier = Modifier.align(Alignment.BottomCenter),
                            state = state,
                            live = live,
                            fullscreen = fullscreen,
                            chapters = chapters,
                            storyboard = storyboard,
                            onFullscreenChange = onFullscreenChange,
                            onSeek = { ms ->
                                player.seekTo(ms)
                                interaction++
                            },
                            onScrub = { scrubbing = it != null },
                        )
                    }
                }
            }

            // Steuerung aus: dünne Fortschrittslinie unten (wie YouTube), im Vollbild nicht.
            if (!controlsVisible && !fullscreen && !live && state.durationMs > 0 && error == null) {
                ProgressLine(
                    fraction = { state.positionMs.toFloat() / state.durationMs },
                    track = colors.onVideo.copy(alpha = 0.25f),
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.align(Alignment.BottomStart).fillMaxWidth().height(2.dp),
                )
            }

            if (state.buffering && error == null) {
                val loading = stringResource(R.string.player_buffering)
                LoadingIndicator(
                    Modifier.align(Alignment.Center).size(64.dp).semantics { contentDescription = loading },
                    color = colors.onVideo,
                )
            }

            AnimatedVisibility(boosting, enter = fadeIn(), exit = fadeOut(), modifier = Modifier.align(Alignment.TopCenter).padding(top = 12.dp)) {
                Surface(color = colors.scrim, contentColor = colors.onVideo, shape = CircleShape) {
                    Row(Modifier.padding(horizontal = 14.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(stringResource(R.string.player_speed_value, formatSpeed(PlayerManager.BOOST_SPEED)), style = MaterialTheme.typography.labelLarge)
                        Spacer(Modifier.width(4.dp))
                        Icon(Icons.Filled.FastForward, stringResource(R.string.player_boost), Modifier.size(18.dp))
                    }
                }
            }

            error?.let { e -> ErrorOverlay(e, onRetry = { manager.retry() }, modifier = Modifier.align(Alignment.Center)) }

            overlay(controlsVisible)
        }
    }

    if (settingsOpen && !pip) {
        PlayerSettingsSheet(
            manager = manager,
            state = state,
            chapters = chapters,
            live = live,
            onSeek = { player.seekTo(it) },
            onDismiss = {
                settingsOpen = false
                interaction++
            },
        )
    }
}

@Composable
private fun TopControls(
    modifier: Modifier,
    fullscreen: Boolean,
    title: String?,
    onMinimize: (() -> Unit)?,
    hasCaptions: Boolean,
    captionsOn: Boolean,
    onCaptions: () -> Unit,
    showPip: Boolean,
    onPip: () -> Unit,
    onSettings: () -> Unit,
    onCast: (() -> Unit)?,
) {
    // Im Vollbild zeichnet das Bild bis in die Kamera-Aussparung (Edge-to-Edge) – die Bedienelemente nicht.
    Row(modifier.fillMaxWidth().cutoutPadding(fullscreen).padding(horizontal = 4.dp, vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
        if (onMinimize != null && !fullscreen) {
            IconButton(onClick = onMinimize) { Icon(Icons.Filled.KeyboardArrowDown, stringResource(R.string.player_minimize)) }
        }
        if (fullscreen && title != null) {
            Text(
                title,
                style = MaterialTheme.typography.titleMedium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).padding(horizontal = 12.dp),
            )
        } else {
            Spacer(Modifier.weight(1f))
        }
        if (onCast != null) IconButton(onClick = onCast) { Icon(Icons.Filled.Cast, stringResource(R.string.cast_button)) }
        if (hasCaptions) {
            IconButton(onClick = onCaptions) {
                Icon(
                    if (captionsOn) Icons.Filled.ClosedCaption else Icons.Outlined.ClosedCaptionOff,
                    stringResource(if (captionsOn) R.string.player_captions_turn_off else R.string.player_captions_turn_on),
                )
            }
        }
        if (showPip) IconButton(onClick = onPip) { Icon(Icons.Outlined.PictureInPictureAlt, stringResource(R.string.player_pip)) }
        IconButton(onClick = onSettings) { Icon(Icons.Outlined.Settings, stringResource(R.string.player_settings)) }
    }
}

@Composable
private fun CenterControls(
    modifier: Modifier,
    state: PlayerUiState,
    hasPrevious: Boolean,
    onPrevious: () -> Unit,
    hasNext: Boolean,
    onNext: () -> Unit,
    onToggle: () -> Unit,
) {
    val scrim = MeshTubeTheme.colors.scrim
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(28.dp), verticalAlignment = Alignment.CenterVertically) {
        val sideColors = IconButtonDefaults.iconButtonColors(containerColor = scrim.copy(alpha = 0.35f))
        Box(Modifier.size(52.dp)) {
            if (hasPrevious) {
                IconButton(onClick = onPrevious, modifier = Modifier.fillMaxSize(), colors = sideColors) {
                    Icon(Icons.Filled.SkipPrevious, stringResource(R.string.player_previous), Modifier.size(32.dp))
                }
            }
        }
        Box(Modifier.size(76.dp), contentAlignment = Alignment.Center) {
            // Beim Puffern steht dort die Ladeanzeige (außerhalb der Steuerung, sie bleibt auch ohne sie sichtbar).
            if (!state.buffering) {
                IconButton(
                    onClick = onToggle,
                    modifier = Modifier.fillMaxSize(),
                    colors = IconButtonDefaults.iconButtonColors(containerColor = scrim.copy(alpha = 0.45f)),
                ) {
                    val (icon, label) = when {
                        state.ended -> Icons.Filled.Replay to R.string.player_replay
                        state.playWhenReady -> Icons.Filled.Pause to R.string.player_pause
                        else -> Icons.Filled.PlayArrow to R.string.player_play
                    }
                    Icon(icon, stringResource(label), Modifier.size(48.dp))
                }
            }
        }
        Box(Modifier.size(52.dp)) {
            if (hasNext) {
                IconButton(onClick = onNext, modifier = Modifier.fillMaxSize(), colors = sideColors) {
                    Icon(Icons.Filled.SkipNext, stringResource(R.string.player_next), Modifier.size(32.dp))
                }
            }
        }
    }
}

@Composable
private fun BottomControls(
    modifier: Modifier,
    state: PlayerUiState,
    live: Boolean,
    fullscreen: Boolean,
    chapters: List<Chapter>,
    storyboard: Storyboard?,
    onFullscreenChange: ((Boolean) -> Unit)?,
    onSeek: (Long) -> Unit,
    onScrub: (Long?) -> Unit,
) {
    Column(modifier.fillMaxWidth().cutoutPadding(fullscreen).padding(start = 12.dp, end = 4.dp, bottom = if (fullscreen) 12.dp else 0.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            // Zeit + Kapitel nehmen den ganzen Rest – zwei Gewichte in derselben Zeile teilten sich den Platz, und auf
            // breiten Bildschirmen blieb hinter einem kurzen Kapiteltitel die halbe Leiste leer (Vollbild stand mittig).
            Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                if (live) {
                    LiveBadge()
                } else {
                    val chapter = chapterAt(chapters, state.positionMs / 1000.0)
                    Text(
                        stringResource(R.string.player_time, Format.position(state.positionMs), Format.position(state.durationMs)),
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = FontWeight.Medium,
                    )
                    if (chapter != null) {
                        Text(
                            " · ${chapter.title}",
                            style = MaterialTheme.typography.labelLarge,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false).widthIn(max = 260.dp),
                        )
                    }
                }
            }
            if (onFullscreenChange != null) {
                IconButton(onClick = { onFullscreenChange(!fullscreen) }) {
                    Icon(
                        if (fullscreen) Icons.Filled.FullscreenExit else Icons.Filled.Fullscreen,
                        stringResource(if (fullscreen) R.string.player_fullscreen_exit else R.string.player_fullscreen),
                    )
                }
            }
        }
        if (!live) {
            SeekBar(
                positionMs = state.positionMs,
                bufferedMs = state.bufferedMs,
                durationMs = state.durationMs,
                onSeek = onSeek,
                chapters = chapters,
                storyboard = storyboard,
                onScrub = onScrub,
                modifier = Modifier.padding(end = 8.dp),
            )
        }
    }
}

/** Untertitel als Text über dem Bild (PlayerSurface zeichnet keine); über der Steuerung, wenn sie zu sehen ist. */
@Composable
private fun Subtitles(state: PlayerUiState, controlsVisible: Boolean, modifier: Modifier) {
    val text = state.cues.mapNotNull { it.text?.toString()?.takeIf(String::isNotBlank) }.joinToString("\n")
    if (text.isEmpty()) return
    val colors = MeshTubeTheme.colors
    Text(
        text,
        color = colors.onVideo,
        style = MaterialTheme.typography.bodyLarge,
        textAlign = TextAlign.Center,
        modifier = modifier
            .padding(start = 24.dp, end = 24.dp, bottom = if (controlsVisible) 72.dp else 14.dp)
            .background(Color.Black.copy(alpha = 0.6f), RoundedCornerShape(6.dp))
            .padding(horizontal = 8.dp, vertical = 2.dp),
    )
}

@Composable
private fun BoxScope.SeekFeedbackOverlay(feedback: SeekFeedback?) {
    val colors = MeshTubeTheme.colors
    // Letzte Richtung merken, damit das Ausblenden auf derselben Seite passiert.
    var lastForward by remember { mutableStateOf(true) }
    var lastSeconds by remember { mutableIntStateOf(10) }
    if (feedback != null) {
        lastForward = feedback.forward
        lastSeconds = feedback.seconds
    }
    AnimatedVisibility(
        visible = feedback != null,
        enter = fadeIn(),
        exit = fadeOut(),
        modifier = Modifier
            .align(if (lastForward) Alignment.CenterEnd else Alignment.CenterStart)
            .fillMaxHeight()
            .fillMaxWidth(0.38f),
    ) {
        val shape = if (lastForward) {
            RoundedCornerShape(topStartPercent = 50, bottomStartPercent = 50)
        } else {
            RoundedCornerShape(topEndPercent = 50, bottomEndPercent = 50)
        }
        Box(Modifier.fillMaxSize().background(colors.onVideo.copy(alpha = 0.14f), shape), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                // Jedes weitere Tippen lässt das Symbol neu aufploppen.
                androidx.compose.runtime.key(feedback?.key) {
                    val appear = remember { MutableTransitionState(false).apply { targetState = true } }
                    AnimatedVisibility(visibleState = appear, enter = scaleIn(initialScale = 0.6f) + fadeIn()) {
                        Icon(
                            if (lastForward) Icons.Filled.FastForward else Icons.Filled.FastRewind,
                            null,
                            tint = colors.onVideo,
                            modifier = Modifier.size(36.dp),
                        )
                    }
                }
                Text(
                    pluralStringResource(R.plurals.player_seek_feedback, lastSeconds, lastSeconds),
                    color = colors.onVideo,
                    style = MaterialTheme.typography.labelLarge,
                )
            }
        }
    }
}

@Composable
private fun ErrorOverlay(error: PlaybackException, onRetry: () -> Unit, modifier: Modifier) {
    val colors = MeshTubeTheme.colors
    val network = error.errorCode in PlaybackException.ERROR_CODE_IO_UNSPECIFIED..PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE
    Column(
        modifier.padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(Icons.Outlined.ErrorOutline, null, tint = colors.onVideo, modifier = Modifier.size(40.dp))
        Text(stringResource(R.string.player_error), color = colors.onVideo, style = MaterialTheme.typography.titleMedium)
        Text(
            stringResource(if (network) R.string.player_error_network else R.string.player_error_source),
            color = colors.onVideoVariant,
            style = MaterialTheme.typography.bodyMedium,
            textAlign = TextAlign.Center,
        )
        FilledTonalButton(onClick = onRetry, shapes = ButtonDefaults.shapes()) {
            Icon(Icons.Outlined.Refresh, null, Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
            Text(stringResource(R.string.common_retry))
        }
    }
}

/** Abstand zur Kamera-Aussparung – nur im Vollbild (sonst liegen die Leisten ohnehin unter der Statusleiste). */
@Composable
internal fun Modifier.cutoutPadding(fullscreen: Boolean): Modifier =
    if (fullscreen) windowInsetsPadding(WindowInsets.displayCutout) else this
