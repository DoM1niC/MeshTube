package eu.threedns.meshtube.data.api

import android.os.Build
import android.util.Log
import eu.threedns.meshtube.BuildConfig
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.session.SessionStore
import eu.threedns.meshtube.util.Strings
import eu.threedns.meshtube.util.bestEffort
import java.net.UnknownServiceException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.serializer
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resumeWithException

/**
 * Fehler der API im Format `{ error: { code, message } }` – [message] ist schon in der Sprache der App (der Server
 * übersetzt nach Accept-Language). [status] 0 = kein Netz bzw. keine Antwort.
 */
class ApiException(val status: Int, val code: String, override val message: String) : IOException(message) {
    val isNotFound: Boolean get() = status == 404
    val isUnauthorized: Boolean get() = status == 401
    val isNetwork: Boolean get() = status == 0
}

/** JSON wie der Server es schreibt: unbekannte Felder ignorieren, fehlende optionale Felder = Standardwert. */
val ApiJson = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    coerceInputValues = true
    encodeDefaults = true
    isLenient = true
}

/**
 * JSON für Request-Bodies: Felder mit Standardwert (meist `null` = „nicht ändern“) fallen weg, ein ausdrücklich
 * gesetztes `null` OHNE Standardwert geht als `null` raus. Der Server unterscheidet beides: `{"type":null}` nimmt
 * eine Reaktion zurück, `{}` wäre ein Validierungsfehler. Mit [ApiJson] (explicitNulls = false) fiele jedes `null` weg.
 */
val ApiBodyJson = Json(ApiJson) {
    explicitNulls = true
    encodeDefaults = false
}

/**
 * Bearer-Token NUR an die eigene Instanz (bzw. ihre Medien-Domain), nie an föderierte Hosts: Bilder und HLS fremder
 * PeerTube-Instanzen laufen über denselben Client (Coil, ExoPlayer), dort hat die Sitzung nichts verloren.
 */
class AuthInterceptor(private val session: SessionStore, private val mediaBase: () -> HttpUrl?) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        if (request.header("Authorization") != null || request.header(NO_AUTH) != null) {
            return chain.proceed(request.newBuilder().removeHeader(NO_AUTH).build())
        }
        val s = session.session.value
        val token = s.token
        val instance = s.instanceUrl?.toHttpUrlOrNull()
        val instanceHost = instance?.host
        val host = request.url.host
        // Gleicher URSPRUNG (Schema, Host, Port), nicht nur gleicher Name: Auf einem anderen Port desselben Hosts läuft
        // ein anderer Dienst (MediaMTX auf :8888), und über http darf das Token einer https-Instanz nie reisen.
        val ours = token != null && (sameOrigin(request.url, instance) || sameOrigin(request.url, mediaBase()))
        val builder = request.newBuilder()
        if (ours) builder.header("Authorization", "Bearer $token")
        if (request.header("Accept-Language") == null && host == instanceHost) builder.header("Accept-Language", Strings.serverLanguage)
        return chain.proceed(builder.build())
    }

    private fun sameOrigin(url: HttpUrl, base: HttpUrl?): Boolean =
        base != null && url.scheme == base.scheme && url.host == base.host && url.port == base.port

    companion object {
        /** Kopfzeile, die eine Anfrage ausdrücklich ohne Anmeldung schickt (wird vor dem Senden entfernt). */
        const val NO_AUTH = "X-MeshTube-No-Auth"
    }
}

/** Gemeinsamer HTTP-Client (API, Bilder, Wiedergabe) – ein Verbindungspool, ein User-Agent. */
fun createHttpClient(session: SessionStore, mediaBase: () -> HttpUrl?): OkHttpClient = OkHttpClient.Builder()
    .connectTimeout(15, TimeUnit.SECONDS)
    .readTimeout(30, TimeUnit.SECONDS)
    .writeTimeout(60, TimeUnit.SECONDS)
    .addInterceptor { chain ->
        val r = chain.request()
        chain.proceed(if (r.header("User-Agent") == null) r.newBuilder().header("User-Agent", USER_AGENT).build() else r)
    }
    .addInterceptor(AuthInterceptor(session, mediaBase))
    .build()

