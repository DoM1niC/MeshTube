package eu.threedns.meshtube.ui.update

import android.content.Intent
import android.text.format.DateUtils
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AdminPanelSettings
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.InstallMobile
import androidx.compose.material.icons.filled.SystemUpdate
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearWavyProgressIndicator
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.WavyProgressIndicatorDefaults
import androidx.compose.material3.toShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.currentStateAsState
import eu.threedns.meshtube.R
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.update.UpdateError
import eu.threedns.meshtube.update.UpdateInfo
import eu.threedns.meshtube.update.UpdateRules
import eu.threedns.meshtube.update.UpdateState
import eu.threedns.meshtube.update.text
import eu.threedns.meshtube.util.bestEffort

/**
 * Hinweis oben auf der Startseite, solange ein Update ansteht – „Später“ setzt ihn für 6 Stunden aus
 * ([UpdateRules.SNOOZE_MS]). Anders signierte Versionen (eigener Build) erscheinen hier nicht, nur unter
 * Einstellungen > Hilfe.
 */
@Composable
fun UpdateBanner(modifier: Modifier = Modifier) {
    val updater = LocalContainer.current.updater
    if (!updater.enabled) return
    val state by updater.state.collectAsStateWithLifecycle()
    val prefs by updater.prefs.collectAsStateWithLifecycle()
    val needsPermission by updater.needsPermission.collectAsStateWithLifecycle()
    val info = state.info
    val busy = state is UpdateState.Downloading || state is UpdateState.Installing
    val foreign = (state as? UpdateState.Failed)?.error == UpdateError.SIGNATURE
    val show = info != null && !foreign && (busy || !UpdateRules.isSnoozed(System.currentTimeMillis(), prefs.snoozedUntil))
    // Beim Ausblenden den letzten Inhalt stehen lassen, sonst schrumpft eine leere Fläche.
    var shown by remember { mutableStateOf(state) }
    if (show) shown = state
    AnimatedVisibility(show, modifier, enter = fadeIn() + expandVertically(), exit = fadeOut() + shrinkVertically()) {
        UpdateCard(
            shown,
            needsPermission,
            Modifier.padding(start = 12.dp, end = 12.dp, top = 4.dp, bottom = 8.dp),
            onLater = updater::snooze,
        )
    }
}

/**
 * Hinweis bei jedem Öffnen, solange ein Update ansteht und es nicht mit „Später“ ausgesetzt ist: „Aktualisieren“ startet
 * es gleich (den Fortschritt zeigt dann die Karte auf der Startseite), „Später“ setzt Hinweis und Karte für 6 Stunden aus,
 * Wegtippen nur bis zum nächsten Öffnen.
 */
@Composable
fun UpdatePrompt() {
    val updater = LocalContainer.current.updater
    if (!updater.enabled) return
    val state by updater.state.collectAsStateWithLifecycle()
    val prefs by updater.prefs.collectAsStateWithLifecycle()
    val prompt by updater.promptOnOpen.collectAsStateWithLifecycle()
    // Erst wenn die Startseite wirklich vorn steht: Beim Zurückwischen aus einem Video ist sie schon zu sehen, aber nur
    // STARTED (RESUMED erst nach dem Übergang). Ein Dialog mitten in der Geste blitzte auf und verschwand gleich wieder.
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val info = state.info ?: return
    val ready = state is UpdateState.Ready
    if (!lifecycle.isAtLeast(Lifecycle.State.RESUMED)) return
    if (!prompt || !(ready || state is UpdateState.Available) || UpdateRules.isSnoozed(System.currentTimeMillis(), prefs.snoozedUntil)) return
    AlertDialog(
        onDismissRequest = updater::promptHandled,
        icon = { Icon(Icons.Filled.SystemUpdate, null) },
        title = { Text(stringResource(R.string.update_available_title, info.versionName)) },
        text = { Text(if (ready) stringResource(R.string.update_ready_text) else details(info)) },
        confirmButton = {
            TextButton(onClick = {
                updater.promptHandled()
                updater.startUpdate()
            }) { Text(stringResource(if (ready) R.string.update_action_install else R.string.update_action_update)) }
        },
        dismissButton = { TextButton(onClick = updater::snooze) { Text(stringResource(R.string.update_action_later_hours)) } },
    )
}

