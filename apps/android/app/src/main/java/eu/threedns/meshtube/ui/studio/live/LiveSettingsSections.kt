package eu.threedns.meshtube.ui.studio.live

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.DeleteSweep
import androidx.compose.material.icons.outlined.Forum
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.PersonAdd
import androidx.compose.material.icons.outlined.PersonRemove
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Shield
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import eu.threedns.meshtube.R
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.StudioCollabs
import eu.threedns.meshtube.ui.settings.ConfirmDialog
import eu.threedns.meshtube.ui.studio.channels.HandleActionRow
import eu.threedns.meshtube.ui.studio.channels.LiveCollaborator
import eu.threedns.meshtube.ui.studio.channels.Pill
import eu.threedns.meshtube.ui.studio.videos.EditorSection
import eu.threedns.meshtube.ui.studio.videos.FieldHint
import eu.threedns.meshtube.ui.studio.videos.TagEditor
import kotlin.math.ceil

/*
 * Einstellungen des Live-Dashboards: Stream-Details und Zugriffsschutz (EIN Formular mit „Speichern“, wie im Web),
 * danach, was sofort wirkt – Chat (Gäste-Chat, Slow-Mode, leeren), Moderatoren, Mit-Streamer, Kreis-Mitglieder.
 */

/** Titel, Beschreibung, Kategorie, Tags und die Schalter, die mit „Speichern“ gelten. */
@Composable
internal fun DetailsSection(vm: LiveDashboardViewModel) {
    val form = vm.form ?: return
    EditorSection(stringResource(R.string.studio_live_details), icon = Icons.Outlined.Tune) {
        // Fehler erst zeigen, wenn etwas geändert wurde: Ein neuer Stream hat noch keinen Titel, das ist kein Fehler.
        val titleError = vm.titleBlank && vm.dirty
        OutlinedTextField(
            value = form.title,
            onValueChange = { value -> vm.update { copy(title = value.take(TITLE_MAX)) } },
            modifier = Modifier.fillMaxWidth().tvDpadExit(),
            singleLine = true,
            enabled = !vm.saving,
            label = { Text(stringResource(R.string.studio_live_field_title)) },
            isError = titleError,
            supportingText = {
                Text(if (titleError) stringResource(R.string.studio_live_error_title) else "${form.title.length}/$TITLE_MAX")
            },
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Next).tvSafe(),
        )
        OutlinedTextField(
            value = form.description,
            onValueChange = { value -> vm.update { copy(description = value.take(DESCRIPTION_MAX)) } },
            modifier = Modifier.fillMaxWidth().tvDpadExit(),
            minLines = 3,
            maxLines = 10,
            enabled = !vm.saving,
            label = { Text(stringResource(R.string.studio_live_field_description)) },
            supportingText = { Text(stringResource(R.string.studio_live_markdown_hint)) },
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences).tvSafe(),
        )
        OutlinedTextField(
            value = form.category,
            onValueChange = { value -> vm.update { copy(category = value.take(CATEGORY_MAX)) } },
            modifier = Modifier.fillMaxWidth().tvDpadExit(),
            singleLine = true,
            enabled = !vm.saving,
            label = { Text(stringResource(R.string.studio_live_field_category)) },
            placeholder = { Text(stringResource(R.string.studio_live_category_placeholder)) },
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Next).tvSafe(),
        )
        TagEditor(
            tags = form.tags,
            input = vm.tagInput,
            suggestions = vm.tagSuggestions,
            onInput = vm::onTagInput,
            onAdd = vm::addTag,
            onRemove = vm::removeTag,
            enabled = !vm.saving,
        )
        SwitchRow(
            stringResource(R.string.studio_live_record),
            stringResource(R.string.studio_live_record_hint),
            checked = form.recordVod,
            enabled = !vm.saving,
        ) { vm.update { copy(recordVod = it) } }
        SwitchRow(
            stringResource(R.string.studio_live_clear_on_end),
            stringResource(R.string.studio_live_clear_on_end_hint),
            checked = form.clearChatOnEnd,
            enabled = !vm.saving,
        ) { vm.update { copy(clearChatOnEnd = it) } }
        SwitchRow(
            stringResource(R.string.studio_live_hls_fallback),
            stringResource(R.string.studio_live_hls_fallback_hint),
            checked = form.hlsFallback,
            enabled = !vm.saving,
        ) { vm.update { copy(hlsFallback = it) } }
    }
}

private const val TITLE_MAX = 120
private const val DESCRIPTION_MAX = 5000
private const val CATEGORY_MAX = 50

