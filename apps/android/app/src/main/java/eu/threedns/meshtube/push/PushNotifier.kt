package eu.threedns.meshtube.push

import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.MainActivity
import eu.threedns.meshtube.MeshTubeApp
import eu.threedns.meshtube.R
import eu.threedns.meshtube.util.Strings
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import okhttp3.Request
import java.util.concurrent.TimeUnit

/**
 * Anzeige der Push-Nachrichten für beide Wege (UnifiedPush über [MeshTubePushService], FCM über [MeshTubeFcmService]) –
 * wie in der alten App: feste Notify-ID [NOTIFY_ID] mit Tag = In-App-ID (gezielt schließbar, doppelte Zustellung ersetzt
 * sich selbst), Aufräum-Nachrichten schließen auch bei offener App, im Vordergrund erscheint nichts (die Glocke zählt
 * neu). Neu: ein Kanal je Art ([PushChannels]) und das Vorschaubild als großes Bild.
 */
object PushNotifier {
    const val NOTIFY_ID = 424242
    private const val TAG = "MeshTubePush"

    /** Größe, bis zu der ein Vorschaubild geladen wird (öffentliche Standbilder sind 1280×720 WebP, wenige 100 kB). */
    private const val MAX_IMAGE_BYTES = 5L * 1024 * 1024
    private const val IMAGE_TIMEOUT_S = 8L

    /** Kanäle anlegen bzw. ihre Namen in der aktuellen Sprache nachziehen (Wichtigkeit stellt danach der Nutzer ein). */
    fun ensureChannels(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        fun channel(id: String, name: Int, description: Int, importance: Int) =
            NotificationChannel(id, Strings.get(name), importance).apply { this.description = Strings.get(description) }
        runCatching {
            manager.createNotificationChannels(
                listOf(
                    channel(PushChannels.VIDEOS, R.string.push_channel_videos, R.string.push_channel_videos_desc, NotificationManager.IMPORTANCE_DEFAULT),
                    channel(PushChannels.LIVE, R.string.push_channel_live, R.string.push_channel_live_desc, NotificationManager.IMPORTANCE_HIGH),
                    channel(PushChannels.COMMENTS, R.string.push_channel_comments, R.string.push_channel_comments_desc, NotificationManager.IMPORTANCE_DEFAULT),
                    channel(PushChannels.OTHER, R.string.push_channel_other, R.string.push_channel_other_desc, NotificationManager.IMPORTANCE_DEFAULT),
                ),
            )
        }.onFailure { Log.w(TAG, "Benachrichtigungskanäle: ${it.message}") }
    }

    /** Zentrale Zustellung (von jedem Thread aus). */
    fun handle(context: Context, message: PushMessage) {
        val container = (context.applicationContext as MeshTubeApp).container
        // Aufräumen bewusst VOR dem Vordergrund-Check – auch bei offener App: Gelesen ist gelesen.
        if (message.isDismiss) {
            dismiss(context, message.notificationId, message.all)
            container.notificationBadge.refresh()
            return
        }
        // Push lokal aus oder niemand (mehr) angemeldet: Die Nachricht gehört zu keinem Konto auf diesem Gerät.
        if (!container.settings.settings.value.push || !container.account.loggedIn) return
        container.notificationBadge.refresh()
        if (inForeground()) {
            Log.d(TAG, "App im Vordergrund – keine Systembenachrichtigung")
            return
        }
        show(context, container, message)
    }

