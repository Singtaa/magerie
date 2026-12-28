// The Scene editor's Move (Scene editing, piece 1: W in the Scene editor
// puts the posing gizmo on a picked object, a drag is one set step). W puts
// the 3D editor's Move gizmo on the picked object; a drag on an arrow moves
// it live, and the release is one `set` step in the board's history; Escape
// mid-drag puts it back; Q puts the gizmo away.

import { describeIf, test, expect, afterEach, mountTestHarness, pressKey, pointerSequence, getRect, readRegion, diffPixels } from "./framework"
import { releaseAllScenes, peekSceneForNode } from "../src/scene"
import { SCENE_VIEW, host, settle, mountBoard, openEditor, view, state, rows } from "./scene-editor-harness"

const undoCount = () => host.log!.getState().undoCount
const near = (a: readonly number[], b: readonly number[], e = 1e-5) => a.every((v, i) => Math.abs(v - b[i]) < e)

/** A spot on `handle`, searched on a circle about the pivot. */
function onHandle(handle: string, radius: number): { x: number; y: number; angle: number } {
    const pivot = state().pivot
    if (!pivot) throw new Error("no pivot")
    const r = getRect("scene-editor-viewport")
    for (let a = 0; a < 360; a += 3) {
        const x = r.x + pivot.x + radius * Math.cos(a * Math.PI / 180)
        const y = r.y + pivot.y + radius * Math.sin(a * Math.PI / 180)
        pointerSequence([{ type: "move", x, y, buttons: 0 }])
        settle()
        if (state().handle === handle) return { x, y, angle: a }
    }
    throw new Error(`no ${handle} handle ${radius}px from the pivot`)
}

