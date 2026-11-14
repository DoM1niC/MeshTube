package eu.threedns.meshtube.cast

import androidx.core.content.edit
import android.content.Context
import android.os.SystemClock
import android.widget.Toast
import androidx.annotation.StringRes
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.NetworkMonitor
import eu.threedns.meshtube.data.account.AccountManager
import eu.threedns.meshtube.data.api.ApiClient
import eu.threedns.meshtube.data.api.ApiJson
import eu.threedns.meshtube.data.api.CastItemRef
import eu.threedns.meshtube.data.api.CastScreenInfo
import eu.threedns.meshtube.data.api.CastState
import eu.threedns.meshtube.data.api.MeshTubeApi
import eu.threedns.meshtube.player.PlayerManager
import eu.threedns.meshtube.util.Strings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit
import kotlin.math.max
import kotlin.math.min

/**
 * „Auf dem Fernseher abspielen“, Handy-Seite – wie `cast/sender.svelte.ts` im Web, Protokoll in docs/cast.md. Die App
 * ist hier Fernbedienung: welche Fernseher sich steuern lassen ([screens]), die Verbindung zu EINEM davon ([session],
 * WebSocket `/cast/remote/:id`) und die Befehle. Titel und Bilder dessen, was dort läuft, löst der Server mit den Rechten
 * dieses Kontos auf.
 *
 * Die Verbindung übersteht das Beenden der App (gemerkt mit Konto und Instanz), wird aber nur fortgesetzt, wenn der
 * Fernseher dann noch erreichbar ist – sonst hinge die Watch-Seite in der Fernbedienung, obwohl dort niemand mehr
 * zuschaut. Aus demselben Grund endet sie von selbst, wenn der Fernseher länger als 45 s weg ist.
 *
 * Für die ganze App (wie Player und Party), nur Haupt-Thread. Auf dem Fernseher selbst aus ([enabled]).
 */
