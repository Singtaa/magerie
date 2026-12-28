// The Effect editor's Parts panel worked by hand, the 3D editor's Hierarchy
// ways: an eye turns a part off (no particles from it, wherever the effect
// plays) and the light off; Alt-click shows one part alone; a double-click
// renames; the grip reorders; the row menu duplicates and deletes; New Part
// adds one with its rename open. A part's bursts have their time and count
// as rows in its card. Every change is one undo step in the board's history.

import {
    describeIf, test, expect, afterEach, mountTestHarness, click, clickAt, doubleClick, hover, rightClick, pressKey, getRect, getText, type,
    elementExists, expectElement, primaryModifier, dragFromTo, pointerSequence,
} from "./framework"
import { effectOpStep } from "../src/node-graph"
import { effectForNode, releaseAllEffects } from "../src/effect"
import { EFFECT_VIEW, NODE, host, settle, mountBoard, openEditor, steps } from "./effect-editor-harness"

interface Saved {
    emitters: Array<{ name: string; shown?: boolean; rate: number; bursts: Array<[number, number]> }>
    light: { shown?: boolean; strength: number }
}
const saved = () => JSON.parse(magerie.effect!.toJson(effectForNode(NODE)!)!) as Saved
const names = () => saved().emitters.map(e => e.name)
const particlesAt = (t: number) => magerie.effect!.particles(effectForNode(NODE)!, t, "still")!.count

