package eu.threedns.meshtube.live.webrtc

import kotlinx.coroutines.suspendCancellableCoroutine
import org.webrtc.PeerConnection
import org.webrtc.RTCStats
import org.webrtc.RTCStatsReport
import kotlin.coroutines.resume

/** Wie gut die Strecke gerade ist – für die Ampel in der Oberfläche. */
enum class LinkQuality { GOOD, FAIR, POOR }

/** Kennzahlen des Sendens (aus getStats, alle paar Sekunden neu). */
data class PublishStats(
    /** Gesendete Bitrate (Bild + Ton) in kbit/s. */
    val kbps: Int,
    val fps: Int,
    val width: Int,
    val height: Int,
    /** Video-Codec, z. B. „H264“ oder „VP8“. */
    val codec: String?,
    /** Paketverlust laut Empfänger (RTCP), in Prozent. */
    val lossPercent: Double,
    /** Laufzeit hin und zurück in Millisekunden, null = noch unbekannt. */
    val rttMs: Int?,
    /** Warum WebRTC die Qualität drosselt („bandwidth“, „cpu“) – null = gar nicht. */
    val limitation: String?,
) {
    val quality: LinkQuality
        get() = when {
            lossPercent >= 8 || (rttMs ?: 0) >= 800 -> LinkQuality.POOR
            lossPercent >= 2 || (rttMs ?: 0) >= 300 || limitation == "bandwidth" -> LinkQuality.FAIR
            else -> LinkQuality.GOOD
        }
}

/** Kennzahlen der WHEP-Wiedergabe. */
data class PlaybackStats(val kbps: Int, val fps: Int, val width: Int, val height: Int, val codec: String?, val lossPercent: Double)

internal suspend fun PeerConnection.statsAwait(): RTCStatsReport = suspendCancellableCoroutine { cont ->
    getStats { report -> cont.resume(report) }
}

/** Zahl aus einem Stats-Feld (uint64 kommt als BigInteger, uint32 als Long, double als Double). */
internal fun RTCStats.number(key: String): Double? = (members[key] as? Number)?.toDouble()

internal fun RTCStats.text(key: String): String? = members[key] as? String

/**
 * Rechnet aus zwei Stats-Ständen Raten aus (Bytes → kbit/s, Pakete → Verlust). Ein Zähler je Verbindung; nach einem
 * Neuaufbau beginnt er von vorn ([reset]).
 */
internal class RateMeter {
    private var lastBytes = -1.0
    private var lastAtUs = 0.0
    private var lastPackets = -1.0
    private var lastLost = -1.0

    fun reset() {
        lastBytes = -1.0
        lastAtUs = 0.0
        lastPackets = -1.0
        lastLost = -1.0
    }

    /** kbit/s seit dem letzten Aufruf (0 beim ersten bzw. wenn der Zähler zurückging). */
    fun kbps(bytes: Double, atUs: Double): Int {
        val result = if (lastBytes >= 0 && atUs > lastAtUs && bytes >= lastBytes) {
            ((bytes - lastBytes) * 8 / ((atUs - lastAtUs) / 1_000_000.0) / 1000).toInt()
        } else {
            0
        }
        lastBytes = bytes
        lastAtUs = atUs
        return result
    }

    /** Verlust in Prozent zwischen zwei Ständen aus „empfangen“ und „verloren“ (Zuschauer-Seite). */
    fun lossPercent(received: Double, lost: Double): Double {
        val result = if (lastPackets >= 0 && lastLost >= 0) {
            val dr = (received - lastPackets).coerceAtLeast(0.0)
            val dl = (lost - lastLost).coerceAtLeast(0.0)
            if (dr + dl > 0) dl * 100 / (dr + dl) else 0.0
        } else {
            0.0
        }
        lastPackets = received
        lastLost = lost
        return result
    }
}

/** Sende-Kennzahlen aus einem Bericht ([meter] hält den vorigen Stand). */
internal fun publishStats(report: RTCStatsReport, meter: RateMeter): PublishStats {
    val all = report.statsMap.values
    val video = all.firstOrNull { it.type == "outbound-rtp" && it.text("kind") == "video" }
    val bytes = all.filter { it.type == "outbound-rtp" }.sumOf { it.number("bytesSent") ?: 0.0 }
    val remote = all.firstOrNull { it.type == "remote-inbound-rtp" && it.text("kind") == "video" }
    val pair = all.firstOrNull { it.type == "candidate-pair" && it.members["nominated"] == true && it.text("state") == "succeeded" }
    val rtt = remote?.number("roundTripTime") ?: pair?.number("currentRoundTripTime")
    return PublishStats(
        kbps = meter.kbps(bytes, report.timestampUs),
        fps = video?.number("framesPerSecond")?.toInt() ?: 0,
        width = video?.number("frameWidth")?.toInt() ?: 0,
        height = video?.number("frameHeight")?.toInt() ?: 0,
        codec = codecName(report, video),
        lossPercent = ((remote?.number("fractionLost") ?: 0.0) * 100).coerceIn(0.0, 100.0),
        rttMs = rtt?.let { (it * 1000).toInt() },
        limitation = video?.text("qualityLimitationReason")?.takeIf { it != "none" },
    )
}

/** Wiedergabe-Kennzahlen aus einem Bericht. */
internal fun playbackStats(report: RTCStatsReport, meter: RateMeter): PlaybackStats {
    val all = report.statsMap.values
    val video = all.firstOrNull { it.type == "inbound-rtp" && it.text("kind") == "video" }
    val bytes = all.filter { it.type == "inbound-rtp" }.sumOf { it.number("bytesReceived") ?: 0.0 }
    return PlaybackStats(
        kbps = meter.kbps(bytes, report.timestampUs),
        fps = video?.number("framesPerSecond")?.toInt() ?: 0,
        width = video?.number("frameWidth")?.toInt() ?: 0,
        height = video?.number("frameHeight")?.toInt() ?: 0,
        codec = codecName(report, video),
        lossPercent = meter.lossPercent(video?.number("packetsReceived") ?: 0.0, video?.number("packetsLost") ?: 0.0),
    )
}

private fun codecName(report: RTCStatsReport, rtp: RTCStats?): String? {
    val id = rtp?.text("codecId") ?: return null
    return report.statsMap[id]?.text("mimeType")?.substringAfter('/')
}
