package eu.threedns.meshtube.ui.studio.videos

import android.app.DownloadManager
import android.os.Build
import android.os.Environment
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.net.toUri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.Category
import eu.threedns.meshtube.data.api.PublicChannel
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.data.api.Quota
import eu.threedns.meshtube.ui.components.Page
import eu.threedns.meshtube.ui.components.Pager
import eu.threedns.meshtube.util.Strings
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Sortierung der Studio-Liste – dieselben Spalten wie die Tabelle im Web (`sort` + `dir` an /videos/mine). */
enum class StudioSort(val column: String, val dir: String, val label: Int) {
    NEWEST("createdAt", "desc", R.string.studio_videos_sort_newest),
    OLDEST("createdAt", "asc", R.string.studio_videos_sort_oldest),
    TITLE("title", "asc", R.string.studio_videos_sort_title),
    STATUS("status", "asc", R.string.studio_videos_sort_status),
    VISIBILITY("visibility", "asc", R.string.studio_videos_sort_visibility),
}

/**
 * Studio-Start: eigene Videos (Filter, Sortierung, Endlos-Liste), Kontingent, Mehrfachauswahl mit den Sammelaktionen
 * des Webs (Löschen, Verschieben, Kategorie, Tags, Herunterladen). Lebt im Nav-Eintrag – Liste, Filter und Auswahl
 * überstehen Drehen und den Ausflug in den Editor.
 */
class StudioHomeViewModel(private val container: AppContainer) : ViewModel() {
    /** Alle Kanäle, die man bearbeiten darf (Verschieben-Ziele). */
    var channels by mutableStateOf<List<PublicChannel>>(emptyList())
        private set
    var categories by mutableStateOf<List<Category>>(emptyList())
        private set
    var quota by mutableStateOf<Quota?>(null)
        private set

    var query by mutableStateOf("")
        private set

    /** null = Videos und Shorts, sonst 'video' | 'short'. */
    var type by mutableStateOf<String?>(null)
        private set
    var channelFilter by mutableStateOf<String?>(null)
        private set
    var sort by mutableStateOf(StudioSort.NEWEST)
        private set

    var selected by mutableStateOf<Set<String>>(emptySet())
        private set
    var bulkBusy by mutableStateOf(false)
        private set

    private val _messages = MutableSharedFlow<String>(extraBufferCapacity = 4)

    /** Meldungen für die Snackbar (Ergebnis von Löschen und Sammelaktionen). */
    val messages: SharedFlow<String> = _messages.asSharedFlow()

    val pager = Pager(viewModelScope, key = { it.id }) { next -> loadPage(next) }

    private var searchJob: Job? = null
    private var lastSync = 0L

    /**
     * Nur EIGENE Kanäle filtern: /videos/mine listet die Videos der Kanäle, die einem gehören – bei einem Kanal, den
     * man nur bearbeitet, wäre die Liste immer leer.
     */
    val filterChannels: List<PublicChannel> get() = channels.filter { it.isOwner != false }

    val hasFilters: Boolean get() = query.isNotBlank() || type != null || channelFilter != null

    /** Arbeitet der Runner noch an einem der geladenen Videos? Dann fragt der Bildschirm den Stand im Takt ab. */
    val hasActive: Boolean get() = pager.items.any { it.inProgress }

    init {
        pager.refresh()
        lastSync = System.currentTimeMillis()
        loadMeta()
        loadQuota()
        viewModelScope.launch { StudioVideoEvents.updated.collect { video -> replace(mapOf(video.id to video)) } }
        viewModelScope.launch {
            StudioVideoEvents.deleted.collect { id ->
                pager.update { list -> list.filterNot { it.id == id } }
                selected = selected - id
                loadQuota()
            }
        }
    }

    private suspend fun loadPage(next: String?): Page<PublicVideo> {
        val page = container.api.myVideos(next?.toLongOrNull(), sort.column, sort.dir, query, channelFilter, type)
        // Upload-Entwürfe lässt schon der Server weg; doppelt hält besser – ein halber Upload ist kein Video.
        return Page(page.items.filter { it.status != "uploading" }, page.nextCursor?.toString())
    }

    private fun loadMeta() {
        viewModelScope.launch { runCatching { container.api.myChannels() }.onSuccess { channels = it } }
        viewModelScope.launch { runCatching { container.api.categories(ranked = false) }.onSuccess { categories = it } }
    }

    /** Kontingent neu laden – nur nach Ereignissen, die es ändern (Löschen, fertig verarbeitet), nicht im Takt. */
    fun loadQuota() {
        viewModelScope.launch { runCatching { container.api.quota() }.onSuccess { quota = it } }
    }

    fun refresh(pull: Boolean = false) {
        pager.refresh(pull)
        lastSync = System.currentTimeMillis()
        loadQuota()
        if (channels.isEmpty()) loadMeta()
    }

    fun onQuery(value: String) {
        query = value.take(100)
        searchJob?.cancel()
        searchJob = viewModelScope.launch {
            delay(300)
            resetSelectionAndReload()
        }
    }

