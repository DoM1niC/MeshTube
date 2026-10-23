package eu.threedns.meshtube.update

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.longOrNull
import java.time.Instant

/**
 * Die neueste Nightly laut meshtube-nightly.json (legt die CI neben die APK):
 * [apk] ist ein Dateiname im selben Release-Ordner, [sha256] die Prüfsumme der APK
 * (hex, klein), [signer] der SHA-256 des Signaturzertifikats (wie `apksigner --print-certs`),
 * [date] der Bauzeitpunkt (ISO-8601, UTC).
 *
 * Neuere CI-Läufe legen dazu die APK gzip-komprimiert ab ([gz], spart beim Laden etwa die Hälfte) und die Dex-Metadaten
 * des Baseline-Profils ([dm], je Android-Bereich) – Android installiert damit gleich vorkompiliert. Beides ist freiwillig:
 * Ältere Apps kennen die Felder nicht und laden wie bisher die APK, neuere ohne die Felder ebenso.
 */
data class UpdateInfo(
    val versionCode: Long,
    val versionName: String,
    val commit: String?,
    val apk: String,
    val size: Long,
    val sha256: String,
    val signer: String?,
    val date: String?,
    val gz: Packed? = null,
    val dm: List<DexMetadata> = emptyList(),
) {
    /** Bauzeitpunkt in ms oder null. */
    val dateMillis: Long? get() = date?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }

    /** Die APK als gzip: Dateiname daneben, Größe und SHA-256 der komprimierten Datei. */
    data class Packed(val file: String, val size: Long, val sha256: String)

    /** Dex-Metadaten (.dm) für Android-Versionen [minApi]..[maxApi] (API-Level). */
    data class DexMetadata(val file: String, val minApi: Int, val maxApi: Int, val size: Long, val sha256: String)
}

/** Reine Regeln des Updates (ohne Android, in Unit-Tests geprüft). */
object UpdateRules {
    /** Automatisch höchstens alle 6 Stunden nachsehen. */
    const val CHECK_INTERVAL_MS = 6 * 3600_000L

    /** Beim Öffnen der App höchstens so oft nachsehen – der Hinweis soll eine neue Nightly bald zeigen. */
    const val OPEN_CHECK_INTERVAL_MS = 15 * 60_000L

    /** Nach einem Fehlschlag (offline, Server weg) frühestens nach 30 Minuten wieder. */
    const val RETRY_INTERVAL_MS = 30 * 60_000L

    /** „Später“ setzt den Update-Hinweis so lange aus. */
    const val SNOOZE_MS = 6 * 3600_000L

    /** Obergrenzen gegen kaputte oder böswillige Metadaten. */
    const val MAX_INFO_BYTES = 64 * 1024
    const val MAX_APK_BYTES = 512L * 1024 * 1024
    const val MAX_DM_BYTES = 16L * 1024 * 1024

    private val json = Json { ignoreUnknownKeys = true }

    // Nur ein schlichter Dateiname: kein Pfad, keine fremde Adresse.
    private val APK_NAME = Regex("""[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.apk""")
    private val GZ_NAME = Regex("""[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.apk\.gz""")
    private val DM_NAME = Regex("""[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.dm""")
    private val SHA256 = Regex("""[0-9a-fA-F]{64}""")
    private val COMMIT = Regex("""[0-9a-fA-F]{4,40}""")

