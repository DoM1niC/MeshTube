package eu.threedns.meshtube.push

import android.content.Context
import android.util.Log
import com.google.android.gms.tasks.Task
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import eu.threedns.meshtube.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import java.io.IOException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * Angaben für Firebase Cloud Messaging aus google-services.json, zur Bauzeit in BuildConfig geschrieben
 * (app/build.gradle.kts, wie bei MeshUp). Leer, wenn die Datei fehlt oder darin kein Client für die applicationId dieser
 * Variante steht – dann gibt es hier schlicht kein FCM, und Push geht nur über einen UnifiedPush-Verteiler.
 */
object FcmConfig {
    /** Paket der Google-Play-Dienste – auch microG nutzt diesen Namen. */
    const val PLAY_SERVICES = "com.google.android.gms"

    /** FCM-Tokens: Base64url mit Doppelpunkt. */
    private val TOKEN = Regex("[A-Za-z0-9_:.-]{20,4096}")

    /** Für diese Variante eingerichtet? */
    val configured: Boolean
        get() = BuildConfig.FCM_APP_ID.isNotEmpty() && BuildConfig.FCM_API_KEY.isNotEmpty() &&
            BuildConfig.FCM_PROJECT_ID.isNotEmpty() && BuildConfig.FCM_SENDER_ID.isNotEmpty()

    /** Firebase von Hand starten statt über FirebaseInitProvider (im Manifest entfernt) – erst, wenn FCM gebraucht wird. */
    fun options(): FirebaseOptions = FirebaseOptions.Builder()
        .setApplicationId(BuildConfig.FCM_APP_ID)
        .setApiKey(BuildConfig.FCM_API_KEY)
        .setProjectId(BuildConfig.FCM_PROJECT_ID)
        .setGcmSenderId(BuildConfig.FCM_SENDER_ID)
        .build()

    /** Google-Play-Dienste (oder microG) installiert und eingeschaltet? Ob FCM damit wirklich geht, zeigt erst der Token-Abruf. */
    fun playServicesInstalled(context: Context): Boolean = runCatching {
        context.packageManager.getApplicationInfo(PLAY_SERVICES, 0).enabled
    }.getOrDefault(false)

    /** Sieht [token] wie ein FCM-Token aus? (Der Server meldet es als `endpoint` mit `kind: "fcm"`.) */
    fun validToken(token: String?): Boolean = token != null && TOKEN.matches(token)
}

/**
 * Zugang zu Firebase Messaging. Firebase startet erst hier – ohne Play-Dienste wird es gar nicht angefasst ([available]).
 *
 * Bewusst getToken()/deleteToken()/onNewToken(), obwohl firebase-messaging 25 sie als veraltet markiert: Die Nachfolger
 * register()/unregister()/onRegistered() brauchen neue Play-Dienste – mit älteren und mit microG ginge FCM sonst nicht
 * mehr (wie bei MeshUp).
 */
internal class FcmClient(private val context: Context) {
    fun available(): Boolean = FcmConfig.configured && FcmConfig.playServicesInstalled(context)

    private fun messaging(): FirebaseMessaging {
        synchronized(this) {
            if (FirebaseApp.getApps(context).isEmpty()) FirebaseApp.initializeApp(context, FcmConfig.options())
        }
        return FirebaseMessaging.getInstance()
    }

    /** Token holen (schaltet die automatische Erneuerung ein). Wirft, wenn es nicht geht (z. B. SERVICE_NOT_AVAILABLE). */
    @Suppress("DEPRECATION") // siehe Klassenbeschreibung
    suspend fun token(): String = withContext(Dispatchers.IO) {
        if (!available()) throw IOException("FCM nicht verfügbar")
        val messaging = messaging()
        messaging.isAutoInitEnabled = true
        withTimeout(TIMEOUT_MS) { messaging.token.await() }
    }

    /**
     * Token bei Google löschen und die automatische Erneuerung ausschalten. Nur aufrufen, wenn es ein Token gab (der
     * PushManager weiß das aus der gemerkten Adresse) – sonst startete Firebase nur, um nichts zu löschen.
     */
    @Suppress("DEPRECATION") // siehe Klassenbeschreibung
    suspend fun delete() = withContext(Dispatchers.IO) {
        if (!available()) return@withContext
        runCatching {
            val messaging = messaging()
            messaging.isAutoInitEnabled = false
            withTimeout(TIMEOUT_MS) { messaging.deleteToken().await() }
        }.onFailure { Log.w(TAG, "FCM-Token nicht gelöscht: ${it.message}") }
        Unit
    }

    private companion object {
        const val TAG = "MeshTubePush"
        const val TIMEOUT_MS = 30_000L
    }
}

/** Task der Play-Dienste als suspend-Aufruf (ohne zusätzliche Bibliothek). */
private suspend fun <T> Task<T>.await(): T = suspendCancellableCoroutine { cont ->
    addOnCompleteListener { task ->
        if (task.isSuccessful) {
            @Suppress("UNCHECKED_CAST")
            cont.resume(task.result as T)
        } else {
            cont.resumeWithException(task.exception ?: IOException("FCM-Aufruf fehlgeschlagen"))
        }
    }
}