/** Zugriffsschutz je Stream: gilt ZUSÄTZLICH zur Kanal-Sichtbarkeit – verschärfen ja, lockern nein. */
@Composable
internal fun AccessSection(vm: LiveDashboardViewModel, stream: StudioLiveStream) {
    val form = vm.form ?: return
    EditorSection(stringResource(R.string.studio_live_access), icon = Icons.Outlined.Lock, hint = stringResource(R.string.studio_live_access_hint)) {
        Column(Modifier.selectableGroup()) {
            LIVE_ACCESS_MODES.forEach { mode ->
                val selected = form.access == mode
                Row(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(12.dp))
                        .selectable(selected = selected, enabled = !vm.saving, role = Role.RadioButton) { vm.update { copy(access = mode) } }
                        .padding(vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    RadioButton(selected = selected, onClick = null, enabled = !vm.saving)
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(stringResource(accessLabel(mode)), style = MaterialTheme.typography.bodyLarge)
                        Text(stringResource(accessHint(mode)), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
        if (stream.channelAudience != "public" && form.access == "inherit") {
            FieldHint(stringResource(R.string.studio_live_access_channel_restricted))
        }
        when (form.access) {
            "password" -> PasswordPart(vm, stream)
            "circle" -> CirclePart(vm)
        }
    }
}

private fun accessLabel(mode: String): Int = when (mode) {
    "registered" -> R.string.studio_live_access_registered
    "circle" -> R.string.studio_live_access_circle
    "password" -> R.string.studio_live_access_password
    else -> R.string.studio_live_access_inherit
}

private fun accessHint(mode: String): Int = when (mode) {
    "registered" -> R.string.studio_live_access_registered_hint
    "circle" -> R.string.studio_live_access_circle_hint
    "password" -> R.string.studio_live_access_password_hint
    else -> R.string.studio_live_access_inherit_hint
}

/** Stream-Passwort: gesetzt/entfernen und ein neues eingeben (gilt erst mit „Speichern“). */
@Composable
private fun PasswordPart(vm: LiveDashboardViewModel, stream: StudioLiveStream) {
    var visible by rememberSaveable { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (stream.hasPassword) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (vm.removePassword) {
                    Text(
                        stringResource(R.string.studio_live_password_will_remove),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier.weight(1f),
                    )
                    TextButton(onClick = vm::keepPassword) { Text(stringResource(R.string.studio_live_password_keep)) }
                } else {
                    Pill(
                        stringResource(R.string.studio_live_password_set),
                        container = MaterialTheme.colorScheme.primaryContainer,
                        content = MaterialTheme.colorScheme.onPrimaryContainer,
                    )
                    Spacer(Modifier.weight(1f))
                    TextButton(onClick = vm::markPasswordRemoved, enabled = !vm.saving) {
                        Text(stringResource(R.string.studio_live_password_remove), color = MaterialTheme.colorScheme.error)
                    }
                }
            }
        }
        val error = vm.passwordTooShort || (vm.passwordMissing && vm.dirty)
        OutlinedTextField(
            value = vm.newPassword,
            onValueChange = vm::onPasswordInput,
            modifier = Modifier.fillMaxWidth().tvDpadExit(),
            singleLine = true,
            enabled = !vm.saving,
            label = { Text(stringResource(if (stream.hasPassword) R.string.studio_live_password_new else R.string.studio_live_password)) },
            isError = error,
            supportingText = {
                Text(
                    stringResource(
                        when {
                            vm.passwordTooShort -> R.string.studio_live_password_short
                            vm.passwordMissing -> R.string.studio_live_password_required
                            else -> R.string.studio_live_password_hint
                        },
                    ),
                )
            },
            visualTransformation = if (visible) VisualTransformation.None else PasswordVisualTransformation(),
            trailingIcon = {
                IconButton(onClick = { visible = !visible }) {
                    Icon(
                        if (visible) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility,
                        stringResource(if (visible) R.string.studio_live_hide else R.string.studio_live_show),
                    )
                }
            },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done, autoCorrectEnabled = false).tvSafe(),
        )
    }
}

/**
 * Kreis des Streams (eigene Liste je STREAM, nicht die des Kanals: ein öffentlicher Kanal soll einzelne Streams an
 * einen geschlossenen Kreis senden können). Hinzufügen und Entfernen wirken sofort.
 */
@Composable
private fun CirclePart(vm: LiveDashboardViewModel) {
    val members = vm.members
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            stringResource(R.string.studio_live_circle_title, members?.size ?: 0),
            style = MaterialTheme.typography.titleSmall,
        )
        FieldHint(stringResource(R.string.studio_live_circle_hint))
        OutlinedTextField(
            value = vm.memberQuery,
            onValueChange = vm::onMemberQuery,
            modifier = Modifier.fillMaxWidth().tvDpadExit(),
            singleLine = true,
            leadingIcon = { Icon(Icons.Outlined.Search, null) },
            trailingIcon = {
                when {
                    vm.memberSearching -> LoadingIndicator(Modifier.size(24.dp))
                    vm.memberQuery.isNotEmpty() -> IconButton(onClick = { vm.onMemberQuery("") }) {
                        Icon(Icons.Outlined.Close, stringResource(R.string.studio_live_clear_search))
                    }
                }
            },
            placeholder = { Text(stringResource(R.string.studio_live_circle_search)) },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search, autoCorrectEnabled = false).tvSafe(),
        )
        vm.memberResults.forEach { user ->
            PersonLine(user.displayName, user.email, user.avatarUrl, onClick = { vm.addMember(user) }) {
                IconButton(onClick = { vm.addMember(user) }) {
                    Icon(Icons.Outlined.PersonAdd, stringResource(R.string.studio_live_circle_add), tint = MaterialTheme.colorScheme.primary)
                }
            }
        }
        when {
            members == null -> Unit
            members.isEmpty() -> FieldHint(stringResource(R.string.studio_live_circle_empty))
            else -> members.forEach { user ->
                PersonLine(user.displayName, user.email, user.avatarUrl) {
                    TextButton(onClick = { vm.removeMember(user) }) {
                        Text(stringResource(R.string.studio_live_remove), color = MaterialTheme.colorScheme.error)
                    }
                }
            }
        }
    }
}

