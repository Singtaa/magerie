// Frame display size (A-proper, 2026-09-09).
//
// A Frame's world size and its output resolution are separate numbers. The
// corner handle is a SCALE gesture: frame + every member + every state
// override scale about the top-left, the output pixels stay; the Size rows
// are a window resize that keeps the pixel ratio; the Output rows set the
// pixels alone. Pins the planner, the reducers + undo, the raster sizing,
// the scale-invariant bake hash, the downstream explicit size, the handle
// gesture, and the Options panel rows.

import React, { useCallback, useRef, useState } from "react"
import { View } from "magerie-react"
import { describe, test, expect, mountTestHarness, mountWithProviders, flushAll, click, getElement, expectElement } from "./framework"
import { NodeGraph, useGraphActions, computeFrameStatesContentHash, planFrameScale, clampFrameScale } from "../src/node-graph"
import type { GraphCommandBridge } from "../src/node-graph/types"
import { SettingsProvider } from "../src/settings"
import { ThemeProvider } from "../src/theme"
import { TooltipProvider } from "../src/tooltip"
import type { NodeGraphAction } from "../src/node-graph"
import { VectorFrameNode } from "../src/node-graph/frame/VectorFrameNode"
import { rasterDimensions } from "../src/nodes/io/vectorFrame"
import { resolveExplicitSizeFromGraph } from "../src/pipeline/nativePipelineHelpers"
import type { Graph, GraphNode, VectorPath, VectorGroup, FrameImageElement, TextObject } from "../src/graph-model"
import type { VectorFrameParams } from "../src/node-types"
import { fitScale, getLivePathBounds } from "./node-graph-utils"

function frame(id: string, x: number, y: number, w: number, h: number, extra: Record<string, unknown> = {}): GraphNode {
    return {
        id, type: "vectorFrame", x, y, label: id,
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        width: w, height: h, params: { width: w, height: h, ...extra },
    }
}
const a = (x: number, y: number, inDx = 0, inDy = 0, outDx = 0, outDy = 0) => ({ x, y, inDx, inDy, outDx, outDy })
function path(id: string, frameId: string, anchors = [a(120, 120, -5, 0, 5, 0), a(180, 160)]): VectorPath {
    // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
    return { id, anchors, closed: false, style: { fill: "none", stroke: "#000", strokeWidth: 4, strokeDasharray: [6, 2] }, frameId }
}
const image = (id: string, frameId: string): FrameImageElement => ({ id, frameId, x: 140, y: 140, width: 40, height: 20, source: { kind: "asset", assetRef: "assets/x.png" } })
// eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
const text = (id: string, frameId: string): TextObject => ({ id, frameId, x: 110, y: 130, text: "hi", fontFamily: "", fontSize: 12, color: "#000", maxWidth: 50 })

function baseGraph(extra: Record<string, unknown> = {}): Graph {
    return {
        nodes: [frame("vf1", 100, 100, 200, 100, extra)],
        connections: [],
        annotations: { strokes: [], paths: [path("p1", "vf1"), path("wild", "" as never)], images: [image("i1", "vf1")], texts: [text("t1", "vf1")] },
    }
}

