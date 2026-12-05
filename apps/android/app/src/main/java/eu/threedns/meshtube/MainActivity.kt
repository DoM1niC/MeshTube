package eu.threedns.meshtube

import android.app.PendingIntent
import android.app.PictureInPictureParams
import android.app.RemoteAction
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.res.Configuration
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.viewmodel.navigation3.rememberViewModelStoreNavEntryDecorator
import androidx.navigation3.runtime.NavKey
import androidx.navigation3.runtime.entryProvider
import androidx.navigation3.runtime.rememberNavBackStack
import androidx.navigation3.runtime.rememberSaveableStateHolderNavEntryDecorator
import androidx.navigation3.ui.NavDisplay
import eu.threedns.meshtube.live.webrtc.WebRtcPlayback
import eu.threedns.meshtube.live.webrtc.WhepState
import eu.threedns.meshtube.player.PipController
import eu.threedns.meshtube.player.PlaybackItem
import eu.threedns.meshtube.player.PlaybackService
import eu.threedns.meshtube.push.PushNotifierExtras
import eu.threedns.meshtube.ui.auth.DeviceLoginScreen
import eu.threedns.meshtube.ui.auth.LoginScreen
import eu.threedns.meshtube.ui.channel.ChannelScreen
import eu.threedns.meshtube.ui.channel.RemoteChannelScreen
import eu.threedns.meshtube.ui.components.openBrowser
import eu.threedns.meshtube.ui.home.HomeScreen
import eu.threedns.meshtube.ui.library.HistoryScreen
import eu.threedns.meshtube.ui.library.PlaylistDetailScreen
import eu.threedns.meshtube.ui.library.PlaylistsScreen
import eu.threedns.meshtube.ui.library.SubscriptionsListScreen
import eu.threedns.meshtube.ui.library.WatchLaterScreen
import eu.threedns.meshtube.ui.live.LiveListScreen
import eu.threedns.meshtube.ui.live.LiveWatchScreen
import eu.threedns.meshtube.ui.live.broadcast.LiveBroadcastScreen
import eu.threedns.meshtube.ui.nav.BlockedChannels
import eu.threedns.meshtube.ui.nav.ChangePassword
import eu.threedns.meshtube.ui.nav.Channel
import eu.threedns.meshtube.ui.nav.Downloads
import eu.threedns.meshtube.ui.nav.ConnectDevice
import eu.threedns.meshtube.ui.nav.DeepLinks
import eu.threedns.meshtube.ui.nav.DeviceLogin
import eu.threedns.meshtube.ui.nav.EditProfile
import eu.threedns.meshtube.ui.nav.History
import eu.threedns.meshtube.ui.nav.Home
import eu.threedns.meshtube.ui.nav.Import
import eu.threedns.meshtube.ui.nav.LegalText
import eu.threedns.meshtube.ui.nav.LiveBroadcast
import eu.threedns.meshtube.ui.nav.LiveList
import eu.threedns.meshtube.ui.nav.LiveWatch
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Login
import eu.threedns.meshtube.ui.nav.Navigator
import eu.threedns.meshtube.ui.nav.Notifications
import eu.threedns.meshtube.ui.nav.Onboarding
import eu.threedns.meshtube.ui.nav.PartyInvite
import eu.threedns.meshtube.ui.nav.PlaylistScreen
import eu.threedns.meshtube.ui.nav.Playlists
import eu.threedns.meshtube.ui.nav.RemoteChannel
import eu.threedns.meshtube.ui.nav.Search
import eu.threedns.meshtube.ui.nav.Settings
import eu.threedns.meshtube.ui.nav.SettingsPage
import eu.threedns.meshtube.ui.nav.Shorts
import eu.threedns.meshtube.ui.nav.StudioAnalytics
import eu.threedns.meshtube.ui.nav.StudioChannel
import eu.threedns.meshtube.ui.nav.StudioChannels
import eu.threedns.meshtube.ui.nav.StudioCollabs
import eu.threedns.meshtube.ui.nav.StudioComments
import eu.threedns.meshtube.ui.nav.StudioHome
import eu.threedns.meshtube.ui.nav.StudioLive
import eu.threedns.meshtube.ui.nav.StudioSubscribers
import eu.threedns.meshtube.ui.nav.StudioVideo
import eu.threedns.meshtube.ui.nav.StudioVideoAnalytics
import eu.threedns.meshtube.ui.nav.Subscriptions
import eu.threedns.meshtube.ui.nav.Tag
import eu.threedns.meshtube.ui.nav.Upload
import eu.threedns.meshtube.ui.nav.Uploads
import eu.threedns.meshtube.ui.nav.Watch
import eu.threedns.meshtube.ui.nav.WatchLater
import eu.threedns.meshtube.ui.notifications.NotificationsScreen
import eu.threedns.meshtube.ui.onboarding.LocalNetworkGate
import eu.threedns.meshtube.ui.onboarding.OnboardingScreen
import eu.threedns.meshtube.ui.onboarding.needsLocalNetworkPermission
import eu.threedns.meshtube.ui.party.PartyInviteScreen
import eu.threedns.meshtube.ui.search.SearchScreen
import eu.threedns.meshtube.ui.settings.BlockedChannelsScreen
import eu.threedns.meshtube.ui.settings.ChangePasswordScreen
import eu.threedns.meshtube.ui.offline.DownloadsScreen
import eu.threedns.meshtube.ui.settings.ConnectDeviceScreen
import eu.threedns.meshtube.ui.cast.CastPickerHost
import android.view.KeyEvent
import eu.threedns.meshtube.ui.settings.EditProfileScreen
import eu.threedns.meshtube.ui.settings.LegalTextScreen
import eu.threedns.meshtube.ui.settings.SettingsPageScreen
import eu.threedns.meshtube.ui.settings.SettingsScreen
import eu.threedns.meshtube.ui.shorts.ShortsScreen
import eu.threedns.meshtube.ui.studio.channels.StudioChannelScreen
import eu.threedns.meshtube.ui.studio.channels.StudioChannelsScreen
import eu.threedns.meshtube.ui.studio.channels.StudioCollabsScreen
import eu.threedns.meshtube.ui.studio.channels.StudioSubscribersScreen
import eu.threedns.meshtube.ui.studio.insights.StudioAnalyticsScreen
import eu.threedns.meshtube.ui.studio.insights.StudioCommentsScreen
import eu.threedns.meshtube.ui.studio.insights.StudioVideoAnalyticsScreen
import eu.threedns.meshtube.ui.studio.live.StudioLiveScreen
import eu.threedns.meshtube.ui.studio.videos.StudioHomeScreen
import eu.threedns.meshtube.ui.studio.videos.StudioVideoScreen
import eu.threedns.meshtube.ui.tag.TagScreen
import eu.threedns.meshtube.ui.theme.MeshTubeAppTheme
import eu.threedns.meshtube.ui.theme.NavigationBarScrim
import eu.threedns.meshtube.ui.upload.ImportScreen
import eu.threedns.meshtube.ui.upload.UploadScreen
import eu.threedns.meshtube.ui.upload.UploadsScreen
import eu.threedns.meshtube.ui.watch.WatchScreen
import eu.threedns.meshtube.update.AppUpdater
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.channels.Channel as EventChannel
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** Was von außen kommt (Link, Benachrichtigung, Teilen) und die Navigation betrifft. */
sealed interface AppEvent {
    /** [playing] = zur laufenden Wiedergabe (Medien-Benachrichtigung): vorhandene Seite statt einer zweiten. */
    data class Open(val key: NavKey, val playing: Boolean = false) : AppEvent

