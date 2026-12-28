// useLassoTransform lifecycle tests.
//
// Verifies that the hook owns the lift / cut / restore plumbing the same
// way useFloatingPixelDrag does, but driven by an enter()/cancel() pair
// rather than pointer events. Phase C will add commit() with a transform
// matrix.
//
// Key invariants under test:
//   - enter() lifts pixels (calls getActiveLayerTexture, swaps via the cut)
//     and switches the hook to "active". markMutation: false everywhere —
//     the lift and the restore are intermediate states.
//   - cancel() restores source layers to their pre-lift textures (same id
//     as originally returned by getActiveLayerTexture) and goes idle.
//   - enter() with no selection is a no-op.
//   - enter() while already active is a no-op (idempotent).

import React, { useImperativeHandle, forwardRef, useRef } from "react"
import { Text, View } from "magerie-react"
import {
    emptySelection,
    applySelection,
    type Selection,
    type SelectionOp,
    type GetActiveLayerTexture,
    type SetActiveLayerTexture,
    type SetActiveLayerTextureOpts,
    type Transformation,
} from "../src/lasso"
import { useLassoTransform } from "../src/node-graph/hooks"
import type { GraphNode } from "../src/graph-model"
import {
    describe,
    describeIf,
    test,
    expect,
    mountTestHarness,
    getElement,
    flushAll,
} from "./framework"

const gpu = magerie.gpu
function makeImageNode(id: string, x: number, y: number, w: number, h: number): GraphNode {
    return {
        id, type: "image", x, y, label: "Image",
        inputs: [], outputs: [],
        width: w, height: h,
    }
}

interface SwapRecord {
    nodeId: string
    newTextureId: string
    markMutation: boolean
}

interface HarnessApi {
    enter: () => boolean
    cancel: () => void
    commit: () => ReturnType<ReturnType<typeof useLassoTransform>["commit"]>
    setTransformation: (next: Transformation | ((prev: Transformation) => Transformation)) => void
    commitGesture: (before: Transformation) => void
    undoTransform: () => boolean
    redoTransform: () => boolean
    getTransformation: () => Transformation | null
    getSwaps: () => SwapRecord[]
    isActive: () => boolean
    sourceCount: () => number
    undoDepth: () => number
    redoDepth: () => number
}

interface HarnessProps {
    selection: Selection | null
    nodes: ReadonlyArray<GraphNode>
    /** A function returning the source texture for each node id. Returning
     *  null marks the node as "no writable layer" (lift skips it). */
    sourceTextureForNode: (id: string) => string | null
}

const Harness = forwardRef<HarnessApi, HarnessProps>(({ selection, nodes, sourceTextureForNode }, ref) => {
    const swapsRef = useRef<SwapRecord[]>([])
    // Track the live layer texture per node — restoreSources should swap
    // it back to the original (asserted in the cancel test).
    const liveTextureRef = useRef<Map<string, string>>(new Map(
        nodes.map(n => [n.id, sourceTextureForNode(n.id) ?? ""])
    ))

    const getActiveLayerTexture: GetActiveLayerTexture = (nodeId: string) => {
        const id = liveTextureRef.current.get(nodeId)
        return id ? { textureId: id, layerId: null } : null
    }

    const setActiveLayerTexture: SetActiveLayerTexture = (nodeId, newId, opts?: SetActiveLayerTextureOpts) => {
        swapsRef.current.push({ nodeId, newTextureId: newId, markMutation: !!opts?.markMutation })
        // RETAIN: this mock models swap-in-place (the passed id becomes the
        // live layer), but production callers now release their allocations
        // after the real setter CLONES the pixels. Without a retain the
        // "live layer" here would be a dead id by commit time.
        if (magerie.gpu?.hasTexture(newId)) magerie.gpu.retainTexture(newId)
        liveTextureRef.current.set(nodeId, newId)
    }

    const result = useLassoTransform({
        getSelection: () => selection,
        getNodes: () => nodes,
        getNodeCanvasDims: (node: GraphNode) => ({ w: node.width ?? 0, h: node.height ?? 0 }),
        getActiveLayerTexture,
        setActiveLayerTexture,
    })

    // Mirror the latest hook result into a ref so the imperative getters
    // always read fresh values — production reads lassoTransformRef.current
    // the same way. (Without this, a test that caches `ref.current` once would
    // read render-time-stale transformation/debugState after a flushAll.)
    const resultRef = useRef(result)
    resultRef.current = result

    useImperativeHandle(ref, () => ({
        enter: () => resultRef.current.enter(),
        cancel: () => resultRef.current.cancel(),
        commit: () => resultRef.current.commit(),
        setTransformation: (next) => resultRef.current.setTransformation(next),
        commitGesture: (before) => resultRef.current.commitGesture(before),
        undoTransform: () => resultRef.current.undoTransform(),
        redoTransform: () => resultRef.current.redoTransform(),
        getTransformation: () => resultRef.current.transformation,
        getSwaps: () => [...swapsRef.current],
        isActive: () => resultRef.current.isActive,
        sourceCount: () => resultRef.current.debugState.sourceCount,
        undoDepth: () => resultRef.current.debugState.undoDepth,
        redoDepth: () => resultRef.current.debugState.redoDepth,
    }), [])

    return (
        <View>
            <Text testID="probe-active">{result.isActive ? "1" : "0"}</Text>
            <Text testID="probe-source-count">{String(result.debugState.sourceCount)}</Text>
        </View>
    )
})
Harness.displayName = "TransformHookHarness"

