package eu.threedns.meshtube.ui.home

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AddCircle
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Subscriptions
import androidx.compose.material.icons.filled.VideoLibrary
import androidx.compose.material.icons.outlined.AddCircleOutline
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.LiveTv
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Sensors
import androidx.compose.material.icons.outlined.Subscriptions
import androidx.compose.material.icons.outlined.Upload
import androidx.compose.material.icons.outlined.VideoLibrary
import androidx.compose.material.icons.automirrored.outlined.ViewQuilt
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailDefaults
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.NavigationRailItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.text.TextAutoSize
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import eu.threedns.meshtube.R
import eu.threedns.meshtube.player.MiniPlayer
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.requireLogin
import eu.threedns.meshtube.ui.library.LibraryTab
import eu.threedns.meshtube.ui.nav.Home
import eu.threedns.meshtube.ui.nav.HomeTab
import eu.threedns.meshtube.ui.nav.Import
import eu.threedns.meshtube.ui.nav.LiveList
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Notifications
import eu.threedns.meshtube.ui.nav.Search
import eu.threedns.meshtube.ui.nav.StudioHome
import eu.threedns.meshtube.ui.nav.StudioLive
import eu.threedns.meshtube.ui.nav.Upload
import eu.threedns.meshtube.ui.onboarding.AppLogo
import eu.threedns.meshtube.ui.shorts.ShortsTab
import eu.threedns.meshtube.ui.subscriptions.SubscriptionsTab
import eu.threedns.meshtube.ui.theme.LightSystemBarIcons
import eu.threedns.meshtube.ui.update.UpdateBanner
import eu.threedns.meshtube.ui.update.UpdatePrompt

/**
 * Startseite mit den Reitern Start, Shorts, Abos und Du (wie YouTube); in der Mitte „Erstellen“. Auf breiten
 * Bildschirmen (Tablet, Fernseher, Querformat) steht die Navigation links als Leiste. Über der unteren Leiste der
 * Miniplayer, solange ein Video weiterläuft.
 */
@Composable
fun HomeScreen(route: Home) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    var tab by rememberSaveable { mutableStateOf(route.tab) }
    var create by remember { mutableStateOf(false) }
    val wide = LocalConfiguration.current.screenWidthDp >= 600 || container.isTv
    val shorts = tab == HomeTab.SHORTS

    // „Zurück“ auf einem anderen Reiter führt erst zum Start (wie YouTube), dann aus der App.
    BackHandler(enabled = tab != HomeTab.START) { tab = HomeTab.START }

    if (shorts) LightSystemBarIcons()

    val selectTab: (Int) -> Unit = { t -> tab = t }
    val onCreate: () -> Unit = { if (requireLogin(container, nav)) create = true }

    Row(Modifier.fillMaxSize()) {
        if (wide) HomeRail(tab, shorts, selectTab, onCreate)
        Scaffold(
            modifier = Modifier.weight(1f),
            topBar = { if (!shorts) HomeTopBar() },
            bottomBar = {
                Column {
                    // Ohne untere Leiste (Seitenleiste auf Tablet/Querformat) hält niemand sonst die Systemleiste frei –
                    // der Miniplayer lag dann halb unter der Gestenleiste.
                    if (!shorts) MiniPlayer(if (wide) Modifier.navigationBarsPadding() else Modifier)
                    if (!wide) HomeBottomBar(tab, shorts, selectTab, onCreate)
                }
            },
            contentWindowInsets = if (shorts) WindowInsets(0, 0, 0, 0) else androidx.compose.material3.ScaffoldDefaults.contentWindowInsets,
            containerColor = if (shorts) Color.Black else MaterialTheme.colorScheme.background,
        ) { padding ->
            when (tab) {
                HomeTab.SHORTS -> ShortsTab(padding, active = true)
                HomeTab.SUBSCRIPTIONS -> SubscriptionsTab(padding)
                HomeTab.LIBRARY -> LibraryTab(padding)
                // Die Update-Karte steht als erster Eintrag im Feed (scrollt mit, wie bei MeshUp in der Chatliste).
                else -> HomeFeed(padding, header = { UpdateBanner() })
            }
        }
    }
    UpdatePrompt()
    if (create) CreateSheet(onDismiss = { create = false })
}