    /** SSO-Rücksprung aus dem Browser (`code` neu, `token` alter Server-Weg, `error` = Code des Fehlers). */
    data class OidcCallback(val code: String?, val token: String?, val error: String?) : AppEvent
}

class MainActivity : ComponentActivity() {
    private val events = EventChannel<AppEvent>(EventChannel.BUFFERED)
    private val container: AppContainer get() = (application as MeshTubeApp).container

    /**
     * Play/Pause im Bild-im-Bild-Fenster für einen WebRTC-Livestream (null = keiner zu sehen, true = „Abspielen“
     * anbieten). Der gemeinsame Player braucht das nicht – seine Knöpfe kommen aus der MediaSession.
     */
    private var whepPipPlay: Boolean? = null
    private var whepToggleRegistered = false
    private val whepToggle = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            WebRtcPlayback.toggle()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        val container = container
        // Aus einer anderen App geteilt: dann beginnt der Stapel mit Upload bzw. Import, „Zurück“ führt zurück dorthin.
        if (savedInstanceState == null) handle(intent)
        // Nur der erste Aufruf zählt: Ändert sich danach die Instanz, führt die App selbst dorthin (Onboarding → Start).
        val start: NavKey = if (container.session.session.value.hasInstance) Home() else Onboarding
        // Ebenso fürs Tor „lokales Netz“: Wer im Onboarding verbindet, wird dort gefragt.
        val startInstance = container.session.session.value.instanceUrl

