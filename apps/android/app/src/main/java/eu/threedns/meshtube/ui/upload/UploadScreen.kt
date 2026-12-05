package eu.threedns.meshtube.ui.upload

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.CloudUpload
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material.icons.outlined.PhotoLibrary
import androidx.compose.material.icons.outlined.Tag
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.InputChip
import androidx.compose.material3.InputChipDefaults
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.saveable
import androidx.lifecycle.viewmodel.compose.SavedStateHandleSaveableApi
import androidx.lifecycle.createSavedStateHandle
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.Category
import eu.threedns.meshtube.data.api.PublicChannel
import eu.threedns.meshtube.data.api.Quota
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.home.categoryLabel
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Login
import eu.threedns.meshtube.ui.nav.StudioChannel
import eu.threedns.meshtube.ui.nav.Upload
import eu.threedns.meshtube.ui.nav.Uploads
import eu.threedns.meshtube.upload.UploadRequest
import eu.threedns.meshtube.upload.UploadRules
import eu.threedns.meshtube.util.Strings
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Formular und Datei eines Uploads; überlebt Drehen, den Ausflug in die Dateiauswahl UND das Beenden der App durch das
 * System (SavedStateHandle) – gerade während der Auswahl von Datei oder Vorschaubild beenden schwache Geräte die App.
 */
@OptIn(SavedStateHandleSaveableApi::class)
class UploadViewModel(private val container: AppContainer, initialUri: String?, private val handle: SavedStateHandle) : ViewModel() {
    var file by mutableStateOf<PickedFile?>(null)
        private set
    var inspecting by mutableStateOf(false)
        private set

    /** Darf die App die Datei dauerhaft lesen? false = geteilt; dann nur, solange MeshTube läuft. */
    var persistable by mutableStateOf(true)
        private set

    /** Sofort aus dem gemeinsamen Stand (Teilen zeigte sonst jedes Mal erst eine Ladeanzeige); [load] frischt auf. */
    var channels by mutableStateOf(container.myChannels.list.value)
        private set
    var loadError by mutableStateOf<Throwable?>(null)
        private set
    var categories by mutableStateOf<List<Category>>(emptyList())
        private set
    var quota by mutableStateOf<Quota?>(null)
        private set

    var channelId by handle.saveable { mutableStateOf<String?>(null) }
    var title by handle.saveable { mutableStateOf("") }
    var description by handle.saveable { mutableStateOf("") }
    var visibility by handle.saveable { mutableStateOf("public") }
    var tags by handle.saveable { mutableStateOf<List<String>>(emptyList()) }
        private set
    var tagInput by mutableStateOf("")
        private set
    var tagSuggestions by mutableStateOf<List<String>>(emptyList())
        private set
    var categoryId by handle.saveable { mutableStateOf<String?>(null) }
    var shortPreference by handle.saveable { mutableStateOf("auto") }
    var sensitiveType by handle.saveable { mutableStateOf<String?>(null) }

    var submitting by mutableStateOf(false)
        private set
    var submitError by mutableStateOf<String?>(null)
        private set
    var started by handle.saveable { mutableStateOf(false) }
        private set

    /** Titel, den die App aus dem Dateinamen vorgeschlagen hat (ein neuer Name ersetzt nur ihn, nie eine Eingabe). */
    private var suggestedTitle by handle.saveable { mutableStateOf("") }
    private var suggestJob: Job? = null

    init {
        channels?.let { list -> if (channelId == null || list.none { it.id == channelId }) channelId = defaultChannel(list) }
        load()
        // Nach dem Beenden der App: die zuletzt gewählte Datei (sonst die geteilte, mit der der Bildschirm kam).
        (handle.get<String>(KEY_FILE) ?: initialUri)?.let { select(it.toUri()) }
    }

    private var loadRunning = false

    fun load() {
        // Der Bildschirm ruft beim ersten Zeigen noch einmal (Kanäle sind dann noch unterwegs): nicht alles doppelt holen.
        if (loadRunning) return
        loadRunning = true
        loadError = null
        viewModelScope.launch {
            runCatching { container.myChannels.reload() }
                .onSuccess { list ->
                    channels = list
                    if (channelId == null || list.none { it.id == channelId }) channelId = defaultChannel(list)
                }
                // Mit Kanälen aus dem Stand bleibt das Formular – ein Fehler beim Auffrischen zählt dann nicht.
                .onFailure { if (channels == null) loadError = it }
            loadRunning = false
        }
        viewModelScope.launch { runCatching { container.api.categories(ranked = false) }.onSuccess { categories = it } }
        viewModelScope.launch { runCatching { container.api.quota() }.onSuccess { quota = it } }
    }

