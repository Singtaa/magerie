// The agent's scene tool and Scene resource (docs/design/3d-scene-node.md 8):
// a call's ops land as ONE step in the document's log through the editor's
// own path (scene-editor sceneOpsWithResults, the app's wiring), a refused
// op leaves the scene and the log as they were and names its index, a
// person's undo takes the agent's step back, and the resource reads what an
// editor edit did. Not a Scene node: refused.

import { describeIf, test, expect, afterEach, mountTestHarness, click, pressKey, primaryModifier, readRegion, diffPixels } from "./framework"
import { commandMemoryFor } from "../src/action-bar"
import { SCENE_VIEW, NODE as EDITOR_NODE, host, settle, mountBoard, openEditor, view, state, rows } from "./scene-editor-harness"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse } from "../src/mcp"
import type { MCPAppRefs, SceneEditResult, SceneSnapshot } from "../src/mcp/types"
import { ActionLog } from "../src/actions"
import { createGraphNode } from "../src/node-graph"
import type { Graph } from "../src/graph-model"
import { importGlbToNode, peekSceneForNode, releaseAllScenes } from "../src/scene"
import { sceneOpStep, sceneOpsWithResults } from "../src/scene-editor"
import { madeTileGlb } from "./test-helpers/madeTileGlb"

const HAS_SCENE = typeof magerie !== "undefined" && magerie.scene !== undefined
const NODE = "grove"

/** The MCP server over a board whose log is `log`, as the app wires it. */
function serverOn(log: () => ActionLog, graph: Graph) {
    const refs: MCPAppRefs = {
        getGraph: () => graph,
        getDocumentName: () => "Board",
        getFilePath: () => null,
        getIsDirty: () => false,
        dispatchAction: () => {},
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => { log().undo() },
        redo: () => { log().redo() },
        getCanUndo: () => log().getState().canUndo,
        getCanRedo: () => log().getState().canRedo,
        // As app/mcpAppRefs.ts: command null, never the person's Action Bar command.
        sceneOps: (nodeId, ops) => sceneOpsWithResults(log(), nodeId, ops, null),
    }
    const server = createMCPServer(createMCPContext(refs))
    server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
    let id = 1
    const request = (method: string, params: Record<string, unknown>) =>
        server.handleMessage({ jsonrpc: "2.0", id: id++, method, params } as JSONRPCRequest) as JSONRPCResponse
    return {
        call: (args: Record<string, unknown>) => {
            const r = request("tools/call", { name: "scene", arguments: args }).result as { isError?: boolean; content: Array<{ text: string }>; structuredContent?: SceneEditResult }
            return { isError: r.isError === true, text: r.content[0]?.text ?? "", data: r.structuredContent as SceneEditResult & { success: true } }
        },
        read: (uri: string) => JSON.parse((request("resources/read", { uri }).result as { contents: Array<{ text: string }> }).contents[0].text) as SceneSnapshot & { error?: string },
    }
}

function world() {
    expect(importGlbToNode(NODE, madeTileGlb({ pictureSize: 16 }).bytes).ok).toBe(true)
    const graph: Graph = {
        nodes: [createGraphNode({ type: "scene", x: 0, y: 0, id: NODE, label: "Grove" }), createGraphNode({ type: "noise", x: 400, y: 0, id: "noise-1" })],
        connections: [],
    }
    const log = new ActionLog()
    const sceneId = peekSceneForNode(NODE)!
    return {
        log,
        steps: () => log.getState().undoCount,
        objects: () => magerie.scene!.objects(sceneId)!,
        dump: () => magerie.scene!.dump(sceneId)!,
        ...serverOn(() => log, graph),
    }
}

