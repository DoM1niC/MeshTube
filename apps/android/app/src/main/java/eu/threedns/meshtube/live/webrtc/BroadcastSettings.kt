package eu.threedns.meshtube.live.webrtc

import android.content.Context
import androidx.core.content.edit
import kotlin.math.roundToInt

/**
 * Sende-Auflösungen. Die Kamera nimmt die nächstliegende Größe, die sie kann; die Bitrate ist die Obergrenze, unter der
 * WebRTC je nach Leitung selbst regelt. [defaultKbps] gilt für 30 Bilder/s, [minKbps]..[maxKbps] ist der Bereich, den
 * der Regler anbietet.
 */
enum class BroadcastQuality(val width: Int, val height: Int, val defaultKbps: Int, val minKbps: Int, val maxKbps: Int) {
    /** Schwaches Netz (Mobilfunk am Rand, volles WLAN). */
    SD(854, 480, 1_000, 300, 4_000),

    /** Standard: gut genug für jedes Handy-Display, schafft auch eine mittelmäßige Leitung. */
    HD(1280, 720, 2_500, 800, 8_000),

    /** Nur, wenn die Kamera es kann. */
    FULL_HD(1920, 1080, 4_500, 1_500, 12_000),
    ;

    /** Vorgabe für [fps]: Über 30 Bilder/s anderthalbmal so viel (auf 100 kbit/s gerundet). */
    fun defaultKbps(fps: Int): Int = if (fps > 30) ((defaultKbps * 1.5) / 100).roundToInt() * 100 else defaultKbps
}

/**
 * Video-Codecs zum Senden – angeboten nur mit Hardware-Encoder (ein Software-AV1 schafft auf dem Handy kein Live-Bild).
 * [sdpName] = Name im SDP/in den RTP-Fähigkeiten.
 */
enum class BroadcastCodec(val sdpName: String, val label: String) {
    H264("H264", "H.264"),
    H265("H265", "H.265 (HEVC)"),
    AV1("AV1", "AV1"),
}

/** Was der Nutzer fürs Senden gewählt hat. [bitrates] = eigene Obergrenze je Auflösung (kbit/s), sonst die Vorgabe. */
data class BroadcastSettings(
    val quality: BroadcastQuality = BroadcastQuality.HD,
    val fps: Int = 30,
    val codec: BroadcastCodec = BroadcastCodec.H264,
    val bitrates: Map<BroadcastQuality, Int> = emptyMap(),
) {
    fun bitrateKbps(q: BroadcastQuality = quality): Int = bitrates[q] ?: q.defaultKbps(fps)

    /** Eigene Bitrate für [q] gesetzt (statt der Vorgabe)? */
    fun customBitrate(q: BroadcastQuality = quality): Boolean = q in bitrates
}

/** Gemerkte Sende-Einstellungen – je Gerät, nicht je Konto: Was eine Leitung und eine Kamera schaffen, hängt am Handy. */
internal class BroadcastSettingsStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun load(): BroadcastSettings {
        val quality = prefs.getString(KEY_QUALITY, null)?.let { name -> BroadcastQuality.entries.firstOrNull { it.name == name } }
        val codec = prefs.getString(KEY_CODEC, null)?.let { name -> BroadcastCodec.entries.firstOrNull { it.name == name } }
        val bitrates = BroadcastQuality.entries.mapNotNull { q ->
            prefs.getInt(KEY_BITRATE + q.name, 0).takeIf { it > 0 }?.let { q to it.coerceIn(q.minKbps, q.maxKbps) }
        }.toMap()
        return BroadcastSettings(
            quality = quality ?: BroadcastQuality.HD,
            fps = prefs.getInt(KEY_FPS, 30).takeIf { it in 1..120 } ?: 30,
            codec = codec ?: BroadcastCodec.H264,
            bitrates = bitrates,
        )
    }

    fun save(s: BroadcastSettings) {
        prefs.edit {
            putString(KEY_QUALITY, s.quality.name)
            putInt(KEY_FPS, s.fps)
            putString(KEY_CODEC, s.codec.name)
            BroadcastQuality.entries.forEach { q ->
                val custom = s.bitrates[q]
                if (custom != null) putInt(KEY_BITRATE + q.name, custom) else remove(KEY_BITRATE + q.name)
            }
        }
    }

    private companion object {
        const val PREFS = "live_broadcast"
        const val KEY_QUALITY = "quality"
        const val KEY_FPS = "fps"
        const val KEY_CODEC = "codec"
        const val KEY_BITRATE = "bitrate_"
    }
}
