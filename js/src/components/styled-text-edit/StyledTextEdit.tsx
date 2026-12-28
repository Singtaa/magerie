/** Constraints: caret/selection geometry is pure monospace column math
 *  (col * charWidth), correct only for ASCII in the monospace font; tabs, CJK,
 *  emoji, and font-fallback drift the X, and there is no IME composition path.
 *  For code editing, not prose. See ./README.md "Constraints". */

import React, { useMemo, useRef, useCallback } from "react"
import { View, Text } from "../../primitives"
import type { StyledTextEditProps, StyledToken, Selection } from "./types"
import { useTextEditModel, normalizeSelection, MEASURE_STRING } from "./useTextEditModel"
import { useLineMetrics } from "./useLineMetrics"
import { useTokenCache } from "./useTokenCache"
import { useColors, MONOSPACE_FONT_FAMILY } from "../../theme"
import { parseHex } from "../../utils"

const DEFAULT_FONT_SIZE = 13
const DEFAULT_FONT_FAMILY = MONOSPACE_FONT_FAMILY
const DEFAULT_LINE_HEIGHT = 20
const DEFAULT_GUTTER_WIDTH = 55
const DEFAULT_CHAR_WIDTH = 7.8

function applyOpacity(color: string | undefined, opacity: number | undefined): string | undefined {
    if (opacity === undefined || opacity >= 1) return color
    if (!color) return `rgba(255, 255, 255, ${opacity})`

    const hex = color.startsWith("#") ? parseHex(color) : null
    if (hex) {
        const byte = (v: number) => Math.round(v * 255)
        return `rgba(${byte(hex.r)}, ${byte(hex.g)}, ${byte(hex.b)}, ${opacity})`
    }

    const rgbaMatch = color.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)$/)
    if (rgbaMatch) {
        const r = rgbaMatch[1]
        const g = rgbaMatch[2]
        const b = rgbaMatch[3]
        const existingAlpha = rgbaMatch[4] !== undefined ? parseFloat(rgbaMatch[4]) : 1.0
        return `rgba(${r}, ${g}, ${b}, ${existingAlpha * opacity})`
    }

    return color
}

/** Per-token font sizes widen their monospace columns. */
function getColumnX(
    tokens: StyledToken[] | undefined,
    col: number,
    defaultFontSize: number,
    baseCharWidth: number,
): number {
    if (!tokens || tokens.length === 0) return col * baseCharWidth

    let x = 0
    let pos = 0
    for (const token of tokens) {
        const tokenFontSize = token.fontSize ?? defaultFontSize
        const scale = tokenFontSize / defaultFontSize
        const tokenCharWidth = baseCharWidth * scale
        const tokenLen = token.text.length
        if (pos + tokenLen >= col) {
            x += (col - pos) * tokenCharWidth
            return x
        }
        x += tokenLen * tokenCharWidth
        pos += tokenLen
    }
    return x
}