    fun setTypeFilter(value: String?) {
        if (type == value) return
        type = value
        resetSelectionAndReload()
    }

    fun setChannel(value: String?) {
        if (channelFilter == value) return
        channelFilter = value
        resetSelectionAndReload()
    }

    fun setSorting(value: StudioSort) {
        if (sort == value) return
        sort = value
        reload()
    }

    /** Eine Sammelaktion darf nie Videos treffen, die nach einem Filterwechsel gar nicht mehr in der Liste stehen. */
    private fun resetSelectionAndReload() {
        selected = emptySet()
        reload()
    }

    /**
     * Neu laden mit geänderten Filtern: Liste erst leeren – sonst stünden bis zur Antwort die Treffer des alten
     * Filters da, und die Ladeanzeige säße unsichtbar am Listenende.
     */
    private fun reload() {
        pager.update { emptyList() }
        pager.refresh()
        lastSync = System.currentTimeMillis()
    }

    // ------------------------------------------------------------ Auswahl

    fun toggle(id: String) {
        selected = if (id in selected) selected - id else selected + id
    }

    fun selectAll() {
        val all = pager.items.map { it.id }.toSet()
        selected = if (selected.containsAll(all)) emptySet() else all
    }

    fun clearSelection() {
        selected = emptySet()
    }

    val allSelected: Boolean get() = pager.items.isNotEmpty() && pager.items.all { it.id in selected }

    // ------------------------------------------------------------ Abgleich

    /** Geänderte Einträge an Ort und Stelle ersetzen – nachgeladene Seiten und die Scrollposition bleiben. */
    private fun replace(byId: Map<String, PublicVideo>) {
        if (byId.isEmpty()) return
        pager.update { list -> list.map { byId[it.id] ?: it } }
    }

    /**
     * Stand der Verarbeitung nachziehen (wie `refreshProgress` im Web): erste Seite neu holen und Einträge ersetzen.
     * Was in Arbeit ist, aber weiter unten steht, wird einzeln abgefragt (höchstens ein paar – ein Kanal-Import kann
     * Hunderte gleichzeitig einreihen). [includeNew]: neu Hochgeladenes oben einfügen (nach der Rückkehr vom Upload).
     */
    suspend fun sync(includeNew: Boolean = false) {
        if (!pager.loaded || pager.loading) return
        lastSync = System.currentTimeMillis()
        val first = runCatching { loadPage(null) }.getOrNull() ?: return
        val fresh = first.items.associateBy { it.id }
        val current = pager.items
        val changes = HashMap<String, PublicVideo>()
        var statusChanged = false
        current.forEach { old ->
            val now = fresh[old.id] ?: return@forEach
            if (now != old) changes[old.id] = now
            if (now.status != old.status) statusChanged = true
        }
        for (old in current.filter { it.inProgress && it.id !in fresh }.take(OFFPAGE_POLL_LIMIT)) {
            val p = runCatching { container.api.transcodeProgress(old.id) }.getOrNull() ?: continue
            if (p.status != old.status) {
                statusChanged = true
                changes[old.id] = runCatching { container.api.video(old.id) }.getOrElse { old.copy(status = p.status) }
            } else {
                changes[old.id] = old.copy(processingProgress = p.progress)
            }
        }
        replace(changes)
        if (includeNew && sort == StudioSort.NEWEST) {
            val known = pager.items.mapTo(HashSet()) { it.id }
            val added = first.items.filter { it.id !in known }
            if (added.isNotEmpty()) {
                pager.update { added + it }
                statusChanged = true
            }
        }
        // Die endgültige Größe steht erst nach dem Transcode fest – beim Statuswechsel springt der Verbrauch.
        if (statusChanged) loadQuota()
    }

    /** Beim Zurückkehren auf den Bildschirm (vom Upload, Editor, Browser): Liste abgleichen, aber nicht zurücksetzen. */
    fun onResume() {
        if (System.currentTimeMillis() - lastSync < RESUME_SYNC_MS) return
        viewModelScope.launch { sync(includeNew = true) }
    }

    // ------------------------------------------------------------ Aktionen

    fun delete(video: PublicVideo) {
        viewModelScope.launch {
            runCatching { container.api.deleteVideo(video.id) }
                .onSuccess {
                    pager.update { list -> list.filterNot { it.id == video.id } }
                    selected = selected - video.id
                    _messages.tryEmit(Strings.get(R.string.studio_videos_deleted))
                    loadQuota()
                }
                .onFailure { _messages.tryEmit(Strings.get(R.string.studio_videos_delete_failed_reason, errorMessage(it))) }
        }
    }

    /** Videos der Auswahl, in Listenreihenfolge (die Auswahl selbst ist ungeordnet). */
    private fun selectedVideos(): List<PublicVideo> = pager.items.filter { it.id in selected }

