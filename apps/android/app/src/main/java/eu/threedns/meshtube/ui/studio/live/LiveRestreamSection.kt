package eu.threedns.meshtube.ui.studio.live

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.CellTower
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import eu.threedns.meshtube.R
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.settings.ConfirmDialog
import eu.threedns.meshtube.ui.studio.channels.Pill
import eu.threedns.meshtube.ui.studio.videos.EditorSection
import eu.threedns.meshtube.ui.studio.videos.FieldHint
import eu.threedns.meshtube.ui.theme.MeshTubeTheme

/*
 * Multistreaming im Live-Dashboard (wie der Abschnitt im Web-Dashboard): MediaMTX leitet den eigenen Stream OHNE
 * Umkodierung an weitere Plattformen weiter. Ziele anlegen (mit Vorlagen), ein- und ausschalten, bearbeiten, löschen;
 * der Zustand je Ziel kommt vom Server (nachgeladen, solange gesendet wird).
 */

/** Höchstlänge des Namens (wie `createLiveDestinationSchema`). */
private const val NAME_MAX = 60
private const val URL_MAX = 500
private const val KEY_MAX = 500

/** Erlaubte Ziel-Schemata (wie `liveDestinationUrlSchema`); den Rest prüft der Server und meldet ihn übersetzt. */
private val URL_PATTERN = Regex("^(rtmps?|srt|whips?)://\\S+", RegexOption.IGNORE_CASE)

/** Vorlage: Plattformname (Eigenname, nicht übersetzt) und Ingest-Adresse; null = „Eigener Server“. */
private class DestinationTemplate(val name: String?, val url: String)

private val TEMPLATES = listOf(
    DestinationTemplate("YouTube", "rtmp://a.rtmp.youtube.com/live2"),
    DestinationTemplate("Twitch", "rtmp://live.twitch.tv/app"),
    DestinationTemplate("Kick", "rtmps://fa723fc1b171.global-contribute.live-video.net/app"),
    DestinationTemplate("Facebook", "rtmps://live-api-s.facebook.com:443/rtmp"),
    DestinationTemplate(null, ""),
)

