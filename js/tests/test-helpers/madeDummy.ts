// A made target dummy for the Scene editor's cast test,
// our own design: a practice dummy of a padded cloth torso and head,
// two stubby arms, on a wooden post and a round base. About 1.8 m tall,
// standing on y = 0, facing +z. Plain mid-value colours by material slot
// (wood, cloth) that read under the dusk sun; no pictures.
//
// The rig: root, spine (the top of the post), chest (the impact socket, at
// 1.3 m) and head, the skin weighted to them; two clips at 30 fps: "Idle"
// (still for a second, looping) and "Hit" (12 frames: the torso rocks back
// on spine and chest, swings past rest and settles; an "impact" mark at 0).

import type { MeshOp } from "../../src/magerie"

type P = [number, number, number]
type Q = [number, number, number, number]
type W = Array<[string, number]>

export const DUMMY_HEIGHT = 1.8
/** The chest joint: where a hit lands. */
export const DUMMY_CHEST: P = [0, 1.3, 0]
export const DUMMY_FPS = 30
export const DUMMY_HIT_FRAMES = 12
export const DUMMY_SLOTS = ["Wood", "Cloth"] as const
export const DUMMY_PARTS = ["Base", "Post", "Torso", "Head", "Arm.L", "Arm.R"] as const

const SIDES = 12
const WOOD = 0, CLOTH = 1

/** A ring about the y axis at height y: radius r across x, r * depth in z. */
function ringY(y: number, r: number, depth = 1): P[] {
    const out: P[] = []
    for (let i = 0; i < SIDES; i++) {
        const a = (i / SIDES) * Math.PI * 2
        out.push([r * Math.cos(a), y, -r * depth * Math.sin(a)])
    }
    return out
}

/** A ring about the x axis at x (an arm's), radius r. */
function ringX(x: number, y: number, r: number): P[] {
    const out: P[] = []
    for (let i = 0; i < SIDES; i++) {
        const a = (i / SIDES) * Math.PI * 2
        out.push([x, y + r * Math.cos(a), r * Math.sin(a)])
    }
    return out
}

const aboutX = (degrees: number): Q => {
    const h = (degrees * Math.PI) / 360
    return [Math.sin(h), 0, 0, Math.cos(h)]
}

const one = (joint: string): W => [[joint, 1]]
const mix = (a: string, b: string, t: number): W => [[a, 1 - t], [b, t]]

/** Each piece: a loft of rings bottom to top (an arm's from the body out), its
 *  weights a ring, its part's name and slot. */
interface Piece { name: (typeof DUMMY_PARTS)[number]; slot: number; rings: P[][]; weights: W[] }

function pieces(): Piece[] {
    // Facing +z: the torso a little flatter front to back.
    const torso: Array<[number, number, W]> = [
        [0.86, 0.13, one("spine")],
        [0.95, 0.2, one("spine")],
        [1.1, 0.23, mix("spine", "chest", 0.5)],
        [1.3, 0.24, one("chest")],
        [1.42, 0.21, one("chest")],
        [1.48, 0.12, mix("chest", "head", 0.3)],
    ]
    const head: Array<[number, number, W]> = [
        [1.47, 0.06, mix("chest", "head", 0.5)],
        [1.53, 0.07, one("head")],
        [1.6, 0.12, one("head")],
        [1.69, 0.13, one("head")],
        [1.76, 0.1, one("head")],
        [DUMMY_HEIGHT, 0.04, one("head")],
    ]
    const arm = (side: 1 | -1): Piece => ({
        name: side === 1 ? "Arm.L" : "Arm.R",
        slot: CLOTH,
        rings: [ringX(0.18 * side, 1.3, 0.065), ringX(0.32 * side, 1.31, 0.07), ringX(0.44 * side, 1.31, 0.06)],
        // Facing +z, its left is +x. Both run from the body out; the loft
        // winds each outward by itself.
        weights: [one("chest"), one("chest"), one("chest")],
    })
    return [
        { name: "Base", slot: WOOD, rings: [ringY(0, 0.34), ringY(0.06, 0.33), ringY(0.08, 0.28)], weights: [one("root"), one("root"), one("root")] },
        { name: "Post", slot: WOOD, rings: [ringY(0.08, 0.05), ringY(0.5, 0.05), ringY(0.9, 0.05)], weights: [one("root"), mix("root", "spine", 0.5), one("spine")] },
        { name: "Torso", slot: CLOTH, rings: torso.map(([y, r]) => ringY(y, r, 0.72)), weights: torso.map(([, , w]) => w) },
        { name: "Head", slot: CLOTH, rings: head.map(([y, r]) => ringY(y, r)), weights: head.map(([, , w]) => w) },
        arm(1),
        arm(-1),
    ]
}

/** "Hit": degrees about x a frame, back (the top toward -z) below 0. */
const HIT_SPINE = [0, -8, -14, -15, -11, -5, 0, 3, 2, 0.5, 0, 0]
const HIT_CHEST = [0, -5, -9, -10, -7, -3, 0, 2, 1, 0, 0, 0]

/** Builds the dummy into an empty mesh (`id`): the skeleton, a loft a part
 *  on its slot, the slots' names and colours, the parts' names, the clips.
 *  Throws with the engine's error on a refused op. */
export function buildDummy(id: string): void {
    const mesh = magerie.mesh!
    const run = (op: MeshOp) => {
        const out = mesh.apply(id, op)
        if (!out) throw new Error(`madeDummy: ${op.op}: ${mesh.lastError()}`)
        return out
    }
    run({ op: "skeleton", joints: [
        { name: "root", at: [0, 0, 0] },
        { name: "spine", parent: "root", at: [0, 0.9, 0] },
        { name: "chest", parent: "spine", at: DUMMY_CHEST },
        { name: "head", parent: "chest", at: [0, 1.52, 0] },
    ] })
    run({ op: "slots", set: [
        // Mid values: a weathered wood and an undyed canvas, never near white.
        { slot: WOOD, name: DUMMY_SLOTS[0], color: [0.36, 0.24, 0.15, 1] },
        { slot: CLOTH, name: DUMMY_SLOTS[1], color: [0.6, 0.5, 0.34, 1] },
    ] })
    const all = pieces()
    all.forEach((p, i) => {
        const made = run({ op: "loft", rings: p.rings, caps: "both", weights: p.weights })
        // The first piece is part 0, which an empty mesh's faces start in.
        run({ op: "part", part: i === 0 ? 0 : "new", faces: made.made.faces })
    })
    run({ op: "parts", set: all.map((p, i) => ({ part: i, name: p.name, slot: p.slot })) })
    const still = Array.from({ length: DUMMY_FPS + 1 }, () => aboutX(0))
    run({ op: "clip", name: "Idle", fps: DUMMY_FPS, loop: true, rotations: { spine: still } })
    run({ op: "clip", name: "Hit", fps: DUMMY_FPS, markers: { impact: 0 }, rotations: { spine: HIT_SPINE.map(aboutX), chest: HIT_CHEST.map(aboutX) } })
}

/** A new mesh holding the dummy; the caller releases it. */
export function madeDummy(): string {
    const id = magerie.mesh!.create()
    if (!id) throw new Error("madeDummy: no mesh engine")
    buildDummy(id)
    return id
}
