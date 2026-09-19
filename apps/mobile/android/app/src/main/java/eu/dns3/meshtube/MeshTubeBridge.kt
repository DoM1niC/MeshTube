package eu.dns3.meshtube

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import org.json.JSONObject
import org.unifiedpush.android.connector.UnifiedPush

/**
 * Native Brücke zwischen der MeshTube-SPA (WebView) und Android.
 *
 * Ereignis-Vertrag Richtung Web (die SPA lauscht auf window-CustomEvents):
 *  - 'meshtube:auth-token'    → detail: { token: string }
 *  - 'meshtube:push-endpoint' → detail: { endpoint: string | null }
 *
 * Die Events werden nativ per bridge.eval als echte CustomEvents mit `detail`
 * dispatcht (Capacitors triggerWindowJSEvent erzeugt KEIN CustomEvent-detail,
 * deshalb der direkte Weg). Zusätzlich gehen dieselben Payloads als
 * Capacitor-Plugin-Events ('authToken', 'pushEndpoint') mit
 * retainUntilConsumed raus — für Konsumenten über die Plugin-API und für den
 * Kaltstart, bevor die Seite ihre Listener registriert hat.
 */
@CapacitorPlugin(
    name = "MeshTubeBridge",
    permissions = [
        Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = "notifications")
    ]
)
class MeshTubeBridge : Plugin() {

    companion object {
        const val EXTRA_PUSH_URL = "meshtube_push_url"

        @Volatile
        private var instance: MeshTubeBridge? = null

        // Picture-in-Picture-Wunsch der Web-Schicht: true, solange ein Video
        // läuft. MainActivity.onUserLeaveHint liest das + das Seitenverhältnis.
        @Volatile
        private var pipAllowed = false

        @Volatile
        private var pipAspectW = 16

        @Volatile
        private var pipAspectH = 9

        // Läuft gerade eine Wiedergabe MIT Media-Notification? Dann darf die
        // WebView beim Bildschirm-Aus nicht angehalten werden (siehe
        // MeshTubeWebView) — sonst bricht die Wiedergabe genau dann ab, wenn der
        // Nutzer sie nur noch über die Benachrichtigung steuert.
        @Volatile
        private var backgroundPlayback = false

        // Läuft gerade ein Upload? Dann gilt dasselbe: Der Foreground-Service
        // hält zwar den PROZESS am Leben, aber Chromium hält bei unsichtbarem
        // Fenster trotzdem Timer und Netzwerk-Callbacks an — der Upload stünde
        // still, sobald der Bildschirm ausgeht. Genau das soll die
        // Upload-Notification ja verhindern.
        @Volatile
        private var uploadActive = false

        @JvmStatic
        fun isPipAllowed(): Boolean = pipAllowed

        /**
         * Sammelgrund, warum die WebView als „sichtbar" gelten muss
         * (Hintergrundwiedergabe ODER laufender Upload). Der Name bleibt, weil
         * [MeshTubeWebView] ihn aufruft.
         */
        @JvmStatic
        fun isBackgroundPlaybackAllowed(): Boolean = backgroundPlayback || uploadActive

        @JvmStatic
        fun pipAspectWidth(): Int = pipAspectW

        @JvmStatic
        fun pipAspectHeight(): Int = pipAspectH

        /** Von MainActivity.onPictureInPictureModeChanged: der Web-Schicht melden. */
        @JvmStatic
        fun notifyPipChanged(active: Boolean) {
            instance?.emitPip(active)
        }

        /**
         * Vom [MeshTubePushService] (kind "unifiedpush") oder [MeshTubeFcmService]
         * (kind "fcm") gerufen (gleicher Prozess). Speichert Endpoint + Art
         * persistent und reicht sie — falls die WebView läuft — sofort an die
         * Seite weiter. endpoint == null ⇒ deregistriert.
         */
        fun deliverPushEndpoint(context: Context, endpoint: String?, kind: String) {
            PushStore.saveEndpoint(context, endpoint, kind)
            instance?.emitPushEndpoint(endpoint, kind)
        }
    }

    private var pendingAuthToken: String? = null

    // Geteilte URL, die ankam bevor die Seite ihre Listener hatte (Kaltstart)
    private var pendingSharedUrl: String? = null

    // Dito für eine geteilte Videodatei (content-URI + Name/Größe/MIME)
    private var pendingSharedFile: JSObject? = null

