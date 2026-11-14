package eu.threedns.meshtube.ui.studio.channels

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CloudDownload
import androidx.compose.material.icons.outlined.ContentPaste
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import eu.threedns.meshtube.R
import eu.threedns.meshtube.ui.components.rememberFullSheetState
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.nav.DeepLinks
import kotlinx.coroutines.launch

/** Die drei Arten, was ein Kanal-Import bzw. eine Synchronisation holt (`contentKind`). */
internal val CONTENT_KINDS = listOf(
    "all" to R.string.studio_channels_kind_all,
    "videos" to R.string.studio_channels_kind_videos,
    "shorts" to R.string.studio_channels_kind_shorts,
)

/** Auswahl „Alles / Nur Videos / Nur Shorts“ als verbundene Knöpfe. */
@Composable
internal fun ContentKindPicker(selected: String, enabled: Boolean, onSelect: (String) -> Unit) {
    SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
        CONTENT_KINDS.forEachIndexed { i, (value, label) ->
            SegmentedButton(
                selected = selected == value,
                onClick = { onSelect(value) },
                shape = SegmentedButtonDefaults.itemShape(i, CONTENT_KINDS.size),
                enabled = enabled,
            ) { Text(stringResource(label), maxLines = 1, overflow = TextOverflow.Ellipsis) }
        }
    }
}

/**
 * Ganzen Kanal importieren (YouTube, PeerTube, Instagram, Mastodon …): Der Runner liest Name, Beschreibung, Avatar
 * und Banner per yt-dlp, der Server legt einen NEUEN Kanal an und reiht die Videos einzeln ein.
 */
@Composable
internal fun ChannelImportSheet(vm: ChannelListViewModel, onDismiss: () -> Unit) {
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    // Auch während des Starts schließbar: Das Wischen ließe sich ohnehin nicht aufhalten – ignoriert bliebe ein
    // unsichtbares Blatt stehen, das Eingaben schluckt. Der Import läuft im ViewModel weiter und meldet sich selbst.
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberFullSheetState()) {
        Column(
            Modifier
                .navigationBarsPadding()
                .imePadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 24.dp)
                .padding(bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Text(stringResource(R.string.studio_channels_import_action), style = MaterialTheme.typography.titleLarge)
            OutlinedTextField(
                value = vm.importUrl,
                onValueChange = { vm.importUrl = it.trim() },
                modifier = Modifier.fillMaxWidth().tvDpadExit(),
                enabled = !vm.importing,
                singleLine = true,
                label = { Text(stringResource(R.string.studio_channels_import_url)) },
                placeholder = { Text(stringResource(R.string.studio_channels_import_url_placeholder), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                leadingIcon = { Icon(Icons.Outlined.Link, null) },
                trailingIcon = {
                    IconButton(onClick = {
                        scope.launch {
                            val text = runCatching { clipboard.getClipEntry()?.clipData?.getItemAt(0)?.text?.toString() }.getOrNull().orEmpty()
                            DeepLinks.firstUrl(text)?.let { vm.importUrl = it }
                        }
                    }) { Icon(Icons.Outlined.ContentPaste, stringResource(R.string.studio_channels_paste)) }
                },
                isError = vm.importUrl.isNotBlank() && !vm.validImportUrl,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next, autoCorrectEnabled = false).tvSafe(),
            )

            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.studio_channels_import_what), style = MaterialTheme.typography.labelLarge)
                ContentKindPicker(vm.importKind, enabled = !vm.importing) { vm.importKind = it }
                if (vm.importKind != "all") {
                    Text(
                        stringResource(if (vm.importKind == "shorts") R.string.studio_channels_kind_hint_shorts else R.string.studio_channels_kind_hint_videos),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .toggleable(value = vm.importUnlimited, enabled = !vm.importing, role = Role.Switch) { vm.importUnlimited = it },
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(stringResource(R.string.studio_channels_import_max), style = MaterialTheme.typography.bodyLarge)
                        Text(
                            stringResource(R.string.studio_channels_unlimited),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Switch(checked = vm.importUnlimited, onCheckedChange = null, enabled = !vm.importing)
                }
                if (!vm.importUnlimited) {
                    OutlinedTextField(
                        value = vm.importMax,
                        onValueChange = { v -> vm.importMax = v.filter(Char::isDigit).take(5) },
                        modifier = Modifier.fillMaxWidth().tvDpadExit(),
                        enabled = !vm.importing,
                        singleLine = true,
                        label = { Text(stringResource(R.string.studio_channels_import_count)) },
                        isError = !vm.validImportMax,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Done).tvSafe(),
                        keyboardActions = KeyboardActions(onDone = { vm.startImport(onDismiss) }),
                    )
                }
            }

            Row(
                Modifier
                    .fillMaxWidth()
                    .toggleable(value = vm.importKeepInSync, enabled = !vm.importing, role = Role.Checkbox) { vm.importKeepInSync = it },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Checkbox(checked = vm.importKeepInSync, onCheckedChange = null, enabled = !vm.importing)
                Spacer(Modifier.width(12.dp))
                Text(stringResource(R.string.studio_channels_import_keep_sync), style = MaterialTheme.typography.bodyLarge)
            }

            Text(
                stringResource(R.string.studio_channels_import_hint),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            vm.importError?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium) }
            Button(
                onClick = { vm.startImport(onDismiss) },
                enabled = !vm.importing && vm.validImportUrl && vm.validImportMax,
                modifier = Modifier.fillMaxWidth().height(52.dp),
                shapes = ButtonDefaults.shapes(),
            ) {
                if (vm.importing) {
                    LoadingIndicator(Modifier.size(24.dp), color = MaterialTheme.colorScheme.onPrimary)
                } else {
                    Icon(Icons.Outlined.CloudDownload, null)
                    Spacer(Modifier.width(10.dp))
                    Text(stringResource(R.string.studio_channels_import_start))
                }
            }
        }
    }
}
