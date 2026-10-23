package eu.threedns.meshtube.ui.studio.channels

import android.content.ActivityNotFoundException
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.Comment
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.BarChart
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.PhotoCamera
import androidx.compose.material.icons.outlined.Sensors
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.Wallpaper
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExposedDropdownMenu
import androidx.compose.material3.ExposedDropdownMenuAnchorType
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import coil3.compose.AsyncImage
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicChannel
import eu.threedns.meshtube.ui.channel.ChannelLinks
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.PopupMenuShape
import eu.threedns.meshtube.ui.components.SettingsGroup
import eu.threedns.meshtube.ui.components.SettingsItem
import eu.threedns.meshtube.ui.components.openInstancePage
import eu.threedns.meshtube.ui.components.resolveUrl
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.home.rememberToaster
import eu.threedns.meshtube.ui.nav.Channel
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Navigator
import eu.threedns.meshtube.ui.nav.StudioAnalytics
import eu.threedns.meshtube.ui.nav.StudioChannel
import eu.threedns.meshtube.ui.nav.StudioChannels
import eu.threedns.meshtube.ui.nav.StudioComments
import eu.threedns.meshtube.ui.nav.StudioSubscribers
import eu.threedns.meshtube.ui.settings.ConfirmDialog
import eu.threedns.meshtube.ui.studio.common.ImageCropDialog
import eu.threedns.meshtube.ui.theme.MeshTubeTheme

/** Plattformen der Kanal-Links in der Reihenfolge des Webs (`channelLinkPlatforms`). */
private val PLATFORMS = listOf(
    "website", "mastodon", "matrix", "peertube", "x", "facebook", "instagram", "youtube",
    "tiktok", "github", "telegram", "discord", "signal", "linkedin", "email", "other",
)

/** Beispieladressen je Plattform (wie `platformMeta` im Web) – Adressen, keine Sprache, daher nicht übersetzt. */
private fun linkPlaceholder(platform: String): String = when (platform) {
    "website" -> "https://example.com"
    "mastodon" -> "https://mastodon.social/@name"
    "matrix" -> "@name:matrix.org"
    "peertube" -> "https://peertube.tld/c/name"
    "x" -> "https://x.com/name"
    "facebook" -> "https://facebook.com/name"
    "instagram" -> "https://instagram.com/name"
    "youtube" -> "https://youtube.com/@name"
    "tiktok" -> "https://tiktok.com/@name"
    "github" -> "https://github.com/name"
    "telegram" -> "https://t.me/name"
    "discord" -> "https://discord.gg/invite"
    "signal" -> "https://signal.me/#p/…"
    "linkedin" -> "https://linkedin.com/in/name"
    "email" -> "name@example.com"
    else -> "https://…"
}

/**
 * Kanal bearbeiten bzw. anlegen (wie /studio/channels/[id] im Web). „Zurück“ fragt nach, solange etwas ungespeichert
 * ist; Bilder laufen über Bildauswahl → [ImageCropDialog] → Upload.
 */
