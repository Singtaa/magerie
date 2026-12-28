// A window an agent session started for the person to work in (`magerie
// start --window`, docs/agent-edit-session.md). The session may answer its
// dialogs and quit it, as on a headless board, while a person's window still
// refuses both. `changes` lists the history after a cursor and tells the
// agent's steps (made during its tool calls) from the person's, with each
// field a graph step changed, the undos and redos since, and a wait for the
// person's next edit. Each refusal has a twin that runs.

import React from "react"
import { View, Pressable } from "magerie-react"
import { describe, test, expect, click, mountTestHarness, wallSleep } from "./framework"
import { createMCPContext, createMCPServer } from "../src/mcp"
import type { JSONRPCRequest, JSONRPCResponse, MCPAppRefs, MCPContext, MCPHistoryLog, StepChange, ToolCallResult } from "../src/mcp"
import type { Graph } from "../src/graph-model"

const RECOVER = "Recover Document?"
const ADD_NOISE = { actions: [{ action: "addNode", type: "noise", position: { x: 0, y: 0 } }] }

interface Step { id: string; scope: string; kind: string; label: string; timestamp: number; retainedGraphs?: readonly unknown[] }

interface World {
    prompt: string | null
    quits: number
    dirty: boolean
    /** A step the person makes in the window (no tool call running);
     *  `graphs`: its before and after, as a graph step keeps them. */
    personEdit: (label: string, scope?: string, graphs?: [Graph, Graph]) => void
    undo: () => void
    redo: () => void
    call: (name: string, args: Record<string, unknown>) => Promise<ToolCallResult>
    ctx: MCPContext
    refs: MCPAppRefs
}

function world(kind: "person" | "agent-window", prompt: string | null = null): World {
    const graph: Graph = { nodes: [], connections: [] }
    const steps: Step[] = []
    let cursor = 0
    const listeners = new Set<(a: { id: string }) => void>()
    const events = new Set<(e: { type: string; action?: { id: string; label: string } }) => void>()
    // As app/ActionLog: a new step drops the redo side, listeners see it land.
    let made = 0
    const append = (label: string, scope = "graph", graphs?: [Graph, Graph]) => {
        steps.splice(cursor)
        made++
        const a: Step = { id: `s${made}-${label.length}`, scope, kind: "graph", label, timestamp: 1796120000000 + made, ...(graphs ? { retainedGraphs: graphs } : {}) }
        steps.push(a)
        cursor = steps.length
        for (const l of listeners) l(a)
    }
    const log: MCPHistoryLog = {
        getActions: () => steps,
        getCursor: () => cursor,
        onAfterAppend: (l) => { listeners.add(l); return () => { listeners.delete(l) } },
        subscribe: (l) => { events.add(l); return () => { events.delete(l) } },
    }
    const w: World = {
        prompt, quits: 0, dirty: false,
        personEdit: (label, scope, graphs) => append(label, scope, graphs),
        undo: () => { if (cursor > 0) { cursor--; for (const l of events) l({ type: "undone", action: steps[cursor] }) } },
        redo: () => { if (cursor < steps.length) { cursor++; for (const l of events) l({ type: "redone", action: steps[cursor - 1] }) } },
        call: () => { throw new Error("not wired") },
        ctx: null as unknown as MCPContext,
        refs: null as unknown as MCPAppRefs,
    }
    const refs: MCPAppRefs = {
        getGraph: () => graph,
        getDocumentName: () => "Board 1",
        getFilePath: () => null,
        getIsDirty: () => w.dirty,
        // The app's dispatch lands one history step, as a graph edit does.
        // Named for the node it adds: the action is { type: "addNode", node }.
        dispatchAction: (a) => { append(`Add ${(a as { node?: { type?: string } }).node?.type ?? "node"}`) },
        getBridge: () => null,
        pipeline: { getNodeOutput: () => null, execute: () => {} },
        undo: () => {},
        redo: () => {},
        getCanUndo: () => false,
        getCanRedo: () => false,
        isHeadless: () => false,
        isAgentWindow: () => kind === "agent-window",
        quitApp: () => { w.quits++; return true },
        history: () => log,
        getBlockingPrompt: () => w.prompt,
        answerBlockingPrompt: async () => { w.prompt = null },
    }
    w.refs = refs
    w.ctx = createMCPContext(refs)
    const server = createMCPServer(w.ctx)
    server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
    let id = 1
    w.call = async (name, args) => {
        const res = (await server.handleMessage({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } } as JSONRPCRequest)) as JSONRPCResponse
        return res.result as ToolCallResult
    }
    return w
}