    private fun defaultChannel(list: List<PublicChannel>): String? = (list.firstOrNull { it.isDefault } ?: list.firstOrNull())?.id

    fun select(uri: Uri) {
        handle[KEY_FILE] = uri.toString()
        inspecting = true
        submitError = null
        viewModelScope.launch {
            // Schon hier prüfen, ob die Freigabe dauerhaft ist – das steht dann im Formular, nicht erst nach dem Start.
            persistable = runCatching {
                container.context.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                true
            }.getOrDefault(false)
            val picked = inspectFile(container.context, uri)
            file = picked
            val suggestion = UploadRules.titleFromFileName(picked.name)
            if (title.isBlank() || title == suggestedTitle) title = suggestion
            suggestedTitle = suggestion
            inspecting = false
        }
    }

    fun onTagInput(value: String) {
        // Komma oder Leerzeichen am Ende schließt einen Tag ab (wie im Web).
        if (value.endsWith(",") || value.endsWith(" ")) {
            addTag(value.dropLast(1))
            return
        }
        tagInput = value
        suggestJob?.cancel()
        val q = UploadRules.normalizeTag(value)
        if (q.isEmpty()) {
            tagSuggestions = emptyList()
            return
        }
        suggestJob = viewModelScope.launch {
            delay(250)
            tagSuggestions = runCatching { container.api.tagSuggest(q) }.getOrDefault(emptyList()).filter { it !in tags }.take(8)
        }
    }

    fun addTag(raw: String) {
        val tag = UploadRules.normalizeTag(raw)
        tagInput = ""
        tagSuggestions = emptyList()
        if (tag.isEmpty() || tag in tags || tags.size >= MAX_TAGS) return
        tags = tags + tag
    }

    fun removeTag(tag: String) {
        tags = tags - tag
    }

    /** Warum die Datei so nicht geht (Format, unbekannte Größe, Grenzen) – null = in Ordnung. */
    fun fileProblem(): String? {
        val f = file ?: return null
        // Das Kontingent rechnet der Server beim Kanal-INHABER ab. Lädt man als Bearbeiter in einen fremden Kanal hoch,
        // sagt das eigene Kontingent nichts – dann entscheidet der Server (früher sperrte hier ein volles eigenes).
        val q = quota?.takeIf { channels?.firstOrNull { it.id == channelId }?.isOwner != false }
        return when {
            !f.readable -> Strings.get(R.string.upload_error_no_access)
            f.serverName == null -> Strings.get(R.string.upload_error_format, f.name)
            f.size <= 0 -> Strings.get(R.string.upload_error_size_unknown)
            q != null && q.maxUploadBytes > 0 && f.size > q.maxUploadBytes -> Strings.get(R.string.upload_error_too_large, Format.bytes(q.maxUploadBytes))
            q != null && q.quotaBytes >= 0 && q.usedBytes + f.size > q.quotaBytes ->
                Strings.get(R.string.upload_error_quota, Format.bytes(q.usedBytes), Format.bytes(q.quotaBytes))
            q != null && q.dailyQuotaBytes >= 0 && q.dailyUsedBytes + f.size > q.dailyQuotaBytes ->
                Strings.get(R.string.upload_error_daily_quota, Format.bytes(q.dailyQuotaBytes))
            else -> null
        }
    }

    val canSubmit: Boolean
        get() = file != null && !inspecting && fileProblem() == null && channelId != null && title.trim().isNotEmpty() && !submitting

