package eu.threedns.meshtube.ui.live.broadcast

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleService
import androidx.lifecycle.lifecycleScope
import eu.threedns.meshtube.MainActivity
import eu.threedns.meshtube.R
import eu.threedns.meshtube.util.Strings
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * Die laufende Sendung, prozessweit: Seite (ViewModel mit dem Publisher) und Vordergrund-Dienst leben getrennt – der
 * Dienst muss wissen, was er anzeigt, und „Beenden“ in der Benachrichtigung muss beim Publisher ankommen.
 * Nur auf dem Haupt-Thread benutzen.
 */
internal object BroadcastSession {
    data class Info(
        val title: String,
        val reconnecting: Boolean,
        /** Seit wann live (Laufzeit in der Benachrichtigung), null = noch nicht verbunden. */
        val since: Long?,
    )

    private val _info = MutableStateFlow<Info?>(null)
    val info: StateFlow<Info?> = _info.asStateFlow()

    private var stopHandler: (() -> Unit)? = null

    /** Kanal, auf dem gerade gesendet wird (null = keine Sendung). */
    private var channelId: String? = null

    /** Sendung beginnt: Dienst in den Vordergrund (Kamera + Mikrofon bleiben auch beim App-Wechsel offen). */
    fun begin(context: Context, channelId: String, info: Info, onStop: () -> Unit) {
        stopHandler = onStop
        this.channelId = channelId
        _info.value = info
        bestEffort { ContextCompat.startForegroundService(context, Intent(context, LiveBroadcastService::class.java)) }
    }

    fun update(info: Info) {
        if (_info.value != null) _info.value = info
    }

    /** Sendung vorbei – der Dienst endet von selbst. */
    fun end() {
        stopHandler = null
        channelId = null
        _info.value = null
    }

    /**
     * Sendet DIESES Gerät gerade auf [channelId]? Das Live-Dashboard beendet dann erst hier – sonst verbände der
     * Publisher nach dem Trennen durch den Server von selbst neu, und der Stream liefe weiter.
     */
    fun isActiveFor(channelId: String): Boolean = _info.value != null && this.channelId == channelId

    /** „Beenden“ aus der Benachrichtigung bzw. App aus den Zuletzt-Verwendeten gewischt. */
    fun requestStop() {
        val handler = stopHandler
        if (handler != null) handler() else end()
    }
}

/**
 * Vordergrund-Dienst während des Sendens (Typ camera|microphone): Ohne ihn schließt Android Kamera und Mikrofon,
 * sobald die App nicht mehr zu sehen ist – ein kurzer Blick in eine andere App beendete sonst den Stream. Zeigt
 * „Du bist live“ mit Laufzeit und „Beenden“; endet, sobald die Sendung vorbei ist.
 */
class LiveBroadcastService : LifecycleService() {
    private var observing = false

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)
        if (intent?.action == ACTION_STOP) {
            BroadcastSession.requestStop()
            if (BroadcastSession.info.value == null) stopSelf()
            return START_NOT_STICKY
        }
        // startForeground MUSS kommen (sonst beendet Android die App nach ein paar Sekunden) – auch wenn die Sendung
        // inzwischen schon wieder vorbei ist; dann gleich danach wieder weg.
        val info = BroadcastSession.info.value
        if (!enterForeground(notification(info))) {
            BroadcastSession.requestStop()
            stopSelf()
            return START_NOT_STICKY
        }
        if (info == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (!observing) {
            observing = true
            lifecycleScope.launch {
                BroadcastSession.info.collect { current ->
                    if (current == null) {
                        ServiceCompat.stopForeground(this@LiveBroadcastService, ServiceCompat.STOP_FOREGROUND_REMOVE)
                        stopSelf()
                    } else {
                        bestEffort { getSystemService(NotificationManager::class.java)?.notify(NOTIFICATION_ID, notification(current)) }
                    }
                }
            }
        }
        return START_NOT_STICKY
    }

    /**
     * In den Vordergrund mit Kamera UND Mikrofon; fehlt eine Erlaubnis (Android 14 prüft sie hier), mit dem, was geht.
     * false = gar nicht möglich.
     */
    private fun enterForeground(notification: Notification): Boolean {
        val types = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            listOf(
                ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA,
            )
        } else {
            listOf(0)
        }
        return types.any { type ->
            runCatching { ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, type) }.isSuccess
        }
    }

    /** Aus den Zuletzt-Verwendeten gewischt: Niemand sieht mehr die Vorschau – Sendung sauber beenden. */
    override fun onTaskRemoved(rootIntent: Intent?) {
        BroadcastSession.requestStop()
        stopSelf()
        super.onTaskRemoved(rootIntent)
    }

    private fun notification(info: BroadcastSession.Info?): Notification {
        ensureChannel(this)
        val open = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java)
                .setAction(Intent.ACTION_MAIN)
                .addCategory(Intent.CATEGORY_LAUNCHER)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val stop = PendingIntent.getService(
            this,
            1,
            Intent(this, LiveBroadcastService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val text = when {
            info == null -> null
            info.reconnecting -> Strings.get(R.string.live_broadcast_notif_reconnecting)
            info.title.isNotBlank() -> info.title
            else -> null
        }
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_meshtube)
            .setContentTitle(Strings.get(R.string.live_broadcast_notif_title))
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .apply {
                info?.since?.let {
                    setWhen(it)
                    setShowWhen(true)
                    setUsesChronometer(true)
                }
            }
            .setContentIntent(open)
            .addAction(0, Strings.get(R.string.live_broadcast_end), stop)
            .build()
    }

    companion object {
        private const val CHANNEL = "live_broadcast"
        private const val NOTIFICATION_ID = 7900
        private const val ACTION_STOP = "eu.threedns.meshtube.action.STOP_BROADCAST"

        /** Eigener, leiser Kanal: Die Benachrichtigung ist ein Hinweis „Kamera und Mikrofon sind an“, kein Alarm. */
        fun ensureChannel(context: Context) {
            val manager = context.getSystemService(NotificationManager::class.java) ?: return
            val channel = NotificationChannel(CHANNEL, Strings.get(R.string.live_broadcast_channel), NotificationManager.IMPORTANCE_LOW)
                .apply { description = Strings.get(R.string.live_broadcast_channel_desc) }
            bestEffort { manager.createNotificationChannel(channel) }
        }
    }
}
