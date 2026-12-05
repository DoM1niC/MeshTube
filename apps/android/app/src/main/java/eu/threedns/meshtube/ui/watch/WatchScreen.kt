package eu.threedns.meshtube.ui.watch

import android.content.res.Configuration
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.VideocamOff
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.movableContentOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.player.FullscreenEffect
import eu.threedns.meshtube.player.KeepScreenOn
import eu.threedns.meshtube.player.PipController
import eu.threedns.meshtube.player.PlaybackItem
import eu.threedns.meshtube.player.PlayerUiState
import eu.threedns.meshtube.player.VideoPlayer
import eu.threedns.meshtube.player.rememberPlayerUiState
import eu.threedns.meshtube.ui.cast.CastQueue
import eu.threedns.meshtube.ui.cast.CastRemote
import eu.threedns.meshtube.ui.cast.castRefOf
import eu.threedns.meshtube.ui.comments.CommentsPanel
import eu.threedns.meshtube.ui.comments.CommentsPreview
import eu.threedns.meshtube.ui.comments.CommentsSheet
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.VideoMenuSheet
import eu.threedns.meshtube.ui.components.resolveUrl
import eu.threedns.meshtube.ui.components.sensitivePolicy
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Shorts
import eu.threedns.meshtube.ui.nav.Watch
import eu.threedns.meshtube.ui.party.PartyAttachEffect
import eu.threedns.meshtube.ui.party.PartyPanel
import eu.threedns.meshtube.ui.theme.LightSystemBarIcons
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.delay
import kotlin.math.roundToInt

/**
 * Video ansehen – wie YouTube: Player oben (eigene M3-Steuerung, Vollbild, Bild-im-Bild), darunter Titel,
 * Aktionen, Kanal, Beschreibung, Liste, Kommentar-Vorschau und weitere Videos; auf breiten Bildschirmen
 * (Tablet quer, Fernseher) zweispaltig. Läuft das Video schon (zurück aus dem Miniplayer), wird nichts neu geladen;
 * verlässt man die Seite, spielt es im Miniplayer weiter.
 */
@Composable
fun WatchScreen(route: Watch) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val vm = viewModel { WatchViewModel(container, route) }

    // Autoplay/⏭ aus dem ViewModel: Seite umschalten, sobald sie zu sehen ist.
    val pending = vm.pendingNav
    LaunchedEffect(pending) {
        if (pending != null) {
            vm.consumeNav()
            // Im Vollbild bleibt das nächste Video im Vollbild (wie bei YouTube).
            nav.replace(if (pending is Watch && container.player.watchFullscreen) pending.copy(fullscreen = true) else pending)
        }
    }

    // Aus dem Vollbild gekommen: das Vollbild schon während des Ladens halten. Sonst gäbe die vorige Seite es beim
    // Verschwinden ab, das Gerät kippte kurz hochkant und erst die fertige Seite drehte wieder quer.
    if (route.fullscreen && vm.load !is WatchViewModel.Load.Ready) {
        FullscreenEffect(fullscreen = true, landscapeVideo = true, forceLandscape = !container.isTv, lockPortraitOnExit = false)
        LightSystemBarIcons()
    }

    when (val load = vm.load) {
        WatchViewModel.Load.Loading -> LoadingFrame(onBack = nav::back)
        WatchViewModel.Load.NotFound -> MessageScaffold {
            EmptyBox(
                stringResource(R.string.watch_not_available_title),
                stringResource(R.string.watch_not_available_text),
                icon = Icons.Outlined.VideocamOff,
            )
        }
        is WatchViewModel.Load.Failed -> MessageScaffold { ErrorBox(load.error, onRetry = vm::load) }
        WatchViewModel.Load.Ready -> vm.video?.let { WatchContent(vm, it, route) }
    }
}