    fun submit() {
        val f = file ?: return
        val channel = channelId ?: return
        val name = f.serverName ?: return
        if (!canSubmit) return
        // Ein angefangener Tag im Feld zählt mit.
        if (tagInput.isNotBlank()) addTag(tagInput)
        submitting = true
        submitError = null
        viewModelScope.launch {
            runCatching {
                container.uploads.start(
                    UploadRequest(
                        uri = f.uri,
                        fileName = name,
                        size = f.size,
                        mimeType = f.mime,
                        channelId = channel,
                        title = title.trim(),
                        description = description.trim(),
                        visibility = visibility,
                        tags = tags,
                        categoryId = categoryId,
                        shortPreference = shortPreference,
                        sensitiveType = sensitiveType,
                    ),
                )
            }.onSuccess { started = true }
                .onFailure { e ->
                    submitError = when {
                        e is ApiException && e.isNetwork -> Strings.get(R.string.common_error_network_text)
                        e is ApiException -> e.message
                        else -> e.message ?: Strings.get(R.string.common_error_unknown)
                    }
                }
            submitting = false
        }
    }

    companion object {
        const val MAX_TAGS = 10
        private const val KEY_FILE = "file"
    }
}

/**
 * Video hochladen: Datei wählen (Galerie oder Dateien) bzw. die geteilte übernehmen, Angaben wie im Web (Kanal, Titel,
 * Beschreibung, Sichtbarkeit, Tags, Kategorie, Art, sensibel), Kontingent – „Hochladen“ übergibt an den
 * [eu.threedns.meshtube.upload.UploadManager], der Fortschritt steht danach unter „Uploads“.
 */
@Composable
fun UploadScreen(route: Upload) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val user by container.account.user.collectAsStateWithLifecycle()
    val vm = viewModel { UploadViewModel(container, route.uri, createSavedStateHandle()) }
    LaunchedEffect(vm.started) { if (vm.started) nav.replace(Uploads) }
    // Als Gast geöffnet (etwa aus „Teilen“) und dann angemeldet: Kanäle jetzt laden.
    LaunchedEffect(user?.id) { if (user != null && vm.channels == null) vm.load() }

    val gallery = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> uri?.let(vm::select) }
    val documents = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri -> uri?.let(vm::select) }
    val pickGallery = { gallery.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.VideoOnly)) }
    val pickFile = { documents.launch(arrayOf("video/*")) }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.upload_title)) },
                navigationIcon = { IconButton(onClick = nav::back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back)) } },
                actions = {
                    TextButton(onClick = { nav.open(Uploads) }) { Text(stringResource(R.string.upload_list)) }
                },
            )
        },
    ) { padding ->
        Box(Modifier.padding(padding).fillMaxSize()) {
            val channels = vm.channels
            val error = vm.loadError
            when {
                user == null -> EmptyBox(
                    stringResource(R.string.upload_sign_in),
                    icon = Icons.Outlined.CloudUpload,
                    action = stringResource(R.string.common_sign_in) to { nav.open(Login()) },
                )
                channels == null && error != null -> ErrorBox(error, onRetry = vm::load)
                channels == null -> LoadingBox()
                channels.isEmpty() -> NoChannel()
                else -> UploadForm(vm, channels, pickGallery, pickFile)
            }
        }
    }
}

@Composable
private fun NoChannel() {
    val nav = LocalNavigator.current
    EmptyBox(
        stringResource(R.string.upload_no_channel),
        stringResource(R.string.upload_no_channel_text),
        icon = Icons.Outlined.CloudUpload,
        action = stringResource(R.string.upload_open_studio) to { nav.open(StudioChannel()) },
    )
}

