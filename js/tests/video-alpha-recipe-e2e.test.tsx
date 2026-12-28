// Alpha semantics of the Video Render bake (#419 V2m). Reproduces the user's
// recipe - Noise -> Channel Shuffle (Alpha <- Red) -> [premultiplyAlpha] - and
// DOCUMENTS what each toggle state produces, applying the SAME split the bake
// applies (unpremultiplyColor + alphaToMatte).
//
//   Alpha OFF  -> the shuffle only rewrote ALPHA; RGB is untouched, and an opaque
//                 bake DISCARDS alpha, so the output is plain noise (the shuffle
//                 looks ignored). This is what the user hit.
//   Alpha ON, no premultiply -> Channel Shuffle wrote A without re-premultiplying
//                 RGB, so unpremultiplyColor divides RGB by A and WASHES the noise
//                 to white (color stream ~255; only the matte carries the noise).
//   Alpha ON, WITH a premultiplyAlpha node -> RGB is re-premultiplied by the new
//                 alpha, so unpremultiplyColor RECOVERS the noise: the color stream
//                 tracks the noise and the matte fades it to transparent. The fix.

import { describeIf, test, expect } from "./framework"
import { createMockContext } from "./test-helpers"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { ExecutionContext, NodeOutput, GPUContext } from "../src/pipeline"
import { unpremultiplyColor, alphaToMatte } from "../src/video"
import { channelShuffleNode } from "../src/nodes/filters/channelShuffle"
import { premultiplyAlphaNode } from "../src/nodes/filters/premultiplyAlpha"

const W = 64, H = 64

function ctxWithInput(gpu: GPUContext, input: NodeOutput): ExecutionContext {
    return createMockContext({
        nodeId: "n",
        getInput: (id: string) => id === "in-image" ? input : null,
        outputSize: { width: W, height: H },
        gpu,
    })
}
function texOf(out: NodeOutput): string | null { return out.type === "image" ? out.handle.textureId : null }
function imageOut(textureId: string): NodeOutput { return { type: "image", handle: { id: "h", width: W, height: H, refCount: 1, textureId, isGPU: true } } }

describeIf(isGPUAvailable(), "Video Render alpha semantics (#419 V2m)", () => {
    test("Shuffle A<-R: opaque bake = plain noise; unpremul washes to white; premultiplyAlpha recovers the noise", async () => {
        const gpu = createGPUContext()!
        // Grayscale-ish noise, opaque alpha 255.
        const noiseTex = gpu.createNoiseTexture(W, H, 0, 8, 7, 4, 0.5)
        expect(noiseTex.length > 0).toBe(true)
        const noiseRB = gpu.readbackTexture(noiseTex)!
        expect(noiseRB).not.toBe(undefined)

        // Channel Shuffle: Alpha <- Red (the user's setting), RGB pass-through.
        const shuffle = await channelShuffleNode.execute({ outR: "r", outG: "g", outB: "b", outA: "r" }, ctxWithInput(gpu, imageOut(noiseTex)))
        const shuffleTex = texOf(shuffle[0].output)!
        expect(shuffleTex).toBeTruthy()
        const shuffleRB = gpu.readbackTexture(shuffleTex)!

        // --- Alpha OFF documentation: RGB is untouched (only alpha changed), so an
        //     opaque bake shows plain noise. Alpha now equals the red channel. ---
        let rgbSame = 0, alphaIsRed = 0, samples = 0
        for (let i = 0; i < shuffleRB.data.length; i += 4 * 8) {
            samples++
            if (Math.abs(shuffleRB.data[i] - noiseRB.data[i]) <= 2) rgbSame++
            if (Math.abs(shuffleRB.data[i + 3] - noiseRB.data[i]) <= 2) alphaIsRed++
        }
        expect(rgbSame / samples > 0.98).toBe(true)      // RGB unchanged -> opaque bake = plain noise
        expect(alphaIsRed / samples > 0.98).toBe(true)   // alpha now carries the noise

        // Mid-range pixels (avoid extremes where wash/recover are trivial).
        const mid: number[] = []
        for (let i = 0; i < noiseRB.data.length; i += 4) {
            const r = noiseRB.data[i]
            if (r >= 40 && r <= 215) mid.push(i)
        }
        expect(mid.length > 50).toBe(true)
        const avg = (arr: Uint8Array, idxs: number[]) => idxs.reduce((s, i) => s + arr[i], 0) / idxs.length

        // Alpha ON, NO premultiply: unpremultiplyColor washes the color to white.
        const colorNoPremul = unpremultiplyColor(shuffleRB.data, W, H)
        const matte = alphaToMatte(shuffleRB.data, W, H)
        expect(avg(colorNoPremul, mid) > 235).toBe(true)         // color stream washed to ~white
        expect(Math.abs(avg(matte, mid) - avg(noiseRB.data, mid)) < 6).toBe(true)   // matte IS the noise

        // Alpha ON, WITH premultiplyAlpha: the color recovers the noise.
        const premul = await premultiplyAlphaNode.execute({ mode: "premultiply" }, ctxWithInput(gpu, imageOut(shuffleTex)))
        const premulRB = gpu.readbackTexture(texOf(premul[0].output)!)!
        const colorPremul = unpremultiplyColor(premulRB.data, W, H)
        // Recovered color tracks the noise (NOT washed white) and is much darker
        // than the un-premultiplied wash.
        const recovered = avg(colorPremul, mid)
        expect(recovered < 215).toBe(true)                       // not washed to white
        expect(recovered < avg(colorNoPremul, mid) - 40).toBe(true)   // clearly un-washed vs no-premul
        let close = 0
        for (const i of mid) if (Math.abs(colorPremul[i] - noiseRB.data[i]) <= 12) close++
        expect(close / mid.length > 0.8).toBe(true)              // color ~= the original noise

        gpu.releaseTexture(noiseTex); gpu.releaseTexture(shuffleTex); gpu.releaseTexture(texOf(premul[0].output)!)
    })
})
