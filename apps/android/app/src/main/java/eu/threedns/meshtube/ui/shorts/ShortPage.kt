package eu.threedns.meshtube.ui.shorts

import android.os.Build
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Comment
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.CastConnected
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.ThumbDown
import androidx.compose.material.icons.filled.ThumbUp
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material.icons.outlined.ThumbDown
import androidx.compose.material.icons.outlined.ThumbUp
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.LinearWavyProgressIndicator
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import eu.threedns.meshtube.player.ProgressLine
import androidx.compose.runtime.derivedStateOf
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.media3.common.Player
import androidx.media3.ui.compose.PlayerSurface
import androidx.media3.ui.compose.SURFACE_TYPE_TEXTURE_VIEW
import androidx.media3.ui.compose.modifiers.resizeWithContentScale
import androidx.media3.ui.compose.state.rememberPresentationState
import androidx.media3.ui.compose.state.rememberProgressStateWithTickInterval
import coil3.compose.AsyncImage
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.RichText
import eu.threedns.meshtube.ui.components.SubscribeButton
import eu.threedns.meshtube.ui.components.blurModifier
import eu.threedns.meshtube.ui.components.rememberObscuredModel
import eu.threedns.meshtube.ui.components.resolveUrl
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Tag
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import kotlin.math.roundToInt

/** Was eine Karte von außen braucht – gebündelt, damit der Pager nur eine Zeile weiterreicht. */
internal class ShortPageActions(
    val onTogglePause: () -> Unit,
    val onLike: (PublicVideo) -> Unit,
    val onDoubleTapLike: (PublicVideo) -> Unit,
    val onDislike: (PublicVideo) -> Unit,
    val onComments: (FeedEntry) -> Unit,
    val onShare: (PublicVideo) -> Unit,
    val onMenu: (PublicVideo) -> Unit,
    val onConfirmSensitive: (PublicVideo) -> Unit,
    val onPrevious: () -> Unit,
    val onNext: () -> Unit,
)

/** Schatten unter weißer Schrift: lesbar auch über hellen Videos. */
private val OverlayShadow = Shadow(Color.Black.copy(alpha = 0.6f), Offset(0f, 1f), 6f)

/**
 * Eine Karte des Swipe-Feeds: Video im Vollbild (Hochformat füllend, Querformat eingepasst), darüber Kanal, Titel,
 * Aktionsleiste und Fortschritt. Tippen = Pause/Weiter, Doppeltipp = Like mit Herz. Spielen oder stehen entscheidet
 * der Feed ([ShortsPlayerPool.setActive]); die Karte zeigt nur, was ihr Player tut.
 */
