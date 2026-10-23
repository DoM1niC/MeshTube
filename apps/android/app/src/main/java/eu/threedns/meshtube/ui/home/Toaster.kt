package eu.threedns.meshtube.ui.home

import android.content.Context
import android.content.res.Resources
import android.widget.Toast
import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import eu.threedns.meshtube.R

/**
 * Kurze Meldungen (Toast) aus Bildschirmen. Texte kommen über [LocalResources] statt über den Context: Die folgen einem
 * Sprach- oder Konfigurationswechsel, ein gemerkter Context-Text bliebe alt.
 */
class Toaster internal constructor(private val context: Context, private val resources: Resources) {
    fun show(text: String, long: Boolean = false) {
        Toast.makeText(context, text, if (long) Toast.LENGTH_LONG else Toast.LENGTH_SHORT).show()
    }

    fun show(@StringRes id: Int, vararg args: Any) = show(resources.getString(id, *args))

    fun showLong(@StringRes id: Int, vararg args: Any) = show(resources.getString(id, *args), long = true)

    /** Fehlermeldung: die (schon übersetzte) Meldung des Servers, sonst [fallback]. */
    fun error(e: Throwable, @StringRes fallback: Int = R.string.common_error_unknown) =
        show(e.message?.takeIf { it.isNotBlank() } ?: resources.getString(fallback))
}

@Composable
fun rememberToaster(): Toaster {
    val context = LocalContext.current
    val resources = LocalResources.current
    return remember(context, resources) { Toaster(context, resources) }
}
