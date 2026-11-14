package eu.threedns.meshtube.ui.live

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.OpenInBrowser
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material.icons.outlined.WifiTethering
import androidx.compose.material.icons.outlined.WifiTetheringOff
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.currentStateAsState
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.LiveStream
import eu.threedns.meshtube.live.webrtc.WhepState
import eu.threedns.meshtube.player.KeepScreenOn
import eu.threedns.meshtube.player.PipController
import eu.threedns.meshtube.player.PlaybackItem
import eu.threedns.meshtube.player.VideoOutputHost
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.RichText
import eu.threedns.meshtube.ui.components.SubscribeButton
import eu.threedns.meshtube.ui.components.openInstancePage
import eu.threedns.meshtube.ui.components.rememberFullSheetState
import eu.threedns.meshtube.ui.cast.CastIconButton
import eu.threedns.meshtube.ui.cast.CastRemote
import eu.threedns.meshtube.ui.cast.castRefOfLive
import eu.threedns.meshtube.ui.components.shareLink
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.nav.Channel
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Login
import eu.threedns.meshtube.ui.nav.Tag
import eu.threedns.meshtube.ui.theme.LightSystemBarIcons
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import kotlinx.coroutines.delay

/**
 * Livestream-Seite: oben die Bühne (Player bzw. Schloss/Offline/WebRTC-Hinweis), darunter bzw. daneben Infos und
 * Chat. Hochkant: Player, kompakte Kopfzeile (Details im Sheet), Chat füllt den Rest. Quer/Tablet: Chat als Spalte
 * rechts. Vollbild: nur der Player, der Chat lässt sich daneben einblenden. Im Bild-im-Bild nur das Video.
 */
