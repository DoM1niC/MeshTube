package eu.threedns.meshtube.update

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.content.pm.SigningInfo
import android.os.Build
import android.os.storage.StorageManager
import android.provider.Settings
import android.util.Log
import androidx.core.net.toUri
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import eu.threedns.meshtube.BuildConfig
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import java.io.File
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URI
import java.security.MessageDigest
import java.util.zip.GZIPInputStream

private val Context.updateStore: DataStore<Preferences> by preferencesDataStore(name = "updates")

/** Was gerade mit dem Update passiert; [info] ist die angebotene Version, soweit bekannt. */
sealed interface UpdateState {
    val info: UpdateInfo? get() = null

    /** Noch nicht geprüft (oder nur still im Hintergrund, ohne Ergebnis). */
    data object Idle : UpdateState

    data object Checking : UpdateState

    data object UpToDate : UpdateState

    data class Available(override val info: UpdateInfo) : UpdateState

    data class Downloading(override val info: UpdateInfo, val bytes: Long) : UpdateState {
        val progress: Float get() = UpdateRules.progress(bytes, info.size)
    }

    /** Geladen und geprüft, wartet auf die Installation. */
    data class Ready(override val info: UpdateInfo) : UpdateState

    /** An Android übergeben; Android fragt den Nutzer, ob installiert werden soll. */
    data class Installing(override val info: UpdateInfo) : UpdateState

    data class Failed(override val info: UpdateInfo?, val error: UpdateError, val detail: String? = null) : UpdateState
}

enum class UpdateError { NETWORK, INVALID, CHECKSUM, PACKAGE, SIGNATURE, STORAGE, BLOCKED, CONFLICT, INSTALL }

/** Gespeicherte Einstellungen und Stände des Updates (eigene Datei, nicht Teil der App-Einstellungen). */
data class UpdatePrefs(
    /** „Automatisch nach Updates suchen“ – Standard an. */
    val autoCheck: Boolean = true,
    /** Letzte erfolgreiche Prüfung (ms). */
    val lastCheck: Long = 0,
    /** Mit „Später“ ausgesetzt bis (ms, [UpdateRules.SNOOZE_MS]); 0 = nicht. */
    val snoozedUntil: Long = 0,
    /** „Updates automatisch installieren“ – Standard an. */
    val autoInstall: Boolean = true,
)

private class UpdateException(val error: UpdateError, message: String? = null) : IOException(message ?: error.name)

/**
 * Update in der App aus dem Nightly-Release: fragt meshtube-nightly.json ab (beim Öffnen höchstens alle
 * 15 Minuten, beim Start im Hintergrund höchstens alle 6 Stunden, abschaltbar), lädt die APK mit
 * Fortschritt in den Cache, prüft Größe, SHA-256, Paketname, Version und Signatur und übergibt sie per
 * PackageInstaller-Session. Android fragt vor dem Installieren nach – außer bei „Updates automatisch
 * installieren“ (ab Android 12, sobald MeshTube selbst Installationsquelle ist): Dann lädt MeshTube neue
 * Versionen im WLAN selbst und installiert sie, wenn die App im Hintergrund ist, nichts abspielt und kein Upload läuft.
 *
 * Steht ein Update an, erscheint bei jedem Öffnen ein Hinweis ([promptOnOpen]); „Später“ setzt ihn
 * und die Karte auf der Startseite für [UpdateRules.SNOOZE_MS] aus.
 *
 * Datenschutz: Abgerufen werden nur [BuildConfig.UPDATE_URL] und die APK daneben, ohne Cookies und
 * ohne Gerätedaten (eigener User-Agent statt „Dalvik/… (Linux; Android …; Modell)“).
 */
class AppUpdater(private val context: Context, private val scope: CoroutineScope) {
    private val store = context.updateStore

    /** Nur Nightly-/Release-Builds; Debug-Builds sind anders signiert (außer mit MESHUP_UPDATE_URL zum Testen). */
    val enabled: Boolean = BuildConfig.SELF_UPDATE
    val updateUrl: String = BuildConfig.UPDATE_URL
    val installedVersionCode: Long = BuildConfig.VERSION_CODE.toLong()

    private val _state = MutableStateFlow<UpdateState>(UpdateState.Idle)
    val state: StateFlow<UpdateState> = _state.asStateFlow()

    val prefs: StateFlow<UpdatePrefs> = store.data
        .map { UpdatePrefs(it[Keys.autoCheck] ?: true, it[Keys.lastCheck] ?: 0, it[Keys.snoozedUntil] ?: 0, it[Keys.autoInstall] ?: true) }
        .stateIn(scope, SharingStarted.Eagerly, UpdatePrefs())

    /** Seit dem letzten Öffnen noch nicht nach dem Update gefragt (der Hinweis beim Öffnen, [promptHandled]). */
    private val _promptOnOpen = MutableStateFlow(false)
    val promptOnOpen: StateFlow<Boolean> = _promptOnOpen.asStateFlow()

