package eu.threedns.meshtube.ui.search

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.TrendingUp
import androidx.compose.material.icons.outlined.Bolt
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.NorthWest
import androidx.compose.material.icons.outlined.Public
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.SearchOff
import androidx.compose.material.icons.outlined.Tag
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material3.AppBarWithSearch
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.ExpandedFullScreenSearchBar
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SearchBarDefaults
import androidx.compose.material3.SearchBarValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberSearchBarState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicChannel
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.player.MiniPlayer
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.ShortCard
import eu.threedns.meshtube.ui.components.SubscribeButton
import eu.threedns.meshtube.ui.components.VideoCard
import eu.threedns.meshtube.ui.components.VideoMenuSheet
import eu.threedns.meshtube.ui.components.rememberFullSheetState
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.home.CardSpacing
import eu.threedns.meshtube.ui.home.LocalGutter
import eu.threedns.meshtube.ui.home.SectionHeader
import eu.threedns.meshtube.ui.home.ShortsShelf
import eu.threedns.meshtube.ui.home.VideoGrid
import eu.threedns.meshtube.ui.home.bleed
import eu.threedns.meshtube.ui.home.fullItem
import eu.threedns.meshtube.ui.home.videoKey
import eu.threedns.meshtube.ui.nav.Channel
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Navigator
import eu.threedns.meshtube.ui.nav.Search
import eu.threedns.meshtube.ui.nav.Tag
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch

/** Typ-Chips über den Ergebnissen. */
private val TYPES = listOf(
    "" to R.string.search_type_all,
    "video" to R.string.search_type_videos,
    "short" to R.string.search_type_shorts,
    "channel" to R.string.search_type_channels,
)

/**
 * Suche wie bei YouTube: Beim Öffnen ist das Suchfeld (M3) aufgeklappt und hat den Fokus; darunter gemerkte Suchen,
 * Meistgesucht bzw. passende Begriffe, Kanäle und Tags. Abschicken klappt es zu und zeigt die Treffer mit Filtern.
 * [route.query] startet gleich eine Suche (Link `/search?q=`).
 */
@Composable
fun SearchScreen(route: Search) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val scope = rememberCoroutineScope()
    val vm = viewModel { SearchViewModel(container, route.query) }
    val config by container.account.config.collectAsStateWithLifecycle()
    val recent by container.settings.recentSearches.collectAsStateWithLifecycle()
    // Am Fernseher zugeklappt beginnen: Aufgeklappt bekäme das Feld sofort den Fokus, die Tastatur deckte alles zu und
    // das Steuerkreuz käme nicht mehr zu den Vorschlägen (Fokusfalle).
    val searchBar = rememberSearchBarState(
        initialValue = if (vm.submitted == null && !container.isTv) SearchBarValue.Expanded else SearchBarValue.Collapsed,
    )
    var filterSheet by remember { mutableStateOf(false) }
    var menuVideo by remember { mutableStateOf<PublicVideo?>(null) }
    val expanded = searchBar.currentValue == SearchBarValue.Expanded

    fun search(q: String) {
        if (q.isBlank()) return
        vm.text.setTextAndPlaceCursorAtEnd(q.trim())
        vm.submit(q)
        scope.launch { searchBar.animateToCollapsed() }
    }

    // Zugeklappt, ohne je gesucht zu haben (Zurück aus den Vorschlägen): dann ist die Suche vorbei.
    LaunchedEffect(searchBar) {
        snapshotFlow { searchBar.currentValue }.drop(1).collect { value ->
            if (value == SearchBarValue.Collapsed && vm.submitted == null && !container.isTv) nav.back()
        }
    }

    val inputField = @Composable {
        SearchBarDefaults.InputField(
            textFieldState = vm.text,
            searchBarState = searchBar,
            onSearch = ::search,
            modifier = Modifier.tvDpadExit(),
            placeholder = {
                Text(
                    config?.instanceName?.let { stringResource(R.string.search_placeholder_instance, it) } ?: stringResource(R.string.search_placeholder),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            },
            leadingIcon = {
                if (expanded) {
                    IconButton(onClick = {
                        if (vm.submitted == null) nav.back() else scope.launch { searchBar.animateToCollapsed() }
                    }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back)) }
                } else {
                    Icon(Icons.Outlined.Search, null)
                }
            },
            trailingIcon = {
                if (vm.text.text.isNotEmpty()) {
                    IconButton(onClick = { vm.text.clearText() }) { Icon(Icons.Outlined.Close, stringResource(R.string.search_clear)) }
                }
            },
        )
    }

    Scaffold(
        topBar = {
            AppBarWithSearch(
                state = searchBar,
                inputField = inputField,
                navigationIcon = {
                    IconButton(onClick = nav::back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back)) }
                },
                actions = {
                    if (vm.submitted != null && vm.filters.type != "channel") {
                        IconButton(onClick = { filterSheet = true }) {
                            BadgedBox(badge = { if (vm.filters.refined) Badge() }) {
                                Icon(Icons.Outlined.Tune, stringResource(R.string.search_filters))
                            }
                        }
                    }
                },
            )
        },
        bottomBar = { MiniPlayer(Modifier.navigationBarsPadding()) },
    ) { padding ->
        Results(vm, padding, nav, onMenu = { menuVideo = it })
    }

    ExpandedFullScreenSearchBar(state = searchBar, inputField = inputField) {
        Suggestions(
            vm = vm,
            recent = recent,
            onPick = ::search,
            onFill = { vm.text.setTextAndPlaceCursorAtEnd("$it ") },
            onChannel = { nav.open(Channel(it)) },
            onTag = { nav.open(Tag(it)) },
        )
    }

    if (filterSheet) FilterSheet(vm.filters, onChange = vm::applyFilters, onDismiss = { filterSheet = false })
    menuVideo?.let { VideoMenuSheet(it, onDismiss = { menuVideo = null }) }
}