    override fun load() {
        instance = this
        // Fernseher: die Seite muss es beim ersten Bild wissen (siehe TvSupport).
        // load() läuft vor Capacitors loadWebView — der erste Request trägt es schon.
        if (TvSupport.isTelevision(context)) bridge?.webView?.let { TvSupport.markWebView(it) }
    }

    override fun handleOnDestroy() {
        if (instance === this) instance = null
        super.handleOnDestroy()
    }

    /**
     * BridgeActivity ruft das sowohl beim Kaltstart (onNewIntent(getIntent()))
     * als auch bei laufender App — deckt beide Deep-Link-Fälle ab.
     */
    override fun handleOnNewIntent(intent: Intent) {
        super.handleOnNewIntent(intent)
        handleIntent(intent)
    }

    private fun handleIntent(intent: Intent) {
        val data: Uri? = intent.data
        if (data != null && data.scheme == "meshtube" && data.host == "auth") {
            val token = data.getQueryParameter("token")
            if (!token.isNullOrEmpty()) {
                pendingAuthToken = token
                emitAuthToken(token)
            }
        }
        val pushUrl = intent.getStringExtra(EXTRA_PUSH_URL)
        if (!pushUrl.isNullOrEmpty()) {
            intent.removeExtra(EXTRA_PUSH_URL)
            emitPushOpen(pushUrl)
        }
        // „Teilen an MeshTube" aus einer anderen App (YouTube, TikTok, Browser …)
        if (intent.action == Intent.ACTION_SEND && intent.type?.startsWith("text/") == true) {
            val shared = extractUrl(intent.getStringExtra(Intent.EXTRA_TEXT))
            if (shared != null) {
                // Nur einmal auswerten: sonst öffnet jeder App-Wechsel erneut
                // den Import (der Intent bleibt an der Activity hängen).
                intent.removeExtra(Intent.EXTRA_TEXT)
                pendingSharedUrl = shared
                emitSharedUrl(shared)
            }
        }
        // Geteilte VIDEODATEI (Galerie, Chat, Dateimanager): kommt als
        // EXTRA_STREAM-content-URI. Die Datei wird NICHT kopiert — die WebView
        // liest sie über Capacitors _capacitor_content_-Route direkt, was bei
        // mehreren GB den entscheidenden Unterschied macht.
        if (intent.action == Intent.ACTION_SEND && intent.type?.startsWith("video/") == true) {
            val uri = intentStreamUri(intent)
            if (uri != null) {
                intent.removeExtra(Intent.EXTRA_STREAM)
                // Best effort: Die meisten Sender setzen bei ACTION_SEND KEIN
                // FLAG_GRANT_PERSISTABLE_URI_PERMISSION, dann wirft das hier und
                // das Leserecht endet mit dem Task. Für die Upload-Dauer trägt
                // deshalb der Foreground-Service (startUploadForeground).
                runCatching {
                    context.contentResolver.takePersistableUriPermission(
                        uri,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION
                    )
                }
                val file = describeSharedFile(uri)
                pendingSharedFile = file
                emitSharedFile(file)
            }
        }
    }