@Composable
internal fun ShortPage(
    entry: FeedEntry,
    index: Int,
    isActive: Boolean,
    pool: ShortsPlayerPool,
    paused: Boolean,
    gated: Boolean,
    myReaction: String?,
    overlayPadding: PaddingValues,
    videoFocus: FocusRequester,
    railFocus: FocusRequester,
    actions: ShortPageActions,
    /** Läuft dieser Short gerade am Fernseher: dessen Name (dann schweigt er hier, wie im Web). */
    castingOn: String? = null,
) {
    val video = entry.video
    val colors = MeshTubeTheme.colors
    val player = pool.playerFor(index)
    val holds = pool.holds(index, entry)
    var bursts by remember { mutableStateOf(listOf<HeartBurstSpec>()) }
    var burstSeq by remember { mutableLongStateOf(0L) }
    var expanded by rememberSaveable(entry.key) { mutableStateOf(false) }
    // Fernseher: Kanal/Abonnieren/Titel liegen IM Rechteck des Videos – die räumliche Suche findet sie von dort nicht.
    // Feste Verweise: ← vom Video zur Info, ↑ von der Info zurück aufs Video (die Leiste daneben findet sie selbst).
    val infoFocus = remember { FocusRequester() }
    LaunchedEffect(isActive) { if (!isActive) expanded = false }

    // Breite Querformat-Fläche (Tablet, Fernseher): das Video als 9:16-Bühne in der Mitte, die Leiste DANEBEN – sonst
    // stünden die Knöpfe am rechten Bildschirmrand und Kanal/Titel ganz links im Schwarz, weit weg vom Bild.
    BoxWithConstraints(Modifier.fillMaxSize().background(Color.Black)) {
        val stage = shortStageWidth(maxWidth, maxHeight)
        val rail: @Composable (Modifier) -> Unit = { m ->
            ShortRail(
                video = video,
                myReaction = myReaction,
                railFocus = railFocus,
                videoFocus = videoFocus,
                actions = actions,
                onComments = { actions.onComments(entry) },
                outside = stage != null,
                modifier = m,
            )
        }
        val frame = if (stage != null) {
            Modifier.align(Alignment.Center).width(stage).fillMaxHeight().padding(vertical = StageGap).clip(StageShape)
        } else {
            Modifier.fillMaxSize()
        }
        Box(frame.background(Color.Black).clipToBounds()) {
            ShortVideo(video, player, showSurface = holds && video.isReady, hidden = gated)

            // Bedienfläche über dem Video: Tippen, Doppeltippen, Fernbedienung (↑/↓ blättern, OK = Pause).
            val pauseLabel = stringResource(if (paused) R.string.shorts_play else R.string.shorts_pause)
            Box(
                Modifier
                    .fillMaxSize()
                    .semantics { contentDescription = pauseLabel }
                    .focusRequester(videoFocus)
                    .focusProperties {
                        right = railFocus
                        left = infoFocus
                    }
                    .onKeyEvent { event ->
                        if (event.type != KeyEventType.KeyDown) return@onKeyEvent false
                        when (event.key) {
                            Key.DirectionUp, Key.PageUp, Key.MediaPrevious -> { actions.onPrevious(); true }
                            Key.DirectionDown, Key.PageDown, Key.MediaNext -> { actions.onNext(); true }
                            Key.DirectionCenter, Key.Enter, Key.NumPadEnter, Key.MediaPlayPause, Key.Spacebar -> { actions.onTogglePause(); true }
                            else -> false
                        }
                    }
                    .focusable()
                    .pointerInput(entry.key, gated) {
                        if (gated) return@pointerInput
                        detectTapGestures(
                            onTap = { actions.onTogglePause() },
                            onDoubleTap = { at ->
                                bursts = bursts + HeartBurstSpec(burstSeq++, at)
                                actions.onDoubleTapLike(video)
                            },
                        )
                    },
            )

            // Läuft am Fernseher: Hinweis statt Wiedergabe-Symbol.
            if (isActive && castingOn != null) {
                Row(
                    Modifier.align(Alignment.Center).background(colors.scrim, RoundedCornerShape(24.dp)).padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Filled.CastConnected, null, tint = Color.White, modifier = Modifier.size(22.dp))
                    Spacer(Modifier.width(10.dp))
                    Text(stringResource(R.string.cast_playing_on, castingOn), color = Color.White, style = MaterialTheme.typography.titleSmall)
                }
            }

            // Großes Wiedergabe-Symbol, solange angehalten (springt beim Antippen auf bzw. zu).
            AnimatedVisibility(
                visible = isActive && paused && !gated && video.isReady && castingOn == null,
                enter = scaleIn(initialScale = 0.6f) + fadeIn(),
                exit = scaleOut(targetScale = 1.3f) + fadeOut(),
                modifier = Modifier.align(Alignment.Center),
            ) {
                Box(Modifier.size(76.dp).background(colors.scrim, CircleShape), contentAlignment = Alignment.Center) {
                    Icon(Icons.Filled.PlayArrow, null, tint = Color.White, modifier = Modifier.size(48.dp))
                }
            }
            bursts.forEach { b -> key(b.id) { HeartBurst(b.at) { bursts = bursts.filterNot { it.id == b.id } } } }

            // Kontrast-Verlauf unten: weiße Schrift bleibt lesbar, egal wie hell das Video ist.
            Box(
                Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .fillMaxHeight(0.4f)
                    .background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = 0.7f)))),
            )

            if (!video.isReady) PendingState(video, Modifier.align(Alignment.Center))
            if (video.isReady && pool.failed(index, entry)) FailedState({ pool.retry(index) }, Modifier.align(Alignment.Center))

            Column(
                Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .padding(if (stage != null) PaddingValues() else overlayPadding),
            ) {
                Row(verticalAlignment = Alignment.Bottom, modifier = Modifier.fillMaxWidth()) {
                    ShortInfo(
                        video = video,
                        expanded = expanded,
                        onToggleExpanded = { expanded = !expanded },
                        onSeek = { seconds -> player.seekTo(seconds * 1000) },
                        infoFocus = infoFocus,
                        videoFocus = videoFocus,
                        modifier = Modifier.weight(1f).padding(start = 12.dp, end = 8.dp, bottom = 12.dp),
                    )
                    if (stage == null) rail(Modifier.padding(end = 8.dp, bottom = 12.dp))
                }
                if (isActive && holds && video.isReady) ShortProgress(player) else Spacer(Modifier.height(ProgressTouchHeight))
            }

            if (gated) SensitiveGate(video) { actions.onConfirmSensitive(video) }
        }
        if (stage != null) {
            Box(
                Modifier
                    .align(Alignment.BottomCenter)
                    .offset(x = (stage + StageRailWidth) / 2 + StageGap)
                    .width(StageRailWidth)
                    .padding(bottom = StageGap + ProgressTouchHeight + 12.dp),
                contentAlignment = Alignment.BottomCenter,
            ) { rail(Modifier) }
        }
    }
}

