package eu.threedns.meshtube.ui.studio.videos

import androidx.activity.compose.BackHandler
import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.DriveFileMove
import androidx.compose.material.icons.automirrored.outlined.Sort
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.outlined.Category
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.CloudUpload
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Download
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Group
import androidx.compose.material.icons.outlined.Handshake
import androidx.compose.material.icons.outlined.Insights
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.SearchOff
import androidx.compose.material.icons.outlined.SelectAll
import androidx.compose.material.icons.outlined.Sensors
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material.icons.outlined.SwitchAccount
import androidx.compose.material.icons.outlined.Tag
import androidx.compose.material.icons.outlined.VideoLibrary
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.Category
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.player.MiniPlayer
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.LoadMoreEffect
import eu.threedns.meshtube.ui.components.PopupMenuShape
import eu.threedns.meshtube.ui.components.rememberFullSheetState
import eu.threedns.meshtube.ui.components.openInstancePage
import eu.threedns.meshtube.ui.components.shareLink
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.components.videoShareUrl
import eu.threedns.meshtube.ui.home.CenteredColumn
import eu.threedns.meshtube.ui.home.ListScaffold
import eu.threedns.meshtube.ui.home.LoginPrompt
import eu.threedns.meshtube.ui.home.PagerFooter
import eu.threedns.meshtube.ui.home.SectionHeader
import eu.threedns.meshtube.ui.home.categoryLabel
import eu.threedns.meshtube.ui.home.readableWidth
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.StudioAnalytics
import eu.threedns.meshtube.ui.nav.StudioChannels
import eu.threedns.meshtube.ui.nav.StudioCollabs
import eu.threedns.meshtube.ui.nav.StudioComments
import eu.threedns.meshtube.ui.nav.StudioSubscribers
import eu.threedns.meshtube.ui.nav.StudioVideo
import eu.threedns.meshtube.ui.nav.StudioVideoAnalytics
import eu.threedns.meshtube.ui.nav.Upload
import eu.threedns.meshtube.ui.settings.ChoiceDialog
import eu.threedns.meshtube.ui.settings.ConfirmDialog
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import kotlinx.coroutines.delay

/** Studio-Start (wie /studio im Web): Wege zu den Bereichen, Kontingent, eigene Videos mit Filtern und Auswahl. */
@Composable
internal fun StudioHomeContent() {
    val container = LocalContainer.current
    val user by container.account.user.collectAsStateWithLifecycle()
    if (user == null) {
        ListScaffold(title = stringResource(R.string.studio_title)) { padding ->
            Box(Modifier.padding(padding).fillMaxSize().padding(16.dp), contentAlignment = Alignment.Center) {
                LoginPrompt(
                    stringResource(R.string.studio_videos_login_title),
                    stringResource(R.string.studio_videos_login_text),
                    Icons.Outlined.VideoLibrary,
                )
            }
        }
        return
    }
    val vm = viewModel { StudioHomeViewModel(container) }
    StudioHomeList(vm)
}

