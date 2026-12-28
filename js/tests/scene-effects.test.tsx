// Scene effects (docs/design/3d-scene-model.md, S4): an effect object is
// glow sprites made at the scene's time. A fireball glows where it is and
// leaves a trail along its keyed path, wide at the head and tapering; a burst
// flashes from when it turns shown, its core gone fast and slow embers after;
// effects save with the scene.

import { describe, test, expect, afterEach, readTexture } from "./framework"
import type { SceneOp } from "../src/magerie"

type P = [number, number, number]

const scenes: string[] = []
const textures: string[] = []

function cleanup(): void {
    for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t)
    for (const s of scenes.splice(0)) magerie.scene!.release(s)
}

/** An empty scene under the dusk sky (opaque, so added light shows). */
function duskScene(): string {
    const scene = magerie.scene!.create()!
    scenes.push(scene)
    apply(scene, { op: "set", field: "preset", value: "dusk" })
    return scene
}

function apply(scene: string, op: SceneOp) {
    const r = magerie.scene!.apply(scene, op)
    if (!r) throw new Error(magerie.scene!.lastError())
    return r
}

const W = 160, H = 120
// Level, looking along -z at the origin from 4 m: x to the right, y up.
const camera = { yaw: 0, pitch: 0, distance: 4, target: [0, 0, 0] as P, fovY: 40 }

function render(scene: string) {
    const r = magerie.scene!.render(scene, { width: W, height: H, supersample: 1, camera })
    if (!r) throw new Error(magerie.scene!.lastError())
    textures.push(r.textureId)
    const data = readTexture(r.textureId).data
    const at = (x: number, y: number) => { const i = (y * W + x) * 4; return data[i] + data[i + 1] + data[i + 2] }
    return { at, data }
}

type Shot = ReturnType<typeof render>

/** Light added over `empty` (the same view with no effect) in columns x0 to x1: summed RGB above it. */
function added(img: Shot, empty: Shot, x0 = 0, x1 = W): number {
    let sum = 0
    for (let y = 0; y < H; y++) for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) sum += Math.max(0, img.at(x, y) - empty.at(x, y))
    return sum
}

/** Pixels lit over `empty` by more than `by` (summed RGB). */
function lit(img: Shot, empty: Shot, by: number): number {
    let n = 0
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (img.at(x, y) - empty.at(x, y) > by) n++
    return n
}

/** Pixels per metre at the target's distance. */
const ppm = H / (2 * 4 * Math.tan((20 * Math.PI) / 180))

