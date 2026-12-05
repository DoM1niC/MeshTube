package eu.threedns.meshtube.ui.live.broadcast

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material.icons.outlined.NoPhotography
import androidx.compose.material.icons.outlined.Sensors
import androidx.compose.material.icons.outlined.SensorsOff
import androidx.compose.material.icons.outlined.Videocam
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.currentStateAsState
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.R
import eu.threedns.meshtube.live.webrtc.BroadcastQuality
import eu.threedns.meshtube.live.webrtc.PublishState
import eu.threedns.meshtube.live.webrtc.WhipPublisher
import eu.threedns.meshtube.player.KeepScreenOn
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.emoji.rememberEmojiInputState
import eu.threedns.meshtube.ui.home.ListScaffold
import eu.threedns.meshtube.ui.live.LiveChatPanel
import eu.threedns.meshtube.ui.nav.LiveBroadcast
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.StudioLive
import eu.threedns.meshtube.ui.settings.ConfirmDialog
import eu.threedns.meshtube.ui.theme.LightSystemBarIcons
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.delay

/**
 * Vom Handy live senden (Kamera + Mikrofon, WHIP) – wie „Kamera starten“ im Web-Dashboard, aber als eigene
 * Vollbild-Seite: Vorschau bildschirmfüllend, darüber Titel, Status, Zuschauer und Verbindungsqualität, unten die
 * Bedienung (Kamera wechseln, Mikrofon, Kamera aus, Qualität, Chat) und „Live gehen“/„Beenden“. Hochkant liegt der
 * Chat unten über der Vorschau, quer daneben.
 */
@Composable
fun LiveBroadcastScreen(route: LiveBroadcast) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val vm = viewModel { BroadcastViewModel(container, route.channelId) }
    val config by container.account.config.collectAsStateWithLifecycle()
    val stream = vm.stream
    val openDashboard = { nav.open(StudioLive(route.channelId)) }
    when {
        config?.livestreaming == false -> InfoScreen(
            title = stringResource(R.string.live_broadcast_disabled_title),
            text = stringResource(R.string.live_broadcast_disabled_text),
            icon = Icons.Outlined.SensorsOff,
        )
        stream == null && vm.loading -> LoadingBox(Modifier.background(MaterialTheme.colorScheme.background))
        stream == null -> ListScaffold(title = stringResource(R.string.live_broadcast_title)) { padding ->
            ErrorBox(vm.error, { vm.load() }, Modifier.padding(padding))
        }
        !stream.canStream -> InfoScreen(
            title = stringResource(R.string.live_broadcast_not_allowed_title),
            text = stringResource(R.string.live_broadcast_not_allowed_text),
            icon = Icons.Outlined.Block,
        )
        else -> PermissionGate(onDashboard = openDashboard) { BroadcastStage(vm, stream) }
    }
}

@Composable
private fun InfoScreen(
    title: String,
    text: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    action: Pair<String, () -> Unit>? = null,
) {
    ListScaffold(title = stringResource(R.string.live_broadcast_title)) { padding ->
        EmptyBox(title = title, text = text, icon = icon, action = action, modifier = Modifier.padding(padding))
    }
}

private val REQUIRED = arrayOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO)

private fun hasPermissions(context: Context): Boolean =
    REQUIRED.all { ContextCompat.checkSelfPermission(context, it) == PackageManager.PERMISSION_GRANTED }

/**
 * Kamera + Mikrofon erst erklären, dann fragen (die Seite sendet nichts, bevor man „Live gehen“ antippt – das soll
 * man wissen, bevor Android die Kamera freigibt). Abgelehnt mit „Nicht mehr fragen“: Weg in die App-Einstellungen.
 * Zurück aus den Einstellungen wird neu geprüft. Ohne Kamera (Fernseher) gleich der Hinweis auf OBS + Dashboard.
 */
@Composable
private fun PermissionGate(onDashboard: () -> Unit, content: @Composable () -> Unit) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val hasCamera = remember { context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY) }
    var granted by remember { mutableStateOf(hasPermissions(context)) }
    var denied by rememberSaveable { mutableStateOf(false) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        granted = hasPermissions(context)
        val activity = context as? Activity
        // Keine Begründung mehr möglich = „Nicht mehr fragen“ (oder per Richtlinie gesperrt): Android fragt nicht mehr.
        denied = !granted && activity != null && REQUIRED.none { ActivityCompat.shouldShowRequestPermissionRationale(activity, it) }
    }
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) granted = hasPermissions(context)
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    when {
        !hasCamera -> InfoScreen(
            title = stringResource(R.string.live_broadcast_no_camera_title),
            text = stringResource(R.string.live_broadcast_no_camera_text),
            icon = Icons.Outlined.NoPhotography,
            action = stringResource(R.string.live_broadcast_open_dashboard) to onDashboard,
        )
        granted -> content()
        denied -> InfoScreen(
            title = stringResource(R.string.live_broadcast_permission_title),
            text = stringResource(R.string.live_broadcast_permission_denied),
            icon = Icons.Outlined.Videocam,
            action = stringResource(R.string.live_broadcast_permission_settings) to {
                bestEffort {
                    context.startActivity(
                        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                    )
                }
            },
        )
        else -> InfoScreen(
            title = stringResource(R.string.live_broadcast_permission_title),
            text = stringResource(R.string.live_broadcast_permission_text),
            icon = Icons.Outlined.Videocam,
            action = stringResource(R.string.live_broadcast_permission_grant) to {
                // Benachrichtigungen gleich mit (ab Android 13): „Du bist live“ mit „Beenden“ – nicht Pflicht.
                val ask = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) REQUIRED + Manifest.permission.POST_NOTIFICATIONS else REQUIRED
                bestEffort { launcher.launch(ask) }
            },
        )
    }
}

