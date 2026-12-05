package eu.threedns.meshtube.upload

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import androidx.core.net.toUri
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.workDataOf
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.CreateVideoBody
import eu.threedns.meshtube.data.api.MeshTubeApi
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.data.api.UpdateVideoBody
import eu.threedns.meshtube.util.Strings
import eu.threedns.meshtube.util.bestEffort
import java.io.FileNotFoundException
import java.io.InputStream
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Was hochgeladen werden soll – Datei und alle Angaben des Formulars. */
data class UploadRequest(
    val uri: Uri,
    /** Name für den Server (mit passender Endung, siehe [UploadRules.serverFileName]). */
    val fileName: String,
    val size: Long,
    val mimeType: String?,
    val channelId: String,
    val title: String,
    val description: String = "",
    /** 'public' | 'unlisted' | 'private' */
    val visibility: String = "public",
    val tags: List<String> = emptyList(),
    val categoryId: String? = null,
    /** 'auto' | 'short' | 'video' */
    val shortPreference: String = "auto",
    /** null = nicht sensibel, sonst 'violent' | 'sexual' | 'other' */
    val sensitiveType: String? = null,
)

/**
 * Uploads im Hintergrund (tus). Ablauf: Entwurf anlegen (`POST /videos`), SOFORT die Angaben speichern (`PATCH`, damit
 * nichts verloren geht, falls der Upload abbricht), dann die Datei als WorkManager-Arbeit im Vordergrund hochladen – in
 * 8-MB-Stücken, nach einem Abbruch per HEAD ab dem Stand des Servers fortgesetzt, mit Netz-Bedingung und Backoff.
 * Die Datei wird aus dem ContentResolver gestreamt, nie kopiert. [items] ist der Stand für die Oberfläche.
 */
