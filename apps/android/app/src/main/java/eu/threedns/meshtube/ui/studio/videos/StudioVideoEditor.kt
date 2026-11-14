package eu.threedns.meshtube.ui.studio.videos

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.ContentCut
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Insights
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material.icons.outlined.Smartphone
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearWavyProgressIndicator
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.movableContentOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.createSavedStateHandle
import androidx.lifecycle.viewmodel.compose.viewModel
import coil3.compose.AsyncImage
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.ui.channel.copyToClipboard
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.LoadingBox
import eu.threedns.meshtube.ui.components.PopupMenuShape
import eu.threedns.meshtube.ui.components.openInstancePage
import eu.threedns.meshtube.ui.components.resolveUrl
import eu.threedns.meshtube.ui.components.shareLink
import eu.threedns.meshtube.ui.components.videoShareUrl
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.StudioVideoAnalytics
import eu.threedns.meshtube.ui.settings.ConfirmDialog
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import kotlinx.coroutines.delay

/** Ab dieser Breite stehen Formular und Vorschau nebeneinander (wie im Web ab `lg`). */
private val TWO_PANE_FROM = 840.dp

/**
 * Video bearbeiten: Vorschau mit Verarbeitungsstand, alle Felder des Webs, Vorschaubild, Untertitel, Nutzer-Kreis,
 * Mit-Produzenten; „Speichern“ in der Kopfzeile. Ungespeicherte Änderungen fragen beim Zurück nach.
 */
@Composable
internal fun StudioVideoEditor(videoId: String) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val vm = viewModel { StudioVideoViewModel(container, videoId, createSavedStateHandle()) }
    val snackbar = remember { SnackbarHostState() }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var confirmDiscard by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }

    LaunchedEffect(vm) { vm.messages.collect { snackbar.showSnackbar(it) } }
    LaunchedEffect(vm.deleted) { if (vm.deleted) nav.back() }
    // Verarbeitung bzw. Transkription nur abfragen, solange etwas läuft und der Bildschirm sichtbar ist.
    val processing = vm.processing
    LaunchedEffect(processing, lifecycle) {
        if (!processing) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                vm.pollProcessing()
                delay(StudioVideoViewModel.PROGRESS_POLL_MS)
            }
        }
    }
    val captionsActive = vm.captionsActive
    LaunchedEffect(captionsActive, lifecycle) {
        if (!captionsActive) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                delay(StudioVideoViewModel.CAPTION_POLL_MS)
                vm.refreshCaptions()
            }
        }
    }

    val dirty = vm.dirty || vm.tagInput.isNotBlank()
    BackHandler(enabled = dirty) { confirmDiscard = true }
    val goBack = { if (dirty) confirmDiscard = true else nav.back() }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(stringResource(R.string.studio_videos_edit_title), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        vm.video?.let {
                            Text(
                                it.title,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                },
                navigationIcon = { IconButton(onClick = goBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back)) } },
                actions = {
                    val video = vm.video
                    if (vm.form != null && video != null) {
                        Button(
                            onClick = vm::save,
                            enabled = dirty && !vm.saving,
                            shapes = ButtonDefaults.shapes(),
                            contentPadding = ButtonDefaults.SmallContentPadding,
                        ) {
                            if (vm.saving) {
                                LoadingIndicator(Modifier.size(20.dp), color = MaterialTheme.colorScheme.onPrimary)
                                Spacer(Modifier.width(8.dp))
                            }
                            Text(stringResource(if (vm.saving) R.string.studio_videos_saving else R.string.common_save))
                        }
                        EditorMenu(video, onDelete = { confirmDelete = true })
                    }
                },
            )
        },
        snackbarHost = { SnackbarHost(snackbar) },
    ) { padding ->
        val video = vm.video
        val form = vm.form
        Box(Modifier.fillMaxSize().padding(padding).consumeWindowInsets(padding)) {
            when {
                form == null && vm.loadError != null -> ErrorBox(vm.loadError, onRetry = vm::load)
                form == null || video == null -> LoadingBox()
                else -> Column(Modifier.fillMaxSize()) {
                    vm.saveError?.let { SaveErrorBanner(it) }
                    EditorBody(vm, video, form, onDelete = { confirmDelete = true })
                }
            }
        }
    }

    if (confirmDiscard) {
        ConfirmDialog(
            title = stringResource(R.string.studio_videos_discard_title),
            text = stringResource(R.string.studio_videos_discard_text),
            confirm = stringResource(R.string.studio_videos_discard_confirm),
            onConfirm = {
                vm.discard()
                nav.back()
            },
            onDismiss = { confirmDiscard = false },
        )
    }
    if (confirmDelete) {
        ConfirmDialog(
            title = stringResource(R.string.studio_videos_delete_title),
            text = stringResource(R.string.studio_videos_delete_text, vm.video?.title.orEmpty()),
            confirm = stringResource(R.string.common_delete),
            onConfirm = vm::delete,
            onDismiss = { confirmDelete = false },
            icon = Icons.Outlined.Delete,
        )
    }
}