@Composable
private fun HomeTopBar() {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val config by container.account.config.collectAsStateWithLifecycle()
    val user by container.account.user.collectAsStateWithLifecycle()
    val unread by container.notificationBadge.unread.collectAsStateWithLifecycle()
    TopAppBar(
        title = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                // Das Launcher-Symbol ist ein Adaptive Icon (XML) – painterResource kann es nicht laden, AppLogo zeichnet es.
                AppLogo(size = 30.dp)
                Spacer(Modifier.width(10.dp))
                Text(
                    config?.instanceName ?: stringResource(R.string.app_name),
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        },
        actions = {
            if (config?.livestreaming == true) {
                IconButton(onClick = { nav.open(LiveList) }) { Icon(Icons.Outlined.Sensors, stringResource(R.string.nav_live)) }
            }
            if (user != null) {
                IconButton(onClick = { nav.open(Notifications) }) {
                    BadgedBox(badge = { if (unread > 0) Badge { Text(if (unread > 99) "99+" else unread.toString()) } }) {
                        Icon(Icons.Outlined.Notifications, stringResource(R.string.nav_notifications))
                    }
                }
            }
            IconButton(onClick = { nav.open(Search()) }) { Icon(Icons.Outlined.Search, stringResource(R.string.nav_search)) }
        },
        colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
    )
}

private data class TabSpec(val tab: Int, val label: Int, val icon: ImageVector, val selectedIcon: ImageVector)

private val TABS = listOf(
    TabSpec(HomeTab.START, R.string.nav_home, Icons.Outlined.Home, Icons.Filled.Home),
    TabSpec(HomeTab.SHORTS, R.string.nav_shorts, Icons.AutoMirrored.Outlined.ViewQuilt, Icons.AutoMirrored.Outlined.ViewQuilt),
    TabSpec(HomeTab.SUBSCRIPTIONS, R.string.nav_subscriptions, Icons.Outlined.Subscriptions, Icons.Filled.Subscriptions),
    TabSpec(HomeTab.LIBRARY, R.string.nav_library, Icons.Outlined.VideoLibrary, Icons.Filled.VideoLibrary),
)

@Composable
private fun TabIcon(spec: TabSpec, selected: Boolean) {
    val container = LocalContainer.current
    val user by container.account.user.collectAsStateWithLifecycle()
    val u = user
    if (spec.tab == HomeTab.LIBRARY && u != null) {
        ChannelAvatar(u.avatarUrl, u.displayName, 26.dp)
    } else {
        Icon(if (selected) spec.selectedIcon else spec.icon, null)
    }
}

@Composable
private fun HomeBottomBar(tab: Int, dark: Boolean, onSelect: (Int) -> Unit, onCreate: () -> Unit) {
    // Auf dem Shorts-Reiter ist die Leiste schwarz wie das Video darüber (YouTube).
    val colors = if (dark) {
        NavigationBarItemDefaults.colors(
            selectedIconColor = Color.White,
            selectedTextColor = Color.White,
            unselectedIconColor = Color.White.copy(alpha = 0.7f),
            unselectedTextColor = Color.White.copy(alpha = 0.7f),
            indicatorColor = Color.White.copy(alpha = 0.16f),
        )
    } else {
        NavigationBarItemDefaults.colors()
    }
    NavigationBar(containerColor = if (dark) Color.Black else MaterialTheme.colorScheme.surfaceContainer) {
        TABS.take(2).forEach { spec ->
            NavigationBarItem(
                selected = tab == spec.tab,
                onClick = { onSelect(spec.tab) },
                icon = { TabIcon(spec, tab == spec.tab) },
                label = { TabLabel(spec.label) },
                colors = colors,
            )
        }
        NavigationBarItem(
            selected = false,
            onClick = onCreate,
            icon = { Icon(Icons.Outlined.AddCircleOutline, stringResource(R.string.nav_create), Modifier.size(34.dp)) },
            label = null,
            colors = colors,
        )
        TABS.drop(2).forEach { spec ->
            NavigationBarItem(
                selected = tab == spec.tab,
                onClick = { onSelect(spec.tab) },
                icon = { TabIcon(spec, tab == spec.tab) },
                label = { TabLabel(spec.label) },
                colors = colors,
            )
        }
    }
}

