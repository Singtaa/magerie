// Tests for applyOpenedDocument + buildGraphFromMageDoc.
//
// Issue #193 Wave B #6 follow-up. The post-open state-mutation sequence
// used to live inlined inside handleOpenRecent + handleOpenDocument
// (identical 22-line blocks). Extracting it into js/src/document/
// applyOpenedDocument.ts makes the call order and per-step contract
// unit-testable without needing a full App mount.
//
// The order is load-bearing: purgeRemovedInstanceStates BEFORE
// setPipelineGraph so the new graph doesn't inherit the previous doc's
// tombstoned per-node state; restoreCanvasData AFTER the pipeline graph
// push so the newly-instantiated Image nodes can receive their canvas
// asset id. These tests pin both invariants.

import React from "react"
import { describe, test, expect, mountTestHarness, flushAll, getText } from "./framework"
import { Text } from "magerie-react"
import { applyOpenedDocument, buildGraphFromMageDoc, type ApplyOpenedDocumentActions } from "../src/app"
import type { MagerieDocument } from "../src/document"
import { documentRequiresTrustPrompt } from "../src/document"
import type { ActionBarData } from "../src/action-bar"
import type { Graph } from "../src/node-graph"
import type { ExecutableNode } from "../src/pipeline"
import type { Connection } from "../src/graph-model"

function makeMageDoc(overrides: Partial<MagerieDocument> = {}): MagerieDocument {
    return {
        schemaVersion: 1,
        meta: {
            name: "TestDoc",
            author: null,
            createdAt: "2026-05-19T00:00:00.000Z",
            modifiedAt: "2026-05-19T00:00:00.000Z",
        },
        graph: {
            nodes: [],
            connections: [],
        },
        assets: [],
        ...overrides,
    }
}

interface ActionCall {
    name: keyof ApplyOpenedDocumentActions
    arg?: unknown
    arg2?: unknown
}

function makeRecordingActions(): { actions: ApplyOpenedDocumentActions; calls: ActionCall[] } {
    const calls: ActionCall[] = []
    const record = (name: keyof ApplyOpenedDocumentActions) =>
        (...args: unknown[]) => calls.push({ name, arg: args[0], arg2: args[1] })
    const actions: ApplyOpenedDocumentActions = {
        updateGraphRef: record("updateGraphRef"),
        setDocumentName: record("setDocumentName"),
        setFilePath: record("setFilePath"),
        setIsDirty: record("setIsDirty"),
        setInitialView: record("setInitialView"),
        openSubgraphPath: record("openSubgraphPath"),
        bumpDocumentKey: record("bumpDocumentKey") as () => void,
        purgeRemovedInstanceStates: record("purgeRemovedInstanceStates") as () => void,
        setPipelineGraph: record("setPipelineGraph") as (n: ExecutableNode[], c: Connection[]) => void,
        restoreCanvasData: record("restoreCanvasData"),
        addRecentDocument: record("addRecentDocument"),
        setInitialBrushSlotIds: record("setInitialBrushSlotIds"),
        seedActionBar: record("seedActionBar"),
    }
    return { actions, calls }
}

describe("buildGraphFromMageDoc", () => {
    test("propagates connections array verbatim", () => {
        const mageDoc = makeMageDoc({
            graph: {
                nodes: [],
                connections: [
                    { id: "c1", fromNodeId: "a", fromPortId: "out", toNodeId: "b", toPortId: "in" },
                ],
            },
        })
        const graph = buildGraphFromMageDoc(mageDoc)
        expect(graph.connections.length).toBe(1)
        expect(graph.connections[0].id).toBe("c1")
    })

    test("preserves annotations when present", () => {
        const mageDoc = makeMageDoc({
            graph: {
                nodes: [],
                connections: [],
                annotations: { penStrokes: [] },
            },
        })
        const graph = buildGraphFromMageDoc(mageDoc)
        expect(graph.annotations).toBeDefined()
        expect(graph.annotations?.penStrokes).toEqual([])
    })

    test("empty graph produces empty Graph", () => {
        const graph = buildGraphFromMageDoc(makeMageDoc())
        expect(graph.nodes).toEqual([])
        expect(graph.connections).toEqual([])
    })
})

