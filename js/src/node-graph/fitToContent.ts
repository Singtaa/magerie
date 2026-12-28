// Fit-to-content sizing for text editor nodes.
//
// Computes the node size that shows ALL code with no internal scrolling and
// no soft wrapping. Mirrors the CodeNode / CodeEditor layout exactly:
//
// - line height: CodeEditor's default is an explicit fontSize * 1.5, so the
//   vertical math is platform-exact (no font-metric guessing)
// - editor padding: 8 horizontal / 6 vertical (CodeNode's editor style)
// - line-number gutter: digitWidth * max(2, digits) + 16, the formula in
//   TextInputElement.cpp's layout
// - longest line width via magerie.measureText - the same ITextEngine
//   measure the editor itself lays out with, so the editor cannot disagree
//   and wrap. The code font is monospace, so the longest-by-character line
//   is the widest.

import { MAX_NODE_WIDTH, MAX_NODE_HEIGHT } from "./types"
import { MONOSPACE_FONT_FAMILY } from "../theme"
import { getCodeSource } from "../nodes"

/** CodeNode's editor style (CodeNode.tsx). */
const EDITOR_PADDING_H = 8
const EDITOR_PADDING_V = 6
/** TextInputElement.cpp gutter: digit advances + 16 left/right padding. */
const GUTTER_PADDING = 16
/** Node border at its widest (selected state). */
const NODE_BORDER = 2
/** Breathing room against subpixel rounding on either axis. */
const FIT_MARGIN = 4

export interface FitSize {
    width: number
    height: number
}

interface MeasureTextFn {
    (text: string, style?: { fontFamily?: string; fontSize?: number }): { width: number; height: number } | null
}

function nativeMeasureText(): MeasureTextFn | null {
    const m = (globalThis as { magerie?: { measureText?: MeasureTextFn } }).magerie
    return typeof m?.measureText === "function" ? m.measureText.bind(m) : null
}

/** Size a code node (javascript / plot / sl) to fully show `code`.
 *  Returns null when the native measure binding is unavailable. */
export function calculateCodeNodeFitSize(
    code: string,
    codeFontSize: number,
    minSize: FitSize,
): FitSize | null {
    const measure = nativeMeasureText()
    if (!measure) return null

    const lines = code.split("\n")
    let longest = ""
    for (const line of lines) {
        if (line.length > longest.length) longest = line
    }

    const style = { fontFamily: MONOSPACE_FONT_FAMILY, fontSize: codeFontSize }
    const digit = measure("0", style)
    if (!digit) return null
    const longestWidth = longest.length > 0 ? (measure(longest, style)?.width ?? 0) : 0

    // Same digit math as the native gutter (minimum 2 digits).
    let digits = 1
    let n = lines.length
    while (n >= 10) {
        digits++
        n = Math.floor(n / 10)
    }
    digits = Math.max(digits, 2)
    const gutter = digit.width * digits + GUTTER_PADDING

    const lineHeight = codeFontSize * 1.5
    const width = Math.ceil(longestWidth + gutter + EDITOR_PADDING_H * 2 + NODE_BORDER * 2 + FIT_MARGIN)
    const height = Math.ceil(lines.length * lineHeight + EDITOR_PADDING_V * 2 + NODE_BORDER * 2 + FIT_MARGIN)

    return {
        width: Math.min(MAX_NODE_WIDTH, Math.max(minSize.width, width)),
        height: Math.min(MAX_NODE_HEIGHT, Math.max(minSize.height, height)),
    }
}

/** Size a text node to fully show `text` with no internal scrolling.
 *  Same arithmetic as calculateCodeNodeFitSize but no gutter
 *  (TextNode uses CodeEditor with showLineNumbers=false).
 *  Returns null when the native measure binding is unavailable. */
export function calculateTextNodeFitSize(
    text: string,
    codeFontSize: number,
    minSize: FitSize,
): FitSize | null {
    const measure = nativeMeasureText()
    if (!measure) return null

    const lines = text.split("\n")
    let longest = ""
    for (const line of lines) {
        if (line.length > longest.length) longest = line
    }

    const style = { fontFamily: MONOSPACE_FONT_FAMILY, fontSize: codeFontSize }
    const longestWidth = longest.length > 0 ? (measure(longest, style)?.width ?? 0) : 0
    const lineHeight = codeFontSize * 1.5

    const width = Math.ceil(longestWidth + EDITOR_PADDING_H * 2 + NODE_BORDER * 2 + FIT_MARGIN)
    const height = Math.ceil(lines.length * lineHeight + EDITOR_PADDING_V * 2 + NODE_BORDER * 2 + FIT_MARGIN)

    return {
        width: Math.min(MAX_NODE_WIDTH, Math.max(minSize.width, width)),
        height: Math.min(MAX_NODE_HEIGHT, Math.max(minSize.height, height)),
    }
}

/** Node types the fit shortcut sizes by code content: the code-source nodes
 *  (capabilities.codeSource), read from the registry. */
export const CODE_FIT_NODE_TYPES: { has(type: string): boolean } = {
    has: type => getCodeSource(type) !== undefined,
}

/** Node types the fit shortcut sizes by text content (no gutter). */
export const TEXT_FIT_NODE_TYPES: ReadonlySet<string> = new Set(["text"])
