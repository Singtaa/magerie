// A kernel never runs ahead of the compute batch it reads from (#945).
//
// A pipeline slice encodes its native kernels into one command buffer, the
// thread's compute batch, and commits it when the slice ends. Metal runs
// command buffers on a queue in the order they are COMMITTED, so a kernel
// that takes a buffer of its own and commits it while the batch is still
// open runs first, and reads a texture the batch has not written yet.
//
// Three ways in, one test each:
//   - on the slice's own thread: a native Blend whose inputs differ in size
//     stretches one with ResizeTexture, which ignored the batch;
//   - across threads: a JS executor off the eval thread is posted to main
//     while the slice, and its batch, go on. The park hook holds the slice
//     open there, as a preempted worker does (#980);
//   - a JS executor called inside a slice on main (executeSlice, a pipeline
//     with no eval lane): the slice's batch is open around the call, and the
//     executor's readback and its own kernel must see what the batch wrote.
//     The dispatch commits the batch before any JS executor runs (#945); this
//     pins that for the same-thread read #452 raised.
//
// The reference for each is the same op run from here once everything has
// settled, when no batch is open.

import { describe, test, expect, skip, missing, settle, wallSleep, readTexture, diffPixels, type Pixels } from "./framework"
import type { NativeNodePortOutput } from "../src/magerie"

type Pipe = NonNullable<ReturnType<NonNullable<typeof magerie.pipeline>["create"]>>

/** Fails unless `got` matches `want` within 1 per channel. */
function expectSame(got: string, want: string, what: string): void {
    const d = diffPixels(readTexture(got), readTexture(want), 1)
    if (d.count > 0) throw new Error(`${what}: ${d.count} pixel(s) off, by up to ${d.maxDelta}, in ${JSON.stringify(d.bounds)}`)
}

/** Distinct red values: a liveness check that a picture is not one flat fill. */
function distinctReds(px: Pixels): number {
    const seen = new Set<number>()
    for (let i = 0; i < px.data.length; i += 4) seen.add(px.data[i])
    return seen.size
}

function output(p: Pipe, nodeId: string): string {
    const out = p.getNodeOutput(nodeId, "out-image")
    if (!out?.textureId) throw new Error(`${nodeId} has no texture output (state ${p.getNodeState(nodeId)})`)
    return out.textureId
}

/** How long the park hook holds the slice after its post to main. */
const PARK_MS = 40

/** Ticks until every node is clean, on the wall clock: a tick returns before
 *  a slow slice ends, and a first compute resize on D3D11 compiles its shader,
 *  so a count of ticks ran out on Windows with the Blend still executing. */
async function tickUntilClean(p: Pipe, ids: string[]): Promise<void> {
    const t0 = Date.now()
    let ticks = 0
    await settle(`${ids.join(", ")} clean`, () => {
        p.tickForTests()
        ticks++
        return ids.every(id => p.getNodeState(id) === "clean")
    }, { budgetMs: 10000, diagnose: () => `${ticks} ticks: ` + ids.map(id => `${id}=${p.getNodeState(id)}`).join(", ") })
    console.log(`[#945] ${ids.join(", ")} clean after ${Date.now() - t0} ms, ${ticks} ticks`)
}