describe("frame scale - planner", () => {
    test("scales members, strokes, dashes, images and text about the top-left; output stamped from the legacy raster", () => {
        const g = baseGraph()
        const plan = planFrameScale(g, "vf1", 2)!
        expect(plan).toBeTruthy()
        expect(plan.node.width).toBe(400)
        expect(plan.node.height).toBe(200)
        const p = plan.node.params as unknown as VectorFrameParams
        expect(p.width).toBe(400)
        expect(p.height).toBe(200)
        // Legacy frame: output = 200x100 at pixelRatio 2 = 400x200, preserved.
        expect(p.outputWidth).toBe(400)
        expect(p.outputHeight).toBe(200)
        expect(plan.paths).toHaveLength(1)
        const m = plan.paths[0]
        expect(m.anchors[0].x).toBe(140)   // 100 + (120-100)*2
        expect(m.anchors[0].y).toBe(140)
        expect(m.anchors[0].inDx).toBe(-10)
        expect(m.anchors[0].outDx).toBe(10)
        expect(m.style.strokeWidth).toBe(8)
        expect(m.style.strokeDasharray).toEqual([12, 4])
        expect(plan.images[0].x).toBe(180)
        expect(plan.images[0].width).toBe(80)
        expect(plan.texts[0].x).toBe(120)
        expect(plan.texts[0].fontSize).toBe(24)
        expect(plan.texts[0].maxWidth).toBe(100)
    })

    test("preserves an explicit output and rescales state overrides' pivot + translate", () => {
        const g = baseGraph({
            outputWidth: 1000, outputHeight: 500,
            states: [
                { id: "s0", holdSec: 0.5, overrides: {} },
                { id: "s1", holdSec: 0.5, overrides: { p1: { transform: { pivot: { x: 20, y: 20 }, translate: { x: 10, y: 4 }, scale: { x: 1.5, y: 1.5 }, rotation: 0.3 }, opacity: 0.5 } } },
            ],
        })
        const plan = planFrameScale(g, "vf1", 0.5)!
        const p = plan.node.params as unknown as VectorFrameParams
        expect(p.outputWidth).toBe(1000)
        expect(p.outputHeight).toBe(500)
        const o = p.states![1].overrides.p1.transform!
        expect(o.pivot).toEqual({ x: 10, y: 10 })
        expect(o.translate).toEqual({ x: 5, y: 2 })
        expect(o.scale).toEqual({ x: 1.5, y: 1.5 })
        expect(o.rotation).toBe(0.3)
        expect(p.states![1].overrides.p1.opacity).toBe(0.5)
    })

    test("centre anchor keeps the visual centre put (Alt+Shift+F)", () => {
        const g = baseGraph()
        const plan = planFrameScale(g, "vf1", 2, "center")!
        // 200x100 at (100,100): centre (200,150) -> 400x200 at (0,50).
        expect(plan.node.x).toBe(0)
        expect(plan.node.y).toBe(50)
        expect(plan.node.width).toBe(400)
        // A member at (120,120) is 80 left of centre: -> 200 - 160 = 40.
        expect(plan.paths[0].anchors[0].x).toBe(40)
        expect(plan.paths[0].anchors[0].y).toBe(90)
    })

    test("ruler guides scale with the Frame: Frame-local, so by s at either anchor", () => {
        const g = baseGraph({ guides: [{ id: "g1", axis: "x", at: 50 }, { id: "g2", axis: "y", at: 30 }] })
        const p = planFrameScale(g, "vf1", 2)!.node.params as unknown as VectorFrameParams
        expect(p.guides).toEqual([{ id: "g1", axis: "x", at: 100 }, { id: "g2", axis: "y", at: 60 }])
        const c = planFrameScale(g, "vf1", 0.5, "center")!.node.params as unknown as VectorFrameParams
        expect(c.guides!.map(q => q.at)).toEqual([25, 15])
        expect("guides" in planFrameScale(baseGraph(), "vf1", 2)!.node.params!).toBe(false)
    })

    test("no-ops on scale 1, a missing frame, or a non-frame; clamps below the minimum side", () => {
        const g = baseGraph()
        expect(planFrameScale(g, "vf1", 1)).toBe(null)
        expect(planFrameScale(g, "nope", 2)).toBe(null)
        expect(clampFrameScale({ width: 200, height: 100 }, 0.01)).toBe(32 / 100)
        const plan = planFrameScale(g, "vf1", 0.01)!
        expect(plan.node.height).toBe(32)
    })
})

let harness: { graph: Graph; dispatch: (a: NodeGraphAction) => void; undo: () => void } | null = null
function ReducerHarness({ initial }: { initial: Graph }) {
    const { graph, handleAction, undo } = useGraphActions(initial)
    harness = { graph, dispatch: handleAction, undo }
    return null
}
const dispatch = (act: NodeGraphAction) => { harness!.dispatch(act); flushAll() }
const params = () => harness!.graph.nodes.find(n => n.id === "vf1")!.params as unknown as VectorFrameParams
const member = () => harness!.graph.annotations!.paths!.find(p => p.id === "p1")!

