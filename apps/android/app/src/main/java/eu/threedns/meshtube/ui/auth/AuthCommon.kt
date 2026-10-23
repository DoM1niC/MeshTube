package eu.threedns.meshtube.ui.auth

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.nav.DeviceLogin
import eu.threedns.meshtube.ui.nav.Home
import eu.threedns.meshtube.ui.nav.Login
import eu.threedns.meshtube.ui.nav.Navigator
import eu.threedns.meshtube.ui.nav.Onboarding
import eu.threedns.meshtube.util.Strings

/**
 * Fehlertext für Anmelde-Bildschirme: Meldungen des Servers kommen schon übersetzt (INVALID_CREDENTIALS, BANNED,
 * EMAIL_UNVERIFIED, TOO_MANY_ATTEMPTS, EMAIL_TAKEN …); eigene Sätze nur für fehlendes Netz und die allgemeine Drossel.
 */
internal fun authErrorText(e: Throwable): String = when {
    e is ApiException && e.isNetwork -> Strings.get(R.string.auth_error_network)
    e is ApiException && e.status == 429 && e.code != "TOO_MANY_ATTEMPTS" -> Strings.get(R.string.auth_error_rate_limited)
    e is ApiException && e.status == 404 && e.code.startsWith("HTTP_") -> Strings.get(R.string.auth_error_unsupported)
    e is ApiException -> e.message
    else -> e.message ?: Strings.get(R.string.auth_error_unknown)
}

/**
 * Nach erfolgreicher Anmeldung: zurück zu der Seite, die sie wollte (Kommentieren, Abonnieren …). Lagen darunter nur
 * Onboarding bzw. nichts, geht es zur Startseite – sonst landete man wieder im Onboarding.
 */
internal fun Navigator.finishLogin() {
    val rest = backStack.filter { it !is Login && it != DeviceLogin }
    if (rest.isEmpty() || rest.last() == Onboarding) {
        resetTo(Home())
        return
    }
    while (backStack.lastOrNull().let { it is Login || it == DeviceLogin }) backStack.removeAt(backStack.lastIndex)
}

/** Gerätename für die Rückfrage am bestätigenden Gerät: „Google Pixel 9“, „Sony BRAVIA 4K“ … (höchstens 60 Zeichen). */
internal fun deviceName(): String {
    val maker = Build.MANUFACTURER.orEmpty().trim().replaceFirstChar { it.uppercase() }
    val model = Build.MODEL.orEmpty().trim()
    val name = if (model.startsWith(maker, ignoreCase = true) || maker.isEmpty()) model else "$maker $model"
    return name.ifBlank { "Android" }.take(60)
}

/**
 * SSO-Anmeldung im Browser starten: Custom Tab, sonst irgendein Browser. false = es gibt keinen (Fernseher ohne
 * Browser) – dann bleibt der Zahlencode.
 */
internal fun launchSso(context: Context, url: String): Boolean {
    val uri = url.toUri()
    return try {
        CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(context, uri)
        true
    } catch (_: ActivityNotFoundException) {
        try {
            context.startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            true
        } catch (_: ActivityNotFoundException) {
            false
        }
    }
}

/** Trennlinie mit „oder“ in der Mitte. */
@Composable
internal fun OrDivider(modifier: Modifier = Modifier) {
    Row(modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        HorizontalDivider(Modifier.weight(1f))
        Text(
            stringResource(R.string.auth_or),
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 12.dp),
        )
        HorizontalDivider(Modifier.weight(1f))
    }
}

/** Passwortfeld mit Anzeigen-Schalter; [newPassword] = Passwortmanager schlagen ein neues vor statt eines gespeicherten. */
@Composable
internal fun PasswordField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    isError: Boolean = false,
    supportingText: String? = null,
    newPassword: Boolean = false,
    imeAction: ImeAction = ImeAction.Done,
    onDone: () -> Unit = {},
) {
    var visible by rememberSaveable { mutableStateOf(false) }
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        modifier = modifier
            .fillMaxWidth()
            .semantics { contentType = if (newPassword) ContentType.NewPassword else ContentType.Password }.tvDpadExit(),
        enabled = enabled,
        singleLine = true,
        label = { Text(label) },
        isError = isError,
        supportingText = supportingText?.let { { Text(it) } },
        visualTransformation = if (visible) VisualTransformation.None else PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = imeAction, autoCorrectEnabled = false).tvSafe(),
        keyboardActions = KeyboardActions(onDone = { onDone() }, onGo = { onDone() }),
        trailingIcon = {
            IconButton(onClick = { visible = !visible }) {
                Icon(
                    if (visible) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility,
                    stringResource(if (visible) R.string.auth_password_hide else R.string.auth_password_show),
                )
            }
        },
    )
}
