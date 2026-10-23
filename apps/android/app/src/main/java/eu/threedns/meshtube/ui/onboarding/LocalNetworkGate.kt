package eu.threedns.meshtube.ui.onboarding

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.account.AccountManager
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

private const val PERMISSION = "android.permission.ACCESS_LOCAL_NETWORK"

/** Android 17 (API 37) macht „Geräte im lokalen Netzwerk“ zur Laufzeit-Erlaubnis. */
private const val LOCAL_NETWORK_SDK = 37

/**
 * Fehlt für die gewählte Instanz die Erlaubnis fürs lokale Netz? Das Onboarding fragt beim Verbinden – aber wer von
 * der alten App kommt (Anmeldung übernommen) oder die Erlaubnis später entzogen hat, landet nie dort.
 */
fun needsLocalNetworkPermission(context: Context, instanceUrl: String?): Boolean =
    instanceUrl != null && Build.VERSION.SDK_INT >= LOCAL_NETWORK_SDK && AccountManager.isLocalNetwork(instanceUrl) &&
        ContextCompat.checkSelfPermission(context, PERMISSION) != PackageManager.PERMISSION_GRANTED

/**
 * Bildschirm VOR der App, solange die Erlaubnis fehlt: erklären, fragen, dann weiter (auch bei „Nein“ – dann sagen die
 * Seiten selbst, dass der Server nicht erreichbar ist). [onDone] = entschieden, die App darf laden.
 */
@Composable
fun LocalNetworkGate(instanceUrl: String, onDone: () -> Unit) {
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { onDone() }
    val host = instanceUrl.toHttpUrlOrNull()?.host ?: instanceUrl
    Box(
        Modifier
            .fillMaxSize()
            .safeDrawingPadding()
            .padding(24.dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            Modifier.widthIn(max = 480.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            AppLogo(size = 72.dp)
            Text(stringResource(R.string.onboarding_local_title), style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center)
            Text(
                stringResource(R.string.onboarding_local_text, host),
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
            )
            Button(onClick = { launcher.launch(PERMISSION) }, shapes = ButtonDefaults.shapes()) {
                Text(stringResource(R.string.onboarding_local_continue))
            }
            TextButton(onClick = onDone) { Text(stringResource(R.string.common_cancel)) }
        }
    }
}
