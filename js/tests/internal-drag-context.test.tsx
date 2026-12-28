// InternalDragContext — in-app drag-and-drop substrate (#256, Phase 2A).
//
// Verifies the data layer: drag lifecycle (start/update/end), the typed
// payload carried through to drop handlers, and drop-zone registration +
// bounds hit-testing (the logic the Action Bar will ride on). Driven via a
// probe component that captures the context value, mirroring the useActionBar
// hook tests in selection-groups.test.tsx.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, expectElement, getText } from "./framework"
import {
    InternalDragProvider,
    useInternalDrag,
    useInternalDragSource,
    type InternalDragContextValue,
    type InternalDragPayload,
    type InternalDragSource,
} from "../src/context"
import { InternalDragGhost } from "../src/action-bar"

function mountWithContext(): { ctx: () => InternalDragContextValue } {
    let value: InternalDragContextValue | null = null
    function Probe() {
        value = useInternalDrag()
        return null
    }
    mountTestHarness(
        <InternalDragProvider>
            <Probe />
        </InternalDragProvider>,
    )
    return { ctx: () => value! }
}

const COLOR: InternalDragPayload = { kind: "color", color: { r: 1, g: 0, b: 0 } }
const BRUSH: InternalDragPayload = { kind: "brush", presetId: "builtin:ink" }
const OMNI: InternalDragPayload = { kind: "omni", action: { type: "addNode", nodeType: "noise" }, label: "Noise" }

describe("InternalDragContext - drag lifecycle", () => {
    test("startDrag sets isDragging + live payload/position refs", () => {
        const { ctx } = mountWithContext()
        ctx().startDrag(COLOR, 10, 20)
        expect(ctx().state.isDragging).toBe(true)
        expect(ctx().payloadRef.current).toEqual(COLOR)
        expect(ctx().positionRef.current).toEqual({ x: 10, y: 20 })
    })

    test("updateDrag moves the live position ref without dropping the payload", () => {
        const { ctx } = mountWithContext()
        ctx().startDrag(COLOR, 0, 0)
        ctx().updateDrag(33, 44)
        expect(ctx().positionRef.current).toEqual({ x: 33, y: 44 })
        expect(ctx().payloadRef.current).toEqual(COLOR)
    })

    test("endDrag clears the drag (cancel path)", () => {
        const { ctx } = mountWithContext()
        ctx().startDrag(BRUSH, 5, 5)
        ctx().endDrag()
        expect(ctx().state.isDragging).toBe(false)
        expect(ctx().payloadRef.current).toBeNull()
    })
})

