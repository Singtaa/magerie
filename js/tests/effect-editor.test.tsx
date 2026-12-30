// The Effect editor, the first cut (docs/design/effect-node.md 3): a
// double-click on an Effect node opens it over the board. The parts are in
// the hierarchy panel, the picked part's properties on the property kit, and
// the preview is the native viewport drawing the editor's stage: the
// effect, a ground and a stand-in, under Dusk. A drag on a number is live
// values and one undo step; the ramps over life are the board's own
// controls (the Gradient node's stops, the Animation Curve's points), each
// change one step; a preset from the title bar is one step. Still keeps the
// fire where it stands, Moving carries it 6 m along its length. The board's
// history undoes it all.

import {
    describeIf, test, expect, afterEach, mountTestHarness, click, clickAt, hover, rightClick, pressKey, getRect, getText,
    elementExists, expectElement, auditLayout, readRegion, readTexture, primaryModifier, dragFromTo, scroll,
} from "./framework"
import { effectOpStep } from "../src/node-graph"
import { createEffectStage } from "../src/effect-editor/effectStage"
import { effectForNode, effectTexturePort, isEffectPlaying, releaseAllEffects } from "../src/effect"
import { NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode, NodeResolver } from "../src/pipeline"
import { getNodeRegistry } from "../src/nodes"
import { EFFECT_VIEW, NODE, host, settle, mountBoard, openEditor, model, steps } from "./effect-editor-harness"

/** Stops the preview at its start (Home), then steps it `frames` frames on. */
function stopAt(frames: number): void {
    pressKey("Home", "Home")
    settle()
    expect(host.editor!.playing).toBe(false)
    for (let i = 0; i < frames; i++) pressKey("ArrowRight", "ArrowRight")
    settle()
}

/** The fire in the viewport: its hot pixels' count and their middle (hot:
 *  red near full and yellow with it, which the dusk sky's orange is not). */
function fire(): { count: number; x: number; y: number; brightest: number } {
    const px = readRegion("effect-editor-viewport")
    let count = 0, sx = 0, sy = 0, brightest = 0
    for (let y = 0; y < px.height; y += 2) for (let x = 0; x < px.width; x += 2) {
        const p = px.at(x, y)
        brightest = Math.max(brightest, p.r)
        if (p.r > 235 && p.g > 175 && p.r > p.b + 60) {
            count++
            sx += x
            sy += y
        }
    }
    return { count, x: count ? sx / count : 0, y: count ? sy / count : 0, brightest }
}

