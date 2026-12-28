// Pipeline End-to-End Tests
// Verifies multi-node pipeline workflows, replaceConnection regression,
// dirty propagation, caching, and texture ownership patterns.

import { describe, test, expect, beforeEach } from "./framework"
import { NativePipelineEngine } from "../src/pipeline"
import { getNodeRegistry, clearJavaScriptArm } from "../src/nodes"
import type { Connection } from "../src/node-graph/types"
import type { ExecutableNode } from "../src/pipeline/types"
import { requestRunsInGraph, requestRunsInParams } from "./test-helpers"

// Helpers

function createExecNode(
    id: string,
    type: "noise" | "blur" | "invert" | "threshold" | "levels" | "colorAdjust" | "crop" | "blend" | "export"
): ExecutableNode {
    const registry = getNodeRegistry()
    const def = registry.get(type as any)
    const params = def ? def.getDefaultParams() : {}

    // Build port lists from definition
    const inputs = def?.ports.inputs.map(p => ({ id: p.id, name: p.name, type: p.type })) ?? []
    const outputs = def?.ports.outputs.map(p => ({ id: p.id, name: p.name, type: p.type })) ?? []

    return {
        id,
        type: type as any,
        x: 0,
        y: 0,
        label: id,
        inputs,
        outputs,
        params,
    } as ExecutableNode
}

function connect(fromId: string, fromPort: string, toId: string, toPort: string): Connection {
    return {
        id: `${fromId}:${fromPort}->${toId}:${toPort}`,
        fromNodeId: fromId,
        fromPortId: fromPort,
        toNodeId: toId,
        toPortId: toPort,
    }
}

// Linear Chain Workflows

describe("pipeline e2e: linear chains", () => {
    let engine: NativePipelineEngine

    beforeEach(() => {
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
    })

    test("noise -> blur -> output: all nodes clean with cached results", async () => {
        const nodes = [
            createExecNode("n1", "noise"),
            createExecNode("b1", "blur"),
            createExecNode("o1", "export"),
        ]
        const conns = [
            connect("n1", "out-image", "b1", "in-image"),
            connect("b1", "out-image", "o1", "in-image"),
        ]
        engine.setGraph(nodes, conns)
        await engine.execute()

        const state = engine.getState()
        expect(state.nodeStates.get("n1")).toBe("clean")
        expect(state.nodeStates.get("b1")).toBe("clean")
        expect(state.nodeStates.get("o1")).toBe("clean")
        expect(state.status).toBe("idle")
    })

    test("export node's owned-copy output flows to nodeComplete (#418 regression pin)", async () => {
        // REGRESSION: the export node declares an output port, so its executor's
        // owned-copy image reaches result.outputs. If it declared no output port,
        // translateSettledRecord would drop it and the node's texture would never
        // land in nodeOutputTextures - breaking the preview + the Export button.
        const nodes = [createExecNode("n1", "noise"), createExecNode("o1", "export")]
        const conns = [connect("n1", "out-image", "o1", "in-image")]
        const exportOuts: string[] = []
        engine.on("nodeComplete", (r: { nodeId: string; outputs: Array<{ portId: string; output: { type: string } }> }) => {
            if (r.nodeId === "o1") for (const o of r.outputs) exportOuts.push(`${o.portId}:${o.output.type}`)
        })
        engine.setGraph(nodes, conns)
        await engine.execute()
        expect(exportOuts.includes("result:image")).toBe(true)  // the owned copy flowed, not dropped
    })

    test("noise -> blur -> levels -> output: 4-node chain executes in order", async () => {
        const nodes = [
            createExecNode("n1", "noise"),
            createExecNode("b1", "blur"),
            createExecNode("lv", "levels"),
            createExecNode("o1", "export"),
        ]
        const conns = [
            connect("n1", "out-image", "b1", "in-image"),
            connect("b1", "out-image", "lv", "in-image"),
            connect("lv", "out-image", "o1", "in-image"),
        ]
        engine.setGraph(nodes, conns)

        const order = engine.getExecutionOrder()
        expect(order.indexOf("n1")).toBeLessThan(order.indexOf("b1"))
        expect(order.indexOf("b1")).toBeLessThan(order.indexOf("lv"))
        expect(order.indexOf("lv")).toBeLessThan(order.indexOf("o1"))

        await engine.execute()

        const state = engine.getState()
        for (const node of nodes) {
            expect(state.nodeStates.get(node.id)).toBe("clean")
        }
    })

})