@Composable
private fun WatchContent(vm: WatchViewModel, video: PublicVideo, route: Watch) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val manager = container.player
    val configuration = LocalConfiguration.current
    val isTv = container.isTv
    val current by manager.current.collectAsStateWithLifecycle()
    val user by container.account.user.collectAsStateWithLifecycle()
    val inPip by PipController.inPip.collectAsStateWithLifecycle()
    // Nur Format, Größe und „spielt“ – die Position zählt der Player selbst (sonst liefen zwei Takte).
    val playerState = rememberPlayerUiState(manager.player, trackPosition = false)
    val policy = sensitivePolicy(video)
    val kind = if (video.remote) PlaybackItem.Kind.REMOTE else PlaybackItem.Kind.VIDEO
    val isCurrent = current?.let { it.kind == kind && it.id == video.id } == true
    val playable = video.isReady && video.hlsUrl != null
    // Warnschirm nur vor dem ersten Abspielen (läuft es schon, wurde er bestätigt).
    val gated = playable && !isCurrent && policy != "show" && !vm.sensitiveConfirmed

    // Mit einem Fernseher verbunden: Das Video läuft dort (beim ersten Öffnen dorthin geschickt), hier die Fernbedienung.
    val cast = container.cast
    val casting = cast.session != null && playable
    LaunchedEffect(video.id, playable, gated, casting) {
        when {
            !playable -> Unit
            casting -> vm.castOnOpen()
            !gated -> vm.ensurePlayback()
        }
    }

    // ---------------------------------------------------------------- Watch Party
    // Seite des Party-Videos: eingebunden (keine „Zurück zur Party“-Leiste). Hat die Party dieses Video verlassen, seit
    // die Seite offen ist, zieht sie zum aktuellen Party-Video um – auch erst beim Zurückkehren aus dem Hintergrund oder
    // aus dem Verlauf (der Abgleich lief dort im Miniplayer weiter).
    val party = container.party
    val partyActive = party.active
    if (party.isPartyVideo(kind, video.id)) PartyAttachEffect(party)
    val context = LocalContext.current
    val resources = LocalResources.current
    LaunchedEffect(party, kind, video.id) {
        snapshotFlow { party.pendingMove(kind, video.id, vm.partySince) }.collect { move ->
            val pb = party.playback
            if (move == null || pb == null) return@collect
            party.consumeMove(kind, video.id)
            move.by?.let { Toast.makeText(context, resources.getString(R.string.party_video_changed, it.name), Toast.LENGTH_SHORT).show() }
            nav.replace(Watch(pb.videoId, remote = pb.kind == "remote", fullscreen = manager.watchFullscreen))
        }
    }

    // Noch nicht fertig: alle 3 s nachfragen, solange die Seite zu sehen ist; bei „ready“ startet die Wiedergabe.
    if (video.status == "queued" || video.status == "processing") {
        val lifecycle = LocalLifecycleOwner.current.lifecycle
        LaunchedEffect(video.id, video.status) {
            lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
                while (true) {
                    delay(3_000)
                    vm.refreshProcessing()
                }
            }
        }
    }

    // ---------------------------------------------------------------- Vollbild
    // Handy quer = automatisch Vollbild; Zurück (oder der Knopf) beendet es, dann bleibt es aus, bis das Handy wieder
    // hochkant war. Fernseher beginnen im Vollbild (die Fläche gehört dem Video), Zurück zeigt die Seite.
    val landscape = configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
    val phone = !isTv && configuration.smallestScreenWidthDp < 600
    var manualFullscreen by rememberSaveable { mutableStateOf(isTv || route.fullscreen) }
    // Für Autoplay/⏭ (siehe WatchScreen): ob das nächste Video im Vollbild weiterlaufen soll.
    SideEffect { manager.watchFullscreen = manualFullscreen && !isTv }
    var autoSuppressed by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(landscape) { if (!landscape) autoSuppressed = false }
    val fullscreen = playable && !gated && !casting && (manualFullscreen || (phone && landscape && !autoSuppressed))
    val setFullscreen: (Boolean) -> Unit = { on ->
        manualFullscreen = on
        autoSuppressed = !on && phone && landscape
    }
    BackHandler(enabled = fullscreen && !inPip) { setFullscreen(false) }
    val landscapeVideo = playerState.aspect.let { it == 0f || it >= 1f }
    FullscreenEffect(fullscreen && !inPip, landscapeVideo, forceLandscape = manualFullscreen && !isTv, lockPortraitOnExit = phone)
    if (fullscreen || inPip) LightSystemBarIcons()
    KeepScreenOn(isCurrent && playerState.isPlaying)

    // ---------------------------------------------------------------- Bild-im-Bild
    val size = playerState.videoSize
    val pipOwner = remember { Any() }
    DisposableEffect(isCurrent, playable, gated, size.width, size.height) {
        PipController.setEligible(pipOwner, isCurrent && playable && !gated, size.width, size.height)
        onDispose { PipController.setEligible(pipOwner, false) }
    }

    // Fernseher: kein Miniplayer – mit der Seite endet die Wiedergabe (Autoplay hat dann schon das nächste geladen).
    if (isTv) {
        DisposableEffect(video.id) {
            onDispose { if (manager.isCurrent(kind, video.id)) manager.stop() }
        }
    }

    val playerFocus = remember { FocusRequester() }
    LaunchedEffect(isTv, playable, gated) {
        if (isTv && playable && !gated) {
            delay(150)
            bestEffort { playerFocus.requestFocus() }
        }
    }

    val seekTo: (Long) -> Unit = { s ->
        if (manager.isCurrent(kind, video.id)) {
            manager.player.seekTo(s * 1000)
            manager.player.play()
        }
    }
    val positionSeconds: () -> Long? = { if (manager.isCurrent(kind, video.id)) manager.player.currentPosition / 1000 else null }

    // Der Player wandert zwischen Seite, Vollbild und Bild-im-Bild, ohne neu zu entstehen (dieselbe Bildfläche).
    val playerSlot = remember(vm) {
        movableContentOf { modifier: Modifier, fs: Boolean, pip: Boolean, onFs: (Boolean) -> Unit ->
            WatchPlayer(vm, modifier, fs, pip, onFs, playerFocus)
        }
    }

    var listExpanded by rememberSaveable { mutableStateOf(!phone) }
    var menuFor by remember { mutableStateOf<PublicVideo?>(null) }
    // Fenstergröße statt Bildschirmgröße (geteilter Bildschirm, Freiform-Fenster).
    val window = LocalWindowInfo.current.containerSize
    val density = LocalDensity.current
    val widthDp = with(density) { window.width.toDp() }
    val wide = isTv || widthDp >= 840.dp || (widthDp >= 600.dp && landscape)
    val maxPlayerHeight = with(density) { (window.height * 0.6f).toDp() }
    val bottomInset = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()

    val closeComments: () -> Unit = {
        vm.commentsOpen = false
        vm.highlightComment = null
        vm.reloadCommentsPreview()
    }

    val remote: (@Composable (Modifier) -> Unit)? = if (casting) {
        { m ->
            CastRemote(
                item = castRefOf(video),
                fallbackTitle = video.title,
                fallbackThumbnail = video.thumbnailUrl,
                onBack = nav::back,
                onPlayHere = vm::playHere,
                list = vm.castList(),
                modifier = m,
            )
        }
    } else {
        null
    }
    val frame: @Composable () -> Unit = {
        PlayerFrame(vm, video, playable, gated, policy, isCurrent, playerState, maxPlayerHeight, remote) { m -> playerSlot(m, false, false, setFullscreen) }
    }
    val info: LazyListScope.() -> Unit = {
        infoItems(
            vm = vm,
            video = video,
            partyActive = partyActive,
            casting = casting,
            positionSeconds = positionSeconds,
            seekTo = seekTo,
            listExpanded = listExpanded,
            onToggleList = { listExpanded = !listExpanded },
            onOpenListItem = { v -> nav.replace(Watch(v.id, remote = v.remote, playlistId = vm.list?.id)) },
        )
    }
    val related: LazyListScope.(compact: Boolean) -> Unit = { compact ->
        relatedSection(
            vm = vm,
            video = video,
            loggedIn = user != null,
            compact = compact,
            columns = if (widthDp >= 600.dp) 2 else 1,
            onOpen = { v -> nav.openVideo(v) },
            onOpenShort = { v -> nav.open(Shorts(startId = v.id, remote = v.remote)) },
            onChannel = { v -> nav.openChannel(v) },
            onMenu = { v -> menuFor = v },
        )
    }

    Box(Modifier.fillMaxSize().background(if (fullscreen || inPip) Color.Black else MaterialTheme.colorScheme.background)) {
        when {
            inPip -> playerSlot(Modifier.fillMaxSize(), false, true, setFullscreen)
            fullscreen -> playerSlot(Modifier.fillMaxSize(), true, false, setFullscreen)
            wide -> Row(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Top))) {
                Column(Modifier.weight(1.7f).fillMaxHeight()) {
                    frame()
                    LazyColumn(
                        state = rememberLazyListState(),
                        contentPadding = PaddingValues(bottom = bottomInset + 16.dp),
                        modifier = Modifier.weight(1f),
                    ) { info() }
                }
                if (vm.commentsOpen) {
                    // Breit: Kommentare statt der Empfehlungen in der rechten Spalte (wie YouTube auf dem Tablet) –
                    // als Blatt lägen sie mitten über dem Video.
                    Surface(
                        color = MaterialTheme.colorScheme.surfaceContainerLow,
                        shape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp),
                        modifier = Modifier.weight(1f).fillMaxHeight().padding(start = 8.dp, end = 8.dp, top = 8.dp),
                    ) {
                        CommentsPanel(
                            videoId = video.id,
                            remote = video.remote,
                            highlightCommentId = vm.highlightComment,
                            onDismiss = closeComments,
                            channelId = video.channel.id,
                            modifier = Modifier
                                .fillMaxHeight()
                                .padding(top = 8.dp)
                                .windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars).only(WindowInsetsSides.Bottom)),
                        )
                    }
                } else {
                    LazyColumn(
                        state = rememberLazyListState(),
                        contentPadding = PaddingValues(bottom = bottomInset + 16.dp),
                        modifier = Modifier.weight(1f).fillMaxHeight(),
                    ) { related(true) }
                }
            }
            else -> Column(Modifier.fillMaxSize().statusBarsPadding()) {
                frame()
                LazyColumn(
                    state = rememberLazyListState(),
                    contentPadding = PaddingValues(bottom = bottomInset + 16.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    info()
                    related(false)
                }
            }
        }
    }

    if (vm.commentsOpen && !inPip && !wide) CommentsSheet(video.id, video.remote, vm.highlightComment, closeComments, channelId = video.channel.id)
    menuFor?.let { v -> if (!inPip) VideoMenuSheet(v, onDismiss = { menuFor = null }) }
}

