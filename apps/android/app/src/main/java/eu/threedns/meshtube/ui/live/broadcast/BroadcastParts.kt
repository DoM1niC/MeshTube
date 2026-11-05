package eu.threedns.meshtube.ui.live.broadcast

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.Chat
import androidx.compose.material.icons.outlined.Cameraswitch
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.MicOff
import androidx.compose.material.icons.outlined.Sensors
import androidx.compose.material.icons.outlined.SignalCellularAlt
import androidx.compose.material.icons.outlined.SignalCellularAlt1Bar
import androidx.compose.material.icons.outlined.SignalCellularAlt2Bar
import androidx.compose.material.icons.outlined.SpeakerNotesOff
import androidx.compose.material.icons.outlined.Stop
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material.icons.outlined.Videocam
import androidx.compose.material.icons.outlined.VideocamOff
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import eu.threedns.meshtube.R
import eu.threedns.meshtube.live.webrtc.BroadcastCodec
import eu.threedns.meshtube.live.webrtc.BroadcastQuality
import eu.threedns.meshtube.live.webrtc.BroadcastSettings
import eu.threedns.meshtube.live.webrtc.LinkQuality
import eu.threedns.meshtube.live.webrtc.PublishState
import eu.threedns.meshtube.live.webrtc.PublishStats
import eu.threedns.meshtube.live.webrtc.WebRtcException
import eu.threedns.meshtube.live.webrtc.WebRtcVideo
import eu.threedns.meshtube.live.webrtc.WhipPublisher
import eu.threedns.meshtube.live.webrtc.ZoomInfo
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.ValueSlider
import eu.threedns.meshtube.ui.components.rememberFullSheetState
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import kotlinx.coroutines.delay
import java.text.NumberFormat
import kotlin.math.roundToInt

/** Kamera-Vorschau bildschirmfüllend (Frontkamera gespiegelt), darüber „Kamera aus“ bzw. „Kamera nicht verfügbar“. */
@Composable
internal fun BroadcastPreview(publisher: WhipPublisher) {
    val colors = MeshTubeTheme.colors
    val front by publisher.frontCamera.collectAsStateWithLifecycle()
    val cameraOff by publisher.cameraOff.collectAsStateWithLifecycle()
    val cameraError by publisher.cameraError.collectAsStateWithLifecycle()
    val zoomInfo by publisher.zoomInfo.collectAsStateWithLifecycle()
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        WebRtcVideo(publisher.eglContext, publisher.preview, Modifier.fillMaxSize(), mirror = front, fill = true)
        // Zwei Finger zoomen (über alle Linsen der Seite). Eigene Fläche über dem Bild: Die Bildfläche selbst ist eine
        // Android-View und gibt Gesten nicht verlässlich weiter.
        if (zoomInfo != null) {
            Box(
                Modifier.matchParentSize().pointerInput(publisher) {
                    detectTransformGestures { _, _, zoom, _ -> if (zoom != 1f) publisher.zoomBy(zoom) }
                },
            )
        }
        when {
            cameraOff -> Box(Modifier.fillMaxSize().background(Color.Black), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Icon(Icons.Outlined.VideocamOff, null, tint = colors.onVideoVariant, modifier = Modifier.size(48.dp))
                    Text(
                        stringResource(R.string.live_broadcast_camera_is_off),
                        color = colors.onVideoVariant,
                        style = MaterialTheme.typography.bodyMedium,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.padding(horizontal = 32.dp),
                    )
                }
            }
            cameraError != null -> Box(Modifier.fillMaxSize().background(colors.scrim), contentAlignment = Alignment.Center) {
                Column(
                    Modifier.padding(32.dp).widthIn(max = 420.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Icon(Icons.Outlined.WarningAmber, null, tint = Color.White, modifier = Modifier.size(40.dp))
                    Text(
                        stringResource(R.string.live_broadcast_camera_unavailable),
                        color = Color.White,
                        style = MaterialTheme.typography.bodyMedium,
                        textAlign = TextAlign.Center,
                    )
                    Button(onClick = publisher::resumeCamera, shapes = ButtonDefaults.shapes()) { Text(stringResource(R.string.common_retry)) }
                }
            }
        }
    }
}

