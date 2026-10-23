package eu.threedns.meshtube.ui.studio.videos

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.AlternateEmail
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Handshake
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.PhotoLibrary
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Subtitles
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material.icons.outlined.UploadFile
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.compose.AsyncImage
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.Caption
import eu.threedns.meshtube.data.api.MeshTubeApi
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.resolveUrl
import eu.threedns.meshtube.ui.components.thumbVariant
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.home.categoryLabel
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.settings.ConfirmDialog
import eu.threedns.meshtube.ui.studio.common.ImageCropDialog
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import eu.threedns.meshtube.ui.upload.ChannelPicker
import eu.threedns.meshtube.ui.upload.ValuePicker

/*
 * Abschnitte des Video-Editors – Reihenfolge und Inhalt wie die Detailseite im Web.
 */

/** Titel, Beschreibung, Tags. */
@Composable
internal fun DetailsSection(vm: StudioVideoViewModel, form: VideoForm) {
    EditorSection(stringResource(R.string.studio_videos_section_details), icon = Icons.Outlined.Edit) {
        val titleBlank = form.title.isBlank()
        OutlinedTextField(
            value = form.title,
            onValueChange = { value -> vm.update { copy(title = value.take(120)) } },
            modifier = Modifier.fillMaxWidth().tvDpadExit(),
            singleLine = true,
            label = { Text(stringResource(R.string.studio_videos_field_title)) },
            isError = titleBlank,
            supportingText = {
                Text(if (titleBlank) stringResource(R.string.studio_videos_error_title) else "${form.title.length}/120")
            },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next).tvSafe(),
        )
        OutlinedTextField(
            value = form.description,
            onValueChange = { value -> vm.update { copy(description = value.take(5000)) } },
            modifier = Modifier.fillMaxWidth().tvDpadExit(),
            minLines = 5,
            maxLines = 14,
            label = { Text(stringResource(R.string.studio_videos_field_description)) },
            supportingText = { Text(stringResource(R.string.studio_videos_description_hint, form.description.length)) },
            keyboardOptions = KeyboardOptions.Default.tvSafe(),
        )
        TagEditor(
            tags = form.tags,
            input = vm.tagInput,
            suggestions = vm.tagSuggestions,
            onInput = vm::onTagInput,
            onAdd = vm::addTag,
            onRemove = vm::removeTag,
        )
    }
}

/**
 * Vorschaubild: eines der drei erzeugten Standbilder wählen oder ein eigenes (Fotoauswahl → Zuschnitt → Upload). Shorts
 * haben ein Hochformat-Bild (9:16), wie die Karten, auf denen es erscheint.
 */
