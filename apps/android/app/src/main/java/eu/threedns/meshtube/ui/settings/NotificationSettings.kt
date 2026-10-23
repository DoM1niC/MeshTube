package eu.threedns.meshtube.ui.settings

import android.content.Intent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Comment
import androidx.compose.material.icons.automirrored.outlined.Login
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.AlternateEmail
import androidx.compose.material.icons.outlined.Apps
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material.icons.outlined.NotificationsActive
import androidx.compose.material.icons.outlined.NotificationsOff
import androidx.compose.material.icons.outlined.Sensors
import androidx.compose.material.icons.outlined.SwapHoriz
import androidx.compose.material.icons.outlined.VideoLibrary
import androidx.compose.material.icons.outlined.Videocam
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.NotificationPrefs
import eu.threedns.meshtube.push.NotificationPermission
import eu.threedns.meshtube.push.PushManager
import eu.threedns.meshtube.push.PushRoute
import eu.threedns.meshtube.push.rememberNotificationPermissionRequest
import eu.threedns.meshtube.ui.components.SettingsGroup
import eu.threedns.meshtube.ui.components.SettingsItem
import eu.threedns.meshtube.ui.components.SettingsNote
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Login
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Ein UnifiedPush-Verteiler (etwa ntfy): Paketname und Name der App. */
private data class DistributorInfo(val pkg: String, val label: String)

/**
 * Benachrichtigungen: Push an/aus mit dem Stand der Einrichtung (wie MeshUp), die Arten am Server (gelten für alle
 * Geräte des Kontos) und der Weg zu den Kanälen in Android.
 */
@Composable
internal fun NotificationsPage(snackbar: SnackbarHostState) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val settings by container.settings.settings.collectAsStateWithLifecycle()
    val user by container.account.user.collectAsStateWithLifecycle()
    val pushState by container.push.state.collectAsStateWithLifecycle()
    val askPermission = rememberNotificationPermissionRequest()
    // Erlaubnis und Kanäle kann man in Android ändern; beim Zurückkommen neu einlesen.
    var resumed by remember { mutableIntStateOf(0) }
    LifecycleResumeEffect(Unit) {
        resumed++
        onPauseOrDispose { }
    }
    val allowed = remember(resumed) { NotificationPermission.enabled(context) }

    SettingsGroup {
        SwitchRow(
            Icons.Outlined.NotificationsActive,
            stringResource(R.string.settings_push),
            stringResource(R.string.settings_push_summary),
            settings.push,
        ) { on ->
            scope.launch { container.settings.setPush(on) }
            if (on) askPermission { resumed++ }
        }
        if (settings.push) PushStatusRows(pushState)
        if (!allowed) {
            ClickRow(
                Icons.Outlined.NotificationsOff,
                stringResource(R.string.settings_notifications_blocked),
                stringResource(R.string.settings_notifications_blocked_summary),
                titleColor = MaterialTheme.colorScheme.error,
            ) {
                if (NotificationPermission.needsRequest(context)) {
                    askPermission { resumed++ }
                } else {
                    runCatching { context.startActivity(NotificationPermission.settingsIntent(context)) }
                }
            }
        }
    }

    if (user != null) {
        ServerPrefsGroup(snackbar)
    } else {
        SettingsGroup {
            ClickRow(Icons.AutoMirrored.Outlined.Login, stringResource(R.string.common_sign_in), stringResource(R.string.settings_push_signed_out)) {
                nav.open(Login())
            }
        }
    }

    SettingsGroup {
        ClickRow(
            Icons.AutoMirrored.Outlined.OpenInNew,
            stringResource(R.string.settings_notification_channels),
            stringResource(R.string.settings_notification_channels_summary),
        ) { runCatching { context.startActivity(NotificationPermission.settingsIntent(context)) } }
    }
}

/**
 * Stand der Push-Einrichtung unter dem Schalter: aktiv über ntfy bzw. FCM, Verteiler wählen, keiner installiert
 * (ntfy-Hinweis mit Link), fehlgeschlagen (Tippen = erneut versuchen).
 */
