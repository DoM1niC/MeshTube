package eu.threedns.meshtube.live.webrtc

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Matrix
import android.graphics.Rect
import android.graphics.SurfaceTexture
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.hardware.camera2.params.OutputConfiguration
import android.hardware.camera2.params.SessionConfiguration
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.Handler
import android.util.Range
import android.util.Size
import android.view.Display
import android.view.Surface
import eu.threedns.meshtube.util.bestEffort
import org.webrtc.CameraEnumerationAndroid
import org.webrtc.CameraEnumerationAndroid.CaptureFormat.FramerateRange
import org.webrtc.CapturerObserver
import org.webrtc.SurfaceTextureHelper
import org.webrtc.TextureBufferImpl
import org.webrtc.VideoCapturer
import org.webrtc.VideoFrame
import org.webrtc.VideoSink
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Eine Kamera (Camera2-ID), wie sie die App zum Senden nutzt. [base] = Vergrößerung gegenüber der Hauptkamera derselben
 * Seite (0,5 = Weitwinkel, 3 = Tele); [zoomMin]..[zoomMax] = was die Kamera selbst kann – mit [ratioZoom] über
 * `CONTROL_ZOOM_RATIO` (ab Android 11, bei Mehrfachkameras samt Wechsel der Linse), sonst als Bildausschnitt.
 */
internal data class CameraLens(
    val id: String,
    val front: Boolean,
    val base: Float,
    val zoomMin: Float,
    val zoomMax: Float,
    val ratioZoom: Boolean,
    val sensorOrientation: Int,
    val activeArray: Rect?,
    val sizes: List<Size>,
    /** Belichtungs-Bildraten wie bei WebRTC in Tausendsteln (30 fps = 30000). */
    val fpsRanges: List<FramerateRange>,
    /** Faktor von den Einheiten des Geräts zu Tausendsteln (1000; bei alten Geräten, die Tausendstel melden, 1). */
    private val fpsUnit: Int,
    private val minFrameNs: Map<Size, Long>,
    val ois: Boolean,
    val previewStabilization: Boolean,
    val continuousVideoFocus: Boolean,
    /** Brennweite je Sensorbreite – nur zum Vergleichen der Linsen einer Seite. */
    val magnification: Float?,
) {
    private fun maxFps(size: Size): Double = minFrameNs[size]?.takeIf { it > 0 }?.let { 1e9 / it } ?: 30.0

    private fun covers(size: Size, width: Int, height: Int): Boolean =
        max(size.width, size.height) >= width && min(size.width, size.height) >= height

    /**
     * Kameragröße für das Ziel: nur Größen, die [fps] schaffen, bevorzugt im selben Seitenverhältnis, davon die
     * nächstliegende (wie `getClosestSupportedSize` bei WebRTC).
     */
    fun sizeFor(width: Int, height: Int, fps: Int): Size {
        val usable = sizes.filter { maxFps(it) >= fps - 0.5 }.ifEmpty { sizes }
        val aspect = width.toFloat() / height
        val pool = usable.filter { abs(it.width.toFloat() / it.height - aspect) < 0.02f }.ifEmpty { usable }
        return pool.minByOrNull { abs(it.width - width) + abs(it.height - height) } ?: Size(width, height)
    }

    /** Liefert die Kamera [width]×[height] mit [fps] Bildern/s? */
    fun supports(width: Int, height: Int, fps: Int): Boolean =
        sizes.any { covers(it, width, height) && maxFps(it) >= fps - 0.5 } && fpsRanges.any { it.max >= fps * 1000 }

    /**
     * Wählbare Bildraten für eine Auflösung: nur solche, für die die Belichtung eine Spanne mit genau dieser
     * Obergrenze kennt – sonst liefe die Kamera schneller und der Encoder müsste Bilder auslassen (ruckelt).
     */
    fun frameRates(width: Int, height: Int): List<Int> =
        FRAME_RATES.filter { f -> fpsRanges.any { it.max == f * 1000 } && sizes.any { covers(it, width, height) && maxFps(it) >= f - 0.5 } }

    /**
     * Belichtungsspanne für [fps] – dieselbe Wahl wie bei WebRTC (lieber feste Rate, im Dunkeln nicht unter 8 fps),
     * zurück in den Einheiten, die das Gerät meldet.
     */
    fun fpsRange(fps: Int): Range<Int> {
        val best = CameraEnumerationAndroid.getClosestSupportedFramerateRange(fpsRanges, fps)
        return Range(best.min / fpsUnit, best.max / fpsUnit)
    }

    companion object {
        /** Wählbare Bildraten; 15 für schwache Leitungen, 24/25 für Film-Optik, 50/60 für Bewegung. */
        val FRAME_RATES = listOf(15, 24, 25, 30, 50, 60)
    }
}

