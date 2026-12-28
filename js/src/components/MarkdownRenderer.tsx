// Headings, paragraphs, bold, italic, inline code, code blocks, lists,
// blockquotes, rules and links.

import React from "react"
import { View, Text } from "./index"
import { useColors } from "../theme"

interface MarkdownBlock {
    type: "heading" | "paragraph" | "codeBlock" | "bulletList" | "orderedList" | "blockquote" | "hr"
    level?: number          // 1-6
    language?: string
    items?: string[]
    text?: string
}

interface InlineSpan {
    type: "text" | "bold" | "italic" | "boldItalic" | "code" | "link"
    text: string
    href?: string
}

function parseBlocks(markdown: string): MarkdownBlock[] {
    const lines = markdown.split("\n")
    const blocks: MarkdownBlock[] = []
    let i = 0

    while (i < lines.length) {
        const line = lines[i]

        if (line.trim() === "") {
            i++
            continue
        }

        if (line.trimStart().startsWith("```")) {
            const language = line.trim().slice(3).trim()
            const codeLines: string[] = []
            i++
            while (i < lines.length && !lines[i].trimStart().startsWith("```")) {
                codeLines.push(lines[i])
                i++
            }
            i++ // closing ```
            blocks.push({ type: "codeBlock", text: codeLines.join("\n"), language })
            continue
        }

        const headingMatch = line.match(/^(#{1,6})\s+(.+)$/)
        if (headingMatch) {
            blocks.push({ type: "heading", level: headingMatch[1].length, text: headingMatch[2] })
            i++
            continue
        }

        if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line.trim())) {
            blocks.push({ type: "hr" })
            i++
            continue
        }

        if (line.trimStart().startsWith("> ")) {
            const quoteLines: string[] = []
            while (i < lines.length && lines[i].trimStart().startsWith("> ")) {
                quoteLines.push(lines[i].trimStart().slice(2))
                i++
            }
            blocks.push({ type: "blockquote", text: quoteLines.join(" ") })
            continue
        }

        if (/^\s*[-*+]\s+/.test(line)) {
            const items: string[] = []
            while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
                items.push(lines[i].replace(/^\s*[-*+]\s+/, ""))
                i++
            }
            blocks.push({ type: "bulletList", items })
            continue
        }

        if (/^\s*\d+\.\s+/.test(line)) {
            const items: string[] = []
            while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
                items.push(lines[i].replace(/^\s*\d+\.\s+/, ""))
                i++
            }
            blocks.push({ type: "orderedList", items })
            continue
        }

        const paraLines: string[] = []
        while (i < lines.length && lines[i].trim() !== "" &&
            !lines[i].trimStart().startsWith("```") &&
            !lines[i].match(/^#{1,6}\s+/) &&
            !/^(-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i].trim()) &&
            !lines[i].trimStart().startsWith("> ") &&
            !/^\s*[-*+]\s+/.test(lines[i]) &&
            !/^\s*\d+\.\s+/.test(lines[i])
        ) {
            paraLines.push(lines[i])
            i++
        }
        if (paraLines.length > 0) {
            blocks.push({ type: "paragraph", text: paraLines.join(" ") })
        }
    }

    return blocks
}

