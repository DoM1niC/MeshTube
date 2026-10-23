package eu.threedns.meshtube.ui.comments

import eu.threedns.meshtube.data.api.Comment
import eu.threedns.meshtube.data.api.CommentAuthor
import org.junit.Assert.assertEquals
import org.junit.Test

class CommentReactionTest {
    private val base = Comment(id = "c", text = "Hallo", author = CommentAuthor("u", "Anna"), likes = 3, dislikes = 1)

    @Test
    fun likeSetzenUndZuruecknehmen() {
        val liked = CommentsState.toggled(base, "like")
        assertEquals(Triple(4L, 1L, "like"), Triple(liked.likes, liked.dislikes, liked.myReaction))
        val undone = CommentsState.toggled(liked, "like")
        assertEquals(Triple(3L, 1L, null), Triple(undone.likes, undone.dislikes, undone.myReaction))
    }

    @Test
    fun wechselVonLikeZuDislike() {
        val liked = CommentsState.toggled(base, "like")
        val disliked = CommentsState.toggled(liked, "dislike")
        assertEquals(Triple(3L, 2L, "dislike"), Triple(disliked.likes, disliked.dislikes, disliked.myReaction))
    }

    @Test
    fun nieUnterNull() {
        val odd = base.copy(likes = 0, myReaction = "like")
        assertEquals(0L, CommentsState.toggled(odd, "like").likes)
    }
}
