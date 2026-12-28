// Lasso pixel clipboard — copy / cut / paste of the pixels under a
// selection (Image + Flipbook).
//
// Covers:
//   - copySelectionPixels: GPU-level correctness. The flattened buffer is
//     tight to the selection bbox, carries the source pixels inside the
//     lasso shape, and is transparent outside it. Multi-node selections
//     flatten into one buffer.
//   - Clipboard storage + the OS change-count arbitration that makes the
//     pixel clipboard and the node clipboard mutually exclusive.
//   - Paste geometry: the synthetic lifted source round-trips through the
//     same canvasToWorld the floating-buffer renderer uses, the re-anchored
//     selection ops track it, and paste-in-place vs centre-on-target picks
//     the right one.
//   - Copy → paste → commit end to end, including that two pastes of one
//     entry are independent (releasing one must not free the other).
//   - The node context menu's Paste entry: present only on pixel nodes,
//     disabled on an empty clipboard, and naming its target directly.
//   - restoreSources must not touch a pasted (synthetic) source — it has no
//     origin layer to restore, and swapping an empty texture id onto an
//     empty node id would corrupt refcounts.

import {
    canvasToWorld,
    clearPixelClipboard,
    commitFloatingBufferWithTransform,
    copySelectionPixels,
    getPixelClipboard,
    makeBufferTransform,
    pastedBbox,
    pastedSelectionFromEntry,
    pastedSourceFromEntry,
    releaseCommitChanges,
    resolvePastePosition,
    restoreSources,
    setPixelClipboard,
    makeNodeTransform,
    transformationFromPivot,
    type GetActiveLayerTexture,
    type PixelClipboardEntry,
    type Selection,
} from "../src/lasso"
import { useNodeGraphContextMenu } from "../src/node-graph/hooks"
import type { GraphNode } from "../src/graph-model"
import React, { useRef } from "react"
import { Text, View } from "magerie-react"
import { describe, describeIf, test, expect, mountTestHarness } from "./framework"

const gpu = magerie.gpu
/** An Image node whose display rect exactly equals its canvas — world
 *  coords then map 1:1 to canvas pixels, so the arithmetic in these tests
 *  stays readable (contain scale = 1, no letterbox). */
function makeImageNode(props: Partial<GraphNode> & { id: string; x: number; y: number }): GraphNode {
    const size = props.width ?? 8
    return {
        id: props.id,
        type: props.type ?? "image",
        x: props.x,
        y: props.y,
        label: "Image",
        inputs: [],
        outputs: [],
        width: size,
        height: props.height ?? size,
        rotation: props.rotation,
        params: { canvasWidth: size, canvasHeight: props.height ?? size },
        hidden: props.hidden,
        instanceOf: props.instanceOf,
    }
}

const dimsFor = (node: GraphNode) => ({
    w: (node.params as { canvasWidth: number }).canvasWidth,
    h: (node.params as { canvasHeight: number }).canvasHeight,
})

function rectSelection(x0: number, y0: number, x1: number, y1: number, version = 1): Selection {
    return {
        version,
        ops: [{
            type: "replace",
            polygon: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }],
        }],
    }
}

/** Solid-color source texture. */
function solid(w: number, h: number, r: number, g: number, b: number, a = 1): string {
    return gpu!.createBlankTexture(w, h, r, g, b, a)
}

/** Alpha byte at (x, y) of a texture. */
function alphaAt(textureId: string, x: number, y: number, w: number): number {
    const back = gpu!.readbackTexture(textureId)!
    return back.data[(y * w + x) * 4 + 3]
}

// Copy

