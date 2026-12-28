// Action Bar - a User Library brush slot is portable (#273).
//
// A `userLib:` brush ref only resolves on the machine that has that library
// file. Filling a slot with one (a drop, or Cmd+# while it is the active
// brush) now copies the brush into the document as the slot's `snapshot`, so
// the slot recalls on a machine without the library.
//
//   1. buildPortableBrushSlot (pure): what the snapshot holds, which bytes it
//      queues, and which slots it leaves alone.
//   2. resolveSlotBrush (pure): the snapshot wins; a snapshot whose textures
//      are missing falls back to the live library.
//   3. End to end, the issue's acceptance: fill a slot from a real User
//      Library, save, remove the library, reopen, recall.

import React from "react"
import { describe, describeIf, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, click, primaryModifier } from "./framework"
import { NodeGraphWithProviders, getActionBarState, raiseActionBar } from "./node-graph-utils"
import { buildPortableBrushSlot, userLibBrushRef } from "../src/node-graph/portableBrushSlot"
import { resolveSlotBrush } from "../src/brush-library"
import { InternalDragProvider, useInternalDrag, DocumentProvider, type InternalDragContextValue } from "../src/context"
import { hasArchive, createDocument, openDocumentForEdit, type AnyDocumentNode, type DocumentHandle } from "../src/document"
import { hasNativeFS, getFS } from "../src/fs"
import { getNodeRegistry } from "../src/nodes"
import { setUserLibraryDirOverride, resetUserLibrarySingletons, getUserLibrarySingletons } from "../src/user-library"
import { resolveLibraryRef, extractBlobToTemp } from "../src/library"
import { createGraphNode } from "../src/node-graph"
import type { ActionBarSlot, BrushSlot, BrushSlotSnapshot, ToolSlot } from "../src/action-bar"
import { ActionLog } from "../src/actions"
import type { AssetRef } from "../src/assets"
import type { LibraryRegistry } from "../src/library"
import type { GraphNode, Connection } from "../src/graph-model"
import type { Graph } from "../src/node-graph/types"

const CMD = primaryModifier()

// Fixtures

/** A library brush with a shape Image wired into `in-shape` and, optionally,
 *  a grain Image into `in-grain`. */
function inkBrush(opts: { shapeRef: string; grainRef?: string }): { nodes: GraphNode[]; connections: Connection[]; brush: GraphNode } {
    const brush = createGraphNode({ type: "brush", x: 0, y: 0, label: "Wet Ink" })
    brush.params = { ...(brush.params as Record<string, unknown>), spacing: 0.07, previewThumbnail: "assets/ink-thumb.png" }
    const nodes: GraphNode[] = [brush]
    const connections: Connection[] = []
    const wire = (port: "in-shape" | "in-grain", ref: string) => {
        const img = createGraphNode({ type: "image", x: -300, y: 0, label: port })
        img.params = { ...(img.params as Record<string, unknown>), assetRef: ref }
        nodes.push(img)
        connections.push({
            id: `c-${port}`,
            fromNodeId: img.id,
            fromPortId: img.outputs[0].id,
            toNodeId: brush.id,
            toPortId: brush.inputs.find(p => p.id.endsWith(port))!.id,
        })
    }
    wire("in-shape", opts.shapeRef)
    if (opts.grainRef) wire("in-grain", opts.grainRef)
    return { nodes, connections, brush }
}

function fakeRegistry(nodes: GraphNode[], connections: Connection[]): LibraryRegistry {
    const byId = new Map(nodes.map(n => [n.id, n]))
    return {
        sourcePath: "/fixture/inks.mage",
        list: () => [],
        listByType: () => [],
        getMeta: () => null,
        getNode: id => byId.get(id) ?? null,
        getAllBrushes: () => [],
        getAllNodes: () => nodes,
        getAllConnections: () => connections,
        readBlob: () => null,
        extractBlobToTemp: () => null,
        getBrushShapePath: () => null,
        getBrushGrainPath: () => null,
        has: id => byId.has(id),
        close: () => { /* no-op */ },
    }
}

// 1. buildPortableBrushSlot