/** Fehler beim Speichern fest unter der Kopfzeile – auch sichtbar, wenn man weit unten im Formular steht. */
@Composable
private fun SaveErrorBanner(text: String) {
    Surface(color = MaterialTheme.colorScheme.errorContainer, contentColor = MaterialTheme.colorScheme.onErrorContainer, modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.ErrorOutline, null)
            Spacer(Modifier.width(12.dp))
            Text(text, style = MaterialTheme.typography.bodyMedium)
        }
    }
}

@Composable
private fun EditorBody(vm: StudioVideoViewModel, video: PublicVideo, form: VideoForm, onDelete: () -> Unit) {
    // EINE Instanz für beide Anordnungen: Beim Drehen wechselt nur der Zweig – ohne das verlören Vorschaubild- und
    // Untertitel-Abschnitt den offenen Zuschnitt und die Anmeldung ihrer Dateiauswahl (das Ergebnis verpuffte).
    val formSections = remember(vm) {
        movableContentOf { v: PublicVideo, f: VideoForm -> FormSections(vm, v, f) }
    }
    BoxWithConstraints(Modifier.fillMaxSize().imePadding()) {
        val wide = maxWidth >= TWO_PANE_FROM
        Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), contentAlignment = Alignment.TopCenter) {
            if (wide) {
                Row(
                    Modifier.widthIn(max = 1200.dp).fillMaxWidth().padding(24.dp),
                    horizontalArrangement = Arrangement.spacedBy(24.dp),
                ) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(16.dp)) { formSections(video, form) }
                    Column(Modifier.width(360.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                        PreviewCard(vm, video)
                        MoreCard(video, onDelete)
                    }
                }
            } else {
                Column(
                    Modifier.widthIn(max = 720.dp).fillMaxWidth().padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    PreviewCard(vm, video)
                    formSections(video, form)
                    MoreCard(video, onDelete)
                    Spacer(Modifier.height(24.dp))
                }
            }
        }
    }
}

@Composable
private fun FormSections(vm: StudioVideoViewModel, video: PublicVideo, form: VideoForm) {
    DetailsSection(vm, form)
    ThumbnailSection(vm, video)
    VisibilitySection(vm, form)
    SettingsSection(vm, video, form)
    CaptionsSection(vm, video)
    CollaboratorsSection(vm)
}

/** ⋮ in der Kopfzeile: Ansehen, Teilen, Statistik, Schnitt und Short im Browser, Löschen. */
@Composable
private fun EditorMenu(video: PublicVideo, onDelete: () -> Unit) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var open by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { open = true }) { Icon(Icons.Filled.MoreVert, stringResource(R.string.studio_videos_more_actions)) }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }, shape = PopupMenuShape) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.studio_videos_action_watch)) },
                leadingIcon = { Icon(Icons.Outlined.PlayArrow, null) },
                onClick = { open = false; nav.openVideo(video) },
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.common_share)) },
                leadingIcon = { Icon(Icons.Outlined.Share, null) },
                onClick = { open = false; shareLink(context, videoShareUrl(container, video), video.title) },
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.studio_videos_action_analytics)) },
                leadingIcon = { Icon(Icons.Outlined.Insights, null) },
                onClick = { open = false; nav.open(StudioVideoAnalytics(video.id)) },
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.studio_videos_action_trim)) },
                leadingIcon = { Icon(Icons.Outlined.ContentCut, null) },
                onClick = { open = false; openInstancePage(container, context, scope, "/studio/videos/${video.id}/editor") },
            )
            if (!video.isShort) {
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.studio_videos_action_short)) },
                    leadingIcon = { Icon(Icons.Outlined.Smartphone, null) },
                    onClick = { open = false; openInstancePage(container, context, scope, "/studio/videos/${video.id}/short") },
                )
            }
            DropdownMenuItem(
                text = { Text(stringResource(R.string.studio_videos_action_delete), color = MaterialTheme.colorScheme.error) },
                leadingIcon = { Icon(Icons.Outlined.Delete, null, tint = MaterialTheme.colorScheme.error) },
                onClick = { open = false; onDelete() },
            )
        }
    }
}