describeIf(gpu !== undefined, "pixel clipboard - copySelectionPixels", () => {
    test("flattens to a buffer tight to the selection bbox", () => {
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: 8 })
        const src = solid(8, 8, 1, 1, 1, 1)
        const getLayer: GetActiveLayerTexture = id =>
            id === "n" ? { textureId: src, layerId: null } : null

        // Select the middle 4×4 of an 8×8 node sitting at world origin.
        const entry = copySelectionPixels(rectSelection(2, 2, 6, 6), [node], dimsFor, getLayer)!
        expect(entry).toBeTruthy()
        expect(entry.width).toBe(4)
        expect(entry.height).toBe(4)
        expect(entry.scale).toBe(1)
        expect(entry.worldX).toBe(2)
        expect(entry.worldY).toBe(2)

        // Fully inside the selection → fully opaque everywhere.
        for (let y = 0; y < 4; y++) {
            for (let x = 0; x < 4; x++) {
                expect(alphaAt(entry.textureId, x, y, 4)).toBe(255)
            }
        }

        gpu!.releaseTexture(entry.textureId)
        gpu!.releaseTexture(src)
    })

    test("pixels outside the lasso shape are transparent", () => {
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: 8 })
        const src = solid(8, 8, 1, 1, 1, 1)
        const getLayer: GetActiveLayerTexture = () => ({ textureId: src, layerId: null })

        // A triangle: its bbox is 8×8 but only ~half the buffer is covered,
        // so the far corner outside the hypotenuse must come back clear.
        const tri: Selection = {
            version: 1,
            ops: [{ type: "replace", polygon: [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 0, y: 8 }] }],
        }
        const entry = copySelectionPixels(tri, [node], dimsFor, getLayer)!
        expect(entry.width).toBe(8)
        expect(alphaAt(entry.textureId, 0, 0, 8)).toBe(255)   // inside
        expect(alphaAt(entry.textureId, 7, 7, 8)).toBe(0)     // past the hypotenuse

        gpu!.releaseTexture(entry.textureId)
        gpu!.releaseTexture(src)
    })

    test("a selection over empty board copies nothing", () => {
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: 8 })
        const src = solid(8, 8, 1, 1, 1, 1)
        const getLayer: GetActiveLayerTexture = () => ({ textureId: src, layerId: null })
        // Selection sits far from the node.
        expect(copySelectionPixels(rectSelection(500, 500, 520, 520), [node], dimsFor, getLayer)).toBe(null)
        gpu!.releaseTexture(src)
    })

    test("two nodes flatten into one buffer spanning both", () => {
        // Nodes side by side: a at x 0..8, b at x 8..16.
        const a = makeImageNode({ id: "a", x: 0, y: 0, width: 8 })
        const b = makeImageNode({ id: "b", x: 8, y: 0, width: 8 })
        const srcA = solid(8, 8, 1, 0, 0, 1)
        const srcB = solid(8, 8, 0, 0, 1, 1)
        const getLayer: GetActiveLayerTexture = id => {
            if (id === "a") return { textureId: srcA, layerId: null }
            if (id === "b") return { textureId: srcB, layerId: null }
            return null
        }

        // Straddle the seam: 4..12 covers a's right half and b's left half.
        const entry = copySelectionPixels(rectSelection(4, 0, 12, 8), [a, b], dimsFor, getLayer)!
        expect(entry.width).toBe(8)
        expect(entry.height).toBe(8)
        expect(entry.worldX).toBe(4)

        // Both halves landed: red on the left, blue on the right.
        const back = gpu!.readbackTexture(entry.textureId)!
        const px = (x: number, y: number) => back.data.slice((y * 8 + x) * 4, (y * 8 + x) * 4 + 4)
        expect(px(1, 4)[0]).toBeGreaterThan(200)   // red channel, from a
        expect(px(6, 4)[2]).toBeGreaterThan(200)   // blue channel, from b

        gpu!.releaseTexture(entry.textureId)
        gpu!.releaseTexture(srcA)
        gpu!.releaseTexture(srcB)
    })

    test("flipbook nodes are eligible sources (#474)", () => {
        const fb = makeImageNode({ id: "fb", x: 0, y: 0, width: 8, type: "flipbook" })
        const src = solid(8, 8, 1, 1, 1, 1)
        const getLayer: GetActiveLayerTexture = () => ({ textureId: src, layerId: null })
        const entry = copySelectionPixels(rectSelection(0, 0, 8, 8), [fb], dimsFor, getLayer)
        expect(entry).toBeTruthy()
        gpu!.releaseTexture(entry!.textureId)
        gpu!.releaseTexture(src)
    })
})

// Storage + arbitration

