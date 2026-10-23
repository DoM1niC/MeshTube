package eu.threedns.meshtube.ui.settings

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Login
import androidx.compose.material.icons.automirrored.outlined.Logout
import androidx.compose.material.icons.outlined.Badge
import androidx.compose.material.icons.outlined.Dns
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Password
import androidx.compose.material.icons.outlined.SwapHoriz
import androidx.compose.material.icons.outlined.Tv
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import eu.threedns.meshtube.R
import eu.threedns.meshtube.ui.components.SettingsGroup
import eu.threedns.meshtube.ui.components.SettingsRow
import eu.threedns.meshtube.ui.components.openBrowser
import eu.threedns.meshtube.ui.nav.ChangePassword
import eu.threedns.meshtube.ui.nav.ConnectDevice
import eu.threedns.meshtube.ui.nav.EditProfile
import eu.threedns.meshtube.ui.nav.Home
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Login
import eu.threedns.meshtube.ui.nav.Onboarding
import kotlinx.coroutines.launch
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** Konto: Profil, Passwort, Gerät verbinden, Instanz (wechseln), Abmelden. */
@Composable
internal fun AccountPage() {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val user by container.account.user.collectAsStateWithLifecycle()
    val config by container.account.config.collectAsStateWithLifecycle()
    var confirmSwitch by rememberSaveable { mutableStateOf(false) }
    var confirmLogout by rememberSaveable { mutableStateOf(false) }
    val instanceUrl = container.apiClient.instanceUrl
    val host = instanceUrl?.toHttpUrlOrNull()?.host.orEmpty()
    val u = user

    if (u != null) {
        SettingsGroup(stringResource(R.string.settings_profile)) {
            ClickRow(Icons.Outlined.Edit, stringResource(R.string.settings_edit_profile), stringResource(R.string.settings_edit_profile_summary)) {
                nav.open(EditProfile)
            }
            if (u.isLocal) {
                ClickRow(Icons.Outlined.Password, stringResource(R.string.settings_change_password), stringResource(R.string.settings_change_password_summary)) {
                    nav.open(ChangePassword)
                }
            }
            SettingsRow(
                stringResource(R.string.settings_sign_in_method),
                if (u.isLocal) stringResource(R.string.settings_sign_in_local, u.email) else stringResource(R.string.settings_sign_in_oidc),
                Icons.Outlined.Badge,
            )
        }
        // Am Fernseher selbst zeigt man den Code, statt einen einzugeben.
        if (!container.isTv) {
            SettingsGroup {
                ClickRow(Icons.Outlined.Tv, stringResource(R.string.settings_connect_device), stringResource(R.string.settings_connect_device_summary)) {
                    nav.open(ConnectDevice())
                }
            }
        }
    } else {
        SettingsGroup {
            ClickRow(Icons.AutoMirrored.Outlined.Login, stringResource(R.string.common_sign_in), stringResource(R.string.settings_guest_text)) {
                nav.open(Login())
            }
        }
    }

    SettingsGroup(stringResource(R.string.settings_instance)) {
        ClickRow(Icons.Outlined.Dns, config?.instanceName ?: host, host) {
            if (instanceUrl != null) openBrowser(context, instanceUrl)
        }
        ClickRow(Icons.Outlined.SwapHoriz, stringResource(R.string.settings_switch_instance), stringResource(R.string.settings_switch_instance_summary)) {
            confirmSwitch = true
        }
    }

    if (u != null) {
        SettingsGroup {
            ClickRow(
                Icons.AutoMirrored.Outlined.Logout,
                stringResource(R.string.settings_logout),
                stringResource(R.string.settings_logout_summary, u.displayName),
                titleColor = MaterialTheme.colorScheme.error,
            ) { confirmLogout = true }
        }
    }

    if (confirmSwitch) {
        ConfirmDialog(
            title = stringResource(R.string.settings_switch_instance),
            text = stringResource(R.string.settings_switch_instance_text),
            confirm = stringResource(R.string.settings_switch_instance_confirm),
            icon = Icons.Outlined.SwapHoriz,
            onConfirm = {
                // Im App-Bereich, nicht im Bildschirm: Das Abmelden soll fertig werden, auch wenn die Seite schon weg ist.
                container.scope.launch {
                    container.account.forgetInstance()
                    nav.resetTo(Onboarding)
                }
            },
            onDismiss = { confirmSwitch = false },
        )
    }
    if (confirmLogout) {
        ConfirmDialog(
            title = stringResource(R.string.settings_logout),
            text = stringResource(R.string.settings_logout_text),
            confirm = stringResource(R.string.settings_logout_confirm),
            icon = Icons.AutoMirrored.Outlined.Logout,
            onConfirm = {
                container.scope.launch {
                    container.account.logout()
                    nav.resetTo(Home())
                }
            },
            onDismiss = { confirmLogout = false },
        )
    }
}
