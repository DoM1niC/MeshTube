package eu.threedns.meshtube.push

import eu.threedns.meshtube.data.api.MeshTubeApi
import eu.threedns.meshtube.data.api.ReactionResult
import kotlinx.serialization.Serializable
import java.net.URLEncoder

/** `toggle: false` = setzen statt umschalten (ältere Server ignorieren das Feld und schalten um). */
@Serializable
internal data class CommentLikeBody(val type: String, val toggle: Boolean)

/**
 * „👍 Liken“ aus der Benachrichtigung: Der Knopf weiß nicht, ob der Kommentar schon gefällt – ein zweiter Tipp (oder ein
 * Like aus der App dazwischen) darf ihn nicht wieder wegnehmen. Deshalb setzen, nicht umschalten.
 */
internal suspend fun MeshTubeApi.likeComment(commentId: String): ReactionResult =
    client.post<CommentLikeBody, ReactionResult>(
        "/comments/${URLEncoder.encode(commentId, "UTF-8").replace("+", "%20")}/reaction",
        CommentLikeBody("like", toggle = false),
    )
