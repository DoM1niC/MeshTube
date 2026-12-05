package eu.threedns.meshtube.ui.shorts

import android.os.SystemClock
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.pager.VerticalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.VolumeOff
import androidx.compose.material.icons.automirrored.outlined.VolumeUp
import androidx.compose.material.icons.outlined.Category
import androidx.compose.material.icons.outlined.Tag
import androidx.compose.material.icons.outlined.VideoLibrary
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialExpressiveTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.currentStateAsState
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.player.KeepScreenOn
import eu.threedns.meshtube.ui.cast.castRefOf
import eu.threedns.meshtube.ui.comments.CommentsSheet
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.MenuAction
import eu.threedns.meshtube.ui.components.VideoMenuSheet
import eu.threedns.meshtube.ui.components.requireLogin
import eu.threedns.meshtube.ui.components.sensitivePolicy
import eu.threedns.meshtube.ui.components.shareLink
import eu.threedns.meshtube.ui.components.videoShareUrl
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Shorts
import eu.threedns.meshtube.ui.nav.Watch
import eu.threedns.meshtube.ui.theme.LightSystemBarIcons
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import eu.threedns.meshtube.ui.theme.darkScheme
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Reiter „Shorts“ (Swipe-Feed). [active] = Reiter ist sichtbar (sonst pausieren). */
@Composable
fun ShortsTab(contentPadding: PaddingValues, active: Boolean) {
    val container = LocalContainer.current
    // Im ViewModelStore der Startseite: Feed und Position überleben den Wechsel zwischen den Reitern.
    val vm = viewModel(key = "shorts-tab") { ShortsViewModel(container, null) }
    ShortsFeed(vm, contentPadding, active, showBack = false)
}

/** Shorts-Swipe als eigener Bildschirm (aus Karten, Kanal, Benachrichtigung). */
@Composable
fun ShortsScreen(route: Shorts) {
    val container = LocalContainer.current
    val vm = viewModel { ShortsViewModel(container, route) }
    ShortsFeed(vm, PaddingValues(0.dp), active = true, showBack = true)
}

/**
 * Das Video im Shorts-Feed ist immer dunkel (wie bei YouTube), auch im hellen Design: Ladeanzeige, Fehler und Knöpfe
 * auf dem schwarzen Grund brauchen helle Farben. Die Bottom-Sheets (Kommentare, Menü) liegen bewusst AUSSERHALB und
 * folgen dem Design der App.
 */
@Composable
private fun ShortsDarkTheme(content: @Composable () -> Unit) {
    val scheme = if (MeshTubeTheme.isDark) MaterialTheme.colorScheme else darkScheme(MeshTubeTheme.accent)
    MaterialExpressiveTheme(
        colorScheme = scheme,
        motionScheme = MaterialTheme.motionScheme,
        shapes = MaterialTheme.shapes,
        typography = MaterialTheme.typography,
    ) {
        Surface(color = Color.Black, contentColor = Color.White, modifier = Modifier.fillMaxSize(), content = content)
    }
}

