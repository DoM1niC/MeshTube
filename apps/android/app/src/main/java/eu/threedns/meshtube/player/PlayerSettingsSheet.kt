package eu.threedns.meshtube.player

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.List
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.outlined.ClosedCaption
import androidx.compose.material.icons.outlined.HighQuality
import androidx.compose.material.icons.outlined.Speed
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.media3.common.C
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.Chapter
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.rememberFullSheetState

private enum class SettingsPage { MAIN, QUALITY, SPEED, CAPTIONS, CHAPTERS }

/** Eine Untertitel-Spur, wie der Player sie kennt (Sprache + Anzeigename). */
private data class CaptionTrack(val language: String, val label: String)

/**
 * Einstellungen im Player (Zahnrad): Qualität (Spuren des HLS-Streams, „Automatisch“), Geschwindigkeit,
 * Untertitel, Kapitel. Unterseiten im selben Sheet – wie das Zahnrad-Menü bei YouTube.
 */
@Composable
fun PlayerSettingsSheet(
    manager: PlayerManager,
    state: PlayerUiState,
    chapters: List<Chapter>,
    live: Boolean,
    onSeek: (Long) -> Unit,
    onDismiss: () -> Unit,
) {
    var page by remember { mutableStateOf(SettingsPage.MAIN) }
    val speed by manager.speed.collectAsStateWithLifecycle()
    val quality by manager.quality.collectAsStateWithLifecycle()
    // Nach jedem Spurwechsel neu lesen (tracksVersion).
    val options = remember(state.tracksVersion) { manager.qualityOptions() }
    val playing = remember(state.tracksVersion, state.videoSize) { manager.playingQuality() }
    val captions = remember(state.tracksVersion) {
        manager.player.currentTracks.groups.filter { it.type == C.TRACK_TYPE_TEXT }.flatMap { g ->
            (0 until g.length).mapNotNull { i ->
                val f = g.getTrackFormat(i)
                f.language?.let { CaptionTrack(it, f.label ?: it) }
            }
        }.distinctBy { it.language }
    }
    val captionLanguage = remember(state.tracksVersion, state.captionsOn) { manager.captionLanguage() }

    val autoLabel = stringResource(R.string.player_quality_auto)
    val qualityLabel = quality?.let { h -> options.firstOrNull { it.height == h }?.label } ?: playing?.let {
        stringResource(R.string.player_quality_auto_playing, it.label)
    } ?: autoLabel
    val offLabel = stringResource(R.string.player_captions_none)

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberFullSheetState()) {
        AnimatedContent(page, transitionSpec = { fadeIn() togetherWith fadeOut() }, label = "page") { current ->
            Column(
                Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .heightIn(max = 520.dp)
                    .verticalScroll(rememberScrollState())
                    .padding(bottom = 8.dp),
            ) {
                when (current) {
                    SettingsPage.MAIN -> {
                        if (!live && options.size > 1) {
                            SettingsRow(Icons.Outlined.HighQuality, stringResource(R.string.player_quality), qualityLabel) { page = SettingsPage.QUALITY }
                        }
                        if (!live) {
                            SettingsRow(Icons.Outlined.Speed, stringResource(R.string.player_speed), speedLabel(speed)) { page = SettingsPage.SPEED }
                        }
                        if (captions.isNotEmpty()) {
                            val current = captions.firstOrNull { it.language == captionLanguage }?.label ?: offLabel
                            SettingsRow(Icons.Outlined.ClosedCaption, stringResource(R.string.player_captions), current) { page = SettingsPage.CAPTIONS }
                        }
                        if (chapters.isNotEmpty()) {
                            val now = chapterAt(chapters, state.positionMs / 1000.0)?.title
                            SettingsRow(Icons.AutoMirrored.Outlined.List, stringResource(R.string.player_chapters), now) { page = SettingsPage.CHAPTERS }
                        }
                    }
                    SettingsPage.QUALITY -> {
                        SubHeader(stringResource(R.string.player_quality)) { page = SettingsPage.MAIN }
                        ChoiceRow(playing?.let { stringResource(R.string.player_quality_auto_playing, it.label) } ?: autoLabel, quality == null) {
                            manager.setQuality(null)
                            onDismiss()
                        }
                        options.forEach { option ->
                            ChoiceRow(option.label, quality == option.height) {
                                manager.setQuality(option.height)
                                onDismiss()
                            }
                        }
                    }
                    SettingsPage.SPEED -> {
                        SubHeader(stringResource(R.string.player_speed)) { page = SettingsPage.MAIN }
                        PlayerManager.SPEEDS.forEach { s ->
                            ChoiceRow(speedLabel(s), speed == s) {
                                manager.setSpeed(s)
                                onDismiss()
                            }
                        }
                    }
                    SettingsPage.CAPTIONS -> {
                        SubHeader(stringResource(R.string.player_captions)) { page = SettingsPage.MAIN }
                        ChoiceRow(offLabel, captionLanguage == null) {
                            manager.setCaption(null)
                            onDismiss()
                        }
                        captions.forEach { c ->
                            ChoiceRow(c.label, captionLanguage == c.language) {
                                manager.setCaption(c.language)
                                onDismiss()
                            }
                        }
                    }
                    SettingsPage.CHAPTERS -> {
                        SubHeader(stringResource(R.string.player_chapters)) { page = SettingsPage.MAIN }
                        val active = chapterAt(chapters, state.positionMs / 1000.0)
                        chapters.forEach { c ->
                            ListItem(
                                onClick = {
                                    onSeek((c.start * 1000).toLong())
                                    onDismiss()
                                },
                                leadingContent = {
                                    Text(
                                        Format.duration(c.start.toLong()),
                                        style = MaterialTheme.typography.labelLarge,
                                        color = MaterialTheme.colorScheme.primary,
                                    )
                                },
                                trailingContent = if (c == active) ({ Icon(Icons.Filled.Check, null) }) else null,
                                colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                            ) { Text(c.title, maxLines = 2, overflow = TextOverflow.Ellipsis) }
                        }
                    }
                }
            }
        }
    }
}