@Composable
private fun StudioHomeList(vm: StudioHomeViewModel) {
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val snackbar = remember { SnackbarHostState() }
    val listState = rememberLazyListState()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var menuFor by remember { mutableStateOf<PublicVideo?>(null) }
    var confirmDelete by remember { mutableStateOf<PublicVideo?>(null) }
    var bulkDialog by rememberSaveable { mutableStateOf<String?>(null) }
    val pager = vm.pager
    val selectionMode = vm.selected.isNotEmpty()

    LaunchedEffect(vm) { vm.messages.collect { snackbar.showSnackbar(it) } }
    LoadMoreEffect(listState, pager)
    LifecycleResumeEffect(vm) {
        vm.onResume()
        onPauseOrDispose { }
    }
    // Fortschritt im Takt nur, solange der Runner an etwas arbeitet UND der Bildschirm sichtbar ist.
    val active = vm.hasActive
    LaunchedEffect(active, lifecycle) {
        if (!active) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                delay(StudioHomeViewModel.POLL_MS)
                vm.sync()
            }
        }
    }
    BackHandler(enabled = selectionMode) { vm.clearSelection() }

    val fabExpanded by remember { derivedStateOf { listState.firstVisibleItemIndex == 0 } }

    Scaffold(
        topBar = {
            if (selectionMode) {
                SelectionTopBar(vm, onBulk = { action -> if (action == BULK_DOWNLOAD) vm.bulkDownload(context) else bulkDialog = action })
            } else {
                StudioTopBar()
            }
        },
        bottomBar = { MiniPlayer(Modifier.navigationBarsPadding()) },
        snackbarHost = { SnackbarHost(snackbar) },
        floatingActionButton = {
            if (!selectionMode) {
                ExtendedFloatingActionButton(
                    onClick = { nav.open(Upload()) },
                    expanded = fabExpanded,
                    icon = { Icon(Icons.Outlined.CloudUpload, null) },
                    text = { Text(stringResource(R.string.studio_videos_upload)) },
                )
            }
        },
    ) { padding ->
        PullToRefreshBox(
            isRefreshing = pager.refreshing,
            onRefresh = { vm.refresh(pull = true) },
            modifier = Modifier.fillMaxSize().padding(top = padding.calculateTopPadding()),
        ) {
            CenteredColumn {
                LazyColumn(
                    state = listState,
                    modifier = Modifier.readableWidth(),
                    contentPadding = PaddingValues(bottom = padding.calculateBottomPadding() + 96.dp),
                ) {
                    item(key = "shortcuts", contentType = "shortcuts") { Shortcuts() }
                    vm.quota?.let { quota ->
                        item(key = "quota", contentType = "quota") {
                            StudioQuotaCard(quota, Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
                        }
                    }
                    item(key = "filters", contentType = "filters") { Filters(vm) }
                    // Leere Liste: erst Fehler, dann Laden (auch nach einem Filterwechsel), erst danach „leer“.
                    when {
                        pager.items.isEmpty() && pager.error != null -> item(key = "error") {
                            ErrorBox(pager.error, onRetry = { vm.refresh() }, modifier = Modifier.fillParentMaxHeight(0.6f))
                        }
                        pager.items.isEmpty() && (pager.loading || !pager.loaded) -> item(key = "loading") {
                            Box(Modifier.fillMaxWidth().height(240.dp), contentAlignment = Alignment.Center) { LoadingIndicator() }
                        }
                        pager.items.isEmpty() && vm.hasFilters -> item(key = "empty") {
                            EmptyBox(
                                stringResource(R.string.studio_videos_no_results),
                                stringResource(R.string.studio_videos_no_results_text),
                                icon = Icons.Outlined.SearchOff,
                                modifier = Modifier.fillParentMaxHeight(0.5f),
                            )
                        }
                        pager.items.isEmpty() -> item(key = "empty") {
                            EmptyBox(
                                stringResource(R.string.studio_videos_empty_title),
                                stringResource(R.string.studio_videos_empty_text),
                                icon = Icons.Outlined.VideoLibrary,
                                action = stringResource(R.string.studio_videos_upload) to { nav.open(Upload()) },
                                modifier = Modifier.fillParentMaxHeight(0.5f),
                            )
                        }
                        else -> {
                            items(pager.items, key = { it.id }, contentType = { "video" }) { video ->
                                StudioVideoRow(
                                    video,
                                    selected = video.id in vm.selected,
                                    selectionMode = selectionMode,
                                    showChannel = vm.filterChannels.size > 1,
                                    onClick = { if (selectionMode) vm.toggle(video.id) else nav.open(StudioVideo(video.id)) },
                                    onLongClick = { vm.toggle(video.id) },
                                    onMenu = { menuFor = video },
                                )
                            }
                            item(key = "footer") { PagerFooter(pager) }
                        }
                    }
                }
            }
        }
    }

    menuFor?.let { video ->
        RowMenuSheet(
            video,
            onDismiss = { menuFor = null },
            onSelect = { vm.toggle(video.id) },
            onDelete = { confirmDelete = video },
        )
    }
    confirmDelete?.let { video ->
        ConfirmDialog(
            title = stringResource(R.string.studio_videos_delete_title),
            text = stringResource(R.string.studio_videos_delete_text, video.title),
            confirm = stringResource(R.string.common_delete),
            onConfirm = { vm.delete(video) },
            onDismiss = { confirmDelete = null },
            icon = Icons.Outlined.Delete,
        )
    }
    when (bulkDialog) {
        BULK_DELETE -> {
            val count = vm.selected.size
            ConfirmDialog(
                title = pluralStringResource(R.plurals.studio_videos_bulk_delete_title, count, count),
                text = pluralStringResource(R.plurals.studio_videos_bulk_delete_text, count, count),
                confirm = stringResource(R.string.common_delete),
                onConfirm = vm::bulkDelete,
                onDismiss = { bulkDialog = null },
                icon = Icons.Outlined.Delete,
            )
        }
        BULK_MOVE -> ChoiceDialog(
            title = stringResource(R.string.studio_videos_bulk_move_title),
            options = vm.channels.map { it.id to "${it.name} (@${it.handle})" },
            selected = null as String?,
            onSelect = { id -> vm.channels.firstOrNull { it.id == id }?.let(vm::bulkMove) },
            onDismiss = { bulkDialog = null },
        )
        BULK_CATEGORY -> {
            val labels = vm.categories.associate { it.id to categoryLabel(it) }
            ChoiceDialog(
                title = stringResource(R.string.studio_videos_bulk_category_title),
                options = vm.categories.map { it.id to labels.getValue(it.id) },
                selected = null as String?,
                onSelect = { id -> vm.categories.firstOrNull { it.id == id }?.let { c: Category -> vm.bulkCategory(c, labels.getValue(c.id)) } },
                onDismiss = { bulkDialog = null },
            )
        }
        BULK_TAGS -> BulkTagsDialog(onDismiss = { bulkDialog = null }, onAdd = { tags ->
            bulkDialog = null
            vm.bulkAddTags(tags)
        })
    }
}

