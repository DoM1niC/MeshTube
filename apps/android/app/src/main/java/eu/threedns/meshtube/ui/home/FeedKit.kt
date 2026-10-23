package eu.threedns.meshtube.ui.home

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridItemScope
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarScrollBehavior
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.compose.AsyncImage
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.Category
import eu.threedns.meshtube.data.api.LiveStream
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.player.MiniPlayer
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.LiveBadge
import eu.threedns.meshtube.ui.components.LoadingFooter
import eu.threedns.meshtube.ui.components.Pager
import eu.threedns.meshtube.ui.components.ShortCard
import eu.threedns.meshtube.ui.components.VideoThumbnail
import eu.threedns.meshtube.ui.components.errorText
import eu.threedns.meshtube.ui.components.resolveUrl
import eu.threedns.meshtube.ui.components.videoMeta
import eu.threedns.meshtube.ui.nav.LiveWatch
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Login
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import kotlin.math.ceil
import kotlin.math.max

/*
 * Bausteine für alles, was Videos auflistet (Startseite, Abos, Kanal, Suche, Tag, Bibliothek): adaptives Raster,
 * Abschnittstitel, waagerechte Reihen (Shorts, Videos, Live), Anmelde-Karte, Fuß einer blätterbaren Liste.
 */

/** Ab dieser Fensterbreite gilt die Darstellung als „breit“ (Tablet, Querformat): Raster statt Liste. */
private val WIDE_FROM = 600.dp

/** Breite Darstellung (Tablet, Querformat, Fernseher). Fensterbreite statt Bildschirm – auch im geteilten Bildschirm richtig. */
@Composable
fun isWideLayout(): Boolean {
    val container = LocalContainer.current
    val width = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.width.toDp() }
    return container.isTv || width >= WIDE_FROM
}

/**
 * Spalten für Videokarten: auf dem Handy eine (große Karten wie bei YouTube), sonst so viele Spalten von mindestens
 * [minWidth] dp, wie in [available] dp passen – dieselbe Rechnung wie `GridCells.Adaptive`. Selbst gerechnet, weil die
 * Reihen dazwischen (Shorts, Live) genau an einem Zeilenende stehen müssen, sonst bliebe eine Lücke in der Zeile davor.
 */
fun videoColumns(available: Float, wide: Boolean, minWidth: Float = 320f, spacing: Float = 16f, phoneColumns: Int = 1): Int =
    if (!wide) phoneColumns else max(phoneColumns, ((available + spacing) / (minWidth + spacing)).toInt())

/**
 * Wo im Raster die Reihen zwischen den Videos stehen: nach ungefähr [first] bzw. weiteren [second] Einträgen, auf das
 * Zeilenende bei [columns] Spalten aufgerundet und höchstens [size] (bei kurzen Listen direkt dahinter).
 */
fun rowBreaks(columns: Int, size: Int, first: Int = 4, second: Int = 8): Pair<Int, Int> {
    fun roundUp(n: Int) = (ceil(n / columns.toDouble()) * columns).toInt()
    val a = roundUp(first).coerceAtMost(size)
    val b = (a + roundUp(second)).coerceAtMost(size)
    return a to b
}

/** Seitenrand des Rasters – Reihen, die waagerecht scrollen, ragen damit bis an den Bildschirmrand ([bleed]). */
val LocalGutter = compositionLocalOf { 16.dp }

/**
 * Inhalt bis an beide Ränder ziehen, obwohl er in einem eingerückten Raster steht: Waagerechte Reihen scrollen sonst
 * sichtbar an der Einrückung vorbei ab. Der Inhalt bekommt den Rand dann selbst (contentPadding der Reihe).
 */
fun Modifier.bleed(gutter: Dp): Modifier = layout { measurable, constraints ->
    val extra = gutter.roundToPx() * 2
    val placeable = measurable.measure(
        constraints.copy(
            minWidth = (constraints.minWidth + extra).coerceAtLeast(0),
            maxWidth = if (constraints.hasBoundedWidth) constraints.maxWidth + extra else constraints.maxWidth,
        ),
    )
    val width = (placeable.width - extra).coerceAtLeast(0)
    layout(width, placeable.height) { placeable.place(-gutter.roundToPx(), 0) }
}

