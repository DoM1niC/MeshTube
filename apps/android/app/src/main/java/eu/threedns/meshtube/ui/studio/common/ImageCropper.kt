package eu.threedns.meshtube.ui.studio.common

import android.content.Context
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.graphics.Paint
import android.net.Uri
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.outlined.BrokenImage
import androidx.compose.material.icons.outlined.CenterFocusStrong
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.ZoomIn
import androidx.compose.material.icons.outlined.ZoomOut
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.graphics.createBitmap
import androidx.core.graphics.scale
import androidx.core.view.WindowCompat
import eu.threedns.meshtube.R
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import eu.threedns.meshtube.ui.theme.darkScheme
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/*
 * Bildzuschnitt wie Cropper.js im Web (ImageCropUpload.svelte), aber umgekehrt gedacht: Der Rahmen steht fest in der
 * Mitte, das Bild wird darunter verschoben und gezoomt – so muss niemand mit dem Finger an winzigen Ecken ziehen, und
 * auf dem Fernseher reichen Pfeiltasten. Das Bild deckt den Rahmen immer ganz (kein leerer Rand im Ergebnis).
 */

/** Weiter als bis zum Fünffachen der „passt gerade“-Größe zu zoomen ergibt nur noch Pixelbrei. */
private const val MAX_ZOOM = 5f

/** Längste Seite des dekodierten Bilds: 3072² × 4 Byte ≈ 36 MB höchstens, und unter jeder GPU-Texturgrenze. */
private const val MAX_DECODE_SIDE = 3072

/** Ein Tastendruck verschiebt den Ausschnitt um diesen Anteil seiner Größe. */
private const val KEY_STEP = 0.06f

/** Ein Tastendruck (bzw. Knopf) zoomt um diesen Faktor. */
private const val KEY_ZOOM = 1.2f

/**
 * Bild für Avatar, Banner oder Vorschaubild zuschneiden: [aspect] = Breite/Höhe des Ausschnitts (1f Avatar, 1920f/600f
 * Banner, 16f/9f Vorschaubild), [circle] zeigt beim Avatar eine runde Maske. [onCropped] bekommt das Ergebnis als
 * JPEG (höchstens [maxWidth] breit) – der Server re-encodiert ohnehin zu WebP in fester Zielgröße. Den Dialog schließt
 * der Aufrufer (in [onCropped] bzw. [onDismiss]).
 */