/**
 * Breite der Video-Bühne, wenn die Fläche quer liegt und hoch genug ist (Tablet, Fernseher): 9:16 über die ganze Höhe,
 * daneben die Leiste. `null` = Video über die ganze Fläche, Leiste darüber (Handy, Hochformat, Handy quer – dort wäre
 * eine 9:16-Bühne zu schmal für Kanal, Titel und Abonnieren).
 */
internal fun shortStageWidth(width: Dp, height: Dp): Dp? {
    if (width <= height) return null
    val stage = (height - StageGap * 2) * (9f / 16f)
    if (stage < StageMinWidth || stage + (StageRailWidth + StageGap) * 2 > width) return null
    return stage
}

internal val StageGap = 12.dp
private val StageRailWidth = 72.dp
private val StageMinWidth = 280.dp
private val StageShape = RoundedCornerShape(16.dp)

/** Video-Fläche mit Vorschaubild davor, bis das erste Bild da ist; Hochformat füllt, Querformat bleibt ganz sichtbar. */
@Composable
private fun BoxScope.ShortVideo(video: PublicVideo, player: Player, showSurface: Boolean, hidden: Boolean) {
    val thumb = resolveUrl(video.thumbnailUrl)
    BoxWithConstraints(Modifier.matchParentSize()) {
        val containerPortrait = maxHeight > maxWidth
        val containerAspect = if (maxHeight.value > 0) maxWidth.value / maxHeight.value else 9f / 16f
        val presentation = rememberPresentationState(player)
        val size = presentation.videoSizeDp
        val videoAspect = size?.let { if (it.height > 0) it.width / it.height else null }
        val scale = shortContentScale(videoAspect ?: (9f / 16f), containerAspect, containerPortrait)
        val blurred = Modifier.blurModifier(hidden, 32.dp)
        if (showSurface && !hidden) {
            PlayerSurface(
                player = player,
                surfaceType = SURFACE_TYPE_TEXTURE_VIEW,
                modifier = Modifier.align(Alignment.Center).resizeWithContentScale(scale, size),
            )
        }
        // Vorschaubild, bis der Player das erste Bild zeigt (bzw. ganz, solange der Warnschirm steht).
        if (!showSurface || hidden || presentation.coverSurface) {
            AsyncImage(
                model = rememberObscuredModel(thumb, hidden),
                contentDescription = null,
                // Dieselbe Regel wie das Video (bis das Format bekannt ist, als 9:16) – sonst spränge das Bild beim Start.
                contentScale = scale,
                modifier = Modifier.fillMaxSize().then(blurred),
            )
        }
    }
}

