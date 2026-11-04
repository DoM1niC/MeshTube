package eu.threedns.meshtube.ui.studio.live

import android.content.pm.PackageManager
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.PrimaryTabRow
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.currentStateAsState
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.R
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.live.LiveChatPanel
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.settings.ConfirmDialog
import eu.threedns.meshtube.ui.studio.channels.StudioSignInBox
import kotlinx.coroutines.delay

/** Takt der Live-Statistik wie im Web (3 s); offline genügt seltener – nur, um den Start des Streams zu bemerken. */
private const val STATS_LIVE_MS = 3_000L
private const val STATS_OFFLINE_MS = 10_000L

/** Ingest-Messung (5 s): Jeder Abruf zieht serverseitig einen Messpunkt – deshalb nur, solange gesendet wird. */
private const val HEALTH_MS = 5_000L

/** Zustand der Weiterleitungen (Multistreaming) – nur, solange gesendet wird; offline ändert er sich nicht. */
private const val DESTINATIONS_MS = 5_000L

/** Mit-Streamer und Sperren neu laden (eine Zusage kommt von einem anderen Gerät, ein Bann aus dem Chat). */
private const val COLLABS_MS = 15_000L

private val WIDE_DP = 840.dp
private val SIDE_CHAT_DP = 600.dp
private val SIDE_CHAT_WIDTH = 360.dp

/** Reiter der schmalen Darstellung. */
private val TABS = listOf(R.string.studio_live_tab_overview, R.string.studio_live_tab_settings, R.string.studio_live_tab_chat)

/**
 * Live-Dashboard eines Kanals. Breit (Tablet, Querformat, Fernseher): alle Abschnitte in einer Spalte, der Chat mit
 * Moderation daneben. Schmal: drei Reiter – Übersicht (Status, Live gehen, Qualität, Zugangsdaten), Einstellungen
 * (Details, Zugriff, Chat, Moderatoren, Mit-Streamer) und Chat. „Zurück“ fragt nach, solange etwas ungespeichert ist.
 */