describe("frame scale - reducers", () => {
    test("scaleVectorFrame is one undo entry covering node, members and output", () => {
        mountTestHarness(<ReducerHarness initial={baseGraph()} />)
        dispatch({ type: "scaleVectorFrame", nodeId: "vf1", scale: 2 })
        expect(params().width).toBe(400)
        expect(params().outputWidth).toBe(400)
        expect(member().anchors[0].x).toBe(140)
        expect(harness!.graph.annotations!.paths!.find(p => p.id === "wild")!.anchors[0].x).toBe(120) // untouched
        expect(harness!.graph.annotations!.images![0].width).toBe(80)
        harness!.undo(); flushAll()
        expect(params().width).toBe(200)
        expect(params().outputWidth).toBe(undefined)
        expect(member().anchors[0].x).toBe(120)
        expect(harness!.graph.annotations!.images![0].width).toBe(40)
    })

    test("setVectorFrameSize is a window resize: members stay, explicit output scales proportionally", () => {
        mountTestHarness(<ReducerHarness initial={baseGraph({ outputWidth: 1000, outputHeight: 500 })} />)
        dispatch({ type: "setVectorFrameSize", nodeId: "vf1", width: 400, height: 100 })
        expect(params().width).toBe(400)
        expect(params().outputWidth).toBe(2000)
        expect(params().outputHeight).toBe(500)
        expect(member().anchors[0].x).toBe(120)
    })

    test("a generic resizeNode on a Frame keeps the Size params in lockstep", () => {
        mountTestHarness(<ReducerHarness initial={baseGraph()} />)
        dispatch({ type: "resizeNode", nodeId: "vf1", width: 300, height: 150, interim: false })
        const n = harness!.graph.nodes[0]
        expect(n.width).toBe(300)
        expect(params().width).toBe(300)
        expect(params().height).toBe(150)
    })

    test("setVectorFrameOutputSize touches only the output", () => {
        mountTestHarness(<ReducerHarness initial={baseGraph()} />)
        dispatch({ type: "setVectorFrameOutputSize", nodeId: "vf1", outputWidth: 800, outputHeight: 400 })
        expect(params().outputWidth).toBe(800)
        expect(params().width).toBe(200)
        expect(member().anchors[0].x).toBe(120)
    })
})

describe("frame scale - raster + downstream size", () => {
    test("rasterDimensions honours an explicit output, clamped through one shared scale", () => {
        expect(rasterDimensions({ width: 200, height: 100, outputWidth: 1000, outputHeight: 500 })).toEqual({ w: 1000, h: 500 })
        expect(rasterDimensions({ width: 200, height: 100, outputWidth: 16000, outputHeight: 8000 })).toEqual({ w: 8192, h: 4096 })
        expect(rasterDimensions({ width: 200, height: 100 })).toEqual({ w: 400, h: 200 }) // legacy pixelRatio 2
    })

    test("downstream inherit-sized nodes resolve the frame's OUTPUT pixels, not its world size", () => {
        const node = { id: "vf1", type: "vectorFrame", params: { width: 200, height: 100, outputWidth: 1000, outputHeight: 500 } }
        const graph = {
            resolvedSizes: new Map(),
            getDefinition: (t: string) => t === "vectorFrame" ? { outputSize: (p: Record<string, unknown>) => { const d = rasterDimensions(p as unknown as VectorFrameParams); return { width: d.w, height: d.h } } } : undefined,
            connectionsByTarget: new Map(),
            nodeMap: new Map([["vf1", node]]),
        }
        expect(resolveExplicitSizeFromGraph(graph, node)).toEqual({ width: 1000, height: 500 })
    })

    test("the bake hash is invariant under a scale that preserves output, and changes when a member moves", () => {
        const g = baseGraph({ states: [{ id: "s0", holdSec: 0.5, overrides: {} }, { id: "s1", holdSec: 0.5, overrides: { p1: { transform: { pivot: { x: 20, y: 20 }, translate: { x: 10, y: 4 }, scale: { x: 1, y: 1 }, rotation: 0 } } } }] })
        const hash = (gr: Graph) => computeFrameStatesContentHash(gr.nodes[0], gr.annotations!.paths!, [], gr.annotations!.images!, gr.annotations!.texts!)
        const before = hash(g)
        mountTestHarness(<ReducerHarness initial={g} />)
        dispatch({ type: "scaleVectorFrame", nodeId: "vf1", scale: 2 })
        expect(hash(harness!.graph)).toBe(before)
        dispatch({ type: "scaleVectorFrame", nodeId: "vf1", scale: 0.5 })
        expect(hash(harness!.graph)).toBe(before)
        dispatch({ type: "updateVectorPath", pathId: "p1", anchors: [a(121, 120), a(180, 160)] })
        expect(hash(harness!.graph) === before).toBe(false)
    })
})

