package eu.threedns.meshtube.ui.studio.videos

import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import eu.threedns.meshtube.data.api.ApiJson
import kotlinx.serialization.Serializable
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.viewModelScope
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.Caption
import eu.threedns.meshtube.data.api.Category
import eu.threedns.meshtube.data.api.MeshTubeApi
import eu.threedns.meshtube.data.api.PublicChannel
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.data.api.SuggestChannel
import eu.threedns.meshtube.util.Strings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import okhttp3.MediaType

/**
 * Die bearbeitbaren Angaben eines Videos – genau das, was „Speichern“ schickt. Ein Vergleich mit dem zuletzt
 * gespeicherten Stand sagt, ob es ungespeicherte Änderungen gibt. Serialisierbar: Ungespeichertes übersteht so das
 * Beenden der App (SavedStateHandle).
 */
/** Schlüssel des ungespeicherten Formulars im SavedStateHandle. */
private const val KEY_DRAFT = "draft"
private const val KEY_CAPTION_LANG = "captionLang"

@Serializable
data class VideoForm(
    val title: String,
    val description: String,
    val visibility: String,
    val tags: List<String>,
    val categoryId: String?,
    val shortPreference: String,
    val sensitiveType: String?,
    val channelId: String,
    val downloadEnabled: Boolean,
    val scheduleEnabled: Boolean,
    val scheduleAt: Long?,
) {
    companion object {
        fun from(video: PublicVideo, now: Long = System.currentTimeMillis()): VideoForm {
            val scheduled = video.scheduled(now)
            return VideoForm(
                title = video.title,
                description = video.description,
                visibility = video.visibility,
                tags = video.tags,
                categoryId = video.category?.id,
                shortPreference = video.shortPreference,
                sensitiveType = video.sensitiveType,
                channelId = video.channel.id,
                downloadEnabled = video.downloadEnabled,
                scheduleEnabled = scheduled,
                scheduleAt = if (scheduled) video.publishedAt else null,
            )
        }
    }
}

/**
 * Video bearbeiten (wie /studio/videos/<id> im Web). Das Formular kommt EINMAL aus den geladenen Daten: Neu geladene
 * Daten (Verarbeitung fertig, nach dem Speichern) aktualisieren Vorschau und Eckdaten, aber nie ungespeicherte Eingaben.
 */
