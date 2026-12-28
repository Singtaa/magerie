// The Scene editor, phase 1 (docs/design/3d-scene-node.md 8.1 and 12): a
// double-click on a Scene node opens it over the board, drawn by the native
// viewport in scene mode with the 3D editor's camera; a click picks an object
// (its box drawn), a Hierarchy row selects one, F frames it; the Hierarchy's
// eyes hide and show as one undo step in the board's history; Escape clears,
// then leaves with the camera kept for the preview. The scene is the made
// tile (test-helpers/madeTileGlb.ts): the real tile is never a fixture.

import {
    describeIf, test, expect, afterEach, mountTestHarness, click, hover, rightClick, pressKey, getRect, getText,
    elementExists, expectElement, auditLayout, pointerSequence, primaryModifier, readRegion, diffPixels, pixelAt, contrastRatio,
} from "./framework"
import { peekSceneForNode, releaseAllScenes } from "../src/scene"
import { sceneOpStep } from "../src/scene-editor"
import { voiceEngine } from "./test-helpers/voiceEngine"
import { openVoicePanel, closeVoicePanel, getVoiceState } from "../src/voice"
import { SCENE_VIEW, NODE, host, tile, settle, mountBoard, openEditor, view, state, rows, rowNamed, centre, clickIn, dragIn } from "./scene-editor-harness"