describeIf(gpu !== undefined, "pixel clipboard - storage", () => {
    test("set then get returns the same entry", () => {
        clearPixelClipboard()
        const tex = solid(2, 2, 1, 1, 1, 1)
        const entry: PixelClipboardEntry = {
            textureId: tex, width: 2, height: 2, scale: 1, worldX: 0, worldY: 0, ops: [],
        }
        setPixelClipboard(entry)
        expect(getPixelClipboard()).toBe(entry)
        clearPixelClipboard()
        expect(getPixelClipboard()).toBe(null)
    })

    test("an external clipboard write invalidates the entry and frees its texture", () => {
        clearPixelClipboard()
        const tex = solid(2, 2, 1, 1, 1, 1)
        setPixelClipboard({
            textureId: tex, width: 2, height: 2, scale: 1, worldX: 0, worldY: 0, ops: [],
        })
        expect(getPixelClipboard()).toBeTruthy()
        const liveBefore = magerie.gpu!.getTextureCount()

        // Anything else touching the OS clipboard bumps the change count —
        // this is the same signal node copy uses, which is what keeps the
        // two clipboards mutually exclusive without either knowing about
        // the other.
        magerie.copyToClipboard("some other app copied text")
        expect(getPixelClipboard()).toBe(null)

        // The buffer must be RELEASED, not just hidden: it can be hundreds
        // of MB, and no later code path would free it if the user never
        // copies pixels again.
        expect(magerie.gpu!.getTextureCount()).toBe(liveBefore - 1)
        // Idempotent: the invalidating read already cleared, so this must
        // not double-release.
        clearPixelClipboard()
        expect(magerie.gpu!.getTextureCount()).toBe(liveBefore - 1)
    })
})

// Paste geometry

describeIf(gpu !== undefined, "pixel clipboard - paste geometry", () => {
    function makeEntry(w = 4, h = 4, scale = 1, worldX = 10, worldY = 20): PixelClipboardEntry {
        return {
            textureId: solid(w, h, 1, 1, 1, 1),
            width: w, height: h, scale, worldX, worldY,
            // Shape stored relative to the buffer's top-left.
            ops: [{
                type: "replace",
                polygon: [
                    { x: 0, y: 0 }, { x: w * scale, y: 0 },
                    { x: w * scale, y: h * scale }, { x: 0, y: h * scale },
                ],
            }],
        }
    }

    test("the buffer transform maps buffer pixels to world 1:1 at scale 1", () => {
        const t = makeBufferTransform(10, 20, 4, 4, 1)
        expect(canvasToWorld(0, 0, t)).toEqual({ x: 10, y: 20 })
        expect(canvasToWorld(4, 4, t)).toEqual({ x: 14, y: 24 })
    })

    test("the buffer transform honours a non-unit scale", () => {
        // scale 2 = each buffer pixel covers 2 world units.
        const t = makeBufferTransform(0, 0, 4, 4, 2)
        expect(canvasToWorld(4, 4, t)).toEqual({ x: 8, y: 8 })
    })

    test("a pasted source anchors its top-left at the paste position", () => {
        const entry = makeEntry()
        const src = pastedSourceFromEntry(entry, 100, 200)!
        expect(src.sourceNodeId).toBe("")
        expect(src.canvasW).toBe(4)
        // Independent texture: releasing the piece must not free the entry.
        expect(src.liftedTextureId).not.toBe(entry.textureId)
        expect(canvasToWorld(0, 0, src.sourceTransform)).toEqual({ x: 100, y: 200 })

        gpu!.releaseTexture(src.liftedTextureId)
        gpu!.releaseTexture(entry.textureId)
    })

    test("the pasted selection tracks the paste position and bumps version", () => {
        const entry = makeEntry()
        const sel = pastedSelectionFromEntry(entry, 100, 200, 7)
        expect(sel.version).toBe(8)
        expect(sel.ops[0].polygon[0]).toEqual({ x: 100, y: 200 })
        expect(sel.ops[0].polygon[2]).toEqual({ x: 104, y: 204 })

        const bbox = pastedBbox(entry, 100, 200)
        expect(bbox).toEqual({ minX: 100, minY: 200, maxX: 104, maxY: 204 })
        gpu!.releaseTexture(entry.textureId)
    })

    test("paste-in-place when the copied region still overlaps the target", () => {
        // Entry came from world (10, 20); the target covers it.
        const entry = makeEntry(4, 4, 1, 10, 20)
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: 64 })
        const t = makeNodeTransform(node, dimsFor(node))
        expect(resolvePastePosition(entry, t, dimsFor(node))).toEqual({ x: 10, y: 20 })
        gpu!.releaseTexture(entry.textureId)
    })

    test("centres on the target when the copied region is elsewhere", () => {
        // Entry from world (500, 500); target is an 8×8 node at the origin,
        // so paste-in-place would drop the pixels off-node entirely.
        const entry = makeEntry(4, 4, 1, 500, 500)
        const node = makeImageNode({ id: "n", x: 0, y: 0, width: 8 })
        const t = makeNodeTransform(node, dimsFor(node))
        // Node spans world 0..8; a 4×4 buffer centred on it starts at (2, 2).
        expect(resolvePastePosition(entry, t, dimsFor(node))).toEqual({ x: 2, y: 2 })
        gpu!.releaseTexture(entry.textureId)
    })

    test("no target node → the entry returns to where it came from", () => {
        const entry = makeEntry(4, 4, 1, 33, 44)
        expect(resolvePastePosition(entry, null, null)).toEqual({ x: 33, y: 44 })
        gpu!.releaseTexture(entry.textureId)
    })
})

