package eu.threedns.meshtube.live.webrtc

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import org.webrtc.EglBase
import org.webrtc.RendererCommon
import org.webrtc.SurfaceViewRenderer

/**
 * WebRTC-Bild in Compose (SurfaceViewRenderer per AndroidView – wie PlayerSurface im Player über einer SurfaceView, die
 * Steuerung darüber bleibt Compose).
 *
 * [fill] = Fläche füllen und überstehende Ränder abschneiden (Kamera-Vorschau, bildschirmfüllend); sonst eingepasst mit
 * schwarzen Rändern (Zuschauen). Eingepasst wird über die GRÖSSE der Fläche: Der Renderer schneidet das Bild immer auf
 * das Seitenverhältnis seiner Fläche zu – passt die Fläche zum Video, bleibt nichts abgeschnitten.
 *
 * [output] ist das Zwischenstück am Track: Ein Neuaufbau der Fläche (Vollbild, Drehen, Bild-im-Bild) hängt nur den
 * Renderer um, der Track bleibt unberührt.
 */
@Composable
fun WebRtcVideo(
    eglContext: EglBase.Context,
    output: ProxyVideoSink,
    modifier: Modifier = Modifier,
    mirror: Boolean = false,
    fill: Boolean = false,
    onFirstFrame: () -> Unit = {},
    onVideoSize: (width: Int, height: Int) -> Unit = { _, _ -> },
) {
    val firstFrame by rememberUpdatedState(onFirstFrame)
    val videoSize by rememberUpdatedState(onVideoSize)
    var aspect by remember { mutableFloatStateOf(16f / 9f) }
    Box(modifier, contentAlignment = Alignment.Center) {
        AndroidView(
            factory = { context ->
                SurfaceViewRenderer(context).apply {
                    // Ereignisse kommen vom Render-Thread – auf den Haupt-Thread umleiten.
                    init(eglContext, object : RendererCommon.RendererEvents {
                        override fun onFirstFrameRendered() {
                            post { firstFrame() }
                        }

                        override fun onFrameResolutionChanged(videoWidth: Int, videoHeight: Int, rotation: Int) {
                            val rotated = rotation % 180 != 0
                            val w = if (rotated) videoHeight else videoWidth
                            val h = if (rotated) videoWidth else videoHeight
                            if (w <= 0 || h <= 0) return
                            post {
                                aspect = w.toFloat() / h
                                videoSize(w, h)
                            }
                        }
                    })
                    setEnableHardwareScaler(true)
                    setScalingType(if (fill) RendererCommon.ScalingType.SCALE_ASPECT_FILL else RendererCommon.ScalingType.SCALE_ASPECT_FIT)
                    output.target = this
                }
            },
            update = { it.setMirror(mirror) },
            onRelease = { renderer ->
                output.detach(renderer)
                renderer.release()
            },
            modifier = if (fill) Modifier.fillMaxSize() else Modifier.aspectRatio(aspect),
        )
    }
}