@Composable
internal fun LiveWatchContent(vm: LiveWatchViewModel, stream: LiveStream) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val lifecycleState by lifecycleOwner.lifecycle.currentStateAsState()
    val visible = lifecycleState.isAtLeast(Lifecycle.State.STARTED)
    val inPip by PipController.inPip.collectAsStateWithLifecycle()
    var fullscreen by rememberSaveable { mutableStateOf(false) }
    var chatInFullscreen by rememberSaveable { mutableStateOf(false) }
    var details by remember { mutableStateOf(false) }
    val handle = vm.handle
    // Mit einem Fernseher verbunden: Der Stream läuft dort (beim ersten Öffnen dorthin geschickt), hier die Fernbedienung.
    val cast = container.cast
    val castRef = castRefOfLive(handle)
    val casting = cast.session != null && stream.isLive && !stream.locked
    val url = stream.hlsUrl?.let { container.apiClient.resolve(it) }?.takeIf { stream.isLive && !stream.locked && !casting }
    val playable = url != null
    // Nur per WebRTC gesendet (WHIP ohne HLS-Fallback): Wiedergabe über WHEP statt über den gemeinsamen Player. Gibt
    // es HLS, bleibt es beim gemeinsamen Player (Miniplayer, Bild-im-Bild, Hintergrund) – auch wenn WHEP ginge.
    val whepUrl = stream.whepUrl?.takeIf { url == null && stream.isLive && !stream.locked && !casting }?.let { container.apiClient.resolve(it) }
    LaunchedEffect(casting, url != null || whepUrl != null) {
        when {
            casting && !vm.castOpened -> {
                vm.castOpened = true
                if (!cast.showing(castRef)) cast.load(castRef)
            }
            url != null || whepUrl != null -> vm.castOpened = true
        }
    }
    val webrtc = whepUrl != null
    LaunchedEffect(whepUrl, visible || inPip) { vm.setWhepSource(whepUrl, visible || inPip) }
    // Seite verlassen (Kanal geöffnet …): WHEP hat keinen Miniplayer – Ton ohne sichtbaren Player wäre ein Rätsel.
    DisposableEffect(vm) { onDispose { vm.setWhepSource(null, visible = false) } }
    LaunchedEffect(webrtc) {
        // Was im gemeinsamen Player noch läuft (Miniplayer), endet – wie bei jedem neuen Inhalt; sonst spräche es
        // durch den Stream hindurch.
        if (webrtc && container.player.current.value != null) container.player.stop()
    }
    val whep = vm.whep
    val whepPlaying = whep?.let {
        val whepState by it.state.collectAsStateWithLifecycle()
        whepState is WhepState.Playing
    } == true
    var whepSize by remember { mutableStateOf(IntSize(16, 9)) }

    // Wiedergabe im gemeinsamen Player: Läuft dieser Stream schon (aus dem Miniplayer zurück), nicht neu laden; ein
    // erneuertes Ticket nur nachtragen. Geht der Stream offline oder wird gesperrt, endet die Wiedergabe.
    LaunchedEffect(url, stream.playbackToken) {
        val manager = container.player
        if (url == null) {
            if (manager.isCurrent(PlaybackItem.Kind.LIVE, handle)) manager.stop()
            return@LaunchedEffect
        }
        val item = PlaybackItem(
            kind = PlaybackItem.Kind.LIVE,
            id = handle,
            title = stream.title.ifBlank { stream.channel.name },
            subtitle = stream.channel.name,
            url = url,
            bearer = stream.playbackToken,
            artworkUrl = container.apiClient.resolve(stream.thumbnailUrl ?: stream.channel.avatarUrl),
        )
        val current = manager.current.value
        if (current != null && current.kind == PlaybackItem.Kind.LIVE && current.id == handle && current.url == url) {
            // Neues Ticket für den MediaMTX-Host – ohne Neustart der Wiedergabe.
            if (current.bearer != item.bearer) manager.updateLiveTicket(item)
            if (manager.player.playbackState == Player.STATE_IDLE) manager.play(item)
        } else {
            manager.play(item)
        }
    }

    // Streamer nach einer Unterbrechung zurück: HLS von selbst neu starten. MediaMTX baut die HLS-Ausgabe nach dem
    // Wiederverbinden erst wieder auf – die ersten Versuche können noch scheitern, deshalb ein paar im Abstand. So lange
    // zeigt der Player weiter „wird gleich fortgesetzt“ statt eines Fehlers.
    var resuming by remember { mutableStateOf(false) }
    // Nur NEUE Signale: Der Zähler lebt im ViewModel – beim Wiederbetreten der Seite liefe sonst ein altes noch einmal ab
    // („wird gleich fortgesetzt“ statt der Ladeanzeige, Start trotz Pause).
    val handledResume = remember { intArrayOf(vm.resumeSignal) }
    LaunchedEffect(vm.resumeSignal) {
        if (vm.resumeSignal == handledResume[0]) return@LaunchedEffect
        handledResume[0] = vm.resumeSignal
        val manager = container.player
        resuming = true
        try {
            repeat(RESUME_ATTEMPTS) {
                if (!manager.isCurrent(PlaybackItem.Kind.LIVE, handle)) return@LaunchedEffect
                val p = manager.player
                if (p.isPlaying) return@LaunchedEffect
                if (p.playbackState == Player.STATE_IDLE || p.playerError != null) {
                    p.seekToDefaultPosition()
                    p.prepare()
                    p.play()
                }
                delay(RESUME_RETRY_MS)
            }
        } finally {
            resuming = false
        }
    }

    // Zuschauer und Status alle 5 s, solange die Seite zu sehen ist.
    LaunchedEffect(visible) {
        if (!visible) return@LaunchedEffect
        while (true) {
            delay(POLL_MS)
            vm.poll()
        }
    }

    // Chat nur verbunden, solange der Bildschirm sichtbar ist.
    val chat = vm.chat
    DisposableEffect(chat, lifecycleOwner) {
        if (chat == null) return@DisposableEffect onDispose { }
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> chat.start()
                Lifecycle.Event.ON_STOP -> chat.stop()
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            chat.stop()
        }
    }

    // Bild-im-Bild: nur, solange der Stream hier läuft (Seitenverhältnis vom Video). Am Player verankert – nach einem
    // Hänger baut der PlayerManager einen neuen.
    val pipOwner = remember { Any() }
    val player = container.player.player
    DisposableEffect(playable, player) {
        if (!playable) {
            PipController.setEligible(pipOwner, false)
            return@DisposableEffect onDispose { }
        }
        fun update(size: VideoSize = player.videoSize) = PipController.setEligible(pipOwner, playable, size.width, size.height)
        update()
        val listener = object : Player.Listener {
            override fun onVideoSizeChanged(videoSize: VideoSize) = update(videoSize)
        }
        player.addListener(listener)
        onDispose {
            player.removeListener(listener)
            PipController.setEligible(pipOwner, false)
        }
    }

    // Bild-im-Bild auch für WHEP (Seitenverhältnis aus dem Renderer). Hinweis: Ob die Activity wechselt, hängt dort
    // noch am gemeinsamen Player (isPlaying) – siehe WebRtcPlayback.
    val whepPipOwner = remember { Any() }
    DisposableEffect(whepPlaying, whepSize) {
        PipController.setEligible(whepPipOwner, whepPlaying, whepSize.width, whepSize.height)
        onDispose { PipController.setEligible(whepPipOwner, false) }
    }

    FullscreenEffect(fullscreen && !inPip, container.isTv)
    // Bildschirm an, solange der Stream läuft – sonst dimmte das Display nach dem System-Timeout (am TV: Bildschirmschoner).
    val livePlaying by container.player.isPlaying.collectAsStateWithLifecycle()
    KeepScreenOn((playable && livePlaying) || whepPlaying)
    FullscreenBack(fullscreen) { fullscreen = false }
    if (fullscreen || inPip) LightSystemBarIcons()

    val onBack: (() -> Unit)? = if (container.isTv) null else nav::back
    val stage: @Composable (Modifier) -> Unit = { modifier ->
        LiveStage(
            vm = vm,
            stream = stream,
            playable = playable,
            webrtc = webrtc,
            reconnecting = stream.isLive && (stream.reconnecting || resuming),
            onWhepVideoSize = { w, h -> whepSize = IntSize(w, h) },
            fullscreen = fullscreen,
            inPip = inPip,
            onToggleFullscreen = { fullscreen = !fullscreen },
            chatVisible = if (fullscreen && chat != null) chatInFullscreen else null,
            onToggleChat = { chatInFullscreen = !chatInFullscreen },
            onBack = if (fullscreen) ({ fullscreen = false }) else onBack,
            castRemote = if (casting) {
                { m ->
                    CastRemote(
                        item = castRef,
                        fallbackTitle = stream.title.ifBlank { stream.channel.name },
                        fallbackThumbnail = stream.thumbnailUrl,
                        onBack = onBack,
                        // Live: hier weiter heißt einfach trennen – der Stream startet hier von selbst.
                        onPlayHere = { cast.disconnect() },
                        modifier = m,
                    )
                }
            } else {
                null
            },
            modifier = modifier,
        )
    }
    // Fenstergröße statt Configuration: stimmt auch im geteilten Bildschirm und in freien Fenstern.
    val window = LocalWindowInfo.current.containerSize
    val widthDp = with(LocalDensity.current) { window.width.toDp() }
    val wide = widthDp >= WIDE_DP || (window.width > window.height && widthDp >= SIDE_CHAT_DP)

    when {
        inPip -> Box(Modifier.fillMaxSize().background(Color.Black)) { stage(Modifier.fillMaxSize()) }
        fullscreen -> Row(Modifier.fillMaxSize().background(Color.Black)) {
            stage(Modifier.weight(1f).fillMaxHeight())
            if (chat != null && chatInFullscreen) {
                LiveChatPanel(
                    chat,
                    Modifier
                        .width(FULLSCREEN_CHAT_WIDTH)
                        .fillMaxHeight()
                        .background(MaterialTheme.colorScheme.surface)
                        .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.End + WindowInsetsSides.Vertical)),
                )
            }
        }
        wide -> Row(
            Modifier
                .fillMaxSize()
                .background(MaterialTheme.colorScheme.background)
                .windowInsetsPadding(WindowInsets.safeDrawing),
        ) {
            Column(Modifier.weight(1f).fillMaxHeight().verticalScroll(rememberScrollState())) {
                stage(Modifier.fillMaxWidth().aspectRatio(16f / 9f))
                LiveDetails(stream, vm.viewers, Modifier.padding(16.dp))
            }
            if (chat != null) {
                VerticalDivider()
                LiveChatPanel(chat, Modifier.width(SIDE_CHAT_WIDTH).fillMaxHeight())
            }
        }
        else -> Column(
            Modifier
                .fillMaxSize()
                .background(MaterialTheme.colorScheme.background)
                .windowInsetsPadding(WindowInsets.safeDrawing),
        ) {
            stage(Modifier.fillMaxWidth().aspectRatio(16f / 9f))
            LiveHeader(stream, vm.viewers, onDetails = { details = true })
            HorizontalDivider()
            if (chat != null) LiveChatPanel(chat, Modifier.weight(1f).fillMaxWidth())
        }
    }

    if (details) {
        ModalBottomSheet(onDismissRequest = { details = false }, sheetState = rememberFullSheetState()) {
            LiveDetails(stream, vm.viewers, Modifier.navigationBarsPadding().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 8.dp))
        }
    }
}

