// A JS reload frees the runtime it tears down (#1092).
//
// App::ReloadJavaScript drops the old JSRuntime and builds a new one, and a
// runtime that is not freed keeps the whole old heap: about 31 MB a reload on
// a nearly empty board, more on a real one. Shutdown frees what the runtime
// itself holds (pending timers and frame callbacks), lets the context go,
// collects, and frees the runtime when nothing is left. When native code still
// holds an object, freeing would leave that holder pointing into freed memory,
// so the runtime is kept and the teardown says so on stderr ([js-teardown]).
// One such holder was our own: a second JS_AddIntrinsicBigInt on a context
// that already has BigInt replaces its prototype without freeing the first,
// and that prototype's methods keep the whole context alive.
//
// The harness cannot reload its own runtime, so a scratch runtime stands in:
// the same JSRuntime, with the timers, the frame callback and JS cycles a
// real app leaves pending, and then with the app's own bindings registered
// the way App::InitializeJavaScript registers them. Every binding state must
// free the JS values it holds (prototypes, callbacks): one left over is a C
// function whose realm keeps the context, so the whole heap stays. The real
// app's footprint over reloads is pinned by golden-path.sh.

import { describe, test, expect, skip, missing } from "./framework"

describe("a runtime teardown frees the QuickJS heap (#1092)", () => {
    test("cycles, timers and a frame callback pending: the runtime is freed, nothing left", () => {
        const r = magerie._runtimeTeardownProbeForTests()
        expect(`objects left: ${r.objectsLeft}`).toBe("objects left: 0")
        expect(`runtime freed: ${r.freed}`).toBe("runtime freed: true")
    })

    test("the app's bindings registered and torn down as a reload does: the runtime is freed, nothing left", () => {
        const r = magerie._appRuntimeTeardownProbeForTests()
        expect(`objects left: ${r.objectsLeft}`).toBe("objects left: 0")
        expect(`runtime freed: ${r.freed}`).toBe("runtime freed: true")
    })

    test("what the script owned natively goes with it: textures, cached outputs, graphs, pipelines, action logs", () => {
        // m88's golden: each reload left the old script's graph, pipeline and
        // action log registered (nothing reuses them: the next script makes
        // its own) and ~5 more textures, 7 MB a reload.
        const r = magerie._appRuntimeTeardownProbeForTests()
        // Liveness: the scratch script really made them.
        expect(`made: ${r.texturesMade} textures, ${r.graphsMade} graphs, ${r.pipelinesMade} pipelines, ${r.actionLogsMade} action logs`)
            .toBe("made: 2 textures, 1 graphs, 1 pipelines, 1 action logs")
        expect(`left: ${r.texturesLeft} textures, ${r.graphsLeft} graphs, ${r.pipelinesLeft} pipelines, ${r.actionLogsLeft} action logs`)
            .toBe("left: 0 textures, 0 graphs, 0 pipelines, 0 action logs")
    })

    test("a texture the next script holds survives the old script's teardown, with only the next script's reference", () => {
        // The old script retained it twice, once for its pipeline's cache.
        // Its teardown gives back those two: one more would free a texture
        // the next script was handed, one fewer would leak it.
        const gpu = magerie.gpu
        if (!gpu) return skip(missing("gpu"))
        const id = gpu.createBlankTexture(4, 4, 0, 0, 0, 1)
        expect(gpu.hasTexture(id)).toBe(true)
        try {
            const r = magerie._appRuntimeTeardownProbeForTests(id)
            expect(r.texturesMade).toBe(2)
            expect(`after the old script's teardown: ${gpu.hasTexture(id) ? "still registered" : "freed"}`)
                .toBe("after the old script's teardown: still registered")
        } finally {
            gpu.releaseTexture(id)
        }
        expect(`after the next script's one release: ${gpu.hasTexture(id) ? "still registered" : "freed"}`)
            .toBe("after the next script's one release: freed")
    })

    test("an exception nobody took is still pending: the runtime is freed, nothing left", () => {
        // m88's golden board: every kept teardown named one holder, an Error.
        const r = magerie._runtimeTeardownProbeForTests(false, true)
        expect(`objects left: ${r.objectsLeft}`).toBe("objects left: 0")
        expect(`runtime freed: ${r.freed}`).toBe("runtime freed: true")
    })

    test("a native holder still keeps an object: the runtime is kept, not freed under it", () => {
        const r = magerie._runtimeTeardownProbeForTests(true)
        expect(r.objectsLeft).toBeGreaterThan(0)
        expect(`runtime freed: ${r.freed}`).toBe("runtime freed: false")
        // The [js-teardown] report names what holds it: the stray object,
        // the one root the heap does not account for.
        expect(`held from outside: ${r.rootsHeld}`).toBe("held from outside: 1")
    })
})