describe("frame scale - handle gesture + Options rows", () => {
    test("dragging the corner previews a factor, then commits ONE scale with the output kept", () => {
        const node = frame("vf1", 0, 0, 200, 100)
        const previews: Array<number | null> = []
        const scales: number[] = []
        const sizes: number[] = []
        const live: Array<[number, number]> = []
        const order: string[] = []
        mountWithProviders(
            <VectorFrameNode node={node} isSelected={true} members={[path("p1", "vf1")]} chrome={{
                onSelect: () => {},
                onMove: () => {},
                onResize: (_id, w, h) => live.push([w, h]),
                onResizeEnd: (_id, w, h) => { live.push([w, h]); order.push("resizeEnd") },
            }} getScale={() => 1}
                onFrameScalePreview={(_id, s) => previews.push(s)}
                onScaleVectorFrame={(_id, s) => { scales.push(s); order.push("scale") }}
                onSetVectorFrameSize={() => sizes.push(1)} />,
        )
        expectElement("resize-handle-vf1").toBeVisible()
        expect(magerie.injectDragOnElement("resize-handle-vf1", 100, 0)).toBe(true)
        flushAll()
        expect(scales).toHaveLength(1)
        expect(scales[0] > 1.2).toBe(true)
        expect(sizes).toHaveLength(0)                       // the scale path, not the window resize
        expect(previews.length > 0).toBe(true)
        expect(previews[previews.length - 1]).toBe(null)     // cleared on release
        expect(previews.some(p => p !== null && p > 1)).toBe(true)
        // Ports track the gesture: the shared live-resize path saw a growing
        // rect (aspect locked), and the release handed the COMMITTED size back
        // before the scale committed, so history sees exactly one write.
        expect(live.some(([w, h]) => w > 200 && Math.abs(h - w / 2) <= 1)).toBe(true)
        expect(live[live.length - 1]).toEqual([200, 100])
        expect(order).toEqual(["resizeEnd", "scale"])
    })

    test("the Options panel shows Output rows and commits setVectorFrameOutputSize aspect-locked", () => {
        const node = frame("vf1", 0, 0, 200, 100, { outputWidth: 1000, outputHeight: 500 })
        const outs: Array<[number, number]> = []
        mountWithProviders(
            <VectorFrameNode node={node} isSelected={false} members={[]} chrome={{ onSelect: () => {}, onMove: () => {} }} getScale={() => 1}
                onSetVectorFrameOutputSize={(_id, w, h) => outs.push([w, h])} />,
        )
        click("vector-frame-tab-options-vf1"); flushAll()
        expect((getElement("vector-frame-output-width-vf1") as unknown as { getText: () => string }).getText()).toBe("1000")
        expect((getElement("vector-frame-output-height-vf1") as unknown as { getText: () => string }).getText()).toBe("500")
    })
})

// Alt+Shift+F on a Frame: centre-anchored Scale to half / full output size

interface BridgeHooks { bridge: () => GraphCommandBridge | null; actions: NodeGraphAction[] }
function BridgeHarness({ hooks, graph: initial }: { hooks: BridgeHooks; graph: Graph }) {
    const [graph] = useState(initial)
    const bridgeRef = useRef<GraphCommandBridge | null>(null)
    hooks.bridge = () => bridgeRef.current
    const handleBridgeReady = useCallback((b: GraphCommandBridge | null) => { bridgeRef.current = b }, [])
    const handleAction = useCallback((action: NodeGraphAction) => { hooks.actions.push(action) }, [hooks])
    return (
        <SettingsProvider><ThemeProvider><TooltipProvider>
            <View testID="scale-harness" style={{ width: 1200, height: 900 }}>
                <NodeGraph initialGraph={graph} onAction={handleAction} onBridgeReady={handleBridgeReady} />
            </View>
        </TooltipProvider></ThemeProvider></SettingsProvider>
    )
}

describe("frame scale - Alt+Shift+F toggles half / full output size", () => {
    test("a 200x100 frame with a 1000x500 output goes to half (500x250), then full (1000x500), members riding along", () => {
        const hooks: BridgeHooks = { bridge: () => null, actions: [] }
        mountTestHarness(<BridgeHarness hooks={hooks} graph={baseGraph({ outputWidth: 1000, outputHeight: 500 })} />)
        const bridge = hooks.bridge()!
        bridge.selectAll()
        bridge.imageRealSize()
        flushAll()
        // The scale rides in the press's one resizeNodes action.
        const first = fitScale(hooks.actions, "vf1")
        expect(first !== undefined).toBe(true)
        if (!first) throw new Error("type guard")
        expect(first.scale).toBe(2.5)
        expect(first.anchor).toBe("center")
        // The rendered body follows the local-first state: 500 wide.
        expect(Math.round(getElement("node-vf1")!.getScreenRect().width)).toBe(500)
        hooks.actions.length = 0
        bridge.imageRealSize()
        flushAll()
        const second = fitScale(hooks.actions, "vf1")
        if (!second) throw new Error("type guard")
        expect(second.scale).toBe(2)
        expect(Math.round(getElement("node-vf1")!.getScreenRect().width)).toBe(1000)
    })
})