class StudioVideoViewModel(
    private val container: AppContainer,
    val videoId: String,
    /** Ungespeicherte Änderungen über das Beenden der App hinaus (Vorschaubild/Untertitel wählen → System beendet sie). */
    private val handle: SavedStateHandle? = null,
) : ViewModel() {
    var video by mutableStateOf<PublicVideo?>(null)
        private set
    var loadError by mutableStateOf<Throwable?>(null)
        private set
    var channels by mutableStateOf<List<PublicChannel>>(emptyList())
        private set
    var categories by mutableStateOf<List<Category>>(emptyList())
        private set

    var form by mutableStateOf<VideoForm?>(null)
        private set
    private var savedForm by mutableStateOf<VideoForm?>(null)

    /** Stand beim Laden bzw. letzten Speichern: war für später geplant / ist schon veröffentlicht. */
    var wasScheduled by mutableStateOf(false)
        private set
    var alreadyPublished by mutableStateOf(false)
        private set

    var tagInput by mutableStateOf("")
        private set
    var tagSuggestions by mutableStateOf<List<String>>(emptyList())
        private set

    var saving by mutableStateOf(false)
        private set
    var saveError by mutableStateOf<String?>(null)
        private set

    /** Runner-Fortschritt (0–100), solange verarbeitet wird. */
    var progress by mutableDoubleStateOf(0.0)
        private set

    var captions by mutableStateOf<List<Caption>>(emptyList())
        private set
    var captionJobs by mutableStateOf<List<CaptionJob>>(emptyList())
        private set
    private var captionLangState by mutableStateOf(
        handle?.get<String>(KEY_CAPTION_LANG) ?: Strings.locale.value.language.lowercase().ifEmpty { "en" },
    )

    /** Im SavedStateHandle: Beendet das System die App während der Dateiauswahl, landete die Datei sonst unter der Standardsprache. */
    var captionLang: String
        get() = captionLangState
        set(value) {
            captionLangState = value
            handle?.set(KEY_CAPTION_LANG, value)
        }
    var captionBusy by mutableStateOf(false)
        private set
    var autoBusy by mutableStateOf(false)
        private set

    /** Nutzer-Kreis: null = noch nicht geladen (erst, wenn „Nutzer-Kreis“ gewählt ist). */
    var members by mutableStateOf<List<AudienceMember>?>(null)
        private set
    var audienceQuery by mutableStateOf("")
        private set
    var audienceResults by mutableStateOf<List<AudienceMember>>(emptyList())
        private set

    var collaborators by mutableStateOf<List<VideoCollaborator>>(emptyList())
        private set
    var collabInput by mutableStateOf("")
        private set
    var collabSuggestions by mutableStateOf<List<SuggestChannel>>(emptyList())
        private set
    var collabBusy by mutableStateOf(false)
        private set

    var thumbBusy by mutableStateOf(false)
        private set

    /** Nach dem Löschen: Der Bildschirm geht zurück. */
    var deleted by mutableStateOf(false)
        private set

    private val _messages = MutableSharedFlow<String>(extraBufferCapacity = 4)
    val messages: SharedFlow<String> = _messages.asSharedFlow()

    private var tagJob: Job? = null
    private var audienceJob: Job? = null
    private var collabJob: Job? = null

    val dirty: Boolean get() = form != null && form != savedForm

    /** Kanal laut letztem Speichern (für den Hinweis „wird beim Speichern verschoben“). */
    val savedChannelId: String? get() = savedForm?.channelId
    val processing: Boolean get() = video?.inProgress == true
    val captionsActive: Boolean get() = captionJobs.any { it.active }

    init {
        load()
    }

    fun load() {
        loadError = null
        viewModelScope.launch {
            try {
                val v = container.api.video(videoId)
                // Rechte vorab prüfen – dieselbe Regel wie beim Speichern (Inhaber, Bearbeiter, Admin). Sonst stünde ein
                // Formular da, das nie speichern kann (ein öffentliches Video kann jeder laden).
                val jobs = container.api.captionJobs(videoId)
                applyLoaded(v)
                captionJobs = jobs.items
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                loadError = e
                return@launch
            }
            loadCaptions()
            loadCollaborators()
            if (form?.visibility == "circle") loadAudience()
        }
        viewModelScope.launch { runCatching { container.myChannels.get() }.onSuccess { channels = it } }
        viewModelScope.launch { runCatching { container.api.categories(ranked = false) }.onSuccess { categories = it } }
    }

    private fun applyLoaded(v: PublicVideo) {
        video = v
        v.processingProgress?.let { progress = it }
        if (form == null) {
            val f = VideoForm.from(v)
            // Vor dem Beenden der App Ungespeichertes: weiter als Entwurf (bleibt „ungespeichert“ gegenüber dem Server).
            val draft = handle?.get<String>(KEY_DRAFT)?.let { runCatching { ApiJson.decodeFromString(VideoForm.serializer(), it) }.getOrNull() }
            form = draft ?: f
            savedForm = f
            rememberPublishState(v)
        }
    }

    private fun rememberPublishState(v: PublicVideo) {
        val now = System.currentTimeMillis()
        wasScheduled = v.scheduled(now)
        alreadyPublished = v.publishedAt.let { it != null && it <= now }
    }

    fun update(transform: VideoForm.() -> VideoForm) {
        val f = form ?: return
        form = f.transform()
        saveError = null
        persistDraft()
    }

    /** Nur Ungespeichertes merken (gleich dem Serverstand → nichts). */
    private fun persistDraft() {
        val h = handle ?: return
        val f = form
        h[KEY_DRAFT] = if (f == null || f == savedForm) null else ApiJson.encodeToString(VideoForm.serializer(), f)
    }

    fun setVisibility(value: String) {
        update { copy(visibility = value) }
        if (value == "circle" && members == null) loadAudience()
    }

    fun setSchedule(enabled: Boolean) = update {
        // Ohne gewählten Zeitpunkt: nächste volle Stunde in einer Stunde – sichtbar, und man stellt nur noch nach.
        val at = scheduleAt ?: run {
            val hour = 3_600_000L
            (System.currentTimeMillis() / hour + 2) * hour
        }
        // Ausschalten nimmt den vorgeschlagenen Zeitpunkt zurück – an/aus ohne Wahl ist dann keine Änderung.
        copy(scheduleEnabled = enabled, scheduleAt = if (enabled) at else savedForm?.scheduleAt)
    }

    // ------------------------------------------------------------ Tags

    fun onTagInput(value: String) {
        tagInput = value
        tagJob?.cancel()
        val q = normalizeTag(value)
        if (q.isEmpty()) {
            tagSuggestions = emptyList()
            return
        }
        tagJob = viewModelScope.launch {
            delay(250)
            val have = form?.tags.orEmpty()
            tagSuggestions = runCatching { container.api.tagSuggest(q) }.getOrDefault(emptyList()).filter { it !in have }.take(8)
        }
    }

    fun addTag(raw: String) {
        val tag = normalizeTag(raw)
        tagInput = ""
        tagSuggestions = emptyList()
        tagJob?.cancel()
        update { if (tag.isEmpty() || tag in tags || tags.size >= MAX_TAGS) this else copy(tags = tags + tag) }
    }

    fun removeTag(tag: String) = update { copy(tags = tags - tag) }

    // ------------------------------------------------------------ Speichern

    fun save() {
        if (saving) return
        // Ein angefangener Tag im Feld zählt mit (wie beim Upload).
        if (tagInput.isNotBlank()) addTag(tagInput)
        val f = form ?: return
        val now = System.currentTimeMillis()
        val schedule = f.visibility == "public" && f.scheduleEnabled
        when {
            f.title.isBlank() -> {
                saveError = Strings.get(R.string.studio_videos_error_title)
                return
            }
            schedule && (f.scheduleAt == null || f.scheduleAt <= now) -> {
                saveError = Strings.get(R.string.studio_videos_error_schedule_past)
                return
            }
        }
        val publishedAt = when {
            schedule -> f.scheduleAt
            // Planung war aktiv und wurde abgeschaltet → jetzt veröffentlichen. Sonst bleibt das Datum unangetastet
            // (kein versehentliches Umdatieren eines längst veröffentlichten Videos).
            wasScheduled && f.visibility == "public" -> now
            else -> null
        }
        val fields = buildJsonObject {
            put("title", f.title.trim())
            put("description", f.description)
            put("visibility", f.visibility)
            put("shortPreference", f.shortPreference)
            put("sensitiveType", f.sensitiveType?.let(::JsonPrimitive) ?: JsonNull)
            put("channelId", f.channelId)
            putJsonArray("tags") { f.tags.forEach { add(it) } }
            put("categoryId", f.categoryId?.let(::JsonPrimitive) ?: JsonNull)
            put("downloadEnabled", f.downloadEnabled)
            if (publishedAt != null) put("publishedAt", publishedAt)
        }
        val moved = f.channelId != savedForm?.channelId
        saving = true
        saveError = null
        viewModelScope.launch {
            runCatching { container.api.patchVideo(videoId, fields) }
                .onSuccess { updated ->
                    video = updated
                    savedForm = f
                    persistDraft()
                    rememberPublishState(updated)
                    StudioVideoEvents.videoUpdated(updated)
                    _messages.tryEmit(Strings.get(if (moved) R.string.studio_videos_saved_moved else R.string.studio_videos_saved))
                }
                .onFailure { saveError = errorMessage(it, R.string.studio_videos_save_failed) }
            saving = false
        }
    }

    /** Ungespeicherte Änderungen verwerfen (Rückfrage beim Zurück). */
    fun discard() {
        form = savedForm
        persistDraft()
        tagInput = ""
    }

    // ------------------------------------------------------------ Verarbeitung

    /** Stand des Runners; ändert sich der Status, kommt das Video frisch (Vorschau, Dauer, Link) – das Formular bleibt. */
    suspend fun pollProcessing() {
        val p = runCatching { container.api.transcodeProgress(videoId) }.getOrNull() ?: return
        progress = p.progress
        if (p.status != video?.status) reloadVideo()
    }

    private suspend fun reloadVideo() {
        runCatching { container.api.video(videoId) }.onSuccess { v ->
            val wasReady = video?.isReady == true
            video = v
            StudioVideoEvents.videoUpdated(v)
            if (!wasReady && v.isReady) loadCaptions()
        }
    }

    // ------------------------------------------------------------ Vorschaubild

    /**
     * Die drei Standbilder, die der Runner erzeugt (`thumbs/thumb-1..3.webp` neben dem Video). Abgeleitet aus der
     * Adresse des aktuellen Bilds – so stimmen Medien-Domain und Zugriffs-Token (private Videos) von selbst.
     */
    val thumbnailCandidates: List<String>
        get() {
            val v = video ?: return emptyList()
            if (!v.isReady) return emptyList()
            val url = v.thumbnailUrl ?: return emptyList()
            val marker = "/media/videos/${v.id}/"
            val at = url.indexOf(marker)
            if (at < 0) return emptyList()
            val base = url.substring(0, at + marker.length)
            val token = url.substringAfter('?', "").split('&').firstOrNull { it.startsWith("t=") }
            return (1..3).map { n -> base + "thumbs/thumb-$n.webp" + (token?.let { "?$it" } ?: "") }
        }

    /** Ist [candidate] gerade das Vorschaubild? (Vergleich ohne Token und Größen-Parameter.) */
    fun isCurrentThumbnail(candidate: String): Boolean =
        video?.thumbnailUrl?.substringBefore('?') == candidate.substringBefore('?')

    fun uploadThumbnail(bytes: ByteArray, type: MediaType) {
        if (thumbBusy) return
        thumbBusy = true
        viewModelScope.launch {
            runCatching { container.api.uploadThumbnail(videoId, bytes, type) }
                .onSuccess { applyThumbnail(it.url) }
                .onFailure { _messages.tryEmit(errorMessage(it, R.string.studio_videos_thumbnail_failed)) }
            thumbBusy = false
        }
    }

    /**
     * Ein erzeugtes Standbild als Vorschaubild setzen. Eine eigene Route dafür gibt es nicht – also wie im Web ein
     * Bild hochladen, nur eben dieses (der Server rechnet es ohnehin neu).
     */
    fun useCandidate(url: String) {
        if (thumbBusy || isCurrentThumbnail(url)) return
        thumbBusy = true
        viewModelScope.launch {
            runCatching {
                val absolute = container.apiClient.resolve(url) ?: url
                val bytes = container.apiClient.fetchBytes(absolute)
                container.api.uploadThumbnail(videoId, bytes, MeshTubeApi.IMAGE_WEBP)
            }
                .onSuccess { applyThumbnail(it.url) }
                .onFailure { _messages.tryEmit(errorMessage(it, R.string.studio_videos_thumbnail_failed)) }
            thumbBusy = false
        }
    }

    private fun applyThumbnail(url: String) {
        val v = video ?: return
        val updated = v.copy(thumbnailUrl = url)
        video = updated
        StudioVideoEvents.videoUpdated(updated)
        _messages.tryEmit(Strings.get(R.string.studio_videos_thumbnail_saved))
    }

    // ------------------------------------------------------------ Untertitel

    fun loadCaptions() {
        viewModelScope.launch { refreshCaptions() }
    }

    suspend fun refreshCaptions() {
        runCatching { container.api.captions(videoId) }.onSuccess { captions = it.items }
        runCatching { container.api.captionJobs(videoId) }.onSuccess { captionJobs = it.items }
    }

    private fun validLang(): String? {
        val lang = captionLang.trim().lowercase()
        if (!LANG.matches(lang)) {
            _messages.tryEmit(Strings.get(R.string.studio_videos_caption_lang_invalid))
            return null
        }
        return lang
    }

    /** VTT/SRT aus dem Dokumenten-Picker hochladen; eine Spur derselben Sprache wird ersetzt. */
    fun uploadCaption(uri: Uri) {
        val lang = validLang() ?: return
        if (captionBusy) return
        captionBusy = true
        viewModelScope.launch {
            try {
                val text = withContext(Dispatchers.IO) { readText(uri) }
                when {
                    text == null -> _messages.tryEmit(Strings.get(R.string.studio_videos_caption_too_large))
                    "-->" !in text -> _messages.tryEmit(Strings.get(R.string.studio_videos_caption_invalid_file))
                    else -> {
                        container.api.uploadCaption(videoId, lang, text)
                        _messages.tryEmit(Strings.get(R.string.studio_videos_caption_saved))
                        refreshCaptions()
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _messages.tryEmit(errorMessage(e, R.string.studio_videos_caption_upload_failed))
            } finally {
                captionBusy = false
            }
        }
    }

    /** Datei als UTF-8 (ohne BOM); null, wenn sie größer ist, als der Server annimmt (2 MB). */
    private fun readText(uri: Uri): String? {
        val stream = container.context.contentResolver.openInputStream(uri) ?: throw java.io.IOException("unreadable")
        val out = java.io.ByteArrayOutputStream()
        stream.use { input ->
            val buffer = ByteArray(8192)
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                out.write(buffer, 0, n)
                if (out.size() > MAX_CAPTION_BYTES) return null
            }
        }
        return String(out.toByteArray(), Charsets.UTF_8).removePrefix(BYTE_ORDER_MARK)
    }

    /** Transkription per Whisper auf dem Runner einreihen ([lang] = Wiederholen eines fehlgeschlagenen Auftrags). */
    fun autoCaption(lang: String? = null) {
        val target = lang ?: validLang() ?: return
        if (autoBusy) return
        autoBusy = true
        viewModelScope.launch {
            runCatching { container.api.autoCaption(videoId, target) }
                .onSuccess {
                    _messages.tryEmit(Strings.get(R.string.studio_videos_transcription_started))
                    refreshCaptions()
                }
                .onFailure { _messages.tryEmit(errorMessage(it, R.string.studio_videos_transcription_start_failed)) }
            autoBusy = false
        }
    }

    fun removeCaption(caption: Caption) {
        viewModelScope.launch {
            runCatching { container.api.deleteCaption(videoId, caption.lang) }
                .onSuccess { captions = captions.filterNot { it.lang == caption.lang } }
                .onFailure { _messages.tryEmit(errorMessage(it, R.string.studio_videos_remove_failed)) }
        }
    }

    // ------------------------------------------------------------ Nutzer-Kreis

    fun loadAudience() {
        viewModelScope.launch {
            runCatching { container.api.audienceMembers(videoId) }
                .onSuccess { members = it }
                .onFailure { if (members == null) members = emptyList() }
        }
    }

    fun onAudienceQuery(value: String) {
        audienceQuery = value
        audienceJob?.cancel()
        val q = value.trim()
        if (q.isEmpty()) {
            audienceResults = emptyList()
            return
        }
        audienceJob = viewModelScope.launch {
            delay(250)
            val have = members.orEmpty().mapTo(HashSet()) { it.id }
            audienceResults = runCatching { container.api.searchAudience(videoId, q) }.getOrDefault(emptyList()).filter { it.id !in have }
        }
    }

    /** Freigaben wirken sofort, unabhängig vom Speichern (wie im Web). */
    fun addMember(user: AudienceMember) {
        viewModelScope.launch {
            runCatching { container.api.addAudienceMember(videoId, user.id) }
                .onSuccess {
                    members = it
                    audienceQuery = ""
                    audienceResults = emptyList()
                }
                .onFailure { _messages.tryEmit(errorMessage(it, R.string.studio_videos_add_failed)) }
        }
    }

    fun removeMember(user: AudienceMember) {
        viewModelScope.launch {
            runCatching { container.api.removeAudienceMember(videoId, user.id) }
                .onSuccess { members = members?.filterNot { it.id == user.id } }
                .onFailure { _messages.tryEmit(errorMessage(it, R.string.studio_videos_remove_failed)) }
        }
    }

    // ------------------------------------------------------------ Mit-Produzenten

    fun loadCollaborators() {
        viewModelScope.launch { runCatching { container.api.videoCollaborators(videoId) }.onSuccess { collaborators = it } }
    }

    fun onCollabInput(value: String) {
        collabInput = value
        collabJob?.cancel()
        val q = value.trim().removePrefix("@")
        if (q.isEmpty()) {
            collabSuggestions = emptyList()
            return
        }
        collabJob = viewModelScope.launch {
            delay(220)
            // Eigener Kanal und schon eingeladene fallen weg – die würde der Server ohnehin abweisen.
            val skip = collaborators.mapTo(HashSet()) { it.channel.id }.apply { video?.channel?.id?.let(::add) }
            collabSuggestions = runCatching { container.api.searchSuggest(q).channels }.getOrDefault(emptyList()).filter { it.id !in skip }
        }
    }

    fun invite(handle: String = collabInput) {
        val h = handle.trim().removePrefix("@")
        if (h.isEmpty() || collabBusy) return
        collabBusy = true
        collabJob?.cancel()
        collabSuggestions = emptyList()
        viewModelScope.launch {
            runCatching { container.api.inviteCollaborator(videoId, h) }
                .onSuccess {
                    collabInput = ""
                    _messages.tryEmit(Strings.get(R.string.studio_videos_invite_sent))
                    runCatching { container.api.videoCollaborators(videoId) }.onSuccess { collaborators = it }
                }
                .onFailure { _messages.tryEmit(errorMessage(it, R.string.studio_videos_invite_failed)) }
            collabBusy = false
        }
    }

    fun removeCollaborator(collab: VideoCollaborator) {
        viewModelScope.launch {
            runCatching { container.api.removeCollaborator(videoId, collab.channel.id) }
                .onSuccess { collaborators = collaborators.filterNot { it.channel.id == collab.channel.id } }
                .onFailure { _messages.tryEmit(errorMessage(it, R.string.studio_videos_remove_failed)) }
        }
    }

    // ------------------------------------------------------------ Löschen

    fun delete() {
        viewModelScope.launch {
            runCatching { container.api.deleteVideo(videoId) }
                .onSuccess {
                    StudioVideoEvents.videoDeleted(videoId)
                    deleted = true
                }
                .onFailure { _messages.tryEmit(errorMessage(it, R.string.studio_videos_delete_failed)) }
        }
    }

    private fun errorMessage(e: Throwable, fallback: Int): String = when {
        e is ApiException && e.isNetwork -> Strings.get(R.string.common_error_network_text)
        e is ApiException && e.message.isNotBlank() -> e.message
        else -> Strings.get(fallback)
    }

    companion object {
        /** Sprachcode wie der Server ihn annimmt (`de`, `en`, `pt-br` …). */
        private val LANG = Regex("^[a-z]{2,3}(-[a-z0-9]{2,8})?$")
        private const val MAX_CAPTION_BYTES = 2 * 1024 * 1024

        /** Kennung, die manche Editoren an den Anfang von UTF-8-Dateien setzen (als Zeichencode, nicht wörtlich im Quelltext). */
        private val BYTE_ORDER_MARK = Char(0xFEFF).toString()

        /** Takt der Fortschrittsabfrage beim Verarbeiten bzw. Transkribieren (wie im Web). */
        const val PROGRESS_POLL_MS = 2_500L
        const val CAPTION_POLL_MS = 3_000L
    }
}