// Round trip: copy -> paste -> commit

describeIf(gpu !== undefined, "pixel clipboard - copy/paste round trip", () => {
    test("pasted pixels bake into the destination node at the paste position", () => {
        // Source: an 8×8 node holding white pixels; copy its left half.
        const source = makeImageNode({ id: "src", x: 0, y: 0, width: 8 })
        const srcTex = solid(8, 8, 1, 1, 1, 1)
        const entry = copySelectionPixels(
            rectSelection(0, 0, 4, 8), [source], dimsFor,
            () => ({ textureId: srcTex, layerId: null }),
        )!
        expect(entry.width).toBe(4)
        expect(entry.height).toBe(8)

        // Destination: a separate empty 8×8 node. Paste at its top-left.
        const dest = makeImageNode({ id: "dst", x: 100, y: 100, width: 8 })
        const destTex = gpu!.createBlankTexture(8, 8, 0, 0, 0, 0)
        const piece = pastedSourceFromEntry(entry, 100, 100)!

        let installed = ""
        const changes = commitFloatingBufferWithTransform(
            [piece],
            transformationFromPivot({ x: 102, y: 104 }),
            [dest],
            dimsFor,
            () => ({ textureId: destTex, layerId: null }),
            (_id, newId) => { installed = newId },
        )
        expect(changes).toHaveLength(1)
        expect(installed).toBeTruthy()

        // The copied 4×8 strip landed in the dest's left half; the right
        // half is untouched (still transparent).
        expect(alphaAt(installed, 1, 4, 8)).toBe(255)
        expect(alphaAt(installed, 6, 4, 8)).toBe(0)

        releaseCommitChanges(changes)
        gpu!.releaseTexture(installed)
        gpu!.releaseTexture(piece.liftedTextureId)
        gpu!.releaseTexture(destTex)
        gpu!.releaseTexture(entry.textureId)
        gpu!.releaseTexture(srcTex)
    })

    test("pasting twice yields two independent pieces; the entry survives", () => {
        const source = makeImageNode({ id: "src", x: 0, y: 0, width: 4 })
        const srcTex = solid(4, 4, 1, 1, 1, 1)
        const entry = copySelectionPixels(
            rectSelection(0, 0, 4, 4), [source], dimsFor,
            () => ({ textureId: srcTex, layerId: null }),
        )!

        const a = pastedSourceFromEntry(entry, 0, 0)!
        const b = pastedSourceFromEntry(entry, 50, 50)!
        expect(a.liftedTextureId).not.toBe(b.liftedTextureId)

        // Releasing one piece must leave the other AND the clipboard entry
        // intact — otherwise a second Cmd+V would paste freed memory.
        gpu!.releaseTexture(a.liftedTextureId)
        expect(alphaAt(b.liftedTextureId, 2, 2, 4)).toBe(255)
        expect(alphaAt(entry.textureId, 2, 2, 4)).toBe(255)

        gpu!.releaseTexture(b.liftedTextureId)
        gpu!.releaseTexture(entry.textureId)
        gpu!.releaseTexture(srcTex)
    })
})

// Node context menu — paste into the right-clicked pixel node

