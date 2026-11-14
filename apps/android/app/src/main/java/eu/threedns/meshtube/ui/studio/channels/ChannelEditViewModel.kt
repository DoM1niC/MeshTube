package eu.threedns.meshtube.ui.studio.channels

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.PublicChannel
import eu.threedns.meshtube.util.Strings
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.launch

/** Ergebnis der Echtzeit-Prüfung eines Handles (wie HandleInput.svelte). */
enum class HandleCheck { Idle, Checking, Available, Taken, Invalid }

/** Ein Link im Formular; [key] hält die Zeile beim Entfernen stabil (Fokus, Eingabe). */
data class EditLink(val key: Long, val platform: String, val url: String, val label: String)

/** Was „gespeichert“ heißt – Vergleich für „ungespeicherte Änderungen“. */
private data class FormState(val name: String, val handle: String, val description: String, val links: List<ChannelLinkBody>)

/** Stand des Sync-Formulars (ebenfalls für die Rückfrage beim Verlassen). */
private data class SyncForm(
    val url: String,
    val enabled: Boolean,
    val metadata: Boolean,
    val interval: String,
    val since: Long?,
    val kind: String,
    val unlimited: Boolean,
    val max: String,
)

private val EMPTY_SYNC = SyncForm("", enabled = true, metadata = true, interval = "60", since = null, kind = "all", unlimited = true, max = "50")

/** Ende der Bearbeitung von außen: übertragen oder gelöscht – der Bildschirm geht dann zurück. */
enum class ChannelGone { Transferred, Deleted }

/** Höchstzahl der Links eines Kanals (`channelLinksSchema`). */
const val MAX_LINKS = 15

/**
 * Kanal bearbeiten bzw. neu anlegen ([channelId] = null). Das Formular (Name, Handle, Beschreibung, Links) wird erst mit
 * „Speichern“ übernommen; Bilder, Sichtbarkeit, Kreis, Bearbeiter, Sync, Föderation, Übertragen und Löschen wirken wie
 * im Web sofort. Alles lebt hier, damit Drehen oder ein kurzer Ausflug in die Bildauswahl nichts verliert.
 */
class ChannelEditViewModel(private val container: AppContainer, val channelId: String?) : ViewModel() {
    val isNew: Boolean get() = channelId == null

    var channel by mutableStateOf<PublicChannel?>(null)
        private set
    var loadError by mutableStateOf<Throwable?>(null)
        private set

    private val _messages = MutableSharedFlow<String>(extraBufferCapacity = 8)
    val messages = _messages.asSharedFlow()

    private fun say(text: String) {
        _messages.tryEmit(text)
    }

    private fun say(id: Int, vararg args: Any) = say(Strings.get(id, *args))

    val isAdmin: Boolean get() = container.account.user.value?.isAdmin == true

    /** Inhaber (bzw. Admin – der Server lässt Admins überall durch, das Web zeigt ihnen dieselben Abschnitte). */
    val isOwner: Boolean get() = channel?.isOwner == true

    // ------------------------------------------------------------ Formular

    var name by mutableStateOf("")
    var handle by mutableStateOf("")
        private set
    var description by mutableStateOf("")
    val links = mutableStateListOf<EditLink>()
    private var nextLinkKey = 0L
    private var saved = FormState("", "", "", emptyList())

    var handleCheck by mutableStateOf(HandleCheck.Idle)
        private set
    private var checkJob: Job? = null

    var saving by mutableStateOf(false)
        private set

    /** Neu angelegter Kanal – der Bildschirm wechselt dann in dessen Editor (Bilder, Sichtbarkeit …). */
    var created by mutableStateOf<PublicChannel?>(null)
        private set

    /** Meldung „Kanalgrenze erreicht“ (CHANNEL_LIMIT) – als Dialog, nicht als flüchtige Snackbar. */
    var limitMessage by mutableStateOf<String?>(null)

    var gone by mutableStateOf<ChannelGone?>(null)
        private set

    fun load() {
        val id = channelId ?: return
        loadError = null
        viewModelScope.launch {
            runCatching { container.api.channelById(id) }
                .onSuccess { c ->
                    applyChannel(c)
                    resetForm(c)
                    loadExtras(c)
                }
                .onFailure { loadError = it }
        }
    }