/**
 * Füllen (beschneiden) nur, wenn Video und Fläche beide hochkant sind und ähnlich geschnitten – sonst ginge zu viel
 * vom Bild verloren (Querformat-Short, Tablet quer): dann eingepasst mit schwarzem Rand.
 *
 * Wie bei YouTube werden die SEITEN praktisch nie beschnitten ([MAX_SIDE_CROP]): Ist die Fläche schmaler als das Video
 * (Swipe-Feed ohne untere Leiste auf einem hohen Handy: ~0,48 gegen 9:16 = 0,56), kostete „Füllen“ links und rechts je
 * rund 8 % – genau dort stehen die Texte vieler Shorts. Dann lieber die volle Breite mit Rand oben und unten. Ist die
 * Fläche breiter (Reiter mit Leiste, Tablet hochkant), darf oben/unten etwas wegfallen ([MAX_TOP_BOTTOM_CROP]).
 */
internal fun shortContentScale(videoAspect: Float, containerAspect: Float, containerPortrait: Boolean): ContentScale {
    if (videoAspect >= 1f || !containerPortrait || containerAspect <= 0f) return ContentScale.Fit
    val crop = if (videoAspect > containerAspect) {
        videoAspect / containerAspect <= MAX_SIDE_CROP
    } else {
        containerAspect / videoAspect <= MAX_TOP_BOTTOM_CROP
    }
    return if (crop) ContentScale.Crop else ContentScale.Fit
}

/** Höchstens so viel breiter darf das gefüllte Bild als die Fläche sein (4 % = je 2 % pro Seite). */
private const val MAX_SIDE_CROP = 1.04f

/** Höchstens so viel höher darf das gefüllte Bild als die Fläche sein (oben/unten zusammen 15 %). */
private const val MAX_TOP_BOTTOM_CROP = 1.15f

private data class HeartBurstSpec(val id: Long, val at: Offset)

/** Herz an der Stelle des Doppeltipps: springt auf, steigt und verblasst. */
@Composable
private fun HeartBurst(at: Offset, onDone: () -> Unit) {
    val progress = remember { Animatable(0f) }
    LaunchedEffect(Unit) {
        progress.animateTo(1f, tween(durationMillis = 850))
        onDone()
    }
    val t = progress.value
    val scale = if (t < 0.2f) 0.5f + t / 0.2f * 0.75f else 1.25f - (t - 0.2f) * 0.3f
    val alpha = if (t < 0.6f) 1f else 1f - (t - 0.6f) / 0.4f
    val sizePx = with(LocalDensity.current) { HeartSize.toPx() }
    val rise = with(LocalDensity.current) { 48.dp.toPx() } * t
    Icon(
        Icons.Filled.Favorite,
        contentDescription = null,
        tint = MeshTubeTheme.colors.live,
        modifier = Modifier
            .offset { IntOffset((at.x - sizePx / 2).roundToInt(), (at.y - sizePx / 2 - rise).roundToInt()) }
            .size(HeartSize)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
                this.alpha = alpha.coerceIn(0f, 1f)
                rotationZ = -12f + 12f * t
            },
    )
}

private val HeartSize = 96.dp

