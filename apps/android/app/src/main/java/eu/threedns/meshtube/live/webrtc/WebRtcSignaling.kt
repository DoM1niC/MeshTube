package eu.threedns.meshtube.live.webrtc

import eu.threedns.meshtube.data.api.AuthInterceptor
import eu.threedns.meshtube.data.api.await
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.webrtc.MediaConstraints
import org.webrtc.PeerConnection
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import java.io.IOException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * Warum eine WebRTC-Verbindung nicht zustande kam – die Oberfläche macht daraus einen verständlichen Text.
 * [serverMessage] = schon übersetzte Meldung der Instanz (etwa „Du darfst nicht streamen.“), falls es eine gibt.
 */
class WebRtcException(
    val reason: Reason,
    message: String? = null,
    val httpStatus: Int = 0,
    val serverMessage: String? = null,
) : Exception(message ?: reason.name) {
    enum class Reason {
        /** MediaMTX nicht erreichbar (Netz, DNS, Zertifikat). */
        NETWORK,

        /** Ticket abgelehnt (401/403): abgelaufen, falscher Kanal, keine Freigabe. */
        UNAUTHORIZED,

        /** Auf der Instanz ist kein WHIP eingerichtet (Admin → Livestreaming). */
        NOT_CONFIGURED,

        /** Pfad unbekannt (404): Der Stream läuft (noch) nicht. */
        NOT_FOUND,

        /** Gegenstelle lehnt das Angebot ab (400/415/5xx …). */
        REJECTED,

        /** Die Verbindung selbst (ICE/DTLS) kam nicht zustande oder riss ab. */
        CONNECTION,

        /** Kamera oder Mikrofon ließen sich nicht öffnen. */
        DEVICE,
    }
}

/**
 * Antwort auf das Offer: SDP der Gegenstelle und – bei WHIP/WHEP – die Adresse der Sitzung (ICE-Neustart per PATCH,
 * Beenden per DELETE).
 */
internal class SdpAnswer(val sdp: String, val location: String?)

private val SDP_TYPE = "application/sdp".toMediaType()

/**
 * Komplettes Offer per POST `application/sdp` an MediaMTX, Antwort = Answer-SDP (wie `exchangeSdp` im Web).
 *
 * SICHERHEIT: Über den gemeinsamen Client, aber mit [AuthInterceptor.NO_AUTH] – MediaMTX bekommt NIE den Session-Token
 * der App, auch nicht, wenn es unter der Domain der Instanz läuft. Mit dabei ist nur das [ticket] (Publish- bzw.
 * Wiedergabe-Ticket), das MediaMTX an den Auth-Hook der Instanz weiterreicht.
 */
internal suspend fun postOffer(http: OkHttpClient, url: String, offer: String, ticket: String?): SdpAnswer {
    // Unabhängig vom Aufrufer zu Ende führen: Bricht er mittendrin ab (Beenden, Netzwechsel, Seite verlassen), hat
    // MediaMTX die Sitzung womöglich schon angelegt – ihre Adresse steht erst in der Antwort. Ohne sie bekäme die
    // Sitzung kein DELETE und zählte bis zum ICE-Timeout weiter (als Zuschauer bzw. als Sender).
    val exchange = signalingScope.async { exchangeOffer(http, url, offer, ticket) }
    try {
        return exchange.await()
    } catch (e: CancellationException) {
        // Der Aufrufer wartet nicht (kein Hängen beim Beenden); die Antwort räumt hinter ihm auf.
        signalingScope.launch {
            runCatching { exchange.await() }.onSuccess { deleteSession(http, it.location, ticket) }
        }
        throw e
    }
}

/** Für Signalisierung, die den Aufrufer überleben muss ([postOffer]); Fehler bleiben im jeweiligen Ergebnis. */
private val signalingScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

private suspend fun exchangeOffer(http: OkHttpClient, url: String, offer: String, ticket: String?): SdpAnswer {
    val target = url.toHttpUrlOrNull() ?: throw WebRtcException(WebRtcException.Reason.REJECTED, "Ungültige Adresse: $url")
    val request = Request.Builder()
        .url(target)
        .post(offer.toRequestBody(SDP_TYPE))
        .header("Accept", "application/sdp")
        .header(AuthInterceptor.NO_AUTH, "1")
        .apply { if (!ticket.isNullOrEmpty()) header("Authorization", "Bearer $ticket") }
        .build()
    val response = try {
        http.newCall(request).await()
    } catch (e: IOException) {
        throw WebRtcException(WebRtcException.Reason.NETWORK, e.message)
    }
    return withContext(Dispatchers.IO) {
        response.use { r ->
            val body = runCatching { r.body.string() }.getOrDefault("")
            if (!r.isSuccessful) {
                val reason = when (r.code) {
                    401, 403 -> WebRtcException.Reason.UNAUTHORIZED
                    404 -> WebRtcException.Reason.NOT_FOUND
                    else -> WebRtcException.Reason.REJECTED
                }
                throw WebRtcException(reason, "HTTP ${r.code}: ${body.take(200)}", r.code)
            }
            if (!body.trimStart().startsWith("v=")) throw WebRtcException(WebRtcException.Reason.REJECTED, "Keine SDP-Antwort")
            // Location ist meist relativ (/<pfad>/whip/<sitzung>) – gegen die Adresse des POST auflösen.
            val location = r.header("Location")?.let { target.resolve(it)?.toString() }
            SdpAnswer(body, location)
        }
    }
}

