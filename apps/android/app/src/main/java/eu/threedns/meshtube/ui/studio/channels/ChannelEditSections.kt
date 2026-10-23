package eu.threedns.meshtube.ui.studio.channels

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.DeleteForever
import androidx.compose.material.icons.outlined.Event
import androidx.compose.material.icons.outlined.PersonAdd
import androidx.compose.material.icons.outlined.PersonRemove
import androidx.compose.material.icons.outlined.Public
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Sync
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicChannel
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.SettingsGroup
import eu.threedns.meshtube.ui.components.SettingsItem
import eu.threedns.meshtube.ui.components.SettingsNote
import eu.threedns.meshtube.ui.components.SettingsRow
import eu.threedns.meshtube.ui.components.SettingsSwitch
import eu.threedns.meshtube.ui.components.settingsItemSurface
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.settings.ConfirmDialog
import eu.threedns.meshtube.util.Strings
import java.text.DateFormat
import java.util.Date
import java.util.TimeZone

/*
 * Abschnitte des Kanal-Editors, die sofort wirken (kein „Speichern“ des Formulars nötig) – wie die Svelte-Komponenten
 * ChannelAudienceSection, AudiencePicker, ChannelEditors, ChannelSyncSection und die Blöcke Föderation/Übertragen.
 */

/** Sichtbarkeit des Kanals UND aller seiner Inhalte: (value, Titel, Hinweis). */
private val AUDIENCES = listOf(
    Triple("public", R.string.studio_channels_aud_public, R.string.studio_channels_aud_public_hint),
    Triple("registered", R.string.studio_channels_aud_registered, R.string.studio_channels_aud_registered_hint),
    Triple("private", R.string.studio_channels_aud_private, R.string.studio_channels_aud_private_hint),
    Triple("circle", R.string.studio_channels_aud_circle, R.string.studio_channels_aud_circle_hint),
)

@Composable
internal fun AudienceSection(vm: ChannelEditViewModel) {
    SettingsGroup(stringResource(R.string.studio_channels_audience)) {
        SettingsItem {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    stringResource(R.string.studio_channels_audience_intro),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f),
                )
                if (vm.audience != "public") {
                    Spacer(Modifier.width(8.dp))
                    Pill(
                        stringResource(R.string.studio_channels_aud_restricted),
                        container = MaterialTheme.colorScheme.errorContainer,
                        content = MaterialTheme.colorScheme.onErrorContainer,
                    )
                }
            }
        }
        AUDIENCES.forEach { (value, title, hint) ->
            Row(
                settingsItemSurface()
                    .selectable(selected = vm.audience == value, enabled = !vm.savingAudience, role = Role.RadioButton) { vm.changeAudience(value) }
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RadioButton(selected = vm.audience == value, onClick = null, enabled = !vm.savingAudience)
                Spacer(Modifier.width(16.dp))
                Column(Modifier.weight(1f)) {
                    Text(stringResource(title), style = MaterialTheme.typography.bodyLarge)
                    Text(stringResource(hint), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
        if (vm.audience == "circle") CirclePicker(vm)
    }
}

/** Nutzer-Kreis: suchen (Name/E-Mail) und hinzufügen, Liste mit Entfernen. */
@Composable
private fun CirclePicker(vm: ChannelEditViewModel) {
    val members = vm.members
    SettingsItem {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                stringResource(R.string.studio_channels_circle_title, members?.size ?: 0),
                style = MaterialTheme.typography.titleSmall,
            )
            OutlinedTextField(
                value = vm.memberQuery,
                onValueChange = vm::onMemberQuery,
                modifier = Modifier.fillMaxWidth().tvDpadExit(),
                singleLine = true,
                leadingIcon = { Icon(Icons.Outlined.Search, null) },
                trailingIcon = {
                    if (vm.memberQuery.isNotEmpty()) {
                        IconButton(onClick = { vm.onMemberQuery("") }) { Icon(Icons.Outlined.Close, stringResource(R.string.studio_channels_clear)) }
                    }
                },
                placeholder = { Text(stringResource(R.string.studio_channels_circle_search)) },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search, autoCorrectEnabled = false).tvSafe(),
            )
        }
    }
    vm.memberResults.forEach { user ->
        PersonRow(
            name = user.displayName,
            detail = user.email,
            avatarUrl = user.avatarUrl,
            onClick = { vm.addMember(user) },
            action = { IconButton(onClick = { vm.addMember(user) }) { Icon(Icons.Outlined.PersonAdd, stringResource(R.string.studio_channels_circle_add), tint = MaterialTheme.colorScheme.primary) } },
        )
    }
    when {
        members == null -> Unit
        members.isEmpty() -> SettingsNote(stringResource(R.string.studio_channels_circle_empty), indent = false)
        else -> members.forEach { user ->
            PersonRow(
                name = user.displayName,
                detail = user.email,
                avatarUrl = user.avatarUrl,
                action = {
                    TextButton(onClick = { vm.removeMember(user) }) {
                        Text(stringResource(R.string.studio_channels_remove), color = MaterialTheme.colorScheme.error)
                    }
                },
            )
        }
    }
}