/** Kanal, Abonnieren, Titel (aufklappbar: ganzer Titel, Tags, Beschreibung) und Aufrufe. */
@Composable
private fun ShortInfo(
    video: PublicVideo,
    expanded: Boolean,
    onToggleExpanded: () -> Unit,
    onSeek: (Long) -> Unit,
    infoFocus: FocusRequester,
    videoFocus: FocusRequester,
    modifier: Modifier = Modifier,
) {
    val nav = LocalNavigator.current
    val white = TextStyle(color = Color.White, shadow = OverlayShadow)
    Column(modifier.animateContentSize(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                Modifier
                    .weight(1f, fill = false)
                    .focusRequester(infoFocus)
                    .focusProperties { up = videoFocus }
                    .clip(RoundedCornerShape(20.dp))
                    .clickable { nav.openChannel(video) }
                    .padding(end = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ChannelAvatar(video.channel.avatarUrl, video.channel.name, 34.dp, live = video.channel.live)
                Spacer(Modifier.width(8.dp))
                Text(
                    if (video.remote) video.channel.handle else "@${video.channel.handle}",
                    style = MaterialTheme.typography.titleSmall.merge(white),
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            // Föderierte Kanäle abonniert man auf ihrer Kanalseite (per Handle), nicht per lokaler Kanal-ID.
            if (!video.remote) SubscribeButton(video.channel.id)
        }
        Text(
            video.title,
            style = MaterialTheme.typography.bodyMedium.merge(white),
            maxLines = if (expanded) Int.MAX_VALUE else 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.clip(RoundedCornerShape(6.dp)).clickable(onClick = onToggleExpanded),
        )
        val time = video.publishedAt ?: video.createdAt.takeIf { it > 0 }
        Text(
            listOfNotNull(Format.views(video.views), time?.let { Format.relative(it) }).joinToString(" · "),
            style = MaterialTheme.typography.labelMedium.merge(white),
            color = MeshTubeTheme.colors.onVideoVariant,
        )
        if (expanded) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .heightIn(max = 260.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(MeshTubeTheme.colors.scrim)
                    .verticalScroll(rememberScrollState())
                    .padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (video.tags.isNotEmpty()) {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        video.tags.forEach { tag ->
                            Text(
                                "#$tag",
                                style = MaterialTheme.typography.labelLarge,
                                color = Color.White,
                                modifier = Modifier.clip(RoundedCornerShape(6.dp)).clickable { nav.open(Tag(tag)) },
                            )
                        }
                    }
                }
                if (video.description.isNotBlank()) {
                    RichText(
                        video.description,
                        style = MaterialTheme.typography.bodyMedium,
                        color = Color.White,
                        markdown = true,
                        onTimestamp = { seconds -> onSeek(seconds) },
                    )
                } else {
                    Text(stringResource(R.string.shorts_no_description), style = MaterialTheme.typography.bodyMedium, color = MeshTubeTheme.colors.onVideoVariant)
                }
                Text(
                    stringResource(R.string.common_show_less),
                    style = MaterialTheme.typography.labelLarge,
                    color = Color.White,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.clip(RoundedCornerShape(6.dp)).clickable(onClick = onToggleExpanded),
                )
            }
        }
    }
}

/** Aktionsleiste rechts: Like, Dislike, Kommentare, Teilen, Menü – weiße Symbole auf dunkler Fläche. */
@Composable
private fun ShortRail(
    video: PublicVideo,
    myReaction: String?,
    railFocus: FocusRequester,
    videoFocus: FocusRequester,
    actions: ShortPageActions,
    onComments: () -> Unit,
    outside: Boolean,
    modifier: Modifier = Modifier,
) {
    // Neben dem Video (Bühne) liegen die Knöpfe auf Schwarz: dort heller Grund statt des dunklen Schleiers.
    val container = if (outside) Color.White.copy(alpha = 0.12f) else MeshTubeTheme.colors.scrim
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
        val liked = myReaction == "like"
        val disliked = myReaction == "dislike"
        RailButton(
            container = container,
            icon = if (liked) Icons.Filled.ThumbUp else Icons.Outlined.ThumbUp,
            label = if (video.likes > 0) Format.compact(video.likes) else stringResource(R.string.shorts_like),
            description = stringResource(R.string.shorts_like),
            selected = liked,
            modifier = Modifier.focusRequester(railFocus).focusProperties { left = videoFocus },
        ) { actions.onLike(video) }
        RailButton(
            container = container,
            icon = if (disliked) Icons.Filled.ThumbDown else Icons.Outlined.ThumbDown,
            label = stringResource(R.string.shorts_dislike),
            description = stringResource(R.string.shorts_dislike),
            selected = disliked,
            modifier = Modifier.focusProperties { left = videoFocus },
        ) { actions.onDislike(video) }
        RailButton(
            container = container,
            icon = Icons.AutoMirrored.Outlined.Comment,
            label = if (video.commentsCount > 0) Format.compact(video.commentsCount) else stringResource(R.string.shorts_comments),
            description = stringResource(R.string.shorts_comments),
            modifier = Modifier.focusProperties { left = videoFocus },
            onClick = onComments,
        )
        RailButton(
            container = container,
            icon = Icons.Outlined.Share,
            label = stringResource(R.string.common_share),
            description = stringResource(R.string.common_share),
            modifier = Modifier.focusProperties { left = videoFocus },
        ) { actions.onShare(video) }
        RailButton(
            container = container,
            icon = Icons.Filled.MoreVert,
            label = null,
            description = stringResource(R.string.video_menu),
            modifier = Modifier.focusProperties { left = videoFocus },
        ) { actions.onMenu(video) }
    }
}