describe("buildPortableBrushSlot (#273)", () => {
    test("a User Library brush becomes a snapshot with its shape bytes queued", () => {
        const lib = inkBrush({ shapeRef: "assets/shape-1.png", grainRef: "mal:grain.paper" })
        const ref: AssetRef = { kind: "userLib", libId: "inks", id: lib.brush.id }
        const r = buildPortableBrushSlot({ kind: "brush", assetRef: ref }, fakeRegistry(lib.nodes, lib.connections), [])

        expect(r).not.toBeNull()
        const snap = r!.slot.snapshot!
        expect(r!.slot.assetRef).toEqual(ref)
        expect(snap.label).toBe("Wet Ink")
        expect(snap.params.spacing).toBe(0.07)
        // The slot never draws the node preview, so it does not come along.
        expect(snap.params.previewThumbnail).toBeUndefined()
        // The shape is re-keyed into this document; a MAL grain stays a MAL ref.
        expect(snap.shape!.startsWith("assets/")).toBe(true)
        expect(snap.shape).not.toBe("assets/shape-1.png")
        expect(snap.grain).toBe("mal:grain.paper")
        // Only the shape's bytes are queued (not the thumbnail's).
        expect(r!.assetWrites.length).toBe(1)
        expect(r!.assetWrites[0].sourceAssetId).toBe("shape-1.png")
        expect(`assets/${r!.assetWrites[0].destAssetId}`).toBe(snap.shape!)
    })

    test("a Brush-picker preset id for a User Library brush is normalised to its ref", () => {
        const lib = inkBrush({ shapeRef: "assets/shape-1.png" })
        const slot: ActionBarSlot = { kind: "brush", presetId: `userLib:inks|${lib.brush.id}` }
        expect(userLibBrushRef(slot)).toEqual({ kind: "userLib", libId: "inks", id: lib.brush.id })
        const r = buildPortableBrushSlot(slot, fakeRegistry(lib.nodes, lib.connections), [])
        expect(r!.slot.presetId).toBeUndefined()
        expect(r!.slot.assetRef).toEqual({ kind: "userLib", libId: "inks", id: lib.brush.id })
        expect(r!.slot.snapshot).toBeDefined()
    })

    test("leaves MAL, in-document, preset, and non-brush slots alone", () => {
        const reg = fakeRegistry([], [])
        const slots: ActionBarSlot[] = [
            { kind: "brush", assetRef: { kind: "mal", id: "charcoal" } },
            { kind: "brush", assetRef: { kind: "embedded", id: "node-1" } },
            { kind: "brush", presetId: "builtin:ink" },
            { kind: "color", color: { r: 1, g: 0, b: 0 } },
        ]
        for (const s of slots) expect(buildPortableBrushSlot(s, reg, [])).toBeNull()
    })

    test("a slot that already has a snapshot is stored as is", () => {
        const snapshot: BrushSlotSnapshot = { label: "Wet Ink", params: {} }
        const slot: BrushSlot = { kind: "brush", assetRef: { kind: "userLib", libId: "inks", id: "b1" }, snapshot }
        expect(buildPortableBrushSlot(slot, fakeRegistry([], []), [])).toBeNull()
    })

    test("library absent: reuses a snapshot of the same brush already on the bar", () => {
        const ref: AssetRef = { kind: "userLib", libId: "inks", id: "b1" }
        const snapshot: BrushSlotSnapshot = { label: "Wet Ink", params: { spacing: 0.07 }, shape: "assets/s.png" }
        const existing: (ActionBarSlot | null)[] = [null, { kind: "brush", assetRef: ref, snapshot }]
        const r = buildPortableBrushSlot({ kind: "brush", assetRef: ref }, null, existing)
        expect(r!.slot.snapshot).toBe(snapshot)
        expect(r!.assetWrites.length).toBe(0)
        // Nothing to reuse: no portable form, the caller stores the bare ref.
        expect(buildPortableBrushSlot({ kind: "brush", assetRef: ref }, null, [])).toBeNull()
    })
    test("a tool slot's brush gets the same snapshot, the tool kept", () => {
        const lib = inkBrush({ shapeRef: "assets/shape-1.png" })
        const ref: AssetRef = { kind: "userLib", libId: "inks", id: lib.brush.id }
        const reg = fakeRegistry(lib.nodes, lib.connections)
        const tool: ToolSlot = { kind: "tool", tool: "eraser", label: "Eraser", color: { r: 1, g: 0, b: 0 }, brush: { presetId: `userLib:inks|${lib.brush.id}` } }
        expect(userLibBrushRef(tool)).toEqual(ref)
        const r = buildPortableBrushSlot(tool, reg, [])!
        const asBrush = buildPortableBrushSlot({ kind: "brush", assetRef: ref }, reg, [])!
        const out = r.slot as ToolSlot
        expect({ kind: out.kind, tool: out.tool, label: out.label, color: out.color }).toEqual({ kind: "tool", tool: "eraser", label: "Eraser", color: { r: 1, g: 0, b: 0 } })
        expect(out.brush!.assetRef).toEqual(ref)
        expect(out.brush!.presetId).toBeUndefined()
        // The same snapshot and bytes a brush slot of that brush gets (the
        // shape's document id is new each build, so compare by role).
        const snap = out.brush!.snapshot!
        expect({ ...snap, shape: undefined }).toEqual({ ...asBrush.slot.snapshot!, shape: undefined })
        expect(snap.shape!.startsWith("assets/")).toBe(true)
        expect(r.assetWrites.map(w => w.sourceAssetId)).toEqual(["shape-1.png"])
        // A tool slot with no brush, or a MAL one, is left alone.
        expect(buildPortableBrushSlot({ kind: "tool", tool: "smudge", label: "Smudge" }, reg, [])).toBeNull()
        expect(buildPortableBrushSlot({ kind: "tool", tool: "brush", label: "Brush", brush: { assetRef: { kind: "mal", id: "charcoal" } } }, reg, [])).toBeNull()
    })

    test("library absent: a snapshot on the bar serves either kind", () => {
        const ref: AssetRef = { kind: "userLib", libId: "inks", id: "b1" }
        const snapshot: BrushSlotSnapshot = { label: "Wet Ink", params: { spacing: 0.07 }, shape: "assets/s.png" }
        const onBrush: (ActionBarSlot | null)[] = [{ kind: "brush", assetRef: ref, snapshot }]
        const onTool: (ActionBarSlot | null)[] = [{ kind: "tool", tool: "brush", label: "Brush", brush: { assetRef: ref, snapshot } }]
        const tool: ToolSlot = { kind: "tool", tool: "brush", label: "Brush", brush: { assetRef: ref } }
        expect((buildPortableBrushSlot(tool, null, onBrush)!.slot as ToolSlot).brush!.snapshot).toBe(snapshot)
        expect(buildPortableBrushSlot({ kind: "brush", assetRef: ref }, null, onTool)!.slot.snapshot).toBe(snapshot)
    })
})

