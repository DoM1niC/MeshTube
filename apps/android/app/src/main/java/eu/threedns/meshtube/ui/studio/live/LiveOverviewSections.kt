package eu.threedns.meshtube.ui.studio.live

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.BarChart
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.LiveTv
import androidx.compose.material.icons.outlined.MonitorHeart
import androidx.compose.material.icons.outlined.People
import androidx.compose.material.icons.outlined.PowerSettingsNew
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.Sensors
import androidx.compose.material.icons.outlined.SettingsInputAntenna
import androidx.compose.material.icons.outlined.Speed
import androidx.compose.material.icons.outlined.StopCircle
import androidx.compose.material.icons.outlined.SyncProblem
import androidx.compose.material.icons.outlined.VideoLibrary
import androidx.compose.material.icons.outlined.Videocam
import androidx.compose.material.icons.outlined.VideocamOff
import androidx.compose.material.icons.outlined.VpnKey
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material.icons.outlined.Monitor
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import coil3.compose.LocalPlatformContext
import coil3.request.CachePolicy
import coil3.request.ImageRequest
import eu.threedns.meshtube.R
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.LiveBadge
import eu.threedns.meshtube.ui.components.openBrowser
import eu.threedns.meshtube.ui.nav.Channel
import eu.threedns.meshtube.ui.nav.LiveBroadcast
import eu.threedns.meshtube.ui.nav.LiveWatch
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.StudioAnalytics
import eu.threedns.meshtube.ui.settings.ConfirmDialog
import eu.threedns.meshtube.ui.studio.videos.EditorSection
import eu.threedns.meshtube.ui.studio.videos.FieldHint
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import kotlinx.coroutines.delay

/*
 * Übersicht des Live-Dashboards: Kopf mit Status und Wegen (Live-Seite, Kanal, Statistik), Stream-Status mit
 * Vorschau und Kennzahlen, „Mit der Kamera live gehen“, Übertragungsqualität (Ingest-Messung) und Zugangsdaten.
 */

/** Standbild des laufenden Streams: Der Server erneuert es etwa alle 20 s (gleicher Takt wie im Web). */
private const val THUMB_REFRESH_MS = 20_000L