private const val POLL_MS = 5_000L
private const val RESUME_ATTEMPTS = 6
private const val RESUME_RETRY_MS = 3_000L
private val WIDE_DP = 840.dp
private val SIDE_CHAT_DP = 600.dp
private val SIDE_CHAT_WIDTH = 360.dp
private val FULLSCREEN_CHAT_WIDTH = 340.dp

/** Was oben steht: der Player oder – gesperrt, offline, nur WebRTC, noch startend – ein erklärender Zustand. */
@Composable
private fun LiveStage(
    vm: LiveWatchViewModel,
    stream: LiveStream,
    playable: Boolean,
    webrtc: Boolean,
    /** Streamer kurz weg (Gnadenfrist) bzw. Wiedergabe startet danach neu – „wird gleich fortgesetzt“ statt Fehler. */
    reconnecting: Boolean,
    onWhepVideoSize: (Int, Int) -> Unit,
    fullscreen: Boolean,
    inPip: Boolean,
    onToggleFullscreen: () -> Unit,
    chatVisible: Boolean?,
    onToggleChat: () -> Unit,
    onBack: (() -> Unit)?,
    castRemote: (@Composable (Modifier) -> Unit)?,
    modifier: Modifier,
) {
    val container = LocalContainer.current
    if (playable) VideoOutputHost(container.player)
    val whep = vm.whep
    when {
        castRemote != null -> castRemote(modifier)
        playable -> LivePlayerView(
            player = container.player.player,
            posterUrl = stream.thumbnailUrl,
            viewers = vm.viewers,
            fullscreen = fullscreen,
            inPip = inPip,
            onToggleFullscreen = onToggleFullscreen,
            onBack = onBack,
            chatVisible = chatVisible,
            onToggleChat = onToggleChat,
            reconnecting = reconnecting,
            onPlaybackError = vm::onPlaybackError,
            modifier = modifier,
        )
        webrtc && whep != null -> WhepPlayerView(
            player = whep,
            posterUrl = stream.thumbnailUrl,
            viewers = vm.viewers,
            reconnecting = reconnecting,
            fullscreen = fullscreen,
            inPip = inPip,
            onToggleFullscreen = onToggleFullscreen,
            onBack = onBack,
            chatVisible = chatVisible,
            onToggleChat = onToggleChat,
            onVideoSize = onWhepVideoSize,
            modifier = modifier,
        )
        webrtc && vm.whepUnavailable -> StateBox(modifier, onBack, backdrop = stream.thumbnailUrl) { WebRtcUnavailableState(stream) }
        stream.locked -> StateBox(modifier, onBack) { LockedState(vm, stream) }
        !stream.isLive -> StateBox(modifier, onBack, backdrop = stream.thumbnailUrl) { OfflineState(stream) }
        else -> StateBox(modifier, onBack) {
            LoadingIndicator(color = Color.White)
            Text(stringResource(R.string.live_starting), color = Color.White, style = MaterialTheme.typography.titleSmall)
        }
    }
}

