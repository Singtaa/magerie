// Lasso Transform commit pipeline tests.
//
// Verifies that commitFloatingBufferWithTransform produces the right
// pixels in the destination layer for translate, uniform-scale, and
// per-axis-scale user transformations. End-to-end GPU test: lift a
// known piece, set a known transformation, commit, read back the dest
// texture, verify pixels.

import {
    liftFromNodes,
    commitFloatingBufferWithTransform,
    releaseCommitChanges,
    releaseLiftedSources,
    makeNodeTransform,
    transformationFromPivot,
    type Transformation,
    type NodePerSelectionMask,
    type NodeTransform,
    type GetActiveLayerTexture,
    type SetActiveLayerTexture,
} from "../src/lasso"
import type { GraphNode } from "../src/graph-model"
import { describeIf, test, expect } from "./framework"

const gpu = magerie.gpu
function makeImageNode(props: Partial<GraphNode> & { id: string; x: number; y: number }): GraphNode {
    return {
        id: props.id,
        type: "image",
        x: props.x,
        y: props.y,
        label: "Image",
        inputs: [],
        outputs: [],
        width: props.width ?? 8,
        height: props.height ?? 8,
        rotation: props.rotation,
        params: props.params,
        hidden: props.hidden,
        instanceOf: props.instanceOf,
    }
}

function makePerNodeMask(nodeId: string, w: number, h: number, mask: Uint8Array): NodePerSelectionMask {
    return { nodeId, canvasW: w, canvasH: h, mask }
}

function makeIdentityTransform(node: GraphNode): NodeTransform {
    return makeNodeTransform(node, { w: node.width!, h: node.height! })
}

/** Common harness: lift a w×h white piece from a node, with a full-coverage
 *  mask. Returns the lifted source list AND a setLayer recorder. The dest
 *  layer used for commit is the ALL-TRANSPARENT one passed in. */
function setupLift(
    w: number,
    h: number,
    node: GraphNode,
    destLayer: string,
): {
    lifted: ReturnType<typeof liftFromNodes>
    layerForLift: { tex: string }
    setLayer: SetActiveLayerTexture
    installed: { textureId: string }
} {
    const stampTex = gpu!.createBlankTexture(w, h, 1, 1, 1, 1) // white
    const layerForLift = { tex: stampTex }
    const getLayer: GetActiveLayerTexture = () => ({ textureId: layerForLift.tex, layerId: null })
    const fullMask = new Uint8Array(w * h).fill(255)
    const transforms = new Map([[node.id, makeIdentityTransform(node)]])
    const lifted = liftFromNodes([makePerNodeMask(node.id, w, h, fullMask)], transforms, getLayer)
    expect(lifted).toHaveLength(1)
    // Switch the layer source for commit (commit reads getActiveLayerTexture
    // to know what to copy onto).
    layerForLift.tex = destLayer
    const installed = { textureId: "" }
    const setLayer: SetActiveLayerTexture = (_id, newId) => { installed.textureId = newId }
    return { lifted, layerForLift, setLayer, installed }
}