/** Alle Kameras einer Seite (vorn bzw. hinten) als EIN Zoombereich – wie in der Kamera-App des Systems. */
internal class CameraSide(val front: Boolean, val lenses: List<CameraLens>) {
    val primary: CameraLens get() = lenses.first { it.base == 1f }
    val zoomMin: Float = lenses.minOf { it.base * it.zoomMin }
    val zoomMax: Float = min(MAX_ZOOM, lenses.maxOf { it.base * it.zoomMax })

    /** Kann man hier überhaupt zoomen? */
    val canZoom: Boolean get() = zoomMax - zoomMin > 0.05f

    /** Stufen zum Antippen: Weitwinkel (falls da), 1×, Tele-Linsen, 2×, 5×, 10× – so weit die Kamera reicht. */
    val presets: List<Float> = buildList {
        if (zoomMin < 0.95f) add(zoomMin)
        lenses.forEach { add(it.base) }
        addAll(listOf(1f, 2f, 5f, 10f))
    }.filter { it >= zoomMin - 0.01f && it <= zoomMax + 0.01f }
        .distinctBy { (it * 10).roundToInt() }
        .sorted()
        .take(5)

    /** Die Linse für einen Zoom: die stärkste, die ihn noch erreicht (0,6× → Weitwinkel, 3× → Tele). */
    fun lensFor(zoom: Float): CameraLens =
        lenses.filter { it.base * it.zoomMin <= zoom * 1.001f }.maxByOrNull { it.base } ?: lenses.minBy { it.base }

    private companion object {
        const val MAX_ZOOM = 20f
    }
}

/** Welche Kameras das Gerät hat – einmal beim Anlegen gelesen. */
internal object CameraCatalog {
    fun load(context: Context): List<CameraSide> {
        val manager = context.getSystemService(CameraManager::class.java) ?: return emptyList()
        val ids = runCatching { manager.cameraIdList.toList() }.getOrDefault(emptyList())
        val lenses = ids.mapNotNull { id -> runCatching { describe(manager, id) }.getOrNull() }
        // Vorn zuerst: Live gehen beginnt wie bisher mit der Frontkamera.
        val sides = lenses.groupBy { it.front }.map { (front, list) -> side(front, list) }.sortedByDescending { it.front }
        // Eine Zeile fürs Log: Welche Linsen und welchen Zoom die App auf diesem Gerät sieht (Fehlersuche an echten Geräten).
        sides.forEach { side ->
            android.util.Log.i(
                WebRtcEngine.TAG,
                (if (side.front) "Kamera vorn: " else "Kamera hinten: ") +
                    side.lenses.joinToString { "${it.id} (${it.base}×, ${it.zoomMin}–${it.zoomMax}${if (it.ratioZoom) " ratio" else " crop"})" } +
                    " → Stufen ${side.presets}",
            )
        }
        return sides
    }

    /**
     * Eine Seite: Kann eine Kamera per Zoomfaktor unter 1× (logische Mehrfachkamera, ab Android 11), deckt sie alle
     * Linsen ab und wird allein genommen – die Linse wechselt dann das System. Sonst die erste als Hauptkamera und die
     * übrigen (Weitwinkel, Tele) als eigene Stufen, verglichen über Brennweite je Sensorbreite.
     */
    private fun side(front: Boolean, list: List<CameraLens>): CameraSide {
        val primary = list.firstOrNull { it.zoomMin < 0.99f } ?: list.first()
        if (primary.zoomMin < 0.99f) return CameraSide(front, listOf(primary.copy(base = 1f)))
        val ref = primary.magnification
        val others = if (ref == null) {
            emptyList()
        } else {
            list.filter { it !== primary }
                .mapNotNull { lens -> lens.magnification?.let { lens.copy(base = ((it / ref) * 10).roundToInt() / 10f) } }
                .filter { it.base in 0.3f..10f && abs(it.base - 1f) > 0.15f }
                .distinctBy { it.base }
        }
        return CameraSide(front, listOf(primary.copy(base = 1f)) + others)
    }