@Composable
private fun UploadForm(vm: UploadViewModel, channels: List<PublicChannel>, pickGallery: () -> Unit, pickFile: () -> Unit) {
    val container = LocalContainer.current
    val config by container.account.config.collectAsStateWithLifecycle()
    val shortMax = config?.shortMaxSeconds ?: 60
    Box(Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()), contentAlignment = Alignment.TopCenter) {
        Column(
            Modifier.widthIn(max = 720.dp).fillMaxWidth().padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            FileCard(vm, pickGallery, pickFile)
            ChannelPicker(channels, vm.channelId, onSelect = { vm.channelId = it }, enabled = !vm.submitting)
            OutlinedTextField(
                value = vm.title,
                onValueChange = { vm.title = it.take(120) },
                modifier = Modifier.fillMaxWidth().tvDpadExit(),
                enabled = !vm.submitting,
                singleLine = true,
                label = { Text(stringResource(R.string.upload_field_title)) },
                isError = vm.file != null && vm.title.isBlank(),
                supportingText = { Text("${vm.title.length}/120") },
                keyboardOptions = KeyboardOptions.Default.tvSafe(),
            )
            OutlinedTextField(
                value = vm.description,
                onValueChange = { vm.description = it.take(5000) },
                modifier = Modifier.fillMaxWidth().tvDpadExit(),
                enabled = !vm.submitting,
                minLines = 3,
                maxLines = 8,
                label = { Text(stringResource(R.string.upload_field_description)) },
                supportingText = { Text(stringResource(R.string.upload_field_description_hint)) },
                keyboardOptions = KeyboardOptions.Default.tvSafe(),
            )
            Section(stringResource(R.string.upload_field_visibility)) {
                val options = listOf(
                    "public" to R.string.visibility_public,
                    "unlisted" to R.string.visibility_unlisted,
                    "private" to R.string.visibility_private,
                )
                SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                    options.forEachIndexed { i, (value, label) ->
                        SegmentedButton(
                            selected = vm.visibility == value,
                            onClick = { vm.visibility = value },
                            shape = SegmentedButtonDefaults.itemShape(i, options.size),
                            enabled = !vm.submitting,
                        ) { Text(stringResource(label), maxLines = 1, overflow = TextOverflow.Ellipsis) }
                    }
                }
                Text(
                    stringResource(
                        when (vm.visibility) {
                            "unlisted" -> R.string.upload_visibility_unlisted_hint
                            "private" -> R.string.upload_visibility_private_hint
                            else -> R.string.upload_visibility_public_hint
                        },
                    ),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Section(stringResource(R.string.upload_field_kind)) {
                val options = listOf(
                    "auto" to R.string.upload_kind_auto,
                    "short" to R.string.upload_kind_short,
                    "video" to R.string.upload_kind_video,
                )
                SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                    options.forEachIndexed { i, (value, label) ->
                        SegmentedButton(
                            selected = vm.shortPreference == value,
                            onClick = { vm.shortPreference = value },
                            shape = SegmentedButtonDefaults.itemShape(i, options.size),
                            enabled = !vm.submitting,
                        ) { Text(stringResource(label), maxLines = 1, overflow = TextOverflow.Ellipsis) }
                    }
                }
                val f = vm.file
                val detected = f != null && f.portrait && (f.durationMs ?: Long.MAX_VALUE) <= shortMax * 1000L
                Text(
                    when {
                        vm.shortPreference != "auto" -> stringResource(R.string.upload_kind_fixed_hint)
                        f != null && f.durationMs != null -> stringResource(if (detected) R.string.upload_kind_detected_short else R.string.upload_kind_detected_video)
                        else -> pluralStringResource(R.plurals.upload_kind_auto_hint, shortMax, shortMax)
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            TagsField(vm)
            ValuePicker(
                stringResource(R.string.upload_field_category),
                listOf<Pair<String?, String>>(null to stringResource(R.string.upload_category_none)) + vm.categories.map { it.id to categoryLabel(it) },
                vm.categoryId,
                onSelect = { vm.categoryId = it },
                enabled = !vm.submitting,
            )
            ValuePicker(
                stringResource(R.string.upload_field_sensitive),
                listOf(
                    null to stringResource(R.string.upload_sensitive_none),
                    "violent" to stringResource(R.string.upload_sensitive_violent),
                    "sexual" to stringResource(R.string.upload_sensitive_sexual),
                    "other" to stringResource(R.string.upload_sensitive_other),
                ),
                vm.sensitiveType,
                onSelect = { vm.sensitiveType = it },
                enabled = !vm.submitting,
            )
            vm.quota?.let { quota ->
                Surface(shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh) {
                    QuotaUsage(quota, Modifier.fillMaxWidth().padding(16.dp))
                }
            }
            vm.submitError?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium) }
            Button(
                onClick = vm::submit,
                enabled = vm.canSubmit,
                modifier = Modifier.fillMaxWidth().height(52.dp),
                shapes = ButtonDefaults.shapes(),
            ) {
                if (vm.submitting) {
                    LoadingIndicator(Modifier.size(24.dp), color = MaterialTheme.colorScheme.onPrimary)
                    Spacer(Modifier.width(12.dp))
                    Text(stringResource(R.string.upload_starting))
                } else {
                    Icon(Icons.Outlined.CloudUpload, null)
                    Spacer(Modifier.width(10.dp))
                    Text(stringResource(R.string.upload_submit))
                }
            }
            Spacer(Modifier.height(16.dp))
        }
    }
}

