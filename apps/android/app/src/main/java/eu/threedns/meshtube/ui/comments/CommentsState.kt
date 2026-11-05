package eu.threedns.meshtube.ui.comments

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.data.api.Comment
import eu.threedns.meshtube.data.api.PublicUser
import eu.threedns.meshtube.ui.components.Page
import eu.threedns.meshtube.ui.components.Pager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * Zustand des Kommentar-Sheets (lebt, solange das Sheet offen ist): Liste mit Nachladen, aufgeklappte Antworten,
 * Antworten/Bearbeiten, Reaktionen und wer was darf. Lokal über `/videos/:id/comments`, föderiert über
 * `/subscriptions/remote-videos/:id/comments` (eine Seite, keine Reaktionen, löschen nur hier geschriebene).
 */
class CommentsState(
    private val container: AppContainer,
    val videoId: String,
    val remote: Boolean,
    private val scope: CoroutineScope,
    /** Kanal des Videos, wenn der Aufrufer ihn kennt (Watch, Shorts) – sonst einmal nachgefragt. */
    private val channelId: String? = null,
) {
    private val api get() = container.api

    var total by mutableLongStateOf(0)
        private set

    val pager = Pager<Comment>(scope, key = { it.id }) { next ->
        if (remote) {
            val page = api.remoteComments(videoId)
            total = maxOf(page.total, page.items.sumOf { 1L + it.replies.size })
            Page(page.items, null)
        } else {
            val page = api.comments(videoId, cursor = next?.toLongOrNull())
            total = page.total
            Page(page.items, page.nextCursor?.toString())
        }
    }

    /** Aufgeklappte Antwort-Stränge (ID des Top-Level-Kommentars). */
    val expanded = mutableStateMapOf<String, Boolean>()

    /** Antwort auf diesen Kommentar (Top-Level oder Antwort – der Server kennt nur eine Ebene). */
    var replyTo by mutableStateOf<Comment?>(null)
    var editing by mutableStateOf<Comment?>(null)
    var sending by mutableStateOf(false)
        private set

    /** Kanalinhaber (oder Moderation): darf alle Kommentare dieses Videos löschen. */
    private var ownsVideo by mutableStateOf(false)

    fun start() {
        pager.refresh()
        val user = container.account.user.value ?: return
        if (remote || user.isModerator) return
        scope.launch {
            ownsVideo = runCatching {
                val channel = channelId ?: api.video(videoId).channel.id
                // Nur der INHABER darf fremde Kommentare löschen (Server: deleteComment) – /channels/mine liefert auch
                // Kanäle, in denen man nur Bearbeiter ist; dort bekäme „Löschen“ ein 403.
                container.myChannels.owns(channel)
            }.getOrDefault(false)
        }
    }

    fun canEdit(c: Comment, user: PublicUser?): Boolean = user != null && !remote && c.author.id == user.id

    fun canDelete(c: Comment, user: PublicUser?): Boolean {
        user ?: return false
        if (remote) return c.local == true && (c.author.id == user.id || user.isModerator)
        return c.author.id == user.id || user.isModerator || ownsVideo
    }

    /** Neuer Kommentar, Antwort oder Bearbeitung – je nach Zustand. Erfolg → true. */
    suspend fun send(text: String): Result<Unit> {
        val body = text.trim()
        if (body.isEmpty() || sending) return Result.success(Unit)
        sending = true
        return try {
            val edit = editing
            val target = replyTo
            when {
                edit != null -> {
                    val updated = api.editComment(edit.id, body)
                    replace(edit.id) { it.copy(text = updated.text, editedAt = updated.editedAt ?: System.currentTimeMillis()) }
                    editing = null
                }
                else -> {
                    // Eine Ebene: Antworten auf Antworten hängen am Top-Level-Kommentar.
                    val parentId = target?.let { it.parentId ?: it.id }
                    val created = if (remote) api.addRemoteComment(videoId, body, parentId) else api.addComment(videoId, body, parentId)
                    if (parentId == null) {
                        pager.update { listOf(created) + it }
                    } else {
                        pager.update { list ->
                            list.map { c -> if (c.id == parentId) c.copy(replies = c.replies + created, replyCount = (c.replyCount ?: c.replies.size) + 1) else c }
                        }
                        expanded[parentId] = true
                    }
                    total++
                    replyTo = null
                }
            }
            Result.success(Unit)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        } finally {
            sending = false
        }
    }

    fun delete(c: Comment, onError: (Throwable) -> Unit, onDone: () -> Unit) {
        scope.launch {
            try {
                if (remote) api.deleteRemoteComment(videoId, c.id) else api.deleteComment(c.id)
                val removed = if (c.parentId == null) 1 + c.replies.size else 1
                pager.update { list ->
                    if (c.parentId == null) {
                        list.filterNot { it.id == c.id }
                    } else {
                        list.map { p -> if (p.id == c.parentId) p.copy(replies = p.replies.filterNot { it.id == c.id }, replyCount = ((p.replyCount ?: p.replies.size) - 1).coerceAtLeast(0)) else p }
                    }
                }
                total = (total - removed).coerceAtLeast(0)
                if (editing?.id == c.id) editing = null
                if (replyTo?.id == c.id) replyTo = null
                onDone()
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                onError(e)
            }
        }
    }

    /** Like/Dislike umschalten (gleiche Reaktion erneut = zurücknehmen) – optimistisch, der Server hat das letzte Wort. */
    fun react(c: Comment, type: String, onError: (Throwable) -> Unit) {
        if (remote) return
        val before = c
        replace(c.id) { cur -> toggled(cur, type) }
        scope.launch {
            try {
                val r = api.reactComment(c.id, type)
                replace(c.id) { it.copy(likes = r.likes, dislikes = r.dislikes, myReaction = r.myReaction) }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                replace(c.id) { it.copy(likes = before.likes, dislikes = before.dislikes, myReaction = before.myReaction) }
                onError(e)
            }
        }
    }

    private fun replace(id: String, transform: (Comment) -> Comment) {
        pager.update { list ->
            list.map { c ->
                when {
                    c.id == id -> transform(c)
                    c.replies.any { it.id == id } -> c.copy(replies = c.replies.map { r -> if (r.id == id) transform(r) else r })
                    else -> c
                }
            }
        }
    }

    companion object {
        /** Reaktion lokal umschalten wie der Server (Toggle-Semantik). */
        fun toggled(c: Comment, type: String): Comment {
            var likes = c.likes
            var dislikes = c.dislikes
            val mine = if (c.myReaction == type) null else type
            if (c.myReaction == "like") likes--
            if (c.myReaction == "dislike") dislikes--
            if (mine == "like") likes++
            if (mine == "dislike") dislikes++
            return c.copy(likes = likes.coerceAtLeast(0), dislikes = dislikes.coerceAtLeast(0), myReaction = mine)
        }
    }
}