class CastManager(
    private val context: Context,
    http: OkHttpClient,
    private val apiClient: ApiClient,
    private val api: MeshTubeApi,
    private val account: AccountManager,
    private val player: PlayerManager,
    private val scope: CoroutineScope,
    private val network: NetworkMonitor,
    private val enabled: Boolean,
) {
    /** Verbindung zu einem Fernseher. [stateAt] = elapsedRealtime beim Eingang von [state] (Basis der Hochrechnung). */
    data class Session(
        val screenId: String,
        val name: String,
        /** WebSocket steht, der Server hat angenommen. */
        val ready: Boolean = false,
        /** MeshTube ist am Fernseher geöffnet. */
        val online: Boolean = false,
        val state: CastState? = null,
        val stateAt: Long = 0,
        /** Eben gestartet, der Fernseher hat es noch nicht gemeldet („Wird geladen …“). */
        val loading: CastItemRef? = null,
    )

    /** Auswahl der Fernseher (Bottom-Sheet, CastPickerHost) – mit dem, was danach dort laufen soll. */
    data class PickerRequest(val item: CastItemRef?, val startAt: Double?, val list: String?)

    var screens by mutableStateOf<List<CastScreenInfo>>(emptyList())
        private set
    var loaded by mutableStateOf(false)
        private set
    var session by mutableStateOf<Session?>(null)
        private set
    var picker by mutableStateOf<PickerRequest?>(null)
        private set

    /** So viele Fernbedienungen sind gerade zu sehen (dann keine Leiste „Läuft auf …“ über dem Miniplayer). */
    var remotesVisible by mutableIntStateOf(0)
        private set

    private var userId by mutableStateOf<String?>(null)

    /** Netz da? Ohne Netz wäre die gemerkte Liste veraltet („Bereit“ bei einem Fernseher, den niemand erreicht). */
    private var online by mutableStateOf(network.online)

    /**
     * Cast-Symbole zeigen: angemeldet, kein Fernseher selbst, Netz da und mindestens ein steuerbarer Fernseher. Eine
     * laufende Verbindung bleibt sichtbar (die Fernbedienung zeigt dann „Verbindung wird aufgebaut …“).
     */
    val available: Boolean get() = enabled && userId != null && ((online && screens.isNotEmpty()) || session != null)

    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val socketHttp: OkHttpClient by lazy { http.newBuilder().pingInterval(PING_SECONDS, TimeUnit.SECONDS).build() }
    private var socket: WebSocket? = null
    private var generation = 0
    private var retryJob: Job? = null
    private var retryCount = 0
    private var offlineJob: Job? = null
    private var loadingJob: Job? = null
    private val pending = ArrayDeque<JsonObject>()
    private var lastErrorKey = ""
    private var lastRefresh = 0L
    private var refreshJob: Job? = null

    /** App zu sehen? Im Hintergrund ruht die Verbindung ([suspendSocket]) – steht vor `init`, das den Lebenszyklus anmeldet. */
    private var foreground = false
    private var backgroundJob: Job? = null

    init {
        if (enabled) {
            scope.launch {
                account.user.map { it?.id }.distinctUntilChanged().collect { id ->
                    val previous = userId
                    userId = id
                    if (id == null || (previous != null && previous != id)) {
                        end(null)
                        screens = emptyList()
                        loaded = false
                        if (id == null) forget()
                    }
                    if (id != null) refreshScreens(restore = true)
                }
            }
            // Neues Standardnetz: sofort neu verbinden statt auf den Ping-Ablauf zu warten.
            scope.launch { network.changes.collect { if (session != null) reconnectNow() } }
            // Netz weg: keine Cast-Symbole; wieder da: die Liste frisch holen (wer ist jetzt erreichbar?).
            scope.launch {
                network.state.map { it.online }.distinctUntilChanged().collect { now ->
                    val back = now && !online
                    online = now
                    if (back) refreshScreens()
                }
            }
            ProcessLifecycleOwner.get().lifecycle.addObserver(
                object : DefaultLifecycleObserver {
                    override fun onStart(owner: LifecycleOwner) {
                        foreground = true
                        backgroundJob?.cancel()
                        backgroundJob = null
                        onForeground()
                    }

                    // Im Hintergrund nützt die Fernbedienung nichts (keine Tasten, keine Anzeige), der Socket samt Ping
                    // hielte aber das Funkmodul wach, solange am Fernseher etwas läuft. Nach kurzer Frist (kurzer
                    // App-Wechsel) trennen; die Sitzung bleibt, zurück in der App verbindet [onForeground] neu.
                    override fun onStop(owner: LifecycleOwner) {
                        foreground = false
                        backgroundJob?.cancel()
                        backgroundJob = scope.launch {
                            delay(BACKGROUND_GRACE_MS)
                            backgroundJob = null
                            if (!foreground) suspendSocket()
                        }
                    }
                },
            )
        }
    }

    // ---------------------------------------------------------------- Liste der Fernseher

    /** Liste neu laden; [restore] = danach die gemerkte Verbindung fortsetzen (Start, Kontowechsel). */
    fun refreshScreens(restore: Boolean = false) {
        if (!enabled || userId == null) return
        lastRefresh = SystemClock.elapsedRealtime()
        refreshJob?.cancel()
        refreshJob = scope.launch {
            val uid = userId
            val list = try {
                api.castScreens().items
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                return@launch
            }
            if (uid != userId) return@launch
            screens = list
            loaded = true
            session?.let { s ->
                val screen = list.firstOrNull { it.id == s.screenId }
                // Kopplung inzwischen gelöst (am Fernseher oder auf einem anderen Gerät)
                if (screen == null) end(R.string.cast_session_revoked) else if (screen.name != s.name) session = s.copy(name = screen.name)
            }
            if (restore) restoreSession()
        }
    }

    private fun onForeground() {
        if (userId == null) return
        if (SystemClock.elapsedRealtime() - lastRefresh > REFRESH_MIN_MS) refreshScreens()
        if (session != null && socket == null && retryJob == null) {
            retryCount = 0
            connectSocket()
        }
    }

    /** Verbindung ruhen lassen (App im Hintergrund): Socket zu, keine Wiederholungen, kein „Fernseher weg“-Ablauf. */
    private fun suspendSocket() {
        if (session == null) return
        generation++
        retryJob?.cancel()
        retryJob = null
        offlineJob?.cancel()
        offlineJob = null
        socket?.close(NORMAL_CLOSURE, null)
        socket = null
        session?.let { session = it.copy(ready = false) }
    }

    // ---------------------------------------------------------------- Auswahl

    fun openPicker(item: CastItemRef? = null, startAt: Double? = null, list: String? = null) {
        picker = PickerRequest(item, startAt, list)
        refreshScreens()
    }

    fun closePicker() {
        picker = null
    }

    // ---------------------------------------------------------------- Verbindung

    /** Mit einem Fernseher verbinden – und gleich [then] dort abspielen (sonst bleibt dort, was läuft). */
    fun connect(screenId: String, then: PickerRequest? = null) {
        if (session?.screenId != screenId) {
            val screen = screens.firstOrNull { it.id == screenId }
            startSession(screenId, screen?.name ?: Strings.get(R.string.cast_default_screen_name))
        }
        then?.item?.let { load(it, then.startAt, then.list) }
    }

    /** Trennen (Knopf, „Hier ansehen“). Am Fernseher läuft weiter, was dort läuft. */
    fun disconnect() = end(null)

    private fun startSession(screenId: String, name: String) {
        end(null)
        // Ein Video im Miniplayer spräche sonst parallel weiter.
        if (player.current.value != null) player.stop()
        session = Session(screenId, name)
        rememberSession(screenId)
        retryCount = 0
        connectSocket()
    }

    private fun end(@StringRes notice: Int?, name: String? = null) {
        val had = session != null
        generation++
        retryJob?.cancel()
        retryJob = null
        offlineJob?.cancel()
        offlineJob = null
        loadingJob?.cancel()
        loadingJob = null
        socket?.close(NORMAL_CLOSURE, null)
        socket = null
        pending.clear()
        session = null
        lastErrorKey = ""
        forget()
        if (had && notice != null) toast(if (name != null) Strings.get(notice, name) else Strings.get(notice))
    }

    private fun connectSocket() {
        val s = session ?: return
        // Im Hintergrund nicht (wieder) verbinden – auch nicht nach Netzwechsel oder aus der Wiederholung heraus.
        if (socket != null || !foreground) return
        val gen = ++generation
        val url = runCatching { apiClient.url("/cast/remote/${s.screenId}", mapOf("lang" to Strings.serverLanguage)) }.getOrNull()
        if (url == null) {
            scheduleRetry()
            return
        }
        socket = socketHttp.newWebSocket(
            Request.Builder().url(url).build(),
            object : WebSocketListener() {
                override fun onMessage(webSocket: WebSocket, text: String) = onMain(gen) { handle(text) }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(NORMAL_CLOSURE, null)
                    onMain(gen) { closed(code) }
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = onMain(gen) { closed(code) }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = onMain(gen) {
                    // Schon beim Handshake abgewiesen (abgemeldet, Kopplung weg): nicht endlos neu versuchen.
                    closed(if (response?.code in setOf(401, 403, 404)) CLOSE_NOT_FOUND else null)
                }
            },
        )
    }

    private fun reconnectNow() {
        generation++
        retryJob?.cancel()
        retryJob = null
        socket?.cancel()
        socket = null
        session?.let { session = it.copy(ready = false) }
        retryCount = 0
        connectSocket()
    }

    private fun onMain(gen: Int, block: () -> Unit) {
        scope.launch { if (gen == generation) block() }
    }

    private fun closed(code: Int?) {
        generation++
        socket = null
        val s = session ?: return
        session = s.copy(ready = false)
        when (code) {
            // Keine Berechtigung (mehr): Kopplung gelöst, abgemeldet, Fernseher gelöscht
            CLOSE_UNAUTHORIZED, CLOSE_REVOKED, CLOSE_NOT_FOUND -> end(R.string.cast_session_revoked)
            else -> scheduleRetry()
        }
    }

    private fun scheduleRetry() {
        val s = session ?: return
        if (retryJob != null) return
        // Server dauerhaft weg (Neustart dauert, kein Netz): nach einigen Versuchen aufgeben.
        if (retryCount >= MAX_RETRIES) {
            end(R.string.cast_session_ended_offline, s.name)
            return
        }
        val wait = min(RETRY_BASE_MS shl retryCount, RETRY_MAX_MS)
        retryCount++
        retryJob = scope.launch {
            delay(wait)
            retryJob = null
            connectSocket()
        }
    }

    private fun handle(text: String) {
        val o = runCatching { ApiJson.parseToJsonElement(text).jsonObject }.getOrNull() ?: return
        val s = session ?: return
        when (o.str("type")) {
            "welcome" -> {
                retryCount = 0
                val name = (o["screen"] as? JsonObject)?.str("name")
                session = s.copy(ready = true, name = name ?: s.name, online = o.bool("online") == true)
                setState(decode(CastState.serializer(), o["state"]))
                updateOfflineTimer()
                flushPending()
            }
            "state" -> setState(decode(CastState.serializer(), o["state"]))
            "presence" -> {
                session = s.copy(online = o.bool("online") == true)
                updateOfflineTimer()
            }
            "error" -> handleError(o.str("code"))
        }
    }

    private fun setState(state: CastState?) {
        val s = session ?: return
        var loading = s.loading
        if (state != null && loading != null && state.item?.ref == loading && state.status != "loading") loading = null
        // Fehler am Fernseher einmal melden (nicht bei jeder Positionsmeldung). Der Warnschirm steht in der Fernbedienung.
        val item = state?.item
        if (state?.status == "error" && item != null) {
            val key = "${item.kind}:${item.id}:${state.error}"
            if (key != lastErrorKey) {
                lastErrorKey = key
                loading = null
                toast(Strings.get(if (state.error == "NOT_AVAILABLE") R.string.cast_error_tv_no_access else R.string.cast_error_playback))
            }
        } else if (state?.status != "loading") {
            lastErrorKey = ""
        }
        session = s.copy(state = state, stateAt = SystemClock.elapsedRealtime(), loading = loading)
    }

    private fun handleError(code: String?) {
        when (code) {
            "SCREEN_OFFLINE" -> {
                session?.let { session = it.copy(loading = null) }
                toast(Strings.get(R.string.cast_error_offline))
            }
            "NOT_AVAILABLE" -> {
                session?.let { session = it.copy(loading = null) }
                toast(Strings.get(R.string.cast_error_not_available))
            }
            "QUEUE_UNSUPPORTED" -> toast(Strings.get(R.string.cast_error_queue_unsupported))
            "RATE_LIMITED" -> toast(Strings.get(R.string.cast_error_rate_limited))
            // Die Verbindung wird gleich geschlossen – closed() beendet die Sitzung.
            "REVOKED", "NOT_FOUND", "UNAUTHORIZED" -> Unit
            else -> toast(Strings.get(R.string.cast_error_generic))
        }
    }

    private fun updateOfflineTimer() {
        val s = session
        if (s == null || s.online || !s.ready) {
            offlineJob?.cancel()
            offlineJob = null
            return
        }
        if (offlineJob != null) return
        offlineJob = scope.launch {
            delay(OFFLINE_GRACE_MS)
            offlineJob = null
            val now = session
            if (now != null && !now.online) end(R.string.cast_session_ended_offline, now.name)
        }
    }

    private fun flushPending() {
        val ws = socket ?: return
        if (session?.ready != true) return
        while (pending.isNotEmpty()) ws.send(pending.removeFirst().toString())
    }

    // ---------------------------------------------------------------- Befehle

    private fun command(action: String, extra: kotlinx.serialization.json.JsonObjectBuilder.() -> Unit = {}) {
        val s = session ?: return
        val command = buildJsonObject {
            put("action", action)
            extra()
        }
        applyOptimistic(s, action, command)
        val message = buildJsonObject {
            put("type", "command")
            put("command", command)
        }
        val ws = socket
        if (ws != null && session?.ready == true && ws.send(message.toString())) return
        // Verbindung wird gerade (wieder) aufgebaut – kurz vormerken.
        pending.addLast(message)
        while (pending.size > MAX_PENDING) pending.removeFirst()
        if (socket == null && retryJob == null) connectSocket()
    }

    /** [item] am Fernseher starten; [list] = Listen-Parameter (`list=<id>`), der Fernseher spielt sie dann weiter. */
    fun load(item: CastItemRef, startAt: Double? = null, list: String? = null) {
        val s = session ?: return
        session = s.copy(loading = item)
        loadingJob?.cancel()
        loadingJob = scope.launch {
            delay(LOADING_TIMEOUT_MS)
            loadingJob = null
            session?.let { if (it.loading == item) session = it.copy(loading = null) }
        }
        command("load") {
            put("item", refJson(item))
            if (startAt != null && startAt >= 1) put("startAt", startAt)
            if (!list.isNullOrBlank()) put("list", list)
        }
    }

    fun enqueue(item: CastItemRef) {
        if (session == null) return
        command("enqueue") { put("item", refJson(item)) }
        toast(Strings.get(R.string.cast_queued))
    }

    fun play() = command("play")
    fun pause() = command("pause")
    fun togglePlay() = if (session?.state?.status == "playing") pause() else play()
    fun seek(seconds: Double) = command("seek") { put("time", seconds.coerceIn(0.0, MAX_SECONDS)) }
    fun skip(seconds: Double) = command("skip") { put("seconds", seconds.coerceIn(-3600.0, 3600.0)) }
    fun setVolume(volume: Double) = command("volume") { put("volume", volume.coerceIn(0.0, 1.0)) }
    fun setMuted(muted: Boolean) = command("mute") { put("muted", muted) }
    fun next() = command("next")
    fun previous() = command("previous")
    fun stopPlayback() = command("stop")
    fun dequeue(id: String) = command("dequeue") { put("id", id) }
    fun clearQueue() = command("clearQueue")

    /** Verbunden, der Fernseher ist da und hat seinen Stand gemeldet – dann gehören die Lautstärketasten ihm. */
    val volumeControllable: Boolean get() = session?.let { it.ready && it.online && it.state != null } == true

    /** Lautstärketasten des Handys: Lautstärke am Fernseher in Schritten. false = keine Verbindung (Taste fürs Handy). */
    fun stepVolume(up: Boolean): Boolean {
        val state = session?.takeIf { it.ready && it.online }?.state ?: return false
        val base = if (state.muted) 0.0 else state.volume
        setVolume(((base + if (up) VOLUME_STEP else -VOLUME_STEP) * 20).let { Math.round(it) / 20.0 })
        return true
    }

    /** Sofortige Rückmeldung – die echte Meldung des Fernsehers kommt einen Wimpernschlag später und korrigiert. */
    private fun applyOptimistic(s: Session, action: String, command: JsonObject) {
        val state = s.state ?: return
        val pos = position(s)
        val now = SystemClock.elapsedRealtime()
        val next = when (action) {
            "play" -> state.copy(status = "playing", currentTime = pos)
            "pause" -> state.copy(status = "paused", currentTime = pos)
            "seek" -> state.copy(currentTime = command.double("time") ?: pos)
            "skip" -> {
                val target = max(0.0, pos + (command.double("seconds") ?: 0.0))
                state.copy(currentTime = if (state.duration > 0) min(target, state.duration) else target)
            }
            "volume" -> {
                val v = command.double("volume") ?: state.volume
                state.copy(volume = v, muted = if (v > 0) false else state.muted)
            }
            "mute" -> state.copy(muted = command.bool("muted") == true)
            "dequeue" -> state.copy(queue = state.queue.filter { it.id != command.str("id") })
            "clearQueue" -> state.copy(queue = emptyList())
            else -> return
        }
        session = s.copy(state = next, stateAt = if (action in TIME_ACTIONS) now else s.stateAt)
    }

    // ---------------------------------------------------------------- Abfragen

    /** Position am Fernseher (Sekunden) – beim Spielen seit der letzten Meldung hochgerechnet. */
    fun position(s: Session? = session, now: Long = SystemClock.elapsedRealtime()): Double {
        val state = s?.state ?: return 0.0
        if (state.status != "playing") return state.currentTime
        val value = state.currentTime + max(0L, now - s.stateAt) / 1000.0
        return if (state.duration > 0) min(value, state.duration) else value
    }

    /** Läuft (oder lädt) genau dieses Element gerade am Fernseher? */
    fun showing(item: CastItemRef): Boolean {
        val s = session ?: return false
        return s.state?.item?.ref == item || s.loading == item
    }

    fun remoteShown() {
        remotesVisible++
    }

    fun remoteHidden() {
        remotesVisible = max(0, remotesVisible - 1)
    }

    // ---------------------------------------------------------------- Merken

    private fun rememberSession(screenId: String) {
        prefs.edit {
            putString(KEY_SCREEN, screenId)
            putString(KEY_USER, userId)
            putString(KEY_INSTANCE, apiClient.instanceUrl)
        }
    }

    private fun forget() {
        prefs.edit { clear() }
    }

    private fun restoreSession() {
        if (session != null) return
        val screenId = prefs.getString(KEY_SCREEN, null) ?: return
        if (prefs.getString(KEY_USER, null) != userId || prefs.getString(KEY_INSTANCE, null) != apiClient.instanceUrl) {
            forget()
            return
        }
        val screen = screens.firstOrNull { it.id == screenId }
        if (screen?.online != true) {
            forget()
            return
        }
        startSession(screen.id, screen.name)
    }

    // ---------------------------------------------------------------- Hilfen

    private fun toast(text: String) = Toast.makeText(context, text, Toast.LENGTH_SHORT).show()

    private fun refJson(item: CastItemRef) = buildJsonObject {
        put("kind", item.kind)
        put("id", item.id)
    }

    private fun <T> decode(serializer: KSerializer<T>, element: JsonElement?): T? =
        if (element == null || element is JsonNull) null else runCatching { ApiJson.decodeFromJsonElement(serializer, element) }.getOrNull()

    private fun JsonObject.str(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.contentOrNull

    private fun JsonObject.bool(key: String): Boolean? = (this[key] as? JsonPrimitive)?.booleanOrNull

    private fun JsonObject.double(key: String): Double? = (this[key] as? JsonPrimitive)?.contentOrNull?.toDoubleOrNull()

    companion object {
        const val KIND_VIDEO = "video"
        const val KIND_REMOTE = "remote"
        const val KIND_LIVE = "live"

        private const val PREFS = "cast_session"
        private const val KEY_SCREEN = "screen"
        private const val KEY_USER = "user"
        private const val KEY_INSTANCE = "instance"
        private const val OFFLINE_GRACE_MS = 45_000L

        /** So lange bleibt die Verbindung nach dem Verlassen der App noch offen (kurzer Wechsel in eine andere App). */
        private const val BACKGROUND_GRACE_MS = 30_000L
        private const val REFRESH_MIN_MS = 30_000L
        private const val LOADING_TIMEOUT_MS = 20_000L
        private const val RETRY_BASE_MS = 1_000L
        private const val RETRY_MAX_MS = 15_000L
        private const val MAX_RETRIES = 6
        private const val MAX_PENDING = 10
        private const val PING_SECONDS = 25L
        private const val MAX_SECONDS = 604_800.0
        private const val VOLUME_STEP = 0.05
        private const val NORMAL_CLOSURE = 1000
        private const val CLOSE_UNAUTHORIZED = 4401
        private const val CLOSE_REVOKED = 4403
        private const val CLOSE_NOT_FOUND = 4404
        private val TIME_ACTIONS = setOf("play", "pause", "seek", "skip")
    }
}
