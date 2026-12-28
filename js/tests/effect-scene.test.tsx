// An Effect node wired into a Scene (docs/design/effect-node.md 2): the
// node's Effect output goes into one of the Scene node's Objects inputs, as
// a Mesh node's does, and the effect plays in the scene at the scene's time,
// looping as the effect loops, its light joining the scene's lights. An edit
// in the Effect node reaches the scene; an unwire takes it away; the saved
// tables keep its place and port, never the effect (that is the node's).
// Through the real engine (NativePipelineEngine), as scene-wired.test does.

import { test, expect, describe, describeIf, afterEach, readTexture } from "./framework"
import { isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode, NodeResolver } from "../src/pipeline"
import { arePortTypesCompatible, wireTypeError, registerAllNodeTypeSchemas } from "../src/graph-model"
import type { Connection } from "../src/graph-model"
import { getNodeRegistry, wireRules } from "../src/nodes"
import { effectForNode, releaseAllEffects } from "../src/effect"
import { effectOpStep, createGraphNode } from "../src/node-graph"
import { releaseAllMeshes } from "../src/mesh"
import { peekSceneForNode, releaseAllScenes, sceneObjectPort } from "../src/scene"
import { createMockContext } from "./test-helpers"
import type { SceneOp } from "../src/magerie"
import { makeCastStandIn, CAST } from "./cast-stand-in"

function node(id: string, type: string): ExecutableNode {
    const def = getNodeRegistry().get(type)!
    return {
        // Labelled as a new node is: its type's name (unnamed).
        id, type, x: 0, y: 0, label: def.displayName,
        inputs: def.ports.inputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        params: { ...def.getDefaultParams() },
    } as unknown as ExecutableNode
}

// Wired as the board names ports: the node id in front.
const fxWire = (id: string, from: string, n: number): Connection => ({ id, fromNodeId: from, fromPortId: `${from}-out-effect`, toNodeId: "stage", toPortId: `stage-${sceneObjectPort(n)}` })
const meshWire = (id: string, from: string, n: number): Connection => ({ id, fromNodeId: from, fromPortId: `${from}-out-mesh`, toNodeId: "stage", toPortId: `stage-${sceneObjectPort(n)}` })

describe("the Effect node's output", () => {
    test("an Effect output; the type table keeps an effect to itself (JS and native)", () => {
        const outputs = getNodeRegistry().get("effect")!.ports.outputs
        expect(outputs.map(p => ({ id: p.id, name: p.name, type: p.type }))).toEqual([{ id: "out-effect", name: "Effect", type: "effect" }])
        // Into a mesh input only by the node's takesCharacter, below.
        expect(arePortTypesCompatible("effect", "mesh")).toBe(false)
        // Nothing else becomes an effect.
        expect(arePortTypesCompatible("mesh", "effect")).toBe(false)
        expect(arePortTypesCompatible("image", "effect")).toBe(false)
        const g = magerie.graph!.create()!
        expect([g.arePortTypesCompatible("effect", "mesh"), g.arePortTypesCompatible("mesh", "effect")]).toEqual([false, false])
        g.release()
    })

    // As a Character goes (port review B5): a Scene's Objects input takes an
    // effect by its takesCharacter; any other mesh input (Bake's) refuses it.
    const world = () => [
        createGraphNode({ type: "effect", id: "fx", x: 0, y: 0 }),
        createGraphNode({ type: "scene", id: "scene", x: 400, y: 0 }),
        createGraphNode({ type: "bake", id: "bake", x: 400, y: 300 }),
    ]
    const meshInput = (nodes: ReturnType<typeof world>, id: string) => nodes.find(n => n.id === id)!.inputs.find(p => p.type === "mesh")!.id

    test("the board's rule: a Scene's Objects input takes an effect; Bake refuses it", () => {
        const nodes = world()
        const into = (id: string) => wireTypeError(nodes, [], { fromNodeId: "fx", fromPortId: "fx-out-effect", toNodeId: id, toPortId: meshInput(nodes, id) }, wireRules)
        expect([into("scene"), into("bake")]).toEqual([null, "Bake can't take an effect"])
    })

    test("native canConnect (a script, an extension): the same rule", () => {
        const nodes = world()
        const g = magerie.graph!.create()!
        try {
            registerAllNodeTypeSchemas(g)
            for (const n of nodes) g.addNode({ id: n.id, type: n.type, x: n.x, y: n.y, params: {}, ports: { inputs: n.inputs, outputs: n.outputs } })
            const can = (id: string) => g.canConnect("fx", "fx-out-effect", id, meshInput(nodes, id)).ok
            expect([can("scene"), can("bake")]).toEqual([true, false])
        } finally {
            g.release()
        }
    })
})

