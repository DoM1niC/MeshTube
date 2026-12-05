package eu.threedns.meshtube.ui.onboarding

import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Login
import androidx.compose.material.icons.outlined.Dialpad
import androidx.compose.material.icons.outlined.Dns
import androidx.compose.material.icons.outlined.Explore
import androidx.compose.material.icons.outlined.Lan
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.BuildConfig
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.account.AccountManager
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.InstanceConfig
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.nav.DeviceLogin
import eu.threedns.meshtube.ui.nav.Home
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Login
import eu.threedns.meshtube.util.Strings
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.launch
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** Android 17 („Local Network Protection“): Laufzeit-Erlaubnis für Geräte im eigenen Netz, ab targetSdk 37. */
private const val LOCAL_NETWORK_PERMISSION = "android.permission.ACCESS_LOCAL_NETWORK"
private const val LOCAL_NETWORK_SDK = 37

/** Zustand des Onboardings: Eingabe → Prüfen → Instanz gefunden (Karte mit „Anmelden“ / „Ohne Anmeldung“). */
class OnboardingViewModel(private val container: AppContainer) : ViewModel() {
    var input by mutableStateOf(BuildConfig.DEFAULT_INSTANCE.removePrefix("https://").removePrefix("http://"))
    var connecting by mutableStateOf(false)
        private set
    var error by mutableStateOf<String?>(null)
        private set

    /** Gefundene Instanz – schon gewählt (Session hat die Adresse), aber noch niemand angemeldet. */
    var connected by mutableStateOf<InstanceConfig?>(null)
        private set

    init {
        // Nach einem Neustart des Prozesses mitten im Onboarding: Die Instanz ist schon gewählt.
        val session = container.session.session.value
        if (session.hasInstance) {
            connected = container.account.config.value
            input = session.instanceUrl.orEmpty().removePrefix("https://")
        }
    }

    /** [localDenied]: Die Erlaubnis für das lokale Netz wurde abgelehnt – das gehört dann in die Fehlermeldung. */
    fun connect(localDenied: Boolean = false) {
        if (connecting) return
        connecting = true
        error = null
        viewModelScope.launch {
            container.account.selectInstance(input)
                .onSuccess { connected = it }
                .onFailure { e ->
                    error = when {
                        localDenied -> Strings.get(R.string.onboarding_local_denied)
                        e is ApiException && (e.code == "BAD_URL" || e.code == "NOT_MESHTUBE") -> e.message
                        else -> Strings.get(R.string.onboarding_unreachable)
                    }
                }
            connecting = false
        }
    }

    /** Zurück zur Eingabe („Andere Instanz“): die gewählte Instanz wieder vergessen. */
    fun reset() {
        connected = null
        error = null
        viewModelScope.launch { container.account.forgetInstance() }
    }
}

/**
 * Erster Start bzw. „Instanz wechseln“: Begrüßung, Adresse der Instanz, „Verbinden“. Danach die Instanz als Karte mit
 * „Anmelden“ und „Ohne Anmeldung loslegen“; am Fernseher steht „Mit Zahlencode anmelden“ zuerst (dort tippt niemand
 * gern ein Passwort).
 */
@Composable
fun OnboardingScreen() {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val vm = viewModel { OnboardingViewModel(container) }
    var explainLocal by rememberSaveable { mutableStateOf<String?>(null) }

    val localPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        vm.connect(localDenied = !granted)
    }

    fun connect() {
        val url = AccountManager.normalizeInstanceUrl(vm.input)
        val needsLocal = url != null && Build.VERSION.SDK_INT >= LOCAL_NETWORK_SDK && AccountManager.isLocalNetwork(url) &&
            ContextCompat.checkSelfPermission(context, LOCAL_NETWORK_PERMISSION) != PackageManager.PERMISSION_GRANTED
        if (needsLocal) explainLocal = url.toHttpUrlOrNull()?.host ?: url else vm.connect()
    }

    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Box(
            Modifier
                .fillMaxSize()
                .windowInsetsPadding(WindowInsets.safeDrawing)
                .imePadding()
                .verticalScroll(rememberScrollState()),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                Modifier
                    .widthIn(max = 520.dp)
                    .fillMaxWidth()
                    .padding(horizontal = 24.dp, vertical = 32.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                AppLogo(size = 96.dp)
                Spacer(Modifier.height(20.dp))
                Text(
                    stringResource(R.string.app_name),
                    style = MaterialTheme.typography.displaySmall,
                    fontWeight = FontWeight.SemiBold,
                )
                Spacer(Modifier.height(8.dp))
                Text(
                    stringResource(R.string.onboarding_tagline),
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(32.dp))
                AnimatedContent(vm.connected, transitionSpec = { fadeIn() togetherWith fadeOut() }, label = "onboarding") { config ->
                    if (config == null) {
                        InstanceForm(vm, onConnect = ::connect)
                    } else {
                        InstanceCard(
                            config,
                            host = container.apiClient.instanceUrl?.toHttpUrlOrNull()?.host.orEmpty(),
                            tv = container.isTv,
                            onSignIn = { nav.open(Login()) },
                            onCode = { nav.open(DeviceLogin) },
                            onGuest = { nav.resetTo(Home()) },
                            onOther = vm::reset,
                        )
                    }
                }
            }
        }
    }

    explainLocal?.let { host ->
        AlertDialog(
            onDismissRequest = { explainLocal = null },
            icon = { Icon(Icons.Outlined.Lan, null) },
            title = { Text(stringResource(R.string.onboarding_local_title)) },
            text = { Text(stringResource(R.string.onboarding_local_text, host)) },
            confirmButton = {
                TextButton(onClick = {
                    explainLocal = null
                    localPermission.launch(LOCAL_NETWORK_PERMISSION)
                }) { Text(stringResource(R.string.onboarding_local_continue)) }
            },
            dismissButton = { TextButton(onClick = { explainLocal = null }) { Text(stringResource(R.string.common_cancel)) } },
        )
    }
}

