package eu.threedns.meshtube.upload

import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.ApiJson
import eu.threedns.meshtube.data.api.await
import eu.threedns.meshtube.util.Strings
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okio.BufferedSink
import java.io.IOException
import java.io.InputStream
import java.util.Base64

/**
 * Schlanker tus-1.0.0-Client (Core + Creation + Termination), so viel wie der Server (`@tus/server`) braucht:
 * Erstellen mit `Upload-Length` und `Upload-Metadata`, Stücke per PATCH mit `Upload-Offset`, Stand per HEAD. Läuft über
 * den gemeinsamen HTTP-Client – der Bearer kommt dort für die eigene Instanz dazu.
 */
internal class TusClient(private val http: OkHttpClient) {

    /** Neuen Upload anlegen; Antwort ist die ABSOLUTE Adresse (der Server liefert `Location` relativ). */
    suspend fun create(endpoint: HttpUrl, length: Long, metadata: Map<String, String>): String {
        val request = Request.Builder()
            .url(endpoint)
            .header("Tus-Resumable", VERSION)
            .header("Upload-Length", length.toString())
            .header("Upload-Metadata", encodeMetadata(metadata))
            .post(ByteArray(0).toRequestBody(null))
            .build()
        return call(request) { response ->
            val location = response.header("Location") ?: throw ApiException(response.code, "NO_LOCATION", "Location fehlt")
            resolveLocation(endpoint, location) ?: throw ApiException(response.code, "BAD_LOCATION", "Ungültige Location: $location")
        }
    }

    /** Wie viel hat der Server schon? */
    suspend fun offset(url: String): Long {
        val request = Request.Builder().url(url).header("Tus-Resumable", VERSION).head().build()
        return call(request) { response ->
            response.header("Upload-Offset")?.toLongOrNull() ?: throw ApiException(response.code, "NO_OFFSET", "Upload-Offset fehlt")
        }
    }

    /** Ein Stück ab [offset] schicken; Antwort ist der neue Stand. */
    suspend fun patch(url: String, offset: Long, body: RequestBody): Long {
        val request = Request.Builder()
            .url(url)
            .header("Tus-Resumable", VERSION)
            .header("Upload-Offset", offset.toString())
            .patch(body)
            .build()
        return call(request) { response ->
            response.header("Upload-Offset")?.toLongOrNull() ?: throw ApiException(response.code, "NO_OFFSET", "Upload-Offset fehlt")
        }
    }

    /** Abgebrochenen Upload am Server verwerfen (Termination); Fehler sind egal – der Server räumt Entwürfe ohnehin auf. */
    suspend fun terminate(url: String) {
        bestEffort {
            call(Request.Builder().url(url).header("Tus-Resumable", VERSION).delete().build()) { }
        }
    }

    private suspend fun <T> call(request: Request, read: (Response) -> T): T {
        val response = try {
            http.newCall(request).await()
        } catch (e: FileChangedException) {
            // Kommt aus ChunkBody (Datei kürzer als gemessen) – kein Netzfehler: Als solcher würde der Upload stundenlang
            // wiederholt, statt mit „Datei wurde verändert“ zu enden.
            throw e
        } catch (e: IOException) {
            throw ApiException(0, "NETWORK", e.message ?: Strings.get(R.string.upload_error_network))
        }
        return withContext(Dispatchers.IO) {
            response.use { r ->
                if (!r.isSuccessful) throw parseError(r.code, runCatching { r.body.string() }.getOrDefault(""))
                read(r)
            }
        }
    }

    companion object {
        const val VERSION = "1.0.0"
        val OFFSET_OCTET: MediaType = "application/offset+octet-stream".toMediaType()

        /** `key base64,key2 base64` – Werte als UTF-8, Base64 ohne Umbruch. */
        fun encodeMetadata(metadata: Map<String, String>): String =
            metadata.entries.joinToString(",") { (k, v) -> "$k ${Base64.getEncoder().encodeToString(v.toByteArray(Charsets.UTF_8))}" }

        /** `Location` gegen die Adresse des Endpunkts auflösen (relativ `/api/v1/upload/<id>` oder absolut). */
        fun resolveLocation(endpoint: HttpUrl, location: String): String? =
            location.toHttpUrlOrNull()?.toString() ?: endpoint.resolve(location)?.toString()

        /** Fehler des Servers: unsere JSON-Fehler `{error:{code,message}}` oder der Klartext von tus selbst. */
        fun parseError(status: Int, text: String): ApiException {
            val error = runCatching { ApiJson.parseToJsonElement(text).jsonObject["error"]?.jsonObject }.getOrNull()
            val code = error?.get("code")?.jsonPrimitive?.content ?: "HTTP_$status"
            val message = error?.get("message")?.jsonPrimitive?.content ?: text.trim().take(200).ifEmpty { "HTTP $status" }
            return ApiException(status, code, message)
        }
    }
}

/**
 * Ein Stück der Datei als Body: liest genau [length] Bytes aus [source] (die zwischen den Stücken offen bleibt) und meldet
 * den Fortschritt. Einmalig (`isOneShot`) – OkHttp darf ihn nicht still wiederholen, der Strom ist dann schon weiter.
 */
internal class ChunkBody(
    private val source: InputStream,
    private val length: Long,
    private val onBytes: (Long) -> Unit,
) : RequestBody() {
    override fun contentType(): MediaType = TusClient.OFFSET_OCTET
    override fun contentLength(): Long = length
    override fun isOneShot(): Boolean = true

    override fun writeTo(sink: BufferedSink) {
        val buffer = ByteArray(BUFFER)
        var remaining = length
        while (remaining > 0) {
            val n = source.read(buffer, 0, minOf(buffer.size.toLong(), remaining).toInt())
            if (n < 0) throw FileChangedException()
            sink.write(buffer, 0, n)
            remaining -= n
            onBytes(n.toLong())
        }
    }

    private companion object {
        const val BUFFER = 64 * 1024
    }
}
