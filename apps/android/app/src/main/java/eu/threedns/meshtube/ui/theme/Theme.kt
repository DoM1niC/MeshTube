package eu.threedns.meshtube.ui.theme

import android.app.Activity
import android.os.Build
import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.windowInsetsBottomHeight
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialExpressiveTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MotionScheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.core.graphics.ColorUtils
import androidx.core.view.WindowCompat
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.settings.ThemeMode

/** MeshTube-Rot (DEFAULT_ACCENT_COLOR aus @meshtube/shared) – gilt, solange die Instanz nichts anderes sagt. */
const val DEFAULT_ACCENT = 0xFFE11D48.toInt()

/** Zehn Abstufungen einer Akzentfarbe (50 hell … 900 dunkel). */
@Immutable
data class AccentPalette(
    val a50: Color,
    val a100: Color,
    val a200: Color,
    val a300: Color,
    val a400: Color,
    val a500: Color,
    val a600: Color,
    val a700: Color,
    val a800: Color,
    val a900: Color,
)

/** Abstufungen aus einer frei gewählten Farbe: Farbton bleibt, Helligkeit in festen Stufen (wie bei MeshUp). */
fun accentPalette(seed: Color): AccentPalette {
    val hsl = FloatArray(3)
    ColorUtils.colorToHSL(seed.toArgb(), hsl)
    val hue = hsl[0]
    val sat = hsl[1].coerceIn(0.25f, 1f)
    val base = hsl[2].coerceIn(0.32f, 0.5f)
    fun tone(l: Float, s: Float = sat) = Color(ColorUtils.HSLToColor(floatArrayOf(hue, s.coerceIn(0f, 1f), l)))
    return AccentPalette(
        a50 = tone(0.95f, sat * 0.9f),
        a100 = tone(0.86f, sat * 0.9f),
        a200 = tone(0.76f),
        a300 = tone(0.65f),
        a400 = tone(0.55f),
        a500 = tone(base),
        a600 = tone(base - 0.07f),
        a700 = tone(base - 0.14f),
        a800 = tone(base - 0.21f),
        a900 = tone(maxOf(0.08f, base - 0.29f)),
    )
}

/** Voreinstellung für die Akzentfarbe: Name als Text-Ressource, Farbe als ARGB (0 = Farbe der Instanz). */
data class AccentPreset(@StringRes val label: Int, val argb: Int)

/** Voreinstellungen für die Akzentfarbe (0 = Farbe der Instanz). */
val ACCENT_PRESETS: List<AccentPreset> = listOf(
    AccentPreset(R.string.settings_accent_instance, 0),
    AccentPreset(R.string.settings_accent_red, 0xFFD32F2F.toInt()),
    AccentPreset(R.string.settings_accent_orange, 0xFFEF6C00.toInt()),
    AccentPreset(R.string.settings_accent_yellow, 0xFFF9A825.toInt()),
    AccentPreset(R.string.settings_accent_green, 0xFF2E7D32.toInt()),
    AccentPreset(R.string.settings_accent_teal, 0xFF00897B.toInt()),
    AccentPreset(R.string.settings_accent_blue, 0xFF0078D4.toInt()),
    AccentPreset(R.string.settings_accent_indigo, 0xFF3949AB.toInt()),
    AccentPreset(R.string.settings_accent_purple, 0xFF7B1FA2.toInt()),
    AccentPreset(R.string.settings_accent_pink, 0xFFD81B60.toInt()),
    AccentPreset(R.string.settings_accent_graphite, 0xFF546E7A.toInt()),
)

/**
 * Farben, die Material 3 nicht abdeckt: Live-Rot, Flächen über Videobildern (immer dunkel, unabhängig vom Design),
 * Platzhalter für Vorschaubilder.
 */
@Immutable
data class MeshTubeColors(
    /** „LIVE“-Abzeichen und Live-Ring um Kanalbilder. */
    val live: Color,
    val onLive: Color,
    /** Halbdurchsichtige Fläche über einem Video (Dauer-Plakette, Steuerleiste, Shorts-Aktionen). */
    val scrim: Color,
    val onVideo: Color,
    val onVideoVariant: Color,
    /** Hintergrund, solange ein Vorschaubild lädt. */
    val placeholder: Color,
    /** Fortschritt „schon gesehen“ unter einem Vorschaubild. */
    val watched: Color,
    /** Like-Herz/Daumen aktiv. */
    val liked: Color,
)