    /** EXTRA_STREAM typsicher lesen (ab Android 13 ist die alte Variante deprecated). */
    private fun intentStreamUri(intent: Intent): Uri? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(Intent.EXTRA_STREAM) as? Uri
        }

    /**
     * Anzeigename, Größe und MIME-Typ der geteilten Datei über den
     * ContentResolver. Der Name landet als Video-Titel-Vorschlag im Upload,
     * die Größe erlaubt der Web-App die Limit-Prüfung VOR dem Upload.
     */
    private fun describeSharedFile(uri: Uri): JSObject {
        var name: String? = null
        var size: Long = -1
        runCatching {
            context.contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (nameIdx >= 0 && !cursor.isNull(nameIdx)) name = cursor.getString(nameIdx)
                    val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) size = cursor.getLong(sizeIdx)
                }
            }
        }
        val mime = context.contentResolver.getType(uri) ?: "video/mp4"
        return JSObject()
            .put("uri", uri.toString())
            .put("name", withExtension(name, mime))
            .put("size", size)
            .put("mimeType", mime)
    }

    /**
     * Der Anzeigename aus dem ContentResolver hat nicht immer eine Endung
     * (Messenger-Caches heißen gern „VID_1234"). Server UND Web-Oberfläche
     * prüfen aber gegen mp4/mkv/webm/mov — ohne Endung wird der Upload abgelehnt.
     */
    private fun withExtension(name: String?, mime: String): String {
        val base = name?.takeIf { it.isNotBlank() } ?: "geteiltes-video"
        if (base.substringAfterLast('.', "").isNotEmpty()) return base
        val ext = when (mime) {
            "video/mp4", "video/mpeg" -> "mp4"
            "video/x-matroska" -> "mkv"
            "video/webm" -> "webm"
            "video/quicktime" -> "mov"
            else -> MimeTypeMap.getSingleton().getExtensionFromMimeType(mime) ?: "mp4"
        }
        return "$base.$ext"
    }

    /**
     * Geteilte Texte enthalten oft mehr als den Link („Schau dir das an: https://…
     * #hashtag"). Die erste http(s)-URL herausziehen; ohne eine gibt es nichts
     * zu importieren.
     */
    private fun extractUrl(text: String?): String? {
        if (text.isNullOrBlank()) return null
        val match = Regex("""https?://\S+""").find(text) ?: return null
        return match.value.trimEnd('.', ',', ')', ']', '"', '\'')
    }

    // ── Push ────────────────────────────────────────────────────────────────

    /**
     * Registriert die App beim UnifiedPush-Distributor (z. B. ntfy). Fragt auf
     * Android 13+ zuerst die Notification-Permission an. Antwort:
     * { endpoint: string | null } — der (ggf. bereits bekannte) Endpoint;
     * ein neuer/aktualisierter Endpoint kommt asynchron als Event.
     */
    @PluginMethod
    fun registerPush(call: PluginCall) {
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            getPermissionState("notifications") != PermissionState.GRANTED
        ) {
            requestPermissionForAlias("notifications", call, "onNotificationPermission")
            return
        }
        doRegisterPush(call)
    }

    @PermissionCallback
    private fun onNotificationPermission(call: PluginCall) {
        // Auch bei Ablehnung weiter registrieren: der Push-Endpoint funktioniert,
        // nur die sichtbare Notification unterbleibt dann.
        doRegisterPush(call)
    }

    private fun doRegisterPush(call: PluginCall) {
        val act = activity
        if (act == null) {
            call.reject("Keine Activity verfügbar", "NO_ACTIVITY")
            return
        }
        UnifiedPush.tryUseCurrentOrDefaultDistributor(act) { success ->
            if (success) {
                UnifiedPush.register(act)
                val ret = JSObject()
                ret.put("endpoint", PushStore.getEndpoint(act) ?: JSONObject.NULL)
                call.resolve(ret)
            } else {
                call.reject(
                    "Kein UnifiedPush-Distributor gefunden — z. B. die ntfy-App installieren",
                    "NO_DISTRIBUTOR"
                )
            }
        }
    }

    /** Hebt die UnifiedPush-Registrierung auf und verwirft den Endpoint. */
    @PluginMethod
    fun unregisterPush(call: PluginCall) {
        UnifiedPush.unregister(context)
        PushStore.saveEndpoint(context, null)
        call.resolve()
    }

    /** Liefert den zuletzt bekannten Push-Endpoint: { endpoint: string | null, kind } */
    @PluginMethod
    fun getPushEndpoint(call: PluginCall) {
        val ret = JSObject()
        ret.put("endpoint", PushStore.getEndpoint(context) ?: JSONObject.NULL)
        ret.put("kind", PushStore.getKind(context) ?: "unifiedpush")
        call.resolve(ret)
    }

    /**
     * Welche Push-Wege sind auf diesem Gerät verfügbar? { fcm, unifiedpush }
     * - fcm: eine google-services.json ist eingebunden (FirebaseApp initialisiert)
     * - unifiedpush: mind. ein Distributor (z. B. ntfy) ist installiert
     * Nebenwirkungsfrei — nur zur Anzeige der Auswahl in den Einstellungen.
     */
    @PluginMethod
    fun getPushCapabilities(call: PluginCall) {
        val ret = JSObject()
        ret.put(
            "fcm",
            try {
                com.google.firebase.FirebaseApp.getApps(context).isNotEmpty()
            } catch (e: Exception) {
                false
            },
        )
        ret.put(
            "unifiedpush",
            try {
                UnifiedPush.getDistributors(context).isNotEmpty()
            } catch (e: Exception) {
                false
            },
        )
        call.resolve(ret)
    }

    /**
     * Registriert das Gerät bei Firebase Cloud Messaging (Play-Store-Variante).
     * Fragt auf Android 13+ zuerst die Notification-Permission an, holt dann das
     * FCM-Token. Antwort: { endpoint: string } (= Token). Fehlt Firebase
     * (keine google-services.json), wird mit Code NO_FCM abgelehnt → der Aufrufer
     * fällt auf UnifiedPush zurück.
     */
    @PluginMethod
    fun registerFcm(call: PluginCall) {
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            getPermissionState("notifications") != PermissionState.GRANTED
        ) {
            requestPermissionForAlias("notifications", call, "onFcmNotificationPermission")
            return
        }
        doRegisterFcm(call)
    }

    @PermissionCallback
    private fun onFcmNotificationPermission(call: PluginCall) {
        doRegisterFcm(call)
    }

    private fun doRegisterFcm(call: PluginCall) {
        try {
            com.google.firebase.messaging.FirebaseMessaging.getInstance().token
                .addOnCompleteListener { task ->
                    if (task.isSuccessful && !task.result.isNullOrEmpty()) {
                        val token = task.result
                        deliverPushEndpoint(context, token, "fcm")
                        val ret = JSObject()
                        ret.put("endpoint", token)
                        call.resolve(ret)
                    } else {
                        call.reject(fcmUnavailableReason(task.exception), "NO_FCM")
                    }
                }
        } catch (e: Exception) {
            call.reject(fcmUnavailableReason(e), "NO_FCM")
        }
    }

    // Ehrlicher Grund, warum FCM scheitert — für eine korrekte Meldung in der App.
    // Wichtig: „keine google-services.json im Build" (Firebase gar nicht
    // initialisiert) darf NICHT als „keine Google-Play-Dienste" ausgegeben werden.
    private fun fcmUnavailableReason(cause: Throwable?): String {
        val configured = try {
            com.google.firebase.FirebaseApp.getApps(context).isNotEmpty()
        } catch (e: Exception) {
            false
        }
        return if (!configured) {
            "Firebase ist in diesem App-Build nicht konfiguriert — beim Bauen fehlte die google-services.json."
        } else {
            "FCM-Token nicht abrufbar — Google-Play-Dienste fehlen oder sind veraltet." +
                (cause?.message?.let { " ($it)" } ?: "")
        }
    }

    // Session-Token + Instanz-URL nativ spiegeln — die Aktions-Buttons der
    // Push-Notification (Gelesen/Liken) machen damit API-Calls ohne WebView.
    @PluginMethod
    fun setAuth(call: PluginCall) {
        PushStore.saveAuth(context, call.getString("token"), call.getString("baseUrl"))
        call.resolve()
    }

    // ── Status-/Navigationsleiste ans Web-Theme angleichen ──────────────────

    /**
     * Passt die System-Leisten an das App-Theme an. Bei targetSdk 35+ ist
     * Edge-to-Edge erzwungen: Die Leisten sind transparent, ihre Fläche füllt
     * der Web-Content (Topbar/BottomNav mit Safe-Area-Padding). Hier setzen wir
     * nur die Icon-/Text-Kontrastfarbe: dunkle Icons auf hellem, helle auf
     * dunklem Theme. params: { dark: boolean }
     */
    @PluginMethod
    fun applyTheme(call: PluginCall) {
        val dark = call.getBoolean("dark", true) ?: true
        val act = activity
        if (act == null) {
            call.resolve()
            return
        }
        act.runOnUiThread {
            val window = act.window
            WindowCompat.setDecorFitsSystemWindows(window, false)
            @Suppress("DEPRECATION")
            run {
                window.statusBarColor = Color.TRANSPARENT
                window.navigationBarColor = Color.TRANSPARENT
            }
            val controller = WindowCompat.getInsetsController(window, window.decorView)
            controller.isAppearanceLightStatusBars = !dark
            controller.isAppearanceLightNavigationBars = !dark
            call.resolve()
        }
    }

    // ── Benachrichtigungs-Berechtigung (Media-Notification) ─────────────────

    /**
     * Fragt (Android 13+) die POST_NOTIFICATIONS-Berechtigung an — nötig, damit
     * die Media-Wiedergabe-Notification sichtbar ist. Beim ersten Video-Play
     * aufgerufen. Antwortet immer (auch bei Ablehnung), ohne zu blockieren.
     */
    @PluginMethod
    fun ensureNotificationPermission(call: PluginCall) {
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            getPermissionState("notifications") != PermissionState.GRANTED
        ) {
            requestPermissionForAlias("notifications", call, "onEnsureNotificationPermission")
            return
        }
        call.resolve()
    }

    @PermissionCallback
    private fun onEnsureNotificationPermission(call: PluginCall) {
        call.resolve()
    }

    // ── Bildschirmausrichtung (Video-Vollbild) ──────────────────────────────

    /** Erzwingt Querformat — beim Wechsel des Players in den Vollbildmodus. */
    @PluginMethod
    fun lockLandscape(call: PluginCall) {
        val act = activity
        // Ein Fernseher dreht nicht — eine erzwungene Ausrichtung kann dort nur schaden
        if (act == null || TvSupport.isTelevision(act)) {
            call.resolve()
            return
        }
        act.runOnUiThread {
            act.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            call.resolve()
        }
    }

    /**
     * Vollbild verlassen → Ausrichtung zurücksetzen. Handys gehen ins Hochformat
     * (YouTube-Verhalten, nur das Vollbild dreht), Tablets bleiben frei drehbar.
     */
    @PluginMethod
    fun unlockOrientation(call: PluginCall) {
        val act = activity
        if (act == null) {
            call.resolve()
            return
        }
        act.runOnUiThread {
            // Fernseher melden 540dp als kleinste Breite (960×540dp) und gälten
            // sonst als Handy — ein erzwungenes Hochformat landet dort als
            // schmaler Streifen in der Bildschirmmitte.
            val tablet = act.resources.configuration.smallestScreenWidthDp >= 600 ||
                TvSupport.isTelevision(act)
            act.requestedOrientation = if (tablet) {
                ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            } else {
                ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
            }
            call.resolve()
        }
    }

    /**
     * Immersiver Vollbildmodus: blendet im Video-Vollbild die Status- und
     * Navigationsleiste aus (sonst blieben sie bei erzwungenem Edge-to-Edge über
     * dem Video sichtbar). Beim Verlassen wieder einblenden. params: { enabled: boolean }
     * Die Leisten kommen per Wisch-Geste kurz zurück (BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE).
     */
    @PluginMethod
    fun setImmersive(call: PluginCall) {
        val enabled = call.getBoolean("enabled", false) ?: false
        val act = activity
        if (act == null) {
            call.resolve()
            return
        }
        act.runOnUiThread {
            val controller = WindowCompat.getInsetsController(act.window, act.window.decorView)
            if (enabled) {
                controller.systemBarsBehavior =
                    WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                controller.hide(WindowInsetsCompat.Type.systemBars())
            } else {
                controller.show(WindowInsetsCompat.Type.systemBars())
            }
            call.resolve()
        }
    }

    // ── Picture-in-Picture ──────────────────────────────────────────────────

    /**
     * Meldet den Wiedergabestatus: enabled=true (ein Video läuft) ⇒ die App geht
     * bei der Home-Geste automatisch in PiP (onUserLeaveHint). aspectW/aspectH
     * setzen das Seitenverhältnis des PiP-Fensters. params: { enabled, aspectW?, aspectH? }
     */
    @PluginMethod
    fun setPipEnabled(call: PluginCall) {
        pipAllowed = call.getBoolean("enabled", false) ?: false
        val w = call.getInt("aspectW") ?: 0
        val h = call.getInt("aspectH") ?: 0
        // nur plausible Seitenverhältnisse übernehmen (Android verlangt 1:2.39–2.39:1)
        if (w > 0 && h > 0) {
            pipAspectW = w
            pipAspectH = h
        }
        call.resolve()
    }

    // ── Externe Links ───────────────────────────────────────────────────────

    /**
     * Öffnet eine http(s)-URL AUSSERHALB der App — im Standard-Browser bzw. in
     * der App, die den Link für sich beansprucht. params: { url }
     *
     * Warum fremde Seiten nicht in der WebView bleiben dürfen: Eine fremde
     * Video-Seite (PeerTube & Co.) bringt ihren eigenen Player mit, und der
     * kollidiert mit unserem Picture-in-Picture. Die WebView navigiert von der
     * SPA weg, der PiP-Wunsch des zuletzt laufenden Players steht aber noch —
     * bei der Home-Geste landet dann die FREMDE Seite im PiP-Fenster, und nach
     * dem Beenden bleibt das Video schwarz, weil die SPA samt `<video>` längst
     * ersetzt wurde. Dazu kommt: In der WebView gibt es weder Adressleiste noch
     * Tabs, der Nutzer säße auf einer fremden Seite fest.
     *
     * Der PiP-Wunsch wird VOR dem Wechsel zurückgenommen — der Tap schickt die
     * App in den Hintergrund, und `onUserLeaveHint` würde sonst noch schnell ein
     * PiP-Fenster für genau die Seite öffnen, die wir gerade verlassen.
     */
    @PluginMethod
    fun openExternal(call: PluginCall) {
        val uri = call.getString("url")?.let { runCatching { Uri.parse(it) }.getOrNull() }
        val scheme = uri?.scheme?.lowercase()
        // Nur http(s): Ein beliebiges Schema hier durchzureichen hieße, dass eine
        // fremde Instanz per Link jeden Intent auf dem Gerät auslösen könnte.
        if (uri == null || (scheme != "http" && scheme != "https")) {
            call.reject("Nur http(s)-Links lassen sich extern öffnen")
            return
        }
        val act = activity
        if (act == null) {
            call.reject("Keine Activity")
            return
        }
        pipAllowed = false
        val intent = Intent(Intent.ACTION_VIEW, uri).apply {
            addCategory(Intent.CATEGORY_BROWSABLE)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        try {
            act.startActivity(intent)
            call.resolve()
        } catch (e: ActivityNotFoundException) {
            call.reject("Kein Browser für diesen Link gefunden", e)
        }
    }

    // ── Hintergrundwiedergabe ───────────────────────────────────────────────

    /**
     * Meldet, ob eine Media-Notification aktiv ist (Player hat sich bei der
     * System-Wiedergabesteuerung angemeldet). Solange das gilt, hält
     * [MeshTubeWebView] die WebView „sichtbar", auch wenn das Display aus ist
     * oder die App im Hintergrund läuft — nur so überlebt die Wiedergabe den
     * Bildschirm-Aus und lässt sich anschließend aus der Benachrichtigung
     * heraus wieder starten. params: { enabled }
     */
    @PluginMethod
    fun setBackgroundPlayback(call: PluginCall) {
        // Fernseher: HOME heißt „ich schaue nicht mehr" — das Video soll
        // anhalten wie bei YouTube, statt unsichtbar weiterzulaufen (im
        // TV-Emulator lief es sonst hinter dem Startbildschirm weiter).
        backgroundPlayback = (call.getBoolean("enabled", false) ?: false) &&
            !TvSupport.isTelevision(context)
        call.resolve()
    }

    // ── Auth-Deep-Link ──────────────────────────────────────────────────────

    /**
     * Holt (einmalig) einen Auth-Token ab, der ankam bevor die Seite ihre
     * Listener registriert hatte (Kaltstart): { token: string | null }
     */
    @PluginMethod
    fun consumePendingAuthToken(call: PluginCall) {
        val ret = JSObject()
        ret.put("token", pendingAuthToken ?: JSONObject.NULL)
        pendingAuthToken = null
        call.resolve(ret)
    }

    /**
     * Holt (einmalig) eine geteilte URL ab, die beim Kaltstart ankam — beim
     * „Teilen an MeshTube" startet die App erst, während der Intent schon da
     * ist: { url: string | null }
     */
    @PluginMethod
    fun consumePendingSharedUrl(call: PluginCall) {
        val ret = JSObject()
        ret.put("url", pendingSharedUrl ?: JSONObject.NULL)
        pendingSharedUrl = null
        call.resolve(ret)
    }

    /**
     * Dito für eine geteilte Videodatei:
     * { file: { uri, name, size, mimeType } | null }. Die WebView macht daraus
     * per Capacitor.convertFileSrc(uri) eine lesbare URL.
     */
    @PluginMethod
    fun consumePendingSharedFile(call: PluginCall) {
        val ret = JSObject()
        ret.put("file", pendingSharedFile ?: JSONObject.NULL)
        pendingSharedFile = null
        call.resolve(ret)
    }

    // ── Upload-Foreground-Service ───────────────────────────────────────────

    /**
     * Startet den Foreground-Service, damit ein laufender tus-Upload nicht
     * stirbt, wenn die App in den Hintergrund geht. options: { title?: string }
     */
    @PluginMethod
    fun startUploadForeground(call: PluginCall) {
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            getPermissionState("notifications") != PermissionState.GRANTED
        ) {
            requestPermissionForAlias("notifications", call, "onUploadNotificationPermission")
            return
        }
        doStartUploadForeground(call)
    }

    @PermissionCallback
    private fun onUploadNotificationPermission(call: PluginCall) {
        // Service auch ohne Permission starten — er läuft, nur die Notification
        // ist dann unsichtbar (Android zeigt den aktiven Task trotzdem an).
        doStartUploadForeground(call)
    }

    /**
     * Fortschritt in der laufenden Notification nachziehen. Bewusst OHNE
     * Permission-Anfrage: Das käme sonst bei jedem Prozentschritt erneut hoch.
     */
    @PluginMethod
    fun updateUploadForeground(call: PluginCall) {
        doStartUploadForeground(call)
    }

    private fun doStartUploadForeground(call: PluginCall) {
        val title = call.getString("title") ?: "Video wird hochgeladen"
        // -1 = unbekannt → unbestimmter Balken (tus meldet den ersten Fortschritt
        // erst nach dem ersten Chunk)
        val progress = call.getInt("progress") ?: -1
        val intent = Intent(context, UploadForegroundService::class.java)
            .putExtra(UploadForegroundService.EXTRA_TITLE, title)
            .putExtra(UploadForegroundService.EXTRA_PROGRESS, progress)
        // Ab Android 12 wirft der Start aus dem Hintergrund
        // (ForegroundServiceStartNotAllowedException). Eine Exception aus einer
        // @PluginMethod reißt die App mit — der Upload soll dann lieber ohne
        // Service weiterlaufen, als die App zu beenden.
        try {
            ContextCompat.startForegroundService(context, intent)
            uploadActive = true
            call.resolve()
        } catch (e: Exception) {
            uploadActive = false
            call.reject(e.message ?: "Foreground-Service nicht erlaubt", "FGS_NOT_ALLOWED")
        }
    }

    /** Beendet den Upload-Foreground-Service (nach Abschluss/Abbruch rufen!). */
    @PluginMethod
    fun stopUploadForeground(call: PluginCall) {
        uploadActive = false
        context.stopService(Intent(context, UploadForegroundService::class.java))
        call.resolve()
    }

    // ── Event-Dispatch in die WebView ───────────────────────────────────────

    private fun emitAuthToken(token: String) {
        val data = JSObject().put("token", token)
        notifyListeners("authToken", data, true)
        dispatchWindowEvent("meshtube:auth-token", data)
    }

    internal fun emitPushEndpoint(endpoint: String?, kind: String) {
        val data = JSObject()
        data.put("endpoint", endpoint ?: JSONObject.NULL)
        data.put("kind", kind)
        notifyListeners("pushEndpoint", data, true)
        dispatchWindowEvent("meshtube:push-endpoint", data)
    }

    private fun emitSharedUrl(url: String) {
        val data = JSObject().put("url", url)
        notifyListeners("sharedUrl", data, true)
        dispatchWindowEvent("meshtube:shared-url", data)
    }

    private fun emitSharedFile(file: JSObject) {
        notifyListeners("sharedFile", file, true)
        dispatchWindowEvent("meshtube:shared-file", file)
    }

    private fun emitPushOpen(url: String) {
        val data = JSObject().put("url", url)
        notifyListeners("pushOpen", data, true)
        dispatchWindowEvent("meshtube:push-open", data)
    }

    internal fun emitPip(active: Boolean) {
        val data = JSObject().put("active", active)
        notifyListeners("pipChanged", data, true)
        dispatchWindowEvent("meshtube:pip", data)
    }

    /**
     * Feuert ein echtes CustomEvent mit `detail` im window der WebView.
     * data.toString() ist valides JSON (JSObject = JSONObject), der Event-Name
     * ist eine Konstante — kein Escaping-Problem.
     */
    private fun dispatchWindowEvent(name: String, data: JSObject) {
        val js = "window.dispatchEvent(new CustomEvent('" + name + "', { detail: " + data.toString() + " }))"
        bridge?.eval(js, null)
    }
}
