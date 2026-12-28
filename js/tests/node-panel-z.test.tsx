// Node panels draw above the board (#750).
//
// A panel a node opens rendered inside that node's slot, so it stacked at the
// node's z. Three field cases from the hero video plans (6 and 17 Oct):
//   G8: a Frame's own art (one stride step above its body) covered the
//       Frame's panel, so the ease card's Linear button was dead over the
//       shapes.
//   I1: a Video Monitor placed below a Video Timeline covered the Timeline's
//       Inspector, so its Loop toggle did nothing.
//   E6: a Directional Warp placed below the mask's Image node covered its
//       Layers popover, so + and the rows took the Warp's presses instead.
//   D5: with the lasso on (as a committed paste leaves it), the lasso's
//       board-wide input layer took every press on the Layers popover. Pen
//       and Laser have the same kind of layer.
// The press lands on whatever is on top, so each case asks the hit test what
// a press at the panel's centre reaches, after proving the other content
// really is there to cover it.

import React, { useRef, useState } from "react"
import { View, Pressable } from "magerie-react"
import type { DesignTool } from "../src/components"
import type { ToolMode } from "../src/node-graph"
import { ActionLog } from "../src/actions"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { KeybindingsProvider } from "../src/keybindings"
import { SettingsProvider } from "../src/settings"
import { paintStroke } from "./node-graph-utils"
import { describe, test, expect, mountTestHarness, flushAll, click, clickAt, getRect, advanceFrames, elementExists, settle, wallSleep, pointerSequence } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { NodeGraph, createGraphNode } from "../src/node-graph"
import { videoTimelineHeight } from "../src/node-graph/videoNodeShared"
import { PILL_BELOW_GAP, NODE_TITLE_PILL_HEIGHT } from "../src/node-graph/Node"
import { IMAGE_TITLE_PILL_HEIGHT } from "../src/node-graph/ImageNodePillBlock"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"
import type { VideoTimelineParams } from "../src/video"

const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })

function rectPath(id: string, frameId: string, x: number, y: number, w: number, h: number): VectorPath {
    return { id, anchors: [A(x, y), A(x + w, y), A(x + w, y + h), A(x, y + h)], closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId }
}

const hasRect = (id: string) => { try { return getRect(id).width > 0 } catch { return false } }

/** What a press at (x, y) reaches: the testID chain, deepest first. */
const pressPath = (x: number, y: number) => magerie.hitTestPath(Math.round(x), Math.round(y))
const center = (id: string) => { const r = getRect(id); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }

function mount(graph: Graph) {
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
    flushAll()
}

describe("a Frame's panel draws above the Frame's own art (#750, hero G8)", () => {
    test("a press on the open Contents panel lands on the panel, not on the art under it", () => {
        // Non-clipping, with a member reaching far left of the frame and down:
        // Contents opens left of the Frame (stopped at the board's left
        // edge, x 8, its top at the Frame's top, y 120), right over it.
        const frame: GraphNode = {
            id: "vf1", type: "vectorFrame", x: 200, y: 120, width: 300, height: 200, label: "vf1",
            inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }],
            params: { width: 300, height: 200, clipContents: false, backgroundColor: "#ffffff" },
        }
        mount({ nodes: [frame], connections: [], annotations: { strokes: [], paths: [rectPath("art", "vf1", 0, 100, 700, 700)] } })

        // The art covers the Frame's pill too: its tab still opens Contents.
        click("vector-frame-tab-hierarchy-vf1")
        flushAll()
        magerie.forceRender()
        expect(hasRect("vector-frame-popover-vf1")).toBe(true)
        const c = center("vector-frame-popover-vf1")
        // Liveness: the panel's centre is inside the art's box (x 0..700,
        // y 100..800), and the art is pickable there: just past the panel's
        // right edge, still over the art, a press reaches the art.
        const r = getRect("vector-frame-popover-vf1")
        expect(c.x > 0 && c.x < 700 && c.y > 100 && c.y < 800).toBe(true)
        expect(r.x + r.width + 20 < 700).toBe(true)
        expect(pressPath(r.x + r.width + 20, c.y)).toContain("vector-path-art")

        expect(pressPath(c.x, c.y)).toContain("vector-frame-popover-vf1")
        expect(pressPath(c.x, c.y)).not.toContain("vector-path-art")
    })
})