// 2. resolveSlotBrush

describe("resolveSlotBrush (#273)", () => {
    const ref: AssetRef = { kind: "userLib", libId: "not-loaded", id: "b1" }
    const snapshot: BrushSlotSnapshot = { label: "Wet Ink", params: { spacing: 0.07 }, shape: "assets/s.png", grain: "mal:g" }

    test("the snapshot wins when its textures resolve", () => {
        const r = resolveSlotBrush(ref, snapshot, t => `/tmp/${t}`)
        expect(r!.label).toBe("Wet Ink")
        expect((r!.params as unknown as { spacing: number }).spacing).toBe(0.07)
        expect(r!.shapePath).toBe("/tmp/assets/s.png")
        expect(r!.grainPath).toBe("/tmp/mal:g")
    })

    test("a snapshot with a missing texture falls back to the library (here absent: null)", () => {
        expect(resolveSlotBrush(ref, snapshot, t => (t === "mal:g" ? "/tmp/g" : null))).toBeNull()
    })

    test("a snapshot with no textures needs none", () => {
        const r = resolveSlotBrush(ref, { label: "Round", params: {} }, () => null)
        expect(r!.shapePath).toBeNull()
        expect(r!.grainPath).toBeNull()
    })
})

// 3. End to end

const SHAPE_BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 3]

