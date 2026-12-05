package eu.threedns.meshtube.upload

import android.content.Context
import androidx.core.content.edit
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json

/** Stand eines Uploads (bzw. Imports) auf diesem Gerät. */
@Serializable
enum class UploadStatus {
    /** Eingereiht, wartet auf den Start (Netz, WorkManager). */
    QUEUED,
    UPLOADING,

    /** Unterbrochen (kein Netz, Server kurz weg) – geht von selbst weiter. */
    WAITING,

    /** Datei ist beim Server; dort läuft jetzt die Verarbeitung. */
    DONE,
    FAILED,
    CANCELLED,
}

/**
 * Ein Upload: Entwurf am Server ([videoId]), Datei als Content-URI (gestreamt, keine Kopie), tus-Adresse ([uploadUrl],
 * zum Fortsetzen nach Abbruch) und Fortschritt. Imports ([kind] = [KIND_IMPORT]) haben keine Datei – sie stehen hier nur,
 * damit „Uploads“ auch ihre Verarbeitung zeigt.
 */
@Serializable
data class UploadItem(
    val videoId: String,
    val kind: String = KIND_FILE,
    val title: String,
    val fileName: String = "",
    val uri: String? = null,
    val mimeType: String? = null,
    val size: Long = 0,
    val sent: Long = 0,
    val uploadUrl: String? = null,
    val status: UploadStatus = UploadStatus.QUEUED,
    val error: String? = null,
    /**
     * Darf die App die Datei auch nach einem Neustart lesen (dauerhafte Freigabe über den Photo Picker / „Dateien“)? Bei
     * geteilten Dateien nicht – dann geht es nur, solange MeshTube läuft.
     */
    val persistent: Boolean = true,
    /** Instanz, zu der der Entwurf gehört (nach einem Wechsel darf nichts mehr dorthin gehen). */
    val instanceUrl: String? = null,
    val createdAt: Long = 0,
    val finishedAt: Long? = null,
    /**
     * Letzter bekannter Stand der Verarbeitung am Server (`queued`, `processing`, `ready`, `failed` oder [SERVER_GONE]);
     * null = noch nie nachgefragt. Gemerkt, damit „Uploads“ Erledigtes beim Öffnen sofort als fertig zeigt – vorher
     * stand jeder Eintrag erst einmal auf „Wird geprüft“ mit Ladebalken, bis seine Abfrage zurück war.
     */
    val serverStatus: String? = null,
    /** Fortschritt der Verarbeitung in Prozent (nur bei `processing` aussagekräftig). */
    val serverProgress: Double = 0.0,
) {
    val active: Boolean get() = status == UploadStatus.QUEUED || status == UploadStatus.UPLOADING || status == UploadStatus.WAITING
    val isImport: Boolean get() = kind == KIND_IMPORT

    /** Am Server endgültig: fertig, gescheitert oder weg – danach muss niemand mehr nachfragen. */
    val serverSettled: Boolean get() = serverStatus == "ready" || serverStatus == "failed" || serverStatus == SERVER_GONE

    /** 0..1; ohne bekannte Größe 0. */
    val progress: Float get() = if (size > 0) (sent.toFloat() / size).coerceIn(0f, 1f) else 0f

    companion object {
        const val KIND_FILE = "file"
        const val KIND_IMPORT = "import"

        /** Video gibt es am Server nicht mehr (gelöscht, keine Rechte mehr). */
        const val SERVER_GONE = "gone"
    }
}

/** Uploads in den Preferences – klein, überlebt Neustarts, und der Worker liest denselben Stand. */
internal class UploadStore(context: Context) {
    private val prefs = context.getSharedPreferences("uploads", Context.MODE_PRIVATE)
    private val serializer = ListSerializer(UploadItem.serializer())
    private val json = Json { ignoreUnknownKeys = true; coerceInputValues = true }

    @Synchronized
    fun load(): List<UploadItem> =
        prefs.getString(KEY, null)?.let { runCatching { json.decodeFromString(serializer, it) }.getOrNull() }.orEmpty()

    @Synchronized
    fun save(items: List<UploadItem>) {
        prefs.edit { putString(KEY, json.encodeToString(serializer, items)) }
    }

    private companion object {
        const val KEY = "items"
    }
}

/** Reine Regeln rund um Dateien und Listen (ohne Android, getestet). */
object UploadRules {
    /** Formate, die der Server annimmt (Standard von `uploadFormats`). */
    val FORMATS = listOf("mp4", "mkv", "webm", "mov")

    private val MIME_EXT = mapOf(
        "video/mp4" to "mp4",
        "video/x-matroska" to "mkv",
        "video/matroska" to "mkv",
        "video/webm" to "webm",
        "video/quicktime" to "mov",
    )

    /** Endung aus dem Namen oder – wenn der fehlt bzw. nicht passt – aus dem MIME-Typ; null = nicht unterstützt. */
    fun extension(name: String, mime: String?): String? {
        val ext = name.substringAfterLast('.', "").lowercase()
        if (ext in FORMATS) return ext
        return MIME_EXT[mime?.lowercase()]
    }

    /**
     * Dateiname für den Server: Er prüft die Endung des Namens (nicht den Inhalt). Apps teilen gern Namen ohne Endung
     * („VID-2026…“) – dann kommt die aus dem MIME-Typ dazu.
     */
    fun serverFileName(name: String, mime: String?): String? {
        val ext = extension(name, mime) ?: return null
        val base = name.ifBlank { "video" }.take(200)
        return if (base.substringAfterLast('.', "").lowercase() == ext) base else "$base.$ext"
    }

    /** Titel-Vorschlag aus dem Dateinamen: ohne Endung, Unterstriche als Leerzeichen, höchstens 120 Zeichen. */
    fun titleFromFileName(name: String): String =
        name.substringBeforeLast('.').replace('_', ' ').trim().ifBlank { name }.take(120)

    /** Tag wie der Server ihn speichert: klein, ohne #, ohne Leerzeichen am Rand, höchstens 30 Zeichen. */
    fun normalizeTag(raw: String): String = raw.trim().removePrefix("#").trim().lowercase().take(30)

    /**
     * Liste aufräumen: Laufende bleiben immer, Erledigte höchstens [maxAgeMs] lang und insgesamt nicht mehr als [keep].
     * Neueste zuerst.
     */
    fun prune(items: List<UploadItem>, now: Long, maxAgeMs: Long = 7L * 24 * 3600 * 1000, keep: Int = 30): List<UploadItem> {
        val sorted = items.sortedByDescending { it.createdAt }
        val active = sorted.filter { it.active }
        val finished = sorted.filter { !it.active && now - (it.finishedAt ?: it.createdAt) <= maxAgeMs }
        return (active + finished.take((keep - active.size).coerceAtLeast(0))).sortedByDescending { it.createdAt }
    }
}
