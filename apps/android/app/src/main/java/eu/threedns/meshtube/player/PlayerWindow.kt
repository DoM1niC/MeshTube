package eu.threedns.meshtube.player

import android.annotation.SuppressLint
import android.app.Activity
import android.app.PictureInPictureParams
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.view.OrientationEventListener
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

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

/** Bildschirm bleibt an, solange [on] (während der Wiedergabe – wie jeder Videoplayer). */
@Composable
fun KeepScreenOn(on: Boolean) {
    val view = LocalView.current
    DisposableEffect(view, on) {
        view.keepScreenOn = on
        onDispose { view.keepScreenOn = false }
    }
}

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
    // Wartet nach dem Vollbild auf „hochkant gehalten“; ein neues Vollbild beendet das Warten.
    val waiting = remember { arrayOfNulls<OrientationEventListener>(1) }
    DisposableEffect(fullscreen, landscapeVideo, forceLandscape, lockPortraitOnExit) {
        val activity = context.findActivity()
        val window = activity?.window
        if (fullscreen) {
            waiting[0]?.disable()
            waiting[0] = null
        }
        if (window != null) {
            val controller = WindowCompat.getInsetsController(window, view)
            if (fullscreen) {
                controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                controller.hide(WindowInsetsCompat.Type.systemBars())
                if (forceLandscape && landscapeVideo) activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            } else {
                controller.show(WindowInsetsCompat.Type.systemBars())
            }
        }
        onDispose {
            if (activity == null || !fullscreen) return@onDispose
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
                            if (waiting[0] === this) waiting[0] = null
                        }
                    }
                }
                if (listener.canDetectOrientation()) {
                    listener.enable()
                    waiting[0] = listener
                } else {
                    activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                }
            }
        }
    }
    // Seite verlassen: Leisten zurück, Drehung frei.
    DisposableEffect(Unit) {
        onDispose {
            val activity = context.findActivity() ?: return@onDispose
            val window = activity.window ?: return@onDispose
            WindowCompat.getInsetsController(window, view).show(WindowInsetsCompat.Type.systemBars())
        }
    }
}

/** Kann dieses Gerät Bild-im-Bild (nicht auf Fernsehern, nicht auf Geräten ohne die Funktion)? */
fun Context.supportsPip(): Boolean =
    packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE) &&
        !packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK)

/** Von Hand ins Bild-im-Bild (Knopf im Player). */
fun Activity.enterPip() {
    runCatching { enterPictureInPictureMode(PictureInPictureParams.Builder().setAspectRatio(PipController.aspect).build()) }
}