@Composable
private fun ShortsFeed(vm: ShortsViewModel, contentPadding: PaddingValues, active: Boolean, showBack: Boolean) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val settings by container.settings.settings.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    var commentsFor by remember { mutableStateOf<FeedEntry?>(null) }
    var highlightComment by remember { mutableStateOf<String?>(null) }
    var menuFor by remember { mutableStateOf<PublicVideo?>(null) }

    LightSystemBarIcons()

    // Nur eins spielt: Ein Video im Miniplayer bzw. Hintergrund hält an, sobald der Feed aufgeht.
    LaunchedEffect(Unit) {
        if (container.player.current.value != null) container.player.player.pause()
    }
    vm.redirectToWatch?.let { id -> LaunchedEffect(id) { nav.replace(Watch(id)) } }
    LaunchedEffect(vm) {
        vm.messages.collect { if (it.isNotBlank()) Toast.makeText(context, it, Toast.LENGTH_SHORT).show() }
    }

    val bottom = contentPadding.calculateBottomPadding()
    ShortsDarkTheme {
        // Das Video beginnt UNTER der Statusleiste (und einer Kamera-Aussparung) – sonst lägen Uhrzeit und Symbole über
        // dem Bild. Der Streifen darüber bleibt schwarz (ShortsDarkTheme), die Symbole hell (LightSystemBarIcons).
        // Ohne untere App-Leiste (eigener Bildschirm, Seitenleiste) endet der Feed über der System-Navigationsleiste – wie
        // bei YouTube; vorher lief das Video dahinter weiter, die Fläche war höher als 9:16 und das Bild seitlich
        // beschnitten. Die Leiste selbst bekommt den schwarzen Hintergrund von NavigationBarScrim.
        BoxWithConstraints(
            Modifier
                .fillMaxSize()
                .padding(bottom = bottom)
                .then(if (bottom.value == 0f) Modifier.windowInsetsPadding(WindowInsets.navigationBars.only(WindowInsetsSides.Bottom)) else Modifier)
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top)),
        ) {
            when {
                vm.initialLoading -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { LoadingIndicator() }
                vm.initialError != null -> ErrorBox(vm.initialError, vm::retry)
                vm.startUnavailable -> EmptyBox(
                    title = stringResource(R.string.shorts_unavailable_title),
                    text = stringResource(R.string.shorts_unavailable_text),
                    icon = Icons.Outlined.VisibilityOff,
                    action = stringResource(R.string.shorts_open_feed) to { nav.replace(Shorts()) },
                )
                vm.entries.isEmpty() -> EmptyBox(
                    title = stringResource(R.string.shorts_empty_title),
                    text = stringResource(R.string.shorts_empty_text),
                    icon = Icons.Outlined.VideoLibrary,
                )
                else -> ShortsPager(
                    vm = vm,
                    active = active,
                    muted = settings.shortsMuted,
                    // Der Feed endet schon über der Navigationsleiste (siehe oben) – kein zusätzlicher Abstand.
                    bottomInset = false,
                    onComments = { entry ->
                        commentsFor = entry
                        highlightComment = null
                    },
                    onCommentsForStart = { entry, commentId ->
                        commentsFor = entry
                        highlightComment = commentId
                    },
                    onMenu = { menuFor = it },
                )
            }
            // Auf der Bühne (Tablet/Fernseher quer, siehe ShortPage) gehören Zurück und Ton in die Ecken des Videos.
            val stage = shortStageWidth(maxWidth, maxHeight)
            ShortsTopBar(
                showBack = showBack,
                showMute = vm.entries.isNotEmpty(),
                muted = settings.shortsMuted,
                onBack = nav::back,
                onToggleMute = { scope.launch { container.settings.setShortsMuted(!settings.shortsMuted) } },
                modifier = if (stage != null) {
                    Modifier.align(Alignment.TopCenter).width(stage).padding(top = StageGap)
                } else {
                    Modifier.fillMaxWidth().padding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal).asPaddingValues())
                },
            )
        }
    }

    commentsFor?.let { entry ->
        CommentsSheet(
            videoId = entry.video.id,
            remote = entry.video.remote,
            channelId = entry.video.channel.id,
            highlightCommentId = highlightComment,
            onDismiss = {
                commentsFor = null
                highlightComment = null
            },
        )
    }
    menuFor?.let { video ->
        VideoMenuSheet(video, onDismiss = { menuFor = null }, extra = hideActions(vm, video))
    }
}

/** „Kategorie/Tag ausblenden“ im Menü – künftig nicht mehr im Feed (nur angemeldet, nur lokale Shorts). */
@Composable
private fun hideActions(vm: ShortsViewModel, video: PublicVideo): List<MenuAction> {
    val container = LocalContainer.current
    val context = LocalContext.current
    val user by container.account.user.collectAsStateWithLifecycle()
    if (user == null || video.remote) return emptyList()
    val category = video.category
    return buildList {
        if (category != null) {
            val done = stringResource(R.string.shorts_hidden_category, category.name)
            add(
                MenuAction(Icons.Outlined.Category, stringResource(R.string.shorts_hide_category, category.name)) {
                    vm.hideCategory(video) { Toast.makeText(context, done, Toast.LENGTH_SHORT).show() }
                },
            )
        }
        video.tags.take(MAX_HIDE_TAGS).forEach { tag ->
            val done = stringResource(R.string.shorts_hidden_tag, tag)
            add(
                MenuAction(Icons.Outlined.Tag, stringResource(R.string.shorts_hide_tag, tag)) {
                    vm.hideTag(tag) { Toast.makeText(context, done, Toast.LENGTH_SHORT).show() }
                },
            )
        }
    }
}

private const val MAX_HIDE_TAGS = 3