/**
 * Karte zu einem anstehenden Update: verfügbar, lädt (wellige M3-Expressive-Leiste), fehlende
 * Erlaubnis, bereit, wartet auf Androids Bestätigung, fehlgeschlagen. [onLater] blendet sie aus.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun UpdateCard(state: UpdateState, needsPermission: Boolean, modifier: Modifier = Modifier, onLater: (() -> Unit)? = null) {
    val info = state.info ?: return
    val updater = LocalContainer.current.updater
    val context = LocalContext.current
    // Zurück aus den Android-Einstellungen: mit Erlaubnis geht es gleich weiter.
    LifecycleResumeEffect(needsPermission) {
        updater.onResumed()
        onPauseOrDispose { }
    }
    val downloading = state as? UpdateState.Downloading
    val failed = state as? UpdateState.Failed
    val busy = downloading != null || state is UpdateState.Installing
    val permission = needsPermission && !busy
    val title = when {
        permission -> stringResource(R.string.update_permission_title)
        downloading != null -> stringResource(R.string.update_downloading_title, info.versionName)
        state is UpdateState.Ready -> stringResource(R.string.update_ready_title, info.versionName)
        state is UpdateState.Installing -> stringResource(R.string.update_installing_title, info.versionName)
        failed != null && failed.error == UpdateError.SIGNATURE -> stringResource(R.string.update_version_available, info.versionName)
        failed != null -> stringResource(R.string.update_failed_title)
        else -> stringResource(R.string.update_available_title, info.versionName)
    }
    val text = when {
        permission -> stringResource(R.string.update_permission_text)
        downloading != null -> null
        state is UpdateState.Ready -> stringResource(R.string.update_ready_text)
        state is UpdateState.Installing -> stringResource(R.string.update_installing_text)
        failed != null -> stringResource(failed.error.text)
        else -> details(info)
    }
    val icon = when {
        failed != null -> Icons.Filled.ErrorOutline
        permission -> Icons.Filled.AdminPanelSettings
        downloading != null -> Icons.Filled.Download
        state is UpdateState.Installing || state is UpdateState.Ready -> Icons.Filled.InstallMobile
        else -> Icons.Filled.SystemUpdate
    }
    Surface(shape = RoundedCornerShape(28.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = modifier.fillMaxWidth()) {
        Column(
            Modifier
                .animateContentSize()
                .padding(start = 16.dp, end = 12.dp, top = 16.dp, bottom = 8.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Badge(icon, spinning = busy, error = failed != null)
                Spacer(Modifier.width(14.dp))
                Column(Modifier.weight(1f).padding(end = 4.dp)) {
                    Text(title, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
                    if (text != null) Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            if (downloading != null) DownloadProgress(downloading)
            if (state is UpdateState.Installing) {
                Spacer(Modifier.height(14.dp))
                LinearWavyProgressIndicator(Modifier.fillMaxWidth().padding(end = 4.dp), color = MaterialTheme.colorScheme.primary)
            }
            Row(
                Modifier.fillMaxWidth().padding(top = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                when {
                    downloading != null -> TextButton(onClick = updater::cancelDownload) { Text(stringResource(R.string.update_action_cancel)) }
                    state is UpdateState.Installing -> Button(onClick = { updater.confirm(context) }, shapes = ButtonDefaults.shapes()) {
                        Text(stringResource(R.string.update_action_confirm))
                    }
                    else -> {
                        if (onLater != null) TextButton(onClick = onLater) { Text(stringResource(R.string.update_action_later)) }
                        val (label, action) = when {
                            permission -> R.string.update_action_settings to { bestEffort { context.startActivity(updater.permissionIntent()) }; Unit }
                            failed?.error == UpdateError.SIGNATURE -> R.string.update_action_download_page to {
                                bestEffort { context.startActivity(Intent(Intent.ACTION_VIEW, UpdateRules.releasePage(updater.updateUrl).toUri())) }
                                Unit
                            }
                            state is UpdateState.Ready -> R.string.update_action_install to updater::startUpdate
                            failed != null -> R.string.update_action_retry to updater::startUpdate
                            else -> R.string.update_action_update to updater::startUpdate
                        }
                        Button(onClick = action, shapes = ButtonDefaults.shapes()) { Text(stringResource(label)) }
                    }
                }
            }
        }
    }
}

/** Zeile „Nach Updates suchen“: Stand der letzten Prüfung. */
@Composable
fun updateStatusText(state: UpdateState, lastCheck: Long): String = when (state) {
    UpdateState.Checking -> stringResource(R.string.update_checking)
    UpdateState.UpToDate -> stringResource(R.string.update_up_to_date, relativeTime(lastCheck))
    UpdateState.Idle ->
        if (lastCheck > 0) stringResource(R.string.update_last_checked, relativeTime(lastCheck)) else stringResource(R.string.update_never_checked)
    is UpdateState.Failed -> state.info?.let { stringResource(R.string.update_version_available, it.versionName) } ?: stringResource(state.error.text)
    else -> stringResource(R.string.update_version_available, state.info?.versionName.orEmpty())
}

