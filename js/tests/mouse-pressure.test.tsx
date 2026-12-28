// A mouse has no pressure, so its strokes paint at 1.0 on both platforms, as
// AppKit reports a mouse (#861). This drives the injected path every agent and
// test stroke takes; win32-mouse-pressure pins the Windows WndProc path.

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
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, click, pointerSequence } from "./framework"

const emptyRegistry = new CommandRegistry()
const SIZE = 200

/** The board's paint clock, written only by mouseStroke. A dab widens with its
 *  age on this clock, so on the wall clock a slow frame inside one stroke makes
 *  that stroke wider than the others. */
let clockMs = 0
const paintClock = () => clockMs

function imageNode(id: string, x: number): GraphNode {
    const n = createGraphNode({ type: "image", id, x, y: 80 })
    n.width = SIZE
    n.height = SIZE
    const layer = { ...createDefaultLayer("Layer 1"), id: `${id}-L1` }
    n.params = { ...(n.params ?? {}), canvasWidth: SIZE, canvasHeight: SIZE, layers: [layer], activeLayerId: layer.id }
    return n
}

function Board({ graph }: { graph: Graph }) {
    const [tool, setTool] = useState<ToolMode>("select")
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 800 }}>
                        <Pressable testID="set-tool-brush" onPress={() => setTool("brush")}>
                            <View style={{ width: 1, height: 1 }} />
                        </Pressable>
                        <View style={{ flex: 1 }}>
                            <NodeGraph
                                paintClock={paintClock}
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

/** One horizontal mouse stroke across the node's middle. `pressure` undefined
 *  sends none, as a plain mouse and the ui tools do; the timestamps fix
 *  the speed and the paint clock the age, so the strokes differ only in
 *  pressure. */
function mouseStroke(id: string, pressure: number | undefined): void {
    const r = magerie.findElementByTestId(`node-${id}`)!.getScreenRect()
    const y = r.y + r.height / 2
    const x0 = r.x + r.width * 0.25
    const x1 = r.x + r.width * 0.75
    const steps = 12
    const t0 = clockMs
    const at = (i: number) => { clockMs = t0 + i * 8 }
    const opts = (i: number) => pressure === undefined ? { timestamp: 10 + i * 0.008 } : { pressure, timestamp: 10 + i * 0.008 }
    at(0)
    pointerSequence([{ type: "down", x: x0, y, ...opts(0) }])
    for (let i = 1; i <= steps; i++) {
        at(i)
        pointerSequence([{ type: "move", x: x0 + (x1 - x0) * (i / steps), y, ...opts(i) }])
    }
    at(steps + 1)
    pointerSequence([{ type: "up", x: x1, y, ...opts(steps + 1) }])
    advanceFrames(3)
}

/** The node's layer alpha, summed over every texel. */
function coverage(id: string): number {
    const session = getPaintSession(id)
    if (!session) throw new Error(`no paint session for ${id}`)
    const handle = magerie.canvas!.get(session.canvasId)!
    const tex = magerie.gpu!.readbackTexture(handle.layerTextureId(handle.listLayers()[0]))!
    let sum = 0
    for (let i = 3; i < tex.data.length; i += 4) sum += tex.data[i]
    return sum
}

describe("A mouse paints at pressure 1.0 (#861)", () => {
    test("a stroke with no pressure paints like 1.0, not like 0.5", () => {
        mountTestHarness(<Board graph={{ nodes: [imageNode("none", 40), imageNode("full", 300), imageNode("half", 560)], connections: [] }} />)
        advanceFrames(3)
        click("set-tool-brush")
        flushAll()

        mouseStroke("none", undefined)
        mouseStroke("full", 1)
        mouseStroke("half", 0.5)
        const none = coverage("none")
        const full = coverage("full")
        const half = coverage("half")

        // Liveness: the strokes landed, and this brush maps pressure, so a
        // wrong default would show.
        expect(`half ${half > 0 ? "painted" : "empty"}`).toBe("half painted")
        expect(half < full * 0.9).toBe(true)
        expect(`no pressure ${none}, 1.0 ${full}, 0.5 ${half}`).toBe(`no pressure ${full}, 1.0 ${full}, 0.5 ${half}`)
    })
})
