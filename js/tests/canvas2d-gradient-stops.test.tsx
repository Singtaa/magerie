// A Canvas 2D gradient keeps every color stop, at its own offset (#841).

import { describeIf, test, expect, beforeEach } from "./framework"
import { CanvasRenderingContext2D } from "../src/canvas2d"
import { _resetCanvasWarningsForTests } from "../src/canvas2d/testing"
import type { CanvasGradient } from "../src/canvas2d"
import { createGPUContext, isGPUAvailable, type GPUContext } from "../src/pipeline"

const W = 120, H = 20

describeIf(isGPUAvailable(), "Canvas 2D: gradient stops (#841)", () => {
    let gpu: GPUContext

    beforeEach(() => {
        _resetCanvasWarningsForTests()
        gpu = createGPUContext()!
    })

    /** Fills the canvas with a left-to-right gradient; returns RGB at x. */
    function fill(addStops: (g: CanvasGradient) => void): (x: number) => [number, number, number] {
        const out = gpu.createBlankTexture(W, H, 0, 0, 0, 0)
        const ctx = new CanvasRenderingContext2D(gpu, { outputTextureId: out, width: W, height: H })
        const grad = ctx.createLinearGradient(0, 0, W, 0)
        addStops(grad)
        ctx.fillStyle = grad
        ctx.fillRect(0, 0, W, H)
        const id = ctx.getTextureId()
        const rb = gpu.readbackTexture(id)!
        gpu.releaseTexture(id)
        const y = Math.floor(H / 2)
        return x => {
            const i = (y * rb.width + Math.round(x)) * 4
            return [rb.data[i], rb.data[i + 1], rb.data[i + 2]]
        }
    }

    test("a three-stop gradient passes through its middle stop", () => {
        const at = fill(g => {
            g.addColorStop(0, "red")
            g.addColorStop(0.5, "lime")
            g.addColorStop(1, "blue")
        })
        // Liveness: the ends are the end colours.
        expect(at(1)[0]).toBeGreaterThan(200)
        expect(at(W - 2)[2]).toBeGreaterThan(200)
        const [r, g, b] = at(W / 2)
        expect(g).toBeGreaterThan(200)
        expect(r).toBeLessThan(60)
        expect(b).toBeLessThan(60)
    })

    test("stops sit at their own offsets: solid before the first, after the last", () => {
        const at = fill(g => {
            g.addColorStop(0.25, "red")
            g.addColorStop(0.75, "blue")
        })
        const left = at(W * 0.1)
        const right = at(W * 0.9)
        expect(left[0]).toBeGreaterThan(240)
        expect(left[2]).toBeLessThan(15)
        expect(right[2]).toBeGreaterThan(240)
        expect(right[0]).toBeLessThan(15)
    })

    test("stops added out of order are sorted by offset", () => {
        const at = fill(g => {
            g.addColorStop(1, "blue")
            g.addColorStop(0, "red")
        })
        expect(at(1)[0]).toBeGreaterThan(200)
        expect(at(1)[2]).toBeLessThan(60)
        expect(at(W - 2)[2]).toBeGreaterThan(200)
    })
})
