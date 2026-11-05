package eu.threedns.meshtube.player

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import coil3.SingletonImageLoader
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import coil3.size.Size as CoilSize
import coil3.toBitmap
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.Chapter
import eu.threedns.meshtube.data.api.Storyboard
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
    /** Vorschaubilder beim Spulen (URL schon aufgelöst) – die Blase zeigt dann die Kachel der Zielzeit. */
    storyboard: Storyboard? = null,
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

    // Bildstreifen einmal laden (erst, wenn es einen gibt – nicht beim bloßen Abspielen ohne Ziehen).
    val sprite = rememberStoryboardSprite(storyboard?.url, active = scrubFraction != null)

    BoxWithConstraints(modifier.fillMaxWidth()) {
        // Vorschau beim Ziehen: Vorschaubild (falls vorhanden), Zielzeit und Kapitel über dem Daumen.
        val target = scrubFraction
        if (target != null && durationMs > 0) {
            val ms = (target * durationMs).toLong()
            val chapter = chapterAt(chapters, ms / 1000.0)
            val tile = storyboard?.takeIf { sprite != null }
            val tileSize = tile?.let { storyboardTileSize(it) }
            val bubbleWidth = tileSize?.width?.let { maxOf(it + 8.dp, 140.dp) } ?: 140.dp
            val maxWidth = constraints.maxWidth
            val gap = with(density) { 8.dp.roundToPx() }
            Surface(
                color = colors.scrim,
                contentColor = colors.onVideo,
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .widthIn(max = bubbleWidth)
                    // Über die Leiste legen – mit der echten Höhe (mit Vorschaubild ist sie größer) und am Rand eingefangen.
                    // Größe 0 nach außen: Die Blase schwebt nur darüber. Meldete sie ihre Höhe, wüchse die Leiste mit, und
                    // die unten ausgerichtete Steuerung schöbe Zeit und Leiste beim Ziehen in die Bildmitte.
                    .layout { measurable, constraints ->
                        val placeable = measurable.measure(constraints)
                        val x = (target * maxWidth - placeable.width / 2f).roundToInt().coerceIn(0, (maxWidth - placeable.width).coerceAtLeast(0))
                        layout(0, 0) { placeable.place(x, -placeable.height - gap + 12.dp.roundToPx()) }
                    },
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    if (tile != null && tileSize != null && sprite != null) {
                        StoryboardTile(sprite, tile, ms, Modifier.padding(top = 4.dp).size(tileSize).clip(RoundedCornerShape(6.dp)))
                    }
                    Text(
                        if (chapter != null) "${Format.position(ms)} · ${chapter.title}" else Format.position(ms),
                        style = MaterialTheme.typography.labelLarge,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    )
                }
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

/** Anzeigegröße einer Kachel: 144 dp breit, Hochkant-Kacheln höchstens 120 dp hoch. */
private fun storyboardTileSize(sb: Storyboard): DpSize {
    val width = 144f
    val height = width * sb.tileHeight / sb.tileWidth
    val scale = if (height > 120f) 120f / height else 1f
    return DpSize((width * scale).dp, (height * scale).dp)
}

/**
 * Bildstreifen über Coil (mit dessen Zwischenspeicher) – in Originalgröße, sonst stimmten die Kachel-Koordinaten
 * nicht. Geladen wird erst beim ersten Ziehen ([active]); danach bleibt er für diese Adresse.
 */
@Composable
private fun rememberStoryboardSprite(url: String?, active: Boolean): ImageBitmap? {
    val context = LocalContext.current
    var wanted by remember(url) { mutableStateOf(false) }
    LaunchedEffect(active, url) { if (active && url != null) wanted = true }
    val sprite by produceState<ImageBitmap?>(null, url, wanted) {
        if (url == null || !wanted) return@produceState
        val request = ImageRequest.Builder(context).data(url).size(CoilSize.ORIGINAL).build()
        val result = SingletonImageLoader.get(context).execute(request)
        value = (result as? SuccessResult)?.image?.toBitmap()?.asImageBitmap()
    }
    return sprite
}

/**
 * Ausschnitt der Kachel für [ms] aus dem Bildstreifen zeichnen. Kachel i zeigt das Bild bei i·Intervall (so tastet ffmpegs
 * fps-Filter ab) – die nächstgelegene ist die gerundete, passend zur ebenfalls gerundeten Zeit darunter.
 */
@Composable
private fun StoryboardTile(sprite: ImageBitmap, sb: Storyboard, ms: Long, modifier: Modifier) {
    val index = ((ms / 1000.0) / sb.intervalSeconds).roundToInt().coerceIn(0, sb.count - 1)
    // Maße der Kachel im geladenen Bild (falls ein Proxy/Cache es doch verkleinert hat: anteilig umrechnen)
    val tileW = sprite.width / sb.columns
    val tileH = sprite.height / sb.rows
    Canvas(modifier) {
        drawImage(
            sprite,
            srcOffset = IntOffset((index % sb.columns) * tileW, (index / sb.columns) * tileH),
            srcSize = IntSize(tileW, tileH),
            dstSize = IntSize(size.width.roundToInt(), size.height.roundToInt()),
        )
    }
}