/** Zeile mit Person (Bild, Name, Zusatz) und einer Aktion rechts. */
@Composable
internal fun PersonRow(
    name: String,
    detail: String?,
    avatarUrl: String?,
    onClick: (() -> Unit)? = null,
    action: @Composable () -> Unit,
) {
    Row(
        settingsItemSurface()
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ChannelAvatar(avatarUrl, name, 36.dp)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(name, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (!detail.isNullOrBlank()) {
                Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        action()
    }
}

/** Bearbeiter (nur Inhaber): per @handle hinzufügen, entfernen mit Rückfrage. */
@Composable
internal fun EditorsSection(vm: ChannelEditViewModel) {
    var confirm by remember { mutableStateOf<ChannelEditorEntry?>(null) }
    SettingsGroup(stringResource(R.string.studio_channels_editors), footer = stringResource(R.string.studio_channels_editors_hint)) {
        SettingsItem {
            HandleActionRow(
                value = vm.editorHandle,
                onValueChange = { vm.editorHandle = it },
                label = stringResource(R.string.studio_channels_editor_handle),
                button = stringResource(R.string.studio_channels_add),
                busy = vm.addingEditor,
                onSubmit = vm::addEditor,
            )
        }
        val editors = vm.editors
        when {
            editors == null -> Unit
            editors.isEmpty() -> SettingsNote(stringResource(R.string.studio_channels_editors_none), indent = false)
            else -> editors.forEach { editor ->
                PersonRow(
                    name = editor.displayName,
                    detail = if (editor.since > 0) stringResource(R.string.studio_channels_editor_since, Format.date(editor.since)) else null,
                    avatarUrl = editor.avatarUrl,
                    action = {
                        IconButton(onClick = { confirm = editor }) {
                            Icon(Icons.Outlined.PersonRemove, stringResource(R.string.studio_channels_remove), tint = MaterialTheme.colorScheme.error)
                        }
                    },
                )
            }
        }
    }
    confirm?.let { editor ->
        ConfirmDialog(
            title = stringResource(R.string.studio_channels_editor_remove_title),
            text = stringResource(R.string.studio_channels_editor_remove_text, editor.displayName),
            confirm = stringResource(R.string.studio_channels_remove),
            onConfirm = { vm.removeEditor(editor) },
            onDismiss = { confirm = null },
        )
    }
}

/** Eingabe „@handle“ mit Knopf daneben (Bearbeiter hinzufügen, Kanal übertragen, Mit-Streamer einladen). */
@Composable
internal fun HandleActionRow(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    button: String,
    busy: Boolean,
    danger: Boolean = false,
    onSubmit: () -> Unit,
) {
    val filled = value.isNotBlank()
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        OutlinedTextField(
            value = value,
            onValueChange = { onValueChange(it.take(64)) },
            modifier = Modifier.weight(1f).tvDpadExit(),
            enabled = !busy,
            singleLine = true,
            prefix = { Text("@") },
            label = { Text(label) },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii, imeAction = ImeAction.Done, autoCorrectEnabled = false).tvSafe(),
            keyboardActions = KeyboardActions(onDone = { if (filled) onSubmit() }),
        )
        Button(
            onClick = onSubmit,
            enabled = filled && !busy,
            shapes = ButtonDefaults.shapes(),
            colors = if (danger) {
                ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error, contentColor = MaterialTheme.colorScheme.onError)
            } else {
                ButtonDefaults.buttonColors()
            },
        ) {
            if (busy) LoadingIndicator(Modifier.size(20.dp), color = MaterialTheme.colorScheme.onPrimary) else Text(button)
        }
    }
}

/** Datum als UTC-Kalendertag – das Startdatum der Synchronisation ist UTC-Mitternacht (wie `T00:00:00Z` im Web). */
private fun utcDate(ms: Long): String =
    DateFormat.getDateInstance(DateFormat.MEDIUM, Strings.locale.value).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(ms))

