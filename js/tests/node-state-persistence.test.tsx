// Node state persistence: per-node fields that live outside `params`
// must survive the runtime <-> document round-trip. Today: `minimal`
// (Substance-iconic collapse). Add cases here as new presentation /
// state flags get added so a regression on any of them fires
// immediately.
//
// The bug that prompted this file: nodes collapsed via the minimal
// toggle in the GUI lost their collapsed state on reopen because the
// `minimal` field wasn't threaded through `graphToDocumentGraph` or
// `documentNodeToGraphNode` (the runtime <-> document bridge in
// js/src/node-graph/documentBridge.ts). Pipeline, rendering, hidden
// flag, exported, instanceOf, managedBy were all fine; `minimal` was
// the lone outlier. The fix is in `documentBridge.ts`; this test
// pins the contract so a regression on any field's bridge wiring
// fires loudly.

import { describe, describeIf, test, expect, beforeEach, afterEach } from "./framework"
import {
    graphToDocumentGraph,
    documentNodeToGraphNode,
    documentNodesToGraphNodes,
    createGraphNode,
    calculateNodeMinSize,
    BRIDGED_OPTIONAL_FIELDS,
} from "../src/node-graph"
import { createDocument, openDocument, openDocumentForEdit, hasArchive } from "../src/document"
import { getNodeRegistry } from "../src/nodes"
import { getFS, hasNativeFS } from "../src/fs"
import type { Graph, GraphNode } from "../src/graph-model"

function makeRuntimeNode(overrides: Partial<GraphNode> & { id: string; type: GraphNode["type"] }): GraphNode {
    return createGraphNode({
        type: overrides.type,
        x: overrides.x ?? 0,
        y: overrides.y ?? 0,
        id: overrides.id,
        label: overrides.label,
        width: overrides.width,
        height: overrides.height,
        params: overrides.params,
    })
}

function makeGraph(nodes: GraphNode[]): Graph {
    return { nodes, connections: [] }
}

/** Key-order-independent JSON so two objects compare as a whole. The
 *  framework's `toEqual` is a raw `JSON.stringify` compare, which would make
 *  whole-node equality depend on the order the bridge happens to assign
 *  fields in. `undefined` values drop out, as they do in a saved manifest. */
function canonical(value: unknown): string {
    return JSON.stringify(value, (_k, v) => {
        if (v && typeof v === "object" && !Array.isArray(v)) {
            const out: Record<string, unknown> = {}
            for (const key of Object.keys(v as object).sort()) out[key] = (v as Record<string, unknown>)[key]
            return out
        }
        return v
    })
}

describe("node-state persistence: minimal flag bridge round-trip", () => {
    test("minimal=true on a runtime node survives graphToDocumentGraph", () => {
        const node = makeRuntimeNode({ id: "n1", type: "image", label: "Collapsed" })
        node.minimal = true

        const doc = graphToDocumentGraph(makeGraph([node]))
        expect(doc.nodes).toHaveLength(1)
        expect((doc.nodes[0] as { minimal?: boolean }).minimal).toBe(true)
    })

    test("minimal=true on a document node survives documentNodeToGraphNode", () => {
        const node = makeRuntimeNode({ id: "n1", type: "image", label: "Collapsed" })
        node.minimal = true
        const doc = graphToDocumentGraph(makeGraph([node]))

        const restored = documentNodeToGraphNode(doc.nodes[0])
        expect(restored.minimal).toBe(true)
    })

    test("full round-trip preserves minimal across both bridge directions", () => {
        const minimal = makeRuntimeNode({ id: "min", type: "image", label: "Minimal" })
        minimal.minimal = true
        const plain = makeRuntimeNode({ id: "plain", type: "image", label: "Plain" })

        const doc = graphToDocumentGraph(makeGraph([minimal, plain]))
        const restoredNodes = doc.nodes.map(documentNodeToGraphNode)

        const restoredMinimal = restoredNodes.find(n => n.id === "min")!
        const restoredPlain = restoredNodes.find(n => n.id === "plain")!
        expect(restoredMinimal.minimal).toBe(true)
        // Plain node should NOT acquire minimal during the round-trip
        // (i.e. the bridge isn't blindly stamping it on every node).
        expect(restoredPlain.minimal ?? false).toBe(false)
    })

    test("clearing minimal (undefined) round-trips as a non-minimal node", () => {
        // A node that was previously minimal but has been un-collapsed
        // should NOT come back collapsed after save / reopen.
        const node = makeRuntimeNode({ id: "n1", type: "image", label: "Un-collapsed" })
        node.minimal = undefined

        const doc = graphToDocumentGraph(makeGraph([node]))
        const restored = documentNodeToGraphNode(doc.nodes[0])
        expect(restored.minimal ?? false).toBe(false)
    })
})