/** Dunkle Fläche im Format des Players mit Zurück-Pfeil und Inhalt in der Mitte. */
@Composable
private fun StateBox(modifier: Modifier, onBack: (() -> Unit)?, backdrop: String? = null, content: @Composable () -> Unit) {
    Box(modifier.background(Color.Black), contentAlignment = Alignment.Center) {
        BlurredBackdrop(backdrop)
        Column(
            Modifier.padding(horizontal = 24.dp, vertical = 16.dp).widthIn(max = 480.dp).verticalScroll(rememberScrollState()),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) { content() }
        if (onBack != null) BackButton(onBack)
    }
}

@Composable
private fun BoxScope.BackButton(onBack: () -> Unit) {
    IconButton(onClick = onBack, modifier = Modifier.align(Alignment.TopStart).padding(4.dp)) {
        Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back), tint = Color.White)
    }
}

@Composable
private fun LockedState(vm: LiveWatchViewModel, stream: LiveStream) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val user by container.account.user.collectAsStateWithLifecycle()
    var password by rememberSaveable { mutableStateOf("") }
    val wrong = stringResource(R.string.live_unlock_failed)
    Icon(Icons.Outlined.Lock, null, tint = Color.White, modifier = Modifier.size(40.dp))
    Text(stringResource(R.string.live_locked), color = Color.White, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
    Text(
        stringResource(
            when (stream.lockReason) {
                "password" -> R.string.live_locked_password
                "registered" -> R.string.live_locked_registered
                else -> R.string.live_locked_circle
            },
        ),
        color = MeshTubeTheme.colors.onVideoVariant,
        style = MaterialTheme.typography.bodyMedium,
        textAlign = TextAlign.Center,
    )
    when {
        stream.lockReason == "password" -> {
            // Hell auf dunkel: Das Feld steht auf dem schwarzen Player-Grund.
            androidx.compose.material3.MaterialTheme(colorScheme = eu.threedns.meshtube.ui.theme.darkScheme(MeshTubeTheme.accent)) {
                OutlinedTextField(
                    value = password,
                    onValueChange = { password = it },
                    label = { Text(stringResource(R.string.live_password)) },
                    singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Go).tvSafe(),
                    keyboardActions = KeyboardActions(onGo = { vm.unlock(password, wrong) }),
                    isError = vm.unlockFailed != null,
                    supportingText = vm.unlockFailed?.let { { Text(it) } },
                    modifier = Modifier.fillMaxWidth().tvDpadExit(),
                )
            }
            Button(onClick = { vm.unlock(password, wrong) }, enabled = password.isNotBlank() && !vm.unlocking, shapes = ButtonDefaults.shapes()) {
                Text(stringResource(R.string.live_unlock))
            }
        }
        stream.lockReason == "registered" && user == null -> Button(onClick = { nav.open(Login()) }, shapes = ButtonDefaults.shapes()) {
            Text(stringResource(R.string.common_sign_in))
        }
    }
}

