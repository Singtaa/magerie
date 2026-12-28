// CodeEditor — code editing component with syntax highlighting and JS-driven model.
//
// Uses the editor module (useEditorModel) for text editing logic.
// The native TextInput runs in "renderer mode": it displays text, cursor,
// and selection, but all editing is handled in JavaScript.
//
// Supports optional autocomplete via a CompletionProvider prop.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { TextInput, type TextInputStyle } from "../components"
import { useEditorModel } from "./useEditorModel"
import { AutocompletePopup, isAutocompleteKey } from "./AutocompletePopup"
import type { CompletionProvider, CompletionItem } from "./completions"
import { createCodeTokenizer, createMarkdownTokenizer, getLanguage } from "../tokenizers"
import type { Tokenizer } from "../tokenizers"
import { MONOSPACE_FONT_FAMILY } from "../theme"
import { hexToRgb } from "../utils"

// Types

export interface CodeEditorProps {
    /** Controlled text value */
    value: string
    /** Called on every text change (interim = during typing) */
    onChangeText: (text: string) => void
    /** Called when editor loses focus (commit change) */
    onBlur?: () => void
    /** Syntax language: "plain", "javascript", "sl", "python", "json", "markdown" */
    language?: string
    /** Show line numbers in gutter */
    showLineNumbers?: boolean
    /** Font size (default: 12) */
    fontSize?: number
    /** Font family. Defaults to the platform monospace stack (SFMono/Menlo on
     *  Mac, Cascadia/Consolas on Windows). */
    fontFamily?: string
    /**
     * Line height in points. Omit for the comfortable code-editor default
     * (fontSize × 1.5). Pass 0 for the font's natural metrics (tight).
     */
    lineHeight?: number
    /** Text color */
    color?: string
    /** Background color */
    backgroundColor?: string
    /** testID for the native element */
    testID?: string
    /** Additional style props */
    style?: TextInputStyle
    /** Completion provider for autocomplete (omit to disable) */
    completionProvider?: CompletionProvider
    /** Called when completions change — set state in parent, render via completionOverlay */
    onCompletionsChange?: (overlay: React.ReactElement | null) => void
    /** Underlined spans (an error's place), for the text they were computed
     *  on. Shown only while the editor's text is exactly `marks.text`, so a
     *  mark never lands on the wrong characters while you type. */
    marks?: CodeEditorMarks
    /** Put the caret at `offset` (UTF-16) and focus the editor, once per new
     *  `seq`: a jump to an error from outside the editor. */
    caretRequest?: { offset: number; seq: number }
}

// Tokenizer cache

const tokenizerCache = new Map<string, Tokenizer>()

function getTokenizer(language: string): Tokenizer | null {
    if (language === "plain") return null

    const cached = tokenizerCache.get(language)
    if (cached) return cached

    let tok: Tokenizer | null = null
    if (language === "markdown") {
        tok = createMarkdownTokenizer()
    } else {
        const langDef = getLanguage(language)
        if (langDef) tok = createCodeTokenizer(langDef)
    }

    if (tok) tokenizerCache.set(language, tok)
    return tok
}

// Hex color to {r, g, b} (0-1 range)

/** A token colour; anything that is not a "#" colour stays white. */
function tokenColorToRgb(hex: string): { r: number; g: number; b: number } {
    if (!hex || hex[0] !== "#") return { r: 1, g: 1, b: 1 }
    return hexToRgb(hex)
}

// Tokenize text into style ranges

function tokenizeToRanges(
    text: string,
    tokenizer: Tokenizer,
    defaultColor: string,
): TextStyleRange[] {
    const ranges: TextStyleRange[] = []
    const lines = text.split("\n")
    let state = tokenizer.initialState()
    let byteOffset = 0

    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
        const line = lines[lineIdx]
        const { result, state: nextState } = tokenizer.tokenizeLine(line, state, lineIdx)
        state = nextState

        for (const token of result.tokens) {
            let tokenBytes = 0
            for (let ci = 0; ci < token.text.length; ci++) {
                const code = token.text.charCodeAt(ci)
                if (code < 0x80) tokenBytes += 1
                else if (code < 0x800) tokenBytes += 2
                else if (code >= 0xD800 && code <= 0xDBFF) { tokenBytes += 4; ci++ }
                else tokenBytes += 3
            }
            if (token.color && token.color !== defaultColor) {
                const range: TextStyleRange = {
                    start: byteOffset,
                    end: byteOffset + tokenBytes,
                    color: tokenColorToRgb(token.color),
                }
                if (token.fontWeight === "bold") {
                    range.fontWeight = 700
                }
                ranges.push(range)
            }
            byteOffset += tokenBytes
        }

        if (lineIdx < lines.length - 1) {
            byteOffset += 1
        }
    }

    return ranges
}