// Diamond Graph Workflows

describe("pipeline e2e: diamond graphs", () => {
    let engine: NativePipelineEngine

    beforeEach(() => {
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
    })

    test("noise -> [blur, invert] -> blend -> output (fan-out/fan-in)", async () => {
        const nodes = [
            createExecNode("n1", "noise"),
            createExecNode("b1", "blur"),
            createExecNode("inv", "invert"),
            createExecNode("bl", "blend"),
            createExecNode("o1", "export"),
        ]
        const conns = [
            connect("n1", "out-image", "b1", "in-image"),
            connect("n1", "out-image", "inv", "in-image"),
            connect("b1", "out-image", "bl", "in-a"),
            connect("inv", "out-image", "bl", "in-b"),
            connect("bl", "out-image", "o1", "in-image"),
        ]
        engine.setGraph(nodes, conns)
        await engine.execute()

        const state = engine.getState()
        for (const node of nodes) {
            expect(state.nodeStates.get(node.id)).toBe("clean")
        }
    })

    test("noise1 + noise2 -> blend -> output: two independent sources", async () => {
        const nodes = [
            createExecNode("n1", "noise"),
            createExecNode("n2", "noise"),
            createExecNode("bl", "blend"),
            createExecNode("o1", "export"),
        ]
        const conns = [
            connect("n1", "out-image", "bl", "in-a"),
            connect("n2", "out-image", "bl", "in-b"),
            connect("bl", "out-image", "o1", "in-image"),
        ]
        engine.setGraph(nodes, conns)
        await engine.execute()

        const state = engine.getState()
        for (const node of nodes) {
            expect(state.nodeStates.get(node.id)).toBe("clean")
        }
    })

    test("noise -> [blur, threshold] -> blend -> invert -> output", async () => {
        const nodes = [
            createExecNode("n1", "noise"),
            createExecNode("b1", "blur"),
            createExecNode("th", "threshold"),
            createExecNode("bl", "blend"),
            createExecNode("inv", "invert"),
            createExecNode("o1", "export"),
        ]
        const conns = [
            connect("n1", "out-image", "b1", "in-image"),
            connect("n1", "out-image", "th", "in-image"),
            connect("b1", "out-image", "bl", "in-a"),
            connect("th", "out-image", "bl", "in-b"),
            connect("bl", "out-image", "inv", "in-image"),
            connect("inv", "out-image", "o1", "in-image"),
        ]
        engine.setGraph(nodes, conns)
        await engine.execute()

        const state = engine.getState()
        for (const node of nodes) {
            expect(state.nodeStates.get(node.id)).toBe("clean")
        }
    })

    test("execution order respects dependencies in diamond", async () => {
        const nodes = [
            createExecNode("n1", "noise"),
            createExecNode("b1", "blur"),
            createExecNode("inv", "invert"),
            createExecNode("bl", "blend"),
        ]
        const conns = [
            connect("n1", "out-image", "b1", "in-image"),
            connect("n1", "out-image", "inv", "in-image"),
            connect("b1", "out-image", "bl", "in-a"),
            connect("inv", "out-image", "bl", "in-b"),
        ]
        engine.setGraph(nodes, conns)
        const order = engine.getExecutionOrder()

        expect(order.indexOf("n1")).toBeLessThan(order.indexOf("b1"))
        expect(order.indexOf("n1")).toBeLessThan(order.indexOf("inv"))
        expect(order.indexOf("b1")).toBeLessThan(order.indexOf("bl"))
        expect(order.indexOf("inv")).toBeLessThan(order.indexOf("bl"))
    })
})

// replaceConnection Regression Tests