function parseInline(text: string): InlineSpan[] {
    const spans: InlineSpan[] = []
    // Match: ***bold italic***, **bold**, *italic*, `code`, [text](url)
    const regex = /(\*{3}(.+?)\*{3}|\*{2}(.+?)\*{2}|\*(.+?)\*|`([^`]+)`|\[([^\]]+)\]\(([^)]+)\))/g
    let lastIndex = 0
    let match

    while ((match = regex.exec(text)) !== null) {
        if (match.index > lastIndex) {
            spans.push({ type: "text", text: text.slice(lastIndex, match.index) })
        }

        if (match[2]) {
            spans.push({ type: "boldItalic", text: match[2] })
        } else if (match[3]) {
            spans.push({ type: "bold", text: match[3] })
        } else if (match[4]) {
            spans.push({ type: "italic", text: match[4] })
        } else if (match[5]) {
            spans.push({ type: "code", text: match[5] })
        } else if (match[6] && match[7]) {
            spans.push({ type: "link", text: match[6], href: match[7] })
        }

        lastIndex = match.index + match[0].length
    }

    if (lastIndex < text.length) {
        spans.push({ type: "text", text: text.slice(lastIndex) })
    }

    return spans.length === 0 ? [{ type: "text", text }] : spans
}

function InlineText({ text, fontSize, lineHeight }: { text: string; fontSize?: number; lineHeight?: number }) {
    const colors = useColors()
    const spans = parseInline(text)
    const outerStyle = { color: colors.text, fontSize, lineHeight, textBoxTrim: "none" as const }

    // One plain span renders as a bare string: the segments path measures
    // through a different attributed-string route that drifts the line height
    // a few pixels even for one run.
    if (spans.length === 1 && spans[0].type === "text") {
        return <Text style={outerStyle}>{spans[0].text}</Text>
    }

    // Plain pieces stay raw strings so they add no per-segment fontSize;
    // styled pieces are <Text> so they do emit their segment styles.
    const children: React.ReactNode[] = []
    spans.forEach((span, i) => {
        switch (span.type) {
            case "bold":
                children.push(<Text key={i} style={{ fontWeight: "bold", textBoxTrim: "none" }}>{span.text}</Text>)
                break
            case "italic":
                children.push(<Text key={i} style={{ fontStyle: "italic", textBoxTrim: "none" }}>{span.text}</Text>)
                break
            case "boldItalic":
                children.push(<Text key={i} style={{ fontWeight: "bold", fontStyle: "italic", textBoxTrim: "none" }}>{span.text}</Text>)
                break
            case "code":
                children.push(
                    <Text key={i} style={{
                        fontFamily: "monospace",
                        fontSize: (fontSize ?? 13) - 1,
                        color: colors.textSecondary,
                        textBoxTrim: "none",
                    }}>
                        {span.text}
                    </Text>
                )
                break
            case "link":
                children.push(
                    <Text key={i} style={{
                        color: colors.accent,
                        textDecorationLine: "underline",
                        textBoxTrim: "none",
                    }}>
                        {span.text}
                    </Text>
                )
                break
            default:
                children.push(span.text)
                break
        }
    })
    return <Text style={outerStyle}>{children}</Text>
}

const HEADING_SIZES: Record<number, { fontSize: number; fontWeight: "bold" | "semibold" }> = {
    1: { fontSize: 22, fontWeight: "bold" },
    2: { fontSize: 18, fontWeight: "bold" },
    3: { fontSize: 15, fontWeight: "semibold" },
    4: { fontSize: 13, fontWeight: "semibold" },
    5: { fontSize: 12, fontWeight: "semibold" },
    6: { fontSize: 11, fontWeight: "semibold" },
}

export interface MarkdownRendererProps {
    markdown: string
    /** Default 13; headings scale with it. */
    fontSize?: number
    /** Default round(fontSize * 4 / 3). Pass one when the container pins a row
     *  height (chat, dense panels). */
    lineHeight?: number
    testID?: string
}

export function MarkdownRenderer({ markdown, fontSize: baseFontSize = 13, lineHeight, testID }: MarkdownRendererProps) {
    const colors = useColors()
    const blocks = parseBlocks(markdown)
    const scale = baseFontSize / 13
    const codeFontSize = Math.round(baseFontSize - 2)
    // One lineHeight on every body block keeps wrapped and single lines on one
    // rhythm. 4/3 clears the point where CoreText's framesetter stops inflating
    // ascent; below it the glyph top-anchors and the bullet dot misses the text
    // centre by ~3px. Headings rarely wrap, so they run tighter.
    const bodyLineHeight = lineHeight ?? Math.round((baseFontSize * 4) / 3)

    return (
        <View testID={testID} style={{ gap: Math.round(8 * scale) }}>
            {blocks.map((block, i) => {
                switch (block.type) {
                    case "heading": {
                        const style = HEADING_SIZES[block.level ?? 1] ?? HEADING_SIZES[1]
                        const headingSize = Math.round(style.fontSize * scale)
                        return (
                            <View key={i} style={{ marginTop: i > 0 ? 4 : 0 }}>
                                <InlineText text={block.text ?? ""} fontSize={headingSize} lineHeight={Math.round(headingSize * 1.25)} />
                            </View>
                        )
                    }

                    case "paragraph":
                        return (
                            <View key={i}>
                                <InlineText text={block.text ?? ""} fontSize={baseFontSize} lineHeight={bodyLineHeight} />
                            </View>
                        )

                    case "codeBlock":
                        return (
                            <View key={i} style={{
                                backgroundColor: colors.backgroundTertiary,
                                borderRadius: 4,
                                padding: 8,
                            }}>
                                <Text style={{
                                    fontFamily: "monospace",
                                    fontSize: codeFontSize,
                                    color: colors.textSecondary,
                                    lineHeight: Math.round(codeFontSize * 1.45),
                                }}>
                                    {block.text ?? ""}
                                </Text>
                            </View>
                        )

                    case "bulletList": {
                        // A drawn dot, not "•", which sits high in its line box. The cap centre
                        // sits at lineHeight/2 from the text box top for any font, so the dot
                        // centres there, measured from y=0 (alignItems: flex-start).
                        const dotSize = Math.max(4, Math.round(baseFontSize * 0.32))
                        const dotMarginTop = Math.round(bodyLineHeight / 2 - dotSize / 2)
                        return (
                            <View key={i} style={{ gap: 4, paddingLeft: 12 }}>
                                {(block.items ?? []).map((item, j) => (
                                    <View key={j} style={{ flexDirection: "row", gap: 8, alignItems: "flex-start" }}>
                                        <View style={{
                                            width: dotSize,
                                            height: dotSize,
                                            borderRadius: Math.round(dotSize / 2),
                                            backgroundColor: colors.textMuted,
                                            marginTop: dotMarginTop,
                                        }} />
                                        <View style={{ flex: 1, minWidth: 0 }}>
                                            <InlineText text={item} fontSize={baseFontSize} lineHeight={bodyLineHeight} />
                                        </View>
                                    </View>
                                ))}
                            </View>
                        )
                    }

                    case "orderedList":
                        return (
                            <View key={i} style={{ gap: 4, paddingLeft: 12 }}>
                                {(block.items ?? []).map((item, j) => (
                                    <View key={j} style={{ flexDirection: "row", gap: 6, alignItems: "flex-start" }}>
                                        <Text style={{ color: colors.textMuted, fontSize: baseFontSize, lineHeight: bodyLineHeight, textBoxTrim: "none", width: Math.round(16 * scale) }}>{`${j + 1}.`}</Text>
                                        <View style={{ flex: 1, minWidth: 0 }}>
                                            <InlineText text={item} fontSize={baseFontSize} lineHeight={bodyLineHeight} />
                                        </View>
                                    </View>
                                ))}
                            </View>
                        )

                    case "blockquote":
                        return (
                            <View key={i} style={{ flexDirection: "row" }}>
                                <View style={{
                                    width: 4,
                                    backgroundColor: colors.textMuted,
                                    borderRadius: 2,
                                    marginRight: 12,
                                }} />
                                <View style={{ flex: 1, minWidth: 0, paddingVertical: 2 }}>
                                    <InlineText text={block.text ?? ""} fontSize={baseFontSize} lineHeight={bodyLineHeight} />
                                </View>
                            </View>
                        )

                    case "hr":
                        return (
                            <View key={i} style={{
                                height: 1,
                                backgroundColor: colors.border,
                                marginVertical: 4,
                            }} />
                        )

                    default:
                        return null
                }
            })}
        </View>
    )
}
