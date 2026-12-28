// Action Bar 2, phase 4 (docs/design/action-bar-2.md section 4): the bar in
// the 3D and Skeleton editors. The digits are the bar's in every view: a
// digit replays a bound mesh command on the selection then, Cmd+Alt+digit
// binds the last mesh command, Cmd+digit keeps the tool in hand (no
// selection slots this round). The views and the shading moved into two
// menus at the pointer, backtick and Z, the old keys picking inside. Every
// key here is pressed, so the route (edit:mesh, App's command context) is
// what is tested, not the hook alone.

import React from "react"
import {
    describeIf, test, expect, afterEach, expectElement, elementExists, getElement, getText, getVisibility, hoverAt, pressKey, primaryModifier,
    flushAll, advanceFrames, mountTestHarness, doubleClick,
} from "./framework"
import { registerUiIcons } from "../src/components"
import { createGraphNode } from "../src/node-graph"
import { meshViewLook, releaseAllMeshes, setMeshViewLook } from "../src/mesh"
import { formatShortcutForDisplay } from "../src/keybindings"
import { MESH_VIEW, Host, host, mountBoard, state, openEditor, settle, finishMotion, pickMode, centre } from "./mesh-editor-harness"

const BAR = "mesh-editor-action-bar"
const BIND = () => primaryModifier() | magerie.Modifier.Alt

/** Test time passes a frame at a time, as in the app: timers fire, the
 *  slide runs (the test clock, not a wait on the wall clock). */
function elapse(ms: number): void {
    flushAll()
    advanceFrames(Math.ceil(ms / 16))
    magerie.forceRender()
}

function barUp(): string {
    return getVisibility(BAR).visible ? "up" : "down"
}

/** Rests the pointer in the bar's zone at the window's bottom, so it rises. */
function raise(): void {
    const bar = getElement(BAR)!.getScreenRect()
    const box = getElement(`${BAR}-container`)!.getScreenRect()
    hoverAt(bar.x + bar.width / 2, box.y + box.height - 8)
    elapse(500)
}

/** MAGERIE_AB_LOOK_SHOTS=<dir> writes a picture of the bar. */
function shot(name: string): void {
    const dir = magerie.getenv?.("MAGERIE_AB_LOOK_SHOTS")
    if (!dir) return
    magerie.forceRender()
    magerie.captureScreenshot(`${dir}/${name}.png`)
}

function notice(): string | null {
    return elementExists(`${BAR}-notice`) ? getText(`${BAR}-notice-text`) : null
}

function slots() {
    return host.workspace.viewBars?.mesh?.slots ?? []
}

function bounds(meshId: string) {
    return magerie.mesh!.info(meshId)!.bounds!
}

/** The face whose corners all sit above (or below) `y`, selected. */
function selectFace(meshId: string, above: boolean, y: number): void {
    const el = magerie.mesh!.elements(meshId)!
    const at = new Map(el.verts.map(v => [v.id, v.co[1]]))
    const face = el.faces.find(f => f.verts.every(v => above ? at.get(v)! > y : at.get(v)! < y))!.id
    pickMode("face")
    magerie.mesh!.apply(meshId, { op: "select", faces: [face] })
    settle()
}

/** Cmd+E, 0.5, Enter on the cube's top face: a number typed into the live
 *  op, its 0 and 5 the op's and not the bar's. */
function extrudeTopHalfMetre(meshId: string): void {
    pressKey("q", "KeyQ")
    selectFace(meshId, true, 0.99)
    hoverAt(centre().x, centre().y)
    pressKey("e", "KeyE", primaryModifier())
    expect(state().live?.name).toBe("extrude")
    for (const [ch, code] of [["0", "Digit0"], [".", "Period"], ["5", "Digit5"]]) pressKey(ch, code)
    pressKey("Enter", "Enter")
    settle()
    expect(state().live).toBe(null)
    expect(bounds(meshId).max[1]).toBeCloseTo(1.5, 5)
}