describe("pipeline e2e: replaceConnection regression", () => {
    let engine: NativePipelineEngine

    beforeEach(() => {
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
    })

    test("atomic replace: A->C replaced with B->C, C executes with B input", async () => {
        const nodes = [
            createExecNode("A", "noise"),
            createExecNode("B", "noise"),
            createExecNode("C", "export"),
        ]
        const connAC = connect("A", "out-image", "C", "in-image")
        engine.setGraph(nodes, [connAC])
        await engine.execute()
        expect(engine.getState().nodeStates.get("C")).toBe("clean")

        // Replace A->C with B->C
        engine.removeConnection(connAC.id)
        const connBC = connect("B", "out-image", "C", "in-image")
        engine.addConnection(connBC)
        await engine.execute()

        expect(engine.getState().nodeStates.get("C")).toBe("clean")
        expect(engine.getState().errors.has("C")).toBe(false)
    })

    test("replace does not leave target stuck dirty", async () => {
        const nodes = [
            createExecNode("A", "noise"),
            createExecNode("B", "noise"),
            createExecNode("C", "blur"),
            createExecNode("D", "export"),
        ]
        const connAC = connect("A", "out-image", "C", "in-image")
        const connCD = connect("C", "out-image", "D", "in-image")
        engine.setGraph(nodes, [connAC, connCD])
        await engine.execute()

        // Replace A->C with B->C
        engine.removeConnection(connAC.id)
        engine.addConnection(connect("B", "out-image", "C", "in-image"))
        await engine.execute()

        const state = engine.getState()
        expect(state.nodeStates.get("C")).toBe("clean")
        expect(state.nodeStates.get("D")).toBe("clean")
    })

    test("replace on blend node: swap A input source", async () => {
        const nodes = [
            createExecNode("n1", "noise"),
            createExecNode("n2", "noise"),
            createExecNode("n3", "noise"),
            createExecNode("bl", "blend"),
            createExecNode("o1", "export"),
        ]
        const connN1_BL = connect("n1", "out-image", "bl", "in-a")
        const connN2_BL = connect("n2", "out-image", "bl", "in-b")
        const connBL_O = connect("bl", "out-image", "o1", "in-image")
        engine.setGraph(nodes, [connN1_BL, connN2_BL, connBL_O])
        await engine.execute()

        // Replace n1->bl:in-a with n3->bl:in-a
        engine.removeConnection(connN1_BL.id)
        engine.addConnection(connect("n3", "out-image", "bl", "in-a"))
        await engine.execute()

        expect(engine.getState().nodeStates.get("bl")).toBe("clean")
        expect(engine.getState().nodeStates.get("o1")).toBe("clean")
    })

    test("double replace: two rapid replacements, final state correct", async () => {
        const nodes = [
            createExecNode("A", "noise"),
            createExecNode("B", "noise"),
            createExecNode("C", "noise"),
            createExecNode("D", "export"),
        ]
        const connAD = connect("A", "out-image", "D", "in-image")
        engine.setGraph(nodes, [connAD])
        await engine.execute()

        // First replace: A->D with B->D
        engine.removeConnection(connAD.id)
        const connBD = connect("B", "out-image", "D", "in-image")
        engine.addConnection(connBD)

        // Second replace: B->D with C->D (before executing)
        engine.removeConnection(connBD.id)
        engine.addConnection(connect("C", "out-image", "D", "in-image"))
        await engine.execute()

        expect(engine.getState().nodeStates.get("D")).toBe("clean")
        expect(engine.getState().errors.has("D")).toBe(false)
    })
})

// Dirty Propagation and Caching