private const val BULK_DELETE = "delete"
private const val BULK_MOVE = "move"
private const val BULK_CATEGORY = "category"
private const val BULK_TAGS = "tags"
private const val BULK_DOWNLOAD = "download"

@Composable
private fun StudioTopBar() {
    val nav = LocalNavigator.current
    TopAppBar(
        title = { Text(stringResource(R.string.studio_title)) },
        navigationIcon = { IconButton(onClick = nav::back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back)) } },
    )
}

/** Kopfzeile während der Auswahl: Anzahl, alle wählen, Löschen und die übrigen Sammelaktionen im Menü. */
@Composable
private fun SelectionTopBar(vm: StudioHomeViewModel, onBulk: (String) -> Unit) {
    var more by remember { mutableStateOf(false) }
    val count = vm.selected.size
    TopAppBar(
        colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.secondaryContainer),
        title = { Text(pluralStringResource(R.plurals.studio_videos_selected, count, count)) },
        navigationIcon = {
            IconButton(onClick = vm::clearSelection) { Icon(Icons.Outlined.Close, stringResource(R.string.studio_videos_selection_clear)) }
        },
        actions = {
            if (vm.bulkBusy) {
                LoadingIndicator(Modifier.size(32.dp).padding(end = 8.dp))
            } else {
                IconButton(onClick = vm::selectAll) {
                    Icon(
                        Icons.Outlined.SelectAll,
                        stringResource(if (vm.allSelected) R.string.studio_videos_selection_clear else R.string.studio_videos_select_all),
                    )
                }
                IconButton(onClick = { onBulk(BULK_DELETE) }) { Icon(Icons.Outlined.Delete, stringResource(R.string.common_delete)) }
                Box {
                    IconButton(onClick = { more = true }) { Icon(Icons.Filled.MoreVert, stringResource(R.string.studio_videos_more_actions)) }
                    DropdownMenu(expanded = more, onDismissRequest = { more = false }, shape = PopupMenuShape) {
                        if (vm.channels.size > 1) {
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.studio_videos_bulk_move)) },
                                leadingIcon = { Icon(Icons.AutoMirrored.Outlined.DriveFileMove, null) },
                                onClick = { more = false; onBulk(BULK_MOVE) },
                            )
                        }
                        if (vm.categories.isNotEmpty()) {
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.studio_videos_bulk_category)) },
                                leadingIcon = { Icon(Icons.Outlined.Category, null) },
                                onClick = { more = false; onBulk(BULK_CATEGORY) },
                            )
                        }
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.studio_videos_bulk_tags)) },
                            leadingIcon = { Icon(Icons.Outlined.Tag, null) },
                            onClick = { more = false; onBulk(BULK_TAGS) },
                        )
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.studio_videos_bulk_download)) },
                            leadingIcon = { Icon(Icons.Outlined.Download, null) },
                            onClick = { more = false; onBulk(BULK_DOWNLOAD) },
                        )
                    }
                }
            }
        },
    )
}