/** Ein Eintrag über die ganze Breite des Rasters (Titel, Reihen, Zustände). */
fun LazyGridScope.fullItem(key: Any, contentType: Any? = null, content: @Composable LazyGridItemScope.() -> Unit) =
    item(key = key, span = { GridItemSpan(maxLineSpan) }, contentType = contentType, content = content)

/**
 * Adaptives Videoraster: Handy eine Spalte mit großen Karten, ab 600 dp Spalten zu mindestens [minColumnWidth]
 * (wie `GridCells.Adaptive(320.dp)`). [contentPadding] = Abstände von außen (Leisten); der Seitenrand kommt dazu.
 * [phoneColumns] = Spalten auf dem Handy (Shorts-Raster: 3). [content] bekommt die Spaltenzahl, um Reihen an
 * Zeilenenden zu setzen.
 */
@Composable
fun VideoGrid(
    state: LazyGridState,
    modifier: Modifier = Modifier,
    contentPadding: PaddingValues = PaddingValues(),
    minColumnWidth: Dp = 320.dp,
    phoneColumns: Int = 1,
    content: LazyGridScope.(columns: Int) -> Unit,
) {
    val wide = isWideLayout()
    val direction = LocalLayoutDirection.current
    val gutter = if (wide) 24.dp else 12.dp
    BoxWithConstraints(modifier.fillMaxSize()) {
        val start = contentPadding.calculateStartPadding(direction)
        val end = contentPadding.calculateEndPadding(direction)
        val spacing = if (phoneColumns > 1 && !wide) 8.dp else 16.dp
        val columns = videoColumns((maxWidth - start - end - gutter * 2).value, wide, minColumnWidth.value, spacing.value, phoneColumns)
        CompositionLocalProvider(LocalGutter provides gutter) {
            LazyVerticalGrid(
                columns = GridCells.Fixed(columns),
                state = state,
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(
                    start = start + gutter,
                    end = end + gutter,
                    top = contentPadding.calculateTopPadding(),
                    bottom = contentPadding.calculateBottomPadding() + 16.dp,
                ),
                horizontalArrangement = Arrangement.spacedBy(spacing),
            ) { content(columns) }
        }
    }
}

/** Abstand unter einer Videokarte im Raster (statt verticalArrangement: leere Einträge bekämen sonst auch Abstand). */
val CardSpacing = Modifier.padding(bottom = 20.dp)

