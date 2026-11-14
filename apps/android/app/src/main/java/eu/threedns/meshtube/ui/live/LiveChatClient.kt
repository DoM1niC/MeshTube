package eu.threedns.meshtube.ui.live

import android.content.Context
import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.edit
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.data.api.ChatMessage
import eu.threedns.meshtube.util.Strings
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit
import kotlin.random.Random

/**
 * Livechat eines Streams über den WebSocket `/api/v1/chat/:streamId` – wie LiveChat.svelte im Web. Die Anmeldung
 * läuft über den gemeinsamen HTTP-Client: Der [eu.threedns.meshtube.data.api.AuthInterceptor] setzt beim Handshake
 * den Bearer der Sitzung (nur an die eigene Instanz). Fehler kommen in der Sprache der App (`?lang=`).
 *
 * Verbunden ist nur, solange der Bildschirm sichtbar ist ([start]/[stop]); bricht die Verbindung ab, versucht der
 * Client es mit wachsendem, gestreutem Abstand (2 → 30 s) erneut. Alle Zustände nur auf dem Haupt-Thread ändern
 * ([scope] = viewModelScope); die Rückrufe von OkHttp werden dorthin umgeleitet.
 */
class LiveChatClient(
    private val container: AppContainer,
    val streamId: String,
    private val scope: CoroutineScope,
    /** Wiedergabe-Ticket eines geschützten Streams: Gäste weisen damit nach, dass sie zusehen dürfen. */
    private val ticket: () -> String?,
) {
    private val timeline = ChatTimeline()

    var items by mutableStateOf<List<ChatItem>>(emptyList())
        private set
    var pinned by mutableStateOf<ChatMessage?>(null)
        private set
    var connected by mutableStateOf(false)
        private set

    /** Erste Verbindung steht noch aus (Ladeanzeige statt „Noch keine Nachrichten“). */
    var connecting by mutableStateOf(true)
        private set
    var canModerate by mutableStateOf(false)
        private set
    var role by mutableStateOf<String?>(null)
        private set
    var slowMode by mutableIntStateOf(0)
        private set
    var myUserId by mutableStateOf<String?>(null)
        private set
    var anonymousChat by mutableStateOf(false)
        private set

    /** Als Gast angemeldet (der Server hat den Namen angenommen). */
    var guestName by mutableStateOf<String?>(null)
        private set
    var memberCount by mutableStateOf<Int?>(null)
        private set

    /** Teilnehmerliste (erst nach [watchMembers]), null = noch nicht geladen. */
    var members by mutableStateOf<ChatEvent.Members?>(null)
        private set
    private var membersWanted = false

    private val _errors = MutableSharedFlow<String>(extraBufferCapacity = 8)

    /** Meldungen des Servers (zu schnell, gesperrt, …) für einen Hinweis. */
    val errors: SharedFlow<String> = _errors.asSharedFlow()

    private val loggedIn: Boolean get() = container.account.loggedIn
    private val prefs = container.context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** Eigener Client mit Ping: Ein toter Socket (Netzwechsel) fällt so nach spätestens ~50 s auf. */
    private val http: OkHttpClient by lazy { container.http.newBuilder().pingInterval(PING_SECONDS, TimeUnit.SECONDS).build() }
    private var socket: WebSocket? = null
    private var generation = 0
    private var attempts = 0
    private var reconnectJob: Job? = null
    private var networkJob: Job? = null
    private var wanted = false

    /**
     * Zuletzt gesendete Nachricht, bis der Server sie zurückschickt. OkHttp meldet ein send() schon als Erfolg, wenn die
     * Nachricht nur in der Warteschlange eines halb toten Sockets liegt (Funkloch, WLAN „verbunden“ ohne Durchgang) –
     * der Entwurf war dann weg und die Nachricht nie angekommen. Nach dem Neuverbinden geht sie noch einmal raus.
     */
    private var unconfirmed: Unconfirmed? = null

    private class Unconfirmed(val json: String, val text: String, val at: Long)

    fun start() {
        if (wanted) return
        wanted = true
        attempts = 0
        connect()
        // Neues Standardnetz (WLAN ↔ Mobil): Der alte Socket ist tot, auch wenn OkHttp es erst nach dem Ping merkt.
        networkJob = scope.launch { container.network.changes.collect { if (wanted) reconnectNow() } }
    }

    fun stop() {
        wanted = false
        networkJob?.cancel()
        networkJob = null
        generation++
        reconnectJob?.cancel()
        reconnectJob = null
        socket?.close(NORMAL_CLOSURE, null)
        socket = null
        connected = false
    }

    private fun connect() {
        reconnectJob = null
        val gen = ++generation
        val url = runCatching { container.apiClient.url("/chat/$streamId", mapOf("lang" to Strings.serverLanguage)) }.getOrNull() ?: return
        timeline.beginConnection()
        socket = http.newWebSocket(
            Request.Builder().url(url).build(),
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) = onMain(gen) { connected = true }

                // Auf dem OkHttp-Thread zerlegen, nur das Ergebnis geht auf den Haupt-Thread (Verlauf: 50 Nachrichten).
                override fun onMessage(webSocket: WebSocket, text: String) {
                    val event = ChatEvent.parse(text) ?: return
                    onMain(gen) { handle(event) }
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(NORMAL_CLOSURE, null)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = onMain(gen) { dropped() }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = onMain(gen) { dropped() }
            },
        )
    }

    /** Rückruf von OkHttp auf den Haupt-Thread – nur, wenn er noch zur aktuellen Verbindung gehört. */
    private fun onMain(gen: Int, block: () -> Unit) {
        scope.launch { if (gen == generation) block() }
    }

    /** Sofort neu verbinden (Netzwechsel) – ohne auf den Ping-Ablauf bzw. den Abstand zu warten. */
    private fun reconnectNow() {
        generation++
        reconnectJob?.cancel()
        reconnectJob = null
        socket?.cancel()
        socket = null
        connected = false
        attempts = 0
        connect()
    }

    private fun dropped() {
        // Spätere Rückrufe dieses Sockets (close nach failure) gehören zu keiner Verbindung mehr.
        generation++
        socket = null
        connected = false
        connecting = false
        if (!wanted) return
        val wait = ChatCommands.reconnectDelayMs(attempts++, Random.nextDouble())
        reconnectJob = scope.launch {
            delay(wait)
            if (wanted) connect()
        }
    }

    private fun handle(event: ChatEvent) {
        when (event) {
            is ChatEvent.History -> {
                timeline.history(event.messages)
                connecting = false
                // Doch angekommen (nur das Echo ging verloren)? Dann nicht noch einmal senden.
                val pending = unconfirmed
                if (pending != null && event.messages.any { it.userId == myUserId && it.text == pending.text }) unconfirmed = null
            }
            is ChatEvent.Welcome -> {
                canModerate = event.canModerate
                role = event.role
                slowMode = event.slowMode
                myUserId = event.userId
                anonymousChat = event.anonymousChat
                // Der Server hat angenommen – der nächste Abbruch beginnt wieder mit kurzem Abstand.
                attempts = 0
                // Jede Verbindung beginnt ohne Gast; ein gemerkter Name setzt still fort.
                guestName = null
                if (!loggedIn && anonymousChat) storedGuest()?.let { joinAsGuest(it.second) }
                // Offene Teilnehmerliste nach einem Neuverbinden gleich auffrischen.
                if (membersWanted) requestMembers()
                // Vor dem Abbruch gesendet, aber nie zurückgekommen: noch einmal (nur frische – ältere wären überholt).
                unconfirmed?.let { pending ->
                    unconfirmed = null
                    if (SystemClock.elapsedRealtime() - pending.at < RESEND_WINDOW_MS) sendTracked(pending.json, pending.text)
                }
            }
            is ChatEvent.Guest -> {
                guestName = event.name
                myUserId = event.userId
                // Den Token gibt es nur bei der Neuausstellung; sonst gilt der gemerkte.
                val token = event.token ?: storedGuest()?.first
                if (token != null) storeGuest(token, event.name)
            }
            is ChatEvent.Settings -> {
                anonymousChat = event.anonymousChat
                if (!anonymousChat) {
                    guestName = null
                } else if (!loggedIn && guestName == null) {
                    storedGuest()?.let { joinAsGuest(it.second) }
                }
            }
            is ChatEvent.Message -> {
                if (event.message.userId == myUserId) unconfirmed = null
                timeline.push(ChatItem.Msg(event.message))
            }
            is ChatEvent.Deleted -> timeline.delete(event.id)
            is ChatEvent.Purge -> timeline.purge(event.userId)
            ChatEvent.Cleared -> timeline.clear()
            is ChatEvent.Reactions -> timeline.reactions(event.messageId, event.reactions)
            is ChatEvent.Pinned -> pinned = event.message
            is ChatEvent.SlowMode -> slowMode = event.seconds
            is ChatEvent.System -> timeline.pushSystem(event)
            is ChatEvent.MemberCount -> memberCount = event.total
            is ChatEvent.Members -> {
                members = event
                memberCount = event.total
            }
            is ChatEvent.Whisper -> timeline.push(ChatItem.Whisper(event.whisper))
            is ChatEvent.Whispers -> timeline.restoreWhispers(event.whispers)
            is ChatEvent.Role -> if (event.streamId == null || event.streamId == streamId) {
                canModerate = event.canModerate
                role = event.role ?: role
                if (membersWanted) requestMembers()
            }
            is ChatEvent.Error -> {
                // Abgelehnt (Slow-Mode, Drossel, Dublette): Es kommt kein Echo – nach dem nächsten Neuverbinden ginge die
                // Nachricht sonst von selbst noch einmal raus.
                unconfirmed = null
                if (event.message.isNotBlank()) _errors.tryEmit(event.message)
            }
        }
        items = timeline.items
    }

    private fun send(json: String): Boolean = socket?.send(json) == true

    /** Nachricht senden (1–500 Zeichen); false = gerade nicht verbunden. */
    fun sendMessage(text: String): Boolean {
        val trimmed = text.trim()
        if (trimmed.isEmpty() || trimmed.length > ChatCommands.MAX_LENGTH) return false
        return sendTracked(ChatCommands.send(trimmed), trimmed)
    }

    private fun sendTracked(json: String, text: String): Boolean {
        val ok = send(json)
        if (ok) unconfirmed = Unconfirmed(json, text, SystemClock.elapsedRealtime())
        return ok
    }

    /** Privat an [toUserId] (nur Angemeldete); false = gerade nicht verbunden. */
    fun sendWhisper(toUserId: String, text: String): Boolean {
        val trimmed = text.trim()
        if (trimmed.isEmpty() || trimmed.length > ChatCommands.MAX_LENGTH) return false
        return send(ChatCommands.whisper(toUserId, trimmed))
    }

    /**
     * Teilnehmerliste offen bzw. zu. Solange sie offen ist, fragt der Bildschirm sie im Takt neu an ([requestMembers]) –
     * ein Push bei jedem Beitritt wäre bei vollen Chats der teuerste Teil des Chats (wie im Web).
     */
    fun watchMembers(open: Boolean) {
        membersWanted = open
        if (open) requestMembers()
    }

    fun requestMembers() {
        send(ChatCommands.members())
    }

    /** Reaktionen setzen kann nur, wer angemeldet ist. */
    val canReact: Boolean get() = container.account.loggedIn

    fun react(messageId: String, emoji: String) {
        // Reagieren dürfen nur Angemeldete (Gäste bekämen vom Server eine Absage, der Chip wäre aber schon markiert).
        if (!container.account.loggedIn) return
        if (!send(ChatCommands.react(messageId, emoji))) return
        timeline.toggleMyReaction(messageId, emoji)
        items = timeline.items
    }

    fun joinAsGuest(name: String) {
        send(ChatCommands.guest(name.trim(), storedGuest()?.first, ticket()))
    }

    fun delete(messageId: String) = send(ChatCommands.delete(messageId))
    fun timeout(userId: String, seconds: Int) = send(ChatCommands.timeout(userId, seconds))
    fun ban(userId: String) = send(ChatCommands.ban(userId))
    fun pin(messageId: String) = send(ChatCommands.pin(messageId))
    fun unpin() = send(ChatCommands.unpin())

    // Gast-Token je Instanz (der Server stellt ihn aus; gemerkt wird er auf dem Gerät, damit ein Neuladen denselben
    // Gast fortsetzt – und eine Sperre auch).
    private fun guestKey(): String = "guest:" + (container.apiClient.instanceUrl ?: "")

    private fun storedGuest(): Pair<String, String>? {
        val raw = prefs.getString(guestKey(), null) ?: return null
        val token = raw.substringBefore('\n')
        val name = raw.substringAfter('\n', "")
        return if (token.isNotBlank() && name.isNotBlank()) token to name else null
    }

    private fun storeGuest(token: String, name: String) {
        prefs.edit { putString(guestKey(), "$token\n$name") }
    }

    /** Gemerkter Gastname (Vorbelegung des Eingabefelds). */
    fun storedGuestName(): String? = storedGuest()?.second

    private companion object {
        const val PREFS = "live_chat"
        const val NORMAL_CLOSURE = 1000
        const val PING_SECONDS = 25L

        /** Nur so frische Nachrichten gehen nach einem Abbruch noch einmal raus. */
        const val RESEND_WINDOW_MS = 30_000L
    }
}
