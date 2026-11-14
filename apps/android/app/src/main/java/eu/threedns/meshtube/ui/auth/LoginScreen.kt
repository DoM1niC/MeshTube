package eu.threedns.meshtube.ui.auth

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.AlternateEmail
import androidx.compose.material.icons.outlined.Badge
import androidx.compose.material.icons.outlined.Dialpad
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.MarkEmailRead
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.RegisterBody
import eu.threedns.meshtube.push.rememberNotificationPermissionRequest
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.nav.DeviceLogin
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Login
import eu.threedns.meshtube.ui.onboarding.AppLogo
import eu.threedns.meshtube.util.Strings
import kotlinx.coroutines.launch

/** Felder und Ablauf von Anmelden/Registrieren; überlebt Drehen und Wechsel des Designs. */
class LoginViewModel(private val container: AppContainer, register: Boolean) : ViewModel() {
    var registerMode by mutableStateOf(register)
    var identifier by mutableStateOf("")
    var password by mutableStateOf("")
    var email by mutableStateOf("")
    var displayName by mutableStateOf("")
    var username by mutableStateOf("")
    var newPassword by mutableStateOf("")
    var busy by mutableStateOf(false)
        private set
    var error by mutableStateOf<String?>(null)
    var success by mutableStateOf(false)
        private set

    // „Passwort vergessen?“
    var resetEmail by mutableStateOf("")
    var resetBusy by mutableStateOf(false)
        private set
    var resetResult by mutableStateOf<String?>(null)
        private set
    var resetError by mutableStateOf<String?>(null)
        private set

    val usernameValid: Boolean get() = username.isBlank() || USERNAME.matches(username.trim())
    val emailValid: Boolean get() = EMAIL.matches(email.trim())
    val canRegister: Boolean
        get() = emailValid && displayName.trim().length in 1..64 && usernameValid && newPassword.length in 8..128

    fun login() {
        if (busy || identifier.isBlank() || password.isEmpty()) return
        run { container.account.login(identifier.trim(), password) }
    }

    fun register() {
        if (busy || !canRegister) return
        run {
            container.account.register(
                RegisterBody(
                    email = email.trim(),
                    username = username.trim().lowercase().ifBlank { null },
                    password = newPassword,
                    displayName = displayName.trim(),
                ),
            )
        }
    }

    private fun run(block: suspend () -> Unit) {
        busy = true
        error = null
        viewModelScope.launch {
            runCatching { block() }
                .onSuccess {
                    password = ""
                    newPassword = ""
                    success = true
                }
                .onFailure { error = authErrorText(it) }
            busy = false
        }
    }

    fun requestReset() {
        if (resetBusy || !EMAIL.matches(resetEmail.trim())) return
        resetBusy = true
        resetError = null
        viewModelScope.launch {
            runCatching { container.api.requestPasswordReset(resetEmail) }
                .onSuccess {
                    resetResult = Strings.get(if (it.mailAvailable) R.string.auth_reset_requested else R.string.auth_reset_mail_unavailable)
                }
                .onFailure { resetError = authErrorText(it) }
            resetBusy = false
        }
    }

    fun closeReset() {
        resetResult = null
        resetError = null
    }

    companion object {
        private val USERNAME = Regex("[a-z0-9_.-]{3,30}")
        private val EMAIL = Regex("[^\\s@]+@[^\\s@]+\\.[^\\s@]+")
    }
}

/**
 * Anmelden: lokal (E-Mail oder Benutzername + Passwort), per SSO im Browser, per Zahlencode; „Konto erstellen“, wenn die
 * Instanz das erlaubt. Am Fernseher steht der Zahlencode zuerst (Tippen mit der Fernbedienung ist mühsam).
 */