// ------------------------------------------------------------------------------------------------ Vorschläge

@Composable
private fun Suggestions(
    vm: SearchViewModel,
    recent: List<String>,
    onPick: (String) -> Unit,
    onFill: (String) -> Unit,
    onChannel: (String) -> Unit,
    onTag: (String) -> Unit,
) {
    val q = vm.text.text.toString().trim()
    val s = vm.suggestions
    val recentShown = if (q.isEmpty()) recent else recent.filter { it.contains(q, ignoreCase = true) }.take(4)
    val queries = s.queries.filterNot { sq -> recentShown.any { it.equals(sq, ignoreCase = true) } }.take(8)
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
        items(recentShown, key = { "r:$it" }) { text ->
            SuggestionRow(
                text,
                Icons.Outlined.History,
                onClick = { onPick(text) },
                trailing = {
                    IconButton(onClick = { vm.removeRecent(text) }) { Icon(Icons.Outlined.Close, stringResource(R.string.search_remove_recent)) }
                },
            )
        }
        if (q.isEmpty() && queries.isNotEmpty()) {
            item("top") { SuggestionHeader(stringResource(R.string.search_top)) }
        }
        items(queries, key = { "q:$it" }) { text ->
            SuggestionRow(
                text,
                if (q.isEmpty()) Icons.AutoMirrored.Outlined.TrendingUp else Icons.Outlined.Search,
                onClick = { onPick(text) },
                trailing = {
                    IconButton(onClick = { onFill(text) }) { Icon(Icons.Outlined.NorthWest, stringResource(R.string.search_fill)) }
                },
            )
        }
        if (q.isNotEmpty() && s.channels.isNotEmpty()) {
            item("channels") { SuggestionHeader(stringResource(R.string.search_channels)) }
            items(s.channels, key = { "c:" + it.id }) { channel ->
                ListItem(
                    onClick = { onChannel(channel.handle) },
                    leadingContent = { ChannelAvatar(channel.avatarUrl, channel.name, 32.dp) },
                    supportingContent = { Text("@" + channel.handle, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                    colors = ListItemDefaults.colors(containerColor = Color.Transparent),
                ) { Text(channel.name, maxLines = 1, overflow = TextOverflow.Ellipsis) }
            }
        }
        if (q.isNotEmpty() && s.tags.isNotEmpty()) {
            item("tags") { SuggestionHeader(stringResource(R.string.search_tags)) }
            items(s.tags, key = { "t:$it" }) { tag -> SuggestionRow("#$tag", Icons.Outlined.Tag, onClick = { onTag(tag) }) }
        }
    }
}

@Composable
private fun SuggestionHeader(text: String) {
    Text(
        text,
        style = MaterialTheme.typography.labelLarge,
        color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.padding(start = 24.dp, end = 24.dp, top = 16.dp, bottom = 4.dp),
    )
}

@Composable
private fun SuggestionRow(text: String, icon: ImageVector, onClick: () -> Unit, trailing: (@Composable () -> Unit)? = null) {
    ListItem(
        onClick = onClick,
        leadingContent = { Icon(icon, null, tint = MaterialTheme.colorScheme.onSurfaceVariant) },
        trailingContent = trailing,
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
    ) { Text(text, maxLines = 1, overflow = TextOverflow.Ellipsis) }
}

// ------------------------------------------------------------------------------------------------ Ergebnisse

@Composable
private fun Results(vm: SearchViewModel, padding: PaddingValues, nav: Navigator, onMenu: (PublicVideo) -> Unit) {
    val result = vm.result
    val type = vm.filters.type
    Box(Modifier.fillMaxSize().padding(top = padding.calculateTopPadding())) {
        VideoGrid(
            state = vm.gridState,
            contentPadding = PaddingValues(bottom = padding.calculateBottomPadding()),
            minColumnWidth = if (type == "short") 160.dp else 320.dp,
            phoneColumns = if (type == "short") 3 else 1,
        ) {
            if (vm.submitted == null) return@VideoGrid
            fullItem("types") { TypeChips(type) { vm.applyFilters(vm.filters.copy(type = it)) } }
            when {
                vm.loading -> fullItem("loading") { LoadingBox(Modifier.height(320.dp)) }
                vm.error != null -> fullItem("error") { ErrorBox(vm.error, onRetry = vm::retry, modifier = Modifier.height(400.dp)) }
                result != null -> results(vm, nav, onMenu)
            }
        }
    }
}

private fun LazyGridScope.results(vm: SearchViewModel, nav: Navigator, onMenu: (PublicVideo) -> Unit) {
    val result = vm.result ?: return
    val type = vm.filters.type
    val local = result.items
    val remote = result.remoteItems.map { it.toPublic() }
    val channels = result.channels
    if (local.isEmpty() && remote.isEmpty() && channels.isEmpty()) {
        fullItem("empty") {
            EmptyBox(
                stringResource(R.string.search_no_results, vm.submitted.orEmpty()),
                stringResource(R.string.search_no_results_hint),
                icon = Icons.Outlined.SearchOff,
                modifier = Modifier.height(360.dp),
            )
        }
        return
    }
    // Kanäle: im Kanal-Filter die ganze Liste, sonst die ersten drei über den Videos (wie YouTube).
    val shownChannels = if (type == "channel") channels else channels.take(3)
    shownChannels.forEach { channel -> fullItem("c:" + channel.id) { ChannelResult(channel) { nav.open(Channel(channel.handle)) } } }
    if (type == "channel") return

    if (type == "short") {
        items(local + remote, key = { "s:" + videoKey(it) }, contentType = { "short" }) { video ->
            ShortCard(video, onClick = { nav.openVideo(video) }, onMenu = { onMenu(video) }, modifier = Modifier.padding(bottom = 8.dp))
        }
        return
    }
    val shorts = local.filter { it.isShort }
    if (shorts.isNotEmpty()) {
        fullItem("shorts") {
            Column(Modifier.padding(bottom = 16.dp)) {
                SectionHeader(stringResource(R.string.home_shorts), icon = Icons.Outlined.Bolt)
                ShortsShelf(shorts, onOpen = { nav.openVideo(it) }, onMenu = onMenu)
            }
        }
    }
    items(local.filterNot { it.isShort }, key = { "v:" + videoKey(it) }, contentType = { "video" }) { video ->
        VideoCard(video, onClick = { nav.openVideo(video) }, onChannelClick = { nav.openChannel(video) }, onMenu = { onMenu(video) }, modifier = CardSpacing)
    }
    if (remote.isNotEmpty()) {
        fullItem("remote") { SectionHeader(stringResource(R.string.home_fediverse), icon = Icons.Outlined.Public) }
        items(remote, key = { "f:" + videoKey(it) }, contentType = { "video" }) { video ->
            VideoCard(video, onClick = { nav.openVideo(video) }, onChannelClick = { nav.openChannel(video) }, onMenu = { onMenu(video) }, modifier = CardSpacing)
        }
    }
}

@Composable
private fun TypeChips(selected: String, onSelect: (String) -> Unit) {
    val gutter = LocalGutter.current
    LazyRow(
        Modifier.bleed(gutter).padding(top = 4.dp, bottom = 12.dp),
        contentPadding = PaddingValues(horizontal = gutter),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        items(TYPES, key = { "t:" + it.first }) { (value, label) ->
            FilterChip(selected = selected == value, onClick = { onSelect(value) }, label = { Text(stringResource(label)) })
        }
    }
}

/** Kanal-Treffer: Bild (Live-Ring), Name, Handle und Abonnenten, rechts Abonnieren. */
@Composable
private fun ChannelResult(channel: PublicChannel, onClick: () -> Unit) {
    ListItem(
        onClick = onClick,
        leadingContent = { ChannelAvatar(channel.avatarUrl, channel.name, 56.dp, live = channel.live) },
        supportingContent = {
            val parts = listOfNotNull("@" + channel.handle, channel.subscriberCount?.let(Format::subscribers))
            Text(parts.joinToString(" · "), maxLines = 2, overflow = TextOverflow.Ellipsis)
        },
        trailingContent = { SubscribeButton(channel.id) },
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
        modifier = Modifier.padding(bottom = 4.dp),
    ) { Text(channel.name, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis) }
}

// ------------------------------------------------------------------------------------------------ Filter

/** Dauer, Uploaddatum, Sortierung – jede Änderung sucht sofort neu. */
@Composable
private fun FilterSheet(filters: SearchFilters, onChange: (SearchFilters) -> Unit, onDismiss: () -> Unit) {
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberFullSheetState()) {
        Column(
            Modifier
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 24.dp, vertical = 8.dp),
        ) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.search_filters), style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
                if (filters.refined) {
                    TextButton(onClick = { onChange(filters.copy(duration = "", date = "", sort = "")) }) { Text(stringResource(R.string.search_reset)) }
                }
            }
            FilterGroup(
                stringResource(R.string.search_filter_sort),
                listOf("" to R.string.search_sort_relevance, "newest" to R.string.search_sort_newest, "popular" to R.string.search_sort_popular),
                filters.sort,
            ) { onChange(filters.copy(sort = it)) }
            FilterGroup(
                stringResource(R.string.search_filter_duration),
                listOf(
                    "" to R.string.search_any,
                    "kurz" to R.string.search_duration_short,
                    "mittel" to R.string.search_duration_medium,
                    "lang" to R.string.search_duration_long,
                ),
                filters.duration,
            ) { onChange(filters.copy(duration = it)) }
            FilterGroup(
                stringResource(R.string.search_filter_date),
                listOf(
                    "" to R.string.search_any,
                    "heute" to R.string.search_date_today,
                    "woche" to R.string.search_date_week,
                    "monat" to R.string.search_date_month,
                    "jahr" to R.string.search_date_year,
                ),
                filters.date,
            ) { onChange(filters.copy(date = it)) }
        }
    }
}

@Composable
private fun FilterGroup(title: String, options: List<Pair<String, Int>>, selected: String, onSelect: (String) -> Unit) {
    Text(title, style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(top = 16.dp, bottom = 8.dp))
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        options.forEach { (value, label) ->
            FilterChip(selected = selected == value, onClick = { onSelect(value) }, label = { Text(stringResource(label)) })
        }
    }
}
