package eu.threedns.meshtube.ui.settings

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Animation
import androidx.compose.material.icons.outlined.ClosedCaption
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.Headphones
import androidx.compose.material.icons.outlined.PictureInPictureAlt
import androidx.compose.material.icons.outlined.Restore
import androidx.compose.material.icons.outlined.SignalCellularAlt
import androidx.compose.material.icons.outlined.SkipNext
import androidx.compose.material.icons.automirrored.outlined.VolumeOff
import androidx.compose.material.icons.outlined.Wifi
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.settings.VideoQuality
import eu.threedns.meshtube.ui.components.SettingsGroup
import eu.threedns.meshtube.ui.nav.LocalContainer
import kotlinx.coroutines.launch

/** Name einer Qualitätsstufe: „Automatisch“ bzw. „720p“. */
@Composable
private fun qualityLabel(height: Int): String =
    if (height == VideoQuality.AUTO) stringResource(R.string.settings_quality_auto) else stringResource(R.string.settings_quality_value, height)

/** Wiedergabe: Autoplay, Qualität je Netz, Hintergrund, Bild-im-Bild, Fortsetzen, Untertitel, Shorts, Vorschauen. */
@Composable
internal fun PlaybackPage() {
    val container = LocalContainer.current
    val settings by container.settings.settings.collectAsStateWithLifecycle()
    val s = container.settings
    val scope = rememberCoroutineScope()
    var qualityDialog by rememberSaveable { mutableStateOf<String?>(null) }
    val tv = container.isTv

    SettingsGroup(stringResource(R.string.settings_playback_videos)) {
        SwitchRow(Icons.Outlined.SkipNext, stringResource(R.string.settings_autoplay), stringResource(R.string.settings_autoplay_summary), settings.autoplayNext) {
            scope.launch { s.setAutoplayNext(it) }
        }
        SwitchRow(Icons.Outlined.Restore, stringResource(R.string.settings_resume), stringResource(R.string.settings_resume_summary), settings.resumePlayback) {
            scope.launch { s.setResumePlayback(it) }
        }
        SwitchRow(Icons.Outlined.ClosedCaption, stringResource(R.string.settings_captions), stringResource(R.string.settings_captions_summary), settings.captions) {
            scope.launch { s.setCaptions(it) }
        }
    }
    SettingsGroup(stringResource(R.string.settings_quality)) {
        ClickRow(Icons.Outlined.Wifi, stringResource(R.string.settings_quality_wifi), qualityLabel(settings.qualityWifi)) { qualityDialog = "wifi" }
        ClickRow(Icons.Outlined.SignalCellularAlt, stringResource(R.string.settings_quality_mobile), qualityLabel(settings.qualityMobile)) {
            qualityDialog = "mobile"
        }
        if (!tv) {
            SwitchRow(Icons.Outlined.Download, stringResource(R.string.offline_wifi_only), stringResource(R.string.offline_wifi_only_summary), settings.offlineWifiOnly) {
                scope.launch { s.setOfflineWifiOnly(it) }
            }
        }
    }
    // Am Fernseher gibt es weder Bild-im-Bild noch Hintergrundwiedergabe (HOME pausiert, wie im Web).
    if (!tv) {
        SettingsGroup(stringResource(R.string.settings_playback_background)) {
            SwitchRow(
                Icons.Outlined.Headphones,
                stringResource(R.string.settings_background_playback),
                stringResource(R.string.settings_background_playback_summary),
                settings.backgroundPlayback,
            ) { scope.launch { s.setBackgroundPlayback(it) } }
            SwitchRow(Icons.Outlined.PictureInPictureAlt, stringResource(R.string.settings_auto_pip), stringResource(R.string.settings_auto_pip_summary), settings.autoPip) {
                scope.launch { s.setAutoPip(it) }
            }
        }
    }
    SettingsGroup(stringResource(R.string.settings_playback_shorts)) {
        SwitchRow(
            Icons.AutoMirrored.Outlined.VolumeOff,
            stringResource(R.string.settings_shorts_muted),
            stringResource(R.string.settings_shorts_muted_summary),
            settings.shortsMuted,
        ) { scope.launch { s.setShortsMuted(it) } }
        SwitchRow(
            Icons.Outlined.Animation,
            stringResource(R.string.settings_animated_previews),
            stringResource(R.string.settings_animated_previews_summary),
            settings.animatedPreviews,
        ) { scope.launch { s.setAnimatedPreviews(it) } }
    }

    qualityDialog?.let { which ->
        val wifi = which == "wifi"
        ChoiceDialog(
            title = stringResource(if (wifi) R.string.settings_quality_wifi else R.string.settings_quality_mobile),
            options = VideoQuality.OPTIONS.map { it to qualityLabel(it) },
            selected = if (wifi) settings.qualityWifi else settings.qualityMobile,
            onSelect = { h -> scope.launch { if (wifi) s.setQualityWifi(h) else s.setQualityMobile(h) } },
            onDismiss = { qualityDialog = null },
        )
    }
}