describe("pipeline e2e: dirty propagation & caching", () => {
    let engine: NativePipelineEngine

    beforeEach(() => {
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
    })

    test("changing upstream param only dirties downstream nodes", async () => {
        const nodes = [
            createExecNode("n1", "noise"),
            createExecNode("b1", "blur"),
            createExecNode("o1", "export"),
        ]
        const conns = [
            connect("n1", "out-image", "b1", "in-image"),
            connect("b1", "out-image", "o1", "in-image"),
        ]
        engine.setGraph(nodes, conns)
        await engine.execute()

        // Change noise params -> noise and all downstream dirty
        engine.updateNodeParams("n1", { seed: 999 })
        const state = engine.getState()
        expect(state.nodeStates.get("n1")).toBe("dirty")
        expect(state.nodeStates.get("b1")).toBe("dirty")
        expect(state.nodeStates.get("o1")).toBe("dirty")
    })

    test("changing midstream param: upstream cached, downstream re-executes", async () => {
        const nodes = [
            createExecNode("n1", "noise"),
            createExecNode("b1", "blur"),
            createExecNode("o1", "export"),
        ]
        const conns = [
            connect("n1", "out-image", "b1", "in-image"),
            connect("b1", "out-image", "o1", "in-image"),
        ]
        engine.setGraph(nodes, conns)
        await engine.execute()

        const executed: string[] = []
        engine.on("nodeComplete", (result: any) => {
            if (!result.fromCache) executed.push(result.nodeId)
        })

        engine.updateNodeParams("b1", { radius: 10 })
        await engine.execute()

        expect(executed).not.toContain("n1")
        expect(executed).toContain("b1")
        expect(executed).toContain("o1")
    })

    test("repeat execution without changes: all cache hits", async () => {
        const nodes = [
            createExecNode("n1", "noise"),
            createExecNode("b1", "blur"),
            createExecNode("o1", "export"),
        ]
        const conns = [
            connect("n1", "out-image", "b1", "in-image"),
            connect("b1", "out-image", "o1", "in-image"),
        ]
        engine.setGraph(nodes, conns)
        await engine.execute()

        const executed: string[] = []
        engine.on("nodeComplete", (result: any) => {
            if (!result.fromCache) executed.push(result.nodeId)
        })

        // Force re-execution by clearing dirty states but not cache
        // Actually, after clean execution, re-execution should find nothing dirty
        await engine.execute()
        expect(executed.length).toBe(0)
    })

    test("clearCache marks all dirty and forces full re-execution", async () => {
        const nodes = [
            createExecNode("n1", "noise"),
            createExecNode("o1", "export"),
        ]
        const conns = [connect("n1", "out-image", "o1", "in-image")]
        engine.setGraph(nodes, conns)
        await engine.execute()

        engine.clearCache()
        const state = engine.getState()
        expect(state.nodeStates.get("n1")).toBe("dirty")
        expect(state.nodeStates.get("o1")).toBe("dirty")

        const executed: string[] = []
        engine.on("nodeComplete", (result: any) => {
            if (!result.fromCache) executed.push(result.nodeId)
        })
        await engine.execute()

        expect(executed).toContain("n1")
        expect(executed).toContain("o1")
    })

    test("addConnection marks target dirty", async () => {
        const nodes = [
            createExecNode("n1", "noise"),
            createExecNode("b1", "blur"),
        ]
        engine.setGraph(nodes, [])
        await engine.execute()

        expect(engine.getState().nodeStates.get("b1")).toBe("clean")

        engine.addConnection(connect("n1", "out-image", "b1", "in-image"))
        expect(engine.getState().nodeStates.get("b1")).toBe("dirty")
    })
})

// Texture Ownership Tests

describe("pipeline e2e: texture ownership", () => {
    let engine: NativePipelineEngine

    beforeEach(() => {
        engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
    })

    test("blend single-input produces valid output via owned copy", async () => {
        const nodes = [
            createExecNode("n1", "noise"),
            createExecNode("bl", "blend"),
            createExecNode("o1", "export"),
        ]
        // Only connect to in-a, leave in-b unconnected
        const conns = [
            connect("n1", "out-image", "bl", "in-a"),
            connect("bl", "out-image", "o1", "in-image"),
        ]
        engine.setGraph(nodes, conns)
        await engine.execute()

        const state = engine.getState()
        expect(state.nodeStates.get("bl")).toBe("clean")
        expect(state.nodeStates.get("o1")).toBe("clean")
        expect(state.errors.has("bl")).toBe(false)
    })

})

// Wired script directive inputs

