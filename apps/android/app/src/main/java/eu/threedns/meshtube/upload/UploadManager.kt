package eu.threedns.meshtube.upload

import android.content.Context
import eu.threedns.meshtube.data.api.MeshTubeApi
import kotlinx.coroutines.CoroutineScope

/** Uploads (tus) im Hintergrund. PLATZHALTER des Grundgerüsts – die vollständige Fassung folgt. */
class UploadManager(
    private val context: Context,
    private val api: MeshTubeApi,
    private val scope: CoroutineScope,
) {
    /** Läuft gerade ein Upload? (Das automatische App-Update wartet dann.) */
    val busy: Boolean get() = false
}