    /** Darf gerade nicht installiert werden (Wiedergabe im Hintergrund, laufender Upload)? Setzt der AppContainer. */
    @Volatile
    var installBlocked: () -> Boolean = { false }

    /** Wartet auf eine ruhige Gelegenheit für die automatische Installation. */
    private var autoInstallJob: Job? = null

    /** Laufendes Update von Hand ([startUpdate]) – dann kein automatisches daneben. */
    private var manualJob: Job? = null

    /** Die Android-Erlaubnis „Apps aus dieser Quelle installieren“ fehlt: die Oberfläche erklärt sie. */
    private val _needsPermission = MutableStateFlow(false)
    val needsPermission: StateFlow<Boolean> = _needsPermission.asStateFlow()

    private val notifications = UpdateNotifications(context)

    /** Laufende Nummer der Teildateien ([downloadApk]). */
    private val partCounter = java.util.concurrent.atomic.AtomicInteger()
    private var job: Job? = null

    /** [job] ist nur eine Prüfung (kein Laden/Installieren) – die darf ein Update von Hand ablösen. */
    @Volatile
    private var jobIsCheck = false

    @Volatile
    private var lastFailure = 0L

    /** Bestätigungsdialog von Android für die laufende Session. */
    @Volatile
    private var confirmIntent: Intent? = null

    /** Version, deren Session Dex-Metadaten enthielt; 0 = ohne. */
    @Volatile
    private var installedWithDm = 0L

    /** Version, deren Dex-Metadaten Android abgelehnt hat – dann ohne sie installieren. */
    @Volatile
    private var dmRejected = 0L

    private object Keys {
        val autoCheck = booleanPreferencesKey("auto_check")
        val lastCheck = longPreferencesKey("last_check")
        val snoozedUntil = longPreferencesKey("snoozed_until")
        val autoInstall = booleanPreferencesKey("auto_install")
        val notified = longPreferencesKey("notified")
        val lastInfo = stringPreferencesKey("last_info")
        val installing = longPreferencesKey("installing")
    }

    /** App sichtbar? (Prozess-Lebenszyklus, aus jedem Thread lesbar.) */
    @Volatile
    private var foreground = false

    /** SHA-256 der eigenen Signaturzertifikate, wie `apksigner verify --print-certs` sie zeigt. */
    private val ownSigners: Set<String> by lazy {
        packageInfo(context.packageManager, null)?.signingInfo?.apkContentsSigners
            ?.map { MessageDigest.getInstance("SHA-256").digest(it.toByteArray()).toHex() }
            ?.toSet()
            .orEmpty()
    }

    init {
        if (enabled) {
            // Beim Start des Prozesses (auch im Hintergrund, etwa durch Push) und bei jedem Öffnen.
            val lifecycle = ProcessLifecycleOwner.get().lifecycle
            foreground = lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
            lifecycle.addObserver(object : DefaultLifecycleObserver {
                override fun onStart(owner: LifecycleOwner) {
                    foreground = true
                    _promptOnOpen.value = true
                    notifications.onAppOpened()
                    scope.launch(Dispatchers.IO) { autoCheck(opened = true) }
                }

                override fun onStop(owner: LifecycleOwner) {
                    foreground = false
                }
            })
            scope.launch(Dispatchers.IO) {
                restore()
                // Nicht mit dem Start der App konkurrieren; wird sie gerade geöffnet, prüft onStart.
                delay(STARTUP_DELAY_MS)
                autoCheck()
            }
        }
    }

    // ---------------------------------------------------------------- Prüfen

    /** „Nach Updates suchen“ von Hand – auch wenn die automatische Prüfung aus ist. */
    fun check() = launchCheck(manual = true)

    suspend fun setAutoCheck(on: Boolean) {
        store.edit { it[Keys.autoCheck] = on }
        if (on) autoCheck()
    }

    /** „Updates automatisch installieren“ ein bzw. aus; eingeschaltet geht es mit einem schon bekannten Update gleich los. */
    suspend fun setAutoInstall(on: Boolean) {
        store.edit { it[Keys.autoInstall] = on }
        if (!on) {
            autoInstallJob?.cancel()
            return
        }
        _state.value.info?.takeIf { _state.value is UpdateState.Available || _state.value is UpdateState.Ready }?.let { autoUpdate(it) }
    }

    /** Der Hinweis beim Öffnen ist beantwortet (oder weggetippt) – bis zum nächsten Öffnen. */
    fun promptHandled() {
        _promptOnOpen.value = false
    }