private fun meshTubeColors(scheme: ColorScheme, dark: Boolean) = MeshTubeColors(
    live = Color(0xFFE11D48),
    onLive = Color.White,
    scrim = Color.Black.copy(alpha = 0.6f),
    onVideo = Color.White,
    onVideoVariant = Color.White.copy(alpha = 0.75f),
    placeholder = if (dark) scheme.surfaceContainerHigh else scheme.surfaceContainerHighest,
    watched = scheme.primary,
    liked = scheme.primary,
)

internal fun lightScheme(p: AccentPalette) = lightColorScheme(
    primary = p.a600,
    onPrimary = Color.White,
    primaryContainer = p.a100,
    onPrimaryContainer = p.a900,
    secondary = p.a700,
    onSecondary = Color.White,
    secondaryContainer = lerp(Color.White, p.a300, 0.22f),
    onSecondaryContainer = p.a800,
    tertiary = p.a700,
    onTertiary = Color.White,
    background = Color.White,
    onBackground = Color(0xFF0F0F0F),
    surface = Color.White,
    onSurface = Color(0xFF0F0F0F),
    surfaceVariant = Color(0xFFF2F2F2),
    onSurfaceVariant = Color(0xFF606060),
    surfaceContainerLowest = Color.White,
    surfaceContainerLow = Color(0xFFF9F9F9),
    surfaceContainer = Color(0xFFF2F2F2),
    surfaceContainerHigh = Color(0xFFECECEC),
    surfaceContainerHighest = Color(0xFFE5E5E5),
    outline = Color(0xFFCCCCCC),
    outlineVariant = Color(0xFFE5E5E5),
    error = Color(0xFFB3261E),
)

internal fun darkScheme(p: AccentPalette) = darkColorScheme(
    primary = p.a300,
    onPrimary = p.a900,
    primaryContainer = p.a800,
    onPrimaryContainer = p.a100,
    secondary = p.a200,
    onSecondary = p.a900,
    secondaryContainer = lerp(Color(0xFF0F0F0F), p.a500, 0.28f),
    onSecondaryContainer = p.a50,
    tertiary = p.a200,
    onTertiary = p.a900,
    background = Color(0xFF0F0F0F),
    onBackground = Color(0xFFF1F1F1),
    surface = Color(0xFF0F0F0F),
    onSurface = Color(0xFFF1F1F1),
    surfaceVariant = Color(0xFF272727),
    onSurfaceVariant = Color(0xFFAAAAAA),
    surfaceContainerLowest = Color(0xFF0A0A0A),
    surfaceContainerLow = Color(0xFF151515),
    surfaceContainer = Color(0xFF1C1C1C),
    surfaceContainerHigh = Color(0xFF242424),
    surfaceContainerHighest = Color(0xFF2E2E2E),
    outline = Color(0xFF4A4A4A),
    outlineVariant = Color(0xFF303030),
    error = Color(0xFFF2B8B5),
)

val LocalMeshTubeColors = staticCompositionLocalOf { meshTubeColors(darkScheme(accentPalette(Color(DEFAULT_ACCENT))), true) }
val LocalAccent = staticCompositionLocalOf { accentPalette(Color(DEFAULT_ACCENT)) }
val LocalDarkTheme = staticCompositionLocalOf { true }

object MeshTubeTheme {
    val colors: MeshTubeColors
        @Composable get() = LocalMeshTubeColors.current

    /** Akzentfarbe in Abstufungen – von der Instanz, frei gewählt oder vom System (Material You). */
    val accent: AccentPalette
        @Composable get() = LocalAccent.current

    val isDark: Boolean
        @Composable get() = LocalDarkTheme.current
}

@Composable
fun isDarkTheme(mode: Int): Boolean = when (mode) {
    ThemeMode.LIGHT -> false
    ThemeMode.DARK -> true
    else -> isSystemInDarkTheme()
}