    /** Sichtbar ist die App, solange eine Activity mindestens STARTED ist (auch im Bild-im-Bild). */
    private fun inForeground(): Boolean =
        runCatching { ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) }.getOrDefault(false)

    /** Benachrichtigung(en) zu anderswo gelesenen/gelöschten Einträgen schließen; [all] = alle Push-Benachrichtigungen. */
    private fun dismiss(context: Context, notificationId: String?, all: Boolean) {
        val manager = NotificationManagerCompat.from(context)
        if (all) {
            runCatching {
                val system = context.getSystemService(NotificationManager::class.java)
                for (active in system.activeNotifications) {
                    // Nur getaggte mit unserer ID: Upload-, Wiedergabe- und Update-Benachrichtigungen bleiben.
                    if (active.tag != null && active.id == NOTIFY_ID) manager.cancel(active.tag, active.id)
                }
            }.onFailure { Log.w(TAG, "Alle schließen: ${it.message}") }
        } else if (notificationId != null) {
            manager.cancel(notificationId, NOTIFY_ID)
        }
    }

    @SuppressLint("MissingPermission") // über areNotificationsEnabled() abgesichert
    private fun show(context: Context, container: AppContainer, message: PushMessage) {
        val manager = NotificationManagerCompat.from(context)
        if (!manager.areNotificationsEnabled()) {
            Log.w(TAG, "Benachrichtigungen aus – Push-Nachricht wird nicht angezeigt")
            return
        }
        val requestCode = (System.nanoTime() and 0x3FFFFFFF).toInt()
        val tag = message.notificationId
        val id = if (tag != null) NOTIFY_ID else requestCode
        val builder = builder(context, container, message, requestCode, id)
        runCatching { manager.notify(tag, id, builder.build()) }.onFailure { Log.w(TAG, "Anzeigen: ${it.message}") }

        // Vorschaubild nachladen und dieselbe Benachrichtigung ersetzen: Erst Text, dann Bild – kommt das Bild nie (kein
        // Netz, Prozess beendet), ist die Nachricht trotzdem da.
        val image = message.image ?: return
        container.scope.launch(Dispatchers.IO) {
            val bitmap = loadImage(container, image) ?: return@launch
            // Inzwischen weggewischt oder angetippt? Dann nicht wieder hervorholen.
            val stillShown = runCatching {
                context.getSystemService(NotificationManager::class.java).activeNotifications.any { it.id == id && it.tag == tag }
            }.getOrDefault(false)
            if (!stillShown) return@launch
            builder
                .setLargeIcon(bitmap)
                .setStyle(NotificationCompat.BigPictureStyle().bigPicture(bitmap).bigLargeIcon(null as Bitmap?).setSummaryText(message.body))
                .setOnlyAlertOnce(true)
            bestEffort { manager.notify(tag, id, builder.build()) }
        }
    }

    private fun builder(context: Context, container: AppContainer, message: PushMessage, requestCode: Int, systemId: Int): NotificationCompat.Builder {
        val title = message.title.ifBlank { container.account.config.value?.instanceName ?: Strings.get(R.string.app_name) }
        val open = Intent(context, MainActivity::class.java)
            .setAction(PushNotifierExtras.ACTION_OPEN)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (message.url != null) open.putExtra(PushNotifierExtras.EXTRA_URL, message.url)
        val content = PendingIntent.getActivity(context, requestCode, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val builder = NotificationCompat.Builder(context, message.channel)
            .setSmallIcon(R.drawable.ic_stat_meshtube)
            .setColor(container.account.config.value?.accentArgb ?: eu.threedns.meshtube.ui.theme.DEFAULT_ACCENT)
            .setContentTitle(title)
            .setContentText(message.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message.body))
            .setAutoCancel(true)
            .setContentIntent(content)
            .setShowWhen(true)
            .setCategory(
                when (message.channel) {
                    PushChannels.LIVE -> NotificationCompat.CATEGORY_EVENT
                    PushChannels.COMMENTS -> NotificationCompat.CATEGORY_SOCIAL
                    PushChannels.VIDEOS -> NotificationCompat.CATEGORY_RECOMMENDATION
                    else -> NotificationCompat.CATEGORY_MESSAGE
                },
            )
        // Knöpfe ohne App-Start (NotificationActionReceiver). Gelesen nur mit In-App-ID, Liken nur zu einem Kommentar.
        if (message.notificationId != null) {
            builder.addAction(0, Strings.get(R.string.push_action_read), action(context, NotificationActionReceiver.ACTION_READ, requestCode + 1, systemId, message))
        }
        if (message.commentId != null) {
            builder.addAction(0, Strings.get(R.string.push_action_like), action(context, NotificationActionReceiver.ACTION_LIKE, requestCode + 2, systemId, message))
        }
        return builder
    }

    private fun action(context: Context, action: String, requestCode: Int, systemId: Int, message: PushMessage): PendingIntent {
        val intent = Intent(context, NotificationActionReceiver::class.java)
            .setAction(action)
            .putExtra(NotificationActionReceiver.EXTRA_NOTIFICATION_ID, message.notificationId)
            .putExtra(NotificationActionReceiver.EXTRA_COMMENT_ID, message.commentId)
            .putExtra(NotificationActionReceiver.EXTRA_SYSTEM_ID, systemId)
        return PendingIntent.getBroadcast(context, requestCode, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    /** Vorschaubild laden (mit Zeitlimit und Größengrenze) und auf höchstens 1024 px Breite verkleinert decodieren. */
    private fun loadImage(container: AppContainer, url: String): Bitmap? = runCatching {
        val client = container.http.newBuilder().callTimeout(IMAGE_TIMEOUT_S, TimeUnit.SECONDS).build()
        client.newCall(Request.Builder().url(url).build()).execute().use { response ->
            if (!response.isSuccessful) return@use null
            val body = response.body
            if (body.contentLength() > MAX_IMAGE_BYTES) return@use null
            // Liest bis zur Grenze bzw. zum Ende; mehr als erlaubt = kein Vorschaubild.
            val source = body.source()
            if (source.request(MAX_IMAGE_BYTES + 1)) return@use null
            val bytes = source.buffer.readByteArray()
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            var sample = 1
            while (bounds.outWidth / (sample * 2) >= 1024) sample *= 2
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
        }
    }.onFailure { Log.d(TAG, "Vorschaubild nicht geladen: ${it.message}") }.getOrNull()
}