@Composable
fun ImageCropDialog(
    uri: Uri,
    aspect: Float,
    circle: Boolean = false,
    maxWidth: Int = 1920,
    onCropped: (ByteArray) -> Unit,
    onDismiss: () -> Unit,
) {
    val context = LocalContext.current
    val isTv = LocalContainer.current.isTv
    var bitmap by remember(uri) { mutableStateOf<Bitmap?>(null) }
    var failed by remember(uri) { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var renderFailed by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(uri) {
        try {
            bitmap = withContext(Dispatchers.IO) { decodeForCrop(context, uri, aspect, maxWidth) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Kaputte Datei, fremdes Format, fehlende Leseberechtigung (abgelaufene Freigabe) …
            failed = true
        } catch (_: OutOfMemoryError) {
            failed = true
        }
    }

    Dialog(
        onDismissRequest = { if (!busy) onDismiss() },
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false, dismissOnClickOutside = false),
    ) {
        // Wie im Shorts-Feed: Bildbearbeitung gehört auf dunklen Grund, auch im hellen Design.
        val scheme = if (MeshTubeTheme.isDark) MaterialTheme.colorScheme else darkScheme(MeshTubeTheme.accent)
        val view = LocalView.current
        SideEffect {
            val window = (view.parent as? DialogWindowProvider)?.window ?: return@SideEffect
            WindowCompat.getInsetsController(window, view).apply {
                isAppearanceLightStatusBars = false
                isAppearanceLightNavigationBars = false
            }
        }
        MaterialTheme(colorScheme = scheme) {
            Surface(Modifier.fillMaxSize(), color = scheme.surfaceContainerLowest, contentColor = scheme.onSurface) {
                Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) {
                    Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        IconButton(onClick = onDismiss, enabled = !busy) { Icon(Icons.Filled.Close, stringResource(R.string.common_cancel)) }
                        Text(
                            stringResource(R.string.studio_channels_crop_title),
                            style = MaterialTheme.typography.titleLarge,
                            modifier = Modifier.padding(start = 8.dp),
                        )
                    }
                    val image = bitmap
                    when {
                        failed -> CropMessage(stringResource(R.string.studio_channels_crop_unreadable), isTv, onDismiss)
                        image == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { LoadingIndicator() }
                        else -> {
                            val state = remember(image, aspect) { CropState(image.width, image.height, aspect) }
                            val imageBitmap = remember(image) { image.asImageBitmap() }
                            val apply: () -> Unit = {
                                if (!busy) {
                                    busy = true
                                    renderFailed = false
                                    scope.launch {
                                        val bytes = withContext(Dispatchers.Default) {
                                            try {
                                                renderCrop(image, state.cropRect(), aspect, maxWidth)
                                            } catch (e: CancellationException) {
                                                throw e
                                            } catch (_: Exception) {
                                                null
                                            } catch (_: OutOfMemoryError) {
                                                null
                                            }
                                        }
                                        busy = false
                                        if (bytes != null) onCropped(bytes) else renderFailed = true
                                    }
                                }
                            }
                            CropEditor(state, imageBitmap, circle, isTv, busy, renderFailed, apply, onDismiss)
                        }
                    }
                }
            }
        }
    }
}

/** Fehler beim Lesen des Bilds: Hinweis und Schließen (auf dem Fernseher mit Fokus). */
@Composable
private fun CropMessage(text: String, isTv: Boolean, onDismiss: () -> Unit) {
    val focus = remember { FocusRequester() }
    Box(Modifier.fillMaxSize().padding(32.dp), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(16.dp)) {
            Icon(Icons.Outlined.BrokenImage, null, Modifier.size(56.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(text, style = MaterialTheme.typography.bodyLarge, textAlign = TextAlign.Center)
            Button(onClick = onDismiss, modifier = Modifier.focusRequester(focus), shapes = ButtonDefaults.shapes()) {
                Text(stringResource(R.string.common_close))
            }
        }
    }
    LaunchedEffect(isTv) { if (isTv) bestEffort { focus.requestFocus() } }
}

/**
 * Fläche mit Bild und Rahmen plus Bedienleiste. Im Querformat auf dem Handy stehen die Knöpfe daneben, sonst bliebe
 * für das Bild nur ein schmaler Streifen.
 */
@Composable
private fun CropEditor(
    state: CropState,
    image: ImageBitmap,
    circle: Boolean,
    isTv: Boolean,
    busy: Boolean,
    renderFailed: Boolean,
    onApply: () -> Unit,
    onCancel: () -> Unit,
) {
    val areaFocus = remember { FocusRequester() }
    val applyFocus = remember { FocusRequester() }
    // Zoomtasten (+/−, Kanal ±, Bild auf/ab) wirken überall im Dialog, nicht nur auf der Fläche.
    val zoomKeys = Modifier.onKeyEvent { e ->
        if (e.type != KeyEventType.KeyDown) return@onKeyEvent false
        when (e.key) {
            Key.Plus, Key.NumPadAdd, Key.Equals, Key.ZoomIn, Key.ChannelUp, Key.PageUp -> {
                state.zoomBy(KEY_ZOOM)
                true
            }
            Key.Minus, Key.NumPadSubtract, Key.ZoomOut, Key.ChannelDown, Key.PageDown -> {
                state.zoomBy(1 / KEY_ZOOM)
                true
            }
            else -> false
        }
    }
    BoxWithConstraints(Modifier.fillMaxSize().then(zoomKeys)) {
        val side = maxWidth > maxHeight && maxHeight < 520.dp
        val area: @Composable (Modifier) -> Unit = { modifier ->
            CropArea(state, image, circle, modifier, areaFocus, onConfirmKey = { bestEffort { applyFocus.requestFocus() } })
        }
        val controls: @Composable ColumnScope.() -> Unit = {
            CropControls(state, isTv, busy, renderFailed, applyFocus, onApply, onCancel)
        }
        if (side) {
            Row(Modifier.fillMaxSize()) {
                area(Modifier.weight(1f).fillMaxHeight())
                Column(Modifier.width(320.dp).fillMaxHeight().padding(16.dp), verticalArrangement = Arrangement.Center, content = controls)
            }
        } else {
            Column(Modifier.fillMaxSize()) {
                area(Modifier.weight(1f).fillMaxWidth())
                Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp), content = controls)
            }
        }
    }
    // Fernseher: gleich mit dem Steuerkreuz loslegen können – der Fokus liegt auf der Fläche.
    LaunchedEffect(isTv) { if (isTv) bestEffort { areaFocus.requestFocus() } }
}