@Composable
internal fun ChannelEditScreen(channelId: String?) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val user by container.account.user.collectAsStateWithLifecycle()
    val vm = viewModel { ChannelEditViewModel(container, channelId) }
    val snackbar = remember { SnackbarHostState() }
    val toaster = rememberToaster()
    var confirmLeave by remember { mutableStateOf(false) }

    LaunchedEffect(vm) { vm.messages.collect { snackbar.showSnackbar(it) } }
    LaunchedEffect(vm.created) {
        val created = vm.created ?: return@LaunchedEffect
        toaster.show(R.string.studio_channels_created)
        // Gleich weiter in den Editor des neuen Kanals: Bild, Banner, Links, Sichtbarkeit.
        nav.replace(StudioChannel(created.id))
    }
    LaunchedEffect(vm.gone) {
        val channel = vm.channel ?: return@LaunchedEffect
        when (vm.gone) {
            ChannelGone.Transferred -> {
                toaster.show(R.string.studio_channels_transferred)
                nav.back()
            }
            ChannelGone.Deleted -> {
                toaster.show(R.string.studio_channels_deleted)
                leaveDeletedChannel(nav, channel)
            }
            null -> Unit
        }
    }

    val leave: () -> Unit = { if (vm.dirty) confirmLeave = true else nav.back() }
    BackHandler(enabled = vm.dirty) { confirmLeave = true }

    // Bild wählen → zuschneiden → hochladen. Gemerkt über Prozess-/Konfigurationswechsel (die Bildauswahl ist eine
    // eigene Activity, währenddessen kann die App beendet werden).
    var cropKind by rememberSaveable { mutableStateOf<String?>(null) }
    var cropUri by rememberSaveable { mutableStateOf<Uri?>(null) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) cropUri = uri else cropKind = null
    }
    val pick: (String) -> Unit = { kind ->
        cropKind = kind
        try {
            picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
        } catch (_: ActivityNotFoundException) {
            // Fernseher ohne Bildauswahl und ohne Dateimanager
            cropKind = null
            toaster.show(R.string.studio_channels_no_picker)
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                navigationIcon = { IconButton(onClick = leave) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back)) } },
                title = {
                    Text(
                        if (vm.isNew) stringResource(R.string.studio_channels_new_title) else vm.channel?.name ?: stringResource(R.string.studio_channels_edit_title),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                },
                actions = {
                    if (!vm.isNew && vm.formDirty) {
                        SaveButton(vm, Modifier.padding(end = 8.dp))
                    }
                },
            )
        },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        Box(Modifier.padding(padding).fillMaxSize()) {
            val channel = vm.channel
            val loadError = vm.loadError
            when {
                user == null -> StudioSignInBox()
                vm.isNew -> NewChannelForm(vm)
                channel == null && loadError != null -> ErrorBox(loadError, onRetry = vm::load)
                channel == null -> LoadingBox()
                else -> EditForm(vm, channel, pick)
            }
        }
    }

    if (confirmLeave) {
        ConfirmDialog(
            title = stringResource(R.string.studio_channels_discard_title),
            text = stringResource(R.string.studio_channels_discard_text),
            confirm = stringResource(R.string.studio_channels_discard_confirm),
            onConfirm = { nav.back() },
            onDismiss = { confirmLeave = false },
        )
    }
    vm.limitMessage?.let { message ->
        AlertDialog(
            onDismissRequest = { vm.limitMessage = null },
            icon = { Icon(Icons.Outlined.Info, null) },
            title = { Text(stringResource(R.string.studio_channels_limit_title)) },
            text = { Text(stringResource(R.string.studio_channels_limit_text, message)) },
            confirmButton = { TextButton(onClick = { vm.limitMessage = null }) { Text(stringResource(R.string.common_ok)) } },
        )
    }
    val uri = cropUri
    val kind = cropKind
    if (uri != null && kind != null) {
        val avatar = kind == "avatar"
        ImageCropDialog(
            uri = uri,
            aspect = if (avatar) 1f else 1920f / 600f,
            circle = avatar,
            maxWidth = if (avatar) 512 else 1920,
            onCropped = { bytes ->
                vm.uploadImage(kind, bytes)
                cropUri = null
                cropKind = null
            },
            onDismiss = {
                cropUri = null
                cropKind = null
            },
        )
    }
}

/**
 * Nach dem Löschen: alle Einträge zum Kanal vom Stapel nehmen (Editor, Kanalseite) – „Zurück“ landete sonst auf einer
 * Seite, die es nicht mehr gibt.
 */
private fun leaveDeletedChannel(nav: Navigator, channel: PublicChannel) {
    val stack = nav.backStack
    stack.removeAll {
        (it is StudioChannel && it.channelId == channel.id) ||
            (it is Channel && it.handle.removePrefix("@").equals(channel.handle, ignoreCase = true))
    }
    if (stack.isEmpty()) stack.add(StudioChannels)
}

@Composable
private fun SaveButton(vm: ChannelEditViewModel, modifier: Modifier = Modifier) {
    Button(onClick = vm::save, enabled = vm.canSave, modifier = modifier, shapes = ButtonDefaults.shapes()) {
        if (vm.saving) {
            LoadingIndicator(Modifier.size(20.dp), color = MaterialTheme.colorScheme.onPrimary)
        } else {
            Text(stringResource(if (vm.isNew) R.string.studio_channels_create else R.string.common_save))
        }
    }
}

/** Gerüst für beide Formulare: scrollbar, über der Tastatur, auf großen Bildschirmen mittig in Lesebreite. */
@Composable
private fun FormColumn(content: @Composable () -> Unit) {
    Box(Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()), contentAlignment = Alignment.TopCenter) {
        Column(Modifier.widthIn(max = 720.dp).fillMaxWidth().padding(bottom = 32.dp)) { content() }
    }
}

