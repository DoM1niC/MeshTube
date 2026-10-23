package eu.threedns.meshtube.ui.studio.insights

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.border
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import eu.threedns.meshtube.R
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.util.Strings
import java.text.NumberFormat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.TimeZone
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.roundToLong
import android.text.format.DateFormat as AndroidDateFormat

/*
 * Verlaufsdiagramm der Studio-Statistik ohne Chart-Bibliothek – das Gegenstück zu AnalyticsChart.svelte im Web, aber
 * mit dem, was ein Telefon braucht: Antippen/Ziehen zeigt den Wert eines Punkts, das Steuerkreuz wandert über die
 * Punkte (Fernseher), TalkBack bekommt eine Zusammenfassung statt einer stummen Grafik. Eine Kennzahl je Diagramm
 * (nie zwei Y-Achsen); welche, schaltet der Bildschirm um.
 */

/** Ein Punkt: [time] = Beginn des Buckets (UTC-Mitternacht, wie der Server zählt), [value] = Wert in der Einheit der Kennzahl. */
@Immutable
data class ChartPoint(val time: Long, val value: Double)

/** Zahlen und Datumsangaben der Auswertung in der Sprache der App. */
internal object InsightsFormat {
    private fun locale() = Strings.locale.value

    // Die Buckets beginnen um Mitternacht UTC. In der Ortszeit formatiert, rutschte westlich von Greenwich jeder Tag
    // auf den Vortag („Mo“ wäre „So“) – deshalb wird ausdrücklich in UTC formatiert.
    private val utc: TimeZone = TimeZone.getTimeZone("UTC")

    private fun pattern(skeleton: String): SimpleDateFormat =
        SimpleDateFormat(AndroidDateFormat.getBestDateTimePattern(locale(), skeleton), locale()).apply { timeZone = utc }

    /** Kurz für die Achse: „12. Okt.“ bzw. bei Monaten „Okt. 25“ (sonst wären Juli 2025 und Juli 2026 gleich). */
    fun axisDate(time: Long, bucket: AnalyticsBucket): String =
        pattern(if (bucket == AnalyticsBucket.MONTH) "MMMyy" else "dMMM").format(Date(time))

    /** Ausführlich für den Wert eines Punkts: „Mo., 12. Okt. 2026“, „Woche ab 12. Okt. 2026“, „Oktober 2026“. */
    fun longDate(time: Long, bucket: AnalyticsBucket): String = when (bucket) {
        AnalyticsBucket.DAY -> pattern("EEEdMMMyyyy").format(Date(time))
        AnalyticsBucket.WEEK -> Strings.get(R.string.studio_insights_week_of, pattern("dMMMyyyy").format(Date(time)))
        AnalyticsBucket.MONTH -> pattern("MMMMyyyy").format(Date(time))
    }

    /** Datum ohne Wochentag („12. Okt. 2026“) – Zeitraum in Zusammenfassungen. */
    fun date(time: Long): String = pattern("dMMMyyyy").format(Date(time))

    /** Ganze Zahl mit Tausendertrennung („1.234“). */
    fun integer(n: Long): String = NumberFormat.getIntegerInstance(locale()).format(n)

    /** Kommazahl mit höchstens einer Stelle („12,5“). */
    fun decimal(d: Double): String =
        NumberFormat.getNumberInstance(locale()).apply { maximumFractionDigits = 1 }.format(d)

    /** Anteil als Prozent ohne Nachkommastellen („42 %“). */
    fun percent(fraction: Double): String =
        NumberFormat.getPercentInstance(locale()).apply { maximumFractionDigits = 0 }.format(fraction)
}

/**
 * Achsenschritte zu runden Werten (0 / 5 / 10 / 15 statt 0 / 4,25 / 8,5 …): etwa [targetSteps] Abschnitte, Schritt
 * aus 1-2-5 × Zehnerpotenz, nie kleiner als 1 – alle Kennzahlen sind ganze Zahlen (Aufrufe, Minuten, Nachrichten).
 */
