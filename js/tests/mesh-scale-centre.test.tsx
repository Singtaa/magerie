// Scale's centre handle: once a drag passes the middle, the scaling reverses.
// So the drag's direction decides, not its distance from the pivot. Right or
// up grows, left or down shrinks, multiplicatively, never through zero, so
// the mesh never flips.

import { describeIf, test, expect, afterEach, pressKey, moveTo, getRect, pointerSequence, primaryModifier } from "./framework"
import { releaseAllMeshes } from "../src/mesh"
import { MESH_VIEW, mountBoard, state, openEditor } from "./mesh-editor-harness"

/** The mesh's width along X. */
function width(meshId: string): number {
    const b = magerie.mesh!.info(meshId)!.bounds!
    return b.max[0] - b.min[0]
}

/** The X of the vertex with this id. */
function xOf(meshId: string, vertId: number): number {
    return magerie.mesh!.elements(meshId)!.verts.find(v => v.id === vertId)!.co[0]
}

/** Presses Scale's centre and moves through the offsets from it, then lets go at the last. */
function dragCentre(path: { dx: number; dy: number }[]): void {
    const pivot = state().pivot!
    const r = getRect("mesh-editor-viewport")
    const at = { x: r.x + pivot.x, y: r.y + pivot.y }
    moveTo(at.x, at.y)
    expect(state().handle).toBe("view")
    const events: Parameters<typeof pointerSequence>[0] = [{ type: "down", x: at.x, y: at.y, button: 0, buttons: 1 }]
    for (const p of path) events.push({ type: "move", x: at.x + p.dx, y: at.y + p.dy, button: 0, buttons: 1 })
    const last = path[path.length - 1]
    events.push({ type: "up", x: at.x + last.dx, y: at.y + last.dy, button: 0, buttons: 0 })
    pointerSequence(events)
}

describeIf(MESH_VIEW, "3D editor - Scale's centre handle", () => {
    afterEach(() => releaseAllMeshes())

    test("a drag right grows the mesh, a drag left shrinks it", () => {
        const meshId = mountBoard()
        openEditor()
        pressKey("r", "KeyR")
        const w0 = width(meshId)
        dragCentre([{ dx: 20, dy: 0 }, { dx: 60, dy: 0 }])
        const w1 = width(meshId)
        expect(w1).toBeGreaterThan(w0 * 1.2)
        dragCentre([{ dx: -20, dy: 0 }, { dx: -60, dy: 0 }])
        expect(width(meshId)).toBeLessThan(w1 * 0.8)
    })

    test("a drag up grows the mesh, a drag down shrinks it", () => {
        const meshId = mountBoard()
        openEditor()
        pressKey("r", "KeyR")
        const w0 = width(meshId)
        dragCentre([{ dx: 0, dy: -60 }])
        const w1 = width(meshId)
        expect(w1).toBeGreaterThan(w0 * 1.2)
        dragCentre([{ dx: 0, dy: 60 }])
        expect(width(meshId)).toBeLessThan(w1 * 0.8)
    })

    test("dragged right and then back past the middle, it shrinks and never flips", () => {
        const meshId = mountBoard()
        openEditor()
        pressKey("r", "KeyR")
        const w0 = width(meshId)
        const right = magerie.mesh!.elements(meshId)!.verts.reduce((a, b) => (b.co[0] > a.co[0] ? b : a))
        dragCentre([{ dx: 30, dy: 0 }, { dx: 60, dy: 0 }, { dx: 0, dy: 0 }, { dx: -40, dy: 0 }, { dx: -80, dy: 0 }])
        const w1 = width(meshId)
        expect(w1).toBeLessThan(w0 * 0.8)
        expect(w1).toBeGreaterThan(0)
        // The vertex that was rightmost is still right of the pivot: no mirror.
        expect(xOf(meshId, right.id)).toBeGreaterThan(0)
    })

    test("one drag, the farther left the smaller: the scale only falls as the pointer goes left", () => {
        const meshId = mountBoard()
        openEditor()
        pressKey("r", "KeyR")
        const widths: number[] = []
        for (const dx of [40, 10, -10, -40, -120]) {
            dragCentre([{ dx, dy: 0 }])
            widths.push(width(meshId))
            pressKey("z", "KeyZ", primaryModifier())
        }
        for (let i = 1; i < widths.length; i++) expect(widths[i]).toBeLessThan(widths[i - 1])
        expect(widths[widths.length - 1]).toBeGreaterThan(0)
    })
}, { platformGated: !MESH_VIEW })