/** Der eigentliche Player der Seite – mit „Als Nächstes“-Karte, ⏮/⏭ (Liste bzw. Kanal/Empfehlung). */
@Composable
private fun WatchPlayer(
    vm: WatchViewModel,
    modifier: Modifier,
    fullscreen: Boolean,
    pip: Boolean,
    onFullscreenChange: (Boolean) -> Unit,
    focus: FocusRequester,
) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val video = vm.video ?: return
    val cast = container.cast
    VideoPlayer(
        manager = container.player,
        modifier = modifier,
        fullscreen = fullscreen,
        onFullscreenChange = onFullscreenChange,
        title = video.title,
        poster = resolveUrl(video.thumbnailUrl),
        chapters = vm.chapters,
        storyboard = video.storyboard?.let { sb -> resolveUrl(sb.url)?.let { sb.copy(url = it) } },
        onMinimize = if (container.isTv) null else nav::back,
        hasPrevious = vm.listPrevious != null,
        onPrevious = vm::playPrevious,
        hasNext = vm.upNext != null,
        onNext = vm::playNext,
        showPipButton = !container.isTv,
        focusRequester = focus,
        pip = pip,
        hideControls = vm.countdown != null,
        onCast = if (cast.available && !pip) {
            {
                val manager = container.player
                val kind = if (video.remote) PlaybackItem.Kind.REMOTE else PlaybackItem.Kind.VIDEO
                val at = if (manager.isCurrent(kind, video.id)) manager.player.currentPosition / 1000.0 else null
                cast.openPicker(castRefOf(video), at, vm.castList())
            }
        } else {
            null
        },
    ) {
        vm.countdown?.let { countdown ->
            UpNextCard(
                countdown,
                onCancel = vm::cancelCountdown,
                onPlay = vm::playCountdownNow,
                modifier = Modifier.align(Alignment.Center).padding(12.dp),
            )
        }
    }
}

