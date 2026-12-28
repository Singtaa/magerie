// Frame chrome + stacking (field 2026-09-12).
//
// Three reports, one cause: a Frame's members render in the global
// committed-paths overlay, which paints above the whole world container, while
// the Frame's own outline and handle live on its node slot inside it.
//   1. "The outline of the Frame node now is mostly hidden."
//   2. "The resizing handle on the bottom right isn't visible anymore."
//   3. "Selecting a node will bring it to the foreground ... isn't working for
//      Frame node. Drag-moving also isn't bringing it to foreground."
//
// The outline moved to FrameChromeLayer (one layer above the members), the
// handle straddles the corner so its outer half is always clear of the
// contents, selection bumps the store's z counter like a drag does, and each
// Frame's member group carries that same zOrder - so raising a Frame raises
// its art, not just its body.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, getText } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { boxSelect, selectNode } from "./node-graph-utils"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"

const SELECTED = { r: 0xc0, g: 0x88, b: 0x20 }   // theme nodeSelected
const A = (x: number, y: number) => ({ x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })

function frame(id: string, x: number, y: number, w: number, h: number, clip: boolean): GraphNode {
    return {
        id, type: "vectorFrame", x, y, width: w, height: h, label: id,
        inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }],
        params: { width: w, height: h, clipContents: clip, backgroundColor: "#ffffff" },
    }
}
/** A member that covers its frame exactly, so it would bury the chrome. */
function cover(id: string, frameId: string, x: number, y: number, w: number, h: number, fill: string): VectorPath {
    return { id, anchors: [A(x, y), A(x + w, y), A(x + w, y + h), A(x, y + h)], closed: true, style: { fill, stroke: "none", strokeWidth: 0 }, frameId }
}
const near = (p: { r: number; g: number; b: number } | null, c: { r: number; g: number; b: number }, tol = 24) =>
    !!p && Math.abs(p.r - c.r) <= tol && Math.abs(p.g - c.g) <= tol && Math.abs(p.b - c.b) <= tol

function mountGraph(graph: Graph) {
    magerie.setWindowSize(1100, 900)
    mountTestHarness(<NodeGraphTestWrapper initialGraph={graph} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
    flushAll()
}

/** Art over the Frame's LEFT EDGE and over its bottom-right CORNER - the two
 *  places the chrome lives - with the middle left clear so a plain click still
 *  reaches the Frame's body (clicking the art would select the member). */
function edgeArt(frameId: string, x: number, y: number, w: number, h: number): VectorPath[] {
    return [
        cover("edge", frameId, x - 10, y - 10, 30, h + 20, "#ff0000"),
        cover("corner", frameId, x + w - 20, y + h - 20, 40, 40, "#ff0000"),
    ]
}

describe("frame chrome - the outline and the handle paint above the members", () => {
    test("a member covering the frame edge does not bury the selection outline", () => {
        // Non-clipping on purpose: the clip box's 1 px inset used to be the
        // only thing keeping members off the border, and it never applied here.
        const graph: Graph = {
            nodes: [frame("vf1", 200, 200, 300, 200, false)],
            connections: [],
            annotations: { strokes: [], paths: edgeArt("vf1", 200, 200, 300, 200) },
        }
        mountGraph(graph)
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        expect(getText("debug-selected-nodes")).toContain("vf1")
        magerie.forceRender()
        // Both pixels of the 2 px selected border, just outside the left edge
        // (#1014: a screen-space border paints outside the box). Neither
        // survived the old layering, where the member painted over the slot.
        expect(near(magerie.readPixel(198, 300), SELECTED)).toBe(true)
        expect(near(magerie.readPixel(199, 300), SELECTED)).toBe(true)
        // ...and the art's own edge, just inside, is not covered.
        expect(near(magerie.readPixel(201, 300), { r: 255, g: 0, b: 0 })).toBe(true)
    })

    test("the resize handle stays visible over art at the frame corner", () => {
        // A clipping Frame (the default, and what a Lottie import makes): its
        // members stop at the box, so the handle's OUTER half - the reason it
        // straddles the corner instead of sitting inside it - is always clear.
        const graph: Graph = {
            nodes: [frame("vf1", 200, 200, 300, 200, true)],
            connections: [],
            annotations: { strokes: [], paths: [cover("m1", "vf1", 400, 320, 100, 80, "#ff0000")] },
        }
        mountGraph(graph)
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        expect(getText("debug-selected-nodes")).toContain("vf1")
        magerie.forceRender()
        // Inside the box the art wins (it is above the slot, by design) - the
        // half of the handle that used to be the WHOLE handle.
        expect(near(magerie.readPixel(496, 396), { r: 255, g: 0, b: 0 })).toBe(true)
        // ...and the outer half is the affordance that survives.
        expect(near(magerie.readPixel(504, 404), SELECTED)).toBe(true)
    })
})

describe("frame chrome - selecting brings a Frame and its art forward", () => {
    test("clicking the frame behind puts its members on top in the overlap", () => {
        // Two Frames overlapping at (420..500, 260..400), each with a member
        // covering exactly that overlap and nothing else - so a click at
        // either Frame's centre reaches its BODY (clicking art selects the
        // member instead, which is a different gesture).
        const graph: Graph = {
            nodes: [frame("vf1", 200, 200, 300, 200, false), frame("vf2", 420, 260, 300, 200, false)],
            connections: [],
            annotations: {
                strokes: [],
                paths: [
                    cover("m1", "vf1", 420, 260, 80, 140, "#ff0000"),
                    cover("m2", "vf2", 420, 260, 80, 140, "#0000ff"),
                ],
            },
        }
        mountGraph(graph)
        magerie.forceRender()
        // vf2's member is drawn later, so blue wins until vf1 is raised.
        expect(near(magerie.readPixel(460, 330), { r: 0, g: 0, b: 255 })).toBe(true)
        // Selecting is enough - no drag.
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        expect(getText("debug-selected-nodes")).toContain("vf1")
        magerie.forceRender()
        expect(near(magerie.readPixel(460, 330), { r: 255, g: 0, b: 0 })).toBe(true)
        // ...and back again, so this is stacking and not a one-way latch.
        expect(selectNode("vf2")).toBe(true)
        flushAll()
        magerie.forceRender()
        expect(near(magerie.readPixel(460, 330), { r: 0, g: 0, b: 255 })).toBe(true)
    })
})

describe("frame chrome - a Frame's art stacks with its node, not above every node", () => {
    test("document order decides at rest; a click raises either side over the other", () => {
        // Field 2026-09-12: "regular nodes right now cannot be in front of
        // Frame node at all". The members used to render in the design-tool
        // overlay, which is a sibling OF the world container and therefore
        // above every node slot - no z-order could reach them. They render in
        // the world container now, one step above their own Frame's body, and
        // a node that has never been raised stacks by its place in the
        // document (n1 is added after vf1, so it starts in front).
        const graph: Graph = {
            nodes: [
                frame("vf1", 200, 200, 300, 200, false),
                {
                    id: "n1", type: "noise", x: 380, y: 300, width: 200, height: 120, label: "Noise",
                    inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }],
                },
            ],
            connections: [],
            // Art only over the overlap, so a click at either node's centre
            // still reaches its BODY (clicking art selects the member).
            annotations: { strokes: [], paths: [cover("m1", "vf1", 380, 300, 120, 100, "#ff0000")] },
        }
        mountGraph(graph)
        magerie.forceRender()
        // They overlap at (380..500, 300..400); n1 is later in the document.
        expect(near(magerie.readPixel(440, 350), { r: 255, g: 0, b: 0 })).toBe(false)
        // Click the Frame (on a corner clear of the node) and its ART comes up.
        expect(selectNode("vf1")).toBe(true)
        flushAll()
        expect(getText("debug-selected-nodes")).toContain("vf1")
        magerie.forceRender()
        expect(near(magerie.readPixel(440, 350), { r: 255, g: 0, b: 0 })).toBe(true)
        // Click the node: it comes forward again - over the art, not just the
        // Frame's body.
        expect(selectNode("n1")).toBe(true)
        flushAll()
        expect(getText("debug-selected-nodes")).toContain("n1")
        magerie.forceRender()
        expect(near(magerie.readPixel(440, 350), { r: 255, g: 0, b: 0 })).toBe(false)
    })
})