    /** Liest meshtube-nightly.json; null, wenn etwas fehlt oder nicht plausibel ist. */
    fun parse(text: String): UpdateInfo? {
        val obj = runCatching { json.parseToJsonElement(text) }.getOrNull() as? JsonObject ?: return null
        fun string(key: String): String? = (obj[key] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()

        // Zahlen auch als Text annehmen ("62"), falls die CI sie einmal so schreibt.
        fun number(key: String): Long? = (obj[key] as? JsonPrimitive)?.let { it.longOrNull ?: it.content.trim().toLongOrNull() }

        val versionCode = number("versionCode")?.takeIf { it > 0 } ?: return null
        val apk = string("apk")?.takeIf { APK_NAME.matches(it) && ".." !in it } ?: return null
        val size = number("size")?.takeIf { it in 1..MAX_APK_BYTES } ?: return null
        val sha256 = string("sha256")?.takeIf { SHA256.matches(it) }?.lowercase() ?: return null
        val versionName = string("versionName")?.takeIf { it.isNotEmpty() && it.length <= 64 } ?: "0.1.$versionCode"
        // Freiwillige Felder: Was fehlt oder nicht passt, fällt still weg – die APK geht immer.
        val gz = (obj["gz"] as? JsonObject)?.let { g ->
            val file = g.string("file")?.takeIf { GZ_NAME.matches(it) && ".." !in it } ?: return@let null
            val gzSize = g.number("size")?.takeIf { it in 1..MAX_APK_BYTES } ?: return@let null
            val gzSha = g.string("sha256")?.takeIf { SHA256.matches(it) }?.lowercase() ?: return@let null
            UpdateInfo.Packed(file, gzSize, gzSha)
        }
        val dm = (obj["dm"] as? JsonArray).orEmpty().mapNotNull { e ->
            val d = e as? JsonObject ?: return@mapNotNull null
            val file = d.string("file")?.takeIf { DM_NAME.matches(it) && ".." !in it } ?: return@mapNotNull null
            val minApi = d.number("minApi")?.takeIf { it in 1L..Int.MAX_VALUE.toLong() }?.toInt() ?: return@mapNotNull null
            val maxApi = d.number("maxApi")?.takeIf { it in minApi.toLong()..Int.MAX_VALUE.toLong() }?.toInt() ?: Int.MAX_VALUE
            val dmSize = d.number("size")?.takeIf { it in 1..MAX_DM_BYTES } ?: return@mapNotNull null
            val dmSha = d.string("sha256")?.takeIf { SHA256.matches(it) }?.lowercase() ?: return@mapNotNull null
            UpdateInfo.DexMetadata(file, minApi, maxApi, dmSize, dmSha)
        }
        return UpdateInfo(
            versionCode = versionCode,
            versionName = versionName,
            commit = string("commit")?.takeIf { COMMIT.matches(it) }?.lowercase(),
            apk = apk,
            size = size,
            sha256 = sha256,
            signer = string("signer")?.takeIf { SHA256.matches(it) }?.lowercase(),
            date = string("date")?.takeIf { it.length <= 64 },
            gz = gz,
            dm = dm,
        )
    }

    private fun JsonObject.string(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim()

    private fun JsonObject.number(key: String): Long? = (this[key] as? JsonPrimitive)?.let { it.longOrNull ?: it.content.trim().toLongOrNull() }

    /** Dex-Metadaten für dieses Gerät (API-Level [sdk]) oder null. */
    fun dexMetadataFor(info: UpdateInfo, sdk: Int): UpdateInfo.DexMetadata? = info.dm.firstOrNull { sdk in it.minApi..it.maxApi }

    /** Ist [info] neuer als die installierte Version? */
    fun isNewer(info: UpdateInfo, installedVersionCode: Long): Boolean = info.versionCode > installedVersionCode

    /**
     * Ließe sich [info] über die installierte App installieren? Android verlangt denselben
     * Schlüssel; [ownSigners] sind die SHA-256 der eigenen Zertifikate. Ohne Angabe auf einer
     * Seite entscheidet erst die Prüfung der geladenen APK.
     */
    fun sameSigner(info: UpdateInfo, ownSigners: Set<String>): Boolean =
        info.signer == null || ownSigners.isEmpty() || info.signer in ownSigners

    /** Release-Seite zur Update-Adresse (zum Laden von Hand), sonst der Ordner der JSON-Datei. */
    fun releasePage(infoUrl: String): String {
        val folder = infoUrl.substringBefore('#').substringBefore('?').substringBeforeLast('/')
        return if ("/releases/download/" in folder) folder.replace("/releases/download/", "/releases/tag/") else "$folder/"
    }

    /**
     * Adresse der APK: liegt neben der JSON-Datei. So fragt die App nie einen anderen Server an,
     * selbst wenn die Metadaten manipuliert wären.
     */
    fun apkUrl(infoUrl: String, apk: String): String {
        require(APK_NAME.matches(apk) && ".." !in apk) { "Ungültiger APK-Name" }
        return sibling(infoUrl, apk)
    }

    /** Wie [apkUrl] für die gzip-APK bzw. die Dex-Metadaten – ebenfalls nur ein Dateiname neben der JSON-Datei. */
    fun fileUrl(infoUrl: String, file: String): String {
        require((APK_NAME.matches(file) || GZ_NAME.matches(file) || DM_NAME.matches(file)) && ".." !in file) { "Ungültiger Dateiname" }
        return sibling(infoUrl, file)
    }

    private fun sibling(infoUrl: String, file: String): String {
        val base = infoUrl.substringBefore('#').substringBefore('?')
        return base.substring(0, base.lastIndexOf('/') + 1) + file
    }

    /**
     * Ist der Update-Hinweis gerade ausgesetzt („Später“ bis [snoozedUntil])? Liegt das Ende weiter als [SNOOZE_MS] in der
     * Zukunft, wurde die Uhr zurückgestellt – dann nicht mehr.
     */
    fun isSnoozed(now: Long, snoozedUntil: Long): Boolean = snoozedUntil > now && snoozedUntil - now <= SNOOZE_MS

    /** Automatische Prüfung fällig? Eine zurückgestellte Uhr zählt als fällig. */
    fun isCheckDue(now: Long, lastCheck: Long, interval: Long = CHECK_INTERVAL_MS): Boolean =
        lastCheck <= 0 || now < lastCheck || now - lastCheck >= interval

    /** Fortschritt 0…1 für die Anzeige. */
    fun progress(bytes: Long, total: Long): Float = if (total <= 0) 0f else (bytes.toDouble() / total).toFloat().coerceIn(0f, 1f)

    /** Host der Update-Adresse für die Anzeige („git.3dns.eu“). */
    fun hostOf(url: String): String = url.substringAfter("://").substringBefore('/').substringAfterLast('@').ifEmpty { url }
}