@Composable
private fun CropArea(
    state: CropState,
    image: ImageBitmap,
    circle: Boolean,
    modifier: Modifier,
    focusRequester: FocusRequester,
    onConfirmKey: () -> Unit,
) {
    val scrim = MeshTubeTheme.colors.scrim
    val line = MeshTubeTheme.colors.onVideo
    val focusLine = MaterialTheme.colorScheme.primary
    var focused by remember { mutableStateOf(false) }
    val description = stringResource(R.string.studio_channels_crop_area)
    val zoomInLabel = stringResource(R.string.studio_channels_crop_zoom_in)
    val zoomOutLabel = stringResource(R.string.studio_channels_crop_zoom_out)
    val padding = with(LocalDensity.current) { 24.dp.toPx() }
    Canvas(
        modifier
            // Ein Canvas beschneidet nicht von selbst: Ohne das lief ein hohes Bild unter die Kopfleiste und hinter die
            // Zoom-Leiste, unverdunkelt und mit dem Hinweistext darüber kaum lesbar.
            .clipToBounds()
            .onSizeChanged { state.layout(Size(it.width.toFloat(), it.height.toFloat()), padding) }
            .semantics {
                contentDescription = description
                customActions = listOf(
                    CustomAccessibilityAction(zoomInLabel) { state.zoomBy(KEY_ZOOM); true },
                    CustomAccessibilityAction(zoomOutLabel) { state.zoomBy(1 / KEY_ZOOM); true },
                )
            }
            .focusRequester(focusRequester)
            .onFocusChanged { focused = it.isFocused }
            .onKeyEvent { e ->
                if (e.type != KeyEventType.KeyDown) return@onKeyEvent false
                when (e.key) {
                    // Pfeile verschieben den AUSSCHNITT (nicht das Bild): → zeigt mehr von rechts.
                    Key.DirectionLeft -> state.moveFrame(-KEY_STEP, 0f)
                    Key.DirectionRight -> state.moveFrame(KEY_STEP, 0f)
                    Key.DirectionUp -> state.moveFrame(0f, -KEY_STEP)
                    Key.DirectionDown -> state.moveFrame(0f, KEY_STEP)
                    // OK führt zu „Übernehmen“ – sonst käme man mit dem Steuerkreuz nie aus der Fläche heraus.
                    Key.DirectionCenter, Key.Enter, Key.NumPadEnter -> onConfirmKey()
                    else -> return@onKeyEvent false
                }
                true
            }
            .focusable()
            .pointerInput(state) {
                detectTransformGestures { centroid, pan, zoom, _ -> state.transform(centroid, pan, zoom) }
            }
            .pointerInput(state) {
                detectTapGestures(onDoubleTap = { state.toggleZoom(it) })
            },
    ) {
        val frame = state.frame
        if (frame.isEmpty) return@Canvas
        val s = state.scale
        val left = frame.center.x - state.centerX * s
        val top = frame.center.y - state.centerY * s
        drawImage(
            image,
            srcOffset = IntOffset.Zero,
            srcSize = IntSize(image.width, image.height),
            dstOffset = IntOffset(left.roundToInt(), top.roundToInt()),
            dstSize = IntSize((image.width * s).roundToInt(), (image.height * s).roundToInt()),
            filterQuality = FilterQuality.Medium,
        )
        // Alles außerhalb des Rahmens abdunkeln (Loch per Even-Odd-Füllung).
        val radius = 12.dp.toPx()
        val mask = Path().apply {
            fillType = PathFillType.EvenOdd
            addRect(Rect(Offset.Zero, size))
            if (circle) addOval(frame) else addRoundRect(RoundRect(frame, CornerRadius(radius)))
        }
        drawPath(mask, scrim)
        val color = if (focused) focusLine else line
        val stroke = Stroke(width = (if (focused) 3.dp else 1.5.dp).toPx())
        if (circle) {
            drawCircle(color, radius = frame.width / 2, center = frame.center, style = stroke)
        } else {
            drawRoundRect(color, topLeft = frame.topLeft, size = frame.size, cornerRadius = CornerRadius(radius), style = stroke)
            // Drittel-Linien helfen beim Ausrichten (wie in jeder Kamera-App).
            val thin = Stroke(width = 1.dp.toPx())
            val faint = line.copy(alpha = 0.35f)
            for (i in 1..2) {
                val x = frame.left + frame.width * i / 3
                val y = frame.top + frame.height * i / 3
                drawLine(faint, Offset(x, frame.top), Offset(x, frame.bottom), thin.width)
                drawLine(faint, Offset(frame.left, y), Offset(frame.right, y), thin.width)
            }
        }
    }
}