@Composable
private fun OfflineState(stream: LiveStream) {
    val nav = LocalNavigator.current
    ChannelAvatar(stream.channel.avatarUrl, stream.channel.name, 64.dp)
    Icon(Icons.Outlined.WifiTetheringOff, null, tint = Color.White, modifier = Modifier.size(28.dp))
    Text(stringResource(R.string.live_offline_title), color = Color.White, style = MaterialTheme.typography.titleMedium)
    Text(
        stringResource(R.string.live_offline_text, stream.channel.name),
        color = MeshTubeTheme.colors.onVideoVariant,
        style = MaterialTheme.typography.bodyMedium,
        textAlign = TextAlign.Center,
    )
    FilledTonalButton(onClick = { nav.open(Channel(stream.channel.handle)) }, shapes = ButtonDefaults.shapes()) {
        Text(stringResource(R.string.live_go_channel))
    }
}

/**
 * Gesendet per WHIP ohne HLS-Fallback, aber WebRTC lässt sich auf diesem Gerät nicht laden (native Bibliothek fehlt
 * für die CPU): ehrlich sagen und den Browser anbieten (HLS wäre 5–10 s hinter dem Chat, deshalb bietet der Server es
 * bewusst nicht still an).
 */
@Composable
private fun WebRtcUnavailableState(stream: LiveStream) {
    val container = LocalContainer.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    Icon(Icons.Outlined.WifiTethering, null, tint = Color.White, modifier = Modifier.size(36.dp))
    Text(stringResource(R.string.live_webrtc_only_title), color = Color.White, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
    Text(
        stringResource(R.string.live_webrtc_only_text),
        color = MeshTubeTheme.colors.onVideoVariant,
        style = MaterialTheme.typography.bodyMedium,
        textAlign = TextAlign.Center,
    )
    Button(
        onClick = { openInstancePage(container, context, scope, "/live/@${stream.channel.handle}") },
        shapes = ButtonDefaults.shapes(),
    ) {
        Icon(Icons.Outlined.OpenInBrowser, null, Modifier.size(18.dp))
        Spacer(Modifier.width(8.dp))
        Text(stringResource(R.string.common_open_in_browser))
    }
}

/** Kompakte Kopfzeile unter dem Player (hochkant): Kanal, Titel, Zuschauer; Details im Sheet. */
@Composable
private fun LiveHeader(stream: LiveStream, viewers: Long, onDetails: () -> Unit) {
    val nav = LocalNavigator.current
    Column(Modifier.fillMaxWidth().clickable(onClick = onDetails).padding(horizontal = 16.dp, vertical = 10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            ChannelAvatar(
                stream.channel.avatarUrl,
                stream.channel.name,
                40.dp,
                live = stream.isLive,
                modifier = Modifier.clip(CircleShape).clickable { nav.open(Channel(stream.channel.handle)) },
            )
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    stream.title.ifBlank { stream.channel.name },
                    style = MaterialTheme.typography.titleMedium,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    listOfNotNull(
                        stream.channel.name,
                        if (stream.isLive) pluralStringResource(R.plurals.live_viewers, viewers.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), Format.compact(viewers)) else null,
                        stream.category.takeIf { it.isNotBlank() },
                    ).joinToString(" · "),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (stream.isLive && !stream.locked) CastIconButton(castRefOfLive(stream.channel.handle))
            IconButton(onClick = onDetails) { Icon(Icons.Outlined.ExpandMore, stringResource(R.string.live_details)) }
        }
    }
}