@Composable
private fun InstanceForm(vm: OnboardingViewModel, onConnect: () -> Unit) {
    // Fernseher: Den ersten Fokus bekäme sonst das Textfeld – und mit ihm die Tastatur, die den Bildschirm zudeckt.
    // Die Instanz ist vorbelegt, also gleich auf „Verbinden“; ↑ führt ins Feld, OK öffnet dort die Tastatur.
    val isTv = LocalContainer.current.isTv
    val connectFocus = remember { FocusRequester() }
    if (isTv) LaunchedEffect(Unit) { bestEffort { connectFocus.requestFocus() } }
    Column(Modifier.fillMaxWidth()) {
        Text(stringResource(R.string.onboarding_title), style = MaterialTheme.typography.titleMedium)
        Spacer(Modifier.height(12.dp))
        OutlinedTextField(
            value = vm.input,
            onValueChange = { vm.input = it.trim() },
            modifier = Modifier.fillMaxWidth().tvDpadExit(),
            enabled = !vm.connecting,
            singleLine = true,
            label = { Text(stringResource(R.string.onboarding_instance_label)) },
            placeholder = { Text(stringResource(R.string.onboarding_instance_placeholder)) },
            leadingIcon = { Icon(Icons.Outlined.Language, null) },
            isError = vm.error != null,
            supportingText = { Text(vm.error ?: stringResource(R.string.onboarding_hint)) },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go, autoCorrectEnabled = false).tvSafe(),
            keyboardActions = KeyboardActions(onGo = { onConnect() }),
        )
        Spacer(Modifier.height(16.dp))
        Button(
            onClick = onConnect,
            enabled = !vm.connecting && vm.input.isNotBlank(),
            modifier = Modifier.fillMaxWidth().height(52.dp).focusRequester(connectFocus),
            shapes = ButtonDefaults.shapes(),
        ) {
            if (vm.connecting) {
                LoadingIndicator(Modifier.size(24.dp), color = MaterialTheme.colorScheme.onPrimary)
                Spacer(Modifier.width(12.dp))
                Text(stringResource(R.string.onboarding_checking))
            } else {
                Text(stringResource(R.string.onboarding_connect))
            }
        }
    }
}

@Composable
private fun InstanceCard(
    config: InstanceConfig,
    host: String,
    tv: Boolean,
    onSignIn: () -> Unit,
    onCode: () -> Unit,
    onGuest: () -> Unit,
    onOther: () -> Unit,
) {
    // Fernseher: Der fokussierte „Verbinden“-Knopf ist mit dem Wechsel verschwunden – ohne neuen Fokus täte OK nichts.
    val codeFocus = remember { FocusRequester() }
    if (tv) LaunchedEffect(Unit) { bestEffort { codeFocus.requestFocus() } }
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        Surface(
            shape = RoundedCornerShape(28.dp),
            color = MaterialTheme.colorScheme.surfaceContainerHigh,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(20.dp)) {
                Text(
                    stringResource(R.string.onboarding_connected),
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.primary,
                )
                Spacer(Modifier.height(8.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Outlined.Dns, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(config.instanceName, style = MaterialTheme.typography.titleLarge, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Text(host, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                if (config.instanceDescription.isNotBlank()) {
                    Spacer(Modifier.height(12.dp))
                    Text(
                        config.instanceDescription,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 6,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        Spacer(Modifier.height(24.dp))
        val canSignIn = config.auth.local || config.auth.oidc
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (tv) {
                Button(onClick = onCode, modifier = Modifier.fillMaxWidth().height(52.dp).focusRequester(codeFocus), shapes = ButtonDefaults.shapes()) {
                    Icon(Icons.Outlined.Dialpad, null)
                    Spacer(Modifier.width(10.dp))
                    Text(stringResource(R.string.onboarding_sign_in_code))
                }
                if (canSignIn) {
                    FilledTonalButton(onClick = onSignIn, modifier = Modifier.fillMaxWidth().height(52.dp), shapes = ButtonDefaults.shapes()) {
                        Icon(Icons.AutoMirrored.Outlined.Login, null)
                        Spacer(Modifier.width(10.dp))
                        Text(stringResource(R.string.onboarding_sign_in))
                    }
                }
            } else if (canSignIn) {
                Button(onClick = onSignIn, modifier = Modifier.fillMaxWidth().height(52.dp), shapes = ButtonDefaults.shapes()) {
                    Icon(Icons.AutoMirrored.Outlined.Login, null)
                    Spacer(Modifier.width(10.dp))
                    Text(stringResource(R.string.onboarding_sign_in))
                }
            }
            OutlinedButton(onClick = onGuest, modifier = Modifier.fillMaxWidth().height(52.dp), shapes = ButtonDefaults.shapes()) {
                Icon(Icons.Outlined.Explore, null)
                Spacer(Modifier.width(10.dp))
                Text(stringResource(R.string.onboarding_guest))
            }
        }
        Spacer(Modifier.height(8.dp))
        TextButton(onClick = onOther) { Text(stringResource(R.string.onboarding_other_instance)) }
    }
}
