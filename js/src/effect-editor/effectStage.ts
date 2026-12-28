// The Effect editor's preview stage (docs/design/effect-node.md 3): a scene
// of its own, never saved, holding a ground, a person-sized figure for scale
// (a body and a head, 1.74 m) and the node's effect wired in, as a Scene
// node holds an Effect node's (so the preview is the Scene's own draw, its
// light the Scene's). Two position keys move the effect: in place for Still,
// beside the figure's hand; 6 m along +z over the effect's length for
// Moving, from the figure's hand as a cast, so World particles are left
// behind and nothing stands in the flight.

import type { SceneLightPreset } from "../magerie"
import type { MeshPaintCamera } from "../magerie-mesh"

export type StageMotion = "still" | "moving"

/** A metre up, where a hand would hold it. */
const HELD = 1
/** Moving: 6 m in its length, from 3 m back to 3 m on. */
const FLIGHT = 6
const FPS = 30
/** The figure: a body and a head on it, metres. */
const BODY = { radius: 0.17, height: 1.5 }
/** The stage's fill at dusk: the preset's sky light lifted and a warm
 *  bounce off the sunlit ground, so the figure reads as a figure beside the
 *  fire, not a black cut-out against the sunset. The
 *  stage's own; the Scene's dusk preset is unchanged. */
const DUSK_FILL = { sky: [0.3, 0.28, 0.4] as [number, number, number], ground: [0.42, 0.28, 0.18] as [number, number, number] }
const HEAD = 0.12
/** Where the figure stands (its feet), by motion: beside the effect for
 *  Still; for Moving at the flight's start, the effect leaving its hand. */
function figureAt(motion: StageMotion): [number, number] {
    return motion === "moving" ? [-0.45, -FLIGHT / 2 - 0.15] : [-1.2, 0]
}

export interface EffectStage {
    sceneId: string
    /** The effect's object in the stage scene. */
    object: number
    /** Takes the node's effect as it is now (after an edit). */
    refresh(): boolean
    setMotion(motion: StageMotion, length: number): boolean
    setLight(preset: SceneLightPreset): boolean
    /** The stage's time, seconds. */
    setTime(seconds: number): boolean
    release(): void
}

/** What a framing keeps in view, world boxes [min, max]: the stand-in, and
 *  the effect where it stands (Still) or along its whole flight, its trail
 *  behind the start included (Moving). */
function stageBoxes(motion: StageMotion): Array<[[number, number, number], [number, number, number]]> {
    const [fx, fz] = figureAt(motion)
    const r = BODY.radius + 0.05
    const standIn: [[number, number, number], [number, number, number]] = [[fx - r, 0, fz - r], [fx + r, BODY.height + 2 * HEAD, fz + r]]
    const reach = 0.6
    const z = motion === "moving" ? FLIGHT / 2 + reach : reach
    return [standIn, [[-reach, HELD - reach, -z], [reach, HELD + reach, z]]]
}

/** The view-local rect a framing fits into: the view less the panels and
 *  bars over it. */
export interface StageClear { left: number; top: number; right: number; bottom: number }

/** The distance that keeps the motion's boxes inside `clear`, for a camera
 *  turned and aimed as `camera` is (its basis does not change with the
 *  distance: the eye backs off along forward). At least `least`. */
export function stageDistance(camera: MeshPaintCamera, target: [number, number, number], motion: StageMotion, clear: StageClear, least: number): number {
    const { forward: f, right: r, up: u, tanHalfY: t, width: w, height: h } = camera
    if (camera.ortho || !(w > 0) || !(h > 0) || !(t > 0)) return least
    const tx = t * w / h
    // The clear rect's sides as the projection's -1..1 (y up).
    const left = clear.left / w * 2 - 1, right = clear.right / w * 2 - 1
    const top = 1 - clear.top / h * 2, bottom = 1 - clear.bottom / h * 2
    const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    let d = least
    for (const [mn, mx] of stageBoxes(motion)) {
        for (let i = 0; i < 8; i++) {
            const q = [(i & 1 ? mx[0] : mn[0]) - target[0], (i & 2 ? mx[1] : mn[1]) - target[1], (i & 4 ? mx[2] : mn[2]) - target[2]]
            const along = dot(q, f), x = dot(q, r) / tx, y = dot(q, u) / t
            // A point at depth `along + d` lands at x / (along + d): on the
            // clear side of an edge e when (along + d) >= x / e.
            if (x > 0 && right > 0) d = Math.max(d, x / right - along)
            if (x < 0 && left < 0) d = Math.max(d, x / left - along)
            if (y > 0 && top > 0) d = Math.max(d, y / top - along)
            if (y < 0 && bottom < 0) d = Math.max(d, y / bottom - along)
        }
    }
    return d
}

