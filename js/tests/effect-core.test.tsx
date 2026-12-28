// The effect core (src/core/effect, magerie.effect; docs/design/effect-node.md
// E1): the simulation is deterministic (a play, a jump and a fresh effect
// from the saved JSON give the same floats), the ops edit what the dump says
// and a failed op changes nothing, every edit is one undo step and an op
// that changes nothing is none
// (node-graph/effect/effectOpStep.ts), and 20,000 particles cost what the
// numbers line says (simulated, then drawn through a scene's glow sprites).

import { describeIf, test, expect, afterEach } from "./framework"
import { ActionLog } from "../src/actions"
import { effectForNode, liveEffectForNode, releaseAllEffects, onEffectChange } from "../src/effect"
import { effectOpStep } from "../src/node-graph"
import type { EffectOp } from "../src/magerie"

const HAS_EFFECT = typeof magerie !== "undefined" && magerie.effect !== undefined
const NODE = "effect-core"

const fx = () => magerie.effect!
const made: string[] = []

function fresh(): string {
    const id = fx().create()!
    made.push(id)
    return id
}

/** The particles' floats as a short hash: count, then FNV-1a of the bytes. */
function hash(id: string, t?: number, motion?: "still" | "moving" | "hit"): string {
    const p = fx().particles(id, t, motion)
    if (!p) throw new Error(fx().lastError())
    const u = new Uint8Array(p.data.buffer, p.data.byteOffset, p.data.byteLength)
    let h = 0x811c9dc5
    for (let i = 0; i < u.length; i++) h = Math.imul(h ^ u[i]!, 16777619) >>> 0
    return `${p.count}:${h.toString(16)}`
}

function ok(id: string, op: EffectOp) {
    const r = fx().apply(id, op)
    if (!r) throw new Error(`${JSON.stringify(op)}: ${fx().lastError()}`)
    return r
}

