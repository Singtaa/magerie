// #587 material channel retains (review round, 2026-08-22).
//
// The channel set published to the playback store is a map of TEXTURE IDS, but
// it was stored with no display-layer retain, under a comment inherited from
// the video-descriptor map next to it saying "pure data, no retain/release:
// nothing GPU-side rides these". That stopped being true the moment #587
// stored texture ids there.
//
// Each channel is its own byte-budgeted cache entry. A Material node with 4K
// channels sitting untouched while other work pushes the cache past its budget
// gets its entries evicted; useImageExport has already captured the id map (and
// captures it before showSaveDialog on the un-pathed route), so the export then
// calls exportTexture on dead ids and every channel fails - reported to the
// user as an I/O error, on a material that is visibly on screen.
//
// The retain BALANCE is the part that can leak, so it is tested directly rather
// than through a mounted pipeline: reproducing the failure end to end would
// mean manufacturing cache pressure, and the counting mock below pins the
// invariant more precisely than that would.

import { describe, test, expect } from "./framework"
import { swapRetainedTextureSet } from "../src/pipeline"

function counter() {
    const refs = new Map<string, number>()
    return {
        refs,
        retainTexture: (id: string) => refs.set(id, (refs.get(id) ?? 0) + 1),
        releaseTexture: (id: string) => refs.set(id, (refs.get(id) ?? 0) - 1),
        net: (id: string) => refs.get(id) ?? 0,
    }
}

describe("material channel texture retains stay balanced (#587)", () => {
    test("publishing a set retains every id once", () => {
        const gpu = counter()
        const held = new Map<string, string[]>()
        swapRetainedTextureSet(gpu, held, "mat1", ["alb", "nrm", "rough"])
        expect(gpu.net("alb")).toBe(1)
        expect(gpu.net("nrm")).toBe(1)
        expect(gpu.net("rough")).toBe(1)
        expect(held.get("mat1")).toEqual(["alb", "nrm", "rough"])
    })

    test("replacing a set releases exactly what it held", () => {
        const gpu = counter()
        const held = new Map<string, string[]>()
        swapRetainedTextureSet(gpu, held, "mat1", ["a1", "n1"])
        swapRetainedTextureSet(gpu, held, "mat1", ["a2", "n2"])
        expect(gpu.net("a1")).toBe(0)
        expect(gpu.net("n1")).toBe(0)
        expect(gpu.net("a2")).toBe(1)
        expect(gpu.net("n2")).toBe(1)
    })

    test("an id carried across a re-publish never drops to zero in between", () => {
        // The reason retain runs BEFORE release. If the order flipped, an
        // unchanged normal map would hit refcount 0 between the two calls and
        // the cache would free it - so the "new" id would already be dead.
        const gpu = counter()
        const held = new Map<string, string[]>()
        const trough: number[] = []
        const watched = {
            retainTexture: (id: string) => { gpu.retainTexture(id); trough.push(gpu.net("keep")) },
            releaseTexture: (id: string) => { gpu.releaseTexture(id); trough.push(gpu.net("keep")) },
        }
        swapRetainedTextureSet(watched, held, "mat1", ["keep", "old"])
        trough.length = 0
        swapRetainedTextureSet(watched, held, "mat1", ["keep", "new"])

        // Liveness: the swap really did work, so the min below is over real
        // samples rather than an empty array.
        expect(trough.length).toBeGreaterThan(2)
        expect(Math.min(...trough)).toBeGreaterThan(0)
        expect(gpu.net("keep")).toBe(1)
        expect(gpu.net("old")).toBe(0)
    })

    test("a duplicated id is retained and released once per occurrence", () => {
        // One handle wired to two channel ports. Storing a Set here would
        // release once for two retains and leak the texture forever.
        const gpu = counter()
        const held = new Map<string, string[]>()
        swapRetainedTextureSet(gpu, held, "mat1", ["shared", "shared"])
        expect(gpu.net("shared")).toBe(2)
        swapRetainedTextureSet(gpu, held, "mat1")
        expect(gpu.net("shared")).toBe(0)
    })

    test("clearing a node with no set held is a no-op, not a stray release", () => {
        const gpu = counter()
        const held = new Map<string, string[]>()
        swapRetainedTextureSet(gpu, held, "never-published")
        expect(gpu.refs.size).toBe(0)
        expect(held.size).toBe(0)
    })
})