/** The stage for an effect, or null with no scene or mesh engine. */
export function createEffectStage(effectId: string): EffectStage | null {
    const scene = magerie.scene
    const mesh = magerie.mesh
    if (!scene || !mesh) return null
    const sceneId = scene.create()
    if (!sceneId) return null
    const meshes: string[] = []
    const snapshots: string[] = []
    const made = (ops: Parameters<typeof mesh.apply>[1]): string | null => {
        const id = mesh.create()
        if (!id) return null
        meshes.push(id)
        if (!mesh.apply(id, { op: "clear" }) || !mesh.apply(id, ops)) return null
        const snap = mesh.snapshot(id)
        if (snap) snapshots.push(snap)
        return snap
    }
    const release = () => {
        scene.release(sceneId)
        for (const s of snapshots) mesh.releaseSnapshot(s)
        for (const m of meshes) mesh.release(m)
    }
    const ground = made({ op: "primitive", shape: "plane", settings: { size: 12, subdivisions: 1 } })
    const figure = made({ op: "primitive", shape: "cylinder", settings: { radius: BODY.radius, height: BODY.height, segments: 24 } })
    const head = made({ op: "primitive", shape: "sphere", settings: { radius: HEAD, segments: 24, rings: 12 } })
    if (!ground || !figure || !head) {
        release()
        return null
    }
    const rows = () => [
        { port: "in-object-1", name: "Ground", mesh: ground, albedos: [] },
        { port: "in-object-2", name: "Stand-in", mesh: figure, albedos: [] },
        { port: "in-object-3", name: "Head", mesh: head, albedos: [] },
        { port: "in-object-4", name: "Effect", effect: effectId },
    ]
    if (!scene.setWired(sceneId, rows())) {
        release()
        return null
    }
    const objects = scene.objects(sceneId) ?? []
    const id = (name: string) => objects.find(o => o.name === name)?.id ?? -1
    // The wire stands a mesh on the ground; the body keeps that height, the
    // head sits on it.
    const standY = (name: string) => objects.find(o => o.name === name)?.position[1] ?? 0
    const bodyY = standY("Stand-in"), headY = standY("Head") + BODY.height - 0.02
    const object = id("Effect")
    const apply = (op: Parameters<typeof scene.apply>[1]) => scene.apply(sceneId, op) !== null
    const light = (preset: SceneLightPreset) => apply({ op: "set", field: "preset", value: preset })
        && (preset !== "dusk" || (apply({ op: "set", field: "ambient.sky", value: DUSK_FILL.sky })
            && apply({ op: "set", field: "ambient.ground", value: DUSK_FILL.ground })))
    const placeFigure = (motion: StageMotion) => {
        const [x, z] = figureAt(motion)
        return apply({ op: "set", object: id("Stand-in"), field: "position", value: [x, bodyY, z] })
            && apply({ op: "set", object: id("Head"), field: "position", value: [x, headY, z] })
    }
    let time = 0
    const ok = object >= 0
        && apply({ op: "set", object: id("Ground"), field: "position", value: [0, 0, 0] })
        && placeFigure("still")
        && light("dusk")
        && apply({ op: "time", fps: FPS })
    if (!ok) {
        release()
        return null
    }
    return {
        sceneId,
        object,
        refresh: () => scene.setWired(sceneId, rows()),
        setMotion: (motion, length) => {
            const end = Math.max(1, Math.round(length * FPS))
            const from: [number, number, number] = motion === "moving" ? [0, HELD, -FLIGHT / 2] : [0, HELD, 0]
            const to: [number, number, number] = motion === "moving" ? [0, HELD, FLIGHT / 2] : [0, HELD, 0]
            // Keyed again, then the time again, so the effect stands where the
            // new keys have it now.
            return placeFigure(motion)
                && apply({ op: "key", object, field: "position", at: 0, value: from, ease: "linear" })
                && apply({ op: "key", object, field: "position", at: end, value: to, ease: "linear" })
                && apply({ op: "time", at: time * FPS })
        },
        setLight: light,
        setTime: seconds => {
            time = seconds
            return apply({ op: "time", at: seconds * FPS })
        },
        release,
    }
}
