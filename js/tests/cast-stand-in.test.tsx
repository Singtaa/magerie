// The cast stand-in (cast-stand-in.ts): the body the Scene's cast tests
// stage in place of a game's, so its timing and its socket are pinned here.

import { describe, test, expect, afterEach } from "./framework"
import { CAST, CAST_SOCKET, IDLE, makeCastStandIn } from "./cast-stand-in"

describe("the cast stand-in", () => {
    const made: string[] = []
    afterEach(() => { for (const id of made.splice(0)) magerie.mesh!.release(id) })

    test("on the humanoid template, Cast frames 0-30 at 30 fps once, Idle looping, no markers (the release is the stage's event)", () => {
        const id = magerie.mesh!.create()!
        made.push(id)
        makeCastStandIn(id)
        const info = magerie.mesh!.info(id)!
        expect(info.skeleton!.length).toBe(79)
        const clips = Object.fromEntries(info.clips!.map(c => [c.name, c]))
        expect([clips.Cast.frames, clips.Cast.fps, clips.Cast.loop, clips.Cast.length]).toEqual([CAST.last + 1, 30, false, 1])
        expect([clips.Idle.frames, clips.Idle.loop]).toEqual([IDLE.last + 1, true])
        expect([clips.Cast.markers, clips.Idle.markers]).toEqual([{}, {}])
        expect(CAST.release).toBe(4)
        expect(clips.Cast.rotations).toEqual(["arm.L"])
        expect(clips.Cast.translations).toEqual([CAST_SOCKET])
        expect(clips.Idle.translations).toEqual([])
    })

    test("socket.cast.L hangs from hand.L in the palm", () => {
        const id = magerie.mesh!.create()!
        made.push(id)
        makeCastStandIn(id)
        const joints = magerie.mesh!.info(id)!.skeleton!
        const socket = joints.find(j => j.name === CAST_SOCKET)!
        const hand = joints.find(j => j.name === "hand.L")!
        expect(socket.parentId).toBe(hand.id)
        expect(Math.hypot(...[0, 1, 2].map(k => socket.at[k] - hand.at[k]))).toBeLessThan(0.05)
    })
})
