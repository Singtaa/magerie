// The Effect node's preview (docs/design/effect-node.md 2): the effect drawn
// through the Scene's glow sprites, the same native path a Scene uses, into
// a texture the caller owns. One empty stage scene serves every body.
//
// One look over the loop per edit: the deterministic sim
// sampled at LOOK_SAMPLES moments gives the still (the moment with the most
// light) and the extent the camera frames (where most of the particles go
// over the loop), so a burst does not rest on an empty box and a small
// effect is not lost in a big one.

import type { MeshCamera } from "../magerie"

/** Where in its loop an effect with nothing in it rests. */
const STILL_AT = 0.4
const LOOK_SAMPLES = 24
const FOV = 35
const PITCH = 12
/** Room around the extent, a share of it. */
const MARGIN = 1.12

interface Look {
    revision: number
    /** Seconds into the loop: the most light. */
    still: number
    target: [number, number, number]
    /** Half the extent on each axis, a particle's radius added. */
    half: [number, number, number]
}

let stage: string | null = null
const looks = new Map<string, Look>()

function stageScene(): string | null {
    if (stage === null) stage = magerie.scene?.create() ?? null
    return stage
}

/** The value a share `q` of the way through sorted `v`. */
function quantile(v: number[], q: number): number {
    return v[Math.min(v.length - 1, Math.max(0, Math.round(q * (v.length - 1))))]!
}

/** The effect's look, found once a revision. */
function look(effectId: string): Look | null {
    const info = magerie.effect?.info(effectId)
    if (!info) return null
    const had = looks.get(effectId)
    if (had && had.revision === info.revision) return had
    const length = info.length
    const axes: number[][] = [[], [], []]
    const radii: number[] = []
    let still = STILL_AT * length, most = 0
    for (let k = 0; k < LOOK_SAMPLES; k++) {
        const t = (k + 0.5) / LOOK_SAMPLES * length
        const p = magerie.effect!.particles(effectId, t, "still")
        if (!p) continue
        let light = 0
        for (let i = 0; i < p.count; i++) {
            const o = i * 9
            const size = p.data[o + 3]!
            light += p.data[o + 7]! * Math.max(p.data[o + 4]!, p.data[o + 5]!, p.data[o + 6]!) * size * size
            for (let c = 0; c < 3; c++) axes[c]!.push(p.data[o + c]!)
            radii.push(size / 2)
        }
        if (light > most) {
            most = light
            still = t
        }
    }
    let target: [number, number, number] = [0, 0, 0]
    let half: [number, number, number] = [0.5, 0.5, 0.5]
    if (radii.length > 0) {
        for (const a of axes) a.sort((x, y) => x - y)
        radii.sort((x, y) => x - y)
        const r = quantile(radii, 0.5)
        const lo = axes.map(a => quantile(a, 0.08)), hi = axes.map(a => quantile(a, 0.92))
        target = [(lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2, (lo[2]! + hi[2]!) / 2]
        half = [0, 1, 2].map(c => Math.max(0.08, (hi[c]! - lo[c]!) / 2 + r)) as [number, number, number]
    }
    const out = { revision: info.revision, still, target, half }
    looks.set(effectId, out)
    return out
}

/** Where a stopped preview rests, seconds into the loop: the moment with
 *  the most light (STILL_AT of the loop for an effect with nothing in it). */
export function effectStill(effectId: string): number {
    return look(effectId)?.still ?? 0
}

/** The camera that frames the effect's extent in a width x height picture:
 *  a little above, looking along -z, near enough that the extent fills it. */
function effectCamera(effectId: string, width: number, height: number): MeshCamera | null {
    const l = look(effectId)
    if (!l) return null
    const pitch = PITCH * Math.PI / 180
    // The extent on screen: x across, y and a little of z up.
    const across = l.half[0]
    const up = l.half[1] * Math.cos(pitch) + l.half[2] * Math.sin(pitch)
    const vHalf = (FOV / 2) * Math.PI / 180
    const hHalf = Math.atan(Math.tan(vHalf) * width / Math.max(1, height))
    const distance = Math.max(up / Math.tan(vHalf), across / Math.tan(hHalf)) * MARGIN
    return { yaw: 0, pitch: PITCH, distance, fovY: FOV, target: l.target }
}

/** The effect at `t` seconds drawn at width x height; a texture the caller
 *  releases (magerie.gpu.releaseTexture), or null. */
export function renderEffectPreview(effectId: string, t: number, width: number, height: number, supersample: 1 | 2): string | null {
    const scene = stageScene()
    const camera = effectCamera(effectId, width, height)
    if (scene === null || camera === null) return null
    const out = magerie.scene!.render(scene, { width, height, supersample, camera, effects: [{ id: effectId, t, motion: "still" }] })
    return out ? out.textureId : null
}

/** Drops one effect's look (the effect is released). */
export function forgetEffectLook(effectId: string): void {
    looks.delete(effectId)
}

/** Drops the stage and the looks (the document closed). */
export function releaseEffectPreviews(): void {
    if (stage !== null) magerie.scene?.release(stage)
    stage = null
    looks.clear()
}