describe("node-state persistence: minimal load gives correct rect dimensions", () => {
    // Regression: a minimal node saved at minimal-rect dimensions used
    // to come back at non-minimal dimensions because `createGraphNode`
    // didn't know it was loading a minimal node and clamped width /
    // height up to the non-minimal min. The body rendered minimal but
    // the rect was full-size, so ports placed against the oversized
    // rect and appeared south of the visible body.

    test("loading a minimal node yields a node sized to the minimal rect", () => {
        // 1. Build a non-minimal node, record its dimensions.
        const full = createGraphNode({ type: "noise", x: 0, y: 0, id: "a" })
        // 2. Simulate "toggle minimal in the UI": apply the minimal
        //    geometry directly. The save path persists those exact
        //    width / height.
        const minimalSize = calculateNodeMinSize("noise", full.params, true)
        const savedMinimal: GraphNode = {
            ...full,
            minimal: true,
            width: minimalSize.width,
            height: minimalSize.height,
        }

        // 3. Round-trip through the bridge.
        const doc = graphToDocumentGraph(makeGraph([savedMinimal]))
        const restored = documentNodeToGraphNode(doc.nodes[0])

        // 4. Loaded node must come back at the minimal rect, NOT the
        //    non-minimal min that the floor used to clamp it to.
        expect(restored.minimal).toBe(true)
        expect(restored.width).toBe(minimalSize.width)
        expect(restored.height).toBe(minimalSize.height)
    })

    test("a non-minimal node still loads at its full-size rect", () => {
        // Belt-and-braces: the fix for minimal load must not regress
        // the non-minimal case. A non-minimal noise node should still
        // come back at its declared definition size, not at the smaller
        // minimal min.
        const node = createGraphNode({ type: "noise", x: 0, y: 0, id: "a" })
        const fullSize = { width: node.width, height: node.height }

        const doc = graphToDocumentGraph(makeGraph([node]))
        const restored = documentNodeToGraphNode(doc.nodes[0])

        expect(restored.minimal ?? false).toBe(false)
        expect(restored.width).toBe(fullSize.width)
        expect(restored.height).toBe(fullSize.height)
    })

    test("minimal rect is strictly smaller than the non-minimal rect for the same node type", () => {
        // Sanity: the regression only matters if minimal IS smaller
        // than non-minimal. Lock that in so a future refactor that
        // accidentally equates the two sizes makes this test fire
        // before users notice the layout drift.
        const nonMin = calculateNodeMinSize("noise", undefined, false)
        const min = calculateNodeMinSize("noise", undefined, true)
        expect(min.width).toBeLessThan(nonMin.width)
        expect(min.height).toBeLessThan(nonMin.height)
    })
})

