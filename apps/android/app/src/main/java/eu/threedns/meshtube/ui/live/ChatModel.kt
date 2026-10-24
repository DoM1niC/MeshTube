package eu.threedns.meshtube.ui.live

import eu.threedns.meshtube.data.api.ApiJson
import eu.threedns.meshtube.data.api.ChatMember
import eu.threedns.meshtube.data.api.ChatMessage
import eu.threedns.meshtube.data.api.ChatWhisper
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlin.math.min
import kotlin.math.pow

/*
 * Livechat ohne Android: Ereignisse des WebSockets (`/api/v1/chat/:streamId`), Befehle an den Server, der Verlauf als
 * Liste und das Zerlegen einer Nachricht in Text, Links, Erwähnungen und Emotes. Alles hier ist reine Logik (testbar);
 * Verbindung und Anzeige stehen in LiveChatClient bzw. LiveChatPanel.
 */

/** Was der Server über den Chat-WebSocket schickt (nur die Arten, die die App auswertet). */
sealed interface ChatEvent {
    data class History(val messages: List<ChatMessage>) : ChatEvent
    data class Welcome(val role: String?, val canModerate: Boolean, val slowMode: Int, val userId: String?, val anonymousChat: Boolean) : ChatEvent
    data class Message(val message: ChatMessage) : ChatEvent
    data class Deleted(val id: String) : ChatEvent
    data class Purge(val userId: String) : ChatEvent
    data object Cleared : ChatEvent
    data class Reactions(val messageId: String, val reactions: Map<String, Int>) : ChatEvent
    data class Pinned(val message: ChatMessage?) : ChatEvent
    data class SlowMode(val seconds: Int) : ChatEvent

    /** Moderations-Meldung, STRUKTURIERT (jeder Client formatiert in seiner Sprache); [text] = deutsche Altform. */
    data class System(val kind: String?, val target: String, val actor: String, val minutes: Int, val text: String) : ChatEvent
    data class MemberCount(val total: Int) : ChatEvent

    /** Teilnehmerliste auf Anfrage: angemeldete Konten (je Konto einmal), [truncated] = bei sehr vollen Chats gekürzt. */
    data class Members(val members: List<ChatMember>, val total: Int, val truncated: Boolean) : ChatEvent
    data class Whisper(val whisper: ChatWhisper) : ChatEvent
    data class Whispers(val whispers: List<ChatWhisper>) : ChatEvent
    data class Guest(val userId: String?, val name: String, val token: String?) : ChatEvent
    data class Role(val streamId: String?, val role: String?, val canModerate: Boolean) : ChatEvent
    data class Settings(val anonymousChat: Boolean) : ChatEvent
    data class Error(val message: String) : ChatEvent

    companion object {
        /** Eine Zeile vom Server lesen; unbekannte oder kaputte Ereignisse = null (werden übergangen). */
        fun parse(text: String): ChatEvent? = runCatching { parse(ApiJson.parseToJsonElement(text).jsonObject) }.getOrNull()

        private fun parse(o: JsonObject): ChatEvent? {
            fun str(key: String): String? = (o[key] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.contentOrNull
            fun int(key: String): Int? = (o[key] as? JsonPrimitive)?.intOrNull
            fun bool(key: String): Boolean = (o[key] as? JsonPrimitive)?.booleanOrNull == true
            fun message(key: String): ChatMessage? = o[key]?.takeIf { it is JsonObject }?.let { ApiJson.decodeFromJsonElement(ChatMessage.serializer(), it) }
            fun messages(key: String): List<ChatMessage> =
                (o[key] as? JsonArray)?.let { ApiJson.decodeFromJsonElement(ListSerializer(ChatMessage.serializer()), it) }.orEmpty()
            fun members(key: String): List<ChatMember> =
                (o[key] as? JsonArray)?.let { ApiJson.decodeFromJsonElement(ListSerializer(ChatMember.serializer()), it) }.orEmpty()
            fun whispers(key: String): List<ChatWhisper> =
                (o[key] as? JsonArray)?.let { ApiJson.decodeFromJsonElement(ListSerializer(ChatWhisper.serializer()), it) }.orEmpty()

            return when (str("type")) {
                "history" -> History(messages("messages"))
                "welcome" -> Welcome(str("role"), bool("canModerate"), int("slowMode") ?: 0, str("userId"), bool("anonymousChat"))
                "message" -> message("message")?.let { Message(it) }
                "message_deleted" -> str("id")?.let { Deleted(it) }
                "purge" -> str("userId")?.let { Purge(it) }
                "cleared" -> Cleared
                "reactions" -> str("messageId")?.let { id -> Reactions(id, counts(o["reactions"])) }
                "pinned" -> Pinned(message("message"))
                "slowmode" -> SlowMode(int("seconds") ?: 0)
                "system" -> System(str("kind"), str("target").orEmpty(), str("actor").orEmpty(), int("minutes") ?: 0, str("text").orEmpty())
                "member_count" -> int("total")?.let { MemberCount(it) }
                "members" -> members("members").let { Members(it, int("total") ?: it.size, bool("truncated")) }
                "whisper" -> o["message"]?.takeIf { it is JsonObject }?.let { Whisper(ApiJson.decodeFromJsonElement(ChatWhisper.serializer(), it)) }
                "whispers" -> Whispers(whispers("messages"))
                "guest" -> Guest(str("userId"), str("name").orEmpty(), str("token"))
                "role" -> Role(str("streamId"), str("role"), bool("canModerate"))
                "settings" -> Settings(bool("anonymousChat"))
                "error" -> Error(str("message").orEmpty())
                else -> null
            }
        }

        private fun counts(element: JsonElement?): Map<String, Int> =
            (element as? JsonObject)?.mapNotNull { (k, v) -> (v as? JsonPrimitive)?.intOrNull?.let { k to it } }?.toMap().orEmpty()
    }
}

/** Befehle an den Server (JSON-Zeilen). */
object ChatCommands {
    /** Die feste Reaktionsauswahl des Servers (chatReactionEmojis). */
    val REACTIONS = listOf("❤️", "😂", "😮", "🎉", "👍", "🔥")