/** „MeshTube/nightly-20261023-1200 (Android 16)“ – ohne Gerätemodell. */
val USER_AGENT: String = "MeshTube/${BuildConfig.VERSION_NAME} (Android ${Build.VERSION.RELEASE})"

/**
 * Zugang zur REST-API unter `<instanz>/api/v1`. Alle Aufrufe sind `suspend` und laufen auf Dispatchers.IO; Fehler
 * kommen als [ApiException]. Die Basis ist immer die gerade gewählte Instanz ([SessionStore]).
 */
class ApiClient(private val session: SessionStore, val http: OkHttpClient) {
    val json: Json = ApiJson

    private val _unauthorized = MutableSharedFlow<Unit>(extraBufferCapacity = 1)

    /** Eine Anfrage MIT Token kam als 401 zurück: Die Sitzung ist abgelaufen oder widerrufen. */
    val unauthorized: SharedFlow<Unit> = _unauthorized.asSharedFlow()

    /** Basis der Instanz („https://meshtube.eu“) oder null vor dem Onboarding. */
    val instanceUrl: String? get() = session.session.value.instanceUrl

    /**
     * Medien-URL des Servers absolut machen: relative Pfade (`/media/…`, `/api/…`) gegen die Instanz, absolute
     * (föderierte Hosts, Medien-Domain) unverändert. Wie `resolveUrl` im Web: `//host/…` gilt als absolut.
     */
    fun resolve(url: String?): String? {
        if (url.isNullOrEmpty()) return null
        if (url.startsWith("/") && !url.startsWith("//")) return (instanceUrl ?: return url) + url
        if (url.startsWith("//")) return "https:$url"
        return url
    }

    /** Öffentliche Seite der Instanz (`/watch/<id>` → `https://meshtube.eu/watch/<id>`) zum Teilen. */
    fun pageUrl(path: String): String = (instanceUrl ?: "") + path

    fun url(path: String, query: Map<String, Any?> = emptyMap()): HttpUrl {
        val base = instanceUrl ?: throw ApiException(0, "NO_INSTANCE", "Keine Instanz gewählt")
        val full = if (path.startsWith("http://") || path.startsWith("https://")) path else "$base/api/v1$path"
        val builder = full.toHttpUrlOrNull()?.newBuilder() ?: throw ApiException(0, "BAD_URL", "Ungültige Adresse: $full")
        query.forEach { (k, v) ->
            when (v) {
                null -> Unit
                is Collection<*> -> if (v.isNotEmpty()) builder.addQueryParameter(k, v.joinToString(","))
                is Boolean -> if (v) builder.addQueryParameter(k, "1")
                else -> builder.addQueryParameter(k, v.toString())
            }
        }
        return builder.build()
    }

    suspend fun <T> request(
        method: String,
        path: String,
        deserializer: DeserializationStrategy<T>,
        query: Map<String, Any?> = emptyMap(),
        body: RequestBody? = null,
        headers: Map<String, String> = emptyMap(),
    ): T {
        val text = requestRaw(method, path, query, body, headers)
        // Dekodieren abseits des Haupt-Threads: Feed-Seiten (24 Videos), Kommentare und Auswertungen sind groß genug,
        // um beim Scrollen spürbar zu ruckeln – die ViewModels rufen auf Main.immediate.
        return withContext(Dispatchers.Default) { decode(deserializer, text) }
    }

    /** Antworttext als String (für Antworten, die man zwischenspeichern will, etwa /auth/me). */
    suspend fun requestRaw(
        method: String,
        path: String,
        query: Map<String, Any?> = emptyMap(),
        body: RequestBody? = null,
        headers: Map<String, String> = emptyMap(),
    ): String {
        val request = Request.Builder()
            .url(url(path, query))
            .method(method, body ?: if (method == "POST" || method == "PUT" || method == "PATCH") EMPTY_JSON else null)
            .header("Accept", "application/json")
            .apply { headers.forEach { (k, v) -> header(k, v) } }
            .build()
        val response = try {
            http.newCall(request).await()
        } catch (e: UnknownServiceException) {
            // „CLEARTEXT communication not permitted“: http zu einem Host, den die App nicht freigibt (Heimserver über
            // http). Kein Netzproblem – mit „nicht erreichbar“ suchte man den Fehler an der falschen Stelle.
            throw ApiException(-1, "CLEARTEXT", Strings.get(R.string.common_error_cleartext))
        } catch (e: IOException) {
            throw ApiException(0, "NETWORK", e.message ?: Strings.get(R.string.common_error_network_text))
        }
        return withContext(Dispatchers.IO) {
            response.use { r ->
                // Reißt die Verbindung erst beim Lesen des Bodys ab, käme sonst eine rohe IOException heraus – Aufrufer, die
                // nur ApiException fangen (Push-Anmeldung im App-Scope), stürzten damit ab.
                val text = try {
                    r.body.string()
                } catch (e: IOException) {
                    throw ApiException(0, "NETWORK", e.message ?: Strings.get(R.string.common_error_network_text))
                }
                if (!r.isSuccessful) {
                    if (r.code == 401 && request.header("Authorization") == null && session.session.value.token != null) {
                        _unauthorized.tryEmit(Unit)
                    }
                    throw parseError(r.code, text)
                }
                text
            }
        }
    }