@Composable
private fun ColumnScope.CropControls(
    state: CropState,
    isTv: Boolean,
    busy: Boolean,
    renderFailed: Boolean,
    applyFocus: FocusRequester,
    onApply: () -> Unit,
    onCancel: () -> Unit,
) {
    Text(
        stringResource(if (isTv) R.string.studio_channels_crop_hint_tv else R.string.studio_channels_crop_hint),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center,
        modifier = Modifier.fillMaxWidth(),
    )
    if (renderFailed) {
        Spacer(Modifier.height(4.dp))
        Text(
            stringResource(R.string.studio_channels_crop_failed),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.error,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth(),
        )
    }
    Spacer(Modifier.height(8.dp))
    val slider = remember { SliderState(state.zoom, 0, 1f..MAX_ZOOM) }
    // Finger, Tasten und Knöpfe ändern den Zoom am Regler vorbei – er zieht nach.
    LaunchedEffect(state.zoom) { if (slider.value != state.zoom) slider.value = state.zoom }
    Row(verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = { state.zoomBy(1 / KEY_ZOOM) }, enabled = !busy) {
            Icon(Icons.Outlined.ZoomOut, stringResource(R.string.studio_channels_crop_zoom_out))
        }
        Slider(
            state = slider,
            onValueChange = {
                slider.value = it
                state.setZoomAroundCenter(it)
            },
            enabled = !busy,
            modifier = Modifier.weight(1f),
        )
        IconButton(onClick = { state.zoomBy(KEY_ZOOM) }, enabled = !busy) {
            Icon(Icons.Outlined.ZoomIn, stringResource(R.string.studio_channels_crop_zoom_in))
        }
        IconButton(onClick = state::reset, enabled = !busy) {
            Icon(Icons.Outlined.CenterFocusStrong, stringResource(R.string.studio_channels_crop_reset))
        }
    }
    Spacer(Modifier.height(8.dp))
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        OutlinedButton(onClick = onCancel, enabled = !busy, modifier = Modifier.weight(1f), shapes = ButtonDefaults.shapes()) {
            Text(stringResource(R.string.common_cancel))
        }
        Button(
            onClick = onApply,
            enabled = !busy,
            modifier = Modifier.weight(1f).focusRequester(applyFocus),
            shapes = ButtonDefaults.shapes(),
        ) {
            if (busy) {
                LoadingIndicator(Modifier.size(24.dp), color = MaterialTheme.colorScheme.onPrimary)
            } else {
                Icon(Icons.Outlined.Check, null)
                Spacer(Modifier.width(8.dp))
                Text(stringResource(R.string.studio_channels_crop_apply))
            }
        }
    }
}