    private fun applyChannel(c: PublicChannel, keepAudience: Boolean = false) {
        // PATCH/Upload liefern den Kanal ohne isOwner/synced/Zähler – die bleiben vom ersten Laden.
        val old = channel
        channel = c.copy(
            isOwner = c.isOwner ?: old?.isOwner,
            synced = c.synced ?: old?.synced,
            videoCount = c.videoCount ?: old?.videoCount,
            subscriberCount = c.subscriberCount ?: old?.subscriberCount,
            audience = if (keepAudience && old != null) old.audience else c.audience,
        )
        if (!keepAudience) audience = c.audience
    }

    private fun resetForm(c: PublicChannel) {
        name = c.name
        handle = c.handle
        description = c.description
        links.clear()
        c.links.forEach { links.add(EditLink(nextLinkKey++, it.platform, it.url, it.label.orEmpty())) }
        handleCheck = HandleCheck.Idle
        saved = formState()
    }

    private fun formState() = FormState(name.trim(), handle.trim().lowercase(), description, cleanedLinks())

    /** Leere Links fallen weg, ein Label gibt es nur bei „Sonstiges“ (wie cleanedLinks() im Web). */
    private fun cleanedLinks(): List<ChannelLinkBody> = links
        .filter { it.url.isNotBlank() }
        .map { ChannelLinkBody(it.platform, it.url.trim(), if (it.platform == "other") it.label.trim().ifBlank { null } else null) }

    val formDirty: Boolean
        get() = if (isNew) {
            created == null && (name.isNotBlank() || handle.isNotBlank() || description.isNotBlank())
        } else {
            channel != null && formState() != saved
        }

    /** Ungespeichert irgendwo (Formular oder Sync-Einstellungen)? Dann fragt „Zurück“ nach. */
    val dirty: Boolean get() = formDirty || syncDirty

    val nameValid: Boolean get() = name.isNotBlank() && name.trim().length <= 64

    val canSave: Boolean
        get() = !saving && nameValid && handleCheck != HandleCheck.Taken && handleCheck != HandleCheck.Invalid &&
            handleCheck != HandleCheck.Checking && (isNew || formDirty) && (isNew || handle.isNotBlank())

    /** Handle tippen: sofort säubern, nach 300 ms Ruhe beim Server nachfragen (eigener Kanal zählt als frei). */
    fun onHandleChange(value: String) {
        handle = normalizeHandleInput(value)
        checkJob?.cancel()
        val h = handle
        if (h.isEmpty() || h == channel?.handle) {
            handleCheck = HandleCheck.Idle
            return
        }
        handleCheck = HandleCheck.Checking
        checkJob = viewModelScope.launch {
            delay(300)
            if (!HANDLE_PATTERN.matches(h)) {
                handleCheck = HandleCheck.Invalid
                return@launch
            }
            handleCheck = runCatching { container.api.handleAvailable(h, channelId) }
                .map { if (it.available) HandleCheck.Available else if (it.reason == "invalid") HandleCheck.Invalid else HandleCheck.Taken }
                // Prüfung fehlgeschlagen (kein Netz): nicht blockieren, beim Speichern entscheidet der Server.
                .getOrDefault(HandleCheck.Idle)
        }
    }

    fun addLink() {
        if (links.size < MAX_LINKS) links.add(EditLink(nextLinkKey++, "website", "", ""))
    }

    fun updateLink(key: Long, transform: (EditLink) -> EditLink) {
        val i = links.indexOfFirst { it.key == key }
        if (i >= 0) links[i] = transform(links[i])
    }

    fun removeLink(key: Long) {
        links.removeAll { it.key == key }
    }

    fun save() {
        if (!canSave) return
        if (isNew) create() else update()
    }

    private fun create() {
        saving = true
        viewModelScope.launch {
            val body = ChannelCreateBody(name = name.trim(), description = description, handle = handle.ifBlank { null })
            runCatching { container.api.createChannel(body) }
                // Damit gilt das Formular als gespeichert (formDirty) – der Wechsel in den Editor fragt nicht nach.
                .onSuccess {
                    created = it
                    // Neuer Kanal: Menüs, Upload und Kanalseite wissen es sofort (gemeinsamer Stand).
                    container.myChannels.refresh()
                }
                .onFailure { e -> handleSaveError(e) }
            saving = false
        }
    }

