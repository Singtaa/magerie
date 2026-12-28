// The Scene editor with a cast (Scene editing, pieces 3 on): the
// made tile with the cast stand-in wired in (a rigged body with clips and a
// hand socket, cast-stand-in.ts), as a Character on the Scene node's first
// input. Picking the body shows its card under the Hierarchy; Play there
// lists its clips, and the one picked lands as a clip block at the
// playhead, one undo step. A fireball's Hang from lists the body and its
// joints by name: hung from the left hand, it follows the clip. Its Fire
// puts a Fire block at the playhead on its row (the engine half, held,
// once and let go: effect-scene.test.tsx).

import { describeIf, test, expect, afterEach, mountTestHarness, click, getText, elementExists, expectElement, auditLayout, pressKey, primaryModifier } from "./framework"
import { releaseAllScenes, setSceneWired, peekSceneForNode } from "../src/scene"
import { SCENE_VIEW, NODE, host, settle, mountBoard, openEditor, rows } from "./scene-editor-harness"
import { sceneOpStep } from "../src/scene-editor"
import { makeCastStandIn, CAST, IDLE, READY } from "./cast-stand-in"

const HAS_MESH = SCENE_VIEW && magerie.mesh !== undefined
const meshes: string[] = []
const undoCount = () => host.log!.getState().undoCount
const sceneId = () => peekSceneForNode(NODE)!
/** n frames of the 30 fps playback timer, each rendered. */
function tick(n: number): void {
    for (let i = 0; i < n; i++) {
        magerie.advanceTime(34)
        settle()
    }
}

/** The board with the stand-in body wired in as "Caster", the editor open. */
function openWithCast(): number {
    mountBoard()
    const id = magerie.mesh!.create()!
    meshes.push(id)
    makeCastStandIn(id)
    const snap = magerie.mesh!.snapshot(id)!
    meshes.push(snap)
    expect(setSceneWired(NODE, [{ port: "in-object-1", name: "Caster", mesh: snap, albedos: [] }])).toBe(true)
    openEditor()
    return rows().find(r => r.name === "Caster")!.id
}

/** The open menu's rows by index (a separator's index is ""). */
function menuRows(): string[] {
    const out: string[] = []
    for (let i = 0; elementExists(`context-menu-item-${i}`) || elementExists(`context-menu-separator-${i}`); i++)
        out.push(elementExists(`context-menu-item-${i}-label`) ? getText(`context-menu-item-${i}-label`) : "")
    return out
}
const menuLabels = () => menuRows().filter(l => l !== "")

function submenuLabels(): string[] {
    const out: string[] = []
    for (let i = 0; elementExists(`context-menu-submenu-item-${i}-label`); i++) out.push(getText(`context-menu-submenu-item-${i}-label`))
    return out
}

function pickMenu(label: string): void {
    const i = menuRows().indexOf(label)
    if (i < 0) throw new Error(`no menu row "${label}" in ${JSON.stringify(menuLabels())}`)
    click(`context-menu-item-${i}`)
    settle()
}

