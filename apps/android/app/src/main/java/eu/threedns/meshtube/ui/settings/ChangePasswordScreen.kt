package eu.threedns.meshtube.ui.settings

import android.widget.Toast
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.ui.auth.PasswordField
import eu.threedns.meshtube.ui.components.SettingsGroup
import eu.threedns.meshtube.ui.components.SettingsItem
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import kotlinx.coroutines.launch

class ChangePasswordViewModel(private val container: AppContainer) : ViewModel() {
    var current by mutableStateOf("")
    var next by mutableStateOf("")
    var repeat by mutableStateOf("")
    var busy by mutableStateOf(false)
        private set

    /** Falsches aktuelles Passwort – gehört unter dieses Feld. */
    var currentWrong by mutableStateOf<String?>(null)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var done by mutableStateOf(false)
        private set

    val valid: Boolean get() = current.isNotEmpty() && next.length in 8..128 && next == repeat

    fun submit() {
        if (busy || !valid) return
        busy = true
        error = null
        currentWrong = null
        viewModelScope.launch {
            runCatching { container.api.changePassword(current, next) }
                .onSuccess { done = true }
                .onFailure { e ->
                    if (e is ApiException && e.code == "INVALID_CURRENT_PASSWORD") currentWrong = e.message else error = errorMessage(e)
                }
            busy = false
        }
    }
}

/** Passwort ändern (nur lokale Konten). Der Server meldet dabei alle anderen Geräte ab – das steht schon vorher da. */
@Composable
fun ChangePasswordScreen() {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val vm = viewModel { ChangePasswordViewModel(container) }
    LaunchedEffect(vm.done) {
        if (vm.done) {
            Toast.makeText(context, R.string.settings_password_changed, Toast.LENGTH_LONG).show()
            nav.back()
        }
    }
    SettingsScaffold(stringResource(R.string.settings_change_password)) {
        SettingsGroup(footer = stringResource(R.string.settings_change_password_hint)) {
            SettingsItem {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    PasswordField(
                        value = vm.current,
                        onValueChange = { vm.current = it },
                        label = stringResource(R.string.settings_password_current),
                        enabled = !vm.busy,
                        isError = vm.currentWrong != null,
                        supportingText = vm.currentWrong,
                        imeAction = ImeAction.Next,
                    )
                    PasswordField(
                        value = vm.next,
                        onValueChange = { vm.next = it },
                        label = stringResource(R.string.settings_password_new),
                        enabled = !vm.busy,
                        isError = vm.next.isNotEmpty() && vm.next.length < 8,
                        supportingText = stringResource(R.string.auth_password_hint),
                        newPassword = true,
                        imeAction = ImeAction.Next,
                    )
                    PasswordField(
                        value = vm.repeat,
                        onValueChange = { vm.repeat = it },
                        label = stringResource(R.string.settings_password_repeat),
                        enabled = !vm.busy,
                        isError = vm.repeat.isNotEmpty() && vm.repeat != vm.next,
                        supportingText = if (vm.repeat.isNotEmpty() && vm.repeat != vm.next) stringResource(R.string.settings_password_mismatch) else null,
                        newPassword = true,
                        imeAction = ImeAction.Done,
                        onDone = vm::submit,
                    )
                    vm.error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium) }
                    Spacer(Modifier.height(4.dp))
                    Button(
                        onClick = vm::submit,
                        enabled = vm.valid && !vm.busy,
                        modifier = Modifier.fillMaxWidth().height(48.dp),
                        shapes = ButtonDefaults.shapes(),
                    ) {
                        if (vm.busy) {
                            LoadingIndicator(Modifier.size(24.dp), color = MaterialTheme.colorScheme.onPrimary)
                        } else {
                            Text(stringResource(R.string.settings_change_password))
                        }
                    }
                }
            }
        }
    }
}