const text = (r: ToolCallResult) => r.content.map(c => c.type === "text" ? c.text : "").join("")
const outcome = (r: ToolCallResult) => r.isError === true ? "refused" : "ran"
const json = (r: ToolCallResult) => JSON.parse(text(r)) as {
    cursor: string
    steps: Array<{ id: string; by: string; label: string; undone?: boolean; node?: { id: string; type: string; name: string }; changes?: StepChange[]; more?: number }>
    flips?: Array<{ id: string; label: string; undone: boolean; by: string }>
    timedOut?: boolean
    note?: string
}

// A board an agent built: Noise into Blur, and a Subgraph with a Levels inside.
const node = (id: string, type: string, label: string, params: Record<string, unknown>, x = 0, y = 0) =>
    ({ id, type, label, x, y, inputs: [], outputs: [], params })
const built = (): Graph => ({
    nodes: [
        node("noise", "noise", "Noise", { scale: 4, seed: 1 }),
        node("blur", "blur", "Blur", { radius: 4 }, 300, 0),
        { ...node("group", "subgraph", "Group", {}, 600, 0), subgraph: { nodes: [{ id: "lv", type: "levels", label: "Levels", params: { gamma: 1 } }], connections: [], layout: { lv: { x: 0, y: 0 } } } },
    ],
    connections: [{ id: "c1", fromNodeId: "noise", fromPortId: "out", toNodeId: "blur", toPortId: "in" }],
})

describe("agent window: the session answers its dialogs and quits it; a person's window refuses", () => {
    test("Recover Document: refused in a person's window, answered in an agent window (the twin)", async () => {
        const person = world("person", RECOVER)
        expect(outcome(await person.call("recover_document", { choice: "dismiss" }))).toBe("refused")
        expect(person.prompt).toBe(RECOVER)
        const mine = world("agent-window", RECOVER)
        const blocked = await mine.call("graph_action", ADD_NOISE)
        expect(outcome(blocked)).toBe("refused")
        expect(text(blocked).includes("recover_document")).toBe(true)
        expect(outcome(await mine.call("recover_document", { choice: "dismiss" }))).toBe("ran")
        expect(mine.prompt).toBe(null)
    })

    test("quit_app: refused in a person's window; in an agent window refused while dirty without a flag, then quits with discard", async () => {
        const person = world("person")
        const r = await person.call("quit_app", { discard: true })
        expect(outcome(r)).toBe("refused")
        expect(text(r).includes("magerie start --window")).toBe(true)
        expect(person.quits).toBe(0)
        const mine = world("agent-window")
        mine.dirty = true
        expect(outcome(await mine.call("quit_app", {}))).toBe("refused")
        expect(mine.quits).toBe(0)
        expect(outcome(await mine.call("quit_app", { discard: true }))).toBe("ran")
        expect(mine.quits).toBe(1)
    })
})

describe("changes: the history after a cursor, the agent's steps told from the person's", () => {
    test("an agent call's step is the agent's, a step made outside any call the person's; since reads only what came after", async () => {
        const w = world("agent-window")
        expect(outcome(await w.call("graph_action", ADD_NOISE))).toBe("ran")
        const first = json(await w.call("changes", {}))
        expect(first.steps.map(s => [s.label, s.by])).toEqual([["Add noise", "agent"]])
        w.personEdit("Delete 10 faces", "node:body")
        w.personEdit("New submesh keep-torso: 20 faces", "node:body")
        const next = json(await w.call("changes", { since: first.cursor }))
        expect(next.steps.map(s => [s.label, s.by])).toEqual([["Delete 10 faces", "person"], ["New submesh keep-torso: 20 faces", "person"]])
        // A node's own step names its node; one gone from the board says so.
        expect(next.steps[0].node).toEqual({ id: "body", type: "removed", name: "" })
        expect(next.cursor).toBe(next.steps[1].id)
        // Nothing new: nothing listed, the cursor stays.
        const none = json(await w.call("changes", { since: next.cursor }))
        expect({ steps: none.steps.length, cursor: none.cursor }).toEqual({ steps: 0, cursor: next.cursor })
        expect(json(await w.call("changes", { by: "person" })).steps.length).toBe(2)
        expect(json(await w.call("changes", { by: "agent" })).steps.length).toBe(1)
    })

    test("an undone step is marked undone; an unknown cursor lists everything and says why", async () => {
        const w = world("agent-window")
        w.personEdit("Delete 10 faces", "node:body")
        w.personEdit("Bevel", "node:body")
        w.undo()
        const all = json(await w.call("changes", {}))
        expect(all.steps.map(s => [s.label, s.undone === true])).toEqual([["Delete 10 faces", false], ["Bevel", true]])
        const lost = json(await w.call("changes", { since: "gone-1" }))
        expect(lost.steps.length).toBe(2)
        expect((lost.note ?? "").includes("gone-1")).toBe(true)
        expect(outcome(await w.call("changes", { by: "robot" }))).toBe("refused")
    })
})

