// NativePipelineEngine tests (#141 P5a).
//
// Two suites:
//   1. Translation helper unit tests — pure-function checks on
//      translateNativeOutputToNodeOutput across port-type variants.
//   2. Event demux end-to-end — drives the native scheduler directly
//      (via the underlying PipelineHandle) and asserts that the
//      shim's on("nodeComplete" / "error" / "stateChange") callbacks
//      fire with the right shapes.
//
// Tests reach into shim.handle through an `as` cast because the
// production surface deliberately doesn't expose it — consumers go
// through the same methods NativePipelineEngine has.

import { describe, test, expect } from "./framework"
import {
    NativePipelineEngine,
    encodeNodeOutputToNative,
    translateNativeOutputToNodeOutput,
} from "../src/pipeline/NativePipelineEngine"
import type {
    ExecutionContext,
    NodeExecutionResult,
    NodeResolver,
    PipelineError,
    PipelineNodeDefinition,
    PortOutput,
    Renderable,
} from "../src/pipeline/types"
import type { PipelineHandle } from "../src/magerie"
import { DELETED_NODE_UNDO_DEPTH } from "../src/pipeline"

// Translation helper

describe("translateNativeOutputToNodeOutput", () => {
    test("image port + textureId → image NodeOutput with handle.textureId", () => {
        const out = translateNativeOutputToNodeOutput(
            { portId: "out", textureId: "tex-1", valueJson: "", byteSize: 100 },
            "image"
        )
        expect(out.type).toBe("image")
        if (out.type !== "image") return
        expect(out.handle.textureId).toBe("tex-1")
        expect(out.handle.isGPU).toBe(true)
    })

    test("image port reads width/height sidecar from valueJson", () => {
        const out = translateNativeOutputToNodeOutput(
            { portId: "out", textureId: "tex-1", valueJson: `{"width":512,"height":256}`, byteSize: 100 },
            "image"
        )
        if (out.type !== "image") throw new Error("expected image")
        expect(out.handle.width).toBe(512)
        expect(out.handle.height).toBe(256)
    })

    test("image port without textureId → empty", () => {
        const out = translateNativeOutputToNodeOutput(
            { portId: "out", textureId: "", valueJson: "", byteSize: 0 },
            "image"
        )
        expect(out.type).toBe("empty")
    })

    test("video port parses descriptor valueJson (no texture)", () => {
        const descriptor = {
            width: 640, height: 360, fps: 30, duration: 2,
            tracks: [{ clips: [{
                sourceRef: { path: "/tmp/a.mp4", guid: "g1" },
                timelineStart: 0, duration: 2, sourceIn: 0, speed: 1,
            }] }],
        }
        const out = translateNativeOutputToNodeOutput(
            { portId: "out", textureId: "", valueJson: JSON.stringify(descriptor), byteSize: 200 },
            "video"
        )
        expect(out.type).toBe("video")
        if (out.type !== "video") return
        expect(out.descriptor.width).toBe(640)
        expect(out.descriptor.tracks[0].clips[0].sourceRef.guid).toBe("g1")
    })

    test("video port without valueJson → empty", () => {
        const out = translateNativeOutputToNodeOutput(
            { portId: "out", textureId: "", valueJson: "", byteSize: 0 },
            "video"
        )
        expect(out.type).toBe("empty")
    })

    test("number port parses scalar valueJson", () => {
        const out = translateNativeOutputToNodeOutput(
            { portId: "out", textureId: "", valueJson: "3.14", byteSize: 4 },
            "number"
        )
        expect(out).toEqual({ type: "number", value: 3.14 })
    })

    test("color port parses {r,g,b,a}", () => {
        const out = translateNativeOutputToNodeOutput(
            { portId: "out", textureId: "", valueJson: `{"r":1,"g":0.5,"b":0,"a":1}`, byteSize: 16 },
            "color"
        )
        expect(out).toEqual({ type: "color", r: 1, g: 0.5, b: 0, a: 1 })
    })

    test("vector2 port parses {x,y}", () => {
        const out = translateNativeOutputToNodeOutput(
            { portId: "out", textureId: "", valueJson: `{"x":7,"y":-3}`, byteSize: 8 },
            "vector2"
        )
        expect(out).toEqual({ type: "vector2", x: 7, y: -3 })
    })

    test("vector3 port parses {x,y,z}", () => {
        const out = translateNativeOutputToNodeOutput(
            { portId: "out", textureId: "", valueJson: `{"x":1,"y":2,"z":3}`, byteSize: 12 },
            "vector3"
        )
        expect(out).toEqual({ type: "vector3", x: 1, y: 2, z: 3 })
    })

    test("vector4 port parses {x,y,z,w}", () => {
        const out = translateNativeOutputToNodeOutput(
            { portId: "out", textureId: "", valueJson: `{"x":1,"y":2,"z":3,"w":4}`, byteSize: 16 },
            "vector4"
        )
        expect(out).toEqual({ type: "vector4", x: 1, y: 2, z: 3, w: 4 })
    })

    test("text port parses plain string valueJson", () => {
        const out = translateNativeOutputToNodeOutput(
            { portId: "out", textureId: "", valueJson: `"hello"`, byteSize: 5 },
            "text"
        )
        expect(out).toEqual({ type: "text", value: "hello" })
    })

    test("text port parses {value, language} struct", () => {
        const out = translateNativeOutputToNodeOutput(
            { portId: "out", textureId: "", valueJson: `{"value":"x","language":"en"}`, byteSize: 10 },
            "text"
        )
        expect(out.type).toBe("text")
        if (out.type !== "text") return
        expect(out.value).toBe("x")
        expect(out.language).toBe("en")
    })

    test("material port parses albedo + preview from valueJson", () => {
        const out = translateNativeOutputToNodeOutput(
            {
                portId: "out",
                textureId: "tex-albedo",
                valueJson: `{"albedo":{"id":"tex-albedo","width":256,"height":256},"preview":{"id":"tex-preview","width":256,"height":256}}`,
                byteSize: 100,
            },
            "material"
        )
        if (out.type !== "material") throw new Error("expected material")
        expect(out.albedo.textureId).toBe("tex-albedo")
        expect(out.albedo.width).toBe(256)
        expect(out.preview?.textureId).toBe("tex-preview")
    })

    test("material port falls back to primary textureId when valueJson absent", () => {
        const out = translateNativeOutputToNodeOutput(
            { portId: "out", textureId: "tex-only", valueJson: "", byteSize: 100 },
            "material"
        )
        if (out.type !== "material") throw new Error("expected material")
        expect(out.albedo.textureId).toBe("tex-only")
        expect(out.normal).toBeUndefined()
        expect(out.preview).toBeUndefined()
    })

    test("any port with textureId → image", () => {
        const out = translateNativeOutputToNodeOutput(
            { portId: "out", textureId: "tex-x", valueJson: "", byteSize: 1 },
            "any"
        )
        expect(out.type).toBe("image")
    })

    test("any port with scalar valueJson → number", () => {
        const out = translateNativeOutputToNodeOutput(
            { portId: "out", textureId: "", valueJson: "42", byteSize: 4 },
            "any"
        )
        expect(out).toEqual({ type: "number", value: 42 })
    })

    test("renderer2d port → error (Renderable closures can't round-trip)", () => {
        const out = translateNativeOutputToNodeOutput(
            { portId: "out", textureId: "", valueJson: "{}", byteSize: 0 },
            "renderer2d"
        )
        expect(out.type).toBe("error")
    })

    test("malformed valueJson → error variant", () => {
        const out = translateNativeOutputToNodeOutput(
            { portId: "out", textureId: "", valueJson: "not-json", byteSize: 0 },
            "number"
        )
        expect(out.type).toBe("error")
    })
})

// Event demux
//
// These tests bypass the shim's still-stubbed graph mutation methods
// by reaching into the underlying PipelineHandle directly. This is the
// equivalent of the native-pipeline.test.tsx P4 scheduler tests —
// just on top of the shim's event demux.

type ShimWithHandle = NativePipelineEngine & { handle: PipelineHandle }

function makeShim(resolver: NodeResolver): ShimWithHandle {
    return new NativePipelineEngine({}, resolver) as ShimWithHandle
}

const imageOutResolver: NodeResolver = {
    getDefinition: (type) =>
        type === "test-src"
            ? {
                  ports: { inputs: [], outputs: [{ id: "out", type: "image" }] },
                  execute: () => Promise.resolve([]),
              }
            : undefined,
}