    /**
     * Beim Start und beim Öffnen: nur wenn eingerichtet, eingeschaltet und fällig – beim Öffnen ([opened]) nach
     * [UpdateRules.OPEN_CHECK_INTERVAL_MS], sonst nach [UpdateRules.CHECK_INTERVAL_MS].
     */
    private suspend fun autoCheck(opened: Boolean = false) {
        if (!enabled) return
        val p = store.data.first()
        if (p[Keys.autoCheck] == false) return
        val now = System.currentTimeMillis()
        val interval = if (opened) UpdateRules.OPEN_CHECK_INTERVAL_MS else UpdateRules.CHECK_INTERVAL_MS
        if (!UpdateRules.isCheckDue(now, p[Keys.lastCheck] ?: 0, interval)) return
        if (lastFailure > 0 && now - lastFailure in 0 until UpdateRules.RETRY_INTERVAL_MS) return
        launchCheck(manual = false)
    }

    @Synchronized
    private fun launchCheck(manual: Boolean) {
        if (!enabled || job?.isActive == true) return
        val before = _state.value
        if (before is UpdateState.Downloading || before is UpdateState.Installing) return
        jobIsCheck = true
        job = scope.launch(Dispatchers.IO) {
            // Automatische Prüfungen laufen still; die Oberfläche zeigt nur ihr Ergebnis.
            if (manual) _state.value = UpdateState.Checking
            val (info, raw) = try {
                fetchInfo()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                lastFailure = System.currentTimeMillis()
                Log.i(TAG, "Update-Prüfung fehlgeschlagen: ${e.message}")
                _state.value = if (manual) UpdateState.Failed(null, (e as? UpdateException)?.error ?: UpdateError.NETWORK, e.message) else before
                return@launch
            }
            lastFailure = 0
            store.edit {
                it[Keys.lastCheck] = System.currentTimeMillis()
                it[Keys.lastInfo] = raw
            }
            if (UpdateRules.isNewer(info, installedVersionCode)) {
                Log.i(TAG, "Update verfügbar: ${info.versionName} (${info.versionCode}), installiert: $installedVersionCode")
                // Anders signiert (etwa ein eigener Release-Build): Android würde es ablehnen – nicht
                // anbieten, nur unter „Hilfe“ erklären.
                if (!UpdateRules.sameSigner(info, ownSigners)) {
                    _state.value = UpdateState.Failed(info, UpdateError.SIGNATURE)
                    return@launch
                }
                _state.value = if (cachedApk(info) != null) UpdateState.Ready(info) else UpdateState.Available(info)
                val p = store.data.first()
                if (p[Keys.autoInstall] != false) {
                    // Lädt und installiert selbst (im WLAN, im Hintergrund); sonst bleibt es beim Hinweis.
                    autoUpdate(info)
                } else if (!manual && !foreground && !UpdateRules.isSnoozed(System.currentTimeMillis(), p[Keys.snoozedUntil] ?: 0) &&
                    info.versionCode != p[Keys.notified]
                ) {
                    // Im Vordergrund genügen Hinweis und Karte; im Hintergrund (Start durch Push, Neustart des
                    // Geräts) gibt es einmal je Version eine Benachrichtigung mit „Aktualisieren“.
                    notifications.available(info)
                    store.edit { it[Keys.notified] = info.versionCode }
                }
            } else {
                _state.value = UpdateState.UpToDate
                notifications.cancel()
                cleanCache()
            }
        }
    }

    /** Zuletzt gefundene Version, falls neuer als die installierte und mit eigenem Schlüssel. */
    private suspend fun storedInfo(): UpdateInfo? = store.data.first()[Keys.lastInfo]
        ?.let(UpdateRules::parse)
        ?.takeIf { UpdateRules.isNewer(it, installedVersionCode) && UpdateRules.sameSigner(it, ownSigners) }

    /** Nach einem Neustart des Prozesses: die zuletzt gefundene Version wieder anbieten. */
    private suspend fun restore() {
        val info = storedInfo()
        if (info == null) {
            cleanCache()
            return
        }
        val restored = if (cachedApk(info) != null) UpdateState.Ready(info) else UpdateState.Available(info)
        _state.compareAndSet(UpdateState.Idle, restored)
        // Wurde der Prozess beendet, während ein automatisches Update wartete: weiter warten.
        if (store.data.first()[Keys.autoInstall] != false) autoUpdate(info)
    }

    private fun fetchInfo(): Pair<UpdateInfo, String> {
        val connection = open(updateUrl)
        try {
            val bytes = connection.inputStream.use { it.readAtMost(UpdateRules.MAX_INFO_BYTES + 1) }
            if (bytes.size > UpdateRules.MAX_INFO_BYTES) throw UpdateException(UpdateError.INVALID, "Update-Info zu groß")
            val text = String(bytes, Charsets.UTF_8)
            val info = UpdateRules.parse(text) ?: throw UpdateException(UpdateError.INVALID, "Update-Info ungültig")
            return info to text
        } finally {
            connection.disconnect()
        }
    }

    // ---------------------------------------------------------------- Laden und installieren

