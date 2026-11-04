package eu.threedns.meshtube.live.webrtc

import android.content.Context
import android.net.ConnectivityManager
import android.os.SystemClock
import eu.threedns.meshtube.data.api.AuthInterceptor
import eu.threedns.meshtube.data.api.await
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.webrtc.PeerConnection
import org.webrtc.SessionDescription
import java.io.IOException

/*
 * ICE-Neustart einer laufenden WHIP-/WHEP-Sitzung (RFC 9725, wie `restartIceSession` in apps/web/src/lib/webrtc.ts):
 * Reißt der Netzweg ab (WLAN → Mobilfunk, Funkloch), muss die Sitzung nicht neu aufgebaut werden. Neue ICE-Zugangsdaten
 * und Kandidaten gehen als `application/trickle-ice-sdpfrag` per PATCH an die Sitzungsadresse (`Location` der
 * POST-Antwort), MediaMTX antwortet mit seinen neuen Daten. Gemessen gegen MediaMTX: gleiche Sitzung, die Daten fließen
 * weiter, der Pfad geht nicht offline – beim Senden also kein Streamende, kein zweites VOD, und die Zuschauer bleiben
 * verbunden. pion gibt eine Sitzung erst nach ~30 s ohne ICE auf; so lange ist ein Neustart möglich.
 *
 * Scheitert er (404 = Sitzung weg, ein anderer Fehler, kein CONNECTED binnen Frist), bleibt der Neuaufbau mit frischem
 * Ticket – das entscheiden die Aufrufer ([WhipPublisher], [WhepPlayer]).
 */

/**
 * ICE-Ereignisse einer Verbindung, die Aufbau UND Neustart brauchen: Ende des Kandidatensammelns (je Runde neu) und
 * Wechsel des Kandidatenpaars. Die Rückrufe kommen auf dem Signal-Thread von WebRTC.
 */
internal class IceSignals {
    @Volatile
    private var gathered = CompletableDeferred<Unit>()

    /** Wie oft das genutzte Kandidatenpaar gewechselt hat – nach einem Neustart ein Zeichen, dass der neue Weg trägt. */
    @Volatile
    var pairChanges = 0
        private set

    /** Neue Sammelrunde – VOR setLocalDescription anlegen, das startet das Sammeln. */
    fun newGatheringRound() {
        gathered = CompletableDeferred()
    }

    /** Bis alle Kandidaten der laufenden Runde da sind (höchstens [awaitGathering]s Frist). */
    suspend fun awaitGathered() = awaitGathering(gathered)

    fun onGatheringChange(state: PeerConnection.IceGatheringState?) {
        if (state == PeerConnection.IceGatheringState.COMPLETE) gathered.complete(Unit)
    }

    fun onSelectedPairChanged() {
        // Nur der Signal-Thread schreibt – ein einfaches Hochzählen genügt.
        pairChanges++
    }
}

/** Hat das Gerät gerade überhaupt ein Netz? Ohne lohnt kein PATCH – erst mit dem nächsten Netz neu starten. */
internal fun hasActiveNetwork(context: Context): Boolean =
    runCatching { context.getSystemService(ConnectivityManager::class.java)?.activeNetwork != null }.getOrDefault(true)

/**
 * Ganzer ICE-Neustart: Signalisierung ([restartIceSession]) und danach warten, bis der neue Weg trägt. true = die
 * Sitzung lebt weiter; false = Neuaufbau nötig (Sitzung weg, Fehler, kein CONNECTED binnen [connectTimeoutMs]).
 * [isCurrent] meldet, ob [pc] noch die Verbindung des Aufrufers ist (sonst ist sie womöglich schon freigegeben).
 * [mungeOffer] passt das neue Offer an wie beim Aufbau (WHEP: Stereo-Opus) – sonst stellte der Neustart den Empfang
 * still auf Mono um, denn die Empfangs-Codecs stammen aus der LOKALEN Beschreibung.
 */
