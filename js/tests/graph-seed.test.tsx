// @census nodes
// The graph Seed: every node with a `seed` param has a Seed input (`in-seed`)
// on its Seed row, and a wired number ADDS to the node's own Seed (natively,
// MergeParamDrivingInputs in src/core/pipeline/PipelineDrivenParams.cpp). One
// Number node wired into every Seed rolls the whole graph again; each node
// keeps apart from the others by its own Seed.
//
// The e2e cases measure pixels through the production engine, for a node with
// a native executor (Noise) and one with a JS executor (Hue Patches): an
// override that reaches one executor kind only is a dead input on the other.

import { describe, test, expect, readTexture } from "./framework"
import { NativePipelineEngine } from "../src/pipeline"
import { getNodeRegistry, SEED_INPUT_PORT_ID, validateParameterGroups } from "../src/nodes"
import { alignedParamWiring } from "../src/node-graph/paramWiring"
import type { Connection, GraphNode } from "../src/node-graph/types"
import type { ExecutableNode } from "../src/pipeline/types"

function execNode(id: string, type: string, params?: Record<string, unknown>): ExecutableNode {
    const def = getNodeRegistry().get(type)
    if (!def) throw new Error(`no definition for ${type}`)
    return {
        id, type, x: 0, y: 0, label: id,
        inputs: def.ports.inputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type, alignWithParam: p.alignWithParam })),
        outputs: def.ports.outputs.map(p => ({ id: `${id}-${p.id}`, name: p.name, type: p.type })),
        params: { ...(def.getDefaultParams() as Record<string, unknown>), ...params },
    } as unknown as ExecutableNode
}

function numberNode(id: string, value: number): ExecutableNode {
    return {
        id, type: "number", x: 0, y: 0, label: id,
        inputs: [{ id: `${id}-in-value`, name: "Value", type: "number" }],
        outputs: [{ id: `${id}-out-value`, name: "Value", type: "number" }],
        params: { mode: "scalar", value, x: 0, y: 0, z: 0, w: 0 },
    } as unknown as ExecutableNode
}

function wire(from: string, fromPort: string, to: string, toPort: string): Connection {
    return { id: `${from}:${fromPort}->${to}:${toPort}`, fromNodeId: from, fromPortId: `${from}-${fromPort}`, toNodeId: to, toPortId: `${to}-${toPort}` }
}

function pixels(engine: NativePipelineEngine, nodeId: string): number[] {
    const out = engine.getNodeOutput(nodeId, "out-image")
    if (!out || out.type !== "image" || !out.handle.isGPU) throw new Error(`no GPU image on ${nodeId}`)
    const picture = readTexture(out.handle.textureId)
    const samples: number[] = []
    for (let y = 0; y < picture.height; y += 8) {
        for (let x = 0; x < picture.width; x += 8) {
            const { r, g, b } = picture.at(x, y)
            samples.push(r, g, b)
        }
    }
    return samples
}

function diffs(a: number[], b: number[]): number {
    let n = 0
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 2) n++
    return n
}

/** Runs `type` (fed by `feed` when it is a filter) once at its own `seed`, and
 *  once at own `ownSeed` with a Number of `wired` into its Seed input. */
async function runSeeded(type: string, opts: { seed?: number; ownSeed?: number; wired?: number; feed?: boolean }): Promise<number[]> {
    const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
    try {
        const size = { width: 128, height: 128 }
        const nodes: ExecutableNode[] = []
        const conns: Connection[] = []
        if (opts.feed) {
            nodes.push(execNode("src", "noise", { type: "simplex", scale: 4, ...size }))
            conns.push(wire("src", "out-image", "n", "in-image"))
        }
        nodes.push(execNode("n", type, { seed: opts.ownSeed ?? opts.seed ?? 0, ...(opts.feed ? {} : size) }))
        if (opts.wired !== undefined) {
            nodes.push(numberNode("world", opts.wired))
            conns.push(wire("world", "out-value", "n", SEED_INPUT_PORT_ID))
        }
        engine.setGraph(nodes, conns)
        await engine.execute()
        return pixels(engine, "n")
    } finally {
        engine.dispose()
    }
}