/** Alles über den Stream: Titel, Zuschauer und Laufzeit, Kanal mit Abonnieren, Mit-Streamer, Kategorie, Tags, Beschreibung. */
@Composable
private fun LiveDetails(stream: LiveStream, viewers: Long, modifier: Modifier = Modifier) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(stream.title.ifBlank { stream.channel.name }, style = MaterialTheme.typography.titleLarge)
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (stream.isLive) {
                Box(Modifier.size(8.dp).background(MeshTubeTheme.colors.live, CircleShape))
                Spacer(Modifier.width(6.dp))
                Text(
                    pluralStringResource(R.plurals.live_viewers, viewers.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), Format.compact(viewers)),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MeshTubeTheme.colors.live,
                    fontWeight = FontWeight.Medium,
                )
                stream.startedAt?.let { since ->
                    Spacer(Modifier.width(12.dp))
                    Uptime(since)
                }
            }
            Spacer(Modifier.weight(1f))
            if (stream.isLive && !stream.locked) CastIconButton(castRefOfLive(stream.channel.handle))
            IconButton(onClick = { shareLink(context, container.apiClient.pageUrl("/live/@${stream.channel.handle}"), stream.title) }) {
                Icon(Icons.Outlined.Share, stringResource(R.string.common_share))
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Row(
                Modifier.weight(1f).clip(RoundedCornerShape(24.dp)).clickable { nav.open(Channel(stream.channel.handle)) },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ChannelAvatar(stream.channel.avatarUrl, stream.channel.name, 44.dp, live = stream.isLive)
                Spacer(Modifier.width(12.dp))
                Text(stream.channel.name, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            SubscribeButton(stream.channel.id)
        }
        if (stream.collaborators.isNotEmpty()) {
            Text(stringResource(R.string.live_with_channels), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                stream.collaborators.forEach { collab ->
                    AssistChip(
                        onClick = { nav.open(Channel(collab.handle)) },
                        label = { Text(collab.name) },
                        leadingIcon = { ChannelAvatar(collab.avatarUrl, collab.name, 20.dp) },
                    )
                }
            }
        }
        if (stream.category.isNotBlank() || stream.tags.isNotEmpty()) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (stream.category.isNotBlank()) SuggestionChip(onClick = {}, label = { Text(stream.category) }, enabled = false)
                stream.tags.forEach { tag -> SuggestionChip(onClick = { nav.open(Tag(tag)) }, label = { Text("#$tag") }) }
            }
        }
        if (stream.description.isNotBlank()) {
            RichText(stream.description, style = MaterialTheme.typography.bodyMedium, markdown = true)
        }
    }
}

/** Laufzeit seit Streamstart, sekundengenau. */
@Composable
private fun Uptime(since: Long) {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(since) {
        while (true) {
            now = System.currentTimeMillis()
            delay(1_000)
        }
    }
    Text(
        stringResource(R.string.live_uptime, Format.duration((now - since).coerceAtLeast(0) / 1000)),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}