    /**
     * „Aktualisieren“, „Installieren“, „Erneut versuchen“ (auch aus der Benachrichtigung):
     * Angaben auffrischen, laden (falls nötig), prüfen, installieren.
     */
    @Synchronized
    fun startUpdate() {
        if (!enabled) return
        if (job?.isActive == true) {
            // Läuft nur eine Prüfung (still beim Öffnen), wird sie abgelöst – das Update fragt ohnehin selbst noch einmal
            // nach. Vorher verschluckte das den Tipp auf „Aktualisieren“, und der Hinweis war trotzdem weg.
            if (!jobIsCheck) return
            job?.cancel()
        }
        jobIsCheck = false
        // Von Hand geht vor: eine wartende automatische Installation fällt weg (die geladene APK bleibt im Cache).
        autoInstallJob?.cancel()
        val known = _state.value.info
        // Ohne die Erlaubnis gar nicht erst laden: erst erklären, dann geht es nach der Rückkehr weiter.
        if (known != null && !canInstallPackages()) {
            _needsPermission.value = true
            return
        }
        _needsPermission.value = false
        job = scope.launch(Dispatchers.IO) {
            // Aus der Benachrichtigung kann es vor dem Wiederherstellen kommen: dann die gespeicherte
            // Info. Ist keine neuere bekannt (etwa beim Neustart nach dem Update), gibt es nichts zu tun.
            var info = known ?: storedInfo() ?: return@launch
            if (known == null && !canInstallPackages()) {
                _state.value = UpdateState.Available(info)
                _needsPermission.value = true
                return@launch
            }
            try {
                // Die Angaben können veraltet sein (die Nightly wird bei jedem Push ersetzt, die alte
                // APK verschwindet): kurz neu abfragen. Ohne Netz geht es mit dem Bekannten weiter.
                val fresh = runCatching { fetchInfo() }.getOrNull()
                if (fresh != null) {
                    info = fresh.first
                    store.edit {
                        it[Keys.lastCheck] = System.currentTimeMillis()
                        it[Keys.lastInfo] = fresh.second
                    }
                    if (!UpdateRules.isNewer(info, installedVersionCode)) {
                        _state.value = UpdateState.UpToDate
                        notifications.cancel()
                        cleanCache()
                        return@launch
                    }
                    if (!UpdateRules.sameSigner(info, ownSigners)) {
                        fail(info, UpdateError.SIGNATURE, null)
                        return@launch
                    }
                }
                val file = cachedApk(info) ?: download(info)
                verifyPackage(file, info)
                _state.value = UpdateState.Ready(info)
                install(file, info)
            } catch (e: CancellationException) {
                _state.value = UpdateState.Available(info)
                notifications.cancel()
                throw e
            } catch (e: Exception) {
                val error = (e as? UpdateException)?.error ?: if (e is IOException) UpdateError.NETWORK else UpdateError.INSTALL
                Log.w(TAG, "Update fehlgeschlagen ($error)", e)
                fail(info, error, e.message)
            }
        }
        manualJob = job
    }

    fun cancelDownload() {
        if (_state.value !is UpdateState.Downloading) return
        job?.cancel()
        autoInstallJob?.cancel()
    }

    /** „Später“: Hinweis beim Öffnen und Karte auf der Startseite für [UpdateRules.SNOOZE_MS] aussetzen (unter Hilfe bleibt sie). */
    fun snooze() {
        _needsPermission.value = false
        _promptOnOpen.value = false
        notifications.cancel()
        scope.launch { store.edit { it[Keys.snoozedUntil] = System.currentTimeMillis() + UpdateRules.SNOOZE_MS } }
    }

    fun canInstallPackages(): Boolean = context.packageManager.canRequestPackageInstalls()