/** UTF-8 byte offset of UTF-16 offset `index` in `text`. */
function byteOffset(text: string, index: number): number {
    let bytes = 0
    for (let i = 0; i < index && i < text.length; i++) {
        const code = text.charCodeAt(i)
        if (code < 0x80) bytes += 1
        else if (code < 0x800) bytes += 2
        else if (code >= 0xD800 && code <= 0xDBFF) { bytes += 4; i++ }
        else bytes += 3
    }
    return bytes
}

/**
 * Lay underlined marks over token ranges. Native ranges must stay sorted and
 * non-overlapping, so a token a mark covers part of is split, and default-
 * coloured text inside a mark gets a range of its own to carry the line.
 * Exported for tests.
 */
export function withMarks(ranges: TextStyleRange[], text: string, marks: CodeEditorMarks["ranges"], defaultColor: string): TextStyleRange[] {
    if (marks.length === 0) return ranges
    const spans = marks
        .map(m => ({ start: byteOffset(text, m.start), end: byteOffset(text, m.end), color: { ...tokenColorToRgb(m.color), a: 1 } }))
        .filter(m => m.end > m.start)
        .sort((a, b) => a.start - b.start)
    if (spans.length === 0) return ranges
    const plain = tokenColorToRgb(defaultColor)
    // Cover the text: token ranges, and the gaps between them as plain runs.
    const cover: Array<TextStyleRange & { gap?: boolean }> = []
    let pos = 0
    for (const r of ranges) {
        if (r.start > pos) cover.push({ start: pos, end: r.start, color: plain, gap: true })
        cover.push(r)
        pos = r.end
    }
    const last = spans[spans.length - 1].end
    if (last > pos) cover.push({ start: pos, end: last, color: plain, gap: true })
    const out: TextStyleRange[] = []
    for (const seg of cover) {
        const cuts = new Set<number>([seg.start, seg.end])
        for (const m of spans) {
            if (m.start > seg.start && m.start < seg.end) cuts.add(m.start)
            if (m.end > seg.start && m.end < seg.end) cuts.add(m.end)
        }
        const points = [...cuts].sort((a, b) => a - b)
        for (let i = 0; i + 1 < points.length; i++) {
            const a = points[i]
            const b = points[i + 1]
            const mark = spans.find(m => m.start <= a && b <= m.end)
            if (seg.gap && !mark) continue
            const piece: TextStyleRange = { start: a, end: b, color: seg.color }
            if (seg.fontWeight !== undefined) piece.fontWeight = seg.fontWeight
            if (mark) piece.underline = mark.color
            out.push(piece)
        }
    }
    return out
}

// Native element access

import type { TextInputElement, TextStyleRange } from "../magerie"
import type { CodeEditorMarks } from "./types"

function findNativeElement(testID: string): TextInputElement | undefined {
    const g = globalThis as { magerie?: { findElementByTestId?: (id: string) => TextInputElement | undefined } }
    return g.magerie?.findElementByTestId?.(testID) as TextInputElement | undefined
}

// CodeEditor Component

