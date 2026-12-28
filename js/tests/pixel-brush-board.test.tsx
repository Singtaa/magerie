// The Pixel brush on the board (docs/brush-pixel.md): its size is a diameter
// in canvas pixels, whatever the node's canvas resolution and the board zoom,
// so the toolbar's whole steps are whole pixels, and a mouse stroke keeps its
// whole width to the ends (no synthetic taper, no catch-up re-fires: the
// canvas joins the dabs in stroke order). Painted through NodeGraph with real
// pointer events, under both stroke engines.

import React, { useRef, useState } from "react"
import { describeIf, test, expect, mountTestHarness, flushAll, advanceFrames, click, getElement } from "./framework"
import { View, Pressable } from "magerie-react"
import { NodeGraph, createGraphNode, NODE_WIDTH } from "../src/node-graph"
import type { Graph, ToolMode } from "../src/node-graph"
import { paintStroke } from "./node-graph-utils"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { getPaintSession } from "../src/canvas"
import { setNativeStrokeCoordinator, NATIVE_STROKE_ENGINE_DEFAULT } from "../src/brush"
import type { BrushSettings } from "../src/brush"
import { isGPUAvailable } from "../src/pipeline"

const emptyRegistry = new CommandRegistry<{}>()
const NODE_ID = "pixel-art"

function pixelBrush(size: number): BrushSettings {
    return {
        size, color: { r: 200 / 255, g: 100 / 255, b: 50 / 255 }, opacity: 1, spacing: 0.1,
        blendMode: "normal", pixelShape: "round",
    }
}

function Harness({ canvasSize, scale, brush }: { canvasSize: number; scale: number; brush: BrushSettings }) {
    const [tool, setTool] = useState<ToolMode>("select")
    const graphRef = useRef<Graph>({
        nodes: [(() => {
            const n = createGraphNode({ type: "image", x: 60, y: 60, id: NODE_ID })
            n.params = { ...n.params, canvasWidth: canvasSize, canvasHeight: canvasSize }
            return n
        })()],
        connections: [],
    })
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 800 }}>
                        <Pressable testID="set-tool-brush" onPress={() => setTool("brush")}>
                            <View style={{ width: 1, height: 1 }} />
                        </Pressable>
                        <View style={{ flex: 1 }}>
                            <NodeGraph initialGraph={graphRef.current} toolMode={tool} brushSettings={brush}
                                initialViewport={{ x: 0, y: 0, scale }} onAction={() => {}} />
                        </View>
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

async function settle(): Promise<void> {
    for (let i = 0; i < 3; i++) {
        flushAll()
        advanceFrames(2)
        await new Promise(r => setTimeout(r, 20))
    }
    flushAll()
}

/** Column heights of the painted pixels, left to right, after one
 *  horizontal mouse stroke across the node's middle. */
async function strokeColumns(canvasSize: number, scale: number, size: number): Promise<number[]> {
    mountTestHarness(<Harness canvasSize={canvasSize} scale={scale} brush={pixelBrush(size)} />)
    flushAll()
    click("set-tool-brush")
    flushAll()
    const r = getElement(`node-${NODE_ID}`)!.getScreenRect()
    const y = r.y + r.height / 2
    paintStroke(r.x + r.width * 0.2, y, r.x + r.width * 0.8, y, { steps: 24 })
    await settle()
    const session = getPaintSession(NODE_ID)
    if (!session) throw new Error("the stroke reached no canvas")
    const rb = magerie.gpu!.readbackTexture(session.compositeTextureId)
    if (!rb) throw new Error("readback failed")
    const px = new Uint8Array(rb.data)
    const heights: number[] = []
    for (let x = 0; x < rb.width; x++) {
        let n = 0
        for (let yy = 0; yy < rb.height; yy++) {
            const i = (yy * rb.width + x) * 4
            if (px[i + 3] === 0) continue
            if (px[i] !== 200 || px[i + 1] !== 100 || px[i + 2] !== 50 || px[i + 3] !== 255) {
                throw new Error(`(${x}, ${yy}) is ${px[i]},${px[i + 1]},${px[i + 2]},${px[i + 3]}: not a whole pixel of the brush colour`)
            }
            n++
        }
        if (n > 0) heights.push(n)
    }
    return heights
}

for (const native of [true, false]) {
    describeIf(isGPUAvailable(), `the Pixel brush on the board (${native ? "native" : "JS"} engine)`, () => {
        const engine = (fn: () => Promise<void>) => async () => {
            setNativeStrokeCoordinator(native)
            try { await fn() } finally { setNativeStrokeCoordinator(NATIVE_STROKE_ENGINE_DEFAULT) }
        }

        test("size counts canvas pixels on a fine canvas (about 4.7 texels per board unit)", engine(async () => {
            // A 1024 canvas fit into a node NODE_WIDTH (220) wide.
            const cols = await strokeColumns(1024, 1, 1)
            expect(cols.length).toBeGreaterThan(100)
            expect(cols.every(h => h === 1)).toBe(true)
        }))

        test("size counts canvas pixels on a canvas smaller than its node (shown 1:1)", engine(async () => {
            const cols = await strokeColumns(Math.round((NODE_WIDTH) / 2), 1, 3)
            expect(cols.length).toBeGreaterThan(40)
            expect(cols.every(h => h === 3)).toBe(true)
        }))

        test("each toolbar step is one more pixel of width", engine(async () => {
            // From 4 px up a round tip cuts its corners, so the stroke's end
            // caps are shorter: read the columns between them.
            for (const size of [2, 4, 5]) {
                const cols = await strokeColumns(1024, 1, size)
                expect(cols.length).toBeGreaterThan(100)
                const inner = [...new Set(cols.slice(size, -size))].join(",")
                expect(`size ${size}: ${inner}`).toBe(`size ${size}: ${size}`)
            }
        }))

        test("the board zoom does not change the size", engine(async () => {
            const cols = await strokeColumns(Math.round((NODE_WIDTH) / 2), 2, 3)
            expect(cols.length).toBeGreaterThan(40)
            expect(cols.every(h => h === 3)).toBe(true)
        }))
    })
}