describe("a Frame's own art never covers its pill", () => {
    test("art over the pill: the pill shows, takes the press, and its Contents tab opens the panel", () => {
        const frame: GraphNode = {
            id: "vf1", type: "vectorFrame", x: 200, y: 120, width: 300, height: 200, label: "vf1",
            inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }],
            params: { width: 300, height: 200, clipContents: false, backgroundColor: "#ffffff" },
        }
        mount({ nodes: [frame], connections: [], annotations: { strokes: [], paths: [rectPath("art", "vf1", 0, 100, 700, 700)] } })
        magerie.forceRender()
        const tab = "vector-frame-tab-hierarchy-vf1"
        const t = center(tab)
        // Liveness: the art spans the tab's spot (x 0..700, y 100..800).
        expect(t.x > 0 && t.x < 700 && t.y > 100 && t.y < 800).toBe(true)
        expect(pressPath(t.x, t.y + 60)).toContain("vector-path-art")
        // The pill draws over the art: the pill's middle is not the art's red.
        const p = center("node-title-pill-vf1")
        const px = magerie.readPixel(Math.round(p.x), Math.round(p.y))
        expect(px).not.toBeNull()
        expect(`pill middle ${px && px.r > 200 && px.g < 60 && px.b < 60 ? "is the art" : "is the pill"}`).toBe("pill middle is the pill")
        expect(pressPath(t.x, t.y)).toContain(tab)
        expect(hasRect("vector-frame-popover-vf1")).toBe(false)
        click(tab)
        flushAll()
        expect(hasRect("vector-frame-popover-vf1")).toBe(true)
    })
})

function timelineGraph(): Graph {
    const params: VideoTimelineParams = {
        width: 1280, height: 720, fps: 30,
        tracks: [{ clips: [{ id: "c1", sourceGuid: "gA", timelineStart: 0, duration: 5, sourceIn: 0, speed: 1 }] }, { clips: [] }],
    }
    const timeline: GraphNode = {
        id: "vt1", type: "videoTimeline", x: 60, y: 60, width: 500, height: 260, label: "Video Timeline",
        inputs: [{ id: "vt1-in-video-1", name: "Video 1", type: "video" }],
        outputs: [{ id: "vt1-out-video", name: "Video", type: "video" }],
        params: params as unknown as Record<string, unknown>,
    }
    // Later in the document (so above the Timeline), starting just under the
    // Timeline's pill, over where the Inspector opens: the auto-placed
    // Monitor of the field report. (The body takes its height from its lanes.)
    const pillBottom = 60 + videoTimelineHeight(params.tracks) + PILL_BELOW_GAP + NODE_TITLE_PILL_HEIGHT
    const monitor = createGraphNode({ type: "videoMonitor", id: "mon", x: 60, y: pillBottom + 2 })
    monitor.width = 500
    monitor.height = 420
    return { nodes: [timeline, monitor], connections: [] }
}

describe("a Timeline's Inspector draws above a node placed below it (#750, hero I1)", () => {
    test("a press on the open Inspector lands on the Inspector, not on the Monitor under it", async () => {
        mount(timelineGraph())
        await settle("hasRect('timeline-inspector-badge-vt1')", () => hasRect("timeline-inspector-badge-vt1"))

        click("timeline-inspector-badge-vt1")
        await settle("hasRect('timeline-inspector-vt1')", () => hasRect("timeline-inspector-vt1"))
        flushAll()
        magerie.forceRender()
        const c = center("timeline-inspector-vt1")
        // Liveness: the Monitor's body covers the Inspector's centre.
        const m = getRect("node-mon")
        expect(c.x > m.x && c.x < m.x + m.width && c.y > m.y && c.y < m.y + m.height).toBe(true)

        expect(pressPath(c.x, c.y)).toContain("timeline-inspector-vt1")
        expect(pressPath(c.x, c.y)).not.toContain("node-mon")
    })
})

