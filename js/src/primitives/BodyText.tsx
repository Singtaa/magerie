// BodyText — Text for wrapping prose.
//
// Identical to <Text> but defaults textBoxTrim to "none", so the full glyph
// box (including the last wrapped line's descender) is reserved.
//
// Plain <Text> defaults to cap-trim, which reserves only capHeight per line.
// That is correct for the dominant case — single-line UI labels, where a tight
// box optically centers the text — but wrong for multi-line prose: the final
// wrapped line's descender then spills past the layout box onto whatever sits
// below it (a border, the next row). The symptom is platform-dependent and easy
// to miss on macOS (it only bites when the last line has a descender or the
// container's bottom padding is tight), and worse on Windows where DirectWrite
// glyphs run taller.
//
// Reach for BodyText for any description / paragraph / multi-line copy so the
// trim rule lives in one place instead of a textBoxTrim flag every consumer has
// to remember. The default is overridable: pass textBoxTrim in `style` to win.

import React from "react"
import { Text } from "./Text"
import type { TextProps } from "./Text"
import type { TextStyle } from "../styles"

export function BodyText({ style, ...rest }: TextProps) {
    // Caller style comes after the base so an explicit textBoxTrim wins.
    const base: TextStyle = { textBoxTrim: "none" }
    const merged = Array.isArray(style) ? [base, ...style] : [base, style]
    return <Text {...rest} style={merged} />
}

export default BodyText
