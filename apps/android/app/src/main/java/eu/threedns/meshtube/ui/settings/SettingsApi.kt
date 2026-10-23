package eu.threedns.meshtube.ui.settings

import eu.threedns.meshtube.data.api.ApiClient
import eu.threedns.meshtube.data.api.MeshTubeApi
import eu.threedns.meshtube.data.api.SensitivePrefsResult
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.RequestBody.Companion.toRequestBody

/** Felder von `PATCH /users/me/sensitive-prefs`. */
internal object SensitiveField {
    const val DEFAULT = "default"
    const val VIOLENT = "violent"
    const val SEXUAL = "sexual"
}

/**
 * Eine Richtlinie für sensible Inhalte setzen – oder mit [policy] = null auf den Standard zurück. Bewusst eigenes JSON:
 * Der gemeinsame Serializer lässt null-Felder weg (`explicitNulls = false`), der Server deutet ein fehlendes Feld aber als
 * „unverändert“ und nur ein ausdrückliches null als „zurücksetzen“.
 */
internal suspend fun MeshTubeApi.setSensitivePolicy(field: String, policy: String?): SensitivePrefsResult {
    val body = JsonObject(mapOf(field to (policy?.let(::JsonPrimitive) ?: JsonNull))).toString().toRequestBody(ApiClient.JSON)
    return client.request("PATCH", "/users/me/sensitive-prefs", SensitivePrefsResult.serializer(), body = body)
}