@Composable
private fun HomeRail(tab: Int, dark: Boolean, onSelect: (Int) -> Unit, onCreate: () -> Unit) {
    // Auf dem Shorts-Reiter schwarz wie das Video daneben (wie die untere Leiste auf dem Handy).
    val colors = if (dark) {
        NavigationRailItemDefaults.colors(
            selectedIconColor = Color.White,
            selectedTextColor = Color.White,
            unselectedIconColor = Color.White.copy(alpha = 0.7f),
            unselectedTextColor = Color.White.copy(alpha = 0.7f),
            indicatorColor = Color.White.copy(alpha = 0.16f),
        )
    } else {
        NavigationRailItemDefaults.colors()
    }
    NavigationRail(
        containerColor = if (dark) Color.Black else NavigationRailDefaults.ContainerColor,
        contentColor = if (dark) Color.White else MaterialTheme.colorScheme.onSurface,
        header = {
            IconButton(onClick = onCreate) { Icon(Icons.Filled.AddCircle, stringResource(R.string.nav_create), Modifier.size(32.dp)) }
        },
    ) {
        Spacer(Modifier.weight(1f))
        TABS.forEach { spec ->
            NavigationRailItem(
                selected = tab == spec.tab,
                onClick = { onSelect(spec.tab) },
                icon = { TabIcon(spec, tab == spec.tab) },
                label = { TabLabel(spec.label) },
                colors = colors,
            )
        }
        Spacer(Modifier.weight(1f))
    }
}

/** „Erstellen“: hochladen, per Link importieren, live gehen (Browser), Studio (Browser). */
@Composable
private fun CreateSheet(onDismiss: () -> Unit) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val config by container.account.config.collectAsStateWithLifecycle()
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(Modifier.navigationBarsPadding().padding(bottom = 12.dp)) {
            Text(
                stringResource(R.string.create_title),
                style = MaterialTheme.typography.titleLarge,
                modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp),
            )
            CreateRow(Icons.Outlined.Upload, R.string.create_upload, R.string.create_upload_summary) {
                onDismiss()
                nav.open(Upload())
            }
            CreateRow(Icons.Outlined.Link, R.string.create_import, R.string.create_import_summary) {
                onDismiss()
                nav.open(Import())
            }
            if (config?.livestreaming == true) {
                CreateRow(Icons.Outlined.LiveTv, R.string.create_live, R.string.create_live_summary) {
                    onDismiss()
                    nav.open(StudioLive())
                }
            }
            CreateRow(Icons.Outlined.VideoLibrary, R.string.create_studio, R.string.create_studio_summary) {
                onDismiss()
                nav.open(StudioHome)
            }
        }
    }
}

@Composable
private fun CreateRow(icon: ImageVector, title: Int, summary: Int, onClick: () -> Unit) {
    ListItem(
        onClick = onClick,
        supportingContent = { Text(stringResource(summary)) },
        leadingContent = {
            Box(
                Modifier.size(44.dp).clip(RoundedCornerShape(14.dp)),
                contentAlignment = Alignment.Center,
            ) {
                androidx.compose.material3.Surface(color = MaterialTheme.colorScheme.secondaryContainer, modifier = Modifier.fillMaxSize()) {
                    Box(contentAlignment = Alignment.Center) { Icon(icon, null, tint = MaterialTheme.colorScheme.onSecondaryContainer) }
                }
            }
        },
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp),
    ) { Text(stringResource(title)) }
}

/** Reitertitel einzeilig; lange Wörter („Subscriptions“) werden kleiner statt umzubrechen. */
@Composable
private fun TabLabel(label: Int) {
    Text(
        stringResource(label),
        maxLines = 1,
        softWrap = false,
        autoSize = TextAutoSize.StepBased(minFontSize = 9.sp, maxFontSize = 12.sp),
    )
}
