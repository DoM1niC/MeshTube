package eu.threedns.meshtube.party

import android.content.Context
import android.os.SystemClock
import android.widget.Toast
import androidx.annotation.StringRes
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.edit
import androidx.media3.common.C
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.NetworkMonitor
import eu.threedns.meshtube.data.account.AccountManager
import eu.threedns.meshtube.data.api.ApiClient
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.ApiJson
import eu.threedns.meshtube.data.api.CreatePartyBody
import eu.threedns.meshtube.data.api.MeshTubeApi
import eu.threedns.meshtube.data.api.PartyChatMessage
import eu.threedns.meshtube.data.api.PartyInfo
import eu.threedns.meshtube.data.api.PartyMember
import eu.threedns.meshtube.data.api.PartyPlayback
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.player.PlaybackItem
import eu.threedns.meshtube.player.PlayerManager
import eu.threedns.meshtube.player.videoPlaybackItem
import eu.threedns.meshtube.util.Strings
import eu.threedns.meshtube.util.bestEffort
import java.util.concurrent.TimeUnit
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

/** Laufende Party: [id] für API und WebSocket, [code] = das Geheimnis der Einladung (`/party/<code>`). */
data class PartySession(val id: String, val code: String)

/**
 * Die Party hat ein Video verlassen ([PartyManager.pendingMove]): Watch-Seiten dieses Videos, die schon vorher offen
 * waren, ziehen zum aktuellen Party-Video um. [seq] = laufende Nummer des Wechsels, [by] = wer gewechselt hat (null =
 * beim Abgleich bemerkt, etwa nach einem Neuverbinden oder beim Fortsetzen nach dem Start).
 */
data class PartyMove(val seq: Long, val by: PartyMember?)

/**
 * Watch Party (gemeinsam ansehen) wie `party.svelte.ts` im Web – Protokoll in docs/watch-party.md. Der Server hält den
 * EINZIGEN Stand ([playback]); die App gleicht die Uhr per ping/pong ab und zieht den gemeinsamen Player jede Sekunde
 * nach (spielend > 1,2 s bzw. angehalten > 0,3 s daneben → springen). Eigene Befehle übernimmt sie sofort selbst.
 *
 * Abgeglichen wird, solange der Player das Party-Video spielt – auf der Watch-Seite, im Miniplayer und im Hintergrund
 * (nicht, solange die App die Wiedergabe beim Verlassen selbst angehalten hat, [PlayerManager.backgroundPaused]).
 * Wechselt die Party das Video, zieht eine offene Watch-Seite nach ([pendingMove]); ohne eine lädt die Party das neue
 * Video selbst in den Player ([followInPlayer]). Was der Nutzer am Player tut, erkennt die App am Vergleich mit dem
 * Party-Stand (wie das Web); was sie selbst am Player ändert, ist zusätzlich ausgeblendet ([suppress]).
 *
 * Für die ganze App (wie der Player): Die Party übersteht den Wechsel zwischen Seiten. Nur Haupt-Thread.
 */