@Composable
private fun RailButton(
    container: Color,
    icon: ImageVector,
    label: String?,
    description: String,
    modifier: Modifier = Modifier,
    selected: Boolean = false,
    onClick: () -> Unit,
) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        FilledIconButton(
            onClick = onClick,
            colors = IconButtonDefaults.filledIconButtonColors(
                containerColor = if (selected) MaterialTheme.colorScheme.primary else container,
                contentColor = if (selected) MaterialTheme.colorScheme.onPrimary else Color.White,
            ),
            shapes = IconButtonDefaults.shapes(),
            // Sichtbar etwas kleiner als ein Standard-Knopf (sonst deckt die Leiste zu viel vom Bild ab); die
            // Tippfläche bleibt 48 dp – Compose erweitert sie für Knöpfe von selbst.
            modifier = modifier.size(ShortButtonSize),
        ) { Icon(icon, description, Modifier.size(ShortIconSize)) }
        if (label != null) {
            Text(
                label,
                style = MaterialTheme.typography.labelSmall.merge(TextStyle(shadow = OverlayShadow)),
                color = Color.White,
                maxLines = 1,
            )
        }
    }
}

/** Knöpfe auf dem Short (Leiste rechts, Zurück/Ton oben): etwas kleiner als Standard, damit weniger Bild verdeckt ist. */
internal val ShortButtonSize = 40.dp
internal val ShortIconSize = 22.dp
private val ProgressTouchHeight = 20.dp

/**
 * Dünne Fortschrittsleiste ganz unten; Antippen oder Ziehen springt (beim Ziehen wird sie dicker). Die Position liest
 * erst das Zeichnen ([ProgressLine]) – sie tickt 10× je Sekunde. Für TalkBack wie die Leiste der Watch-Seite: Stand in
 * 1-%-Schritten und „Fortschritt setzen“.
 */
@Composable
private fun ShortProgress(player: Player) {
    val progress = rememberProgressStateWithTickInterval(player, 100L)
    val duration = progress.durationMs.takeIf { it > 0 } ?: 0L
    var dragging by remember { mutableStateOf(false) }
    var dragFraction by remember { mutableFloatStateOf(0f) }
    val fraction: () -> Float = {
        when {
            dragging -> dragFraction
            duration > 0 -> (progress.currentPositionMs.toFloat() / duration).coerceIn(0f, 1f)
            else -> 0f
        }
    }
    val coarse by remember(progress, duration) { derivedStateOf { (fraction() * 100).roundToInt() / 100f } }
    val label = stringResource(R.string.shorts_progress)
    Box(
        Modifier
            .fillMaxWidth()
            .height(ProgressTouchHeight)
            .semantics {
                contentDescription = label
                progressBarRangeInfo = ProgressBarRangeInfo(coarse, 0f..1f)
                setProgress { value ->
                    if (duration <= 0) return@setProgress false
                    player.seekTo((value.coerceIn(0f, 1f) * duration).toLong())
                    true
                }
            }
            .pointerInput(duration) {
                if (duration <= 0) return@pointerInput
                detectTapGestures { at -> player.seekTo((at.x / size.width * duration).toLong().coerceIn(0, duration)) }
            }
            .pointerInput(duration) {
                if (duration <= 0) return@pointerInput
                detectHorizontalDragGestures(
                    onDragStart = { at ->
                        dragging = true
                        dragFraction = (at.x / size.width).coerceIn(0f, 1f)
                    },
                    onDragEnd = {
                        player.seekTo((dragFraction * duration).toLong())
                        dragging = false
                    },
                    onDragCancel = { dragging = false },
                    onHorizontalDrag = { change, _ ->
                        change.consume()
                        dragFraction = (change.position.x / size.width).coerceIn(0f, 1f)
                    },
                )
            },
        contentAlignment = Alignment.BottomCenter,
    ) {
        ProgressLine(
            fraction = fraction,
            track = Color.White.copy(alpha = 0.3f),
            color = Color.White,
            modifier = Modifier.fillMaxWidth().height(if (dragging) 6.dp else 3.dp),
        )
    }
}

