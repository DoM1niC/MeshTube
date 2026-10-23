package eu.threedns.meshtube.ui.settings

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AlternateEmail
import androidx.compose.material.icons.outlined.Badge
import androidx.compose.material.icons.outlined.Mail
import androidx.compose.material.icons.outlined.PhotoCamera
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.SettingsGroup
import eu.threedns.meshtube.ui.components.SettingsItem
import eu.threedns.meshtube.ui.components.SettingsNote
import eu.threedns.meshtube.ui.components.SettingsRow
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.util.Strings
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.RequestBody.Companion.toRequestBody

/** Profilbild und Anzeigename ändern; Meldungen gehen als Snackbar raus. */
class EditProfileViewModel(private val container: AppContainer) : ViewModel() {
    /** Eingabe des Anzeigenamens; null = noch nicht angefasst (zeigt den Namen des Kontos). */
    var name by mutableStateOf<String?>(null)
    var savingName by mutableStateOf(false)
        private set
    var uploading by mutableStateOf(false)
        private set
    private val _messages = MutableSharedFlow<String>(extraBufferCapacity = 4)
    val messages = _messages.asSharedFlow()

    fun saveName() {
        val value = name?.trim() ?: return
        if (savingName || value.length !in 1..64) return
        savingName = true
        viewModelScope.launch {
            runCatching { container.api.setDisplayName(value) }
                .onSuccess {
                    container.account.refresh()
                    name = null
                    _messages.tryEmit(Strings.get(R.string.settings_profile_saved))
                }
                .onFailure { _messages.tryEmit(profileError(it)) }
            savingName = false
        }
    }

    fun uploadAvatar(uri: Uri) {
        if (uploading) return
        uploading = true
        viewModelScope.launch {
            runCatching {
                val prepared = withContext(Dispatchers.IO) { AvatarImage.prepare(container.context, uri) }
                container.api.uploadAvatar(prepared.bytes.toRequestBody(prepared.type))
            }
                .onSuccess {
                    container.account.refresh()
                    _messages.tryEmit(Strings.get(R.string.settings_avatar_saved))
                }
                .onFailure { e ->
                    _messages.tryEmit(if (e is ApiException) profileError(e) else Strings.get(R.string.settings_avatar_unreadable))
                }
            uploading = false
        }
    }

    private fun profileError(e: Throwable): String =
        if (e is ApiException && e.code == "OIDC_MANAGED") Strings.get(R.string.settings_profile_oidc) else errorMessage(e)
}

/** Profil bearbeiten: Bild (Foto wählen → quadratisch zuschneiden → hochladen) und Anzeigename; SSO-Konten verwaltet der Anmeldedienst. */
@Composable
fun EditProfileScreen() {
    val container = LocalContainer.current
    val vm = viewModel { EditProfileViewModel(container) }
    val user by container.account.user.collectAsStateWithLifecycle()
    val snackbar = remember { SnackbarHostState() }
    LaunchedEffect(vm) { vm.messages.collect { snackbar.showSnackbar(it) } }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> uri?.let(vm::uploadAvatar) }
    val u = user

    SettingsScaffold(stringResource(R.string.settings_edit_profile), snackbar) {
        if (u == null) {
            SettingsGroup { SettingsNote(stringResource(R.string.settings_guest_text), indent = false) }
            return@SettingsScaffold
        }
        val managed = !u.isLocal
        Box(Modifier.fillMaxWidth().padding(top = 16.dp), contentAlignment = Alignment.Center) {
            Box(
                Modifier
                    .clip(CircleShape)
                    .clickable(enabled = !managed && !vm.uploading) {
                        picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                    },
            ) {
                ChannelAvatar(u.avatarUrl, u.displayName, 112.dp)
                if (vm.uploading) {
                    Box(Modifier.size(112.dp), contentAlignment = Alignment.Center) { LoadingIndicator() }
                }
            }
            if (!managed) {
                Surface(
                    shape = CircleShape,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.offset(x = 40.dp, y = 40.dp).size(36.dp),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(Icons.Outlined.PhotoCamera, stringResource(R.string.settings_avatar_change), Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onPrimary)
                    }
                }
            }
        }
        if (managed) {
            Spacer(Modifier.height(8.dp))
            SettingsGroup { SettingsNote(stringResource(R.string.settings_profile_oidc), indent = false) }
        }
        SettingsGroup(stringResource(R.string.settings_display_name)) {
            SettingsItem {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    val value = vm.name ?: u.displayName
                    OutlinedTextField(
                        value = value,
                        onValueChange = { vm.name = it.take(64) },
                        modifier = Modifier.fillMaxWidth().tvDpadExit(),
                        enabled = !managed && !vm.savingName,
                        singleLine = true,
                        label = { Text(stringResource(R.string.settings_display_name)) },
                        isError = vm.name != null && value.isBlank(),
                        supportingText = { Text(stringResource(R.string.settings_display_name_hint)) },
                        keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(imeAction = ImeAction.Done).tvSafe(),
                        keyboardActions = androidx.compose.foundation.text.KeyboardActions(onDone = { vm.saveName() }),
                    )
                    Button(
                        onClick = vm::saveName,
                        enabled = !managed && !vm.savingName && vm.name != null && value.trim().isNotEmpty() && value.trim() != u.displayName,
                        modifier = Modifier.align(Alignment.End),
                        shapes = ButtonDefaults.shapes(),
                    ) { Text(stringResource(R.string.common_save)) }
                }
            }
        }
        SettingsGroup(stringResource(R.string.settings_account_info)) {
            SettingsRow(stringResource(R.string.settings_email), u.email, Icons.Outlined.Mail)
            SettingsRow(stringResource(R.string.settings_username), u.username?.let { "@$it" } ?: stringResource(R.string.settings_username_none), Icons.Outlined.AlternateEmail)
            SettingsRow(
                stringResource(R.string.settings_sign_in_method),
                stringResource(if (u.isLocal) R.string.settings_sign_in_local_short else R.string.settings_sign_in_oidc),
                Icons.Outlined.Badge,
            )
        }
        Spacer(Modifier.height(24.dp))
    }
}