@Composable
internal fun ThumbnailSection(vm: StudioVideoViewModel, video: PublicVideo) {
    var pending by rememberSaveable { mutableStateOf<Uri?>(null) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> if (uri != null) pending = uri }
    val ratio = if (video.isShort) "9:16" else "16:9"
    EditorSection(
        stringResource(R.string.studio_videos_section_thumbnail),
        icon = Icons.Outlined.Image,
        hint = stringResource(R.string.studio_videos_thumbnail_hint, ratio),
    ) {
        val candidates = vm.thumbnailCandidates
        if (candidates.isNotEmpty()) {
            Text(stringResource(R.string.studio_videos_thumbnail_generated), style = MaterialTheme.typography.labelLarge)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                candidates.forEachIndexed { index, url ->
                    CandidateTile(
                        url = url,
                        index = index + 1,
                        portrait = video.isShort,
                        selected = vm.isCurrentThumbnail(url),
                        enabled = !vm.thumbBusy,
                        onClick = { vm.useCandidate(url) },
                        // Hochformat in fester Breite (drei schmale Kacheln), Querformat teilt sich die Zeile.
                        modifier = if (video.isShort) Modifier.width(88.dp) else Modifier.weight(1f),
                    )
                }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            FilledTonalButton(
                onClick = { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
                enabled = !vm.thumbBusy,
                shapes = ButtonDefaults.shapes(),
            ) {
                Icon(Icons.Outlined.PhotoLibrary, null)
                Spacer(Modifier.width(8.dp))
                Text(stringResource(R.string.studio_videos_thumbnail_upload))
            }
            if (vm.thumbBusy) {
                Spacer(Modifier.width(12.dp))
                LoadingIndicator(Modifier.size(32.dp))
            }
        }
    }
    pending?.let { uri ->
        ImageCropDialog(
            uri = uri,
            aspect = if (video.isShort) 9f / 16f else 16f / 9f,
            maxWidth = if (video.isShort) 720 else 1280,
            onCropped = { bytes ->
                pending = null
                vm.uploadThumbnail(bytes, MeshTubeApi.IMAGE_JPEG)
            },
            onDismiss = { pending = null },
        )
    }
}

/** Ein erzeugtes Standbild; lädt es nicht (ältere Videos, Live-Aufnahmen), fällt die Kachel weg. */
@Composable
private fun CandidateTile(url: String, index: Int, portrait: Boolean, selected: Boolean, enabled: Boolean, onClick: () -> Unit, modifier: Modifier) {
    var failed by remember(url) { mutableStateOf(false) }
    if (failed) return
    val scheme = MaterialTheme.colorScheme
    val description = stringResource(R.string.studio_videos_thumbnail_candidate, index)
    Box(
        modifier
            .aspectRatio(if (portrait) 9f / 16f else 16f / 9f)
            .clip(RoundedCornerShape(12.dp))
            .background(MeshTubeTheme.colors.placeholder)
            .then(if (selected) Modifier.border(3.dp, scheme.primary, RoundedCornerShape(12.dp)) else Modifier)
            .selectable(selected = selected, enabled = enabled, role = Role.RadioButton, onClick = onClick),
    ) {
        AsyncImage(
            model = thumbVariant(resolveUrl(url), 320),
            contentDescription = description,
            contentScale = ContentScale.Crop,
            onError = { failed = true },
            modifier = Modifier.fillMaxSize(),
        )
        if (selected) {
            Icon(
                Icons.Outlined.CheckCircle,
                stringResource(R.string.studio_videos_thumbnail_current),
                tint = scheme.onPrimary,
                modifier = Modifier.align(Alignment.TopEnd).padding(4.dp).background(scheme.primary, CircleShape).padding(2.dp).size(18.dp),
            )
        }
    }
}

/** Sichtbarkeit (vier Stufen mit Erklärung); Nutzer-Kreis mit Mitgliedern, Öffentlich mit Planung. */
@Composable
internal fun VisibilitySection(vm: StudioVideoViewModel, form: VideoForm) {
    EditorSection(stringResource(R.string.studio_videos_section_visibility), icon = Icons.Outlined.Visibility) {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            listOf(
                Triple("public", R.string.studio_videos_visibility_public, R.string.studio_videos_visibility_public_hint),
                Triple("unlisted", R.string.studio_videos_visibility_unlisted_long, R.string.studio_videos_visibility_unlisted_hint),
                Triple("private", R.string.studio_videos_visibility_private, R.string.studio_videos_visibility_private_hint),
                Triple("circle", R.string.studio_videos_visibility_circle_long, R.string.studio_videos_visibility_circle_hint),
            ).forEach { (value, label, hint) ->
                VisibilityOption(value, stringResource(label), stringResource(hint), selected = form.visibility == value) { vm.setVisibility(value) }
            }
        }
        when (form.visibility) {
            "circle" -> AudiencePicker(vm)
            "public" -> ScheduleBlock(vm, form)
        }
    }
}

@Composable
private fun VisibilityOption(value: String, label: String, hint: String, selected: Boolean, onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(if (selected) scheme.secondaryContainer else Color.Transparent)
            .selectable(selected = selected, role = Role.RadioButton, onClick = onClick)
            .padding(horizontal = 8.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected = selected, onClick = null)
        Spacer(Modifier.width(12.dp))
        Icon(visibilityIcon(value), null, tint = if (selected) scheme.onSecondaryContainer else scheme.onSurfaceVariant)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(label, style = MaterialTheme.typography.bodyLarge)
            Text(hint, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
        }
    }
}