describeIf(SCENE_VIEW, "Scene editor: opening and looking", () => {
    afterEach(() => { mountTestHarness(null); releaseAllScenes(); host.left = null })

    test("a double-click on a Scene node opens it over the board, drawn through the instanced pass, laid out clean", () => {
        mountBoard()
        expect(elementExists("scene-editor")).toBe(false)
        openEditor()
        expectElement("scene-editor").toBeVisible()
        expectElement("scene-editor-viewport").toBeVisible()
        expectElement("scene-editor-viewport").toBeInsideOf("editor-host")
        const s = state().scene!
        expect(s.frames).toBeGreaterThan(0)
        expect(s.draws).toBeGreaterThan(0)
        expect(s.visibleInstances).toBeGreaterThan(0)
        expect(state().rendered).toBe(true)
        expect(getText("scene-editor-triangles")).toBe(`${String(tile().placedTriangles).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} triangles shown`)
        expectElement("scene-editor-triangles").toMeetWCAG("AA")
        // Done sits on the title bar's gradient: its ink against the button's own fill, read from the pixels.
        const done = getRect("scene-editor-done")
        const fill = pixelAt(done.x + 3, done.y + done.height / 2)
        let ink = fill
        for (let x = done.x + 8; x < done.x + done.width - 8; x++) {
            const p = pixelAt(x, done.y + done.height / 2)
            if (p.r + p.g + p.b > ink.r + ink.g + ink.b) ink = p
        }
        expect(contrastRatio(ink, fill)).toBeGreaterThan(4.5)
        expectElement("scene-hierarchy-panel").toBeVisible()
        expectElement("scene-hierarchy-panel").toBeInsideOf("editor-host")
        expect(getText("scene-editor-node-name")).toBe("Grove")
        // The editor's own subtree: the title bar's playback reveal is zero wide by design while closed.
        expect(auditLayout("scene-editor").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("an effect is named for what it is: its row says Effect, not a triangle count, and the corner counts it", () => {
        mountBoard()
        openEditor()
        const tris = String(tile().placedTriangles).replace(/\B(?=(\d{3})+(?!\d))/g, ",")
        const fx = sceneOpStep(host.log, NODE, { op: "add", type: "Effect", effect: "fireball", name: "Fireball" })![0]!.object!
        settle()
        expect(getText(`scene-hierarchy-object-detail-${fx}`)).toBe("Effect")
        expect(getText("scene-editor-triangles")).toBe(`${tris} triangles, 1 effect shown`)
        expectElement("scene-editor-triangles").toBeInsideOf("scene-editor-viewport")
    })

    test("Open Scene in the node's right-click menu opens it", () => {
        mountBoard()
        rightClick(`node-${NODE}`)
        settle()
        let at = -1
        for (let i = 0; i < 40 && at < 0; i++) if (elementExists(`context-menu-item-${i}-label`) && getText(`context-menu-item-${i}-label`) === "Open Scene") at = i
        expect(at).toBeGreaterThan(-1)
        click(`context-menu-item-${at}`)
        settle()
        expectElement("scene-editor").toBeVisible()
    })

    test("the camera is the 3D editor's: Alt + left orbits, middle pans; A frames; nothing is picked by them", () => {
        mountBoard()
        openEditor()
        const c = centre()
        const start = state().camera
        const before = readRegion("scene-editor-viewport")
        dragIn(c, 120, 0, 0, magerie.Modifier.Alt)
        const orbited = state().camera
        expect(Math.abs(orbited.yaw - start.yaw)).toBeGreaterThan(10)
        // The picture follows the camera.
        expect(diffPixels(before, readRegion("scene-editor-viewport"), 8).count).toBeGreaterThan(1000)
        dragIn(c, 60, 40, 1)
        const panned = state().camera
        expect(Math.hypot(panned.target[0] - orbited.target[0], panned.target[2] - orbited.target[2])).toBeGreaterThan(0.01)
        pressKey("a", "KeyA")
        settle()
        const framed = state().camera
        expect(Math.hypot(framed.target[0] - panned.target[0], framed.target[2] - panned.target[2])).toBeGreaterThan(0.01)
        expect(state().scene!.selected).toEqual([])
    })
}, { platformGated: !SCENE_VIEW })

describeIf(SCENE_VIEW, "Scene editor: selection", () => {
    afterEach(() => { mountTestHarness(null); releaseAllScenes(); host.left = null })

    test("a click picks the object under it, drawn as its box, named in the readout; a click on the backdrop clears", () => {
        mountBoard()
        openEditor()
        // Looking down on the ground's middle: the ground is under the centre.
        view().setCamera({ yaw: 0, pitch: 89, distance: 40, target: [0, 0, 0], ortho: false })
        settle()
        const before = readRegion("scene-editor-viewport")
        clickIn(centre())
        const picked = state().scene!.selected
        expect(picked.length).toBe(1)
        expect(host.editor!.selection).toEqual(picked)
        const row = rows().find(r => r.id === picked[0])!
        expect(getText("scene-editor-selection")).toBe(`${row.name} selected`)
        // The box draws: the picture changed with no camera move.
        expect(diffPixels(before, readRegion("scene-editor-viewport"), 8).count).toBeGreaterThan(50)
        // The row lights in the Hierarchy.
        expectElement(`scene-hierarchy-object-${picked[0]}`).toBeVisible()
        // The sky above the horizon: a miss clears.
        view().setCamera({ yaw: 0, pitch: -30, distance: 40, target: [0, 400, 0], ortho: false })
        settle()
        clickIn(centre())
        expect(state().scene!.selected).toEqual([])
        expect(elementExists("scene-editor-selection")).toBe(false)
    })

    test("a Hierarchy row selects its object in the view; F frames it; Escape clears, then leaves with the camera", () => {
        mountBoard()
        openEditor()
        const ground = rowNamed("Ground")
        click(`scene-hierarchy-object-${ground.id}`)
        settle()
        expect(state().scene!.selected).toEqual([ground.id])
        view().setCamera({ yaw: 30, pitch: 20, distance: 5, target: [300, 0, 300], ortho: false })
        settle()
        pressKey("f", "KeyF")
        settle()
        const t = state().camera.target
        expect(Math.hypot(t[0], t[2])).toBeLessThan(50)
        pressKey("Escape", "Escape")
        settle()
        expect(state().scene!.selected).toEqual([])
        expect(elementExists("scene-editor")).toBe(true)
        pressKey("Escape", "Escape")
        settle()
        expect(elementExists("scene-editor")).toBe(false)
        expect(host.left?.nodeId).toBe(NODE)
        expect(host.left?.camera?.distance ?? 0).toBeGreaterThan(0)
    })
}, { platformGated: !SCENE_VIEW })

describeIf(SCENE_VIEW, "Scene editor: eyes", () => {
    afterEach(() => { mountTestHarness(null); releaseAllScenes(); host.left = null })

    test("a folder's eye hides its trees as one undo step in the board's history; Cmd+Z brings them back", () => {
        mountBoard()
        openEditor()
        const before = magerie.scene!.info(peekSceneForNode(NODE)!)!.shownTriangles
        const shot = readRegion("scene-editor-viewport")
        const steps = host.log!.getActions().length
        // The eye is the hover's while its folder shows.
        hover("scene-hierarchy-group-Tile/Trees")
        click("scene-hierarchy-group-eye-Tile/Trees")
        settle()
        const hidden = magerie.scene!.info(peekSceneForNode(NODE)!)!.shownTriangles
        expect(hidden).toBeLessThan(before)
        expect(host.log!.getActions().length).toBe(steps + 1)
        expect(host.log!.getActions()[steps].kind).toBe("scene-edit")
        expect(getText("scene-hierarchy-shown")).toBe(`1 of ${rows().filter(r => r.kind !== "folder").length} shown`)
        // The view shows it.
        expect(diffPixels(shot, readRegion("scene-editor-viewport"), 8).count).toBeGreaterThan(200)
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(magerie.scene!.info(peekSceneForNode(NODE)!)!.shownTriangles).toBe(before)
        pressKey("z", "KeyZ", primaryModifier() | magerie.Modifier.Shift)
        settle()
        expect(magerie.scene!.info(peekSceneForNode(NODE)!)!.shownTriangles).toBe(hidden)
    })

    test("a shown tree under a hidden folder shows its folder too; Alt-click solos", () => {
        mountBoard()
        openEditor()
        const trees = rowNamed("Trees")
        const steps = host.log!.getActions().length
        expect(host.editor!.setShown([{ object: trees.id, shown: false }])).toBe(true)
        settle()
        const one = rows().find(r => r.parent === trees.id)!
        hover(`scene-hierarchy-object-${one.id}`)
        click(`scene-hierarchy-object-eye-${one.id}`)
        settle()
        expect(rows().find(r => r.id === one.id)!.shown).toBe(true)
        expect(rowNamed("Trees").hidden).toBe(false)
        expect(host.log!.getActions().length).toBe(steps + 2)
        // Alt-click: that row alone.
        const ground = rowNamed("Ground")
        hover(`scene-hierarchy-object-${ground.id}`)
        pointerSequence([
            { type: "down", ...mid(`scene-hierarchy-object-eye-${ground.id}`), button: 0, buttons: 1, modifiers: magerie.Modifier.Alt },
            { type: "up", ...mid(`scene-hierarchy-object-eye-${ground.id}`), button: 0, buttons: 0, modifiers: magerie.Modifier.Alt },
        ])
        settle()
        const shownLeaves = rows().filter(r => r.kind !== "folder" && r.shown).map(r => r.id)
        expect(shownLeaves).toEqual([ground.id])
    })
}, { platformGated: !SCENE_VIEW })

function mid(id: string): { x: number; y: number } {
    const r = getRect(id)
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

describeIf(SCENE_VIEW && typeof magerie.voice !== "undefined" && magerie.isDevBuild, "Scene editor: a Voice Note over it", () => {
    afterEach(() => { mountTestHarness(null); releaseAllScenes(); host.left = null })

    test("a Voice Note opened in the editor shows its panel over it, in reach of the pointer; Done hands it back to the board", () => {
        voiceEngine()
        mountBoard()
        openEditor()
        expect(elementExists("voice-notes-container")).toBe(false)
        openVoicePanel()
        settle()
        expectElement("voice-notes-panel").toBeVisible()
        click("voice-notes-close")
        settle()
        expect(getVoiceState().phase).toBe("off")
        openVoicePanel()
        settle()
        host.editor!.leave()
        settle()
        expect(elementExists("scene-editor")).toBe(false)
        expectElement("voice-notes-panel").toBeVisible()
        closeVoicePanel()
        settle()
    })
}, { platformGated: !SCENE_VIEW })