describeIf(gpu !== undefined, "commitFloatingBufferWithTransform", () => {
    test("identity transformation is a no-op blit (piece centred at source)", () => {
        // Sanity: with translate=0, scale=(1,1), rotation=0, commit should
        // place the piece exactly where it came from.
        const w = 8, h = 8
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: w, height: h })
        const dest = gpu!.createBlankTexture(w, h, 0, 0, 0, 0)
        const { lifted, setLayer, layerForLift, installed } = setupLift(w, h, node, dest)
        const t = transformationFromPivot({ x: w / 2, y: h / 2 })

        const changes = commitFloatingBufferWithTransform(
            lifted, t,
            [node], () => ({ w, h }),
            () => ({ textureId: layerForLift.tex, layerId: null }),
            setLayer,
        )
        expect(changes).toHaveLength(1)
        expect(installed.textureId).toBe(changes[0].newTextureId)
        // Read back: every pixel should be white (piece covers full canvas).
        const back = gpu!.readbackTexture(installed.textureId)!
        for (let i = 0; i < w * h; i++) {
            expect(back.data[i * 4 + 0]).toBeGreaterThan(200) // r
            expect(back.data[i * 4 + 3]).toBeGreaterThan(200) // a
        }
        releaseCommitChanges(changes)
        releaseLiftedSources(lifted)
        gpu!.releaseTexture(dest)
    })

    test("translate-only transformation shifts the piece by translate", () => {
        // pivot at canvas centre, translate (+2, +1), scale 1, rotation 0.
        // Piece footprint: original (0..8, 0..8), shifted to (2..10, 1..9).
        // Clipped to dst 8×8: visible region (2..8, 1..8). Pixels in that
        // region = white; outside = transparent.
        const w = 8, h = 8
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: w, height: h })
        const dest = gpu!.createBlankTexture(w, h, 0, 0, 0, 0)
        const { lifted, setLayer, layerForLift, installed } = setupLift(w, h, node, dest)
        const t: Transformation = {
            pivot: { x: w / 2, y: h / 2 },
            translate: { x: 2, y: 1 },
            scale: { x: 1, y: 1 },
            rotation: 0,
        }

        const changes = commitFloatingBufferWithTransform(
            lifted, t,
            [node], () => ({ w, h }),
            () => ({ textureId: layerForLift.tex, layerId: null }),
            setLayer,
        )
        expect(changes).toHaveLength(1)

        const back = gpu!.readbackTexture(installed.textureId)!
        // Inside footprint (2..8, 1..8): white
        expect(back.data[(1 * w + 2) * 4 + 0]).toBeGreaterThan(200)
        expect(back.data[(7 * w + 7) * 4 + 0]).toBeGreaterThan(200)
        // Outside footprint: transparent
        expect(back.data[0 * 4 + 3]).toBe(0)              // (0, 0) — top-left
        expect(back.data[(0 * w + 5) * 4 + 3]).toBe(0)    // (5, 0) — above
        expect(back.data[(7 * w + 1) * 4 + 3]).toBe(0)    // (1, 7) — left
        releaseCommitChanges(changes)
        releaseLiftedSources(lifted)
        gpu!.releaseTexture(dest)
    })

    test("uniform scale of 0.5 around centre fills the central 4×4 with white", () => {
        // 8×8 piece scaled 0.5× around (4, 4). New extents: 4×4 centred at
        // (4, 4) → covers (2..6, 2..6).
        const w = 8, h = 8
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: w, height: h })
        const dest = gpu!.createBlankTexture(w, h, 0, 0, 0, 0)
        const { lifted, setLayer, layerForLift, installed } = setupLift(w, h, node, dest)
        const t: Transformation = {
            pivot: { x: w / 2, y: h / 2 },
            translate: { x: 0, y: 0 },
            scale: { x: 0.5, y: 0.5 },
            rotation: 0,
        }

        commitFloatingBufferWithTransform(
            lifted, t,
            [node], () => ({ w, h }),
            () => ({ textureId: layerForLift.tex, layerId: null }),
            setLayer,
        )

        const back = gpu!.readbackTexture(installed.textureId)!
        // Sample inside the scaled rect (2..6, 2..6) → should be white.
        // Pixel (3, 3) is well inside.
        expect(back.data[(3 * w + 3) * 4 + 0]).toBeGreaterThan(200)
        expect(back.data[(4 * w + 4) * 4 + 0]).toBeGreaterThan(200)
        // Outside the scaled rect (0..2 or 6..8 in either axis) → transparent.
        expect(back.data[(0 * w + 0) * 4 + 3]).toBe(0)
        expect(back.data[(7 * w + 7) * 4 + 3]).toBe(0)
        expect(back.data[(0 * w + 4) * 4 + 3]).toBe(0)
        expect(back.data[(4 * w + 0) * 4 + 3]).toBe(0)
        releaseLiftedSources(lifted)
        gpu!.releaseTexture(dest)
    })

    test("per-axis scale (sx=0.5, sy=1) shrinks horizontally only", () => {
        // 8×8 piece, scale (0.5, 1) around centre.
        // New extents: 4 wide × 8 tall centred at (4, 4) → (2..6, 0..8).
        const w = 8, h = 8
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: w, height: h })
        const dest = gpu!.createBlankTexture(w, h, 0, 0, 0, 0)
        const { lifted, setLayer, layerForLift, installed } = setupLift(w, h, node, dest)
        const t: Transformation = {
            pivot: { x: w / 2, y: h / 2 },
            translate: { x: 0, y: 0 },
            scale: { x: 0.5, y: 1 },
            rotation: 0,
        }

        commitFloatingBufferWithTransform(
            lifted, t,
            [node], () => ({ w, h }),
            () => ({ textureId: layerForLift.tex, layerId: null }),
            setLayer,
        )

        const back = gpu!.readbackTexture(installed.textureId)!
        // Inside (2..6, 0..8): white. Specifically check (3, 0) and (5, 7).
        expect(back.data[(0 * w + 3) * 4 + 0]).toBeGreaterThan(200)
        expect(back.data[(7 * w + 5) * 4 + 0]).toBeGreaterThan(200)
        // Outside x ∈ [0..2) or [6..8): transparent.
        expect(back.data[(4 * w + 0) * 4 + 3]).toBe(0)
        expect(back.data[(4 * w + 7) * 4 + 3]).toBe(0)
        releaseLiftedSources(lifted)
        gpu!.releaseTexture(dest)
    })

    test("returns CommitChange[] retaining the previousTextureId for undo", () => {
        // Verifies the commit returns the right metadata for the undo
        // wiring: previousTextureId == the dest layer's pre-commit id.
        const w = 8, h = 8
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: w, height: h })
        const dest = gpu!.createBlankTexture(w, h, 0, 0, 0, 0)
        const { lifted, setLayer, layerForLift } = setupLift(w, h, node, dest)
        const t = transformationFromPivot({ x: w / 2, y: h / 2 })

        const changes = commitFloatingBufferWithTransform(
            lifted, t,
            [node], () => ({ w, h }),
            () => ({ textureId: layerForLift.tex, layerId: null }),
            setLayer,
        )
        expect(changes).toHaveLength(1)
        expect(changes[0].previousTextureId).toBe(dest)
        expect(changes[0].newTextureId).not.toBe(dest)
        releaseCommitChanges(changes)
        releaseLiftedSources(lifted)
        gpu!.releaseTexture(dest)
    })

    test("no overlapping dest → returns empty changes (no commit blits)", () => {
        // Piece is far away in world space; no Image node overlaps it.
        // commit should return no changes.
        const w = 8, h = 8
        const node = makeImageNode({ id: "n", x: 1000, y: 1000, width: w, height: h })
        const dest = gpu!.createBlankTexture(w, h, 0, 0, 0, 0)
        const { lifted, setLayer, layerForLift } = setupLift(w, h, node, dest)
        // Translate piece far away from the node.
        const t: Transformation = {
            pivot: { x: 1000 + w / 2, y: 1000 + h / 2 },
            translate: { x: 5000, y: 5000 },
            scale: { x: 1, y: 1 },
            rotation: 0,
        }
        const changes = commitFloatingBufferWithTransform(
            lifted, t,
            [node], () => ({ w, h }),
            () => ({ textureId: layerForLift.tex, layerId: null }),
            setLayer,
        )
        expect(changes).toHaveLength(0)
        releaseLiftedSources(lifted)
        gpu!.releaseTexture(dest)
    })
})