    /** Timeout-Stufen in Sekunden (60 | 600 | 3600 | 86400). */
    val TIMEOUTS = listOf(60, 600, 3600, 86400)

    const val MAX_LENGTH = 500

    fun send(text: String): String = buildJsonObject {
        put("type", "send")
        put("text", text)
    }.toString()

    fun react(messageId: String, emoji: String): String = buildJsonObject {
        put("type", "react")
        put("messageId", messageId)
        put("emoji", emoji)
    }.toString()

    fun guest(name: String, token: String?, ticket: String?): String = buildJsonObject {
        put("type", "guest")
        put("name", name)
        put("token", token)
        put("ticket", ticket)
    }.toString()

    fun delete(id: String): String = buildJsonObject {
        put("type", "delete")
        put("id", id)
    }.toString()

    fun timeout(userId: String, seconds: Int): String = buildJsonObject {
        put("type", "timeout")
        put("userId", userId)
        put("duration", seconds)
    }.toString()

    fun ban(userId: String): String = buildJsonObject {
        put("type", "ban")
        put("userId", userId)
    }.toString()

    fun pin(id: String): String = buildJsonObject {
        put("type", "pin")
        put("id", id)
    }.toString()

    fun unpin(): String = buildJsonObject { put("type", "unpin") }.toString()

    /** Teilnehmerliste anfordern (nur solange sie offen ist – der Server schickt sie nie von sich aus). */
    fun members(): String = buildJsonObject { put("type", "members") }.toString()

    /** Privat an [toUserId] – geht nur an Absender und Empfänger. */
    fun whisper(toUserId: String, text: String): String = buildJsonObject {
        put("type", "whisper")
        put("toUserId", toUserId)
        put("text", text)
    }.toString()

    /**
     * Wartezeit vor dem nächsten Verbindungsversuch: 2 s, 4 s, 8 s … höchstens 30 s, um ±25 % gestreut – nach einem
     * Server-Neustart kämen sonst alle Zuschauer im selben Takt zurück. [random] ∈ [0, 1).
     */
    fun reconnectDelayMs(attempt: Int, random: Double): Long {
        val base = min(30_000.0, 2_000.0 * 2.0.pow(attempt.coerceIn(0, 10)))
        return (base * (0.75 + random * 0.5)).toLong()
    }
}

/** Eintrag im Chatverlauf: Nachricht, Moderations-Meldung oder Flüstern (getrennte Schlüsselräume). */
sealed interface ChatItem {
    val key: String
    val time: Long

    data class Msg(val message: ChatMessage) : ChatItem {
        override val key: String get() = "m${message.id}"
        override val time: Long get() = message.createdAt
    }

    data class Sys(val id: Long, val event: ChatEvent.System) : ChatItem {
        override val key: String get() = "s$id"

        /** Systemzeilen bleiben, wo sie sind (beim Einsortieren des Flüster-Verlaufs). */
        override val time: Long get() = Long.MAX_VALUE
    }

    data class Whisper(val whisper: ChatWhisper) : ChatItem {
        override val key: String get() = "w${whisper.id}"
        override val time: Long get() = whisper.createdAt
    }
}

/**
 * Der Verlauf als unveränderliche Liste, Ereignis für Ereignis fortgeschrieben – wie `handleEvent` in LiveChat.svelte.
 * Der Server meldet den Zuschauer im Hub an und schickt ERST DANACH den Verlauf; was in diesem Fenster live kommt,
 * merkt sich [beginConnection], sonst ersetzte der Verlauf es spurlos.
 */
class ChatTimeline {
    var items: List<ChatItem> = emptyList()
        private set
    private var beforeHistory: MutableSet<String>? = null
    private var sysSeq = 0L

    fun beginConnection() {
        beforeHistory = HashSet()
    }