        setContent {
            val settings by container.settings.settings.collectAsStateWithLifecycle()
            val config by container.account.config.collectAsStateWithLifecycle()
            MeshTubeAppTheme(
                mode = settings.theme,
                dynamic = settings.dynamicColor,
                accent = settings.accentColor,
                instanceAccent = config?.accentArgb ?: eu.threedns.meshtube.ui.theme.DEFAULT_ACCENT,
            ) {
                CompositionLocalProvider(LocalContainer provides container) {
                    // Instanz im lokalen Netz ohne Erlaubnis (Android 17): erst fragen, dann laden.
                    var localGate by remember {
                        mutableStateOf(needsLocalNetworkPermission(this@MainActivity, startInstance))
                    }
                    if (localGate) {
                        Surface(color = MaterialTheme.colorScheme.background) {
                            LocalNetworkGate(startInstance.orEmpty()) {
                                localGate = false
                                lifecycleScope.launch { container.account.refresh() }
                            }
                        }
                    } else {
                        AppRoot(
                            start = start,
                            events = events,
                        )
                    }
                }
            }
        }

        // Konto und Instanz beim Öffnen frisch laden (Name, Farbe, Rolle können sich geändert haben).
        lifecycleScope.launch { container.account.refresh() }

        // Bild-im-Bild: ab Android 12 automatisch beim Verlassen, sobald ein Video vorn läuft (sanfter Übergang). Die
        // Parameter laufen auf allen Versionen mit – sie tragen auch Play/Pause für WebRTC-Livestreams.
        if (!container.isTv) {
            whepToggleRegistered = runCatching {
                ContextCompat.registerReceiver(this, whepToggle, IntentFilter(ACTION_WHEP_TOGGLE), ContextCompat.RECEIVER_NOT_EXPORTED)
            }.isSuccess
            @OptIn(ExperimentalCoroutinesApi::class)
            val whepPlay = WebRtcPlayback.shown.flatMapLatest { player ->
                if (player == null) flowOf(null) else combine(player.paused, player.state) { paused, state -> paused || state is WhepState.Failed }
            }
            lifecycleScope.launch {
                // „Spielt“ = gemeinsamer Player ODER eine WebRTC-Wiedergabe (WHEP-Livestream ohne HLS).
                // Das Seitenverhältnis läuft mit: Ändert sich nur das (Bildgröße erst nach „spielt“ bekannt), müssen die
                // Parameter trotzdem neu gesetzt werden.
                val pipEligible = combine(PipController.eligible, PipController.aspectChanges) { on, _ -> on }
                combine(pipEligible, container.player.isPlaying, WebRtcPlayback.playing, container.settings.settings, whepPlay) { eligible, playing, webrtc, s, play ->
                    (eligible && (playing || webrtc) && s.autoPip) to play
                }.collect { (auto, play) ->
                    whepPipPlay = play
                    bestEffort { setPictureInPictureParams(pipParams(auto)) }
                }
            }
        }
    }

    override fun onDestroy() {
        if (whepToggleRegistered) bestEffort { unregisterReceiver(whepToggle) }
        whepToggleRegistered = false
        super.onDestroy()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handle(intent)
    }

    override fun onResume() {
        super.onResume()
        container.updater.onResumed()
    }

    /**
     * Mit einem Fernseher verbunden: Die Lautstärketasten stellen die Lautstärke DORT (wie bei YouTube). Über
     * onKeyDown/onKeyUp – dispatchKeyEvent ist an der ComponentActivity eingeschränkt (Lint: RestrictedApi).
     */
    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        if (isVolumeKey(keyCode) && container.cast.volumeControllable) {
            container.cast.stepVolume(keyCode == KeyEvent.KEYCODE_VOLUME_UP)
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean {
        if (isVolumeKey(keyCode) && container.cast.volumeControllable) return true
        return super.onKeyUp(keyCode, event)
    }

    private fun isVolumeKey(keyCode: Int) = keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN

    /** Vor Android 12: beim Verlassen der App von Hand ins Bild-im-Bild. */
    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S || container.isTv) return
        val playing = container.player.isPlaying.value || WebRtcPlayback.playing.value
        if (PipController.eligible.value && playing && container.settings.settings.value.autoPip) {
            bestEffort { enterPictureInPictureMode(pipParams(false)) }
        }
    }

    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        PipController.onModeChanged(isInPictureInPictureMode)
        container.player.inPip = isInPictureInPictureMode
    }

    private fun pipParams(autoEnter: Boolean): PictureInPictureParams = PictureInPictureParams.Builder()
        .setAspectRatio(PipController.aspect)
        .setActions(whepPipActions())
        .apply {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                setAutoEnterEnabled(autoEnter)
                setSeamlessResizeEnabled(true)
            }
        }
        .build()

    /** Eine Aktion „Abspielen“ bzw. „Pause“ – nur solange ein WebRTC-Livestream zu sehen ist. */
    private fun whepPipActions(): List<RemoteAction> {
        val play = whepPipPlay ?: return emptyList()
        val label = getString(if (play) R.string.live_play else R.string.live_pause)
        val intent = PendingIntent.getBroadcast(
            this,
            0,
            Intent(ACTION_WHEP_TOGGLE).setPackage(packageName),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val icon = Icon.createWithResource(this, if (play) R.drawable.ic_pip_play else R.drawable.ic_pip_pause)
        return listOf(RemoteAction(icon, label, label, intent))
    }

    /** Intents in Ereignisse übersetzen (Link, SSO, Teilen, Benachrichtigung, Update, Medien-Benachrichtigung). */
    private fun handle(intent: Intent?) {
        intent ?: return
        // Aus „Zuletzt verwendet“ neu gestartet (nach „Zurück“ bis zum Ende): Android liefert dann den Intent von damals
        // noch einmal – der geteilte Link bzw. die Benachrichtigung öffnete sich sonst bei jedem solchen Start erneut.
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        val instanceHost = container.session.session.value.instanceUrl?.toHttpUrlOrNull()?.host
        when (intent.action) {
            Intent.ACTION_VIEW -> {
                val uri = intent.data ?: return
                if (uri.scheme == "meshtube" && uri.host == "auth") {
                    events.trySend(
                        AppEvent.OidcCallback(uri.getQueryParameter("code"), uri.getQueryParameter("token"), uri.getQueryParameter("error")),
                    )
                } else {
                    val key = DeepLinks.parse(uri, instanceHost)
                    when {
                        key != null -> events.trySend(AppEvent.Open(key))
                        // App Link auf meshtube.eu, angemeldet ist man aber bei einer anderen Instanz: Seite im Browser.
                        uri.scheme == "https" || uri.scheme == "http" -> openBrowser(this, uri.toString())
                    }
                }
            }
            Intent.ACTION_SEND -> {
                val type = intent.type.orEmpty()
                if (type.startsWith("video/")) {
                    val stream = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java) ?: return
                    // Nur Inhalte anderer Apps: Mit einer file://-Adresse ließe eine fremde App sonst Dateien aus dem
                    // privaten Speicher DIESER App (Sitzung!) zum Hochladen anbieten.
                    if (stream.scheme != "content") return
                    events.trySend(AppEvent.Open(Upload(stream.toString())))
                } else {
                    val text = intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty()
                    val url = DeepLinks.firstUrl(text) ?: return
                    // Ein Link der eigenen Instanz öffnet den Inhalt, alles andere geht an den Import.
                    val inner = DeepLinks.parse(Uri.parse(url), instanceHost)
                    events.trySend(AppEvent.Open(inner ?: Import(url)))
                }
            }
            AppUpdater.ACTION_START_UPDATE -> container.updater.startUpdate()
            PlaybackService.ACTION_OPEN_PLAYER -> {
                val item = container.player.current.value ?: return
                val key = when (item.kind) {
                    PlaybackItem.Kind.LIVE -> LiveWatch(item.id)
                    PlaybackItem.Kind.REMOTE -> Watch(item.id, remote = true)
                    PlaybackItem.Kind.VIDEO -> Watch(item.id, playlistId = item.playlistId)
                }
                events.trySend(AppEvent.Open(key, playing = true))
            }
            else -> {
                // Antippen einer Push-Benachrichtigung: relativer Pfad der Web-Oberfläche.
                intent.getStringExtra(PushNotifierExtras.EXTRA_URL)?.let { path ->
                    DeepLinks.parse(path, instanceHost)?.let { events.trySend(AppEvent.Open(it)) }
                }
            }
        }
    }
}