@Composable
private fun Section(title: String, content: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(title, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
        content()
    }
}

/** Gewählte Datei (Vorschau, Name, Größe, Dauer) bzw. die Auswahl; darunter, was nicht passt. */
@Composable
private fun FileCard(vm: UploadViewModel, pickGallery: () -> Unit, pickFile: () -> Unit) {
    val file = vm.file
    Surface(shape = RoundedCornerShape(24.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            when {
                vm.inspecting -> Box(Modifier.fillMaxWidth().height(96.dp), contentAlignment = Alignment.Center) { LoadingIndicator() }
                file == null -> {
                    Text(stringResource(R.string.upload_pick_title), style = MaterialTheme.typography.titleMedium)
                    Text(stringResource(R.string.upload_formats_hint), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        FilledTonalButton(onClick = pickGallery, shapes = ButtonDefaults.shapes()) {
                            Icon(Icons.Outlined.PhotoLibrary, null)
                            Spacer(Modifier.width(8.dp))
                            Text(stringResource(R.string.upload_pick_gallery))
                        }
                        OutlinedButton(onClick = pickFile, shapes = ButtonDefaults.shapes()) {
                            Icon(Icons.Outlined.FolderOpen, null)
                            Spacer(Modifier.width(8.dp))
                            Text(stringResource(R.string.upload_pick_files))
                        }
                    }
                }
                else -> {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(
                            Modifier
                                .width(128.dp)
                                .aspectRatio(16f / 9f)
                                .clip(RoundedCornerShape(12.dp))
                                .background(MaterialTheme.colorScheme.surfaceContainerHighest),
                            contentAlignment = Alignment.Center,
                        ) {
                            val thumb = file.thumbnail
                            if (thumb != null) {
                                Image(thumb, null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                            } else {
                                VideoPlaceholderIcon()
                            }
                        }
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(file.name, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            Text(
                                listOfNotNull(
                                    file.size.takeIf { it > 0 }?.let { Format.bytes(it) },
                                    file.durationMs?.let { Format.position(it) },
                                    if (file.width != null && file.height != null) "${file.width}×${file.height}" else null,
                                ).joinToString(" · "),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        TextButton(onClick = pickGallery, enabled = !vm.submitting) { Text(stringResource(R.string.upload_pick_other)) }
                        TextButton(onClick = pickFile, enabled = !vm.submitting) { Text(stringResource(R.string.upload_pick_files)) }
                    }
                    vm.fileProblem()?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium) }
                    if (!vm.persistable) {
                        Text(stringResource(R.string.upload_shared_hint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
    }
}

/** Tags als Chips (höchstens 10), Eingabe mit Vorschlägen der Instanz. */
@Composable
private fun TagsField(vm: UploadViewModel) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(
            value = vm.tagInput,
            onValueChange = vm::onTagInput,
            modifier = Modifier.fillMaxWidth().tvDpadExit(),
            enabled = !vm.submitting && vm.tags.size < UploadViewModel.MAX_TAGS,
            singleLine = true,
            label = { Text(stringResource(R.string.upload_field_tags)) },
            leadingIcon = { Icon(Icons.Outlined.Tag, null) },
            supportingText = { Text(stringResource(R.string.upload_tags_hint, vm.tags.size, UploadViewModel.MAX_TAGS)) },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done, autoCorrectEnabled = false).tvSafe(),
            keyboardActions = KeyboardActions(onDone = { vm.addTag(vm.tagInput) }),
        )
        if (vm.tagSuggestions.isNotEmpty()) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                vm.tagSuggestions.forEach { tag ->
                    AssistChip(onClick = { vm.addTag(tag) }, label = { Text("#$tag") })
                }
            }
        }
        if (vm.tags.isNotEmpty()) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                vm.tags.forEach { tag ->
                    InputChip(
                        selected = false,
                        onClick = { vm.removeTag(tag) },
                        label = { Text("#$tag") },
                        trailingIcon = { Icon(Icons.Outlined.Close, stringResource(R.string.upload_tag_remove, tag), Modifier.size(InputChipDefaults.IconSize)) },
                        enabled = !vm.submitting,
                    )
                }
            }
        }
    }
}