describe("node-state persistence: rotation bridge round-trip", () => {
    // Regression for #287 item 5: rotation is a live user feature (rotate
    // handle on ImageNode, `rotateNode` actions) but neither DocumentNode
    // nor the bridge carried it — rotate a node, save, reload: rotation
    // reset to 0. The clipboard/chat packaging path (nodePackage) DID
    // persist it, proving the field is meant to round-trip.

    test("rotation survives graphToDocumentGraph", () => {
        const node = makeRuntimeNode({ id: "n1", type: "image", label: "Rotated" })
        node.rotation = 0.35

        const doc = graphToDocumentGraph(makeGraph([node]))
        expect((doc.nodes[0] as { rotation?: number }).rotation).toBe(0.35)
    })

    test("rotation survives the full round-trip", () => {
        const node = makeRuntimeNode({ id: "n1", type: "image", label: "Rotated" })
        node.rotation = 0.35

        const restored = documentNodeToGraphNode(graphToDocumentGraph(makeGraph([node])).nodes[0])
        expect(restored.rotation).toBe(0.35)
    })

    test("unrotated node round-trips without acquiring a rotation", () => {
        const node = makeRuntimeNode({ id: "n1", type: "image", label: "Plain" })

        const restored = documentNodeToGraphNode(graphToDocumentGraph(makeGraph([node])).nodes[0])
        expect(restored.rotation ?? 0).toBe(0)
    })
})

describe("node-state persistence: other per-node flags round-trip", () => {
    // Pin every flag the bridge currently carries so the next addition
    // (or removal) is a deliberate test edit, not a silent regression.
    // Keep one case per flag; the failure mode (flag drops) is the same
    // for all of them.

    test("hidden=true round-trips", () => {
        const node = makeRuntimeNode({ id: "n1", type: "image", label: "Hidden" })
        node.hidden = true
        const restored = documentNodeToGraphNode(graphToDocumentGraph(makeGraph([node])).nodes[0])
        expect(restored.hidden).toBe(true)
    })

    test("exported=true round-trips", () => {
        const node = makeRuntimeNode({ id: "n1", type: "image", label: "Exported" })
        node.exported = true
        const restored = documentNodeToGraphNode(graphToDocumentGraph(makeGraph([node])).nodes[0])
        expect(restored.exported).toBe(true)
    })

    test("instanceOf=<other-id> round-trips", () => {
        const node = makeRuntimeNode({ id: "n1", type: "image", label: "Instance" })
        node.instanceOf = "primary-node-id"
        const restored = documentNodeToGraphNode(graphToDocumentGraph(makeGraph([node])).nodes[0])
        expect(restored.instanceOf).toBe("primary-node-id")
    })

    test("managedBy=<owner-id> round-trips", () => {
        const node = makeRuntimeNode({ id: "n1", type: "image", label: "Managed" })
        node.managedBy = "owner-node-id"
        const restored = documentNodeToGraphNode(graphToDocumentGraph(makeGraph([node])).nodes[0])
        expect(restored.managedBy).toBe("owner-node-id")
    })
})

