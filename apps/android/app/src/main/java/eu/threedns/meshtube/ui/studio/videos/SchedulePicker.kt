package eu.threedns.meshtube.ui.studio.videos

import android.text.format.DateFormat
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CalendarMonth
import androidx.compose.material.icons.outlined.Keyboard
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.SelectableDates
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimeInput
import androidx.compose.material3.TimePicker
import androidx.compose.material3.TimePickerDialog
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import eu.threedns.meshtube.R
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.util.Strings
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

/*
 * Geplante Veröffentlichung: Datum und Uhrzeit getrennt wählen (M3 DatePicker/TimePicker), gerechnet in der Zeitzone
 * des Geräts. Der DatePicker arbeitet in UTC-Mitternacht – deshalb wird nur das DATUM übernommen und mit der Uhrzeit
 * in der lokalen Zone zusammengesetzt (sonst verrutscht der Tag östlich bzw. westlich von Greenwich).
 */

@Composable
fun SchedulePicker(at: Long?, onChange: (Long) -> Unit, enabled: Boolean = true) {
    val zone = ZoneId.systemDefault()
    val current = at ?: System.currentTimeMillis()
    val local = Instant.ofEpochMilli(current).atZone(zone)
    val locale by Strings.locale.collectAsStateWithLifecycle()
    var pickDate by remember { mutableStateOf(false) }
    var pickTime by remember { mutableStateOf(false) }

    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedButton(onClick = { pickDate = true }, enabled = enabled, modifier = Modifier.weight(1f), shapes = ButtonDefaults.shapes()) {
            Icon(Icons.Outlined.CalendarMonth, null)
            Spacer(Modifier.width(8.dp))
            Text(local.format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale)), maxLines = 1)
        }
        OutlinedButton(onClick = { pickTime = true }, enabled = enabled, modifier = Modifier.weight(1f), shapes = ButtonDefaults.shapes()) {
            Icon(Icons.Outlined.Schedule, null)
            Spacer(Modifier.width(8.dp))
            Text(local.format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale)), maxLines = 1)
        }
    }

    if (pickDate) {
        val today = LocalDate.now(zone)
        val state = rememberDatePickerState(
            initialSelectedDateMillis = local.toLocalDate().atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli(),
            selectableDates = remember(today) {
                object : SelectableDates {
                    override fun isSelectableDate(utcTimeMillis: Long): Boolean =
                        !Instant.ofEpochMilli(utcTimeMillis).atZone(ZoneOffset.UTC).toLocalDate().isBefore(today)

                    override fun isSelectableYear(year: Int): Boolean = year >= today.year
                }
            },
        )
        DatePickerDialog(
            onDismissRequest = { pickDate = false },
            confirmButton = {
                TextButton(onClick = {
                    state.selectedDateMillis?.let { utc ->
                        val date = Instant.ofEpochMilli(utc).atZone(ZoneOffset.UTC).toLocalDate()
                        onChange(date.atTime(local.hour, local.minute).atZone(zone).toInstant().toEpochMilli())
                    }
                    pickDate = false
                }) { Text(stringResource(R.string.common_ok)) }
            },
            dismissButton = { TextButton(onClick = { pickDate = false }) { Text(stringResource(R.string.common_cancel)) } },
        ) { DatePicker(state) }
    }

    if (pickTime) {
        val context = LocalContext.current
        val state = rememberTimePickerState(initialHour = local.hour, initialMinute = local.minute, is24Hour = DateFormat.is24HourFormat(context))
        // Auf dem Fernseher gleich die Eingabe mit Ziffern – das Zifferblatt ist mit dem Steuerkreuz mühsam.
        val tv = LocalContainer.current.isTv
        var input by remember { mutableStateOf(tv) }
        TimePickerDialog(
            onDismissRequest = { pickTime = false },
            confirmButton = {
                TextButton(onClick = {
                    val date = local.toLocalDate()
                    onChange(date.atTime(state.hour, state.minute).atZone(zone).toInstant().toEpochMilli())
                    pickTime = false
                }) { Text(stringResource(R.string.common_ok)) }
            },
            title = { Text(stringResource(R.string.studio_videos_schedule_time)) },
            modeToggleButton = {
                IconButton(onClick = { input = !input }) {
                    Icon(
                        if (input) Icons.Outlined.Schedule else Icons.Outlined.Keyboard,
                        stringResource(if (input) R.string.studio_videos_time_dial else R.string.studio_videos_time_input),
                    )
                }
            },
            dismissButton = { TextButton(onClick = { pickTime = false }) { Text(stringResource(R.string.common_cancel)) } },
        ) {
            if (input) TimeInput(state) else TimePicker(state)
        }
    }
}