/**
 * Kopf über der Vorschau: Zurück, Titel + Kanal, Stream-Einstellungen; darunter Status (LIVE mit Laufzeit),
 * Zuschauer und Verbindungsqualität (antippen = Statistik) sowie Hinweise (kein H.264, schwache Leitung).
 */
@Composable
internal fun BroadcastTopBar(
    title: String,
    channelName: String,
    publisher: WhipPublisher,
    viewers: Long,
    onBack: () -> Unit,
    onSettings: () -> Unit,
    onStats: () -> Unit,
    onUseSd: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = MeshTubeTheme.colors
    val state by publisher.state.collectAsStateWithLifecycle()
    val stats by publisher.stats.collectAsStateWithLifecycle()
    val since by publisher.liveSince.collectAsStateWithLifecycle()
    val settings by publisher.settings.collectAsStateWithLifecycle()
    val quality = settings.quality
    val micMuted by publisher.micMuted.collectAsStateWithLifecycle()
    Column(
        Modifier
            .fillMaxWidth()
            .background(Brush.verticalGradient(listOf(colors.scrim, Color.Transparent)))
            .then(modifier)
            .padding(start = 4.dp, end = 4.dp, bottom = 20.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = onBack) {
                Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back), tint = Color.White)
            }
            Column(Modifier.weight(1f).padding(horizontal = 4.dp)) {
                Text(title, color = Color.White, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (channelName.isNotBlank()) {
                    Text(channelName, color = colors.onVideoVariant, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            IconButton(onClick = onSettings) {
                Icon(Icons.Outlined.Tune, stringResource(R.string.live_broadcast_settings), tint = Color.White)
            }
        }
        FlowRow(
            Modifier.padding(horizontal = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            StatusPill(state, since)
            if (state == PublishState.Live) {
                Pill {
                    Icon(Icons.Outlined.Visibility, null, tint = Color.White, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(
                        pluralStringResource(R.plurals.live_viewers, viewers.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), Format.compact(viewers)),
                        color = Color.White,
                        style = MaterialTheme.typography.labelLarge,
                    )
                }
                stats?.let { LinkPill(it, onStats) }
            }
            if (micMuted) {
                Pill {
                    Icon(Icons.Outlined.MicOff, null, tint = Color.White, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(stringResource(R.string.live_broadcast_mic_is_muted), color = Color.White, style = MaterialTheme.typography.labelLarge)
                }
            }
        }
        if (!publisher.canSendH264) Hint(stringResource(R.string.live_broadcast_no_h264))
        if (stats?.quality == LinkQuality.POOR && quality != BroadcastQuality.SD) {
            Hint(stringResource(R.string.live_broadcast_poor_hint), action = stringResource(R.string.live_broadcast_poor_action) to onUseSd)
        }
    }
}

/** Halbdurchsichtige Pille auf dem Kamerabild. */
@Composable
private fun Pill(
    modifier: Modifier = Modifier,
    background: Color = MeshTubeTheme.colors.scrim,
    onClick: (() -> Unit)? = null,
    content: @Composable () -> Unit,
) {
    Row(
        modifier
            .clip(RoundedCornerShape(50))
            .background(background)
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = 12.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) { content() }
}

@Composable
private fun StatusPill(state: PublishState, since: Long?) {
    val colors = MeshTubeTheme.colors
    when (state) {
        PublishState.Live -> Pill(background = colors.live) {
            Text(stringResource(R.string.video_live), color = colors.onLive, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold)
            if (since != null) {
                Spacer(Modifier.width(8.dp))
                Uptime(since, colors.onLive)
            }
        }
        PublishState.Connecting, is PublishState.Reconnecting -> Pill {
            LoadingIndicator(Modifier.size(18.dp), color = Color.White)
            Spacer(Modifier.width(6.dp))
            Text(
                stringResource(if (state is PublishState.Reconnecting) R.string.live_broadcast_status_reconnecting else R.string.live_broadcast_status_connecting),
                color = Color.White,
                style = MaterialTheme.typography.labelLarge,
            )
        }
        PublishState.Idle, is PublishState.Failed -> Pill {
            Box(Modifier.size(8.dp).background(colors.onVideoVariant, CircleShape))
            Spacer(Modifier.width(8.dp))
            Text(stringResource(R.string.live_broadcast_status_offline), color = Color.White, style = MaterialTheme.typography.labelLarge)
        }
    }
}

/** Laufzeit seit [since], sekundengenau. */
@Composable
internal fun Uptime(since: Long, color: Color) {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(since) {
        while (true) {
            now = System.currentTimeMillis()
            delay(1_000)
        }
    }
    Text(Format.duration((now - since).coerceAtLeast(0) / 1000), color = color, style = MaterialTheme.typography.labelLarge)
}

@Composable
private fun LinkPill(stats: PublishStats, onClick: () -> Unit) {
    val (icon, label) = when (stats.quality) {
        LinkQuality.GOOD -> Icons.Outlined.SignalCellularAlt to R.string.live_broadcast_link_good
        LinkQuality.FAIR -> Icons.Outlined.SignalCellularAlt2Bar to R.string.live_broadcast_link_fair
        LinkQuality.POOR -> Icons.Outlined.SignalCellularAlt1Bar to R.string.live_broadcast_link_poor
    }
    Pill(onClick = onClick) {
        Icon(icon, null, tint = Color.White, modifier = Modifier.size(16.dp))
        Spacer(Modifier.width(6.dp))
        Text(stringResource(label), color = Color.White, style = MaterialTheme.typography.labelLarge)
        Spacer(Modifier.width(6.dp))
        Text(mbps(stats.kbps), color = MeshTubeTheme.colors.onVideoVariant, style = MaterialTheme.typography.labelMedium)
    }
}

@Composable
private fun Hint(text: String, action: Pair<String, () -> Unit>? = null) {
    Surface(
        color = MeshTubeTheme.colors.scrim,
        contentColor = Color.White,
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier.padding(start = 12.dp, end = 12.dp, top = 8.dp).widthIn(max = 560.dp),
    ) {
        Row(Modifier.padding(start = 12.dp, end = 4.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.WarningAmber, null, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
            Text(text, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f, fill = false))
            action?.let { (label, onClick) ->
                TextButton(onClick = onClick) { Text(label) }
            }
        }
    }
}

/** Bedienung unten: runde Knöpfe (Kamera wechseln, Mikrofon, Kamera, Qualität, Chat) und „Live gehen“/„Beenden“. */
@Composable
internal fun BroadcastControls(
    publisher: WhipPublisher,
    state: PublishState,
    chatVisible: Boolean,
    hasChat: Boolean,
    onToggleChat: () -> Unit,
    onQuality: () -> Unit,
    onGoLive: () -> Unit,
    onEnd: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = MeshTubeTheme.colors
    val micMuted by publisher.micMuted.collectAsStateWithLifecycle()
    val cameraOff by publisher.cameraOff.collectAsStateWithLifecycle()
    val settings by publisher.settings.collectAsStateWithLifecycle()
    val zoomInfo by publisher.zoomInfo.collectAsStateWithLifecycle()
    val zoom by publisher.zoom.collectAsStateWithLifecycle()
    val sending = state != PublishState.Idle && state !is PublishState.Failed
    Column(
        Modifier
            .fillMaxWidth()
            .background(Brush.verticalGradient(listOf(Color.Transparent, colors.scrim)))
            .then(modifier)
            .padding(start = 16.dp, end = 16.dp, top = 24.dp, bottom = 16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        (state as? PublishState.Failed)?.let { failed ->
            Surface(
                color = MaterialTheme.colorScheme.errorContainer,
                contentColor = MaterialTheme.colorScheme.onErrorContainer,
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.widthIn(max = 560.dp),
            ) {
                Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Outlined.WarningAmber, null, modifier = Modifier.size(20.dp))
                    Spacer(Modifier.width(10.dp))
                    Text(publishErrorText(failed.error), style = MaterialTheme.typography.bodyMedium)
                }
            }
        }
        zoomInfo?.takeIf { !cameraOff && it.presets.size > 1 }?.let { info -> ZoomLevels(info, zoom, publisher::setZoom) }
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            if (publisher.canSwitchCamera) {
                RoundButton(Icons.Outlined.Cameraswitch, stringResource(R.string.live_broadcast_switch_camera), onClick = publisher::switchCamera)
            }
            RoundButton(
                if (micMuted) Icons.Outlined.MicOff else Icons.Outlined.Mic,
                stringResource(if (micMuted) R.string.live_broadcast_mic_unmute else R.string.live_broadcast_mic_mute),
                off = micMuted,
                onClick = { publisher.setMicMuted(!micMuted) },
            )
            RoundButton(
                if (cameraOff) Icons.Outlined.VideocamOff else Icons.Outlined.Videocam,
                stringResource(if (cameraOff) R.string.live_broadcast_camera_turn_on else R.string.live_broadcast_camera_turn_off),
                off = cameraOff,
                onClick = { publisher.setCameraOff(!cameraOff) },
            )
            FilledTonalButton(
                onClick = onQuality,
                shapes = ButtonDefaults.shapes(),
                colors = ButtonDefaults.filledTonalButtonColors(containerColor = colors.scrim, contentColor = Color.White),
                modifier = Modifier.height(BUTTON_SIZE),
            ) { Text(stringResource(qualityLabel(settings.quality)) + settings.fps) }
            if (hasChat) {
                RoundButton(
                    if (chatVisible) Icons.Outlined.SpeakerNotesOff else Icons.AutoMirrored.Outlined.Chat,
                    stringResource(if (chatVisible) R.string.live_broadcast_chat_hide else R.string.live_broadcast_chat_show),
                    onClick = onToggleChat,
                )
            }
        }
        if (sending) {
            Button(
                onClick = onEnd,
                shapes = ButtonDefaults.shapes(),
                colors = ButtonDefaults.buttonColors(containerColor = Color.White, contentColor = Color.Black),
                modifier = Modifier.widthIn(min = 220.dp),
            ) {
                Icon(Icons.Outlined.Stop, null, Modifier.size(20.dp))
                Spacer(Modifier.width(8.dp))
                Text(stringResource(R.string.live_broadcast_end))
            }
        } else {
            Button(
                onClick = onGoLive,
                shapes = ButtonDefaults.shapes(),
                colors = ButtonDefaults.buttonColors(containerColor = colors.live, contentColor = colors.onLive),
                modifier = Modifier.widthIn(min = 220.dp),
            ) {
                Icon(Icons.Outlined.Sensors, null, Modifier.size(20.dp))
                Spacer(Modifier.width(8.dp))
                Text(stringResource(R.string.live_broadcast_go_live))
            }
        }
    }
}

/**
 * Zoomstufen wie in der Kamera-App (0,5 · 1× · 2 · 5): Die aktive Stufe zeigt den genauen Wert (auch beim Pinchen),
 * Antippen springt auf die Stufe.
 */
@Composable
private fun ZoomLevels(info: ZoomInfo, zoom: Float, onZoom: (Float) -> Unit) {
    val colors = MeshTubeTheme.colors
    val active = info.presets.lastOrNull { it <= zoom + 0.01f } ?: info.presets.first()
    Row(
        Modifier.clip(RoundedCornerShape(50)).background(colors.scrim).padding(4.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        info.presets.forEach { preset ->
            val selected = preset == active
            val label = if (selected) stringResource(R.string.live_broadcast_zoom_value, zoomText(zoom)) else zoomText(preset)
            Box(
                Modifier
                    .size(if (selected) 44.dp else 36.dp)
                    .clip(CircleShape)
                    .background(if (selected) Color.White.copy(alpha = 0.22f) else Color.Transparent)
                    .clickable(onClickLabel = stringResource(R.string.live_broadcast_zoom_value, zoomText(preset))) { onZoom(preset) },
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    label,
                    color = Color.White,
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                    maxLines = 1,
                )
            }
        }
    }
}

/** Zoomfaktor kurz: 0,6 · 1 · 2,5 · 10 (Dezimaltrennzeichen der App-Sprache). */
private fun zoomText(value: Float): String {
    val format = NumberFormat.getNumberInstance(eu.threedns.meshtube.util.Strings.locale.value)
    format.maximumFractionDigits = if (value < 10f) 1 else 0
    return format.format(value.toDouble())
}

/** Runder Knopf auf dem Kamerabild; [off] (Mikrofon stumm, Kamera aus) hebt ihn hervor – das soll man nicht übersehen. */
@Composable
private fun RoundButton(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    label: String,
    off: Boolean = false,
    onClick: () -> Unit,
) {
    val colors = MeshTubeTheme.colors
    FilledIconButton(
        onClick = onClick,
        shapes = IconButtonDefaults.shapes(),
        colors = IconButtonDefaults.filledIconButtonColors(
            containerColor = if (off) Color.White else colors.scrim,
            contentColor = if (off) Color.Black else Color.White,
        ),
        modifier = Modifier.size(BUTTON_SIZE),
    ) { Icon(icon, label) }
}

private val BUTTON_SIZE = 52.dp

private fun qualityLabel(q: BroadcastQuality): Int = when (q) {
    BroadcastQuality.SD -> R.string.live_broadcast_quality_sd
    BroadcastQuality.HD -> R.string.live_broadcast_quality_hd
    BroadcastQuality.FULL_HD -> R.string.live_broadcast_quality_fhd
}

private fun qualityHint(q: BroadcastQuality): Int = when (q) {
    BroadcastQuality.SD -> R.string.live_broadcast_quality_sd_hint
    BroadcastQuality.HD -> R.string.live_broadcast_quality_hd_hint
    BroadcastQuality.FULL_HD -> R.string.live_broadcast_quality_fhd_hint
}

/** Verständlicher Text zu einem gescheiterten Senden. */
@Composable
internal fun publishErrorText(e: WebRtcException): String = when (e.reason) {
    WebRtcException.Reason.UNAUTHORIZED -> e.serverMessage ?: stringResource(R.string.live_broadcast_error_unauthorized)
    WebRtcException.Reason.NOT_CONFIGURED -> stringResource(R.string.live_broadcast_error_not_configured)
    WebRtcException.Reason.NETWORK -> stringResource(R.string.live_broadcast_error_network)
    WebRtcException.Reason.NOT_FOUND, WebRtcException.Reason.REJECTED -> e.serverMessage ?: stringResource(R.string.live_broadcast_error_rejected)
    WebRtcException.Reason.CONNECTION -> stringResource(R.string.live_broadcast_error_connection)
    WebRtcException.Reason.DEVICE -> stringResource(R.string.live_broadcast_error_device)
}

/**
 * Übertragung einstellen – hinter dem Auflösungs-Knopf: Auflösung (nur, was die Kamera kann), Bildrate, Bitrate je
 * Auflösung und Codec. Alles bleibt gemerkt. Auflösung, Bildrate und Bitrate gelten auch während des Sendens sofort;
 * der Codec wird beim Verbindungsaufbau ausgehandelt und lässt sich nur davor wechseln.
 */
@Composable
internal fun QualitySheet(publisher: WhipPublisher, live: Boolean, onDismiss: () -> Unit) {
    val settings by publisher.settings.collectAsStateWithLifecycle()
    val options by publisher.qualities.collectAsStateWithLifecycle()
    val frameRates by publisher.frameRates.collectAsStateWithLifecycle()
    val stats by publisher.stats.collectAsStateWithLifecycle()
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberFullSheetState()) {
        Column(Modifier.verticalScroll(rememberScrollState()).navigationBarsPadding().padding(bottom = 16.dp)) {
            Text(
                stringResource(R.string.live_broadcast_quality_title),
                style = MaterialTheme.typography.titleMedium,
                modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp),
            )
            if (live) SheetHint(stringResource(R.string.live_broadcast_quality_live_hint))

            SectionTitle(stringResource(R.string.live_broadcast_resolution))
            options.asReversed().forEach { q ->
                ListItem(
                    onClick = { publisher.setQuality(q) },
                    leadingContent = { RadioButton(selected = q == settings.quality, onClick = null) },
                    supportingContent = { Text(stringResource(qualityHint(q))) },
                    colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                    modifier = Modifier.padding(horizontal = 8.dp),
                ) { Text(stringResource(qualityLabel(q))) }
            }

            SectionTitle(stringResource(R.string.live_broadcast_frame_rate))
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(horizontal = 24.dp)) {
                frameRates.forEachIndexed { i, fps ->
                    SegmentedButton(
                        selected = settings.fps == fps,
                        onClick = { publisher.setFrameRate(fps) },
                        shape = SegmentedButtonDefaults.itemShape(i, frameRates.size),
                        icon = {},
                    ) { Text(fps.toString(), maxLines = 1) }
                }
            }
            SheetHint(stringResource(if (settings.fps > 30) R.string.live_broadcast_frame_rate_high_hint else R.string.live_broadcast_frame_rate_hint))

            BitrateSection(settings, onBitrate = { publisher.setBitrate(settings.quality, it) })

            SectionTitle(stringResource(R.string.live_broadcast_codec))
            val codecs = publisher.codecs
            if (codecs.isEmpty()) {
                SheetHint(stringResource(R.string.live_broadcast_no_h264))
            } else {
                codecs.forEach { codec ->
                    ListItem(
                        onClick = { publisher.setCodec(codec) },
                        enabled = !live,
                        leadingContent = { RadioButton(selected = codec == settings.codec, onClick = null, enabled = !live) },
                        supportingContent = { Text(stringResource(codecHint(codec))) },
                        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                        modifier = Modifier.padding(horizontal = 8.dp),
                    ) { Text(codec.label) }
                }
                // Was tatsächlich ausgehandelt wurde (MediaMTX nimmt notfalls den nächsten Codec der Liste).
                val active = stats?.codec
                when {
                    live && active != null -> SheetHint(stringResource(R.string.live_broadcast_codec_active, active))
                    live -> SheetHint(stringResource(R.string.live_broadcast_codec_locked))
                }
                if (codecs.size == 1) SheetHint(stringResource(R.string.live_broadcast_codec_only_h264))
            }
        }
    }
}