describeIf(MESH_VIEW, "Action Bar 2 - the bar in the 3D editor", () => {
    afterEach(() => releaseAllMeshes())

    test("empty, it rises on a rest at the bottom with ten empty cells, inside the editor, the board's bar staying down", () => {
        mountBoard()
        openEditor()
        expect(slots().filter(Boolean).length).toBe(0)
        hoverAt(centre().x, centre().y)
        elapse(600)
        expect(`far above: ${barUp()}`).toBe("far above: down")
        raise()
        expect(`resting at the bottom: ${barUp()}`).toBe("resting at the bottom: up")
        shot("mesh-empty")
        for (let i = 0; i < 10; i++) {
            expectElement(`${BAR}-slot-${i}-key`).toBeVisible()
            expectElement(`${BAR}-slot-${i}`).toBeInsideOf("mesh-editor")
        }
        expect(`the board's bar: ${getVisibility("action-bar").visible ? "up" : "down"}`).toBe("the board's bar: down")
        hoverAt(centre().x, centre().y)
        elapse(1500)
        expect(`left: ${barUp()}`).toBe("left: down")
    })

    test("a number typed into a live op keeps its digits; Cmd+Alt+1 then binds that Extrude, and 1 runs it on another face as one step", () => {
        const meshId = mountBoard()
        openEditor()
        extrudeTopHalfMetre(meshId)
        // The 0 and 5 went to the op: nothing was recalled or bound.
        expect(slots().filter(Boolean).length).toBe(0)
        expect(notice()).toBe(null)

        pressKey("1", "Digit1", BIND())
        flushAll()
        const slot = slots()[0]
        expect(slot?.kind === "command" ? slot.command.params : String(slot?.kind)).toEqual({ op: "extrude", at: "", params: { amount: 0.5 } })
        expect(slot?.kind === "command" ? slot.command.view : "").toBe("mesh")
        // The bind holds the bar up so the new slot is seen.
        elapse(500)
        expect(barUp()).toBe("up")
        expectElement(`${BAR}-slot-0-icon`).toBeVisible()
        raise()
        shot("mesh-extrude-bound")

        const bottom = bounds(meshId).min[1]
        selectFace(meshId, false, 0.01)
        const before = host.log!.getActionsByScope("node:m1").length
        pressKey("1", "Digit1")
        settle()
        expect(bounds(meshId).min[1]).toBeCloseTo(bottom - 0.5, 5)
        expect(host.log!.getActionsByScope("node:m1").length).toBe(before + 1)
        expect(notice()).toBe(null)
    })

    test("Cmd+1 keeps the tool in hand; after another tool, 1 picks it again", () => {
        mountBoard()
        openEditor()
        pressKey("w", "KeyW")
        expect(host.editor!.tool).toBe("move")
        pressKey("1", "Digit1", primaryModifier())
        flushAll()
        const slot = slots()[0]
        expect(slot?.kind === "tool" ? `${slot.tool} ${slot.label}` : String(slot?.kind)).toBe("move Move")
        pressKey("q", "KeyQ")
        expect(host.editor!.tool).toBe("select")
        pressKey("1", "Digit1")
        flushAll()
        expect(host.editor!.tool).toBe("move")
    })

    test("Cmd+Alt+1 with no command yet says so above the raised bar, and binds nothing", () => {
        mountBoard()
        openEditor()
        // Liveness: the key reaches the bar (a bind into slot 2 works after a tool).
        pressKey("2", "Digit2", primaryModifier())
        flushAll()
        expect(slots()[1]?.kind).toBe("tool")
        pressKey("1", "Digit1", BIND())
        flushAll()
        elapse(200)
        expect(slots()[0] ?? null).toBe(null)
        expect(notice()).toBe(`Nothing to bind yet. Run a command such as Extrude, then ${formatShortcutForDisplay("Cmd+Alt+1")}.`)
        expect(barUp()).toBe("up")
        const bubble = getElement(`${BAR}-notice`)!.getScreenRect()
        const bar = getElement(BAR)!.getScreenRect()
        expect(bubble.y + bubble.height <= bar.y).toBe(true)
        expectElement(`${BAR}-notice`).toBeInsideOf("mesh-editor")
    })

    test("a bare 1 no longer turns the view; backtick opens the View menu at the pointer, and 1 inside turns to Front", () => {
        mountBoard()
        openEditor()
        const yaw = state().camera.yaw
        pressKey("1", "Digit1")
        settle()
        expect(state().camera.yaw).toBe(yaw)
        expect(state().camera.ortho).toBe(false)
        const at = centre()
        hoverAt(at.x, at.y)
        pressKey("`", "Backquote")
        flushAll()
        expectElement("context-menu").toBeVisible()
        const menu = getElement("context-menu")!.getScreenRect()
        expect(Math.abs(menu.x - at.x) < 40 && Math.abs(menu.y - at.y) < 40).toBe(true)
        pressKey("1", "Digit1")
        settle()
        expect(elementExists("context-menu")).toBe(false)
        const cam = state().camera
        expect([Math.round(cam.yaw), Math.round(cam.pitch), cam.ortho]).toEqual([0, 0, true])
        expect(getText("mesh-editor-view-name")).toBe("Front")
    })

    test("Z opens the Shading menu: 9 picks Unlit, Z 9 again goes back to Lit, Z X turns X-ray on", () => {
        mountBoard()
        openEditor()
        hoverAt(centre().x, centre().y)
        pressKey("z", "KeyZ")
        flushAll()
        expectElement("context-menu").toBeVisible()
        pressKey("9", "Digit9")
        settle()
        expect(meshViewLook("m1").shading).toBe("unlit")
        pressKey("z", "KeyZ")
        pressKey("9", "Digit9")
        settle()
        expect(meshViewLook("m1").shading).toBe("lit")
        expect(host.editor!.xray).toBe(false)
        pressKey("z", "KeyZ")
        pressKey("x", "KeyX")
        settle()
        expect(host.editor!.xray).toBe(true)
        // No slot took any of it.
        expect(slots().filter(Boolean).length).toBe(0)
    })
})