function imageGraph(): Graph {
    // Later in the document (so above the first), starting just under the
    // first node's pill, over where its Layers and History popovers open.
    const img = createGraphNode({ type: "image", id: "img1", x: 200, y: 60 })
    img.width = 240
    img.height = 240
    const pillBottom = 60 + 240 / 2 + ((240 + 12) / 2 + 8) - 8 + IMAGE_TITLE_PILL_HEIGHT
    const below = createGraphNode({ type: "image", id: "img2", x: 0, y: pillBottom + 2 })
    below.width = 700
    below.height = 400
    return { nodes: [img, below], connections: [] }
}

describe("an Image node's Layers and History popovers draw above a node placed below it (#750, hero E6)", () => {
    const cases = [
        { name: "Layers", badge: "node-layers-badge-img1", panel: "layers-popover-img1", target: "layers-add" },
        { name: "History", badge: "node-timelapse-badge-img1", panel: "history-popover-img1", target: "history-popover-img1" },
    ]
    for (const p of cases) {
        test(`a press on the open ${p.name} popover lands on it, not on the node under it`, async () => {
            mount(imageGraph())
            click("node-img1")
            await settle("hasRect(p.badge)", () => hasRect(p.badge))
            click(p.badge)
            await settle("hasRect(p.panel)", () => hasRect(p.panel))
            // Selecting the lower node brings it forward, as a node added or
            // picked after the popover opened is (the Warp in E6).
            // Near its bottom-left corner, clear of the popover.
            const below = getRect("node-img2")
            clickAt(below.x + 20, below.y + below.height - 20)
            flushAll()
            magerie.forceRender()
            expect(hasRect(p.panel)).toBe(true)
            const c = center(p.target)
            // Liveness: the lower node's body covers the press point.
            const m = getRect("node-img2")
            expect(c.x > m.x && c.x < m.x + m.width && c.y > m.y && c.y < m.y + m.height).toBe(true)

            expect(pressPath(c.x, c.y)).toContain(p.target)
            expect(pressPath(c.x, c.y)).not.toContain("node-img2")
        })
    }
})

function ToolBoard({ graph }: { graph: Graph }) {
    const [tool, setTool] = useState<DesignTool>("pointer")
    return (
        <View style={{ flex: 1 }}>
            {(["pointer", "lasso", "pen", "laser-pointer"] as const).map(t => (
                <Pressable key={t} testID={`set-tool-${t}`} onPress={() => setTool(t)}>
                    <View style={{ width: 1, height: 1 }} />
                </Pressable>
            ))}
            <NodeGraphTestWrapper initialGraph={graph} activeDesignTool={tool} initialViewport={{ x: 0, y: 0, scale: 1 }} />
        </View>
    )
}

describe("an open Layers popover takes presses whatever the tool (#750, hero D5)", () => {
    const tools = [
        { tool: "lasso", input: "lasso-input-layer" },
        { tool: "pen", input: "pen-input-layer" },
        { tool: "laser-pointer", input: "laser-pointer-input-layer" },
    ] as const
    for (const t of tools) {
        test(`with ${t.tool} on, a press on the popover's + lands on +, not on the tool's input layer`, async () => {
            magerie.setWindowSize(1100, 900)
            const img = createGraphNode({ type: "image", id: "img1", x: 200, y: 60 })
            img.width = 240
            img.height = 240
            mountTestHarness(<ToolBoard graph={{ nodes: [img], connections: [] }} />)
            flushAll()
            click("node-img1")
            await settle("hasRect('node-layers-badge-img1')", () => hasRect("node-layers-badge-img1"))
            click("node-layers-badge-img1")
            await settle("hasRect('layers-popover-img1')", () => hasRect("layers-popover-img1"))

            click(`set-tool-${t.tool}`)
            flushAll()
            magerie.forceRender()
            // Liveness: the tool's input layer is up and takes a press on
            // empty board.
            expect(pressPath(1000, 800)).toContain(t.input)
            expect(hasRect("layers-popover-img1")).toBe(true)

            const c = center("layers-add")
            expect(pressPath(c.x, c.y)).toContain("layers-add")
            expect(pressPath(c.x, c.y)).not.toContain(t.input)
        })
    }
})