describeIf(HAS_EFFECT, "effect core: the simulation is deterministic", () => {
    afterEach(() => {
        for (const id of made.splice(0)) fx().release(id)
    })

    test("a play, a jump forward, a jump back and a fresh effect give the same floats", () => {
        const id = fresh()
        ok(id, { op: "preset", name: "Fireball" })
        // Played frame by frame from 0 to 2 s.
        const played: Record<number, string> = {}
        for (let f = 0; f <= 120; f++) {
            const h = hash(id, f / 60)
            if (f === 37 || f === 90 || f === 120) played[f] = h
        }
        expect(played[120]!.startsWith("0:")).toBe(false)
        // Jumped: back to 0.6 s, then to 1.5 s, then to 2 s, on the same effect.
        expect(hash(id, 37 / 60)).toBe(played[37]!)
        expect(hash(id, 90 / 60)).toBe(played[90]!)
        expect(hash(id, 2)).toBe(played[120]!)
        // A fresh effect loaded from the saved JSON, jumped cold.
        const other = fresh()
        expect(fx().load(other, fx().toJson(id)!)).toBe(true)
        expect(hash(other, 2)).toBe(played[120]!)
        expect(hash(other, 37 / 60)).toBe(played[37]!)
        // Far on (many loops): a jump steps the longest life (the Smoke's
        // 1.3 s) and no more, not the whole way there.
        const far = fx().particles(other, 600)!
        expect(far.steps).toBeLessThanOrEqual(Math.ceil(1.3 * 60) + 3)
        expect(far.count).toBeGreaterThan(0)
        // The moving test path: the World-space flame stays where it was born,
        // so the same particles sit at other places than when still.
        const still = hash(id, 1), moving = hash(id, 1, "moving")
        expect(moving === still).toBe(false)
        expect(hash(id, 1, "moving")).toBe(moving)
        expect(hash(fresh(), 1)).toBe("0:811c9dc5")
    })

    test("the cap counts what was due, so it holds from any start", () => {
        const id = fresh()
        ok(id, { op: "add", name: "Dust" })
        ok(id, { op: "set", part: "Dust", field: "rate", value: 600 })
        ok(id, { op: "set", part: "Dust", field: "start.life", value: 1 })
        ok(id, { op: "set", part: "Dust", field: "max", value: 250 })
        let maxSeen = 0
        for (let f = 0; f <= 150; f++) maxSeen = Math.max(maxSeen, fx().particles(id, f / 60)!.count)
        expect(maxSeen).toBeLessThanOrEqual(250)
        expect(maxSeen).toBeGreaterThan(200)
        const played = hash(id, 2.5)
        const cold = fresh()
        fx().load(cold, fx().toJson(id)!)
        expect(hash(cold, 2.5)).toBe(played)
    })

    test("moving, a step's births spread along the path: a trail, not a clump per step", () => {
        // 600 a second still where born, on the Moving path (4 m/s along z):
        // 10 births a step, 6.7 cm of path a step. Spread, they lie about
        // 7 mm apart; born at the step's end they would clump every 6.7 cm.
        const id = fresh()
        ok(id, { op: "add", name: "Trail" })
        ok(id, { op: "set", part: "Trail", field: "rate", value: 600 })
        ok(id, { op: "set", part: "Trail", field: "start.life", value: 0.3 })
        ok(id, { op: "set", part: "Trail", field: "start.speed", value: 0 })
        const p = fx().particles(id, 0.5, "moving")!
        expect(p.count).toBeGreaterThan(150)
        const zs: number[] = []
        for (let i = 0; i < p.count; i++) zs.push(p.data[i * 9 + 2]!)
        zs.sort((a, b) => a - b)
        let gap = 0
        for (let i = 1; i < zs.length; i++) gap = Math.max(gap, zs[i]! - zs[i - 1]!)
        expect(zs[zs.length - 1]! - zs[0]!, "the trail's length, m").toBeGreaterThan(1)
        expect(gap, "the widest gap along it, m").toBeLessThan(0.02)
        // Still, nothing moves: all born at the one place.
        const still = fx().particles(id, 0.5, "still")!
        for (let i = 0; i < still.count; i++) expect(Math.abs(still.data[i * 9 + 2]!)).toBeLessThan(1e-6)
    })
})