internal suspend fun iceRestart(
    http: OkHttpClient,
    pc: PeerConnection,
    location: String,
    signals: IceSignals,
    isCurrent: () -> Boolean,
    mungeOffer: (String) -> String = { it },
    connectTimeoutMs: Long = RESTART_CONNECT_TIMEOUT_MS,
): Boolean {
    val wasConnected = pc.connectionState() == PeerConnection.PeerConnectionState.CONNECTED
    val pairsBefore = signals.pairChanges
    try {
        val done = withTimeoutOrNull(RESTART_SIGNALING_TIMEOUT_MS) {
            restartIceSession(http, pc, location, signals, mungeOffer)
            true
        }
        if (done == null) {
            WebRtcEngine.log("ICE-Neustart: Zeitüberschreitung bei der Signalisierung")
            return false
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: WebRtcException) {
        WebRtcEngine.log("ICE-Neustart gescheitert (${e.reason}): ${e.message}")
        return false
    } catch (e: Exception) {
        WebRtcEngine.log("ICE-Neustart gescheitert: ${e.message}")
        return false
    }
    val deadline = SystemClock.elapsedRealtime() + connectTimeoutMs
    while (isCurrent()) {
        val connected = pc.connectionState() == PeerConnection.PeerConnectionState.CONNECTED
        // Stand die Verbindung schon vorher (Netzwechsel, der alte Weg lebt noch), zählt erst der Wechsel auf ein neues
        // Kandidatenpaar – „verbunden“ hieße sonst nur, dass der alte Weg noch nicht als tot erkannt ist.
        if (connected && (!wasConnected || signals.pairChanges != pairsBefore)) return true
        if (SystemClock.elapsedRealtime() >= deadline) return connected
        delay(RESTART_POLL_MS)
    }
    return false
}

/**
 * Signalisierung des Neustarts: Offer mit neuen ICE-Zugangsdaten, Kandidaten sammeln (Non-Trickle wie beim Aufbau),
 * PATCH an die Sitzung, die bisherige Answer mit den neuen Daten der Gegenstelle als Remote-Beschreibung setzen. Wirft
 * [WebRtcException] (NOT_FOUND = Sitzung bei MediaMTX gibt es nicht mehr). Ob die Verbindung danach trägt, prüft
 * [iceRestart].
 */
internal suspend fun restartIceSession(
    http: OkHttpClient,
    pc: PeerConnection,
    location: String,
    signals: IceSignals,
    mungeOffer: (String) -> String = { it },
) {
    if (pc.signalingState() != PeerConnection.SignalingState.STABLE) {
        throw WebRtcException(WebRtcException.Reason.CONNECTION, "Signalisierung nicht stabil: ${pc.signalingState()}")
    }
    val previous = pc.remoteDescription?.description
        ?: throw WebRtcException(WebRtcException.Reason.CONNECTION, "Keine Answer für den Neustart")
    val offer = pc.createOfferAwait(iceRestart = true)
    signals.newGatheringRound()
    val munged = mungeOffer(offer.description)
    if (munged == offer.description) {
        pc.setLocalAwait(offer)
    } else {
        try {
            pc.setLocalAwait(SessionDescription(offer.type, munged))
        } catch (e: WebRtcException) {
            WebRtcEngine.log("Angepasstes Offer abgelehnt: ${e.message}")
            pc.setLocalAwait(offer)
        }
    }
    signals.awaitGathered()
    val local = pc.localDescription?.description
        ?: throw WebRtcException(WebRtcException.Reason.CONNECTION, "Keine lokale Beschreibung")
    val fragment = IceSdp.localFragment(local)
        ?: throw WebRtcException(WebRtcException.Reason.CONNECTION, "Keine ICE-Zugangsdaten im Offer")
    val reply = patchIceFragment(http, location, fragment)
    val answer = IceSdp.patchedAnswer(previous, reply)
        ?: throw WebRtcException(WebRtcException.Reason.REJECTED, "Unbrauchbare Antwort auf den ICE-Neustart")
    pc.setRemoteAwait(SessionDescription(SessionDescription.Type.ANSWER, answer))
}

private val SDPFRAG_TYPE = "application/trickle-ice-sdpfrag".toMediaType()

/**
 * PATCH `application/trickle-ice-sdpfrag` an die Sitzung ([location] = aufgelöste `Location` der POST-Antwort), Antwort
 * = Fragment der Gegenstelle. Ohne Anmeldung: Das Geheimnis steckt in der Sitzungsadresse (wie beim DELETE), und das
 * Ticket ist nach ein paar Minuten ohnehin abgelaufen. [AuthInterceptor.NO_AUTH] – MediaMTX bekommt nie den
 * Session-Token der App. 404 = Sitzung weg (NOT_FOUND), jede andere Abweichung von 200 = REJECTED.
 */
internal suspend fun patchIceFragment(http: OkHttpClient, location: String, fragment: String): String {
    val target = location.toHttpUrlOrNull()
        ?: throw WebRtcException(WebRtcException.Reason.REJECTED, "Ungültige Sitzungsadresse: $location")
    val request = Request.Builder()
        .url(target)
        // Als Bytes: Aus einem String machte OkHttp „…; charset=utf-8“ – der Typ soll genau so ankommen wie in der
        // Spezifikation (manche Server vergleichen ihn wörtlich).
        .patch(fragment.toByteArray(Charsets.UTF_8).toRequestBody(SDPFRAG_TYPE))
        .header("If-Match", "*")
        .header(AuthInterceptor.NO_AUTH, "1")
        .build()
    val response = try {
        http.newCall(request).await()
    } catch (e: IOException) {
        throw WebRtcException(WebRtcException.Reason.NETWORK, e.message)
    }
    return withContext(Dispatchers.IO) {
        response.use { r ->
            val body = runCatching { r.body.string() }.getOrDefault("")
            when {
                r.code == 404 -> throw WebRtcException(WebRtcException.Reason.NOT_FOUND, "Sitzung nicht mehr vorhanden", 404)
                r.code != 200 -> throw WebRtcException(WebRtcException.Reason.REJECTED, "HTTP ${r.code}: ${body.take(200)}", r.code)
                body.isBlank() -> throw WebRtcException(WebRtcException.Reason.REJECTED, "Leere Antwort auf den ICE-Neustart")
            }
            body
        }
    }
}

/** SDP-Arbeit des Neustarts: Fragment aus der lokalen Beschreibung bauen, Answer mit dem Antwort-Fragment fortschreiben. */
internal object IceSdp {
    private const val UFRAG = "a=ice-ufrag:"
    private const val PWD = "a=ice-pwd:"
    private const val MID = "a=mid:"
    private const val CANDIDATE = "a=candidate:"
    private const val END = "a=end-of-candidates"

    private fun lines(sdp: String): List<String> = sdp.lineSequence().map { it.trimEnd('\r') }.filter { it.isNotEmpty() }.toList()

    /** SDP in Teile zerlegen: Index 0 = Sitzungsteil, danach je m-Sektion (erste Zeile = `m=`). */
    private fun sections(sdp: String): List<List<String>> {
        val result = mutableListOf(mutableListOf<String>())
        lines(sdp).forEach { line ->
            if (line.startsWith("m=")) result.add(mutableListOf())
            result.last().add(line)
        }
        return result
    }

    private fun value(lines: List<String>, prefix: String): String? =
        lines.firstOrNull { it.startsWith(prefix) }?.removePrefix(prefix)?.trim()?.takeIf { it.isNotEmpty() }

    private fun crlf(lines: List<String>): String = lines.joinToString("\r\n", postfix = "\r\n")

    /**
     * Fragment fürs PATCH: neue `ice-ufrag`/`ice-pwd`, danach je m-Sektion mit Kandidaten ihre `m=`-Zeile, `a=mid`,
     * die Kandidaten und `a=end-of-candidates`. null = keine Zugangsdaten in der Beschreibung.
     */
    fun localFragment(sdp: String): String? {
        val all = lines(sdp)
        val ufrag = value(all, UFRAG) ?: return null
        val pwd = value(all, PWD) ?: return null
        val out = mutableListOf("$UFRAG$ufrag", "$PWD$pwd")
        sections(sdp).drop(1).forEach { section ->
            val mid = section.firstOrNull { it.startsWith(MID) } ?: return@forEach
            val candidates = section.filter { it.startsWith(CANDIDATE) }
            if (candidates.isEmpty()) return@forEach
            out += section.first()
            out += mid
            out += candidates
            out += END
        }
        return crlf(out)
    }

    /**
     * Die bisherige Answer [previous] mit dem Antwort-Fragment fortschreiben: alle `ice-ufrag`/`ice-pwd` durch die
     * neuen ersetzen, alte Kandidaten und `end-of-candidates` raus, die neuen je `mid` direkt hinter `a=mid:`. Kandidaten
     * zu einer mid, die die Answer nicht kennt (oder ganz ohne mid), landen in der ersten Sektion – gebündelt teilen
     * sich ohnehin alle Sektionen einen Transport. null = keine Zugangsdaten im Fragment.
     */
    fun patchedAnswer(previous: String, fragment: String): String? {
        val frag = lines(fragment)
        val ufrag = value(frag, UFRAG) ?: return null
        val pwd = value(frag, PWD) ?: return null
        val byMid = LinkedHashMap<String?, MutableList<String>>()
        var mid: String? = null
        frag.forEach { line ->
            when {
                line.startsWith(MID) -> mid = line.removePrefix(MID).trim()
                line.startsWith(CANDIDATE) -> byMid.getOrPut(mid) { mutableListOf() }.add(line)
            }
        }
        val sections = sections(previous)
        val mids = sections.drop(1).mapNotNull { s -> s.firstOrNull { it.startsWith(MID) }?.removePrefix(MID)?.trim() }
        val placed = HashMap<String, MutableList<String>>()
        byMid.forEach { (m, candidates) ->
            val target = m?.takeIf { it in mids } ?: mids.firstOrNull() ?: return@forEach
            placed.getOrPut(target) { mutableListOf() }.addAll(candidates)
        }
        val out = sections.flatMapIndexed { index, section ->
            val kept = section
                .filterNot { it.startsWith(CANDIDATE) || it == END }
                .map { line ->
                    when {
                        line.startsWith(UFRAG) -> "$UFRAG$ufrag"
                        line.startsWith(PWD) -> "$PWD$pwd"
                        else -> line
                    }
                }
                .toMutableList()
            if (index > 0) {
                val midAt = kept.indexOfFirst { it.startsWith(MID) }
                val candidates = if (midAt >= 0) placed[kept[midAt].removePrefix(MID).trim()].orEmpty() else emptyList()
                if (candidates.isNotEmpty()) kept.addAll(midAt + 1, candidates + END)
            }
            kept
        }
        return crlf(out)
    }
}

/** Signalisierung (Offer, Sammeln, PATCH) darf so lange dauern; danach lieber neu aufbauen. */
private const val RESTART_SIGNALING_TIMEOUT_MS = 8_000L

/** Nach dem PATCH muss der neue Weg binnen dieser Frist tragen (CONNECTED), sonst Neuaufbau. */
internal const val RESTART_CONNECT_TIMEOUT_MS = 10_000L

private const val RESTART_POLL_MS = 250L