const emptyRegistry = new CommandRegistry<{}>()

/** NodeGraph with the tool and the lasso Transform flag behind buttons, as
 *  the App drives them. */
function TransformBoard({ graph }: { graph: Graph }) {
    const [tool, setTool] = useState<ToolMode>("select")
    const [designTool, setDesignTool] = useState<DesignTool | null>("pointer")
    const [transformActive, setTransformActive] = useState(false)
    const exitIntentRef = useRef<"cancel" | "commit">("cancel")
    const actionLog = useRef(new ActionLog()).current
    const button = (testID: string, onPress: () => void) => (
        <Pressable testID={testID} onPress={onPress}><View style={{ width: 1, height: 1 }} /></Pressable>
    )
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <SettingsProvider>
                    <View style={{ flex: 1 }}>
                        {button("set-tool-brush", () => { setTool("brush"); setDesignTool(null) })}
                        {button("set-tool-pointer", () => { setTool("select"); setDesignTool("pointer") })}
                        {button("set-tool-lasso", () => { setTool("select"); setDesignTool("lasso") })}
                        {button("enter-transform", () => { exitIntentRef.current = "cancel"; setTransformActive(true) })}
                        <View style={{ flex: 1 }}>
                            <NodeGraph
                                initialGraph={graph}
                                actionLog={actionLog}
                                toolMode={tool}
                                activeDesignTool={designTool}
                                lassoTransformActive={transformActive}
                                getLassoTransformExitIntent={() => exitIntentRef.current}
                                onAction={() => {}}
                                initialViewport={{ x: 0, y: 0, scale: 1 }}
                            />
                        </View>
                    </View>
                </SettingsProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

function drag(points: ReadonlyArray<[number, number]>): void {
    pointerSequence([{ type: "down", x: points[0][0], y: points[0][1] }])
    for (let i = 1; i < points.length; ++i) {
        pointerSequence([{ type: "move", x: points[i][0], y: points[i][1] }])
    }
    const last = points[points.length - 1]
    pointerSequence([{ type: "up", x: last[0], y: last[1] }])
    advanceFrames(2)
}

describe("a lasso transform stays modal over an open panel (#750)", () => {
    test("while a selection is being transformed, a press on the Layers popover's + reaches the transform, not +", async () => {
        if (!magerie.gpu || !magerie.lasso) throw new Error("gpu+lasso bindings not bound")
        magerie.setWindowSize(1100, 900)
        const img = createGraphNode({ type: "image", id: "img1", x: 200, y: 60 })
        img.width = 240
        img.height = 240
        mountTestHarness(<TransformBoard graph={{ nodes: [img], connections: [] }} />)
        advanceFrames(3)
        const n = getRect("node-img1")
        const cx = n.x + n.width / 2
        const cy = n.y + n.height / 2

        // Something to lift.
        click("set-tool-brush")
        paintStroke(cx - 10, cy, cx + 10, cy, { steps: 2 })
        advanceFrames(3)

        // The popover opens before the selection exists: a press inside a
        // selection under V moves the pixels instead of selecting the node.
        click("set-tool-pointer")
        click("node-img1")
        await settle("the layers badge", () => hasRect("node-layers-badge-img1"))
        click("node-layers-badge-img1")
        await settle("the layers popover", () => hasRect("layers-popover-img1"))

        click("set-tool-lasso")
        drag([[cx - 40, cy - 30], [cx + 40, cy - 30], [cx + 40, cy + 30], [cx - 40, cy + 30]])
        flushAll()
        magerie.forceRender()
        expect(hasRect("layers-popover-img1")).toBe(true)
        // Liveness: with the lasso on but no transform, + takes the press.
        const c = center("layers-add")
        expect(pressPath(c.x, c.y)).toContain("layers-add")

        click("enter-transform")
        advanceFrames(3)
        magerie.forceRender()
        expect(elementExists("lasso-transform-overlay")).toBe(true)
        expect(pressPath(c.x, c.y)).toContain("lasso-transform-input-layer")
        expect(pressPath(c.x, c.y)).not.toContain("layers-add")
    })
})