/** Neuer Kanal: nur Name, Handle (optional) und Beschreibung – alles Weitere im Editor, der sich danach öffnet. */
@Composable
private fun NewChannelForm(vm: ChannelEditViewModel) {
    FormColumn {
        SettingsGroup(padTop = false, footer = stringResource(R.string.studio_channels_new_hint)) {
            SettingsItem {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    NameField(vm)
                    HandleField(vm, optional = true)
                    DescriptionField(vm)
                }
            }
        }
        Spacer(Modifier.height(16.dp))
        SaveButton(vm, Modifier.padding(horizontal = 16.dp).fillMaxWidth().height(52.dp))
    }
}

@Composable
private fun EditForm(vm: ChannelEditViewModel, channel: PublicChannel, onPick: (String) -> Unit) {
    FormColumn {
        ChannelHeader(vm, channel, onPick)
        Shortcuts(channel)
        SettingsGroup(stringResource(R.string.studio_channels_section_info)) {
            SettingsItem {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    NameField(vm)
                    HandleField(vm, optional = false)
                    DescriptionField(vm)
                }
            }
        }
        LinksSection(vm)
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 16.dp), horizontalArrangement = Arrangement.End) {
            SaveButton(vm)
        }
        // Abschnitte, die sofort wirken – wer sie sieht, entscheidet das Recht (wie im Web).
        if (vm.isOwner || vm.isAdmin) AudienceSection(vm)
        if (vm.isOwner) {
            EditorsSection(vm)
            SyncSection(vm)
            FederationSection(vm)
            if (!channel.isDefault) {
                TransferSection(vm)
                DeleteSection(vm, channel)
            }
        }
    }
}