describe("pixel clipboard - node menu paste entry", () => {
    interface MenuProbe { ids: string[]; calls: string[]; pasteDisabled: boolean | undefined }

    function MenuTester({ nodeType, hasPixels, probe }: {
        nodeType: string
        hasPixels: boolean
        probe: MenuProbe
    }) {
        const nodes: GraphNode[] = [{ id: "n1", type: nodeType, x: 0, y: 0, params: {} } as GraphNode]
        const nodesRef = useRef(nodes)
        nodesRef.current = nodes
        const connectionsRef = useRef([])
        const selectedNodeIdsRef = useRef(new Set<string>())
        const selectedConnectionIdsRef = useRef(new Set<string>())

        const contextMenu = useNodeGraphContextMenu({
            nodesRef: nodesRef as never,
            connectionsRef: connectionsRef as never,
            selectedNodeIdsRef: selectedNodeIdsRef as never,
            selectedConnectionIdsRef: selectedConnectionIdsRef as never,
            copySelectedNodes: () => {},
            deleteSelectedNodes: () => {},
            pasteNodes: () => { probe.calls.push("pasteNodes") },
            canPasteAnything: () => hasPixels,
            canPastePixels: () => hasPixels,
            isPixelPasteTarget: node => node.type === "image" || node.type === "flipbook",
            pastePixelsInto: id => { probe.calls.push(`pastePixelsInto:${id}`) },
            zoomToFit: () => {},
            resetZoom: () => {},
            reorderNodes: () => {},
            convertSelectionToSubgraph: () => {},
            emitAction: () => {},
        })

        const items = contextMenu.getNodeMenuItems("n1")
        probe.ids = items.map(i => ("separator" in i ? "|" : i.id))
        const paste = items.find(i => !("separator" in i) && !("stepper" in i) && i.id === "paste-pixels")
        probe.pasteDisabled = paste && !("separator" in paste) && !("stepper" in paste)
            ? paste.disabled
            : undefined
        if (paste && "onSelect" in paste) paste.onSelect()

        return <View><Text testID="probe">{probe.ids.join(",")}</Text></View>
    }

    test("pixel nodes get a Paste entry that targets the right-clicked node", () => {
        const probe: MenuProbe = { ids: [], calls: [], pasteDisabled: undefined }
        mountTestHarness(<MenuTester nodeType="image" hasPixels probe={probe} />)
        expect(probe.ids).toContain("paste-pixels")
        expect(probe.pasteDisabled).toBe(false)
        // The target is named directly. Going through selectNodes instead
        // would collapse a multi-selection as a side effect of pasting, and
        // would make the paste depend on the selection store updating
        // synchronously.
        expect(probe.calls).toEqual(["pastePixelsInto:n1"])
    })

    test("flipbook nodes are paste targets too (#474)", () => {
        const probe: MenuProbe = { ids: [], calls: [], pasteDisabled: undefined }
        mountTestHarness(<MenuTester nodeType="flipbook" hasPixels probe={probe} />)
        expect(probe.ids).toContain("paste-pixels")
    })

    test("an empty pixel clipboard renders the entry disabled", () => {
        const probe: MenuProbe = { ids: [], calls: [], pasteDisabled: undefined }
        mountTestHarness(<MenuTester nodeType="image" hasPixels={false} probe={probe} />)
        expect(probe.ids).toContain("paste-pixels")
        expect(probe.pasteDisabled).toBe(true)
    })

    test("non-pixel nodes have no Paste entry at all", () => {
        const probe: MenuProbe = { ids: [], calls: [], pasteDisabled: undefined }
        mountTestHarness(<MenuTester nodeType="blur" hasPixels probe={probe} />)
        expect(probe.ids).not.toContain("paste-pixels")
        expect(probe.calls).toEqual([])
    })
})

// Cancel safety

describeIf(gpu !== undefined, "pixel clipboard - cancel safety", () => {
    test("restoreSources skips synthetic pasted pieces", () => {
        const entry: PixelClipboardEntry = {
            textureId: solid(4, 4, 1, 1, 1, 1),
            width: 4, height: 4, scale: 1, worldX: 0, worldY: 0, ops: [],
        }
        const src = pastedSourceFromEntry(entry, 0, 0)!

        // A pasted piece has no origin node and no pre-cut snapshot. Cancel
        // must leave the board alone rather than swapping empty ids around.
        const swaps: string[] = []
        restoreSources([src], nodeId => { swaps.push(nodeId) })
        expect(swaps).toEqual([])

        gpu!.releaseTexture(src.liftedTextureId)
        gpu!.releaseTexture(entry.textureId)
    })
})