/** Abschnitt „Multistreaming“: Liste der Ziele, Hinweise, „Ziel hinzufügen“. Unsichtbar, solange der Server ihn nicht kennt. */
@Composable
internal fun RestreamSection(vm: LiveDashboardViewModel) {
    if (vm.destinationsUnsupported) return
    val list = vm.destinations
    // null = neues Ziel anlegen; sonst das Ziel, das bearbeitet wird. Nur die ID merken – die Liste wird laufend ersetzt.
    var editing by remember { mutableStateOf<String?>(null) }
    var adding by rememberSaveable { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf<LiveDestination?>(null) }

    EditorSection(stringResource(R.string.studio_live_restream_title), icon = Icons.Outlined.CellTower, hint = stringResource(R.string.studio_live_restream_hint)) {
        when {
            list == null -> LoadingIndicator(Modifier.size(32.dp).align(Alignment.CenterHorizontally))
            !list.enabled -> NoticeCard(stringResource(R.string.studio_live_restream_disabled), icon = Icons.Outlined.Info)
            else -> {
                FieldHint(
                    stringResource(
                        if (list.audioConversion) R.string.studio_live_restream_codec_note_converting
                        else R.string.studio_live_restream_codec_note,
                    ),
                )
                if (list.items.isEmpty()) FieldHint(stringResource(R.string.studio_live_restream_none))
                list.items.forEach { destination ->
                    DestinationRow(
                        destination = destination,
                        busy = vm.destinationBusy == destination.id,
                        onToggle = { vm.toggleDestination(destination) },
                        onEdit = { editing = destination.id },
                        onDelete = { confirmDelete = destination },
                    )
                }
                val full = list.items.size >= list.max
                FilledTonalButton(onClick = { adding = true }, enabled = !full, shapes = ButtonDefaults.shapes()) {
                    Icon(Icons.Outlined.Add, null, Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(stringResource(R.string.studio_live_restream_add))
                }
                if (full) FieldHint(pluralStringResource(R.plurals.studio_live_restream_max, list.max, list.max))
            }
        }
    }

    if (adding) {
        DestinationDialog(vm, existing = null, onDismiss = { adding = false })
    }
    // Verschwindet das Ziel (anderswo gelöscht), schließt der Dialog von selbst.
    val edited = editing?.let { id -> list?.items?.firstOrNull { it.id == id } }
    if (edited != null) {
        key(edited.id) { DestinationDialog(vm, existing = edited, onDismiss = { editing = null }) }
    }
    confirmDelete?.let { destination ->
        ConfirmDialog(
            title = stringResource(R.string.studio_live_restream_delete_title),
            text = stringResource(R.string.studio_live_restream_delete_text, destination.name),
            confirm = stringResource(R.string.studio_live_restream_delete),
            onConfirm = { vm.deleteDestination(destination) },
            onDismiss = { confirmDelete = null },
            icon = Icons.Outlined.Delete,
        )
    }
}

/** Ein Ziel: Name, Adresse, Zustand (bei Fehler die Meldung darunter), Schalter, Bearbeiten, Löschen. */
@Composable
private fun DestinationRow(destination: LiveDestination, busy: Boolean, onToggle: () -> Unit, onEdit: () -> Unit, onDelete: () -> Unit) {
    val switchLabel = stringResource(R.string.studio_live_restream_switch, destination.name)
    Surface(shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(start = 14.dp, end = 6.dp, top = 10.dp, bottom = 6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(destination.name, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(
                        destination.url,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Spacer(Modifier.width(8.dp))
                Switch(
                    checked = destination.enabled,
                    onCheckedChange = { onToggle() },
                    enabled = !busy,
                    modifier = Modifier.semantics { contentDescription = switchLabel },
                )
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                FlowRow(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    StatePill(destination.state)
                    if (destination.audioConversion) Pill(stringResource(R.string.studio_live_restream_audio_converted))
                    if (!destination.hasKey) Pill(stringResource(R.string.studio_live_restream_no_key))
                }
                IconButton(onClick = onEdit, enabled = !busy) {
                    Icon(Icons.Outlined.Edit, stringResource(R.string.studio_live_restream_edit))
                }
                IconButton(onClick = onDelete, enabled = !busy) {
                    Icon(Icons.Outlined.Delete, stringResource(R.string.studio_live_restream_delete), tint = MaterialTheme.colorScheme.error)
                }
            }
            val error = destination.lastError?.takeIf { destination.state == "error" && it.isNotBlank() }
            if (error != null) {
                Text(
                    error,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(end = 8.dp, bottom = 4.dp),
                )
            }
        }
    }
}

/** Zustand als Pille: aus / wartet / sendet / Fehler / unbekannt. */
@Composable
private fun StatePill(state: String) {
    val scheme = MaterialTheme.colorScheme
    val label = when (state) {
        "forwarding" -> R.string.studio_live_restream_state_forwarding
        "idle" -> R.string.studio_live_restream_state_idle
        "error" -> R.string.studio_live_restream_state_error
        "offline" -> R.string.studio_live_restream_state_offline
        else -> R.string.studio_live_restream_state_unknown
    }
    when (state) {
        "forwarding" -> Pill(stringResource(label), container = MeshTubeTheme.colors.live, content = Color.White)
        "idle" -> Pill(stringResource(label), container = scheme.tertiaryContainer, content = scheme.onTertiaryContainer)
        "error" -> Pill(stringResource(label), container = scheme.errorContainer, content = scheme.onErrorContainer)
        else -> Pill(stringResource(label), container = scheme.surfaceContainerHighest, content = scheme.onSurfaceVariant)
    }
}

/**
 * Ziel anlegen ([existing] = null, mit Vorlagen) bzw. bearbeiten. Schlüssel: beim Bearbeiten heißt ein leeres Feld
 * „unverändert“, Entfernen ist ein eigener Knopf. Fehler des Servers (ungültige Adresse, Zugangsdaten in der URL …)
 * bleiben im Dialog stehen, statt in einer Snackbar dahinter zu verschwinden.
 */
@Composable
private fun DestinationDialog(vm: LiveDashboardViewModel, existing: LiveDestination?, onDismiss: () -> Unit) {
    var name by rememberSaveable { mutableStateOf(existing?.name.orEmpty()) }
    var url by rememberSaveable { mutableStateOf(existing?.url.orEmpty()) }
    var streamKey by rememberSaveable { mutableStateOf("") }
    var removeKey by rememberSaveable { mutableStateOf(false) }
    var showKey by rememberSaveable { mutableStateOf(false) }
    var template by rememberSaveable { mutableStateOf<Int?>(null) }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val customLabel = stringResource(R.string.studio_live_restream_custom)

    val urlValid = URL_PATTERN.matches(url.trim())
    val canSave = !saving && name.isNotBlank() && urlValid
    val save = {
        if (canSave) {
            saving = true
            error = null
            val done: (String?) -> Unit = { failure ->
                saving = false
                error = failure
                if (failure == null) onDismiss()
            }
            if (existing == null) {
                vm.addDestination(name, url, streamKey, done)
            } else {
                vm.updateDestination(existing.id, name, url, streamKey, removeKey, done)
            }
        }
    }

    AlertDialog(
        onDismissRequest = { if (!saving) onDismiss() },
        icon = { Icon(Icons.Outlined.CellTower, null) },
        title = { Text(stringResource(if (existing == null) R.string.studio_live_restream_add else R.string.studio_live_restream_edit_title)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (existing == null) {
                    Text(stringResource(R.string.studio_live_restream_template), style = MaterialTheme.typography.labelLarge)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        TEMPLATES.forEachIndexed { index, t ->
                            val label = t.name ?: customLabel
                            FilterChip(
                                selected = template == index,
                                onClick = {
                                    // Den Namen nur übernehmen, wenn er noch leer ist oder von einer Vorlage stammt.
                                    val previous = template?.let { TEMPLATES[it].name ?: customLabel }
                                    if (name.isBlank() || name == previous) name = if (t.name == null) "" else label
                                    url = t.url
                                    template = index
                                },
                                label = { Text(label) },
                                enabled = !saving,
                            )
                        }
                    }
                }
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it.take(NAME_MAX) },
                    modifier = Modifier.fillMaxWidth().tvDpadExit(),
                    singleLine = true,
                    enabled = !saving,
                    label = { Text(stringResource(R.string.studio_live_restream_name)) },
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next).tvSafe(),
                )
                val urlError = url.isNotBlank() && !urlValid
                OutlinedTextField(
                    value = url,
                    onValueChange = { url = it.take(URL_MAX) },
                    modifier = Modifier.fillMaxWidth().tvDpadExit(),
                    singleLine = true,
                    enabled = !saving,
                    label = { Text(stringResource(R.string.studio_live_restream_url)) },
                    isError = urlError,
                    supportingText = {
                        Text(stringResource(if (urlError) R.string.studio_live_restream_url_invalid else R.string.studio_live_restream_url_hint))
                    },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next, autoCorrectEnabled = false).tvSafe(),
                )
                if (existing?.hasKey == true && removeKey) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            stringResource(R.string.studio_live_restream_key_will_remove),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.error,
                            modifier = Modifier.weight(1f),
                        )
                        TextButton(onClick = { removeKey = false }, enabled = !saving) {
                            Text(stringResource(R.string.studio_live_restream_key_keep))
                        }
                    }
                } else {
                    OutlinedTextField(
                        value = streamKey,
                        onValueChange = { streamKey = it.take(KEY_MAX) },
                        modifier = Modifier.fillMaxWidth().tvDpadExit(),
                        singleLine = true,
                        enabled = !saving,
                        label = { Text(stringResource(if (existing?.hasKey == true) R.string.studio_live_restream_key_new else R.string.studio_live_restream_key)) },
                        supportingText = {
                            Text(stringResource(if (existing?.hasKey == true) R.string.studio_live_restream_key_unchanged else R.string.studio_live_restream_key_hint))
                        },
                        visualTransformation = if (showKey) VisualTransformation.None else PasswordVisualTransformation(),
                        trailingIcon = {
                            IconButton(onClick = { showKey = !showKey }) {
                                Icon(
                                    if (showKey) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility,
                                    stringResource(if (showKey) R.string.studio_live_hide else R.string.studio_live_show),
                                )
                            }
                        },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done, autoCorrectEnabled = false).tvSafe(),
                    )
                    if (existing?.hasKey == true) {
                        TextButton(
                            onClick = {
                                removeKey = true
                                streamKey = ""
                            },
                            enabled = !saving,
                        ) {
                            Text(stringResource(R.string.studio_live_restream_key_remove), color = MaterialTheme.colorScheme.error)
                        }
                    }
                }
                error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
            }
        },
        confirmButton = {
            TextButton(onClick = save, enabled = canSave) {
                if (saving) LoadingIndicator(Modifier.size(20.dp)) else Text(stringResource(R.string.common_save))
            }
        },
        dismissButton = { TextButton(onClick = onDismiss, enabled = !saving) { Text(stringResource(R.string.common_cancel)) } },
    )
}
