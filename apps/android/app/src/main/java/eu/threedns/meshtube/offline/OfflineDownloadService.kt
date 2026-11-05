package eu.threedns.meshtube.offline

import android.app.Notification
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.offline.Download
import androidx.media3.exoplayer.offline.DownloadManager
import androidx.media3.exoplayer.offline.DownloadNotificationHelper
import androidx.media3.exoplayer.offline.DownloadService
import androidx.media3.exoplayer.scheduler.PlatformScheduler
import androidx.media3.exoplayer.scheduler.Requirements
import androidx.media3.exoplayer.scheduler.Scheduler
import eu.threedns.meshtube.MeshTubeApp
import eu.threedns.meshtube.R
import eu.threedns.meshtube.util.Strings

/**
 * Vordergrunddienst (dataSync) für Offline-Videos: hält das Speichern am Laufen, solange etwas lädt, mit Fortschritt
 * in der Benachrichtigung. Fehlt das Netz (bzw. das WLAN, Einstellung „nur über WLAN“), pausiert er und der
 * [PlatformScheduler] startet ihn wieder, sobald es da ist – auch nach einem Neustart des Geräts.
 */
@OptIn(UnstableApi::class)
class OfflineDownloadService : DownloadService(
    NOTIFICATION_ID,
    DEFAULT_FOREGROUND_NOTIFICATION_UPDATE_INTERVAL,
    CHANNEL,
    R.string.offline_channel,
    R.string.offline_channel_desc,
) {
    private val notifications by lazy { DownloadNotificationHelper(this, CHANNEL) }

    override fun getDownloadManager(): DownloadManager = (application as MeshTubeApp).container.offline.manager

    override fun getScheduler(): Scheduler = PlatformScheduler(this, JOB_ID)

    override fun getForegroundNotification(downloads: List<Download>, notMetRequirements: Int): Notification {
        val message = when {
            notMetRequirements and Requirements.NETWORK_UNMETERED != 0 -> Strings.get(R.string.offline_waiting_wifi)
            notMetRequirements and Requirements.NETWORK != 0 -> Strings.get(R.string.offline_waiting_network)
            else -> null
        }
        return notifications.buildProgressNotification(
            this,
            android.R.drawable.stat_sys_download,
            OfflineVideos.openDownloads(this),
            message,
            downloads,
            notMetRequirements,
        )
    }

    companion object {
        const val CHANNEL = "offline"
        private const val NOTIFICATION_ID = 0x0FF0
        private const val JOB_ID = 0x0FF0
    }
}