/** Wege zu den übrigen Studio-Bereichen als waagerechte Reihe (das Live-Dashboard bleibt im Browser). */
@Composable
private fun Shortcuts() {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val config by container.account.config.collectAsStateWithLifecycle()
    val items = buildList {
        add(Shortcut(Icons.Outlined.SwitchAccount, R.string.studio_channels) { nav.open(StudioChannels) })
        add(Shortcut(Icons.Outlined.Insights, R.string.studio_analytics) { nav.open(StudioAnalytics()) })
        add(Shortcut(Icons.Outlined.ChatBubbleOutline, R.string.studio_comments) { nav.open(StudioComments()) })
        add(Shortcut(Icons.Outlined.Group, R.string.studio_subscribers) { nav.open(StudioSubscribers()) })
        add(Shortcut(Icons.Outlined.Handshake, R.string.studio_collabs) { nav.open(StudioCollabs) })
        if (config?.livestreaming == true) {
            add(Shortcut(Icons.Outlined.Sensors, R.string.studio_live, live = true) { openInstancePage(container, context, scope, "/studio/live") })
        }
    }
    LazyRow(
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        items(items, key = { it.label }) { item ->
            ShortcutCard(
                item.icon,
                stringResource(item.label),
                tint = if (item.live) MeshTubeTheme.colors.live else MaterialTheme.colorScheme.primary,
                onClick = item.onClick,
            )
        }
    }
}

private class Shortcut(val icon: ImageVector, @StringRes val label: Int, val live: Boolean = false, val onClick: () -> Unit)

@Composable
private fun ShortcutCard(icon: ImageVector, label: String, tint: Color, onClick: () -> Unit) {
    Surface(onClick = onClick, shape = RoundedCornerShape(20.dp), color = MaterialTheme.colorScheme.surfaceContainerHigh) {
        Row(Modifier.padding(start = 12.dp, end = 16.dp, top = 10.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(
                Modifier.size(32.dp).background(tint.copy(alpha = 0.16f), CircleShape),
                contentAlignment = Alignment.Center,
            ) { Icon(icon, null, Modifier.size(18.dp), tint = tint) }
            Spacer(Modifier.width(10.dp))
            Text(label, style = MaterialTheme.typography.labelLarge, maxLines = 1)
        }
    }
}

/** Suche (Titel), Art (Alle/Videos/Shorts), Kanal (bei mehreren eigenen) und Sortierung. */
@Composable
private fun Filters(vm: StudioHomeViewModel) {
    val keyboard = LocalSoftwareKeyboardController.current
    Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SectionHeader(stringResource(R.string.studio_videos), icon = Icons.Outlined.VideoLibrary)
        OutlinedTextField(
            value = vm.query,
            onValueChange = vm::onQuery,
            modifier = Modifier.fillMaxWidth().tvDpadExit(),
            singleLine = true,
            shape = RoundedCornerShape(28.dp),
            placeholder = { Text(stringResource(R.string.studio_videos_search_placeholder)) },
            leadingIcon = { Icon(Icons.Outlined.Search, null) },
            trailingIcon = if (vm.query.isNotEmpty()) {
                { IconButton(onClick = { vm.onQuery("") }) { Icon(Icons.Outlined.Close, stringResource(R.string.studio_videos_search_clear)) } }
            } else {
                null
            },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search).tvSafe(),
            keyboardActions = KeyboardActions(onSearch = { keyboard?.hide() }),
        )
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            listOf(null to R.string.studio_videos_filter_all, "video" to R.string.studio_videos_filter_videos, "short" to R.string.studio_videos_filter_shorts)
                .forEach { (value, label) ->
                    FilterChip(
                        selected = vm.type == value,
                        onClick = { vm.setTypeFilter(value) },
                        label = { Text(stringResource(label)) },
                        leadingIcon = if (vm.type == value) {
                            { Icon(Icons.Outlined.CheckCircle, null, Modifier.size(FilterChipDefaults.IconSize)) }
                        } else {
                            null
                        },
                    )
                }
            val owned = vm.filterChannels
            if (owned.size > 1) {
                DropdownChip(
                    label = owned.firstOrNull { it.id == vm.channelFilter }?.name ?: stringResource(R.string.studio_videos_filter_all_channels),
                    active = vm.channelFilter != null,
                    options = listOf<Pair<String?, String>>(null to stringResource(R.string.studio_videos_filter_all_channels)) + owned.map { it.id to it.name },
                    onSelect = vm::setChannel,
                )
            }
            DropdownChip(
                label = stringResource(vm.sort.label),
                active = vm.sort != StudioSort.NEWEST,
                icon = Icons.AutoMirrored.Outlined.Sort,
                options = StudioSort.entries.map { it to stringResource(it.label) },
                onSelect = vm::setSorting,
            )
        }
    }
}