    fun <T> decode(deserializer: DeserializationStrategy<T>, text: String): T = try {
        json.decodeFromString(deserializer, text.ifEmpty { "{}" })
    } catch (e: SerializationException) {
        throw badResponse(e)
    } catch (e: IllegalArgumentException) {
        throw badResponse(e)
    }

    /** Antwort passt nicht zum erwarteten Format: technischer Grund ins Log, verständlicher Text in die Oberfläche. */
    private fun badResponse(e: Exception): ApiException {
        Log.w("MeshTube", "Unerwartete Antwort: ${e.message?.take(300)}")
        return ApiException(200, "BAD_RESPONSE", Strings.get(R.string.common_error_bad_response))
    }

    fun <B> jsonBody(serializer: KSerializer<B>, value: B): RequestBody =
        ApiBodyJson.encodeToString(serializer, value).toRequestBody(JSON)

    private fun parseError(status: Int, text: String): ApiException {
        val error = runCatching { json.parseToJsonElement(text).jsonObject["error"]?.jsonObject }.getOrNull()
        val code = error?.get("code")?.jsonPrimitive?.content ?: "HTTP_$status"
        val message = error?.get("message")?.jsonPrimitive?.content ?: "HTTP $status"
        return ApiException(status, code, message)
    }

    // ---------------------------------------------------------------- Kurzformen

    suspend inline fun <reified T> get(path: String, query: Map<String, Any?> = emptyMap()): T =
        request("GET", path, serializer<T>(), query)

    suspend inline fun <reified T> delete(path: String, query: Map<String, Any?> = emptyMap()): T =
        request("DELETE", path, serializer<T>(), query)

    suspend inline fun <reified B, reified T> post(path: String, body: B, query: Map<String, Any?> = emptyMap()): T =
        request("POST", path, serializer<T>(), query, jsonBody(serializer<B>(), body))

    suspend inline fun <reified T> postEmpty(path: String, query: Map<String, Any?> = emptyMap()): T =
        request("POST", path, serializer<T>(), query, EMPTY_JSON)

    suspend inline fun <reified B, reified T> patch(path: String, body: B): T =
        request("PATCH", path, serializer<T>(), body = jsonBody(serializer<B>(), body))

    suspend inline fun <reified B, reified T> put(path: String, body: B): T =
        request("PUT", path, serializer<T>(), body = jsonBody(serializer<B>(), body))

    companion object {
        val JSON = "application/json; charset=utf-8".toMediaType()
        val EMPTY_JSON: RequestBody = "{}".toRequestBody(JSON)
    }
}

/** Antwort ohne verwertbaren Inhalt (`{ ok: true }`, 204). */
@kotlinx.serialization.Serializable
data class Ok(val ok: Boolean = true)

/** OkHttp-Aufruf als abbrechbare Coroutine. */
suspend fun Call.await(): Response = suspendCancellableCoroutine { cont ->
    enqueue(object : Callback {
        override fun onResponse(call: Call, response: Response) {
            cont.resume(response) { _, value, _ -> value.close() }
        }

        override fun onFailure(call: Call, e: IOException) {
            if (!cont.isCancelled) cont.resumeWithException(e)
        }
    })
    cont.invokeOnCancellation { bestEffort { cancel() } }
}

/** Ein leeres JSON-Objekt als Body (für POSTs ohne Felder). */
val EmptyObject = JsonObject(emptyMap())
