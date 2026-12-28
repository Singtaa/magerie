// Lasso "Delete selection contents" — Backspace/Delete on an active
// lasso selection erases the selected pixels on every touched Image
// node's active layer. Selection itself is preserved.
//
// End-to-end GPU test: build synthetic source textures + a world-space
// rect selection, run deleteSelectionContents, verify each touched
// node received a swap-to-erased-texture and the readback shows the
// selection region transparent + the rest of the canvas intact.

import {
    deleteSelectionContents,
    applySelection,
    type GetActiveLayerTexture,
    type SetActiveLayerTexture,
    type GetNodeCanvasDims,
    type Selection,
    type SelectionOp,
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
        width: props.width ?? 200,
        height: props.height ?? 200,
        rotation: props.rotation,
        params: props.params,
        hidden: props.hidden,
        instanceOf: props.instanceOf,
    }
}

function rectOp(x0: number, y0: number, x1: number, y1: number, type: SelectionOp["type"] = "replace"): SelectionOp {
    return {
        type,
        polygon: [
            { x: x0, y: y0 },
            { x: x1, y: y0 },
            { x: x1, y: y1 },
            { x: x0, y: y1 },
        ],
    }
}

function buildSelection(...ops: SelectionOp[]): Selection {
    let s: Selection | null = null
    for (const op of ops) s = applySelection(s, op)
    return s!
}

/** White RGBA texture, fully opaque — easy to verify when erase has
 *  taken effect (selected pixels go to alpha 0; rest stays at 255). */
function makeWhiteTexture(w: number, h: number): string {
    return gpu!.createBlankTexture(w, h, 1, 1, 1, 1)
}