/** Titel eines Abschnitts mit optionalem Symbol und „Alle“ rechts. */
@Composable
fun SectionHeader(
    title: String,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    iconTint: Color = MaterialTheme.colorScheme.primary,
    action: String? = null,
    onAction: (() -> Unit)? = null,
) {
    Row(
        modifier
            .fillMaxWidth()
            .padding(top = 12.dp, bottom = 8.dp)
            .height(40.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) {
            Icon(icon, null, tint = iconTint, modifier = Modifier.size(22.dp))
            Spacer(Modifier.width(10.dp))
        }
        Text(
            title,
            style = MaterialTheme.typography.titleLarge,
            fontWeight = FontWeight.Bold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        if (onAction != null) TextButton(onClick = onAction) { Text(action ?: stringResource(R.string.home_show_all)) }
    }
}

/** Schlüssel für Einträge, die lokal UND föderiert sein können (die IDs stammen aus verschiedenen Räumen). */
fun videoKey(video: PublicVideo): String = (if (video.remote) "r:" else "l:") + video.id

/** Waagerechte Reihe von Short-Kacheln. */
@Composable
fun ShortsShelf(
    videos: List<PublicVideo>,
    onOpen: (PublicVideo) -> Unit,
    modifier: Modifier = Modifier,
    onMenu: ((PublicVideo) -> Unit)? = null,
) {
    val gutter = LocalGutter.current
    val width = if (isWideLayout()) 180.dp else 148.dp
    val list = videos.distinctBy(::videoKey)
    LazyRow(
        modifier.bleed(gutter),
        contentPadding = PaddingValues(horizontal = gutter),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        items(list, key = ::videoKey) { video ->
            ShortCard(
                video,
                onClick = { onOpen(video) },
                modifier = Modifier.width(width),
                onMenu = onMenu?.let { menu -> { menu(video) } },
            )
        }
    }
}

/** Waagerechte Reihe kleiner Videokarten (Verlauf, Kanal-Übersicht, Fediverse). */
@Composable
fun VideoShelf(
    videos: List<PublicVideo>,
    onOpen: (PublicVideo) -> Unit,
    modifier: Modifier = Modifier,
    onMenu: ((PublicVideo) -> Unit)? = null,
    showChannel: Boolean = true,
    cardWidth: Dp = if (isWideLayout()) 280.dp else 224.dp,
) {
    val gutter = LocalGutter.current
    val list = videos.distinctBy(::videoKey)
    LazyRow(
        modifier.bleed(gutter),
        contentPadding = PaddingValues(horizontal = gutter),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        items(list, key = ::videoKey) { video ->
            CompactVideoCard(
                video,
                onClick = { onOpen(video) },
                modifier = Modifier.width(cardWidth),
                onMenu = onMenu?.let { menu -> { menu(video) } },
                showChannel = showChannel,
            )
        }
    }
}

/** Kleine Videokarte für Reihen: Vorschaubild, darunter Titel und Kanal/Aufrufe. */
@Composable
fun CompactVideoCard(
    video: PublicVideo,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    onMenu: (() -> Unit)? = null,
    showChannel: Boolean = true,
) {
    Column(
        modifier
            .clip(RoundedCornerShape(12.dp))
            .combinedClickable(onClick = onClick, onLongClick = onMenu),
    ) {
        VideoThumbnail(video, Modifier.fillMaxWidth(), widthHint = 320)
        Row(Modifier.padding(top = 8.dp, bottom = 4.dp), verticalAlignment = Alignment.Top) {
            Column(Modifier.weight(1f)) {
                Text(video.title, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text(
                    videoMeta(video, showChannel),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (onMenu != null) {
                IconButton(onClick = onMenu, modifier = Modifier.size(32.dp)) {
                    Icon(Icons.Filled.MoreVert, stringResource(R.string.video_menu), Modifier.size(18.dp))
                }
            }
        }
    }
}

/** Reihe laufender Livestreams („Jetzt live“). Antippen öffnet den Stream. */
@Composable
fun LiveShelf(streams: List<LiveStream>, modifier: Modifier = Modifier) {
    val gutter = LocalGutter.current
    val nav = LocalNavigator.current
    val width = if (isWideLayout()) 320.dp else 280.dp
    LazyRow(
        modifier.bleed(gutter),
        contentPadding = PaddingValues(horizontal = gutter),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        items(streams.distinctBy { it.id }, key = { "live:" + it.id }) { stream ->
            LiveCard(stream, onClick = { nav.open(LiveWatch(stream.channel.handle)) }, modifier = Modifier.width(width))
        }
    }
}

/** Karte eines laufenden Livestreams: Standbild mit LIVE und Zuschauerzahl, darunter Kanal und Titel. */
@Composable
fun LiveCard(stream: LiveStream, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val colors = MeshTubeTheme.colors
    Column(
        modifier
            .clip(RoundedCornerShape(16.dp))
            .clickable(onClick = onClick),
    ) {
        Box(
            Modifier
                .fillMaxWidth()
                .aspectRatio(16f / 9f)
                .clip(RoundedCornerShape(12.dp))
                .background(colors.placeholder),
        ) {
            // Gesperrte Streams liefern kein Standbild – dann das Kanalbild als Fläche.
            AsyncImage(
                model = resolveUrl(stream.thumbnailUrl ?: stream.channel.avatarUrl),
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
            LiveBadge(Modifier.align(Alignment.TopStart).padding(8.dp))
            Row(
                Modifier
                    .align(Alignment.BottomEnd)
                    .padding(8.dp)
                    .background(colors.scrim, RoundedCornerShape(4.dp))
                    .padding(horizontal = 6.dp, vertical = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (stream.locked) {
                    Icon(Icons.Outlined.Lock, stringResource(R.string.home_live_locked), tint = Color.White, modifier = Modifier.size(12.dp))
                    Spacer(Modifier.width(4.dp))
                }
                Icon(Icons.Outlined.Person, null, tint = Color.White, modifier = Modifier.size(12.dp))
                Spacer(Modifier.width(3.dp))
                Text(
                    pluralStringResource(R.plurals.home_live_viewers, stream.viewers.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), Format.compact(stream.viewers)),
                    color = Color.White,
                    style = MaterialTheme.typography.labelSmall,
                )
            }
        }
        Row(Modifier.padding(top = 10.dp, bottom = 4.dp), verticalAlignment = Alignment.Top) {
            ChannelAvatar(stream.channel.avatarUrl, stream.channel.name, 36.dp, live = true, modifier = Modifier.padding(end = 12.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    stream.title.ifBlank { stream.channel.name },
                    style = MaterialTheme.typography.titleSmall,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(stream.channel.name, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
            }
        }
    }
}

/**
 * Hinweis für Gäste mit „Anmelden“ (und „Konto erstellen“, wenn die Instanz Registrierungen erlaubt) – statt einer
 * leeren Seite, wo es ohne Konto nichts zu sehen gibt.
 */
@Composable
fun LoginPrompt(title: String, text: String, icon: ImageVector, modifier: Modifier = Modifier) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val config by container.account.config.collectAsStateWithLifecycle()
    Card(
        modifier.widthIn(max = 560.dp).fillMaxWidth(),
        shape = RoundedCornerShape(28.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainer),
    ) {
        Column(
            Modifier.fillMaxWidth().padding(28.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Surface(shape = CircleShape, color = MaterialTheme.colorScheme.primaryContainer, modifier = Modifier.size(64.dp)) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(icon, null, tint = MaterialTheme.colorScheme.onPrimaryContainer, modifier = Modifier.size(32.dp))
                }
            }
            Text(title, style = MaterialTheme.typography.titleLarge, textAlign = TextAlign.Center)
            Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
            Spacer(Modifier.height(4.dp))
            Button(onClick = { nav.open(Login()) }, shapes = ButtonDefaults.shapes()) { Text(stringResource(R.string.common_sign_in)) }
            val c = config
            if (c != null && c.registrationOpen && c.auth.local) {
                TextButton(onClick = { nav.open(Login(register = true)) }) { Text(stringResource(R.string.home_create_account)) }
            }
        }
    }
}

/** Fuß einer blätterbaren Liste: Ladeanzeige beim Nachladen, bei einem Fehler die Meldung mit „Erneut versuchen“. */
@Composable
fun PagerFooter(pager: Pager<*>, modifier: Modifier = Modifier) {
    when {
        pager.items.isEmpty() -> Unit
        pager.loading -> LoadingFooter(modifier)
        pager.error != null -> Column(
            modifier.fillMaxWidth().padding(16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                errorText(pager.error),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
            )
            TextButton(onClick = { pager.loadMore() }) { Text(stringResource(R.string.common_retry)) }
        }
    }
}

/** Titelleiste mit Zurück für eigene Bildschirme. */
@Composable
fun BackTopBar(
    title: String,
    actions: @Composable RowScope.() -> Unit = {},
    scrollBehavior: TopAppBarScrollBehavior? = null,
) {
    val nav = LocalNavigator.current
    TopAppBar(
        title = { Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
        navigationIcon = {
            IconButton(onClick = nav::back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back)) }
        },
        actions = actions,
        scrollBehavior = scrollBehavior,
    )
}

/**
 * Gerüst für eigene Bildschirme: Titelleiste mit Zurück, unten der Miniplayer (läuft ein Video weiter, bleibt es wie
 * bei YouTube auch auf Kanal-, Such- und Listenseiten sichtbar).
 */
@Composable
fun ListScaffold(
    title: String,
    actions: @Composable RowScope.() -> Unit = {},
    scrollBehavior: TopAppBarScrollBehavior? = null,
    floatingActionButton: @Composable () -> Unit = {},
    content: @Composable (PaddingValues) -> Unit,
) {
    Scaffold(
        modifier = if (scrollBehavior != null) Modifier.nestedScroll(scrollBehavior.nestedScrollConnection) else Modifier,
        topBar = { BackTopBar(title, actions, scrollBehavior) },
        bottomBar = { MiniPlayer(Modifier.navigationBarsPadding()) },
        floatingActionButton = floatingActionButton,
        content = content,
    )
}

/** Lesbare Breite für Listen auf großen Bildschirmen (Zeilen über 1600 dp sähen verloren aus). */
fun Modifier.readableWidth(): Modifier = this.widthIn(max = 840.dp).fillMaxWidth()

/** Box, die eine Liste mit [readableWidth] mittig hält. */
@Composable
fun CenteredColumn(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Box(modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) { content() }
}

/** Anzeigename einer Kategorie in der Sprache der App (Standardkategorien übersetzt, umbenannte wie vom Admin). */
@Composable
fun categoryLabel(category: Category): String {
    val res = CategoryNames.resource(category.slug, category.name)
    return if (res != null) stringResource(res) else category.name
}