/** Fläche über der Seite: Player, Warnschirm oder Verarbeitungsstand – immer auf Schwarz. */
@Composable
private fun PlayerFrame(
    vm: WatchViewModel,
    video: PublicVideo,
    playable: Boolean,
    gated: Boolean,
    policy: String,
    isCurrent: Boolean,
    state: PlayerUiState,
    maxHeight: Dp,
    remote: (@Composable (Modifier) -> Unit)?,
    player: @Composable (Modifier) -> Unit,
) {
    val nav = LocalNavigator.current
    Box(Modifier.fillMaxWidth().background(Color.Black), contentAlignment = Alignment.Center) {
        when {
            !playable -> Box(Modifier.fillMaxWidth().aspectRatio(16f / 9f)) {
                ProcessingState(video, Modifier.align(Alignment.Center))
                BackOnVideo(nav::back)
            }
            remote != null -> remote(Modifier.fillMaxWidth().heightIn(max = maxHeight).aspectRatio(16f / 9f))
            gated -> Box(Modifier.fillMaxWidth().aspectRatio(16f / 9f)) {
                SensitiveGate(video, policy, onConfirm = { vm.sensitiveConfirmed = true }, modifier = Modifier.fillMaxSize())
                BackOnVideo(nav::back)
            }
            else -> {
                // Hochkant-Videos (Shorts aus einer Liste) werden höher, aber nie höher als 60 % des Bildschirms. Der
                // Player bleibt dabei so breit wie die Fläche (das Bild bekommt schwarze Ränder): Mit der Breite des
                // Bildes stand die Steuerung – Vollbild, Zeit, Leiste – auf dem Tablet sonst mitten im Schwarz.
                val ratio = if (isCurrent && state.aspect > 0f) state.aspect.coerceIn(0.5f, 2.4f) else 16f / 9f
                player(Modifier.fillMaxWidth().playerHeight(ratio, maxHeight))
            }
        }
    }
}