describe("node-state persistence: every bridged optional field round-trips together", () => {
    // Table-driven companion to the per-field cases above. The field list
    // comes from BRIDGED_OPTIONAL_FIELDS in documentBridge.ts, whose
    // `satisfies` clause fails tsc when GraphNode gains an optional field
    // that isn't listed — so adding a field forces (1) a bridge checklist
    // entry, (2) a sample value here, and (3) actual bridge wiring, or
    // this test fails. The `minimal` and `rotation` regressions both
    // shipped because nothing forced steps 1-3.

    test("all optional GraphNode fields survive a combined round-trip", () => {
        const node = makeRuntimeNode({ id: "n1", type: "image", label: "Everything" })
        const samples = {
            // Above the min-size floor so the restore clamp can't alter them.
            width: (node.width ?? 200) + 40,
            height: (node.height ?? 100) + 40,
            rotation: 0.35,
            // The bridge merges doc params over registry defaults; using the
            // node's own defaults keeps equality exact.
            params: { ...(node.params ?? {}) },
            hidden: true,
            minimal: true,
            managedBy: "owner-node-id",
            // Dangling here is fine: the single-node converter doesn't run
            // validateInstanceOfReferences (that's documentNodesToGraphNodes).
            instanceOf: "primary-node-id",
            exported: true,
            subgraph: { nodes: [], connections: [], layout: {} },
            // paramsVersion is the one conditional field: for a REGISTERED
            // type the registry is the authority and the runtime node
            // deliberately carries nothing, so this sample is exercised on
            // `unregisteredNode` below instead of on the image node (#607).
            paramsVersion: 9,
        } satisfies Record<keyof typeof BRIDGED_OPTIONAL_FIELDS, unknown>
        Object.assign(node, samples)

        const restored = documentNodeToGraphNode(graphToDocumentGraph(makeGraph([node])).nodes[0])

        // Same round-trip on a type the registry does not know, so the
        // conditional field has a live assertion rather than a free pass.
        const unregisteredNode = makeRuntimeNode({ id: "n2", type: "future-feature" as GraphNode["type"], label: "Future" })
        unregisteredNode.paramsVersion = samples.paramsVersion
        const restoredUnregistered = documentNodeToGraphNode(
            graphToDocumentGraph(makeGraph([unregisteredNode])).nodes[0],
        )

        for (const key of Object.keys(BRIDGED_OPTIONAL_FIELDS) as (keyof typeof samples)[]) {
            const source = key === "paramsVersion" ? restoredUnregistered : restored
            const got = JSON.stringify((source as unknown as Record<string, unknown>)[key])
            const want = JSON.stringify(samples[key])
            if (got !== want) {
                throw new Error(`optional field "${key}" did not round-trip: saved ${want}, restored ${got}`)
            }
        }
        // ...and the registered node must NOT carry one on the runtime side:
        // the registry is the authority there, so nothing stale can be written
        // back. The version still reaches the DOCUMENT, straight off the def.
        expect(restored.paramsVersion).toBe(undefined)
        const imageDocNode = graphToDocumentGraph(makeGraph([node])).nodes[0] as { paramsVersion?: number }
        expect(imageDocNode.paramsVersion).toBe(getNodeRegistry().get("image")?.paramsVersion)
        expect(Object.keys(BRIDGED_OPTIONAL_FIELDS).length).toBe(11)
    })
})

describe("node-state persistence: JS-node run nonce is scrubbed on load (#281)", () => {
    test("a persisted _runNonce is stripped, other params survive", () => {
        // A saved .mage carrying a live _runNonce would auto-arm its JavaScript
        // node (new Function, full native API) on open. The load bridge must
        // strip it so opening a document never auto-runs code; the user's real
        // params (code) must survive untouched.
        const docNode = {
            id: "js1",
            type: "javascript",
            x: 0,
            y: 0,
            params: { _runNonce: 7, code: "//@output float x\nx.value = 1" },
        } as unknown as Parameters<typeof documentNodeToGraphNode>[0]

        const restored = documentNodeToGraphNode(docNode)
        expect((restored.params as { _runNonce?: number })._runNonce).toBe(undefined)
        expect((restored.params as { code?: string }).code).toBe("//@output float x\nx.value = 1")
    })
})

// paramsVersion preservation for types this build does not register (#607)
//
// Save used to re-derive paramsVersion from the REGISTRY alone
// (`paramsVersion: def?.paramsVersion`). For a type the running build does
// not register that yields `undefined`, JSON drops the key, and the reader's
// "missing means v1" rule (mage-format/convert.ts) then re-runs the whole
// migration chain over params that were already current. Brush's v1 -> v2
// step is destructive - it rewrites sizeMin/Max from a `dynamicSize` field
// current params do not have - so the round-trip silently rewrote real user
// values. The nodePackage transport already got this right
// (nodePackage/package.ts: stored version first, registry second); these pin
// the .mage path to the same answer.