    /**
     * Sammelaktion nacheinander ausführen (wie im Web: einzeln, damit ein Fehler die übrigen nicht aufhält) und das
     * Ergebnis melden; danach die Liste neu laden.
     */
    private fun bulk(action: suspend (PublicVideo) -> Unit, success: (Int) -> String, partial: (Int, Int) -> String) {
        val videos = selectedVideos()
        if (videos.isEmpty() || bulkBusy) return
        bulkBusy = true
        viewModelScope.launch {
            var done = 0
            var failed = 0
            for (video in videos) {
                if (runCatching { action(video) }.isSuccess) done++ else failed++
            }
            bulkBusy = false
            selected = emptySet()
            _messages.tryEmit(if (failed > 0) partial(done, failed) else success(done))
            refresh()
        }
    }

    fun bulkDelete() = bulk(
        action = { container.api.deleteVideo(it.id) },
        success = { Strings.plural(R.plurals.studio_videos_bulk_deleted, it, it) },
        partial = { done, failed -> Strings.get(R.string.studio_videos_bulk_deleted_partial, done, failed) },
    )

    fun bulkMove(channel: PublicChannel) = bulk(
        action = { container.api.patchVideo(it.id, JsonObject(mapOf("channelId" to JsonPrimitive(channel.id)))) },
        success = { Strings.plural(R.plurals.studio_videos_bulk_moved, it, it, channel.name) },
        partial = { done, failed -> Strings.get(R.string.studio_videos_bulk_moved_partial, done, failed) },
    )

    fun bulkCategory(category: Category, label: String) = bulk(
        action = { container.api.patchVideo(it.id, JsonObject(mapOf("categoryId" to JsonPrimitive(category.id)))) },
        success = { Strings.plural(R.plurals.studio_videos_bulk_category, it, label, it) },
        partial = { done, failed -> Strings.get(R.string.studio_videos_bulk_category_partial, done, failed) },
    )

    /** Tags ANHÄNGEN (dedupliziert, höchstens 10) – die eigenen Tags jedes Videos bleiben, wie im Web. */
    fun bulkAddTags(add: List<String>) {
        val tags = add.map(::normalizeTag).filter { it.isNotEmpty() }.distinct()
        if (tags.isEmpty()) return
        bulk(
            action = { video ->
                val merged = (video.tags + tags).distinct().take(MAX_TAGS)
                container.api.patchVideo(video.id, JsonObject(mapOf("tags" to JsonArray(merged.map(::JsonPrimitive)))))
            },
            success = { Strings.plural(R.plurals.studio_videos_bulk_tags, it, it) },
            partial = { done, failed -> Strings.get(R.string.studio_videos_bulk_tags_partial, done, failed) },
        )
    }

    /**
     * Originale herunterladen (nur Videos mit erlaubtem Download) über den DownloadManager des Systems: läuft im
     * Hintergrund weiter, zeigt Fortschritt und landet unter „Downloads“. Der Name kommt vom Server (Titel + echte
     * Endung); die Anmeldung geht als Kopfzeile mit, weil auch private Videos dabei sein können.
     */
    fun bulkDownload() {
        // Anwendungs-Context: Die Schleife läuft in der ViewModel-Coroutine und darf keine Activity festhalten.
        val context = container.context
        val all = selectedVideos()
        val videos = all.filter { it.downloadable }
        if (videos.isEmpty()) {
            _messages.tryEmit(Strings.get(R.string.studio_videos_bulk_download_none))
            return
        }
        val token = container.session.session.value.token
        val manager = context.getSystemService(DownloadManager::class.java) ?: return
        viewModelScope.launch {
            var started = 0
            for (video in videos) {
                val url = container.apiClient.url("/videos/${video.id}/download").toString()
                val name = container.apiClient.downloadFileName(url) ?: "${fileSafe(video.title)}.mp4"
                val request = DownloadManager.Request(url.toUri())
                    .setTitle(video.title)
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                if (token != null) request.addRequestHeader("Authorization", "Bearer $token")
                // Ab Android 10 ohne Speicher-Berechtigung in den öffentlichen Ordner; davor in den App-Ordner.
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
                } else {
                    request.setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, name)
                }
                if (runCatching { manager.enqueue(request) }.isSuccess) started++
            }
            selected = emptySet()
            _messages.tryEmit(
                if (started < all.size) {
                    Strings.plural(R.plurals.studio_videos_bulk_download_skipped, started, started)
                } else {
                    Strings.plural(R.plurals.studio_videos_bulk_download_started, started, started)
                },
            )
        }
    }

    private fun fileSafe(title: String): String = title.replace(Regex("[\\\\/:*?\"<>|]+"), "").trim().take(80).ifEmpty { "video" }

    private fun errorMessage(e: Throwable): String = when {
        e is ApiException && e.isNetwork -> Strings.get(R.string.common_error_network_text)
        else -> e.message?.takeIf { it.isNotBlank() } ?: Strings.get(R.string.common_error_unknown)
    }

    companion object {
        /** Abfragetakt, solange der Runner an etwas arbeitet (wie im Web). */
        const val POLL_MS = 5_000L
        private const val OFFPAGE_POLL_LIMIT = 8
        private const val RESUME_SYNC_MS = 3_000L
    }
}
