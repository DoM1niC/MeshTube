package eu.threedns.meshtube.player

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.Chapter
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import kotlin.math.roundToInt

/**
 * Zeitleiste wie bei YouTube: gespielt (Akzent), gepuffert (hell), Rest (durchscheinend), Kapitel als kleine Lücken.
 * Antippen springt, Ziehen zeigt die Zielzeit (mit Kapitel) und springt beim Loslassen. [onScrub] meldet das Ziehen
 * (die Steuerung bleibt dann sichtbar), null = losgelassen.
 */
@Composable
fun SeekBar(
    positionMs: Long,
    bufferedMs: Long,
    durationMs: Long,
    onSeek: (Long) -> Unit,
    modifier: Modifier = Modifier,
    chapters: List<Chapter> = emptyList(),
    showThumb: Boolean = true,
    onScrub: (Long?) -> Unit = {},
) {
    val colors = MeshTubeTheme.colors
    val played = MaterialTheme.colorScheme.primary
    var scrubFraction by remember { mutableStateOf<Float?>(null) }
    var widthPx by remember { mutableIntStateOf(0) }
    val seek by rememberUpdatedState(onSeek)
    val scrub by rememberUpdatedState(onScrub)
    val duration by rememberUpdatedState(durationMs)
    val fraction = scrubFraction ?: if (durationMs > 0) (positionMs.toFloat() / durationMs).coerceIn(0f, 1f) else 0f
    val buffered = if (durationMs > 0) (bufferedMs.toFloat() / durationMs).coerceIn(0f, 1f) else 0f
    val trackHeight by animateDpAsState(if (scrubFraction != null) 6.dp else 3.dp, label = "track")
    val thumbRadius by animateDpAsState(if (scrubFraction != null) 9.dp else if (showThumb) 6.dp else 0.dp, label = "thumb")
    val density = LocalDensity.current
    val description = stringResource(R.string.player_progress)
    val state = stringResource(R.string.player_time, Format.position(positionMs), Format.position(durationMs))

    BoxWithConstraints(modifier.fillMaxWidth()) {
        // Vorschau beim Ziehen: Zielzeit und Kapitel über dem Daumen.
        val target = scrubFraction
        if (target != null && durationMs > 0) {
            val ms = (target * durationMs).toLong()
            val chapter = chapterAt(chapters, ms / 1000.0)
            val bubbleWidth = 140.dp
            val x = with(density) { (target * constraints.maxWidth - bubbleWidth.toPx() / 2).coerceIn(0f, (constraints.maxWidth - bubbleWidth.toPx()).coerceAtLeast(0f)) }
            Surface(
                color = colors.scrim,
                contentColor = colors.onVideo,
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .offset { IntOffset(x.roundToInt(), -with(density) { 44.dp.roundToPx() }) }
                    .widthIn(max = bubbleWidth),
            ) {
                Text(
                    if (chapter != null) "${Format.position(ms)} · ${chapter.title}" else Format.position(ms),
                    style = MaterialTheme.typography.labelLarge,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                )
            }
        }
        Box(
            Modifier
                .fillMaxWidth()
                .height(28.dp)
                .onSizeChanged { widthPx = it.width }
                .semantics {
                    contentDescription = description
                    stateDescription = state
                    progressBarRangeInfo = ProgressBarRangeInfo(fraction, 0f..1f)
                    setProgress { value ->
                        if (duration > 0) seek((value.coerceIn(0f, 1f) * duration).toLong())
                        true
                    }
                }
                .pointerInput(Unit) {
                    detectTapGestures { offset ->
                        if (duration > 0 && widthPx > 0) seek(((offset.x / widthPx).coerceIn(0f, 1f) * duration).toLong())
                    }
                }
                .pointerInput(Unit) {
                    detectHorizontalDragGestures(
                        onDragStart = { offset ->
                            if (widthPx > 0) scrubFraction = (offset.x / widthPx).coerceIn(0f, 1f)
                            scrubFraction?.let { scrub((it * duration).toLong()) }
                        },
                        onDragEnd = {
                            scrubFraction?.let { if (duration > 0) seek((it * duration).toLong()) }
                            scrubFraction = null
                            scrub(null)
                        },
                        onDragCancel = {
                            scrubFraction = null
                            scrub(null)
                        },
                    ) { change, _ ->
                        change.consume()
                        if (widthPx > 0) {
                            scrubFraction = (change.position.x / widthPx).coerceIn(0f, 1f)
                            scrubFraction?.let { scrub((it * duration).toLong()) }
                        }
                    }
                },
            contentAlignment = Alignment.Center,
        ) {
            Canvas(Modifier.fillMaxWidth().height(20.dp)) {
                val h = trackHeight.toPx()
                val y = size.height / 2 - h / 2
                val radius = CornerRadius(h / 2, h / 2)
                // Kapitelgrenzen als Lücken (nur, wenn es mindestens zwei Kapitel gibt).
                val gaps = if (chapters.size >= 2 && durationMs > 0) {
                    chapters.drop(1).map { (it.start * 1000 / durationMs).toFloat().coerceIn(0f, 1f) * size.width }
                } else {
                    emptyList()
                }
                val gap = 2.dp.toPx()
                fun segment(from: Float, to: Float, color: Color) {
                    if (to <= from) return
                    var start = from
                    for (g in gaps) {
                        if (g <= start || g >= to) continue
                        drawRoundRect(color, Offset(start, y), Size(g - gap / 2 - start, h), radius)
                        start = g + gap / 2
                    }
                    if (to > start) drawRoundRect(color, Offset(start, y), Size(to - start, h), radius)
                }
                segment(0f, size.width, colors.onVideo.copy(alpha = 0.3f))
                segment(0f, buffered * size.width, colors.onVideo.copy(alpha = 0.55f))
                segment(0f, fraction * size.width, played)
                val r = thumbRadius.toPx()
                if (r > 0f) drawCircle(played, r, Offset(fraction * size.width, size.height / 2))
            }
        }
    }
}

/** Das Kapitel, in dem [seconds] liegt (Kapitel nach Start sortiert). */
fun chapterAt(chapters: List<Chapter>, seconds: Double): Chapter? = chapters.lastOrNull { it.start <= seconds }