/**
 * Design der App: [mode] (System/Hell/Dunkel), [dynamic] = Farben vom System (Material You, ab Android 12),
 * sonst [accent] (ARGB, 0 = Farbe der Instanz [instanceAccent]). Material 3 Expressive mit federnden Bewegungen.
 */
@Composable
fun MeshTubeAppTheme(
    mode: Int = ThemeMode.SYSTEM,
    dynamic: Boolean = false,
    accent: Int = 0,
    instanceAccent: Int = DEFAULT_ACCENT,
    forceDark: Boolean = false,
    content: @Composable () -> Unit,
) {
    val dark = forceDark || isDarkTheme(mode)
    val view = LocalView.current
    val context = LocalContext.current
    val barIcons = remember { SystemBarIcons() }
    // Dunkle Symbole im hellen Design, solange kein schwarzer Bildschirm (Player, Shorts) helle verlangt.
    val lightBars = !dark && barIcons.lightIconRequests == 0
    if (!view.isInEditMode) {
        SideEffect {
            val window = (view.context as? Activity)?.window ?: return@SideEffect
            val controller = WindowCompat.getInsetsController(window, view)
            controller.isAppearanceLightStatusBars = lightBars
            controller.isAppearanceLightNavigationBars = lightBars
        }
    }
    val useDynamic = dynamic && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
    val dynamicScheme = if (useDynamic) {
        if (dark) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
    } else {
        null
    }
    val seed = if (accent != 0) accent else instanceAccent
    val palette = remember(seed, dynamicScheme?.primary, dark) {
        when {
            dynamicScheme != null -> accentPalette(if (dark) dynamicScheme.primaryContainer else dynamicScheme.primary)
            else -> accentPalette(Color(seed))
        }
    }
    val scheme = dynamicScheme ?: if (dark) darkScheme(palette) else lightScheme(palette)
    val extra = remember(scheme, dark) { meshTubeColors(scheme, dark) }
    CompositionLocalProvider(
        LocalMeshTubeColors provides extra,
        LocalAccent provides palette,
        LocalDarkTheme provides dark,
        LocalSystemBarIcons provides barIcons,
    ) {
        MaterialExpressiveTheme(colorScheme = scheme, motionScheme = MotionScheme.expressive(), content = content)
    }
}

/**
 * Wer im Fenster gerade helle Symbole in den Systemleisten braucht – gezählt statt gemerkt: Beim Wechsel zwischen zwei
 * schwarzen Bildschirmen (Shorts → Video) sind beide kurz zugleich da, die Symbole bleiben dabei hell.
 */
@Stable
class SystemBarIcons internal constructor() {
    internal var lightIconRequests by mutableIntStateOf(0)
}

val LocalSystemBarIcons = staticCompositionLocalOf<SystemBarIcons?> { null }

/** Helle Symbole in Status- und Navigationsleiste, solange der aufrufende Bildschirm zu sehen ist (Player, Shorts). */
@Composable
fun LightSystemBarIcons() {
    val icons = LocalSystemBarIcons.current ?: return
    DisposableEffect(icons) {
        icons.lightIconRequests++
        onDispose { icons.lightIconRequests-- }
    }
}

/**
 * Fester Hintergrund unter der System-Navigationsleiste. Die App zeichnet randlos (ab targetSdk 35 Pflicht), und bei
 * Gestennavigation ist die Leiste sonst durchsichtig: Beim Scrollen lief der Inhalt sichtbar darunter durch. Auf
 * normalen Seiten in der Farbe der unteren App-Leiste (NavigationBar = surfaceContainer, so gehen beide nahtlos
 * ineinander über), auf dunklen Seiten (Shorts, Player – sie fordern helle Symbole an) schwarz. Im Vollbild sind die
 * Systemleisten ausgeblendet, die Höhe ist dann 0.
 */
@Composable
fun NavigationBarScrim(modifier: Modifier = Modifier) {
    val darkScreen = (LocalSystemBarIcons.current?.lightIconRequests ?: 0) > 0
    Box(
        modifier
            .fillMaxWidth()
            .windowInsetsBottomHeight(WindowInsets.navigationBars)
            .background(if (darkScreen) Color.Black else MaterialTheme.colorScheme.surfaceContainer),
    )
}