describe("InternalDragContext - drop zones", () => {
    test("notifyDrop routes to a bounded zone only when the point is inside", () => {
        const { ctx } = mountWithContext()
        const hits: Array<{ payload: InternalDragPayload; x: number; y: number }> = []
        ctx().registerDropZone(
            "bar",
            (payload, x, y) => hits.push({ payload, x, y }),
            () => ({ x: 100, y: 100, width: 50, height: 50 }),
        )

        // Outside the bounds — not handled.
        ctx().startDrag(COLOR, 0, 0)
        expect(ctx().notifyDrop(10, 10)).toBe(false)
        expect(hits).toHaveLength(0)

        // Inside the bounds — handled, payload + coords forwarded.
        ctx().startDrag(COLOR, 0, 0)
        expect(ctx().notifyDrop(120, 120)).toBe(true)
        expect(hits).toHaveLength(1)
        expect(hits[0].payload).toEqual(COLOR)
        expect(hits[0].x).toBe(120)
        expect(hits[0].y).toBe(120)
    })

    test("notifyDrop clears the drag after a handled drop", () => {
        const { ctx } = mountWithContext()
        ctx().registerDropZone("bar", () => {}, () => ({ x: 0, y: 0, width: 100, height: 100 }))
        ctx().startDrag(BRUSH, 0, 0)
        ctx().notifyDrop(50, 50)
        expect(ctx().state.isDragging).toBe(false)
        expect(ctx().payloadRef.current).toBeNull()
    })

    test("notifyDrop with no active drag is a no-op returning false", () => {
        const { ctx } = mountWithContext()
        let fired = false
        ctx().registerDropZone("bar", () => { fired = true }, () => ({ x: 0, y: 0, width: 100, height: 100 }))
        expect(ctx().notifyDrop(50, 50)).toBe(false)
        expect(fired).toBe(false)
    })

    test("bounds-less zones catch the drop only when no bounded zone does", () => {
        const { ctx } = mountWithContext()
        const order: string[] = []
        ctx().registerDropZone("bounded", () => order.push("bounded"), () => ({ x: 0, y: 0, width: 10, height: 10 }))
        ctx().registerDropZone("fallback", () => order.push("fallback"))

        // Inside the bounded zone → fallback is NOT notified.
        ctx().startDrag(COLOR, 0, 0)
        ctx().notifyDrop(5, 5)
        expect(order).toEqual(["bounded"])

        // Outside every bounded zone → fallback catches it.
        order.length = 0
        ctx().startDrag(COLOR, 0, 0)
        ctx().notifyDrop(500, 500)
        expect(order).toEqual(["fallback"])
    })

    test("a bounded zone that declines (returns false) falls through to the fallback", () => {
        const { ctx } = mountWithContext()
        const order: string[] = []
        // Mirrors the Action Bar declining an `omni` drop so the Board catches it.
        ctx().registerDropZone("bounded", () => { order.push("bounded"); return false }, () => ({ x: 0, y: 0, width: 100, height: 100 }))
        ctx().registerDropZone("fallback", () => { order.push("fallback") })

        ctx().startDrag(OMNI, 0, 0)
        // Point is INSIDE the bounded zone, but it declines → fallback handles it.
        expect(ctx().notifyDrop(50, 50)).toBe(true)
        expect(order).toEqual(["bounded", "fallback"])
    })

    test("a declined drop with no fallback returns false but still clears the drag", () => {
        const { ctx } = mountWithContext()
        ctx().registerDropZone("bounded", () => false, () => ({ x: 0, y: 0, width: 100, height: 100 }))
        ctx().startDrag(OMNI, 0, 0)
        expect(ctx().notifyDrop(50, 50)).toBe(false)
        expect(ctx().state.isDragging).toBe(false)
        expect(ctx().payloadRef.current).toBeNull()
    })

    test("forwards an omni payload (with its action) to the drop handler", () => {
        const { ctx } = mountWithContext()
        let received: InternalDragPayload | null = null
        ctx().registerDropZone("fallback", (payload) => { received = payload })
        ctx().startDrag(OMNI, 0, 0)
        ctx().notifyDrop(321, 654)
        expect(received).toEqual(OMNI)
    })

    test("unregisterDropZone removes a zone from hit-testing", () => {
        const { ctx } = mountWithContext()
        let fired = false
        ctx().registerDropZone("bar", () => { fired = true }, () => ({ x: 0, y: 0, width: 100, height: 100 }))
        ctx().unregisterDropZone("bar")
        ctx().startDrag(COLOR, 0, 0)
        expect(ctx().notifyDrop(50, 50)).toBe(false)
        expect(fired).toBe(false)
    })

    test("hitTest reports whether a point is inside a bounded zone (no commit)", () => {
        const { ctx } = mountWithContext()
        ctx().registerDropZone("bar", () => {}, () => ({ x: 100, y: 100, width: 50, height: 50 }))
        // hitTest does not require an active drag and never fires the handler.
        expect(ctx().hitTest(120, 120)).toBe(true)
        expect(ctx().hitTest(10, 10)).toBe(false)
        expect(ctx().hitTest(150, 150)).toBe(true)   // inclusive edge
        expect(ctx().hitTest(151, 151)).toBe(false)
    })

    test("hitTest ignores bounds-less zones", () => {
        const { ctx } = mountWithContext()
        ctx().registerDropZone("fallback", () => {})  // no getBounds
        expect(ctx().hitTest(0, 0)).toBe(false)
    })
})

describe("InternalDragContext - move subscription", () => {
    test("subscribeDragMove fires on each updateDrag with the live coords", () => {
        const { ctx } = mountWithContext()
        const moves: Array<{ x: number; y: number }> = []
        ctx().subscribeDragMove((x, y) => moves.push({ x, y }))
        ctx().startDrag(COLOR, 0, 0)   // startDrag does not fire a move
        ctx().updateDrag(7, 8)
        ctx().updateDrag(9, 10)
        expect(moves).toEqual([{ x: 7, y: 8 }, { x: 9, y: 10 }])
    })

    test("unsubscribe stops further notifications", () => {
        const { ctx } = mountWithContext()
        const moves: Array<{ x: number; y: number }> = []
        const unsub = ctx().subscribeDragMove((x, y) => moves.push({ x, y }))
        ctx().updateDrag(1, 1)
        unsub()
        ctx().updateDrag(2, 2)
        expect(moves).toEqual([{ x: 1, y: 1 }])
    })
})