/** Volle Breite, Höhe nach [ratio], aber höchstens [maxHeight] (ohne Subkomposition – der Player ist movableContent). */
private fun Modifier.playerHeight(ratio: Float, maxHeight: Dp): Modifier = layout { measurable, constraints ->
    val width = constraints.maxWidth
    val height = (width / ratio).roundToInt().coerceAtMost(maxHeight.roundToPx())
    val placeable = measurable.measure(Constraints.fixed(width, height))
    layout(width, height) { placeable.place(0, 0) }
}

private fun LazyListScope.infoItems(
    vm: WatchViewModel,
    video: PublicVideo,
    partyActive: Boolean,
    casting: Boolean,
    positionSeconds: () -> Long?,
    seekTo: (Long) -> Unit,
    listExpanded: Boolean,
    onToggleList: () -> Unit,
    onOpenListItem: (PublicVideo) -> Unit,
) {
    item(key = "info") { WatchInfo(vm, video, positionSeconds, seekTo) }
    if (casting) item(key = "castQueue") { CastQueue(Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp)) }
    if (partyActive) item(key = "party") { PartyPanel(video, Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp)) }
    val list = vm.list
    if (list != null && vm.listActive) {
        item(key = "list") {
            ListPanel(
                list = list,
                currentIndex = vm.listIndex,
                expanded = listExpanded,
                onToggle = onToggleList,
                hasPrevious = vm.listPrevious != null,
                onPrevious = vm::playPrevious,
                hasNext = vm.upNext != null,
                onNext = vm::playNext,
                onLeave = vm::leaveList,
                onOpen = onOpenListItem,
                modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp),
            )
        }
    }
    item(key = "comments") {
        CommentsPreview(
            total = vm.commentsTotal,
            first = vm.firstComment,
            onClick = { vm.commentsOpen = true },
            modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 4.dp),
        )
    }
}

/** Während des ersten Ladens: schwarze Player-Fläche mit Ladeanzeige, darunter Platz. */
@Composable
private fun LoadingFrame(onBack: () -> Unit) {
    Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).statusBarsPadding()) {
        Box(Modifier.fillMaxWidth().aspectRatio(16f / 9f).background(Color.Black), contentAlignment = Alignment.Center) {
            LoadingIndicator(color = MeshTubeTheme.colors.onVideo)
            BackOnVideo(onBack)
        }
        LoadingBox(Modifier.weight(1f))
    }
}

@Composable
private fun MessageScaffold(content: @Composable () -> Unit) {
    val nav = LocalNavigator.current
    Scaffold(
        topBar = {
            TopAppBar(
                title = {},
                navigationIcon = { IconButton(onClick = nav::back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back)) } },
            )
        },
    ) { padding ->
        Box(Modifier.padding(padding).fillMaxSize()) { content() }
    }
}