@Composable
fun LoginScreen(route: Login) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val config by container.account.config.collectAsStateWithLifecycle()
    val vm = viewModel { LoginViewModel(container, route.register) }
    val askNotifications = rememberNotificationPermissionRequest()
    var resetOpen by rememberSaveable { mutableStateOf(false) }

    LaunchedEffect(vm.success) {
        if (vm.success) askNotifications { nav.finishLogin() }
    }
    // Fernseher: Liegt die Zahlencode-Seite darunter, fragt sie weiter nach. Wird der Code bestätigt, während dieses
    // Formular offen ist, ist das Gerät angemeldet – dann hier abschließen, statt das Formular stehen zu lassen.
    val user by container.account.user.collectAsStateWithLifecycle()
    val codeBelow = nav.backStack.any { it == DeviceLogin }
    LaunchedEffect(user?.id) {
        if (user != null && codeBelow && !vm.busy && !vm.success) askNotifications { nav.finishLogin() }
    }

    val local = config?.auth?.local ?: true
    val oidc = config?.auth?.oidc ?: false
    val canRegister = local && config?.registrationOpen == true
    val tv = container.isTv

    val startSso: () -> Unit = {
        vm.error = null
        if (!launchSso(context, container.account.startOidc())) vm.error = Strings.get(R.string.auth_no_browser)
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(config?.instanceName ?: stringResource(R.string.app_name)) },
                navigationIcon = {
                    if (nav.backStack.size > 1) {
                        IconButton(onClick = nav::back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back)) }
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
            )
        },
    ) { padding ->
        Box(
            Modifier
                .padding(padding)
                .fillMaxSize()
                .imePadding()
                .verticalScroll(rememberScrollState()),
            contentAlignment = Alignment.TopCenter,
        ) {
            Column(
                Modifier
                    .widthIn(max = 480.dp)
                    .fillMaxWidth()
                    .padding(horizontal = 24.dp, vertical = 16.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                AppLogo(size = 64.dp)
                Spacer(Modifier.height(16.dp))
                Text(
                    stringResource(if (vm.registerMode) R.string.auth_register_title else R.string.auth_title),
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.SemiBold,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(4.dp))
                Text(
                    stringResource(if (vm.registerMode) R.string.auth_register_tagline else R.string.auth_tagline),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(24.dp))
                AnimatedContent(vm.registerMode && canRegister, transitionSpec = { fadeIn() togetherWith fadeOut() }, label = "auth") { register ->
                    if (register) {
                        RegisterForm(vm, onLogin = { vm.registerMode = false; vm.error = null })
                    } else {
                        LoginForm(
                            vm = vm,
                            local = local,
                            oidc = oidc,
                            tv = tv,
                            canRegister = canRegister,
                            onSso = startSso,
                            onCode = { nav.open(DeviceLogin) },
                            onForgot = {
                                vm.resetEmail = vm.identifier.takeIf { '@' in it }.orEmpty()
                                resetOpen = true
                            },
                            onRegister = { vm.registerMode = true; vm.error = null },
                        )
                    }
                }
            }
        }
    }

    if (resetOpen) {
        PasswordResetDialog(vm) {
            resetOpen = false
            vm.closeReset()
        }
    }
}

@Composable
private fun LoginForm(
    vm: LoginViewModel,
    local: Boolean,
    oidc: Boolean,
    tv: Boolean,
    canRegister: Boolean,
    onSso: () -> Unit,
    onCode: () -> Unit,
    onForgot: () -> Unit,
    onRegister: () -> Unit,
) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (tv) {
            // Fernseher: erst der Code, dann SSO, dann Benutzername/Passwort (wie im Web).
            Button(onClick = onCode, modifier = Modifier.fillMaxWidth().height(52.dp), shapes = ButtonDefaults.shapes()) {
                Icon(Icons.Outlined.Dialpad, null)
                Spacer(Modifier.width(10.dp))
                Text(stringResource(R.string.auth_sign_in_code))
            }
            if (oidc || local) OrDivider()
        }
        if (oidc) {
            FilledTonalButton(onClick = onSso, enabled = !vm.busy, modifier = Modifier.fillMaxWidth().height(52.dp), shapes = ButtonDefaults.shapes()) {
                Icon(Icons.Outlined.Key, null)
                Spacer(Modifier.width(10.dp))
                Text(stringResource(R.string.auth_sign_in_sso))
            }
            if (local) OrDivider()
        }
        if (local) {
            OutlinedTextField(
                value = vm.identifier,
                onValueChange = { vm.identifier = it },
                modifier = Modifier.fillMaxWidth().semantics { contentType = ContentType.Username + ContentType.EmailAddress }.tvDpadExit(),
                enabled = !vm.busy,
                singleLine = true,
                label = { Text(stringResource(R.string.auth_identifier)) },
                leadingIcon = { Icon(Icons.Outlined.Person, null) },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next, autoCorrectEnabled = false).tvSafe(),
            )
            PasswordField(
                value = vm.password,
                onValueChange = { vm.password = it },
                label = stringResource(R.string.auth_password),
                enabled = !vm.busy,
                imeAction = ImeAction.Go,
                onDone = vm::login,
            )
        }
        vm.error?.let { ErrorText(it) }
        if (local) {
            Button(
                onClick = vm::login,
                enabled = !vm.busy && vm.identifier.isNotBlank() && vm.password.isNotEmpty(),
                modifier = Modifier.fillMaxWidth().height(52.dp),
                shapes = ButtonDefaults.shapes(),
            ) {
                if (vm.busy) {
                    LoadingIndicator(Modifier.size(24.dp), color = MaterialTheme.colorScheme.onPrimary)
                } else {
                    Text(stringResource(R.string.auth_sign_in))
                }
            }
            TextButton(onClick = onForgot, modifier = Modifier.align(Alignment.CenterHorizontally)) {
                Text(stringResource(R.string.auth_forgot_password))
            }
        }
        if (!local && !oidc) {
            ErrorText(stringResource(R.string.auth_no_method))
        }
        if (canRegister) {
            TextButton(onClick = onRegister, modifier = Modifier.align(Alignment.CenterHorizontally)) {
                Text(stringResource(R.string.auth_no_account))
            }
        }
        if (!tv) {
            OrDivider()
            OutlinedButton(onClick = onCode, modifier = Modifier.fillMaxWidth().height(52.dp), shapes = ButtonDefaults.shapes()) {
                Icon(Icons.Outlined.Dialpad, null)
                Spacer(Modifier.width(10.dp))
                Text(stringResource(R.string.auth_sign_in_code))
            }
            Text(
                stringResource(R.string.auth_sign_in_code_hint),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

@Composable
private fun RegisterForm(vm: LoginViewModel, onLogin: () -> Unit) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(
            value = vm.email,
            onValueChange = { vm.email = it.trim() },
            modifier = Modifier.fillMaxWidth().semantics { contentType = ContentType.EmailAddress }.tvDpadExit(),
            enabled = !vm.busy,
            singleLine = true,
            label = { Text(stringResource(R.string.auth_email)) },
            leadingIcon = { Icon(Icons.Outlined.AlternateEmail, null) },
            isError = vm.email.isNotBlank() && !vm.emailValid,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next, autoCorrectEnabled = false).tvSafe(),
        )
        OutlinedTextField(
            value = vm.displayName,
            onValueChange = { vm.displayName = it.take(64) },
            modifier = Modifier.fillMaxWidth().semantics { contentType = ContentType.PersonFullName }.tvDpadExit(),
            enabled = !vm.busy,
            singleLine = true,
            label = { Text(stringResource(R.string.auth_display_name)) },
            leadingIcon = { Icon(Icons.Outlined.Badge, null) },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next).tvSafe(),
        )
        OutlinedTextField(
            value = vm.username,
            onValueChange = { vm.username = it.trim().lowercase().take(30) },
            modifier = Modifier.fillMaxWidth().semantics { contentType = ContentType.NewUsername }.tvDpadExit(),
            enabled = !vm.busy,
            singleLine = true,
            label = { Text(stringResource(R.string.auth_username_optional)) },
            leadingIcon = { Icon(Icons.Outlined.Person, null) },
            isError = !vm.usernameValid,
            supportingText = { Text(stringResource(R.string.auth_username_hint)) },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii, imeAction = ImeAction.Next, autoCorrectEnabled = false).tvSafe(),
        )
        PasswordField(
            value = vm.newPassword,
            onValueChange = { vm.newPassword = it },
            label = stringResource(R.string.auth_password),
            enabled = !vm.busy,
            isError = vm.newPassword.isNotEmpty() && vm.newPassword.length < 8,
            supportingText = stringResource(R.string.auth_password_hint),
            newPassword = true,
            imeAction = ImeAction.Go,
            onDone = vm::register,
        )
        vm.error?.let { ErrorText(it) }
        Spacer(Modifier.height(4.dp))
        Button(
            onClick = vm::register,
            enabled = !vm.busy && vm.canRegister,
            modifier = Modifier.fillMaxWidth().height(52.dp),
            shapes = ButtonDefaults.shapes(),
        ) {
            if (vm.busy) {
                LoadingIndicator(Modifier.size(24.dp), color = MaterialTheme.colorScheme.onPrimary)
            } else {
                Text(stringResource(R.string.auth_register))
            }
        }
        TextButton(onClick = onLogin, modifier = Modifier.align(Alignment.CenterHorizontally)) {
            Text(stringResource(R.string.auth_have_account))
        }
    }
}

