// Alt-to-pick. With Brush, Eraser or Smudge active, holding Alt (Option on
// the Mac) turns the cursor into an eyedropper, and a click or pen tap takes
// the colour under it into the brush colour. No stroke starts. Releasing Alt
// gives the tool back.
//
// Pins, on the real board + pipeline + native paint sessions:
//   1. the pick reads what the Image node SHOWS: every visible layer over the
//      paper (the active layer here is empty)
//   2. a viewer Image node shows its upstream, and the pick reads that as a
//      straight colour; its letterbox and a clear pixel pick nothing
//   3. empty board picks nothing, blank paper picks white; no pick paints
//   4. Eraser and Smudge pick too; Clone keeps Alt-click for its source
//   5. a pen tap picks like a click
//   6. holding Alt shows the eyedropper cursor, releasing it the brush ring

import React, { useEffect, useRef, useState } from "react"
import { describe, test, expect, mountTestHarness, flushAll, advanceFrames, getElement, stubNative, pointerSequence } from "./framework"
import { View } from "magerie-react"
import { NodeGraph, useGraphActions, createGraphNode } from "../src/node-graph"
import type { Graph, GraphNode, ToolMode } from "../src/node-graph"
import { usePipeline } from "../src/pipeline"
import type { UsePipelineResult, ExecutableNode } from "../src/pipeline"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { createDefaultLayer } from "../src/nodes"
import type { BrushSettings } from "../src/brush"

const emptyRegistry = new CommandRegistry<{}>()

type Rgb = { r: number; g: number; b: number }

const INK: Rgb = { r: 0.6, g: 0.2, b: 0.2 }
/** INK at half opacity over the canvas's white paper. */
const INK_ON_PAPER: Rgb = { r: 0.8, g: 0.6, b: 0.6 }
/** Half-transparent: the pick gives the straight colour, #3366cc. */
const SOLID = "#3366cc80"

function brush(color: Rgb, opacity: number): BrushSettings {
    return {
        size: 24, color, opacity, spacing: 0.1, blendMode: "normal",
        dynamics: { size: { min: 1.0, max: 1.0, curve: 1.0 } }, smoothing: 0,
    }
}

const sleep = async (ms: number): Promise<void> => {
    for (let i = 0, n = Math.max(1, Math.ceil(ms / 16)); i < n; i++) { advanceFrames(1); await Promise.resolve() }
}

//   img: a canvas with two layers, the second (empty) one active once painted
//   sc -> view: a Solid Color feeding a viewer Image node
function boardGraph(): Graph {
    const img = createGraphNode({ type: "image", id: "img", x: 60, y: 120 })
    img.width = 320
    img.height = 320
    const params = img.params as { layers: Array<Record<string, unknown>>; activeLayerId: string; canvasWidth?: number; canvasHeight?: number }
    params.canvasWidth = 512
    params.canvasHeight = 512
    params.layers.push(createDefaultLayer("Empty") as unknown as Record<string, unknown>)
    const sc = createGraphNode({ type: "solidColor", id: "sc", x: 460, y: 120 })
    Object.assign(sc.params as Record<string, unknown>, { color: SOLID, width: 64, height: 64 })
    const view = createGraphNode({ type: "image", id: "view", x: 760, y: 120 })
    view.width = 240
    view.height = 240
    return {
        nodes: [img, sc, view],
        connections: [{ id: "c1", fromNodeId: "sc", fromPortId: "sc-out-image", toNodeId: "view", toPortId: "view-in-image" }],
    }
}

interface Api {
    pipe: UsePipelineResult
    graph: () => Graph
    setTool: (t: ToolMode) => void
    setBrush: (b: BrushSettings) => void
    setActiveLayer: (layerId: string) => void
    setSolid: (color: string) => Promise<void>
}

const probe = { picks: [] as Rgb[], strokes: 0, api: null as Api | null }