internal fun niceTicks(max: Double, targetSteps: Int = 4): List<Double> {
    if (max <= 0.0) return listOf(0.0, 1.0)
    val raw = max / targetSteps
    val magnitude = 10.0.pow(floor(log10(raw)))
    val residual = raw / magnitude
    val nice = when {
        residual <= 1.0 -> 1.0
        residual <= 2.0 -> 2.0
        residual <= 5.0 -> 5.0
        else -> 10.0
    } * magnitude
    val step = max(1.0, nice)
    val top = ceil(max / step) * step
    val count = (top / step).roundToInt()
    return (0..count).map { it * step }
}

/**
 * Bezeichnung des Buckets: „Pro Tag“ am Satzanfang (Untertitel), [inSentence] = „pro Tag“ mitten im Satz
 * (Beschreibung für TalkBack).
 */
@Composable
fun bucketLabel(bucket: AnalyticsBucket, inSentence: Boolean = false): String = stringResource(
    when (bucket) {
        AnalyticsBucket.DAY -> if (inSentence) R.string.studio_insights_bucket_day else R.string.studio_insights_per_day
        AnalyticsBucket.WEEK -> if (inSentence) R.string.studio_insights_bucket_week else R.string.studio_insights_per_week
        AnalyticsBucket.MONTH -> if (inSentence) R.string.studio_insights_bucket_month else R.string.studio_insights_per_month
    },
)

/**
 * Flächendiagramm einer Zeitreihe.
 *
 * [metricLabel] benennt die Kennzahl für TalkBack („Aufrufe“), [formatValue] macht aus einem Wert den angezeigten
 * Text („1.234 Aufrufe“). Leere Zeiträume (keine Punkte oder nur Nullen) zeigen [emptyText] statt einer flachen Linie
 * – eine Nulllinie sähe aus wie ein Ladefehler. [containerColor] = Fläche dahinter (für den Ring um den markierten Punkt).
 */