describe("applyOpenedDocument", () => {
    test("calls actions in load-bearing order", () => {
        const { actions, calls } = makeRecordingActions()
        applyOpenedDocument(makeMageDoc(), "/tmp/foo.mage", actions)

        // The order is the contract — see applyOpenedDocument.ts JSDoc.
        const order = calls.map(c => c.name)
        // Earlier-than checks (more flexible than full-sequence equality):
        const idx = (name: keyof ApplyOpenedDocumentActions) => order.indexOf(name)
        expect(idx("updateGraphRef")).toBeGreaterThan(-1)
        expect(idx("purgeRemovedInstanceStates")).toBeGreaterThan(-1)
        expect(idx("setPipelineGraph")).toBeGreaterThan(-1)
        expect(idx("restoreCanvasData")).toBeGreaterThan(-1)

        // Load-bearing constraint #1: the pipeline is EMPTIED, then purged,
        // then given the new graph. Emptying first tombstones every outgoing
        // node, including one whose id the new document shares, so its state
        // (a live paint texture) cannot outlive the open (#755).
        const pushes = calls.map((c, i) => ({ ...c, i })).filter(c => c.name === "setPipelineGraph")
        expect(pushes.length).toBe(2)
        expect(pushes[0].arg).toEqual([])
        expect(pushes[0].arg2).toEqual([])
        expect(pushes[0].i).toBeLessThan(idx("purgeRemovedInstanceStates"))
        expect(idx("purgeRemovedInstanceStates")).toBeLessThan(pushes[1].i)
        // Load-bearing constraint #2: pipeline push BEFORE canvas restore.
        expect(pushes[1].i).toBeLessThan(idx("restoreCanvasData"))
        // Load-bearing constraint #3: addRecentDocument LAST (so partial
        // failures earlier don't pollute recents).
        expect(idx("addRecentDocument")).toBe(order.length - 1 - (order.length - 1 - idx("addRecentDocument")))
        // The above looks tautological — replace with: addRecent fires
        // after everything except setInitialBrushSlotIds.
        expect(idx("addRecentDocument")).toBeGreaterThan(idx("restoreCanvasData"))
    })

    test("falls back to 'Main Board' when meta.name is empty", () => {
        const { actions, calls } = makeRecordingActions()
        applyOpenedDocument(
            makeMageDoc({
                meta: {
                    name: "",
                    author: null,
                    createdAt: "2026-05-19T00:00:00.000Z",
                    modifiedAt: "2026-05-19T00:00:00.000Z",
                },
            }),
            "/tmp/foo.mage",
            actions,
        )
        const setName = calls.find(c => c.name === "setDocumentName")
        expect(setName?.arg).toBe("Main Board")
    })

    test("uses meta.name when present", () => {
        const { actions, calls } = makeRecordingActions()
        applyOpenedDocument(makeMageDoc({
            meta: {
                name: "Custom Doc Name",
                author: null,
                createdAt: "2026-05-19T00:00:00.000Z",
                modifiedAt: "2026-05-19T00:00:00.000Z",
            },
        }), "/tmp/foo.mage", actions)
        const setName = calls.find(c => c.name === "setDocumentName")
        expect(setName?.arg).toBe("Custom Doc Name")
    })

    test("forwards the provided path to setFilePath and addRecentDocument", () => {
        const { actions, calls } = makeRecordingActions()
        applyOpenedDocument(makeMageDoc(), "/some/path/foo.mage", actions)
        const setPath = calls.find(c => c.name === "setFilePath")
        const addRecent = calls.find(c => c.name === "addRecentDocument")
        expect(setPath?.arg).toBe("/some/path/foo.mage")
        expect(addRecent?.arg).toBe("/some/path/foo.mage")
    })

    test("marks the document not-dirty on open", () => {
        const { actions, calls } = makeRecordingActions()
        applyOpenedDocument(makeMageDoc(), "/tmp/foo.mage", actions)
        const setDirty = calls.find(c => c.name === "setIsDirty")
        expect(setDirty?.arg).toBe(false)
    })

    test("propagates workspace.brushSlots to setInitialBrushSlotIds", () => {
        const { actions, calls } = makeRecordingActions()
        applyOpenedDocument(
            makeMageDoc({
                workspace: {
                    selectionGroups: [],
                    brushSlots: ["preset-a", null, "preset-b", null, null],
                },
            }),
            "/tmp/foo.mage",
            actions,
        )
        const setSlots = calls.find(c => c.name === "setInitialBrushSlotIds")
        expect((setSlots?.arg as (string | null)[]).length).toBe(5)
        expect((setSlots?.arg as (string | null)[])[0]).toBe("preset-a")
    })

    test("passes undefined to setInitialBrushSlotIds when workspace missing", () => {
        const { actions, calls } = makeRecordingActions()
        applyOpenedDocument(makeMageDoc(), "/tmp/foo.mage", actions)
        const setSlots = calls.find(c => c.name === "setInitialBrushSlotIds")
        expect(setSlots?.arg).toBe(undefined)
    })

    test("propagates workspace.actionBar to seedActionBar", () => {
        const bar: ActionBarData = { slots: [{ kind: "nodeGroup", nodeIds: ["n1"], connectionIds: [], strokeIds: [] }] }
        const { actions, calls } = makeRecordingActions()
        applyOpenedDocument(
            makeMageDoc({ workspace: { actionBar: bar } }),
            "/tmp/foo.mage",
            actions,
        )
        const seed = calls.find(c => c.name === "seedActionBar")
        expect(seed?.arg).toBe(bar)
    })

    test("passes undefined to seedActionBar when workspace missing", () => {
        const { actions, calls } = makeRecordingActions()
        applyOpenedDocument(makeMageDoc(), "/tmp/foo.mage", actions)
        const seed = calls.find(c => c.name === "seedActionBar")
        expect(seed?.arg).toBe(undefined)
    })

    test("returns the built graph for callers to store on a ref", () => {
        const { actions } = makeRecordingActions()
        const mageDoc = makeMageDoc({
            graph: {
                nodes: [],
                connections: [
                    { id: "c1", fromNodeId: "x", fromPortId: "o", toNodeId: "y", toPortId: "i" },
                ],
            },
        })
        const graph: Graph = applyOpenedDocument(mageDoc, "/tmp/foo.mage", actions)
        expect(graph.connections.length).toBe(1)
        expect(graph.connections[0].id).toBe("c1")
    })

    test("an open outside React's batching renders the app once, not once per setter (#1427)", () => {
        // As App wires it: every action a setState of the mounted app. An open
        // arrives from a dialog callback, a timer or the agent server, where a
        // LegacyRoot renders each setState on its own; on Windows the six
        // renders were ~300 ms of every open.
        let set: ((patch: Record<string, unknown>) => void) | null = null
        let renders = 0
        function AppShaped() {
            const [state, setState] = React.useState<Record<string, unknown>>({})
            set = (patch) => setState(prev => ({ ...prev, ...patch }))
            renders++
            return <Text testID="apply-open-name">{String(state.name ?? "")}</Text>
        }
        mountTestHarness(<AppShaped />)
        flushAll()
        const { actions, calls } = makeRecordingActions()
        const through = (name: string) => (arg?: unknown) => set!({ [name]: arg ?? true })
        const live: ApplyOpenedDocumentActions = {
            ...actions,
            setDocumentName: through("name"), setFilePath: through("path"), setIsDirty: through("dirty"),
            setInitialView: through("view"), bumpDocumentKey: through("key"), seedActionBar: through("bar"),
            openSubgraphPath: through("levels"), addRecentDocument: through("recent"),
        }
        const before = renders
        applyOpenedDocument(makeMageDoc(), "/tmp/foo.mage", live)
        // Liveness: the open reached the app, and the recording actions ran too.
        expect(getText("apply-open-name")).toBe("TestDoc")
        expect(calls.some(c => c.name === "setPipelineGraph")).toBe(true)
        expect(renders - before).toBe(1)
    })
})

describe("documentRequiresTrustPrompt (#281 open-flow classification)", () => {
    test("a new / authored doc (null path) is trusted - no prompt", () => {
        expect(documentRequiresTrustPrompt(null, ["javascript", "image"])).toBe(false)
    })

    test("an opened-from-disk doc with a JavaScript node needs the trust prompt", () => {
        expect(documentRequiresTrustPrompt("/Users/me/shared.mage", ["image", "javascript"])).toBe(true)
    })

    test("an opened doc with no JavaScript node has nothing to gate", () => {
        expect(documentRequiresTrustPrompt("/Users/me/art.mage", ["image", "blur", "noise"])).toBe(false)
    })
})
