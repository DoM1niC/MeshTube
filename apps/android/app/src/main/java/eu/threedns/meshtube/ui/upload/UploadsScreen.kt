package eu.threedns.meshtube.ui.upload

import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.ClearAll
import androidx.compose.material.icons.outlined.CloudDownload
import androidx.compose.material.icons.outlined.CloudUpload
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.HourglassTop
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearWavyProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Upload
import eu.threedns.meshtube.upload.UploadItem
import eu.threedns.meshtube.upload.UploadStatus
import eu.threedns.meshtube.util.Strings
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Stand der Verarbeitung am Server (nach dem Hochladen bzw. beim Import), gemerkt am Eintrag ([UploadItem.serverStatus]). */
data class ServerState(val status: String, val progress: Double = 0.0)

private val UploadItem.server: ServerState? get() = serverStatus?.let { ServerState(it, serverProgress) }

class UploadsViewModel(private val container: AppContainer) : ViewModel() {
    var opening by mutableStateOf<String?>(null)
        private set

    /**
     * Verarbeitung der fertig hochgeladenen Videos nachfragen – nur die noch offenen (Erledigtes ist am Eintrag gemerkt),
     * nur solange die Seite sichtbar ist (der Aufrufer hängt das an den Lebenszyklus). Alle gleichzeitig: Nacheinander
     * wartete der zehnte Eintrag auf neun Antworten.
     */
    suspend fun poll() {
        val uploads = container.uploads
        val open = uploads.items.value.filter {
            it.status == UploadStatus.DONE && !it.serverSettled &&
                (it.instanceUrl == null || it.instanceUrl == container.apiClient.instanceUrl)
        }
        coroutineScope {
            open.map { item ->
                async {
                    val state = runCatching { container.api.transcodeProgress(item.videoId) }
                        .map { ServerState(it.status, it.progress) }
                        .getOrElse { e -> if (e is ApiException && (e.isNotFound || e.status == 403)) ServerState(UploadItem.SERVER_GONE) else null }
                    if (state != null) uploads.noteServerState(item.videoId, state.status, state.progress)
                }
            }.awaitAll()
        }
    }

    /** Fertiges Video öffnen (Short im Swipe-Feed, sonst die Watch-Seite). */
    fun open(videoId: String, onOpen: (eu.threedns.meshtube.data.api.PublicVideo) -> Unit, onError: (String) -> Unit) {
        if (opening != null) return
        opening = videoId
        viewModelScope.launch {
            runCatching { container.api.video(videoId) }
                .onSuccess(onOpen)
                .onFailure { onError(if (it is ApiException && it.isNetwork) Strings.get(R.string.common_error_network_text) else it.message.orEmpty()) }
            opening = null
        }
    }
}