describe("changes: each field a step changed, old and new, from the step's own before and after", () => {
    test("a slider and a node by hand: params, position, name, a node added and removed, a wire, a Subgraph's interior", async () => {
        const w = world("agent-window")
        const before = built()
        const blur = before.nodes[1]
        const group = before.nodes[2] as Graph["nodes"][number] & { subgraph: { nodes: Array<{ params: Record<string, unknown> }> } }
        // The person drags Blur's radius slider, moves it, renames it; drops
        // Noise, adds a Sharpen wired into Blur; and sets the gamma inside the Group.
        const after: Graph = {
            nodes: [
                { ...blur, x: 340, y: 40, label: "Soft", params: { radius: 12 } },
                node("sharp", "sharpen", "Sharpen", { amount: 0.5 }, 0, 200),
                { ...group, subgraph: { ...group.subgraph, nodes: [{ ...group.subgraph.nodes[0], params: { gamma: 1.8 } }] } },
            ],
            connections: [{ id: "c2", fromNodeId: "sharp", fromPortId: "out", toNodeId: "blur", toPortId: "in" }],
        }
        w.personEdit("Edit graph", "graph", [before, after])
        const rows = json(await w.call("changes", {})).steps[0].changes ?? []
        const by = (field: string, nodeId?: string) => rows.find(r => r.field === field && (nodeId === undefined || r.node === nodeId))
        expect(by("params.radius", "blur")).toEqual({ node: "blur", type: "blur", name: "Soft", field: "params.radius", old: 4, new: 12 })
        expect(by("position", "blur")?.old).toEqual({ x: 300, y: 0 })
        expect(by("position", "blur")?.new).toEqual({ x: 340, y: 40 })
        expect([by("name", "blur")?.old, by("name", "blur")?.new]).toEqual(["Blur", "Soft"])
        expect(by("added", "sharp")).toEqual({ node: "sharp", type: "sharpen", name: "Sharpen", field: "added" })
        expect(by("removed", "noise")).toEqual({ node: "noise", type: "noise", name: "Noise", field: "removed" })
        const wires = rows.filter(r => r.field === "wire").map(r => [r.old, r.new])
        expect(wires).toEqual([[null, "sharp.out -> blur.in"], ["noise.out -> blur.in", null]])
        expect(by("params.gamma", "lv")).toEqual({ node: "lv", type: "levels", name: "Levels", graphPath: ["group"], field: "params.gamma", old: 1, new: 1.8 })
        // Nothing else: the Group itself and the untouched fields make no row.
        expect(rows.length).toBe(8)
    })

    test("a large value is named by its size; a step with no graphs lists no changes", async () => {
        const w = world("agent-window")
        const before: Graph = { nodes: [node("js", "javascript", "Script", { code: "x" })], connections: [] }
        const after: Graph = { nodes: [node("js", "javascript", "Script", { code: "// ".repeat(200) })], connections: [] }
        w.personEdit("Edit code", "graph", [before, after])
        w.personEdit("Stroke", "node:paint")
        const steps = json(await w.call("changes", {})).steps
        expect(steps[0].changes).toEqual([{ node: "js", type: "javascript", name: "Script", field: "params.code", old: "x", new: "<text, 600 chars>" }])
        expect(steps[1].changes).toBe(undefined)
    })
})