function makeFullSelection(node: GraphNode): Selection {
    // Polygon covering the full node bounds in world space — picked tight
    // so buildPerNodeMasks emits a non-empty mask.
    const op: SelectionOp = {
        type: "replace",
        polygon: [
            { x: node.x, y: node.y },
            { x: node.x + (node.width ?? 0), y: node.y },
            { x: node.x + (node.width ?? 0), y: node.y + (node.height ?? 0) },
            { x: node.x, y: node.y + (node.height ?? 0) },
        ],
    }
    return applySelection(emptySelection(), op)
}

describeIf(gpu !== undefined, "useLassoTransform lifecycle", () => {
    test("enter() with no selection is a no-op", () => {
        const ref = React.createRef<HarnessApi>()
        mountTestHarness(<Harness ref={ref} selection={null} nodes={[]} sourceTextureForNode={() => null} />)
        flushAll()
        const ok = ref.current!.enter()
        expect(ok).toBe(false)
        expect(ref.current!.isActive()).toBe(false)
        expect(ref.current!.getSwaps()).toHaveLength(0)
    })

    test("enter() with selection lifts and cuts the source layer", () => {
        const w = 8, h = 8
        const node = makeImageNode("n", 0, 0, w, h)
        const src = gpu!.createBlankTexture(w, h, 1, 1, 1, 1)
        const sel = makeFullSelection(node)
        const ref = React.createRef<HarnessApi>()
        mountTestHarness(
            <Harness
                ref={ref}
                selection={sel}
                nodes={[node]}
                sourceTextureForNode={(id) => id === "n" ? src : null}
            />,
        )
        flushAll()
        const ok = ref.current!.enter()
        expect(ok).toBe(true)
        expect(ref.current!.isActive()).toBe(true)
        expect(ref.current!.sourceCount()).toBe(1)

        // The cut should have triggered exactly one setActiveLayerTexture call,
        // with markMutation: false (cut is intermediate state).
        const swaps = ref.current!.getSwaps()
        expect(swaps).toHaveLength(1)
        expect(swaps[0].nodeId).toBe("n")
        expect(swaps[0].markMutation).toBe(false)
        // The new texture must differ from the original (it's the masked-out
        // version).
        expect(swaps[0].newTextureId).not.toBe(src)

        ref.current!.cancel()
        gpu!.releaseTexture(src)
    })

    test("cancel() restores the source layer to its pre-lift texture", () => {
        const w = 8, h = 8
        const node = makeImageNode("n", 0, 0, w, h)
        const src = gpu!.createBlankTexture(w, h, 1, 1, 1, 1)
        const sel = makeFullSelection(node)
        const ref = React.createRef<HarnessApi>()
        mountTestHarness(
            <Harness
                ref={ref}
                selection={sel}
                nodes={[node]}
                sourceTextureForNode={(id) => id === "n" ? src : null}
            />,
        )
        flushAll()
        ref.current!.enter()
        expect(ref.current!.isActive()).toBe(true)

        const swapsBefore = ref.current!.getSwaps().length
        ref.current!.cancel()
        expect(ref.current!.isActive()).toBe(false)
        expect(ref.current!.sourceCount()).toBe(0)

        // Cancel produces one more swap: the restore.
        const swapsAfter = ref.current!.getSwaps()
        expect(swapsAfter.length).toBe(swapsBefore + 1)
        const cut = swapsAfter[swapsBefore - 1]
        const restore = swapsAfter[swapsAfter.length - 1]
        // markMutation: false — cancel must not dirty the doc.
        expect(restore.markMutation).toBe(false)
        // Restore swaps in the lift-time snapshot of the original pixels — an
        // independent copy (gpu.copyTexture), NOT the cut texture and NOT the
        // live layer id (which the cut overwrote in place). The pixel-level
        // "original restored" guarantee is pinned by lasso-lift's in-place
        // mutation test; here we assert a distinct restore texture was used.
        expect(restore.newTextureId).toBeTruthy()
        expect(restore.newTextureId).not.toBe(cut.newTextureId)

        gpu!.releaseTexture(src)
    })

    test("enter() while already active is a no-op (idempotent)", () => {
        const w = 8, h = 8
        const node = makeImageNode("n", 0, 0, w, h)
        const src = gpu!.createBlankTexture(w, h, 1, 1, 1, 1)
        const sel = makeFullSelection(node)
        const ref = React.createRef<HarnessApi>()
        mountTestHarness(
            <Harness
                ref={ref}
                selection={sel}
                nodes={[node]}
                sourceTextureForNode={(id) => id === "n" ? src : null}
            />,
        )
        flushAll()
        expect(ref.current!.enter()).toBe(true)
        const swapsAfterFirst = ref.current!.getSwaps().length
        // Second enter() should bail without performing additional swaps.
        expect(ref.current!.enter()).toBe(false)
        expect(ref.current!.getSwaps().length).toBe(swapsAfterFirst)
        expect(ref.current!.sourceCount()).toBe(1)

        ref.current!.cancel()
        gpu!.releaseTexture(src)
    })

    test("cancel() while idle is a no-op", () => {
        const ref = React.createRef<HarnessApi>()
        mountTestHarness(<Harness ref={ref} selection={null} nodes={[]} sourceTextureForNode={() => null} />)
        flushAll()
        // Should not throw and should leave swaps empty.
        ref.current!.cancel()
        expect(ref.current!.isActive()).toBe(false)
        expect(ref.current!.getSwaps()).toHaveLength(0)
    })

    test("enter() exposes lifted overlays for every Image node in the graph", () => {
        const w = 8, h = 8
        const node = makeImageNode("n", 0, 0, w, h)
        const src = gpu!.createBlankTexture(w, h, 1, 1, 1, 1)
        const sel = makeFullSelection(node)
        const ref = React.createRef<HarnessApi>()
        mountTestHarness(
            <Harness
                ref={ref}
                selection={sel}
                nodes={[node]}
                sourceTextureForNode={(id) => id === "n" ? src : null}
            />,
        )
        flushAll()
        ref.current!.enter()
        flushAll()
        // Probe re-renders after bumpTick — sourceCount goes 0 → 1.
        expect(getElement("probe-active").getText()).toBe("1")
        expect(getElement("probe-source-count").getText()).toBe("1")

        ref.current!.cancel()
        flushAll()
        expect(getElement("probe-active").getText()).toBe("0")
        expect(getElement("probe-source-count").getText()).toBe("0")

        gpu!.releaseTexture(src)
    })

    test("commit() returns CommitResult with transformation + swap counts", () => {
        // Enter, set a translate-only transformation, commit. Result should
        // include the transformation that was baked AND the per-node swap
        // count. The cut on enter is history-free (uncounted); the commit
        // install records the whole gesture as ONE swap per touched node.
        const w = 8, h = 8
        const node = makeImageNode("n", 0, 0, w, h)
        const src = gpu!.createBlankTexture(w, h, 1, 1, 1, 1)
        const sel = makeFullSelection(node)
        const ref = React.createRef<HarnessApi>()
        mountTestHarness(
            <Harness
                ref={ref}
                selection={sel}
                nodes={[node]}
                sourceTextureForNode={(id) => id === "n" ? src : null}
            />,
        )
        flushAll()
        expect(ref.current!.enter()).toBe(true)
        // Apply a translate.
        ref.current!.setTransformation(prev => ({
            ...prev,
            translate: { x: 2, y: 1 },
        }))
        const result = ref.current!.commit()
        expect(result).not.toBeNull()
        expect(result!.transformation.translate).toEqual({ x: 2, y: 1 })
        // Per-node swap count: the history-free cut doesn't count; the
        // commit install is the single history-carrying swap = 1. This is
        // the finding-1 contract — one canvas entry per node per gesture,
        // whose snapshot is the pre-cut pixels.
        expect(result!.swapCountsByNodeId.get("n")).toBe(1)
        // Hook is back to idle after commit.
        expect(ref.current!.isActive()).toBe(false)
        expect(ref.current!.sourceCount()).toBe(0)

        // Release the changes' previousTextureId references.
        for (const change of result!.changes) {
            gpu!.releaseTexture(change.previousTextureId)
            gpu!.releaseTexture(change.newTextureId)
        }
        gpu!.releaseTexture(src)
    })

    test("commit() while idle returns null", () => {
        const ref = React.createRef<HarnessApi>()
        mountTestHarness(<Harness ref={ref} selection={null} nodes={[]} sourceTextureForNode={() => null} />)
        flushAll()
        expect(ref.current!.commit()).toBeNull()
    })
})