/** Banner und Kanalbild antippen zum Ändern; daneben Name, @handle und Zähler. */
@Composable
private fun ChannelHeader(vm: ChannelEditViewModel, channel: PublicChannel, onPick: (String) -> Unit) {
    val overlay = MeshTubeTheme.colors
    val changeBanner = stringResource(R.string.studio_channels_banner_change)
    val changeAvatar = stringResource(R.string.studio_channels_avatar_change)
    Column(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
        Box(
            Modifier
                .fillMaxWidth()
                .aspectRatio(16f / 5f)
                .clip(RoundedCornerShape(20.dp))
                .background(MaterialTheme.colorScheme.surfaceContainerHigh)
                .clickable(enabled = !vm.uploadingBanner) { onPick("banner") }
                .semantics { contentDescription = changeBanner },
            contentAlignment = Alignment.Center,
        ) {
            val banner = resolveUrl(channel.bannerUrl)
            if (banner != null) {
                AsyncImage(banner, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
            } else {
                Icon(Icons.Outlined.Wallpaper, null, Modifier.size(36.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (vm.uploadingBanner) {
                Box(Modifier.fillMaxSize().background(overlay.scrim), contentAlignment = Alignment.Center) { LoadingIndicator() }
            } else {
                Surface(
                    shape = CircleShape,
                    color = overlay.scrim,
                    contentColor = overlay.onVideo,
                    modifier = Modifier.align(Alignment.BottomEnd).padding(8.dp),
                ) {
                    Row(Modifier.padding(horizontal = 10.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Outlined.PhotoCamera, null, Modifier.size(16.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(changeBanner, style = MaterialTheme.typography.labelMedium)
                    }
                }
            }
        }
        Spacer(Modifier.height(16.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(88.dp)) {
                Box(
                    Modifier
                        .clip(CircleShape)
                        .clickable(enabled = !vm.uploadingAvatar) { onPick("avatar") }
                        .semantics { contentDescription = changeAvatar },
                ) {
                    ChannelAvatar(channel.avatarUrl, channel.name, 88.dp, live = channel.live)
                    if (vm.uploadingAvatar) {
                        Box(Modifier.size(88.dp).background(overlay.scrim, CircleShape), contentAlignment = Alignment.Center) { LoadingIndicator() }
                    }
                }
                // Kamera-Abzeichen: zeigt, dass das Bild antippbar ist (wie in den Profil-Einstellungen).
                Surface(shape = CircleShape, color = MaterialTheme.colorScheme.primary, modifier = Modifier.align(Alignment.BottomEnd).size(30.dp)) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(Icons.Outlined.PhotoCamera, null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onPrimary)
                    }
                }
            }
            Spacer(Modifier.width(16.dp))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(channel.name, style = MaterialTheme.typography.titleLarge, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text("@${channel.handle}", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                val counts = listOfNotNull(channel.subscriberCount?.let { Format.subscribers(it) }, channel.videoCount?.let { Format.videos(it) })
                if (counts.isNotEmpty()) {
                    Text(counts.joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (channel.isOwner == false) {
                    Pill(
                        stringResource(R.string.studio_channels_role_editor),
                        container = MaterialTheme.colorScheme.tertiaryContainer,
                        content = MaterialTheme.colorScheme.onTertiaryContainer,
                        modifier = Modifier.padding(top = 4.dp),
                    )
                }
            }
        }
    }
}

/** Wege von hier: öffentliche Kanalseite, Statistik, Abonnenten, Kommentare, Live-Dashboard (bleibt im Browser). */
@Composable
private fun Shortcuts(channel: PublicChannel) {
    val nav = LocalNavigator.current
    val container = LocalContainer.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val config by container.account.config.collectAsStateWithLifecycle()
    FlowRow(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        AssistChip(
            onClick = { nav.open(Channel(channel.handle)) },
            label = { Text(stringResource(R.string.studio_channels_view)) },
            leadingIcon = { Icon(Icons.Outlined.Visibility, null, Modifier.size(18.dp)) },
        )
        AssistChip(
            onClick = { nav.open(StudioAnalytics(channel.id)) },
            label = { Text(stringResource(R.string.studio_analytics)) },
            leadingIcon = { Icon(Icons.Outlined.BarChart, null, Modifier.size(18.dp)) },
        )
        AssistChip(
            onClick = { nav.open(StudioSubscribers(channel.id)) },
            label = { Text(stringResource(R.string.studio_subscribers)) },
            leadingIcon = { Icon(Icons.Outlined.Groups, null, Modifier.size(18.dp)) },
        )
        AssistChip(
            onClick = { nav.open(StudioComments(channel.id)) },
            label = { Text(stringResource(R.string.studio_comments)) },
            leadingIcon = { Icon(Icons.AutoMirrored.Outlined.Comment, null, Modifier.size(18.dp)) },
        )
        if (config?.livestreaming == true) {
            AssistChip(
                onClick = { openInstancePage(container, context, scope, "/studio/live/${channel.id}") },
                label = { Text(stringResource(R.string.studio_live)) },
                leadingIcon = { Icon(Icons.Outlined.Sensors, null, Modifier.size(18.dp)) },
                trailingIcon = { Icon(Icons.AutoMirrored.Outlined.OpenInNew, stringResource(R.string.common_open_in_browser), Modifier.size(16.dp)) },
            )
        }
    }
}

@Composable
private fun NameField(vm: ChannelEditViewModel) {
    var touched by rememberSaveable { mutableStateOf(false) }
    OutlinedTextField(
        value = vm.name,
        onValueChange = {
            touched = true
            vm.name = it.take(64)
        },
        modifier = Modifier.fillMaxWidth().tvDpadExit(),
        enabled = !vm.saving,
        singleLine = true,
        label = { Text(stringResource(R.string.studio_channels_name)) },
        isError = touched && !vm.nameValid,
        supportingText = { Text("${vm.name.length}/64") },
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Next).tvSafe(),
    )
}

/** Handle mit Echtzeit-Prüfung: Ladeanzeige, Haken oder Fehler im Feld, darunter der Satz dazu. */
@Composable
private fun HandleField(vm: ChannelEditViewModel, optional: Boolean) {
    val check = vm.handleCheck
    val scheme = MaterialTheme.colorScheme
    OutlinedTextField(
        value = vm.handle,
        onValueChange = vm::onHandleChange,
        modifier = Modifier.fillMaxWidth().tvDpadExit(),
        enabled = !vm.saving,
        singleLine = true,
        prefix = { Text("@") },
        label = { Text(stringResource(if (optional) R.string.studio_channels_handle_optional else R.string.studio_channels_handle)) },
        isError = check == HandleCheck.Taken || check == HandleCheck.Invalid,
        trailingIcon = {
            when (check) {
                HandleCheck.Checking -> LoadingIndicator(Modifier.size(24.dp))
                HandleCheck.Available -> Icon(Icons.Outlined.CheckCircle, null, tint = scheme.primary)
                HandleCheck.Taken, HandleCheck.Invalid -> Icon(Icons.Outlined.ErrorOutline, null, tint = scheme.error)
                HandleCheck.Idle -> Unit
            }
        },
        supportingText = {
            when (check) {
                HandleCheck.Checking -> Text(stringResource(R.string.studio_channels_handle_checking))
                HandleCheck.Available -> Text(stringResource(R.string.studio_channels_handle_available, vm.handle), color = scheme.primary)
                HandleCheck.Taken -> Text(stringResource(R.string.studio_channels_handle_taken))
                HandleCheck.Invalid -> Text(stringResource(R.string.studio_channels_handle_invalid))
                HandleCheck.Idle -> Text(stringResource(if (optional) R.string.studio_channels_handle_auto else R.string.studio_channels_handle_warning))
            }
        },
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii, imeAction = ImeAction.Next, autoCorrectEnabled = false).tvSafe(),
    )
}

@Composable
private fun DescriptionField(vm: ChannelEditViewModel) {
    OutlinedTextField(
        value = vm.description,
        onValueChange = { vm.description = it.take(1000) },
        modifier = Modifier.fillMaxWidth().tvDpadExit(),
        enabled = !vm.saving,
        minLines = 3,
        maxLines = 10,
        label = { Text(stringResource(R.string.studio_channels_description)) },
        supportingText = { Text("${vm.description.length}/1000") },
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences).tvSafe(),
    )
}

/** Links & soziale Netzwerke: Plattform, Adresse, bei „Sonstiges“ ein eigener Name; höchstens [MAX_LINKS]. */
@Composable
private fun LinksSection(vm: ChannelEditViewModel) {
    SettingsGroup(stringResource(R.string.studio_channels_links), footer = stringResource(R.string.studio_channels_links_hint)) {
        vm.links.forEach { link ->
            key(link.key) {
                SettingsItem {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.weight(1f)) {
                                PlatformPicker(link.platform, enabled = !vm.saving) { p -> vm.updateLink(link.key) { it.copy(platform = p) } }
                            }
                            IconButton(onClick = { vm.removeLink(link.key) }, enabled = !vm.saving) {
                                Icon(Icons.Outlined.Close, stringResource(R.string.studio_channels_link_remove))
                            }
                        }
                        OutlinedTextField(
                            value = link.url,
                            onValueChange = { v -> vm.updateLink(link.key) { it.copy(url = v.take(300)) } },
                            modifier = Modifier.fillMaxWidth().tvDpadExit(),
                            enabled = !vm.saving,
                            singleLine = true,
                            label = { Text(stringResource(R.string.studio_channels_link_address)) },
                            placeholder = { Text(linkPlaceholder(link.platform), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                            keyboardOptions = KeyboardOptions(
                                keyboardType = if (link.platform == "email") KeyboardType.Email else KeyboardType.Uri,
                                imeAction = ImeAction.Next,
                                autoCorrectEnabled = false,
                            ).tvSafe(),
                        )
                        if (link.platform == "other") {
                            OutlinedTextField(
                                value = link.label,
                                onValueChange = { v -> vm.updateLink(link.key) { it.copy(label = v.take(40)) } },
                                modifier = Modifier.fillMaxWidth().tvDpadExit(),
                                enabled = !vm.saving,
                                singleLine = true,
                                label = { Text(stringResource(R.string.studio_channels_link_label)) },
                                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next).tvSafe(),
                            )
                        }
                    }
                }
            }
        }
        if (vm.links.size < MAX_LINKS) {
            SettingsItem {
                OutlinedButton(onClick = vm::addLink, enabled = !vm.saving, shapes = ButtonDefaults.shapes()) {
                    Icon(Icons.Outlined.Add, null)
                    Spacer(Modifier.width(8.dp))
                    Text(stringResource(R.string.studio_channels_link_add))
                }
            }
        }
    }
}

/** Plattform eines Links als Aufklappfeld mit Symbol. */
@Composable
private fun PlatformPicker(selected: String, enabled: Boolean, onSelect: (String) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    ExposedDropdownMenuBox(expanded = expanded, onExpandedChange = { if (enabled) expanded = it }) {
        OutlinedTextField(
            value = stringResource(ChannelLinks.labelRes(selected)),
            onValueChange = {},
            readOnly = true,
            enabled = enabled,
            singleLine = true,
            label = { Text(stringResource(R.string.studio_channels_link_platform)) },
            leadingIcon = { Icon(ChannelLinks.icon(selected), null) },
            trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded) },
            modifier = Modifier.fillMaxWidth().menuAnchor(ExposedDropdownMenuAnchorType.PrimaryNotEditable, enabled).tvDpadExit(),
            keyboardOptions = KeyboardOptions.Default.tvSafe(),
        )
        ExposedDropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }, shape = PopupMenuShape) {
            PLATFORMS.forEach { platform ->
                DropdownMenuItem(
                    text = { Text(stringResource(ChannelLinks.labelRes(platform))) },
                    leadingIcon = { Icon(ChannelLinks.icon(platform), null) },
                    onClick = {
                        onSelect(platform)
                        expanded = false
                    },
                )
            }
        }
    }
}