export function StyledTextEdit({
    value,
    onAction,
    tokenizer,
    editable = true,
    showLineNumbers = true,
    fontSize = DEFAULT_FONT_SIZE,
    fontFamily = DEFAULT_FONT_FAMILY,
    tabSize = 4,
    testID,
    style,
}: StyledTextEditProps) {
    const colors = useColors()
    const lineHeight = DEFAULT_LINE_HEIGHT
    const gutterWidth = showLineNumbers ? DEFAULT_GUTTER_WIDTH : 8

    const lines = useMemo(() => value.split("\n"), [value])

    const { tokenizedLines } = useTokenCache(lines, tokenizer)

    const metrics = useLineMetrics(lines.length, lineHeight, tokenizedLines)

    const tokenizedLinesRef = useRef(tokenizedLines)
    tokenizedLinesRef.current = tokenizedLines
    const charWidthRef = useRef(DEFAULT_CHAR_WIDTH)

    const getColumnFromX = useCallback((lineIdx: number, x: number): number => {
        const baseCharWidth = charWidthRef.current
        const lineTokens = tokenizedLinesRef.current[lineIdx]?.tokens
        if (!lineTokens || lineTokens.length === 0) {
            return Math.round(x / baseCharWidth)
        }
        let accX = 0
        let col = 0
        for (const token of lineTokens) {
            const tokenFontSize = token.fontSize ?? fontSize
            const scale = tokenFontSize / fontSize
            const tokenCharWidth = baseCharWidth * scale
            for (let i = 0; i < token.text.length; i++) {
                if (accX + tokenCharWidth / 2 > x) return col
                accX += tokenCharWidth
                col++
            }
        }
        return col
    }, [fontSize])

    const model = useTextEditModel({
        value,
        onAction,
        editable,
        tabSize,
        gutterWidth,
        defaultLineHeight: lineHeight,
        getLineY: metrics.isVariable ? metrics.getLineY : undefined,
        getLineHeight: metrics.isVariable ? metrics.getLineHeight : undefined,
        getLineAtY: metrics.isVariable ? metrics.getLineAtY : undefined,
        getColumnFromX: tokenizer ? getColumnFromX : undefined,
    })

    charWidthRef.current = model.charWidth

    const firstVisible = Math.max(0, metrics.getLineAtY(model.scrollY) - 2)
    const lastVisible = Math.min(
        lines.length - 1,
        metrics.getLineAtY(model.scrollY + model.viewportHeight) + 2,
    )

    const normSel = model.selection ? normalizeSelection(model.selection) : null

    const visibleLines: React.ReactNode[] = []
    for (let i = firstVisible; i <= lastVisible; i++) {
        const lineY = metrics.getLineY(i) - model.scrollY
        const lineH = metrics.getLineHeight(i)
        const lineText = lines[i]
        const lineNum = i + 1
        const tokenLine = tokenizedLines[i]
        const tokens = tokenLine?.tokens
        const decoration = tokenLine?.decoration

        let selHighlight: React.ReactNode = null
        if (normSel && i >= normSel.start.line && i <= normSel.end.line) {
            let startCol = 0
            let endCol = lineText.length
            if (i === normSel.start.line) startCol = normSel.start.col
            if (i === normSel.end.line) endCol = normSel.end.col
            if (startCol !== endCol) {
                const selStartX = getColumnX(tokens, startCol, fontSize, model.charWidth)
                const selEndX = getColumnX(tokens, endCol, fontSize, model.charWidth)
                selHighlight = (
                    <View
                        key={`sel-${i}`}
                        style={{
                            position: "absolute",
                            left: gutterWidth + selStartX,
                            top: lineY,
                            width: selEndX - selStartX,
                            height: lineH,
                            // eslint-disable-next-line magerie/no-raw-hex-colors -- bespoke code-editor selection tint; candidate for an editor.* token family (#421 follow-up)
                            backgroundColor: "rgba(61, 133, 224, 0.3)",
                            pointerEvents: "none",
                        }}
                    />
                )
            }
        }

        let lineBg: React.ReactNode = null
        if (decoration?.backgroundColor) {
            lineBg = (
                <View
                    key={`bg-${i}`}
                    style={{
                        position: "absolute",
                        left: gutterWidth,
                        top: lineY,
                        right: 0,
                        height: lineH,
                        backgroundColor: decoration.backgroundColor,
                        pointerEvents: "none",
                    }}
                />
            )
        }

        let textContent: React.ReactNode
        if (tokens && tokens.length > 0 && tokenizer) {
            // The outer fontSize drives Yoga measurement, so it must fit the
            // tallest segment.
            let lineMaxFontSize = fontSize
            for (const token of tokens) {
                if (token.fontSize !== undefined && token.fontSize > lineMaxFontSize) {
                    lineMaxFontSize = token.fontSize
                }
            }

            textContent = (
                <Text key="t" style={{ fontFamily, fontSize: lineMaxFontSize, color: colors.text }}>
                    {tokens.map((token: StyledToken, j: number) => (
                        <Text
                            key={j}
                            style={{
                                color: applyOpacity(token.color, token.opacity) ?? colors.text,
                                fontWeight: token.fontWeight,
                                // Explicit, or a segment inherits the inflated measuring fontSize.
                                fontSize: token.fontSize ?? fontSize,
                                fontStyle: token.fontStyle,
                            }}
                        >
                            {token.text}
                        </Text>
                    ))}
                </Text>
            )
        } else {
            textContent = (
                <Text key="p" style={{ fontSize, fontFamily, color: colors.text }}>
                    {lineText}
                </Text>
            )
        }

        visibleLines.push(
            <React.Fragment key={i}>
                {lineBg}
                {selHighlight}
                {/* Gutter */}
                {showLineNumbers && (
                    <View
                        style={{
                            position: "absolute",
                            left: 0,
                            top: lineY,
                            width: gutterWidth - 8,
                            height: lineH,
                            justifyContent: "center",
                            alignItems: "flex-end",
                            pointerEvents: "none",
                        }}
                    >
                        <Text style={{
                            fontSize,
                            fontFamily,
                            color: i === model.cursor.line ? "#b8b8c8" : "#555",
                        }}>
                            {lineNum}
                        </Text>
                    </View>
                )}
                {/* Wide enough not to wrap; the parent clips. */}
                <View
                    style={{
                        position: "absolute",
                        left: gutterWidth,
                        top: lineY,
                        width: 10000,
                        height: lineH,
                        justifyContent: "center",
                        overflow: "hidden",
                        pointerEvents: "none",
                    }}
                >
                    {textContent}
                </View>
            </React.Fragment>
        )
    }

    const cursorY = metrics.getLineY(model.cursor.line) - model.scrollY
    const cursorTokens = tokenizedLines[model.cursor.line]?.tokens
    const cursorX = gutterWidth + getColumnX(cursorTokens, model.cursor.col, fontSize, model.charWidth)
    const cursorLineH = metrics.getLineHeight(model.cursor.line)
    const showCursor = editable && cursorY >= -cursorLineH && cursorY < model.viewportHeight + cursorLineH

    return (
        <View
            testID={testID}
            style={{
                flex: 1,
                backgroundColor: colors.background,
                overflow: "hidden",
                ...style,
            }}
            focusable
            onLayout={model.handleLayout}
            onScroll={model.handleScroll}
            onKeyDown={model.handleKeyDown}
            onPointerDown={model.handlePointerDown}
            onPointerMove={model.handlePointerMove}
            onPointerUp={model.handlePointerUp}
        >
            {/* Hidden measurement element */}
            <View
                style={{
                    position: "absolute",
                    left: -9999,
                    top: -9999,
                    flexDirection: "row",
                    pointerEvents: "none",
                }}
                onLayout={model.handleMeasureLayout}
            >
                <Text style={{ fontSize, fontFamily }}>
                    {MEASURE_STRING}
                </Text>
            </View>

            {/* Gutter background */}
            {showLineNumbers && (
                <>
                    <View
                        style={{
                            position: "absolute",
                            left: 0,
                            top: 0,
                            width: gutterWidth,
                            bottom: 0,
                            // eslint-disable-next-line magerie/no-raw-hex-colors -- bespoke code-editor gutter fill; candidate for an editor.* token family (#421 follow-up)
                            backgroundColor: "rgba(30, 30, 46, 0.5)",
                            pointerEvents: "none",
                        }}
                    />
                    <View
                        style={{
                            position: "absolute",
                            left: gutterWidth,
                            top: 0,
                            width: 1,
                            bottom: 0,
                            // eslint-disable-next-line magerie/no-raw-hex-colors -- bespoke code-editor gutter divider; candidate for an editor.* token family (#421 follow-up)
                            backgroundColor: "#2a2a3e",
                            pointerEvents: "none",
                        }}
                    />
                </>
            )}

            {visibleLines}

            {/* Cursor */}
            {showCursor && (
                <View
                    style={{
                        position: "absolute",
                        left: cursorX,
                        top: cursorY,
                        width: 2,
                        height: cursorLineH,
                        // eslint-disable-next-line magerie/no-raw-hex-colors -- bespoke code-editor caret color; candidate for an editor.* token family (#421 follow-up)
                        backgroundColor: "#e0e0e0",
                        opacity: model.cursorVisible ? 1 : 0,
                        pointerEvents: "none",
                    }}
                />
            )}
        </View>
    )
}