// Marquee-only transform (#244): a selection sitting entirely over empty
// board (no Image node underneath) lifts no pixels, but Cmd+T should still
// ENTER and let the user transform the selection SHAPE. These exercise the
// no-pixel path, which needs no GPU.
describe("useLassoTransform - marquee-only (empty board)", () => {
    test("enter() activates with no pixels when no Image node underlies the selection", () => {
        // Selection at world (0..8, 0..8) but NO nodes in the graph → nothing
        // to lift. Transform still enters as marquee-only.
        const sel = makeFullSelection(makeImageNode("ghost", 0, 0, 8, 8))
        const ref = React.createRef<HarnessApi>()
        mountTestHarness(
            <Harness ref={ref} selection={sel} nodes={[]} sourceTextureForNode={() => null} />,
        )
        flushAll()
        const ok = ref.current!.enter()
        expect(ok).toBe(true)
        expect(ref.current!.isActive()).toBe(true)
        expect(ref.current!.sourceCount()).toBe(0)
        // No pixels → no cut → no layer swaps.
        expect(ref.current!.getSwaps()).toHaveLength(0)

        ref.current!.cancel()
    })

    test("enter() bails when the selection has no area (degenerate ops)", () => {
        // A selection whose only op has < 3 vertices has no bbox → nothing to
        // transform, so enter() must still no-op.
        const degenerate: Selection = {
            version: 1,
            ops: [{ type: "replace", polygon: [{ x: 0, y: 0 }, { x: 5, y: 5 }] }],
        }
        const ref = React.createRef<HarnessApi>()
        mountTestHarness(
            <Harness ref={ref} selection={degenerate} nodes={[]} sourceTextureForNode={() => null} />,
        )
        flushAll()
        expect(ref.current!.enter()).toBe(false)
        expect(ref.current!.isActive()).toBe(false)
    })

    test("commit() of a marquee-only transform returns the transformation and no swaps", () => {
        const sel = makeFullSelection(makeImageNode("ghost", 0, 0, 8, 8))
        const ref = React.createRef<HarnessApi>()
        mountTestHarness(
            <Harness ref={ref} selection={sel} nodes={[]} sourceTextureForNode={() => null} />,
        )
        flushAll()
        expect(ref.current!.enter()).toBe(true)
        ref.current!.setTransformation(prev => ({ ...prev, translate: { x: 30, y: 20 } }))
        const result = ref.current!.commit()
        expect(result).not.toBeNull()
        expect(result!.transformation.translate).toEqual({ x: 30, y: 20 })
        // No pixels lifted → no changes, no swaps. (NodeGraph records the
        // selection-shape change as a graph-scope lasso-change in this case.)
        expect(result!.changes).toHaveLength(0)
        expect(result!.swapCountsByNodeId.size).toBe(0)
        expect(ref.current!.isActive()).toBe(false)
    })

    test("cancel() of a marquee-only transform goes idle with no swaps", () => {
        const sel = makeFullSelection(makeImageNode("ghost", 0, 0, 8, 8))
        const ref = React.createRef<HarnessApi>()
        mountTestHarness(
            <Harness ref={ref} selection={sel} nodes={[]} sourceTextureForNode={() => null} />,
        )
        flushAll()
        ref.current!.enter()
        expect(ref.current!.isActive()).toBe(true)
        ref.current!.cancel()
        expect(ref.current!.isActive()).toBe(false)
        expect(ref.current!.getSwaps()).toHaveLength(0)
    })
})