describe("scene effects", () => {
    afterEach(cleanup)

    test("a fireball glows where it is, hot in the middle; hidden, the sky is back", () => {
        const scene = duskScene()
        const sky = render(scene).at(80, 60)
        const made = apply(scene, { op: "add", type: "Effect", effect: "fireball", at: [0, 0, 0] })
        expect(made.name).toBe("Fireball")
        const row = magerie.scene!.objects(scene)!.find(o => o.id === made.object)!
        expect(row.kind).toBe("effect")
        expect(row.effect!.kind).toBe("fireball")
        const img = render(scene)
        console.log(`sky ${sky}  centre ${img.at(80, 60)}  rim ${img.at(80 + Math.round(0.4 * ppm), 60)}`)
        // r + g + b over the sky's: the glow keeps its colour as it
        // brightens, so a warm core stays orange rather than white.
        expect(img.at(80, 60) > sky + 120).toBe(true)
        expect(img.at(80, 60) > img.at(80 + Math.round(0.4 * ppm), 60) + 120).toBe(true)
        // Light only adds: no channel anywhere darker than the sky behind it.
        const bare = render(duskScene())
        let darker = 0
        for (let i = 0; i < W * H * 4; i++) if (i % 4 !== 3 && img.data[i] < bare.data[i] - 2) darker++
        expect(darker, "channels the glow made darker than the sky").toBe(0)
        // Far outside its halo, the sky as it was.
        expect(Math.abs(img.at(5, 60) - render(scene).at(5, 60))).toBe(0)
        apply(scene, { op: "set", object: "Fireball", field: "shown", value: false })
        expect(render(scene).at(80, 60)).toBe(sky)
    })

    test("a moving fireball leaves a trail behind it, not ahead", () => {
        const scene = duskScene()
        apply(scene, { op: "add", type: "Effect", effect: { kind: "fireball", size: 0.25, trail: 0.3 } })
        // Left to right, 2 m in a second (frames at 30).
        apply(scene, { op: "key", object: "Fireball", field: "position", at: 0, value: [-1, 0, 0] })
        apply(scene, { op: "key", object: "Fireball", field: "position", at: 30, value: [1, 0, 0] })
        apply(scene, { op: "time", at: 15 })
        expect(magerie.scene!.objects(scene)![0].world).toEqual([0, 0, 0])
        const empty = render(duskScene())
        const img = render(scene)
        // Behind: 0.25 to 0.7 m back; ahead the same span forward (the head's glow is alike both sides).
        const near = Math.round(0.25 * ppm), far = Math.round(0.7 * ppm)
        const behind = added(img, empty, 80 - far, 80 - near), ahead = added(img, empty, 80 + near + 1, 80 + far + 1)
        console.log(`trail: added behind ${behind}  ahead ${ahead}`)
        expect(behind > 3 * ahead + 5000).toBe(true)
        // Standing still, no trail: both sides alike.
        apply(scene, { op: "time", at: 40 })
        apply(scene, { op: "time", at: 45 })
        const still = render(scene)
        const l = still.at(80 + Math.round(1 * ppm) - Math.round(0.4 * ppm), 60), r = still.at(80 + Math.round(1 * ppm) + Math.round(0.4 * ppm), 60)
        expect(Math.abs(l - r) < 30).toBe(true)
    })

    test("a burst blooms from when it turns shown, its core gone fast, slow embers after, all gone by 1.3 s", () => {
        const scene = duskScene()
        const empty = render(scene)
        const sky = empty.at(80, 60)
        apply(scene, { op: "add", type: "Effect", effect: "burst" })
        apply(scene, { op: "mark", name: "hit", at: 30 })
        apply(scene, { op: "key", object: "Burst", field: "shown", at: 0, value: false })
        apply(scene, { op: "key", object: "Burst", field: "shown", at: "hit", value: true })
        const shot = (frame: number) => { apply(scene, { op: "time", at: frame }); return render(scene) }
        const before = shot(29).at(80, 60), flash = shot(31).at(80, 60)
        // A quarter second on: the core has dropped; embers still burn, off the middle.
        const after = shot(38)
        // At 0.8 s the core's flash and the sparks are long gone: what is lit is the embers (a pixel or two each here).
        const embers = lit(shot(54), empty, 10)
        const gone = lit(shot(70), empty, 0)
        console.log(`burst: before ${before}  flash ${flash}  0.27 s ${after.at(80, 60)}  embers at 0.8 s ${embers} px  at 1.33 s ${gone} px  sky ${sky}`)
        expect(before).toBe(sky)
        expect(flash > sky + 150).toBe(true)
        expect(after.at(80, 60) < sky + (flash - sky) / 4).toBe(true)
        expect(embers).toBeGreaterThan(20)
        expect(gone).toBe(0)
    })

    test("effects save and load with the scene; the dump names them", () => {
        const scene = duskScene()
        apply(scene, { op: "add", type: "Effect", effect: { kind: "glow", size: 0.5, core: [1, 1, 0.5], edge: [0.2, 0.5, 1, 0.5], seed: 7 }, at: [1, 2, 3] })
        apply(scene, { op: "add", type: "Effect", effect: "glow" })
        apply(scene, { op: "effect", object: "Glow 2", effect: { kind: "burst", size: 1.5 } })
        const objects = magerie.scene!.objects(scene)!
        expect(objects.map(o => o.name)).toEqual(["Glow", "Glow 2"])
        expect(objects[0].effect).toEqual({ kind: "glow", size: 0.5, core: [1, 1, 0.5, 1], edge: [0.2, 0.5, 1, 0.5], trail: 0.12, seed: 7, light: 0, lightReach: 4 })
        expect(objects[1].effect!.kind).toBe("burst")
        const dump = magerie.scene!.dump(scene)!
        expect(dump.includes("#1 Glow  Effect glow  at 1 2 3")).toBe(true)
        expect(dump.includes("#2 Glow 2  Effect burst  at 0 0 0")).toBe(true)
        const copy = magerie.scene!.create()!
        scenes.push(copy)
        expect(magerie.scene!.load(copy, magerie.scene!.toBytes(scene)!)).toBe(true)
        expect(magerie.scene!.objects(copy)!.map(o => o.effect)).toEqual(objects.map(o => o.effect))
        expect(magerie.scene!.info(copy)!.hash).toBe(magerie.scene!.info(scene)!.hash)
        // A bad effect says why and changes nothing.
        expect(magerie.scene!.apply(scene, { op: "effect", object: "Glow", effect: { kind: "smoke" } } as never)).toBe(null)
        expect(magerie.scene!.lastError()).toBe("effect kind: glow, fireball or burst")
        expect(magerie.scene!.objects(scene)![0].effect!.kind).toBe("glow")
    })
})