describe("NativePipelineEngine — event demux", () => {
    test("nodeExecuted → nodeComplete fires with NodeExecutionResult", () => {
        if (!magerie.graph || !magerie.pipeline) throw new Error("native bindings not bound")
        const g = magerie.graph.create()!
        const shim = makeShim(imageOutResolver)
        try {
            g.addNode({ id: "n", type: "test-src", x: 0, y: 0, params: {} })
            shim.handle.bindGraph(g.id)
            shim.handle.setExecutorCallback((req) => ({
                outputs: [{ portId: "out", textureId: `tex-${req.nodeId}`, valueJson: "", byteSize: 1 }],
            }))

            const results: NodeExecutionResult[] = []
            shim.on<NodeExecutionResult>("nodeComplete", (r) => results.push(r))
            shim.handle.markNodeDirty("n")
            shim.handle.execute()

            expect(results.length).toBe(1)
            expect(results[0].nodeId).toBe("n")
            expect(results[0].fromCache).toBe(false)
            expect(results[0].outputs.length).toBe(1)
            const out = results[0].outputs[0]
            expect(out.portId).toBe("out")
            expect(out.output.type).toBe("image")
            if (out.output.type === "image") {
                expect(out.output.handle.textureId).toBe("tex-n")
            }
        } finally {
            shim.dispose()
            g.release()
        }
    })

    test("nodeCacheHit → nodeComplete with fromCache=true and no fresh executor call", () => {
        if (!magerie.graph || !magerie.pipeline) throw new Error("native bindings not bound")
        const g = magerie.graph.create()!
        const shim = makeShim(imageOutResolver)
        try {
            g.addNode({ id: "n", type: "test-src", x: 0, y: 0, params: {} })
            shim.handle.bindGraph(g.id)
            let execCount = 0
            shim.handle.setExecutorCallback(() => {
                execCount++
                return { outputs: [{ portId: "out", textureId: "tex-cached", valueJson: "", byteSize: 1 }] }
            })

            const results: NodeExecutionResult[] = []
            shim.on<NodeExecutionResult>("nodeComplete", (r) => results.push(r))

            shim.handle.markNodeDirty("n")
            shim.handle.execute()
            expect(execCount).toBe(1)
            expect(results[results.length - 1].fromCache).toBe(false)

            // Re-dirty without changing params → cache key identical → hit.
            shim.handle.markNodeDirty("n")
            shim.handle.execute()
            expect(execCount).toBe(1)  // no fresh dispatch
            expect(results[results.length - 1].fromCache).toBe(true)
        } finally {
            shim.dispose()
            g.release()
        }
    })

    test("nodeErrored → error fires with PipelineError", () => {
        if (!magerie.graph || !magerie.pipeline) throw new Error("native bindings not bound")
        const g = magerie.graph.create()!
        const shim = makeShim(imageOutResolver)
        try {
            g.addNode({ id: "broken", type: "test-src", x: 0, y: 0, params: {} })
            shim.handle.bindGraph(g.id)
            shim.handle.setExecutorCallback(() => ({
                outputs: [],
                errorMessage: "shader compile failed",
            }))

            const errors: PipelineError[] = []
            shim.on<PipelineError>("error", (e) => errors.push(e))
            shim.handle.markNodeDirty("broken")
            shim.handle.execute()

            expect(errors.length).toBe(1)
            expect(errors[0].type).toBe("execution")
            expect(errors[0].message).toBe("shader compile failed")
            expect(errors[0].nodeId).toBe("broken")
        } finally {
            shim.dispose()
            g.release()
        }
    })

    test("executionCompleted → stateChange fires per execute pass", () => {
        if (!magerie.graph || !magerie.pipeline) throw new Error("native bindings not bound")
        const g = magerie.graph.create()!
        const shim = makeShim(imageOutResolver)
        try {
            shim.handle.bindGraph(g.id)
            let stateChanges = 0
            shim.on("stateChange", () => stateChanges++)
            shim.handle.execute()
            shim.handle.execute()
            expect(stateChanges).toBe(2)
        } finally {
            shim.dispose()
            g.release()
        }
    })

    test("unsubscribe stops further callbacks", () => {
        if (!magerie.graph || !magerie.pipeline) throw new Error("native bindings not bound")
        const g = magerie.graph.create()!
        const shim = makeShim(imageOutResolver)
        try {
            shim.handle.bindGraph(g.id)
            let count = 0
            const unsub = shim.on("stateChange", () => count++)
            shim.handle.execute()
            expect(count).toBe(1)
            unsub()
            shim.handle.execute()
            expect(count).toBe(1)  // still 1 — unsubscribed
        } finally {
            shim.dispose()
            g.release()
        }
    })

    test("outputEvicted releases the GPU texture (cache eviction is symmetric)", () => {
        if (!magerie.gpu || !magerie.pipeline) throw new Error("native bindings not bound")
        const shim = makeShim(imageOutResolver)
        try {
            // Allocate a real GPU texture so we can probe refcount via hasTexture.
            const realTex = magerie.gpu.createNoiseTexture(8, 8, 0, 1.0, 0, 1, 0.5)
            expect(realTex).toBeTruthy()
            expect(magerie.gpu.hasTexture(realTex)).toBe(true)

            // Seed it as a node's cached output. The native cache holds
            // it for as long as the entry lives; on eviction, the shim's
            // dispatchNativeEvent "outputEvicted" handler must release.
            const seeder = shim.handle as unknown as {
                _seedOutputForTests(nodeId: string, outs: { portId: string; textureId: string; valueJson: string; byteSize: number }[]): void
            }
            seeder._seedOutputForTests("n", [
                { portId: "out", textureId: realTex, valueJson: "", byteSize: 8 * 8 * 4 },
            ])

            // Force eviction. Native emits OutputEvicted with realTex;
            // the shim's handler calls gpu.releaseTexture(realTex).
            shim.handle.cacheEvictByNode("n")

            // Refcount dropped to 0 → native renderer freed the texture.
            expect(magerie.gpu.hasTexture(realTex)).toBe(false)
        } finally { shim.dispose() }
    })

    test("multiple listeners on same event all fire", () => {
        if (!magerie.graph || !magerie.pipeline) throw new Error("native bindings not bound")
        const g = magerie.graph.create()!
        const shim = makeShim(imageOutResolver)
        try {
            shim.handle.bindGraph(g.id)
            let a = 0, b = 0
            shim.on("stateChange", () => a++)
            shim.on("stateChange", () => b++)
            shim.handle.execute()
            expect(a).toBe(1)
            expect(b).toBe(1)
        } finally {
            shim.dispose()
            g.release()
        }
    })
})

// Graph mutation
//
// Exercises setGraph/addNode/removeNode/addConnection/removeConnection/
// replaceConnection/updateNodeParams. These tests use the singleton
// root graph (shim's `getRootGraphHandle()` pattern), so each
// shim.setGraph call replaces the root contents — naturally isolated
// between tests.

import type { ExecutableNode } from "../src/pipeline/types"

const mutationResolver: NodeResolver = {
    getDefinition: (type) => {
        if (type === "src") {
            return {
                ports: { inputs: [], outputs: [{ id: "out", type: "image" }] },
                execute: () => Promise.resolve([]),
            }
        }
        if (type === "dst") {
            return {
                ports: { inputs: [{ id: "in", type: "image" }], outputs: [{ id: "out", type: "image" }] },
                execute: () => Promise.resolve([]),
            }
        }
        if (type === "scatter") {
            return {
                ports: { inputs: [{ id: "in", type: "image" }], outputs: [{ id: "out", type: "image" }] },
                outputSizeMode: "canvas",
                execute: () => Promise.resolve([]),
            }
        }
        return undefined
    },
}

function asNode(n: { id: string; type: string; x?: number; y?: number; params?: Record<string, unknown> }): ExecutableNode {
    return { id: n.id, type: n.type, x: n.x ?? 0, y: n.y ?? 0, params: n.params ?? {} } as unknown as ExecutableNode
}

