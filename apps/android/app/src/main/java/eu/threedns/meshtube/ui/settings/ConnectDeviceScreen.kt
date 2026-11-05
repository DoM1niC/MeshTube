package eu.threedns.meshtube.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Dialpad
import androidx.compose.material.icons.outlined.Tv
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.ui.components.SettingsGroup
import eu.threedns.meshtube.ui.components.SettingsItem
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.cast.CastScreensGroup
import eu.threedns.meshtube.ui.nav.ConnectDevice
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Login
import eu.threedns.meshtube.util.Strings
import kotlinx.coroutines.launch

/**
 * „Gerät verbinden“ (wie `/tv` im Web): 8 Ziffern → erst als Anmeldecode nachschlagen, sonst als Kopplungscode eines
 * Fernsehers (beide Code-Räume überschneiden sich nicht) → Rückfrage → bestätigen/ablehnen.
 */
class ConnectDeviceViewModel(private val container: AppContainer, initial: String?) : ViewModel() {
    enum class Step { ENTER, CONFIRM, DONE, DENIED }
    enum class Kind { LOGIN, LINK }

    var input by mutableStateOf(TextFieldValue(format(digitsOf(initial.orEmpty()))))
        private set
    var step by mutableStateOf(Step.ENTER)
        private set
    var kind by mutableStateOf(Kind.LOGIN)
        private set
    var device by mutableStateOf("")
        private set
    var busy by mutableStateOf(false)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    private var code = ""

    val digits: String get() = digitsOf(input.text)

    init {
        // Aus dem QR-Code des Fernsehers (App-Link /tv?code=…): gleich nachschlagen.
        if (digits.length == 8 && container.account.loggedIn) lookup()
    }

    fun onInput(value: TextFieldValue) {
        val d = digitsOf(value.text)
        val text = format(d)
        input = TextFieldValue(text, TextRange(text.length))
        error = null
        if (d.length == 8 && !busy) lookup()
    }

    fun lookup() {
        if (busy || digits.length != 8) return
        busy = true
        error = null
        viewModelScope.launch {
            try {
                val login = runCatching { container.api.deviceLookup(digits) }
                val info = login.getOrNull()
                if (info != null) {
                    kind = Kind.LOGIN
                    code = info.userCode
                    device = info.deviceName.ifBlank { Strings.get(R.string.settings_connect_unknown_device) }
                    step = Step.CONFIRM
                    return@launch
                }
                val failure = login.exceptionOrNull()
                if (failure is ApiException && failure.isNetwork) {
                    error = Strings.get(R.string.common_error_network_text)
                    return@launch
                }
                // Kein Anmeldecode – vielleicht der Kopplungscode eines Fernsehers.
                val link = runCatching { container.api.castLinkLookup(digits) }.getOrNull()
                if (link != null) {
                    kind = Kind.LINK
                    code = link.code
                    device = link.screen.name.ifBlank { Strings.get(R.string.settings_connect_unknown_device) }
                    step = Step.CONFIRM
                } else {
                    error = Strings.get(R.string.settings_connect_invalid)
                }
            } finally {
                busy = false
            }
        }
    }

    fun decide(approve: Boolean) {
        // Kopplung ablehnen braucht keinen Server: Der Code verfällt von selbst.
        if (kind == Kind.LINK && !approve) {
            step = Step.DENIED
            return
        }
        busy = true
        error = null
        viewModelScope.launch {
            runCatching {
                when {
                    kind == Kind.LINK -> container.api.castLinkConfirm(code)
                    approve -> container.api.deviceApprove(code)
                    else -> container.api.deviceDeny(code)
                }
            }.onSuccess { step = if (approve) Step.DONE else Step.DENIED }
                .onFailure { e ->
                    error = if (e is ApiException && e.isNetwork) errorMessage(e) else Strings.get(R.string.settings_connect_invalid)
                    step = Step.ENTER
                }
            busy = false
        }
    }

    fun another() {
        input = TextFieldValue("")
        device = ""
        error = null
        kind = Kind.LOGIN
        step = Step.ENTER
    }

    companion object {
        fun digitsOf(text: String): String = text.filter(Char::isDigit).take(8)

        /** „12345678“ → „1234-5678“ (wie der Fernseher ihn zeigt). */
        fun format(digits: String): String = if (digits.length > 4) "${digits.take(4)}-${digits.drop(4)}" else digits
    }
}

