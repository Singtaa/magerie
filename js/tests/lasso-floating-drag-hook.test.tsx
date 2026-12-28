// Phase 5g: useFloatingPixelDrag hook — lift / drag / commit / cancel state
// machine for the V-key pixel-translation workflow.
//
// Mounts the hook inside a tiny harness component that exposes its API to
// the test, then exercises each branch:
//   - tryStartDrag fails when no selection / no mask / point outside selection
//   - tryStartDrag succeeds → state goes to dragging, sources lifted, source
//     layers swapped
//   - updateDrag updates the world delta and rebuilds the overlay map
//   - endDrag commits + releases sources, returns CommitChange list
//   - cancelDrag restores source layers + releases sources

import React from "react"
import {
    useFloatingPixelDrag,
    type UseFloatingPixelDragDeps,
    type UseFloatingPixelDragResult,
} from "../src/node-graph/hooks"
import {
    rasterizeSelectionMask,
    type Selection,
    type SelectionMask,
    type GetActiveLayerTexture,
    type SetActiveLayerTexture,
    type GetNodeCanvasDims,
} from "../src/lasso"
import type { GraphNode } from "../src/graph-model"
import { View } from "magerie-react"
import {
    describe,
    describeIf,
    test,
    expect,
    mountTestHarness,
} from "./framework"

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
        width: props.width ?? 100,
        height: props.height ?? 100,
        rotation: props.rotation,
        params: { canvasWidth: props.width ?? 100, canvasHeight: props.height ?? 100 },
        hidden: props.hidden,
        instanceOf: props.instanceOf,
    }
}

/** Wrap the hook in a host component, capture its result via a ref so the
 *  test body can call its imperative methods directly. */
function HookHost({
    deps,
    apiRef,
}: {
    deps: UseFloatingPixelDragDeps
    apiRef: { current: UseFloatingPixelDragResult | null }
}): React.ReactElement {
    const result = useFloatingPixelDrag(deps)
    apiRef.current = result
    return <View testID="hook-host" />
}

/** Build a selection that covers a 100x100 rectangle at world (0, 0)..(100, 100). */
function buildBoxSelection(): Selection {
    return {
        version: 1,
        ops: [{
            type: "replace",
            polygon: [
                { x: 0, y: 0 },
                { x: 100, y: 0 },
                { x: 100, y: 100 },
                { x: 0, y: 100 },
            ],
        }],
    }
}

/** Pre-compute a lasso selection mask (used by isInsideSelectionMask). */
function buildSelectionMask(): SelectionMask {
    return rasterizeSelectionMask(buildBoxSelection(), { px: 1 })!
}