/**
 * Sitzung bei MediaMTX beenden (DELETE auf die Location). Ohne Coroutine, damit es auch nach dem Ende des Besitzers
 * (ViewModel weg, Dienst beendet) noch rausgeht; scheitert es, räumt MediaMTX die Sitzung nach dem ICE-Timeout selbst ab.
 */
internal fun deleteSession(http: OkHttpClient, location: String?, ticket: String?) {
    val target = location?.toHttpUrlOrNull() ?: return
    val request = Request.Builder()
        .url(target)
        .delete()
        .header(AuthInterceptor.NO_AUTH, "1")
        .apply { if (!ticket.isNullOrEmpty()) header("Authorization", "Bearer $ticket") }
        .build()
    http.newCall(request).enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) = WebRtcEngine.log("DELETE der Sitzung gescheitert: ${e.message}")
        override fun onResponse(call: Call, response: Response) = response.close()
    })
}

// ---------------------------------------------------------------- SDP-Schritte als suspend-Funktionen

/** Offer erzeugen; [iceRestart] = mit neuen ICE-Zugangsdaten (siehe [restartIceSession]). */
internal suspend fun PeerConnection.createOfferAwait(iceRestart: Boolean = false): SessionDescription = suspendCancellableCoroutine { cont ->
    val constraints = MediaConstraints().apply {
        if (iceRestart) mandatory.add(MediaConstraints.KeyValuePair("IceRestart", "true"))
    }
    createOffer(object : SdpObserver {
        override fun onCreateSuccess(sdp: SessionDescription) = cont.resume(sdp)
        override fun onCreateFailure(error: String?) =
            cont.resumeWithException(WebRtcException(WebRtcException.Reason.CONNECTION, "createOffer: $error"))
        override fun onSetSuccess() = Unit
        override fun onSetFailure(error: String?) = Unit
    }, constraints)
}

internal suspend fun PeerConnection.setLocalAwait(sdp: SessionDescription): Unit = suspendCancellableCoroutine { cont ->
    setLocalDescription(setObserver(cont, "setLocalDescription"), sdp)
}

internal suspend fun PeerConnection.setRemoteAwait(sdp: SessionDescription): Unit = suspendCancellableCoroutine { cont ->
    setRemoteDescription(setObserver(cont, "setRemoteDescription"), sdp)
}

private fun setObserver(cont: kotlinx.coroutines.CancellableContinuation<Unit>, step: String) = object : SdpObserver {
    override fun onCreateSuccess(sdp: SessionDescription?) = Unit
    override fun onCreateFailure(error: String?) = Unit
    override fun onSetSuccess() = cont.resume(Unit)
    override fun onSetFailure(error: String?) =
        cont.resumeWithException(WebRtcException(WebRtcException.Reason.REJECTED, "$step: $error"))
}

/**
 * Wartet, bis alle ICE-Kandidaten gesammelt sind – oder höchstens [timeoutMs] (wie `iceGatheringComplete` im Web):
 * Hängt eine Schnittstelle, geht das Offer mit dem, was da ist, raus.
 */
internal suspend fun awaitGathering(done: CompletableDeferred<Unit>, timeoutMs: Long = GATHERING_TIMEOUT_MS) {
    withTimeoutOrNull(timeoutMs) { done.await() }
}

private const val GATHERING_TIMEOUT_MS = 2_500L

// ---------------------------------------------------------------- SDP-Feinschliff

internal object Sdp {
    /**
     * Video-Ausrichtung (CVO, `urn:3gpp:video-orientation`) aus dem Answer streichen: Sonst schickt WebRTC das Bild
     * so, wie die Kamera es liefert (quer), und hängt die Drehung nur als RTP-Kopf-Erweiterung an. Browser-Zuschauer
     * drehen danach – aber MediaMTX ignoriert sie beim Umsetzen nach HLS, Aufnahme und Standbild stünden hochkant
     * gefilmt auf der Seite. Ohne ausgehandelte Erweiterung dreht WebRTC die Bilder selbst vor dem Kodieren.
     */
    fun withoutVideoOrientation(sdp: String): String =
        sdp.lineSequence().filterNot { it.startsWith("a=extmap:") && it.contains("urn:3gpp:video-orientation") }
            .joinToString("\r\n")
            .let { if (it.endsWith("\r\n")) it else "$it\r\n" }

    /**
     * Opus als Stereo anbieten (`stereo=1`): Ohne das mischt der Decoder Stereo-Ton (OBS, Musik) auf Mono herunter.
     * Nur fürs Ansehen; das Handy-Mikrofon sendet ohnehin Mono.
     */
    fun withStereoOpus(sdp: String): String {
        val payload = Regex("""a=rtpmap:(\d+) opus/48000/2""", RegexOption.IGNORE_CASE).find(sdp)?.groupValues?.get(1) ?: return sdp
        return sdp.lineSequence().map { line ->
            if (line.startsWith("a=fmtp:$payload ") && !line.contains("stereo=1")) "$line;stereo=1;sprop-stereo=1" else line
        }.joinToString("\r\n").let { if (it.endsWith("\r\n")) it else "$it\r\n" }
    }
}