/** Laufende und letzte Uploads und Importe: Fortschritt, Abbrechen, dann die Verarbeitung am Server bis „Fertig“. */
@Composable
fun UploadsScreen() {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val vm = viewModel { UploadsViewModel(container) }
    val items by container.uploads.items.collectAsStateWithLifecycle()
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var confirmCancel by remember { mutableStateOf<UploadItem?>(null) }

    LaunchedEffect(lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                vm.poll()
                delay(POLL_MS)
            }
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.upload_list)) },
                navigationIcon = { IconButton(onClick = nav::back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back)) } },
                actions = {
                    if (items.any(container.uploads::clearable)) {
                        IconButton(onClick = container.uploads::clearFinished) { Icon(Icons.Outlined.ClearAll, stringResource(R.string.upload_clear_finished)) }
                    }
                    IconButton(onClick = { nav.open(Upload()) }) { Icon(Icons.Outlined.Add, stringResource(R.string.upload_title)) }
                },
            )
        },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        if (items.isEmpty()) {
            EmptyBox(
                stringResource(R.string.upload_list_empty),
                stringResource(R.string.upload_list_empty_text),
                icon = Icons.Outlined.CloudUpload,
                action = stringResource(R.string.upload_title) to { nav.open(Upload()) },
                modifier = Modifier.padding(padding),
            )
            return@Scaffold
        }
        Box(Modifier.padding(padding).fillMaxSize(), contentAlignment = Alignment.TopCenter) {
            LazyColumn(
                Modifier.widthIn(max = 720.dp).fillMaxSize(),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                items(items, key = { it.videoId }) { item ->
                    UploadCard(
                        item = item,
                        server = item.server,
                        removable = container.uploads.clearable(item),
                        opening = vm.opening == item.videoId,
                        onCancel = { confirmCancel = item },
                        onRetry = { container.uploads.retry(item.videoId) },
                        onRemove = { container.uploads.remove(item.videoId) },
                        onOpen = {
                            vm.open(item.videoId, onOpen = nav::openVideo) { message -> scope.launch { snackbar.showSnackbar(message) } }
                        },
                        modifier = Modifier.animateItem(),
                    )
                }
            }
        }
    }

    confirmCancel?.let { item ->
        eu.threedns.meshtube.ui.settings.ConfirmDialog(
            title = stringResource(R.string.upload_cancel_title),
            text = stringResource(R.string.upload_cancel_text, item.title),
            confirm = stringResource(R.string.upload_cancel),
            onConfirm = { container.uploads.cancel(item.videoId) },
            onDismiss = { confirmCancel = null },
        )
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun UploadCard(
    item: UploadItem,
    server: ServerState?,
    /** Dieselbe Regel wie „Erledigte entfernen“: nichts, was noch lädt oder am Server verarbeitet wird. */
    removable: Boolean,
    opening: Boolean,
    onCancel: () -> Unit,
    onRetry: () -> Unit,
    onRemove: () -> Unit,
    onOpen: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val ready = item.status == UploadStatus.DONE && server?.status == "ready"
    Surface(
        shape = RoundedCornerShape(20.dp),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(
            Modifier
                .then(if (ready) Modifier.clickable(onClick = onOpen) else Modifier)
                .animateContentSize()
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(statusIcon(item, server), null, tint = statusTint(item, server))
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text(item.title, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Text(
                        if (item.isImport) stringResource(R.string.upload_kind_import) else item.fileName,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            Text(statusText(item, server), style = MaterialTheme.typography.bodyMedium, color = statusTint(item, server))
            when {
                item.active && item.size > 0 -> {
                    LinearWavyProgressIndicator(progress = { item.progress }, modifier = Modifier.fillMaxWidth())
                    Text(
                        stringResource(R.string.upload_progress, Format.bytes(item.sent), Format.bytes(item.size), (item.progress * 100).toInt()),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                item.active -> LinearWavyProgressIndicator(modifier = Modifier.fillMaxWidth())
                item.status == UploadStatus.DONE && server?.status == "processing" ->
                    LinearWavyProgressIndicator(progress = { (server.progress / 100.0).toFloat().coerceIn(0f, 1f) }, modifier = Modifier.fillMaxWidth())
                item.status == UploadStatus.DONE && (server == null || server.status == "queued") ->
                    LinearWavyProgressIndicator(modifier = Modifier.fillMaxWidth())
            }
            if (item.active && !item.persistent) {
                Text(stringResource(R.string.upload_shared_hint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                when {
                    item.active -> TextButton(onClick = onCancel) { Text(stringResource(R.string.upload_cancel)) }
                    item.status == UploadStatus.FAILED -> {
                        TextButton(onClick = onRemove) { Text(stringResource(R.string.upload_remove)) }
                        TextButton(onClick = onRetry) { Text(stringResource(R.string.upload_retry)) }
                    }
                    ready -> {
                        TextButton(onClick = onRemove) { Text(stringResource(R.string.upload_remove)) }
                        TextButton(onClick = onOpen, enabled = !opening) { Text(stringResource(R.string.upload_watch)) }
                    }
                    removable -> TextButton(onClick = onRemove) { Text(stringResource(R.string.upload_remove)) }
                }
            }
        }
    }
}

private fun statusIcon(item: UploadItem, server: ServerState?): ImageVector = when {
    item.status == UploadStatus.FAILED || server?.status == "failed" || server?.status == UploadItem.SERVER_GONE -> Icons.Outlined.ErrorOutline
    item.status == UploadStatus.DONE && server?.status == "ready" -> Icons.Outlined.CheckCircle
    item.status == UploadStatus.DONE -> Icons.Outlined.HourglassTop
    item.isImport -> Icons.Outlined.CloudDownload
    else -> Icons.Outlined.CloudUpload
}

@Composable
private fun statusTint(item: UploadItem, server: ServerState?) = when {
    item.status == UploadStatus.FAILED || server?.status == "failed" || server?.status == UploadItem.SERVER_GONE -> MaterialTheme.colorScheme.error
    item.status == UploadStatus.DONE && server?.status == "ready" -> MaterialTheme.colorScheme.primary
    else -> MaterialTheme.colorScheme.onSurfaceVariant
}

@Composable
private fun statusText(item: UploadItem, server: ServerState?): String = when (item.status) {
    UploadStatus.QUEUED -> stringResource(R.string.upload_status_queued)
    UploadStatus.UPLOADING -> stringResource(R.string.upload_status_uploading)
    UploadStatus.WAITING -> stringResource(R.string.upload_status_waiting, item.error.orEmpty()).trim()
    UploadStatus.FAILED -> stringResource(R.string.upload_status_failed, item.error.orEmpty()).trim()
    UploadStatus.CANCELLED -> stringResource(R.string.upload_status_cancelled)
    UploadStatus.DONE -> when (server?.status) {
        null -> stringResource(R.string.upload_status_checking)
        "uploading", "queued" -> stringResource(if (item.isImport) R.string.upload_status_import_queued else R.string.upload_status_server_queued)
        "processing" -> stringResource(R.string.upload_status_processing, server.progress.toInt())
        "ready" -> stringResource(R.string.upload_status_ready)
        "failed" -> stringResource(R.string.upload_status_processing_failed)
        else -> stringResource(R.string.upload_status_gone)
    }
}

private const val POLL_MS = 4_000L