/** Chip mit Auswahlliste (Kanal, Sortierung). */
@Composable
private fun <T> DropdownChip(label: String, active: Boolean, options: List<Pair<T, String>>, onSelect: (T) -> Unit, icon: ImageVector? = null) {
    var open by remember { mutableStateOf(false) }
    Box {
        FilterChip(
            selected = active,
            onClick = { open = true },
            label = { Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis) },
            leadingIcon = icon?.let { { Icon(it, null, Modifier.size(FilterChipDefaults.IconSize)) } },
            trailingIcon = { Icon(Icons.Filled.ArrowDropDown, null, Modifier.size(FilterChipDefaults.IconSize)) },
        )
        DropdownMenu(expanded = open, onDismissRequest = { open = false }, shape = PopupMenuShape) {
            options.forEach { (value, text) ->
                DropdownMenuItem(text = { Text(text) }, onClick = {
                    open = false
                    onSelect(value)
                })
            }
        }
    }
}

/** Zeile der Studio-Liste: Vorschaubild mit Stand, Titel, Status/Sichtbarkeit, Kanal und Datum, Zahlen, ⋮. */
@Composable
private fun StudioVideoRow(
    video: PublicVideo,
    selected: Boolean,
    selectionMode: Boolean,
    showChannel: Boolean,
    onClick: () -> Unit,
    onLongClick: () -> Unit,
    onMenu: () -> Unit,
) {
    val scheme = MaterialTheme.colorScheme
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 8.dp, vertical = 2.dp)
            .clip(RoundedCornerShape(16.dp))
            .background(if (selected) scheme.secondaryContainer else Color.Transparent)
            .combinedClickable(onClick = onClick, onLongClick = onLongClick, onLongClickLabel = stringResource(R.string.studio_videos_select))
            .padding(8.dp),
        verticalAlignment = Alignment.Top,
    ) {
        if (selectionMode) {
            Checkbox(checked = selected, onCheckedChange = null, modifier = Modifier.padding(end = 8.dp, top = 16.dp))
        }
        StudioThumbnail(video, Modifier.width(if (selectionMode) 120.dp else 144.dp))
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(video.title, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                StatusPill(video)
                VisibilityPill(video)
            }
            Text(
                listOfNotNull(
                    if (showChannel) "@${video.channel.handle}" else null,
                    stringResource(R.string.studio_videos_created, Format.relative(video.createdAt)),
                ).joinToString(" · "),
                style = MaterialTheme.typography.bodySmall,
                color = scheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (video.isReady) VideoStatsLine(video)
        }
        if (!selectionMode) {
            IconButton(onClick = onMenu, modifier = Modifier.size(40.dp)) {
                Icon(Icons.Filled.MoreVert, stringResource(R.string.studio_videos_row_menu, video.title), Modifier.size(20.dp))
            }
        }
    }
}