@Composable
private fun ErrorText(text: String) {
    Text(
        text,
        color = MaterialTheme.colorScheme.error,
        style = MaterialTheme.typography.bodyMedium,
        textAlign = TextAlign.Center,
        modifier = Modifier.fillMaxWidth(),
    )
}

/** „Passwort vergessen?“: E-Mail → Link per Mail; ohne Mailversand auf der Instanz ein ehrlicher Hinweis. */
@Composable
private fun PasswordResetDialog(vm: LoginViewModel, onDismiss: () -> Unit) {
    val done = vm.resetResult
    AlertDialog(
        onDismissRequest = onDismiss,
        icon = { Icon(Icons.Outlined.MarkEmailRead, null) },
        title = { Text(stringResource(R.string.auth_reset_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (done != null) {
                    Text(done)
                } else {
                    Text(stringResource(R.string.auth_reset_intro))
                    OutlinedTextField(
                        value = vm.resetEmail,
                        onValueChange = { vm.resetEmail = it.trim() },
                        modifier = Modifier.fillMaxWidth().semantics { contentType = ContentType.EmailAddress }.tvDpadExit(),
                        enabled = !vm.resetBusy,
                        singleLine = true,
                        label = { Text(stringResource(R.string.auth_email)) },
                        isError = vm.resetError != null,
                        supportingText = vm.resetError?.let { { Text(it) } },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Send, autoCorrectEnabled = false).tvSafe(),
                        keyboardActions = KeyboardActions(onSend = { vm.requestReset() }),
                    )
                }
            }
        },
        confirmButton = {
            if (done != null) {
                TextButton(onClick = onDismiss) { Text(stringResource(R.string.common_ok)) }
            } else {
                TextButton(onClick = vm::requestReset, enabled = !vm.resetBusy && '@' in vm.resetEmail) {
                    Text(stringResource(R.string.auth_reset_send))
                }
            }
        },
        dismissButton = {
            if (done == null) TextButton(onClick = onDismiss) { Text(stringResource(R.string.common_cancel)) }
        },
    )
}
