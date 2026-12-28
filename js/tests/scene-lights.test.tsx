// Scene lights (docs/design/3d-scene-model.md, 7.1, L2): a light object is a
// point light, or a spot down its own -z; an effect can give off light too,
// a burst's flashing with it. They light the surfaces in scene.render, fall
// off to nothing at their reach, and save with the scene.

import { describe, test, expect, afterEach, readTexture } from "./framework"
import type { SceneOp } from "../src/magerie"

type P = [number, number, number]

const meshes: string[] = []
const scenes: string[] = []
const textures: string[] = []

function cleanup(): void {
    for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t)
    for (const s of scenes.splice(0)) magerie.scene!.release(s)
    for (const m of meshes.splice(0)) magerie.mesh!.release(m)
}

function apply(scene: string, op: SceneOp) {
    const r = magerie.scene!.apply(scene, op)
    if (!r) throw new Error(magerie.scene!.lastError())
    return r
}

/** A white floor 8 m across at y 0, wired into a new scene under the night preset (dark, so added light shows). */
function floorScene(preset: "night" | "studio" = "night"): string {
    const id = magerie.mesh!.create()!
    meshes.push(id)
    if (!magerie.mesh!.apply(id, { op: "primitive", shape: "plane", settings: { size: 8 } })) throw new Error(magerie.mesh!.lastError())
    const snap = magerie.mesh!.snapshot(id)!
    meshes.push(snap)
    const scene = magerie.scene!.create()!
    scenes.push(scene)
    magerie.scene!.setWired(scene, [{ port: "in-object-1", name: "Floor", mesh: snap, albedos: [] }])
    apply(scene, { op: "set", object: "Floor", field: "position", value: [0, 0, 0] })
    if (preset !== "studio") apply(scene, { op: "set", field: "preset", value: preset })
    return scene
}

const W = 120, H = 120
// Straight down on the floor from 10 m (3.6 m each side of the middle): x to the right.
const camera = { yaw: 0, pitch: 89.9, distance: 10, target: [0, 0, 0] as P, fovY: 40 }
/** Pixels per metre on the floor. */
const ppm = H / (2 * 10 * Math.tan((20 * Math.PI) / 180))

function render(scene: string) {
    const r = magerie.scene!.render(scene, { width: W, height: H, supersample: 1, camera })
    if (!r) throw new Error(magerie.scene!.lastError())
    textures.push(r.textureId)
    const data = readTexture(r.textureId).data
    const px = (x: number, y: number): [number, number, number] => { const i = (y * W + x) * 4; return [data[i], data[i + 1], data[i + 2]] }
    /** The floor `metres` right of the middle. */
    const right = (metres: number) => {
        const x = Math.round(W / 2 + metres * ppm)
        if (x < 0 || x >= W) throw new Error(`${metres} m is off the picture`)
        return px(x, H / 2)
    }
    return { px, right }
}

const sum = (c: number[]) => c[0] + c[1] + c[2]