describeIf(HAS_EFFECT, "effect core: ops and the dump", () => {
    afterEach(() => {
        for (const id of made.splice(0)) fx().release(id)
    })

    test("a loop has always been playing: its time 0 is the loop going, a one-shot's is its start", () => {
        const id = fresh()
        ok(id, { op: "preset", name: "Fireball" })
        const zero = fx().particles(id, 0, "still")!.count
        const later = fx().particles(id, 0.6, "still")!.count
        expect(zero, "loop: at 0 against 0.6").toBeGreaterThan(later * 0.6)
        // The same step whichever way it is reached: from cold, or played on a loop.
        const again = fx().particles(id, 1.2, "still")!.count
        expect(fx().particles(id, 0, "still")!.count).toBe(zero)
        expect(again).toBeGreaterThan(later * 0.6)
        ok(id, { op: "set", field: "loop", value: false })
        expect(fx().particles(id, 0, "still")!.count, "a one-shot at 0").toBeLessThan(later * 0.3)
    })

    test("the presets dump as the design says, and each op edits what the dump shows", () => {
        const id = fresh()
        expect(fx().presets()).toEqual(["Fireball", "Hit burst"])
        expect(ok(id, { op: "preset", name: "Fireball" })).toEqual({ name: "Fireball", parts: 5 })
        const dump = fx().dump(id)!
        console.log(`EFFECT-DUMP Fireball\n${dump}`)
        expect(dump.split("\n")[0]).toBe("effect \"Fireball\"  1.2 s, loops  (5 emitters, a light)  seed 7")
        expect(dump.includes("  Core  sphere")).toBe(true)
        expect(dump.includes("  Embers  ")).toBe(true)

        expect(ok(id, { op: "add", from: "Embers" })).toEqual({ part: "Embers 2" })
        ok(id, { op: "set", part: "Embers 2", field: "rate", value: 12 })
        expect(fx().dump(id, "Embers 2")!.includes("rate 12/s")).toBe(true)
        expect(ok(id, { op: "burst", part: "Embers 2", at: 0.5, count: 30 })).toEqual({ bursts: 1 })
        expect(fx().dump(id, "Embers 2")!.includes("burst 0.5 x30")).toBe(true)
        ok(id, { op: "order", part: "Embers 2", before: "Core" })
        expect(fx().dump(id)!.split("\n")[2]!.startsWith("  Embers 2 ")).toBe(true)
        ok(id, { op: "set", field: "seed", value: 9 })
        ok(id, { op: "set", part: "Core", field: "shape", value: "cone" })
        ok(id, { op: "set", part: "Core", field: "shape.angle", value: 30 })
        expect(fx().dump(id, "Core")!.includes("Core  cone 30 deg")).toBe(true)
        ok(id, { op: "remove", part: "Embers 2" })
        expect(fx().dump(id)!.includes("Embers 2")).toBe(false)
        expect(fx().dump(id)!.split("\n")[0]!.endsWith("seed 9")).toBe(true)
        const t = ok(id, { op: "time", at: 0.75, motion: "moving" })
        expect(t).toEqual({ time: 0.75, motion: "moving", length: 1.2, loop: true })
        // The preview's time and motion are particles()'s defaults.
        expect(hash(id, 0.75, "moving")).toBe(hash(id))
    })

    test("a failed op says why and changes nothing", () => {
        const id = fresh()
        ok(id, { op: "preset", name: "Hit burst" })
        const before = fx().toJson(id)
        const bad: [EffectOp, string][] = [
            [{ op: "preset", name: "Nope" }, "preset: one of Fireball, Hit burst"],
            [{ op: "remove", part: "Nope" }, "no part \"Nope\"; the parts: Flash, Sparks, Embers"],
            [{ op: "set", part: "Sparks", field: "rate", value: "fast" }, "set rate"],
            [{ op: "set", part: "Sparks", field: "colour" as never, value: 1 }, "set: an emitter's field is one of"],
            [{ op: "set", field: "seed", value: -1 }, "seed: a whole number from 0"],
            [{ op: "burst", part: "Flash", at: -1, count: 3 }, "burst: at, seconds from 0"],
            [{ op: "time", motion: "spinning" as never }, "time: motion is still, moving or hit"],
            [{ op: "fly" } as never, "op: one of"],
        ]
        for (const [op, why] of bad) {
            expect(fx().apply(id, op)).toBe(null)
            if (!fx().lastError().includes(why)) console.log(`WHY ${JSON.stringify(op)}: ${fx().lastError()}`)
            expect(fx().lastError().includes(why)).toBe(true)
            expect(fx().toJson(id)).toBe(before)
        }
        expect(fx().load(id, "{\"emitters\": 3}")).toBe(false)
        expect(fx().lastError().includes("emitters")).toBe(true)
        expect(fx().toJson(id)).toBe(before)
    })
})

