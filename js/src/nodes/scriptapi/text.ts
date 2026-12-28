// magerie.text: canvas2d draws whole strings, so per-char / per-word
// animation means measuring and placing each unit yourself. layout() does it
// with the ctx's CURRENT font and returns slots for anim.stagger or
// anim.cueAt (slot indices match anim.spreadCues' word indices by
// construction).
//
// Multi-line: "\n" always breaks; `maxWidth` wraps at WORD boundaries in both
// modes (an over-wide word keeps its own line). Alignment is per line; `y` is
// the FIRST line's baseline, each further line steps by `lineHeight`. Slot
// `index` is contiguous across the block; `line` addresses lines. Wrapping
// collapses inter-word whitespace; without maxWidth, char mode keeps every
// character.
//
// Deterministic for a fixed font (the engine's text measurer, same on both
// canvas2d paths), so bake == Play. Per-char widths ignore kerning (each unit
// is measured alone); `letterSpacing` tunes the rhythm.

import type { ScriptText, TextSlot, TextMeasurer } from "./types"

interface Unit {
    text: string
    width: number
    isGap: boolean
}

/** One line. In char mode whitespace advances the cursor but makes NO slot,
 *  so slot indices stay contiguous for stagger timing. */
function buildUnits(ctx: TextMeasurer, text: string, by: "char" | "word", wordSpacing: number): Unit[] {
    const units: Unit[] = []
    if (by === "word") {
        const words = text.split(/\s+/).filter(w => w.length > 0)
        const gapWidth = ctx.measureText(" ").width + wordSpacing
        words.forEach((w, i) => {
            units.push({ text: w, width: ctx.measureText(w).width, isGap: false })
            if (i < words.length - 1) units.push({ text: " ", width: gapWidth, isGap: true })
        })
    } else {
        for (const ch of Array.from(text)) {
            const isGap = /\s/.test(ch)
            units.push({ text: ch, width: ctx.measureText(ch).width, isGap })
        }
    }
    return units
}

/** Same arithmetic as the emit walk, so wrapping and alignment never
 *  disagree with final positions. */
function lineWidth(units: Unit[], letterSpacing: number): number {
    return units.reduce((sum, u) => sum + u.width, 0) + Math.max(0, units.length - 1) * letterSpacing
}

/** Greedy word wrap, measured through buildUnits so both modes wrap where
 *  they really break. */
function wrapParagraph(
    ctx: TextMeasurer,
    paragraph: string,
    maxWidth: number,
    by: "char" | "word",
    letterSpacing: number,
    wordSpacing: number,
): string[] {
    const words = paragraph.split(/\s+/).filter(w => w.length > 0)
    if (words.length === 0) return [paragraph.length > 0 ? "" : paragraph]
    const lines: string[] = []
    let current = ""
    for (const word of words) {
        const candidate = current.length > 0 ? `${current} ${word}` : word
        const width = lineWidth(buildUnits(ctx, candidate, by, wordSpacing), letterSpacing)
        if (width > maxWidth && current.length > 0) {
            lines.push(current)
            current = word
        } else {
            current = candidate
        }
    }
    if (current.length > 0) lines.push(current)
    return lines
}

/** 1.25x the pixel size parsed from ctx.font ("bold 64px sans-serif",
 *  "italic 32px/1.5 serif"). */
function deriveLineHeight(ctx: TextMeasurer): number {
    const font = ctx.font
    const match = typeof font === "string" ? font.match(/(\d+(?:\.\d+)?)px/) : null
    if (!match) {
        throw new Error("magerie.text.layout: multiple lines need an explicit lineHeight (could not parse a px size from ctx.font)")
    }
    return parseFloat(match[1]) * 1.25
}

export const scriptText: ScriptText = {
    layout(ctx: TextMeasurer, text: string, opts): TextSlot[] {
        const by = opts.by ?? "char"
        const align = opts.align ?? "left"
        const letterSpacing = opts.letterSpacing ?? 0
        const wordSpacing = opts.wordSpacing ?? 0

        // An empty paragraph keeps its line (advances y) but emits nothing.
        const paragraphs = text.split("\n")
        const lines = opts.maxWidth !== undefined && opts.maxWidth > 0
            ? paragraphs.flatMap(p => wrapParagraph(ctx, p, opts.maxWidth!, by, letterSpacing, wordSpacing))
            : paragraphs

        const lineHeight = opts.lineHeight ?? (lines.length > 1 ? deriveLineHeight(ctx) : 0)

        const slots: TextSlot[] = []
        lines.forEach((lineText, lineIndex) => {
            const units = buildUnits(ctx, lineText, by, wordSpacing)
            if (units.length === 0) return

            const total = lineWidth(units, letterSpacing)
            const y = opts.y + lineIndex * lineHeight
            let cursor = align === "center" ? opts.x - total / 2
                : align === "right" ? opts.x - total
                : opts.x

            for (const unit of units) {
                if (!unit.isGap) {
                    slots.push({ text: unit.text, x: cursor, y, width: unit.width, index: slots.length, line: lineIndex })
                }
                cursor += unit.width + letterSpacing
            }
        })
        return slots
    },
}
