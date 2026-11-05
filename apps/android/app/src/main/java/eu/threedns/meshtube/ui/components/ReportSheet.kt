package eu.threedns.meshtube.ui.components

import android.widget.Toast
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.data.api.ReportBody
import eu.threedns.meshtube.ui.nav.LocalContainer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** Gründe wie im Web (`reportReasons` in packages/shared) – Reihenfolge und Werte gleich. */
private val REPORT_REASONS = listOf(
    "spam" to R.string.report_reason_spam,
    "sexual" to R.string.report_reason_sexual,
    "violence" to R.string.report_reason_violence,
    "hate" to R.string.report_reason_hate,
    "harmful" to R.string.report_reason_harmful,
    "child-safety" to R.string.report_reason_child_safety,
    "copyright" to R.string.report_reason_copyright,
    "misinformation" to R.string.report_reason_misinformation,
    "other" to R.string.report_reason_other,
)

private const val DETAIL_MAX = 1000

/** Darf das Video gemeldet werden? Nur lokale (Meldungen hängen an der Tabelle videos) und nicht die eigenen. */
fun reportable(video: PublicVideo, own: Boolean): Boolean = !video.remote && !own

/**
 * „Video melden“ wie der ReportDialog im Web: Grund wählen, optional Details, senden (`POST /videos/:id/report`).
 * Zweimal dasselbe Video meldet der Server mit 409 – seine Meldung kommt in der Sprache der App zurück.
 */
@Composable
fun ReportSheet(video: PublicVideo, onDismiss: () -> Unit) {
    val container = LocalContainer.current
    val context = LocalContext.current.applicationContext
    var reason by rememberSaveable { mutableStateOf<String?>(null) }
    var detail by rememberSaveable { mutableStateOf("") }
    var sending by rememberSaveable { mutableStateOf(false) }
    val submitted = stringResource(R.string.report_submitted)
    val failed = stringResource(R.string.report_failed)

    fun send() {
        val r = reason ?: return
        sending = true
        // Im Scope des Containers: Das Blatt schließt gleich, der Aufruf soll trotzdem zu Ende laufen.
        container.scope.launch {
            try {
                container.api.reportVideo(video.id, ReportBody(r, detail.trim().takeIf { it.isNotEmpty() }))
                Toast.makeText(context, submitted, Toast.LENGTH_LONG).show()
                onDismiss()
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiException) {
                Toast.makeText(context, e.message.takeIf { it.isNotBlank() } ?: failed, Toast.LENGTH_LONG).show()
                if (e.status == 409) onDismiss()
            } catch (_: Exception) {
                Toast.makeText(context, failed, Toast.LENGTH_LONG).show()
            } finally {
                sending = false
            }
        }
    }

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberFullSheetState()) {
        Column(
            Modifier
                .navigationBarsPadding()
                .imePadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 24.dp)
                .padding(bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                stringResource(R.string.report_title, stringResource(if (video.isShort) R.string.report_label_short else R.string.report_label_video)),
                style = MaterialTheme.typography.titleLarge,
            )
            Text(
                stringResource(R.string.report_choose_reason),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(bottom = 8.dp),
            )
            REPORT_REASONS.forEach { (value, label) ->
                Row(
                    Modifier
                        .fillMaxWidth()
                        .selectable(selected = reason == value, enabled = !sending, role = Role.RadioButton) { reason = value }
                        .padding(vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    RadioButton(selected = reason == value, onClick = null, enabled = !sending)
                    Spacer(Modifier.size(12.dp))
                    Text(stringResource(label), style = MaterialTheme.typography.bodyLarge)
                }
            }
            OutlinedTextField(
                value = detail,
                onValueChange = { if (it.length <= DETAIL_MAX) detail = it },
                enabled = !sending,
                placeholder = { Text(stringResource(R.string.report_details)) },
                minLines = 2,
                maxLines = 5,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences).tvSafe(),
                modifier = Modifier.fillMaxWidth().padding(top = 8.dp).tvDpadExit(),
            )
            Spacer(Modifier.height(8.dp))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = onDismiss, enabled = !sending) { Text(stringResource(R.string.common_cancel)) }
                Spacer(Modifier.size(8.dp))
                Button(onClick = ::send, enabled = reason != null && !sending, shapes = ButtonDefaults.shapes()) {
                    if (sending) LoadingIndicator(Modifier.size(20.dp), color = MaterialTheme.colorScheme.onPrimary) else Text(stringResource(R.string.report_send))
                }
            }
        }
    }
}
