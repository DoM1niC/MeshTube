package eu.threedns.meshtube.update

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import androidx.annotation.StringRes
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import eu.threedns.meshtube.MainActivity
import eu.threedns.meshtube.R
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.util.Strings
import eu.threedns.meshtube.util.bestEffort

/** Verständlicher Text zu einem Fehler beim Update. */
@get:StringRes
val UpdateError.text: Int
    get() = when (this) {
        UpdateError.NETWORK -> R.string.update_error_network
        UpdateError.INVALID -> R.string.update_error_invalid
        UpdateError.CHECKSUM -> R.string.update_error_checksum
        UpdateError.PACKAGE -> R.string.update_error_package
        UpdateError.SIGNATURE -> R.string.update_error_signature
        UpdateError.STORAGE -> R.string.update_error_storage
        UpdateError.BLOCKED -> R.string.update_error_blocked
        UpdateError.CONFLICT -> R.string.update_error_conflict
        UpdateError.INSTALL -> R.string.update_error_install
    }

/**
 * Benachrichtigungen des Updates im eigenen, leisen Kanal „App-Updates“: verfügbar (mit
 * „Aktualisieren“), Fortschritt, bereit zum Installieren, Fehler, erledigt. Immer nur eine.
 */
internal class UpdateNotifications(private val context: Context) {
    private val manager = NotificationManagerCompat.from(context)

    private enum class Kind { AVAILABLE, PROGRESS, CONFIRM, FAILED, INSTALLED }

    /** Welche gerade zu sehen ist (null = keine). */
    @Volatile
    private var shown: Kind? = null

    /** Ist gerade eine zu sehen? Dann folgen ihr Fortschritt und Fehler. */
    val visible: Boolean get() = shown != null

    fun available(info: UpdateInfo) = post(
        Kind.AVAILABLE,
        builder()
            .setContentTitle(Strings.get(R.string.update_available_title, info.versionName))
            .setContentText(Strings.get(R.string.update_notif_available_text))
            .setContentIntent(openApp())
            .setAutoCancel(true)
            .addAction(0, Strings.get(R.string.update_action_update), update())
            .build(),
    )

    /** Fortschritt, solange die App beim Laden nicht zu sehen ist. */
    fun progress(info: UpdateInfo, bytes: Long) = post(
        Kind.PROGRESS,
        builder()
            .setContentTitle(Strings.get(R.string.update_downloading_title, info.versionName))
            .setContentText(Strings.get(R.string.update_downloading_progress, Format.bytes(bytes), Format.bytes(info.size)))
            .setProgress(100, (UpdateRules.progress(bytes, info.size) * 100).toInt(), false)
            .setContentIntent(openApp())
            // Endet der Prozess mitten im Laden, soll kein Fortschritt stehen bleiben.
            .setTimeoutAfter(PROGRESS_TIMEOUT_MS)
            .build(),
    )

    /** Im Hintergrund fertig geladen: Antippen öffnet den Bestätigungsdialog von Android. */
    fun confirm(info: UpdateInfo, confirm: Intent) {
        val pending = PendingIntent.getActivity(context, REQUEST_CONFIRM, confirm, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        post(
            Kind.CONFIRM,
            builder()
                .setContentTitle(Strings.get(R.string.update_notif_ready_title, info.versionName))
                .setContentText(Strings.get(R.string.update_notif_ready_text))
                .setContentIntent(pending)
                .setAutoCancel(true)
                .addAction(0, Strings.get(R.string.update_action_install), pending)
                .build(),
        )
    }

    fun failed(error: UpdateError) = post(
        Kind.FAILED,
        builder()
            .setContentTitle(Strings.get(R.string.update_failed_title))
            .setContentText(Strings.get(error.text))
            .setStyle(NotificationCompat.BigTextStyle().bigText(Strings.get(error.text)))
            .setContentIntent(openApp())
            .setAutoCancel(true)
            .apply { if (error != UpdateError.SIGNATURE) addAction(0, Strings.get(R.string.update_action_retry), update()) }
            .build(),
    )

    fun installed(versionName: String) = post(
        Kind.INSTALLED,
        builder()
            .setContentTitle(Strings.get(R.string.update_notif_installed_title))
            .setContentText(Strings.get(R.string.update_notif_installed_text, versionName))
            .setContentIntent(openApp())
            .setAutoCancel(true)
            .build(),
    )

    fun cancel() {
        shown = null
        manager.cancel(ID)
    }

    /** App geöffnet: „verfügbar“, Fortschritt und „aktualisiert“ zeigt dann die Oberfläche. */
    fun onAppOpened() {
        if (shown == Kind.AVAILABLE || shown == Kind.PROGRESS || shown == Kind.INSTALLED) cancel()
    }

    private fun post(kind: Kind, notification: Notification) {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        createChannel()
        bestEffort {
            manager.notify(ID, notification)
            shown = kind
        }
    }

    private fun builder() = NotificationCompat.Builder(context, CHANNEL)
        .setSmallIcon(R.drawable.ic_stat_meshtube)
        .setColor(BRAND_COLOR)
        .setCategory(NotificationCompat.CATEGORY_STATUS)
        .setOnlyAlertOnce(true)
        .setSilent(true)

    // Bei jedem Posten neu anlegen: so folgt der Kanalname auch einem Sprachwechsel.
    private fun createChannel() {
        val channel = NotificationChannel(CHANNEL, Strings.get(R.string.update_channel), NotificationManager.IMPORTANCE_LOW).apply {
            description = Strings.get(R.string.update_channel_desc)
            setShowBadge(false)
        }
        context.getSystemService(NotificationManager::class.java)?.createNotificationChannel(channel)
    }

    private fun openApp(): PendingIntent = PendingIntent.getActivity(
        context,
        REQUEST_OPEN,
        Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    /**
     * „Aktualisieren“ bzw. „Erneut versuchen“: öffnet MeshTube und startet dort das Update. Im
     * Vordergrund klappt der Download sicher (im Hintergrund sperrt Android das Netz oft), man
     * sieht den Fortschritt, und Androids Bestätigungsdialog erscheint direkt danach.
     */
    private fun update(): PendingIntent = PendingIntent.getActivity(
        context,
        REQUEST_UPDATE,
        Intent(context, MainActivity::class.java)
            .setAction(AppUpdater.ACTION_START_UPDATE)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    companion object {
        const val CHANNEL = "app_updates"
        private const val ID = 0x75706474 // „updt“
        private const val REQUEST_OPEN = 0x7570
        private const val REQUEST_UPDATE = 0x7571
        private const val REQUEST_CONFIRM = 0x7572
        private const val BRAND_COLOR = 0xFFE11D48.toInt()
        private const val PROGRESS_TIMEOUT_MS = 10 * 60_000L
    }
}