/** Geplante Veröffentlichung (nur bei „Öffentlich“): bis dahin ist das Video wie privat. */
@Composable
private fun ScheduleBlock(vm: StudioVideoViewModel, form: VideoForm) {
    val scheme = MaterialTheme.colorScheme
    Surface(shape = RoundedCornerShape(16.dp), color = scheme.surfaceContainerHigh, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .toggleable(value = form.scheduleEnabled, role = Role.Switch, onValueChange = vm::setSchedule)
                    .padding(4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(stringResource(R.string.studio_videos_schedule), style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
                Switch(checked = form.scheduleEnabled, onCheckedChange = null)
            }
            if (form.scheduleEnabled) {
                SchedulePicker(form.scheduleAt, onChange = { at -> vm.update { copy(scheduleAt = at) } })
                if (vm.alreadyPublished) FieldHint(stringResource(R.string.studio_videos_schedule_already_published), scheme.tertiary)
            } else if (vm.wasScheduled) {
                FieldHint(stringResource(R.string.studio_videos_schedule_removed))
            }
        }
    }
}

/** Nutzer-Kreis verwalten (wie `AudiencePicker.svelte`): suchen, hinzufügen, entfernen – wirkt sofort. */
@Composable
private fun AudiencePicker(vm: StudioVideoViewModel) {
    val members = vm.members
    Surface(shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                stringResource(R.string.studio_videos_audience_count, members?.size ?: 0),
                style = MaterialTheme.typography.labelLarge,
            )
            OutlinedTextField(
                value = vm.audienceQuery,
                onValueChange = vm::onAudienceQuery,
                modifier = Modifier.fillMaxWidth().tvDpadExit(),
                singleLine = true,
                placeholder = { Text(stringResource(R.string.studio_videos_audience_search)) },
                leadingIcon = { Icon(Icons.Outlined.Search, null) },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search, autoCorrectEnabled = false).tvSafe(),
            )
            vm.audienceResults.forEach { user ->
                PersonRow(user.displayName, user.email, user.avatarUrl, onClick = { vm.addMember(user) }) {
                    IconButton(onClick = { vm.addMember(user) }) { Icon(Icons.Outlined.Add, stringResource(R.string.studio_videos_audience_add, user.displayName)) }
                }
            }
            when {
                members == null -> LoadingIndicator(Modifier.size(32.dp))
                members.isEmpty() -> FieldHint(stringResource(R.string.studio_videos_circle_empty))
                else -> members.forEach { user ->
                    PersonRow(user.displayName, user.email, user.avatarUrl) {
                        IconButton(onClick = { vm.removeMember(user) }) {
                            Icon(Icons.Outlined.Close, stringResource(R.string.studio_videos_audience_remove, user.displayName))
                        }
                    }
                }
            }
            FieldHint(stringResource(R.string.studio_videos_circle_hint))
        }
    }
}

@Composable
private fun PersonRow(name: String, detail: String, avatarUrl: String?, onClick: (() -> Unit)? = null, trailing: @Composable () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = 4.dp, vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ChannelAvatar(avatarUrl, name, 36.dp)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(name, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (detail.isNotBlank()) {
                Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        trailing()
    }
}

/** Format (automatisch/Short/Video), sensibel, Kategorie, Download, Kanal. */
@Composable
internal fun SettingsSection(vm: StudioVideoViewModel, video: PublicVideo, form: VideoForm) {
    val container = LocalContainer.current
    val config by container.account.config.collectAsStateWithLifecycle()
    val shortMax = config?.shortMaxSeconds ?: 60
    EditorSection(stringResource(R.string.studio_videos_section_settings), icon = Icons.Outlined.Tune) {
        Text(stringResource(R.string.studio_videos_field_format), style = MaterialTheme.typography.labelLarge)
        val kinds = listOf(
            "auto" to R.string.studio_videos_kind_auto,
            "short" to R.string.studio_videos_kind_short,
            "video" to R.string.studio_videos_kind_video,
        )
        SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
            kinds.forEachIndexed { i, (value, label) ->
                SegmentedButton(
                    selected = form.shortPreference == value,
                    onClick = { vm.update { copy(shortPreference = value) } },
                    shape = SegmentedButtonDefaults.itemShape(i, kinds.size),
                ) { Text(stringResource(label), maxLines = 1, overflow = TextOverflow.Ellipsis) }
            }
        }
        if (form.shortPreference == "auto") FieldHint(stringResource(R.string.studio_videos_kind_auto_hint, shortLimitText(shortMax)))
        FieldHint(
            stringResource(
                R.string.studio_videos_kind_current,
                stringResource(if (video.isShort) R.string.studio_videos_kind_short else R.string.studio_videos_kind_video),
            ),
        )

        ValuePicker(
            stringResource(R.string.studio_videos_field_sensitive),
            listOf(
                null to stringResource(R.string.studio_videos_sensitive_no),
                "other" to stringResource(R.string.studio_videos_sensitive_other),
                "violent" to stringResource(R.string.studio_videos_sensitive_violent),
                "sexual" to stringResource(R.string.studio_videos_sensitive_sexual),
            ),
            form.sensitiveType,
            onSelect = { value -> vm.update { copy(sensitiveType = value) } },
        )
        FieldHint(stringResource(R.string.studio_videos_sensitive_hint))

        ValuePicker(
            stringResource(R.string.studio_videos_field_category),
            listOf<Pair<String?, String>>(null to stringResource(R.string.studio_videos_category_none)) + vm.categories.map { it.id to categoryLabel(it) },
            form.categoryId,
            onSelect = { value -> vm.update { copy(categoryId = value) } },
        )

        Row(
            Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .toggleable(value = form.downloadEnabled, role = Role.Switch, onValueChange = { on -> vm.update { copy(downloadEnabled = on) } })
                .padding(vertical = 6.dp, horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(stringResource(R.string.studio_videos_allow_download), style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f))
            Switch(checked = form.downloadEnabled, onCheckedChange = null)
        }

        if (vm.channels.size > 1) {
            ChannelPicker(vm.channels, form.channelId, onSelect = { id -> vm.update { copy(channelId = id) } })
            if (form.channelId != vm.savedChannelId) FieldHint(stringResource(R.string.studio_videos_move_on_save), MaterialTheme.colorScheme.tertiary)
        }
    }
}