    /** Neuer Eintrag am Ende (höchstens [MAX_ITEMS]). */
    fun push(item: ChatItem) {
        beforeHistory?.add(item.key)
        items = (items + item).takeLast(MAX_ITEMS)
    }

    fun pushSystem(event: ChatEvent.System) = push(ChatItem.Sys(++sysSeq, event))

    fun history(messages: List<ChatMessage>) {
        val history = messages.map { ChatItem.Msg(it) }
        val known = history.mapTo(HashSet()) { it.key }
        val early = beforeHistory
        val live = if (early != null) items.filter { it.key in early && it.key !in known } else emptyList()
        items = (history + live).takeLast(MAX_ITEMS)
        beforeHistory = null
    }

    /** Flüster-Verlauf beim Verbinden einreihen – chronologisch, ohne Dubletten. */
    fun restoreWhispers(whispers: List<ChatWhisper>) {
        val known = items.mapTo(HashSet()) { it.key }
        val restored = whispers.map { ChatItem.Whisper(it) }.filter { it.key !in known }
        items = (restored + items).sortedBy { it.time }.takeLast(MAX_ITEMS)
    }

    fun delete(id: String) {
        items = items.filterNot { it is ChatItem.Msg && it.message.id == id }
    }

    fun purge(userId: String) {
        items = items.filterNot { it is ChatItem.Msg && it.message.userId == userId }
    }

    /** „Chat leeren“: Flüstern ist privat und gehört keinem Chatverlauf an – es bleibt. */
    fun clear() {
        items = items.filter { it is ChatItem.Whisper }
    }

    /** Fertiger Zählstand vom Server (nie selbst hochrechnen – gleichzeitige Klicks liefen sonst auseinander). */
    fun reactions(messageId: String, counts: Map<String, Int>) {
        items = items.map { if (it is ChatItem.Msg && it.message.id == messageId) ChatItem.Msg(it.message.copy(reactions = counts)) else it }
    }

    /** Eigene Markierung sofort umschalten (das Ereignis des Servers trägt nur Zahlen, nicht „wer“). */
    fun toggleMyReaction(messageId: String, emoji: String) {
        items = items.map {
            if (it is ChatItem.Msg && it.message.id == messageId) {
                ChatItem.Msg(it.message.copy(myReaction = if (it.message.myReaction == emoji) null else emoji))
            } else {
                it
            }
        }
    }

    companion object {
        const val MAX_ITEMS = 250
    }
}

/** Ein Stück einer Chatnachricht. */
sealed interface ChatToken {
    data class Plain(val text: String) : ChatToken
    data class Link(val url: String) : ChatToken
    data class Mention(val name: String) : ChatToken
    data class Emote(val code: String) : ChatToken
}

/**
 * Nachricht zerlegen wie `chatText` im Web: Links (http/https), @Erwähnungen (am Wortanfang, nachgestellte
 * Satzzeichen gehören nicht zum Namen) und `:code:`-Emotes – letztere nur, wenn die Instanz den Code kennt, sonst
 * bleibt es Text.
 */
object ChatTextParser {
    private val TOKEN = Regex("""(https?://\S+)|(?<=^|\s)@([^\s@:]{1,40})|:([a-zA-Z0-9_]{2,30}):""")
    private val MENTION_TRAIL = Regex("""[.,!?;:)\]}>"']+$""")
    private val LINK_TRAIL = Regex("""[.,!?;:)\]}>"']+$""")

    fun parse(text: String, emotes: Set<String>): List<ChatToken> {
        val out = ArrayList<ChatToken>()
        val plain = StringBuilder()
        fun flush() {
            if (plain.isNotEmpty()) {
                out += ChatToken.Plain(plain.toString())
                plain.clear()
            }
        }
        var last = 0
        for (match in TOKEN.findAll(text)) {
            val (link, mention, emote) = match.destructured
            if (emote.isNotEmpty() && emote !in emotes) continue
            plain.append(text, last, match.range.first)
            when {
                link.isNotEmpty() -> {
                    val trail = LINK_TRAIL.find(link)?.value.orEmpty()
                    val url = link.dropLast(trail.length)
                    flush()
                    out += ChatToken.Link(url)
                    plain.append(trail)
                }
                mention.isNotEmpty() -> {
                    val trail = MENTION_TRAIL.find(mention)?.value.orEmpty()
                    val name = mention.dropLast(trail.length)
                    if (name.isEmpty()) {
                        plain.append('@').append(mention)
                    } else {
                        flush()
                        out += ChatToken.Mention(name)
                        plain.append(trail)
                    }
                }
                else -> {
                    flush()
                    out += ChatToken.Emote(emote)
                }
            }
            last = match.range.last + 1
        }
        plain.append(text, last, text.length)
        flush()
        return out
    }

    /** „/me tanzt“ → Aktion „tanzt“ (kursiv, ohne „Name:“); sonst null. */
    fun action(text: String): String? = if (text.startsWith("/me ")) text.removePrefix("/me ") else null
}
