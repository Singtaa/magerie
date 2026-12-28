// An effect part's picture (docs/design/effect-node.md, E3, Fireball round
// 3): a part draws its particles as the built-in soft dot, the built-in
// noise, or one of the Effect node's Texture inputs (a picture from the
// board), the picture's brightness its shape; Erosion over life eats that
// shape from its faint end; Softness 0 is a hard disc, never nothing. One
// still particle, drawn alone, filling most of the frame (alpha blend, so
// the alpha channel is its shape).

import { test, expect, describe, describeIf, afterEach, readTexture } from "./framework"
import { isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode, NodeResolver } from "../src/pipeline"
import type { Connection } from "../src/graph-model"
import { getNodeRegistry } from "../src/nodes"
import { effectForNode, effectTexturePort, effectTexturesChange, releaseAllEffects, EFFECT_MAX_TEXTURES } from "../src/effect"
import { peekSceneForNode, releaseAllScenes, sceneObjectPort } from "../src/scene"

const W = 96
/** One particle a metre across at the origin, still, white, for ten
 *  seconds, alpha blended; `part` overrides its fields. */
function oneParticle(part: Record<string, unknown>): string {
    return JSON.stringify({
        name: "One", length: 20, loop: false, seed: 3,
        emitters: [{
            name: "P", rate: 0, bursts: [[0, 1]], shape: { kind: "point" },
            start: { life: 10, speed: 0, size: 1, colour: [1, 1, 1, 1] }, blend: "alpha", softness: 0, ...part,
        }],
    })
}

describe("a part's picture and erosion in the effect's model", () => {
    afterEach(() => releaseAllEffects())

    test("texture (dot, noise, an input's number) and life.erosion are saved and read back; a bad one is refused and changes nothing", () => {
        const fx = magerie.effect!
        const id = fx.create()!
        expect(fx.load(id, oneParticle({ texture: "noise", life: { erosion: [[0, 0], [1, 0.6]] } }))).toBe(true)
        const read = () => JSON.parse(fx.toJson(id)!).emitters[0] as { texture: unknown; life: { erosion: unknown } }
        expect(read().texture).toBe("noise")
        expect(read().life.erosion).toEqual([[0, 0], [1, 0.6]])
        expect(fx.dump(id)).toContain("noise")
        expect(fx.dump(id)).toContain("erosion")
        expect(fx.apply(id, { op: "set", part: "P", field: "texture", value: 2 })).not.toBeNull()
        expect(read().texture).toBe(2)
        expect(fx.dump(id)).toContain("texture 2")
        const before = fx.toJson(id)
        for (const bad of [0, 9, 1.5, "picture", null]) {
            expect(fx.apply(id, { op: "set", part: "P", field: "texture", value: bad }), `texture ${String(bad)}`).toBeNull()
            expect(fx.lastError()).toContain("texture")
        }
        expect(fx.apply(id, { op: "set", part: "P", field: "life.erosion", value: [[0, 0], [1, 1.5]] })).toBeNull()
        expect(fx.lastError()).toContain("life.erosion")
        expect(fx.toJson(id)).toBe(before)
        // A new part draws the dot, uneroded.
        expect(fx.apply(id, { op: "add", name: "Q" })).not.toBeNull()
        const q = JSON.parse(fx.toJson(id)!).emitters[1] as { texture: unknown; life: { erosion: unknown[] } }
        expect(q.texture).toBe("dot")
        expect(q.life.erosion).toEqual([])
    })

    test("setTextures keeps the node's Texture inputs: a change moves the revision, the same list does not", () => {
        const fx = magerie.effect!
        const id = fx.create()!
        const r0 = fx.info(id)!.revision
        expect(fx.info(id)!.textures).toBe(0)
        expect(fx.setTextures(id, [null, "tex_a"])).toBe(true)
        expect(fx.info(id)!.textures).toBe(2)
        expect(fx.info(id)!.revision).toBe(r0 + 1)
        expect(fx.setTextures(id, [null, "tex_a", null])).toBe(false)
        expect(fx.info(id)!.revision).toBe(r0 + 1)
        expect(fx.setTextures(id, [])).toBe(true)
        expect(fx.info(id)!.textures).toBe(0)
        expect(fx.setTextures(id, new Array(EFFECT_MAX_TEXTURES + 1).fill(null))).toBe(false)
        expect(fx.lastError()).toContain("setTextures")
    })

    test("the Texture inputs grow as they are wired: one spare past the highest", () => {
        const to = (port: string) => ({ toNodeId: "fx", toPortId: `fx-${port}` })
        expect(effectTexturesChange(undefined, [], "fx")).toBeNull()
        expect(effectTexturesChange(undefined, [to(effectTexturePort(1))], "fx")).toEqual({ value: 2 })
        expect(effectTexturesChange({ textures: 2 }, [to(effectTexturePort(3))], "fx")).toEqual({ value: 4 })
        expect(effectTexturesChange({ textures: 3 }, [], "fx")).toEqual({ value: undefined })
        const all = Array.from({ length: EFFECT_MAX_TEXTURES }, (_, i) => to(effectTexturePort(i + 1)))
        expect(effectTexturesChange(undefined, all, "fx")).toEqual({ value: EFFECT_MAX_TEXTURES })
        const def = getNodeRegistry().get("effect")!
        const pictures = def.ports.inputs.filter(p => p.id.startsWith("in-texture-"))
        expect(pictures.map(p => p.name)).toEqual(Array.from({ length: EFFECT_MAX_TEXTURES }, (_, i) => `Texture ${i + 1}`))
        expect(pictures.every(p => p.type === "image")).toBe(true)
    })
})