describeIf(HAS_EFFECT, "effect core: every edit is one undo step", () => {
    afterEach(() => {
        releaseAllEffects()
    })

    test("each op: undo gives the effect as before, redo as applied; a batch is one step; a failed batch leaves no step", () => {
        const log = new ActionLog()
        const id = effectForNode(NODE)!
        expect(liveEffectForNode(NODE)).toBe(id)
        let notes = 0
        const off = onEffectChange(n => { if (n === NODE) notes++ })
        expect(effectOpStep(log, NODE, { op: "preset", name: "Fireball" })).not.toBe(null)
        expect(notes).toBe(1)
        const start = fx().toJson(id)
        const ops: EffectOp[] = [
            { op: "preset", name: "Hit burst" },
            { op: "add", name: "Smoke" },
            { op: "add", from: "Sparks" },
            { op: "remove", part: "Sparks 2" },
            { op: "order", part: "Embers", before: 0 },
            { op: "burst", part: "Embers", at: 0.4, count: 25 },
            { op: "set", part: "Sparks", field: "start.speed", value: [3, 6] },
            { op: "set", part: "Smoke", field: "life.colour", value: [[0, 1, 1, 1, 1], [1, 0.2, 0.2, 0.2, 0]] },
            { op: "set", part: "Smoke", field: "blend", value: "alpha" },
            { op: "set", field: "light.strength", value: 1.5 },
            { op: "set", field: "name", value: "Impact" },
        ]
        const applied: string[] = []
        for (const op of ops) {
            const before = fx().toJson(id)
            if (!effectOpStep(log, NODE, op)) throw new Error(`${JSON.stringify(op)}: ${fx().lastError()}`)
            const after = fx().toJson(id)!
            expect(after === before).toBe(false)
            log.undo()
            expect(fx().toJson(id)).toBe(before)
            log.redo()
            expect(fx().toJson(id)).toBe(after)
            applied.push(after)
        }
        for (let i = 0; i < ops.length; i++) log.undo()
        expect(fx().toJson(id)).toBe(start)
        // The undone effect simulates exactly as the original did.
        const ref = fx().create()!
        fx().apply(ref, { op: "preset", name: "Fireball" })
        expect(hash(id, 1.3)).toBe(hash(ref, 1.3))
        fx().release(ref)

        // Reads take no step.
        const steps = log.canUndo
        expect(effectOpStep(log, NODE, [{ op: "dump" }, { op: "time", at: 0.5 }])?.length).toBe(2)
        expect(log.canUndo).toBe(steps)

        // A batch: one step.
        const beforeBatch = fx().toJson(id)
        expect(effectOpStep(log, NODE, [{ op: "add", name: "Ash" }, { op: "set", part: "Ash", field: "gravity", value: -2 }])?.length).toBe(2)
        const batched = fx().toJson(id)
        log.undo()
        expect(fx().toJson(id)).toBe(beforeBatch)
        log.redo()
        expect(fx().toJson(id)).toBe(batched)
        // A failed batch: the effect as it was, the op's reason, no step.
        const n = notes
        expect(effectOpStep(log, NODE, [{ op: "add", name: "Soot" }, { op: "remove", part: "Nope" }])).toBe(null)
        expect(fx().lastError().includes("Nope")).toBe(true)
        expect(fx().toJson(id)).toBe(batched)
        expect(notes).toBe(n)
        log.undo()
        expect(fx().toJson(id)).toBe(beforeBatch)

        // An op that changes nothing (a value set to what it is: the editor's
        // ramp handed back as it was) keeps the revision, so it is no step and
        // nothing downstream simulates again. The same op with a change is one.
        const rate = (JSON.parse(fx().toJson(id)!) as { emitters: Array<{ name: string; rate: number }> }).emitters.find(e => e.name === "Embers")!.rate
        const revision = fx().info(id)!.revision
        const cursor = log.getCursorByScope(`node:${NODE}`)
        const quiet = notes
        expect(effectOpStep(log, NODE, { op: "set", part: "Embers", field: "rate", value: rate })?.length).toBe(1)
        expect(fx().info(id)!.revision).toBe(revision)
        expect(log.getCursorByScope(`node:${NODE}`)).toBe(cursor)
        expect(notes).toBe(quiet)
        expect(effectOpStep(log, NODE, { op: "set", part: "Embers", field: "rate", value: rate + 1 })?.length).toBe(1)
        expect(fx().info(id)!.revision).toBe(revision + 1)
        expect(log.getCursorByScope(`node:${NODE}`)).toBe(cursor + 1)
        off()
    })
})