function mid(id: string): { x: number; y: number } {
    const r = getRect(id)
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

/** Picks the open menu's row by its label. */
function pick(label: string): void {
    let at = -1
    for (let i = 0; i < 12 && at < 0; i++) if (elementExists(`context-menu-item-${i}-label`) && getText(`context-menu-item-${i}-label`) === label) at = i
    expect(at, `a menu row "${label}"`).toBeGreaterThan(-1)
    click(`context-menu-item-${at}`)
    settle()
}

function undo(): void {
    pressKey("z", "KeyZ", primaryModifier())
    settle()
}

describeIf(EFFECT_VIEW, "Effect editor: parts by hand", () => {
    afterEach(() => {
        mountTestHarness(null)
        releaseAllEffects()
        host.log = null
        host.editor = null
    })

    test("a part's eye turns it off: no particles from it, saved, one step; Alt-click on the Light shows it alone, and the effect makes none", () => {
        mountBoard()
        openEditor()
        const all = particlesAt(0.6)
        expect(all).toBeGreaterThan(0)
        const before = steps()
        hover("effect-parts-part-e1")
        settle()
        click("effect-parts-part-eye-e1")
        settle()
        expect(saved().emitters[1].shown).toBe(false)
        expect(steps() - before, "one step for the eye").toBe(1)
        const noFlame = particlesAt(0.6)
        expect(noFlame).toBeLessThan(all)
        expect(getText("effect-editor-parts-shown")).toBe("5 of 6 shown")
        // A hidden part's eye shows at rest; the saved form says it, and
        // reads back.
        hover("effect-editor-parts-title")
        settle()
        expectElement("effect-parts-part-eye-e1").toBeVisible()
        const json = magerie.effect!.toJson(effectForNode(NODE)!)!
        expect(json).toContain("\"shown\":false")
        expect(magerie.effect!.load(effectForNode(NODE)!, json)).toBe(true)
        expect(particlesAt(0.6)).toBe(noFlame)
        undo()
        expect(saved().emitters[1].shown).not.toBe(false)
        expect(particlesAt(0.6)).toBe(all)

        // The Light alone: every part off, so no particles, and the light on.
        hover("effect-parts-part-light")
        settle()
        const eye = mid("effect-parts-part-eye-light")
        clickAt(eye.x, eye.y, { modifiers: magerie.Modifier.Alt })
        settle()
        expect(saved().emitters.every(e => e.shown === false)).toBe(true)
        expect(particlesAt(0.6)).toBe(0)
        expect(magerie.effect!.info(effectForNode(NODE)!)!.light).toBe(true)
        // The light's own eye: no light.
        click("effect-parts-part-eye-light")
        settle()
        expect(saved().light.shown).toBe(false)
        expect(magerie.effect!.info(effectForNode(NODE)!)!.light).toBe(false)
        undo()
        undo()
        expect(saved().emitters.some(e => e.shown === false)).toBe(false)
        expect(particlesAt(0.6)).toBe(all)
    })

    test("a double-click renames a part, the row and its card, one step; a name another part has is refused", () => {
        mountBoard()
        openEditor()
        click("effect-parts-part-e2")
        settle()
        const before = steps()
        doubleClick("effect-parts-part-name-e2")
        settle()
        type("effect-parts-part-rename-e2", "Sparks")
        pressKey("Enter", "Enter")
        settle()
        expect(names()[2]).toBe("Sparks")
        expect(getText("effect-parts-part-name-e2")).toBe("Sparks")
        expect(getText("effect-editor-properties-title")).toBe("Sparks")
        expect(steps() - before).toBe(1)
        // The Core's name taken: nothing changes, no step.
        doubleClick("effect-parts-part-name-e2")
        settle()
        type("effect-parts-part-rename-e2", "Core")
        pressKey("Enter", "Enter")
        settle()
        expect(names()).toEqual(["Core", "Flame", "Sparks", "Smoke", "Halo"])
        expect(steps() - before).toBe(1)
        expect(effectOpStep(null, NODE, { op: "set", part: 2, field: "name", value: "Core" })).toBeNull()
        expect(magerie.effect!.lastError()).toContain("another part is called \"Core\"")
    })

    test("New Part adds one at the end with its rename open; Duplicate puts a copy below its original; Delete Part removes one; each one step", () => {
        mountBoard()
        openEditor()
        const before = steps()
        click("effect-parts-new-part")
        settle()
        settle()
        expect(names()).toEqual(["Core", "Flame", "Embers", "Smoke", "Halo", "Part"])
        expect(getText("effect-editor-properties-title")).toBe("Part")
        expectElement("effect-parts-part-rename-e5").toBeVisible()
        type("effect-parts-part-rename-e5", "Ash")
        pressKey("Enter", "Enter")
        settle()
        expect(names()[5]).toBe("Ash")
        expect(steps() - before, "the add and the rename").toBe(2)
        expect(particlesAt(0.6)).toBeGreaterThan(0)

        rightClick("effect-parts-part-e1")
        settle()
        pick("Duplicate")
        expect(names()).toEqual(["Core", "Flame", "Flame 2", "Embers", "Smoke", "Halo", "Ash"])
        expect(getText("effect-editor-properties-title")).toBe("Flame 2")
        expect(saved().emitters[2].rate).toBe(saved().emitters[1].rate)
        expect(steps() - before).toBe(3)

        rightClick("effect-parts-part-e3")
        settle()
        pick("Delete Part")
        expect(names()).toEqual(["Core", "Flame", "Flame 2", "Smoke", "Halo", "Ash"])
        expect(steps() - before).toBe(4)
        undo()
        expect(names()[3]).toBe("Embers")
    })

    test("the grip drags a part up: the order changes, one step, and the picked part follows it", () => {
        mountBoard()
        openEditor()
        click("effect-parts-part-e3")
        settle()
        expect(getText("effect-editor-properties-title")).toBe("Smoke")
        const before = steps()
        hover("effect-parts-part-e3")
        settle()
        const grip = mid("effect-parts-part-e3-grip")
        const top = getRect("effect-parts-part-e0")
        pointerSequence([
            { type: "down", x: grip.x, y: grip.y, button: 0, buttons: 1 },
            { type: "move", x: grip.x, y: grip.y - 20, buttons: 1 },
            { type: "move", x: grip.x, y: top.y + 2, buttons: 1 },
            { type: "up", x: grip.x, y: top.y + 2, button: 0, buttons: 0 },
        ])
        settle()
        expect(names()).toEqual(["Smoke", "Core", "Flame", "Embers", "Halo"])
        expect(steps() - before).toBe(1)
        expect(getText("effect-editor-properties-title")).toBe("Smoke")
        expect(getText("effect-parts-part-name-e0")).toBe("Smoke")
        undo()
        expect(names()).toEqual(["Core", "Flame", "Embers", "Smoke", "Halo"])
    })

    test("a part's bursts are rows in its card: the time and the count, a drag one step and drawn, Add Burst and remove", () => {
        mountBoard()
        expect(effectOpStep(null, NODE, { op: "preset", name: "Hit burst" })).not.toBeNull()
        openEditor()
        click("effect-parts-part-e1")
        settle()
        expect(getText("effect-editor-properties-title")).toBe("Sparks")
        expect(getText("effect-prop-burst-0-at-text")).toBe("0.00 s")
        expect(getText("effect-prop-burst-0-count-text")).toBe("x40")
        const was = particlesAt(0.1)
        const before = steps()
        const r = getRect("effect-prop-burst-0-count")
        const y = r.y + r.height / 2
        dragFromTo(r.x + 10, y, r.x + 50, y, { steps: 5 })
        settle()
        const count = saved().emitters[1].bursts[0][1]
        expect(count).toBeGreaterThan(40)
        expect(steps() - before, "one step for the drag").toBe(1)
        expect(particlesAt(0.1)).toBe(was + count - 40)
        expect(getText("effect-prop-burst-0-count-text")).toBe(`x${count}`)

        click("effect-prop-burst-add")
        settle()
        expect(saved().emitters[1].bursts).toEqual([[0, count], [0.1, 10]])
        expect(getText("effect-prop-burst-1-at-text")).toBe("0.10 s")
        expect(steps() - before).toBe(2)
        click("effect-prop-burst-0-remove")
        settle()
        expect(saved().emitters[1].bursts).toEqual([[0.1, 10]])
        expect(elementExists("effect-prop-burst-1")).toBe(false)
        expect(steps() - before).toBe(3)
        undo()
        undo()
        undo()
        expect(saved().emitters[1].bursts).toEqual([[0, 40]])
    })
}, { platformGated: !EFFECT_VIEW })
