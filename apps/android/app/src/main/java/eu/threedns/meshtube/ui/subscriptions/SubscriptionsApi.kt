package eu.threedns.meshtube.ui.subscriptions

import eu.threedns.meshtube.data.api.MeshTubeApi
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive

/** Antwort von POST /subscriptions/refresh: so viele föderierte Videos kamen neu dazu. */
@Serializable
data class RemoteRefresh(val refreshed: Int = 0)

/**
 * Föderierte Abos aktiv aus den Outboxen der abonnierten Kanäle nachziehen (wie „Aktualisieren“ im Web) – nötig, weil
 * nicht-öffentliche Instanzen keine Push-Updates bekommen. Der Server drosselt (5/min, 429 bei laufender Aktualisierung).
 */
suspend fun MeshTubeApi.refreshRemoteSubscriptions(): RemoteRefresh = client.postEmpty("/subscriptions/refresh")

/** Name des Kanals aus der Antwort von POST /subscriptions/remote (`{ subscribed, remote: { id, handle, name } }`). */
fun remoteSubscribeName(response: JsonObject): String? =
    (response["remote"] as? JsonObject)?.get("name")?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
