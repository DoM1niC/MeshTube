package eu.threedns.meshtube.ui.upload

import android.widget.Toast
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
import androidx.compose.material.icons.outlined.CloudDownload
import androidx.compose.material.icons.outlined.ContentPaste
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.PublicChannel
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.nav.DeepLinks
import eu.threedns.meshtube.ui.nav.Import
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Login
import eu.threedns.meshtube.ui.nav.Uploads
import eu.threedns.meshtube.util.Strings
import kotlinx.coroutines.launch

class ImportViewModel(private val container: AppContainer, initialUrl: String?) : ViewModel() {
    var url by mutableStateOf(initialUrl.orEmpty())

    /** Sofort aus dem gemeinsamen Stand – sonst zeigte jedes Teilen erst eine Ladeanzeige; [load] frischt nur auf. */
    var channels by mutableStateOf(container.myChannels.list.value)
        private set
    var loadError by mutableStateOf<Throwable?>(null)
        private set
    var channelId by mutableStateOf(channels?.let(::defaultChannel))
    var busy by mutableStateOf(false)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var done by mutableStateOf(false)
        private set

    val validUrl: Boolean get() = url.trim().let { it.startsWith("https://") || it.startsWith("http://") } && url.trim().length > 10

    init {
        load()
    }

    fun load() {
        loadError = null
        viewModelScope.launch {
            runCatching { container.myChannels.reload() }
                .onSuccess { list ->
                    channels = list
                    if (list.none { it.id == channelId }) channelId = defaultChannel(list)
                }
                // Mit Kanälen aus dem Stand bleibt das Formular – ein Fehler beim Auffrischen zählt dann nicht.
                .onFailure { if (channels == null) loadError = it }
        }
    }

    private fun defaultChannel(list: List<PublicChannel>): String? = (list.firstOrNull { it.isDefault } ?: list.firstOrNull())?.id

    fun submit() {
        val channel = channelId ?: return
        if (busy || !validUrl) return
        busy = true
        error = null
        viewModelScope.launch {
            runCatching { container.api.importVideo(channel, url.trim()) }
                .onSuccess { video ->
                    container.uploads.addImport(video)
                    done = true
                }
                .onFailure { e ->
                    error = if (e is ApiException && e.isNetwork) Strings.get(R.string.common_error_network_text) else e.message
                }
            busy = false
        }
    }
}

/** Video per Link importieren (YouTube, PeerTube, TikTok … – der Runner lädt es mit yt-dlp im Hintergrund). */
@Composable
fun ImportScreen(route: Import) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val user by container.account.user.collectAsStateWithLifecycle()
    val vm = viewModel { ImportViewModel(container, route.url) }
    LaunchedEffect(vm.done) {
        if (vm.done) {
            Toast.makeText(context, R.string.upload_import_queued, Toast.LENGTH_LONG).show()
            nav.replace(Uploads)
        }
    }
    LaunchedEffect(user?.id) { if (user != null && vm.channels == null) vm.load() }
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.upload_import_title)) },
                navigationIcon = { IconButton(onClick = nav::back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back)) } },
            )
        },
    ) { padding ->
        Box(Modifier.padding(padding).fillMaxSize()) {
            val channels = vm.channels
            val loadError = vm.loadError
            when {
                user == null -> EmptyBox(
                    stringResource(R.string.upload_sign_in),
                    icon = Icons.Outlined.CloudDownload,
                    action = stringResource(R.string.common_sign_in) to { nav.open(Login()) },
                )
                channels == null && loadError != null -> ErrorBox(loadError, onRetry = vm::load)
                channels == null -> LoadingBox()
                channels.isEmpty() -> EmptyBox(stringResource(R.string.upload_no_channel), stringResource(R.string.upload_no_channel_text), icon = Icons.Outlined.CloudDownload)
                else -> ImportForm(vm, channels)
            }
        }
    }
}

@Composable
private fun ImportForm(vm: ImportViewModel, channels: List<PublicChannel>) {
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    Box(Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState())) {
        Column(
            Modifier.widthIn(max = 720.dp).fillMaxWidth().padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Text(stringResource(R.string.upload_import_hint), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            OutlinedTextField(
                value = vm.url,
                onValueChange = { vm.url = it.trim() },
                modifier = Modifier.fillMaxWidth().tvDpadExit(),
                enabled = !vm.busy,
                singleLine = true,
                label = { Text(stringResource(R.string.upload_import_url)) },
                placeholder = { Text("https://…") },
                leadingIcon = { Icon(Icons.Outlined.Link, null) },
                trailingIcon = {
                    IconButton(onClick = {
                        scope.launch {
                            val text = runCatching { clipboard.getClipEntry()?.clipData?.getItemAt(0)?.text?.toString() }.getOrNull().orEmpty()
                            DeepLinks.firstUrl(text)?.let { vm.url = it }
                        }
                    }) { Icon(Icons.Outlined.ContentPaste, stringResource(R.string.upload_import_paste)) }
                },
                isError = vm.url.isNotBlank() && !vm.validUrl,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go, autoCorrectEnabled = false).tvSafe(),
                keyboardActions = KeyboardActions(onGo = { vm.submit() }),
            )
            ChannelPicker(channels, vm.channelId, onSelect = { vm.channelId = it }, enabled = !vm.busy)
            vm.error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium) }
            Button(
                onClick = vm::submit,
                enabled = !vm.busy && vm.validUrl && vm.channelId != null,
                modifier = Modifier.fillMaxWidth().height(52.dp),
                shapes = ButtonDefaults.shapes(),
            ) {
                if (vm.busy) {
                    LoadingIndicator(Modifier.size(24.dp), color = MaterialTheme.colorScheme.onPrimary)
                } else {
                    Icon(Icons.Outlined.CloudDownload, null)
                    Spacer(Modifier.width(10.dp))
                    Text(stringResource(R.string.upload_import_start))
                }
            }
            Spacer(Modifier.height(16.dp))
        }
    }
}
