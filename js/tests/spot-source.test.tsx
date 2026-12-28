// Spot/blemish removal auto-source picker (#339). pickCleanestSource scans a
// ring of candidate source discs around the click and returns the cleanest
// (lowest-variance) one. Here the left half is flat and the right half is a
// noisy checkerboard, so a click in the middle must pick a source on the flat
// (left) side. A click in the corner with a huge radius clips every candidate.

import { describe, test, expect } from "./framework"
import { pickCleanestSource } from "../src/node-graph/hooks/spotSource"

const W = 64
const H = 64

function makeImage(): { width: number; height: number; data: Uint8Array } {
    const data = new Uint8Array(W * H * 4)
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4
            // Left half: flat mid-gray. Right half: high-contrast checker (noisy).
            const v = x < W / 2 ? 128 : (((x + y) & 1) ? 30 : 230)
            data[i] = v; data[i + 1] = v; data[i + 2] = v; data[i + 3] = 255
        }
    }
    return { width: W, height: H, data }
}

describe("spot removal — auto-source picker", () => {
    test("picks a low-variance (flat) source over a noisy one", () => {
        const img = makeImage()
        // Click at the center; candidates fan out left (flat) and right (noisy).
        const src = pickCleanestSource(img, 32, 32, 4)
        expect(src).not.toBe(null)
        // The cleanest source is on the flat LEFT half.
        expect(src!.x).toBeLessThan(32)
    })

    test("returns null when every candidate is off-canvas", () => {
        const img = makeImage()
        // Click in the far corner with a huge radius -> all candidates clip out.
        const src = pickCleanestSource(img, 1, 1, 30)
        expect(src).toBe(null)
    })
})