describe("NativePipelineEngine — graph mutation (P5a-1)", () => {
    test("setGraph pushes nodes, binds the pipeline, and marks every node dirty", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver) as ShimWithHandle
        try {
            shim.setGraph([asNode({ id: "A", type: "src" }), asNode({ id: "B", type: "dst" })], [])
            expect(shim.handle.boundGraphId()).not.toBe("")
            expect(shim.handle.getNodeState("A")).toBe("dirty")
            expect(shim.handle.getNodeState("B")).toBe("dirty")
        } finally { shim.dispose() }
    })

    test("explicit params.width/height feed outputWidth/outputHeight on ExecuteRequest", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver) as ShimWithHandle
        try {
            const sizes: { w: number; h: number }[] = []
            shim.handle.setExecutorCallback((req) => {
                sizes.push({ w: req.outputWidth, h: req.outputHeight })
                return { outputs: [{ portId: "out", textureId: "t", valueJson: "", byteSize: 1 }] }
            })
            shim.setGraph([asNode({ id: "canvas", type: "src", params: { width: 256, height: 384 } })], [])
            shim.handle.execute()
            expect(sizes[0]).toEqual({ w: 256, h: 384 })
        } finally { shim.dispose() }
    })

    test("downstream node inherits explicit upstream size", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver) as ShimWithHandle
        try {
            const sizes = new Map<string, { w: number; h: number }>()
            shim.handle.setExecutorCallback((req) => {
                sizes.set(req.nodeId, { w: req.outputWidth, h: req.outputHeight })
                return { outputs: [{ portId: "out", textureId: `t-${req.nodeId}`, valueJson: "", byteSize: 1 }] }
            })
            shim.setGraph([
                asNode({ id: "src", type: "src", params: { width: 200, height: 150 } }),
                asNode({ id: "dst", type: "dst" }),
            ], [{ id: "c1", fromNodeId: "src", fromPortId: "out", toNodeId: "dst", toPortId: "in" }])
            shim.handle.execute()
            expect(sizes.get("src")).toEqual({ w: 200, h: 150 })
            expect(sizes.get("dst")).toEqual({ w: 200, h: 150 })
        } finally { shim.dispose() }
    })

    test("outputSizeMode 'canvas' clears the override so default/playback fallback applies", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine(
            { defaultOutputSize: { width: 800, height: 600 } },
            mutationResolver,
        ) as ShimWithHandle
        try {
            const sizes = new Map<string, { w: number; h: number }>()
            shim.handle.setExecutorCallback((req) => {
                sizes.set(req.nodeId, { w: req.outputWidth, h: req.outputHeight })
                return { outputs: [{ portId: "out", textureId: `t-${req.nodeId}`, valueJson: "", byteSize: 1 }] }
            })
            shim.setGraph([
                asNode({ id: "upstream", type: "src", params: { width: 64, height: 64 } }),
                asNode({ id: "scatter", type: "scatter" }),
            ], [{ id: "c1", fromNodeId: "upstream", fromPortId: "out", toNodeId: "scatter", toPortId: "in" }])
            shim.handle.execute()
            // scatter (outputSizeMode: "canvas") falls back to config default,
            // NOT upstream's 64×64.
            expect(sizes.get("scatter")).toEqual({ w: 800, h: 600 })
        } finally { shim.dispose() }
    })

    test("addNode after empty setGraph marks the new node dirty", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver) as ShimWithHandle
        try {
            shim.setGraph([], [])
            shim.addNode(asNode({ id: "n", type: "src", params: { width: 100, height: 100 } }))
            expect(shim.handle.getNodeState("n")).toBe("dirty")
        } finally { shim.dispose() }
    })

    test("removeNode tombstones instance state; re-add restores it (delete→undo)", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver) as ShimWithHandle
        try {
            shim.setGraph([asNode({ id: "n", type: "src" })], [])
            shim.handle.setNodeInstanceState("n", "paintCanvasTextureId:layer-1", `"tex-1"`)

            shim.removeNode("n")
            expect(shim.handle.getNodeInstanceState("n", "paintCanvasTextureId:layer-1")).toBe("")
            expect(shim.handle.tombstoneCount()).toBeGreaterThan(0)

            shim.addNode(asNode({ id: "n", type: "src" }))
            expect(shim.handle.getNodeInstanceState("n", "paintCanvasTextureId:layer-1")).toBe(`"tex-1"`)
        } finally { shim.dispose() }
    })

    // One depth for every holder of a deleted node's undo (#820): the
    // engine passes it to native (the board's zombie pool is defined as it).
    test("native keeps DELETED_NODE_UNDO_DEPTH deleted nodes", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const engine = new NativePipelineEngine({}, mutationResolver)
        const handle = (engine as unknown as { handle: PipelineHandle }).handle
        try {
            const ids = Array.from({ length: DELETED_NODE_UNDO_DEPTH + 1 }, (_, i) => `d${i}`)
            engine.setGraph(ids.map(id => asNode({ id, type: "src" })), [])
            for (const id of ids) handle.setNodeInstanceState(id, "paintCanvasTextureId:layer-1", `"tex-${id}"`)
            for (const id of ids) engine.removeNode(id)
            expect(handle.tombstoneCount()).toBe(DELETED_NODE_UNDO_DEPTH)
            // The oldest delete fell out; the next one still comes back.
            engine.addNode(asNode({ id: "d0", type: "src" }))
            engine.addNode(asNode({ id: "d1", type: "src" }))
            expect(handle.getNodeInstanceState("d0", "paintCanvasTextureId:layer-1")).toBe("")
            expect(handle.getNodeInstanceState("d1", "paintCanvasTextureId:layer-1")).toBe(`"tex-d1"`)
        } finally { engine.dispose() }
    })

    test("addConnection marks downstream target dirty", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver) as ShimWithHandle
        try {
            shim.setGraph([
                asNode({ id: "src", type: "src" }),
                asNode({ id: "dst", type: "dst" }),
            ], [])
            // Execute once to clear dirty state on both nodes.
            shim.handle.setExecutorCallback(() => ({
                outputs: [{ portId: "out", textureId: "t", valueJson: "", byteSize: 1 }],
            }))
            shim.handle.execute()
            expect(shim.handle.getNodeState("dst")).toBe("clean")

            shim.addConnection({ id: "c1", fromNodeId: "src", fromPortId: "out", toNodeId: "dst", toPortId: "in" })
            expect(shim.handle.getNodeState("dst")).toBe("dirty")
        } finally { shim.dispose() }
    })

    test("removeConnection marks the orphaned target dirty", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver) as ShimWithHandle
        try {
            shim.setGraph([
                asNode({ id: "src", type: "src" }),
                asNode({ id: "dst", type: "dst" }),
            ], [{ id: "c1", fromNodeId: "src", fromPortId: "out", toNodeId: "dst", toPortId: "in" }])
            shim.handle.setExecutorCallback(() => ({
                outputs: [{ portId: "out", textureId: "t", valueJson: "", byteSize: 1 }],
            }))
            shim.handle.execute()

            shim.removeConnection("c1")
            expect(shim.handle.getNodeState("dst")).toBe("dirty")
        } finally { shim.dispose() }
    })

    test("replaceConnection atomically swaps + marks new target dirty", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver) as ShimWithHandle
        try {
            shim.setGraph([
                asNode({ id: "srcA", type: "src" }),
                asNode({ id: "srcB", type: "src" }),
                asNode({ id: "dst", type: "dst" }),
            ], [{ id: "c1", fromNodeId: "srcA", fromPortId: "out", toNodeId: "dst", toPortId: "in" }])
            shim.handle.setExecutorCallback(() => ({
                outputs: [{ portId: "out", textureId: "t", valueJson: "", byteSize: 1 }],
            }))
            shim.handle.execute()

            shim.replaceConnection("c1", {
                id: "c2", fromNodeId: "srcB", fromPortId: "out", toNodeId: "dst", toPortId: "in",
            })
            expect(shim.handle.getNodeState("dst")).toBe("dirty")
        } finally { shim.dispose() }
    })

    test("updateNodeParams merges + marks the node dirty", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver) as ShimWithHandle
        try {
            shim.setGraph([asNode({ id: "n", type: "src", params: { width: 100, height: 100 } })], [])
            shim.handle.setExecutorCallback(() => ({
                outputs: [{ portId: "out", textureId: "t", valueJson: "", byteSize: 1 }],
            }))
            shim.handle.execute()
            expect(shim.handle.getNodeState("n")).toBe("clean")

            // Params change → node back to dirty, new size pushed.
            const sizes: { w: number; h: number }[] = []
            shim.handle.setExecutorCallback((req) => {
                sizes.push({ w: req.outputWidth, h: req.outputHeight })
                return { outputs: [{ portId: "out", textureId: "t", valueJson: "", byteSize: 1 }] }
            })
            shim.updateNodeParams("n", { width: 256, height: 256 } as Partial<Record<string, unknown>> as never)
            expect(shim.handle.getNodeState("n")).toBe("dirty")
            shim.handle.execute()
            expect(sizes[0]).toEqual({ w: 256, h: 256 })
        } finally { shim.dispose() }
    })
})

// renderer2d round-trip via stash (P5-pre-c-1)

import type { Renderable } from "../src/pipeline"

describe("translateNativeOutputToNodeOutput — renderer2d", () => {
    test("with a populated stash, retrieves the Renderable closure", () => {
        const stash = new Map<string, Renderable>()
        const fake: Renderable = {
            type: "canvas2d",
            paint: () => { /* noop */ },
        } as unknown as Renderable
        stash.set("plot-1|out-renderer2d", fake)

        const out = translateNativeOutputToNodeOutput(
            {
                portId: "out-renderer2d",
                textureId: "",
                valueJson: JSON.stringify({ __renderer2d: true, stashKey: "plot-1|out-renderer2d" }),
                byteSize: 64,
            },
            "renderer2d",
            stash,
        )
        if (out.type !== "renderer2d") throw new Error("expected renderer2d")
        expect(out.renderable).toBe(fake)
    })

    test("without a stash → error variant (back-compat with existing tests)", () => {
        const out = translateNativeOutputToNodeOutput(
            { portId: "out", textureId: "", valueJson: JSON.stringify({ __renderer2d: true, stashKey: "any-key" }), byteSize: 0 },
            "renderer2d",
        )
        expect(out.type).toBe("error")
    })

    test("stash miss (key not in map) → error variant", () => {
        const out = translateNativeOutputToNodeOutput(
            { portId: "out", textureId: "", valueJson: JSON.stringify({ __renderer2d: true, stashKey: "missing" }), byteSize: 0 },
            "renderer2d",
            new Map(),
        )
        expect(out.type).toBe("error")
    })
})

// Encoder

describe("encodeNodeOutputToNative", () => {
    test("image → textureId + sidecar width/height in valueJson", () => {
        const [native] = encodeNodeOutputToNative({
            portId: "out",
            output: {
                type: "image",
                handle: { id: "h", width: 512, height: 256, refCount: 1, textureId: "tex-A", isGPU: true },
            },
        })
        expect(native.portId).toBe("out")
        expect(native.textureId).toBe("tex-A")
        expect(JSON.parse(native.valueJson)).toEqual({ width: 512, height: 256 })
        expect(native.byteSize).toBe(512 * 256 * 4)
    })

    test("number → empty textureId + scalar valueJson", () => {
        const [native] = encodeNodeOutputToNative({
            portId: "p", output: { type: "number", value: 3.14 },
        })
        expect(native.textureId).toBe("")
        expect(native.valueJson).toBe("3.14")
    })

    test("color → {r,g,b,a} JSON", () => {
        const [native] = encodeNodeOutputToNative({
            portId: "p", output: { type: "color", r: 1, g: 0.5, b: 0, a: 1 },
        })
        expect(JSON.parse(native.valueJson)).toEqual({ r: 1, g: 0.5, b: 0, a: 1 })
    })

    test("material → synthetic sibling entries so eviction releases normal+preview (#287 item 17)", () => {
        // Native cache eviction emits OutputEvicted per output ENTRY and the
        // shim releases exactly event.textureId. A material bundle holds
        // three refcounts (albedo, normal, preview), but the old encoding
        // packed them into ONE entry whose textureId was albedo only - every
        // eviction leaked the preview texture (~4MB at 1024²) and a permanent
        // retain on the normal. The encoder must emit normal/preview as
        // synthetic sibling entries (portId suffixed #normal/#preview) that
        // no connection ever references but eviction covers.
        const entries = encodeNodeOutputToNative({
            portId: "out-material",
            output: {
                type: "material",
                albedo: { id: "a", width: 256, height: 256, refCount: 1, textureId: "tex-A", isGPU: true },
                normal: { id: "n", width: 256, height: 256, refCount: 1, textureId: "tex-N", isGPU: true },
                preview: { id: "v", width: 64, height: 64, refCount: 1, textureId: "tex-P", isGPU: true },
            },
        }) as unknown as Array<{ portId: string; textureId: string; byteSize: number }>

        expect(Array.isArray(entries)).toBe(true)
        expect(entries).toHaveLength(3)
        expect(entries[0].portId).toBe("out-material")
        expect(entries[0].textureId).toBe("tex-A")
        const ids = entries.map(e => e.textureId).sort().join(",")
        expect(ids).toBe("tex-A,tex-N,tex-P")
        // byteSize is split per entry (not double-counted in the cache budget)
        const total = entries.reduce((s, e) => s + e.byteSize, 0)
        expect(total).toBe(256 * 256 * 4 + 256 * 256 * 4 + 64 * 64 * 4)
    })

    test("material with CPU/absent normal+preview emits no synthetic entries", () => {
        const entries = encodeNodeOutputToNative({
            portId: "out-material",
            output: {
                type: "material",
                albedo: { id: "a", width: 32, height: 32, refCount: 1, textureId: "tex-A", isGPU: true },
            },
        }) as unknown as Array<{ portId: string }>
        expect(Array.isArray(entries)).toBe(true)
        expect(entries).toHaveLength(1)
    })

    test("material → albedo textureId + bundled sidecar with normal+preview", () => {
        const [native] = encodeNodeOutputToNative({
            portId: "p",
            output: {
                type: "material",
                albedo: { id: "a", width: 256, height: 256, refCount: 1, textureId: "tex-A", isGPU: true },
                normal: { id: "n", width: 256, height: 256, refCount: 1, textureId: "tex-N", isGPU: true },
                preview: { id: "v", width: 64, height: 64, refCount: 1, textureId: "tex-P", isGPU: true },
            },
        })
        expect(native.textureId).toBe("tex-A")
        const bundle = JSON.parse(native.valueJson)
        expect(bundle.albedo.id).toBe("tex-A")
        expect(bundle.normal.id).toBe("tex-N")
        expect(bundle.preview.id).toBe("tex-P")
    })

    test("image with a board preview: a #preview sibling entry holds it, and it round-trips", () => {
        // The preview is the output's own texture, as a material's is: native
        // eviction releases exactly what each entry holds, so it needs its own.
        const entries = encodeNodeOutputToNative({
            portId: "out-image",
            output: {
                type: "image",
                handle: { id: "h", width: 512, height: 256, refCount: 1, textureId: "tex-F", isGPU: true },
                preview: { id: "v", width: 256, height: 128, refCount: 1, textureId: "tex-V", isGPU: true },
            },
        })
        expect(entries.map(e => `${e.portId}=${e.textureId}:${e.byteSize}`).join(" "))
            .toBe(`out-image=tex-F:${512 * 256 * 4} out-image#preview=tex-V:${256 * 128 * 4}`)
        const restored = translateNativeOutputToNodeOutput(entries[0], "image")
        if (restored.type !== "image") throw new Error("expected image")
        const h = restored.handle
        expect(h.isGPU ? `${h.textureId} ${h.width}x${h.height}` : "cpu").toBe("tex-F 512x256")
        const p = restored.preview
        expect(p && p.isGPU ? `${p.textureId} ${p.width}x${p.height}` : "none").toBe("tex-V 256x128")
    })

    test("image without a preview: one entry, no preview key, none decoded", () => {
        const entries = encodeNodeOutputToNative({
            portId: "p",
            output: { type: "image", handle: { id: "h", width: 8, height: 8, refCount: 1, textureId: "tex-X", isGPU: true } },
        })
        expect(entries.length).toBe(1)
        expect(entries[0].valueJson).toBe(JSON.stringify({ width: 8, height: 8 }))
        const restored = translateNativeOutputToNodeOutput(entries[0], "image")
        expect(restored.type === "image" && !("preview" in restored) ? "no preview" : JSON.stringify(restored)).toBe("no preview")
    })

    test("round-trip image preserves textureId + width + height", () => {
        const [native] = encodeNodeOutputToNative({
            portId: "p",
            output: { type: "image", handle: { id: "h", width: 100, height: 50, refCount: 1, textureId: "tex-X", isGPU: true } },
        })
        const restored = translateNativeOutputToNodeOutput(native, "image")
        if (restored.type !== "image") throw new Error("expected image")
        expect(restored.handle.textureId).toBe("tex-X")
        expect(restored.handle.width).toBe(100)
        expect(restored.handle.height).toBe(50)
    })

    test("round-trip color preserves channels", () => {
        const [native] = encodeNodeOutputToNative({
            portId: "p", output: { type: "color", r: 0.2, g: 0.4, b: 0.6, a: 0.8 },
        })
        const restored = translateNativeOutputToNodeOutput(native, "color")
        expect(restored).toEqual({ type: "color", r: 0.2, g: 0.4, b: 0.6, a: 0.8 })
    })
})

