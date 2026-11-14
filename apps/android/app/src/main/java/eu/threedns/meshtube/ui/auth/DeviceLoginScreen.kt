package eu.threedns.meshtube.ui.auth

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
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
import eu.threedns.meshtube.data.api.DeviceStart
import eu.threedns.meshtube.push.rememberNotificationPermissionRequest
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Login
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.io.IOException

/** Anmeldung per Zahlencode (wie DeviceLogin.svelte): Code holen, im vorgegebenen Takt fragen, bis bestätigt. */
class DeviceLoginViewModel(private val container: AppContainer) : ViewModel() {
    enum class Phase { LOADING, WAITING, EXPIRED, DENIED, ERROR, DONE }

    var phase by mutableStateOf(Phase.LOADING)
        private set
    var login by mutableStateOf<DeviceStart?>(null)
        private set
    private var job: Job? = null

    init {
        start()
    }

    fun start() {
        job?.cancel()
        job = viewModelScope.launch {
            phase = Phase.LOADING
            login = null
            val started = try {
                container.api.deviceStart(deviceName())
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (_: Exception) {
                phase = Phase.ERROR
                return@launch
            }
            login = started
            phase = Phase.WAITING
            poll(started, System.currentTimeMillis() + started.expiresIn * 1000L)
        }
    }

    private suspend fun poll(start: DeviceStart, expiresAt: Long) {
        while (true) {
            delay(maxOf(2, start.interval) * 1000L)
            if (System.currentTimeMillis() > expiresAt) {
                phase = Phase.EXPIRED
                return
            }
            val auth = try {
                container.api.deviceToken(start.deviceCode)
            } catch (e: ApiException) {
                when {
                    // Netz kurz weg oder gedrosselt: weiter warten.
                    e.isNetwork || e.status == 429 || e.status >= 500 -> continue
                    e.status == 403 -> phase = Phase.DENIED
                    else -> phase = Phase.EXPIRED
                }
                return
            } catch (_: IOException) {
                // Verbindung mitten in der Antwort abgerissen: weiter warten.
                continue
            } ?: continue
            try {
                container.account.complete(auth)
                phase = Phase.DONE
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (_: Exception) {
                phase = Phase.ERROR
            }
            return
        }
    }
}

/**
 * „Mit Zahlencode anmelden“: großer Code + QR-Code, ein schon angemeldetes Gerät bestätigt unter „Gerät verbinden“ bzw.
 * `/tv`. Am Fernseher der bequemste Weg; auf dem Handy für alle, die ihr Passwort nicht tippen wollen.
 */
@Composable
fun DeviceLoginScreen() {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val vm = viewModel { DeviceLoginViewModel(container) }
    val config by container.account.config.collectAsStateWithLifecycle()
    val askNotifications = rememberNotificationPermissionRequest()
    val density = LocalDensity.current
    val widthDp = with(density) { LocalWindowInfo.current.containerSize.width.toDp() }
    val wide = widthDp >= 600.dp || container.isTv

    LaunchedEffect(vm.phase) {
        if (vm.phase == DeviceLoginViewModel.Phase.DONE) askNotifications { nav.finishLogin() }
    }
    // Der Fernseher soll nicht in den Bildschirmschoner fallen, während jemand am Handy den Code abtippt.
    val view = LocalView.current
    DisposableEffect(view) {
        view.keepScreenOn = true
        onDispose { view.keepScreenOn = false }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(if (container.isTv) R.string.auth_device_title_tv else R.string.auth_sign_in_code)) },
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
                .verticalScroll(rememberScrollState()),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                Modifier
                    .widthIn(max = 760.dp)
                    .fillMaxWidth()
                    .padding(24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                val login = vm.login
                when (vm.phase) {
                    DeviceLoginViewModel.Phase.LOADING, DeviceLoginViewModel.Phase.DONE -> LoadingIndicator(Modifier.size(64.dp))
                    DeviceLoginViewModel.Phase.WAITING -> if (login != null) CodePanel(login, wide)
                    DeviceLoginViewModel.Phase.EXPIRED -> Problem(stringResource(R.string.auth_device_expired), vm::start)
                    DeviceLoginViewModel.Phase.DENIED -> Problem(stringResource(R.string.auth_device_denied), vm::start)
                    DeviceLoginViewModel.Phase.ERROR -> Problem(stringResource(R.string.auth_device_failed), vm::start)
                }
                // Am Fernseher kommt man hierher zuerst – der Weg zu Benutzername/Passwort gehört dazu.
                if (container.isTv && config?.auth?.local != false && vm.phase != DeviceLoginViewModel.Phase.DONE) {
                    Spacer(Modifier.height(24.dp))
                    TextButton(onClick = {
                        val below = nav.backStack.getOrNull(nav.backStack.lastIndex - 1)
                        if (below is Login) nav.back() else nav.open(Login())
                    }) { Text(stringResource(R.string.auth_device_password)) }
                }
            }
        }
    }
}

@Composable
private fun CodePanel(login: DeviceStart, wide: Boolean) {
    val shortUrl = login.verificationUrl.removePrefix("https://").removePrefix("http://")
    val qrLabel = stringResource(R.string.auth_device_scan)
    val texts: @Composable (Alignment.Horizontal, TextAlign) -> Unit = { align, textAlign ->
        Column(horizontalAlignment = align) {
            Text(
                stringResource(R.string.auth_device_open),
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = textAlign,
            )
            Text(
                shortUrl,
                style = MaterialTheme.typography.titleLarge,
                color = MaterialTheme.colorScheme.primary,
                fontWeight = FontWeight.SemiBold,
                textAlign = textAlign,
            )
            Spacer(Modifier.height(12.dp))
            Text(
                stringResource(R.string.auth_device_enter_code),
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = textAlign,
            )
            Text(
                login.userCode,
                fontFamily = FontFamily.Monospace,
                fontWeight = FontWeight.Bold,
                fontSize = 44.sp,
                letterSpacing = 6.sp,
                textAlign = textAlign,
            )
            Spacer(Modifier.height(12.dp))
            Text(qrLabel, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = textAlign)
            Text(
                stringResource(R.string.auth_device_app_hint),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = textAlign,
            )
            Spacer(Modifier.height(16.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                LoadingIndicator(Modifier.size(28.dp))
                Spacer(Modifier.width(8.dp))
                Text(stringResource(R.string.auth_device_waiting), style = MaterialTheme.typography.bodyMedium)
            }
        }
    }
    if (wide) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(32.dp)) {
            QrCode(login.verificationUrlComplete, 200.dp, contentDescription = qrLabel)
            Box(Modifier.weight(1f)) { texts(Alignment.Start, TextAlign.Start) }
        }
    } else {
        QrCode(login.verificationUrlComplete, 180.dp, contentDescription = qrLabel)
        Spacer(Modifier.height(24.dp))
        texts(Alignment.CenterHorizontally, TextAlign.Center)
    }
}

@Composable
private fun Problem(text: String, onRetry: () -> Unit) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Icon(Icons.Outlined.ErrorOutline, null, Modifier.size(48.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(text, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
        Button(onClick = onRetry, shapes = ButtonDefaults.shapes()) {
            Icon(Icons.Outlined.Refresh, null)
            Spacer(Modifier.width(8.dp))
            Text(stringResource(R.string.auth_device_new_code))
        }
    }
}
