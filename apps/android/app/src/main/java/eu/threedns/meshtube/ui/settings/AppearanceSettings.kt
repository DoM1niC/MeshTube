package eu.threedns.meshtube.ui.settings

import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.outlined.Colorize
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.settings.AppSettings
import eu.threedns.meshtube.data.settings.ThemeMode
import eu.threedns.meshtube.ui.components.SettingsGroup
import eu.threedns.meshtube.ui.components.SettingsItem
import eu.threedns.meshtube.ui.components.SettingsSwitch
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.theme.ACCENT_PRESETS
import eu.threedns.meshtube.ui.theme.DEFAULT_ACCENT
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** Darstellung: Design (System/Hell/Dunkel) und Farbe. */
@Composable
internal fun AppearancePage() {
    val container = LocalContainer.current
    val settings by container.settings.settings.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    SettingsGroup(stringResource(R.string.settings_theme)) {
        listOf(
            ThemeMode.SYSTEM to R.string.settings_theme_system,
            ThemeMode.LIGHT to R.string.settings_theme_light,
            ThemeMode.DARK to R.string.settings_theme_dark,
        ).forEach { (mode, label) ->
            SettingsItem(Modifier.clickable { scope.launch { container.settings.setTheme(mode) } }, padded = false) {
                Row(Modifier.padding(horizontal = 4.dp, vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                    RadioButton(selected = settings.theme == mode, onClick = { scope.launch { container.settings.setTheme(mode) } })
                    Spacer(Modifier.width(8.dp))
                    Text(stringResource(label), style = MaterialTheme.typography.bodyLarge)
                }
            }
        }
    }
    ThemeColorSection(settings, scope)
}

/**
 * Akzentfarbe wie bei MeshUp: Material You vom System (ab Android 12), Voreinstellungen – die erste ist die Farbe der
 * Instanz – oder eine eigene Farbe über Farbton, Sättigung und Helligkeit.
 */
@Composable
private fun ThemeColorSection(settings: AppSettings, scope: CoroutineScope) {
    val container = LocalContainer.current
    val s = container.settings
    val config by container.account.config.collectAsStateWithLifecycle()
    val instanceAccent = Color(config?.accentArgb ?: DEFAULT_ACCENT)
    val dynamicAvailable = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
    var custom by rememberSaveable { mutableStateOf(false) }
    val enabled = !(settings.dynamicColor && dynamicAvailable)
    SettingsGroup(stringResource(R.string.settings_color)) {
        SettingsSwitch(
            stringResource(R.string.settings_dynamic_color),
            stringResource(if (dynamicAvailable) R.string.settings_dynamic_color_summary else R.string.settings_dynamic_color_unavailable),
            checked = settings.dynamicColor && dynamicAvailable,
            enabled = dynamicAvailable,
        ) { scope.launch { s.setDynamicColor(it) } }
        SettingsItem(padded = false) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                ACCENT_PRESETS.forEach { (label, argb) ->
                    val color = if (argb == 0) instanceAccent else Color(argb)
                    Swatch(color, selected = enabled && settings.accentColor == argb, enabled = enabled, label = stringResource(label)) {
                        scope.launch { s.setAccentColor(argb) }
                    }
                }
                val isCustom = settings.accentColor != 0 && ACCENT_PRESETS.none { it.argb == settings.accentColor }
                Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.widthIn(min = 52.dp)) {
                    Box(
                        Modifier
                            .size(44.dp)
                            .clip(CircleShape)
                            .background(Brush.sweepGradient(listOf(Color.Red, Color.Yellow, Color.Green, Color.Cyan, Color.Blue, Color.Magenta, Color.Red)))
                            .then(if (isCustom && enabled) Modifier.border(3.dp, MaterialTheme.colorScheme.onSurface, CircleShape) else Modifier)
                            .clickable(enabled = enabled) { custom = true },
                        contentAlignment = Alignment.Center,
                    ) { Icon(Icons.Outlined.Colorize, stringResource(R.string.settings_custom_color), tint = Color.White) }
                    Text(
                        stringResource(R.string.settings_custom_color_short),
                        fontSize = 11.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(top = 4.dp),
                        maxLines = 1,
                    )
                }
            }
            Text(
                stringResource(if (enabled) R.string.settings_accent_info else R.string.settings_accent_dynamic_info),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 14.dp),
            )
        }
    }
    if (custom) {
        CustomColorDialog(
            initial = if (settings.accentColor != 0) Color(settings.accentColor) else instanceAccent,
            onDismiss = { custom = false },
        ) { color ->
            custom = false
            scope.launch { s.setAccentColor(color.toArgb()) }
        }
    }
}

@Composable
private fun Swatch(color: Color, selected: Boolean, enabled: Boolean, label: String, onClick: () -> Unit) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.widthIn(min = 52.dp)) {
        Box(
            Modifier
                .size(44.dp)
                .clip(CircleShape)
                .background(if (enabled) color else color.copy(alpha = 0.35f))
                .then(if (selected) Modifier.border(3.dp, MaterialTheme.colorScheme.onSurface, CircleShape) else Modifier)
                .clickable(enabled = enabled, onClick = onClick),
            contentAlignment = Alignment.Center,
        ) {
            if (selected) Icon(Icons.Filled.Check, label, tint = if (color.luminance() > 0.5f) Color.Black else Color.White)
        }
        Text(label, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp), maxLines = 1)
    }
}

/** Eigene Farbe über Farbton, Sättigung und Helligkeit (Grenzen wie bei MeshUp: nie so blass oder dunkel, dass Text verschwindet). */
@Composable
private fun CustomColorDialog(initial: Color, onDismiss: () -> Unit, onPick: (Color) -> Unit) {
    val hsv = remember { FloatArray(3).also { android.graphics.Color.colorToHSV(initial.toArgb(), it) } }
    val hue = remember { SliderState(hsv[0], trackRange = 0f..359f) }
    val sat = remember { SliderState(hsv[1].coerceIn(0.3f, 1f), trackRange = 0.3f..1f) }
    val brightness = remember { SliderState(hsv[2].coerceIn(0.35f, 0.95f), trackRange = 0.35f..0.95f) }
    val color = Color(android.graphics.Color.HSVToColor(floatArrayOf(hue.value, sat.value, brightness.value)))
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.settings_custom_color)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Box(
                    Modifier
                        .fillMaxWidth()
                        .height(56.dp)
                        .clip(RoundedCornerShape(16.dp))
                        .background(color),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        stringResource(R.string.settings_color_preview),
                        color = if (color.luminance() > 0.5f) Color.Black else Color.White,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                Spacer(Modifier.height(16.dp))
                Text(stringResource(R.string.settings_color_hue), style = MaterialTheme.typography.labelLarge)
                Box(
                    Modifier
                        .fillMaxWidth()
                        .height(8.dp)
                        .clip(RoundedCornerShape(50))
                        .background(Brush.horizontalGradient((0..6).map { Color(android.graphics.Color.HSVToColor(floatArrayOf(it * 60f, 1f, 1f))) })),
                )
                Slider(state = hue, onValueChange = { hue.value = it })
                Text(stringResource(R.string.settings_color_saturation), style = MaterialTheme.typography.labelLarge)
                Slider(state = sat, onValueChange = { sat.value = it })
                Text(stringResource(R.string.settings_color_brightness), style = MaterialTheme.typography.labelLarge)
                Slider(state = brightness, onValueChange = { brightness.value = it })
            }
        },
        confirmButton = { TextButton(onClick = { onPick(color) }) { Text(stringResource(R.string.settings_apply)) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.common_cancel)) } },
    )
}
