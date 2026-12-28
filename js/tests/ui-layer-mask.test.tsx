// Layer masks in the UI engine (#638): a `maskTexture` on any View scales the
// alpha of that element and its whole subtree.
//
// This is the ENGINE-level pin. The mask goes through the same compositing
// layer that group opacity and blur already use, and the coverage comes from
// `buildMaskCoverage` - the same function the Frame's raster masking calls, so
// a masked View on the board and a masked Frame in its exported image cannot
// drift. Design record: docs/archive/design/ui-layer-masks-design.md.
//
// Screen pixels, not element state: a mask that is plumbed but never sampled
// would pass any state assertion. Every "masked away" probe is preceded by the
// same tree WITHOUT the mask, so a pin cannot pass by painting nothing.

import { describeIf, test, expect } from "./framework"
import { mountTestHarness, getRect } from "./framework"
import { View } from "../src/components"
import { buildMaskCoverage } from "../src/vector"
import type { ResolvedMask } from "../src/vector"

const HAS_GPU = typeof magerie !== "undefined" && !!magerie.gpu

/** A rectangle as mask anchors, in the mask texture's own pixel space. */
function rectMask(x: number, y: number, w: number, h: number, extra: Partial<ResolvedMask> = {}): ResolvedMask {
    return {
        anchors: [
            { x, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
            { x: x + w, y, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
            { x: x + w, y: y + h, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
            { x, y: y + h, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
        ],
        closed: true,
        mode: "add",
        ...extra,
    }
}

/** Read a screen pixel after a forced render. */
function pixelAt(x: number, y: number) {
    magerie.forceRender()
    const p = magerie.readPixel(Math.round(x), Math.round(y))
    if (!p) throw new Error(`no pixel at ${x},${y}`)
    return p
}

describeIf(HAS_GPU, "UI layer mask (#638)", () => {
    test("a maskTexture clips the element and its subtree, with the unmasked control", () => {
        const gpu = magerie.gpu!
        // The masked box is 200x200 at a known spot; the mask covers its LEFT
        // half, in the box's own on-screen pixel space.
        const W = 200, H = 200

        // Control: no mask. Both probes must be painted, or the masked run
        // below could pass by painting nothing at all.
        mountTestHarness(
            <View testID="root" style={{ width: 400, height: 400, backgroundColor: "#000000" }}>
                <View testID="masked" style={{ position: "absolute", left: 50, top: 50, width: W, height: H }}>
                    <View style={{ width: W, height: H, backgroundColor: "#ff0000" }} />
                </View>
            </View>,
        )
        const box = getRect("masked")
        const leftX = box.x + W * 0.25, rightX = box.x + W * 0.75, midY = box.y + H * 0.5
        expect(pixelAt(leftX, midY).r).toBeGreaterThan(200)
        expect(pixelAt(rightX, midY).r).toBeGreaterThan(200)

        // Masked: coverage over the left half only.
        const cov = buildMaskCoverage(gpu as never, [rectMask(0, 0, W / 2, H)], W, H, 1)
        expect(cov !== undefined).toBe(true)
        if (!cov) return
        try {
            mountTestHarness(
                <View testID="root" style={{ width: 400, height: 400, backgroundColor: "#000000" }}>
                    <View testID="masked" style={{ position: "absolute", left: 50, top: 50, width: W, height: H, maskTexture: cov }}>
                        <View style={{ width: W, height: H, backgroundColor: "#ff0000" }} />
                    </View>
                </View>,
            )
            const left = pixelAt(leftX, midY)
            const right = pixelAt(rightX, midY)
            expect(left.r).toBeGreaterThan(200)   // inside the mask: still red
            expect(right.r).toBeLessThan(60)      // outside: the black ground shows
        } finally {
            gpu.releaseTexture(cov)
        }
    })

    test("mask coverage is soft: a half-opacity mask half-fades the subtree", () => {
        const gpu = magerie.gpu!
        const W = 200, H = 200
        const cov = buildMaskCoverage(gpu as never, [rectMask(0, 0, W, H, { opacity: 0.5 })], W, H, 1)
        expect(cov !== undefined).toBe(true)
        if (!cov) return
        try {
            mountTestHarness(
                <View testID="root" style={{ width: 400, height: 400, backgroundColor: "#000000" }}>
                    <View testID="masked" style={{ position: "absolute", left: 50, top: 50, width: W, height: H, maskTexture: cov }}>
                        <View style={{ width: W, height: H, backgroundColor: "#ff0000" }} />
                    </View>
                </View>,
            )
            const box = getRect("masked")
            const mid = pixelAt(box.x + W * 0.5, box.y + H * 0.5)
            // Half coverage over black: about half-red, and definitely neither
            // fully painted nor fully gone.
            expect(mid.r).toBeGreaterThan(80)
            expect(mid.r).toBeLessThan(190)
        } finally {
            gpu.releaseTexture(cov)
        }
    })

    test("the mask edge lands where the geometry says, to within a pixel or two", () => {
        // The pin for MAPPING, not for masking: the coverage is mapped across
        // the layer's bounds, so any padding or effect expansion of those
        // bounds stretches the mask off its geometry.
        //
        // The edge is at a QUARTER of the width on purpose. A symmetric
        // expansion shifts the origin and scales the span by the same factor,
        // so the error is exactly ZERO at the midpoint and grows toward the
        // edges - a mask edge at 50% cannot see the bug at all.
        const gpu = magerie.gpu!
        const W = 200, H = 200
        const cov = buildMaskCoverage(gpu as never, [rectMask(0, 0, 50, H)], W, H, 1)
        if (!cov) throw new Error("buildMaskCoverage built no coverage texture")
        try {
            mountTestHarness(
                <View testID="root" style={{ width: 400, height: 400, backgroundColor: "#000000" }}>
                    <View testID="masked" style={{ position: "absolute", left: 50, top: 50, width: W, height: H, maskTexture: cov }}>
                        <View style={{ width: W, height: H, backgroundColor: "#ff0000" }} />
                    </View>
                </View>,
            )
            const box = getRect("masked")
            const midY = box.y + H * 0.5
            expect(pixelAt(box.x + 48, midY).r).toBeGreaterThan(200)   // inside, 2px in
            expect(pixelAt(box.x + 52, midY).r).toBeLessThan(60)       // outside, 2px out
        } finally {
            gpu.releaseTexture(cov)
        }
    })

    test("clearing the prop restores the unmasked render", () => {
        const gpu = magerie.gpu!
        const W = 200, H = 200
        const cov = buildMaskCoverage(gpu as never, [rectMask(0, 0, W / 2, H)], W, H, 1)
        if (!cov) throw new Error("buildMaskCoverage built no coverage texture")
        try {
            const tree = (mask?: string) => (
                <View testID="root" style={{ width: 400, height: 400, backgroundColor: "#000000" }}>
                    <View testID="masked" style={{ position: "absolute", left: 50, top: 50, width: W, height: H, ...(mask ? { maskTexture: mask } : {}) }}>
                        <View style={{ width: W, height: H, backgroundColor: "#ff0000" }} />
                    </View>
                </View>
            )
            mountTestHarness(tree(cov))
            const box = getRect("masked")
            const rightX = box.x + W * 0.75, midY = box.y + H * 0.5
            expect(pixelAt(rightX, midY).r).toBeLessThan(60)
            mountTestHarness(tree(undefined))
            expect(pixelAt(rightX, midY).r).toBeGreaterThan(200)
        } finally {
            gpu.releaseTexture(cov)
        }
    })
})

// The board: a masked Frame group clips on screen, not only in its raster

import { mountTestHarness as mount, flushAll, expectElement } from "./framework"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import type { Graph, GraphNode, VectorPath, VectorGroup } from "../src/graph-model"

function maskFrame(id: string, x: number, y: number, w: number, h: number): GraphNode {
    return {
        id, type: "vectorFrame", x, y, label: id,
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        width: w, height: h, params: { width: w, height: h, clipContents: true },
    }
}

function rect(id: string, x: number, y: number, w: number, h: number, frameId: string, parentId?: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return {
        id, anchors: [a(x, y), a(x + w, y), a(x + w, y + h), a(x, y + h)], closed: true,
        style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 },
        frameId, order: 0, ...(parentId ? { parentId } : {}),
    }
}

describeIf(HAS_GPU, "board layer mask (#638)", () => {
    test("a masked group clips on the BOARD, with the unmasked control", () => {
        // A RED member fills a frame whose own background is white, so the two
        // outcomes are unambiguous in the GREEN channel: red member = g low,
        // masked away = the frame's white body = g high. Reading `r` alone
        // cannot tell them apart, since white is 255 red too.
        const group = (masks?: VectorGroup["masks"]): VectorGroup =>
            ({ id: "g1", frameId: "vf1", order: 0, ...(masks ? { masks } : {}) })
        // Mask over the frame's TOP half only (world y 100..250 of 100..400).
        const masks: VectorGroup["masks"] = [{
            id: "k1", closed: true, mode: "add",
            anchors: [
                { x: 100, y: 100, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
                { x: 400, y: 100, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
                { x: 400, y: 250, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
                { x: 100, y: 250, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
            ],
        }]
        const graph = (withMask: boolean): Graph => ({
            nodes: [maskFrame("vf1", 100, 100, 300, 300)],
            connections: [],
            annotations: {
                strokes: [],
                paths: [rect("m1", 110, 110, 280, 280, "vf1", "g1")],
                groups: [group(withMask ? masks : undefined)],
            },
        } as unknown as Graph)

        // Control: no mask, the member covers both probes.
        mount(<NodeGraphTestWrapper initialGraph={graph(false)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
        flushAll()
        expectElement("vector-clip-vf1").toHaveNonZeroSize()
        const box = getRect("vector-clip-vf1")
        const midX = box.x + box.width * 0.5
        const topY = box.y + box.height * 0.25, bottomY = box.y + box.height * 0.8
        expect(pixelAt(midX, topY).g).toBeLessThan(60)
        expect(pixelAt(midX, bottomY).g).toBeLessThan(60)

        // Masked: the top half keeps the member, the bottom half is clipped
        // away and the frame's white body shows through.
        mount(<NodeGraphTestWrapper initialGraph={graph(true)} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
        flushAll()
        expectElement("vector-mask-vf1-g1").toBeVisible()
        expect(pixelAt(midX, topY).g).toBeLessThan(60)
        expect(pixelAt(midX, bottomY).g).toBeGreaterThan(200)
    })

    test("the mask holds its place when the frame is partly off-screen", () => {
        // The compositing layer CLAMPS its bounds to the viewport and to any
        // enclosing clip. If the mask is mapped across those clamped bounds it
        // stretches the moment a frame hangs off an edge - which on a real board
        // is most of the time. Pan the frame so its left half is off-screen and
        // the mask edge must still land on the same geometry.
        // The mask covers the frame's LEFT half, and the pan clamps the LEFT
        // edge - the probe has to be on the axis that got clamped, or the test
        // cannot see the stretch at all.
        const group: VectorGroup = {
            id: "g1", frameId: "vf1", order: 0,
            masks: [{
                id: "k1", closed: true, mode: "add",
                anchors: [
                    { x: 100, y: 100, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
                    { x: 250, y: 100, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
                    { x: 250, y: 400, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
                    { x: 100, y: 400, inDx: 0, inDy: 0, outDx: 0, outDy: 0 },
                ],
            }],
        }
        const graph: Graph = {
            nodes: [maskFrame("vf1", 100, 100, 300, 300)],
            connections: [],
            annotations: { strokes: [], paths: [rect("m1", 110, 110, 280, 280, "vf1", "g1")], groups: [group] },
        } as unknown as Graph
        // Unpanned control: the mask edge sits at 50% of the frame's width.
        mount(<NodeGraphTestWrapper initialGraph={graph} activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />)
        flushAll()
        const box0 = getRect("vector-clip-vf1")
        const midY0 = box0.y + box0.height * 0.5
        expect(pixelAt(box0.x + box0.width * 0.3, midY0).g).toBeLessThan(60)
        expect(pixelAt(box0.x + box0.width * 0.7, midY0).g).toBeGreaterThan(200)

        // Panned so the frame's LEFT portion is off-screen: the edge must stay
        // on the same geometry, which after the pan is still 50% of the width.
        mount(<NodeGraphTestWrapper initialGraph={graph} activeDesignTool="pointer" initialViewport={{ x: -180, y: 0, scale: 1 }} />)
        flushAll()
        const box = getRect("vector-clip-vf1")
        const midY = box.y + box.height * 0.5
        // Same geometry as the control: the edge is at 50% of the frame's own
        // width wherever the frame sits on screen. If the mask is mapped across
        // the CLAMPED layer bounds it stretches rightward and 55% reads as
        // still-painted.
        expect(pixelAt(box.x + box.width * 0.3, midY).g).toBeLessThan(60)
        expect(pixelAt(box.x + box.width * 0.55, midY).g).toBeGreaterThan(200)
    })
})
