// A part's frames (docs/design/effect-node.md, E3): a sheet of frames a
// part plays once over each particle's life, from the built-in Flame or a
// Flipbook wired into one of the Effect node's Frames inputs. One still
// particle, drawn alone, filling most of the frame (alpha blend, so the
// alpha channel is its shape).

import { test, expect, describe, describeIf, afterEach, readTexture } from "./framework"
import { isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode, NodeResolver } from "../src/pipeline"
import type { Connection } from "../src/graph-model"
import { getNodeRegistry, createDefaultFlipbookParams } from "../src/nodes"
import { getFlipbookFrameSource, setFlipbookFrameSource } from "../src/image-array"
import { effectForNode, effectFramesPort, effectFramesChange, releaseAllEffects, EFFECT_MAX_FRAMES } from "../src/effect"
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

describe("a part's frames in the effect's model", () => {
    afterEach(() => releaseAllEffects())

    test("texture \"flame\" and { frames: n } are saved and read back; a Frames input past 4 is refused and changes nothing", () => {
        const fx = magerie.effect!
        const id = fx.create()!
        expect(fx.load(id, oneParticle({ texture: "flame" }))).toBe(true)
        const read = () => (JSON.parse(fx.toJson(id)!).emitters[0] as { texture: unknown }).texture
        expect(read()).toBe("flame")
        expect(fx.dump(id)).toContain("flame")
        expect(fx.apply(id, { op: "set", part: "P", field: "texture", value: { frames: 2 } })).not.toBeNull()
        expect(read()).toEqual({ frames: 2 })
        expect(fx.dump(id)).toContain("frames 2")
        const again = fx.create()!
        expect(fx.load(again, fx.toJson(id)!)).toBe(true)
        expect((JSON.parse(fx.toJson(again)!).emitters[0] as { texture: unknown }).texture).toEqual({ frames: 2 })
        const before = fx.toJson(id)
        for (const bad of [{ frames: 0 }, { frames: EFFECT_MAX_FRAMES + 1 }, { frames: 1.5 }, { frame: 1 }, "flames"]) {
            expect(fx.apply(id, { op: "set", part: "P", field: "texture", value: bad }), `texture ${JSON.stringify(bad)}`).toBeNull()
            expect(fx.lastError()).toContain("texture")
        }
        expect(fx.toJson(id)).toBe(before)
    })

    test("setFrames keeps the node's Frames inputs: a change moves the revision, the same list does not; a grid that cannot hold its frames is refused", () => {
        const fx = magerie.effect!
        const id = fx.create()!
        const r0 = fx.info(id)!.revision
        expect(fx.info(id)!.frames).toBe(0)
        const sheet = { texture: "tex_a", columns: 2, rows: 2, frames: 3 }
        expect(fx.setFrames(id, [null, sheet])).toBe(true)
        expect(fx.info(id)!.frames).toBe(2)
        expect(fx.info(id)!.revision).toBe(r0 + 1)
        expect(fx.setFrames(id, [null, { ...sheet }, null])).toBe(false)
        expect(fx.info(id)!.revision).toBe(r0 + 1)
        expect(fx.setFrames(id, [null, { ...sheet, frames: 4 }])).toBe(true)
        for (const bad of [{ ...sheet, frames: 5 }, { ...sheet, columns: 0 }, { ...sheet, rows: 1.5 }]) {
            expect(fx.setFrames(id, [bad]), JSON.stringify(bad)).toBe(false)
            expect(fx.lastError()).toContain("setFrames")
        }
        expect(fx.setFrames(id, new Array(EFFECT_MAX_FRAMES + 1).fill(null))).toBe(false)
        expect(fx.info(id)!.frames).toBe(2)
        expect(fx.setFrames(id, [])).toBe(true)
        expect(fx.info(id)!.frames).toBe(0)
    })

    test("the Frames inputs grow as they are wired, one spare past the highest, and take a Flipbook's Frames", () => {
        const to = (port: string) => ({ toNodeId: "fx", toPortId: `fx-${port}` })
        expect(effectFramesChange(undefined, [], "fx")).toBeNull()
        expect(effectFramesChange(undefined, [to(effectFramesPort(1))], "fx")).toEqual({ value: 2 })
        const all = Array.from({ length: EFFECT_MAX_FRAMES }, (_, i) => to(effectFramesPort(i + 1)))
        expect(effectFramesChange(undefined, all, "fx")).toEqual({ value: EFFECT_MAX_FRAMES })
        const def = getNodeRegistry().get("effect")!
        const frames = def.ports.inputs.filter(p => p.id.startsWith("in-frames-"))
        expect(frames.map(p => p.name)).toEqual(Array.from({ length: EFFECT_MAX_FRAMES }, (_, i) => `Frames ${i + 1}`))
        expect(frames.every(p => p.type === "imageArray")).toBe(true)
        const flipbook = getNodeRegistry().get("flipbook")!
        expect(flipbook.ports.outputs.find(p => p.id === "out-frames")?.type).toBe("imageArray")
    })
})