    /** Systemeinstellung „Apps aus dieser Quelle installieren“ für MeshTube. */
    fun permissionIntent(): Intent =
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, "package:${context.packageName}".toUri())

    /** Zurück aus den Einstellungen: mit Erlaubnis gleich weitermachen. */
    fun onResumed() {
        if (_needsPermission.value && canInstallPackages()) startUpdate()
    }

    /** Den Bestätigungsdialog von Android erneut zeigen (etwa nach dem Wegwechseln). */
    fun confirm(from: Context) {
        val intent = confirmIntent ?: return startUpdate()
        runCatching { from.startActivity(Intent(intent).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            .onFailure { Log.w(TAG, "Bestätigungsdialog nicht startbar", it) }
    }

    /**
     * APK laden: komprimiert, wenn die CI eine gzip-Fassung anbietet ([UpdateInfo.gz]) – beim Laden entpackt, geprüft wird
     * wie immer die SHA-256 der APK (und die der gzip-Datei). Scheitert die komprimierte (fehlt auf dem Server, kaputt), geht
     * es einmal mit der unkomprimierten weiter.
     */
    private suspend fun download(info: UpdateInfo): File {
        val dir = updatesDir()
        cleanCache()
        // APK im Cache plus Kopie in der Session; dazu etwas Luft. Android zählt freigebbaren Cache mit.
        val free = runCatching {
            val storage = context.getSystemService(StorageManager::class.java)
            storage.getAllocatableBytes(storage.getUuidForPath(dir))
        }.getOrDefault(dir.usableSpace)
        if (free < info.size * 2 + 32L * 1024 * 1024) throw UpdateException(UpdateError.STORAGE)
        val gz = info.gz
        if (gz != null) {
            try {
                return downloadApk(info, gz)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.i(TAG, "Komprimierte APK nicht nutzbar (${e.message}) – lade unkomprimiert")
            }
        }
        return downloadApk(info, null)
    }

    private suspend fun downloadApk(info: UpdateInfo, gz: UpdateInfo.Packed?): File {
        val dir = updatesDir()
        val target = apkFile(info)
        // Eigene Teildatei je Download: Ein abgebrochener Job (hängt noch im Lesen) löschte sonst mit seinem Aufräumen die
        // Datei des inzwischen gestarteten neuen. Liegengebliebene räumt cleanCache() vor dem nächsten Download weg.
        val part = File(dir, "${target.name}.${partCounter.incrementAndGet()}.part")
        _state.value = UpdateState.Downloading(info, 0)
        val connection = open(UpdateRules.fileUrl(updateUrl, gz?.file ?: info.apk))
        try {
            val digest = MessageDigest.getInstance("SHA-256")
            val packed = gz?.let { CountingInput(connection.inputStream, it.size) }
            var bytes = 0L
            var shown = 0L
            var notifiedAt = 0L
            var notifiedPercent = -1
            (if (packed != null) GZIPInputStream(packed, 64 * 1024) else connection.inputStream).use { input ->
                part.outputStream().use { out ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        currentCoroutineContext().ensureActive()
                        val n = input.read(buffer)
                        if (n < 0) break
                        bytes += n
                        if (bytes > info.size) throw UpdateException(UpdateError.CHECKSUM, "APK größer als angekündigt")
                        digest.update(buffer, 0, n)
                        out.write(buffer, 0, n)
                        // Etwa 200 Schritte reichen für eine flüssige Anzeige.
                        if (bytes - shown >= info.size / 200 || bytes == info.size) {
                            shown = bytes
                            _state.value = UpdateState.Downloading(info, bytes)
                            // App verlassen: Fortschritt in der Benachrichtigung weiterzeigen – höchstens einmal je Sekunde
                            // und nur bei sichtbarer Änderung (ganzes Prozent).
                            val now = android.os.SystemClock.elapsedRealtime()
                            val percent = (UpdateRules.progress(bytes, info.size) * 100).toInt()
                            if (!foreground && percent != notifiedPercent && now - notifiedAt >= PROGRESS_NOTIFY_MS) {
                                notifiedAt = now
                                notifiedPercent = percent
                                notifications.progress(info, bytes)
                            }
                        }
                    }
                    out.fd.sync()
                }
                // Rest der gzip-Datei (Prüfsumme am Ende) mitzählen, auch wenn der Entpacker ihn nicht mehr braucht.
                packed?.drain()
            }
            if (packed != null) {
                if (packed.count != gz.size) throw UpdateException(UpdateError.CHECKSUM, "gzip-Datei: ${packed.count} von ${gz.size} Bytes")
                if (packed.sha256() != gz.sha256) throw UpdateException(UpdateError.CHECKSUM, "SHA-256 der gzip-Datei stimmt nicht")
            }
            if (bytes != info.size) throw UpdateException(UpdateError.CHECKSUM, "APK unvollständig: $bytes von ${info.size} Bytes")
            if (digest.digest().toHex() != info.sha256) throw UpdateException(UpdateError.CHECKSUM, "SHA-256 stimmt nicht")
            if (!part.renameTo(target)) throw IOException("APK nicht speicherbar")
            return target
        } catch (e: Throwable) {
            part.delete()
            throw e
        } finally {
            connection.disconnect()
        }
    }

    /** Zählt und prüft, was aus dem Netz kommt (gzip-Datei): höchstens [limit] Bytes, SHA-256 nebenher. */
    private class CountingInput(input: InputStream, private val limit: Long) : FilterInputStream(input) {
        private val digest = MessageDigest.getInstance("SHA-256")
        var count = 0L
            private set

        override fun read(): Int {
            val b = super.read()
            if (b >= 0) counted(byteArrayOf(b.toByte()), 0, 1)
            return b
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            val n = super.read(b, off, len)
            if (n > 0) counted(b, off, n)
            return n
        }

        override fun skip(n: Long): Long {
            // Übersprungenes zählt mit (sonst stimmte die Prüfsumme nicht): lesen statt springen.
            val buffer = ByteArray(minOf(n, 8192L).toInt().coerceAtLeast(1))
            val read = read(buffer, 0, buffer.size)
            return if (read < 0) 0 else read.toLong()
        }

        private fun counted(b: ByteArray, off: Int, n: Int) {
            count += n
            if (count > limit) throw UpdateException(UpdateError.CHECKSUM, "gzip-Datei größer als angekündigt")
            digest.update(b, off, n)
        }

        fun drain() {
            val buffer = ByteArray(8192)
            do {
                val n = read(buffer, 0, buffer.size)
            } while (n >= 0)
        }

        fun sha256(): String = digest.digest().toHex()
    }

    /**
     * Dex-Metadaten (Baseline-Profil) für dieses Gerät, falls die CI sie anbietet – klein, frei Haus: Android kompiliert die
     * App damit schon beim Installieren. Fehlen sie oder lädt etwas nicht, geht das Update ohne sie (null).
     */
    private fun dexMetadata(info: UpdateInfo): File? {
        val dm = UpdateRules.dexMetadataFor(info, Build.VERSION.SDK_INT) ?: return null
        if (dmRejected == info.versionCode) return null
        val target = File(updatesDir(), "meshtube-${info.versionCode}.dm")
        if (target.length() == dm.size && runCatching { sha256(target) }.getOrNull() == dm.sha256) return target
        val part = File(target.path + ".part")
        return runCatching {
            val connection = open(UpdateRules.fileUrl(updateUrl, dm.file))
            try {
                val bytes = connection.inputStream.use { it.readAtMost((dm.size + 1).toInt()) }
                if (bytes.size.toLong() != dm.size) error("${bytes.size} von ${dm.size} Bytes")
                if (MessageDigest.getInstance("SHA-256").digest(bytes).toHex() != dm.sha256) error("SHA-256 stimmt nicht")
                part.writeBytes(bytes)
                if (!part.renameTo(target)) error("nicht speicherbar")
                target
            } finally {
                connection.disconnect()
            }
        }.onFailure {
            part.delete()
            Log.i(TAG, "Dex-Metadaten nicht geladen: ${it.message} – Update ohne")
        }.getOrNull()
    }

    /** Paketname, Version und Signatur der geladenen APK – vor dem Dialog statt danach scheitern. */
    private fun verifyPackage(file: File, info: UpdateInfo) {
        val pm = context.packageManager
        val archive = packageInfo(pm, file.path) ?: throw UpdateException(UpdateError.PACKAGE, "APK nicht lesbar")
        if (archive.packageName != context.packageName) throw UpdateException(UpdateError.PACKAGE, "fremdes Paket ${archive.packageName}")
        if (archive.longVersionCode != info.versionCode || archive.longVersionCode <= installedVersionCode) {
            throw UpdateException(UpdateError.PACKAGE, "Version ${archive.longVersionCode}, erwartet ${info.versionCode}")
        }
        // Lässt sich eine Signatur nicht lesen, entscheidet Android beim Installieren.
        val mine = packageInfo(pm, null)?.signingInfo ?: return
        val theirs = archive.signingInfo ?: return
        if (!sameSigner(mine, theirs)) throw UpdateException(UpdateError.SIGNATURE, "andere Signatur")
    }

    /** Wie Android: Die neue APK muss vom selben Schlüssel stammen (oder ihn per Rotation beerben). */
    private fun sameSigner(installed: SigningInfo, update: SigningInfo): Boolean {
        val current = installed.apkContentsSigners.toSet()
        return if (installed.hasMultipleSigners() || update.hasMultipleSigners()) {
            update.apkContentsSigners.toSet() == current
        } else {
            update.signingCertificateHistory.any { it in current }
        }
    }

    private fun packageInfo(pm: PackageManager, archive: String?): PackageInfo? = runCatching {
        val flags = PackageManager.GET_SIGNING_CERTIFICATES
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val f = PackageManager.PackageInfoFlags.of(flags.toLong())
            if (archive != null) pm.getPackageArchiveInfo(archive, f) else pm.getPackageInfo(context.packageName, f)
        } else {
            @Suppress("DEPRECATION")
            if (archive != null) pm.getPackageArchiveInfo(archive, flags) else pm.getPackageInfo(context.packageName, flags)
        }
    }.getOrNull()

    /**
     * „Updates automatisch installieren“: im WLAN laden und prüfen, dann installieren, sobald MeshTube im Hintergrund ist,
     * nichts abspielt und kein Upload läuft – der Prozess endet mit dem Update. Ohne Rückfrage, soweit Android es erlaubt (ab Android 12, wenn
     * MeshTube selbst Installationsquelle ist); sonst bittet eine Benachrichtigung um die Bestätigung. Im Mobilnetz oder ohne
     * Erlaubnis „Apps aus dieser Quelle installieren“ bleibt es beim Hinweis.
     */
    private fun autoUpdate(info: UpdateInfo) {
        if (!enabled || !canInstallPackages() || isMetered()) return
        synchronized(this) {
            if (manualJob?.isActive == true || autoInstallJob?.isActive == true) return
            autoInstallJob = scope.launch(Dispatchers.IO) {
                try {
                    val file = cachedApk(info) ?: download(info)
                    verifyPackage(file, info)
                    _state.value = UpdateState.Ready(info)
                    val deadline = System.currentTimeMillis() + AUTO_INSTALL_WAIT_MS
                    while (foreground || installBlocked()) {
                        if (System.currentTimeMillis() > deadline) return@launch
                        delay(AUTO_INSTALL_POLL_MS)
                    }
                    if (store.data.first()[Keys.autoInstall] == false) return@launch
                    Log.i(TAG, "Automatisches Update auf ${info.versionName} (${info.versionCode})")
                    install(cachedApk(info) ?: return@launch, info, silent = true)
                } catch (e: CancellationException) {
                    if (_state.value is UpdateState.Downloading) _state.value = UpdateState.Available(info)
                    throw e
                } catch (e: Exception) {
                    Log.i(TAG, "Automatisches Update ${info.versionName} nicht möglich: ${e.message}")
                    _state.value = if (cachedApk(info) != null) UpdateState.Ready(info) else UpdateState.Available(info)
                }
            }
        }
    }

    /** Mobilnetz bzw. sonst nach Volumen abgerechnet – dort lädt das automatische Update nicht. */
    private fun isMetered(): Boolean =
        context.getSystemService(android.net.ConnectivityManager::class.java)?.isActiveNetworkMetered ?: true

    /**
     * Übergibt die APK per Session; das Ergebnis kommt an [UpdateReceiver] und landet in [onInstallStatus]. [silent]: ohne
     * Rückfrage, soweit Android es zulässt (automatisches Update).
     */
    private suspend fun install(file: File, info: UpdateInfo, silent: Boolean = false) {
        val installer = context.packageManager.packageInstaller
        // Reste früherer Versuche (abgebrochen, Prozess beendet) verwerfen.
        installer.mySessions.forEach { bestEffort { installer.abandonSession(it.sessionId) } }
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
            setSize(file.length())
            setInstallReason(PackageManager.INSTALL_REASON_USER)
            // Von Hand immer mit Bestätigung, auch wenn MeshTube selbst schon Installationsquelle ist; automatisch ohne, soweit
            // Android es erlaubt (sonst kommt STATUS_PENDING_USER_ACTION und die Benachrichtigung bittet darum).
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                setRequireUserAction(
                    if (silent) PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED else PackageInstaller.SessionParams.USER_ACTION_REQUIRED,
                )
            }
        }
        // Baseline-Profil als Dex-Metadaten zum gleichnamigen APK (Android kompiliert dann gleich beim Installieren) – vor
        // der Sitzung laden, damit sie nicht auf das Netz wartet.
        val dm = runCatching { dexMetadata(info) }.getOrNull()
        val sessionId = installer.createSession(params)
        try {
            installer.openSession(sessionId).use { session ->
                session.openWrite("meshtube.apk", 0, file.length()).use { out ->
                    file.inputStream().use { it.copyTo(out, 64 * 1024) }
                    session.fsync(out)
                }
                if (dm != null) {
                    session.openWrite("meshtube.dm", 0, dm.length()).use { out ->
                        dm.inputStream().use { it.copyTo(out, 64 * 1024) }
                        session.fsync(out)
                    }
                }
                installedWithDm = if (dm != null) info.versionCode else 0
                store.edit { it[Keys.installing] = info.versionCode }
                // Vor dem Übergeben: die Rückmeldung kann sofort kommen und hat dann Vorrang.
                _state.value = UpdateState.Installing(info)
                val status = Intent(context, UpdateReceiver::class.java).setAction(UpdateReceiver.ACTION_INSTALL_STATUS)
                // Veränderbar: Android trägt Status und Bestätigungsdialog ein (explizites Ziel, daher erlaubt).
                val pending = PendingIntent.getBroadcast(context, sessionId, status, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE)
                session.commit(pending.intentSender)
            }
        } catch (e: Exception) {
            bestEffort { installer.abandonSession(sessionId) }
            throw e
        }
    }

    /** Rückmeldung der Session (über [UpdateReceiver]). */
    internal fun onInstallStatus(status: Int, message: String?, confirm: Intent?) {
        val info = _state.value.info
        Log.i(TAG, "Installationsstatus $status ${message.orEmpty()}")
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                confirmIntent = confirm
                if (info != null) _state.value = UpdateState.Installing(info)
                if (confirm == null) return
                // Im Vordergrund direkt den Dialog zeigen, sonst über die Benachrichtigung.
                val shown = foreground && runCatching { context.startActivity(Intent(confirm).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess
                if (shown) notifications.cancel() else if (info != null) notifications.confirm(info, confirm)
            }
            PackageInstaller.STATUS_SUCCESS -> {
                // Meist kommt das nicht mehr an: Android beendet den Prozess für das Update.
                confirmIntent = null
                _state.value = UpdateState.UpToDate
            }
            PackageInstaller.STATUS_FAILURE_ABORTED -> {
                // Im Dialog abgebrochen: die geprüfte APK bleibt, „Installieren“ startet neu.
                confirmIntent = null
                notifications.cancel()
                scope.launch { store.edit { it.remove(Keys.installing) } }
                if (info != null) _state.value = UpdateState.Ready(info)
            }
            else -> {
                confirmIntent = null
                // Mit Dex-Metadaten abgelehnt (etwa ein Android, das sie nicht mag): beim nächsten Versuch ohne.
                if (info != null && installedWithDm == info.versionCode) {
                    dmRejected = info.versionCode
                    Log.i(TAG, "Installation mit Dex-Metadaten abgelehnt – der nächste Versuch geht ohne")
                }
                scope.launch { store.edit { it.remove(Keys.installing) } }
                val error = when (status) {
                    PackageInstaller.STATUS_FAILURE_BLOCKED -> UpdateError.BLOCKED
                    PackageInstaller.STATUS_FAILURE_CONFLICT -> UpdateError.CONFLICT
                    PackageInstaller.STATUS_FAILURE_INVALID -> UpdateError.PACKAGE
                    PackageInstaller.STATUS_FAILURE_STORAGE -> UpdateError.STORAGE
                    else -> UpdateError.INSTALL
                }
                fail(info, error, message)
            }
        }
    }

    /** Nach dem Update (neuer Prozess): aufräumen und – falls aus der App gestartet – Bescheid geben. */
    internal fun onPackageReplaced() {
        scope.launch(Dispatchers.IO) {
            cleanCache()
            val pending = store.data.first()[Keys.installing] ?: 0
            store.edit { it.remove(Keys.installing) }
            if (pending <= 0 || pending != installedVersionCode) return@launch
            // Neuere Android-Versionen öffnen die App nach dem Update selbst wieder: dann kein Hinweis.
            delay(INSTALLED_HINT_DELAY_MS)
            if (!foreground) notifications.installed(BuildConfig.VERSION_NAME)
        }
    }

    private fun fail(info: UpdateInfo?, error: UpdateError, detail: String?) {
        _state.value = UpdateState.Failed(info, error, detail)
        if (info != null && notifications.visible) notifications.failed(error)
    }

    // ---------------------------------------------------------------- Hilfen

    private fun updatesDir(): File = File(context.cacheDir, "updates").apply { mkdirs() }

    private fun apkFile(info: UpdateInfo): File = File(updatesDir(), "meshtube-${info.versionCode}.apk")

    /** Schon vollständig geladene und unveränderte APK für [info] oder null. */
    private fun cachedApk(info: UpdateInfo): File? = apkFile(info).takeIf { file ->
        file.length() == info.size && runCatching { sha256(file) }.getOrNull() == info.sha256
    }

    /** Geladene APKs und Reste abgebrochener Downloads löschen. */
    private fun cleanCache() {
        updatesDir().listFiles()?.forEach { it.delete() }
    }

    private fun sha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                digest.update(buffer, 0, n)
            }
        }
        return digest.digest().toHex()
    }

    /** GET ohne Cookies, Cache und Gerätedaten; Weiterleitungen nur innerhalb von https. */
    private fun open(url: String): HttpURLConnection {
        val connection = URI(url).toURL().openConnection() as HttpURLConnection
        connection.connectTimeout = CONNECT_TIMEOUT_MS
        connection.readTimeout = READ_TIMEOUT_MS
        connection.useCaches = false
        connection.instanceFollowRedirects = true
        connection.setRequestProperty("User-Agent", USER_AGENT)
        val code = try {
            connection.responseCode
        } catch (e: Exception) {
            connection.disconnect()
            throw e
        }
        if (code != HttpURLConnection.HTTP_OK) {
            connection.disconnect()
            throw UpdateException(UpdateError.NETWORK, "HTTP $code")
        }
        return connection
    }

    private fun InputStream.readAtMost(limit: Int): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        val buffer = ByteArray(8 * 1024)
        while (out.size() < limit) {
            val n = read(buffer, 0, minOf(buffer.size, limit - out.size()))
            if (n < 0) break
            out.write(buffer, 0, n)
        }
        return out.toByteArray()
    }

    companion object {
        /** „Aktualisieren“ aus der Benachrichtigung: öffnet MeshTube und startet das Update dort. */
        const val ACTION_START_UPDATE = "eu.threedns.meshtube.START_UPDATE"

        private const val TAG = "MeshTube"
        private const val USER_AGENT = "MeshTube"
        private const val CONNECT_TIMEOUT_MS = 15_000
        private const val READ_TIMEOUT_MS = 30_000
        private const val STARTUP_DELAY_MS = 5_000L

        /** So lange wartet ein geladenes automatisches Update höchstens darauf, dass MeshTube im Hintergrund ist. */
        private const val AUTO_INSTALL_WAIT_MS = 12 * 3600_000L
        private const val AUTO_INSTALL_POLL_MS = 30_000L
        private const val INSTALLED_HINT_DELAY_MS = 3_000L

        /** Fortschritt in der Benachrichtigung höchstens so oft. */
        private const val PROGRESS_NOTIFY_MS = 1_000L
    }
}

/** Bytes als Hex (klein), wie `apksigner verify --print-certs` und sha256sum. */
private fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }
