package eu.threedns.meshtube.ui.components

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import eu.threedns.meshtube.ui.nav.DeepLinks
import eu.threedns.meshtube.ui.nav.Home
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Tag
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * Beschreibung/Kommentar mit Links, Zeitstempeln ([onTimestamp] in Sekunden), #Hashtags und @Erwähnungen; [markdown]
 * = Beschreibungen (Überschriften, fett, Listen …), sonst nur Inline-Elemente (Kommentare, Chat).
 *
 * Wie `#lib/markdown.ts` im Web bewusst ohne HTML und ohne WebView: Der Parser ([RichTextParser]) liefert nur eigene
 * Bausteine, daraus entstehen AnnotatedStrings mit [LinkAnnotation]. Es gibt nichts, das man „falsch bereinigen“
 * könnte; Links werden nur aus http(s) – nie javascript:, data: o. Ä. Mit begrenztem [maxLines] (eingeklappte
 * Beschreibung) wird Markdown zu EINEM Fließtext zusammengezogen, damit die Zeilengrenze greift.
 */
@Composable
fun RichText(
    text: String,
    modifier: Modifier = Modifier,
    style: TextStyle = LocalTextStyle.current,
    color: Color = Color.Unspecified,
    maxLines: Int = Int.MAX_VALUE,
    markdown: Boolean = false,
    onTimestamp: ((Long) -> Unit)? = null,
) {
    val handlers = rememberRichTextHandlers(onTimestamp)
    val linkColor = MaterialTheme.colorScheme.primary
    val codeBackground = MaterialTheme.colorScheme.surfaceContainerHighest
    val renderer = remember(handlers, linkColor, codeBackground) { InlineRenderer(handlers, linkColor, codeBackground) }
    val contentColor = LocalContentColor.current
    val textColor = when {
        color != Color.Unspecified -> color
        style.color != Color.Unspecified -> style.color
        else -> contentColor
    }

    if (!markdown) {
        val annotated = remember(text, renderer) { renderer.render(RichTextParser.inline(text, markdown = false)) }
        Text(annotated, modifier, color = textColor, style = style, maxLines = maxLines, overflow = TextOverflow.Ellipsis)
        return
    }
    val blocks = remember(text) { RichTextParser.blocks(text) }
    if (maxLines != Int.MAX_VALUE) {
        val flat = remember(blocks, renderer) { renderer.flatten(blocks) }
        Text(flat, modifier, color = textColor, style = style, maxLines = maxLines, overflow = TextOverflow.Ellipsis)
        return
    }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        blocks.forEach { block -> MarkdownBlock(block, renderer, style, textColor) }
    }
}

@Composable
private fun MarkdownBlock(block: RichBlock, renderer: InlineRenderer, style: TextStyle, color: Color) {
    val typography = MaterialTheme.typography
    when (block) {
        is RichBlock.Heading -> Text(
            remember(block, renderer) { renderer.render(block.content) },
            color = color,
            style = when (block.level) {
                1 -> typography.titleLarge
                2 -> typography.titleMedium
                else -> typography.titleSmall
            }.copy(fontWeight = FontWeight.Bold),
            modifier = Modifier.padding(top = 4.dp),
        )
        is RichBlock.Paragraph -> Text(remember(block, renderer) { renderer.render(block.content) }, color = color, style = style)
        is RichBlock.CodeBlock -> Surface(
            color = MaterialTheme.colorScheme.surfaceContainerHigh,
            shape = RoundedCornerShape(10.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(
                block.code,
                style = style.copy(fontFamily = FontFamily.Monospace),
                color = color,
                softWrap = false,
                modifier = Modifier.horizontalScroll(rememberScrollState()).padding(12.dp),
            )
        }
        is RichBlock.ListBlock -> Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            block.items.forEachIndexed { index, item ->
                Row {
                    Text(
                        if (block.ordered) "${index + 1}." else "•",
                        style = style,
                        color = color,
                        modifier = Modifier.widthIn(min = 22.dp).padding(end = 6.dp),
                    )
                    Text(remember(item, renderer) { renderer.render(item) }, style = style, color = color, modifier = Modifier.weight(1f))
                }
            }
        }
        is RichBlock.Quote -> Row(Modifier.height(IntrinsicSize.Min)) {
            Box(
                Modifier
                    .width(3.dp)
                    .fillMaxHeight()
                    .padding(vertical = 2.dp),
            ) {
                Surface(color = MaterialTheme.colorScheme.outlineVariant, shape = RoundedCornerShape(2.dp), modifier = Modifier.fillMaxHeight().width(3.dp)) {}
            }
            Text(
                remember(block, renderer) { renderer.render(block.content) },
                style = style,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(start = 12.dp),
            )
        }
        RichBlock.Rule -> HorizontalDivider(Modifier.padding(vertical = 4.dp))
        is RichBlock.Table -> Surface(
            shape = RoundedCornerShape(10.dp),
            color = Color.Transparent,
            border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column {
                TableRow(block.header, renderer, style.copy(fontWeight = FontWeight.SemiBold), color, MaterialTheme.colorScheme.surfaceContainerHigh)
                block.rows.forEach { row ->
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    TableRow(row, renderer, style, color, Color.Transparent)
                }
            }
        }
    }
}

@Composable
private fun TableRow(cells: List<List<RichInline>>, renderer: InlineRenderer, style: TextStyle, color: Color, background: Color) {
    Surface(color = background) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp)) {
            cells.forEach { cell ->
                Text(
                    remember(cell, renderer) { renderer.render(cell) },
                    style = style,
                    color = color,
                    modifier = Modifier.weight(1f).padding(horizontal = 6.dp, vertical = 6.dp),
                )
            }
        }
    }
}

/** Was ein Antippen auslöst: Links (in der App oder im Browser), Zeitstempel, Hashtags. */
private class RichTextHandlers(
    val openUrl: (String) -> Unit,
    val openTag: (String) -> Unit,
    val onTimestamp: ((Long) -> Unit)?,
)

@Composable
private fun rememberRichTextHandlers(onTimestamp: ((Long) -> Unit)?): RichTextHandlers {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    return remember(container, nav, context, onTimestamp) {
        RichTextHandlers(
            openUrl = { url ->
                // Links der eigenen Instanz (bzw. meshtube.eu) öffnen den Inhalt in der App, alles andere im Browser.
                val instanceHost = container.session.session.value.instanceUrl?.toHttpUrlOrNull()?.host
                val key = runCatching { DeepLinks.parse(url.toUri(), instanceHost) }.getOrNull()
                if (key != null && key != Home()) nav.open(key) else openBrowser(context, url)
            },
            openTag = { tag -> nav.open(Tag(tag.lowercase())) },
            onTimestamp = onTimestamp,
        )
    }
}

/** Baut aus den Bausteinen des Parsers Text mit anklickbaren Stellen. */
private class InlineRenderer(
    private val handlers: RichTextHandlers,
    private val linkColor: Color,
    private val codeBackground: Color,
) {
    private val linkStyles = TextLinkStyles(SpanStyle(color = linkColor))
    private val tagStyles = TextLinkStyles(SpanStyle(color = linkColor, fontWeight = FontWeight.Medium))

    fun render(nodes: List<RichInline>): AnnotatedString = buildAnnotatedString { append(nodes) }

    /** Markdown als ein Fließtext (eingeklappte Beschreibung). */
    fun flatten(blocks: List<RichBlock>): AnnotatedString = buildAnnotatedString {
        blocks.forEachIndexed { i, block ->
            if (i > 0 && block != RichBlock.Rule) append('\n')
            when (block) {
                is RichBlock.Heading -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(block.content) }
                is RichBlock.Paragraph -> append(block.content)
                is RichBlock.CodeBlock -> withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) { append(block.code) }
                is RichBlock.ListBlock -> block.items.forEachIndexed { n, item ->
                    if (n > 0) append('\n')
                    append(if (block.ordered) "${n + 1}. " else "• ")
                    append(item)
                }
                is RichBlock.Quote -> append(block.content)
                RichBlock.Rule -> Unit
                is RichBlock.Table -> (listOf(block.header) + block.rows).forEachIndexed { n, row ->
                    if (n > 0) append('\n')
                    row.forEachIndexed { c, cell ->
                        if (c > 0) append(" · ")
                        append(cell)
                    }
                }
            }
        }
    }

    private fun AnnotatedString.Builder.append(nodes: List<RichInline>) {
        nodes.forEach { node ->
            when (node) {
                is RichInline.Text -> append(node.text)
                RichInline.LineBreak -> append('\n')
                is RichInline.Bold -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(node.children) }
                is RichInline.Italic -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(node.children) }
                is RichInline.Strike -> withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough)) { append(node.children) }
                is RichInline.Code -> withStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = codeBackground)) { append(node.text) }
                is RichInline.Link -> withLink(LinkAnnotation.Clickable(node.url, linkStyles) { handlers.openUrl(node.url) }) {
                    append(node.label)
                }
                is RichInline.Timestamp -> {
                    val jump = handlers.onTimestamp
                    if (jump == null) {
                        append(node.text)
                    } else {
                        withLink(LinkAnnotation.Clickable("t:${node.seconds}", tagStyles) { jump(node.seconds) }) { append(node.text) }
                    }
                }
                is RichInline.Hashtag -> withLink(LinkAnnotation.Clickable("#${node.tag}", tagStyles) { handlers.openTag(node.tag) }) {
                    append("#${node.tag}")
                }
                is RichInline.Mention -> withStyle(SpanStyle(color = linkColor, fontWeight = FontWeight.Medium)) { append("@${node.name}") }
            }
        }
    }
}

// ---------------------------------------------------------------- Parser (reine Logik, siehe RichTextParserTest)

/** Inline-Bausteine. */
sealed interface RichInline {
    data class Text(val text: String) : RichInline
    data class Bold(val children: List<RichInline>) : RichInline
    data class Italic(val children: List<RichInline>) : RichInline
    data class Strike(val children: List<RichInline>) : RichInline
    data class Code(val text: String) : RichInline
    data class Link(val label: String, val url: String) : RichInline
    data class Timestamp(val text: String, val seconds: Long) : RichInline

    /** Ohne „#“, in der Schreibweise des Textes (die Tag-Seite schreibt klein). */
    data class Hashtag(val tag: String) : RichInline
    data class Mention(val name: String) : RichInline
    data object LineBreak : RichInline
}

/** Block-Bausteine (nur Markdown). */
sealed interface RichBlock {
    data class Heading(val level: Int, val content: List<RichInline>) : RichBlock
    data class Paragraph(val content: List<RichInline>) : RichBlock
    data class CodeBlock(val code: String) : RichBlock
    data class ListBlock(val ordered: Boolean, val items: List<List<RichInline>>) : RichBlock
    data class Quote(val content: List<RichInline>) : RichBlock
    data object Rule : RichBlock
    data class Table(val header: List<List<RichInline>>, val rows: List<List<List<RichInline>>>) : RichBlock
}

/**
 * Feste Markdown-Teilmenge wie `apps/web/src/lib/markdown.ts` (CommonMark-nah, kein HTML): Überschriften `#`–`###`,
 * Absätze mit harten Zeilenumbrüchen, `**fett**`/`__fett__`, `*kursiv*`/`_kursiv_`, `~~durchgestrichen~~`, `` `Code` ``,
 * Codeblöcke, Listen (eine Ebene), Zitate, Trennlinien, Tabellen, `[Text](https://…)` und nackte http(s)-Adressen.
 * Danach dieselben Sonderfälle wie im Web: Zeitstempel, #Hashtags, @Erwähnungen.
 */
object RichTextParser {
    // Reihenfolge zählt (wie im Web): Code zuerst (schluckt alles bis zum nächsten Backtick), dann Links (schlucken
    // Doppelpunkte/#Fragmente, bevor sie als Zeitmarke oder Tag gelten), dann Auszeichnung, dann die Sonderfälle.
    private val MARKDOWN_RE = Regex(
        listOf(
            """(`+)([^`]+?)\1""", // 1,2 Code
            """\[([^\]]+)\]\(([^)\s]+)\)""", // 3,4 [Text](URL)
            """(https?://[^\s<]+)""", // 5 nackte URL
            """\*\*([^*]+)\*\*""", // 6 **fett**
            """__([^_]+)__""", // 7 __fett__
            """~~([^~]+)~~""", // 8 ~~durchgestrichen~~
            """(?<![\w*])\*([^*\n]+)\*(?![\w*])""", // 9 *kursiv*
            """(?<![\w_])_([^_\n]+)_(?![\w_])""", // 10 _kursiv_
            """(?<=^|\s)(\d{1,2}(?::\d{2}){1,2})(?=$|\s|[.,!?;)\]])""", // 11 Zeitstempel
            """(?<=^|\s)#([\p{L}\p{N}_]+)""", // 12 #hashtag
            """(?<=^|\s)@([^\s@:]{1,40})""", // 13 @Erwähnung
        ).joinToString("|"),
    )

    /** Kommentare und Chat: nur Links, Zeitstempel, Hashtags und Erwähnungen – „**“ bleibt dort, was es ist. */
    private val PLAIN_RE = Regex(
        listOf(
            """(https?://[^\s<]+)""", // 1
            """(?<=^|\s)(\d{1,2}(?::\d{2}){1,2})(?=$|\s|[.,!?;)\]])""", // 2
            """(?<=^|\s)#([\p{L}\p{N}_]+)""", // 3
            """(?<=^|\s)@([^\s@:]{1,40})""", // 4
        ).joinToString("|"),
    )

    /** Satzzeichen am Ende einer nackten URL gehören meist zum Satz („Schau: https://x.y/z.“). */
    private val URL_TRAIL = Regex("""[.,!?;:)\]}>"']+$""")
    private val MENTION_TRAIL = Regex("""[.,!?;:)\]}>"']+$""")

    private val FENCE = Regex("""^\s*```(\w*)\s*$""")
    private val FENCE_END = Regex("""^\s*```\s*$""")
    private val RULE = Regex("""^\s*([-*_])\1{2,}\s*$""")
    private val HEADING = Regex("""^\s{0,3}(#{1,3})\s+(.*)$""")
    private val TABLE_SEPARATOR = Regex("""^\s*\|?[\s:-]*-[\s:|-]*$""")
    private val QUOTE = Regex("""^\s*>\s?""")
    private val BULLET = Regex("""^\s*[-*+]\s+""")
    private val NUMBERED = Regex("""^\s*\d+[.)]\s+""")
    private val CONTINUATION = Regex("""^\s{2,}\S""")

    /**
     * „mm:ss“ oder „hh:mm:ss“ → Sekunden. null, wenn die Sekunden (bzw. bei drei Teilen auch die Minuten) ≥ 60 sind –
     * dann ist es keine echte Zeitmarke (z. B. „12:75“).
     */
    fun stampToSeconds(stamp: String): Long? {
        val parts = stamp.split(':').map { it.toLongOrNull() ?: return null }
        val (h, m, s) = when (parts.size) {
            3 -> Triple(parts[0], parts[1], parts[2])
            2 -> Triple(0L, parts[0], parts[1])
            else -> return null
        }
        if (s >= 60 || (parts.size == 3 && m >= 60)) return null
        return h * 3600 + m * 60 + s
    }

    /** Nur http(s) wird je ein Link. */
    fun isSafeUrl(url: String): Boolean = url.startsWith("http://", ignoreCase = true) || url.startsWith("https://", ignoreCase = true)

    /** Mehrzeiliger Inline-Text; einfache Zeilenumbrüche bleiben Umbrüche. */
    fun inline(text: String, markdown: Boolean): List<RichInline> {
        val out = mutableListOf<RichInline>()
        text.replace("\r\n", "\n").replace('\r', '\n').split('\n').forEachIndexed { i, line ->
            if (i > 0) out += RichInline.LineBreak
            out += if (markdown) inlineMarkdown(line) else inlinePlain(line)
        }
        return merge(out)
    }

    private fun inlineMarkdown(text: String): List<RichInline> {
        val out = mutableListOf<RichInline>()
        var last = 0
        for (m in MARKDOWN_RE.findAll(text)) {
            val start = m.range.first
            if (start > last) out += RichInline.Text(text.substring(last, start))
            val g = m.groups
            when {
                g[2] != null -> out += RichInline.Code(g[2]!!.value)
                g[3] != null && g[4] != null -> {
                    val url = g[4]!!.value
                    // Unsichere Ziele bleiben Klartext – der Linktext allein wäre irreführend.
                    out += if (isSafeUrl(url)) RichInline.Link(g[3]!!.value, url) else RichInline.Text(m.value)
                }
                g[5] != null -> out += nakedUrl(g[5]!!.value)
                g[6] != null -> out += RichInline.Bold(inlineMarkdown(g[6]!!.value))
                g[7] != null -> out += RichInline.Bold(inlineMarkdown(g[7]!!.value))
                g[8] != null -> out += RichInline.Strike(inlineMarkdown(g[8]!!.value))
                g[9] != null -> out += RichInline.Italic(inlineMarkdown(g[9]!!.value))
                g[10] != null -> out += RichInline.Italic(inlineMarkdown(g[10]!!.value))
                g[11] != null -> out += timestamp(g[11]!!.value)
                g[12] != null -> out += RichInline.Hashtag(g[12]!!.value)
                g[13] != null -> out += mention(g[13]!!.value)
            }
            last = m.range.last + 1
        }
        if (last < text.length) out += RichInline.Text(text.substring(last))
        return out
    }

    private fun inlinePlain(text: String): List<RichInline> {
        val out = mutableListOf<RichInline>()
        var last = 0
        for (m in PLAIN_RE.findAll(text)) {
            val start = m.range.first
            if (start > last) out += RichInline.Text(text.substring(last, start))
            val g = m.groups
            when {
                g[1] != null -> out += nakedUrl(g[1]!!.value)
                g[2] != null -> out += timestamp(g[2]!!.value)
                g[3] != null -> out += RichInline.Hashtag(g[3]!!.value)
                g[4] != null -> out += mention(g[4]!!.value)
            }
            last = m.range.last + 1
        }
        if (last < text.length) out += RichInline.Text(text.substring(last))
        return out
    }

    private fun nakedUrl(raw: String): List<RichInline> {
        val trail = URL_TRAIL.find(raw)?.value.orEmpty()
        // Eine schließende Klammer gehört zur URL, wenn sie eine öffnende darin schließt (Wikipedia-Links).
        val keepParen = trail.startsWith(")") && raw.count { it == '(' } >= raw.count { it == ')' }
        val cut = if (keepParen) trail.drop(1) else trail
        val url = raw.dropLast(cut.length)
        return listOfNotNull(RichInline.Link(url, url), cut.takeIf { it.isNotEmpty() }?.let { RichInline.Text(it) })
    }

    private fun timestamp(stamp: String): RichInline =
        stampToSeconds(stamp)?.let { RichInline.Timestamp(stamp, it) } ?: RichInline.Text(stamp)

    /** Nachgestellte Satzzeichen („@anna!“) gehören nicht zum Namen. */
    private fun mention(raw: String): List<RichInline> {
        val trail = MENTION_TRAIL.find(raw)?.value.orEmpty()
        val name = raw.dropLast(trail.length)
        if (name.isEmpty()) return listOf(RichInline.Text("@$raw"))
        return listOfNotNull(RichInline.Mention(name), trail.takeIf { it.isNotEmpty() }?.let { RichInline.Text(it) })
    }

    /** Benachbarte Textstücke zusammenlegen (kleinere Bäume, einfachere Tests). */
    private fun merge(nodes: List<RichInline>): List<RichInline> {
        val out = mutableListOf<RichInline>()
        for (n in nodes) {
            val prev = out.lastOrNull()
            if (n is RichInline.Text && prev is RichInline.Text) out[out.lastIndex] = RichInline.Text(prev.text + n.text)
            else if (n !is RichInline.Text || n.text.isNotEmpty()) out += n
        }
        return out
    }

    /** Markdown-Text in Blöcke zerlegen. */
    fun blocks(text: String): List<RichBlock> {
        val lines = text.replace("\r\n", "\n").replace('\r', '\n').split('\n')
        val out = mutableListOf<RichBlock>()
        var i = 0

        fun takeWhile(test: (String) -> Boolean): List<String> {
            val taken = mutableListOf<String>()
            while (i < lines.size && test(lines[i])) taken += lines[i++]
            return taken
        }

        fun isBlockStart(l: String) = l.isBlank() || l.trimStart().startsWith("```") || HEADING.matches(l) ||
            QUOTE.containsMatchIn(l) || BULLET.containsMatchIn(l) || NUMBERED.containsMatchIn(l) || RULE.matches(l)

        while (i < lines.size) {
            val line = lines[i]
            when {
                line.isBlank() -> i++
                FENCE.matches(line) -> {
                    i++
                    val body = takeWhile { !FENCE_END.matches(it) }
                    if (i < lines.size) i++ // schließende Zeile
                    out += RichBlock.CodeBlock(body.joinToString("\n"))
                }
                RULE.matches(line) -> {
                    out += RichBlock.Rule
                    i++
                }
                HEADING.matches(line) -> {
                    val m = HEADING.matchEntire(line)!!
                    out += RichBlock.Heading(m.groupValues[1].length, inline(m.groupValues[2], markdown = true))
                    i++
                }
                '|' in line && i + 1 < lines.size && TABLE_SEPARATOR.matches(lines[i + 1]) -> {
                    val rows = takeWhile { '|' in it && it.isNotBlank() }
                    out += table(rows)
                }
                QUOTE.containsMatchIn(line) -> {
                    val body = takeWhile { QUOTE.containsMatchIn(it) }.map { it.replaceFirst(QUOTE, "") }
                    out += RichBlock.Quote(inline(body.joinToString("\n"), markdown = true))
                }
                BULLET.containsMatchIn(line) || NUMBERED.containsMatchIn(line) -> {
                    val ordered = NUMBERED.containsMatchIn(line) && !BULLET.containsMatchIn(line)
                    val marker = if (ordered) NUMBERED else BULLET
                    val raw = takeWhile { marker.containsMatchIn(it) || CONTINUATION.containsMatchIn(it) }
                    val items = mutableListOf<String>()
                    raw.forEach { l ->
                        if (marker.containsMatchIn(l)) items += l.replaceFirst(marker, "")
                        else if (items.isNotEmpty()) items[items.lastIndex] = items.last() + " " + l.trim()
                    }
                    out += RichBlock.ListBlock(ordered, items.map { inline(it, markdown = true) })
                }
                else -> {
                    val body = mutableListOf(lines[i++])
                    body += takeWhile { !isBlockStart(it) }
                    out += RichBlock.Paragraph(inline(body.joinToString("\n"), markdown = true))
                }
            }
        }
        return out
    }

    private fun table(rows: List<String>): RichBlock {
        fun cells(line: String) = line.trim().removePrefix("|").removeSuffix("|").split('|').map { inline(it.trim(), markdown = true) }
        val header = cells(rows.first())
        // Zeile 2 ist die Trennzeile (---|---).
        val body = rows.drop(2).map { row ->
            val c = cells(row)
            // Gleich viele Zellen wie der Kopf: fehlende leer, überzählige weg.
            List(header.size) { idx -> c.getOrElse(idx) { emptyList() } }
        }
        return RichBlock.Table(header, body)
    }
}
