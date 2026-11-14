package eu.threedns.meshtube.ui.party

import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material.icons.outlined.LinkOff
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.compose.AsyncImage
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.PartyPreview
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.resolveUrl
import eu.threedns.meshtube.ui.nav.Home
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Login
import eu.threedns.meshtube.ui.nav.PartyInvite
import eu.threedns.meshtube.ui.nav.Watch
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * Einladung zur Watch Party (`/party/<code>`) wie die Web-Seite: wer einlädt, welches Video, wie viele dabei sind –
 * und „Beitreten“. Ohne Anmeldung erst anmelden (danach geht es hierher zurück).
 */
@Composable
fun PartyInviteScreen(route: PartyInvite) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val user by container.account.user.collectAsStateWithLifecycle()
    var preview by remember { mutableStateOf<PartyPreview?>(null) }
    var failed by remember { mutableStateOf(false) }
    // Kein Netz ist keine ungültige Einladung: Fehler mit „Erneut versuchen“ statt „Einladung ungültig“.
    var networkError by remember { mutableStateOf<Throwable?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    var loading by remember { mutableStateOf(true) }
    var joining by remember { mutableStateOf(false) }
    val joinFailed = stringResource(R.string.party_failed)

    LaunchedEffect(route.code, user?.id, attempt) {
        if (user == null) {
            loading = false
            return@LaunchedEffect
        }
        loading = true
        failed = false
        networkError = null
        try {
            preview = container.api.partyPreview(route.code)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if ((e as? ApiException)?.isNetwork == true) networkError = e else failed = true
        } finally {
            loading = false
        }
    }

    fun join() {
        joining = true
        scope.launch {
            try {
                val pb = container.party.join(route.code).playback
                nav.replace(Watch(pb.videoId, remote = pb.kind == "remote"))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Toast.makeText(context, e.message?.takeIf { it.isNotBlank() } ?: joinFailed, Toast.LENGTH_SHORT).show()
            } finally {
                joining = false
            }
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                navigationIcon = { IconButton(onClick = nav::back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back)) } },
                title = { Text(stringResource(R.string.party_title)) },
            )
        },
    ) { padding ->
        Box(Modifier.padding(padding).fillMaxSize()) {
            val p = preview
            when {
                user == null -> EmptyBox(
                    title = stringResource(R.string.party_title),
                    text = stringResource(R.string.party_login_to_join),
                    icon = Icons.Outlined.Groups,
                    action = stringResource(R.string.common_sign_in) to { nav.open(Login()) },
                )
                loading -> LoadingBox()
                networkError != null -> ErrorBox(networkError, onRetry = { attempt++ })
                failed || p == null -> EmptyBox(
                    title = stringResource(R.string.party_invalid),
                    icon = Icons.Outlined.LinkOff,
                    action = stringResource(R.string.nav_home) to { nav.resetTo(Home()) },
                )
                else -> InviteCard(p, joining, onJoin = ::join)
            }
        }
    }
}

@Composable
private fun InviteCard(preview: PartyPreview, joining: Boolean, onJoin: () -> Unit) {
    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), contentAlignment = Alignment.TopCenter) {
        Column(
            Modifier.widthIn(max = 520.dp).fillMaxWidth().padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            val video = preview.video
            if (video != null) {
                Box(
                    Modifier
                        .fillMaxWidth()
                        .aspectRatio(16f / 9f)
                        .clip(RoundedCornerShape(16.dp))
                        .background(Color.Black),
                ) {
                    AsyncImage(resolveUrl(video.thumbnailUrl), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                    video.durationSeconds?.takeIf { it > 0 }?.let { d ->
                        Text(
                            Format.duration(d),
                            color = Color.White,
                            style = MaterialTheme.typography.labelMedium,
                            modifier = Modifier
                                .align(Alignment.BottomEnd)
                                .padding(8.dp)
                                .background(Color.Black.copy(alpha = 0.7f), RoundedCornerShape(6.dp))
                                .padding(horizontal = 6.dp, vertical = 2.dp),
                        )
                    }
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                ChannelAvatar(preview.host.avatarUrl, preview.host.name, 40.dp)
                Column(Modifier.padding(start = 12.dp)) {
                    Text(
                        stringResource(R.string.party_invite_heading, preview.host.name),
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        pluralStringResource(R.plurals.party_online_count, preview.onlineCount, preview.onlineCount),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            if (video != null) {
                Column(Modifier.fillMaxWidth()) {
                    Text(video.title, style = MaterialTheme.typography.titleLarge)
                    if (video.channelName.isNotBlank()) {
                        Text(video.channelName, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            } else {
                Text(
                    stringResource(R.string.party_video_hidden),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            Text(
                stringResource(R.string.party_invite_intro),
                style = MaterialTheme.typography.bodyMedium,
                textAlign = TextAlign.Center,
            )
            Button(onClick = onJoin, enabled = !joining, shapes = ButtonDefaults.shapes(), modifier = Modifier.fillMaxWidth()) {
                Text(stringResource(if (preview.joined) R.string.party_open else R.string.party_join))
            }
        }
    }
}