@Composable
private fun ShortsTopBar(
    showBack: Boolean,
    showMute: Boolean,
    muted: Boolean,
    onBack: () -> Unit,
    onToggleMute: () -> Unit,
    modifier: Modifier,
) {
    val colors = MeshTubeTheme.colors
    val buttonColors = IconButtonDefaults.filledIconButtonColors(containerColor = colors.scrim, contentColor = Color.White)
    Row(
        modifier.padding(horizontal = 8.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (showBack) {
            FilledIconButton(onClick = onBack, colors = buttonColors, shapes = IconButtonDefaults.shapes(), modifier = Modifier.size(ShortButtonSize)) {
                Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back), Modifier.size(ShortIconSize))
            }
        }
        Spacer(Modifier.weight(1f))
        if (showMute) {
            FilledIconButton(onClick = onToggleMute, colors = buttonColors, shapes = IconButtonDefaults.shapes(), modifier = Modifier.size(ShortButtonSize)) {
                Icon(
                    if (muted) Icons.AutoMirrored.Outlined.VolumeOff else Icons.AutoMirrored.Outlined.VolumeUp,
                    stringResource(if (muted) R.string.shorts_unmute else R.string.shorts_mute),
                    Modifier.size(ShortIconSize),
                )
            }
        }
    }
}