describe("changes: undos and redos since the cursor, by whom", () => {
    test("the person undoes the agent's step: flips names it; a redo flips it back", async () => {
        const w = world("agent-window")
        expect(outcome(await w.call("graph_action", ADD_NOISE))).toBe("ran")
        const first = json(await w.call("changes", {}))
        w.undo()
        const undone = json(await w.call("changes", { since: first.cursor }))
        expect(undone.steps.length).toBe(0)
        expect((undone.flips ?? []).map(f => [f.label, f.undone, f.by])).toEqual([["Add noise", true, "person"]])
        w.redo()
        const both = json(await w.call("changes", { since: first.cursor }))
        expect((both.flips ?? []).map(f => f.undone)).toEqual([true, false])
        expect(json(await w.call("changes", { since: first.cursor, by: "agent" })).flips).toBe(undefined)
    })
})

describe("changes wait: follows the person's next edit", () => {
    test("held until the person's step lands, then answered with it; a quiet board times out empty", async () => {
        const w = world("agent-window")
        expect(outcome(await w.call("graph_action", ADD_NOISE))).toBe("ran")
        const cursor = json(await w.call("changes", {})).cursor
        const started = Date.now()
        const pending = w.call("changes", { since: cursor, wait: 10 })
        await wallSleep(100)
        // Made while the wait runs: a read-only call opens no agent window,
        // so the step is the person's.
        w.personEdit("Set radius", "graph", [built(), { ...built(), nodes: built().nodes.map(n => n.id === "blur" ? { ...n, params: { radius: 9 } } : n) }])
        const got = json(await pending)
        expect(Date.now() - started < 5000).toBe(true)
        expect(got.timedOut).toBe(undefined)
        expect(got.steps.map(s => [s.label, s.by])).toEqual([["Set radius", "person"]])
        expect(got.steps[0].changes).toEqual([{ node: "blur", type: "blur", name: "Blur", field: "params.radius", old: 4, new: 9 }])
        const quiet = json(await w.call("changes", { since: got.cursor, wait: 0.3 }))
        expect({ steps: quiet.steps.length, timedOut: quiet.timedOut, cursor: quiet.cursor }).toEqual({ steps: 0, timedOut: true, cursor: got.cursor })
        expect(outcome(await w.call("changes", { wait: 60 }))).toBe("refused")
    })

    test("a step already after the cursor answers at once", async () => {
        const w = world("agent-window")
        w.personEdit("First")
        const cursor = json(await w.call("changes", {})).cursor
        w.personEdit("Second")
        const started = Date.now()
        const got = json(await w.call("changes", { since: cursor, wait: 10 }))
        expect(Date.now() - started < 1000).toBe(true)
        expect(got.steps.map(s => s.label)).toEqual(["Second"])
    })
})

describe("changes: who made a step while an agent call is still running", () => {
    test("the person's click during a slow agent call is the person's; a step outside any input then is the agent's", async () => {
        const w = world("agent-window")
        mountTestHarness(
            <View style={{ width: 200, height: 100 }}>
                <Pressable testID="person-edit" onPress={() => w.personEdit("Set radius")} style={{ width: 100, height: 40 }} />
            </View>,
        )
        const end = w.ctx.beginAgentCall!()
        expect(click("person-edit")).toBe(true)
        w.personEdit("Async continuation")
        end()
        w.personEdit("After the call")
        const steps = json(await w.call("changes", {})).steps
        expect(steps.map(s => [s.label, s.by])).toEqual([["Set radius", "person"], ["Async continuation", "agent"], ["After the call", "person"]])
    })

    test("who made a step outlives the server: a new context over the same log still reads the agent's", async () => {
        const w = world("agent-window")
        expect(outcome(await w.call("graph_action", ADD_NOISE))).toBe("ran")
        // A server restart builds a new context and server over the same app.
        const again = createMCPServer(createMCPContext(w.refs))
        again.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} } as JSONRPCRequest)
        const res = (await again.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "changes", arguments: {} } } as JSONRPCRequest)) as JSONRPCResponse
        expect(json(res.result as ToolCallResult).steps.map(s => [s.label, s.by])).toEqual([["Add noise", "agent"]])
    })
})
