// The transparency checker behind an Image node's canvas has ONE cell size on
// the board, whatever the image's resolution or the node's size (the bug: a
// dropped 1672x941 PNG moved with Cmd + drag showed cells about twice the
// size of a new node's, both at real size). The cells used to be a fixed 1/24
// of the image's long side, so they grew with the image.

import React, { useState } from "react"
import { View, Pressable } from "magerie-react"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import type { Graph, GraphNode, ToolMode } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { getPaintSession } from "../src/canvas"
import { createDefaultLayer } from "../src/nodes"
import { PREVIEW_CHECKER_SCREEN_PX } from "../src/node-graph"
import { paintStroke } from "./node-graph-utils"
import {
    describe, test, expect, mountTestHarness, flushAll, advanceFrames, click,
} from "./framework"

const emptyRegistry = new CommandRegistry()

function imageNode(id: string, x: number, y: number, canvas: { w: number; h: number }, node: { w: number; h: number }): GraphNode {
    const n = createGraphNode({ type: "image", id, x, y })
    n.width = node.w
    n.height = node.h
    const layer = { ...createDefaultLayer("Layer 1"), id: `${id}-L1` }
    n.params = { ...(n.params ?? {}), canvasWidth: canvas.w, canvasHeight: canvas.h, layers: [layer], activeLayerId: layer.id }
    return n
}

function Board({ graph }: { graph: Graph }) {
    const [tool, setTool] = useState<ToolMode>("select")
    const button = (testID: string, onPress: () => void) => (
        <Pressable testID={testID} onPress={onPress}>
            <View style={{ width: 1, height: 1 }} />
        </Pressable>
    )
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 800 }}>
                        {button("set-tool-select", () => setTool("select"))}
                        {button("set-tool-brush", () => setTool("brush"))}
                        <View style={{ flex: 1 }}>
                            <NodeGraph
                                initialGraph={graph}
                                actionLog={new ActionLog()}
                                toolMode={tool}
                                initialViewport={{ x: 0, y: 0, scale: 1 }}
                            />
                        </View>
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function mountBoard(nodes: GraphNode[]): void {
    mountTestHarness(<Board graph={{ nodes, connections: [] }} />)
    advanceFrames(3)
}

/** Paint once so the node has a native canvas, then clear every layer to
 *  transparent so the whole image area shows the checker. */
function makeTransparent(id: string): void {
    const rect = magerie.findElementByTestId(`node-${id}`)!.getScreenRect()
    const { x, y } = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    paintStroke(x - 2, y, x + 2, y, { steps: 2 })
    advanceFrames(3)
    const session = getPaintSession(id)
    if (!session) throw new Error(`no paint session for ${id}`)
    const handle = magerie.canvas!.get(session.canvasId)!
    for (const l of handle.listLayers()) magerie.gpu!.clearTexture(handle.layerTextureId(l), 0, 0, 0, 0)
    handle.markCompositeDirty()
    const img = magerie.findElementByTestId(`playback-image-${id}`) as unknown as { setTextureId(t: string): void }
    img.setTextureId(handle.compositeTextureId())
    advanceFrames(2)
}

/** Median run length (screen px) of the checker's light and dark cells along
 *  a row through the middle of the node's image. */
function checkerCellPx(id: string): number {
    const r = magerie.findElementByTestId(`node-${id}`)!.getScreenRect()
    const y = Math.round(r.y + r.height / 2)
    magerie.forceRender()
    const kinds: string[] = []
    for (let x = Math.ceil(r.x) + 2; x < r.x + r.width - 2; x++) {
        const p = magerie.readPixel(x, y)
        if (!p) throw new Error(`readPixel(${x}, ${y}) failed`)
        kinds.push(p.r > 230 ? "light" : p.r > 180 && p.r < 220 ? "dark" : "other")
    }
    const runs: number[] = []
    let start = 0
    for (let i = 1; i <= kinds.length; i++) {
        if (i === kinds.length || kinds[i] !== kinds[i - 1]) {
            // Skip the partial first and last runs.
            if (start > 0 && i < kinds.length && kinds[start] !== "other") runs.push(i - start)
            start = i
        }
    }
    if (runs.length < 3) throw new Error(`${id}: only ${runs.length} checker cells on the row: ${kinds.join(",")}`)
    runs.sort((a, b) => a - b)
    return runs[Math.floor(runs.length / 2)]
}

describe("Image node transparency checker size", () => {
    test("one cell size on the board for any image resolution or node size", () => {
        mountBoard([
            // A new node's 1024 x 1024 canvas, and a dropped 1672 x 941 image,
            // both shown at a quarter of real size (Alt+Shift+F, zoomed out).
            imageNode("square", 40, 60, { w: 1024, h: 1024 }, { w: 256, h: 256 }),
            imageNode("wide", 340, 60, { w: 1672, h: 941 }, { w: 418, h: 235 }),
            // The same wide image in a default-width node.
            imageNode("small", 40, 400, { w: 1672, h: 941 }, { w: 240, h: 135 }),
        ])
        click("set-tool-brush")
        flushAll()
        for (const id of ["square", "wide", "small"]) makeTransparent(id)
        click("set-tool-select")
        flushAll()
        advanceFrames(2)

        // Each node's cells, in screen px at board zoom 1, rounded to the
        // checker's own size so a 1 px rasterising wobble does not count.
        const cells = ["square", "wide", "small"].map(id => ({ id, px: checkerCellPx(id) }))
        const near = (px: number) => Math.abs(px - PREVIEW_CHECKER_SCREEN_PX) <= 1 ? PREVIEW_CHECKER_SCREEN_PX : px
        expect(cells.map(c => `${c.id} ${near(c.px)}`)).toEqual([
            `square ${PREVIEW_CHECKER_SCREEN_PX}`,
            `wide ${PREVIEW_CHECKER_SCREEN_PX}`,
            `small ${PREVIEW_CHECKER_SCREEN_PX}`,
        ])
    })
})