/** Menü einer Zeile: Bearbeiten, Statistik, Ansehen, Teilen, Auswählen, Löschen. */
@Composable
private fun RowMenuSheet(video: PublicVideo, onDismiss: () -> Unit, onSelect: () -> Unit, onDelete: () -> Unit) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberFullSheetState()) {
        Column(Modifier.navigationBarsPadding().padding(bottom = 8.dp).verticalScroll(rememberScrollState())) {
            Text(
                video.title,
                style = MaterialTheme.typography.titleSmall,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp),
            )
            HorizontalDivider(Modifier.padding(vertical = 4.dp))
            SheetRow(Icons.Outlined.Edit, stringResource(R.string.studio_videos_action_edit)) {
                onDismiss()
                nav.open(StudioVideo(video.id))
            }
            SheetRow(Icons.Outlined.Insights, stringResource(R.string.studio_videos_action_analytics)) {
                onDismiss()
                nav.open(StudioVideoAnalytics(video.id))
            }
            SheetRow(Icons.Outlined.PlayArrow, stringResource(R.string.studio_videos_action_watch)) {
                onDismiss()
                nav.openVideo(video)
            }
            SheetRow(Icons.Outlined.Share, stringResource(R.string.common_share)) {
                onDismiss()
                shareLink(context, videoShareUrl(container, video), video.title)
            }
            SheetRow(Icons.Outlined.CheckCircle, stringResource(R.string.studio_videos_select)) {
                onDismiss()
                onSelect()
            }
            SheetRow(Icons.Outlined.Delete, stringResource(R.string.studio_videos_action_delete), color = MaterialTheme.colorScheme.error) {
                onDismiss()
                onDelete()
            }
        }
    }
}

@Composable
internal fun SheetRow(icon: ImageVector, label: String, color: Color = Color.Unspecified, onClick: () -> Unit) {
    ListItem(
        onClick = onClick,
        leadingContent = { Icon(icon, null, tint = if (color == Color.Unspecified) MaterialTheme.colorScheme.onSurfaceVariant else color) },
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
        modifier = Modifier.padding(horizontal = 8.dp),
    ) { Text(label, color = color) }
}

/** Tags für alle gewählten Videos: werden an die vorhandenen angehängt (Vorschläge wie beim einzelnen Video). */
@Composable
private fun BulkTagsDialog(onDismiss: () -> Unit, onAdd: (List<String>) -> Unit) {
    val container = LocalContainer.current
    var tags by rememberSaveable { mutableStateOf(listOf<String>()) }
    var input by rememberSaveable { mutableStateOf("") }
    var suggestions by remember { mutableStateOf(listOf<String>()) }
    LaunchedEffect(input) {
        val q = normalizeTag(input)
        if (q.isEmpty()) {
            suggestions = emptyList()
            return@LaunchedEffect
        }
        delay(250)
        suggestions = runCatching { container.api.tagSuggest(q) }.getOrDefault(emptyList()).filter { it !in tags }.take(6)
    }
    fun add(raw: String) {
        val tag = normalizeTag(raw)
        input = ""
        if (tag.isNotEmpty() && tag !in tags && tags.size < MAX_TAGS) tags = tags + tag
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        icon = { Icon(Icons.Outlined.Tag, null) },
        title = { Text(stringResource(R.string.studio_videos_bulk_tags)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.studio_videos_bulk_tags_text), style = MaterialTheme.typography.bodyMedium)
                TagEditor(tags, input, suggestions, onInput = { input = it }, onAdd = ::add, onRemove = { tags = tags - it })
            }
        },
        confirmButton = {
            TextButton(
                onClick = { onAdd(if (input.isNotBlank()) tags + normalizeTag(input) else tags) },
                enabled = tags.isNotEmpty() || input.isNotBlank(),
            ) { Text(stringResource(R.string.studio_videos_bulk_tags_confirm)) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.common_cancel)) } },
    )
}