describe("node-state persistence: paramsVersion survives a build that lacks the type (#607)", () => {
    test("an unregistered node's stored paramsVersion round-trips through the bridge", () => {
        const docNode = {
            id: "u1",
            type: "future-feature",
            x: 0,
            y: 0,
            label: "Future",
            params: { magicParam: 42 },
            paramsVersion: 9,
        } as unknown as Parameters<typeof documentNodeToGraphNode>[0]

        const restored = documentNodeToGraphNode(docNode)
        expect(restored.paramsVersion).toBe(9)

        const saved = graphToDocumentGraph(makeGraph([restored])).nodes[0] as { paramsVersion?: number }
        expect(saved.paramsVersion).toBe(9)
    })

    test("an unregistered node round-trips WHOLE: the document is carried verbatim (H7)", () => {
        // #607 pinned paramsVersion and #615 pinned ports, each by patching
        // one registry-derived field back after createGraphNode had run. Any
        // other field the factory derives for a type it does not know still
        // round-tripped lossy: `calculateNodeMinSize` returns a 220x80 floor
        // for an unknown type and the factory clamps the saved width/height
        // up to it, so a node re-saved by a build without its type grew on the board
        // and the grown size was written back. The bridge now carries an
        // unregistered node verbatim; this pins the whole node, not fields.
        expect(getNodeRegistry().has("future-feature")).toBe(false)

        // Every DocumentNode field GraphNode can carry, with values a
        // registry-driven path would alter or drop. Port objects follow the
        // real `Port` shape (see graph-model/types.ts).
        const originalDocNode = {
            id: "u2",
            type: "future-feature",
            x: 12,
            y: 34,
            label: "Future, in full",
            inputs: [
                { id: "u2-in-image", name: "Image", type: "image" },
                { id: "u2-in-amount", name: "Amount", type: "float", alignWithParam: "amount" },
            ],
            outputs: [{ id: "u2-out-image", name: "Image", type: "image", side: "right" }],
            params: { amount: 0.5, mode: "warp", nested: { list: [1, 2], on: false } },
            // Below the unknown-type floor (NODE_WIDTH 220 x MIN_NODE_HEIGHT 80),
            // so a factory-built node would have clamped both up.
            width: 100,
            height: 60,
            rotation: 0.25,
            paramsVersion: 9,
            hidden: true,
            minimal: true,
            managedBy: "owner-node-id",
            exported: true,
            instanceOf: "primary-node-id",
            subgraph: { nodes: [], connections: [], layout: {} },
        }
        const docNode = originalDocNode as unknown as Parameters<typeof documentNodeToGraphNode>[0]

        const restored = documentNodeToGraphNode(docNode)
        // The two fields the old bridge got wrong even after #607 + #615:
        // the factory's min-size clamp overwrote the document's size.
        expect(restored.width).toBe(100)
        expect(restored.height).toBe(60)
        expect(restored.inputs.length).toBe(2)
        expect(restored.inputs[1].alignWithParam).toBe("amount")

        // Whole-node identity through save.
        const saved = graphToDocumentGraph(makeGraph([restored])).nodes[0]
        expect(canonical(saved)).toBe(canonical(originalDocNode))

        // The carry is a copy, not an alias: mutating the runtime node must
        // not reach back into the document it was loaded from.
        restored.inputs[0].name = "Mutated"
        ;(restored.params as Record<string, unknown>).amount = 1
        expect(originalDocNode.inputs[0].name).toBe("Image")
        expect(originalDocNode.params.amount).toBe(0.5)
    })

    test("a registered node still takes its version from the registry, not the document", () => {
        // The preservation must NOT let a stale stored version override the
        // registry for a type this build knows: those params are current by
        // construction (migrateDocumentNodes has already run), and writing
        // back the stale number would re-trigger the same migration next time.
        const registry = getNodeRegistry()
        const imageVersion = registry.get("image")?.paramsVersion
        expect(imageVersion).not.toBe(undefined)

        const docNode = {
            id: "i1",
            type: "image",
            x: 0,
            y: 0,
            params: {},
            paramsVersion: 1,
        } as unknown as Parameters<typeof documentNodeToGraphNode>[0]

        const restored = documentNodeToGraphNode(docNode)
        const saved = graphToDocumentGraph(makeGraph([restored])).nodes[0] as { paramsVersion?: number }
        expect(saved.paramsVersion).toBe(imageVersion)
    })
})