describeIf(hasArchive() && hasNativeFS(), "Action Bar - User Library brush slot survives the library (#273)", () => {
    let root = ""
    let libDir = ""
    let emptyDir = ""

    beforeEach(() => {
        const fs = getFS()
        root = fs.join(fs.tempDir, `magerie-273-${Date.now()}-${Math.floor(Math.random() * 10000)}`)
        libDir = fs.join(root, "lib")
        emptyDir = fs.join(root, "empty")
        fs.mkdir(root)
        fs.mkdir(libDir)
        fs.mkdir(emptyDir)
    })
    afterEach(async () => {
        setUserLibraryDirOverride(null)
        resetUserLibrarySingletons()
        await getFS().deleteRecursive(root)
    })

    /** Write `inks.mage` to the User Library folder and load it. */
    function loadInkLibrary(): AssetRef {
        const fs = getFS()
        const created = createDocument(fs.join(libDir, "inks.mage"), "inks")
        if (!created.ok) throw new Error(created.error.message)
        const lib = created.value
        lib.writeAsset("shape-1.png", "importedImage", new Uint8Array(SHAPE_BYTES).buffer)
        const fixture = inkBrush({ shapeRef: "assets/shape-1.png" })
        lib.updateGraph({
            nodes: fixture.nodes.map(n => ({ ...n, exported: n.type === "brush" ? true : undefined }) as unknown as AnyDocumentNode),
            connections: fixture.connections,
        })
        lib.save()
        lib.close()
        setUserLibraryDirOverride(libDir)
        resetUserLibrarySingletons()
        getUserLibrarySingletons()
        const ref: AssetRef = { kind: "userLib", libId: "inks", id: fixture.brush.id }
        expect(resolveLibraryRef(ref)).not.toBeNull() // liveness: the library is really loaded
        return ref
    }

    function newBoard(): { handle: DocumentHandle; path: string } {
        const fs = getFS()
        const path = fs.join(root, "board.mage")
        const created = createDocument(path, "Board")
        if (!created.ok) throw new Error(created.error.message)
        return { handle: created.value, path }
    }

    const EMPTY: Graph = { nodes: [], connections: [] }

    function mountBoard(handle: DocumentHandle | null, extra: Partial<React.ComponentProps<typeof NodeGraphWithProviders>> = {}): () => InternalDragContextValue {
        let ctx: InternalDragContextValue | null = null
        function Probe() {
            ctx = useInternalDrag()
            return null
        }
        const board = (
            <InternalDragProvider>
                <Probe />
                <NodeGraphWithProviders initialGraph={EMPTY} {...extra} />
            </InternalDragProvider>
        )
        mountTestHarness(handle ? <DocumentProvider handle={handle}>{board}</DocumentProvider> : board)
        magerie.flushLayout()
        return () => ctx!
    }

    function dropBrushOnSlot(ctx: () => InternalDragContextValue, ref: AssetRef, index: number): void {
        ctx().startDrag({ kind: "brush", assetRef: ref }, 0, 0)
        flushAll()
        const rect = magerie.findElementByTestId(`action-bar-slot-${index}`)!.getScreenRect()
        ctx().notifyDrop(rect.x + rect.width / 2, rect.y + rect.height / 2)
        flushAll()
    }

    test("a dropped slot recalls from the saved doc after the library is gone", async () => {
        const ref = loadInkLibrary()
        const { handle, path } = newBoard()

        const ctx = mountBoard(handle)
        dropBrushOnSlot(ctx, ref, 2)

        const stored = getActionBarState().slots[2] as unknown as BrushSlot
        expect(stored.kind).toBe("brush")
        expect(stored.assetRef).toEqual(ref)
        const shape = stored.snapshot!.shape!
        expect(shape.startsWith("assets/")).toBe(true)
        expect(Array.from(new Uint8Array(handle.readAsset(shape.slice("assets/".length))!))).toEqual(SHAPE_BYTES)

        // Save the way the app does: the orphan sweep first. Nothing on the
        // board uses the shape, so only the slot keeps it alive.
        handle.gcOrphanAssets()
        expect(handle.save().ok).toBe(true)
        handle.close()

        // "Another machine": no User Library.
        setUserLibraryDirOverride(emptyDir)
        resetUserLibrarySingletons()
        getUserLibrarySingletons()
        expect(resolveLibraryRef(ref)).toBeNull()

        const reopened = openDocumentForEdit(path, getNodeRegistry())
        if (!reopened.ok) throw new Error(reopened.error.message)
        const handle2 = reopened.value
        const recalls: Array<{ ref: AssetRef; snapshot?: BrushSlotSnapshot }> = []
        mountBoard(handle2, { onRecallBrushAsset: (r, s) => recalls.push({ ref: r, snapshot: s }) })

        raiseActionBar()
        click("action-bar-slot-2")
        flushAll()
        expect(recalls.length).toBe(1)
        expect(recalls[0].ref).toEqual(ref)
        const snapshot = recalls[0].snapshot!
        expect(snapshot.label).toBe("Wet Ink")

        // What the App's recall resolves: the snapshot's params and a shape
        // file holding the library's bytes, with no library loaded.
        const cache = new Map<string, string>()
        const brush = resolveSlotBrush(ref, snapshot, t => (t.startsWith("assets/")
            ? extractBlobToTemp(t.slice("assets/".length), { handle: handle2, cache, subdir: "magerie-test-273", fileNameStrategy: id => id })
            : null))
        expect(brush).not.toBeNull()
        expect((brush!.params as unknown as { spacing: number }).spacing).toBe(0.07)
        const file = await getFS().readFileBuffer(brush!.shapePath!)
        expect(file.ok).toBe(true)
        if (file.ok) expect(Array.from(new Uint8Array(file.value))).toEqual(SHAPE_BYTES)
        handle2.close()
    })

    test("Cmd+# with a User Library brush active stores a snapshot too", () => {
        const ref = loadInkLibrary()
        const { handle } = newBoard()
        mountBoard(handle, { activeBrushPresetId: `userLib:inks|${(ref as { id: string }).id}` })

        magerie.injectKey("4", "Digit4", { modifiers: CMD })
        flushAll()

        const stored = getActionBarState().slots[3] as unknown as BrushSlot
        expect(stored.kind).toBe("brush")
        expect(stored.assetRef).toEqual(ref)
        expect(stored.snapshot!.shape!.startsWith("assets/")).toBe(true)
        expect(handle.hasAsset(stored.snapshot!.shape!.slice("assets/".length))).toBe(true)
        handle.close()
    })

    test("with no document handle the slot keeps the bare ref, as before", () => {
        const ref = loadInkLibrary()
        const ctx = mountBoard(null)
        dropBrushOnSlot(ctx, ref, 1)
        const stored = getActionBarState().slots[1] as unknown as BrushSlot
        expect(stored.assetRef).toEqual(ref)
        expect(stored.snapshot).toBeUndefined()
    })
    test("a tool slot bound after a stroke carries the brush too, and recalls it after the library is gone", () => {
        const ref = loadInkLibrary()
        const { handle, path } = newBoard()
        // A stroke is the newest step, and the Brush is in hand with the
        // library brush: Cmd+Alt+digit binds the tool.
        const log = new ActionLog()
        log.append({ id: "stroke-1", scope: "node:img", kind: "paint-stroke", label: "Paint stroke", timestamp: Date.now(), apply: () => {}, revert: () => {} })
        const inHand: ToolSlot = { kind: "tool", tool: "brush", label: "Brush", color: { r: 1, g: 0, b: 0 }, brush: { assetRef: ref } }
        mountBoard(handle, { actionLog: log, toolSlots: { capture: () => inHand, recall: () => {} } })
        magerie.injectKey("4", "Digit4", { modifiers: CMD | magerie.Modifier.Alt })
        flushAll()

        const stored = getActionBarState().slots[3] as unknown as ToolSlot
        expect(stored.kind).toBe("tool")
        expect(stored.brush!.assetRef).toEqual(ref)
        const shape = stored.brush!.snapshot!.shape!
        expect(Array.from(new Uint8Array(handle.readAsset(shape.slice("assets/".length))!))).toEqual(SHAPE_BYTES)
        handle.gcOrphanAssets()
        expect(handle.save().ok).toBe(true)
        handle.close()

        // "Another machine": no User Library.
        setUserLibraryDirOverride(emptyDir)
        resetUserLibrarySingletons()
        getUserLibrarySingletons()
        expect(resolveLibraryRef(ref)).toBeNull()
        const reopened = openDocumentForEdit(path, getNodeRegistry())
        if (!reopened.ok) throw new Error(reopened.error.message)
        const handle2 = reopened.value
        const recalls: ToolSlot[] = []
        mountBoard(handle2, { toolSlots: { capture: () => null, recall: slot => recalls.push(slot) } })
        raiseActionBar()
        click("action-bar-slot-3")
        flushAll()
        expect(recalls.length).toBe(1)
        const brush = recalls[0].brush!
        const cache = new Map<string, string>()
        const resolved = resolveSlotBrush(brush.assetRef!, brush.snapshot, t => (t.startsWith("assets/")
            ? extractBlobToTemp(t.slice("assets/".length), { handle: handle2, cache, subdir: "magerie-test-273", fileNameStrategy: id => id })
            : null))
        expect(resolved).not.toBeNull()
        expect((resolved!.params as unknown as { spacing: number }).spacing).toBe(0.07)
        handle2.close()
    })
})