@Composable
fun AnalyticsChart(
    points: List<ChartPoint>,
    bucket: AnalyticsBucket,
    metricLabel: String,
    formatValue: (Double) -> String,
    emptyText: String,
    modifier: Modifier = Modifier,
    height: Dp = 220.dp,
    containerColor: Color = MaterialTheme.colorScheme.surfaceContainerLow,
) {
    if (points.isEmpty() || points.all { it.value <= 0.0 }) {
        Box(modifier.fillMaxWidth().height(height), contentAlignment = Alignment.Center) {
            Text(
                emptyText,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(horizontal = 24.dp),
            )
        }
        return
    }

    val colors = MaterialTheme.colorScheme
    val typography = MaterialTheme.typography
    val density = LocalDensity.current
    val haptics = LocalHapticFeedback.current
    val measurer = rememberTextMeasurer()
    val axisStyle = typography.labelSmall.copy(color = colors.onSurfaceVariant)
    val tipDateStyle = typography.labelMedium.copy(color = colors.inverseOnSurface)
    val tipValueStyle = typography.titleSmall.copy(color = colors.inverseOnSurface, fontWeight = FontWeight.SemiBold)

    // Neue Daten (anderer Zeitraum, andere Kennzahl) heben die Markierung auf – der Index zeigte sonst auf einen
    // anderen Tag als vorher.
    var selected by remember(points) { mutableStateOf<Int?>(null) }
    val interaction = remember { MutableInteractionSource() }
    val focused by interaction.collectIsFocusedAsState()

    val maxValue = points.maxOf { it.value }
    val ticks = remember(maxValue) { niceTicks(maxValue) }
    val yTop = ticks.last()
    val tickLayouts = remember(ticks, axisStyle, measurer) {
        ticks.map { measurer.measure(Format.compact(it.roundToLong()), axisStyle) }
    }

    // Geometrie in px – auch außerhalb des Zeichnens gebraucht (Antippen → Index).
    val axisGap = with(density) { 8.dp.toPx() }
    val edgeInset = with(density) { 8.dp.toPx() }
    val plotLeft = tickLayouts.maxOf { it.size.width } + axisGap + edgeInset
    fun plotRight(width: Float) = width - edgeInset
    fun xAt(i: Int, width: Float): Float =
        if (points.size == 1) (plotLeft + plotRight(width)) / 2f
        else plotLeft + i * (plotRight(width) - plotLeft) / (points.size - 1)
    fun indexAt(x: Float, width: Float): Int =
        if (points.size == 1) 0
        else (((x - plotLeft) / (plotRight(width) - plotLeft)) * (points.size - 1)).roundToInt().coerceIn(0, points.lastIndex)

    fun select(i: Int?) {
        if (i != selected && i != null) haptics.performHapticFeedback(HapticFeedbackType.SegmentFrequentTick)
        selected = i
    }

    fun move(delta: Int): Boolean {
        val current = selected ?: return run { select(if (delta < 0) points.lastIndex else 0); true }
        val next = current + delta
        if (next !in points.indices) return false
        select(next)
        return true
    }

    // TalkBack: was das Diagramm zeigt, als Satz – plus Aktionen, um Punkt für Punkt vorzulesen.
    val maxIndex = points.indices.maxBy { points[it].value }
    val summary = stringResource(
        R.string.studio_insights_chart_summary,
        metricLabel,
        bucketLabel(bucket, inSentence = true),
        InsightsFormat.date(points.first().time),
        InsightsFormat.date(points.last().time),
        formatValue(points.sumOf { it.value }),
        formatValue(points[maxIndex].value),
        InsightsFormat.longDate(points[maxIndex].time, bucket),
    )
    val prevLabel = stringResource(R.string.studio_insights_chart_prev)
    val nextLabel = stringResource(R.string.studio_insights_chart_next)
    val selectedText = selected?.let { "${InsightsFormat.longDate(points[it].time, bucket)}: ${formatValue(points[it].value)}" }

    Canvas(
        modifier
            .fillMaxWidth()
            .height(height)
            .border(2.dp, if (focused) colors.primary else Color.Transparent, RoundedCornerShape(12.dp))
            .semantics {
                contentDescription = summary
                if (selectedText != null) stateDescription = selectedText
                customActions = listOf(
                    CustomAccessibilityAction(prevLabel) { move(-1) },
                    CustomAccessibilityAction(nextLabel) { move(1) },
                )
            }
            .pointerInput(points, plotLeft) {
                detectTapGestures { offset ->
                    val i = indexAt(offset.x, size.width.toFloat())
                    select(if (i == selected) null else i)
                }
            }
            .pointerInput(points, plotLeft) {
                detectHorizontalDragGestures(
                    onDragStart = { offset -> select(indexAt(offset.x, size.width.toFloat())) },
                ) { change, _ ->
                    change.consume()
                    select(indexAt(change.position.x, size.width.toFloat()))
                }
            }
            // Fernseher/Tastatur: ←/→ wandern über die Punkte; am Rand geht der Fokus normal weiter.
            .onFocusChanged { if (it.isFocused && selected == null) selected = points.lastIndex }
            .onKeyEvent { event ->
                if (event.type != KeyEventType.KeyDown) return@onKeyEvent false
                when (event.key) {
                    Key.DirectionLeft -> move(-1)
                    Key.DirectionRight -> move(1)
                    else -> false
                }
            }
            .focusable(interactionSource = interaction),
    ) {
        val width = size.width
        val top = 10.dp.toPx()
        val sampleLabel = measurer.measure(InsightsFormat.axisDate(points.last().time, bucket), axisStyle)
        val bottom = size.height - sampleLabel.size.height - 8.dp.toPx()
        val plotHeight = bottom - top
        fun yAt(v: Double): Float = bottom - (v / yTop * plotHeight).toFloat()

        // Hilfslinien + Y-Beschriftung: Haarlinien, zurückhaltend – laut ist nur die Kurve.
        ticks.forEachIndexed { n, tick ->
            val y = yAt(tick)
            drawLine(colors.outlineVariant, Offset(plotLeft - edgeInset / 2, y), Offset(width, y), strokeWidth = 1.dp.toPx())
            val label = tickLayouts[n]
            drawText(label, topLeft = Offset(plotLeft - axisGap - edgeInset - label.size.width, y - label.size.height / 2f))
        }

        // Fläche (zarter Verlauf) und Linie.
        val line = Path()
        points.forEachIndexed { i, p ->
            val x = xAt(i, width)
            val y = yAt(p.value)
            if (i == 0) line.moveTo(x, y) else line.lineTo(x, y)
        }
        if (points.size > 1) {
            val area = Path().apply {
                addPath(line)
                lineTo(xAt(points.lastIndex, width), bottom)
                lineTo(xAt(0, width), bottom)
                close()
            }
            drawPath(
                area,
                Brush.verticalGradient(listOf(colors.primary.copy(alpha = 0.22f), colors.primary.copy(alpha = 0.02f)), startY = top, endY = bottom),
            )
            drawPath(line, colors.primary, style = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
        }
        // Endpunkt: zeigt, wo „heute“ liegt (bei einem einzigen Punkt ist er die ganze Reihe).
        val lastX = xAt(points.lastIndex, width)
        val lastY = yAt(points.last().value)
        drawCircle(containerColor, radius = 5.dp.toPx(), center = Offset(lastX, lastY))
        drawCircle(colors.primary, radius = 3.dp.toPx(), center = Offset(lastX, lastY))

        // X-Beschriftung: so viele Daten, wie nebeneinander passen, gleichmäßig verteilt, erstes und letztes immer.
        val gap = 16.dp.toPx()
        val fit = ((plotRight(width) - plotLeft + gap) / (sampleLabel.size.width + gap)).toInt()
        val labelCount = fit.coerceIn(if (points.size > 1) 2 else 1, max(1, points.size))
        val labelIndices = if (labelCount <= 1) {
            listOf(points.lastIndex)
        } else {
            (0 until labelCount).map { k -> (k * (points.size - 1).toFloat() / (labelCount - 1)).roundToInt() }.distinct()
        }
        labelIndices.forEach { i ->
            val layout = measurer.measure(InsightsFormat.axisDate(points[i].time, bucket), axisStyle)
            val minX = plotLeft - edgeInset
            val x = (xAt(i, width) - layout.size.width / 2f).coerceIn(minX, max(minX, width - layout.size.width))
            drawText(layout, topLeft = Offset(x, bottom + 6.dp.toPx()))
        }

        // Markierter Punkt: Fadenkreuz, Punkt mit Ring in der Flächenfarbe und Wert in einer Sprechblase.
        val sel = selected
        if (sel != null && sel in points.indices) {
            val x = xAt(sel, width)
            val y = yAt(points[sel].value)
            drawLine(colors.outline, Offset(x, top), Offset(x, bottom), strokeWidth = 1.dp.toPx())
            drawCircle(containerColor, radius = 7.dp.toPx(), center = Offset(x, y))
            drawCircle(colors.primary, radius = 5.dp.toPx(), center = Offset(x, y))

            val dateLayout = measurer.measure(InsightsFormat.longDate(points[sel].time, bucket), tipDateStyle)
            val valueLayout = measurer.measure(formatValue(points[sel].value), tipValueStyle)
            val padH = 12.dp.toPx()
            val padV = 8.dp.toPx()
            val bubble = Size(
                max(dateLayout.size.width, valueLayout.size.width) + padH * 2,
                (dateLayout.size.height + valueLayout.size.height) + padV * 2 + 2.dp.toPx(),
            )
            val distance = 14.dp.toPx()
            val bx = (x - bubble.width / 2f).coerceIn(0f, max(0f, width - bubble.width))
            // Über dem Punkt, sonst darunter – der Finger liegt meist unten auf dem Diagramm.
            val above = y - distance - bubble.height
            val by = if (above >= 0f) above else (y + distance).coerceAtMost(size.height - bubble.height)
            drawRoundRect(colors.inverseSurface, topLeft = Offset(bx, by), size = bubble, cornerRadius = CornerRadius(12.dp.toPx()))
            drawText(dateLayout, topLeft = Offset(bx + padH, by + padV))
            drawText(valueLayout, topLeft = Offset(bx + padH, by + padV + dateLayout.size.height + 2.dp.toPx()))
        }
    }
}