    private fun update() {
        val id = channelId ?: return
        saving = true
        viewModelScope.launch {
            val body = ChannelPatchBody(name = name.trim(), handle = handle, description = description, links = cleanedLinks())
            runCatching { container.api.patchChannel(id, body) }
                .onSuccess { c ->
                    // Das Formular ändert die Sichtbarkeit nicht: Die Antwort kann einen Stand VOR einem gleichzeitig
                    // laufenden Wechsel tragen und stellte ihn sonst zurück.
                    applyChannel(c, keepAudience = true)
                    resetForm(c)
                    // Name/Handle im gemeinsamen Stand nachziehen (Upload-Auswahl, Live-Auswahl, Filter).
                    container.myChannels.refresh()
                    say(R.string.studio_channels_saved)
                }
                .onFailure { e -> handleSaveError(e) }
            saving = false
        }
    }

    private fun handleSaveError(e: Throwable) {
        val api = e as? ApiException
        when (api?.code) {
            "CHANNEL_LIMIT" -> limitMessage = api.message
            "HANDLE_TAKEN" -> {
                handleCheck = HandleCheck.Taken
                say(api.message)
            }
            else -> say(messageOf(e))
        }
    }

    // ------------------------------------------------------------ Bilder

    var uploadingAvatar by mutableStateOf(false)
        private set
    var uploadingBanner by mutableStateOf(false)
        private set

    /** Zugeschnittenes Bild hochladen ([kind] = avatar | banner) – gilt sofort, wie im Web. */
    fun uploadImage(kind: String, jpeg: ByteArray) {
        val id = channelId ?: return
        if (kind == "avatar") uploadingAvatar = true else uploadingBanner = true
        viewModelScope.launch {
            runCatching { container.api.uploadChannelImage(id, kind, jpeg) }
                .onSuccess { result ->
                    channel = channel?.let { if (kind == "avatar") it.copy(avatarUrl = result.url) else it.copy(bannerUrl = result.url) }
                    if (kind == "avatar") container.myChannels.refresh()
                    say(if (kind == "avatar") R.string.studio_channels_avatar_saved else R.string.studio_channels_banner_saved)
                }
                .onFailure { say(messageOf(it)) }
            if (kind == "avatar") uploadingAvatar = false else uploadingBanner = false
        }
    }

    // ------------------------------------------------------------ Sichtbarkeit + Kreis

    var audience by mutableStateOf("public")
        private set
    var savingAudience by mutableStateOf(false)
        private set
    var members by mutableStateOf<List<AudienceMember>?>(null)
        private set
    var memberQuery by mutableStateOf("")
        private set
    var memberResults by mutableStateOf<List<AudienceMember>>(emptyList())
        private set
    private var searchJob: Job? = null

    /** Gilt sofort; schlägt es fehl, springt die Auswahl zurück. */
    fun changeAudience(value: String) {
        val id = channelId ?: return
        if (value == audience || savingAudience) return
        val previous = audience
        audience = value
        savingAudience = true
        viewModelScope.launch {
            runCatching { container.api.patchChannel(id, ChannelPatchBody(audience = value)) }
                .onSuccess {
                    channel = channel?.copy(audience = value)
                    say(R.string.studio_channels_audience_saved)
                    if (value == "circle" && members == null) loadMembers()
                }
                .onFailure {
                    audience = previous
                    say(messageOf(it))
                }
            savingAudience = false
        }
    }

    fun loadMembers() {
        val id = channelId ?: return
        viewModelScope.launch {
            runCatching { container.api.audienceMembers(id) }.onSuccess { members = it }.onFailure { say(messageOf(it)) }
        }
    }

    fun onMemberQuery(value: String) {
        memberQuery = value.take(100)
        searchJob?.cancel()
        val q = memberQuery.trim()
        if (q.isEmpty()) {
            memberResults = emptyList()
            return
        }
        val id = channelId ?: return
        searchJob = viewModelScope.launch {
            delay(250)
            val found = runCatching { container.api.searchAudienceUsers(id, q) }.getOrDefault(emptyList())
            val have = members.orEmpty().mapTo(HashSet()) { it.id }
            memberResults = found.filterNot { it.id in have }
        }
    }

    fun addMember(user: AudienceMember) {
        val id = channelId ?: return
        viewModelScope.launch {
            runCatching { container.api.addAudienceMember(id, user.id) }
                .onSuccess {
                    members = it
                    memberQuery = ""
                    memberResults = emptyList()
                }
                .onFailure { say(messageOf(it)) }
        }
    }