describeIf(HAS_EFFECT && typeof magerie !== "undefined" && magerie.scene !== undefined, "effect core: 20,000 particles", () => {
    afterEach(() => {
        for (const id of made.splice(0)) fx().release(id)
    })

    test("simulated at 20,000 and drawn through the scene's glow sprites: the numbers", () => {
        const id = fresh()
        ok(id, { op: "add", name: "Swarm" })
        ok(id, { op: "set", field: "length", value: 4 })
        for (const [field, value] of [
            ["rate", 20000], ["max", 20000], ["start.life", 1], ["start.speed", [0.5, 2]], ["start.size", [0.03, 0.08]],
            ["shape", "sphere"], ["shape.size", 0.5], ["gravity", -1], ["start.colour", [[1, 0.6, 0.2, 0.8], [1, 0.9, 0.5, 1]]],
            ["life.size", [[0, 1], [1, 0.2]]],
        ] as const) ok(id, { op: "set", part: "Swarm", field: field as never, value })
        // Cold jumps: each 10 s further on, so each simulates a whole life
        // and a step (62 steps) from nothing.
        const warm = fx().particles(id, 2)!
        expect(warm.count).toBeGreaterThan(19900)
        expect(warm.count).toBeLessThanOrEqual(20000)
        let t0 = Date.now()
        let jumpSteps = 0
        for (let k = 1; k <= 10; k++) jumpSteps += fx().particles(id, 2 + 10 * k)!.steps
        const jumpMs = (Date.now() - t0) / 10
        expect(jumpSteps).toBe(10 * 62)
        // Played: 300 frames at 60 fps, one step each.
        t0 = Date.now()
        let steps = 0
        for (let f = 1; f <= 300; f++) steps += fx().particles(id, 200 + f / 60)!.steps
        const playMs = (Date.now() - t0) / 300
        expect(steps).toBeLessThanOrEqual(300 + 62)

        // Drawn: the same 20,000 as sprites in a scene at 1280 x 720, against
        // the empty scene, from 6 m (the swarm a fifth of the frame) and from
        // 1.2 m (the swarm fills it: the most overdraw). A readback after
        // each frame waits for the GPU; 30 frames a batch, the best of 3.
        const scene = magerie.scene!.create()!
        const at = (distance: number) => ({ yaw: 0, pitch: 10, distance, fovY: 45, target: [0, 0.5, 0] as [number, number, number] })
        const batch = (distance: number, effects: boolean): number => {
            const s = Date.now()
            for (let i = 0; i < 30; i++) {
                const r = magerie.scene!.render(scene, { width: 1280, height: 720, supersample: 1, camera: at(distance), effects: effects ? [{ id, t: 3 }] : undefined })
                if (!r) throw new Error(magerie.scene!.lastError())
                magerie.gpu!.readbackTexture(r.textureId)
                magerie.gpu!.releaseTexture(r.textureId)
            }
            return (Date.now() - s) / 30
        }
        batch(6, true)
        const best = (distance: number, effects: boolean) => Math.min(batch(distance, effects), batch(distance, effects), batch(distance, effects))
        const far0 = best(6, false), far = best(6, true), near0 = best(1.2, false), near = best(1.2, true)
        // The sprites reach the picture.
        const shot = (effects: boolean) => {
            const r = magerie.scene!.render(scene, { width: 320, height: 180, supersample: 1, camera: at(6), effects: effects ? [{ id, t: 3 }] : undefined })!
            const px = magerie.gpu!.readbackTexture(r.textureId)!
            magerie.gpu!.releaseTexture(r.textureId)
            return px.data
        }
        const a = shot(true), b = shot(false)
        let changed = 0
        for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i]! - b[i]!) > 8) changed++
        magerie.scene!.release(scene)
        expect(changed).toBeGreaterThan(500)
        const ms = (x: number) => x.toFixed(2)
        console.log(`EFFECT-NUMBERS particles=${warm.count} coldJump=${ms(jumpMs)}ms play=${ms(playMs)}ms/frame ` +
            `render1280x720+readback far: empty=${ms(far0)} with20k=${ms(far)}  near: empty=${ms(near0)} with20k=${ms(near)} ms/frame changedPx320=${changed}`)
    })
})
