package eu.threedns.meshtube.ui.studio.live

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import eu.threedns.meshtube.R
import kotlin.math.max
import kotlin.math.min

/** Ab hier gilt der Paketverlust als Störung (gestrichelte Linie) – dieselbe Schwelle wie im Web. */
private const val LOSS_WARN_PERCENT = 0.1

/**
 * Bitrate und Paketverlust im Verlauf (wie LiveHealthChart.svelte): zwei Kurven mit EIGENEN Skalen in einem Diagramm.
 * Sie gehören zusammengelesen – steigt der Verlust genau dann, wenn die Bitrate springt, ist die Leitung das Problem;
 * bleibt die Bitrate glatt und der Verlust ist trotzdem da, liegt es nicht am Durchsatz. Eigenes Canvas statt
 * AnalyticsChart: dort gibt es eine Kennzahl je Diagramm auf Tages-Buckets, hier Sekunden und zwei Achsen.
 */
@Composable
internal fun LiveHealthChart(samples: List<LiveIngestSample>, modifier: Modifier = Modifier) {
    if (samples.size < 2) {
        Text(
            stringResource(R.string.studio_live_health_collecting),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = modifier,
        )
        return
    }
    val bitrateColor = MaterialTheme.colorScheme.primary
    val lossColor = MaterialTheme.colorScheme.error
    val gridColor = MaterialTheme.colorScheme.outlineVariant
    val labelStyle = MaterialTheme.typography.labelSmall.copy(color = MaterialTheme.colorScheme.onSurfaceVariant)
    val measurer = rememberTextMeasurer()

    // Getrennte Maxima: Der Verlust liegt im Promillebereich der Bitrate – auf einer gemeinsamen Skala wäre er eine
    // Linie auf der Null. Mindestens bis zur doppelten Warnschwelle skalieren, sonst sähe ein gesunder Stream mit
    // 0,001 % aus, als schwanke er wild.
    val maxKbps = max(1.0, samples.maxOf { it.kbps })
    val maxLoss = max(LOSS_WARN_PERCENT * 2, samples.maxOf { it.lossPercent })
    val first = remember(samples.first().at) { LiveFormat.clock(samples.first().at) }
    val last = remember(samples.last().at) { LiveFormat.clock(samples.last().at) }
    val peakKbps = stringResource(R.string.studio_live_unit_kbps, LiveFormat.integer(maxKbps.toLong()))
    val peakLoss = stringResource(R.string.studio_live_unit_percent, LiveFormat.decimal(maxLoss, 2))
    val summary = stringResource(R.string.studio_live_health_chart_summary, first, last, peakKbps, peakLoss)

    Column(modifier.fillMaxWidth()) {
        Canvas(
            Modifier
                .fillMaxWidth()
                .height(150.dp)
                .semantics { contentDescription = summary },
        ) {
            val labelHeight = 16.dp.toPx()
            val top = 8.dp.toPx()
            val innerH = size.height - top - labelHeight
            val baseY = top + innerH
            val w = size.width
            fun x(i: Int): Float = i.toFloat() / (samples.size - 1) * w
            fun y(value: Double, max: Double): Float = (baseY - (min(value, max) / max) * innerH).toFloat()

            // Gitter: Null, Mitte, Oberkante.
            listOf(0f, 0.5f, 1f).forEach { f ->
                val gy = top + innerH * f
                drawLine(gridColor, Offset(0f, gy), Offset(w, gy), strokeWidth = 1.dp.toPx())
            }
            // Warnschwelle des Verlusts: macht aus einer Zahl eine Aussage.
            val warnY = y(LOSS_WARN_PERCENT, maxLoss)
            drawLine(
                lossColor.copy(alpha = 0.6f),
                Offset(0f, warnY),
                Offset(w, warnY),
                strokeWidth = 1.dp.toPx(),
                pathEffect = PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 4.dp.toPx())),
            )

            val lossLine = Path()
            val lossArea = Path().apply { moveTo(0f, baseY) }
            val kbpsLine = Path()
            samples.forEachIndexed { i, s ->
                val lx = x(i)
                val ly = y(s.lossPercent, maxLoss)
                val ky = y(s.kbps, maxKbps)
                if (i == 0) {
                    lossLine.moveTo(lx, ly)
                    kbpsLine.moveTo(lx, ky)
                } else {
                    lossLine.lineTo(lx, ly)
                    kbpsLine.lineTo(lx, ky)
                }
                lossArea.lineTo(lx, ly)
            }
            lossArea.lineTo(w, baseY)
            lossArea.close()
            val stroke = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
            drawPath(lossArea, lossColor.copy(alpha = 0.15f))
            drawPath(lossLine, lossColor, style = stroke)
            drawPath(kbpsLine, bitrateColor, style = stroke)

            // Zeitachse: erster und letzter Messpunkt.
            val firstLayout = measurer.measure(first, labelStyle)
            val lastLayout = measurer.measure(last, labelStyle)
            val labelY = size.height - firstLayout.size.height
            drawText(firstLayout, topLeft = Offset(0f, labelY))
            drawText(lastLayout, topLeft = Offset(w - lastLayout.size.width, labelY))
        }
        FlowRow(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(16.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            LegendItem(bitrateColor, stringResource(R.string.studio_live_health_legend, stringResource(R.string.studio_live_health_bitrate), peakKbps))
            LegendItem(lossColor, stringResource(R.string.studio_live_health_legend, stringResource(R.string.studio_live_health_loss), peakLoss))
        }
    }
}

@Composable
private fun LegendItem(color: Color, text: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.width(16.dp).height(3.dp).background(color, RoundedCornerShape(2.dp)))
        Spacer(Modifier.size(6.dp))
        Text(text, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