describeIf(EFFECT_VIEW, "Effect editor: the first cut", () => {
    afterEach(() => {
        mountTestHarness(null)
        releaseAllEffects()
        host.log = null
        host.editor = null
    })

    test("a double-click on an Effect node opens it: the parts, the first part's properties, the preview drawing the fire at dusk", () => {
        mountBoard()
        expect(elementExists("effect-editor")).toBe(false)
        openEditor()
        expectElement("effect-editor").toBeVisible()
        expectElement("effect-editor-viewport").toBeVisible()
        expect(getText("effect-editor-node-name")).toBe("Fireball")
        for (const [key, name] of [["e0", "Core"], ["e1", "Flame"], ["e2", "Embers"], ["e3", "Smoke"], ["e4", "Halo"], ["light", "Light"]]) {
            expectElement(`effect-parts-part-${key}`).toBeVisible()
            expect(getText(`effect-parts-part-name-${key}`)).toBe(name)
        }
        expectElement("effect-editor-parts-dock").toBeInsideOf("editor-host")
        expectElement("effect-editor-properties-dock").toBeInsideOf("editor-host")
        expect(getText("effect-editor-parts-shown")).toBe("6 of 6 shown")
        expect(getText("effect-editor-properties-title")).toBe("Core")
        expect(getText("effect-prop-rate-value-text")).toBe("64 / s")
        expectElement("effect-prop-rate-label").toMeetWCAG("AA")
        expectElement("effect-editor-motion-still-label").toMeetWCAG("AA")
        // The fire draws in the preview.
        stopAt(12)
        expect(getText("effect-editor-time")).toBe("0.40 / 1.20 s")
        const f = fire()
        expect(f.count, "hot pixels in the preview").toBeGreaterThan(20)
        expect(getText("effect-editor-count")).not.toBe("0 particles")
        expect(auditLayout("effect-editor").filter(i => i.severity === "error")).toHaveLength(0)
        click("effect-editor-done")
        settle()
        expect(elementExists("effect-editor")).toBe(false)
    })

    test("Open Effect in the node's right-click menu opens it", () => {
        mountBoard()
        rightClick(`node-${NODE}`)
        settle()
        let at = -1
        for (let i = 0; i < 40 && at < 0; i++) if (elementExists(`context-menu-item-${i}-label`) && getText(`context-menu-item-${i}-label`) === "Open Effect") at = i
        expect(at).toBeGreaterThan(-1)
        click(`context-menu-item-${at}`)
        settle()
        expectElement("effect-editor").toBeVisible()
    })

    test("a part's row picks it; a drag on its Rate is one undo step, shown in the row and drawn", () => {
        mountBoard()
        openEditor()
        click("effect-parts-part-e1")
        settle()
        expect(getText("effect-editor-properties-title")).toBe("Flame")
        expect(getText("effect-prop-rate-value-text")).toBe("300 / s")
        const before = steps()
        const r = getRect("effect-prop-rate-value")
        const y = r.y + r.height / 2
        dragFromTo(r.x + 20, y, r.x + 80, y, { steps: 6 })
        settle()
        const rate = model().emitters[1].rate
        expect(rate).toBeGreaterThan(300)
        expect(steps() - before, "one step for the drag").toBe(1)
        // A row's count shows on hover.
        hover("effect-parts-part-e1")
        settle()
        expect(getText("effect-parts-part-e1-count")).toBe(`${rate}/s`)
        // Its eye, on the hover (effect-editor-parts.test.tsx works it).
        expectElement("effect-parts-part-eye-e1").toBeVisible()
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(model().emitters[1].rate).toBe(300)
        expect(getText("effect-prop-rate-value-text")).toBe("300 / s")
    })

    test("Spin has its row under Start: the Core's turn rate as a low and a high, a drag one step, drawn, undone", () => {
        mountBoard()
        openEditor()
        expect(getText("effect-editor-properties-title")).toBe("Core")
        expectElement("effect-prop-spin").toBeVisible()
        expectElement("effect-prop-spin").toBeInsideOf("effect-editor-properties")
        expectElement("effect-prop-spin-label").toMeetWCAG("AA")
        expect(getText("effect-prop-spin-low-text")).toBe("-60°/s")
        expect(getText("effect-prop-spin-high-text")).toBe("60°/s")
        expectElement("effect-prop-spin-low-text").toNotBeTruncated()
        stopAt(12)
        const before = readRegion("effect-editor-viewport")
        const was = steps()
        // The high end dragged far right: the Core's particles turn faster.
        const r = getRect("effect-prop-spin-high")
        const y = r.y + r.height / 2
        dragFromTo(r.x + 10, y, r.x + 140, y, { steps: 8 })
        settle()
        const spin = (JSON.parse(magerie.effect!.toJson(effectForNode(NODE)!)!) as { emitters: Array<{ start: { spin: number[] } }> }).emitters[0].start.spin
        expect(spin[1], "the high end raised").toBeGreaterThan(60)
        expect(steps() - was, "one step for the drag").toBe(1)
        expect(getText("effect-prop-spin-high-text")).toBe(`${Math.round(spin[1])}°/s`)
        const after = readRegion("effect-editor-viewport")
        let changed = 0
        for (let y2 = 0; y2 < before.height; y2 += 2) for (let x = 0; x < before.width; x += 2) {
            const a = before.at(x, y2), b = after.at(x, y2)
            if (Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b) > 60) changed++
        }
        console.log(`[spin] ${spin[0]}..${spin[1]}, changed ${changed}`)
        expect(changed, "the torn Core drawn turned further at the same moment").toBeGreaterThan(30)
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(getText("effect-prop-spin-high-text")).toBe("60°/s")
        expect(auditLayout("effect-editor-properties").filter(i => i.severity === "error")).toHaveLength(0)
    })

    test("a part's Texture and Erosion: the Core draws the Noise, eroded over life, the Flame the built-in Flame frames; picking the Soft dot is one step, drawn, and undone", () => {
        mountBoard()
        openEditor()
        expect(getText("effect-editor-properties-title")).toBe("Core")
        expect(model().emitters[0].texture).toBe("noise")
        expect(model().emitters[0].life.erosion.length).toBeGreaterThan(1)
        // Down the card to Over lifetime's Erosion, then Look's Texture.
        const panel = getRect("effect-editor-properties")
        const into = (id: string) => {
            for (let i = 0; i < 30 && getRect(id).y + getRect(id).height > panel.y + panel.height - 4; i++) {
                scroll("effect-editor-properties-scroll", 0, -40)
                settle()
            }
            expectElement(id).toBeVisible()
            expectElement(id).toBeInsideOf("effect-editor-properties")
        }
        into("effect-prop-erosion-ramp-canvas")
        // Its two points, 0.2 at birth and 0.6 at death: the second sits
        // higher. (An end point's handle overhangs the card's edge by half,
        // as the Size ramp's do.)
        expect(getRect("effect-prop-erosion-ramp-point-1").y).toBeLessThan(getRect("effect-prop-erosion-ramp-point-0").y)
        into("effect-prop-texture")
        expect(getText("effect-prop-texture-value-text")).toBe("Noise")
        expectElement("effect-prop-texture-label").toMeetWCAG("AA")
        stopAt(12)
        const torn = readRegion("effect-editor-viewport")
        const before = steps()
        click("effect-prop-texture-value")
        settle()
        const labels: string[] = []
        let dot = -1
        for (let i = 0; i < 12 && elementExists(`context-menu-item-${i}-label`); i++) {
            labels.push(getText(`context-menu-item-${i}-label`))
            if (labels[i] === "Soft dot") dot = i
        }
        // The built-in Flame frames; nothing wired: Texture 1 and Frames 1
        // are offered, and say so.
        expect(labels).toEqual(["Soft dot", "Noise", "Flame", "Texture 1 (not wired)", "Frames 1 (not wired)"])
        click(`context-menu-item-${dot}`)
        settle()
        expect(model().emitters[0].texture).toBe("dot")
        expect(steps() - before, "one step").toBe(1)
        expect(getText("effect-prop-texture-value-text")).toBe("Soft dot")
        // The same moment, drawn again: the head's pixels change.
        const smooth = readRegion("effect-editor-viewport")
        let changed = 0
        for (let y = 0; y < torn.height; y += 2) for (let x = 0; x < torn.width; x += 2) {
            const a = torn.at(x, y), b = smooth.at(x, y)
            if (Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b) > 60) changed++
        }
        console.log(`[texture] changed ${changed}`)
        expect(changed, "the head drawn with the Soft dot, not the Noise").toBeGreaterThan(100)
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(model().emitters[0].texture).toBe("noise")
        expect(getText("effect-prop-texture-value-text")).toBe("Noise")
        expect(auditLayout("effect-editor-properties").filter(i => i.severity === "error")).toHaveLength(0)
        // The Flame part plays the built-in Flame frames.
        click("effect-parts-part-e1")
        settle()
        expect(model().emitters[1].texture).toBe("flame")
        into("effect-prop-texture")
        expect(getText("effect-prop-texture-value-text")).toBe("Flame")
    })

    test("a Texture wired while the editor is open shows on its stage at once, as on the board and in a Scene, with no edit after it", async () => {
        mountBoard()
        // Every part draws Texture 1, not wired yet: the soft dot.
        const parts = model().emitters.length
        for (let i = 0; i < parts; i++) expect(effectOpStep(null, NODE, { op: "set", part: i, field: "texture", value: 1 })).not.toBeNull()
        openEditor()
        stopAt(12)
        const dot = readRegion("effect-editor-viewport")
        const steps0 = steps(), revision0 = magerie.effect!.info(effectForNode(NODE)!)!.revision
        // The board runs the node with a Noise node on its Texture 1, as the
        // app's pipeline does when the wire lands.
        const registry = getNodeRegistry()
        const resolver: NodeResolver = { getDefinition: type => registry.get(type) }
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver)
        const node = (id: string, type: string): ExecutableNode => {
            const def = registry.get(type)!
            return {
                id, type, x: 0, y: 0, label: id,
                inputs: def.ports.inputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
                outputs: def.ports.outputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
                params: { ...def.getDefaultParams() },
            } as unknown as ExecutableNode
        }
        try {
            engine.setGraph([node("pic", "noise"), node(NODE, "effect")],
                [{ id: "w1", fromNodeId: "pic", fromPortId: "pic-out-image", toNodeId: NODE, toPortId: `${NODE}-${effectTexturePort(1)}` }])
            await engine.execute()
            expect(magerie.effect!.info(effectForNode(NODE)!)!.textures, "the noise reached the effect").toBe(1)
            expect(magerie.effect!.info(effectForNode(NODE)!)!.revision).toBeGreaterThan(revision0)
            settle()
            const wired = readRegion("effect-editor-viewport")
            let changed = 0
            for (let y = 0; y < dot.height; y += 2) for (let x = 0; x < dot.width; x += 2) {
                const a = dot.at(x, y), b = wired.at(x, y)
                if (Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b) > 60) changed++
            }
            console.log(`[live texture] changed ${changed}`)
            expect(steps() - steps0, "a wire is no edit in the effect's history").toBe(0)
            expect(changed, "the stage draws the Noise node's picture now, not at the next edit").toBeGreaterThan(100)
        } finally {
            engine.dispose()
        }
    })

    test("stopped, an edit counts again: the particles readout follows the edited effect without the time moving", () => {
        mountBoard()
        openEditor()
        click("effect-parts-part-e1")
        stopAt(24)
        const count = () => Number(getText("effect-editor-count").split(" ")[0])
        const before = count()
        expect(before).toBeGreaterThan(100)
        const r = getRect("effect-prop-rate-value")
        const y = r.y + r.height / 2
        dragFromTo(r.x + 120, y, r.x + 20, y, { steps: 6 })
        settle()
        expect(model().emitters[1].rate).toBeLessThan(600)
        expect(getText("effect-editor-time")).toBe("0.80 / 1.20 s")
        expect(count(), "the edited effect's count, at the same time").toBeLessThan(before)
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(count(), "undo counts the old effect again").toBe(before)
    })

    test("the ramps over life are the board's own controls: a stop added to the colour ramp, a size point dragged, one step each", () => {
        mountBoard()
        openEditor()
        click("effect-parts-part-e1")
        settle()
        // Flame's colour: three points; a click on the bar adds a fourth.
        expect(model().emitters[1].life.colour.length).toBe(3)
        expectElement("effect-prop-colour-ramp").toBeInsideOf("effect-editor-properties")
        let before = steps()
        const bar = getRect("gradient-bar")
        clickAt(bar.x + bar.width * 0.85, bar.y + bar.height / 2)
        settle()
        expect(model().emitters[1].life.colour.length).toBe(4)
        expect(steps() - before).toBe(1)
        // Size over life: the middle point (0.3, 1.1) dragged up, the card
        // scrolled down to it first.
        const panel = getRect("effect-editor-properties")
        for (let i = 0; i < 30 && getRect("effect-prop-size-ramp-point-1").y + 12 > panel.y + panel.height - 4; i++) {
            scroll("effect-editor-properties-scroll", 0, -40)
            settle()
        }
        expectElement("effect-prop-size-ramp-point-1").toBeInsideOf("effect-editor-properties")
        const size0 = model().emitters[1].life.size[1][1]
        before = steps()
        const pt = getRect("effect-prop-size-ramp-point-1")
        dragFromTo(pt.x + pt.width / 2, pt.y + pt.height / 2, pt.x + pt.width / 2, pt.y + pt.height / 2 - 20, { steps: 5 })
        settle()
        expect(model().emitters[1].life.size[1][1]).toBeGreaterThan(size0)
        expect(steps() - before).toBe(1)
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(model().emitters[1].life.size[1][1]).toBeCloseTo(size0, 4)
    })

    test("Space stops the preview and plays it again, on the transport's button and its time", () => {
        mountBoard()
        openEditor()
        expect(getText("effect-editor-play-label")).toBe("Stop")
        pressKey(" ", "Space")
        settle()
        expect(getText("effect-editor-play-label")).toBe("Play")
        expect(host.editor!.playing).toBe(false)
        // Stopped, its time stands: a frame on from the start is 0.03 s.
        stopAt(1)
        expect(getText("effect-editor-play-label")).toBe("Play")
        pressKey(" ", "Space")
        settle()
        expect(getText("effect-editor-play-label")).toBe("Stop")
        expect(host.editor!.playing).toBe(true)
        // The node on the board under it is its own preview: the key left it alone.
        expect(isEffectPlaying(NODE)).toBe(false)
    })

    test("Still keeps the fire where it stands; Moving carries it along its length", () => {
        mountBoard()
        openEditor()
        click("effect-editor-motion-moving")
        settle()
        stopAt(9)
        const early = fire()
        stopAt(27)
        const late = fire()
        expect(getText("effect-editor-time")).toBe("0.90 / 1.20 s")
        expect(early.count).toBeGreaterThan(10)
        expect(late.count).toBeGreaterThan(10)
        const moved = Math.hypot(late.x - early.x, late.y - early.y)
        console.log(`[moving] early ${early.count} at ${early.x.toFixed(0)},${early.y.toFixed(0)}; late ${late.count} at ${late.x.toFixed(0)},${late.y.toFixed(0)}`)
        expect(moved, "the fire's middle moved, px").toBeGreaterThan(25)
        click("effect-editor-motion-still")
        settle()
        stopAt(9)
        const a = fire()
        stopAt(27)
        const b = fire()
        console.log(`[still] a ${a.count} at ${a.x.toFixed(0)},${a.y.toFixed(0)}; b ${b.count} at ${b.x.toFixed(0)},${b.y.toFixed(0)}`)
        // In place: the head's torn, spinning particles move its middle a
        // little (Moving carries it some 200 px).
        expect(Math.hypot(b.x - a.x, b.y - a.y), "Still: in place, px").toBeLessThan(30)
    })

    test("the figure is a person for scale, a body with a head: Still has it beside the fire, Moving at the flight's start, the fire leaving its hand; nothing stands in the flight", () => {
        const fx = magerie.effect!
        const id = fx.create()!
        expect(fx.apply(id, { op: "preset", name: "Fireball" })).not.toBeNull()
        const stage = createEffectStage(id)!
        try {
            const objects = () => magerie.scene!.objects(stage.sceneId)!
            const named = (name: string) => objects().find(o => o.name === name)!
            // The body's radius, metres (effectStage.ts BODY).
            const r = 0.17
            for (const motion of ["still", "moving"] as const) {
                expect(stage.setMotion(motion, 1.2)).toBe(true)
                const body = named("Stand-in").world, head = named("Head").world
                expect(head[0], `${motion}: the head on the body`).toBeCloseTo(body[0], 3)
                expect(head[2], `${motion}: the head on the body`).toBeCloseTo(body[2], 3)
                expect(head[1], `${motion}: the head above the body's middle`).toBeGreaterThan(body[1] + 0.5)
                if (motion === "still") {
                    // Beside the fire (a metre up at the origin), clear of its 0.6 m reach.
                    expect(Math.abs(body[0]) - r, "Still: beside the fire").toBeGreaterThan(0.6)
                } else {
                    // The flight runs x = 0, z -3 to 3: the figure is behind its start, to one side.
                    expect(body[2] + r, "Moving: no further on than the start").toBeLessThanOrEqual(-3 + 0.05)
                    expect(Math.abs(body[0]) - r, "Moving: to one side of the path").toBeGreaterThan(0.2)
                    expect(Math.abs(body[0]) - r, "Moving: at hand's reach").toBeLessThan(0.5)
                }
            }
        } finally {
            stage.release()
            fx.release(id)
        }
    })

    test("at dusk the figure reads as a figure beside the fire, lit by the stage's fill, not a black cut-out against the sunset", () => {
        const fx = magerie.effect!
        const id = fx.create()!
        expect(fx.apply(id, { op: "preset", name: "Fireball" })).not.toBeNull()
        const stage = createEffectStage(id)!
        const shots: string[] = []
        try {
            // Moving, late in the flight: the fire is metres off, so its
            // light leaves the figure to the stage's.
            expect(stage.setMotion("moving", 1.2)).toBe(true)
            expect(stage.setTime(1.1)).toBe(true)
            const body = magerie.scene!.objects(stage.sceneId)!.find(o => o.name === "Stand-in")!.world
            /** The body's middle as the editor's opening view sees it (from
             *  the side the sunset is behind), its mean brightness (0..255). */
            const bodyLight = () => {
                const S = 64
                const r = magerie.scene!.render(stage.sceneId, { width: S, height: S, supersample: 1, camera: { yaw: 70, pitch: 0, distance: 2.5, target: [body[0], body[1], body[2]], fovY: 40 } })
                if (!r) throw new Error(magerie.scene!.lastError())
                shots.push(r.textureId)
                const px = readTexture(r.textureId)!.data
                let sum = 0, n = 0
                for (let y = S / 2 - 4; y < S / 2 + 4; y++) for (let x = S / 2 - 2; x < S / 2 + 2; x++) {
                    const i = (y * S + x) * 4
                    sum += 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]
                    n++
                }
                return sum / n
            }
            expect(stage.setLight("dusk")).toBe(true)
            const dusk = bodyLight()
            expect(stage.setLight("night")).toBe(true)
            const night = bodyLight()
            console.log(`[figure] dusk ${dusk.toFixed(0)} night ${night.toFixed(0)}`)
            expect(dusk, "dusk: the figure has its form (the preset alone: 71)").toBeGreaterThan(80)
            expect(dusk, "and is lighter than at night").toBeGreaterThan(night)
        } finally {
            for (const t of shots) magerie.gpu!.releaseTexture(t)
            stage.release()
            fx.release(id)
        }
    })

    test("Moving frames the whole flight between the panels; F frames it again after a turn", () => {
        mountBoard()
        openEditor()
        const view = host.editor!.viewRef.current!
        const v = getRect("effect-editor-viewport"), parts = getRect("effect-editor-parts-dock")
        const props = getRect("effect-editor-properties-dock"), foot = getRect("effect-editor-foot")
        /** Where a world point lands, window points (the view's own projection). */
        const onScreen = (p: [number, number, number]) => {
            const c = view.paintCamera()!
            const q = [p[0] - c.eye[0], p[1] - c.eye[1], p[2] - c.eye[2]]
            const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
            const s = dot(q, c.forward)
            return {
                x: v.x + (dot(q, c.right) / (s * c.tanHalfY * c.width / c.height) + 1) * c.width / 2,
                y: v.y + (1 - dot(q, c.up) / (s * c.tanHalfY)) * c.height / 2,
            }
        }
        const clear = (label: string) => {
            // The flight's two ends, a hand high: 3 m back and 3 m on.
            for (const z of [-3, 3]) {
                const at = onScreen([0, 1, z])
                expect(at.x, `${label}: z ${z} right of Parts`).toBeGreaterThan(parts.x + parts.width)
                expect(at.x, `${label}: z ${z} left of Properties`).toBeLessThan(props.x)
                expect(at.y, `${label}: z ${z} above the foot`).toBeLessThan(foot.y)
            }
        }
        click("effect-editor-motion-moving")
        settle()
        clear("Moving picked")
        view.setCamera({ yaw: 160, distance: 2.5 })
        settle()
        expect(onScreen([0, 1, 3]).x < props.x && onScreen([0, 1, -3]).x > parts.x + parts.width, "turned away").toBe(false)
        pressKey("f", "KeyF")
        settle()
        clear("F")
    })

    test("the light's menu opens above its chip, clear of the transport; Night lights the stage", () => {
        mountBoard()
        openEditor()
        const chip = getRect("effect-editor-light"), time = getRect("effect-editor-time")
        click("effect-editor-light")
        settle()
        const menu = getRect("context-menu")
        expect(menu.y + menu.height, "the menu's foot, above its chip").toBeLessThanOrEqual(chip.y)
        expect(menu.y + menu.height, "clear of the time").toBeLessThanOrEqual(time.y)
        let at = -1
        for (let i = 0; i < 4 && at < 0; i++) if (getText(`context-menu-item-${i}-label`) === "Night") at = i
        expect(at).toBeGreaterThan(-1)
        click(`context-menu-item-${at}`)
        settle()
        expect(host.editor!.light).toBe("night")
        expect(getText("effect-editor-light-label")).toBe("Night")
    })

    test("a loop has always been playing: stopped at 0.00, Still after Moving shows the fire, not a first spark", () => {
        mountBoard()
        openEditor()
        click("effect-editor-motion-moving")
        stopAt(24)
        click("effect-editor-motion-still")
        settle()
        expect(getText("effect-editor-time")).toBe("0.00 / 1.20 s")
        const atZero = Number(getText("effect-editor-count").split(" ")[0])
        stopAt(18)
        const mid = Number(getText("effect-editor-count").split(" ")[0])
        expect(atZero, "the count at 0.00, against 0.60's").toBeGreaterThan(mid * 0.6)
    })

    test("a preset from the title bar replaces the effect as one undo step", () => {
        mountBoard()
        openEditor()
        const before = steps()
        click("effect-editor-preset")
        settle()
        let at = -1
        for (let i = 0; i < 10 && at < 0; i++) if (elementExists(`context-menu-item-${i}-label`) && getText(`context-menu-item-${i}-label`) === "Hit burst") at = i
        expect(at).toBeGreaterThan(-1)
        click(`context-menu-item-${at}`)
        settle()
        expect(model().emitters.map(e => e.name)).toEqual(["Flash", "Sparks", "Embers"])
        expect(getText("effect-parts-part-name-e0")).toBe("Flash")
        expect(steps() - before).toBe(1)
        pressKey("z", "KeyZ", primaryModifier())
        settle()
        expect(model().emitters.map(e => e.name)).toEqual(["Core", "Flame", "Embers", "Smoke", "Halo"])
    })
}, { platformGated: !EFFECT_VIEW })