/** Eigener Short in Verarbeitung: Fortschritt statt Player (der Feed fragt alle 3 s nach). */
@Composable
private fun PendingState(video: PublicVideo, modifier: Modifier = Modifier) {
    Column(
        modifier.padding(32.dp).background(MeshTubeTheme.colors.scrim, RoundedCornerShape(20.dp)).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (video.status == "failed") {
            Icon(Icons.Outlined.WarningAmber, null, tint = Color.White, modifier = Modifier.size(40.dp))
            Text(stringResource(R.string.shorts_processing_failed), color = Color.White, style = MaterialTheme.typography.titleSmall)
        } else {
            LoadingIndicator(color = Color.White)
            val percent = video.processingProgress?.roundToInt()
            Text(
                when {
                    video.status == "processing" && percent != null -> stringResource(R.string.shorts_processing_percent, percent)
                    video.status == "processing" -> stringResource(R.string.shorts_processing)
                    else -> stringResource(R.string.shorts_queued)
                },
                color = Color.White,
                style = MaterialTheme.typography.titleSmall,
            )
            if (video.status == "processing" && percent != null) {
                LinearWavyProgressIndicator(progress = { percent / 100f }, modifier = Modifier.width(160.dp))
            }
        }
    }
}

@Composable
private fun FailedState(onRetry: () -> Unit, modifier: Modifier = Modifier) {
    Column(
        modifier.padding(32.dp).background(MeshTubeTheme.colors.scrim, RoundedCornerShape(20.dp)).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(Icons.Outlined.WarningAmber, null, tint = Color.White, modifier = Modifier.size(40.dp))
        Text(stringResource(R.string.shorts_playback_failed), color = Color.White, style = MaterialTheme.typography.titleSmall)
        Button(onClick = onRetry, shapes = ButtonDefaults.shapes()) { Text(stringResource(R.string.common_retry)) }
    }
}

/** Warnschirm vor sensiblen Shorts: Wiedergabe erst nach Bestätigung (je Video). */
@Composable
private fun BoxScope.SensitiveGate(video: PublicVideo, onConfirm: () -> Unit) {
    Box(
        Modifier
            .matchParentSize()
            .background(Color.Black.copy(alpha = 0.82f))
            .pointerInput(Unit) { detectTapGestures { } },
        contentAlignment = Alignment.Center,
    ) {
        Column(
            Modifier.padding(32.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Icon(Icons.Outlined.WarningAmber, null, tint = Color.White, modifier = Modifier.size(44.dp))
            Text(
                stringResource(
                    when (video.sensitiveType) {
                        "violent" -> R.string.shorts_sensitive_violent
                        "sexual" -> R.string.shorts_sensitive_sexual
                        else -> R.string.shorts_sensitive_other
                    },
                ),
                color = Color.White,
                style = MaterialTheme.typography.titleMedium,
            )
            Text(
                stringResource(R.string.shorts_sensitive_message),
                color = MeshTubeTheme.colors.onVideoVariant,
                style = MaterialTheme.typography.bodyMedium,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center,
            )
            Spacer(Modifier.height(4.dp))
            Button(onClick = onConfirm, shapes = ButtonDefaults.shapes()) { Text(stringResource(R.string.shorts_sensitive_watch)) }
        }
    }
}