/** Erlaubnis da: Publisher anlegen lassen, dann die eigentliche Sende-Oberfläche. */
@Composable
private fun BroadcastStage(vm: BroadcastViewModel, stream: BroadcastStream) {
    LaunchedEffect(Unit) { vm.ensurePublisher() }
    val publisher = vm.publisher
    when {
        publisher != null -> BroadcastContent(vm, stream, publisher)
        vm.error != null -> ListScaffold(title = stringResource(R.string.live_broadcast_title)) { padding ->
            EmptyBox(
                title = stringResource(R.string.live_broadcast_error_engine),
                icon = Icons.Outlined.SensorsOff,
                modifier = Modifier.padding(padding),
            )
        }
        else -> LoadingBox(Modifier.background(Color.Black))
    }
}

@Composable
private fun BroadcastContent(vm: BroadcastViewModel, stream: BroadcastStream, publisher: WhipPublisher) {
    val nav = LocalNavigator.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val lifecycleState by lifecycleOwner.lifecycle.currentStateAsState()
    val visible = lifecycleState.isAtLeast(Lifecycle.State.STARTED)
    val state by publisher.state.collectAsStateWithLifecycle()
    val sending = state != PublishState.Idle && state !is PublishState.Failed
    var chatVisible by rememberSaveable { mutableStateOf(false) }
    var confirmEnd by remember { mutableStateOf<(() -> Unit)?>(null) }
    var sheet by rememberSaveable { mutableIntStateOf(SHEET_NONE) }

    // Kamera: offen, solange die Seite zu sehen ist. Im Hintergrund nur während des Sendens (dafür der Dienst) –
    // sonst bliebe die Kamera-Anzeige des Systems an, obwohl niemand mehr hinschaut.
    DisposableEffect(lifecycleOwner, publisher) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> {
                    publisher.resumeCamera()
                    vm.load(silent = true)
                }
                Lifecycle.Event.ON_STOP -> publisher.stopCamera()
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            // Seite verdeckt (Dashboard darüber geöffnet): Kamera zu, außer es wird gesendet.
            publisher.stopCamera()
        }
    }

    // Chat verbunden, solange die Seite zu sehen ist (wie auf der Live-Seite).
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

    // Zuschauer und Status vom Server, solange gesendet wird und man hinschaut.
    LaunchedEffect(visible, sending) {
        if (!visible || !sending) return@LaunchedEffect
        while (true) {
            vm.pollStats()
            delay(STATS_POLL_MS)
        }
    }

    KeepScreenOn(true)
    OrientationLock(sending)

    // Zurück während des Sendens nur mit Rückfrage – ein versehentliches Wischen beendete sonst den Stream.
    BackHandler(enabled = sending) {
        confirmEnd = {
            vm.stop()
            nav.back()
        }
    }

    val window = LocalWindowInfo.current.containerSize
    val widthDp = with(LocalDensity.current) { window.width.toDp() }
    val landscape = window.width > window.height && widthDp >= SIDE_CHAT_MIN_DP

    // Nach dem BackHandler oben: Zurück schließt zuerst das Emoji-Fach, erst dann kommt die Rückfrage zum Beenden.
    val emoji = rememberEmojiInputState()

    // Hochkant mit offener Tastatur oder offenem Emoji-Fach (Chat schreiben): Platz für den Chat – Kopf und Bedienung
    // treten so lange zurück, sonst bliebe zwischen ihnen und Tastatur bzw. Fach kaum eine Zeile für die Nachrichten.
    val typing = (WindowInsets.isImeVisible || emoji.panelOpen) && chatVisible && !landscape

    // Über dem Kamerabild helle Symbole; reicht der Chat beim Schreiben bis unter die Statusleiste, die zu seiner Fläche
    // passenden (im hellen Design sonst weiß auf weiß).
    if (!typing || MaterialTheme.colorScheme.surface.luminance() < 0.5f) LightSystemBarIcons()

    Row(Modifier.fillMaxSize().background(Color.Black)) {
        Box(Modifier.weight(1f).fillMaxHeight()) {
            BroadcastPreview(publisher)
            // Quer schreibt man im Chat daneben (der hat seine eigene Tastatur-Polsterung) – dort nichts verschieben.
            Column(Modifier.fillMaxSize().then(if (landscape) Modifier else Modifier.imePadding())) {
                if (!typing) {
                    BroadcastTopBar(
                        title = stream.title.ifBlank { stringResource(R.string.live_broadcast_untitled) },
                        channelName = vm.channel?.name.orEmpty(),
                        publisher = publisher,
                        viewers = vm.serverStats?.viewers ?: stream.viewers,
                        onBack = {
                            if (sending) {
                                confirmEnd = {
                                    vm.stop()
                                    nav.back()
                                }
                            } else {
                                nav.back()
                            }
                        },
                        onSettings = { nav.open(StudioLive(stream.channelId)) },
                        onStats = { sheet = SHEET_STATS },
                        onUseSd = { publisher.setQuality(BroadcastQuality.SD) },
                        modifier = Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)),
                    )
                    Spacer(Modifier.weight(1f))
                }
                if (chatVisible && chat != null && !landscape) {
                    Surface(
                        color = MaterialTheme.colorScheme.surface.copy(alpha = CHAT_ALPHA),
                        shape = if (typing) RectangleShape else RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
                        modifier = Modifier.fillMaxWidth().then(if (typing) Modifier.weight(1f) else Modifier.fillMaxHeight(PORTRAIT_CHAT_FRACTION)),
                    ) {
                        // Beim Schreiben ohne die Bedienung darunter: Unten polstert die Tastatur (imePadding oben) bzw. – mit
                        // offenem Emoji-Fach – die Navigationsleiste.
                        LiveChatPanel(
                            chat,
                            Modifier.fillMaxSize().then(if (typing) Modifier.windowInsetsPadding(WindowInsets.safeDrawing) else Modifier),
                            emoji = emoji,
                        )
                    }
                }
                if (!typing) {
                    BroadcastControls(
                        publisher = publisher,
                        state = state,
                        chatVisible = chatVisible,
                        hasChat = chat != null,
                        onToggleChat = { chatVisible = !chatVisible },
                        onQuality = { sheet = SHEET_QUALITY },
                        onGoLive = vm::goLive,
                        onEnd = { confirmEnd = vm::stop },
                        modifier = Modifier.windowInsetsPadding(
                            WindowInsets.safeDrawing.only(
                                if (chatVisible && landscape) WindowInsetsSides.Bottom + WindowInsetsSides.Start else WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal,
                            ),
                        ),
                    )
                }
            }
        }
        if (chatVisible && chat != null && landscape) {
            Surface(color = MaterialTheme.colorScheme.surface, modifier = Modifier.width(SIDE_CHAT_WIDTH).fillMaxHeight()) {
                LiveChatPanel(
                    chat,
                    Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.End + WindowInsetsSides.Vertical)),
                    emoji = emoji,
                )
            }
        }
    }

    when (sheet) {
        SHEET_QUALITY -> QualitySheet(publisher, live = sending, onDismiss = { sheet = SHEET_NONE })
        SHEET_STATS -> StatsSheet(publisher, viewers = vm.serverStats?.viewers ?: stream.viewers, onDismiss = { sheet = SHEET_NONE })
    }

    confirmEnd?.let { action ->
        ConfirmDialog(
            title = stringResource(R.string.live_broadcast_end_confirm_title),
            text = stringResource(R.string.live_broadcast_end_confirm_text),
            confirm = stringResource(R.string.live_broadcast_end),
            onConfirm = action,
            onDismiss = { confirmEnd = null },
            icon = Icons.Outlined.Sensors,
        )
    }
}

/**
 * Während des Sendens die Bildschirm-Ausrichtung festhalten: Ein Drehen mitten im Stream wechselte das Bild von quer
 * auf hochkant – MediaMTX’ HLS-Ausgabe und die Aufzeichnung vertragen keinen Auflösungswechsel mittendrin. Vorher
 * darf man frei drehen; gesendet wird in der Ausrichtung, in der man live geht.
 */
@Composable
private fun OrientationLock(locked: Boolean) {
    val activity = LocalView.current.context as? Activity ?: return
    DisposableEffect(locked) {
        if (locked) activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_LOCKED
        onDispose {
            if (locked) activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }
    }
}

private const val STATS_POLL_MS = 4_000L
private val SIDE_CHAT_MIN_DP = 560.dp
private val SIDE_CHAT_WIDTH = 340.dp
private const val PORTRAIT_CHAT_FRACTION = 0.42f
private const val CHAT_ALPHA = 0.94f
internal const val SHEET_NONE = 0
internal const val SHEET_QUALITY = 1
internal const val SHEET_STATS = 2