/**
 * Chat des Streams: Gäste-Chat schaltet SOFORT (in einer Spam-Welle zählt jede Sekunde), ebenso der Slow-Mode und
 * „Chat leeren“ – beides Moderation, kein Formular.
 */
@Composable
internal fun ChatSettingsSection(vm: LiveDashboardViewModel, stream: StudioLiveStream) {
    var confirmClear by remember { mutableStateOf(false) }
    val chat = vm.chat
    EditorSection(stringResource(R.string.studio_live_chat), icon = Icons.Outlined.Forum) {
        SwitchRow(
            stringResource(R.string.studio_live_guest_chat),
            stringResource(R.string.studio_live_guest_chat_hint),
            checked = stream.anonymousChat,
            enabled = !vm.guestChatBusy,
        ) { vm.toggleGuestChat() }
        // Wo Gäste den Stream gar nicht sehen dürfen, bleibt der Schalter wirkungslos (gespeicherter Stand, nicht das
        // noch offene Formular).
        if (stream.anonymousChat) {
            val note = when {
                stream.channelAudience != "public" || stream.access == "registered" || stream.access == "circle" -> R.string.studio_live_guest_chat_needs_open
                stream.access == "password" -> R.string.studio_live_guest_chat_password
                else -> null
            }
            if (note != null) NoticeCard(stringResource(note), icon = Icons.Outlined.Info)
        }

        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(stringResource(R.string.studio_live_slow_mode), style = MaterialTheme.typography.titleSmall)
            FieldHint(stringResource(R.string.studio_live_slow_mode_hint))
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                SLOW_MODE_STEPS.forEachIndexed { i, seconds ->
                    SegmentedButton(
                        selected = chat?.slowMode == seconds,
                        onClick = { vm.setSlowMode(seconds) },
                        enabled = chat != null && !vm.slowModeBusy,
                        shape = SegmentedButtonDefaults.itemShape(i, SLOW_MODE_STEPS.size),
                        icon = {},
                    ) {
                        Text(
                            if (seconds == 0) stringResource(R.string.studio_live_slow_mode_off) else stringResource(R.string.studio_live_seconds, seconds),
                            maxLines = 1,
                        )
                    }
                }
            }
        }
        OutlinedButton(
            onClick = { confirmClear = true },
            shapes = ButtonDefaults.shapes(),
            colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error),
        ) {
            Icon(Icons.Outlined.DeleteSweep, null, Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
            Text(stringResource(R.string.studio_live_clear_chat))
        }
    }
    if (confirmClear) {
        ConfirmDialog(
            title = stringResource(R.string.studio_live_clear_chat_title),
            text = stringResource(R.string.studio_live_clear_chat_text),
            confirm = stringResource(R.string.studio_live_clear_chat),
            onConfirm = vm::clearChat,
            onDismiss = { confirmClear = false },
            icon = Icons.Outlined.DeleteSweep,
        )
    }
}