describeIf(gpu !== undefined, "Lasso delete - deleteSelectionContents", () => {
    test("erases pixels under a single-node selection on the active layer", () => {
        // 4×4 image at world (0..4, 0..4). canvas dims also 4×4 so contain
        // is identity (1 canvas px == 1 world px).
        const w = 4, h = 4
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: w, height: h })
        const tex = makeWhiteTexture(w, h)

        // Track swaps + retain new texture ids so the test can read back.
        const swaps: Array<{ nodeId: string; newTextureId: string }> = []
        const getDims: GetNodeCanvasDims = () => ({ w, h })
        const getLayer: GetActiveLayerTexture = (id) =>
            id === "n" ? { textureId: tex, layerId: null } : null
        const setLayer: SetActiveLayerTexture = (nodeId, newTextureId) => {
            // Real callee would replace the layer's texture; here we just
            // observe + retain so we can read back after the helper releases
            // its own reference (it doesn't, but defending against future
            // changes is cheap).
            gpu!.retainTexture(newTextureId)
            swaps.push({ nodeId, newTextureId })
        }

        // Selection: top-left 2×2 (covers world [0..2, 0..2]).
        const selection = buildSelection(rectOp(0, 0, 2, 2))

        const result = deleteSelectionContents(
            selection,
            [node],
            getDims,
            getLayer,
            setLayer,
        )

        expect(result.swapCountsByNodeId.size).toBe(1)
        expect(result.swapCountsByNodeId.get("n")).toBe(1)
        expect(swaps).toHaveLength(1)
        expect(swaps[0].nodeId).toBe("n")
        expect(swaps[0].newTextureId).not.toBe("")

        // Read back: top-left 2×2 should be fully transparent; the other
        // 12 pixels remain white.
        const back = gpu!.readbackTexture(swaps[0].newTextureId)!
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const i = (y * w + x) * 4
                if (x < 2 && y < 2) {
                    // Inside selection → erased.
                    expect(back.data[i + 3]).toBe(0)
                } else {
                    // Outside selection → still white opaque.
                    expect(back.data[i + 3]).toBe(255)
                    expect(back.data[i + 0]).toBe(255)
                }
            }
        }

        gpu!.releaseTexture(swaps[0].newTextureId)
        gpu!.releaseTexture(tex)
    })

    test("multi-node selection: erases on every touched Image node", () => {
        // Two 4×4 image nodes side-by-side at x=0 and x=10. A selection
        // rect spanning both should produce one swap per node.
        const w = 4, h = 4
        const nodeA = makeImageNode({ id: "a", x: 0, y: 0, width: w, height: h })
        const nodeB = makeImageNode({ id: "b", x: 10, y: 0, width: w, height: h })
        const texA = makeWhiteTexture(w, h)
        const texB = makeWhiteTexture(w, h)

        const swaps = new Map<string, string>()
        const getDims: GetNodeCanvasDims = () => ({ w, h })
        const getLayer: GetActiveLayerTexture = (id) => {
            if (id === "a") return { textureId: texA, layerId: null }
            if (id === "b") return { textureId: texB, layerId: null }
            return null
        }
        const setLayer: SetActiveLayerTexture = (nodeId, newTextureId) => {
            gpu!.retainTexture(newTextureId)
            swaps.set(nodeId, newTextureId)
        }

        // World rect (-1..15, -1..5) covers BOTH nodes entirely.
        const selection = buildSelection(rectOp(-1, -1, 15, 5))

        const result = deleteSelectionContents(
            selection,
            [nodeA, nodeB],
            getDims,
            getLayer,
            setLayer,
        )

        expect(result.swapCountsByNodeId.size).toBe(2)
        expect(result.swapCountsByNodeId.get("a")).toBe(1)
        expect(result.swapCountsByNodeId.get("b")).toBe(1)

        // Both swapped textures should be fully transparent (whole canvas
        // covered by the selection on each node).
        for (const id of ["a", "b"]) {
            const newTex = swaps.get(id)!
            const back = gpu!.readbackTexture(newTex)!
            for (let i = 0; i < w * h; i++) {
                expect(back.data[i * 4 + 3]).toBe(0)
            }
            gpu!.releaseTexture(newTex)
        }
        gpu!.releaseTexture(texA)
        gpu!.releaseTexture(texB)
    })

    test("returns empty result for null selection", () => {
        const swaps: Array<{ nodeId: string; newTextureId: string }> = []
        const getDims: GetNodeCanvasDims = () => ({ w: 4, h: 4 })
        const getLayer: GetActiveLayerTexture = () => null
        const setLayer: SetActiveLayerTexture = (nodeId, newTextureId) => {
            swaps.push({ nodeId, newTextureId })
        }

        const result = deleteSelectionContents(
            null,
            [],
            getDims,
            getLayer,
            setLayer,
        )

        expect(result.swapCountsByNodeId.size).toBe(0)
        expect(swaps).toHaveLength(0)
    })

    test("skips nodes the selection doesn't overlap", () => {
        // Two nodes; selection only over the first one.
        const w = 4, h = 4
        const nodeA = makeImageNode({ id: "a", x: 0, y: 0, width: w, height: h })
        const nodeB = makeImageNode({ id: "b", x: 100, y: 100, width: w, height: h })
        const texA = makeWhiteTexture(w, h)
        const texB = makeWhiteTexture(w, h)

        const swaps = new Map<string, string>()
        const getDims: GetNodeCanvasDims = () => ({ w, h })
        const getLayer: GetActiveLayerTexture = (id) => {
            if (id === "a") return { textureId: texA, layerId: null }
            if (id === "b") return { textureId: texB, layerId: null }
            return null
        }
        const setLayer: SetActiveLayerTexture = (nodeId, newTextureId) => {
            gpu!.retainTexture(newTextureId)
            swaps.set(nodeId, newTextureId)
        }

        // Selection only covers node "a".
        const selection = buildSelection(rectOp(0, 0, 4, 4))

        const result = deleteSelectionContents(
            selection,
            [nodeA, nodeB],
            getDims,
            getLayer,
            setLayer,
        )

        expect(result.swapCountsByNodeId.size).toBe(1)
        expect(result.swapCountsByNodeId.has("a")).toBe(true)
        expect(result.swapCountsByNodeId.has("b")).toBe(false)

        for (const t of swaps.values()) gpu!.releaseTexture(t)
        gpu!.releaseTexture(texA)
        gpu!.releaseTexture(texB)
    })

    test("skips nodes with no active layer texture", () => {
        const w = 4, h = 4
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: w, height: h })
        const swaps: Array<{ nodeId: string; newTextureId: string }> = []
        const getDims: GetNodeCanvasDims = () => ({ w, h })
        // getActiveLayerTexture returns null → node has no writable texture.
        const getLayer: GetActiveLayerTexture = () => null
        const setLayer: SetActiveLayerTexture = (nodeId, newTextureId) => {
            swaps.push({ nodeId, newTextureId })
        }

        const selection = buildSelection(rectOp(0, 0, 4, 4))
        const result = deleteSelectionContents(
            selection,
            [node],
            getDims,
            getLayer,
            setLayer,
        )

        expect(result.swapCountsByNodeId.size).toBe(0)
        expect(swaps).toHaveLength(0)
    })
})