describe("a kernel never runs ahead of the open compute batch (#945)", () => {
    test("a Blend's stretched input is the Blur the same slice wrote", async () => {
        if (!magerie.pipeline || !magerie.graph) throw new Error("magerie.pipeline / magerie.graph not bound")
        const gpu = magerie.gpu
        if (!gpu) return skip(missing("gpu"))
        const g = magerie.graph.create()!
        const p = magerie.pipeline.create({ autoExecute: true, debounceMs: 0 })!
        const temps: string[] = []
        try {
            p.setNativeExecutorsEnabled(true)
            // The 32x32 input comes first, so it sets the Blend's size and
            // the Blur's 64x64 is the one stretched.
            g.addNode({ id: "small", type: "noise", x: 0, y: 0, params: { type: "white", width: 32, height: 32, seed: 3 } })
            g.addNode({ id: "src", type: "noise", x: 0, y: 100, params: { type: "white", width: 64, height: 64, seed: 7 } })
            g.addNode({ id: "blur", type: "blur", x: 200, y: 100, params: { radius: 6, quality: "high" } })
            g.addNode({ id: "mix", type: "blend", x: 400, y: 0, params: { mode: "normal", opacity: 1 } })
            g.connect({ id: "c1", fromNodeId: "src", fromPortId: "out-image", toNodeId: "blur", toPortId: "in-image" })
            g.connect({ id: "c2", fromNodeId: "small", fromPortId: "out-image", toNodeId: "mix", toPortId: "in-a" })
            g.connect({ id: "c3", fromNodeId: "blur", fromPortId: "out-image", toNodeId: "mix", toPortId: "in-b" })
            p.setExecutorCallback((req): { outputs: NativeNodePortOutput[] } => {
                throw new Error(`${req.nodeType} reached the JS executor; this graph is all native`)
            })
            p.bindGraph(g.id)
            p.markNodeDirty("small")
            p.markNodeDirty("src")
            p.requestExecution()
            await tickUntilClean(p, ["small", "src", "blur", "mix"])

            const blurred = output(p, "blur")
            const stretched = gpu.resizeTexture(blurred, 32, 32)
            temps.push(stretched)
            const want = gpu.blendTextures(output(p, "small"), stretched, 0, 1)
            temps.push(want)
            // Liveness: the Blur is a picture, not a flat fill that a stale
            // or empty read could match by chance.
            expect(distinctReds(readTexture(blurred))).toBeGreaterThan(8)
            expectSame(output(p, "mix"), want, "the Blend against blend(small, resize(blur))")
        } finally {
            for (const t of temps) gpu.releaseTexture(t)
            p.release()
            g.release()
        }
    })

    test("a JS executor posted to main reads what the slice's batch wrote", async () => {
        if (!magerie.pipeline || !magerie.graph) throw new Error("magerie.pipeline / magerie.graph not bound")
        const gpu = magerie.gpu
        if (!gpu) return skip(missing("gpu"))
        const g = magerie.graph.create()!
        const p = magerie.pipeline.create({ autoExecute: true, debounceMs: 0 })!
        const temps: string[] = []
        let ranOn = ""
        try {
            p.setNativeExecutorsEnabled(true)
            g.addNode({ id: "src", type: "noise", x: 0, y: 0, params: { type: "white", width: 64, height: 64, seed: 11 } })
            g.addNode({ id: "blur", type: "blur", x: 200, y: 0, params: { radius: 6, quality: "high" } })
            // No native twin: the slice posts it to main and parks.
            g.addNode({ id: "js", type: "colorAdjust", x: 400, y: 0, params: {} })
            g.connect({ id: "c1", fromNodeId: "src", fromPortId: "out-image", toNodeId: "blur", toPortId: "in-image" })
            g.connect({ id: "c2", fromNodeId: "blur", fromPortId: "out-image", toNodeId: "js", toPortId: "in-image" })
            p.setExecutorCallback((req): { outputs: NativeNodePortOutput[] } => {
                if (req.nodeId !== "js") throw new Error(`${req.nodeType} reached the JS executor`)
                ranOn = req.inputs[0]?.textureId ?? ""
                const inverted = gpu.applyInvert(ranOn, 0)
                return { outputs: [{ portId: "out-image", textureId: inverted, valueJson: "", byteSize: 64 * 64 * 4 }] }
            })
            p.bindGraph(g.id)
            const held0 = magerie._pipelineParkDelayForTests(PARK_MS)
            p.markNodeDirty("src")
            p.requestExecution()
            await tickUntilClean(p, ["src", "blur", "js"])
            // The nodes read clean while the held slice is still parked: let it
            // end and commit, so the reads below come after all of its work.
            await wallSleep(PARK_MS * 2)
            p.tickForTests()
            const held = magerie._pipelineParkDelayForTests(0) - held0

            // Liveness: the slice was held after the post, the JS executor
            // ran on the Blur's texture, and that texture is a picture.
            expect(held).toBeGreaterThan(0)
            expect(ranOn).toBe(output(p, "blur"))
            expect(distinctReds(readTexture(ranOn))).toBeGreaterThan(8)
            const want = gpu.applyInvert(ranOn, 0)
            temps.push(want)
            expectSame(output(p, "js"), want, "the JS executor's invert against invert(blur)")
        } finally {
            magerie._pipelineParkDelayForTests(0)
            for (const t of temps) gpu.releaseTexture(t)
            p.release()
            g.release()
        }
    })

    test("a JS executor inside a slice on main reads back what the batch wrote", () => {
        if (!magerie.pipeline || !magerie.graph) throw new Error("magerie.pipeline / magerie.graph not bound")
        const gpu = magerie.gpu
        if (!gpu) return skip(missing("gpu"))
        const g = magerie.graph.create()!
        const p = magerie.pipeline.create({ autoExecute: false, debounceMs: 0 })!
        const temps: string[] = []
        let ranOn = ""
        const inside: { px?: Pixels } = {}
        try {
            p.setNativeExecutorsEnabled(true)
            g.addNode({ id: "src", type: "noise", x: 0, y: 0, params: { type: "white", width: 64, height: 64, seed: 13 } })
            g.addNode({ id: "blur", type: "blur", x: 200, y: 0, params: { radius: 6, quality: "high" } })
            g.addNode({ id: "js", type: "colorAdjust", x: 400, y: 0, params: {} })
            g.connect({ id: "c1", fromNodeId: "src", fromPortId: "out-image", toNodeId: "blur", toPortId: "in-image" })
            g.connect({ id: "c2", fromNodeId: "blur", fromPortId: "out-image", toNodeId: "js", toPortId: "in-image" })
            p.setExecutorCallback((req): { outputs: NativeNodePortOutput[] } => {
                if (req.nodeId !== "js") throw new Error(`${req.nodeType} reached the JS executor`)
                ranOn = req.inputs[0]?.textureId ?? ""
                inside.px = readTexture(ranOn)
                const inverted = gpu.applyInvert(ranOn, 0)
                return { outputs: [{ portId: "out-image", textureId: inverted, valueJson: "", byteSize: 64 * 64 * 4 }] }
            })
            p.bindGraph(g.id)
            p.markNodeDirty("src")
            // One slice on this thread, budget enough for all three nodes: the
            // Blur encodes into the slice's batch, and the JS executor runs
            // inside the same slice.
            let slices = 0
            while (!p.executeSlice(1000) && slices < 20) slices++
            const states = ["src", "blur", "js"].map(id => `${id}=${p.getNodeState(id)}`).join(" ")
            expect(states).toBe("src=clean blur=clean js=clean")

            // Liveness: the JS executor ran on the Blur's texture, and that
            // texture is a picture.
            expect(ranOn).toBe(output(p, "blur"))
            const after = readTexture(ranOn)
            expect(distinctReds(after)).toBeGreaterThan(8)
            if (!inside.px) throw new Error("the JS executor read nothing back")
            const d = diffPixels(inside.px, after, 1)
            expect(`the read inside the slice: ${d.count} pixel(s) off, by up to ${d.maxDelta}`).toBe("the read inside the slice: 0 pixel(s) off, by up to 0")
            const want = gpu.applyInvert(ranOn, 0)
            temps.push(want)
            expectSame(output(p, "js"), want, "the JS executor's invert against invert(blur)")
        } finally {
            for (const t of temps) gpu.releaseTexture(t)
            p.release()
            g.release()
        }
    })
})
