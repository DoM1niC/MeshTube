package eu.threedns.meshtube.player

import android.app.PendingIntent
import android.content.Intent
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import eu.threedns.meshtube.MainActivity
import eu.threedns.meshtube.MeshTubeApp

/**
 * MediaSession über dem gemeinsamen Player ([PlayerManager.player]): Medien-Benachrichtigung, Sperrbildschirm,
 * Bluetooth-/Kopfhörertasten, Android Auto/Wear. Den Vordergrund-Zustand (Benachrichtigung während der Wiedergabe)
 * verwaltet Media3 selbst. Der Player gehört dem [PlayerManager] und überlebt den Dienst.
 */
class PlaybackService : MediaSessionService() {
    private var session: MediaSession? = null

    override fun onCreate() {
        super.onCreate()
        val manager = (application as MeshTubeApp).container.player
        // Antippen der Benachrichtigung: zurück in die App (die Watch-Seite bzw. der Miniplayer zeigt, was läuft).
        val open = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java)
                .setAction(ACTION_OPEN_PLAYER)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        session = MediaSession.Builder(this, manager.player).setSessionActivity(open).build()
        // Nach einem Hänger baut der PlayerManager einen neuen Player – die Session zieht mit (Benachrichtigung, Tasten).
        manager.onPlayerReplaced = { session?.player = it }
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

    /** App aus „Zuletzt verwendet“ gewischt: Läuft nichts, endet auch der Dienst. */
    override fun onTaskRemoved(rootIntent: Intent?) {
        val player = session?.player
        if (player == null || !player.playWhenReady || player.mediaItemCount == 0) {
            stopSelf()
        }
    }

    override fun onDestroy() {
        // Nur die Session freigeben – der Player gehört dem PlayerManager.
        (application as MeshTubeApp).container.player.onPlayerReplaced = null
        session?.release()
        session = null
        super.onDestroy()
    }

    companion object {
        /** Antippen der Medien-Benachrichtigung: MainActivity öffnet das laufende Video. */
        const val ACTION_OPEN_PLAYER = "eu.threedns.meshtube.OPEN_PLAYER"
    }
}