@Composable
private fun ShortsPager(
    vm: ShortsViewModel,
    active: Boolean,
    muted: Boolean,
    bottomInset: Boolean,
    onComments: (FeedEntry) -> Unit,
    onCommentsForStart: (FeedEntry, String) -> Unit,
    onMenu: (PublicVideo) -> Unit,
) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val entries = vm.entries
    val pagerState = rememberPagerState(initialPage = vm.activeIndex.coerceIn(0, (entries.size - 1).coerceAtLeast(0))) { vm.entries.size }
    // Gehört dem ViewModel: überlebt den Wechsel des Reiters (siehe ShortsPlayerPool.park).
    val pool = vm.pool
    val lifecycleOwner = LocalLifecycleOwner.current
    val lifecycleState by lifecycleOwner.lifecycle.currentStateAsState()
    val started = lifecycleState.isAtLeast(Lifecycle.State.STARTED)
    var userPaused by remember { mutableStateOf(false) }
    val currentVm by rememberUpdatedState(vm)

    // Player anhalten und leeren, sobald der Feed verschwindet (Reiter gewechselt, Bildschirm verlassen); Rückmeldungen
    // senden. Freigegeben werden sie erst mit dem ViewModel.
    DisposableEffect(lifecycleOwner, pool) {
        currentVm.onReturn()
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_STOP -> currentVm.onBackground()
                Lifecycle.Event.ON_START -> currentVm.onForeground()
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            currentVm.onLeave()
            pool.park()
        }
    }

    val current = pagerState.currentPage
    LaunchedEffect(pagerState) {
        snapshotFlow { pagerState.currentPage }.collect { page ->
            userPaused = false
            vm.onActiveChanged(page)
        }
    }

    // Vorige, aktuelle und nächste Karte auf ihre Plätze laden (der Rest bleibt, wo er ist).
    LaunchedEffect(current, entries) {
        for (i in current - 1..current + 1) pool.assign(i, entries.getOrNull(i))
    }
    LaunchedEffect(muted) { pool.setMuted(muted) }

    val activeEntry = entries.getOrNull(current)
    val activeGated = activeEntry != null && isGated(vm, activeEntry.video)
    // Läuft genau dieser Short am Fernseher (⋮ → „Auf … abspielen“): Hier schweigt er, wie im Web.
    val castSession = container.cast.session
    val castingActive = castSession != null && activeEntry != null && container.cast.showing(castRefOf(activeEntry.video))
    val shouldPlay = active && started && !userPaused && !activeGated && !castingActive && activeEntry?.video?.isReady == true
    // Bildschirm an, solange ein Short läuft (ein 60-s-Short ist länger als ein 30-s-Timeout).
    KeepScreenOn(shouldPlay)
    LaunchedEffect(current, shouldPlay, activeEntry?.key) {
        pool.setActive(current, shouldPlay)
    }

    // Abgespielte Zeit und Schleifen der aktiven Karte (Aufruf nach min(10 s, 25 %), Verweildauer beim Weiterwischen).
    LaunchedEffect(current, activeEntry?.key) {
        val entry = activeEntry ?: return@LaunchedEffect
        val player = pool.playerFor(current)
        var last = SystemClock.elapsedRealtime()
        while (true) {
            delay(TICK_MS)
            val now = SystemClock.elapsedRealtime()
            val delta = now - last
            last = now
            if (player.isPlaying) {
                val duration = player.duration.takeIf { it > 0 }?.let { it / 1000.0 }
                vm.onPlaybackTick(entry.key, delta, pool.loops(current), duration)
            }
        }
    }

    // Eigene Reaktion, Live-Zähler (alle 8 s), Verarbeitungsstand und Kommentar-Ziel des aktiven Shorts.
    LaunchedEffect(activeEntry?.video?.id) { activeEntry?.let { vm.loadReaction(it.video) } }
    LaunchedEffect(activeEntry?.video?.id, started) {
        val video = activeEntry?.video ?: return@LaunchedEffect
        if (!started || video.remote) return@LaunchedEffect
        while (true) {
            delay(STATS_EVERY_MS)
            vm.refreshStats(video)
        }
    }
    val pending = activeEntry != null && !activeEntry.video.isReady
    LaunchedEffect(activeEntry?.key, pending, started) {
        if (pending && started) vm.watchPending(activeEntry)
    }
    LaunchedEffect(activeEntry?.key) {
        val entry = activeEntry ?: return@LaunchedEffect
        vm.takePendingComment(entry.video)?.let { onCommentsForStart(entry, it) }
    }

    val videoFocus = remember { List(ShortsPlayerPool.SLOTS) { FocusRequester() } }
    val railFocus = remember { List(ShortsPlayerPool.SLOTS) { FocusRequester() } }
    // Fernseher: Der Fokus sitzt auf dem aktiven Video – sonst schaltete OK das weggewischte.
    LaunchedEffect(current, container.isTv) {
        if (container.isTv) {
            delay(FOCUS_DELAY_MS)
            bestEffort { videoFocus[current.mod(ShortsPlayerPool.SLOTS)].requestFocus() }
        }
    }

    val actions = ShortPageActions(
        onTogglePause = { userPaused = !userPaused },
        onLike = { video -> if (requireLogin(container, nav)) vm.react(video, "like") },
        onDoubleTapLike = { video -> if (requireLogin(container, nav)) vm.likeFromDoubleTap(video) },
        onDislike = { video -> if (requireLogin(container, nav)) vm.react(video, "dislike") },
        onComments = onComments,
        onShare = { video -> shareLink(context, videoShareUrl(container, video), video.title) },
        onMenu = onMenu,
        onConfirmSensitive = { video -> vm.confirmSensitive(video) },
        onPrevious = { scope.launch { if (pagerState.currentPage > 0) pagerState.animateScrollToPage(pagerState.currentPage - 1) } },
        onNext = {
            scope.launch {
                if (pagerState.currentPage < pagerState.pageCount - 1) pagerState.animateScrollToPage(pagerState.currentPage + 1)
            }
        },
    )

    val layoutDirection = LocalLayoutDirection.current
    val safe = WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal).asPaddingValues()
    val navBars = WindowInsets.navigationBars.asPaddingValues()
    val overlayPadding = PaddingValues(
        start = safe.calculateStartPadding(layoutDirection),
        end = safe.calculateEndPadding(layoutDirection),
        bottom = if (bottomInset) navBars.calculateBottomPadding() else 0.dp,
    )

    VerticalPager(
        state = pagerState,
        beyondViewportPageCount = 1,
        key = { page -> vm.entries.getOrNull(page)?.key ?: page },
        modifier = Modifier.fillMaxSize().background(Color.Black),
    ) { page ->
        val entry = vm.entries.getOrNull(page) ?: return@VerticalPager
        val slot = page.mod(ShortsPlayerPool.SLOTS)
        ShortPage(
            entry = entry,
            index = page,
            isActive = page == current,
            pool = pool,
            paused = page == current && userPaused,
            gated = isGated(vm, entry.video),
            myReaction = vm.myReactions[entry.video.id],
            overlayPadding = overlayPadding,
            videoFocus = videoFocus[slot],
            railFocus = railFocus[slot],
            actions = actions,
            castingOn = castSession?.name?.takeIf { page == current && castingActive },
        )
    }
}

/** Warnschirm nötig? (Richtlinie des Kontos bzw. der Instanz ≠ „zeigen“, noch nicht bestätigt) */
@Composable
private fun isGated(vm: ShortsViewModel, video: PublicVideo): Boolean =
    video.sensitiveType != null && sensitivePolicy(video) != "show" && vm.sensitiveConfirmed[video.id] != true

private const val TICK_MS = 250L
private const val STATS_EVERY_MS = 8_000L
private const val FOCUS_DELAY_MS = 120L