describeIf(isGPUAvailable() && magerie.scene !== undefined && magerie.effect !== undefined, "a part's picture, erosion and softness on screen (GPU)", () => {
    const textures: string[] = []
    const scenes: string[] = []
    let engine: NativePipelineEngine | null = null

    afterEach(() => {
        engine?.dispose()
        engine = null
        for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t)
        for (const s of scenes.splice(0)) magerie.scene!.release(s)
        releaseAllScenes()
        releaseAllEffects()
    })

    /** The effect `id` alone at `t`, from the front: its alpha by pixel. */
    function shot(id: string, t = 0.5): Uint8Array | number[] {
        const s = magerie.scene!.create()!
        scenes.push(s)
        const r = magerie.scene!.render(s, { width: W, height: W, supersample: 1, camera: { yaw: 0, pitch: 0, distance: 2, target: [0, 0, 0], fovY: 40 }, effects: [{ id, t }] })
        if (!r) throw new Error(magerie.scene!.lastError())
        textures.push(r.textureId)
        return readTexture(r.textureId)!.data
    }

    function particle(part: Record<string, unknown>): string {
        const id = magerie.effect!.create()!
        expect(magerie.effect!.load(id, oneParticle(part))).toBe(true)
        return id
    }

    /** The particle's alpha: pixels covered (alpha above 8), and inside a
     *  radius of `inner` (0..1 of its own) the mean, spread and holes. */
    function shape(data: Uint8Array | number[], inner = 0.6) {
        // Its radius in pixels: half a metre of the 2 x 2 m x tan 20 degrees
        // the frame is high.
        const radius = 0.5 / (2 * 2 * Math.tan(20 * Math.PI / 180)) * W
        let covered = 0, n = 0, sum = 0, sq = 0, holes = 0, rim = 0
        for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
            const a = data[(y * W + x) * 4 + 3]
            if (a > 8) covered++
            const r = Math.hypot(x + 0.5 - W / 2, y + 0.5 - W / 2) / radius
            if (r > 0.85 && r < 0.95) rim += a
            if (r >= inner) continue
            n++
            sum += a
            sq += a * a
            if (a <= 8) holes++
        }
        const mean = sum / n
        return { covered, mean, spread: Math.sqrt(Math.max(0, sq / n - mean * mean)), holes: holes / n, radius, rim }
    }

    test("the glow keeps the fire's colour as it brightens: three orange discs stacked stay orange, ten burn to yellow, forty to a white centre", () => {
        /** n hard orange discs added at one place: the middle's colour. */
        const middle = (n: number) => {
            const id = particle({ blend: "additive", bursts: [[0, n]], start: { life: 10, speed: 0, size: 1, colour: [1, 0.45, 0.1, 1] } })
            const data = shot(id)
            const i = ((W / 2) * W + W / 2) * 4
            return { r: data[i], g: data[i + 1], b: data[i + 2] }
        }
        const three = middle(3), ten = middle(10), forty = middle(40)
        console.log(`[hue] three ${three.r},${three.g},${three.b}; ten ${ten.r},${ten.g},${ten.b}; forty ${forty.r},${forty.g},${forty.b}`)
        expect(three.r, "three: bright").toBeGreaterThan(235)
        // The discs' own green to red is 0.45; the old shoulder made it 0.91.
        expect(three.g / three.r, "three: still orange").toBeLessThan(0.65)
        expect(three.b / three.r, "and little blue").toBeLessThan(0.2)
        // Hotter, it burns as fire does: through yellow (green before blue).
        expect(ten.g / ten.r, "ten: yellow").toBeGreaterThan(0.85)
        expect(ten.b / ten.r, "yellow, not yet white").toBeLessThan(0.75)
        expect(forty.g / forty.r, "forty: burnt to white").toBeGreaterThan(0.9)
        expect(forty.b / forty.r, "white, not yellow").toBeGreaterThan(0.85)
    })

    test("Softness 0 draws a hard disc, full to its rim (it used to draw nothing); 1 a glow fading out from the middle", () => {
        const hard = shape(shot(particle({ softness: 0 })))
        const soft = shape(shot(particle({ softness: 1 })))
        const disc = Math.PI * hard.radius * hard.radius
        console.log(`[softness] hard covered ${hard.covered} of a ${disc.toFixed(0)} px disc, mean ${hard.mean.toFixed(0)}; soft covered ${soft.covered}, mean ${soft.mean.toFixed(0)}`)
        expect(hard.covered, "a hard disc covers its whole disc").toBeGreaterThan(disc * 0.9)
        expect(hard.covered, "and no more").toBeLessThan(disc * 1.1)
        expect(hard.mean, "solid inside").toBeGreaterThan(250)
        expect(hard.spread, "flat inside").toBeLessThan(3)
        expect(soft.mean, "a glow is fainter inside").toBeLessThan(hard.mean * 0.8)
        expect(soft.rim, "and fades near its rim").toBeLessThan(hard.rim * 0.2)
    })

    test("the Noise picture shapes the particle: its brightness is the alpha, a window of its own a particle", () => {
        const dot = shape(shot(particle({})))
        const noise = shape(shot(particle({ texture: "noise" })))
        console.log(`[noise] dot mean ${dot.mean.toFixed(0)} spread ${dot.spread.toFixed(1)}; noise mean ${noise.mean.toFixed(0)} spread ${noise.spread.toFixed(1)}`)
        expect(dot.spread, "the dot is flat").toBeLessThan(3)
        expect(noise.spread, "the noise is not").toBeGreaterThan(25)
        expect(noise.mean, "and lighter on the whole").toBeLessThan(dot.mean * 0.85)
        expect(noise.holes, "uneroded, it has no holes").toBeLessThan(0.05)
        // Another seed puts another window under the particle.
        const other = particle({ texture: "noise" })
        expect(magerie.effect!.apply(other, { op: "set", field: "seed", value: 11 })).not.toBeNull()
        const a = shot(particle({ texture: "noise" })), b = shot(other)
        let differ = 0
        for (let i = 0; i < W * W; i++) if (Math.abs(a[i * 4 + 3] - b[i * 4 + 3]) > 24) differ++
        expect(differ, "another particle, another window").toBeGreaterThan(W * W * 0.1)
    })

    test("Erosion over life eats the picture from its faint end: holes open inside as it ages, and the dot alone only shrinks", () => {
        // Erosion from 0 at birth to 1 at death, ten seconds on.
        const erosion = [[0, 0], [1, 1]]
        const young = shape(shot(particle({ texture: "noise", life: { erosion } }), 0.1))
        const old = shape(shot(particle({ texture: "noise", life: { erosion } }), 5))
        const dot = particle({ softness: 1, life: { erosion } })
        const dotYoung = shape(shot(dot, 0.1), 0.3), dotOld = shape(shot(dot, 5), 0.3)
        console.log(`[erosion] young covered ${young.covered} holes ${young.holes.toFixed(2)}; old covered ${old.covered} holes ${old.holes.toFixed(2)}; dot young covered ${dotYoung.covered}, old ${dotOld.covered} holes ${dotOld.holes.toFixed(2)}`)
        expect(young.holes, "young (erosion 0.01): whole").toBeLessThan(0.08)
        expect(old.holes, "older (erosion 0.5): torn inside").toBeGreaterThan(0.25)
        expect(old.covered, "and smaller").toBeLessThan(young.covered * 0.75)
        expect(dotOld.covered, "the dot alone shrinks").toBeLessThan(dotYoung.covered * 0.75)
        expect(dotOld.holes, "from its rim in: no holes in its middle").toBeLessThan(0.02)
    })

    test("a part draws a Texture input: the effect's picture by number, its brightness the shape; an unwired number draws the dot", () => {
        // A picture bright on its left half, dark on its right.
        const S = 64
        const bytes = new Uint8Array(S * S * 4)
        for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
            const v = x < S / 2 ? 255 : 0
            bytes.set([v, v, v, 255], (y * S + x) * 4)
        }
        const pic = magerie.gpu!.createTextureFromRGBA(bytes, S, S)
        textures.push(pic)
        const id = particle({ texture: 2 })
        const halves = (data: Uint8Array | number[]) => {
            let left = 0, right = 0
            for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) (x < W / 2 ? (left += data[(y * W + x) * 4 + 3]) : (right += data[(y * W + x) * 4 + 3]))
            return { left, right }
        }
        const unwired = halves(shot(id))
        expect(magerie.effect!.setTextures(id, [null, pic])).toBe(true)
        const wired = halves(shot(id))
        console.log(`[input] unwired ${unwired.left}/${unwired.right}, wired ${wired.left}/${wired.right}`)
        expect(Math.abs(unwired.left - unwired.right), "unwired: the dot, even").toBeLessThan(unwired.left * 0.05)
        expect(wired.left, "wired: bright where the picture is").toBeGreaterThan(unwired.left * 0.8)
        expect(wired.right, "and clear where it is dark").toBeLessThan(wired.left * 0.1)
    })

    function node(id: string, type: string): ExecutableNode {
        const def = getNodeRegistry().get(type)!
        return {
            id, type, x: 0, y: 0, label: id,
            inputs: def.ports.inputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
            outputs: def.ports.outputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
            params: { ...def.getDefaultParams() },
        } as unknown as ExecutableNode
    }

    test("on the board: a Noise node on the Effect node's Texture 1 reaches the Scene it is wired into, and a part picking it draws it", async () => {
        expect(effectForNode("fx")).toBeDefined()
        const one = JSON.parse(oneParticle({ texture: 1 }))
        expect(magerie.effect!.load(effectForNode("fx")!, JSON.stringify(one))).toBe(true)
        const registry = getNodeRegistry()
        const resolver: NodeResolver = { getDefinition: type => registry.get(type) }
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver)
        const wires: Connection[] = [
            { id: "w1", fromNodeId: "fx", fromPortId: "fx-out-effect", toNodeId: "stage", toPortId: `stage-${sceneObjectPort(1)}` },
        ]
        engine.setGraph([node("pic", "noise"), node("fx", "effect"), node("stage", "scene")], wires)
        await engine.execute()
        const scene = peekSceneForNode("stage")!
        const draw = () => {
            expect(magerie.scene!.apply(scene, { op: "time", at: 15 })).not.toBeNull()
            const fx = magerie.scene!.objects(scene)!.find(r => r.kind === "effect")!
            const r = magerie.scene!.render(scene, { width: W, height: W, supersample: 1, camera: { yaw: 0, pitch: 0, distance: 2, target: [fx.world[0], fx.world[1], fx.world[2]], fovY: 40 } })
            if (!r) throw new Error(magerie.scene!.lastError())
            textures.push(r.textureId)
            return shape(readTexture(r.textureId)!.data)
        }
        const before = draw()
        expect(magerie.effect!.info(effectForNode("fx")!)!.textures, "nothing wired yet").toBe(0)
        engine.setGraph([node("pic", "noise"), node("fx", "effect"), node("stage", "scene")], [...wires,
            { id: "w2", fromNodeId: "pic", fromPortId: "pic-out-image", toNodeId: "fx", toPortId: `fx-${effectTexturePort(1)}` }])
        await engine.execute()
        expect(magerie.effect!.info(effectForNode("fx")!)!.textures, "the noise on Texture 1").toBe(1)
        const after = draw()
        console.log(`[board] before spread ${before.spread.toFixed(1)} after spread ${after.spread.toFixed(1)}`)
        expect(before.spread, "unwired: the dot").toBeLessThan(3)
        expect(after.spread, "wired: the Noise node's picture").toBeGreaterThan(20)
    })
})
