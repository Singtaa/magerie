// The made target dummy (test-helpers/madeDummy.ts) for the Scene editor's
// cast test: it builds from mesh ops alone, stands on the ground about
// 1.8 m tall, faces out on every face, has the chest joint (the impact
// socket) and both clips, and its Hit rocks the chest back and settles.

import { describe, test, expect, afterEach } from "./framework"
import { madeDummy, DUMMY_CHEST, DUMMY_FPS, DUMMY_HEIGHT, DUMMY_HIT_FRAMES, DUMMY_PARTS, DUMMY_SLOTS } from "./test-helpers/madeDummy"

const made: string[] = []
const dummy = () => {
    const id = madeDummy()
    made.push(id)
    return id
}

/** The chest joint's place at a moment of a clip. */
function chestAt(id: string, clip: string, time: number): [number, number, number] {
    const pose = magerie.mesh!.posed(id, clip, time)!
    const chest = magerie.mesh!.info(id)!.skeleton!.findIndex(j => j.name === "chest")
    const m = pose.joints.subarray(chest * 16, chest * 16 + 16)
    return [m[12], m[13], m[14]]
}

describe("the made target dummy", () => {
    afterEach(() => { for (const id of made.splice(0)) magerie.mesh!.release(id) })

    test("stands on the ground, about 1.8 m tall, centred, facing +z (no wider front to back than across)", () => {
        const info = magerie.mesh!.info(dummy())!
        const { min, max } = info.bounds!
        expect(Math.abs(min[1])).toBeLessThan(1e-4)
        expect(Math.abs(max[1] - DUMMY_HEIGHT)).toBeLessThan(0.01)
        expect(Math.abs(min[0] + max[0])).toBeLessThan(1e-3)
        expect(max[0] - min[0]).toBeGreaterThan(max[2] - min[2])
        expect(info.faces).toBeGreaterThan(100)
    })

    test("its parts are named, each on its slot: wood below, cloth above, in plain mid values", () => {
        const info = magerie.mesh!.info(dummy())!
        expect(info.parts!.map(p => p.name)).toEqual([...DUMMY_PARTS])
        expect(info.parts!.map(p => DUMMY_SLOTS[p.slot])).toEqual(["Wood", "Wood", "Cloth", "Cloth", "Cloth", "Cloth"])
        expect(info.parts!.every(p => p.faces > 0)).toBe(true)
        expect(info.slots.map(s => s.name)).toEqual([...DUMMY_SLOTS])
        // Mid values: they read under a low warm sun, never near white or black.
        for (const s of info.slots) {
            const luma = 0.2126 * s.color[0] + 0.7152 * s.color[1] + 0.0722 * s.color[2]
            expect(luma).toBeGreaterThan(0.2)
            expect(luma).toBeLessThan(0.65)
        }
    })

    test("every triangle faces out of its part", () => {
        const id = dummy()
        const a = magerie.mesh!.arrays(id)!
        const p = a.positions, t = a.triangles
        const sums = new Map<number, [number, number, number, number]>()
        for (let i = 0; i < t.length; i += 3) {
            const s = sums.get(a.triangleParts[i / 3]) ?? [0, 0, 0, 0]
            for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) s[c] += p[t[i + k] * 3 + c]
            s[3] += 3
            sums.set(a.triangleParts[i / 3], s)
        }
        const inward: number[] = []
        for (let i = 0; i < t.length; i += 3) {
            const v = (k: number) => [p[t[i + k] * 3], p[t[i + k] * 3 + 1], p[t[i + k] * 3 + 2]]
            const [A, B, C] = [v(0), v(1), v(2)]
            const u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], w = [C[0] - A[0], C[1] - A[1], C[2] - A[2]]
            const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]
            const s = sums.get(a.triangleParts[i / 3])!
            const out = [0, 1, 2].map(c => (A[c] + B[c] + C[c]) / 3 - s[c] / s[3])
            if (n[0] * out[0] + n[1] * out[1] + n[2] * out[2] <= 0) inward.push(a.triangleParts[i / 3])
        }
        expect([...new Set(inward)].map(part => DUMMY_PARTS[part])).toEqual([])
    })

    test("its rig: root, spine, chest at 1.3 m, head; every vertex weighted", () => {
        const id = dummy()
        const joints = magerie.mesh!.info(id)!.skeleton!
        expect(joints.map(j => j.name)).toEqual(["root", "spine", "chest", "head"])
        const rest = chestAt(id, "Idle", 0)
        expect(rest.map(x => Math.round(x * 1000) / 1000)).toEqual(DUMMY_CHEST)
        const w = magerie.mesh!.arrays(id)!.weights!
        for (let v = 0; v < w.length; v += 4) expect(Math.abs(w[v] + w[v + 1] + w[v + 2] + w[v + 3] - 1)).toBeLessThan(1e-4)
    })

    test("Idle: still, a second, looping; Hit: 12 frames, the chest rocks back, swings past rest and settles", () => {
        const id = dummy()
        const clips = magerie.mesh!.info(id)!.clips!
        const idle = clips.find(c => c.name === "Idle")!, hit = clips.find(c => c.name === "Hit")!
        expect([idle.loop, idle.fps, idle.length]).toEqual([true, DUMMY_FPS, 1])
        expect([hit.loop, hit.fps, hit.frames]).toEqual([false, DUMMY_FPS, DUMMY_HIT_FRAMES])
        expect(hit.markers).toEqual({ impact: 0 })
        const rest = chestAt(id, "Idle", 0)
        expect(chestAt(id, "Idle", 0.5)).toEqual(rest)
        const z = (f: number) => chestAt(id, "Hit", f / DUMMY_FPS)[2]
        // Back is -z (it faces +z).
        expect(z(3)).toBeLessThan(rest[2] - 0.05)
        expect(z(7)).toBeGreaterThan(rest[2])
        expect(Math.abs(z(DUMMY_HIT_FRAMES - 1) - rest[2])).toBeLessThan(1e-4)
    })
})