/** Untertitel: Spuren, laufende Transkriptionen, Hochladen (VTT/SRT) und automatisch erzeugen. */
@Composable
internal fun CaptionsSection(vm: StudioVideoViewModel, video: PublicVideo) {
    var confirm by remember { mutableStateOf<Caption?>(null) }
    // Dokumente statt Fotoauswahl; .srt kommt je nach Dateimanager als text/*, application/x-subrip oder ganz ohne Typ.
    val documents = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri -> uri?.let(vm::uploadCaption) }
    val scheme = MaterialTheme.colorScheme
    EditorSection(stringResource(R.string.studio_videos_section_captions), icon = Icons.Outlined.Subtitles, hint = stringResource(R.string.studio_videos_caption_hint)) {
        vm.captions.forEach { caption ->
            Surface(shape = RoundedCornerShape(12.dp), color = scheme.surfaceContainerHigh, modifier = Modifier.fillMaxWidth()) {
                Row(Modifier.padding(start = 12.dp, end = 4.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(caption.label, style = MaterialTheme.typography.bodyMedium)
                        Text(
                            listOfNotNull(caption.lang.uppercase(), if (caption.autoGenerated) stringResource(R.string.studio_videos_caption_auto) else null).joinToString(" · "),
                            style = MaterialTheme.typography.bodySmall,
                            color = scheme.onSurfaceVariant,
                        )
                    }
                    IconButton(onClick = { confirm = caption }) { Icon(Icons.Outlined.Delete, stringResource(R.string.studio_videos_caption_remove, caption.label)) }
                }
            }
        }
        vm.captionJobs.forEach { job ->
            Surface(shape = RoundedCornerShape(12.dp), color = scheme.surfaceContainerHigh, modifier = Modifier.fillMaxWidth()) {
                Row(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(job.lang.uppercase(), style = MaterialTheme.typography.labelLarge)
                    Spacer(Modifier.width(12.dp))
                    if (job.status == "failed") {
                        Text(stringResource(R.string.studio_videos_transcription_failed), color = scheme.error, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                        TextButton(onClick = { vm.autoCaption(job.lang) }, enabled = !vm.autoBusy) { Text(stringResource(R.string.common_retry)) }
                    } else {
                        Text(
                            stringResource(if (job.status == "processing") R.string.studio_videos_caption_generating else R.string.studio_videos_caption_queued),
                            style = MaterialTheme.typography.bodyMedium,
                            color = scheme.onSurfaceVariant,
                            modifier = Modifier.weight(1f),
                        )
                        if (job.status == "processing") {
                            val percent = progressPercent(job.progress)
                            LinearProgressIndicator(progress = { percent / 100f }, modifier = Modifier.width(80.dp))
                            Spacer(Modifier.width(8.dp))
                            Text("$percent %", style = MaterialTheme.typography.labelMedium, color = scheme.onSurfaceVariant)
                        }
                    }
                }
            }
        }
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            OutlinedTextField(
                value = vm.captionLang,
                onValueChange = { vm.captionLang = it.take(12) },
                modifier = Modifier.width(120.dp).tvDpadExit(),
                singleLine = true,
                label = { Text(stringResource(R.string.studio_videos_caption_lang)) },
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Done).tvSafe(),
            )
            FilledTonalButton(
                onClick = { documents.launch(arrayOf("text/vtt", "application/x-subrip", "text/*", "application/octet-stream")) },
                enabled = !vm.captionBusy,
                shapes = ButtonDefaults.shapes(),
            ) {
                if (vm.captionBusy) LoadingIndicator(Modifier.size(20.dp)) else Icon(Icons.Outlined.UploadFile, null)
                Spacer(Modifier.width(8.dp))
                Text(stringResource(if (vm.captionBusy) R.string.studio_videos_caption_uploading else R.string.studio_videos_caption_upload))
            }
            if (video.isReady) {
                OutlinedButton(onClick = { vm.autoCaption() }, enabled = !vm.autoBusy, shapes = ButtonDefaults.shapes()) {
                    Icon(Icons.Outlined.AutoAwesome, null)
                    Spacer(Modifier.width(8.dp))
                    Text(stringResource(if (vm.autoBusy) R.string.studio_videos_caption_auto_starting else R.string.studio_videos_caption_auto_generate))
                }
            }
        }
    }
    confirm?.let { caption ->
        ConfirmDialog(
            title = stringResource(R.string.studio_videos_caption_remove_title),
            text = stringResource(R.string.studio_videos_caption_remove_text, caption.label),
            confirm = stringResource(R.string.studio_videos_remove),
            onConfirm = { vm.removeCaption(caption) },
            onDismiss = { confirm = null },
        )
    }
}