// Transform-local undo/redo: Cmd+Z while a transform is active steps through
// handle gestures (kept in the hook's own stack) instead of leaking to the
// global graph undo. Marquee-only (nodes=[]) so no GPU is needed.
describe("useLassoTransform - transform-local undo/redo", () => {
    function mountActive(): React.RefObject<HarnessApi> {
        const sel = makeFullSelection(makeImageNode("ghost", 0, 0, 8, 8))
        const ref = React.createRef<HarnessApi>()
        mountTestHarness(
            <Harness ref={ref} selection={sel} nodes={[]} sourceTextureForNode={() => null} />,
        )
        flushAll()
        ref.current!.enter()
        flushAll()
        return ref
    }

    function tx(api: HarnessApi) { return api.getTransformation()!.translate.x }

    test("undo steps back through committed gestures, redo steps forward", () => {
        const ref = mountActive()
        const api = ref.current!
        const t0 = api.getTransformation()!  // identity at enter

        // Gesture 1: translate to x=30. Commit the gesture (start = t0).
        api.setTransformation(prev => ({ ...prev, translate: { x: 30, y: 0 } }))
        api.commitGesture(t0)
        flushAll()
        const t1 = api.getTransformation()!
        // Gesture 2: translate to x=70. Commit (start = t1).
        api.setTransformation(prev => ({ ...prev, translate: { x: 70, y: 0 } }))
        api.commitGesture(t1)
        flushAll()
        expect(tx(api)).toBe(70)
        expect(api.undoDepth()).toBe(2)

        // Cmd+Z → back to gesture-1 state (x=30), still active.
        expect(api.undoTransform()).toBe(true)
        flushAll()
        expect(tx(api)).toBe(30)
        expect(api.isActive()).toBe(true)
        // Cmd+Z → back to identity (x=0).
        expect(api.undoTransform()).toBe(true)
        flushAll()
        expect(tx(api)).toBe(0)
        // Nothing left to undo.
        expect(api.undoTransform()).toBe(false)

        // Cmd+Shift+Z → redo to x=30, then x=70.
        expect(api.redoTransform()).toBe(true)
        flushAll()
        expect(tx(api)).toBe(30)
        expect(api.redoTransform()).toBe(true)
        flushAll()
        expect(tx(api)).toBe(70)
        expect(api.redoTransform()).toBe(false)
    })

    test("a new gesture after undo clears the redo stack", () => {
        const ref = mountActive()
        const api = ref.current!
        const t0 = api.getTransformation()!
        api.setTransformation(prev => ({ ...prev, translate: { x: 30, y: 0 } }))
        api.commitGesture(t0)
        flushAll()
        const t1 = api.getTransformation()!
        api.setTransformation(prev => ({ ...prev, translate: { x: 70, y: 0 } }))
        api.commitGesture(t1)
        flushAll()

        api.undoTransform()  // back to x=30; redo stack now has the x=70 state
        flushAll()
        expect(api.redoDepth()).toBe(1)

        // New gesture from x=30 → x=50. Clears redo.
        const t2 = api.getTransformation()!
        api.setTransformation(prev => ({ ...prev, translate: { x: 50, y: 0 } }))
        api.commitGesture(t2)
        flushAll()
        expect(tx(api)).toBe(50)
        expect(api.redoDepth()).toBe(0)
        expect(api.redoTransform()).toBe(false)
    })

    test("undo/redo are no-ops when idle (not in a transform)", () => {
        const sel = makeFullSelection(makeImageNode("ghost", 0, 0, 8, 8))
        const ref = React.createRef<HarnessApi>()
        mountTestHarness(
            <Harness ref={ref} selection={sel} nodes={[]} sourceTextureForNode={() => null} />,
        )
        flushAll()
        // Never entered transform.
        expect(ref.current!.undoTransform()).toBe(false)
        expect(ref.current!.redoTransform()).toBe(false)
    })

    test("entering a transform starts with empty undo/redo stacks", () => {
        const ref = mountActive()
        expect(ref.current!.undoDepth()).toBe(0)
        expect(ref.current!.redoDepth()).toBe(0)
    })
})
