package eu.threedns.meshtube.ui.studio.insights

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material3.ButtonGroupDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.ToggleButton
import androidx.compose.material3.ToggleButtonDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import eu.threedns.meshtube.R
import kotlin.math.roundToLong

/*
 * Bausteine, die Kanal- und Videostatistik teilen: Zeitraum-Chips, Kennzahl-Kacheln, die Karte mit dem Verlauf
 * (Aufrufe/Wiedergabezeit umschaltbar) und das Formatieren der Werte.
 */

/** Kennzahl des Verlaufsdiagramms. Beide stecken in derselben Zeitreihe; je Diagramm nur eine (eine Y-Achse). */
enum class ActivityMetric { VIEWS, WATCH_TIME }

/** Breite, ab der die Statistik nicht mehr wie eine Telefonliste aussieht (Kacheln in mehr Spalten). */
private val TILE_MIN_WIDTH = 150.dp

/**
 * „1.234 Aufrufe“ (Pluralform) – für Tooltip und Zusammenfassung. Über [LocalResources], damit die Texte einem
 * Sprachwechsel folgen; das Diagramm ruft die Funktion beim Zeichnen auf, nicht in der Komposition.
 */
@Composable
fun viewsValue(): (Double) -> String {
    val resources = LocalResources.current
    return remember(resources) {
        { v ->
            val n = v.roundToLong().coerceAtLeast(0)
            resources.getQuantityString(R.plurals.studio_insights_views_value, n.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), InsightsFormat.integer(n))
        }
    }
}

/** Wiedergabezeit in Minuten („1.234 Min.“). */
@Composable
fun minutesValue(): (Double) -> String {
    val resources = LocalResources.current
    return remember(resources) { { v -> resources.getString(R.string.studio_insights_minutes_value, InsightsFormat.integer(v.roundToLong())) } }
}

/** Anzahl Chat-Nachrichten („12 Nachrichten“). */
@Composable
fun messagesValue(): (Double) -> String {
    val resources = LocalResources.current
    return remember(resources) {
        { v ->
            val n = v.roundToLong().coerceAtLeast(0)
            resources.getQuantityString(R.plurals.studio_insights_messages_value, n.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), InsightsFormat.integer(n))
        }
    }
}

/** Eine Reihe Zeitraum-Chips (wie im Web „Zeitraum: 7 Tage · 28 Tage …“), waagerecht scrollbar auf schmalen Geräten. */
@Composable
fun RangeChips(selected: AnalyticsRangeKey, onSelect: (AnalyticsRangeKey) -> Unit, modifier: Modifier = Modifier) {
    Row(
        modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            stringResource(R.string.studio_insights_period),
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        AnalyticsRangeKey.entries.forEach { range ->
            FilterChip(
                selected = range == selected,
                onClick = { onSelect(range) },
                label = { Text(stringResource(range.label)) },
            )
        }
    }
}

/** Eine Kennzahl-Kachel. */
@Immutable
data class StatTile(val label: String, val value: String, val icon: ImageVector? = null)

/**
 * Kennzahl-Kacheln im Raster: zwei Spalten auf dem Telefon, mehr, sobald Platz ist (bis alle in eine Zeile passen).
 * Selbst gerechnet statt FlowRow, damit die Kacheln einer Zeile gleich breit sind.
 */
@Composable
fun StatGrid(tiles: List<StatTile>, modifier: Modifier = Modifier, horizontalPadding: Dp = 16.dp) {
    BoxWithConstraints(modifier.fillMaxWidth().padding(horizontal = horizontalPadding)) {
        val spacing = 8.dp
        val fit = ((maxWidth + spacing) / (TILE_MIN_WIDTH + spacing)).toInt()
        val columns = when {
            fit >= tiles.size -> tiles.size
            fit >= 3 -> if (tiles.size % 3 == 0) 3 else fit.coerceAtMost(4)
            else -> 2
        }.coerceAtLeast(1)
        Column(verticalArrangement = Arrangement.spacedBy(spacing)) {
            tiles.chunked(columns).forEach { row ->
                Row(horizontalArrangement = Arrangement.spacedBy(spacing)) {
                    row.forEach { tile -> StatTileCard(tile, Modifier.weight(1f)) }
                    repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
                }
            }
        }
    }
}

