// Scale X / Scale Y lock on the Noise node - the first user of
// SliderParameterSchema.link + the hidden lock param.
//
// Contract: locked (default) the Scale Y row mirrors Scale X and a gesture on
// it writes `scale`, so there is one param write and one undo entry;
// unlocking first copies the shared value into `scaleY` (no jump) and then
// flips the lock; unlocked, a gesture on the row writes `scaleY`. A doc saved
// before the lock existed has no `scaleLock`: equal values read as locked,
// a dialed scaleY reads as unlocked, so no old document changes meaning.

import { describe, test, expect, mountTestHarness, getElement, click, elementExists, dragFromTo, getText } from "./framework"
import { createMockContext } from "./test-helpers"
import { NodeParameters } from "../src/node-graph"
import { noiseNode } from "../src/nodes"
import type { NoiseParams } from "../src/node-types"
import type { ExecutionContext } from "../src/pipeline"

interface Write { key: string; value: unknown; interim?: boolean }

function mount(params: Record<string, unknown>): Write[] {
    const writes: Write[] = []
    mountTestHarness(
        <NodeParameters
            nodeId="n1"
            nodeType="noise"
            params={params}
            onChange={(key, value, phase) => writes.push({ key, value, interim: phase === undefined ? undefined : phase === "live" })}
        />,
    )
    return writes
}

function defaults(): Record<string, unknown> {
    return { ...noiseNode.getDefaultParams() } as unknown as Record<string, unknown>
}

/** A short drag ending at `fraction` of the track: a press alone writes nothing. */
function dragTrack(testID: string, fraction: number): void {
    const rect = getElement(testID)!.getScreenRect()
    const x = rect.x + rect.width * fraction
    const y = rect.y + rect.height / 2
    dragFromTo(x - 8, y, x, y)
}

describe("noise scale lock - schema", () => {
    test("Scale Y links to Scale X through the hidden scaleLock, default on", () => {
        const y = noiseNode.parameters!.scaleY as { link?: { param: string; lockParam: string } }
        expect(y.link).toEqual({ param: "scale", lockParam: "scaleLock" })
        const lock = noiseNode.parameters!.scaleLock as { hidden?: boolean; default: boolean }
        expect(lock.hidden).toBe(true)
        expect(lock.default).toBe(true)
        expect(noiseNode.getDefaultParams().scaleLock).toBe(true)
    })

    test("the hidden lock param renders no row of its own", () => {
        mount(defaults())
        expect(elementExists("toggle-control-n1-scaleLock")).toBe(false)
        // ...but both sliders and the lock icon do.
        expect(elementExists("param-track-n1-scale")).toBe(true)
        expect(elementExists("param-track-n1-scaleY")).toBe(true)
        expect(elementExists("param-lock-n1-scaleY-locked")).toBe(true)
    })
})

describe("noise scale lock - panel behaviour", () => {
    test("locked: the Scale Y row shows Scale X's value and writes scale", () => {
        const writes = mount({ ...defaults(), scale: 24, scaleY: 8 })
        expect(getText("driven-value-n1-scaleY")).toBe("24.0")
        dragTrack("param-track-n1-scaleY", 0.5)
        expect(writes.length).toBeGreaterThan(0)
        expect(writes.every(w => w.key === "scale")).toBe(true)
        // No write ever targets scaleY while locked - one param, one undo entry.
        expect(writes.some(w => w.key === "scaleY")).toBe(false)
    })

    test("unlocking copies the shared value into scaleY, then flips the lock", () => {
        const writes = mount({ ...defaults(), scale: 24, scaleY: 8 })
        click("param-lock-n1-scaleY-locked")
        expect(writes.map(w => [w.key, w.value])).toEqual([["scaleY", 24], ["scaleLock", false]])
    })

    test("unlocked: the row shows its own value, writes scaleY, and the icon reads unlocked", () => {
        const writes = mount({ ...defaults(), scale: 24, scaleY: 8, scaleLock: false })
        expect(elementExists("param-lock-n1-scaleY-unlocked")).toBe(true)
        expect(getText("driven-value-n1-scaleY")).toBe("8.0")
        dragTrack("param-track-n1-scaleY", 0.5)
        expect(writes.length).toBeGreaterThan(0)
        expect(writes.every(w => w.key === "scaleY")).toBe(true)
        // Re-locking is a single lock write (nothing to copy).
        click("param-lock-n1-scaleY-unlocked")
        expect(writes[writes.length - 1]).toEqual({ key: "scaleLock", value: true, interim: undefined })
    })

    test("legacy docs without scaleLock: equal values read locked, a dialed Y reads unlocked", () => {
        const equal = defaults()
        delete equal.scaleLock
        mount({ ...equal, scale: 8, scaleY: 8 })
        expect(elementExists("param-lock-n1-scaleY-locked")).toBe(true)

        const dialed = defaults()
        delete dialed.scaleLock
        mount({ ...dialed, scale: 8, scaleY: 30 })
        expect(elementExists("param-lock-n1-scaleY-unlocked")).toBe(true)
        expect(getText("driven-value-n1-scaleY")).toBe("30.0")
    })
})

// The executor twin (JS definition; the native ExecuteNoise mirrors it and is
// covered through the engine in noise-native-executor.test.tsx).
describe("noise scale lock - executor", () => {
    function ctx(w: number, h: number): ExecutionContext {
        return createMockContext({ nodeId: "n", outputSize: { width: w, height: h } })
    }

    async function render(params: Partial<NoiseParams>): Promise<string> {
        const p = { ...noiseNode.getDefaultParams(), type: "perlin", width: 16, height: 16, ...params } as NoiseParams
        const out = await noiseNode.execute(p, ctx(16, 16))
        const img = out[0].output
        if (img.type !== "image" || img.handle.isGPU) throw new Error("expected a CPU image")
        return Array.from(img.handle.data!).join(",")
    }

    test("locked ignores a stale scaleY; unlocked honours it; absent falls back to equality", async () => {
        const iso = await render({ scale: 6, scaleY: 6 })
        // Locked with a stale (different) scaleY still renders isotropic.
        expect(await render({ scale: 6, scaleY: 40, scaleLock: true })).toBe(iso)
        // Unlocked with the same stale value renders anisotropic.
        const aniso = await render({ scale: 6, scaleY: 40, scaleLock: false })
        expect(aniso).not.toBe(iso)
        // Absent lock: the legacy equality rule (a dialed Y wins).
        expect(await render({ scale: 6, scaleY: 40, scaleLock: undefined })).toBe(aniso)
        expect(await render({ scale: 6, scaleY: 6, scaleLock: undefined })).toBe(iso)
    })
})