    private fun describe(manager: CameraManager, id: String): CameraLens? {
        val c = manager.getCameraCharacteristics(id)
        val caps = c[CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES] ?: intArrayOf()
        // Tiefen- und reine Messkameras liefern kein normales Bild.
        if (CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES_BACKWARD_COMPATIBLE !in caps) return null
        val map = c[CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP] ?: return null
        val sizes = map.getOutputSizes(SurfaceTexture::class.java)?.toList().orEmpty()
        if (sizes.isEmpty()) return null
        val ranges = c[CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES].orEmpty()
        // Manche (alte) Geräte melden Tausendstel – WebRTC rechnet durchweg in Tausendsteln.
        val factor = if ((ranges.firstOrNull()?.upper ?: 0) < 1000) 1000 else 1
        val fpsRanges = ranges.map { FramerateRange(it.lower * factor, it.upper * factor) }
        val ratioRange = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) c[CameraCharacteristics.CONTROL_ZOOM_RATIO_RANGE] else null
        val maxDigital = c[CameraCharacteristics.SCALER_AVAILABLE_MAX_DIGITAL_ZOOM] ?: 1f
        val stabilization = c[CameraCharacteristics.CONTROL_AVAILABLE_VIDEO_STABILIZATION_MODES] ?: intArrayOf()
        val focal = c[CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS]?.minOrNull()
        val sensor = c[CameraCharacteristics.SENSOR_INFO_PHYSICAL_SIZE]
        return CameraLens(
            id = id,
            front = c[CameraCharacteristics.LENS_FACING] == CameraCharacteristics.LENS_FACING_FRONT,
            base = 1f,
            zoomMin = ratioRange?.lower ?: 1f,
            zoomMax = ratioRange?.upper ?: maxDigital,
            ratioZoom = ratioRange != null,
            sensorOrientation = c[CameraCharacteristics.SENSOR_ORIENTATION] ?: 0,
            activeArray = c[CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE],
            sizes = sizes,
            fpsRanges = fpsRanges,
            fpsUnit = factor,
            minFrameNs = sizes.associateWith { runCatching { map.getOutputMinFrameDuration(SurfaceTexture::class.java, it) }.getOrDefault(0L) },
            ois = c[CameraCharacteristics.LENS_INFO_AVAILABLE_OPTICAL_STABILIZATION]?.contains(CaptureRequest.LENS_OPTICAL_STABILIZATION_MODE_ON) == true,
            previewStabilization = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE_PREVIEW_STABILIZATION in stabilization,
            continuousVideoFocus = c[CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES]?.contains(CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_VIDEO) == true,
            magnification = if (focal != null && sensor != null && focal > 0f && sensor.width > 0f) focal / sensor.width else null,
        )
    }
}

/**
 * Kamera fürs Senden über Camera2 – an Stelle von WebRTCs Camera2Capturer, der nur EINE Kamera-ID mit festem
 * Ausschnitt kennt: Damit gab es je Seite genau eine Zoomstufe, kein Weitwinkel, kein Tele, kein Pinch. Hier zoomt
 * [setZoom] über die ganze Seite ([CameraSide]): per `CONTROL_ZOOM_RATIO` (das System wechselt die Linse selbst) bzw.
 * per Wechsel der Kamera-ID auf Geräten, die Weitwinkel/Tele nur als eigene Kamera zeigen.
 *
 * Die Bilder laufen wie bei WebRTC als Textur durch den [SurfaceTextureHelper]; Drehung und Spiegelung, die das System
 * der Textur mitgibt, werden zurückgenommen und als Frame-Drehung gemeldet (wie Camera2Session). Zusätzlich gehen sie
 * DIREKT an [preview]: Hinge die Vorschau an der Videoquelle, stufte sie jede Anpassung des Encoders mit herunter
 * (WebRTC verkleinert die Quelle für ALLE Abnehmer) – die Vorschau sprang bei jeder Stufe sichtbar.
 *
 * Alles Kamera-Seitige läuft auf dem Thread des Helpers (wie bei WebRTC); öffentliche Aufrufe stellen sich dort an.
 */