/** „1,25×“ bzw. „Normal“ – Zahl in der Schreibweise der App-Sprache. */
@Composable
fun speedLabel(speed: Float): String =
    if (speed == 1f) stringResource(R.string.player_speed_normal) else stringResource(R.string.player_speed_value, formatSpeed(speed))

/** 0.25 → „0,25“ (de) bzw. „0.25“ (en), 2.0 → „2“. */
fun formatSpeed(speed: Float): String {
    val format = java.text.NumberFormat.getNumberInstance(eu.threedns.meshtube.util.Strings.locale.value)
    format.maximumFractionDigits = 2
    return format.format(speed.toDouble())
}

@Composable
private fun SettingsRow(icon: ImageVector, title: String, value: String?, onClick: () -> Unit) {
    ListItem(
        onClick = onClick,
        leadingContent = { Icon(icon, null) },
        trailingContent = value?.let {
            {
                Text(
                    it,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(start = 8.dp).widthIn(max = 180.dp),
                )
            }
        },
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
        modifier = Modifier.padding(horizontal = 8.dp),
    ) { Text(title) }
}

@Composable
private fun SubHeader(title: String, onBack: () -> Unit) {
    androidx.compose.foundation.layout.Row(
        Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back)) }
        Text(title, style = MaterialTheme.typography.titleMedium)
    }
    HorizontalDivider()
}

@Composable
private fun ChoiceRow(label: String, selected: Boolean, onClick: () -> Unit) {
    ListItem(
        onClick = onClick,
        leadingContent = { Icon(Icons.Filled.Check, null, tint = if (selected) MaterialTheme.colorScheme.primary else Color.Transparent) },
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
        modifier = Modifier.padding(horizontal = 8.dp),
    ) { Text(label) }
}