export function CodeEditor({
    value,
    onChangeText,
    onBlur,
    language = "plain",
    showLineNumbers = false,
    fontSize = 12,
    fontFamily = MONOSPACE_FONT_FAMILY,
    lineHeight,
    color,
    backgroundColor,
    testID,
    style,
    completionProvider,
    onCompletionsChange,
    marks,
    caretRequest,
}: CodeEditorProps) {
    const tokenizer = useMemo(() => getTokenizer(language), [language])
    const tid = testID ?? ""

    // Keep the latest text color in a ref so the imperative tokenize path
    // below doesn't need to be rebuilt when the color prop changes.
    const colorRef = useRef(color)
    colorRef.current = color

    // Push fresh styleRanges to the native element. Called on every keystroke
    // AND from the declarative path below — callers above only trigger a
    // React re-render (which rebuilds styleRanges via useMemo) on committed
    // state changes, so during typing the native element would otherwise
    // have new text but stale ranges (tokens visually splitting / recolored
    // at wrong offsets).
    // The marks in force, and the text last pushed: a new set of marks is
    // laid over the editor's live text, never over a stale `value`.
    const marksRef = useRef(marks)
    marksRef.current = marks
    const liveTextRef = useRef(value)

    const pushStyleRanges = useCallback((text: string) => {
        liveTextRef.current = text
        const m = marksRef.current
        const marked = m !== undefined && m.text === text && m.ranges.length > 0
        if (!tokenizer && !marked) return
        const el = findNativeElement(tid)
        if (!el) return
        const defaultColor = colorRef.current ?? "#ffffff"
        const ranges = tokenizer ? tokenizeToRanges(text, tokenizer, defaultColor) : []
        el.setStyleRanges(marked ? withMarks(ranges, text, m.ranges, defaultColor) : ranges)
    }, [tokenizer, tid])

    // Wrap the parent's onChangeText so the native styleRanges stay in sync
    // with the text on every keystroke.
    const handleChangeText = useCallback((text: string) => {
        pushStyleRanges(text)
        onChangeText(text)
    }, [pushStyleRanges, onChangeText])

    // JS-driven editor model (owns cursor, selection, undo/redo, keyboard)
    const editor = useEditorModel({
        value,
        onChangeText: handleChangeText,
        testID: tid,
        editable: true,
        tabSize: 4,
        onBlur,
    })

    // Autocomplete state

    const [completions, setCompletions] = useState<CompletionItem[]>([])
    const [completionAnchor, setCompletionAnchor] = useState({ x: 0, y: 0, height: 0 })
    const [selectedIndex, setSelectedIndex] = useState(0)
    const showingCompletions = completions.length > 0

    const dismissCompletions = useCallback(() => {
        setCompletions([])
        setSelectedIndex(0)
    }, [])

    const updateCompletions = useCallback(() => {
        if (!completionProvider) return

        const ctx = editor.model.getCursorContext()
        const result = completionProvider.getCompletions(ctx, editor.model.getText())

        // Handle both sync and async providers
        const applyItems = (items: CompletionItem[]) => {
            if (items.length > 0 && ctx.wordAtCursor.length > 0) {
                const el = findNativeElement(tid)
                if (el) {
                    const pos = el.getCursorScreenRect()
                    setCompletionAnchor(pos)
                }
                setCompletions(items)
                setSelectedIndex(0)
            } else {
                dismissCompletions()
            }
        }

        if (result instanceof Promise) {
            result.then(applyItems)
        } else {
            applyItems(result)
        }
    }, [completionProvider, editor.model, tid, dismissCompletions])

    const acceptCompletion = useCallback((item: CompletionItem) => {
        const ctx = editor.model.getCursorContext()
        const insertText = item.insertText ?? item.label
        editor.model.setSelection(ctx.wordStart, ctx.offset)
        editor.model.insert(insertText)

        // Push to native
        const el = findNativeElement(tid)
        if (el) {
            el.setText(editor.model.getText())
            el.setCursorPosition(editor.model.getCursor())
            el.setSelection(editor.model.getCursor(), editor.model.getCursor())
        }

        dismissCompletions()
        onChangeText(editor.model.getText())
    }, [editor.model, tid, dismissCompletions, onChangeText])

    // Refs for stable access in callbacks
    const completionsRef = useRef(completions)
    completionsRef.current = completions
    const selectedIndexRef = useRef(selectedIndex)
    selectedIndexRef.current = selectedIndex

    // Key handler (wraps editor + autocomplete)

    const handleKeyDown = useCallback((event: {
        key: string; code: string
        shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean
        preventDefault: () => void; stopPropagation: () => void
    }) => {
        // Autocomplete key interception
        // When the popup is visible, intercept navigation/selection keys
        // BEFORE the editor processes them.
        if (showingCompletions && isAutocompleteKey(event.key)) {
            event.preventDefault()
            event.stopPropagation()

            if (event.key === "ArrowDown") {
                setSelectedIndex(i => i >= completionsRef.current.length - 1 ? 0 : i + 1)
            } else if (event.key === "ArrowUp") {
                setSelectedIndex(i => i <= 0 ? completionsRef.current.length - 1 : i - 1)
            } else if (event.key === "Enter" || event.key === "Tab") {
                const items = completionsRef.current
                const idx = selectedIndexRef.current
                if (items.length > 0 && idx < items.length) {
                    acceptCompletion(items[idx])
                }
            } else if (event.key === "Escape") {
                dismissCompletions()
            }
            return
        }

        // Normal editor key handling
        editor.handleKeyDown(event)

        // After typing, update completions
        if (completionProvider && event.key.length === 1 && !event.metaKey && !event.ctrlKey) {
            updateCompletions()
        } else if (event.key === "Backspace" || event.key === "Delete") {
            updateCompletions()
        } else if (showingCompletions) {
            // Non-typing key while completions showing — dismiss
            // (except modifiers which don't affect text)
            if (event.key !== "Shift" && event.key !== "Alt" && event.key !== "Control" && event.key !== "Meta") {
                dismissCompletions()
            }
        }
    }, [editor, showingCompletions, completionProvider, updateCompletions, dismissCompletions, acceptCompletion])

    // Pointer handlers (dismiss completions on click)

    const handlePointerDown = useCallback((event: { x: number; y: number; containerX?: number; containerY?: number }) => {
        dismissCompletions()
        editor.handlePointerDown(event)
    }, [editor, dismissCompletions])

    // Keep native styleRanges in sync
    // Driven imperatively rather than via a `styleRanges` prop because the
    // editor text itself is pushed imperatively (useEditorModel.pushToNative),
    // and a declarative prop pulled from `value` would lag behind the live
    // text during typing — or worse, an unrelated re-render with a stale
    // `value` would overwrite fresh ranges with outdated ones. Three triggers
    // cover every way text can change:
    //   • mount (this effect fires once with the initial value)
    //   • external value change (undo, doc load) — effect fires again
    //   • keystrokes — handleChangeText above pushes directly
    useEffect(() => {
        pushStyleRanges(value)
    }, [value, pushStyleRanges])
    // A caret request: place it in the model and on the native element, then
    // take focus so the next key edits there.
    const caretSeq = caretRequest?.seq
    useEffect(() => {
        if (!caretRequest) return
        editor.model.setCursor(caretRequest.offset)
        const el = findNativeElement(tid)
        if (!el) return
        const at = editor.model.getCursor()
        el.setCursorPosition(at)
        el.setSelection(at, at)
        const g = globalThis as { magerie?: { setFocusByTestId?: (id: string) => boolean } }
        g.magerie?.setFocusByTestId?.(tid)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [caretSeq])

    // New marks (a diagnosis finished after the debounce): re-lay them over
    // whatever text the editor holds now.
    useEffect(() => {
        pushStyleRanges(liveTextRef.current)
    }, [marks, pushStyleRanges])

    // Notify parent of completion overlay

    const onCompletionsChangeRef = useRef(onCompletionsChange)
    onCompletionsChangeRef.current = onCompletionsChange

    useEffect(() => {
        if (!onCompletionsChangeRef.current) return
        if (showingCompletions) {
            onCompletionsChangeRef.current(
                <AutocompletePopup
                    items={completions}
                    anchorX={completionAnchor.x}
                    anchorY={completionAnchor.y}
                    anchorHeight={completionAnchor.height}
                    onSelect={acceptCompletion}
                    selectedIndex={selectedIndex}
                />
            )
        } else {
            onCompletionsChangeRef.current(null)
        }
    }, [showingCompletions, completions, completionAnchor, selectedIndex, acceptCompletion])

    // Render

    return (
        <TextInput
            testID={testID}
            value={value}
            onChangeText={handleChangeText}
            onBlur={() => {
                dismissCompletions()
                editor.handleBlur()
            }}
            onFocus={editor.handleFocus}
            onKeyDown={handleKeyDown}
            onPointerDown={handlePointerDown}
            onPointerMove={editor.handlePointerMove}
            onPointerUp={editor.handlePointerUp}
            multiline
            rendererMode
            showLineNumbers={showLineNumbers}
            style={{
                fontSize,
                fontFamily,
                // Code reads better with 1.5× leading. Consumers can pass
                // `lineHeight={0}` for tight / font-metric spacing, or any
                // explicit value to override.
                lineHeight: lineHeight !== undefined ? lineHeight : Math.round(fontSize * 1.5),
                color,
                backgroundColor,
                ...style,
            }}
        />
    )
}
