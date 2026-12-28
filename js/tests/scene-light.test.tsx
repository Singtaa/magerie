// The scene's light (docs/design/3d-scene-model.md, 7, L1): a preset puts
// a sky behind the scene and lights it by a sun over the sky's and the
// ground's light; studio keeps the editor's light and the clear background.

import { describe, test, expect, afterEach, readTexture } from "./framework"

type P = [number, number, number]

const meshes: string[] = []
const scenes: string[] = []
const textures: string[] = []

function cleanup(): void {
    for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t)
    for (const s of scenes.splice(0)) magerie.scene!.release(s)
    for (const m of meshes.splice(0)) magerie.mesh!.release(m)
}

/** A white ball of radius 0.5 on the floor (its centre at y 0.5), wired into a new scene. */
function ballScene(): string {
    const id = magerie.mesh!.create()!
    meshes.push(id)
    if (!magerie.mesh!.apply(id, { op: "primitive", shape: "sphere", settings: { radius: 0.5 } })) throw new Error(magerie.mesh!.lastError())
    const snap = magerie.mesh!.snapshot(id)!
    meshes.push(snap)
    const scene = magerie.scene!.create()!
    scenes.push(scene)
    magerie.scene!.setWired(scene, [{ port: "in-object-1", name: "Ball", mesh: snap, albedos: [] }])
    magerie.scene!.apply(scene, { op: "set", object: "Ball", field: "position", value: [0, 0, 0] })
    return scene
}

const W = 120, H = 120
// Level with the ball's centre.
const camera = { yaw: 0, pitch: 0, distance: 3, target: [0, 0.5, 0] as P, fovY: 40 }

function render(scene: string): { at: (x: number, y: number) => [number, number, number, number] } {
    const r = magerie.scene!.render(scene, { width: W, height: H, supersample: 1, camera })
    if (!r) throw new Error(magerie.scene!.lastError())
    textures.push(r.textureId)
    const data = readTexture(r.textureId).data
    return { at: (x, y) => { const i = (y * W + x) * 4; return [data[i], data[i + 1], data[i + 2], data[i + 3]] } }
}

const sum = (c: number[]) => c[0] + c[1] + c[2]

describe("the scene's light", () => {
    afterEach(cleanup)

    test("studio: the editor's light, the background clear", () => {
        const scene = ballScene()
        const img = render(scene)
        expect(img.at(2, 2)[3]).toBe(0)
        expect(img.at(60, 60)[3]).toBe(255)
    })

    test("dusk: a sky behind, blue overhead and warm at the horizon; the ball lit warm on the sun's side, dark on the other", () => {
        const scene = ballScene()
        expect(magerie.scene!.apply(scene, { op: "set", object: "Scene", field: "preset", value: "dusk" })!.preset).toBe("dusk")
        // The sun low on the right (+x), from the camera's side a little.
        magerie.scene!.apply(scene, { op: "set", field: "sun.heading", value: 80 })
        const img = render(scene)
        // The sky fills the corners, opaque.
        const top = img.at(60, 1), horizon = img.at(2, 60)
        console.log(`top ${top}  horizon ${horizon}`)
        expect(top[3]).toBe(255)
        expect(horizon[3]).toBe(255)
        // Level with the eye it is warm; higher up it turns from the horizon's orange to the zenith's blue.
        expect(horizon[0] > horizon[2] + 80).toBe(true)
        expect(top[0] < horizon[0] - 50 && top[2] > horizon[2]).toBe(true)
        // The ball: its right (sun) side brighter and warmer than its left.
        const lit = img.at(60 + 22, 60), shade = img.at(60 - 22, 60)
        console.log(`lit ${lit}  shade ${shade}`)
        expect(sum(lit) > sum(shade) + 120).toBe(true)
        expect(lit[0] > lit[2]).toBe(true)
        // Night is darker than dusk, everywhere on the ball (a preset name in any case).
        magerie.scene!.apply(scene, { op: "set", field: "preset", value: "Night" as "night" })
        const night = render(scene)
        expect(sum(night.at(60 + 22, 60)) < sum(lit)).toBe(true)
        expect(sum(night.at(60, 1)) < sum(top)).toBe(true)
    })

    test("a sheet with a back sheet on the same vertices (two-sided cloth) draws as the sheet alone, not white or black", () => {
        // A 2 x 2 quad sheet facing the camera (+z), smooth; with "back" the
        // same quads wound the other way on the same vertices, so each
        // vertex's face normals sum to nothing. The back faces cull from the
        // front: the picture is the front sheet's.
        const sheet = (back: boolean): string => {
            const verts: P[] = []
            for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) verts.push([x * 0.5 - 0.5, y * 0.5, 0])
            const faces: number[][] = []
            for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) {
                const q = [y * 3 + x, y * 3 + x + 1, (y + 1) * 3 + x + 1, (y + 1) * 3 + x]
                faces.push(q)
                if (back) faces.push([...q].reverse())
            }
            const id = magerie.mesh!.create()!
            meshes.push(id)
            if (!magerie.mesh!.apply(id, { op: "build", verts, faces, smooth: true })) throw new Error(magerie.mesh!.lastError())
            const snap = magerie.mesh!.snapshot(id)!
            meshes.push(snap)
            const scene = magerie.scene!.create()!
            scenes.push(scene)
            magerie.scene!.setWired(scene, [{ port: "in-object-1", name: "Sheet", mesh: snap, albedos: [] }])
            magerie.scene!.apply(scene, { op: "set", object: "Sheet", field: "position", value: [0, 0, 0] })
            magerie.scene!.apply(scene, { op: "set", object: "Scene", field: "preset", value: "dusk" })
            // The sun in front of the sheet, a little to the side.
            magerie.scene!.apply(scene, { op: "set", object: "Scene", field: "sun.heading", value: 20 })
            return scene
        }
        const one = render(sheet(false)), two = render(sheet(true))
        const plain = one.at(60, 60)
        expect(plain[3]).toBe(255)
        // Lit, not clipped: the liveness of the comparison.
        expect(sum(plain) > 60 && sum(plain) < 700).toBe(true)
        const doubled = two.at(60, 60)
        for (let k = 0; k < 3; k++) expect(Math.abs(doubled[k] - plain[k]) <= 2).toBe(true)
    })

    test("light fields: a field after a preset keeps its name; bad ones say why and change nothing", () => {
        const scene = ballScene()
        magerie.scene!.apply(scene, { op: "set", field: "preset", value: "day" })
        magerie.scene!.apply(scene, { op: "set", field: "sun.strength", value: 2 })
        expect(magerie.scene!.dump(scene)!.split("\n")[1]).toBe("  light day: sun 135 deg, 50 deg high, 1 0.96 0.9 x 2")
        const before = magerie.scene!.dump(scene)
        expect(magerie.scene!.apply(scene, { op: "set", field: "preset", value: "noon" } as never)).toBe(null)
        expect(magerie.scene!.lastError()).toBe("preset: studio, day, dusk or night")
        expect(magerie.scene!.apply(scene, { op: "set", field: "sun.colour", value: 3 } as never)).toBe(null)
        expect(magerie.scene!.lastError()).toBe("sun.colour takes [r, g, b]")
        expect(magerie.scene!.apply(scene, { op: "set", object: "Ball", field: "preset", value: "dusk" } as never)).toBe(null)
        expect(magerie.scene!.dump(scene)).toBe(before)
    })
})
