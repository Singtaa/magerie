// The Noise node through the PRODUCTION path: NativePipelineEngine -> the
// native C++ executor (ExecutorRegistry.cpp ExecuteNoise), not the JS
// definition's execute() that the unit tests call directly.
//
// Why this file exists: the #588 params (fractal, warp, lacunarity, Voronoi
// Cell) and the tileable flag were wired into the JS twin and the GPU kernel,
// and every unit test passed, while the native executor - the one the board
// actually runs - never read them. Fractal / Warp / Tileable were dead
// controls on the board for weeks. This drives the real engine and asserts
// each param CHANGES the pixels, so a param added to one twin and not the
// other fails here.

import { describe, test, expect, describeIf } from "./framework"
import { isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { ExecutableNode, NodeResolver } from "../src/pipeline"
import { getNodeRegistry } from "../src/nodes"
import type { NoiseParams } from "../src/node-types"

const W = 64
const H = 64

function makeNoiseNode(): ExecutableNode {
    const def = getNodeRegistry().get("noise")!
    return {
        id: "n1",
        type: "noise",
        x: 0,
        y: 0,
        label: "n1",
        inputs: def.ports.inputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        outputs: def.ports.outputs.map(p => ({ id: p.id, name: p.name, type: p.type })),
        params: { ...def.getDefaultParams(), type: "perlin", width: W, height: H },
    } as unknown as ExecutableNode
}

function baseParams(): NoiseParams {
    return { ...getNodeRegistry().get("noise")!.getDefaultParams(), type: "perlin", width: W, height: H } as NoiseParams
}

describeIf(isGPUAvailable(), "noise - native executor honours every schema param", () => {
    let engine: NativePipelineEngine
    let executed = 0

    function setup(): void {
        const registry = getNodeRegistry()
        const resolver: NodeResolver = { getDefinition: (type) => registry.get(type) }
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver)
        engine.setGraph([makeNoiseNode()], [])
        engine.on("nodeComplete", (r: { fromCache?: boolean }) => { if (!r.fromCache) executed++ })
    }

    function grab(): string {
        const out = engine.getNodeOutput("n1", "out-image")
        if (!out || out.type !== "image") throw new Error(`noise output is ${out?.type ?? "missing"}`)
        if (!out.handle.isGPU) throw new Error("noise output is a CPU handle; the native executor always emits GPU")
        const rb = magerie.gpu!.readbackTexture(out.handle.textureId)
        if (!rb) throw new Error("readback failed")
        return Array.from(new Uint8Array(rb.data)).join(",")
    }

    /** Render defaults, then defaults + patch; return whether pixels changed
     *  and confirm the node actually re-executed (liveness). */
    async function changes(patch: Partial<NoiseParams>): Promise<boolean> {
        engine.updateNodeParams("n1", baseParams())
        await engine.execute()
        const before = grab()
        const ran = executed
        engine.updateNodeParams("n1", patch)
        await engine.execute()
        expect(executed - ran).toBe(1)
        return grab() !== before
    }

    test("the pre-#588 params still change the output (control)", async () => {
        setup()
        try {
            expect(await changes({ seed: 999 })).toBe(true)
            expect(await changes({ scale: 20 })).toBe(true)
            expect(await changes({ octaves: 1 })).toBe(true)
            expect(await changes({ persistence: 0.9 })).toBe(true)
            expect(await changes({ type: "voronoi" })).toBe(true)
        } finally {
            engine.dispose()
        }
    })

    test("#588: fractal, warp, lacunarity and Voronoi Cell reach the kernel", async () => {
        setup()
        try {
            expect(await changes({ fractal: "ridged" })).toBe(true)
            expect(await changes({ fractal: "billow" })).toBe(true)
            expect(await changes({ warp: 1 })).toBe(true)
            expect(await changes({ lacunarity: 3.5 })).toBe(true)
            // Cell vs F1 on the same seed: flat facets vs a distance field.
            engine.updateNodeParams("n1", { ...baseParams(), type: "voronoi", octaves: 1, voronoiMode: "f1" })
            await engine.execute()
            const f1 = grab()
            engine.updateNodeParams("n1", { voronoiMode: "cell" })
            await engine.execute()
            expect(grab()).not.toBe(f1)
        } finally {
            engine.dispose()
        }
    })

    test("tileable reaches the kernel, and the tiled output is periodic", async () => {
        setup()
        try {
            expect(await changes({ tile: true, scale: 6.3 })).toBe(true)
            // Periodicity through the production path: a one-period offset
            // reproduces the tiled image (the direct-kernel version of this
            // check lives in noise-tileable.test.tsx).
            engine.updateNodeParams("n1", { ...baseParams(), tile: true, scale: 6.3, lacunarity: 2.3, warp: 0.5 })
            await engine.execute()
            const here = grab().split(",").map(Number)
            engine.updateNodeParams("n1", { offsetX: 1 })
            await engine.execute()
            const shifted = grab().split(",").map(Number)
            let worst = 0
            for (let i = 0; i < here.length; i++) worst = Math.max(worst, Math.abs(here[i] - shifted[i]))
            expect(worst).toBeLessThanOrEqual(1)
        } finally {
            engine.dispose()
        }
    })

    test("scaleLock: locked ignores a stale scaleY, unlocked honours it", async () => {
        setup()
        try {
            engine.updateNodeParams("n1", { ...baseParams(), scale: 6, scaleY: 6, scaleLock: true })
            await engine.execute()
            const iso = grab()
            engine.updateNodeParams("n1", { scaleY: 40 })
            await engine.execute()
            expect(grab()).toBe(iso)
            engine.updateNodeParams("n1", { scaleLock: false })
            await engine.execute()
            expect(grab()).not.toBe(iso)
        } finally {
            engine.dispose()
        }
    })

    test("turbulence / ridged reach the kernel as simplex + the forced fold", async () => {
        setup()
        try {
            // The kinds must fold through the NATIVE path (production), not
            // just the JS twin: turbulence = |s| per octave (billow on the
            // 0..1-normalised octave), ridged = (1-|s|)^2.
            engine.updateNodeParams("n1", { ...baseParams(), type: "simplex", octaves: 3 })
            await engine.execute()
            const simplexPlain = grab()
            engine.updateNodeParams("n1", { ...baseParams(), type: "turbulence", octaves: 3 })
            await engine.execute()
            const turbulence = grab()
            expect(turbulence).not.toBe(simplexPlain)
            engine.updateNodeParams("n1", { ...baseParams(), type: "simplex", octaves: 3, fractal: "billow" })
            await engine.execute()
            expect(grab()).toBe(turbulence)
            // A stray fractal value on the kind is ignored - the fold IS the kind.
            engine.updateNodeParams("n1", { ...baseParams(), type: "turbulence", octaves: 3, fractal: "ridged" })
            await engine.execute()
            expect(grab()).toBe(turbulence)

            engine.updateNodeParams("n1", { ...baseParams(), type: "ridged", octaves: 3 })
            await engine.execute()
            const ridged = grab()
            expect(ridged).not.toBe(turbulence)
            engine.updateNodeParams("n1", { ...baseParams(), type: "simplex", octaves: 3, fractal: "ridged" })
            await engine.execute()
            expect(grab()).toBe(ridged)
        } finally {
            engine.dispose()
        }
    })

    test("#1144: Persistence 0 means 0, so extra octaves weigh nothing", async () => {
        // Persistence 0 is the slider minimum, on both platforms. Amplitudes
        // 1, 0, 0, 0 normalise to the base octave alone, so 4 octaves at 0
        // equal 1 octave, and differ from 4 at 0.5.
        setup()
        try {
            engine.updateNodeParams("n1", { ...baseParams(), octaves: 1, persistence: 0 })
            await engine.execute()
            const one = grab()
            engine.updateNodeParams("n1", { octaves: 4 })
            await engine.execute()
            expect(grab()).toBe(one)
            engine.updateNodeParams("n1", { persistence: 0.5 })
            await engine.execute()
            expect(grab()).not.toBe(one)
        } finally {
            engine.dispose()
        }
    })

    test("aspect only matters on a non-square output", async () => {
        setup()
        try {
            // Square output: square vs stretch are the same frequency.
            expect(await changes({ aspect: "stretch" })).toBe(false)
            // Wide output: square derives scaleY from the aspect, stretch keeps
            // the normalized-uv sampling - different pixels.
            engine.updateNodeParams("n1", { ...baseParams(), width: 128, height: 32, aspect: "square" })
            await engine.execute()
            const square = grab()
            engine.updateNodeParams("n1", { aspect: "stretch" })
            await engine.execute()
            expect(grab()).not.toBe(square)
        } finally {
            engine.dispose()
        }
    })
})