@Composable
private fun AppRoot(start: NavKey, events: EventChannel<AppEvent>) {
    val container = LocalContainer.current
    val backStack = rememberNavBackStack(start)
    val navigator = remember(backStack) { Navigator(backStack) }
    val context = androidx.compose.ui.platform.LocalContext.current

    CompositionLocalProvider(LocalNavigator provides navigator) {
        LaunchedEffect(events) {
            events.receiveAsFlow().collect { event ->
                when (event) {
                    is AppEvent.Open -> if (backStack.lastOrNull() != Onboarding) {
                        if (event.playing) navigator.openPlaying(event.key) else navigator.open(event.key)
                    }
                    is AppEvent.OidcCallback -> runCatching { container.account.finishOidc(event.code, event.token, event.error) }
                        .onSuccess { navigator.resetTo(Home()) }
                        .onFailure { Toast.makeText(context, it.message, Toast.LENGTH_LONG).show() }
                }
            }
        }

        // Fläche unter allen Seiten: Hintergrund UND Textfarbe des Themes. Seiten ohne eigenes Scaffold (Watch) erben
        // sonst Compose' Standard-Textfarbe Schwarz – im dunklen Design unsichtbar.
        Surface(color = MaterialTheme.colorScheme.background, contentColor = MaterialTheme.colorScheme.onBackground) {
        Box(Modifier.fillMaxSize()) {
        NavDisplay(
            backStack = backStack,
            onBack = { navigator.back() },
            entryDecorators = listOf(
                rememberSaveableStateHolderNavEntryDecorator(),
                rememberViewModelStoreNavEntryDecorator(),
            ),
            transitionSpec = {
                slideInHorizontally(initialOffsetX = { it }) togetherWith slideOutHorizontally(targetOffsetX = { -it / 4 })
            },
            popTransitionSpec = {
                slideInHorizontally(initialOffsetX = { -it / 4 }) togetherWith slideOutHorizontally(targetOffsetX = { it })
            },
            predictivePopTransitionSpec = {
                slideInHorizontally(initialOffsetX = { -it / 4 }) togetherWith slideOutHorizontally(targetOffsetX = { it })
            },
            entryProvider = entryProvider {
                entry<Onboarding> { OnboardingScreen() }
                entry<Login> { LoginScreen(it) }
                entry<DeviceLogin> { DeviceLoginScreen() }
                entry<Home> { HomeScreen(it) }
                entry<Shorts> { ShortsScreen(it) }
                entry<Watch> { WatchScreen(it) }
                entry<PartyInvite> { PartyInviteScreen(it) }
                entry<Channel> { ChannelScreen(it) }
                entry<RemoteChannel> { RemoteChannelScreen(it) }
                entry<Search> { SearchScreen(it) }
                entry<Tag> { TagScreen(it) }
                entry<PlaylistScreen> { PlaylistDetailScreen(it) }
                entry<WatchLater> { WatchLaterScreen() }
                entry<History> { HistoryScreen() }
                entry<Playlists> { PlaylistsScreen() }
                entry<Subscriptions> { SubscriptionsListScreen() }
                entry<Notifications> { NotificationsScreen() }
                entry<LiveList> { LiveListScreen() }
                entry<LiveWatch> { LiveWatchScreen(it) }
                entry<Upload> { UploadScreen(it) }
                entry<Import> { ImportScreen(it) }
                entry<Uploads> { UploadsScreen() }
                entry<Settings> { SettingsScreen() }
                entry<SettingsPage> { SettingsPageScreen(it.page) }
                entry<EditProfile> { EditProfileScreen() }
                entry<ChangePassword> { ChangePasswordScreen() }
                entry<ConnectDevice> { ConnectDeviceScreen(it) }
                entry<Downloads> { DownloadsScreen() }
                entry<BlockedChannels> { BlockedChannelsScreen() }
                entry<LegalText> { LegalTextScreen(it) }
                entry<StudioHome> { StudioHomeScreen() }
                entry<StudioVideo> { StudioVideoScreen(it) }
                entry<StudioChannels> { StudioChannelsScreen() }
                entry<StudioChannel> { StudioChannelScreen(it) }
                entry<StudioSubscribers> { StudioSubscribersScreen(it) }
                entry<StudioCollabs> { StudioCollabsScreen() }
                entry<StudioAnalytics> { StudioAnalyticsScreen(it) }
                entry<StudioVideoAnalytics> { StudioVideoAnalyticsScreen(it) }
                entry<StudioComments> { StudioCommentsScreen(it) }
                entry<StudioLive> { StudioLiveScreen(it) }
                entry<LiveBroadcast> { LiveBroadcastScreen(it) }
            },
        )
        // Über allen Seiten: die System-Navigationsleiste ist nicht durchsichtig (siehe NavigationBarScrim).
        NavigationBarScrim(Modifier.align(Alignment.BottomCenter))
        // Auswahl der Fernseher (Cast) – geöffnet von Player, Live-Seite, Menü und Leiste.
        CastPickerHost()
        }
        }
    }
}

/** Play/Pause aus dem Bild-im-Bild-Fenster (nur die App selbst sendet es, an sich selbst). */
private const val ACTION_WHEP_TOGGLE = "eu.threedns.meshtube.action.WHEP_TOGGLE"