describeIf(isGPUAvailable() && magerie.scene !== undefined && magerie.effect !== undefined, "a part's frames on screen (GPU)", () => {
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

    /** The effect `id` alone at `t`, from the front: its pixels. */
    function shot(id: string, t: number): Uint8Array | number[] {
        const s = magerie.scene!.create()!
        scenes.push(s)
        const r = magerie.scene!.render(s, { width: W, height: W, supersample: 1, camera: { yaw: 0, pitch: 0, distance: 2, target: [0, 0, 0], fovY: 40 }, effects: [{ id, t }] })
        if (!r) throw new Error(magerie.scene!.lastError())
        textures.push(r.textureId)
        return readTexture(r.textureId)!.data
    }

    const alpha = (data: Uint8Array | number[]) => {
        let sum = 0
        for (let i = 3; i < data.length; i += 4) sum += data[i]
        return sum
    }

    /** A picture `S` wide, `cells` across, cell k's grey `grey(k)`. */
    function strip(cells: number, grey: (k: number) => number, S = 32): string {
        const bytes = new Uint8Array(S * cells * S * 4)
        for (let y = 0; y < S; y++) for (let x = 0; x < S * cells; x++) {
            const v = grey(Math.floor(x / S))
            bytes.set([v, v, v, 255], (y * S * cells + x) * 4)
        }
        const pic = magerie.gpu!.createTextureFromRGBA(bytes, S * cells, S)
        textures.push(pic)
        return pic
    }

    test("a sheet plays once over the particle's life: young it shows the first frame, old the last, between them a blend", () => {
        // Two frames: the first white, the second clear.
        const sheet = strip(2, k => (k === 0 ? 255 : 0))
        const id = magerie.effect!.create()!
        expect(magerie.effect!.load(id, oneParticle({ texture: { frames: 1 } }))).toBe(true)
        expect(magerie.effect!.setFrames(id, [{ texture: sheet, columns: 2, rows: 1, frames: 2 }])).toBe(true)
        const young = alpha(shot(id, 0.2)), middle = alpha(shot(id, 5)), old = alpha(shot(id, 9.8))
        console.log(`[sheet] young ${young} middle ${middle} old ${old}`)
        expect(young, "young: the white frame").toBeGreaterThan(0)
        expect(old, "old: the clear frame").toBeLessThan(young * 0.05)
        expect(middle, "half way: half of each").toBeGreaterThan(young * 0.3)
        expect(middle).toBeLessThan(young * 0.7)
        // Unwired, the same part draws the dot, the same all its life.
        expect(magerie.effect!.setFrames(id, [])).toBe(true)
        const dotYoung = alpha(shot(id, 0.2)), dotOld = alpha(shot(id, 9.8))
        expect(Math.abs(dotYoung - dotOld), "unwired: the dot").toBeLessThan(dotYoung * 0.02)
    })

    test("the built-in Flame moves over the particle's life with nothing wired: a torn shape, not the dot, and different young and old", () => {
        const id = magerie.effect!.create()!
        expect(magerie.effect!.load(id, oneParticle({ texture: "flame" }))).toBe(true)
        const young = shot(id, 0.5), old = shot(id, 7)
        const dot = magerie.effect!.create()!
        expect(magerie.effect!.load(dot, oneParticle({}))).toBe(true)
        const disc = shot(dot, 0.5)
        let changed = 0, fromDisc = 0
        for (let i = 3; i < young.length; i += 4) {
            if (Math.abs(young[i] - old[i]) > 24) changed++
            if (Math.abs(young[i] - disc[i]) > 24) fromDisc++
        }
        console.log(`[flame] alpha young ${alpha(young)} old ${alpha(old)}, changed ${changed} px, from the dot ${fromDisc} px`)
        expect(alpha(young), "it draws").toBeGreaterThan(0)
        expect(fromDisc, "not the dot").toBeGreaterThan(W * W * 0.1)
        expect(changed, "it moves over its life").toBeGreaterThan(W * W * 0.05)
    })

    function node(id: string, type: string, params: Record<string, unknown> = {}): ExecutableNode {
        const def = getNodeRegistry().get(type)!
        return {
            id, type, x: 0, y: 0, label: id,
            inputs: def.ports.inputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
            outputs: def.ports.outputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
            params: { ...def.getDefaultParams(), ...params },
        } as unknown as ExecutableNode
    }

    test("on the board: a Flipbook on the Effect node's Frames 1 reaches the Scene it is wired into, and a part picking it plays its frames", async () => {
        // A Flipbook of two frames whose live canvases are a white and a clear
        // picture.
        const white = strip(1, () => 255, 64), clear = strip(1, () => 0, 64)
        const had = getFlipbookFrameSource()
        setFlipbookFrameSource({
            contentRevision: () => 1,
            frameTextureId: (nodeId, frameId) => (nodeId === "book" ? (frameId === "a" ? white : frameId === "b" ? clear : undefined) : undefined),
        })
        try {
            const book = { ...createDefaultFlipbookParams(), width: 64, height: 64, frames: [{ id: "a", hold: 1 }, { id: "b", hold: 1 }] }
            expect(effectForNode("fx")).toBeDefined()
            expect(magerie.effect!.load(effectForNode("fx")!, oneParticle({ texture: { frames: 1 } }))).toBe(true)
            const registry = getNodeRegistry()
            const resolver: NodeResolver = { getDefinition: type => registry.get(type) }
            engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver)
            const wires: Connection[] = [
                { id: "w1", fromNodeId: "fx", fromPortId: "fx-out-effect", toNodeId: "stage", toPortId: `stage-${sceneObjectPort(1)}` },
                { id: "w2", fromNodeId: "book", fromPortId: "book-out-frames", toNodeId: "fx", toPortId: `fx-${effectFramesPort(1)}` },
            ]
            engine.setGraph([node("book", "flipbook", book), node("fx", "effect"), node("stage", "scene")], wires)
            await engine.execute()
            expect(magerie.effect!.info(effectForNode("fx")!)!.frames, "the Flipbook on Frames 1").toBe(1)
            const scene = peekSceneForNode("stage")!
            /** The Scene at `seconds` (its time is in frames). */
            const draw = (seconds: number) => {
                expect(magerie.scene!.apply(scene, { op: "time", at: Math.round(seconds * 10), fps: 10 })).not.toBeNull()
                const fx = magerie.scene!.objects(scene)!.find(r => r.kind === "effect")!
                const r = magerie.scene!.render(scene, { width: W, height: W, supersample: 1, camera: { yaw: 0, pitch: 0, distance: 2, target: [fx.world[0], fx.world[1], fx.world[2]], fovY: 40 } })
                if (!r) throw new Error(magerie.scene!.lastError())
                textures.push(r.textureId)
                return alpha(readTexture(r.textureId)!.data)
            }
            const young = draw(0.2), old = draw(9.8)
            console.log(`[board] young ${young} old ${old}`)
            expect(young, "young: the white frame").toBeGreaterThan(0)
            expect(old, "old: the clear frame").toBeLessThan(young * 0.05)
            // The run again with nothing changed composes nothing new.
            const sheetsBefore = magerie.effect!.info(effectForNode("fx")!)!.revision
            await engine.execute()
            expect(magerie.effect!.info(effectForNode("fx")!)!.revision, "the same frames: no change").toBe(sheetsBefore)
        } finally {
            setFlipbookFrameSource(had)
        }
    })
})