// The app hands NodeGraph a NEW graph object after every action it applies
// (a move included). That sync used to wipe every node's raised value, so a
// node dragged in front of a Frame fell behind its art the instant the mouse
// came up: "when I release the mouse button, the Frame node comes on top
// again" (field 2026-09-12).

let pushGraph: ((g: Graph) => void) | null = null
function SyncHarness({ initial }: { initial: Graph }) {
    const [g, setG] = React.useState(initial)
    pushGraph = setG
    return <NodeGraphTestWrapper initialGraph={g} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />
}

describe("frame chrome - a raised node survives the graph sync", () => {
    test("an external graph update keeps stacking; a pure REORDER resets it", () => {
        const base: Graph = {
            nodes: [
                {
                    id: "n1", type: "noise", x: 380, y: 300, width: 200, height: 120, label: "Noise",
                    inputs: [], outputs: [{ id: "out-image", name: "Image", type: "image" }],
                },
                frame("vf1", 200, 200, 300, 200, false),
            ],
            connections: [],
            annotations: { strokes: [], paths: [cover("m1", "vf1", 380, 300, 120, 100, "#ff0000")] },
        }
        magerie.setWindowSize(1100, 900)
        mountTestHarness(<SyncHarness initial={base} />)
        flushAll()
        magerie.forceRender()
        // vf1 is later in the document, so its art starts on top.
        expect(near(magerie.readPixel(440, 350), { r: 255, g: 0, b: 0 })).toBe(true)
        // Raise the node (what a click or a drag promotion does).
        expect(selectNode("n1")).toBe(true)
        flushAll()
        magerie.forceRender()
        expect(near(magerie.readPixel(440, 350), { r: 255, g: 0, b: 0 })).toBe(false)
        // The app applies the move and hands back a NEW graph: same ids, same
        // order, one node moved. The raise must survive.
        pushGraph!({ ...base, nodes: base.nodes.map(n => n.id === "n1" ? { ...n, x: n.x + 1 } : n) })
        flushAll()
        magerie.forceRender()
        expect(near(magerie.readPixel(440, 350), { r: 255, g: 0, b: 0 })).toBe(false)
        // A pure reorder (same ids, different order) IS the one sync that
        // resets it: Bring to Front / Send to Back and undo of either mean
        // exactly "stack by the array now".
        pushGraph!({ ...base, nodes: [base.nodes[1], { ...base.nodes[0], x: base.nodes[0].x + 1 }] })
        flushAll()
        magerie.forceRender()
        expect(near(magerie.readPixel(440, 350), { r: 255, g: 0, b: 0 })).toBe(false)   // n1 last = on top
        pushGraph!({ ...base, nodes: [{ ...base.nodes[0], x: base.nodes[0].x + 2 }, base.nodes[1]] })
        flushAll()
        magerie.forceRender()
        expect(near(magerie.readPixel(440, 350), { r: 255, g: 0, b: 0 })).toBe(true)    // vf1 last = on top
    })
})