@Composable
fun ConnectDeviceScreen(route: ConnectDevice) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val user by container.account.user.collectAsStateWithLifecycle()
    val vm = viewModel { ConnectDeviceViewModel(container, route.code) }

    SettingsScaffold(stringResource(R.string.settings_connect_device)) {
        val u = user
        if (u == null) {
            SettingsGroup {
                SettingsItem {
                    Text(stringResource(R.string.settings_connect_sign_in), style = MaterialTheme.typography.bodyLarge)
                    Spacer(Modifier.height(12.dp))
                    Button(onClick = { nav.open(Login()) }, shapes = ButtonDefaults.shapes()) { Text(stringResource(R.string.common_sign_in)) }
                }
            }
            return@SettingsScaffold
        }
        SettingsGroup {
            SettingsItem {
                when (vm.step) {
                    ConnectDeviceViewModel.Step.ENTER -> EnterCode(vm)
                    ConnectDeviceViewModel.Step.CONFIRM -> Confirm(vm, u.displayName)
                    ConnectDeviceViewModel.Step.DONE, ConnectDeviceViewModel.Step.DENIED -> Result(vm)
                }
            }
        }
        // Fernseher, die sich von hier steuern lassen („Auf dem Fernseher abspielen“), gekoppelte entfernbar.
        if (!container.isTv) CastScreensGroup()
    }
}

@Composable
private fun EnterCode(vm: ConnectDeviceViewModel) {
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(stringResource(R.string.settings_connect_hint), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        OutlinedTextField(
            value = vm.input,
            onValueChange = vm::onInput,
            modifier = Modifier.fillMaxWidth().tvDpadExit(),
            enabled = !vm.busy,
            singleLine = true,
            label = { Text(stringResource(R.string.settings_connect_code)) },
            placeholder = { Text("1234-5678", fontFamily = FontFamily.Monospace) },
            leadingIcon = { Icon(Icons.Outlined.Dialpad, null) },
            textStyle = MaterialTheme.typography.headlineSmall.copy(fontFamily = FontFamily.Monospace, letterSpacing = 3.sp),
            isError = vm.error != null,
            supportingText = vm.error?.let { { Text(it) } },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword, imeAction = ImeAction.Go).tvSafe(),
            keyboardActions = KeyboardActions(onGo = { vm.lookup() }),
        )
        Button(
            onClick = vm::lookup,
            enabled = !vm.busy && vm.digits.length == 8,
            modifier = Modifier.fillMaxWidth().height(48.dp),
            shapes = ButtonDefaults.shapes(),
        ) {
            if (vm.busy) LoadingIndicator(Modifier.size(24.dp), color = MaterialTheme.colorScheme.onPrimary) else Text(stringResource(R.string.settings_connect_continue))
        }
    }
}

@Composable
private fun Confirm(vm: ConnectDeviceViewModel, account: String) {
    val link = vm.kind == ConnectDeviceViewModel.Kind.LINK
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxWidth()) {
        Icon(Icons.Outlined.Tv, null, Modifier.size(48.dp), tint = MaterialTheme.colorScheme.primary)
        Text(
            stringResource(if (link) R.string.settings_connect_link_question else R.string.settings_connect_question, vm.device),
            style = MaterialTheme.typography.titleMedium,
            textAlign = TextAlign.Center,
        )
        Text(stringResource(R.string.settings_connect_account, account), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (link) Text(stringResource(R.string.settings_connect_link_hint), style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center)
        Text(
            stringResource(if (link) R.string.settings_connect_link_warning else R.string.settings_connect_warning),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        vm.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedButton(onClick = { vm.decide(false) }, enabled = !vm.busy, shapes = ButtonDefaults.shapes()) {
                Text(stringResource(R.string.settings_connect_deny))
            }
            Button(onClick = { vm.decide(true) }, enabled = !vm.busy, shapes = ButtonDefaults.shapes()) {
                if (vm.busy) {
                    LoadingIndicator(Modifier.size(20.dp), color = MaterialTheme.colorScheme.onPrimary)
                    Spacer(Modifier.width(8.dp))
                }
                Text(stringResource(if (link) R.string.settings_connect_link_approve else R.string.settings_connect_approve))
            }
        }
    }
}

@Composable
private fun Result(vm: ConnectDeviceViewModel) {
    val done = vm.step == ConnectDeviceViewModel.Step.DONE
    val link = vm.kind == ConnectDeviceViewModel.Kind.LINK
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxWidth()) {
        if (done) Icon(Icons.Outlined.CheckCircle, null, Modifier.size(48.dp), tint = MaterialTheme.colorScheme.primary)
        Text(
            when {
                done && link -> stringResource(R.string.settings_connect_link_done, vm.device)
                done -> stringResource(R.string.settings_connect_done)
                link -> stringResource(R.string.settings_connect_link_denied)
                else -> stringResource(R.string.settings_connect_denied)
            },
            style = MaterialTheme.typography.bodyLarge,
            textAlign = TextAlign.Center,
        )
        TextButton(onClick = vm::another) { Text(stringResource(R.string.settings_connect_another)) }
    }
}