/**
 * Zustand des Zuschnitts, unabhängig von der Bildschirmgröße: [zoom] relativ zu „deckt den Rahmen gerade“ und die
 * Bildmitte des Ausschnitts in Bildpunkten. Dreht sich das Gerät oder ändert sich das Fenster, bleibt derselbe
 * Ausschnitt gewählt – nur der Rahmen wird neu vermessen.
 */
@Stable
private class CropState(val imageWidth: Int, val imageHeight: Int, val aspect: Float) {
    var zoom by mutableFloatStateOf(1f)
        private set
    var centerX by mutableFloatStateOf(imageWidth / 2f)
        private set
    var centerY by mutableFloatStateOf(imageHeight / 2f)
        private set

    /** Rahmen in Pixeln der Fläche (vermessen, sobald die Fläche ihre Größe kennt). */
    var frame by mutableStateOf(Rect.Zero)
        private set

    /** Maßstab, bei dem das Bild den Rahmen gerade deckt („cover“). */
    private val coverScale: Float
        get() = if (frame.isEmpty) 1f else max(frame.width / imageWidth, frame.height / imageHeight)

    /** Bildschirmpixel je Bildpunkt. */
    val scale: Float get() = coverScale * zoom

    /** Rahmen mittig in die Fläche legen, so groß es mit [padding] Rand geht. */
    fun layout(size: Size, padding: Float) {
        val availW = (size.width - 2 * padding).coerceAtLeast(1f)
        val availH = (size.height - 2 * padding).coerceAtLeast(1f)
        val w = min(availW, availH * aspect)
        val h = w / aspect
        val next = Rect(Offset((size.width - w) / 2, (size.height - h) / 2), Size(w, h))
        if (next != frame) {
            frame = next
            clamp()
        }
    }

    /** Finger: um den Schwerpunkt zoomen und mitschieben – der Bildpunkt unter den Fingern bleibt unter den Fingern. */
    fun transform(centroid: Offset, pan: Offset, zoomChange: Float) {
        if (frame.isEmpty) return
        val old = scale
        val qx = centerX + (centroid.x - frame.center.x) / old
        val qy = centerY + (centroid.y - frame.center.y) / old
        zoom = (zoom * zoomChange).coerceIn(1f, MAX_ZOOM)
        val s = scale
        centerX = qx - (centroid.x - frame.center.x) / s - pan.x / s
        centerY = qy - (centroid.y - frame.center.y) / s - pan.y / s
        clamp()
    }

    fun zoomBy(factor: Float) = setZoomAroundCenter(zoom * factor)

    /** Zoom um die Mitte des Rahmens (Schieberegler, Tasten). */
    fun setZoomAroundCenter(value: Float) {
        zoom = value.coerceIn(1f, MAX_ZOOM)
        clamp()
    }

    /** Doppeltipp: hinein (um den angetippten Punkt) bzw. wieder ganz heraus. */
    fun toggleZoom(at: Offset) {
        if (zoom > 1.05f) {
            reset()
        } else {
            transform(at, Offset.Zero, 2.5f)
        }
    }

    /** Ausschnitt um einen Anteil seiner Größe verschieben (Pfeiltasten). */
    fun moveFrame(dx: Float, dy: Float) {
        if (frame.isEmpty) return
        centerX += dx * frame.width / scale
        centerY += dy * frame.height / scale
        clamp()
    }

    fun reset() {
        zoom = 1f
        centerX = imageWidth / 2f
        centerY = imageHeight / 2f
        clamp()
    }