describe("pipeline e2e: wired script directive inputs", () => {
    // REGRESSION: dispatchExecutor built its getInput map from the STATIC
    // node definition's ports only. Script nodes declare `inputs: []` (their
    // directive ports live in params.portManifest), so every wired //@input
    // resolved to null and silently fell back to the directive default: a
    // wired Color node had no effect on the render, ever. Mock-context unit
    // tests never caught it because they feed getInput directly — this test
    // drives the real engine with production-style PREFIXED port ids.
    //
    // Observation channel: the assertion reads the value THROUGH a downstream
    // Number node — color -> js -> number — so it also pins the native
    // marshaling of script outputs to downstream consumers, independent of
    // the nodeComplete surface (covered by the #451 test below).
    test("wired color reaches the directive handle; upstream change re-propagates", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const code = "//@input color tint = #ffffff\n//@output float rOut\nrOut.value = tint.value.r"
        const js = {
            id: "jsw", type: "javascript", x: 0, y: 0, label: "js",
            inputs: [{ id: "jsw-in-tint", name: "tint", type: "color" }],
            outputs: [{ id: "jsw-out-rOut", name: "rOut", type: "number" }],
            params: {
                code,
                _runNonce: 1,
                portManifest: [{ name: "tint", type: "color", default: [1, 1, 1, 1] }],
                outputManifest: [{ name: "rOut", type: "float" }],
            },
        } as unknown as ExecutableNode
        const colorNode = {
            id: "cw", type: "color", x: 0, y: 0, label: "color",
            inputs: [{ id: "cw-in-color", name: "Color", type: "color" }],
            outputs: [{ id: "cw-out-color", name: "Color", type: "color" }],
            params: { color: "#000000" },
        } as unknown as ExecutableNode
        const numberNode = {
            id: "nb", type: "number", x: 0, y: 0, label: "number",
            inputs: [{ id: "in-value", name: "Value", type: "number" }],
            outputs: [{ id: "out-value", name: "Value", type: "number" }],
            params: { mode: "scalar", value: 42, x: 0, y: 0, z: 0, w: 0 },
        } as unknown as ExecutableNode
        const conns: Connection[] = [
            {
                id: "cw->jsw",
                fromNodeId: "cw", fromPortId: "cw-out-color",
                toNodeId: "jsw", toPortId: "jsw-in-tint",
            },
            {
                id: "jsw->nb",
                fromNodeId: "jsw", fromPortId: "jsw-out-rOut",
                toNodeId: "nb", toPortId: "in-value",
            },
        ]
        const rValues: number[] = []
        engine.on("nodeComplete", (r: { nodeId: string; outputs: Array<{ portId: string; output: { type: string; value?: number } }> }) => {
            if (r.nodeId !== "nb") return
            for (const o of r.outputs) {
                if (o.portId === "out-value" && o.output.type === "number") rValues.push(o.output.value as number)
            }
        })
        requestRunsInGraph([js])
        engine.setGraph([js, colorNode, numberNode], conns)
        await engine.execute()
        // Arm at nonce 1: the WIRED black (r=0) must win over the directive
        // default (r=1) — with the empty-map bug this read 1.
        expect(rValues[rValues.length - 1]).toBe(0)

        // Change the wired color and re-run: resolveBinding must see the new
        // upstream value through the same production path.
        engine.updateNodeParams("cw", { color: "#ff0000" } as never)
        requestRunsInParams("jsw", { _runNonce: 2 })
        engine.updateNodeParams("jsw", { _runNonce: 2 } as never)
        await engine.execute()
        clearJavaScriptArm("jsw")
        expect(rValues[rValues.length - 1]).toBe(1)
    })

    // REGRESSION (#451): the nodeComplete surface had the output-side twin of
    // the getInput bug — translateSettledRecord enumerated only static def
    // output ports, so script-node float/color/text outputs vanished from the
    // event (only texture-bearing ones survived the #418 sink pass-through).
    test("script-node dynamic data outputs surface in nodeComplete (#451)", async () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const js = {
            id: "js451", type: "javascript", x: 0, y: 0, label: "js",
            inputs: [],
            outputs: [{ id: "js451-out-rOut", name: "rOut", type: "number" }],
            params: {
                code: "//@output float rOut\nrOut.value = 0.25",
                _runNonce: 1,
                portManifest: [],
                outputManifest: [{ name: "rOut", type: "float" }],
            },
        } as unknown as ExecutableNode
        const seen: Array<{ portId: string; type: string; value?: number }> = []
        engine.on("nodeComplete", (r: { nodeId: string; outputs: Array<{ portId: string; output: { type: string; value?: number } }> }) => {
            if (r.nodeId !== "js451") return
            for (const o of r.outputs) seen.push({ portId: o.portId, type: o.output.type, value: o.output.value })
        })
        requestRunsInGraph([js])
        engine.setGraph([js], [])
        await engine.execute()
        clearJavaScriptArm("js451")
        expect(seen.some(o => o.portId === "out-rOut" && o.type === "number" && o.value === 0.25)).toBe(true)
    })
})