describeIf(HAS_MESH, "Scene editor: the cast", () => {
    afterEach(() => {
        mountTestHarness(null)
        releaseAllScenes()
        for (const m of meshes.splice(0)) magerie.mesh!.release(m)
    })

    test("picking the body shows its card under the Hierarchy: its name, Mesh, and Play", () => {
        const body = openWithCast()
        expect(elementExists("scene-object-card")).toBe(false)
        click(`scene-hierarchy-object-${body}`)
        settle()
        expectElement("scene-object-card").toBeVisible()
        expectElement("scene-object-card").toBeInsideOf("scene-editor-hierarchy-dock")
        expect(getText("scene-object-card-title")).toBe("Caster")
        expectElement("scene-object-card-title").toMeetWCAG("AA")
        expectElement("scene-object-play-label").toMeetWCAG("AA")
        expectElement("scene-object-play-value").toBeInsideOf("scene-object-card")
        expectElement("scene-object-play-value-text").toNotBeTruncated()
        expect(auditLayout("scene-object-card").filter(i => i.severity === "error")).toHaveLength(0)
        expect(auditLayout("scene-editor-hierarchy-dock").filter(i => i.severity === "error")).toHaveLength(0)
        // A mesh with no clips (the tile's ground) has a card with no Play.
        const ground = rows().find(r => r.name === "Ground")!
        click(`scene-hierarchy-object-${ground.id}`)
        settle()
        expect(getText("scene-object-card-title")).toBe("Ground")
        expect(elementExists("scene-object-play")).toBe(false)
    })

    test("a body renamed on the board: its Hierarchy row, its card and its timeline row say the new name; the same object, nothing rebuilt (F2)", () => {
        const body = openWithCast()
        click(`scene-hierarchy-object-${body}`)
        settle()
        expect(getText("scene-object-card-title")).toBe("Caster")
        expect(getText(`scene-hierarchy-object-name-${body}-text`)).toBe("Caster")
        expect(getText(`scene-timeline-label-${body}`)).toBe("Caster")
        const content = magerie.scene!.info(sceneId())!.contentRevision
        // What the Scene node hands over once its Mesh node is renamed "Hero".
        expect(setSceneWired(NODE, [{ port: "in-object-1", name: "Hero", mesh: meshes[meshes.length - 1]!, albedos: [] }])).toBe(true)
        settle()
        expect(rows().find(r => r.id === body)?.name).toBe("Hero")
        expect(getText("scene-object-card-title")).toBe("Hero")
        expect(getText(`scene-hierarchy-object-name-${body}-text`)).toBe("Hero")
        expect(getText(`scene-timeline-label-${body}`)).toBe("Hero")
        expect(magerie.scene!.info(sceneId())!.contentRevision, "a name rebuilds nothing").toBe(content)
        expectElement(`scene-hierarchy-object-name-${body}-text`).toMeetWCAG("AA")
    })

    test("Play lists the body's clips; the one picked lands at the playhead as a clip block on its row, one undo step", () => {
        const body = openWithCast()
        click(`scene-hierarchy-object-${body}`)
        settle()
        expect(magerie.scene!.apply(sceneId(), { op: "time", at: 12 })).not.toBe(null)
        settle()
        const steps = undoCount()
        click("scene-object-play-value")
        settle()
        for (const name of [CAST.name, IDLE.name, READY.name]) expect(menuLabels(), name).toContain(name)
        pickMenu(CAST.name)
        const blocks = magerie.scene!.clipBlocks(sceneId())!.filter(b => b.object === body)
        expect(blocks.map(b => b.clip)).toEqual([CAST.name])
        expect(Math.round(blocks[0]!.start * 30)).toBe(12)
        expect(undoCount()).toBe(steps + 1)
        // Its row in the timeline: the body's group opens to Clips.
        expectElement("scene-timeline").toBeVisible()
        click(`scene-timeline-fold-${body}`)
        settle()
        expectElement(`scene-timeline-label-${body}:clips`).toBeVisible()
        pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true })
        settle()
        expect(magerie.scene!.clipBlocks(sceneId())!.filter(b => b.object === body)).toEqual([])
        expect(undoCount()).toBe(steps)
    })

    test("Hang from: the fireball hangs from the body's Left hand, picked by name; it follows the clip; one undo step each; None lets go", () => {
        const body = openWithCast()
        const fx = sceneOpStep(null, NODE, { op: "add", type: "Effect", effect: "fireball", name: "Fireball", at: [2, 1, 0] })![0]!.object!
        settle()
        click(`scene-hierarchy-object-${fx}`)
        settle()
        expect(getText("scene-object-card-title")).toBe("Fireball")
        expect(getText("scene-object-hang-value-text")).toBe("None")
        expectElement("scene-object-hang-label").toMeetWCAG("AA")
        const steps = undoCount()
        click("scene-object-hang-value")
        settle()
        // None, the body itself, then its joints under Animate's limbs, a
        // submenu each (F5: the 79 joints were one submenu).
        const labels = menuLabels()
        expect(labels.slice(0, 2)).toEqual(["None", "Caster"])
        const limbs = labels.slice(2)
        expect(limbs.slice(0, 3)).toEqual(["Body", "Left Arm", "Right Arm"])
        expect(limbs).toContain("Left Hand")
        expect(limbs.every(l => /^((Left |Right )?(Arm|Leg|Hand)|Body|Face|Props|Other Joints)$/.test(l)), JSON.stringify(limbs)).toBe(true)
        // Face, Props and Other Joints are one row each, their sides inside
        // it (15 rows were too many); arms, legs and hands by side.
        const folded = limbs.filter(l => l === "Face" || l === "Props" || l === "Other Joints")
        expect(folded).toContain("Face")
        expect(limbs.slice(limbs.length - folded.length), "after the hands").toEqual(folded)
        expect(new Set(limbs).size).toBe(limbs.length)
        let listed = 0
        for (const limb of limbs) {
            pickMenu(limb)
            const joints = submenuLabels()
            expect(joints.length, limb).toBeGreaterThan(0)
            expect(joints.length, `${limb}: ${joints.length} rows`).toBeLessThan(20)
            expect(joints.some(j => j.includes(".")), "joint names read as words").toBe(false)
            // A folded row: its left joints, then its right, then the middle.
            const side = joints.map(j => j.startsWith("Left ") ? 0 : j.startsWith("Right ") ? 1 : 2)
            expect(side.every((v, i) => i === 0 || v >= side[i - 1]!), `${limb}: ${JSON.stringify(joints)}`).toBe(true)
            listed += joints.length
        }
        expect(listed, "every joint once").toBe(rows().find(r => r.id === body)!.joints!.length)
        pickMenu("Left Arm")
        const joints = submenuLabels()
        expect(joints).toEqual(["Left shoulder", "Left arm", "Left forearm", "Left hand"])
        click(`context-menu-submenu-item-${joints.indexOf("Left hand")}`)
        settle()
        const hung = rows().find(r => r.id === fx)!
        expect(hung.parent).toBe(body)
        expect(hung.joint).toBe("hand.L")
        // It sits in the palm: at the joint, its place there nothing.
        expect(hung.position).toEqual([0, 0, 0])
        // The one body: the joint says it ("hangs from Left hand"); a name
        // before it ran out of room ("Object 1 · Right ha", the drive).
        expect(getText("scene-object-hang-value-text")).toBe("Left hand")
        expectElement("scene-object-hang-value-text").toNotBeTruncated()
        // The Hierarchy keeps one Caster: its row, no folder of that name
        // (the fireball's row is there, far down the tile's ninety).
        expect(elementExists(`scene-hierarchy-object-${fx}`)).toBe(true)
        expect(elementExists(`scene-hierarchy-object-${body}`)).toBe(true)
        expect(elementExists("scene-hierarchy-group-Caster")).toBe(false)
        expect(undoCount()).toBe(steps + 1)
        // Its undo step says what the card does.
        expect(host.log!.peekUndo()?.label).toBe("Hang in Scene")
        // It follows the hand as the Cast clip raises the arm.
        expect(magerie.scene!.apply(sceneId(), { op: "play", object: body, clip: CAST.name, at: 0 })).not.toBe(null)
        magerie.scene!.setTime(sceneId(), 0)
        const atRest = rows().find(r => r.id === fx)!.world
        magerie.scene!.setTime(sceneId(), CAST.last / 2 / CAST.fps)
        const raised = rows().find(r => r.id === fx)!.world
        expect(Math.hypot(raised[0] - atRest[0], raised[1] - atRest[1], raised[2] - atRest[2]), "the hand carries it").toBeGreaterThan(0.01)
        magerie.scene!.setTime(sceneId(), 0)
        settle()
        // None lets go: one step; Cmd+Z hangs it again.
        const before = undoCount()
        click("scene-object-hang-value")
        settle()
        pickMenu("None")
        expect(rows().find(r => r.id === fx)!.parent).toBe(null)
        expect(getText("scene-object-hang-value-text")).toBe("None")
        expect(undoCount()).toBe(before + 1)
        pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true })
        settle()
        expect(rows().find(r => r.id === fx)!.joint).toBe("hand.L")
    })

    test("Fire on the effect's card: a Fire block at the playhead on its row in the timeline, one undo step; Not Fired takes it away", () => {
        openWithCast()
        const fx = sceneOpStep(null, NODE, { op: "add", type: "Effect", effect: "fireball", name: "Fireball", at: [2, 1, 0] })![0]!.object!
        settle()
        click(`scene-hierarchy-object-${fx}`)
        settle()
        // One word, as the menu says it (the app's menus are title case).
        expect(getText("scene-object-fire-value-text")).toBe("Not Fired")
        expectElement("scene-object-fire-label").toMeetWCAG("AA")
        expect(magerie.scene!.apply(sceneId(), { op: "time", at: 24 })).not.toBe(null)
        const steps = undoCount()
        click("scene-object-fire-value")
        settle()
        expect(menuLabels()).toEqual(["Fire at the Playhead", "Not Fired"])
        pickMenu("Fire at the Playhead")
        expect(rows().find(r => r.id === fx)!.fire).toBeCloseTo(0.8, 6)
        expect(getText("scene-object-fire-value-text")).toBe("At f 24")
        expect(undoCount()).toBe(steps + 1)
        // Its row: the effect's group opens to Fire, a block from frame 24.
        expectElement("scene-timeline").toBeVisible()
        click(`scene-timeline-fold-${fx}`)
        settle()
        expectElement(`scene-timeline-label-${fx}:fire`).toBeVisible()
        expect(getText(`scene-timeline-label-${fx}:fire`)).toBe("Fire")
        // Not Fired: one step; Cmd+Z fires it again.
        click("scene-object-fire-value")
        settle()
        pickMenu("Not Fired")
        expect(rows().find(r => r.id === fx)!.fire).toBeUndefined()
        expect(getText("scene-object-fire-value-text")).toBe("Not Fired")
        expect(elementExists(`scene-timeline-label-${fx}:fire`)).toBe(false)
        expect(undoCount()).toBe(steps + 2)
        pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true })
        settle()
        expect(rows().find(r => r.id === fx)!.fire).toBeCloseTo(0.8, 6)
    })

    test("Play stops on the pose at a fractional clip end", () => {
        const body = openWithCast()
        const fx = sceneOpStep(null, NODE, { op: "add", type: "Effect", effect: "fireball", name: "Fireball" })![0]!.object!
        expect(sceneOpStep(null, NODE, { op: "parent", object: fx, hangsFrom: body, joint: "hand.L", sit: true })).not.toBe(null)
        const hand = () => rows().find(r => r.id === fx)!.world
        const rest = hand()
        expect(sceneOpStep(null, NODE, { op: "play", object: body, clip: READY.name, at: 0, length: 38.75 })).not.toBe(null)
        magerie.scene!.setTime(sceneId(), 1)
        const ready = hand()
        expect(Math.hypot(...ready.map((v, i) => v - rest[i]!))).toBeGreaterThan(0.01)
        magerie.scene!.setTime(sceneId(), 0)
        settle()
        pressKey(" ", "Space", 0, { expectTaken: true })
        tick(44)
        expect(getText("scene-timeline-counter")).toBe("f 39 / 39")
        expect(hand()).toEqual(ready)
    })

    test("Space plays the timeline and Space again stops it", () => {
        const body = openWithCast()
        click(`scene-hierarchy-object-${body}`)
        settle()
        expect(magerie.scene!.apply(sceneId(), { op: "play", object: body, clip: CAST.name, at: 0 })).not.toBe(null)
        settle()
        expect(getText("scene-timeline-counter")).toMatch(/^f 0 \//)
        pressKey(" ", "Space", 0, { expectTaken: true })
        tick(12)
        const played = Number(getText("scene-timeline-counter").split(" ")[1])
        expect(played, "frames went by").toBeGreaterThan(3)
        pressKey(" ", "Space", 0, { expectTaken: true })
        settle()
        const stopped = getText("scene-timeline-counter")
        tick(12)
        expect(getText("scene-timeline-counter")).toBe(stopped)
    })
}, { platformGated: !HAS_MESH })