/**
 * Obergrenze der Bitrate für die gewählte Auflösung (eigene je Auflösung, gemerkt). Der Regler zeigt beim Ziehen den
 * Wert und setzt erst beim Loslassen – sonst stellte jeder Pixel den Encoder neu ein.
 */
@Composable
private fun BitrateSection(settings: BroadcastSettings, onBitrate: (Int?) -> Unit) {
    val q = settings.quality
    val saved = settings.bitrateKbps()
    var dragging by remember(q) { mutableStateOf<Float?>(null) }
    val shown = dragging?.let { roundKbps(it) } ?: saved
    Row(Modifier.fillMaxWidth().padding(start = 24.dp, end = 12.dp, top = 16.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.live_broadcast_bitrate), style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
        Text(mbps(shown), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
        TextButton(onClick = { onBitrate(null) }, enabled = settings.customBitrate()) { Text(stringResource(R.string.live_broadcast_bitrate_default)) }
    }
    ValueSlider(
        value = dragging ?: saved.toFloat(),
        onValueChange = { dragging = it },
        onValueChangeFinished = {
            dragging?.let { onBitrate(roundKbps(it)) }
            dragging = null
        },
        valueRange = q.minKbps.toFloat()..q.maxKbps.toFloat(),
        modifier = Modifier.padding(horizontal = 24.dp),
    )
    SheetHint(stringResource(R.string.live_broadcast_bitrate_hint, stringResource(qualityLabel(q)) + settings.fps, mbps(q.defaultKbps(settings.fps))))
}

private fun roundKbps(value: Float): Int = ((value / 100f).roundToInt() * 100)

@Composable
private fun SectionTitle(text: String) {
    Text(
        text,
        style = MaterialTheme.typography.titleSmall,
        modifier = Modifier.padding(start = 24.dp, end = 24.dp, top = 16.dp, bottom = 4.dp),
    )
}

@Composable
private fun SheetHint(text: String) {
    Text(
        text,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(horizontal = 24.dp, vertical = 6.dp),
    )
}

private fun codecHint(codec: BroadcastCodec): Int = when (codec) {
    BroadcastCodec.H264 -> R.string.live_broadcast_codec_h264_hint
    BroadcastCodec.H265 -> R.string.live_broadcast_codec_h265_hint
    BroadcastCodec.AV1 -> R.string.live_broadcast_codec_av1_hint
}

/** Übertragung im Detail: was getStats über die Strecke zu MediaMTX sagt. */
@Composable
internal fun StatsSheet(publisher: WhipPublisher, viewers: Long, onDismiss: () -> Unit) {
    val stats by publisher.stats.collectAsStateWithLifecycle()
    val since by publisher.liveSince.collectAsStateWithLifecycle()
    val none = stringResource(R.string.live_broadcast_value_none)
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberFullSheetState()) {
        Column(Modifier.navigationBarsPadding().padding(start = 24.dp, end = 24.dp, bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(stringResource(R.string.live_broadcast_stats_title), style = MaterialTheme.typography.titleMedium)
            val s = stats
            StatRow(R.string.live_broadcast_stats_viewers, Format.compact(viewers))
            since?.let { started ->
                Row(Modifier.fillMaxWidth()) {
                    Text(stringResource(R.string.live_broadcast_stats_uptime), Modifier.weight(1f), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Uptime(started, MaterialTheme.colorScheme.onSurface)
                }
            }
            StatRow(R.string.live_broadcast_stats_bitrate, s?.let { mbps(it.kbps) } ?: none)
            StatRow(R.string.live_broadcast_stats_fps, s?.takeIf { it.fps > 0 }?.let { stringResource(R.string.live_broadcast_value_fps, it.fps) } ?: none)
            StatRow(R.string.live_broadcast_stats_resolution, s?.takeIf { it.width > 0 }?.let { "${it.width} × ${it.height}" } ?: none)
            StatRow(R.string.live_broadcast_stats_codec, s?.codec ?: none)
            StatRow(R.string.live_broadcast_stats_loss, s?.let { stringResource(R.string.live_broadcast_value_percent, decimal(it.lossPercent)) } ?: none)
            StatRow(R.string.live_broadcast_stats_rtt, s?.rttMs?.let { stringResource(R.string.live_broadcast_value_ms, it) } ?: none)
            s?.limitation?.let { reason ->
                StatRow(
                    R.string.live_broadcast_stats_limited,
                    stringResource(
                        when (reason) {
                            "bandwidth" -> R.string.live_broadcast_stats_limit_bandwidth
                            "cpu" -> R.string.live_broadcast_stats_limit_cpu
                            else -> R.string.live_broadcast_stats_limit_other
                        },
                    ),
                )
            }
        }
    }
}

@Composable
private fun StatRow(label: Int, value: String) {
    Row(Modifier.fillMaxWidth()) {
        Text(stringResource(label), Modifier.weight(1f), color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, fontWeight = FontWeight.Medium)
    }
}

/** kbit/s als „2,4 Mbit/s“ (Dezimaltrennzeichen der App-Sprache). */
@Composable
private fun mbps(kbps: Int): String = stringResource(R.string.live_broadcast_value_mbps, decimal(kbps / 1000.0))

private fun decimal(value: Double): String {
    val format = NumberFormat.getNumberInstance(eu.threedns.meshtube.util.Strings.locale.value)
    format.maximumFractionDigits = 1
    format.minimumFractionDigits = 1
    return format.format(value)
}