/** Kopf: Kanal, Status („Live seit …“, Zuschauer, womit gesendet wird) und die Wege nach draußen. */
@Composable
internal fun DashboardHeader(vm: LiveDashboardViewModel, stream: StudioLiveStream) {
    val nav = LocalNavigator.current
    val channel = vm.channel
    val handle = channel?.handle ?: stream.ingest.streamPath
    val name = channel?.name ?: handle
    val protocol = LiveFormat.protocol(vm.health?.protocol ?: stream.ingestProtocol)
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            ChannelAvatar(channel?.avatarUrl, name, 52.dp, live = stream.isLive)
            Spacer(Modifier.width(14.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    stream.title.ifBlank { name },
                    style = MaterialTheme.typography.titleLarge,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                val since = stream.startedAt
                val line = if (stream.isLive) {
                    listOfNotNull(
                        since?.let { stringResource(R.string.studio_live_live_since, LiveFormat.clock(it)) },
                        pluralStringResource(R.plurals.studio_live_viewers, stream.viewers.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), Format.compact(stream.viewers)),
                        protocol?.let { stringResource(R.string.studio_live_via, it) },
                    ).joinToString(" · ")
                } else {
                    "@$handle"
                }
                Text(line, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            Spacer(Modifier.width(12.dp))
            if (stream.isLive) LiveBadge() else OfflinePill()
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            FilledTonalButton(onClick = { nav.open(LiveWatch(handle)) }, shapes = ButtonDefaults.shapes()) {
                Icon(Icons.Outlined.LiveTv, null, Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text(stringResource(R.string.studio_live_to_live_page))
            }
            OutlinedButton(onClick = { nav.open(Channel(handle)) }, shapes = ButtonDefaults.shapes()) {
                Icon(Icons.Outlined.VideoLibrary, null, Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text(stringResource(R.string.studio_live_my_channel))
            }
            OutlinedButton(onClick = { nav.open(StudioAnalytics(vm.channelId)) }, shapes = ButtonDefaults.shapes()) {
                Icon(Icons.Outlined.BarChart, null, Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text(stringResource(R.string.studio_live_statistics))
            }
        }
    }
}

@Composable
private fun OfflinePill() {
    Surface(shape = RoundedCornerShape(4.dp), color = MaterialTheme.colorScheme.surfaceContainerHighest) {
        Text(
            stringResource(R.string.studio_live_offline),
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.Bold,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
        )
    }
}

/** Stream-Status: Vorschau (Standbild des laufenden Streams) und die Kennzahlen als Kacheln. */
@Composable
internal fun StatusSection(vm: LiveDashboardViewModel, stream: StudioLiveStream, visible: Boolean) {
    var confirmEnd by remember { mutableStateOf(false) }
    EditorSection(stringResource(R.string.studio_live_status), icon = Icons.Outlined.Sensors) {
        // Sender kurz weg: Der Server wartet (Gnadenfrist) – sagen, warum kein neues Bild kommt.
        if (stream.isLive && stream.reconnecting) {
            NoticeCard(stringResource(R.string.studio_live_reconnecting), icon = Icons.Outlined.SyncProblem)
        }
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            if (maxWidth >= 560.dp) {
                Row(horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.CenterVertically) {
                    LivePreview(vm.channelId, stream.isLive, visible, Modifier.weight(2f))
                    StatTiles(vm, stream, visible, Modifier.weight(3f))
                }
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    LivePreview(vm.channelId, stream.isLive, visible, Modifier.fillMaxWidth())
                    StatTiles(vm, stream, visible, Modifier.fillMaxWidth())
                }
            }
        }
        // Gilt für jeden Sender (auch OBS): beendet sofort, ohne die Wartezeit auf ein Wiederverbinden.
        if (stream.isLive) {
            OutlinedButton(
                onClick = { confirmEnd = true },
                enabled = !vm.ending,
                shapes = ButtonDefaults.shapes(),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error),
            ) {
                if (vm.ending) LoadingIndicator(Modifier.size(18.dp)) else Icon(Icons.Outlined.StopCircle, null, Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text(stringResource(R.string.studio_live_end_stream))
            }
        }
    }
    if (confirmEnd) {
        ConfirmDialog(
            title = stringResource(R.string.studio_live_end_title),
            text = stringResource(R.string.studio_live_end_text),
            confirm = stringResource(R.string.studio_live_end_stream),
            onConfirm = vm::endStream,
            onDismiss = { confirmEnd = false },
            icon = Icons.Outlined.StopCircle,
        )
    }
}

/**
 * Vorschau: Standbild des laufenden Streams (vom Server alle ~20 s erneuert), sonst ein Symbol. Das neue Bild lädt
 * UNTER dem alten fertig und ersetzt es erst dann – ein Neuladen ließe die Fläche sonst jedes Mal kurz leer blinken.
 */
@Composable
private fun LivePreview(channelId: String, live: Boolean, visible: Boolean, modifier: Modifier) {
    val container = LocalContainer.current
    val base = remember(channelId, container.apiClient.instanceUrl) { container.apiClient.resolve("/media/live/$channelId/thumb.webp") }
    var stamp by remember { mutableLongStateOf(0L) }
    var shown by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(live, visible) {
        if (!live) shown = null
        if (!live || !visible) return@LaunchedEffect
        while (true) {
            stamp = System.currentTimeMillis()
            delay(THUMB_REFRESH_MS)
        }
    }
    val next = if (live && stamp > 0 && base != null) "$base?t=$stamp" else null
    Box(
        modifier
            .aspectRatio(16f / 9f)
            .clip(RoundedCornerShape(16.dp))
            .background(MaterialTheme.colorScheme.surfaceContainerHighest),
        contentAlignment = Alignment.Center,
    ) {
        shown?.let { AsyncImage(liveThumbRequest(it), null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize()) }
        if (next != null && next != shown) {
            AsyncImage(liveThumbRequest(next), null, contentScale = ContentScale.Crop, onSuccess = { shown = next }, modifier = Modifier.fillMaxSize())
        }
        if (shown == null) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(
                    if (live) Icons.Outlined.Sensors else Icons.Outlined.VideocamOff,
                    null,
                    Modifier.size(40.dp),
                    tint = if (live) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (live) {
                    Text(stringResource(R.string.studio_live_preview_pending), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        } else {
            // Auf dem Bild: Video-Kontext, deshalb die festen Overlay-Farben statt der Theme-Töne.
            val colors = MeshTubeTheme.colors
            Text(
                stringResource(R.string.studio_live_preview_snapshot),
                style = MaterialTheme.typography.labelSmall,
                color = colors.onVideo,
                modifier = Modifier
                    .align(Alignment.BottomStart)
                    .padding(8.dp)
                    .background(colors.scrim, RoundedCornerShape(6.dp))
                    .padding(horizontal = 6.dp, vertical = 2.dp),
            )
        }
    }
}

/**
 * Standbild ohne Platten-Zwischenspeicher: Alle 20 s käme eine neue Adresse dazu, und der Bild-Cache füllte sich mit
 * Aufnahmen, die niemand wieder ansieht. Im Arbeitsspeicher bleibt das letzte – darauf baut das Überblenden.
 */
@Composable
private fun liveThumbRequest(url: String): ImageRequest {
    val context = LocalPlatformContext.current
    return remember(url, context) { ImageRequest.Builder(context).data(url).diskCachePolicy(CachePolicy.DISABLED).build() }
}

/** Sechs Kacheln: Status, Zuschauer, Laufzeit, Auflösung, Bitrate, Übertragungsweg. */
@Composable
private fun StatTiles(vm: LiveDashboardViewModel, stream: StudioLiveStream, visible: Boolean, modifier: Modifier) {
    val live = stream.isLive
    val stats = vm.stats
    val dash = stringResource(R.string.studio_live_none)
    val resolution = stats?.let { s -> if (live && s.width != null && s.height != null) LiveFormat.resolution(s.width, s.height, s.fps) else null } ?: dash
    val bitrate = vm.ingestKbps?.takeIf { live }?.let { stringResource(R.string.studio_live_unit_mbps, LiveFormat.decimal(it / 1000, 1)) } ?: dash
    val protocol = if (live) LiveFormat.protocol(vm.health?.protocol ?: stream.ingestProtocol) ?: dash else dash
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            StatTile(Icons.Outlined.PowerSettingsNew, stringResource(R.string.studio_live_tile_status), Modifier.weight(1f)) {
                val interrupted = live && stream.reconnecting
                Text(
                    stringResource(
                        when {
                            interrupted -> R.string.studio_live_status_reconnecting
                            live -> R.string.studio_live_live
                            else -> R.string.studio_live_offline
                        },
                    ),
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                    color = when {
                        interrupted -> MaterialTheme.colorScheme.error
                        live -> MeshTubeTheme.colors.live
                        else -> MaterialTheme.colorScheme.onSurfaceVariant
                    },
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            StatTile(Icons.Outlined.People, stringResource(R.string.studio_live_tile_viewers), Modifier.weight(1f)) {
                TileValue(if (live) Format.compact(stream.viewers) else dash)
            }
            StatTile(Icons.Outlined.Schedule, stringResource(R.string.studio_live_tile_uptime), Modifier.weight(1f)) {
                UptimeValue(stream.startedAt.takeIf { live }, ticking = live && visible, fallback = dash)
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            StatTile(Icons.Outlined.Monitor, stringResource(R.string.studio_live_tile_resolution), Modifier.weight(1f)) { TileValue(resolution) }
            StatTile(Icons.Outlined.Speed, stringResource(R.string.studio_live_tile_bitrate), Modifier.weight(1f)) { TileValue(bitrate) }
            StatTile(Icons.Outlined.SettingsInputAntenna, stringResource(R.string.studio_live_tile_ingest), Modifier.weight(1f)) { TileValue(protocol) }
        }
    }
}

@Composable
private fun StatTile(icon: ImageVector, label: String, modifier: Modifier, value: @Composable () -> Unit) {
    Surface(shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = modifier) {
        Column(
            Modifier.padding(horizontal = 8.dp, vertical = 10.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(icon, null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.primary)
                Spacer(Modifier.width(4.dp))
                Text(
                    label,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            value()
        }
    }
}

@Composable
private fun TileValue(text: String) {
    Text(
        text,
        style = MaterialTheme.typography.titleMedium,
        fontWeight = FontWeight.Bold,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        textAlign = TextAlign.Center,
    )
}

/** Laufzeit sekundengenau – tickt nur, solange live und sichtbar (eigene kleine Neuzeichnung statt der ganzen Seite). */
@Composable
private fun UptimeValue(since: Long?, ticking: Boolean, fallback: String) {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(since, ticking) {
        if (since == null || !ticking) return@LaunchedEffect
        while (true) {
            now = System.currentTimeMillis()
            delay(1_000)
        }
    }
    TileValue(if (since == null) fallback else LiveFormat.uptime((now - since) / 1000))
}

/**
 * „Mit der Kamera live gehen“: öffnet das Senden vom Gerät (WHIP). Nur angeboten, wenn das Gerät eine Kamera hat und
 * kein Fernseher ist (entscheidet der Aufrufer); gesperrt ohne Freischaltung oder ohne WHIP-Adresse der Instanz.
 */
@Composable
internal fun GoLiveSection(vm: LiveDashboardViewModel, stream: StudioLiveStream) {
    val nav = LocalNavigator.current
    val whip = stream.ingest.whipUrl.isNotBlank()
    EditorSection(stringResource(R.string.studio_live_go_live_title), icon = Icons.Outlined.Videocam, hint = stringResource(R.string.studio_live_go_live_hint)) {
        Button(
            onClick = { nav.open(LiveBroadcast(vm.channelId)) },
            enabled = stream.canStream && whip,
            shapes = ButtonDefaults.shapes(),
            modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp),
        ) {
            Icon(Icons.Outlined.Videocam, null)
            Spacer(Modifier.width(10.dp))
            Text(stringResource(R.string.studio_live_go_live_camera), style = MaterialTheme.typography.titleMedium)
        }
        when {
            !whip -> FieldHint(stringResource(R.string.studio_live_no_whip), color = MaterialTheme.colorScheme.error)
            // MediaMTX nimmt standardmäßig den NEUEN Sender – eine laufende Übertragung (OBS) bräche sonst ohne Warnung ab.
            stream.isLive -> FieldHint(stringResource(R.string.studio_live_go_live_busy))
        }
        FieldHint(stringResource(R.string.studio_live_prefer_obs))
    }
}

/**
 * Übertragungsqualität: was auf dem WEG zum Server ankommt. Befunde zuerst – wer hier landet, sucht nach einem Problem.
 * Beim Senden per WHIP meldet der Encoder keine Verluste (UDP blockiert nie); sichtbar sind sie nur hier.
 */
@Composable
internal fun HealthSection(vm: LiveDashboardViewModel) {
    val health = vm.health
    EditorSection(stringResource(R.string.studio_live_health_title), icon = Icons.Outlined.MonitorHeart, hint = stringResource(R.string.studio_live_health_hint)) {
        if (health == null || !health.online) {
            Text(stringResource(R.string.studio_live_health_offline), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        } else {
            health.warnings.forEach { warning ->
                val text = warningText(warning) ?: return@forEach
                NoticeCard(text, icon = Icons.Outlined.WarningAmber, critical = warning == "packet-loss-critical" || warning == "no-video")
            }
            LiveHealthChart(health.samples)
            val unknown = stringResource(R.string.studio_live_health_unknown)
            val lossBad = health.lossPercent >= 0.1
            val metrics = listOf(
                Metric(stringResource(R.string.studio_live_health_protocol), LiveFormat.protocol(health.protocol, long = true) ?: unknown),
                Metric(stringResource(R.string.studio_live_health_bitrate), stringResource(R.string.studio_live_unit_kbps, LiveFormat.integer(health.kbps.toLong()))),
                Metric(
                    stringResource(R.string.studio_live_health_loss),
                    stringResource(R.string.studio_live_unit_percent, LiveFormat.decimal(health.lossPercent, 2)),
                    bad = lossBad,
                ),
                Metric(
                    stringResource(R.string.studio_live_health_resolution),
                    if (health.width != null && health.height != null) "${health.width}×${health.height}" else unknown,
                ),
                Metric(stringResource(R.string.studio_live_health_codecs), health.codecs.joinToString(", ").ifBlank { stringResource(R.string.studio_live_none) }),
                Metric(stringResource(R.string.studio_live_health_jitter), stringResource(R.string.studio_live_unit_ms, LiveFormat.decimal(health.jitterMs, 1))),
            )
            MetricGrid(metrics)
            if (health.encoder.isNotBlank()) {
                Column {
                    Text(stringResource(R.string.studio_live_health_encoder), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(health.encoder, style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

/** Befund → was er für den Streamer bedeutet (die Schwellen kennt der Server). */
@Composable
private fun warningText(warning: String): String? = when (warning) {
    "packet-loss" -> stringResource(R.string.studio_live_warn_packet_loss)
    "packet-loss-critical" -> stringResource(R.string.studio_live_warn_packet_loss_critical)
    "jitter" -> stringResource(R.string.studio_live_warn_jitter)
    "no-video" -> stringResource(R.string.studio_live_warn_no_video)
    "bitstream-unreadable" -> stringResource(R.string.studio_live_warn_bitstream)
    else -> null
}

/** Eine Kennzahl; [bad] färbt den Wert als Störung. (Bewusst ohne Color-Feld: Lint stürzt an Wertklassen in Konstruktor-Eigenschaften ab.) */
private class Metric(val label: String, val value: String, val bad: Boolean = false)

/** Kennzahlen in zwei bzw. (breit) drei Spalten. */
@Composable
private fun MetricGrid(metrics: List<Metric>) {
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val columns = if (maxWidth >= 480.dp) 3 else 2
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            metrics.chunked(columns).forEach { row ->
                Row(Modifier.fillMaxWidth()) {
                    row.forEach { metric ->
                        Column(Modifier.weight(1f)) {
                            Text(metric.label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Text(
                                metric.value,
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = FontWeight.Medium,
                                color = if (metric.bad) MaterialTheme.colorScheme.error else Color.Unspecified,
                            )
                        }
                    }
                    repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
                }
            }
        }
    }
}

/**
 * Zugangsdaten für OBS & Co.: Reiter je Protokoll (nur, was die Instanz konfiguriert hat), Adresse und Schlüssel zum
 * Kopieren, darunter „Neuen Schlüssel erzeugen“. Den Klartext-Key gibt es nur direkt nach dem Erzeugen – danach steht
 * dort ein Platzhalter, und Kopieren ist aus (ein kopierter Platzhalter in OBS sähe aus wie ein kaputter Server).
 */
@Composable
internal fun CredentialsSection(vm: LiveDashboardViewModel, stream: StudioLiveStream) {
    val context = LocalContext.current
    val ingest = stream.ingest
    val key = vm.freshKey
    val placeholder = stringResource(R.string.studio_live_key_placeholder)
    var confirmRotate by remember { mutableStateOf(false) }
    // Protokolle als Fachbegriff, nicht übersetzt.
    val protocols = buildList {
        if (ingest.rtmpUrl.isNotBlank()) add("rtmp" to "RTMP")
        if (ingest.whipUrl.isNotBlank()) add("whip" to "WHIP")
        if (ingest.moqUrl.isNotBlank()) add("moq" to "MoQ")
    }
    var selected by rememberSaveable { mutableStateOf("rtmp") }
    val current = protocols.firstOrNull { it.first == selected }?.first ?: protocols.firstOrNull()?.first
    val serverLabel = stringResource(R.string.studio_live_server_url)

    EditorSection(stringResource(R.string.studio_live_credentials), icon = Icons.Outlined.VpnKey) {
        if (protocols.size > 1) {
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                protocols.forEachIndexed { i, (id, label) ->
                    SegmentedButton(
                        selected = current == id,
                        onClick = { selected = id },
                        shape = SegmentedButtonDefaults.itemShape(i, protocols.size),
                    ) { Text(label, maxLines = 1) }
                }
            }
        }
        when (current) {
            null -> FieldHint(stringResource(R.string.studio_live_no_ingest))
            "rtmp" -> {
                FieldHint(stringResource(R.string.studio_live_rtmp_desc))
                CopyRow(serverLabel, ingest.rtmpUrl)
                val cred = "${ingest.streamPath}?pass="
                CopyRow(
                    stringResource(R.string.studio_live_rtmp_cred),
                    cred + (key ?: placeholder),
                    secret = key != null,
                    copyable = key != null,
                    masked = { cred + "•".repeat(12) },
                )
                FieldHint(stringResource(R.string.studio_live_obs_hint))
            }
            "whip" -> {
                FieldHint(stringResource(R.string.studio_live_whip_desc))
                CopyRow(serverLabel, ingest.whipUrl)
                CopyRow(stringResource(R.string.studio_live_whip_cred), key ?: placeholder, secret = key != null, copyable = key != null)
                FieldHint(stringResource(R.string.studio_live_whip_hint))
            }
            "moq" -> {
                FieldHint(stringResource(R.string.studio_live_moq_desc))
                CopyRow(serverLabel, ingest.moqUrl)
                OutlinedButton(onClick = { openBrowser(context, ingest.moqUrl) }, shapes = ButtonDefaults.shapes()) {
                    Icon(Icons.AutoMirrored.Outlined.OpenInNew, null, Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(stringResource(R.string.common_open_in_browser))
                }
                FieldHint(stringResource(R.string.studio_live_moq_hint))
            }
        }
        when {
            key != null -> FieldHint(stringResource(R.string.studio_live_key_once), color = MaterialTheme.colorScheme.tertiary)
            stream.hasKey -> FieldHint(stringResource(R.string.studio_live_key_set))
            else -> FieldHint(stringResource(R.string.studio_live_key_none))
        }
        Button(
            onClick = { if (stream.hasKey) confirmRotate = true else vm.generateKey() },
            enabled = !vm.keyBusy,
            shapes = ButtonDefaults.shapes(),
        ) {
            if (vm.keyBusy) {
                LoadingIndicator(Modifier.size(20.dp), color = MaterialTheme.colorScheme.onPrimary)
            } else {
                Icon(Icons.Outlined.Key, null, Modifier.size(18.dp))
            }
            Spacer(Modifier.width(8.dp))
            Text(stringResource(R.string.studio_live_key_generate))
        }
    }

    if (confirmRotate) {
        ConfirmDialog(
            title = stringResource(R.string.studio_live_key_regen_title),
            text = stringResource(R.string.studio_live_key_regen_text),
            confirm = stringResource(R.string.studio_live_key_regen_confirm),
            onConfirm = vm::generateKey,
            onDismiss = { confirmRotate = false },
            icon = Icons.Outlined.Key,
        )
    }
}