class PartyManager(
    private val context: Context,
    http: OkHttpClient,
    private val apiClient: ApiClient,
    private val api: MeshTubeApi,
    private val account: AccountManager,
    private val player: PlayerManager,
    private val scope: CoroutineScope,
    private val network: NetworkMonitor,
) {
    var session by mutableStateOf<PartySession?>(null)
        private set
    var hostId by mutableStateOf<String?>(null)
        private set

    /** 'host' (nur der Gastgeber steuert, solange er da ist) | 'all' */
    var controlMode by mutableStateOf(MODE_HOST)
        private set
    var members by mutableStateOf<List<PartyMember>>(emptyList())
        private set
    var playback by mutableStateOf<PartyPlayback?>(null)
        private set
    var chat by mutableStateOf<List<PartyChatMessage>>(emptyList())
        private set
    var connected by mutableStateOf(false)
        private set

    /** Selbst angehalten ohne Steuerrecht: Die anderen schauen weiter, der Abgleich ruht bis „Wieder synchron“. */
    var hold by mutableStateOf(false)
        private set

    /** Eigene Nutzer-ID (aus dem Konto, beobachtbar für die Oberfläche). */
    var myUserId by mutableStateOf<String?>(null)
        private set

    /** Angekündigter Videowechsel ('video'|'remote' to ID), bis der Server ihn bestätigt – zählt schon als Party-Video. */
    private var pendingVideo by mutableStateOf<Pair<String, String>?>(null)

    /** Eingebundene Watch-Seiten des Party-Videos (Zähler: Übergänge überlappen) – sonst „Zurück zur Party“-Leiste. */
    var attachedCount by mutableIntStateOf(0)
        private set

    /**
     * Verlassene Videos ("video:<id>" → Wechsel). Ein ZUSTAND statt eines Ereignisses: Eine Seite im Hintergrund oder
     * weiter hinten im Verlauf zieht nach, sobald sie wieder zu sehen ist – ein Ereignis ohne Zuhörer ginge verloren
     * (Miniplayer, Fortsetzen nach dem Start, bevor die Seite steht).
     */
    private val moves = mutableStateMapOf<String, PartyMove>()
    private var moveSeq = 0L
    private var followJob: Job? = null

    val active: Boolean get() = session != null
    val isHost: Boolean get() = session != null && hostId != null && hostId == myUserId

    /** Steuern darf: der Gastgeber, alle (Modus 'all') – oder alle, solange der Gastgeber nicht verbunden ist. */
    val canControl: Boolean get() = session != null && (isHost || controlMode == MODE_ALL || members.none { it.id == hostId })

    /** Eigener Client mit Ping: Ein toter Socket (Netzwechsel) fällt so nach spätestens ~50 s auf. */
    private val socketHttp: OkHttpClient by lazy { http.newBuilder().pingInterval(PING_SECONDS, TimeUnit.SECONDS).build() }
    private var socket: WebSocket? = null
    private var generation = 0
    private var attempts = 0
    private var reconnectJob: Job? = null
    private var pingJob: Job? = null
    private var syncJob: Job? = null

    /** Konto, mit dem die Party betreten wurde – wechselt es (Abmelden, anderes Konto), ist sie für dieses Gerät vorbei. */
    private var joinedAs: String? = null

    // Uhr: Server − Gerät (ms). Bis zum ersten pong grob aus `serverTime`; danach die Probe mit der kürzesten Laufzeit.
    private var clockOffset = 0L
    private var clockFromPong = false
    private val clockSamples = ArrayDeque<Pair<Long, Long>>()

    /** > 0, solange die App selbst am Player dreht (Abgleich) – solche Änderungen sind keine Befehle des Nutzers. */
    private var suppress = 0

    /**
     * Das zuletzt abgeglichene Element des Players. Ein neues (PlayerManager.play() setzt es SOFORT, noch bevor es
     * Tempo und Play-Zustand umstellt) zählt erst nach dem ersten Abgleich – sonst ginge, was play() dabei ändert, als
     * Befehl an alle (etwa „Pause“ beim Nachziehen eines Videowechsels).
     */
    private var syncedItem: PlaybackItem? = null
    private var ownSeekAt = 0L
    private var seekGraceUntil = 0L
    private var lastNoticeAt = 0L
    private var listenerAdded = false

    private val listener = object : Player.Listener {
        override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
            if (relevant()) onUserPlayChange(playWhenReady, reason)
        }

        override fun onPositionDiscontinuity(oldPosition: Player.PositionInfo, newPosition: Player.PositionInfo, reason: Int) {
            if (reason == Player.DISCONTINUITY_REASON_SEEK && relevant()) onUserSeek()
        }

        override fun onPlaybackParametersChanged(playbackParameters: PlaybackParameters) {
            if (relevant()) onUserRate(playbackParameters.speed)
        }

        // Nach dem Puffern (Start, Sprung, Netz) noch einmal genau abgleichen: Während des Ladens stand die Position,
        // die Party lief weiter – knapp unter der 1,2-s-Schwelle bliebe man sonst dauerhaft hinterher. Nicht direkt
        // nach einem eigenen Sprung (Schonfrist), sonst sprängen langsame Leitungen im Kreis.
        override fun onPlaybackStateChanged(playbackState: Int) {
            if (playbackState != Player.STATE_READY || suppress > 0 || !controlling()) return
            if (SystemClock.elapsedRealtime() < seekGraceUntil) return
            scope.launch { syncPlayer(force = true) }
        }
    }

    /** Gemerkte Party (übersteht das Beenden der App wie im Web das Neuladen): id, code, Konto, Instanz, Video. */
    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private var restoring = false

    init {
        player.boostBlocked = { controlling() }
        scope.launch {
            account.user.map { it?.id }.distinctUntilChanged().collect { id ->
                myUserId = id
                if (session != null && id != joinedAs) finish(null)
                if (session == null) restoreStored(id)
            }
        }
        // Neues Standardnetz: Der Socket ist tot, auch wenn OkHttp es erst nach dem Ping (bis ~50 s) merkt – sofort neu.
        scope.launch { network.changes.collect { if (session != null) reconnectNow() } }
        // Auf Main (nicht .immediate): erst NACH PlayerManager.play() abgleichen, nicht mittendrin. Zurück aus dem
        // Hintergrund (die App hatte angehalten) gleich wieder an die Stelle der anderen.
        scope.launch(Dispatchers.Main) {
            combine(player.current, player.backgroundPaused) { _, _ -> }.collect {
                updateSyncLoop()
                syncPlayer(force = true)
            }
        }
    }

    // ---------------------------------------------------------------- Beginnen, beitreten, verlassen

    /** Gehört (Art, ID) zur Party – laufendes oder gerade angekündigtes Video? */
    fun isPartyVideo(kind: PlaybackItem.Kind, id: String): Boolean {
        val pb = playback ?: return false
        val k = kindName(kind)
        return (pb.kind == k && pb.videoId == id) || pendingVideo == (k to id)
    }

    /** Neue Party am laufenden Video (ab [positionSeconds], [playing] wie gerade). Eine bestehende wird verlassen. */
    suspend fun start(kind: PlaybackItem.Kind, videoId: String, positionSeconds: Double, playing: Boolean): PartyInfo {
        if (session != null) leave()
        val info = api.createParty(CreatePartyBody(kindName(kind), videoId, positionSeconds.coerceIn(0.0, MAX_POSITION), playing))
        begin(info)
        return info
    }

    /** Einladung annehmen (`/party/<code>`); idempotent – wer schon drin ist, ist es weiter. */
    suspend fun join(code: String): PartyInfo {
        val info = api.joinParty(code)
        if (session != null && session?.id != info.id) leave()
        begin(info)
        return info
    }

    /** Verlassen: sofort lokal, der Server erfährt es nebenher (übernimmt bei Bedarf den Gastgeber bzw. beendet). */
    fun leave() {
        val s = session ?: return
        finish(null)
        scope.launch { bestEffort { api.leaveParty(s.id) } }
    }

    /** Für alle beenden (nur Gastgeber). */
    fun end(onError: (Throwable) -> Unit) {
        val s = session ?: return
        scope.launch {
            try {
                api.endParty(s.id)
                // Meist schneller da: „ended“ über den Socket – dann ist schon alles abgebaut.
                if (session?.id == s.id) finish(R.string.party_ended_by_you)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                onError(e)
            }
        }
    }

    /** Gastgeber: Dürfen alle steuern? Sofort umgeschaltet, bei einem Fehler zurück. */
    fun setEveryoneControls(all: Boolean, onError: (Throwable) -> Unit) {
        val s = session ?: return
        val previous = controlMode
        controlMode = if (all) MODE_ALL else MODE_HOST
        scope.launch {
            try {
                api.setPartyControlMode(s.id, controlMode)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (session?.id == s.id) controlMode = previous
                onError(e)
            }
        }
    }

    fun sendChat(text: String): Boolean {
        val t = text.trim()
        if (t.isEmpty() || t.length > CHAT_MAX_LENGTH || socket == null) return false
        return send(
            buildJsonObject {
                put("type", "chat")
                put("text", t)
            },
        )
    }

    /** „Wieder synchron“ nach eigenem Anhalten. */
    fun rejoin() {
        hold = false
        syncPlayer(force = true)
    }

    private fun begin(info: PartyInfo) {
        if (session?.id != info.id) {
            finish(null)
            session = PartySession(info.id, info.code)
            joinedAs = myUserId
            chat = emptyList()
        }
        hostId = info.hostId
        controlMode = info.controlMode
        members = sortMembers(info.members, info.hostId)
        playback = info.playback
        hold = false
        pendingVideo = null
        store()
        updateSyncLoop()
        if (!listenerAdded) {
            listenerAdded = true
            player.addSharedListener(listener)
        }
        if (socket == null) {
            attempts = 0
            connect()
        }
        syncPlayer(force = true)
    }

    private fun finish(@StringRes notice: Int?) {
        generation++
        reconnectJob?.cancel()
        reconnectJob = null
        pingJob?.cancel()
        pingJob = null
        socket?.close(NORMAL_CLOSURE, null)
        socket = null
        val had = session != null
        session = null
        playback = null
        members = emptyList()
        chat = emptyList()
        hostId = null
        controlMode = MODE_HOST
        connected = false
        hold = false
        pendingVideo = null
        moves.clear()
        followJob?.cancel()
        followJob = null
        syncJob?.cancel()
        syncJob = null
        clockSamples.clear()
        clockFromPong = false
        if (had) forget()
        if (had && notice != null) toast(Strings.get(notice))
    }

    // ---------------------------------------------------------------- Merken über das Beenden der App hinaus

    /**
     * Party merken: Android beendet die App im Hintergrund jederzeit, und wer sie wieder öffnet, ist sonst draußen (im
     * Web übersteht die Party ein Neuladen). Das Video steht dabei, damit eine wiederhergestellte Watch-Seite des
     * vorigen Videos nachzieht, wenn die Party inzwischen weiter ist.
     */
    private fun store() {
        val s = session ?: return
        val pb = playback
        prefs.edit {
            putString(KEY_ID, s.id)
            putString(KEY_CODE, s.code)
            putString(KEY_USER, joinedAs)
            putString(KEY_INSTANCE, apiClient.instanceUrl)
            putString(KEY_KIND, pb?.kind)
            putString(KEY_VIDEO, pb?.videoId)
        }
    }

    private fun forget() {
        prefs.edit { clear() }
    }

    /**
     * Beim Start (bzw. nach dem Laden des Kontos) die gemerkte Party fortsetzen – nur mit demselben Konto auf derselben
     * Instanz. Ob sie noch läuft und man noch dazugehört, sagt der Server (beendet, verlassen, 2 h ohne Leben → weg).
     */
    private fun restoreStored(userId: String?) {
        val id = prefs.getString(KEY_ID, null) ?: return
        val code = prefs.getString(KEY_CODE, null)
        if (userId == null || code == null || prefs.getString(KEY_USER, null) != userId ||
            prefs.getString(KEY_INSTANCE, null) != apiClient.instanceUrl
        ) {
            forget()
            return
        }
        if (restoring) return
        restoring = true
        val storedKind = prefs.getString(KEY_KIND, null)
        val storedVideo = prefs.getString(KEY_VIDEO, null)
        scope.launch {
            try {
                // Netz noch nicht da (Start im Funkloch): ein paar Mal nachfragen, sonst beim nächsten Start.
                for (wait in longArrayOf(0, 2_000, 5_000, 15_000)) {
                    delay(wait)
                    if (session != null || myUserId != userId) return@launch
                    val info = try {
                        api.party(id)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: ApiException) {
                        forget()
                        return@launch
                    } catch (_: Exception) {
                        continue
                    }
                    if (session != null || myUserId != userId) return@launch
                    begin(info)
                    val pb = info.playback
                    // Inzwischen weiter: Die wiederhergestellte Seite des vorigen Videos zieht nach – auch wenn sie erst nach
                    // dieser Antwort entsteht (deshalb die größte Nummer statt einer laufenden).
                    if (storedVideo != null && (storedVideo != pb.videoId || (storedKind ?: "video") != pb.kind)) {
                        moves[moveKey(storedKind ?: "video", storedVideo)] = PartyMove(Long.MAX_VALUE, null)
                    }
                    return@launch
                }
            } finally {
                restoring = false
            }
        }
    }

    // ---------------------------------------------------------------- Verbindung

    private fun connect() {
        val s = session ?: return
        reconnectJob = null
        val gen = ++generation
        val url = runCatching { apiClient.url("/parties/${s.id}/ws", mapOf("lang" to Strings.serverLanguage)) }.getOrNull() ?: return
        socket = socketHttp.newWebSocket(
            Request.Builder().url(url).build(),
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) = onMain(gen) { startPings() }

                override fun onMessage(webSocket: WebSocket, text: String) = onMain(gen) { handle(text) }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(NORMAL_CLOSURE, null)
                    onMain(gen) { closed(code) }
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = onMain(gen) { closed(code) }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = onMain(gen) {
                    // Abgewiesen schon beim Handshake (Sitzung weg, kein Mitglied mehr): nicht endlos neu versuchen.
                    closed(if (response?.code in setOf(401, 403, 404)) CLOSE_NOT_FOUND else null)
                }
            },
        )
    }

    /** Rückruf von OkHttp auf den Haupt-Thread – nur, wenn er noch zur aktuellen Verbindung gehört. */
    private fun onMain(gen: Int, block: () -> Unit) {
        scope.launch { if (gen == generation) block() }
    }

    private fun closed(code: Int?) {
        // Spätere Rückrufe dieses Sockets (closed nach closing) gehören zu keiner Verbindung mehr.
        generation++
        socket = null
        connected = false
        pingJob?.cancel()
        pingJob = null
        if (session == null) return
        when (code) {
            CLOSE_ENDED -> finish(R.string.party_ended)
            CLOSE_UNAUTHORIZED, CLOSE_NOT_FOUND -> finish(R.string.party_gone)
            // Selbst verlassen (anderes Gerät desselben Kontos): still.
            CLOSE_LEFT -> finish(null)
            else -> {
                val wait = min(RECONNECT_BASE_MS shl min(attempts, 5), RECONNECT_MAX_MS)
                attempts++
                reconnectJob = scope.launch {
                    delay(wait)
                    if (session != null && socket == null) connect()
                }
            }
        }
    }

    private fun reconnectNow() {
        generation++
        reconnectJob?.cancel()
        reconnectJob = null
        pingJob?.cancel()
        pingJob = null
        socket?.cancel()
        socket = null
        connected = false
        attempts = 0
        connect()
    }

    private fun startPings() {
        pingJob?.cancel()
        pingJob = scope.launch {
            // Gleich drei Proben (die kürzeste Laufzeit gewinnt), dann alle 15 s.
            for (wait in longArrayOf(0, 400, 800)) {
                delay(wait)
                ping()
            }
            while (isActive) {
                delay(PING_EVERY_MS)
                ping()
            }
        }
    }

    private fun ping() {
        send(
            buildJsonObject {
                put("type", "ping")
                put("t", System.currentTimeMillis())
            },
        )
    }

    private fun send(message: JsonObject): Boolean = socket?.send(message.toString()) == true

    private fun handle(text: String) {
        val o = runCatching { ApiJson.parseToJsonElement(text).jsonObject }.getOrNull() ?: return
        when (o.str("type")) {
            "welcome" -> {
                val info = decode(PartyInfo.serializer(), o["party"]) ?: return
                roughClock(o.long("serverTime"))
                connected = true
                attempts = 0
                hostId = info.hostId
                controlMode = info.controlMode
                members = sortMembers(info.members, info.hostId)
                chat = decode(ListSerializer(PartyChatMessage.serializer()), o["messages"]).orEmpty().takeLast(CHAT_KEEP)
                // Eine Ankündigung von vor dem Abbruch ist verloren – der Stand des Servers gilt.
                pendingVideo = null
                applyPlayback(info.playback, by = null, force = true)
            }
            "playback" -> {
                val pb = decode(PartyPlayback.serializer(), o["playback"]) ?: return
                roughClock(o.long("serverTime"))
                val current = playback
                if (current != null && pb.seq < current.seq) return
                applyPlayback(pb, decode(PartyMember.serializer(), o["by"]), force = false)
            }
            "members" -> {
                val host = o.str("hostId") ?: hostId
                hostId = host
                o.str("controlMode")?.let { controlMode = it }
                members = sortMembers(decode(ListSerializer(PartyMember.serializer()), o["members"]).orEmpty(), host)
            }
            "chat" -> decode(PartyChatMessage.serializer(), o["message"])?.let { chat = (chat + it).takeLast(CHAT_KEEP) }
            "pong" -> pong(o.long("t"), o.long("serverTime"))
            "ended" -> finish(
                when {
                    o.str("reason") == "host" && isHost -> R.string.party_ended_by_you
                    o.str("reason") == "host" -> R.string.party_ended_by_host
                    else -> R.string.party_ended
                },
            )
            "error" -> {
                pendingVideo = null
                when (o.str("code")) {
                    "NOT_ALLOWED" -> notice()
                    "RATE_LIMITED" -> Unit
                    else -> o.str("message")?.let(::toast)
                }
            }
        }
    }

    private fun applyPlayback(pb: PartyPlayback, by: PartyMember?, force: Boolean) {
        val previous = playback
        playback = pb
        if (pendingVideo == (pb.kind to pb.videoId)) pendingVideo = null
        if (previous != null && (previous.videoId != pb.videoId || previous.kind != pb.kind)) {
            hold = false
            store()
            moves.remove(moveKey(pb.kind, pb.videoId))
            if (by?.id != myUserId) {
                moves[moveKey(previous.kind, previous.videoId)] = PartyMove(++moveSeq, by)
                followInPlayer()
            }
            updateSyncLoop()
            syncPlayer(force = true)
            return
        }
        // Ein Befehl eines anderen holt auch den zurück, der für sich angehalten hatte.
        if (by != null && by.id != myUserId) hold = false
        syncPlayer(force || by != null)
    }

    // ---------------------------------------------------------------- Uhr

    private fun roughClock(serverTime: Long?) {
        if (serverTime == null || clockFromPong) return
        clockOffset = serverTime - System.currentTimeMillis()
    }

    private fun pong(sentAt: Long?, serverTime: Long?) {
        if (sentAt == null || serverTime == null) return
        val rtt = max(0L, System.currentTimeMillis() - sentAt)
        clockSamples.addLast(rtt to serverTime - (sentAt + rtt / 2))
        while (clockSamples.size > CLOCK_SAMPLES) clockSamples.removeFirst()
        clockOffset = clockSamples.minBy { it.first }.second
        clockFromPong = true
    }

    private fun serverNow(): Long = System.currentTimeMillis() + clockOffset

    /** Wo die Party jetzt steht (Sekunden). */
    private fun partyPosition(pb: PartyPlayback): Double =
        if (pb.playing) pb.position + max(0L, serverNow() - pb.at) / 1000.0 * pb.rate else pb.position

    /** Startpunkt für die Watch-Seite des Party-Videos (ms). */
    fun positionMs(): Long = playback?.let { (partyPosition(it) * 1000).toLong() } ?: 0L

    // ---------------------------------------------------------------- Videowechsel

    /** Stand für eine neue Watch-Seite: Nur Wechsel DANACH lassen sie umziehen (ein bewusst wieder geöffnetes früheres Party-Video bleibt). */
    fun moveMark(): Long = moveSeq

    /** Hat die Party (Art, ID) verlassen, seit die Seite offen ist ([since] = [moveMark] beim Öffnen)? Ziel ist [playback]. */
    fun pendingMove(kind: PlaybackItem.Kind, id: String, since: Long): PartyMove? {
        val move = moves[moveKey(kindName(kind), id)] ?: return null
        return move.takeIf { it.seq > since && playback != null && !isPartyVideo(kind, id) }
    }

    /** Die Seite ist umgezogen – eine zweite (älterer Eintrag im Verlauf) bleibt, wo sie ist. */
    fun consumeMove(kind: PlaybackItem.Kind, id: String) {
        moves.remove(moveKey(kindName(kind), id))
    }

    /**
     * Ohne Watch-Seite (Miniplayer, Hintergrund) zieht niemand nach: Spielt der Player noch ein verlassenes Party-Video,
     * lädt die Party das neue selbst – an ihrer Stelle, ob es spielt, entscheidet der Abgleich. Mit Seite übernimmt sie.
     */
    private fun followInPlayer() {
        if (attachedCount > 0 || !playingLeftVideo()) return
        val pb = playback ?: return
        followJob?.cancel()
        followJob = scope.launch {
            val kind = itemKind(pb.kind)
            val video = try {
                if (kind == PlaybackItem.Kind.REMOTE) api.remoteVideo(pb.videoId).toPublic() else api.video(pb.videoId)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                return@launch
            }
            val captions = if (kind == PlaybackItem.Kind.REMOTE) emptyList() else runCatching { api.captions(pb.videoId).items }.getOrDefault(emptyList())
            // Inzwischen anders: eine Seite hat übernommen, die Party ist weiter, der Player spielt etwas anderes.
            if (session == null || attachedCount > 0 || !isPartyVideo(kind, video.id) || !playingLeftVideo()) return@launch
            val item = videoPlaybackItem(apiClient, video, captions) ?: return@launch
            // Die Seite des vorigen Videos (falls noch im Verlauf) reagiert nicht auf das Ende dieses Videos.
            player.owner = null
            player.play(item, positionMs(), playWhenReady = false)
        }
    }

    /** Spielt der Player ein Video, das die Party verlassen hat? */
    private fun playingLeftVideo(): Boolean {
        val item = player.current.value ?: return false
        if (item.kind == PlaybackItem.Kind.LIVE || isPartyVideo(item.kind, item.id)) return false
        return moves.containsKey(moveKey(kindName(item.kind), item.id))
    }

    private fun moveKey(kind: String, id: String) = "$kind:$id"

    // ---------------------------------------------------------------- Player

    /** Eine Watch-Seite des Party-Videos ist zu sehen (Leiste „Zurück zur Party“ aus) – gleich genau abgleichen. */
    fun attach() {
        attachedCount++
        syncPlayer(force = true)
    }

    fun detach() {
        attachedCount = max(0, attachedCount - 1)
    }

    /**
     * Steuert die Party gerade den Player? Ja, solange er das Party-Video spielt – egal, ob auf der Watch-Seite, im
     * Miniplayer oder im Hintergrund. Nicht, solange die App selbst angehalten hat (Hintergrundwiedergabe aus):
     * Diese Pause ist kein Befehl, und der Abgleich darf das Video nicht im Hintergrund wieder anwerfen.
     */
    private fun controlling(): Boolean {
        val pb = playback ?: return false
        return session != null && !player.backgroundPaused.value && player.isCurrent(itemKind(pb.kind), pb.videoId)
    }

    /** Abgleich jede Sekunde – nur, solange die Party den Player steuert (sonst stünde der Takt im Hintergrund nie still). */
    private fun updateSyncLoop() {
        if (!controlling()) {
            syncJob?.cancel()
            syncJob = null
            return
        }
        if (syncJob?.isActive == true) return
        syncJob = scope.launch {
            while (isActive) {
                delay(SYNC_EVERY_MS)
                syncPlayer(force = false)
            }
        }
    }

    /**
     * Ein Video wurde auf einer Watch-Seite geöffnet (per Link, nicht per „Zurück“): Wer steuern darf, nimmt die Party
     * mit. Nur normale, fertige Videos. true = angekündigt (die Seite gilt ab jetzt als Party-Seite).
     */
    fun announceVideo(kind: PlaybackItem.Kind, video: PublicVideo): Boolean {
        val pb = playback ?: return false
        if (kind == PlaybackItem.Kind.LIVE || !canControl || video.isShort || !video.isReady || video.hlsUrl == null) return false
        val k = kindName(kind)
        if (pb.kind == k && pb.videoId == video.id) return false
        pendingVideo = k to video.id
        return send(
            buildJsonObject {
                put("type", "video")
                put("kind", k)
                put("videoId", video.id)
            },
        )
    }

    private fun relevant(): Boolean {
        val item = player.current.value
        return suppress == 0 && controlling() && item != null && item === syncedItem
    }

    private fun syncPlayer(force: Boolean) {
        val pb = playback ?: return
        if (hold || !controlling()) return
        val p = player.player
        // Fehler bzw. noch nicht vorbereitet: nicht dagegen anarbeiten (PlayerManager versucht es selbst erneut).
        if (p.playbackState == Player.STATE_IDLE) return
        suppress++
        try {
            if (abs(p.playbackParameters.speed - pb.rate.toFloat()) > 0.01f) p.playbackParameters = PlaybackParameters(pb.rate.toFloat())
            val duration = p.duration.takeIf { it != C.TIME_UNSET && it > 0 }?.let { it / 1000.0 }
            var target = partyPosition(pb)
            if (duration != null) target = target.coerceAtMost(max(0.0, duration - 0.25))
            val drift = p.currentPosition / 1000.0 - target
            val now = SystemClock.elapsedRealtime()
            if (pb.playing) {
                if ((force && abs(drift) > 0.4) || (abs(drift) > DRIFT_MAX_S && now >= seekGraceUntil)) seek(target)
                val atEnd = duration != null && target >= duration - 0.3
                if (!p.playWhenReady && !atEnd) p.play()
            } else {
                if (p.playWhenReady) p.pause()
                if (abs(drift) > 0.3) seek(target)
            }
            syncedItem = player.current.value
        } finally {
            suppress--
        }
    }

    private fun seek(seconds: Double) {
        val now = SystemClock.elapsedRealtime()
        ownSeekAt = now
        seekGraceUntil = now + SEEK_GRACE_MS
        player.player.seekTo((seconds * 1000).toLong())
    }

    private fun suppressed(block: () -> Unit) {
        suppress++
        try {
            block()
        } finally {
            suppress--
        }
    }

    private fun onUserPlayChange(playWhenReady: Boolean, reason: Int) {
        val pb = playback ?: return
        val p = player.player
        if (playWhenReady) {
            if (hold) {
                rejoin()
                return
            }
            if (pb.playing) return
            if (canControl) {
                sendControl("play", p.currentPosition / 1000.0)
            } else {
                suppressed { p.pause() }
                notice()
            }
        } else {
            if (!pb.playing || atEnd(p)) return
            // Audio-Fokus weg, Kopfhörer raus, kein Steuerrecht: nur hier anhalten – die anderen schauen weiter.
            if (reason != Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST || !canControl) {
                hold = true
                return
            }
            sendControl("pause", p.currentPosition / 1000.0)
        }
    }

    private fun onUserSeek() {
        val pb = playback ?: return
        if (hold || SystemClock.elapsedRealtime() - ownSeekAt < OWN_SEEK_WINDOW_MS) return
        val time = player.player.currentPosition / 1000.0
        val target = partyPosition(pb)
        if (abs(time - target) < 1) return
        if (canControl) {
            sendControl("seek", time)
        } else {
            suppressed { seek(target) }
            notice()
        }
    }

    private fun onUserRate(speed: Float) {
        val pb = playback ?: return
        if (abs(speed - pb.rate) < 0.01) return
        val p = player.player
        if (canControl) {
            sendControl("rate", p.currentPosition / 1000.0, rate = speed.toDouble())
        } else {
            suppressed { p.playbackParameters = PlaybackParameters(pb.rate.toFloat()) }
            notice()
        }
    }

    private fun atEnd(p: Player): Boolean =
        p.playbackState == Player.STATE_ENDED || (p.duration != C.TIME_UNSET && p.duration > 0 && p.currentPosition >= p.duration - 500)

    /** Eigenen Befehl sofort selbst übernehmen (sonst zöge der Abgleich bis zur Antwort zurück) und senden. */
    private fun sendControl(action: String, positionSeconds: Double, rate: Double? = null) {
        val pb = playback ?: return
        val position = positionSeconds.coerceIn(0.0, MAX_POSITION)
        val newRate = rate?.coerceIn(MIN_RATE, MAX_RATE)
        playback = pb.copy(
            playing = when (action) {
                "play" -> true
                "pause" -> false
                else -> pb.playing
            },
            position = position,
            at = serverNow(),
            rate = newRate ?: pb.rate,
        )
        send(
            buildJsonObject {
                put("type", "control")
                put("action", action)
                put("videoId", pb.videoId)
                put("position", position)
                if (newRate != null) put("rate", newRate)
            },
        )
    }

    // ---------------------------------------------------------------- Hilfen

    /** „Die Wiedergabe steuert der Gastgeber.“ – höchstens alle 4 s. */
    private fun notice() {
        val now = SystemClock.elapsedRealtime()
        if (now - lastNoticeAt < NOTICE_EVERY_MS) return
        lastNoticeAt = now
        toast(Strings.get(R.string.party_host_controls))
    }

    private fun toast(text: String) = Toast.makeText(context, text, Toast.LENGTH_SHORT).show()

    private fun sortMembers(list: List<PartyMember>, host: String?): List<PartyMember> =
        list.distinctBy { it.id }.sortedWith(compareBy<PartyMember> { it.id != host }.thenBy { it.name.lowercase() })

    private fun <T> decode(serializer: KSerializer<T>, element: JsonElement?): T? =
        if (element == null || element is JsonNull) null else runCatching { ApiJson.decodeFromJsonElement(serializer, element) }.getOrNull()

    private fun JsonObject.str(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.contentOrNull

    private fun JsonObject.long(key: String): Long? = (this[key] as? JsonPrimitive)?.let { it.longOrNull ?: it.contentOrNull?.toDoubleOrNull()?.toLong() }

    companion object {
        const val MODE_HOST = "host"
        const val MODE_ALL = "all"
        const val CHAT_MAX_LENGTH = 300

        fun kindName(kind: PlaybackItem.Kind): String = if (kind == PlaybackItem.Kind.REMOTE) "remote" else "video"
        fun itemKind(name: String): PlaybackItem.Kind = if (name == "remote") PlaybackItem.Kind.REMOTE else PlaybackItem.Kind.VIDEO

        private const val PREFS = "watch_party"
        private const val KEY_ID = "id"
        private const val KEY_CODE = "code"
        private const val KEY_USER = "user"
        private const val KEY_INSTANCE = "instance"
        private const val KEY_KIND = "kind"
        private const val KEY_VIDEO = "video"
        private const val CHAT_KEEP = 100
        private const val DRIFT_MAX_S = 1.2
        private const val SEEK_GRACE_MS = 3_000L
        private const val OWN_SEEK_WINDOW_MS = 1_000L
        private const val SYNC_EVERY_MS = 1_000L
        private const val PING_EVERY_MS = 15_000L
        private const val NOTICE_EVERY_MS = 4_000L
        private const val CLOCK_SAMPLES = 8
        private const val RECONNECT_BASE_MS = 1_000L
        private const val RECONNECT_MAX_MS = 15_000L
        private const val MAX_POSITION = 604_800.0
        private const val MIN_RATE = 0.25
        private const val MAX_RATE = 4.0
        private const val PING_SECONDS = 25L
        private const val NORMAL_CLOSURE = 1000
        private const val CLOSE_UNAUTHORIZED = 4401
        private const val CLOSE_LEFT = 4403
        private const val CLOSE_NOT_FOUND = 4404
        private const val CLOSE_ENDED = 4410
    }
}