/** Kanal-Synchronisation (nur Inhaber): Quelle in Intervallen nachziehen, mit Stand des letzten Laufs. */
@Composable
internal fun SyncSection(vm: ChannelEditViewModel) {
    if (!vm.syncLoaded) return
    val existing = vm.syncConfig
    var pickDate by remember { mutableStateOf(false) }
    var confirmRemove by remember { mutableStateOf(false) }
    val busy = vm.syncSaving
    SettingsGroup(stringResource(R.string.studio_channels_sync), footer = stringResource(R.string.studio_channels_sync_intro)) {
        if (existing != null) {
            SettingsItem {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (existing.enabled) {
                        Pill(stringResource(R.string.studio_channels_sync_active), container = MaterialTheme.colorScheme.tertiaryContainer, content = MaterialTheme.colorScheme.onTertiaryContainer)
                    } else {
                        Pill(stringResource(R.string.studio_channels_sync_paused), container = MaterialTheme.colorScheme.surfaceContainerHighest, content = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    val last = existing.lastSyncedAt?.let { Format.dateTime(it) } ?: stringResource(R.string.studio_channels_sync_never)
                    Text(stringResource(R.string.studio_channels_sync_last, last), style = MaterialTheme.typography.bodyMedium)
                    if (existing.lastVideosQueued > 0) {
                        Text(
                            pluralStringResource(R.plurals.studio_channels_sync_new_videos, existing.lastVideosQueued, existing.lastVideosQueued),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    existing.lastError?.takeIf { it.isNotBlank() }?.let {
                        Text(stringResource(R.string.studio_channels_sync_error, it), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
                    }
                }
            }
        }
        SettingsItem {
            OutlinedTextField(
                value = vm.syncUrl,
                onValueChange = { vm.syncUrl = it.trim() },
                modifier = Modifier.fillMaxWidth().tvDpadExit(),
                enabled = !busy,
                singleLine = true,
                label = { Text(stringResource(R.string.studio_channels_sync_url)) },
                placeholder = { Text(stringResource(R.string.studio_channels_import_url_placeholder), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                isError = vm.syncUrl.isNotBlank() && !vm.syncUrlValid,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next, autoCorrectEnabled = false).tvSafe(),
            )
        }
        SettingsSwitch(stringResource(R.string.studio_channels_sync_enabled), null, vm.syncEnabled, enabled = !busy) { vm.syncEnabled = it }
        SettingsSwitch(
            stringResource(R.string.studio_channels_sync_metadata),
            stringResource(R.string.studio_channels_sync_metadata_hint),
            vm.syncMetadata,
            enabled = !busy,
        ) { vm.syncMetadata = it }
        SettingsItem {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.studio_channels_sync_what), style = MaterialTheme.typography.labelLarge)
                ContentKindPicker(vm.syncKind, enabled = !busy) { vm.syncKind = it }
                Text(stringResource(R.string.studio_channels_sync_what_hint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        SettingsItem {
            OutlinedTextField(
                value = vm.syncInterval,
                onValueChange = { v -> vm.syncInterval = v.filter(Char::isDigit).take(5) },
                modifier = Modifier.fillMaxWidth().tvDpadExit(),
                enabled = !busy,
                singleLine = true,
                label = { Text(stringResource(R.string.studio_channels_sync_interval)) },
                supportingText = { Text(stringResource(R.string.studio_channels_sync_interval_hint)) },
                isError = !vm.syncIntervalValid,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Done).tvSafe(),
            )
        }
        SettingsRow(
            title = stringResource(R.string.studio_channels_sync_since),
            subtitle = vm.syncSince?.let { utcDate(it) } ?: stringResource(R.string.studio_channels_sync_since_none),
            icon = Icons.Outlined.Event,
            enabled = !busy,
            onClick = { pickDate = true },
            trailing = if (vm.syncSince != null) {
                { IconButton(onClick = { vm.syncSince = null }, enabled = !busy) { Icon(Icons.Outlined.Close, stringResource(R.string.studio_channels_clear)) } }
            } else {
                null
            },
        )
        SettingsSwitch(
            stringResource(R.string.studio_channels_sync_unlimited),
            stringResource(R.string.studio_channels_sync_limit),
            vm.syncUnlimited,
            enabled = !busy,
        ) { vm.syncUnlimited = it }
        if (!vm.syncUnlimited) {
            SettingsItem {
                OutlinedTextField(
                    value = vm.syncMax,
                    onValueChange = { v -> vm.syncMax = v.filter(Char::isDigit).take(5) },
                    modifier = Modifier.fillMaxWidth().tvDpadExit(),
                    enabled = !busy,
                    singleLine = true,
                    label = { Text(stringResource(R.string.studio_channels_sync_limit)) },
                    isError = !vm.syncMaxValid,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Done).tvSafe(),
                )
            }
        }
        SettingsItem {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(onClick = vm::saveSync, enabled = vm.canSaveSync && (existing == null || vm.syncDirty), shapes = ButtonDefaults.shapes()) {
                    if (busy) {
                        LoadingIndicator(Modifier.size(20.dp), color = MaterialTheme.colorScheme.onPrimary)
                    } else {
                        Text(stringResource(if (existing != null) R.string.common_save else R.string.studio_channels_sync_setup))
                    }
                }
                if (existing != null) {
                    OutlinedButton(onClick = vm::runSync, enabled = !vm.syncRunning, shapes = ButtonDefaults.shapes()) {
                        if (vm.syncRunning) {
                            LoadingIndicator(Modifier.size(20.dp))
                        } else {
                            Icon(Icons.Outlined.Sync, null, Modifier.size(18.dp))
                            Spacer(Modifier.width(8.dp))
                            Text(stringResource(R.string.studio_channels_sync_now))
                        }
                    }
                    TextButton(onClick = { confirmRemove = true }) {
                        Text(stringResource(R.string.studio_channels_remove), color = MaterialTheme.colorScheme.error)
                    }
                }
            }
        }
    }
    if (pickDate) {
        val state = rememberDatePickerState(initialSelectedDateMillis = vm.syncSince)
        DatePickerDialog(
            onDismissRequest = { pickDate = false },
            confirmButton = {
                TextButton(onClick = {
                    vm.syncSince = state.selectedDateMillis
                    pickDate = false
                }) { Text(stringResource(R.string.common_ok)) }
            },
            dismissButton = { TextButton(onClick = { pickDate = false }) { Text(stringResource(R.string.common_cancel)) } },
        ) { DatePicker(state) }
    }
    if (confirmRemove) {
        ConfirmDialog(
            title = stringResource(R.string.studio_channels_sync_remove_title),
            text = stringResource(R.string.studio_channels_sync_remove_text),
            confirm = stringResource(R.string.studio_channels_remove),
            onConfirm = vm::removeSync,
            onDismiss = { confirmRemove = false },
        )
    }
}

/** Kanal und neueste Videos sofort an alle Follower-Instanzen schicken (fremde Kopien aktualisieren nur bei Update). */
@Composable
internal fun FederationSection(vm: ChannelEditViewModel) {
    SettingsGroup(stringResource(R.string.studio_channels_federation), footer = stringResource(R.string.studio_channels_federation_hint)) {
        SettingsRow(
            title = stringResource(R.string.studio_channels_federate),
            icon = Icons.Outlined.Public,
            enabled = !vm.refederating,
            onClick = vm::refederate,
            trailing = if (vm.refederating) {
                { LoadingIndicator(Modifier.size(28.dp)) }
            } else {
                null
            },
        )
    }
}

/** Inhaberschaft an einen anderen Nutzer abgeben (nicht beim Standard-Kanal). */
@Composable
internal fun TransferSection(vm: ChannelEditViewModel) {
    var confirm by remember { mutableStateOf(false) }
    SettingsGroup(stringResource(R.string.studio_channels_transfer), footer = stringResource(R.string.studio_channels_transfer_hint)) {
        SettingsItem {
            HandleActionRow(
                value = vm.transferHandle,
                onValueChange = { vm.transferHandle = it },
                label = stringResource(R.string.studio_channels_transfer_handle),
                button = stringResource(R.string.studio_channels_transfer_action),
                busy = vm.transferring,
                danger = true,
                onSubmit = { confirm = true },
            )
        }
    }
    if (confirm) {
        ConfirmDialog(
            title = stringResource(R.string.studio_channels_transfer_title),
            text = stringResource(R.string.studio_channels_transfer_text, vm.channel?.name.orEmpty(), normalizeHandleInput(vm.transferHandle)),
            confirm = stringResource(R.string.studio_channels_transfer_action),
            onConfirm = vm::transfer,
            onDismiss = { confirm = false },
        )
    }
}

/** Kanal endgültig löschen – mit eingetipptem Handle als Bestätigung. */
@Composable
internal fun DeleteSection(vm: ChannelEditViewModel, channel: PublicChannel) {
    var confirm by remember { mutableStateOf(false) }
    val error = MaterialTheme.colorScheme.error
    SettingsGroup(stringResource(R.string.studio_channels_danger)) {
        SettingsRow(
            title = stringResource(R.string.studio_channels_delete),
            subtitle = stringResource(R.string.studio_channels_delete_summary),
            icon = Icons.Outlined.DeleteForever,
            iconTint = error,
            titleColor = error,
            enabled = !vm.deleting,
            onClick = { confirm = true },
            trailing = if (vm.deleting) {
                { LoadingIndicator(Modifier.size(28.dp)) }
            } else {
                null
            },
        )
    }
    if (confirm) {
        DeleteChannelDialog(name = channel.name, handle = channel.handle, onConfirm = vm::delete, onDismiss = { confirm = false })
    }
}