// Executor dispatch + execute / getState / getNodeOutput

describe("NativePipelineEngine — executor dispatch (P5a-2)", () => {
    test("shim's execute() drives the node-type executor end-to-end via the bound resolver", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const calls: string[] = []
        const resolver: NodeResolver = {
            getDefinition: (type) =>
                type === "gen"
                    ? {
                          ports: { inputs: [], outputs: [{ id: "out", type: "image" }] },
                          execute: async (params, ctx) => {
                              calls.push(`exec ${ctx.nodeId} ${ctx.outputSize.width}x${ctx.outputSize.height}`)
                              return [{
                                  portId: "out",
                                  output: {
                                      type: "image",
                                      handle: { id: `h-${ctx.nodeId}`, width: ctx.outputSize.width, height: ctx.outputSize.height, refCount: 1, textureId: `tex-${ctx.nodeId}`, isGPU: true },
                                  },
                              }]
                          },
                      }
                    : undefined,
        }
        const shim = new NativePipelineEngine({}, resolver)
        try {
            shim.setGraph(
                [asNode({ id: "n", type: "gen", params: { width: 128, height: 64 } })],
                [],
            )
            shim.execute()
            expect(calls).toEqual(["exec n 128x64"])

            const out = shim.getNodeOutput("n", "out")
            if (!out || out.type !== "image") throw new Error("expected image output")
            expect(out.handle.textureId).toBe("tex-n")
            expect(out.handle.width).toBe(128)
            expect(out.handle.height).toBe(64)
        } finally { shim.dispose() }
    })

    // The context's functions that read no request are one copy per engine,
    // not rebuilt each call: about 60 of each call's allocations, on every
    // node run (#1321). Executors pass readAsset on bare, so it must work
    // off the context, and it reads the reader set after the engine is made.
    test("two runs share the context's request-free functions, and a bare readAsset reads the engine's current reader", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const seen: ExecutionContext[] = []
        const resolver: NodeResolver = {
            getDefinition: (type) =>
                type === "gen"
                    ? {
                          ports: { inputs: [], outputs: [{ id: "out", type: "image" }] },
                          execute: async (_params, ctx) => {
                              seen.push(ctx)
                              return [{
                                  portId: "out",
                                  output: { type: "image", handle: { id: `h-${ctx.nodeId}`, width: 8, height: 8, refCount: 1, textureId: `tex-${ctx.nodeId}`, isGPU: true } },
                              }]
                          },
                      }
                    : undefined,
        }
        const shim = new NativePipelineEngine({}, resolver)
        try {
            shim.setGraph([asNode({ id: "a", type: "gen", params: { seed: 1 } }), asNode({ id: "b", type: "gen", params: { seed: 2 } })], [])
            shim.execute()
            expect(seen.length).toBe(2)
            const [one, two] = seen
            for (const k of ["reportProgress", "isCancelled", "readAsset", "locateAsset", "resolveAssetPath", "getNodeState", "setNodeState", "runChildImageGraph", "runSignalChildGraph"] as const) {
                expect(typeof one[k]).toBe("function")
                expect(one[k] === two[k]).toBe(true)
            }
            // Per call: these read the request.
            expect(one.getInput === two.getInput).toBe(false)
            expect(one.getState === two.getState).toBe(false)
            const bytes = new Uint8Array([1, 2, 3]).buffer
            const bare = one.readAsset
            expect(bare("assets/x")).toBe(null)
            shim.setAssetReader((ref) => ref === "assets/x" ? bytes : null)
            expect(bare("assets/x")).toBe(bytes)
        } finally { shim.dispose() }
    })

    test("downstream node receives upstream output via context.getInput", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const inputsSeen = new Map<string, string | null>()
        const resolver: NodeResolver = {
            getDefinition: (type) => {
                if (type === "src") return {
                    ports: { inputs: [], outputs: [{ id: "out", type: "image" }] },
                    execute: async (_p, ctx) => [{
                        portId: "out",
                        output: { type: "image", handle: { id: "h", width: 100, height: 100, refCount: 1, textureId: "tex-src", isGPU: true } },
                    }],
                }
                if (type === "dst") return {
                    ports: { inputs: [{ id: "in", type: "image" }], outputs: [{ id: "out", type: "image" }] },
                    execute: async (_p, ctx) => {
                        const inp = ctx.getInput("in")
                        const texId = inp?.type === "image" ? inp.handle.textureId ?? null : null
                        inputsSeen.set(ctx.nodeId, texId)
                        return [{
                            portId: "out",
                            output: { type: "image", handle: { id: "h", width: 100, height: 100, refCount: 1, textureId: `tex-${ctx.nodeId}`, isGPU: true } },
                        }]
                    },
                }
                return undefined
            },
        }
        const shim = new NativePipelineEngine({}, resolver)
        try {
            shim.setGraph(
                [asNode({ id: "A", type: "src" }), asNode({ id: "B", type: "dst" })],
                [{ id: "c1", fromNodeId: "A", fromPortId: "out", toNodeId: "B", toPortId: "in" }],
            )
            shim.execute()
            expect(inputsSeen.get("B")).toBe("tex-src")
        } finally { shim.dispose() }
    })

    test("upstream param change recomputes downstream without explicit eviction (#287 item 9)", () => {
        // The native cache key's inputsHash used to be connection-id-only:
        // an upstream re-execute produced a new output without changing any
        // downstream key, so CacheHas served the pre-mutation entry even
        // though the node was correctly marked dirty. Correctness hung on a
        // JS convention ("every mutation path must evict downstream") that
        // paths kept forgetting (removeNode never did). The key now folds
        // each resolved input's content identity (textureId / valueJson)
        // into the hash, so this test must pass with NO eviction call
        // anywhere in the updateNodeParams path.
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        let dstRuns = 0
        const resolver: NodeResolver = {
            getDefinition: (type) => {
                if (type === "numSrc") return {
                    ports: { inputs: [], outputs: [{ id: "out", type: "number" }] },
                    execute: async (p: { v?: number }) => [{
                        portId: "out", output: { type: "number", value: p.v ?? 1 },
                    }],
                }
                if (type === "doubler") return {
                    ports: { inputs: [{ id: "in", type: "number" }], outputs: [{ id: "out", type: "number" }] },
                    execute: async (_p, ctx) => {
                        dstRuns++
                        const inp = ctx.getInput("in")
                        const v = inp?.type === "number" ? inp.value : NaN
                        return [{ portId: "out", output: { type: "number", value: v * 2 } }]
                    },
                }
                return undefined
            },
        }
        const shim = new NativePipelineEngine({}, resolver)
        try {
            shim.setGraph(
                [asNode({ id: "A", type: "numSrc", params: { v: 1 } }), asNode({ id: "B", type: "doubler" })],
                [{ id: "c1", fromNodeId: "A", fromPortId: "out", toNodeId: "B", toPortId: "in" }],
            )
            shim.execute()
            const first = shim.getNodeOutput("B", "out")
            if (!first || first.type !== "number") throw new Error("expected number output")
            expect(first.value).toBe(2)
            expect(dstRuns).toBe(1)

            shim.updateNodeParams("A", { v: 3 } as never)
            shim.execute()
            const second = shim.getNodeOutput("B", "out")
            if (!second || second.type !== "number") throw new Error("expected number output")
            // Stale-cache behavior returned 2 here without re-running B.
            expect(second.value).toBe(6)
            expect(dstRuns).toBe(2)
        } finally { shim.dispose() }
    })

    test("a wire moved to another input of the same node, from the same output, runs the node again", () => {
        // The key folded each input's source (node, port, version) but not
        // the input it lands on: moving the wire between two inputs served
        // the old input's result (a node that refused a part on one input
        // kept the refusal after the wire moved to the input that takes it).
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const runs: string[] = []
        const resolver: NodeResolver = {
            getDefinition: (type) => {
                if (type === "numSrc") return {
                    ports: { inputs: [], outputs: [{ id: "out", type: "number" }] },
                    execute: async () => [{ portId: "out", output: { type: "number", value: 5 } }],
                }
                if (type === "pick") return {
                    ports: { inputs: [{ id: "left", type: "number" }, { id: "right", type: "number" }], outputs: [{ id: "out", type: "number" }] },
                    execute: async (_p, ctx) => {
                        const left = ctx.getInput("left")
                        runs.push(left ? "left" : "right")
                        return [{ portId: "out", output: { type: "number", value: left ? 1 : 2 } }]
                    },
                }
                return undefined
            },
        }
        const shim = new NativePipelineEngine({}, resolver)
        const nodes = [asNode({ id: "A", type: "numSrc" }), asNode({ id: "B", type: "pick" })]
        const wire = (to: string) => [{ id: `c-${to}`, fromNodeId: "A", fromPortId: "out", toNodeId: "B", toPortId: to }]
        const value = () => { const o = shim.getNodeOutput("B", "out"); return o?.type === "number" ? o.value : null }
        try {
            shim.setGraph(nodes, wire("left"))
            shim.execute()
            expect(value()).toBe(1)
            shim.setGraph(nodes, wire("right"))
            shim.execute()
            expect(runs).toEqual(["left", "right"])
            expect(value()).toBe(2)
            // Back on the first input: its entry answers again, no run.
            shim.setGraph(nodes, wire("left"))
            shim.execute()
            expect(value()).toBe(1)
        } finally { shim.dispose() }
    })

    test("numeric-family cross wires coerce: number -> vector2 broadcasts (#287 item 10)", () => {
        // The UI permits all numeric-family cross connections and
        // docs/port-types.md promises auto-coercion, but the dispatch path
        // used to decode the source-shaped valueJson AS the destination
        // type with ?? 0 fallbacks: a number's JSON has no .x/.y, so
        // number -> vector2 silently yielded {0,0} instead of the
        // broadcast {v,v} (and only subgraph INTERIORS coerced correctly,
        // so identical wiring behaved differently inside vs outside).
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const seen: Array<{ x: number; y: number } | null> = []
        const resolver: NodeResolver = {
            getDefinition: (type) => {
                if (type === "numSrc") return {
                    ports: { inputs: [], outputs: [{ id: "out", type: "number" }] },
                    execute: async () => [{ portId: "out", output: { type: "number", value: 0.5 } }],
                }
                if (type === "vecDst") return {
                    ports: { inputs: [{ id: "in", type: "vector2" }], outputs: [{ id: "out", type: "number" }] },
                    execute: async (_p, ctx) => {
                        const inp = ctx.getInput("in")
                        seen.push(inp?.type === "vector2" ? { x: inp.x, y: inp.y } : null)
                        return [{ portId: "out", output: { type: "number", value: 1 } }]
                    },
                }
                return undefined
            },
        }
        const shim = new NativePipelineEngine({}, resolver)
        try {
            shim.setGraph(
                [asNode({ id: "A", type: "numSrc" }), asNode({ id: "B", type: "vecDst" })],
                [{ id: "c1", fromNodeId: "A", fromPortId: "out", toNodeId: "B", toPortId: "in" }],
            )
            shim.execute()
            expect(JSON.stringify(seen[0])).toBe(JSON.stringify({ x: 0.5, y: 0.5 }))
        } finally { shim.dispose() }
    })

    test("vector2 -> number cross wire takes x (#287 item 10)", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const seen: Array<number | null> = []
        const resolver: NodeResolver = {
            getDefinition: (type) => {
                if (type === "vecSrc") return {
                    ports: { inputs: [], outputs: [{ id: "out", type: "vector2" }] },
                    execute: async () => [{ portId: "out", output: { type: "vector2", x: 0.25, y: 0.75 } }],
                }
                if (type === "numDst") return {
                    ports: { inputs: [{ id: "in", type: "number" }], outputs: [{ id: "out", type: "number" }] },
                    execute: async (_p, ctx) => {
                        const inp = ctx.getInput("in")
                        seen.push(inp?.type === "number" ? inp.value : null)
                        return [{ portId: "out", output: { type: "number", value: 1 } }]
                    },
                }
                return undefined
            },
        }
        const shim = new NativePipelineEngine({}, resolver)
        try {
            shim.setGraph(
                [asNode({ id: "A", type: "vecSrc" }), asNode({ id: "B", type: "numDst" })],
                [{ id: "c1", fromNodeId: "A", fromPortId: "out", toNodeId: "B", toPortId: "in" }],
            )
            shim.execute()
            // docs/port-types.md: vector -> number takes the x component.
            // The old path computed Number({x,y}) || 0 = 0.
            expect(seen[0]).toBe(0.25)
        } finally { shim.dispose() }
    })

    test("executor that throws → error event + node state errored", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const resolver: NodeResolver = {
            getDefinition: (type) =>
                type === "bad"
                    ? {
                          ports: { inputs: [], outputs: [{ id: "out", type: "image" }] },
                          execute: async () => { throw new Error("kaboom") },
                      }
                    : undefined,
        }
        const shim = new NativePipelineEngine({}, resolver)
        try {
            const errors: PipelineError[] = []
            shim.on<PipelineError>("error", (e) => errors.push(e))
            shim.setGraph([asNode({ id: "n", type: "bad" })], [])
            shim.execute()
            expect(errors.length).toBe(1)
            expect(errors[0].nodeId).toBe("n")
            // The native binding's promise-reject path surfaces the
            // message — exact wording allowed to vary; just check it
            // mentions "rejected" or "kaboom".
            expect(errors[0].message.length).toBeGreaterThan(0)
        } finally { shim.dispose() }
    })

    test("synchronous executor (non-async function) also works", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        let called = false
        const resolver: NodeResolver = {
            getDefinition: (type) =>
                type === "sync"
                    ? {
                          ports: { inputs: [], outputs: [{ id: "out", type: "number" }] },
                          // NOT async — returns PortOutput[] directly. Allowed
                          // because the shim accepts sync-or-async via the
                          // promise-unwrap path.
                          execute: (() => {
                              called = true
                              return [{ portId: "out", output: { type: "number", value: 42 } }]
                          }) as unknown as PipelineNodeDefinition["execute"],
                      }
                    : undefined,
        }
        const shim = new NativePipelineEngine({}, resolver)
        try {
            shim.setGraph([asNode({ id: "s", type: "sync" })], [])
            shim.execute()
            expect(called).toBe(true)
            const out = shim.getNodeOutput("s", "out")
            expect(out).toEqual({ type: "number", value: 42 })
        } finally { shim.dispose() }
    })

    test("getState returns map keyed by nodeId with native states translated", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const resolver: NodeResolver = {
            getDefinition: () => ({
                ports: { inputs: [], outputs: [{ id: "out", type: "image" }] },
                execute: async (_p, ctx) => [{
                    portId: "out",
                    output: { type: "image", handle: { id: "h", width: 10, height: 10, refCount: 1, textureId: `t-${ctx.nodeId}`, isGPU: true } },
                }],
            }),
        }
        const shim = new NativePipelineEngine({}, resolver)
        try {
            shim.setGraph([asNode({ id: "A", type: "src" }), asNode({ id: "B", type: "src" })], [])
            // Pre-execute: both dirty.
            const before = shim.getState()
            expect(before.nodeStates.get("A")).toBe("dirty")
            expect(before.nodeStates.get("B")).toBe("dirty")

            shim.execute()
            const after = shim.getState()
            expect(after.nodeStates.get("A")).toBe("clean")
            expect(after.nodeStates.get("B")).toBe("clean")
            expect(after.status).toBe("idle")
        } finally { shim.dispose() }
    })

    test("getExecutionOrder reads topo from bound native graph", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver)
        try {
            shim.setGraph(
                [asNode({ id: "A", type: "src" }), asNode({ id: "B", type: "dst" }), asNode({ id: "C", type: "dst" })],
                [
                    { id: "c1", fromNodeId: "A", fromPortId: "out", toNodeId: "B", toPortId: "in" },
                    { id: "c2", fromNodeId: "B", fromPortId: "out", toNodeId: "C", toPortId: "in" },
                ],
            )
            const order = shim.getExecutionOrder()
            // A must precede B; B must precede C.
            expect(order.indexOf("A")).toBeLessThan(order.indexOf("B"))
            expect(order.indexOf("B")).toBeLessThan(order.indexOf("C"))
        } finally { shim.dispose() }
    })

    test("dispatchExecutor handles prefixed conn.toPortId (production format)", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        // Production connections prefix port ids with nodeId
        // (NativePipelineEngine.ts:884). The shim's input map must accept
        // either form; otherwise context.getInput returns null and
        // downstream filters / consumers produce empty output.
        const seen = new Map<string, string | null>()
        const resolver: NodeResolver = {
            getDefinition: (type) => {
                if (type === "src") return {
                    ports: { inputs: [], outputs: [{ id: "out-img", type: "image" }] },
                    execute: async () => [{
                        portId: "out-img",
                        output: { type: "image", handle: { id: "h", width: 32, height: 32, refCount: 1, textureId: "tex-src", isGPU: true } },
                    }],
                }
                if (type === "dst") return {
                    ports: { inputs: [{ id: "in-img", type: "image" }], outputs: [{ id: "out", type: "image" }] },
                    execute: async (_p, ctx) => {
                        const inp = ctx.getInput("in-img")
                        const texId = inp?.type === "image" ? inp.handle.textureId ?? null : null
                        seen.set(ctx.nodeId, texId)
                        return [{
                            portId: "out",
                            output: { type: "image", handle: { id: "h", width: 32, height: 32, refCount: 1, textureId: `tex-${ctx.nodeId}`, isGPU: true } },
                        }]
                    },
                }
                return undefined
            },
        }
        const shim = new NativePipelineEngine({}, resolver)
        try {
            shim.setGraph(
                [asNode({ id: "A", type: "src" }), asNode({ id: "B", type: "dst" })],
                // Production-style prefixed port ids.
                [{ id: "c1", fromNodeId: "A", fromPortId: "A-out-img", toNodeId: "B", toPortId: "B-in-img" }],
            )
            shim.execute()
            // B's getInput("in-img") finds the prefixed "B-in-img" input
            // and resolves to A's output texture.
            expect(seen.get("B")).toBe("tex-src")
        } finally { shim.dispose() }
    })

    test("instance state read/write via ExecutionContext round-trips through native JSON", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        let observedFrames: number[] | undefined
        const resolver: NodeResolver = {
            getDefinition: () => ({
                ports: { inputs: [], outputs: [{ id: "out", type: "image" }] },
                execute: async (_p, ctx) => {
                    const prev = ctx.getState<number[]>("frames") ?? []
                    const updated = [...prev, prev.length]
                    ctx.setState("frames", updated)
                    observedFrames = updated
                    return [{
                        portId: "out",
                        output: { type: "image", handle: { id: "h", width: 1, height: 1, refCount: 1, textureId: "t", isGPU: true } },
                    }]
                },
            }),
        }
        const shim = new NativePipelineEngine({}, resolver) as ShimWithHandle
        try {
            shim.setGraph([asNode({ id: "n", type: "stateful" })], [])
            // Seed pre-existing state directly via native; executor should
            // read it via context.getState and append.
            shim.handle.setNodeInstanceState("n", "frames", JSON.stringify([10, 20]))
            shim.execute()
            // prev=[10,20] → appends prev.length=2 → updated=[10,20,2].
            expect(observedFrames).toEqual([10, 20, 2])
            // Native side received the updated state as JSON.
            expect(shim.handle.getNodeInstanceState("n", "frames")).toBe(JSON.stringify([10, 20, 2]))
        } finally { shim.dispose() }
    })
})