    fun removeMember(user: AudienceMember) {
        val id = channelId ?: return
        viewModelScope.launch {
            runCatching { container.api.removeAudienceMember(id, user.id) }
                .onSuccess { members = members?.filterNot { it.id == user.id } }
                .onFailure { say(messageOf(it)) }
        }
    }

    // ------------------------------------------------------------ Bearbeiter

    var editors by mutableStateOf<List<ChannelEditorEntry>?>(null)
        private set
    var editorHandle by mutableStateOf("")
    var addingEditor by mutableStateOf(false)
        private set

    private fun loadEditors(id: String) {
        viewModelScope.launch {
            runCatching { container.api.channelEditors(id) }.onSuccess { editors = it }
        }
    }

    fun addEditor() {
        val id = channelId ?: return
        val h = normalizeHandleInput(editorHandle)
        if (h.isEmpty() || addingEditor) return
        addingEditor = true
        viewModelScope.launch {
            runCatching { container.api.addChannelEditor(id, h) }
                .onSuccess {
                    editors = it
                    editorHandle = ""
                    say(R.string.studio_channels_editor_added)
                }
                .onFailure { say(messageOf(it)) }
            addingEditor = false
        }
    }

    fun removeEditor(editor: ChannelEditorEntry) {
        val id = channelId ?: return
        viewModelScope.launch {
            runCatching { container.api.removeChannelEditor(id, editor.userId) }
                .onSuccess {
                    editors = editors?.filterNot { it.userId == editor.userId }
                    say(R.string.studio_channels_editor_removed)
                }
                .onFailure { say(messageOf(it)) }
        }
    }

    // ------------------------------------------------------------ Synchronisation

    var syncLoaded by mutableStateOf(false)
        private set
    var syncConfig by mutableStateOf<ChannelSyncConfig?>(null)
        private set
    var syncUrl by mutableStateOf("")
    var syncEnabled by mutableStateOf(true)
    var syncMetadata by mutableStateOf(true)
    var syncInterval by mutableStateOf("60")
    var syncSince by mutableStateOf<Long?>(null)
    var syncKind by mutableStateOf("all")
    var syncUnlimited by mutableStateOf(true)
    var syncMax by mutableStateOf("50")
    private var syncSaved = EMPTY_SYNC
    var syncSaving by mutableStateOf(false)
        private set
    var syncRunning by mutableStateOf(false)
        private set

    private fun syncForm() = SyncForm(syncUrl.trim(), syncEnabled, syncMetadata, syncInterval, syncSince, syncKind, syncUnlimited, syncMax)

    val syncDirty: Boolean get() = syncLoaded && syncForm() != syncSaved

    val syncIntervalValid: Boolean get() = syncInterval.toIntOrNull()?.let { it in 60..10080 } == true
    val syncMaxValid: Boolean get() = syncUnlimited || (syncMax.toIntOrNull() ?: 0) >= 1
    val syncUrlValid: Boolean get() = syncUrl.trim().let { it.startsWith("https://") || it.startsWith("http://") }
    val canSaveSync: Boolean get() = !syncSaving && syncUrlValid && syncIntervalValid && syncMaxValid

    private fun applySync(config: ChannelSyncConfig?) {
        syncConfig = config
        if (config != null) {
            syncUrl = config.sourceUrl
            syncEnabled = config.enabled
            syncMetadata = config.syncMetadata
            syncInterval = config.intervalMinutes.toString()
            syncSince = config.syncSince
            syncKind = config.contentKind
            syncUnlimited = config.maxVideos == 0
            syncMax = if (config.maxVideos > 0) config.maxVideos.toString() else "50"
        } else {
            syncUrl = EMPTY_SYNC.url
            syncEnabled = EMPTY_SYNC.enabled
            syncMetadata = EMPTY_SYNC.metadata
            syncInterval = EMPTY_SYNC.interval
            syncSince = EMPTY_SYNC.since
            syncKind = EMPTY_SYNC.kind
            syncUnlimited = EMPTY_SYNC.unlimited
            syncMax = EMPTY_SYNC.max
        }
        syncSaved = syncForm()
        syncLoaded = true
    }

    private fun loadSync(id: String) {
        viewModelScope.launch {
            runCatching { container.api.channelSync(id) }.onSuccess { applySync(it) }
        }
    }

