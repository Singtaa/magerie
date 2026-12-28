// Wrap-path vertical stability — regression test for "typing the first
// letter on the last line makes every line drop a couple pixels".
//
// A multiline TextInput with trailing newlines strips them for rendering, so
// "abc\n\n" draws via the single-line CTLine path. Typing a character on the
// last line makes the text genuinely multi-line and rendering switches to
// the framesetter path — which places the FIRST baseline at
// ascent + leading from the frame top (~3.4px at fs14), while the
// single-line path places it at the cap-centered target computed from the
// natural ascent. The blit compensation assumed the framesetter used the
// natural ascent, so the whole block dropped by the leading on the path
// switch. The wrap shift is now derived from the frame's ACTUAL first
// baseline, making the two paths land identically by construction.

import { useState } from "react"
import { View, TextInput } from "magerie-react"
import {
    describe,
    test,
    expect,
    beforeEach,
    advanceFrames,
    getElement,
    mountTestHarness,
    type as typeText,
    pressKey,
    getText,
    getTextInputElement,
} from "./framework"
import { TextControl } from "../src/node-graph"
import { NodeGraphWithProviders } from "./node-graph-utils"
import type { Graph } from "../src/node-graph/types"

function textNodeGraph(): Graph {
    return {
        nodes: [
            {
                id: "t1",
                type: "textImage",
                x: 290.4, // fractional world coords, like real boards after panning
                y: 130.7, // positioned so the node stays on-screen after the zoom test's pinch

                width: 260,
                height: 460,
                label: "Text Image",
                inputs: [
                    { id: "in-text", name: "Text", type: "text" },
                ],
                outputs: [{ id: "out-image", name: "Image", type: "image" }],
                params: { content: "" },
            },
        ],
        connections: [],
    }
}

function WrapStabilityHarness() {
    return (
        <View testID="harness" style={{ flex: 1, backgroundColor: "#101018" }}>
            {/* Fractional position on purpose: nodes sit at fractional world
                coords, and the single-line glyph-atlas path vs the wrap
                texture path may round differently there. */}
            <TextInput
                testID="stability-input"
                defaultValue=""
                multiline
                onChangeText={() => {}}
                style={{
                    position: "absolute",
                    left: 20.37,
                    top: 20.63,
                    width: 220,
                    backgroundColor: "#202030",
                    paddingHorizontal: 8,
                    paddingVertical: 6,
                    fontSize: 14,
                    cursorColor: "#ff00ff",
                }}
            />
        </View>
    )
}

/** First screen row containing glyph ink in the input's first-line band,
 *  scanned at the left text edge where the "L" stem sits. */
function firstInkRow(elem: { getScreenRect(): { x: number; y: number } }): number {
    const rect = elem.getScreenRect()
    // dx range covers the first glyph's stem at board zooms up to ~1.5x
    // (screen offset = paddingHorizontal * scale).
    for (let y = Math.round(rect.y); y < rect.y + 34; y++) {
        for (let dx = 8; dx <= 16; dx++) {
            const px = magerie.readPixel(Math.round(rect.x) + dx, y)
            if (px && px.r > 100 && px.g > 100) return y
        }
    }
    return -1
}

/** Controlled TextControl, the shape a node text param uses. */
function StatefulPromptControl() {
    const [value, setValue] = useState("")
    return (
        <View testID="ctl-harness" style={{ position: "absolute", left: 300.37, top: 20.63, width: 240 }}>
            <TextControl
                label="Prompt"
                paramKey="prompt"
                value={value}
                multiline
                onChange={(v) => setValue(v)}
            />
        </View>
    )
}