describe("scene lights", () => {
    afterEach(cleanup)

    test("a point light lights the floor under it, warm, and nothing past its reach", () => {
        const scene = floorScene()
        const dark = render(scene)
        const made = apply(scene, { op: "add", type: "Light", light: { colour: [1, 0.6, 0.3], strength: 1.5, reach: 2 }, at: [0, 0.5, 0] })
        expect(made.name).toBe("Light")
        const row = magerie.scene!.objects(scene)!.find(o => o.id === made.object)!
        expect(row.kind).toBe("light")
        expect(row.light).toEqual({ kind: "point", colour: [1, 0.6, 0.3], strength: 1.5, reach: 2, cone: 35, softness: 0.3, flicker: 0, seed: 1 })
        const lit = render(scene)
        const under = lit.right(0), dUnder = dark.right(0)
        console.log(`under ${under} (dark ${dUnder}); 1 m ${lit.right(1)}; 2.5 m ${lit.right(2.5)} (dark ${dark.right(2.5)})`)
        expect(sum(under) > sum(dUnder) + 200).toBe(true)
        expect(under[0] > under[2] + 60).toBe(true)
        // Falling off: brighter under it than a metre off, which is still lit.
        expect(sum(under) > sum(lit.right(1)) + 40).toBe(true)
        expect(sum(lit.right(1)) > sum(dark.right(1)) + 20).toBe(true)
        // Past its reach (2 m from the light), nothing.
        expect(Math.abs(sum(lit.right(2.5)) - sum(dark.right(2.5))) <= 3).toBe(true)
        // Hidden, it gives no light.
        apply(scene, { op: "set", object: "Light", field: "shown", value: false })
        expect(Math.abs(sum(render(scene).right(0)) - sum(dUnder)) <= 3).toBe(true)
    })

    test("lights add to the editor's light too", () => {
        const scene = floorScene("studio")
        const before = render(scene).right(0)
        apply(scene, { op: "add", type: "Light", light: { colour: [0, 0, 1], strength: 2, reach: 3 }, at: [0, 0.5, 0] })
        const after = render(scene).right(0)
        console.log(`studio ${before} -> ${after}`)
        expect(after[2] >= Math.min(255, before[2] + 40)).toBe(true)
    })

    test("a spot lights a disc under it; off its cone, the floor stays dark where a point light would reach", () => {
        const scene = floorScene()
        const dark = render(scene)
        const made = apply(scene, { op: "add", type: "Light", light: { kind: "spot", colour: [1, 1, 1], strength: 6, reach: 5, cone: 20, softness: 0.2 }, at: [0, 2, 0] })
        expect(made.name).toBe("Spot")
        // Turned to shine down: its -z onto -y.
        apply(scene, { op: "set", object: "Spot", field: "turn", value: [-90, 0, 0] })
        const spot = render(scene)
        // Inside its cone (20 degrees at 2 m: 0.73 m), lit; at 1.4 m, as dark as before.
        console.log(`spot under ${spot.right(0)}; 1.4 m ${spot.right(1.4)} (dark ${dark.right(1.4)})`)
        expect(sum(spot.right(0)) > sum(dark.right(0)) + 200).toBe(true)
        expect(Math.abs(sum(spot.right(1.4)) - sum(dark.right(1.4))) <= 3).toBe(true)
        // The same light as a point light reaches 1.4 m.
        apply(scene, { op: "light", object: "Spot", light: { kind: "point" } })
        expect(sum(render(scene).right(1.4)) > sum(dark.right(1.4)) + 30).toBe(true)
    })

    test("an effect gives off its light: a fireball's steady, a burst's flash over in half a second", () => {
        const scene = floorScene()
        const dark = render(scene).right(1)
        apply(scene, { op: "add", type: "Effect", effect: { kind: "fireball", size: 0.2, light: 0 }, at: [0, 0.6, 0] })
        expect(Math.abs(sum(render(scene).right(1)) - sum(dark)) <= 3).toBe(true)
        apply(scene, { op: "effect", object: "Fireball", effect: { light: 3, lightReach: 3 } })
        const fire = render(scene).right(1)
        console.log(`fireball 1 m ${fire} (dark ${dark})`)
        expect(sum(fire) > sum(dark) + 60).toBe(true)
        expect(fire[0] > fire[2]).toBe(true)
        apply(scene, { op: "set", object: "Fireball", field: "shown", value: false })

        apply(scene, { op: "add", type: "Effect", effect: { kind: "burst", size: 0.3, light: 3, lightReach: 3 }, at: [0, 0.6, 0] })
        apply(scene, { op: "key", object: "Burst", field: "shown", at: 0, value: false })
        apply(scene, { op: "key", object: "Burst", field: "shown", at: 30, value: true })
        const at = (frame: number) => { apply(scene, { op: "time", at: frame }); return sum(render(scene).right(1)) }
        const before = at(29), flash = at(31), late = at(42), gone = at(47)
        console.log(`burst: before ${before}, flash ${flash}, late ${late}, gone ${gone} (dark ${sum(dark)})`)
        expect(Math.abs(before - sum(dark)) <= 3).toBe(true)
        expect(flash > sum(dark) + 150).toBe(true)
        expect(late < flash - 100).toBe(true)
        expect(Math.abs(gone - sum(dark)) <= 3).toBe(true)
    })

    test("the strongest eight light a draw; lights save, load and hash alike; a bad light changes nothing", () => {
        const scene = floorScene()
        const dark = render(scene).right(-3)
        // Eight bright lights far right, then a weak one far left: it is the ninth, and dropped.
        for (let i = 0; i < 8; i++) apply(scene, { op: "add", type: "Light", light: { strength: 5, reach: 1 }, at: [3, 0.5, -2 + i * 0.5] })
        const weak = apply(scene, { op: "add", type: "Light", light: { strength: 1, reach: 1.5 }, at: [-3, 0.5, 0] })
        expect(Math.abs(sum(render(scene).right(-3)) - sum(dark)) <= 3).toBe(true)
        // One bright one fewer: the weak one is among the eight, and lights its floor.
        apply(scene, { op: "set", object: "Light", field: "shown", value: false })
        expect(sum(render(scene).right(-3)) > sum(dark) + 30).toBe(true)

        // Saved and loaded in a scene of held objects only (a wired mesh is the node's: it is not saved).
        const held = magerie.scene!.create()!
        scenes.push(held)
        const spot = apply(held, { op: "add", type: "Light", light: { kind: "spot", strength: 1, reach: 1.5, cone: 30, flicker: 0.5, colour: [0.2, 0.4, 1] }, at: [1, 2, 0] })
        apply(held, { op: "add", type: "Effect", effect: { kind: "glow", light: 2, lightReach: 2.5 }, at: [0, 1, 0] })
        const hash = magerie.scene!.info(held)!.hash
        const copy = magerie.scene!.create()!
        scenes.push(copy)
        expect(magerie.scene!.load(copy, magerie.scene!.toBytes(held)!)).toBe(true)
        expect(magerie.scene!.info(copy)!.hash).toBe(hash)
        const rows = magerie.scene!.objects(copy)!
        expect(rows.find(o => o.id === spot.object)!.light).toEqual({ kind: "spot", colour: [0.2, 0.4, 1], strength: 1, reach: 1.5, cone: 30, softness: 0.3, flicker: 0.5, seed: 1 })
        expect(rows.find(o => o.name === "Glow")!.effect!.light).toBe(2)
        expect(rows.find(o => o.name === "Glow")!.effect!.lightReach).toBe(2.5)

        // A light's field out of range: refused, nothing changed.
        const before = magerie.scene!.info(scene)!.hash
        expect(magerie.scene!.apply(scene, { op: "light", object: weak.object!, light: { reach: 0 } })).toBe(null)
        expect(magerie.scene!.lastError()).toContain("reach")
        expect(magerie.scene!.apply(scene, { op: "light", object: weak.object!, light: { cone: 120 } })).toBe(null)
        expect(magerie.scene!.apply(scene, { op: "light", object: "Floor", light: { strength: 1 } })).toBe(null)
        expect(magerie.scene!.lastError()).toContain("not a light")
        expect(magerie.scene!.info(scene)!.hash).toBe(before)
        apply(scene, { op: "light", object: weak.object!, light: { kind: "spot" } })
        // The dump names them.
        const text = apply(scene, { op: "dump" }).text!
        expect(text).toContain("Light spot")
        expect(text).toContain("Light point")
    })
})
