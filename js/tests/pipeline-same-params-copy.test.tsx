// A copy of a node with the same params leaves the original's output alone.
//
// An artist try's run added an HSL Adjust with the original's params
// (node.get()) on a new picture, and the original's export then read
// "empty". The board adds a node and then its wire, so each node runs once
// unwired. The original's unwired run had left an entry under
// type|params|no inputs, and the copy's unwired run hit it. A cache read put
// the ENTRY'S OWNER (the original) back on that key, so the original showed
// "Missing image input" as clean until something re-ran it. A copy wired to
// the original's own input hit the original's real entry and put it right,
// which is why only a copy on another input showed it.
//
// The second half: a node showing another node's entry lost it when the
// owner was evicted (a time node's tick, a proxy or Flipbook refresh) and
// nothing re-ran it, so it read nothing. An explicit eviction now dirties
// those readers too.

import { describe, describeIf, test, expect } from "./framework"
import { NativePipelineEngine, isGPUAvailable } from "../src/pipeline"
import type { NodeResolver, ExecutableNode, NodeOutput } from "../src/pipeline"

function image(textureId: string): NodeOutput {
    return { type: "image", handle: { id: textureId, width: 8, height: 8, refCount: 1, textureId, isGPU: true } }
}

function texOf(out: NodeOutput | null | undefined): string {
    if (out?.type === "image") return (out.handle as { textureId?: string }).textureId ?? "?"
    return String(out?.type ?? null)
}

function asNode(id: string, type: string, params: Record<string, unknown> = {}): ExecutableNode {
    return { id, type, params } as unknown as ExecutableNode
}

let made = 0
const resolver: NodeResolver = {
    getDefinition: (type) => {
        if (type === "src") return {
            ports: { inputs: [], outputs: [{ id: "out-image", type: "image" }] },
            execute: (p: { v?: number }) => Promise.resolve([{ portId: "out-image", output: image(`src-${p.v ?? 0}`) }]),
        } as never
        if (type === "f") return {
            ports: { inputs: [{ id: "in-image", type: "image" }], outputs: [{ id: "out-image", type: "image" }] },
            execute: async (p: { s?: number }, ctx: { getInput(id: string): NodeOutput | null }) => {
                const input = ctx.getInput("in-image")
                if (!input) return [{ portId: "out-image", output: { type: "error", message: "Missing image input" } }]
                return [{ portId: "out-image", output: image(`f${p.s}(${texOf(input)})#${++made}`) }]
            },
        } as never
        return undefined
    },
}

/** Passes until the async chain has settled into the pipeline. */
async function runOut(engine: NativePipelineEngine): Promise<void> {
    for (let pass = 0; pass < 4; pass++) {
        await engine.execute()
        for (let i = 0; i < 5; i++) await Promise.resolve()
    }
}

function wire(id: string, from: string, to: string) {
    return { id, fromNodeId: from, fromPortId: "out-image", toNodeId: to, toPortId: "in-image" }
}

/** As a run builds: each node added and run before its wire lands. */
async function addThenWire(engine: NativePipelineEngine, node: ExecutableNode, from: string | null): Promise<void> {
    engine.addNode(node)
    await runOut(engine)
    if (from) {
        engine.addConnection(wire(`w-${node.id}`, from, node.id))
        await runOut(engine)
    }
}

type Kind = { name: string; source: (id: string, n: number) => ExecutableNode; filter: (id: string) => ExecutableNode }

const MOCK: Kind = {
    name: "a mock filter",
    source: (id, n) => asNode(id, "src", { v: n }),
    filter: (id) => asNode(id, "f", { s: 2 }),
}

const HSL_PARAMS = { hue: 0, saturation: 0.15, lightness: 0.02, targetHue: 0, targetRange: 180, targetFalloff: 0.5 }
const REAL: Kind = {
    name: "HSL Adjust",
    source: (id, n) => asNode(id, "noise", { type: "perlin", scale: 4 + n, seed: n, octaves: 2, width: 64, height: 64 }),
    filter: (id) => asNode(id, "hslAdjust", { ...HSL_PARAMS }),
}

function suite(kind: Kind, engineOf: () => NativePipelineEngine) {
    for (const copyInput of ["another picture", "nothing"] as const) {
        test(`${kind.name} fed ${copyInput}: the original keeps its picture`, async () => {
            // Each test's engine is released at its end: its native pipeline,
            // cache and textures go with it instead of living out the run.
            const engine = engineOf()
            try {
                await addThenWire(engine, kind.source("pic", 1), null)
                await addThenWire(engine, kind.filter("orig"), "pic")
                const before = engine.getNodeOutput("orig", "out-image")
                expect(before?.type).toBe("image")

                if (copyInput === "another picture") await addThenWire(engine, kind.source("pic2", 2), null)
                await addThenWire(engine, kind.filter("copy"), copyInput === "another picture" ? "pic2" : null)
                // Liveness: the copy ran, on its own picture or to its missing-input
                // error (no texture, so it reads as empty).
                expect(engine.getNodeOutput("copy", "out-image")?.type).toBe(copyInput === "another picture" ? "image" : "empty")
                expect(texOf(engine.getNodeOutput("orig", "out-image"))).toBe(texOf(before))
            } finally {
                engine.dispose()
            }
        })
    }
}

describe("a copy with the same params leaves the original's output alone", () => {
    suite(MOCK, () => new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver))
})

describeIf(isGPUAvailable(), "a copy with the same params leaves the original's output alone (the real nodes)", () => {
    suite(REAL, () => new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }))
})

/** Two nodes of one type with equal params, one unwired and one wired, in
 *  either order: each reads its own entry, on the first pass and after both
 *  run again. */
function neverEachOthers(kind: Kind, engineOf: () => NativePipelineEngine) {
    for (const first of ["unwired", "wired"] as const) {
        test(`${kind.name}, the ${first} one added first: neither reads the other's entry`, async () => {
            const engine = engineOf()
            try {
                await addThenWire(engine, kind.source("pic", 1), null)
                const addUnwired = () => addThenWire(engine, kind.filter("loose"), null)
                const addWired = () => addThenWire(engine, kind.filter("wired"), "pic")
                if (first === "unwired") { await addUnwired(); await addWired() } else { await addWired(); await addUnwired() }
                const check = () => {
                    expect(engine.getNodeOutput("wired", "out-image")?.type).toBe("image")
                    // The missing-input error has no texture, so it reads as empty.
                    expect(engine.getNodeOutput("loose", "out-image")?.type).toBe("empty")
                }
                check()
                for (const id of ["loose", "wired", "loose"]) {
                    engine.invalidateNodeOutput(id)
                    await runOut(engine)
                    check()
                }
            } finally {
                engine.dispose()
            }
        })
    }
}

describe("an unwired and a wired node with equal params never read each other's entry", () => {
    neverEachOthers(MOCK, () => new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }, resolver))
})

describeIf(isGPUAvailable(), "an unwired and a wired node with equal params never read each other's entry (the real nodes)", () => {
    neverEachOthers(REAL, () => new NativePipelineEngine({ autoExecute: false, debounceMs: 0 }))
})