/** Vorschau und Eckdaten (rechte Spalte im Web): Bild, Verarbeitungsstand, Link, Status, Format, Dauer, Aufrufe. */
@Composable
private fun PreviewCard(vm: StudioVideoViewModel, video: PublicVideo) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val scheme = MaterialTheme.colorScheme
    val link = videoShareUrl(container, video)
    Surface(shape = RoundedCornerShape(24.dp), color = scheme.surfaceContainerLow, modifier = Modifier.fillMaxWidth()) {
        Column {
            Box(
                Modifier
                    .fillMaxWidth()
                    .heightIn(max = 360.dp)
                    .background(MeshTubeTheme.colors.placeholder),
                contentAlignment = Alignment.Center,
            ) {
                AsyncImage(
                    model = resolveUrl(video.thumbnailUrl),
                    contentDescription = stringResource(R.string.studio_videos_thumbnail_current),
                    contentScale = ContentScale.Crop,
                    modifier = Modifier
                        .then(if (video.isShort) Modifier.height(320.dp).aspectRatio(9f / 16f) else Modifier.fillMaxWidth().aspectRatio(16f / 9f))
                        .clickable(enabled = video.isReady, onClickLabel = stringResource(R.string.studio_videos_action_watch)) { nav.openVideo(video) },
                )
            }
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                when {
                    video.inProgress -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        val percent = progressPercent(vm.progress)
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            LoadingIndicator(Modifier.size(24.dp))
                            Spacer(Modifier.width(8.dp))
                            Text(
                                stringResource(if (video.status == "queued") R.string.studio_videos_waiting_runner else R.string.studio_videos_runner_processing),
                                style = MaterialTheme.typography.bodyMedium,
                                modifier = Modifier.weight(1f),
                            )
                            Text("$percent %", style = MaterialTheme.typography.labelLarge, color = scheme.onSurfaceVariant)
                        }
                        LinearWavyProgressIndicator(progress = { (percent / 100f).coerceAtLeast(0.02f) }, modifier = Modifier.fillMaxWidth())
                        FieldHint(stringResource(R.string.studio_videos_processing_edit_hint))
                    }
                    video.status == "failed" -> Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Outlined.ErrorOutline, null, tint = scheme.error)
                        Spacer(Modifier.width(8.dp))
                        Text(stringResource(R.string.studio_videos_processing_failed), color = scheme.error, style = MaterialTheme.typography.bodyMedium)
                    }
                }
                Column {
                    Text(stringResource(R.string.studio_videos_link), style = MaterialTheme.typography.labelMedium, color = scheme.onSurfaceVariant)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            link,
                            color = scheme.primary,
                            style = MaterialTheme.typography.bodyMedium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        IconButton(onClick = { copyToClipboard(context, video.title, link, R.string.studio_videos_link_copied) }) {
                            Icon(Icons.Outlined.ContentCopy, stringResource(R.string.studio_videos_copy_link))
                        }
                        IconButton(onClick = { shareLink(context, link, video.title) }) { Icon(Icons.Outlined.Share, stringResource(R.string.common_share)) }
                    }
                }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Fact(
                        stringResource(R.string.studio_videos_fact_status),
                        stringResource(
                            when {
                                video.isReady -> R.string.studio_videos_status_done
                                video.status == "failed" -> R.string.studio_videos_status_failed
                                else -> R.string.studio_videos_status_in_processing
                            },
                        ),
                    )
                    Fact(
                        stringResource(R.string.studio_videos_fact_format),
                        stringResource(if (video.isShort) R.string.studio_videos_kind_short else R.string.studio_videos_kind_video),
                    )
                    Fact(stringResource(R.string.studio_videos_fact_duration), video.durationSeconds?.let { Format.duration(it) } ?: "—")
                    Fact(stringResource(R.string.studio_videos_fact_views), Format.compact(video.views))
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilledTonalButton(onClick = { nav.openVideo(video) }, shapes = ButtonDefaults.shapes()) {
                        Icon(Icons.Outlined.PlayArrow, null)
                        Spacer(Modifier.width(6.dp))
                        Text(stringResource(R.string.studio_videos_action_watch))
                    }
                    OutlinedButton(onClick = { nav.open(StudioVideoAnalytics(video.id)) }, shapes = ButtonDefaults.shapes()) {
                        Icon(Icons.Outlined.Insights, null)
                        Spacer(Modifier.width(6.dp))
                        Text(stringResource(R.string.studio_videos_action_analytics))
                    }
                }
            }
        }
    }
}

@Composable
private fun Fact(label: String, value: String) {
    Column {
        Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, style = MaterialTheme.typography.titleSmall)
    }
}

/** Schnitt und „Short daraus“ (im Browser) sowie Löschen. */
@Composable
private fun MoreCard(video: PublicVideo, onDelete: () -> Unit) {
    val container = LocalContainer.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    EditorSection(stringResource(R.string.studio_videos_section_more), hint = stringResource(R.string.studio_videos_browser_hint)) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(
                onClick = { openInstancePage(container, context, scope, "/studio/videos/${video.id}/editor") },
                shapes = ButtonDefaults.shapes(),
            ) {
                Icon(Icons.Outlined.ContentCut, null)
                Spacer(Modifier.width(6.dp))
                Text(stringResource(R.string.studio_videos_action_trim))
            }
            if (!video.isShort) {
                OutlinedButton(
                    onClick = { openInstancePage(container, context, scope, "/studio/videos/${video.id}/short") },
                    shapes = ButtonDefaults.shapes(),
                ) {
                    Icon(Icons.Outlined.Smartphone, null)
                    Spacer(Modifier.width(6.dp))
                    Text(stringResource(R.string.studio_videos_action_short))
                }
            }
        }
        OutlinedButton(
            onClick = onDelete,
            shapes = ButtonDefaults.shapes(),
            colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error),
        ) {
            Icon(Icons.Outlined.Delete, null)
            Spacer(Modifier.width(6.dp))
            Text(stringResource(R.string.studio_videos_action_delete))
        }
    }
}