internal class ZoomCamera(
    context: Context,
    private val preview: VideoSink,
    private val listener: Listener,
) : VideoCapturer {
    interface Listener {
        /** Kamera liefert Bilder (nach Start, Wechsel der Seite oder Linse). Kamera-Thread. */
        fun onStarted(side: CameraSide, zoom: Float)

        /** Tatsächlich eingestellter Zoom. Kamera-Thread. */
        fun onZoom(zoom: Float)

        /** Kamera ließ sich nicht öffnen oder wurde getrennt (andere App, System). Kamera-Thread. */
        fun onError(message: String)
    }

    private data class Format(val width: Int, val height: Int, val fps: Int)

    private val appContext = context.applicationContext
    private val manager = appContext.getSystemService(CameraManager::class.java)
    private val display: Display? = appContext.getSystemService(DisplayManager::class.java)?.getDisplay(Display.DEFAULT_DISPLAY)

    /** Seiten des Geräts (vorn zuerst). */
    val sides: List<CameraSide> = CameraCatalog.load(appContext)

    /** Seite beim Start. */
    val initialSide: CameraSide? = sides.firstOrNull()

    private lateinit var helper: SurfaceTextureHelper
    private lateinit var observer: CapturerObserver
    private val handler: Handler get() = helper.handler
    private val executor = Executor { handler.post(it) }

    // ---- nur auf dem Kamera-Thread
    private var side: CameraSide? = initialSide
    private var zoom = 1f
    private var format = Format(1280, 720, 30)
    private var running = false
    private var generation = 0
    private var device: CameraDevice? = null
    private var session: CameraCaptureSession? = null
    private var request: CaptureRequest.Builder? = null
    private var surface: Surface? = null
    private var size: Size? = null

    /** Linse des offenen Geräts. */
    private var lens: CameraLens? = null
    private var listening = false
    private var started = false

    // Pinch liefert viele Werte je Sekunde – nur den jeweils letzten an die Kamera geben.
    private val zoomQueued = AtomicBoolean(false)

    @Volatile
    private var pendingZoom = 1f

    override fun initialize(surfaceTextureHelper: SurfaceTextureHelper, applicationContext: Context, capturerObserver: CapturerObserver) {
        helper = surfaceTextureHelper
        observer = capturerObserver
    }

    private fun post(block: () -> Unit) {
        bestEffort { handler.post(block) }
    }

    override fun startCapture(width: Int, height: Int, framerate: Int) = post {
        format = Format(width, height, framerate)
        if (running) return@post
        running = true
        open()
    }

    /** Ohne zu blockieren: Die Kamera schließt auf ihrem Thread (das Schließen dauert auf manchen Geräten spürbar). */
    override fun stopCapture() = post { stopNow() }

    override fun changeCaptureFormat(width: Int, height: Int, framerate: Int) = post {
        val next = Format(width, height, framerate)
        if (next == format) return@post
        format = next
        if (!running) return@post
        val l = lens
        val b = request
        val s = session
        // Nur die Bildrate anders und die Größe passt weiter: im laufenden Betrieb umstellen, ohne Neustart.
        if (l != null && b != null && s != null && l.sizeFor(width, height, framerate) == size) {
            b.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, l.fpsRange(framerate))
            bestEffort { s.setRepeatingRequest(b.build(), null, handler) }
        } else {
            reopen()
        }
    }

    /** Endgültig: wartet, bis die Kamera zu ist (danach darf der Helper weg). */
    override fun dispose() {
        if (!::helper.isInitialized) return
        if (Thread.currentThread() == handler.looper.thread) {
            stopNow()
            return
        }
        val done = CountDownLatch(1)
        val posted = runCatching {
            handler.post {
                stopNow()
                done.countDown()
            }
        }.getOrDefault(false)
        if (posted) done.await(DISPOSE_WAIT_MS, TimeUnit.MILLISECONDS)
    }

    override fun isScreencast(): Boolean = false

    /** Vorn ↔ hinten; der Zoom beginnt dort wieder bei 1×. */
    fun selectSide(front: Boolean) = post {
        val next = sides.firstOrNull { it.front == front } ?: return@post
        if (next === side) return@post
        side = next
        zoom = 1f
        if (running) reopen()
    }

    /** Zoom über die ganze Seite (0,5 … 10×), eingegrenzt auf das, was sie kann. */
    fun setZoom(value: Float) {
        pendingZoom = value
        if (zoomQueued.compareAndSet(false, true)) {
            post {
                zoomQueued.set(false)
                applyZoom(pendingZoom)
            }
        }
    }

    /** Nach einem Fehler (Kamera von anderer App belegt, getrennt) neu öffnen. */
    fun restart() = post { if (running) reopen() }

    // ---------------------------------------------------------------- Kamera-Thread

    private fun stopNow() {
        running = false
        close()
        if (listening) {
            helper.stopListening()
            listening = false
        }
        if (started) {
            started = false
            observer.onCapturerStopped()
        }
    }

    private fun reopen() {
        close()
        open()
    }

    @SuppressLint("MissingPermission") // Der Publisher entsteht erst nach der Kamera-Erlaubnis.
    private fun open() {
        val s = side ?: return listener.onError("no camera")
        val target = s.lensFor(zoom)
        val gen = ++generation
        lens = target
        try {
            manager.openCamera(target.id, deviceCallback(gen), handler)
        } catch (e: Exception) {
            // Kamera gesperrt (Richtlinie), Erlaubnis entzogen, ID verschwunden …
            listener.onError(e.message ?: "openCamera")
        }
    }

    private fun close() {
        generation++
        request = null
        session?.let { bestEffort { it.close() } }
        session = null
        surface?.release()
        surface = null
        device?.let { bestEffort { it.close() } }
        device = null
    }

    private fun deviceCallback(gen: Int) = object : CameraDevice.StateCallback() {
        override fun onOpened(camera: CameraDevice) {
            if (gen != generation || !running) {
                camera.close()
                return
            }
            device = camera
            createSession(camera, gen)
        }

        override fun onDisconnected(camera: CameraDevice) {
            camera.close()
            if (gen != generation) return
            close()
            listener.onError("disconnected")
        }

        override fun onError(camera: CameraDevice, error: Int) {
            camera.close()
            if (gen != generation) return
            close()
            listener.onError("camera error $error")
        }
    }

    private fun createSession(camera: CameraDevice, gen: Int) {
        val l = lens ?: return
        val target = l.sizeFor(format.width, format.height, format.fps)
        size = target
        helper.setTextureSize(target.width, target.height)
        val out = Surface(helper.surfaceTexture)
        surface = out
        val callback = object : CameraCaptureSession.StateCallback() {
            override fun onConfigured(s: CameraCaptureSession) {
                if (gen != generation) {
                    bestEffort { s.close() }
                    return
                }
                session = s
                try {
                    val b = camera.createCaptureRequest(CameraDevice.TEMPLATE_RECORD)
                    b.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, l.fpsRange(format.fps))
                    b.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON)
                    b.set(CaptureRequest.CONTROL_AE_LOCK, false)
                    stabilize(b, l)
                    if (l.continuousVideoFocus) b.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_VIDEO)
                    setZoomOn(b, l, zoom)
                    b.addTarget(out)
                    request = b
                    s.setRepeatingRequest(b.build(), null, handler)
                } catch (e: Exception) {
                    listener.onError(e.message ?: "capture request")
                    return
                }
                if (!listening) {
                    helper.startListening(::onFrame)
                    listening = true
                }
                if (!started) {
                    started = true
                    observer.onCapturerStarted(true)
                }
                side?.let { listener.onStarted(it, zoom) }
            }

            override fun onConfigureFailed(s: CameraCaptureSession) {
                bestEffort { s.close() }
                if (gen == generation) listener.onError("configure")
            }
        }
        try {
            camera.createCaptureSession(
                SessionConfiguration(SessionConfiguration.SESSION_REGULAR, listOf(OutputConfiguration(out)), executor, callback),
            )
        } catch (e: Exception) {
            listener.onError(e.message ?: "createCaptureSession")
        }
    }

    /**
     * Bildstabilisierung: optisch, wo die Linse es kann (kein Beschnitt, keine Verzögerung). Elektronisch NUR als
     * Vorschau-Stabilisierung (ab Android 13) – die klassische Video-Stabilisierung ist für Aufnahme-Ströme gedacht
     * und ließ das Texturbild auf manchen Geräten (Pixel) in Sprüngen nachziehen.
     */
    private fun stabilize(b: CaptureRequest.Builder, l: CameraLens) {
        if (l.ois) b.set(CaptureRequest.LENS_OPTICAL_STABILIZATION_MODE, CaptureRequest.LENS_OPTICAL_STABILIZATION_MODE_ON)
        val mode = if (l.previewStabilization && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE_PREVIEW_STABILIZATION
        } else {
            CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE_OFF
        }
        b.set(CaptureRequest.CONTROL_VIDEO_STABILIZATION_MODE, mode)
    }

    private fun applyZoom(value: Float) {
        val s = side ?: return
        val clamped = value.coerceIn(s.zoomMin, s.zoomMax)
        zoom = clamped
        val target = s.lensFor(clamped)
        if (running && target.id != lens?.id) {
            // Andere Linse (Gerät ohne Mehrfachkamera-Zoom): neu öffnen, der Zoom gilt dann ab dem ersten Bild.
            reopen()
            return
        }
        val b = request
        val sess = session
        val l = lens
        if (b != null && sess != null && l != null) {
            setZoomOn(b, l, clamped)
            bestEffort { sess.setRepeatingRequest(b.build(), null, handler) }
        }
        listener.onZoom(clamped)
    }

    private fun setZoomOn(b: CaptureRequest.Builder, l: CameraLens, value: Float) {
        val local = (value / l.base).coerceIn(l.zoomMin, l.zoomMax)
        if (l.ratioZoom && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            b.set(CaptureRequest.CONTROL_ZOOM_RATIO, local)
        } else {
            // Ausschnitt in Koordinaten des aktiven Sensorbereichs ((0, 0) = dessen linke obere Ecke).
            val area = l.activeArray ?: return
            val w = (area.width() / local).roundToInt()
            val h = (area.height() / local).roundToInt()
            val left = (area.width() - w) / 2
            val top = (area.height() - h) / 2
            b.set(CaptureRequest.SCALER_CROP_REGION, Rect(left, top, left + w, top + h))
        }
    }

    /**
     * Bild aus der Textur: Spiegelung (Frontkamera) und Sensor-Drehung, die das System der Textur mitgibt, zurücknehmen
     * und die Drehung stattdessen am Frame melden – genau wie Camera2Session in WebRTC.
     */
    private fun onFrame(frame: VideoFrame) {
        val l = lens ?: return
        if (session == null) return
        val buffer = frame.buffer as? TextureBufferImpl ?: return
        val matrix = Matrix().apply {
            preTranslate(0.5f, 0.5f)
            if (l.front) preScale(-1f, 1f)
            preRotate(-l.sensorOrientation.toFloat())
            preTranslate(-0.5f, -0.5f)
        }
        val out = VideoFrame(buffer.applyTransformMatrix(matrix, buffer.width, buffer.height), rotation(l), frame.timestampNs)
        observer.onFrameCaptured(out)
        preview.onFrame(out)
        out.release()
    }

    private fun rotation(l: CameraLens): Int {
        var device = when (display?.rotation) {
            Surface.ROTATION_90 -> 90
            Surface.ROTATION_180 -> 180
            Surface.ROTATION_270 -> 270
            else -> 0
        }
        if (!l.front) device = 360 - device
        return (l.sensorOrientation + device) % 360
    }

    private companion object {
        const val DISPOSE_WAIT_MS = 3_000L
    }
}