describe("graph Seed: every seeded node has the input", () => {
    test("each node with a seed param has in-seed on the Seed row, ungrouped and above the groups", () => {
        const seeded: string[] = []
        const warnings: string[] = []
        const warn = console.warn
        console.warn = (...args: unknown[]) => { warnings.push(args.join(" ")) }
        try {
            for (const def of getNodeRegistry().getAll()) {
                const seed = def.parameters?.seed
                if (!seed || (seed.type !== "number" && seed.type !== "slider")) continue
                seeded.push(def.type)
                const port = def.ports.inputs.find(p => p.id === SEED_INPUT_PORT_ID)
                expect(port?.type).toBe("number")
                expect(port?.alignWithParam).toBe("seed")
                expect(seed.group).toBe(undefined)
                validateParameterGroups(def)
            }
        } finally {
            console.warn = warn
        }
        expect(warnings.filter(w => w.includes("\"seed\""))).toEqual([])
        // The random nodes the map graph and the guides use: a node that loses
        // its Seed param (or gains one) shows up here.
        for (const type of ["noise", "scatter", "particles", "splatterCircular", "runOff", "floodFill", "huePatches", "tileGrid"]) {
            expect(seeded.includes(type)).toBe(true)
        }
    })

    test("a node without a seed param gets no Seed input", () => {
        const blur = getNodeRegistry().get("blur")!
        expect(blur.ports.inputs.some(p => p.id === SEED_INPUT_PORT_ID)).toBe(false)
    })
})

describe("graph Seed e2e: the wired number adds to the node's own Seed", () => {
    test("Noise (native executor): own 3 + wired 4 draws own 7", async () => {
        const seven = await runSeeded("noise", { seed: 7 })
        const three = await runSeeded("noise", { seed: 3 })
        const summed = await runSeeded("noise", { ownSeed: 3, wired: 4 })
        expect(diffs(seven, three)).toBeGreaterThan(seven.length / 4)
        expect(diffs(summed, seven)).toBe(0)
    })

    test("Hue Patches (JS executor): own 3 + wired 4 draws own 7", async () => {
        const seven = await runSeeded("huePatches", { seed: 7, feed: true })
        const three = await runSeeded("huePatches", { seed: 3, feed: true })
        const summed = await runSeeded("huePatches", { ownSeed: 3, wired: 4, feed: true })
        expect(diffs(seven, three)).toBeGreaterThan(0)
        expect(diffs(summed, seven)).toBe(0)
    })

    test("one Number into two Noise nodes: both roll, and they stay apart by their own Seeds", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        try {
            const size = { width: 128, height: 128 }
            engine.setGraph([
                execNode("a", "noise", { seed: 0, ...size }),
                execNode("b", "noise", { seed: 1, ...size }),
                numberNode("world", 10),
            ], [wire("world", "out-value", "a", SEED_INPUT_PORT_ID), wire("world", "out-value", "b", SEED_INPUT_PORT_ID)])
            await engine.execute()
            const a10 = pixels(engine, "a"), b10 = pixels(engine, "b")
            expect(diffs(a10, b10)).toBeGreaterThan(a10.length / 4)

            engine.updateNodeParams("world", { value: 20 } as never)
            await engine.execute()
            expect(diffs(pixels(engine, "a"), a10)).toBeGreaterThan(a10.length / 4)
            expect(diffs(pixels(engine, "b"), b10)).toBeGreaterThan(b10.length / 4)
        } finally {
            engine.dispose()
        }
    })
})

describe("graph Seed: the Seed row stays the node's own", () => {
    test("a wired Seed does not make the Seed control read-only", () => {
        const def = getNodeRegistry().get("noise")!
        const node = {
            id: "n", type: "noise", x: 0, y: 0, label: "n",
            inputs: def.ports.inputs.map(p => ({ ...p })), outputs: def.ports.outputs.map(p => ({ ...p })),
            params: def.getDefaultParams(),
        } as unknown as GraphNode
        const world = { id: "w", type: "number", x: 0, y: 0, label: "w", inputs: [], outputs: [], params: {} } as unknown as GraphNode
        const conns = [
            { id: "c1", fromNodeId: "w", fromPortId: "w-out-value", toNodeId: "n", toPortId: `n-${SEED_INPUT_PORT_ID}` },
            { id: "c2", fromNodeId: "w", fromPortId: "w-out-value", toNodeId: "n", toPortId: "n-in-param-scale" },
        ]
        const wiring = alignedParamWiring(node, conns, new Map([["n", node], ["w", world]]))
        expect(wiring.connectedParamKeys.has("seed")).toBe(false)
        expect(wiring.connectedParamKeys.has("scale")).toBe(true)
    })
})
