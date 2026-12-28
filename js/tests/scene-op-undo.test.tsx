// Every scene op is one undo step (scene-editor/sceneOpStep.ts over the
// native capture and restore): for each op, apply then undo gives the
// dump and the .mscene byte for byte as before, redo gives them as applied;
// a batch is one step; a failed op in a batch leaves the scene as it was.
// The scene: an imported crate and the made cast stand-in wired in (a
// rigged body with clips and a hand socket).

import { describeIf, test, expect, afterEach } from "./framework"
import { ActionLog } from "../src/actions"
import { sceneOpStep } from "../src/scene-editor"
import { importGlbToNode, peekSceneForNode, releaseAllScenes } from "../src/scene"
import type { SceneOp } from "../src/magerie"
import { makeCastStandIn, CAST, CAST_SOCKET } from "./cast-stand-in"

const HAS_SCENE = typeof magerie !== "undefined" && magerie.scene !== undefined && magerie.mesh !== undefined
const NODE = "undo-scene"

const meshes: string[] = []

/** The stand-in body as a Mesh node's snapshot, wired in as the Scene node wires it (its rig and clips kept). */
function standIn(): string {
    const id = magerie.mesh!.create()!
    meshes.push(id)
    makeCastStandIn(id)
    const snap = magerie.mesh!.snapshot(id)!
    meshes.push(snap)
    return snap
}

/** A small cube's glb: the node's own scene, imported. */
function cubeGlb(): ArrayBuffer {
    const id = magerie.mesh!.create()!
    meshes.push(id)
    if (!magerie.mesh!.apply(id, { op: "primitive", shape: "cube", settings: { size: 0.2 } })) throw new Error(magerie.mesh!.lastError())
    return magerie.mesh!.toGlb(id, "Crate")!.bytes as ArrayBuffer
}

const scene = () => peekSceneForNode(NODE)!
const hex = (b: ArrayBuffer | null) => { const u = new Uint8Array(b!); let h = 0x811c9dc5; for (let i = 0; i < u.length; i++) h = Math.imul(h ^ u[i]!, 16777619) >>> 0; return `${u.length}:${h.toString(16)}` }
/** The whole edit state as text: the dump, the saved bytes, the keys. */
const state = () => `${magerie.scene!.dump(scene())}\n${hex(magerie.scene!.toBytes(scene()))}\n${JSON.stringify(magerie.scene!.keys(scene()))}`

function lineDiff(a: string, b: string): string {
    const x = a.split("\n"), y = b.split("\n")
    const out: string[] = []
    for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) out.push(`[${i}] ${x[i]} => ${y[i]}`)
    return out.slice(0, 6).join(" | ")
}

function setUp(): { log: ActionLog; body: number } {
    expect(importGlbToNode(NODE, cubeGlb()).ok).toBe(true)
    magerie.scene!.setWired(scene(), [{ port: "in-object-1", name: "Caster", mesh: standIn(), albedos: [] }])
    const body = magerie.scene!.objects(scene())!.find(r => r.name === "Caster")!.id
    // Something there already, so an undo has more than nothing to keep.
    expect(magerie.scene!.apply(scene(), { op: "key", object: body, field: "position", at: 0, value: [0, 0, 0] })).not.toBe(null)
    magerie.scene!.apply(scene(), { op: "time", at: 12 })
    return { log: new ActionLog(), body }
}