describeIf(gpu !== undefined, "Phase 5g - useFloatingPixelDrag", () => {
    test("tryStartDrag returns false when no selection", () => {
        const apiRef = { current: null as UseFloatingPixelDragResult | null }
        const node = makeImageNode({ id: "n", x: 0, y: 0 })
        const deps: UseFloatingPixelDragDeps = {
            getSelection: () => null,
            getSelectionMask: () => null,
            getNodes: () => [node],
            getNodeCanvasDims: () => ({ w: 100, h: 100 }),
            getActiveLayerTexture: () => null,
            setActiveLayerTexture: () => {},
        }
        mountTestHarness(<HookHost deps={deps} apiRef={apiRef} />)
        const started = apiRef.current!.tryStartDrag(50, 50)
        expect(started).toBe(false)
        expect(apiRef.current!.isDragging).toBe(false)
    })

    test("tryStartDrag returns false when click is outside selection", () => {
        const apiRef = { current: null as UseFloatingPixelDragResult | null }
        const node = makeImageNode({ id: "n", x: 0, y: 0 })
        const tex = gpu!.createBlankTexture(100, 100, 1, 1, 1, 1)
        const sel = buildBoxSelection()
        const mask = buildSelectionMask()
        const deps: UseFloatingPixelDragDeps = {
            getSelection: () => sel,
            getSelectionMask: () => mask,
            getNodes: () => [node],
            getNodeCanvasDims: () => ({ w: 100, h: 100 }),
            getActiveLayerTexture: () => ({ textureId: tex, layerId: null }),
            setActiveLayerTexture: () => {},
        }
        mountTestHarness(<HookHost deps={deps} apiRef={apiRef} />)
        // Outside the box selection (selection covers (0,0)..(100,100); 200,200 is outside).
        const started = apiRef.current!.tryStartDrag(200, 200)
        expect(started).toBe(false)
        expect(apiRef.current!.isDragging).toBe(false)
        gpu!.releaseTexture(tex)
    })

    test("tryStartDrag → updateDrag → endDrag full happy path", () => {
        const apiRef = { current: null as UseFloatingPixelDragResult | null }
        const node = makeImageNode({ id: "n", x: 0, y: 0 })
        const tex = gpu!.createBlankTexture(100, 100, 1, 1, 1, 1)
        const sel = buildBoxSelection()
        const mask = buildSelectionMask()

        const setCalls: Array<{ nodeId: string; newId: string }> = []
        const deps: UseFloatingPixelDragDeps = {
            getSelection: () => sel,
            getSelectionMask: () => mask,
            getNodes: () => [node],
            getNodeCanvasDims: () => ({ w: 100, h: 100 }),
            getActiveLayerTexture: () => ({ textureId: tex, layerId: null }),
            setActiveLayerTexture: (id, newId) => setCalls.push({ nodeId: id, newId }),
        }

        mountTestHarness(<HookHost deps={deps} apiRef={apiRef} />)

        // Start drag at world (50, 50) — inside the selection box.
        const started = apiRef.current!.tryStartDrag(50, 50)
        expect(started).toBe(true)
        expect(apiRef.current!.isDragging).toBe(true)
        expect(apiRef.current!.debugState.sourceCount).toBe(1)
        // Cut step ran: setActiveLayerTexture called once with the cut texture.
        expect(setCalls).toHaveLength(1)
        expect(setCalls[0].nodeId).toBe("n")

        // Drag to (60, 70) → delta (10, 20).
        apiRef.current!.updateDrag(60, 70)
        expect(apiRef.current!.debugState.dragDeltaX).toBe(10)
        expect(apiRef.current!.debugState.dragDeltaY).toBe(20)

        // Overlay map exposes one entry with one overlay for the source node.
        const overlays = apiRef.current!.floatingOverlaysByNodeId.get("n")
        expect(overlays).toBeDefined()
        expect(overlays!).toHaveLength(1)
        expect(overlays![0].dragWorldDelta.x).toBe(10)
        expect(overlays![0].dragWorldDelta.y).toBe(20)

        // End drag at (60, 70). Commit pastes the piece back at the dragged
        // offset. Source node IS a valid commit dest (it's still an Image
        // node), so we expect one CommitChange.
        const result = apiRef.current!.endDrag(60, 70)
        expect(result).not.toBeNull()
        expect(result!.changes).toHaveLength(1)
        expect(result!.changes[0].destNodeId).toBe("n")
        // Swap counts: the cut is history-free (uncounted); the commit
        // install is the single history-carrying swap = 1 for "n". The
        // install phase is 2 setter calls (history-free pre-cut restore +
        // counted final install) — 3 setter calls total with the cut.
        expect(result!.swapCountsByNodeId.get("n")).toBe(1)
        expect(setCalls).toHaveLength(3)

        // Drag state cleared after commit.
        expect(apiRef.current!.isDragging).toBe(false)
        expect(apiRef.current!.floatingOverlaysByNodeId.size).toBe(0)

        // Cleanup. setCalls[0] = cut texture (ownership passed to the mock
        // setter); setCalls[1] = the pre-cut original, already released by
        // releaseLiftedSources inside endDrag — do NOT release it again;
        // setCalls[2] = changes[0].newTextureId, released via the changes loop.
        gpu!.releaseTexture(setCalls[0].newId)
        for (const c of result!.changes) {
            gpu!.releaseTexture(c.previousTextureId)
            gpu!.releaseTexture(c.newTextureId)
        }
        gpu!.releaseTexture(tex)
    })

    test("cancelDrag restores source layer + clears state", () => {
        const apiRef = { current: null as UseFloatingPixelDragResult | null }
        const node = makeImageNode({ id: "n", x: 0, y: 0 })
        const tex = gpu!.createBlankTexture(100, 100, 1, 1, 1, 1)
        const sel = buildBoxSelection()
        const mask = buildSelectionMask()

        const setCalls: Array<{ nodeId: string; newId: string }> = []
        const deps: UseFloatingPixelDragDeps = {
            getSelection: () => sel,
            getSelectionMask: () => mask,
            getNodes: () => [node],
            getNodeCanvasDims: () => ({ w: 100, h: 100 }),
            getActiveLayerTexture: () => ({ textureId: tex, layerId: null }),
            setActiveLayerTexture: (id, newId) => setCalls.push({ nodeId: id, newId }),
        }

        mountTestHarness(<HookHost deps={deps} apiRef={apiRef} />)
        apiRef.current!.tryStartDrag(50, 50)
        expect(apiRef.current!.isDragging).toBe(true)
        expect(setCalls).toHaveLength(1)  // cut

        apiRef.current!.cancelDrag()
        expect(apiRef.current!.isDragging).toBe(false)
        // Restore should have called setActiveLayerTexture again — with the
        // lift-time SNAPSHOT of the original (an independent copy, not the
        // live `tex` id which the cut overwrote in place, #244).
        expect(setCalls).toHaveLength(2)
        const restoredId = setCalls[1].newId
        expect(restoredId).toBeTruthy()
        expect(restoredId).not.toBe(tex)
        expect(restoredId).not.toBe(setCalls[0].newId)  // not the cut texture

        // Cleanup.
        gpu!.releaseTexture(setCalls[0].newId)  // cut texture
        gpu!.releaseTexture(restoredId)         // balance restoreSources' retain
        gpu!.releaseTexture(tex)
    })

    test("swap counts: whole gesture = 1 history-carrying swap per node", () => {
        // Single Image node. Drag in place (delta = 0). Source IS dest, so
        // commit blits the piece back onto the source. The cut is
        // history-free and uncounted; the commit install is the single
        // counted swap — 1 for the node, matching the ONE canvas history
        // entry the gesture pushes (finding-1 contract).
        const apiRef = { current: null as UseFloatingPixelDragResult | null }
        const node = makeImageNode({ id: "n", x: 0, y: 0 })
        const tex = gpu!.createBlankTexture(100, 100, 1, 1, 1, 1)
        const sel = buildBoxSelection()
        const mask = buildSelectionMask()
        const setCalls: Array<{ nodeId: string; newId: string }> = []
        const deps: UseFloatingPixelDragDeps = {
            getSelection: () => sel,
            getSelectionMask: () => mask,
            getNodes: () => [node],
            getNodeCanvasDims: () => ({ w: 100, h: 100 }),
            getActiveLayerTexture: () => ({ textureId: tex, layerId: null }),
            setActiveLayerTexture: (id, newId) => setCalls.push({ nodeId: id, newId }),
        }
        mountTestHarness(<HookHost deps={deps} apiRef={apiRef} />)
        apiRef.current!.tryStartDrag(50, 50)
        const result = apiRef.current!.endDrag(50, 50)
        expect(result).not.toBeNull()
        expect(result!.swapCountsByNodeId.get("n")).toBe(1)
        // Cleanup. setCalls: [cut, pre-cut restore, final install]. The
        // restore texture is the lift-time original, already released by
        // releaseLiftedSources inside endDrag; the install texture is
        // changes[0].newTextureId, released via the changes loop below.
        gpu!.releaseTexture(setCalls[0].newId)
        for (const c of result!.changes) {
            gpu!.releaseTexture(c.previousTextureId)
            gpu!.releaseTexture(c.newTextureId)
        }
        gpu!.releaseTexture(tex)
    })

    test("endDrag returns null when no drag in progress", () => {
        const apiRef = { current: null as UseFloatingPixelDragResult | null }
        const deps: UseFloatingPixelDragDeps = {
            getSelection: () => null,
            getSelectionMask: () => null,
            getNodes: () => [],
            getNodeCanvasDims: () => ({ w: 100, h: 100 }),
            getActiveLayerTexture: () => null,
            setActiveLayerTexture: () => {},
        }
        mountTestHarness(<HookHost deps={deps} apiRef={apiRef} />)
        const result = apiRef.current!.endDrag(0, 0)
        expect(result).toBeNull()
    })

    test("clone mode: tryStartDrag skips cut, commit-back yields 1 swap not 2", () => {
        // Alt-V-drag: source pixels stay intact, the lifted piece is a clone.
        // The source layer's texture is NOT swapped at lift time — only the
        // commit's blit-onto-dest produces a setActiveLayerTexture call.
        // Source-IS-dest case ⇒ swap count for that node is 1 (commit only),
        // same as normal mode post-finding-1: one history-carrying install.
        const apiRef = { current: null as UseFloatingPixelDragResult | null }
        const node = makeImageNode({ id: "n", x: 0, y: 0 })
        const tex = gpu!.createBlankTexture(100, 100, 1, 1, 1, 1)
        const sel = buildBoxSelection()
        const mask = buildSelectionMask()
        const setCalls: Array<{ nodeId: string; newId: string }> = []
        const deps: UseFloatingPixelDragDeps = {
            getSelection: () => sel,
            getSelectionMask: () => mask,
            getNodes: () => [node],
            getNodeCanvasDims: () => ({ w: 100, h: 100 }),
            getActiveLayerTexture: () => ({ textureId: tex, layerId: null }),
            setActiveLayerTexture: (id, newId) => setCalls.push({ nodeId: id, newId }),
        }
        mountTestHarness(<HookHost deps={deps} apiRef={apiRef} />)

        const started = apiRef.current!.tryStartDrag(50, 50, { cloneMode: true })
        expect(started).toBe(true)
        // Cut step skipped: no setActiveLayerTexture call yet.
        expect(setCalls).toHaveLength(0)

        const result = apiRef.current!.endDrag(50, 50)
        expect(result).not.toBeNull()
        // One CommitChange (commit blits onto the source node — same as normal).
        expect(result!.changes).toHaveLength(1)
        // Swap count = 1: only the commit. Cut never ran in clone mode.
        expect(result!.swapCountsByNodeId.get("n")).toBe(1)

        // Cleanup.
        for (const c of setCalls) gpu!.releaseTexture(c.newId)
        for (const c of result!.changes) {
            gpu!.releaseTexture(c.previousTextureId)
            gpu!.releaseTexture(c.newTextureId)
        }
        gpu!.releaseTexture(tex)
    })

    test("clone mode: cancelDrag skips restore (no extra swap call)", () => {
        // In clone mode the source layer was never cut, so cancel has nothing
        // to restore. Verify: no setActiveLayerTexture calls fire across the
        // whole start→cancel cycle.
        const apiRef = { current: null as UseFloatingPixelDragResult | null }
        const node = makeImageNode({ id: "n", x: 0, y: 0 })
        const tex = gpu!.createBlankTexture(100, 100, 1, 1, 1, 1)
        const sel = buildBoxSelection()
        const mask = buildSelectionMask()
        const setCalls: Array<{ nodeId: string; newId: string }> = []
        const deps: UseFloatingPixelDragDeps = {
            getSelection: () => sel,
            getSelectionMask: () => mask,
            getNodes: () => [node],
            getNodeCanvasDims: () => ({ w: 100, h: 100 }),
            getActiveLayerTexture: () => ({ textureId: tex, layerId: null }),
            setActiveLayerTexture: (id, newId) => setCalls.push({ nodeId: id, newId }),
        }
        mountTestHarness(<HookHost deps={deps} apiRef={apiRef} />)

        apiRef.current!.tryStartDrag(50, 50, { cloneMode: true })
        expect(apiRef.current!.isDragging).toBe(true)
        expect(setCalls).toHaveLength(0)

        apiRef.current!.cancelDrag()
        expect(apiRef.current!.isDragging).toBe(false)
        // Still zero — restore was correctly skipped.
        expect(setCalls).toHaveLength(0)

        gpu!.releaseTexture(tex)
    })

    test("debugState.cloneMode reflects the active drag's mode", () => {
        // The hook's debugState is what NodeGraph surfaces via the hidden
        // `debug-floating-pixel-drag` element. It's the public observable
        // of clone-mode at runtime — pin it down so a future refactor that
        // accidentally drops `cloneMode` from the state shape gets caught,
        // and so an integration test (when scaffolding allows) has a stable
        // observation point.
        const apiRef = { current: null as UseFloatingPixelDragResult | null }
        const node = makeImageNode({ id: "n", x: 0, y: 0 })
        const tex = gpu!.createBlankTexture(100, 100, 1, 1, 1, 1)
        const sel = buildBoxSelection()
        const mask = buildSelectionMask()
        const deps: UseFloatingPixelDragDeps = {
            getSelection: () => sel,
            getSelectionMask: () => mask,
            getNodes: () => [node],
            getNodeCanvasDims: () => ({ w: 100, h: 100 }),
            getActiveLayerTexture: () => ({ textureId: tex, layerId: null }),
            setActiveLayerTexture: () => {},
        }
        mountTestHarness(<HookHost deps={deps} apiRef={apiRef} />)

        // Idle.
        expect(apiRef.current!.debugState.cloneMode).toBe(false)

        // Clone-mode drag → debugState.cloneMode flips to true.
        apiRef.current!.tryStartDrag(50, 50, { cloneMode: true })
        expect(apiRef.current!.debugState.cloneMode).toBe(true)
        apiRef.current!.cancelDrag()
        // Back to false after cancel (state cleared).
        expect(apiRef.current!.debugState.cloneMode).toBe(false)

        gpu!.releaseTexture(tex)
    })
})

