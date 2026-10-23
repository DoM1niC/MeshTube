package eu.threedns.meshtube.ui.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.outlined.NotificationsActive
import androidx.compose.material.icons.outlined.NotificationsNone
import androidx.compose.material.icons.outlined.NotificationsOff
import androidx.compose.material.icons.outlined.PersonRemove
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import android.widget.Toast
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.SubscriptionStatus
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import kotlinx.coroutines.launch

/**
 * „Abonnieren“ bzw. „Abonniert ▾“ mit Glocke (Alle / Personalisiert / Keine / Abo beenden) – wie der SubscribeButton
 * im Web. Abonniert wird mit der KANAL-ID. Gäste landen bei der Anmeldung; der eigene Kanal zeigt keinen Knopf.
 * [onChange] meldet den neuen Zustand (z. B. für die Abonnentenzahl).
 */
@Composable
fun SubscribeButton(channelId: String, modifier: Modifier = Modifier, onChange: ((Boolean) -> Unit)? = null) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val user by container.account.user.collectAsStateWithLifecycle()
    var status by remember(channelId) { mutableStateOf<SubscriptionStatus?>(null) }
    var busy by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }

    LaunchedEffect(channelId, user?.id) {
        status = if (user == null) SubscriptionStatus() else runCatching { container.api.subscriptionStatus(channelId) }.getOrNull()
    }
    val s = status ?: SubscriptionStatus()
    if (s.isOwner) return

    val unknownError = stringResource(R.string.common_error_unknown)
    fun failed(e: Throwable) = Toast.makeText(context, e.message ?: unknownError, Toast.LENGTH_SHORT).show()

    if (!s.subscribed) {
        Button(
            onClick = {
                if (!requireLogin(container, nav) || busy) return@Button
                busy = true
                scope.launch {
                    runCatching { container.api.subscribe(channelId) }
                        .onSuccess {
                            status = s.copy(subscribed = true, notifyLevel = it.notifyLevel ?: s.notifyLevel)
                            onChange?.invoke(true)
                        }
                        .onFailure(::failed)
                    busy = false
                }
            },
            enabled = !busy,
            shapes = ButtonDefaults.shapes(),
            modifier = modifier,
        ) { Text(stringResource(R.string.subscribe)) }
    } else {
        Box(modifier) {
            FilledTonalButton(onClick = { menu = true }, enabled = !busy, shapes = ButtonDefaults.shapes()) {
                Icon(bellIcon(s.notifyLevel), null, Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text(stringResource(R.string.subscribed))
                Icon(Icons.Filled.KeyboardArrowDown, null, Modifier.size(18.dp))
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }, shape = PopupMenuShape) {
                listOf(
                    "all" to R.string.subscribe_notify_all,
                    "personalized" to R.string.subscribe_notify_personalized,
                    "none" to R.string.subscribe_notify_none,
                ).forEach { (level, label) ->
                    DropdownMenuItem(
                        text = { Text(stringResource(label)) },
                        leadingIcon = { Icon(bellIcon(level), null) },
                        trailingIcon = if (s.notifyLevel == level) ({ Text("✓") }) else null,
                        onClick = {
                            menu = false
                            scope.launch {
                                runCatching { container.api.setNotifyLevel(channelId, level) }
                                    .onSuccess { status = s.copy(notifyLevel = level) }
                                    .onFailure(::failed)
                            }
                        },
                    )
                }
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.subscribe_unsubscribe)) },
                    leadingIcon = { Icon(Icons.Outlined.PersonRemove, null) },
                    onClick = {
                        menu = false
                        busy = true
                        scope.launch {
                            runCatching { container.api.unsubscribe(channelId) }
                                .onSuccess {
                                    status = s.copy(subscribed = false)
                                    onChange?.invoke(false)
                                }
                                .onFailure(::failed)
                            busy = false
                        }
                    },
                )
            }
        }
    }
}

private fun bellIcon(level: String): ImageVector = when (level) {
    "all" -> Icons.Outlined.NotificationsActive
    "none" -> Icons.Outlined.NotificationsOff
    else -> Icons.Outlined.NotificationsNone
}