describeIf(SCENE_VIEW, "Scene editor: Move", () => {
    afterEach(() => { mountTestHarness(null); releaseAllScenes() })

    test("W puts the Move gizmo on the picked object; a drag on its X arrow moves it along x, live, then one undo step; Cmd+Z puts it back", () => {
        mountBoard()
        openEditor()
        view().setCamera({ yaw: 35, pitch: 30, distance: 40, target: [0, 0, 0], ortho: false })
        const mesh = rows().find(r => r.kind === "mesh")!
        host.editor!.setSelection([mesh.id])
        settle()
        expect(state().scene!.selected).toEqual([mesh.id])
        const bare = readRegion("scene-editor-viewport")
        pressKey("w", "KeyW", 0, { expectTaken: true })
        settle()
        expect(state().tool).toBe("move")
        expect(state().pivot, "the gizmo sits on the picked object").toBeDefined()
        expect(diffPixels(bare, readRegion("scene-editor-viewport"), 8).count, "the gizmo draws").toBeGreaterThan(200)
        const start = mesh.position
        const steps = undoCount()
        const at = onHandle("x", 70)
        const far = { x: at.x + 90 * Math.cos(at.angle * Math.PI / 180), y: at.y + 90 * Math.sin(at.angle * Math.PI / 180) }
        const moves = (n: number) => Array.from({ length: n }, (_, i) => ({ type: "move" as const, x: at.x + (far.x - at.x) * (i + 1) / n, y: at.y + (far.y - at.y) * (i + 1) / n, buttons: 1 }))
        pointerSequence([{ type: "down", x: at.x, y: at.y, button: 0, buttons: 1 }, ...moves(6)])
        settle()
        expect(state().drag).toBe("gizmo")
        const live = rows().find(r => r.id === mesh.id)!.position
        expect(Math.abs(live[0] - start[0]), "it moves while the drag runs").toBeGreaterThan(0.1)
        expect(undoCount(), "no step before the release").toBe(steps)
        pointerSequence([{ type: "up", x: far.x, y: far.y, button: 0, buttons: 0 }])
        settle()
        const moved = rows().find(r => r.id === mesh.id)!.position
        expect(Math.abs(moved[0] - start[0])).toBeGreaterThan(0.1)
        expect(near([moved[1], moved[2]], [start[1], start[2]]), "only along x").toBe(true)
        expect(undoCount()).toBe(steps + 1)
        host.log!.undo()
        settle()
        expect(near(rows().find(r => r.id === mesh.id)!.position, start)).toBe(true)
        host.log!.redo()
        settle()
        expect(near(rows().find(r => r.id === mesh.id)!.position, moved)).toBe(true)
    })

    test("Escape mid-drag puts the object back with no step; Q puts the gizmo away", () => {
        mountBoard()
        openEditor()
        view().setCamera({ yaw: 35, pitch: 30, distance: 40, target: [0, 0, 0], ortho: false })
        const mesh = rows().find(r => r.kind === "mesh")!
        host.editor!.setSelection([mesh.id])
        settle()
        pressKey("w", "KeyW", 0, { expectTaken: true })
        settle()
        const start = mesh.position
        const steps = undoCount()
        const at = onHandle("x", 70)
        const to = { x: at.x + 60 * Math.cos(at.angle * Math.PI / 180), y: at.y + 60 * Math.sin(at.angle * Math.PI / 180) }
        pointerSequence([{ type: "down", x: at.x, y: at.y, button: 0, buttons: 1 }, { type: "move", x: (at.x + to.x) / 2, y: (at.y + to.y) / 2, buttons: 1 }, { type: "move", x: to.x, y: to.y, buttons: 1 }])
        settle()
        expect(near(rows().find(r => r.id === mesh.id)!.position, start), "the drag moved it").toBe(false)
        pressKey("Escape", "Escape", 0, { expectTaken: true })
        settle()
        pointerSequence([{ type: "up", x: to.x, y: to.y, button: 0, buttons: 0 }])
        settle()
        expect(near(rows().find(r => r.id === mesh.id)!.position, start)).toBe(true)
        expect(undoCount()).toBe(steps)
        expect(state().scene!.selected, "Escape cancelled the drag, not the selection").toEqual([mesh.id])
        pressKey("q", "KeyQ", 0, { expectTaken: true })
        settle()
        expect(state().tool).toBe("select")
    })

    test("under a turned and sized parent, a drag on X moves the object along the world's x: its own place under the parent takes the turn", () => {
        mountBoard()
        openEditor()
        const ground = rows().find(r => r.name === "Ground")!
        expect(ground.parent, "the Ground hangs under the Tile").not.toBe(null)
        const id = peekSceneForNode("s1")!
        expect(magerie.scene!.apply(id, { op: "set", object: ground.parent!, field: "turn", value: 90 })).not.toBe(null)
        expect(magerie.scene!.apply(id, { op: "set", object: ground.parent!, field: "size", value: 2 })).not.toBe(null)
        view().setCamera({ yaw: 35, pitch: 30, distance: 60, target: [0, 0, 0], ortho: false })
        host.editor!.setSelection([ground.id])
        settle()
        pressKey("w", "KeyW", 0, { expectTaken: true })
        settle()
        const before = rows().find(r => r.id === ground.id)!
        const at = onHandle("x", 70)
        const to = { x: at.x + 80 * Math.cos(at.angle * Math.PI / 180), y: at.y + 80 * Math.sin(at.angle * Math.PI / 180) }
        pointerSequence([{ type: "down", x: at.x, y: at.y, button: 0, buttons: 1 }, { type: "move", x: (at.x + to.x) / 2, y: (at.y + to.y) / 2, buttons: 1 },
            { type: "move", x: to.x, y: to.y, buttons: 1 }, { type: "up", x: to.x, y: to.y, button: 0, buttons: 0 }])
        settle()
        const after = rows().find(r => r.id === ground.id)!
        const dWorld = after.world.map((v, i) => v - before.world[i])
        expect(Math.abs(dWorld[0]), "the world place moved along x").toBeGreaterThan(0.2)
        expect(Math.abs(dWorld[1]) + Math.abs(dWorld[2]), "and only along x").toBeLessThan(1e-3)
        // A turn about the up axis by 90 maps the world's x onto the parent's z,
        // at half the length (the parent is twice the size).
        const dOwn = after.position.map((v, i) => v - before.position[i])
        expect(Math.abs(dOwn[0]), "its own x stays").toBeLessThan(1e-3)
        expect(Math.abs(Math.abs(dOwn[2]) - Math.abs(dWorld[0]) / 2)).toBeLessThan(1e-3)
    })
}, { platformGated: !SCENE_VIEW })
