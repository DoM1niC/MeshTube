package eu.threedns.meshtube.ui.studio.live

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.SensorsOff
import androidx.compose.material.icons.outlined.Sensors
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicChannel
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.LiveBadge
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.home.ListScaffold
import eu.threedns.meshtube.ui.home.readableWidth
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.StudioChannel
import eu.threedns.meshtube.ui.nav.StudioLive
import eu.threedns.meshtube.ui.studio.channels.StudioSignInBox
import eu.threedns.meshtube.ui.theme.MeshTubeTheme

/**
 * Live-Dashboard (wie /studio/live im Web): Ohne Kanal erst die Kanalwahl – gibt es nur einen, geht es gleich in
 * dessen Dashboard (der Eintrag wird ersetzt, „Zurück“ führt also nicht auf eine Auswahl mit einem Eintrag).
 */
@Composable
fun StudioLiveScreen(route: StudioLive) {
    val channelId = route.channelId
    if (channelId == null) LiveChannelPicker() else LiveDashboardScreen(channelId)
}

@Composable
private fun LiveChannelPicker() {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val user by container.account.user.collectAsStateWithLifecycle()
    val config by container.account.config.collectAsStateWithLifecycle()
    ListScaffold(title = stringResource(R.string.studio_live_pick_title)) { padding ->
        Box(Modifier.padding(padding).fillMaxSize()) {
            when {
                user == null -> StudioSignInBox()
                // Ohne bekannte Konfiguration entscheidet der Server – nur ein ausdrückliches „aus“ hält hier an.
                config?.livestreaming == false -> LivestreamingDisabledBox()
                else -> {
                    val vm = viewModel { LiveChannelPickerViewModel(container) }
                    val channels = vm.channels
                    val error = vm.error
                    when {
                        channels == null && error != null -> ErrorBox(error, onRetry = vm::load)
                        channels == null -> LoadingBox()
                        channels.isEmpty() -> EmptyBox(
                            title = stringResource(if (vm.hasAnyChannel) R.string.studio_live_pick_only_sync_title else R.string.studio_live_pick_no_channel),
                            text = stringResource(if (vm.hasAnyChannel) R.string.studio_live_pick_only_sync else R.string.studio_live_pick_no_channel_text),
                            icon = Icons.Outlined.Sensors,
                            action = stringResource(R.string.studio_live_pick_create_channel) to { nav.open(StudioChannel()) },
                        )
                        channels.size == 1 -> {
                            LoadingBox()
                            LaunchedEffect(Unit) { nav.replace(StudioLive(channels.first().id)) }
                        }
                        else -> ChannelChoice(channels, vm.canStream) { nav.open(StudioLive(it.id)) }
                    }
                }
            }
        }
    }
}

@Composable
private fun ChannelChoice(channels: List<PublicChannel>, canStream: Boolean?, onPick: (PublicChannel) -> Unit) {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            Modifier.readableWidth(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (canStream == false) {
                item(key = "not-allowed") {
                    NoticeCard(stringResource(R.string.studio_live_not_allowed), icon = Icons.Outlined.Info, Modifier.padding(bottom = 8.dp))
                }
            }
            item(key = "question") {
                Text(
                    stringResource(R.string.studio_live_pick_question),
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(start = 4.dp, bottom = 8.dp),
                )
            }
            items(channels, key = { it.id }) { channel -> ChannelChoiceRow(channel) { onPick(channel) } }
        }
    }
}

@Composable
private fun ChannelChoiceRow(channel: PublicChannel, onClick: () -> Unit) {
    Surface(
        shape = RoundedCornerShape(20.dp),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp)).clickable(onClick = onClick),
    ) {
        Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
            ChannelAvatar(channel.avatarUrl, channel.name, 48.dp, live = channel.live)
            Spacer(Modifier.width(16.dp))
            Column(Modifier.weight(1f)) {
                Text(channel.name, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(
                    "@${channel.handle}",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Spacer(Modifier.width(12.dp))
            if (channel.live) {
                LiveBadge()
            } else {
                GoLivePill()
            }
        }
    }
}

/** „● Live gehen“ als Abzeichen in der Live-Farbe (wie die Pille in der Web-Auswahl). */
@Composable
private fun GoLivePill() {
    val colors = MeshTubeTheme.colors
    Surface(shape = CircleShape, color = colors.live.copy(alpha = 0.12f), contentColor = colors.live) {
        Row(Modifier.padding(horizontal = 12.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(6.dp).background(colors.live, CircleShape))
            Spacer(Modifier.width(6.dp))
            Text(stringResource(R.string.studio_live_pick_go_live), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Medium)
        }
    }
}

/** Livestreaming ist auf der Instanz aus – ein Zustand, kein Fehler: Nur ein Admin kann es einschalten. */
@Composable
internal fun LivestreamingDisabledBox() {
    EmptyBox(
        title = stringResource(R.string.studio_live_disabled_title),
        text = stringResource(R.string.studio_live_disabled_text),
        icon = Icons.Outlined.SensorsOff,
    )
}
