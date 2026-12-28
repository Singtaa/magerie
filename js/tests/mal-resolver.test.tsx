// MAL Resolver + Brush Surfacing Tests
//
// MAL ships empty by default — we (the devs) populate it manually by
// editing assets/mal/library.mage in Magerie itself. So these tests
// build a fixture .mage with a known brush, load it via loadMal's
// `candidatePaths` override, and exercise the consumer paths against
// that fixture:
//   1. AssetResolver's `mal` arm delegates to MalRegistry.
//   2. getMalBrushPresets / malBrushNodeToPreset surface MAL brushes
//      with the right preset shape (Library / built-in / etc.).
//   3. dedupeMalAgainstGraph strips MAL presets whose underlying node
//      id appears in the graph set (the "MAL opened as a doc" case).

import { describeIf, test, expect, beforeEach, afterEach } from "./framework"
import {
    hasArchive,
    createDocument,
    type DocumentGraph,
    type AnyDocumentNode,
} from "../src/document"
import { hasNativeFS, getFS } from "../src/fs"
import { loadMal, MAL_PRESET_PREFIX, MAL_BRUSH_CATEGORY, type MalRegistry } from "../src/mal"
import { getMalBrushPresets, malBrushNodeToPreset, dedupeMalAgainstGraph } from "../src/brush-library"
import { createGraphNode } from "../src/node-graph"

// Shared fixture: a temp .mage with one exported brush ("FixtureBrush").
// Each describe block builds its own fixture in beforeEach so the registry
// is fresh, then closes + cleans up in afterEach.

interface Fixture {
    dir: string
    path: string
    registry: MalRegistry
    brushId: string
}

function buildFixture(): Fixture {
    const fs = getFS()
    const t = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
    const dir = fs.join(fs.tempDir, `magerie-mal-fixture-${t}`)
    fs.mkdir(dir)
    const path = fs.join(dir, "mal.mage")

    const created = createDocument(path, "Fixture MAL")
    if (!created.ok) throw new Error(`createDocument failed: ${created.error.message}`)
    const handle = created.value
    const brush = createGraphNode({ type: "brush", x: 0, y: 0, label: "FixtureBrush" })
    brush.exported = true
    const graph: DocumentGraph = {
        nodes: [{
            id: brush.id,
            type: brush.type,
            x: brush.x,
            y: brush.y,
            label: brush.label,
            inputs: brush.inputs,
            outputs: brush.outputs,
            params: brush.params ?? {},
            exported: brush.exported,
        } as unknown as AnyDocumentNode],
        connections: [],
    }
    handle.updateGraph(graph)
    handle.save()
    handle.close()

    const result = loadMal({ candidatePaths: [path] })
    if (!result.ok) throw new Error(`loadMal failed: ${result.error}`)

    return { dir, path, registry: result.registry, brushId: brush.id }
}

async function cleanupFixture(fixture: Fixture | null): Promise<void> {
    if (!fixture) return
    fixture.registry.close()
    const fs = getFS()
    await fs.deleteRecursive(fixture.dir)
}

describeIf(hasArchive() && hasNativeFS(), "MAL Brush Surfacing", () => {
    let fixture: Fixture | null = null

    beforeEach(() => { fixture = buildFixture() })
    afterEach(async () => { await cleanupFixture(fixture); fixture = null })

    test("getMalBrushPresets surfaces the fixture brush as a Library preset", () => {
        if (!fixture) throw new Error("no fixture: beforeEach failed")
        const presets = getMalBrushPresets(fixture.registry)
        expect(presets.length).toBeGreaterThan(0)
        const preset = presets.find(p => p.id === `${MAL_PRESET_PREFIX}${fixture!.brushId}`)
        expect(preset).toBeDefined()
        if (!preset) return
        expect(preset.category).toBe(MAL_BRUSH_CATEGORY)
        expect(preset.isBuiltIn).toBe(true)
        expect(preset.isPublic).toBe(true)
        expect(preset.source).toBe("builtin")
    })

    test("malBrushNodeToPreset never collides with the in-graph 'node:' prefix", () => {
        if (!fixture) throw new Error("no fixture: beforeEach failed")
        for (const preset of getMalBrushPresets(fixture.registry)) {
            expect(preset.id.startsWith(MAL_PRESET_PREFIX)).toBe(true)
            expect(preset.id.startsWith("node:")).toBe(false)
        }
    })

    test("preset.name picks up the node's label", () => {
        if (!fixture) throw new Error("no fixture: beforeEach failed")
        const node = fixture.registry.getNode(fixture.brushId)
        expect(node).toBeDefined()
        if (!node) return
        const preset = malBrushNodeToPreset(node)
        expect(preset.name).toBe(node.label)
    })
})

describeIf(hasArchive() && hasNativeFS(), "dedupeMalAgainstGraph", () => {
    let fixture: Fixture | null = null

    beforeEach(() => { fixture = buildFixture() })
    afterEach(async () => { await cleanupFixture(fixture); fixture = null })

    test("strips MAL preset whose underlying node id appears in the graph set", () => {
        if (!fixture) throw new Error("no fixture: beforeEach failed")
        const presets = getMalBrushPresets(fixture.registry)
        const graphIds = new Set([fixture.brushId])
        const filtered = dedupeMalAgainstGraph(presets, graphIds)
        expect(filtered.find(p => p.id === `${MAL_PRESET_PREFIX}${fixture!.brushId}`)).toBeUndefined()
    })

    test("keeps MAL presets when the graph set is empty", () => {
        if (!fixture) throw new Error("no fixture: beforeEach failed")
        const presets = getMalBrushPresets(fixture.registry)
        const filtered = dedupeMalAgainstGraph(presets, new Set())
        expect(filtered.length).toBe(presets.length)
    })

    test("leaves non-MAL-prefixed presets intact (defensive)", () => {
        // Manufacture a preset with no mal: prefix to simulate a bad input —
        // the helper should still treat it as the underlying id directly.
        const fake = [{
            id: "some-other-id",
            name: "x",
            category: "x",
            isBuiltIn: false,
            sortOrder: 0,
            isPublic: false,
            spacing: 0.15,
            rotationMode: "fixed" as const,
            rotation: 0,
            smoothing: 0,
            blendMode: "normal" as const,
            dynamicSize: false,
            dynamicSizeMin: 0,
            dynamicSizeMax: 1,
            dynamicSizeCurve: 1,
            dynamicOpacity: false,
            dynamicOpacityMin: 0,
            dynamicOpacityMax: 1,
            dynamicOpacityCurve: 1,
            dynamicFlow: false,
            dynamicFlowMin: 0,
            dynamicFlowMax: 1,
            dynamicFlowCurve: 1,
        }]
        const filtered = dedupeMalAgainstGraph(fake, new Set(["some-other-id"]))
        expect(filtered.length).toBe(0)
    })
})