@Composable
private fun PushStatusRows(state: PushManager.State) {
    val container = LocalContainer.current
    val context = LocalContext.current
    val push = container.push
    var choose by remember { mutableStateOf(false) }
    // Verteiler und ihre Namen kommen aus dem PackageManager: im Hintergrund, neu je Stand.
    val current by produceState<DistributorInfo?>(null, state) {
        value = withContext(Dispatchers.IO) { push.currentDistributor()?.let { DistributorInfo(it, push.distributorLabel(it)) } }
    }
    val all by produceState(emptyList<DistributorInfo>(), state) {
        value = withContext(Dispatchers.IO) { push.distributors().map { DistributorInfo(it, push.distributorLabel(it)) } }
    }
    val fcm = state.via == PushRoute.Via.FCM
    when (state.status) {
        PushManager.Status.ACTIVE -> {
            val text = if (fcm) stringResource(R.string.settings_push_active_fcm) else stringResource(R.string.settings_push_active, current?.label ?: "UnifiedPush")
            SettingsNote(text, MaterialTheme.colorScheme.primary)
            if (!fcm && all.size > 1) {
                ClickRow(Icons.Outlined.SwapHoriz, stringResource(R.string.settings_push_change), current?.label) { choose = true }
            }
        }
        PushManager.Status.REGISTERING, PushManager.Status.OFF -> SettingsNote(stringResource(R.string.settings_push_registering))
        PushManager.Status.SIGNED_OUT -> SettingsNote(stringResource(R.string.settings_push_signed_out))
        PushManager.Status.FAILED -> ClickRow(
            Icons.Outlined.ErrorOutline,
            stringResource(if (fcm) R.string.settings_push_failed_fcm else R.string.settings_push_failed),
            listOfNotNull(state.error, stringResource(R.string.settings_push_retry)).joinToString("\n"),
            titleColor = MaterialTheme.colorScheme.error,
        ) { push.retry() }
        PushManager.Status.CHOOSE_DISTRIBUTOR -> ClickRow(Icons.Outlined.Apps, stringResource(R.string.settings_push_choose), stringResource(R.string.settings_push_choose_summary)) {
            choose = true
        }
        PushManager.Status.NO_DISTRIBUTOR -> {
            SettingsNote(stringResource(R.string.settings_push_no_app))
            ClickRow(Icons.Outlined.Download, stringResource(R.string.settings_push_install), stringResource(R.string.settings_push_install_summary)) {
                val market = Intent(Intent.ACTION_VIEW, "market://details?id=${PushManager.NTFY_PACKAGE}".toUri())
                runCatching { context.startActivity(market) }.onFailure {
                    runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, "https://f-droid.org/packages/${PushManager.NTFY_PACKAGE}/".toUri())) }
                }
            }
        }
    }
    if (choose) {
        AlertDialog(
            onDismissRequest = { choose = false },
            title = { Text(stringResource(R.string.settings_push_choose)) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    all.forEach { option ->
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .clickable {
                                    push.choose(option.pkg)
                                    choose = false
                                }
                                .padding(vertical = 12.dp, horizontal = 4.dp),
                        ) { Text(option.label) }
                    }
                }
            },
            confirmButton = { TextButton(onClick = { choose = false }) { Text(stringResource(R.string.common_cancel)) } },
        )
    }
}

/**
 * Arten am Server (`/notifications/prefs`): gelten für Glocke UND Push auf allen Geräten. Optimistisch umgeschaltet;
 * schlägt das Speichern fehl, springt der Schalter zurück. Alte Server ohne diesen Endpunkt: Gruppe fehlt.
 */
@Composable
private fun ServerPrefsGroup(snackbar: SnackbarHostState) {
    val container = LocalContainer.current
    val scope = rememberCoroutineScope()
    var prefs by remember { mutableStateOf<NotificationPrefs?>(null) }
    var failed by remember { mutableStateOf<Throwable?>(null) }
    var unsupported by remember { mutableStateOf(false) }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(attempt) {
        failed = null
        runCatching { container.api.notificationPrefs() }
            .onSuccess { prefs = it }
            .onFailure { e -> if (e is ApiException && e.isNotFound) unsupported = true else failed = e }
    }
    if (unsupported) return

    fun save(next: NotificationPrefs) {
        val before = prefs
        prefs = next
        scope.launch {
            runCatching { container.api.setNotificationPrefs(next) }
                .onSuccess { prefs = it }
                .onFailure {
                    prefs = before
                    snackbar.showSnackbar(errorMessage(it))
                }
        }
    }

    SettingsGroup(stringResource(R.string.settings_notify_kinds), footer = stringResource(R.string.settings_notify_kinds_hint)) {
        val p = prefs
        val error = failed
        when {
            p != null -> {
                SwitchRow(Icons.Outlined.VideoLibrary, stringResource(R.string.settings_pref_new_video), stringResource(R.string.settings_pref_new_video_hint), p.newVideo) {
                    save(p.copy(newVideo = it))
                }
                SwitchRow(Icons.Outlined.Sensors, stringResource(R.string.settings_pref_live), stringResource(R.string.settings_pref_live_hint), p.live) {
                    save(p.copy(live = it))
                }
                SwitchRow(Icons.AutoMirrored.Outlined.Comment, stringResource(R.string.settings_pref_comments), stringResource(R.string.settings_pref_comments_hint), p.comments) {
                    save(p.copy(comments = it))
                }
                SwitchRow(Icons.Outlined.AlternateEmail, stringResource(R.string.settings_pref_mentions), stringResource(R.string.settings_pref_mentions_hint), p.mentions) {
                    save(p.copy(mentions = it))
                }
                SwitchRow(Icons.Outlined.Videocam, stringResource(R.string.settings_pref_vod_ready), stringResource(R.string.settings_pref_vod_ready_hint), p.vodReady) {
                    save(p.copy(vodReady = it))
                }
                SwitchRow(Icons.Outlined.Groups, stringResource(R.string.settings_pref_collab), stringResource(R.string.settings_pref_collab_hint), p.collab) {
                    save(p.copy(collab = it))
                }
            }
            error != null -> ClickRow(Icons.Outlined.ErrorOutline, stringResource(R.string.settings_load_failed), errorMessage(error)) { attempt++ }
            else -> SettingsItem {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    LoadingIndicator(Modifier.padding(end = 12.dp))
                    Text(stringResource(R.string.settings_loading), style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
    }
}