describeIf(isGPUAvailable() && magerie.scene !== undefined && magerie.effect !== undefined, "an Effect node wired into a Scene plays in it (GPU)", () => {
    let engine: NativePipelineEngine | null = null
    const textures: string[] = []

    afterEach(() => {
        engine?.dispose()
        engine = null
        for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t)
        releaseAllScenes()
        releaseAllEffects()
        releaseAllMeshes()
    })

    function setup(nodes: ExecutableNode[], connections: Connection[]): NativePipelineEngine {
        const registry = getNodeRegistry()
        const resolver: NodeResolver = { getDefinition: type => registry.get(type) }
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver)
        engine.setGraph(nodes, connections)
        return engine
    }

    const scene = () => peekSceneForNode("stage")!

    /** The Effect node "fx" with a preset. */
    function fireball(nodeId = "fx", preset = "Fireball"): void {
        expect(effectForNode(nodeId)).toBeDefined()
        expect(effectOpStep(null, nodeId, { op: "preset", name: preset })).not.toBeNull()
    }

    /** Under the night sky, so what the effect adds shows. */
    function night(): void {
        expect(magerie.scene!.apply(scene(), { op: "set", field: "preset", value: "night" })).not.toBeNull()
    }

    /** The scene's time, `t` seconds (the op takes frames, 30 a second). */
    function at(t: number): void {
        const r = magerie.scene!.apply(scene(), { op: "time", at: Math.round(t * 30) }) as { time?: number } | null
        expect(r?.time).toBeCloseTo(t, 4)
    }

    const W = 96, H = 72
    /** The stage at its time, from the front, framed on `target`. */
    function shot(target: [number, number, number] = [0, 1, 0], distance = 2.5) {
        const r = magerie.scene!.render(scene(), { width: W, height: H, supersample: 1, camera: { yaw: 0, pitch: 0, distance, target, fovY: 40 } })
        if (!r) throw new Error(magerie.scene!.lastError())
        textures.push(r.textureId)
        const data = readTexture(r.textureId)!.data
        let sum = 0, r0 = 0, b0 = 0
        for (let i = 0; i < W * H; i++) {
            sum += data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]
            r0 += data[i * 4]
            b0 += data[i * 4 + 2]
        }
        return { sum, r: r0, b: b0, data }
    }

    /** Summed RGB where `a` is brighter than `b`. */
    function added(a: { data: Uint8Array | number[] }, b: { data: Uint8Array | number[] }): number {
        const [r, g, bl] = addedRGB(a, b)
        return r + g + bl
    }

    /** What `a` adds over `b`, a channel at a time. */
    function addedRGB(a: { data: Uint8Array | number[] }, b: { data: Uint8Array | number[] }): [number, number, number] {
        const s: [number, number, number] = [0, 0, 0]
        for (let i = 0; i < W * H; i++) for (let k = 0; k < 3; k++) s[k] += Math.max(0, a.data[i * 4 + k] - b.data[i * 4 + k])
        return s
    }

    /** Hides or shows the stage's one effect object. */
    function showEffect(shown: boolean): void {
        const fx = magerie.scene!.objects(scene())!.find(r => r.kind === "effect")!
        expect(magerie.scene!.apply(scene(), { op: "set", object: fx.id, field: "shown", value: shown })).not.toBeNull()
    }

    test("a wire stands an effect object at the port; it draws the effect at the scene's time, looping; an unwire takes it away", async () => {
        fireball()
        // Its light wavers on the scene's clock, not the loop's: steady here,
        // so one loop on is the same picture.
        expect(effectOpStep(null, "fx", { op: "set", field: "light.flicker", value: 0 })).not.toBeNull()
        const e = setup([node("fx", "effect"), node("stage", "scene")], [fxWire("w1", "fx", 1)])
        await e.execute()
        night()
        const rows = magerie.scene!.objects(scene())!
        expect(rows.length).toBe(1)
        expect(rows[0].kind).toBe("effect")
        expect(rows[0].effect?.kind).toBe("wired")
        // Named for its effect, as the node shows it.
        expect(rows[0].name).toBe("Fireball")
        // It stands a metre up, where a cast would hold it.
        expect(rows[0].world[1]).toBeCloseTo(1, 4)
        const object = rows[0].id

        at(0.6)
        const lit = shot()
        magerie.scene!.apply(scene(), { op: "set", object, field: "shown", value: false })
        const empty = shot()
        magerie.scene!.apply(scene(), { op: "set", object, field: "shown", value: true })
        expect(added(lit, empty)).toBeGreaterThan(8000)

        // It plays on through its loop's seam (the Fireball is 1.2 s): at
        // the seam, as much fire as a frame before, not a fresh start.
        at(1.2 - 1 / 30)
        const before = added(shot(), empty)
        at(1.2)
        const seam = added(shot(), empty)
        expect(seam, "the fire at the seam").toBeGreaterThan(before * 0.8)
        // A loop on, about as bright (each loop's particles are its own).
        at(0.6 + 1.2)
        const again = added(shot(), empty)
        expect(again).toBeGreaterThan(added(lit, empty) * 0.7)
        expect(again).toBeLessThan(added(lit, empty) * 1.4)

        e.setGraph([node("fx", "effect"), node("stage", "scene")], [])
        await e.execute()
        expect(magerie.scene!.objects(scene())!.length).toBe(0)
    })

    test("a looping effect has always been playing: at the scene's time 0 it shows its loop, not a cold start; the scene's bounds hold it", async () => {
        fireball()
        expect(effectOpStep(null, "fx", { op: "set", field: "light.strength", value: 0 })).not.toBeNull()
        const e = setup([node("fx", "effect"), node("stage", "scene")], [fxWire("w1", "fx", 1)])
        await e.execute()
        night()
        const fx = magerie.scene!.objects(scene())!.find(r => r.kind === "effect")!
        // Only an effect in the scene: framing finds it (a metre's box where it stands).
        const box = magerie.scene!.bounds(scene())
        expect(box, "the scene's bounds with only an effect").not.toBeNull()
        for (let k = 0; k < 3; k++) {
            expect(box!.min[k]).toBeLessThan(fx.world[k])
            expect(box!.max[k]).toBeGreaterThan(fx.world[k])
        }
        expect(magerie.scene!.bounds(scene(), fx.id)).not.toBeNull()
        // A render with no camera (the Scene node's body before anyone
        // turned it) frames those bounds: the fire is in the picture.
        at(0.6)
        const own = magerie.scene!.render(scene(), { width: W, height: H, supersample: 1 })
        if (!own) throw new Error(magerie.scene!.lastError())
        textures.push(own.textureId)
        const framed = { data: readTexture(own.textureId)!.data }
        showEffect(false)
        const bare = magerie.scene!.render(scene(), { width: W, height: H, supersample: 1, camera: own.camera })
        if (!bare) throw new Error(magerie.scene!.lastError())
        textures.push(bare.textureId)
        showEffect(true)
        expect(added(framed, { data: readTexture(bare.textureId)!.data }), "the fire, framed with no camera given").toBeGreaterThan(8000)
        const lit = shot()
        showEffect(false)
        const empty = shot()
        showEffect(true)
        at(0)
        // A wire and nothing keyed: the scene's time stays 0, and the fire shows there.
        expect(added(shot(), empty), "the fire at the scene's time 0").toBeGreaterThan(added(lit, empty) * 0.6)
        // Turned off, it plays once: at 0 it has only begun.
        expect(effectOpStep(null, "fx", { op: "set", field: "loop", value: false })).not.toBeNull()
        e.invalidateNodeOutput("fx")
        await e.execute()
        at(0)
        expect(added(shot(), empty), "a one-shot at 0").toBeLessThan(added(lit, empty) * 0.3)
    })

    test("a hot core reads by its gradient: white-yellow in the middle, orange out to a soft edge, with no flat clamped disc", async () => {
        fireball()
        expect(effectOpStep(null, "fx", { op: "set", field: "light.strength", value: 0 })).not.toBeNull()
        const e = setup([node("fx", "effect"), node("stage", "scene")], [fxWire("w1", "fx", 1)])
        await e.execute()
        night()
        at(0.6)
        const fx = magerie.scene!.objects(scene())!.find(r => r.kind === "effect")!
        const lit = shot([fx.world[0], fx.world[1], fx.world[2]], 1.6)
        showEffect(false)
        const empty = shot([fx.world[0], fx.world[1], fx.world[2]], 1.6)
        showEffect(true)
        // The fire's pixels, and how many of them are flat white.
        let fire = 0, flat = 0, peak = -1, peakAt = 0
        for (let i = 0; i < W * H; i++) {
            let a = 0
            for (let k = 0; k < 3; k++) a += Math.max(0, lit.data[i * 4 + k] - empty.data[i * 4 + k])
            if (a < 60) continue
            fire++
            if (Math.min(lit.data[i * 4], lit.data[i * 4 + 1], lit.data[i * 4 + 2]) >= 250) flat++
            const s = lit.data[i * 4] + lit.data[i * 4 + 1] + lit.data[i * 4 + 2]
            if (s > peak) { peak = s; peakAt = i }
        }
        // Out from the hottest pixel along its row: its green against its red.
        const px = peakAt % W, py = Math.floor(peakAt / W)
        const warmth = (x: number) => {
            const i = (py * W + Math.max(0, Math.min(W - 1, x))) * 4
            return lit.data[i + 1] / Math.max(1, lit.data[i])
        }
        let edge = px
        while (edge < W - 1 && lit.data[(py * W + edge) * 4] > 0.55 * lit.data[peakAt * 4]) edge++
        console.log(`[glow] fire ${fire} flat ${flat} peak ${peak} centre g/r ${warmth(px).toFixed(2)} out g/r ${warmth(edge).toFixed(2)} at ${edge - px} px`)
        expect(fire, "the fire's pixels").toBeGreaterThan(200)
        expect(flat / fire, "the share of the fire that is flat white").toBeLessThan(0.1)
        expect(warmth(px), "white-yellow in the middle").toBeGreaterThan(0.8)
        expect(warmth(edge), "orange further out").toBeLessThan(warmth(px) - 0.15)
    })

    test("stretched, a flying effect draws streaks along its way: wider than tall, as round ones are not", async () => {
        fireball()
        expect(effectOpStep(null, "fx", { op: "set", field: "light.strength", value: 0 })).not.toBeNull()
        const e = setup([node("fx", "effect"), node("stage", "scene")], [fxWire("w1", "fx", 1)])
        await e.execute()
        night()
        const fx = magerie.scene!.objects(scene())!.find(r => r.kind === "effect")!
        // Left to right, 4 m a second, a metre up; only the Core, a Local part
        // carried at the effect's speed.
        expect(magerie.scene!.apply(scene(), { op: "key", object: fx.id, field: "position", at: 0, value: [-2, 1, 0] })).not.toBeNull()
        expect(magerie.scene!.apply(scene(), { op: "key", object: fx.id, field: "position", at: 30, value: [2, 1, 0] })).not.toBeNull()
        for (const part of ["Halo", "Flame", "Embers", "Smoke"]) expect(effectOpStep(null, "fx", { op: "set", part, field: "rate", value: 0 })).not.toBeNull()
        const extent = () => {
            e.invalidateNodeOutput("fx")
            return e.execute().then(() => {
                at(0.5)
                const lit = shot([0, 1, 0], 4)
                showEffect(false)
                const empty = shot([0, 1, 0], 4)
                showEffect(true)
                let x0 = W, x1 = -1, y0 = H, y1 = -1
                for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
                    const i = (y * W + x) * 4
                    let a = 0
                    for (let k = 0; k < 3; k++) a += Math.max(0, lit.data[i + k] - empty.data[i + k])
                    if (a < 90) continue
                    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
                }
                return { w: x1 - x0 + 1, h: y1 - y0 + 1 }
            })
        }
        expect(effectOpStep(null, "fx", { op: "set", part: "Core", field: "stretch", value: 0 })).not.toBeNull()
        const round = await extent()
        expect(effectOpStep(null, "fx", { op: "set", part: "Core", field: "stretch", value: 0.15 })).not.toBeNull()
        const long = await extent()
        console.log(`[stretch] round ${round.w}x${round.h} long ${long.w}x${long.h}`)
        expect(round.w / round.h, "round: about as wide as tall").toBeLessThan(1.4)
        expect(long.w / long.h, "stretched: long along its way").toBeGreaterThan(round.w / round.h * 1.6)
        expect(long.h, "as tall as before").toBeLessThan(round.h * 1.25)
    })

    test("keyed to fly, it leaves its flame behind it (World particles stay where they were born)", async () => {
        fireball()
        expect(effectOpStep(null, "fx", { op: "set", field: "light.strength", value: 0 })).not.toBeNull()
        const e = setup([node("fx", "effect"), node("stage", "scene")], [fxWire("w1", "fx", 1)])
        await e.execute()
        night()
        const fx = magerie.scene!.objects(scene())!.find(r => r.kind === "effect")!
        // Left to right, 4 m in a second (30 frames), a metre up.
        expect(magerie.scene!.apply(scene(), { op: "key", object: fx.id, field: "position", at: 0, value: [-2, 1, 0] })).not.toBeNull()
        expect(magerie.scene!.apply(scene(), { op: "key", object: fx.id, field: "position", at: 30, value: [2, 1, 0] })).not.toBeNull()
        at(0.9)
        const distance = 8
        const flying = shot([0, 1, 0], distance)
        showEffect(false)
        const empty = shot([0, 1, 0], distance)
        showEffect(true)
        // Where the light is across the picture, in metres along x.
        const halfWidth = Math.tan(20 * Math.PI / 180) * distance * W / H
        let sum = 0, moment = 0
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4
            let a = 0
            for (let k = 0; k < 3; k++) a += Math.max(0, flying.data[i + k] - empty.data[i + k])
            sum += a
            moment += a * ((x + 0.5) / W * 2 - 1) * halfWidth
        }
        expect(sum).toBeGreaterThan(1000)
        // The head is at x = 1.6; the flame born on the way lags behind it.
        expect(moment / sum, "the light's middle, metres along x").toBeLessThan(1.6 - 0.25)
    })

    test("an edit in the Effect node reaches the scene: a blue fireball draws blue", async () => {
        fireball()
        // The sprites alone: no light on the ground.
        expect(effectOpStep(null, "fx", { op: "set", field: "light.strength", value: 0 })).not.toBeNull()
        const e = setup([node("fx", "effect"), node("stage", "scene")], [fxWire("w1", "fx", 1)])
        await e.execute()
        night()
        at(0.6)
        const warm = shot()
        showEffect(false)
        const empty = shot()
        showEffect(true)
        const [wr, , wb] = addedRGB(warm, empty)
        expect(wr).toBeGreaterThan(wb * 1.5)
        const blue = [[0, 0.3, 0.5, 1, 1], [1, 0.1, 0.2, 1, 0]]
        // A particle's colour is its start colour times its life's ramp.
        for (const part of ["Core", "Flame", "Embers", "Smoke", "Halo"]) {
            expect(effectOpStep(null, "fx", { op: "set", part, field: "start.colour", value: [1, 1, 1, 1] })).not.toBeNull()
            expect(effectOpStep(null, "fx", { op: "set", part, field: "life.colour", value: blue })).not.toBeNull()
        }
        // What useGraphPipelineSync does on an effect's new revision.
        e.invalidateNodeOutput("fx")
        await e.execute()
        const [cr, , cb] = addedRGB(shot(), empty)
        expect(cb).toBeGreaterThan(cr * 1.5)
    })

    test("its light joins the scene's lights: a cube beside it is lit by it", async () => {
        fireball()
        const e = setup([node("cube", "mesh"), node("fx", "effect"), node("stage", "scene")], [meshWire("w1", "cube", 1), fxWire("w2", "fx", 2)])
        await e.execute()
        night()
        // In front of the cube's face, half a metre out.
        const fx = magerie.scene!.objects(scene())!.find(r => r.kind === "effect")!
        expect(magerie.scene!.apply(scene(), { op: "set", object: fx.id, field: "position", value: [0, 0.5, 1] })).not.toBeNull()
        at(0.6)
        const lit = shot([0, 0.5, 0], 4)
        expect(effectOpStep(null, "fx", { op: "set", field: "light.strength", value: 0 })).not.toBeNull()
        e.invalidateNodeOutput("fx")
        await e.execute()
        const dark = shot([0, 0.5, 0], 4)
        // Only the light changed: the sprites are the same.
        expect(added(lit, dark)).toBeGreaterThan(50000)
    })

    test("the saved tables keep a wired effect's place and port, not the effect; wired again it plays where it stood", async () => {
        fireball()
        const e = setup([node("fx", "effect"), node("stage", "scene")], [fxWire("w1", "fx", 1)])
        await e.execute()
        const object = magerie.scene!.objects(scene())![0].id
        expect(magerie.scene!.apply(scene(), { op: "set", object, field: "position", value: [2, 1.5, -1] })).not.toBeNull()
        const bytes = magerie.scene!.toBytes(scene())!
        const again = magerie.scene!.create()!
        expect(magerie.scene!.load(again, bytes)).toBe(true)
        const back = magerie.scene!.objects(again)!
        expect(back.length).toBe(1)
        expect(back[0].effect?.kind).toBe("wired")
        expect(magerie.scene!.setWired(again, [{ port: "in-object-1", name: "Object 1", effect: effectForNode("fx")! }])).toBe(true)
        const rows = magerie.scene!.objects(again)!
        expect(rows.length).toBe(1)
        expect(rows[0].world).toEqual([2, 1.5, -1])
        magerie.scene!.release(again)
    })

    test("Fire: held until its fire time, it plays once from there and is gone; cleared, it loops again; the time is saved", async () => {
        fireball()
        expect(effectOpStep(null, "fx", { op: "set", field: "light.flicker", value: 0 })).not.toBeNull()
        const e = setup([node("fx", "effect"), node("stage", "scene")], [fxWire("w1", "fx", 1)])
        await e.execute()
        night()
        const object = magerie.scene!.objects(scene())![0].id
        at(0.3)
        const looping = shot()
        showEffect(false)
        const empty = shot()
        showEffect(true)
        expect(added(looping, empty), "unfired, it loops from the scene's start").toBeGreaterThan(8000)
        // Fired at frame 18 (0.6 s).
        expect(magerie.scene!.apply(scene(), { op: "fire", object, at: 18 })).not.toBeNull()
        expect(magerie.scene!.objects(scene())![0].fire).toBeCloseTo(0.6, 6)
        at(0.3)
        expect(added(shot(), empty), "held before its fire time").toBeLessThan(300)
        expect((magerie.scene!.sprites(scene()) ?? []).length).toBe(0)
        at(0.9)
        expect(added(shot(), empty), "playing from it").toBeGreaterThan(8000)
        expect((magerie.scene!.sprites(scene()) ?? []).length).toBeGreaterThan(0)
        // Once: the Fireball is 1.2 s; well past it, nothing is left.
        at(4)
        expect(added(shot(), empty), "once, then gone").toBeLessThan(300)
        // Saved and loaded, the fire time stays.
        const again = magerie.scene!.create()!
        expect(magerie.scene!.load(again, magerie.scene!.toBytes(scene())!)).toBe(true)
        expect(magerie.scene!.objects(again)![0].fire).toBeCloseTo(0.6, 6)
        magerie.scene!.release(again)
        // Cleared, it loops again: at 4 s it plays.
        expect(magerie.scene!.apply(scene(), { op: "fire", object, at: null })).not.toBeNull()
        expect(magerie.scene!.objects(scene())![0].fire).toBeUndefined()
        at(4)
        expect(added(shot(), empty)).toBeGreaterThan(8000)
        // Only an effect fires.
        const lamp = magerie.scene!.apply(scene(), { op: "add", type: "Light", light: "point", name: "Lamp" })!.object!
        expect(magerie.scene!.apply(scene(), { op: "fire", object: lamp, at: 3 })).toBeNull()
        expect(magerie.scene!.lastError()).toContain("Lamp")
    })

    test("Fire lets go of the hand: before its time the effect follows the hand; from it, it keeps the hand's place and flies on its own keys", async () => {
        fireball()
        const e = setup([node("fx", "effect"), node("stage", "scene")], [fxWire("w1", "fx", 1)])
        await e.execute()
        const body = magerie.mesh!.create()!
        makeCastStandIn(body)
        const snap = magerie.mesh!.snapshot(body)!
        expect(magerie.scene!.setWired(scene(), [
            { port: "in-object-1", name: "Fireball", effect: effectForNode("fx")! },
            { port: "in-object-2", name: "Caster", mesh: snap, albedos: [] },
        ])).toBe(true)
        const find = (name: string) => magerie.scene!.objects(scene())!.find(r => r.name === name)!
        const fx = find("Fireball").id, caster = find("Caster").id
        const apply = (op: SceneOp) => expect(magerie.scene!.apply(scene(), op), magerie.scene!.lastError()).not.toBeNull()
        apply({ op: "parent", object: fx, hangsFrom: caster, joint: "hand.L" })
        apply({ op: "set", object: fx, field: "position", value: [0, 0, 0] })
        // A probe on the hand that never fires: where the hand is.
        const probe = magerie.scene!.apply(scene(), { op: "add", type: "Effect", effect: "glow", name: "Probe" })!.object!
        apply({ op: "parent", object: probe, hangsFrom: caster, joint: "hand.L" })
        apply({ op: "set", object: probe, field: "position", value: [0, 0, 0] })
        apply({ op: "play", object: caster, clip: CAST.name, at: 0 })
        apply({ op: "fire", object: fx, at: 12 })
        const world = (id: number, t: number) => { at(t); return magerie.scene!.objects(scene())!.find(r => r.id === id)!.world }
        const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
        // Before: on the hand as it moves.
        expect(dist(world(fx, 0.2), world(probe, 0.2))).toBeLessThan(1e-4)
        expect(dist(world(fx, 0.1), world(fx, 0.3)), "the hand carries it").toBeGreaterThan(0.005)
        // From its fire time: where the hand was then, while the hand moves on.
        const released = world(fx, 0.4)
        expect(dist(world(fx, 0.7), released)).toBeLessThan(1e-4)
        expect(dist(world(probe, 0.7), world(probe, 0.4)), "the hand moved on").toBeGreaterThan(0.005)
        // Its own keys from there: a metre along the hand's frame at the fire time.
        apply({ op: "key", object: fx, field: "position", at: 12, value: [0, 0, 0] })
        apply({ op: "key", object: fx, field: "position", at: 42, value: [0, 0, 1] })
        expect(dist(world(fx, 0.4), released)).toBeLessThan(1e-4)
        expect(dist(world(fx, 1.4), released), "it flies a metre on its keys").toBeCloseTo(1, 3)
        magerie.mesh!.release(snap)
        magerie.mesh!.release(body)
    })

    test("a key where it already stands is still an edit: its flame takes the new path at once, as a scrub away and back draws it", async () => {
        fireball()
        const e = setup([node("fx", "effect"), node("stage", "scene")], [fxWire("w1", "fx", 1)])
        await e.execute()
        const fx = magerie.scene!.objects(scene())!.find(r => r.kind === "effect")!.id
        const apply = (op: SceneOp) => expect(magerie.scene!.apply(scene(), op), magerie.scene!.lastError()).not.toBeNull()
        apply({ op: "key", object: fx, field: "position", at: 0, value: [0, 1, 0] })
        at(1)
        // Moved by hand at the playhead, then keyed there (the key mark:
        // its value where it stands), the time never moving.
        const meanX = () => {
            const s = magerie.scene!.sprites(scene())!
            expect(s.length).toBeGreaterThan(0)
            return s.reduce((n, p) => n + p.at[0], 0) / s.length
        }
        apply({ op: "set", object: fx, field: "position", value: [2, 1, 0] })
        // Drawn between (the view draws every change): on its one key still.
        expect(meanX()).toBeLessThan(0.5)
        apply({ op: "key", object: fx, field: "position", at: 30 })
        const now = meanX()
        at(0.5)
        at(1)
        expect(now, "the flame without a scrub, as with one").toBeCloseTo(meanX(), 3)
        expect(now, "it flew toward its new key").toBeGreaterThan(0.5)
    })

    test("the scene op refuses to make a wired effect by hand: it comes by wire", () => {
        const s = magerie.scene!.create()!
        expect(magerie.scene!.apply(s, { op: "add", kind: "effect", name: "x", effect: { kind: "wired" } } as never)).toBeNull()
        magerie.scene!.release(s)
    })

})

describe("an Effect where a Mesh node's mesh is wanted", () => {
    test("on Bake's Mesh input: each map says so, nothing baked", async () => {
        const def = getNodeRegistry().get("bake")!
        const ctx = createMockContext({ nodeId: "bake-e", getInput: (() => ({ type: "effect", handle: "effect_1", revision: 1 })) as never })
        const outs = await def.execute(def.getDefaultParams() as never, ctx)
        expect(outs.length).toBe(7)
        for (const o of outs) expect(o.output).toEqual({ type: "error", message: "Bake takes a Mesh node, not an Effect. Wire a Mesh node here." })
    })
})