@Composable
internal fun LiveDashboardScreen(channelId: String) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val user by container.account.user.collectAsStateWithLifecycle()
    val config by container.account.config.collectAsStateWithLifecycle()
    val vm = viewModel { LiveDashboardViewModel(container, channelId) }
    val snackbar = remember { SnackbarHostState() }
    var confirmLeave by remember { mutableStateOf(false) }

    LaunchedEffect(vm) { vm.messages.collect { snackbar.showSnackbar(it) } }

    val leave: () -> Unit = { if (vm.dirty) confirmLeave = true else nav.back() }
    BackHandler(enabled = vm.dirty) { confirmLeave = true }

    val lifecycleOwner = LocalLifecycleOwner.current
    val lifecycleState by lifecycleOwner.lifecycle.currentStateAsState()
    val visible = lifecycleState.isAtLeast(Lifecycle.State.STARTED)
    val stream = vm.stream
    // Nur, wenn das Dashboard wirklich zu sehen ist – angemeldet, Livestreaming an, Stand geladen.
    val usable = user != null && config?.livestreaming != false
    val loaded = stream != null && usable
    val live = stream?.isLive == true

    // Abfragen im Takt nur, solange der Bildschirm zu sehen ist (wie pollWhileVisible im Web); zurück im Vordergrund
    // sofort frisch, statt erst nach dem nächsten Takt.
    LaunchedEffect(visible, loaded, live) {
        if (!visible || !loaded) return@LaunchedEffect
        while (true) {
            vm.pollStats()
            delay(if (live) STATS_LIVE_MS else STATS_OFFLINE_MS)
        }
    }
    LaunchedEffect(visible, loaded, live) {
        if (!visible || !loaded) return@LaunchedEffect
        // Offline einmal, damit „sendet gerade niemand“ stimmt; danach nur noch, solange gesendet wird.
        vm.pollHealth()
        if (!live) return@LaunchedEffect
        while (true) {
            delay(HEALTH_MS)
            vm.pollHealth()
        }
    }
    LaunchedEffect(visible, loaded, live) {
        if (!visible || !loaded) return@LaunchedEffect
        // Einmal auch offline (Liste zum Bearbeiten), im Takt nur während des Sendens.
        vm.refreshDestinations()
        if (!live) return@LaunchedEffect
        while (true) {
            delay(DESTINATIONS_MS)
            vm.refreshDestinations()
        }
    }
    LaunchedEffect(visible, loaded) {
        if (!visible || !loaded) return@LaunchedEffect
        while (true) {
            delay(COLLABS_MS)
            vm.refreshCollaborators()
            // Sperren entstehen auch im Chat daneben (Langdruck → Bann) – mitziehen, damit „Aufheben“ sie kennt.
            vm.refreshModeration()
        }
    }

    // Chat nur verbunden, solange der Bildschirm sichtbar ist (wie auf der Live-Seite).
    val chat = vm.chat
    DisposableEffect(chat, lifecycleOwner, usable) {
        if (chat == null || !usable) return@DisposableEffect onDispose { }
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

    Scaffold(
        topBar = {
            TopAppBar(
                navigationIcon = { IconButton(onClick = leave) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back)) } },
                title = {
                    Column {
                        Text(stringResource(R.string.studio_live), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        vm.channel?.let { channel ->
                            Text(
                                channel.name,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                },
                actions = { if (loaded && vm.dirty) SaveButton(vm, Modifier.padding(end = 8.dp)) },
            )
        },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        Box(Modifier.padding(padding).consumeWindowInsets(padding).fillMaxSize()) {
            val loadError = vm.loadError
            when {
                user == null -> StudioSignInBox()
                config?.livestreaming == false -> LivestreamingDisabledBox()
                stream == null && loadError != null -> ErrorBox(loadError, onRetry = vm::load)
                stream == null -> LoadingBox()
                else -> DashboardLayout(vm, visible)
            }
        }
    }

    if (confirmLeave) {
        ConfirmDialog(
            title = stringResource(R.string.studio_live_discard_title),
            text = stringResource(R.string.studio_live_discard_text),
            confirm = stringResource(R.string.studio_live_discard_confirm),
            onConfirm = { nav.back() },
            onDismiss = { confirmLeave = false },
        )
    }
}

@Composable
private fun DashboardLayout(vm: LiveDashboardViewModel, visible: Boolean) {
    val container = LocalContainer.current
    val context = LocalContext.current
    // Live gehen vom Gerät braucht eine Kamera – und nicht am Fernseher (dort gibt es weder Vorschau noch Halter).
    val canBroadcast = remember(context) { !container.isTv && context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY) }
    // Fenstergröße statt Configuration: stimmt auch im geteilten Bildschirm und in freien Fenstern.
    val window = LocalWindowInfo.current.containerSize
    val widthDp = with(LocalDensity.current) { window.width.toDp() }
    val wide = container.isTv || widthDp >= WIDE_DP || (window.width > window.height && widthDp >= SIDE_CHAT_DP)
    val chat = vm.chat

    if (wide) {
        Row(Modifier.fillMaxSize()) {
            DashboardColumn(Modifier.weight(1f).fillMaxHeight()) {
                OverviewSections(vm, visible, canBroadcast)
                SettingsSections(vm)
            }
            if (chat != null) {
                VerticalDivider()
                LiveChatPanel(chat, Modifier.width(SIDE_CHAT_WIDTH).fillMaxHeight().imePadding())
            }
        }
    } else {
        var tab by rememberSaveable { mutableIntStateOf(0) }
        Column(Modifier.fillMaxSize()) {
            PrimaryTabRow(selectedTabIndex = tab) {
                TABS.forEachIndexed { index, label ->
                    Tab(
                        selected = tab == index,
                        onClick = { tab = index },
                        text = { Text(stringResource(label), maxLines = 1) },
                        selectedContentColor = MaterialTheme.colorScheme.primary,
                        unselectedContentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            when (tab) {
                0 -> DashboardColumn(Modifier.weight(1f)) { OverviewSections(vm, visible, canBroadcast) }
                1 -> DashboardColumn(Modifier.weight(1f)) { SettingsSections(vm) }
                else -> if (chat != null) {
                    LiveChatPanel(chat, Modifier.weight(1f).fillMaxWidth().imePadding())
                } else {
                    LoadingBox(Modifier.weight(1f))
                }
            }
        }
    }
}

/** Scrollbare Spalte der Abschnitte: über der Tastatur, auf großen Bildschirmen mittig in Lesebreite. */
@Composable
private fun DashboardColumn(modifier: Modifier, content: @Composable ColumnScope.() -> Unit) {
    Box(modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()), contentAlignment = Alignment.TopCenter) {
        Column(
            Modifier.widthIn(max = 760.dp).fillMaxWidth().padding(PaddingValues(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 32.dp)),
            verticalArrangement = Arrangement.spacedBy(16.dp),
            content = content,
        )
    }
}

/** Kopf, Status, Live gehen, Übertragungsqualität, Zugangsdaten, Multistreaming. */
@Composable
private fun ColumnScope.OverviewSections(vm: LiveDashboardViewModel, visible: Boolean, canBroadcast: Boolean) {
    val stream = vm.stream ?: return
    DashboardHeader(vm, stream)
    if (!stream.canStream) NoticeCard(stringResource(R.string.studio_live_not_allowed), icon = Icons.Outlined.Info)
    StatusSection(vm, stream, visible)
    if (canBroadcast) GoLiveSection(vm, stream)
    HealthSection(vm)
    CredentialsSection(vm, stream)
    RestreamSection(vm)
}

/** Stream-Details und Zugriff (ein Formular mit „Speichern“), danach die sofort wirkenden Abschnitte. */
@Composable
private fun ColumnScope.SettingsSections(vm: LiveDashboardViewModel) {
    val stream = vm.stream ?: return
    DetailsSection(vm)
    AccessSection(vm, stream)
    SaveButton(vm, Modifier.fillMaxWidth().padding(top = 0.dp))
    HorizontalDivider(Modifier.padding(vertical = 4.dp))
    ChatSettingsSection(vm, stream)
    ModeratorsSection(vm)
    CoStreamersSection(vm)
}

/** Speichern der Stream-Details; aktiv nur mit gültigen, ungespeicherten Änderungen. */
@Composable
internal fun SaveButton(vm: LiveDashboardViewModel, modifier: Modifier = Modifier) {
    Button(onClick = vm::save, enabled = vm.canSave, modifier = modifier, shapes = ButtonDefaults.shapes()) {
        if (vm.saving) {
            LoadingIndicator(Modifier.size(20.dp), color = MaterialTheme.colorScheme.onPrimary)
        } else {
            Text(stringResource(R.string.common_save))
        }
    }
}