describeIf(hasArchive() && hasNativeFS(), "node-state persistence: paramsVersion full .mage round-trip (#607)", () => {
    let testDir: string
    let docPath: string

    beforeEach(() => {
        const fs = getFS()
        testDir = fs.join(fs.tempDir, `magerie-paramsver-${Date.now()}-${Math.floor(Math.random() * 10000)}`)
        fs.mkdir(testDir)
        docPath = fs.join(testDir, "params-version.mage")
    })

    afterEach(async () => {
        const fs = getFS()
        if (testDir) await fs.deleteRecursive(testDir)
    })

    test("params survive a save by a build that does not register the type", () => {
        // The real shape of this, end to end. A node cannot be CREATED by a
        // build that lacks its type, so the only way an unregistered node is
        // in a session is that it came out of a document someone else wrote:
        //   build A (knows brush) authors and saves
        //   -> build B (no brush) opens, edits something else, saves
        //   -> build A reopens.
        // Step 2 is where the version used to be dropped, and step 3 is where
        // the damage showed up as a re-run migration chain.
        const registry = getNodeRegistry()
        const brushDef = registry.get("brush")
        expect(brushDef).not.toBe(undefined)
        if (!brushDef) return

        // Liveness gate: a paramsVersion-1 fixture would pass whether or not
        // the bug exists, because there would be no migration to mis-run.
        // Brush is the deliberate choice - the highest version in the repo,
        // and its v1 -> v2 step is destructive.
        const currentVersion = brushDef.paramsVersion ?? 1
        expect(currentVersion > 1).toBe(true)

        // Build A: author and save.
        const node = createGraphNode({ type: "brush", x: 0, y: 0, id: "brush-1", label: "My Brush" })
        const params = node.params as Record<string, unknown>
        // Values the destructive steps overwrite: sizeMin is rebuilt from the
        // absent `dynamicSize` (-> 1.0) by v1 -> v2, and scatter is forced to
        // 0 by v7 -> v8.
        params.sizeMin = 0.35
        params.scatter = 0.6

        const createResult = createDocument(docPath, "Params Version Test")
        expect(createResult.ok).toBe(true)
        if (!createResult.ok) return
        const authored = createResult.value
        authored.updateGraph(graphToDocumentGraph({ nodes: [node], connections: [] }))
        authored.save()
        authored.close()

        // Build B: does not know "brush". Opens, re-saves.
        registry.unregister("brush")
        try {
            const bHandle = openDocumentForEdit(docPath, registry)
            expect(bHandle.ok).toBe(true)
            if (!bHandle.ok) return
            // B round-trips the graph through the runtime bridge exactly as
            // the editor does on any edit - that is the seam under test.
            const runtimeNodes = documentNodesToGraphNodes(bHandle.value.document.graph.nodes)
            // B renders it as an inert unknown node; it must not lose params.
            expect((runtimeNodes[0].params as Record<string, unknown>).sizeMin).toBe(0.35)
            bHandle.value.updateGraph(graphToDocumentGraph({ nodes: runtimeNodes, connections: [] }))
            bHandle.value.save()
            bHandle.value.close()
        } finally {
            // The registry is process-global; a leaked unregister would take
            // out every later suite in this shard.
            registry.register(brushDef)
        }

        // --- Build A again: migrateDocumentNodes runs here. It must find the
        // current version and leave the params alone. ---
        const reopened = openDocument(docPath, registry)
        expect(reopened.ok).toBe(true)
        if (!reopened.ok) return
        const restored = reopened.value.document.graph.nodes.find(n => n.id === "brush-1")
        expect(restored).not.toBe(undefined)
        if (!restored) return

        const got = restored.params as unknown as Record<string, unknown>
        expect(got.sizeMin).toBe(0.35)
        expect(got.scatter).toBe(0.6)
        expect((restored as { paramsVersion?: number }).paramsVersion).toBe(currentVersion)
    })
})