class UploadManager(
    private val context: Context,
    private val api: MeshTubeApi,
    private val scope: CoroutineScope,
) {
    private val store = UploadStore(context)
    private val _items = MutableStateFlow(UploadRules.prune(store.load(), System.currentTimeMillis()))

    /** Uploads und Importe dieses Geräts, neueste zuerst. */
    val items: StateFlow<List<UploadItem>> = _items.asStateFlow()

    /** Läuft gerade ein Upload? (Das automatische App-Update wartet dann.) */
    val busy: Boolean get() = _items.value.any { it.active && !it.isImport }

    private val workManager: WorkManager by lazy { WorkManager.getInstance(context) }
    private val tus by lazy { TusClient(api.client.http) }

    /** Letzte Fortschrittsmeldung je Upload (nicht jedes 64-kB-Stück soll eine neue Liste auslösen). */
    private val lastEmit = HashMap<String, Long>()

    init {
        scope.launch { watchWork() }
    }

    // ---------------------------------------------------------------- Für die Oberfläche

    /**
     * Upload starten: Entwurf + Angaben am Server, dann Arbeit einreihen. Wirft [ApiException] (Kontingent, Format,
     * keine Rechte …) – dann gibt es auch keinen Entwurf mehr.
     */
    suspend fun start(request: UploadRequest): UploadItem {
        // Dauerhaft lesen dürfen (Photo Picker, „Dateien“): dann übersteht der Upload auch einen Neustart der App.
        val persistent = runCatching {
            context.contentResolver.takePersistableUriPermission(request.uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            true
        }.getOrDefault(false)
        val video = try {
            api.createVideo(
                CreateVideoBody(
                    channelId = request.channelId,
                    filename = request.fileName,
                    title = request.title.take(120).ifBlank { null },
                    shortPreference = request.shortPreference,
                    sensitiveType = request.sensitiveType,
                ),
            )
        } catch (e: Exception) {
            // Kein Entwurf, kein Upload: die eben genommene dauerhafte Freigabe wieder zurückgeben.
            releaseUri(request.uri.toString())
            throw e
        }
        try {
            api.updateVideo(
                video.id,
                UpdateVideoBody(
                    title = request.title.trim().take(120).ifBlank { null },
                    description = request.description.take(5000),
                    visibility = request.visibility,
                    tags = request.tags.take(10),
                    categoryId = request.categoryId,
                    shortPreference = request.shortPreference,
                    sensitiveType = request.sensitiveType,
                ),
            )
        } catch (e: Exception) {
            // Ohne gespeicherte Angaben lieber gar kein Entwurf als ein privates Video mit Dateinamen als Titel.
            bestEffort { api.deleteVideo(video.id) }
            releaseUri(request.uri.toString())
            throw e
        }
        val item = UploadItem(
            videoId = video.id,
            title = request.title.ifBlank { video.title },
            fileName = request.fileName,
            uri = request.uri.toString(),
            mimeType = request.mimeType,
            size = request.size,
            persistent = persistent,
            instanceUrl = api.client.instanceUrl,
            createdAt = System.currentTimeMillis(),
        )
        put(item)
        enqueue(item.videoId)
        return item
    }

    /** Import per Link: Der Runner lädt; hier steht er nur, damit „Uploads“ die Verarbeitung zeigt. */
    fun addImport(video: PublicVideo) {
        put(
            UploadItem(
                videoId = video.id,
                kind = UploadItem.KIND_IMPORT,
                title = video.title,
                status = UploadStatus.DONE,
                instanceUrl = api.client.instanceUrl,
                createdAt = System.currentTimeMillis(),
                finishedAt = System.currentTimeMillis(),
                // Stand aus der Antwort (`queued`): Die Liste zeigt sofort „Import eingereiht“ statt „Wird geprüft“.
                serverStatus = video.status,
            ),
        )
    }

    /**
     * Stand der Verarbeitung am Server übernehmen (die Seite „Uploads“ fragt ihn ab). Auf die Platte nur, wenn sich der
     * Status ändert – der Fortschritt allein wechselt alle paar Sekunden und lebt nur im Speicher.
     */
    fun noteServerState(videoId: String, status: String, progress: Double) {
        val current = item(videoId) ?: return
        if (current.serverStatus == status) {
            if (current.serverProgress != progress) {
                _items.update { list -> list.map { if (it.videoId == videoId) it.copy(serverProgress = progress) else it } }
            }
            return
        }
        mutate(videoId) { it.copy(serverStatus = status, serverProgress = progress) }
    }

    /**
     * Darf „Erledigte entfernen“ den Eintrag nehmen? Nicht, solange er hochlädt – und auch nicht, solange der Server ihn
     * noch verarbeitet: Ein Import ist für die App sofort „übergeben“, das eigentliche Herunterladen (yt-dlp am Runner)
     * läuft dann erst. Vorher verschwand beim Aufräumen genau der Import, der gerade lief. Einträge einer anderen
     * Instanz lassen sich nicht mehr abfragen und gelten als erledigt.
     */
    fun clearable(item: UploadItem): Boolean = when {
        item.active -> false
        item.status != UploadStatus.DONE -> true
        item.serverSettled -> true
        else -> item.instanceUrl != null && item.instanceUrl != api.client.instanceUrl
    }

    /** Abbrechen: Arbeit stoppen, Entwurf und tus-Upload am Server verwerfen. */
    fun cancel(videoId: String) {
        val item = item(videoId) ?: return
        if (!item.active) return
        mutate(videoId) { it.copy(status = UploadStatus.CANCELLED, finishedAt = System.currentTimeMillis()) }
        workManager.cancelUniqueWork(workName(videoId))
        discardOnServer(item)
    }

    /** Erneut versuchen (nach FAILED): setzt am Stand des Servers fort. */
    fun retry(videoId: String) {
        val item = item(videoId) ?: return
        if (item.active || item.isImport || item.status == UploadStatus.DONE) return
        mutate(videoId) { it.copy(status = UploadStatus.QUEUED, error = null, finishedAt = null) }
        UploadNotifications.cancelResult(context, videoId)
        enqueue(videoId)
    }

    /** Aus der Liste nehmen (nur erledigte, siehe [clearable]). */
    fun remove(videoId: String) {
        val item = item(videoId) ?: return
        if (!clearable(item)) return
        item.uri?.let(::releaseUri)
        save(_items.value.filterNot { it.videoId == videoId })
    }

    /** Erledigtes aus der Liste nehmen – was noch lädt oder am Server noch verarbeitet wird, bleibt ([clearable]). */
    fun clearFinished() {
        val (gone, kept) = _items.value.partition(::clearable)
        if (gone.isEmpty()) return
        save(kept)
        gone.forEach { it.uri?.let(::releaseUri) }
    }

    // ---------------------------------------------------------------- Für den Worker

    internal fun item(videoId: String): UploadItem? = _items.value.firstOrNull { it.videoId == videoId }

    /** Ergebnis eines Durchgangs ([transfer]) für den Worker. */
    internal sealed interface Outcome {
        data object Done : Outcome

        /** Später erneut (kein Netz, Server kurz weg). */
        data class Retry(val reason: String) : Outcome
        data class Failed(val reason: String) : Outcome
    }

    /**
     * Die Datei hochladen bzw. fortsetzen. [onProgress] bekommt den Stand höchstens ein paarmal pro Sekunde (für die
     * Benachrichtigung).
     */
    internal suspend fun transfer(videoId: String, onProgress: (UploadItem) -> Unit): Outcome = withContext(Dispatchers.IO) {
        val start = item(videoId) ?: return@withContext Outcome.Failed(Strings.get(R.string.upload_error_unknown))
        if (start.instanceUrl != null && start.instanceUrl != api.client.instanceUrl) {
            return@withContext Outcome.Failed(Strings.get(R.string.upload_error_instance))
        }
        val uri = start.uri?.toUri() ?: return@withContext Outcome.Failed(Strings.get(R.string.upload_error_unknown))
        // tus braucht die Länge vorab (Upload-Length); ohne sie ginge der Upload nie zu Ende.
        if (start.size <= 0) return@withContext Outcome.Failed(Strings.get(R.string.upload_error_size_unknown))
        mutate(videoId) { it.copy(status = UploadStatus.UPLOADING, error = null) }
        try {
            var url = start.uploadUrl
            var offset = 0L
            if (url != null) {
                offset = try {
                    tus.offset(url)
                } catch (e: ApiException) {
                    // Am Server verfallen (Neustart, aufgeräumt): neu anlegen und von vorn.
                    if (e.status == 404 || e.status == 410) {
                        url = null
                        0L
                    } else {
                        throw e
                    }
                }
            }
            if (url == null) {
                url = try {
                    tus.create(
                        api.client.url("/upload"),
                        start.size,
                        mapOf(
                            "videoId" to videoId,
                            "filename" to start.fileName,
                            "filetype" to (start.mimeType ?: "video/mp4"),
                        ),
                    )
                } catch (e: ApiException) {
                    // Die Datei ist schon da (doppelt gestartet, Antwort verloren): fertig.
                    if (e.code == "ALREADY_UPLOADED") return@withContext finish(videoId)
                    throw e
                }
                val created = url
                mutate(videoId) { it.copy(uploadUrl = created) }
                offset = 0L
            }
            val target = url
            var stream: InputStream? = null
            var hiccups = 0
            try {
                while (offset < start.size) {
                    val input = stream ?: openAt(uri, offset).also { stream = it }
                    val length = minOf(CHUNK, start.size - offset)
                    var sent = offset
                    val body = ChunkBody(input, length) { n ->
                        sent += n
                        progress(videoId, sent, onProgress)
                    }
                    offset = try {
                        tus.patch(target, offset, body).also { hiccups = 0 }
                    } catch (e: ApiException) {
                        // Strom steht an unbekannter Stelle: schließen, Stand vom Server holen, dort neu öffnen.
                        bestEffort { stream?.close() }
                        stream = null
                        val recoverable = e.isNetwork || e.status == 409 || e.status >= 500
                        if (!recoverable || ++hiccups > MAX_HICCUPS) throw e
                        tus.offset(target)
                    }
                    mutate(videoId) { it.copy(sent = offset) }
                }
            } finally {
                bestEffort { stream?.close() }
            }
            finish(videoId)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: ApiException) {
            classify(e)
        } catch (_: SecurityException) {
            Outcome.Failed(Strings.get(if (start.persistent) R.string.upload_error_file_gone else R.string.upload_error_shared_gone))
        } catch (_: FileNotFoundException) {
            Outcome.Failed(Strings.get(if (start.persistent) R.string.upload_error_file_gone else R.string.upload_error_shared_gone))
        } catch (_: FileChangedException) {
            Outcome.Failed(Strings.get(R.string.upload_error_file_changed))
        } catch (_: java.io.IOException) {
            // Die Meldung von OkHttp („unexpected end of stream …“) gehört nicht in die Liste und die Benachrichtigung.
            Outcome.Retry(Strings.get(R.string.upload_error_network))
        }
    }

    private fun finish(videoId: String): Outcome {
        val item = item(videoId)
        mutate(videoId) { it.copy(status = UploadStatus.DONE, sent = it.size, error = null, finishedAt = System.currentTimeMillis()) }
        item?.uri?.let(::releaseUri)
        return Outcome.Done
    }

    private fun classify(e: ApiException): Outcome = when {
        e.isNetwork -> Outcome.Retry(Strings.get(R.string.upload_error_network))
        e.status >= 500 || e.status == 429 || e.status == 408 -> Outcome.Retry(e.message)
        e.isUnauthorized -> Outcome.Failed(Strings.get(R.string.upload_error_session))
        else -> Outcome.Failed(e.message)
    }

    /** Stand des Workers übernehmen (WAITING = wird später fortgesetzt, FAILED = endgültig). */
    internal fun markWaiting(videoId: String, reason: String) =
        mutate(videoId) { if (it.active) it.copy(status = UploadStatus.WAITING, error = reason) else it }

    internal fun markFailed(videoId: String, reason: String) =
        mutate(videoId) { if (it.active) it.copy(status = UploadStatus.FAILED, error = reason, finishedAt = System.currentTimeMillis()) else it }

    // ---------------------------------------------------------------- Intern

    private fun openAt(uri: Uri, offset: Long): InputStream {
        val input = context.contentResolver.openInputStream(uri) ?: throw FileNotFoundException(uri.toString())
        var skipped = 0L
        val scratch = ByteArray(64 * 1024)
        while (skipped < offset) {
            val n = input.skip(offset - skipped)
            if (n > 0) {
                skipped += n
                continue
            }
            // Manche Ströme können nicht springen: lesen und verwerfen.
            val read = input.read(scratch, 0, minOf(scratch.size.toLong(), offset - skipped).toInt())
            if (read < 0) {
                input.close()
                throw FileChangedException()
            }
            skipped += read
        }
        return input
    }

    private fun progress(videoId: String, sent: Long, onProgress: (UploadItem) -> Unit) {
        val now = System.currentTimeMillis()
        synchronized(lastEmit) {
            if (now - (lastEmit[videoId] ?: 0L) < PROGRESS_MS) return
            lastEmit[videoId] = now
        }
        // Nur im Speicher: Der Stand auf der Platte wird je Stück geschrieben.
        _items.update { list -> list.map { if (it.videoId == videoId) it.copy(sent = sent) else it } }
        item(videoId)?.let(onProgress)
    }

    private fun enqueue(videoId: String, policy: ExistingWorkPolicy = ExistingWorkPolicy.REPLACE) {
        val request = OneTimeWorkRequestBuilder<UploadWorker>()
            .setInputData(workDataOf(UploadWorker.KEY_VIDEO_ID to videoId))
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            // Gleich starten (der Nutzer wartet darauf); ohne Kontingent als normale Arbeit.
            .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            .addTag(WORK_TAG)
            .addTag(VIDEO_TAG_PREFIX + videoId)
            .build()
        workManager.enqueueUniqueWork(workName(videoId), policy, request)
    }

    /**
     * WorkManager beobachten: „Abbrechen“ in der Benachrichtigung bricht nur die Arbeit ab – den Entwurf verwirft erst
     * diese Stelle. Beim Start einmal abgleichen: Was noch läuft, aber keine Arbeit mehr hat (Prozess beendet, Arbeit
     * aufgeräumt), wird neu eingereiht – tus setzt am Stand des Servers fort.
     */
    private suspend fun watchWork() {
        var first = true
        runCatching {
            workManager.getWorkInfosByTagFlow(WORK_TAG).collect { infos ->
                val byVideo = infos.mapNotNull { info ->
                    info.tags.firstOrNull { it.startsWith(VIDEO_TAG_PREFIX) }?.removePrefix(VIDEO_TAG_PREFIX)?.let { it to info }
                }.groupBy({ it.first }, { it.second })
                for (item in _items.value.filter { it.active && !it.isImport }) {
                    val states = byVideo[item.videoId].orEmpty().map { it.state }
                    val running = states.any { !it.isFinished }
                    when {
                        running -> Unit
                        states.contains(WorkInfo.State.CANCELLED) -> {
                            mutate(item.videoId) { it.copy(status = UploadStatus.CANCELLED, finishedAt = System.currentTimeMillis()) }
                            discardOnServer(item)
                        }
                        // KEEP: Läuft die Arbeit doch schon (eben erst eingereiht), bleibt sie, wie sie ist.
                        first && item.persistent -> enqueue(item.videoId, ExistingWorkPolicy.KEEP)
                        first -> markFailed(item.videoId, Strings.get(R.string.upload_error_shared_gone))
                    }
                }
                first = false
            }
        }.onFailure { Log.w(TAG, "WorkManager nicht beobachtbar: ${it.message}") }
    }

    private fun discardOnServer(item: UploadItem) {
        scope.launch(Dispatchers.IO) {
            item.uploadUrl?.let { tus.terminate(it) }
            if (item.instanceUrl == null || item.instanceUrl == api.client.instanceUrl) bestEffort { api.deleteVideo(item.videoId) }
            item.uri?.let(::releaseUri)
        }
    }

    private fun releaseUri(uri: String) {
        // Nur freigeben, wenn kein laufender Eintrag dieselbe Datei noch braucht. Der Eintrag, um den es geht, läuft an
        // allen Aufrufstellen schon nicht mehr (fertig, abgebrochen, entfernt, gar nicht angelegt) – jeder Treffer ist
        // also ein ANDERER Upload derselben Datei.
        if (_items.value.any { it.uri == uri && it.active }) return
        bestEffort { context.contentResolver.releasePersistableUriPermission(uri.toUri(), Intent.FLAG_GRANT_READ_URI_PERMISSION) }
    }

    private fun put(item: UploadItem) = save(listOf(item) + _items.value.filterNot { it.videoId == item.videoId })

    private fun mutate(videoId: String, transform: (UploadItem) -> UploadItem) {
        var changed: List<UploadItem>? = null
        _items.update { list ->
            list.map { if (it.videoId == videoId) transform(it) else it }.also { changed = it }
        }
        changed?.let(store::save)
    }

    private fun save(items: List<UploadItem>) {
        val pruned = UploadRules.prune(items, System.currentTimeMillis())
        _items.value = pruned
        store.save(pruned)
    }

    private fun workName(videoId: String) = "upload-$videoId"

    companion object {
        private const val TAG = "MeshTubeUpload"
        const val WORK_TAG = "upload"
        private const val VIDEO_TAG_PREFIX = "video:"

        /** 8 MB je PATCH: klein genug für Proxys mit Body-Grenze, groß genug für wenig Overhead. */
        const val CHUNK = 8L * 1024 * 1024
        private const val MAX_HICCUPS = 3
        private const val PROGRESS_MS = 250L
    }
}

/** Die Datei ist kürzer als beim Start gemessen – sie wurde während des Uploads verändert oder gekürzt. */
class FileChangedException : java.io.IOException("file changed during upload")
