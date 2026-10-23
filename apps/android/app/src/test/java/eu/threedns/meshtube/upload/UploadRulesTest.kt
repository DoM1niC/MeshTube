package eu.threedns.meshtube.upload

import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.util.Base64

class UploadRulesTest {
    @Test
    fun extensionFromNameOrMime() {
        assertEquals("mp4", UploadRules.extension("Urlaub.MP4", null))
        assertEquals("mkv", UploadRules.extension("VID-2026", "video/x-matroska"))
        assertEquals("mov", UploadRules.extension("clip.bin", "video/quicktime"))
        assertNull(UploadRules.extension("film.avi", "video/x-msvideo"))
    }

    @Test
    fun serverFileNameGetsExtension() {
        assertEquals("VID-2026.mp4", UploadRules.serverFileName("VID-2026", "video/mp4"))
        assertEquals("Urlaub.mp4", UploadRules.serverFileName("Urlaub.mp4", "video/mp4"))
        assertEquals("video.webm", UploadRules.serverFileName("", "video/webm"))
        assertNull(UploadRules.serverFileName("film.avi", null))
    }

    @Test
    fun titleAndTags() {
        assertEquals("Mein Urlaub 2026", UploadRules.titleFromFileName("Mein_Urlaub_2026.mp4"))
        assertEquals("katzen", UploadRules.normalizeTag("  #Katzen "))
        assertEquals(30, UploadRules.normalizeTag("x".repeat(40)).length)
    }

    @Test
    fun pruneKeepsActiveAndRecent() {
        val now = 10L * 24 * 3600 * 1000
        val old = UploadItem(videoId = "old", title = "a", status = UploadStatus.DONE, createdAt = 0, finishedAt = 0)
        val recent = UploadItem(videoId = "recent", title = "b", status = UploadStatus.DONE, createdAt = now - 1000, finishedAt = now - 1000)
        val running = UploadItem(videoId = "run", title = "c", status = UploadStatus.UPLOADING, createdAt = 1)
        val result = UploadRules.prune(listOf(old, recent, running), now)
        assertEquals(listOf("recent", "run"), result.map { it.videoId })
    }

    @Test
    fun tusMetadataIsBase64PerValue() {
        val header = TusClient.encodeMetadata(mapOf("videoId" to "v1", "filename" to "Grüße.mp4"))
        val parts = header.split(",").map { it.split(" ") }
        assertEquals("videoId", parts[0][0])
        assertEquals("v1", String(Base64.getDecoder().decode(parts[0][1])))
        assertEquals("Grüße.mp4", String(Base64.getDecoder().decode(parts[1][1]), Charsets.UTF_8))
    }

    @Test
    fun relativeLocationResolvesAgainstInstance() {
        val endpoint = "https://tube.example/api/v1/upload".toHttpUrl()
        assertEquals("https://tube.example/api/v1/upload/abc", TusClient.resolveLocation(endpoint, "/api/v1/upload/abc"))
        assertEquals("https://cdn.example/u/1", TusClient.resolveLocation(endpoint, "https://cdn.example/u/1"))
    }

    @Test
    fun errorsFromJsonOrPlainText() {
        val json = TusClient.parseError(413, """{"error":{"code":"QUOTA_EXCEEDED","message":"Kontingent erschöpft"}}""")
        assertEquals("QUOTA_EXCEEDED", json.code)
        assertEquals("Kontingent erschöpft", json.message)
        val plain = TusClient.parseError(404, "The file for this url was not found\n")
        assertEquals("HTTP_404", plain.code)
        assertEquals("The file for this url was not found", plain.message)
    }
}