/** Mit-Produzenten (Collab): Kanäle per @handle einladen, Stand sehen, entfernen. */
@Composable
internal fun CollaboratorsSection(vm: StudioVideoViewModel) {
    val scheme = MaterialTheme.colorScheme
    EditorSection(stringResource(R.string.studio_videos_section_collabs), icon = Icons.Outlined.Handshake, hint = stringResource(R.string.studio_videos_collabs_hint)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = vm.collabInput,
                onValueChange = vm::onCollabInput,
                modifier = Modifier.weight(1f).tvDpadExit(),
                singleLine = true,
                placeholder = { Text(stringResource(R.string.studio_videos_collabs_placeholder)) },
                leadingIcon = { Icon(Icons.Outlined.AlternateEmail, null) },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send, autoCorrectEnabled = false).tvSafe(),
                keyboardActions = KeyboardActions(onSend = { vm.invite() }),
            )
            Spacer(Modifier.width(8.dp))
            Button(onClick = { vm.invite() }, enabled = !vm.collabBusy && vm.collabInput.isNotBlank(), shapes = ButtonDefaults.shapes()) {
                Text(stringResource(R.string.studio_videos_invite))
            }
        }
        vm.collabSuggestions.forEach { channel ->
            PersonRow(channel.name, "@${channel.handle}", channel.avatarUrl, onClick = { vm.invite(channel.handle) }) {
                IconButton(onClick = { vm.invite(channel.handle) }) { Icon(Icons.Outlined.Add, stringResource(R.string.studio_videos_invite_channel, channel.name)) }
            }
        }
        vm.collaborators.forEach { collab ->
            PersonRow(collab.channel.name, "@${collab.channel.handle}", collab.channel.avatarUrl) {
                if (collab.accepted) {
                    StudioPill(stringResource(R.string.studio_videos_collab_accepted), Icons.Outlined.CheckCircle, scheme.primaryContainer, scheme.onPrimaryContainer)
                } else {
                    StudioPill(stringResource(R.string.studio_videos_collab_pending), null, scheme.tertiaryContainer, scheme.onTertiaryContainer)
                }
                IconButton(onClick = { vm.removeCollaborator(collab) }) {
                    Icon(Icons.Outlined.Close, stringResource(R.string.studio_videos_collab_remove, collab.channel.name))
                }
            }
        }
    }
}