@Composable
private fun StatTileCard(tile: StatTile, modifier: Modifier = Modifier) {
    Surface(
        modifier = modifier.semantics(mergeDescendants = true) {},
        shape = RoundedCornerShape(20.dp),
        color = MaterialTheme.colorScheme.surfaceContainer,
    ) {
        Column(Modifier.padding(horizontal = 16.dp, vertical = 14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (tile.icon != null) {
                    Icon(tile.icon, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                }
                Text(
                    tile.label,
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Spacer(Modifier.height(4.dp))
            Text(
                tile.value,
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/** Platzhalter-Kacheln, solange die erste Antwort fehlt (wie die schimmernden Kacheln im Web). */
@Composable
fun StatGridPlaceholder(count: Int, modifier: Modifier = Modifier) {
    StatGrid(List(count) { StatTile("", "") }, modifier)
}

/** Karte eines Abschnitts mit Titel, optionalem Untertitel und Inhalt. */
@Composable
fun InsightsCard(
    title: String,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    icon: ImageVector? = null,
    trailing: @Composable (() -> Unit)? = null,
    contentPadding: Dp = 16.dp,
    content: @Composable ColumnScope.() -> Unit,
) {
    Surface(
        modifier = modifier.fillMaxWidth().padding(horizontal = 16.dp),
        shape = RoundedCornerShape(24.dp),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
    ) {
        Column(Modifier.padding(vertical = 16.dp)) {
            Row(Modifier.padding(horizontal = 20.dp), verticalAlignment = Alignment.CenterVertically) {
                if (icon != null) {
                    Icon(icon, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(20.dp))
                    Spacer(Modifier.width(10.dp))
                }
                Text(
                    title,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.weight(1f),
                )
                trailing?.invoke()
            }
            if (!subtitle.isNullOrBlank()) {
                Text(
                    subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 2.dp),
                )
            }
            Spacer(Modifier.height(12.dp))
            Column(Modifier.padding(horizontal = contentPadding)) { content() }
        }
    }
}

/**
 * Umschalter Aufrufe / Wiedergabezeit als verbundene Knöpfe (M3 Expressive). Rolle „Optionsfeld“, damit TalkBack
 * „ausgewählt“ statt „an/aus“ sagt – es ist eine Auswahl, kein Schalter.
 */
@Composable
fun MetricToggle(selected: ActivityMetric, onSelect: (ActivityMetric) -> Unit, modifier: Modifier = Modifier) {
    val options = listOf(
        Triple(ActivityMetric.VIEWS, R.string.studio_insights_metric_views, Icons.Outlined.Visibility),
        Triple(ActivityMetric.WATCH_TIME, R.string.studio_insights_metric_watch_time, Icons.Outlined.Schedule),
    )
    Row(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(ButtonGroupDefaults.ConnectedSpaceBetween)) {
        options.forEachIndexed { index, (metric, label, icon) ->
            ToggleButton(
                checked = selected == metric,
                onCheckedChange = { onSelect(metric) },
                modifier = Modifier.weight(1f).semantics { role = Role.RadioButton },
                shapes = when (index) {
                    0 -> ButtonGroupDefaults.connectedLeadingButtonShapes()
                    else -> ButtonGroupDefaults.connectedTrailingButtonShapes()
                },
            ) {
                Icon(icon, null, Modifier.size(ToggleButtonDefaults.IconSize))
                Spacer(Modifier.width(ToggleButtonDefaults.IconSpacing))
                Text(stringResource(label), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

/**
 * Karte „Aufrufe & Wiedergabezeit“: Untertitel mit Bucket-Größe und den Summen des gewählten Zeitraums (nicht den
 * Gesamtwerten der Kacheln), Umschalter, Diagramm. Die Summen kommen vom Server aus derselben Reihe wie das Diagramm –
 * so passen beide immer zusammen.
 */
@Composable
fun ActivityChartCard(
    activity: List<ActivityPoint>,
    range: AnalyticsRange,
    metric: ActivityMetric,
    onMetric: (ActivityMetric) -> Unit,
    modifier: Modifier = Modifier,
) {
    val bucket = range.bucketKind
    val summary = stringResource(
        R.string.studio_insights_range_summary,
        bucketLabel(bucket),
        InsightsFormat.integer(range.views),
        InsightsFormat.decimal(range.watchHours),
    )
    InsightsCard(
        title = stringResource(R.string.studio_insights_views_watch_time),
        subtitle = summary,
        modifier = modifier,
    ) {
        MetricToggle(metric, onMetric, Modifier.padding(horizontal = 4.dp))
        Spacer(Modifier.height(12.dp))
        val points = activity.map {
            ChartPoint(it.day, if (metric == ActivityMetric.VIEWS) it.views.toDouble() else it.watchSeconds / 60.0)
        }
        AnalyticsChart(
            points = points,
            bucket = bucket,
            metricLabel = stringResource(
                if (metric == ActivityMetric.VIEWS) R.string.studio_insights_metric_views else R.string.studio_insights_metric_watch_time_minutes,
            ),
            formatValue = if (metric == ActivityMetric.VIEWS) viewsValue() else minutesValue(),
            emptyText = stringResource(R.string.studio_insights_no_activity),
            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        )
    }
}

/** Kleines „Short“-Etikett neben Titeln. */
@Composable
fun ShortTag(modifier: Modifier = Modifier) {
    Text(
        stringResource(R.string.studio_insights_short_tag),
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSecondaryContainer,
        modifier = modifier
            .clip(RoundedCornerShape(50))
            .background(MaterialTheme.colorScheme.secondaryContainer)
            .padding(horizontal = 8.dp, vertical = 2.dp),
    )
}