/** Moderatoren des Kanals (per Handle) und die aktiven Sperren im Chat dieses Streams. */
@Composable
internal fun ModeratorsSection(vm: LiveDashboardViewModel) {
    EditorSection(stringResource(R.string.studio_live_moderators), icon = Icons.Outlined.Shield, hint = stringResource(R.string.studio_live_moderators_hint)) {
        HandleActionRow(
            value = vm.modHandle,
            onValueChange = { vm.modHandle = it },
            label = stringResource(R.string.studio_live_mod_handle),
            button = stringResource(R.string.studio_live_add),
            busy = vm.addingModerator,
            onSubmit = vm::addModerator,
        )
        val moderators = vm.moderators
        when {
            moderators == null -> Unit
            moderators.isEmpty() -> FieldHint(stringResource(R.string.studio_live_mod_none))
            else -> moderators.forEach { mod ->
                PersonLine(mod.displayName, null, mod.avatarUrl) {
                    IconButton(onClick = { vm.removeModerator(mod) }) {
                        Icon(Icons.Outlined.PersonRemove, stringResource(R.string.studio_live_remove), tint = MaterialTheme.colorScheme.error)
                    }
                }
            }
        }
        if (vm.restrictions.isNotEmpty()) {
            Text(stringResource(R.string.studio_live_restrictions), style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = 4.dp))
            vm.restrictions.forEach { r ->
                val label = when {
                    r.type == "ban" -> stringResource(R.string.studio_live_restriction_ban)
                    r.expiresAt == null -> stringResource(R.string.studio_live_restriction_timeout)
                    else -> {
                        val minutes = ceil((r.expiresAt - System.currentTimeMillis()).coerceAtLeast(0) / 60_000.0).toInt()
                        pluralStringResource(R.plurals.studio_live_restriction_timeout_left, minutes, minutes)
                    }
                }
                val detail = if (r.guest) stringResource(R.string.studio_live_restriction_guest, label) else label
                PersonLine(r.displayName, detail, null) {
                    TextButton(onClick = { vm.liftRestriction(r) }) { Text(stringResource(R.string.studio_live_restriction_lift)) }
                }
            }
            if (vm.restrictions.any { it.guest }) FieldHint(stringResource(R.string.studio_live_restriction_guest_hint))
        }
    }
}

/**
 * Mit-Streamer („gemeinsam mit …“): Eingeladene Kanäle erscheinen erst nach ihrer Zusage am Stream – sonst könnte sich
 * jeder Stream den Namen eines fremden Kanals anheften. Einladungen AN die eigenen Kanäle stehen unter Zusammenarbeit.
 */
@Composable
internal fun CoStreamersSection(vm: LiveDashboardViewModel) {
    val nav = LocalNavigator.current
    var confirmRemove by remember { mutableStateOf<LiveCollaborator?>(null) }
    EditorSection(stringResource(R.string.studio_live_costreamers), icon = Icons.Outlined.Groups, hint = stringResource(R.string.studio_live_costreamers_hint)) {
        HandleActionRow(
            value = vm.collabHandle,
            onValueChange = { vm.collabHandle = it },
            label = stringResource(R.string.studio_live_costream_handle),
            button = stringResource(R.string.studio_live_costream_invite),
            busy = vm.inviting,
            onSubmit = vm::inviteCollaborator,
        )
        val collabs = vm.collaborators
        when {
            collabs == null -> Unit
            collabs.isEmpty() -> FieldHint(stringResource(R.string.studio_live_costream_none))
            else -> collabs.forEach { collab ->
                val status = stringResource(if (collab.status == "accepted") R.string.studio_live_costream_accepted else R.string.studio_live_costream_pending)
                PersonLine(collab.channel.name, "@${collab.channel.handle} · $status", collab.channel.avatarUrl) {
                    IconButton(onClick = { confirmRemove = collab }) {
                        Icon(Icons.Outlined.PersonRemove, stringResource(R.string.studio_live_remove), tint = MaterialTheme.colorScheme.error)
                    }
                }
            }
        }
        TextButton(onClick = { nav.open(StudioCollabs) }) { Text(stringResource(R.string.studio_live_costream_invites)) }
    }
    confirmRemove?.let { collab ->
        ConfirmDialog(
            title = stringResource(R.string.studio_live_costream_remove_title),
            text = stringResource(R.string.studio_live_costream_remove_text, collab.channel.name),
            confirm = stringResource(R.string.studio_live_remove),
            onConfirm = { vm.removeCollaborator(collab) },
            onDismiss = { confirmRemove = null },
        )
    }
}