/** Größe und Alter der neuen Version: „8,3 MB · gebaut vor 3 Stunden“. */
@Composable
private fun details(info: UpdateInfo): String {
    val size = Format.bytes(info.size)
    val built = info.dateMillis ?: return size
    return stringResource(R.string.update_available_details, size, relativeTime(built))
}

@Composable
private fun relativeTime(time: Long): String {
    val now = System.currentTimeMillis()
    if (now - time in 0 until DateUtils.MINUTE_IN_MILLIS) return stringResource(R.string.update_just_now)
    // Steht mitten im Satz: „vor 3 Stunden“ statt „Vor 3 Stunden“.
    return DateUtils.getRelativeTimeSpanString(time, now, DateUtils.MINUTE_IN_MILLIS).toString().replaceFirstChar { it.lowercase() }
}

/** Fortschritt beim Laden: wellige Leiste, darunter „3,7 MB von 8,3 MB“ und Prozent. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun DownloadProgress(state: UpdateState.Downloading) {
    // Sprünge weich nachziehen; die Welle läuft dabei weiter.
    val progress by animateFloatAsState(state.progress, WavyProgressIndicatorDefaults.ProgressAnimationSpec, label = "update")
    Spacer(Modifier.height(14.dp))
    LinearWavyProgressIndicator(progress = { progress }, modifier = Modifier.fillMaxWidth().padding(end = 4.dp), color = MaterialTheme.colorScheme.primary)
    Row(Modifier.fillMaxWidth().padding(top = 6.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(
            stringResource(R.string.update_downloading_progress, Format.bytes(state.bytes), Format.bytes(state.info.size)),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.weight(1f),
        )
        Text(
            stringResource(R.string.update_percent, (state.progress * 100).toInt()),
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.primary,
        )
    }
}

/** Symbol in einer Keks-Form (M3 Expressive); dreht sich langsam, solange etwas läuft. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun Badge(icon: ImageVector, spinning: Boolean, error: Boolean) {
    val shape = MaterialShapes.Cookie9Sided.toShape()
    val container = if (error) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.primary
    val content = if (error) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onPrimary
    val rotation = if (spinning) {
        val transition = rememberInfiniteTransition(label = "badge")
        transition.animateFloat(0f, 360f, infiniteRepeatable(tween(8_000, easing = LinearEasing)), label = "rotation").value
    } else {
        0f
    }
    Box(Modifier.size(44.dp), contentAlignment = Alignment.Center) {
        Box(
            Modifier
                .size(44.dp)
                .graphicsLayer { rotationZ = rotation }
                .clip(shape)
                .background(container),
        )
        Icon(icon, null, tint = content, modifier = Modifier.size(24.dp))
    }
}