describeIf(HAS_SCENE, "scene ops: one undo step each", () => {
    afterEach(() => {
        releaseAllScenes()
        for (const m of meshes.splice(0)) magerie.mesh!.release(m)
    })

    test("each of the nine ops: undo gives the scene as before, byte for byte; redo as applied", () => {
        const { log, body } = setUp()
        const glow = sceneOpStep(null, NODE, { op: "add", type: "Effect", effect: "glow", name: "Spark" })![0]!.object!
        const lamp = sceneOpStep(null, NODE, { op: "add", type: "Light", light: "point", name: "Lamp" })![0]!.object!
        const start = state()
        const ops: SceneOp[] = [
            { op: "set", object: body, field: "position", value: [1, 0, 2] },
            { op: "set", object: body, field: "turn", value: 45 },
            { op: "set", field: "preset", value: "dusk" },
            { op: "set", field: "sun.strength", value: 2.5 },
            { op: "set", object: glow, field: "shown", value: false },
            { op: "add", type: "Effect", effect: "fireball", name: "Fireball", at: [0, 1, 1] },
            { op: "add", type: "Light", light: "spot", name: "Torch" },
            { op: "effect", object: glow, effect: { size: 0.6, seed: 9 } },
            { op: "light", object: lamp, light: { strength: 4, reach: 3 } },
            { op: "parent", object: glow, hangsFrom: `Caster:${CAST_SOCKET}` },
            { op: "parent", object: lamp, hangsFrom: glow },
            { op: "key", object: body, field: "size", at: 20, value: 1.5, ease: "smooth" },
            { op: "key", object: glow, field: "shown", at: 6, value: true },
            { op: "play", object: body, clip: CAST.name, at: 4, length: 20 },
            { op: "fire", object: glow, at: 10 },
            { op: "mark", name: "release", at: 14 },
            { op: "time", fps: 24 },
        ]
        for (const op of ops) {
            const before = state()
            const r = sceneOpStep(log, NODE, op)
            if (!r) throw new Error(`${JSON.stringify(op)}: ${magerie.scene!.lastError()}`)
            const applied = state()
            expect(applied === before).toBe(false)
            log.undo()
            if (state() !== before) console.log(`UNDO DIFF ${op.op}: ${lineDiff(before, state())}`)
            expect(state()).toBe(before)
            log.redo()
            if (state() !== applied) console.log(`REDO DIFF ${op.op}: ${lineDiff(applied, state())}`)
            expect(state()).toBe(applied)
        }
        // And all the way back, through every step in turn.
        for (let i = 0; i < ops.length; i++) log.undo()
        if (state() !== start) console.log(`START DIFF: ${lineDiff(start, state())}`)
        expect(state()).toBe(start)
    })

    test("a batch is one step; a failed op leaves the scene as it was, with no step", () => {
        const { log, body } = setUp()
        const before = state()
        const r = sceneOpStep(log, NODE, [
            { op: "add", type: "Effect", effect: "burst", name: "Hit" },
            { op: "set", object: "Hit", field: "position", value: [0, 1, 3] },
            { op: "key", object: "Hit", field: "shown", at: 30, value: true },
            { op: "set", object: body, field: "size", value: 2 },
        ])
        expect(r?.length).toBe(4)
        const applied = state()
        expect(log.canUndo).toBe(true)
        log.undo()
        expect(state()).toBe(before)
        expect(log.canUndo).toBe(false)
        log.redo()
        expect(state()).toBe(applied)
        // The third op names no object: nothing of the first two stays.
        const failed = sceneOpStep(log, NODE, [
            { op: "set", object: body, field: "position", value: [5, 0, 5] },
            { op: "add", type: "Light", light: "point", name: "Stray" },
            { op: "set", object: "Nobody", field: "size", value: 1 },
        ])
        expect(failed).toBe(null)
        expect(magerie.scene!.lastError().length > 0).toBe(true)
        expect(state()).toBe(applied)
        log.undo()
        expect(state()).toBe(before)
    })

    test("the time is not an edit: a scrub between apply and undo stays", () => {
        const { log, body } = setUp()
        sceneOpStep(log, NODE, { op: "set", object: body, field: "position", value: [2, 0, 0] })
        magerie.scene!.apply(scene(), { op: "time", at: 25 })
        log.undo()
        expect(Math.round((magerie.scene!.apply(scene(), { op: "time" })!.time ?? 0) * 30)).toBe(25)
    })
})