describe("TextInput multiline - wrap path vertical stability", () => {
    beforeEach(() => {
        mountTestHarness(
            <>
                <WrapStabilityHarness />
                <StatefulPromptControl />
            </>
        )
        advanceFrames(2)
    })

    test("controlled TextControl (node text param): first line stays put across the path switch", () => {
        magerie.setFocusByTestId("text-control-prompt")
        magerie.flushLayout()
        advanceFrames(1)

        const elem = getElement("text-control-prompt") as any

        // Real typing through the focused element (production input path:
        // HandleKeyDown -> InsertTextAtCursor -> onChange -> React state ->
        // value prop round-trip).
        typeText("text-control-prompt", "Line one")
        advanceFrames(1)
        magerie.forceRender()
        const y1 = firstInkRow(elem)
        expect(y1).not.toBe(-1)

        pressKey("Enter", "Enter")
        pressKey("Enter", "Enter")
        advanceFrames(1)
        magerie.forceRender()
        const y2 = firstInkRow(elem)

        typeText("text-control-prompt", "x")
        advanceFrames(1)
        magerie.forceRender()
        const y3 = firstInkRow(elem)

        if (Math.abs(y2 - y1) > 1 || Math.abs(y3 - y1) > 1) {
            throw new Error(`first line moved: y1=${y1} y2=${y2} y3=${y3} rect=${JSON.stringify(elem.getScreenRect())}`)
        }
    })

    test("real node graph: Text Image content field keeps all lines stable while typing", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={textNodeGraph()} />)
        advanceFrames(3)

        magerie.setFocusByTestId("text-control-content")
        magerie.flushLayout()
        advanceFrames(1)

        const elem = getElement("text-control-content") as any

        typeText("text-control-content", "Line one")
        advanceFrames(1)
        magerie.forceRender()
        const y1 = firstInkRow(elem)
        expect(y1).not.toBe(-1)

        pressKey("Enter", "Enter")
        pressKey("Enter", "Enter")
        advanceFrames(1)
        magerie.forceRender()
        const y2 = firstInkRow(elem)

        typeText("text-control-content", "x")
        advanceFrames(1)
        magerie.forceRender()
        const y3 = firstInkRow(elem)

        if (Math.abs(y2 - y1) > 1 || Math.abs(y3 - y1) > 1) {
            throw new Error(
                `first line moved in real node graph: y1=${y1} y2=${y2} y3=${y3} ` +
                `rect=${JSON.stringify(elem.getScreenRect())}`
            )
        }
    })

    test("real node graph, zoomed board: Text Image content field keeps all lines stable", () => {
        mountTestHarness(<NodeGraphWithProviders initialGraph={textNodeGraph()} />)
        advanceFrames(3)

        // Pinch-zoom the board in (~35%) like a user working on a node, then
        // type. Zoom scales the world container via SharedTransform and
        // re-rasterizes text at the new content scale.
        magerie.injectMagnifyOnElement("node-graph", 0.35)
        magerie.flushLayout()
        advanceFrames(2)

        magerie.setFocusByTestId("text-control-content")
        magerie.flushLayout()
        advanceFrames(1)

        const elem = getElement("text-control-content") as any
        const snap = (label: string) => {
            magerie.forceRender()
            const r = elem.getScreenRect()
            const ink = firstInkRow(elem)
            return `${label}: rect.y=${r.y.toFixed(1)} h=${r.height.toFixed(1)} ink=${ink} inkOffset=${(ink - r.y).toFixed(1)}`
        }

        typeText("text-control-content", "Line one")
        advanceFrames(1)
        magerie.forceRender()
        const y1 = firstInkRow(elem)
        const s1 = snap("s1")

        pressKey("Enter", "Enter")
        pressKey("Enter", "Enter")
        advanceFrames(1)
        magerie.forceRender()
        const y2 = firstInkRow(elem)
        const s2 = snap("s2")

        typeText("text-control-content", "x")
        advanceFrames(1)
        magerie.forceRender()
        const y3 = firstInkRow(elem)
        const s3 = snap("s3")

        if (y1 === -1 || Math.abs(y2 - y1) > 1 || Math.abs(y3 - y1) > 1) {
            magerie.injectKey("Backspace", "Backspace")
            magerie.flushLayout()
            advanceFrames(1)
            const s4 = snap("s4-after-backspace")
            const nodeRect = (getElement("node-ai1") as any).getScreenRect()
            throw new Error(
                `zoomed board drop: ${s1} | ${s2} | ${s3} | ${s4} | node.y=${nodeRect.y.toFixed(1)} node.h=${nodeRect.height.toFixed(1)}`
            )
        }
    })

    test("caret on the trailing empty line does not jump when a letter lands there", () => {
        magerie.setFocusByTestId("stability-input")
        magerie.flushLayout()
        advanceFrames(1)

        const elem = getTextInputElement("stability-input")
        const rect0 = elem.getScreenRect()

        // Topmost magenta caret row at the left text edge (caret is at
        // column 0 of the virtual line, 1.5px wide at textX).
        // Topmost magenta caret row anywhere in the left text region (the
        // caret sits at column 0 on the empty virtual row, and just right of
        // the glyph once a character lands, so scan a band wide enough for
        // both).
        const caretTop = (): number => {
            const r = elem.getScreenRect()
            for (let y = Math.round(r.y); y < r.y + r.height; y++) {
                for (let dx = 8; dx <= 28; dx++) {
                    const px = magerie.readPixel(Math.round(r.x) + dx, y)
                    if (px && px.r > 200 && px.g < 80 && px.b > 200) return y
                }
            }
            return -1
        }

        // Caret parked on the trailing empty line (virtual row).
        elem.insertTextAtCursor("Line one\n\n")
        magerie.flushLayout()
        elem.setCursorPosition(elem.getText().length)
        magerie.forceRender()
        const before = caretTop()
        if (before === -1) {
            const r = elem.getScreenRect()
            const hits: string[] = []
            for (let y = Math.round(r.y) - 4; y < r.y + r.height + 8; y++) {
                for (let x = Math.round(r.x); x < r.x + 60; x++) {
                    const px = magerie.readPixel(x, y)
                    if (px && px.r > 200 && px.g < 80 && px.b > 200 && hits.length < 12) {
                        hits.push(`(${x - Math.round(r.x)},${y - Math.round(r.y)})`)
                    }
                }
            }
            throw new Error(`no caret found; rect=${JSON.stringify(r)} magenta(rel)=${hits.join(" ") || "NONE"} focused=${magerie.getFocusedTestId()}`)
        }
        expect(before).not.toBe(-1)

        // The letter materializes the line: the caret (and the new glyphs)
        // must stay where the caret already was. Before the fix the virtual
        // row was placed one leading (~3px) above the real row: the typed
        // line visibly dropped the moment the letter landed.
        elem.insertTextAtCursor("x")
        magerie.flushLayout()
        elem.setCursorPosition(elem.getText().length)
        magerie.forceRender()
        const after = caretTop()
        expect(after).not.toBe(-1)

        if (Math.abs(after - before) > 1) {
            throw new Error(`caret jumped when the letter landed: before=${before} after=${after} rect=${JSON.stringify(rect0)}`)
        }
    })

    test("path switch is stable at a zoomed text raster scale", () => {
        // The board zoom drives setTextRasterScale; the glyph-atlas
        // (single-line) and texture (wrap) backends re-rasterize at
        // scale * 2 and can quantize differently there.
        magerie.setTextRasterScale(1.5)
        try {
            magerie.setFocusByTestId("stability-input")
            magerie.flushLayout()
            advanceFrames(1)

            const elem = getElement("stability-input") as any
            elem.insertTextAtCursor("Line one")
            magerie.flushLayout()
            magerie.forceRender()
            const y1 = firstInkRow(elem)
            expect(y1).not.toBe(-1)

            elem.insertTextAtCursor("\n\n")
            magerie.flushLayout()
            magerie.forceRender()
            const y2 = firstInkRow(elem)

            elem.insertTextAtCursor("x")
            magerie.flushLayout()
            magerie.forceRender()
            const y3 = firstInkRow(elem)

            if (Math.abs(y2 - y1) > 1 || Math.abs(y3 - y1) > 1) {
                throw new Error(`first line moved at raster scale 1.5: y1=${y1} y2=${y2} y3=${y3}`)
            }
        } finally {
            magerie.setTextRasterScale(1)
        }
    })

    test("first line stays put when a character lands on the last line", () => {
        magerie.setFocusByTestId("stability-input")
        magerie.flushLayout()
        advanceFrames(1)

        const elem = getElement("stability-input") as any

        // State 1: one real line (renders via the single-line path).
        elem.insertTextAtCursor("Line one")
        magerie.flushLayout()
        magerie.forceRender()
        const y1 = firstInkRow(elem)
        expect(y1).not.toBe(-1)

        // State 2: trailing newlines (still single-line render — stripped).
        elem.insertTextAtCursor("\n\n")
        magerie.flushLayout()
        magerie.forceRender()
        const y2 = firstInkRow(elem)
        expect(Math.abs(y2 - y1)).toBeLessThanOrEqual(1)

        // State 3: a character on the last line — rendering switches to the
        // framesetter path. The first line must NOT move.
        elem.insertTextAtCursor("x")
        magerie.flushLayout()
        magerie.forceRender()
        const y3 = firstInkRow(elem)
        expect(Math.abs(y3 - y1)).toBeLessThanOrEqual(1)

        // And deleting it must not move anything either (path switch back).
        magerie.injectKey("Backspace", "Backspace")
        magerie.flushLayout()
        magerie.forceRender()
        const y4 = firstInkRow(elem)
        expect(Math.abs(y4 - y1)).toBeLessThanOrEqual(1)
    })
})
