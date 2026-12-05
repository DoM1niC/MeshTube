package eu.threedns.meshtube.player

import android.annotation.SuppressLint
import android.app.Activity
import android.app.PictureInPictureParams
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.view.OrientationEventListener
import android.view.View
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import eu.threedns.meshtube.util.bestEffort
import java.util.WeakHashMap

/*
 * Was der Player am Fenster ändert: Bildschirm an lassen, Vollbild (Querformat, Systemleisten weg), Bild-im-Bild.
 * Bewusst eigene kleine Bausteine, damit Watch- und Live-Seite sie gleich benutzen können.
 */

/** Die Activity hinter einem Compose-Kontext (der kann ein ContextWrapper sein, etwa im Dialog). */
fun Context.findActivity(): Activity? {
    var c: Context? = this
    while (c is ContextWrapper) {
        if (c is Activity) return c
        c = c.baseContext
    }
    return null
}

/**
 * Bildschirm bleibt an, solange [on] (während der Wiedergabe – wie jeder Videoplayer). Gezählt je View: Alle Seiten
 * teilen sich dieselbe View, und beim Wechsel Watch → Watch schaltete das „aus“ der verschwindenden Seite den
 * Bildschirm-an-Wunsch der neuen ab – das Display ging mitten im nächsten Video aus.
 */
@Composable
fun KeepScreenOn(on: Boolean) {
    val view = LocalView.current
    DisposableEffect(view, on) {
        if (!on) return@DisposableEffect onDispose { }
        val count = (screenOnRequests[view] ?: 0) + 1
        screenOnRequests[view] = count
        view.keepScreenOn = true
        onDispose {
            val left = (screenOnRequests[view] ?: 1) - 1
            if (left <= 0) {
                screenOnRequests.remove(view)
                view.keepScreenOn = false
            } else {
                screenOnRequests[view] = left
            }
        }
    }
}

/** Offene Bildschirm-an-Wünsche je View (nur Haupt-Thread). */
private val screenOnRequests = WeakHashMap<View, Int>()

/**
 * Vollbild: Systemleisten ausblenden (Wischen vom Rand holt sie kurz zurück); mit [forceLandscape] (Vollbild-Knopf)
 * dreht ein Querformat-Video ins Querformat. Endet das Vollbild, während das Bild quer steht, und ist
 * [lockPortraitOnExit] gesetzt (Handys), bleibt es hochkant gesperrt, bis das Gerät auch wirklich wieder hochkant
 * gehalten wird – sonst kippte ein quer gehaltenes Handy sofort zurück ins automatische Vollbild. Fernseher und große
 * Bildschirme drehen ohnehin nicht (Android 16 ignoriert den Wunsch dort).
 *
 * Die Sperre ist bewusst nur vorübergehend (Lint warnt vor gesperrten Activities allgemein): Sie gilt, solange das
 * Vollbild läuft bzw. bis das Gerät wieder hochkant gehalten wird, danach entscheidet wieder das System.
 */
@SuppressLint("SourceLockedOrientationActivity")
@Composable
fun FullscreenEffect(fullscreen: Boolean, landscapeVideo: Boolean, forceLandscape: Boolean = true, lockPortraitOnExit: Boolean = true) {
    val context = LocalContext.current
    val view = LocalView.current
    DisposableEffect(fullscreen, landscapeVideo, forceLandscape, lockPortraitOnExit) {
        val activity = context.findActivity()
        val window = activity?.window
        if (fullscreen) {
            FullscreenHosts.count++
            FullscreenHosts.stopWaiting()
        }
        if (window != null) {
            val controller = WindowCompat.getInsetsController(window, view)
            if (fullscreen) {
                controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                controller.hide(WindowInsetsCompat.Type.systemBars())
                if (forceLandscape && landscapeVideo) activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            } else if (FullscreenHosts.count == 0) {
                controller.show(WindowInsetsCompat.Type.systemBars())
            }
        }
        onDispose {
            if (activity == null || !fullscreen) return@onDispose
            FullscreenHosts.count = (FullscreenHosts.count - 1).coerceAtLeast(0)
            // Eine andere Seite ist (noch bzw. schon) im Vollbild – etwa das nächste Video per Autoplay, das während der
            // Übergangsanimation neben dieser steht: nichts zurücksetzen, sonst kippte es hochkant aus dem Vollbild.
            if (FullscreenHosts.count > 0) return@onDispose
            val landscapeNow = activity.resources.configuration.orientation == android.content.res.Configuration.ORIENTATION_LANDSCAPE
            if (!lockPortraitOnExit || !landscapeNow) {
                if (forceLandscape && landscapeVideo) activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            } else {
                // Vollbild endet: hochkant, bis das Gerät hochkant gehalten wird – dann wieder frei (Systemeinstellung).
                activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_USER_PORTRAIT
                val listener = object : OrientationEventListener(activity) {
                    override fun onOrientationChanged(orientation: Int) {
                        if (orientation == ORIENTATION_UNKNOWN) return
                        val portrait = orientation < 25 || orientation > 335 || orientation in 155..205
                        if (portrait) {
                            activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                            disable()
                            if (FullscreenHosts.waiting === this) FullscreenHosts.waiting = null
                        }
                    }
                }
                if (listener.canDetectOrientation()) {
                    listener.enable()
                    FullscreenHosts.waiting = listener
                } else {
                    activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                }
            }
        }
    }
    // Seite verlassen: Leisten zurück – außer eine andere Seite ist im Vollbild.
    DisposableEffect(Unit) {
        onDispose {
            if (FullscreenHosts.count > 0) return@onDispose
            val activity = context.findActivity() ?: return@onDispose
            val window = activity.window ?: return@onDispose
            WindowCompat.getInsetsController(window, view).show(WindowInsetsCompat.Type.systemBars())
        }
    }
}

/**
 * Vollbild-Ansprüche ALLER Seiten (Haupt-Thread) und der Wächter „wartet auf hochkant“ – prozessweit statt je Seite:
 * Sonst hob der Wächter einer verlassenen Seite später die Querformat-Sperre eines neuen Vollbilds auf.
 */
private object FullscreenHosts {
    var count = 0
    var waiting: OrientationEventListener? = null

    fun stopWaiting() {
        waiting?.disable()
        waiting = null
    }
}

/** Kann dieses Gerät Bild-im-Bild (nicht auf Fernsehern, nicht auf Geräten ohne die Funktion)? */
fun Context.supportsPip(): Boolean =
    packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE) &&
        !packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK)

/** Von Hand ins Bild-im-Bild (Knopf im Player). */
fun Activity.enterPip() {
    bestEffort { enterPictureInPictureMode(PictureInPictureParams.Builder().setAspectRatio(PipController.aspect).build()) }
}