describe("useInternalDragSource - gesture", () => {
    function mountSource(opts: Parameters<typeof useInternalDragSource>[0] = {}): {
        src: () => InternalDragSource
        ctx: () => InternalDragContextValue
    } {
        let src: InternalDragSource | null = null
        let ctx: InternalDragContextValue | null = null
        function Probe() {
            ctx = useInternalDrag()
            src = useInternalDragSource(opts)
            return null
        }
        mountTestHarness(
            <InternalDragProvider>
                <Probe />
            </InternalDragProvider>,
        )
        return { src: () => src!, ctx: () => ctx! }
    }

    // The fix for #259: once a drag crosses the threshold, releasing ANYWHERE
    // commits via notifyDrop (routes to a zone / the Board fallback). It must
    // NOT cancel when released over the (now-hidden) menu's old rect.
    test("a crossed drag commits the payload to a drop zone and fires onCommit", () => {
        let committed = false
        const { src, ctx } = mountSource({ onCommit: () => { committed = true } })
        const dropped: InternalDragPayload[] = []
        ctx().registerDropZone("fallback", (p) => { dropped.push(p) })

        src().onPointerDown({ x: 100, y: 100, stopPropagation() {}, currentTarget: {} }, OMNI, () => {})
        src().onPointerMove({ x: 110, y: 110 })   // > 4px → starts the drag
        src().onPointerUp({ x: 130, y: 140, currentTarget: {} })

        expect(dropped).toEqual([OMNI])
        expect(committed).toBe(true)
    })

    test("a sub-threshold press is a click, not a drop", () => {
        let clicked = false
        const { src, ctx } = mountSource({})
        let dropFired = false
        ctx().registerDropZone("fallback", () => { dropFired = true })

        src().onPointerDown({ x: 100, y: 100, stopPropagation() {}, currentTarget: {} }, OMNI, () => { clicked = true })
        src().onPointerMove({ x: 102, y: 101 })   // < 4px → still a click
        src().onPointerUp({ x: 102, y: 101, currentTarget: {} })

        expect(clicked).toBe(true)
        expect(dropFired).toBe(false)
    })

    test("losing pointer capture mid-drag cancels (no drop)", () => {
        const { src, ctx } = mountSource({})
        let dropFired = false
        ctx().registerDropZone("fallback", () => { dropFired = true })

        src().onPointerDown({ x: 100, y: 100, stopPropagation() {}, currentTarget: {} }, OMNI, () => {})
        src().onPointerMove({ x: 120, y: 120 })   // starts the drag
        src().onLostPointerCapture()              // app blur / modal grab

        expect(ctx().state.isDragging).toBe(false)
        expect(dropFired).toBe(false)
    })
})

describe("InternalDragGhost", () => {
    function mountGhost(): () => InternalDragContextValue {
        let value: InternalDragContextValue | null = null
        function Probe() {
            value = useInternalDrag()
            return null
        }
        mountTestHarness(
            <InternalDragProvider>
                <Probe />
                <InternalDragGhost />
            </InternalDragProvider>,
        )
        return () => value!
    }

    test("shows during a brush drag and disappears on end", () => {
        const ctx = mountGhost()
        expect(magerie.findElementByTestId("internal-drag-ghost")).toBeUndefined()  // idle

        ctx().startDrag(BRUSH, 10, 20)
        flushAll()
        expectElement("internal-drag-ghost").toBeVisible()

        ctx().endDrag()
        flushAll()
        expect(magerie.findElementByTestId("internal-drag-ghost")).toBeUndefined()
    })

    test("stays hidden for a color drag (color uses the Color Drop bubble)", () => {
        const ctx = mountGhost()
        ctx().startDrag(COLOR, 10, 20)
        flushAll()
        expect(magerie.findElementByTestId("internal-drag-ghost")).toBeUndefined()
    })

    test("shows a labeled pill for an omni node drag (no thumbnail)", () => {
        const ctx = mountGhost()
        ctx().startDrag({ kind: "omni", action: { type: "addNode", nodeType: "noise" }, label: "Noise" }, 10, 20)
        flushAll()
        expectElement("internal-drag-ghost").toBeVisible()
        expectElement("internal-drag-ghost-label").toBeVisible()
        expect(getText("internal-drag-ghost-label")).toBe("Noise")
        // Pill branch → no thumbnail image.
        expect(magerie.findElementByTestId("internal-drag-ghost-image")).toBeUndefined()
    })

    test("shows a thumbnail (not a pill) for an omni asset drag with a preview texture", () => {
        const ctx = mountGhost()
        ctx().startDrag({
            kind: "omni",
            action: { type: "addAsset", assetType: "image", ref: { kind: "mal", id: "pic" } },
            label: "Pic",
            previewTextureId: "tex-1",
        }, 5, 5)
        flushAll()
        expectElement("internal-drag-ghost").toBeVisible()
        expectElement("internal-drag-ghost-image").toBeVisible()
        expect(magerie.findElementByTestId("internal-drag-ghost-label")).toBeUndefined()
    })
})