    fun saveSync() {
        val id = channelId ?: return
        if (!canSaveSync) return
        syncSaving = true
        viewModelScope.launch {
            val body = ChannelSyncBody(
                url = syncUrl.trim(),
                enabled = syncEnabled,
                syncMetadata = syncMetadata,
                intervalMinutes = syncInterval.toInt(),
                syncSince = syncSince,
                contentKind = syncKind,
                maxVideos = if (syncUnlimited) 0 else syncMax.toInt(),
            )
            runCatching { container.api.saveChannelSync(id, body) }
                .onSuccess {
                    applySync(it)
                    channel = channel?.copy(synced = true)
                    // „Live gehen“ filtert Sync-Kanäle aus dem gemeinsamen Stand.
                    container.myChannels.refresh()
                    say(R.string.studio_channels_sync_saved)
                }
                .onFailure { say(messageOf(it)) }
            syncSaving = false
        }
    }

    fun runSync() {
        val id = channelId ?: return
        if (syncRunning) return
        syncRunning = true
        viewModelScope.launch {
            runCatching { container.api.runChannelSync(id) }
                .onSuccess {
                    say(
                        when (it.result) {
                            "queued" -> R.string.studio_channels_sync_started
                            "busy" -> R.string.studio_channels_sync_busy
                            else -> R.string.studio_channels_sync_gone
                        },
                    )
                    // Der Lauf trägt „zuletzt“ und Fehler nach – kurz warten, dann den Stand zeigen.
                    delay(1_500)
                    runCatching { container.api.channelSync(id) }.onSuccess { config ->
                        // Ungespeicherte Eingaben nicht überschreiben – nur den Laufstand übernehmen.
                        if (syncDirty) syncConfig = config else applySync(config)
                    }
                }
                .onFailure { say(messageOf(it)) }
            syncRunning = false
        }
    }

    fun removeSync() {
        val id = channelId ?: return
        viewModelScope.launch {
            runCatching { container.api.deleteChannelSync(id) }
                .onSuccess {
                    applySync(null)
                    channel = channel?.copy(synced = false)
                    container.myChannels.refresh()
                    say(R.string.studio_channels_sync_removed)
                }
                .onFailure { say(messageOf(it)) }
        }
    }

    // ------------------------------------------------------------ Föderation, Übertragen, Löschen

    var refederating by mutableStateOf(false)
        private set

    fun refederate() {
        val id = channelId ?: return
        if (refederating) return
        refederating = true
        viewModelScope.launch {
            runCatching { container.api.refederateChannel(id) }
                .onSuccess {
                    if (it.delivered > 0) {
                        say(Strings.plural(R.plurals.studio_channels_federate_sent, it.delivered, it.delivered, it.videos, it.totalVideos))
                    } else {
                        say(R.string.studio_channels_federate_none)
                    }
                }
                .onFailure { say(messageOf(it)) }
            refederating = false
        }
    }

    var transferHandle by mutableStateOf("")
    var transferring by mutableStateOf(false)
        private set

    fun transfer() {
        val id = channelId ?: return
        val h = normalizeHandleInput(transferHandle)
        if (h.isEmpty() || transferring) return
        transferring = true
        viewModelScope.launch {
            runCatching { container.api.transferChannel(id, h) }
                .onSuccess {
                    gone = ChannelGone.Transferred
                    container.myChannels.refresh()
                }
                .onFailure { say(messageOf(it)) }
            transferring = false
        }
    }

    var deleting by mutableStateOf(false)
        private set

    fun delete() {
        val id = channelId ?: return
        if (deleting) return
        deleting = true
        viewModelScope.launch {
            runCatching { container.api.deleteChannel(id) }
                .onSuccess {
                    gone = ChannelGone.Deleted
                    container.myChannels.refresh()
                }
                .onFailure { say(messageOf(it)) }
            deleting = false
        }
    }

    // ------------------------------------------------------------ Zusatzdaten nach dem Laden

    private fun loadExtras(c: PublicChannel) {
        // Zähler für den Kopf (by-id liefert keine).
        viewModelScope.launch {
            runCatching { container.api.channel(c.handle) }.onSuccess { full ->
                channel = channel?.copy(videoCount = full.videoCount, subscriberCount = full.subscriberCount)
            }
        }
        if (c.isOwner == true || isAdmin) {
            if (c.audience == "circle") loadMembers()
        }
        if (c.isOwner == true) {
            loadEditors(c.id)
            loadSync(c.id)
        }
    }

    // Erst hier: Kotlin initialisiert in Textreihenfolge, und load() greift auf die Felder darüber zu.
    init {
        load()
    }
}
