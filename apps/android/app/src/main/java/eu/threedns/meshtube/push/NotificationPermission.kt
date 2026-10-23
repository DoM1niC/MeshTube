package eu.threedns.meshtube.push

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/** Laufzeit-Erlaubnis für Benachrichtigungen (ab Android 13) – für Push, Upload-Fortschritt und App-Updates. */
object NotificationPermission {
    /** Muss noch gefragt werden? (Vor Android 13 gibt es die Erlaubnis nicht, Benachrichtigungen sind erlaubt.) */
    fun needsRequest(context: Context): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED

    /** Darf die App überhaupt Benachrichtigungen zeigen (Erlaubnis UND nicht in Android ausgeschaltet)? */
    fun enabled(context: Context): Boolean = NotificationManagerCompat.from(context).areNotificationsEnabled()

    /** Benachrichtigungs-Einstellungen der App in Android (Kanäle, ganz an/aus). */
    fun settingsIntent(context: Context): Intent =
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
}

/**
 * Fragt (ab Android 13, falls noch nötig) nach der Benachrichtigungs-Erlaubnis und ruft danach `onDone` – auch wenn gar
 * nicht gefragt werden musste oder die Frage abgelehnt wurde. Zum Beispiel nach der Anmeldung: erst fragen, dann weiter.
 */
@Composable
fun rememberNotificationPermissionRequest(): (onDone: () -> Unit) -> Unit {
    val context = LocalContext.current
    var pending by remember { mutableStateOf<(() -> Unit)?>(null) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        val next = pending
        pending = null
        next?.invoke()
    }
    return remember(launcher, context) {
        { onDone ->
            if (NotificationPermission.needsRequest(context)) {
                pending = onDone
                runCatching { launcher.launch(Manifest.permission.POST_NOTIFICATIONS) }.onFailure {
                    pending = null
                    onDone()
                }
            } else {
                onDone()
            }
        }
    }
}