// Marquee-only move (#244): a selection sitting over empty board (no Image
// node underneath) lifts no pixels, but a V-drag should still START and move
// the marquee. These exercise the no-pixel path, which needs no GPU.
describe("useFloatingPixelDrag - marquee-only move (empty board)", () => {
    test("tryStartDrag starts a pixel-less drag when no Image node is under the selection", () => {
        const apiRef = { current: null as UseFloatingPixelDragResult | null }
        const sel = buildBoxSelection()
        const mask = buildSelectionMask()
        const setCalls: Array<{ nodeId: string; newId: string }> = []
        const deps: UseFloatingPixelDragDeps = {
            getSelection: () => sel,
            getSelectionMask: () => mask,
            getNodes: () => [],                              // empty board
            getNodeCanvasDims: () => ({ w: 100, h: 100 }),
            getActiveLayerTexture: () => null,
            setActiveLayerTexture: (id, newId) => setCalls.push({ nodeId: id, newId }),
        }
        mountTestHarness(<HookHost deps={deps} apiRef={apiRef} />)

        // Inside the selection box → drag starts even though nothing lifts.
        const started = apiRef.current!.tryStartDrag(50, 50)
        expect(started).toBe(true)
        expect(apiRef.current!.isDragging).toBe(true)
        expect(apiRef.current!.debugState.sourceCount).toBe(0)
        // No pixels → no cut → no layer swaps.
        expect(setCalls).toHaveLength(0)

        // The marquee follows the cursor via dragWorldDelta.
        apiRef.current!.updateDrag(60, 75)
        expect(apiRef.current!.debugState.dragDeltaX).toBe(10)
        expect(apiRef.current!.debugState.dragDeltaY).toBe(25)

        // Commit: no sources → no changes, no swaps. (NodeGraph then records
        // a graph-scope lasso-change for the marquee translate; that wiring
        // is in the pointer handler, not this hook.)
        const result = apiRef.current!.endDrag(60, 75)
        expect(result).not.toBeNull()
        expect(result!.changes).toHaveLength(0)
        expect(result!.swapCountsByNodeId.size).toBe(0)
        expect(apiRef.current!.isDragging).toBe(false)
    })

    test("tryStartDrag still returns false when the click is outside the selection", () => {
        // The inside-the-mask gate is unchanged: a click on empty board that's
        // also outside the selection must NOT start a marquee drag.
        const apiRef = { current: null as UseFloatingPixelDragResult | null }
        const sel = buildBoxSelection()
        const mask = buildSelectionMask()
        const deps: UseFloatingPixelDragDeps = {
            getSelection: () => sel,
            getSelectionMask: () => mask,
            getNodes: () => [],
            getNodeCanvasDims: () => ({ w: 100, h: 100 }),
            getActiveLayerTexture: () => null,
            setActiveLayerTexture: () => {},
        }
        mountTestHarness(<HookHost deps={deps} apiRef={apiRef} />)
        const started = apiRef.current!.tryStartDrag(300, 300) // outside (0..100)
        expect(started).toBe(false)
        expect(apiRef.current!.isDragging).toBe(false)
    })

    test("cancelDrag clears a marquee-only drag with no layer swaps", () => {
        const apiRef = { current: null as UseFloatingPixelDragResult | null }
        const sel = buildBoxSelection()
        const mask = buildSelectionMask()
        const setCalls: Array<{ nodeId: string; newId: string }> = []
        const deps: UseFloatingPixelDragDeps = {
            getSelection: () => sel,
            getSelectionMask: () => mask,
            getNodes: () => [],
            getNodeCanvasDims: () => ({ w: 100, h: 100 }),
            getActiveLayerTexture: () => null,
            setActiveLayerTexture: (id, newId) => setCalls.push({ nodeId: id, newId }),
        }
        mountTestHarness(<HookHost deps={deps} apiRef={apiRef} />)
        apiRef.current!.tryStartDrag(50, 50)
        expect(apiRef.current!.isDragging).toBe(true)
        apiRef.current!.cancelDrag()
        expect(apiRef.current!.isDragging).toBe(false)
        expect(setCalls).toHaveLength(0)
    })
})