describeIf(HAS_SCENE, "mcp scene tool", () => {
    afterEach(() => releaseAllScenes())

    test("a call's ops are one undo step with each op's result; the person's undo takes it back", () => {
        const w = world()
        const first = w.objects()[0]!
        const before = w.dump()
        const bound = commandMemoryFor(w.log).last("scene")
        const r = w.call({ nodeId: "Grove", ops: [
            { op: "set", object: first.id, field: "position", value: [3, 0, -2] },
            { op: "add", type: "Light", light: "point", name: "Lamp", at: [0, 4, 0] },
        ] })
        expect(r.isError, r.text).toBe(false)
        expect(r.data.undoSteps).toBe(1)
        expect(r.data.opsApplied).toBe(2)
        expect(w.steps()).toBe(1)
        const lamp = r.data.results[1]!.object!
        expect(w.objects().find(o => o.id === lamp)?.name).toBe("Lamp")
        expect(w.objects().find(o => o.id === first.id)!.position).toEqual([3, 0, -2])
        expect(r.data.scene.dump).toContain("Lamp")
        // An agent's ops are never what the person's Cmd+Alt+digit binds.
        expect(commandMemoryFor(w.log).last("scene")).toBe(bound)
        w.log.undo()
        expect(w.dump()).toBe(before)
        expect(w.objects().some(o => o.id === lamp)).toBe(false)
    })

    test("a refused op names its index and leaves the scene and the log as they were", () => {
        const w = world()
        const first = w.objects()[0]!
        const before = w.dump()
        const r = w.call({ nodeId: NODE, ops: [
            { op: "set", object: first.id, field: "position", value: [9, 9, 9] },
            { op: "set", object: "No Such Object", field: "size", value: 2 },
        ] })
        expect(r.isError).toBe(true)
        expect(r.text).toContain("Op 1 (set)")
        expect(r.text).toContain("Nothing changed")
        expect(w.dump()).toBe(before)
        expect(w.steps()).toBe(0)
    })

    test("the resource reads the live scene, an editor edit included; ?full adds rows", () => {
        const w = world()
        const first = w.objects()[0]!
        // As the editor's hand edit lands: sceneOpStep on the same log.
        expect(sceneOpStep(w.log, NODE, { op: "set", object: first.id, field: "position", value: [0, 0, 7] })).not.toBeNull()
        const plain = w.read(`magerie://window/main/scene/${NODE}`)
        expect(plain.error).toBeUndefined()
        expect(plain.dump).toContain("at 0 0 7")
        expect(plain.objects).toBeUndefined()
        const full = w.read("magerie://window/main/scene/Grove?full")
        expect(full.objects!.find(o => o.id === first.id)!.position).toEqual([0, 0, 7])
    })

    test("a node that is no Scene node, and a call with no ops, are refused", () => {
        const w = world()
        const notScene = w.call({ nodeId: "noise-1", ops: [{ op: "dump" }] })
        expect(notScene.isError).toBe(true)
        expect(notScene.text).toContain("not a Scene node")
        expect(w.call({ nodeId: NODE, ops: [] }).isError).toBe(true)
        const read = w.call({ nodeId: NODE, op: { op: "dump" } })
        expect(read.isError, read.text).toBe(false)
        expect(read.data.undoSteps).toBe(0)
        expect(w.steps()).toBe(0)
    })
})

describeIf(SCENE_VIEW, "mcp scene tool with the Scene editor open (the live session)", () => {
    afterEach(() => {
        mountTestHarness(null)
        releaseAllScenes()
    })

    test("a tool call moves the picked object in the open editor with no remount; the person's Cmd+Z takes it back", () => {
        mountBoard()
        openEditor()
        view().setCamera({ yaw: 0, pitch: 89, distance: 40, target: [0, 0, 0], ortho: false })
        settle()
        const mesh = rows().find(r => r.kind === "mesh")!
        click(`scene-hierarchy-object-${mesh.id}`)
        settle()
        expect(state().scene!.selected).toEqual([mesh.id])
        const editorView = view()
        const before = readRegion("scene-editor-viewport")
        const graph: Graph = { nodes: [createGraphNode({ type: "scene", x: 80, y: 80, id: EDITOR_NODE, label: "Grove" })], connections: [] }
        const agent = serverOn(() => host.log!, graph)
        const to: [number, number, number] = [mesh.position[0] + 6, mesh.position[1], mesh.position[2] + 4]
        const r = agent.call({ nodeId: EDITOR_NODE, op: { op: "set", object: mesh.id, field: "position", value: to } })
        expect(r.isError, r.text).toBe(false)
        settle()
        // The same editor, its pick kept, draws the object where the agent put it.
        expect(view()).toBe(editorView)
        expect(state().scene!.selected).toEqual([mesh.id])
        expect(rows().find(r => r.id === mesh.id)!.position).toEqual(to)
        expect(diffPixels(before, readRegion("scene-editor-viewport"), 8).count, "the view redrew").toBeGreaterThan(50)
        // The person's undo, in the editor.
        pressKey("z", "KeyZ", primaryModifier(), { expectTaken: true })
        settle()
        expect(rows().find(r => r.id === mesh.id)!.position).toEqual(mesh.position)
        expect(diffPixels(before, readRegion("scene-editor-viewport"), 8).count, "back as it was").toBeLessThan(50)
    })
})