    /** Der Rahmen darf nie über den Bildrand hinausragen. */
    private fun clamp() {
        if (frame.isEmpty) return
        val s = scale
        centerX = centerX.within(frame.width / (2 * s), imageWidth - frame.width / (2 * s))
        centerY = centerY.within(frame.height / (2 * s), imageHeight - frame.height / (2 * s))
    }

    /** Gewählter Ausschnitt in Bildpunkten des dekodierten Bilds. */
    fun cropRect(): android.graphics.Rect {
        val s = scale
        val w = (frame.width / s).coerceAtMost(imageWidth.toFloat())
        val h = (frame.height / s).coerceAtMost(imageHeight.toFloat())
        val left = (centerX - w / 2).roundToInt().coerceIn(0, max(0, imageWidth - 1))
        val top = (centerY - h / 2).roundToInt().coerceIn(0, max(0, imageHeight - 1))
        val right = (left + w.roundToInt()).coerceIn(left + 1, imageWidth)
        val bottom = (top + h.roundToInt()).coerceIn(top + 1, imageHeight)
        return android.graphics.Rect(left, top, right, bottom)
    }
}

/** coerceIn, das bei vertauschten Grenzen (Rundung: Rahmen minimal größer als das Bild) die Mitte nimmt statt zu werfen. */
private fun Float.within(lo: Float, hi: Float): Float = if (lo > hi) (lo + hi) / 2 else coerceIn(lo, hi)

/**
 * Bild lesen (EXIF-Drehung rechnet ImageDecoder selbst ein) und dabei verkleinern: nur so weit, dass der Ausschnitt
 * bei „deckt gerade“ noch doppelt so breit bleibt wie das Ergebnis (Reserve zum Hineinzoomen), und nie über
 * [MAX_DECODE_SIDE] – ein 50-MP-Foto hätte sonst 200 MB.
 */
private fun decodeForCrop(context: Context, uri: Uri, aspect: Float, maxWidth: Int): Bitmap {
    val source = ImageDecoder.createSource(context.contentResolver, uri)
    return ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
        val w = info.size.width
        val h = info.size.height
        val baseCrop = if (w.toFloat() / h > aspect) h * aspect else w.toFloat()
        var sample = 1
        while (baseCrop / (sample * 2) >= maxWidth * 2) sample *= 2
        while (max(w, h) / sample > MAX_DECODE_SIDE) sample *= 2
        decoder.setTargetSampleSize(sample)
        // Software-Bitmap: Hardware-Bitmaps lassen sich nicht zuschneiden und skalieren.
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
    }
}

/**
 * Ausschnitt als JPEG (Qualität 90) höchstens [maxWidth] breit – hochskaliert wird nie, das macht der Server ohnehin.
 * Große Verkleinerungen in Halbierungsschritten, sonst flimmert das Ergebnis (bilineares Filtern sieht nur 2×2 Punkte).
 */
private fun renderCrop(source: Bitmap, rect: android.graphics.Rect, aspect: Float, maxWidth: Int): ByteArray {
    val outW = min(maxWidth, rect.width()).coerceAtLeast(1)
    val outH = (outW / aspect).roundToInt().coerceAtLeast(1)
    var part = Bitmap.createBitmap(source, rect.left, rect.top, rect.width(), rect.height())
    while (part.width >= outW * 2 && part.height >= outH * 2) {
        part = part.scale(part.width / 2, part.height / 2)
    }
    val out = createBitmap(outW, outH)
    android.graphics.Canvas(out).apply {
        // JPEG kennt keine Transparenz – durchsichtige Stellen (PNG) würden sonst schwarz.
        drawColor(android.graphics.Color.WHITE)
        drawBitmap(part, null, android.graphics.Rect(0, 0, outW, outH), Paint(Paint.FILTER_BITMAP_FLAG))
    }
    return ByteArrayOutputStream().use { stream ->
        out.compress(Bitmap.CompressFormat.JPEG, 90, stream)
        stream.toByteArray()
    }
}