// Paint-texture retain dance (P5a-3)

type KeepaliveProbe = { _keepaliveCountForTests(textureId: string): number }

function probeKeepalive(handle: PipelineHandle, texId: string): number {
    return (handle as unknown as KeepaliveProbe)._keepaliveCountForTests(texId)
}

describe("NativePipelineEngine — paint-texture retain dance (P5a-3)", () => {
    test("setting paintCanvasTextureId retains the texture", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver) as ShimWithHandle
        try {
            expect(probeKeepalive(shim.handle, "tex-paint")).toBe(0)
            shim.setNodeInstanceState("img", "paintCanvasTextureId:layer-1", "tex-paint")
            expect(probeKeepalive(shim.handle, "tex-paint")).toBe(1)
        } finally { shim.dispose() }
    })

    test("replacing a paint texture releases the old + retains the new", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver) as ShimWithHandle
        try {
            shim.setNodeInstanceState("img", "paintCanvasTextureId:layer-1", "tex-A")
            expect(probeKeepalive(shim.handle, "tex-A")).toBe(1)

            shim.setNodeInstanceState("img", "paintCanvasTextureId:layer-1", "tex-B")
            expect(probeKeepalive(shim.handle, "tex-A")).toBe(0)
            expect(probeKeepalive(shim.handle, "tex-B")).toBe(1)
        } finally { shim.dispose() }
    })

    test("clearing (empty value) a paint texture releases the retain", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver) as ShimWithHandle
        try {
            shim.setNodeInstanceState("img", "paintCanvasTextureId:layer-1", "tex-A")
            shim.setNodeInstanceState("img", "paintCanvasTextureId:layer-1", "")
            expect(probeKeepalive(shim.handle, "tex-A")).toBe(0)
        } finally { shim.dispose() }
    })

    test("setting the same texture twice is a no-op (no double retain)", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver) as ShimWithHandle
        try {
            shim.setNodeInstanceState("img", "paintCanvasTextureId:layer-1", "tex-X")
            shim.setNodeInstanceState("img", "paintCanvasTextureId:layer-1", "tex-X")
            expect(probeKeepalive(shim.handle, "tex-X")).toBe(1)
        } finally { shim.dispose() }
    })

    test("non-paint keys do not trigger retain bookkeeping", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver) as ShimWithHandle
        try {
            shim.setNodeInstanceState("img", "someOtherState", "tex-Y")
            expect(probeKeepalive(shim.handle, "tex-Y")).toBe(0)
        } finally { shim.dispose() }
    })

    test("removeNode tombstones the retain (texture stays alive)", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver) as ShimWithHandle
        try {
            shim.setGraph([asNode({ id: "img", type: "src" })], [])
            shim.setNodeInstanceState("img", "paintCanvasTextureId:layer-1", "tex-T")
            expect(probeKeepalive(shim.handle, "tex-T")).toBe(1)

            shim.removeNode("img")
            // Texture still retained — tombstone, not release.
            expect(probeKeepalive(shim.handle, "tex-T")).toBe(1)
        } finally { shim.dispose() }
    })

    test("addNode restoring a tombstone keeps the texture retained", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver) as ShimWithHandle
        try {
            shim.setGraph([asNode({ id: "img", type: "src" })], [])
            shim.setNodeInstanceState("img", "paintCanvasTextureId:layer-1", "tex-T")
            shim.removeNode("img")
            shim.addNode(asNode({ id: "img", type: "src" }))
            expect(probeKeepalive(shim.handle, "tex-T")).toBe(1)
            // Restored state reads back from native.
            expect(shim.handle.getNodeInstanceState("img", "paintCanvasTextureId:layer-1")).toBe(`"tex-T"`)
        } finally { shim.dispose() }
    })

    test("purgeRemovedInstanceStates releases every tombstoned retain", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver) as ShimWithHandle
        try {
            shim.setGraph([
                asNode({ id: "a", type: "src" }),
                asNode({ id: "b", type: "src" }),
            ], [])
            shim.setNodeInstanceState("a", "paintCanvasTextureId:layer-1", "tex-A")
            shim.setNodeInstanceState("b", "paintCanvasTextureId:layer-1", "tex-B")
            shim.removeNode("a")
            shim.removeNode("b")
            // Both still alive (tombstoned).
            expect(probeKeepalive(shim.handle, "tex-A")).toBe(1)
            expect(probeKeepalive(shim.handle, "tex-B")).toBe(1)

            shim.purgeRemovedInstanceStates()
            expect(probeKeepalive(shim.handle, "tex-A")).toBe(0)
            expect(probeKeepalive(shim.handle, "tex-B")).toBe(0)
            expect(shim.handle.tombstoneCount()).toBe(0)
        } finally { shim.dispose() }
    })

    test("setGraph dropping a node tombstones its retain; restoring later revives it", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver) as ShimWithHandle
        try {
            shim.setGraph([asNode({ id: "img", type: "src" })], [])
            shim.setNodeInstanceState("img", "paintCanvasTextureId:layer-1", "tex-G")
            expect(probeKeepalive(shim.handle, "tex-G")).toBe(1)

            // setGraph without img → tombstoned.
            shim.setGraph([], [])
            expect(probeKeepalive(shim.handle, "tex-G")).toBe(1)

            // setGraph with img → restored.
            shim.setGraph([asNode({ id: "img", type: "src" })], [])
            expect(probeKeepalive(shim.handle, "tex-G")).toBe(1)
            expect(shim.handle.getNodeInstanceState("img", "paintCanvasTextureId:layer-1")).toBe(`"tex-G"`)
        } finally { shim.dispose() }
    })

    test("dispose with active + tombstoned retains is safe (no crash)", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver) as ShimWithHandle
        shim.setGraph([
            asNode({ id: "alive", type: "src" }),
            asNode({ id: "doomed", type: "src" }),
        ], [])
        shim.setNodeInstanceState("alive", "paintCanvasTextureId:layer-1", "tex-Alive")
        shim.setNodeInstanceState("doomed", "paintCanvasTextureId:layer-1", "tex-Doomed")
        shim.removeNode("doomed")
        // dispose drops retains then releases the handle. Post-release
        // we can't probe _keepaliveCountForTests (the Pipeline is gone),
        // so we verify by absence of crash. The other tests in this
        // suite pin the active + tombstoned retain lifecycle.
        expect(() => shim.dispose()).not.toThrow()
    })

    test("LRU eviction releases the oldest tombstone's retains", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver) as ShimWithHandle
        try {
            // The JS-side LRU cap is 20 (matches native's default).
            // Add 22 nodes, set a retained texture each, remove them in
            // order. The first two tombstones should evict, releasing
            // their retains.
            const ids: string[] = []
            for (let i = 0; i < 22; i++) ids.push(`n${i}`)
            shim.setGraph(ids.map((id) => asNode({ id, type: "src" })), [])
            for (const id of ids) {
                shim.setNodeInstanceState(id, "paintCanvasTextureId:layer-1", `tex-${id}`)
            }
            for (const id of ids) shim.removeNode(id)

            // The first two should have been LRU-evicted.
            expect(probeKeepalive(shim.handle, "tex-n0")).toBe(0)
            expect(probeKeepalive(shim.handle, "tex-n1")).toBe(0)
            // The most-recent 20 should still be retained.
            for (let i = 2; i < 22; i++) {
                expect(probeKeepalive(shim.handle, `tex-n${i}`)).toBe(1)
            }
        } finally { shim.dispose() }
    })

    // Native owns the depth (#820 P4): every deleted node with state
    // counts there, not only painted ones, and the retain goes with the
    // tombstone native drops. A second count in JS kept the texture.
    test("a retain goes when native drops its node's tombstone", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver)
        const handle = (shim as unknown as { handle: PipelineHandle }).handle
        try {
            const others = Array.from({ length: DELETED_NODE_UNDO_DEPTH }, (_, i) => `o${i}`)
            shim.setGraph([asNode({ id: "img", type: "src" }), ...others.map(id => asNode({ id, type: "src" }))], [])
            shim.setNodeInstanceState("img", "paintCanvasTextureId:layer-1", "tex-img")
            for (const id of others) handle.setNodeInstanceState(id, "someOtherState", `"${id}"`)
            shim.removeNode("img")
            for (const id of others) shim.removeNode(id)

            // Native dropped img: the undo brings back no paint state.
            expect(handle.tombstoneCount()).toBe(DELETED_NODE_UNDO_DEPTH)
            shim.addNode(asNode({ id: "img", type: "src" }))
            expect(handle.getNodeInstanceState("img", "paintCanvasTextureId:layer-1")).toBe("")
            expect(probeKeepalive(handle, "tex-img")).toBe(0)
        } finally { shim.dispose() }
    })

    // A subgraph level swap is not a delete (#820 P4): a level bigger than
    // the depth comes back whole, and a real delete's undo survives it.
    test("a level swap keeps the level it leaves, past the depth, and purge drops it", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, mutationResolver)
        const handle = (shim as unknown as { handle: PipelineHandle }).handle
        try {
            const level = Array.from({ length: DELETED_NODE_UNDO_DEPTH + 2 }, (_, i) => `l${i}`)
            shim.setGraph([asNode({ id: "gone", type: "src" }), ...level.map(id => asNode({ id, type: "src" }))], [])
            shim.setNodeInstanceState("gone", "paintCanvasTextureId:layer-1", "tex-gone")
            for (const id of level) shim.setNodeInstanceState(id, "paintCanvasTextureId:layer-1", `tex-${id}`)
            shim.removeNode("gone")
            shim.setGraph([asNode({ id: "inner", type: "src" })], [], { levelSwap: true })
            // Liveness: the swap left the level.
            expect(handle.getNodeInstanceStateKeys("l0")).toEqual(["paintCanvasTextureId:layer-1"])
            expect(handle.tombstoneCount()).toBe(1)

            shim.setGraph(level.map(id => asNode({ id, type: "src" })), [], { levelSwap: true })
            for (const id of level) {
                expect(handle.getNodeInstanceState(id, "paintCanvasTextureId:layer-1")).toBe(`"tex-${id}"`)
                expect(probeKeepalive(handle, `tex-${id}`)).toBe(1)
            }
            shim.addNode(asNode({ id: "gone", type: "src" }))
            expect(handle.getNodeInstanceState("gone", "paintCanvasTextureId:layer-1")).toBe(`"tex-gone"`)

            shim.setGraph([asNode({ id: "inner", type: "src" })], [], { levelSwap: true })
            shim.purgeRemovedInstanceStates()
            expect(handle.getNodeInstanceStateKeys("l0")).toEqual([])
            expect(probeKeepalive(handle, "tex-l0")).toBe(0)
        } finally { shim.dispose() }
    })
})