describeIf(MESH_VIEW, "Action Bar 2 - the bar beside the 3D editor's low-left readouts", () => {
    afterEach(() => releaseAllMeshes())

    test("wide, the raised bar leaves the triangle count; narrow enough that its left end reaches the low left, the count hides under it and the view chip sits above it; down again, both are back", () => {
        mountBoard()
        openEditor()
        setMeshViewLook("m1", { shading: "unlit" })
        settle()
        raise()
        expect(barUp()).toBe("up")
        expectElement("mesh-editor-triangles").toBeVisible()
        const highChip = getElement("mesh-editor-view-chip")!.getScreenRect()

        // The 448 pt bar's left end comes within the readouts' 92 pt, and
        // over the view chip (64 pt in), so the chip has to rise.
        magerie.setWindowSize!(540, 700)
        try {
            settle()
            flushAll()
            hoverAt(centre().x, centre().y)
            elapse(1500)
            expect(barUp()).toBe("down")
            expectElement("mesh-editor-triangles").toBeVisible()
            raise()
            expect(barUp()).toBe("up")
            expect(elementExists("mesh-editor-triangles")).toBe(false)
            const chip = getElement("mesh-editor-view-chip")!.getScreenRect()
            const bar = getElement(BAR)!.getScreenRect()
            // Over the bar's left end, so it must clear it from above.
            expect(chip.x < bar.x + bar.width && chip.x + chip.width > bar.x).toBe(true)
            expect(chip.y + chip.height <= bar.y).toBe(true)
            expect(chip.y < highChip.y).toBe(true)
            expectElement("mesh-editor-view-chip-label").toBeVisible()
            expectElement("mesh-editor-view-chip-label").toMeetWCAG("AA", "mesh-editor-view-chip")
            hoverAt(centre().x, centre().y)
            elapse(1500)
            expect(barUp()).toBe("down")
            expectElement("mesh-editor-triangles").toBeVisible()
        } finally {
            magerie.setWindowSize!(1280, 800)
            settle()
            flushAll()
        }
    })
})

describeIf(MESH_VIEW, "Action Bar 2 - the bar in the Skeleton editor", () => {
    afterEach(() => releaseAllMeshes())

    function openSkeleton(): void {
        registerUiIcons()
        const nodes = [
            createGraphNode({ type: "skeleton", x: 80, y: 80, id: "s1", label: "Rig" }),
            createGraphNode({ type: "mesh", x: 420, y: 80, id: "m1", label: "Body" }),
        ]
        const connections = [{ id: "c1", fromNodeId: "m1", fromPortId: "m1-out-mesh", toNodeId: "s1", toPortId: "s1-in-mesh-1" }]
        mountTestHarness(<Host initial={{ nodes, connections }} withBoard />)
        flushAll()
        doubleClick("node-s1")
        settle()
        finishMotion()
    }

    test("it has no commands yet and says so; Cmd+1 keeps the Joint tool, 1 picks it again", () => {
        openSkeleton()
        pressKey("1", "Digit1", BIND())
        flushAll()
        expect(notice()).toBe(`The Skeleton editor has no commands to bind yet. ${formatShortcutForDisplay("Cmd+1")} keeps the tool in hand.`)
        expect(host.workspace.viewBars?.skeleton?.slots?.[0] ?? null).toBe(null)
        pressKey("j", "KeyJ", 0, { expectTaken: true })
        settle()
        expect(state().joints!.tool).toBe("joint")
        pressKey("1", "Digit1", primaryModifier())
        flushAll()
        const slot = host.workspace.viewBars?.skeleton?.slots?.[0]
        expect(slot?.kind === "tool" ? slot.tool : String(slot?.kind)).toBe("joint")
        pressKey("q", "KeyQ", 0, { expectTaken: true })
        settle()
        expect(state().joints!.tool).not.toBe("joint")
        pressKey("1", "Digit1")
        settle()
        expect(state().joints!.tool).toBe("joint")
    })
})