function Harness({ initialGraph }: { initialGraph: Graph }) {
    const pipe = usePipeline({ autoExecute: false, debounceMs: 0 })
    const [tool, setTool] = useState<ToolMode>("brush")
    const [settings, setBrush] = useState<BrushSettings>(brush(INK, 1))
    const { graph, handleAction } = useGraphActions(initialGraph, {
        onActionApplied: (action) => {
            if (action.type === "paramChange") pipe.updateNodeParams(action.nodeId, { [action.paramKey]: action.value } as Record<string, unknown>)
        },
    })
    const graphRef = useRef(graph)
    graphRef.current = graph
    useEffect(() => {
        pipe.setGraph(initialGraph.nodes.map(n => ({ ...n, params: (n.params ?? {}) as ExecutableNode["params"] }) as ExecutableNode), initialGraph.connections)
        probe.api = {
            pipe,
            graph: () => graphRef.current,
            setTool,
            setBrush,
            setActiveLayer: (layerId) => handleAction({ type: "paramChange", nodeId: "img", paramKey: "activeLayerId", value: layerId, interim: false }),
            setSolid: async (color) => {
                handleAction({ type: "paramChange", nodeId: "sc", paramKey: "color", value: color, interim: false })
                await pipe.execute()
            },
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View testID="harness-root" style={{ width: 1200, height: 900 }}>
                        <NodeGraph
                            initialGraph={graph}
                            toolMode={tool}
                            onAction={handleAction}
                            playbackStore={pipe.playbackStore}
                            getNodeInstanceState={pipe.getNodeInstanceState}
                            setNodeInstanceState={pipe.setNodeInstanceState}
                            brushSettings={settings}
                            onPickColor={(c: Rgb) => { probe.picks.push(c) }}
                            onPaintStroke={(nodeId, paintVersion) => {
                                probe.strokes++
                                handleAction({ type: "paramChange", nodeId, paramKey: "paintVersion", value: paintVersion, interim: false, transient: true })
                            }}
                            onRegisterPaintCanvas={(nodeId, textureId, stateKey) => {
                                pipe.setNodeInstanceState(nodeId, stateKey ?? "paintCanvasTextureId", textureId)
                            }}
                        />
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function centre(testId: string, dx = 0, dy = 0): { x: number; y: number } {
    const r = getElement(testId)!.getScreenRect()
    return { x: r.x + r.width / 2 + dx, y: r.y + r.height / 2 + dy }
}

// A pen-classified stroke (no synthetic mouse taper) across the canvas centre.
function stroke(): void {
    const c = centre("node-img")
    const pen = { pressure: 1, tiltX: 0.0001, tiltY: 0 }
    pointerSequence([{ type: "down", x: c.x - 100, y: c.y, ...pen }])
    for (let i = 1; i <= 20; i++) {
        pointerSequence([{ type: "move", x: c.x - 100 + i * 10, y: c.y, ...pen }])
    }
    pointerSequence([{ type: "up", x: c.x + 100, y: c.y, ...pen }])
}

function altClick(p: { x: number; y: number }, pen = false): void {
    const opts = { modifiers: magerie.Modifier.Alt, ...(pen ? { pressure: 0.6, tiltX: 0.0001, tiltY: 0 } : {}) }
    pointerSequence([{ type: "down", x: p.x, y: p.y, ...opts }])
    pointerSequence([{ type: "up", x: p.x, y: p.y, ...opts }])
}

function near(c: Rgb | undefined, want: Rgb): string {
    if (!c) return "no pick"
    const off = Math.max(Math.abs(c.r - want.r), Math.abs(c.g - want.g), Math.abs(c.b - want.b)) * 255
    return off <= 3 ? "matches" : `off by ${off.toFixed(1)}/255: ${JSON.stringify(c)}`
}

const hex = (h: string): Rgb => ({ r: parseInt(h.slice(1, 3), 16) / 255, g: parseInt(h.slice(3, 5), 16) / 255, b: parseInt(h.slice(5, 7), 16) / 255 })

async function mountBoard(): Promise<Api> {
    probe.picks = []
    probe.strokes = 0
    probe.api = null
    mountTestHarness(<Harness initialGraph={boardGraph()} />)
    advanceFrames(3)
    flushAll()
    const api = probe.api!
    await api.pipe.execute()
    await sleep(100)
    return api
}

/** Half-opacity ink on the first layer, then the empty layer made active. */
async function paintThenEmptyLayerActive(api: Api): Promise<void> {
    api.setBrush(brush(INK, 0.5))
    flushAll()
    stroke()
    await sleep(100)
    expect(probe.strokes).toBe(1)   // liveness: the stroke landed
    const layers = (api.graph().nodes.find(n => n.id === "img")!.params as { layers: Array<{ id: string }> }).layers
    api.setActiveLayer(layers[1].id)
    await sleep(50)
    expect((api.graph().nodes.find(n => n.id === "img")!.params as { activeLayerId: string }).activeLayerId).toBe(layers[1].id)
}

describe("Alt-to-pick", () => {
    test("picks what the canvas shows, every layer over the paper, and paints nothing", async () => {
        const api = await mountBoard()
        await paintThenEmptyLayerActive(api)
        api.setBrush(brush({ r: 0, g: 1, b: 0 }, 1))
        flushAll()

        altClick(centre("node-img"))
        expect(probe.picks.length).toBe(1)
        expect(near(probe.picks[0], INK_ON_PAPER)).toBe("matches")
        expect(probe.strokes).toBe(1)

        // Releasing Alt gives the brush back: a plain stroke paints.
        stroke()
        await sleep(100)
        expect(probe.strokes).toBe(2)
    })

    test("a viewer shows its upstream, and that is what it picks; its letterbox and a clear pixel pick nothing", async () => {
        const api = await mountBoard()
        // Liveness: the viewer has the Solid Color's output.
        expect(api.pipe.playbackStore.getSnapshot().nodeOutputTextures.get("view")).toBeDefined()
        altClick(centre("node-view"))
        // The straight colour, though the pixel is half transparent.
        expect(near(probe.picks[0], hex("#3366cc"))).toBe("matches")
        // 64 px of colour in a 240 px node never upscales: the corner is letterbox.
        altClick(centre("node-view", -100, -100))
        expect(probe.picks.length).toBe(1)
        // A clear colour has nothing to pick.
        await api.setSolid("#ff000000")
        await sleep(100)
        altClick(centre("node-view"))
        expect(probe.picks.length).toBe(1)
        // Liveness: an opaque colour picks again, so the clear one was live.
        await api.setSolid("#00ff00")
        await sleep(100)
        altClick(centre("node-view"))
        expect(probe.picks.length).toBe(2)
        expect(near(probe.picks[1], hex("#00ff00"))).toBe("matches")
    })

    test("empty board picks nothing, blank paper picks white", async () => {
        await mountBoard()
        const img = getElement("node-img")!.getScreenRect()
        altClick({ x: img.x + img.width + 60, y: img.y + 40 })
        expect(probe.picks.length).toBe(0)
        const spot = centre("node-img", 0, 120)
        altClick(spot)
        await sleep(50)
        expect(near(probe.picks[0], { r: 1, g: 1, b: 1 })).toBe("matches")
        expect(probe.strokes).toBe(0)
        // Liveness: the same click without Alt paints there.
        pointerSequence([{ type: "down", x: spot.x, y: spot.y }])
        pointerSequence([{ type: "up", x: spot.x, y: spot.y }])
        await sleep(50)
        expect(probe.strokes).toBe(1)
    })

    test("Eraser and Smudge pick too; Clone keeps Alt-click for its source", async () => {
        const api = await mountBoard()
        stroke()
        await sleep(100)
        for (const tool of ["eraser", "smudge"] as const) {
            api.setTool(tool)
            flushAll()
            altClick(centre("node-img"))
        }
        expect(probe.picks.map(c => near(c, INK))).toEqual(["matches", "matches"])
        expect(probe.strokes).toBe(1)
        api.setTool("clone")
        flushAll()
        altClick(centre("node-img"))
        expect(probe.picks.length).toBe(2)
    })

    test("a pen tap picks like a click", async () => {
        await mountBoard()
        stroke()
        await sleep(100)
        altClick(centre("node-img"), true)
        expect(near(probe.picks[0], INK)).toBe("matches")
        expect(probe.strokes).toBe(1)
    })

    test("holding Alt shows the eyedropper cursor; releasing it, the brush ring", async () => {
        const calls: Array<{ w: number; h: number; hx: number; hy: number }> = []
        const real = magerie.setCustomCursor
        stubNative(magerie, "setCustomCursor", (data: ArrayBuffer, w: number, h: number, hx: number, hy: number, scale?: number) => {
            calls.push({ w, h, hx, hy })
            real.call(magerie, data, w, h, hx, hy, scale)
        })
        const api = await mountBoard()
        const centred = (c: { w: number; h: number; hx: number; hy: number } | undefined) =>
            !!c && Math.abs(c.hx - c.w / 2) <= 1 && Math.abs(c.hy - c.h / 2) <= 1
        // Liveness: the brush shows its ring, hotspot in the middle.
        expect(centred(calls[calls.length - 1])).toBe(true)

        magerie.injectModifierState(magerie.Modifier.Alt)
        await sleep(50)
        const dropper = calls[calls.length - 1]
        // The eyedropper's hotspot is its tip, at the bottom left.
        expect(dropper.hx < dropper.w / 4 && dropper.hy > (dropper.h * 3) / 4).toBe(true)

        magerie.injectModifierState(0)
        await sleep(50)
        expect(centred(calls[calls.length - 1])).toBe(true)

        // Clone keeps its ring under Alt.
        api.setTool("clone")
        await sleep(50)
        const n = calls.length
        magerie.injectModifierState(magerie.Modifier.Alt)
        await sleep(50)
        expect(calls.slice(n).some(c => c.hx < c.w / 4)).toBe(false)
        magerie.injectModifierState(0)
        await sleep(20)
    })
})