// Time-driven values (P5a-4)

// A resolver that flags "time" nodes as timeDependent (via the
// off-the-side capabilities field that PipelineNodeDefinition omits
// but the registry provides), so the shim's rebuildTimeIndex picks
// them up.
const timeResolver: NodeResolver = {
    getDefinition: (type) => {
        if (type === "time") {
            return {
                ports: { inputs: [], outputs: [{ id: "value", type: "number" }] },
                execute: () => Promise.resolve([]),
                capabilities: { timeDependent: true },
            } as unknown as PipelineNodeDefinition
        }
        if (type === "consumer") {
            return {
                ports: {
                    inputs: [{ id: "in-amount", type: "number", alignWithParam: "amount" }],
                    outputs: [{ id: "out", type: "number" }],
                },
                execute: () => Promise.resolve([]),
            }
        }
        if (type === "src") {
            return {
                ports: { inputs: [], outputs: [{ id: "out", type: "image" }] },
                execute: () => Promise.resolve([]),
            }
        }
        return undefined
    },
}

describe("NativePipelineEngine — time-driven values (P5a-4)", () => {
    test("setGraph tags time nodes; invalidateTimeNodes marks them dirty", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, timeResolver) as ShimWithHandle
        try {
            shim.setGraph([
                asNode({ id: "t", type: "time" }),
                asNode({ id: "img", type: "src" }),
            ], [])
            // After setGraph, both are dirty (markAllDirty). Execute
            // once with a sync executor that returns nothing useful so
            // we can land on a clean baseline.
            shim.handle.setExecutorCallback(() => ({
                outputs: [],
            }))
            shim.handle.execute()
            expect(shim.handle.getNodeState("t")).toBe("clean")
            expect(shim.handle.getNodeState("img")).toBe("clean")

            shim.invalidateTimeNodes()
            expect(shim.handle.getNodeState("t")).toBe("dirty")
            // Non-time-dependent "img" stays clean.
            expect(shim.handle.getNodeState("img")).toBe("clean")
        } finally { shim.dispose() }
    })

    test("filter-time-dependent nodes also dirty on invalidateTimeNodes", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, timeResolver) as ShimWithHandle
        try {
            shim.setGraph([
                asNode({ id: "img-with-time-filter", type: "src" }),
                // Its own params: two nodes of equal content share one entry, and
                // the time node's eviction dirties whoever shows it.
                asNode({ id: "img-static", type: "src", params: { v: 2 } }),
            ], [])
            shim.handle.setExecutorCallback(() => ({ outputs: [] }))
            shim.handle.execute()
            expect(shim.handle.getNodeState("img-with-time-filter")).toBe("clean")
            expect(shim.handle.getNodeState("img-static")).toBe("clean")

            shim.setFilterTimeDependentNodes(["img-with-time-filter"])
            shim.invalidateTimeNodes()
            expect(shim.handle.getNodeState("img-with-time-filter")).toBe("dirty")
            expect(shim.handle.getNodeState("img-static")).toBe("clean")
        } finally { shim.dispose() }
    })

    test("setNodeFilterTimeDependency add/remove behaves incrementally", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, timeResolver) as ShimWithHandle
        try {
            shim.setGraph([asNode({ id: "img-A", type: "src" }), asNode({ id: "img-B", type: "src", params: { v: 2 } })], [])
            shim.handle.setExecutorCallback(() => ({ outputs: [] }))
            shim.handle.execute()

            shim.setNodeFilterTimeDependency("img-A", true)
            shim.invalidateTimeNodes()
            expect(shim.handle.getNodeState("img-A")).toBe("dirty")
            expect(shim.handle.getNodeState("img-B")).toBe("clean")

            shim.handle.execute()  // back to clean
            shim.setNodeFilterTimeDependency("img-A", false)
            shim.invalidateTimeNodes()
            expect(shim.handle.getNodeState("img-A")).toBe("clean")
        } finally { shim.dispose() }
    })

    test("getTimeDrivenValues returns empty when not playing", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, timeResolver) as ShimWithHandle
        try {
            shim.setGraph([asNode({ id: "t", type: "time" })], [])
            shim.handle.setNodeInstanceState("t", "currentOutput", "0.5")
            // Not playing — empty.
            expect(shim.getTimeDrivenValues().size).toBe(0)
        } finally { shim.dispose() }
    })

    test("getTimeDrivenValues surfaces time-node currentOutput while playing", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, timeResolver) as ShimWithHandle
        try {
            shim.setGraph([asNode({ id: "t", type: "time" })], [])
            shim.setIsPlaying(true)
            shim.handle.setNodeInstanceState("t", "currentOutput", "0.42")
            const driven = shim.getTimeDrivenValues()
            expect(driven.get("t")).toEqual({ value: 0.42 })
        } finally { shim.dispose() }
    })

    test("getTimeDrivenValues includes param-aligned downstream consumers", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, timeResolver) as ShimWithHandle
        try {
            shim.setGraph(
                [asNode({ id: "t", type: "time" }), asNode({ id: "c", type: "consumer" })],
                [{ id: "c1", fromNodeId: "t", fromPortId: "value", toNodeId: "c", toPortId: "in-amount" }],
            )
            // Seed time-node output via the executor: write a number to
            // the consumer's input via the cache. The native scheduler
            // expects the producer to have run; simulate by setting an
            // executor that returns a numeric output for the time node.
            shim.handle.setExecutorCallback((req) => {
                if (req.nodeId === "t") {
                    return { outputs: [{ portId: "value", textureId: "", valueJson: "0.75", byteSize: 8 }] }
                }
                return { outputs: [] }
            })
            shim.handle.execute()
            shim.setIsPlaying(true)
            shim.handle.setNodeInstanceState("t", "currentOutput", "0.75")

            const driven = shim.getTimeDrivenValues()
            expect(driven.get("t")).toEqual({ value: 0.75 })
            // consumer's "in-amount" port aligns with param "amount" —
            // the flowing value (0.75) should mirror.
            expect(driven.get("c")).toEqual({ amount: 0.75 })
        } finally { shim.dispose() }
    })

    test("addNode adds a time-typed node to timeNodeIds; removeNode drops it", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, timeResolver) as ShimWithHandle
        try {
            shim.setGraph([], [])
            shim.addNode(asNode({ id: "t", type: "time" }))
            shim.setIsPlaying(true)
            shim.handle.setNodeInstanceState("t", "currentOutput", "1.5")
            expect(shim.getTimeDrivenValues().get("t")).toEqual({ value: 1.5 })

            shim.removeNode("t")
            expect(shim.getTimeDrivenValues().has("t")).toBe(false)
        } finally { shim.dispose() }
    })

    test("invalidateTimeNodes also evicts transitive downstream so they re-execute", () => {
        // Native's inputsHash is connection-id-only (not content-addressed).
        // Without evicting downstream, a node fed by a time-dependent
        // upstream would cache-hit on every playback tick even though the
        // upstream produces fresh content. Reproduced via a script → Renderer2D
        // going blank on Play.
        if (!magerie.pipeline || !magerie.graph) throw new Error("native bindings not bound")
        const shim = new NativePipelineEngine({}, timeResolver) as ShimWithHandle
        try {
            const g = magerie.graph.create()!
            g.addNode({ id: "t", type: "time", x: 0, y: 0, params: {} })
            g.addNode({ id: "consumer", type: "consumer", x: 100, y: 0, params: {} })
            g.connect({ id: "c1", fromNodeId: "t", fromPortId: "value", toNodeId: "consumer", toPortId: "in-amount" })
            shim.handle.bindGraph(g.id)
            // Note: shim's setGraph normally populates timeNodeIds, but we
            // bypass it here by talking to the handle directly. Seed the
            // set explicitly so invalidateTimeNodes targets the time node.
            ;(shim as unknown as { timeNodeIds: Set<string> }).timeNodeIds.add("t")
            // Mirror nodeMap so size/getTimeDrivenValues works without
            // confusing the shim's lookups (not strictly needed for this
            // assertion but keeps state consistent).
            ;(shim as unknown as { nodeMap: Map<string, unknown> }).nodeMap.set("t", { id: "t", type: "time", x: 0, y: 0, params: {} })
            ;(shim as unknown as { nodeMap: Map<string, unknown> }).nodeMap.set("consumer", { id: "consumer", type: "consumer", x: 100, y: 0, params: {} })

            let timeCalls = 0
            let consumerCalls = 0
            shim.handle.setExecutorCallback((req) => {
                if (req.nodeType === "time") {
                    timeCalls += 1
                    return { outputs: [{ portId: "value", textureId: "", valueJson: String(timeCalls), byteSize: 4 }] }
                }
                if (req.nodeType === "consumer") {
                    consumerCalls += 1
                    return { outputs: [{ portId: "out", textureId: `t-${consumerCalls}`, valueJson: "", byteSize: 1 }] }
                }
                return { outputs: [] }
            })

            shim.handle.markNodeDirty("t")
            shim.handle.execute()
            expect(timeCalls).toBe(1)
            expect(consumerCalls).toBe(1)

            // Tick 1: invalidate → both re-execute.
            shim.invalidateTimeNodes()
            shim.handle.execute()
            expect(timeCalls).toBe(2)
            expect(consumerCalls).toBe(2)

            // Tick 2: same.
            shim.invalidateTimeNodes()
            shim.handle.execute()
            expect(timeCalls).toBe(3)
            expect(consumerCalls).toBe(3)

            g.release()
        } finally { shim.dispose() }
    })

    test("invalidateTimeNodes evicts cache so playback ticks re-execute", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, timeResolver) as ShimWithHandle
        try {
            shim.setGraph([asNode({ id: "t", type: "time" })], [])
            let calls = 0
            shim.handle.setExecutorCallback(() => {
                calls += 1
                return { outputs: [{ portId: "value", textureId: "", valueJson: "0.5", byteSize: 8 }] }
            })

            // Initial execute: cache miss, executor runs.
            shim.handle.execute()
            expect(calls).toBe(1)

            // Re-execute with no changes: cache hit, no fresh dispatch.
            shim.handle.execute()
            expect(calls).toBe(1)

            // Simulate a playback tick: invalidateTimeNodes must drop
            // the cache + mark dirty, otherwise the cache key (which
            // doesn't include time) hits and the executor never runs.
            shim.invalidateTimeNodes()
            shim.handle.execute()
            expect(calls).toBe(2)

            // Subsequent tick: same behaviour, executor fires again.
            shim.invalidateTimeNodes()
            shim.handle.execute()
            expect(calls).toBe(3)
        } finally { shim.dispose() }
    })

    test("rebuildTimeIndex on setGraph picks up the right node-types", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, timeResolver) as ShimWithHandle
        try {
            // Initially mix time + non-time.
            shim.setGraph([
                asNode({ id: "t", type: "time" }),
                asNode({ id: "x", type: "src" }),
            ], [])
            shim.setIsPlaying(true)
            shim.handle.setNodeInstanceState("t", "currentOutput", "2.0")
            expect(shim.getTimeDrivenValues().has("t")).toBe(true)

            // Now setGraph without the time node.
            shim.setGraph([asNode({ id: "x", type: "src" })], [])
            expect(shim.getTimeDrivenValues().has("t")).toBe(false)
        } finally { shim.dispose() }
    })
})