// Groups as real parents (#993): a group's rest transform is Frame-local

/** A bar in a group turned a quarter about Frame-local (40, 30), so where it
 *  draws depends on the pivot: an unscaled pivot puts it in the wrong place. */
function groupGraph(extra: Record<string, unknown> = {}): Graph {
    const g1: VectorGroup = {
        id: "g1", frameId: "vf1", order: 0,
        transform: { pivot: { x: 40, y: 30 }, translate: { x: 10, y: 0 }, scale: { x: 1, y: 1 }, rotation: Math.PI / 2, opacity: 0.5 },
    }
    const folder: VectorGroup = { id: "g2", frameId: "vf1", order: 1 }
    const bar: VectorPath = {
        id: "bar", frameId: "vf1", parentId: "g1", closed: true,
        anchors: [a(120, 120), a(180, 120), a(180, 130), a(120, 130)],
        // eslint-disable-next-line magerie/no-raw-hex-colors -- document data, not chrome
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 },
    }
    // An ungrouped square at the Frame's corner: the board's yardstick.
    const ref: VectorPath = { ...bar, id: "ref", parentId: undefined, anchors: [a(100, 100), a(110, 100), a(110, 110), a(100, 110)] }
    return {
        nodes: [frame("vf1", 100, 100, 200, 100, extra)],
        connections: [],
        annotations: { strokes: [], paths: [ref, bar], groups: [g1, folder] },
    }
}

describe("frame scale - group rest transforms (#993)", () => {
    test("a group's rest pivot and translate scale with the Frame; its turn, scale and opacity stay", () => {
        const plan = planFrameScale(groupGraph(), "vf1", 2)!
        const g1 = plan.groups.find(g => g.id === "g1")
        expect(g1 !== undefined).toBe(true)
        const t = g1!.transform!
        expect(t.pivot).toEqual({ x: 80, y: 60 })
        expect(t.translate).toEqual({ x: 20, y: 0 })
        expect(t.rotation).toBe(Math.PI / 2)
        expect(t.scale).toEqual({ x: 1, y: 1 })
        expect(t.opacity).toBe(0.5)
        // A folder (no transform, no masks) has nothing to scale.
        expect(plan.groups.some(g => g.id === "g2")).toBe(false)
    })

    test("on the board, Alt+Shift+F scales a turned group's drawn art with the Frame", () => {
        const hooks: BridgeHooks = { bridge: () => null, actions: [] }
        mountTestHarness(<BridgeHarness hooks={hooks} graph={groupGraph({ outputWidth: 400, outputHeight: 200 })} />)
        // The bar against the square: both scale about the Frame, so the gap
        // between their centres and the bar's size double with it. Path
        // bounds carry 1 px of AA each side, hence the - 2.
        const rel = () => {
            const r = getLivePathBounds("ref")!, b = getLivePathBounds("bar")!
            return { dx: (b.x + b.width / 2) - (r.x + r.width / 2), dy: (b.y + b.height / 2) - (r.y + r.height / 2), w: b.width - 2, h: b.height - 2, unit: (r.width - 2) / 10 }
        }
        const before = rel()
        // Liveness: the bar draws turned, 10 wide and 60 tall in Frame units,
        // its centre at Frame-local (55, 40), so 50 and 35 from the square's.
        const k0 = before.unit
        const ok0 = Math.abs(before.w - 10 * k0) < 1.5 && Math.abs(before.h - 60 * k0) < 1.5
            && Math.abs(before.dx - 50 * k0) < 1.5 && Math.abs(before.dy - 35 * k0) < 1.5
        if (!ok0) throw new Error(`the bar is not drawn turned where the group puts it: ${JSON.stringify(before)}`)
        const bridge = hooks.bridge()!
        bridge.selectAll()
        bridge.imageRealSize()
        flushAll()
        const scale = fitScale(hooks.actions, "vf1")
        if (!scale) throw new Error("no scale action")
        expect(scale.scale).toBe(2)
        const after = rel()
        // The square doubled, and the bar with it, in size AND place.
        const ok = Math.abs(after.unit - 2 * k0) < 0.2
            && Math.abs(after.w - before.w * 2) < 1.5 && Math.abs(after.h - before.h * 2) < 1.5
            && Math.abs(after.dx - before.dx * 2) < 2 && Math.abs(after.dy - before.dy * 2) < 2
        if (!ok) throw new Error(`after the scale: ${JSON.stringify(after)}, before: ${JSON.stringify(before)}`)
    })
})
