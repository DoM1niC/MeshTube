package eu.threedns.meshtube.ui.studio.channels

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.DeleteForever
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.material3.Icon
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Login
import eu.threedns.meshtube.util.Strings

/*
 * Kleine Bausteine, die mehrere Studio-Bildschirme dieses Bereichs teilen: Meldungstexte aus Coroutinen, Abzeichen,
 * „bitte anmelden“ und die Rückfrage vor dem Löschen eines Kanals.
 */

/** Gleiche Regel wie der Server (`channelHandleSchema`): 3–30 Zeichen, Kleinbuchstaben, Ziffern, . _ - (nicht am Rand). */
internal val HANDLE_PATTERN = Regex("^[a-z0-9][a-z0-9._-]{1,28}[a-z0-9]$")

/** Eingabe eines Handles säubern: ohne @ und Leerzeichen, klein geschrieben, höchstens 30 Zeichen. */
internal fun normalizeHandleInput(value: String): String = value.trim().removePrefix("@").replace(" ", "").lowercase().take(30)

/** Fehlertext außerhalb von Compose: Meldung des Servers (schon übersetzt), kein Netz verständlich. */
internal fun messageOf(e: Throwable): String = when {
    e is ApiException && e.isNetwork -> Strings.get(R.string.common_error_network_text)
    else -> e.message?.takeIf { it.isNotBlank() } ?: Strings.get(R.string.common_error_unknown)
}

/** Kleines Abzeichen („Standard“, „Bearbeiter“, „Fertig“ …). */
@Composable
internal fun Pill(
    text: String,
    modifier: Modifier = Modifier,
    container: Color = MaterialTheme.colorScheme.secondaryContainer,
    content: Color = MaterialTheme.colorScheme.onSecondaryContainer,
) {
    Surface(shape = CircleShape, color = container, contentColor = content, modifier = modifier) {
        Text(
            text,
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
        )
    }
}

/** Studio nur angemeldet: für Gäste (etwa über einen geteilten Link) ein Hinweis mit „Anmelden“. */
@Composable
internal fun StudioSignInBox() {
    val nav = LocalNavigator.current
    EmptyBox(
        stringResource(R.string.studio_channels_sign_in),
        stringResource(R.string.studio_channels_sign_in_text),
        icon = Icons.Outlined.Lock,
        action = stringResource(R.string.common_sign_in) to { nav.open(Login()) },
    )
}

/**
 * Kanal löschen – bewusst umständlich: Der Kanal geht samt ALLER Videos, Kommentare und Abonnenten verloren, deshalb
 * muss das Handle zur Bestätigung eingetippt werden (ein versehentlicher Doppeltipp reicht nicht).
 */
@Composable
internal fun DeleteChannelDialog(name: String, handle: String, onConfirm: () -> Unit, onDismiss: () -> Unit) {
    var typed by rememberSaveable { mutableStateOf("") }
    val matches = normalizeHandleInput(typed) == handle.lowercase()
    AlertDialog(
        onDismissRequest = onDismiss,
        icon = { Icon(Icons.Outlined.DeleteForever, null, tint = MaterialTheme.colorScheme.error) },
        title = { Text(stringResource(R.string.studio_channels_delete_title)) },
        text = {
            Column {
                Text(stringResource(R.string.studio_channels_delete_text, name))
                OutlinedTextField(
                    value = typed,
                    onValueChange = { typed = it.take(40) },
                    singleLine = true,
                    label = { Text(stringResource(R.string.studio_channels_delete_type, handle)) },
                    prefix = { Text("@") },
                    modifier = Modifier.fillMaxWidth().padding(top = 16.dp).tvDpadExit(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii, imeAction = ImeAction.Done, autoCorrectEnabled = false).tvSafe(),
                    keyboardActions = KeyboardActions(onDone = {
                        if (matches) {
                            onDismiss()
                            onConfirm()
                        }
                    }),
                )
            }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    onDismiss()
                    onConfirm()
                },
                enabled = matches,
            ) { Text(stringResource(R.string.studio_channels_delete_confirm), color = if (matches) MaterialTheme.colorScheme.error else Color.Unspecified) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.common_cancel)) } },
    )
}