// renderer2d end-to-end (P5-pre-c-1)

describe("NativePipelineEngine — renderer2d round-trip end-to-end", () => {
    function makeRendererResolver(): NodeResolver {
        return {
            getDefinition: (type) => {
                if (type === "plot") {
                    return {
                        ports: { inputs: [], outputs: [{ id: "out-renderer2d", type: "renderer2d" }] },
                        execute: async (_p, ctx) => [{
                            portId: "out-renderer2d",
                            output: {
                                type: "renderer2d",
                                renderable: {
                                    type: "canvas2d",
                                    paint: () => { /* test stub */ },
                                    // Mark identifiable so the consumer can verify
                                    // it received the same closure instance.
                                    __testTag: `plot-from-${ctx.nodeId}`,
                                } as unknown as Renderable,
                            },
                        }],
                    }
                }
                if (type === "renderer2d-consumer") {
                    return {
                        ports: {
                            inputs: [{ id: "in-renderer2d", type: "renderer2d" }],
                            outputs: [{ id: "out", type: "image" }],
                        },
                        execute: async (_p, ctx) => {
                            const inp = ctx.getInput("in-renderer2d")
                            const tag = inp?.type === "renderer2d"
                                ? (inp.renderable as unknown as { __testTag?: string }).__testTag ?? "no-tag"
                                : `expected-renderer2d-got-${inp?.type ?? "null"}`
                            return [{
                                portId: "out",
                                output: {
                                    type: "image",
                                    handle: { id: "h", width: 1, height: 1, refCount: 1, textureId: `consumed:${tag}`, isGPU: true },
                                },
                            }]
                        },
                    }
                }
                return undefined
            },
        }
    }

    test("Plot → Renderer2D round-trips the Renderable closure", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, makeRendererResolver())
        try {
            shim.setGraph(
                [asNode({ id: "plot-1", type: "plot" }), asNode({ id: "r2d", type: "renderer2d-consumer" })],
                [{ id: "c1", fromNodeId: "plot-1", fromPortId: "plot-1-out-renderer2d", toNodeId: "r2d", toPortId: "r2d-in-renderer2d" }],
            )
            shim.execute()

            const out = shim.getNodeOutput("r2d", "out")
            if (!out || out.type !== "image") throw new Error("expected image")
            // The consumer extracted __testTag from the upstream Renderable
            // → "plot-from-plot-1" makes it into the texture id.
            expect(out.handle.textureId).toBe("consumed:plot-from-plot-1")
        } finally { shim.dispose() }
    })

    test("removeNode drops the stash entry for that nodeId", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, makeRendererResolver()) as ShimWithHandle
        try {
            shim.setGraph([asNode({ id: "plot-1", type: "plot" })], [])
            shim.execute()

            // After execute, the stash should hold the Renderable.
            const stashRef = (shim as unknown as { renderer2dStash: Map<string, Renderable> }).renderer2dStash
            expect(stashRef.has("plot-1|out-renderer2d")).toBe(true)

            shim.removeNode("plot-1")
            expect(stashRef.has("plot-1|out-renderer2d")).toBe(false)
        } finally { shim.dispose() }
    })

    test("setGraph dropping a renderer2d-producing node clears its stash entry", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        const shim = new NativePipelineEngine({}, makeRendererResolver()) as ShimWithHandle
        try {
            shim.setGraph([asNode({ id: "plot-1", type: "plot" })], [])
            shim.execute()
            const stashRef = (shim as unknown as { renderer2dStash: Map<string, Renderable> }).renderer2dStash
            expect(stashRef.has("plot-1|out-renderer2d")).toBe(true)

            shim.setGraph([], [])
            expect(stashRef.has("plot-1|out-renderer2d")).toBe(false)
        } finally { shim.dispose() }
    })

    test("re-executing the producer overwrites the stash entry with the fresh closure", () => {
        if (!magerie.pipeline) throw new Error("magerie.pipeline not bound")
        let counter = 0
        const resolver: NodeResolver = {
            getDefinition: (type) => {
                if (type === "plot") {
                    return {
                        ports: { inputs: [], outputs: [{ id: "out-renderer2d", type: "renderer2d" }] },
                        execute: async () => {
                            counter += 1
                            return [{
                                portId: "out-renderer2d",
                                output: {
                                    type: "renderer2d",
                                    renderable: {
                                        type: "canvas2d",
                                        paint: () => { /* noop */ },
                                        __id: counter,
                                    } as unknown as Renderable,
                                },
                            }]
                        },
                    }
                }
                return undefined
            },
        }
        const shim = new NativePipelineEngine({}, resolver) as ShimWithHandle
        try {
            shim.setGraph([asNode({ id: "plot-1", type: "plot", params: { seed: 1 } })], [])
            shim.execute()
            const stashRef = (shim as unknown as { renderer2dStash: Map<string, Renderable> }).renderer2dStash
            const first = stashRef.get("plot-1|out-renderer2d")
            expect((first as unknown as { __id?: number })?.__id).toBe(1)

            // Param change → cache invalidates → executor reruns → new Renderable.
            shim.updateNodeParams("plot-1", { seed: 2 } as unknown as never)
            shim.execute()
            const second = stashRef.get("plot-1|out-renderer2d")
            expect((second as unknown as { __id?: number })?.__id).toBe(2)
            expect(second).not.toBe(first)
        } finally { shim.dispose() }
    })
})

describe("NativePipelineEngine — renderer2d metadata round-trip", () => {
    // A renderer2d output's Renderable is a closure stashed JS-side, but its
    // metadata (suggestedResolution from //@resolution) is plain JSON and must
    // survive the encode -> native -> translate round-trip, or the downstream
    // Renderer2D falls back to the default size and //@resolution is ignored.
    test("suggestedResolution survives the native round-trip", () => {
        const renderable = { kind: "canvas2d", id: "r", paint: () => {} } as unknown as Renderable
        const portOutput: PortOutput = {
            portId: "out-out",
            output: {
                type: "renderer2d",
                renderable,
                metadata: { suggestedResolution: { width: 1024, height: 768 } },
            },
        }
        const [native] = encodeNodeOutputToNative(portOutput, "node1")
        const stash = new Map<string, Renderable>([["node1|out-out", renderable]])
        const back = translateNativeOutputToNodeOutput(native, "renderer2d", stash)
        expect(back.type).toBe("renderer2d")
        if (back.type !== "renderer2d") throw new Error("type guard")
        expect(back.metadata?.suggestedResolution).toEqual({ width: 1024, height: 768 })
        expect(back.renderable).toBe(renderable)
    })
})

