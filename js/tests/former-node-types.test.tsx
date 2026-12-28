// A node type folded into another (NodeDefinition.formerTypes): a board saved
// with the removed node opens with the survivor in its place, wired to the
// same inputs, drawing the same picture. Composite is the first: it was
// Multi-Blend at Normal 100%, its Base and Layer 1-3 being Multi-Blend's
// Layer 1-4. Material Light is the second: Material Preview with its light as
// sliders, in degrees. Material Preview stored radians under the same names
// before v2, so both a board saved before v2 and one saved after are pinned
// (a double conversion would be silent).
//
// Pinned here: the registry's rules for a former type; the document load path
// (wires in both saved forms, params, the warning); the package path (paste,
// drop, library) with a Subgraph interior; and the picture, against the
// kernel the Composite ran (gpu.applyComposite, still bound) on
// semi-transparent layers, where a wrong alpha rule would show. The counts and
// shown inputs of a folded Composite are pinned in growing-inputs-load.

import { describe, describeIf, test, expect } from "./framework"
import { migrateDocumentNodes } from "../src/document/mage-format"
import { importPackage } from "../src/document"
import type { MagerieDocument, NodePackage } from "../src/document"
import { getNodeRegistry, nodeRegistry, noiseNode, defineFilterKernel, ShaderOutputFormat } from "../src/nodes"
import type { NodeDefinition } from "../src/nodes"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext, NodeOutput } from "../src/pipeline"
import { createMockContext } from "./test-helpers"
import { toLocalPortId } from "../src/graph-model"
import { documentNodeToGraphNode } from "../src/node-graph"
import { renderLitPreview } from "../src/nodes/material/litPreview"
import type { Connection } from "../src/graph-model"

const registry = getNodeRegistry()

type DocNode = MagerieDocument["graph"]["nodes"][number]

function saved(id: string, type: string, params: Record<string, unknown> = {}): DocNode {
    return { id, type, x: 0, y: 0, label: id, inputs: [], outputs: [], params, paramsVersion: 1 } as unknown as DocNode
}

function doc(nodes: DocNode[], connections: Connection[]): MagerieDocument {
    return {
        schemaVersion: "2.11.0",
        meta: { name: "Old board", author: null, createdAt: "2026-11-01T00:00:00Z", modifiedAt: "2026-11-01T00:00:00Z" },
        graph: { nodes, connections },
        assets: [],
    } as unknown as MagerieDocument
}

const MULTI_BLEND_DEFAULTS = registry.get("multiBlend")!.getDefaultParams() as unknown as Record<string, unknown>

describe("former node types: the registry's rules", () => {
    const fake = (type: string, formerTypes: NodeDefinition["formerTypes"]) =>
        ({ ...noiseNode, type, displayName: type, formerTypes }) as unknown as NodeDefinition

    test("Composite is a former type of Multi-Blend, and no longer a type", () => {
        expect([registry.has("composite"), registry.formerType("composite")?.type, registry.formerType("multiBlend")]).toEqual([false, "multiBlend", undefined])
    })

    test("a former type that is registered, claimed twice, or registered after is refused", () => {
        const errors: string[] = []
        const attempt = (f: () => void) => { try { f() } catch (e) { errors.push((e as Error).message) } }
        try {
            attempt(() => nodeRegistry.register(fake("zzFoldA", { noise: { params: () => ({}) } }) as never))
            nodeRegistry.register(fake("zzFoldA", { zzGone: { params: () => ({}) } }) as never)
            attempt(() => nodeRegistry.register(fake("zzFoldB", { zzGone: { params: () => ({}) } }) as never))
            attempt(() => nodeRegistry.register(fake("zzGone", undefined) as never))
            expect(registry.formerType("zzGone")?.type as string).toBe("zzFoldA")
        } finally {
            for (const t of ["zzFoldA", "zzFoldB", "zzGone"]) nodeRegistry.unregister(t)
        }
        expect(errors).toEqual([
            'NodeRegistry: cannot register "zzFoldA" - former type "noise" is a registered type.',
            'NodeRegistry: cannot register "zzFoldB" - former type "zzGone" is folded into "zzFoldA" already.',
            'NodeRegistry: cannot register "zzGone" - it is a former type, folded into "zzFoldA".',
        ])
        // Unregistering the survivor drops its former types: nothing leaks.
        expect([registry.has("zzFoldA"), registry.formerType("zzGone")]).toEqual([false, undefined])
    })
})

describe("former node types: a saved document opens with the survivor", () => {
    test("a Composite loads as Multi-Blend at its defaults, both wire forms moved, with a warning", () => {
        const d = doc([saved("a", "noise"), saved("b", "noise"), saved("c", "noise"), saved("comp", "composite", { layerCount: 4 })], [
            // Node-prefixed, as the app saves it.
            { id: "w1", fromNodeId: "a", fromPortId: "a-out-image", toNodeId: "comp", toPortId: "comp-in-base" },
            { id: "w2", fromNodeId: "b", fromPortId: "b-out-image", toNodeId: "comp", toPortId: "comp-in-layer1" },
            // Bare, as a hand-written or older file may hold it.
            { id: "w3", fromNodeId: "c", fromPortId: "out-image", toNodeId: "comp", toPortId: "in-layer3" },
        ])
        const warnings = migrateDocumentNodes(d, registry)
        const comp = d.graph.nodes.find(n => n.id === "comp")!
        const params = comp.params as Record<string, unknown>
        expect([comp.type, comp.paramsVersion]).toEqual(["multiBlend", registry.get("multiBlend")!.paramsVersion ?? 1])
        // Every mode Normal, every opacity 100%: the Composite's picture.
        expect(Object.fromEntries(Object.keys(MULTI_BLEND_DEFAULTS).map(k => [k, params[k]]))).toEqual(MULTI_BLEND_DEFAULTS)
        // Its old count is not carried: the wires set it (Layer 4 wired, one spare).
        expect(params.layerCount).toBe(5)
        expect(d.graph.connections.map(c => c.toPortId)).toEqual(["comp-in-layer1", "comp-in-layer2", "in-layer4"])
        expect(warnings.filter(w => w.includes("folded"))).toEqual(['Loaded node "comp" (composite) as multiBlend: composite was folded into it'])
        // Loading it again changes nothing.
        const once = JSON.stringify(d.graph)
        migrateDocumentNodes(d, registry)
        expect(JSON.stringify(d.graph)).toBe(once)
    })

    test("a wire OUT of a folded node keeps its port", () => {
        const d = doc([saved("a", "noise"), saved("comp", "composite"), saved("blur", "blur")], [
            { id: "w1", fromNodeId: "a", fromPortId: "a-out-image", toNodeId: "comp", toPortId: "comp-in-base" },
            { id: "w2", fromNodeId: "comp", fromPortId: "comp-out-image", toNodeId: "blur", toPortId: "blur-in-image" },
        ])
        migrateDocumentNodes(d, registry)
        expect(d.graph.connections.map(c => `${c.fromPortId}>${c.toPortId}`)).toEqual(["a-out-image>comp-in-layer1", "comp-out-image>blur-in-image"])
    })
})

describe("former node types: a package (paste, drop, library) brings the survivor", () => {
    const node = (id: string, type: string, extra: Record<string, unknown> = {}) =>
        ({ id, type, label: id, x: 0, y: 0, params: {}, paramsVersion: 1, ...extra }) as unknown as NodePackage["nodes"][number]
    const wire = (from: string, to: string, port: string) => ({ id: `w-${from}-${port}`, fromNodeId: from, fromPortId: "out-image", toNodeId: to, toPortId: port })

    test("a top-level Composite and one inside a Subgraph land as Multi-Blends, wired as they were", () => {
        const pkg = {
            version: 1, kind: "fragment", label: "3 nodes", nodeCount: 3, assets: [],
            nodes: [
                node("a", "noise"),
                node("comp", "composite"),
                node("sg", "subgraph", {
                    subgraph: { nodes: [node("ia", "noise"), node("ic", "composite")], connections: [wire("ia", "ic", "in-layer2")] },
                }),
            ],
            connections: [wire("a", "comp", "in-base")],
        } as unknown as NodePackage
        const before = JSON.stringify(pkg)
        const got = importPackage(pkg)
        const comp = got.nodes.find(n => n.id === got.idMap.get("comp"))!
        const into = got.connections.find(c => c.toNodeId === comp.id)!
        expect([comp.type, toLocalPortId(comp.id, into.toPortId)]).toEqual(["multiBlend", "in-layer1"])
        const sg = got.nodes.find(n => n.id === got.idMap.get("sg"))! as unknown as { subgraph: { nodes: Array<{ id: string; type: string; params: Record<string, unknown> }>; connections: Connection[] } }
        const inner = sg.subgraph.nodes.find(n => n.type !== "noise")!
        const innerWire = sg.subgraph.connections.find(c => c.toNodeId === inner.id)!
        expect([inner.type, toLocalPortId(inner.id, innerWire.toPortId), inner.params.layerCount]).toEqual(["multiBlend", "in-layer3", 4])
        // The package itself is left as it came (a library entry is reused).
        expect(JSON.stringify(pkg)).toBe(before)
    })
})

// The picture: what the Composite drew, base first, each layer over the
// result with gpu.applyComposite (the kernel it ran), against the Multi-Blend
// a saved board now opens as, through the same wires.
describeIf(isGPUAvailable(), "former node types: a folded Composite draws the picture it drew", () => {
    const W = 8, H = 8
    const solid = (gpu: GPUContext, r: number, g: number, b: number, a: number): NodeOutput =>
        ({ type: "image", handle: { id: `solid-${r}${g}${b}${a}`, width: W, height: H, refCount: 1, textureId: gpu.createBlankTexture(W, H, r, g, b, a), isGPU: true } })
    const texOf = (o: NodeOutput) => ((o as Extract<NodeOutput, { type: "image" }>).handle as { textureId: string }).textureId

    function oldComposite(gpu: GPUContext, layers: NodeOutput[]): string {
        let current = texOf(layers[0])
        for (let i = 1; i < layers.length; i++) {
            const next = gpu.applyComposite(current, texOf(layers[i]))
            if (i > 1) gpu.releaseTexture(current)
            current = next
        }
        return current
    }

    async function loadedComposite(gpu: GPUContext, layers: NodeOutput[]): Promise<string> {
        const oldPorts = ["in-base", "in-layer1", "in-layer2", "in-layer3"]
        const d = doc([...layers.map((_, i) => saved(`s${i}`, "noise")), saved("comp", "composite")],
            layers.map((_, i) => ({ id: `w${i}`, fromNodeId: `s${i}`, fromPortId: `s${i}-out-image`, toNodeId: "comp", toPortId: `comp-${oldPorts[i]}` })))
        migrateDocumentNodes(d, registry)
        const comp = d.graph.nodes.find(n => n.id === "comp")!
        const def = registry.get(comp.type as "multiBlend")!
        const inputs: Record<string, NodeOutput> = {}
        for (const c of d.graph.connections) inputs[toLocalPortId("comp", c.toPortId)] = layers[Number(c.fromNodeId.slice(1))]
        const out = await def.execute(comp.params as never, createMockContext({ nodeId: "comp", gpu, getInput: (id: string) => inputs[id] ?? null }))
        return texOf(out[0].output)
    }

    function maxDiff(gpu: GPUContext, a: string, b: string): number {
        const ra = gpu.readbackTexture(a)!.data, rb = gpu.readbackTexture(b)!.data
        let max = ra.length === rb.length ? 0 : 255
        for (let i = 0; i < ra.length && i < rb.length; i++) max = Math.max(max, Math.abs(ra[i] - rb[i]))
        return max
    }

    const cases: Array<[string, Array<[number, number, number, number]>]> = [
        ["opaque base, two half-clear layers", [[1, 0, 0, 1], [0, 0, 1, 0.5], [0, 1, 0, 0.25]]],
        ["a see-through base under three layers", [[1, 0.5, 0, 0.3], [0, 0, 1, 0.5], [0.2, 1, 0.4, 0.6], [1, 1, 1, 0.15]]],
        ["a clear layer over a coloured one", [[0, 1, 0, 1], [1, 0, 0, 0]]],
    ]
    for (const [label, colours] of cases) {
        test(`${label}: within 1 of the old Composite on every channel`, async () => {
            const gpu = createGPUContext()!
            const layers = colours.map(([r, g, b, a]) => solid(gpu, r, g, b, a))
            const was = oldComposite(gpu, layers)
            const now = await loadedComposite(gpu, layers)
            expect(maxDiff(gpu, was, now)).toBeLessThanOrEqual(1)
            gpu.releaseTexture(was)
            gpu.releaseTexture(now)
            for (const l of layers) gpu.releaseTexture(texOf(l))
        })
    }

    // A fold proven only at 8-bit is half proven. Half-float layers with
    // values 8 bits cannot hold (a dark ramp step, a faint alpha).
    const COPY_TO = defineFilterKernel({ name: "formerTypesCopy", body: "WRITE_OUTPUT(READ_INPUT(gid));" })
    test("16F layers: the old Composite's float picture, kept float", async () => {
        const gpu = createGPUContext()!
        const half = (r: number, g: number, b: number, a: number): NodeOutput => {
            const src = gpu.createBlankTexture(W, H, r, g, b, a)
            const run = gpu.compileAndRunShader(COPY_TO.forPlatform(), src, W, H, 0, 0, 0, 0, [], [], ShaderOutputFormat.RGBA16F)
            gpu.releaseTexture(src)
            return { type: "image", handle: { id: `half-${r}${g}${b}${a}`, width: W, height: H, refCount: 1, textureId: run!.textureId, isGPU: true } }
        }
        const layers = [half(0.0021, 0.0043, 0.0011, 1), half(0.5, 0.0031, 0.9, 0.0027), half(0.0017, 0.6, 0.0009, 0.37)]
        // Liveness: the inputs really are half-float.
        expect(layers.map(l => gpu.getTextureFormat!(texOf(l)))).toEqual([1, 1, 1])
        const was = oldComposite(gpu, layers)
        const now = await loadedComposite(gpu, layers)
        expect([gpu.getTextureFormat!(was), gpu.getTextureFormat!(now)]).toEqual([1, 1])
        const fa = gpu.readbackTextureFloat!(was)!.data, fb = gpu.readbackTextureFloat!(now)!.data
        let max = fa.length === fb.length ? 0 : 1
        for (let i = 0; i < fa.length && i < fb.length; i++) max = Math.max(max, Math.abs(fa[i] - fb[i]))
        // Within half-float rounding, far below one 8-bit step (1/255).
        expect(max).toBeLessThan(0.001)
        gpu.releaseTexture(was)
        gpu.releaseTexture(now)
        for (const l of layers) gpu.releaseTexture(texOf(l))
    })
})

// Material Light into Material Preview

const RAD = Math.PI / 180
const texId = (h: unknown) => (h as { textureId: string }).textureId
const PREVIEW_VERSION = registry.get("materialPreview")!.paramsVersion

describe("former node types: Material Light opens as a Material Preview, and v1 Previews convert once", () => {
    test("Material Light is a former type of Material Preview, which is v2", () => {
        expect([registry.has("materialLight"), registry.formerType("materialLight")?.type, PREVIEW_VERSION]).toEqual([false, "materialPreview", 2])
    })

    test("a Material Light keeps its light in degrees, its wires (old port ids too), and its saved size", () => {
        const light = { ...saved("lit", "materialLight", { lightAngle: 125, lightElevation: 62, lightStrength: 1.75, ambient: 0.1 }), width: 220, height: 305 } as DocNode
        const d = doc([saved("mat", "material"), saved("num", "math"), light, saved("cut", "alphaMerge")], [
            { id: "w1", fromNodeId: "mat", fromPortId: "mat-out-material", toNodeId: "lit", toPortId: "lit-in-material" },
            // B7's old id, as a build before it saved the wire.
            { id: "w2", fromNodeId: "num", fromPortId: "num-out-result", toNodeId: "lit", toPortId: "lit-in-angle" },
            { id: "w3", fromNodeId: "lit", fromPortId: "lit-out-image", toNodeId: "cut", toPortId: "cut-in-rgb" },
        ])
        const warnings = migrateDocumentNodes(d, registry)
        const lit = d.graph.nodes.find(n => n.id === "lit")!
        expect([lit.type, lit.paramsVersion]).toEqual(["materialPreview", 2])
        // The same numbers: no radians conversion on a folded Light.
        const p = lit.params as Record<string, unknown>
        expect([p.lightAngle, p.lightElevation, p.lightStrength, p.ambient]).toEqual([125, 62, 1.75, 0.1])
        expect(d.graph.connections.map(c => `${c.fromPortId}>${c.toPortId}`)).toEqual([
            "mat-out-material>lit-in-material", "num-out-result>lit-in-param-lightAngle", "lit-out-image>cut-in-rgb",
        ])
        expect(warnings.filter(w => w.includes("folded"))).toEqual(['Loaded node "lit" (materialLight) as materialPreview: materialLight was folded into it'])
        expect(warnings.filter(w => w.includes("Migrated node \"lit\""))).toEqual([])
        // Its saved size: the Preview draws down to 192.
        const g = documentNodeToGraphNode(lit as never)
        expect([g.width, g.height]).toEqual([220, 305])
        const once = JSON.stringify(d.graph)
        migrateDocumentNodes(d, registry)
        expect(JSON.stringify(d.graph)).toBe(once)
    })

    test("a Material Preview saved BEFORE v2 (radians) converts to degrees and keeps its clamped edges", () => {
        const d = doc([saved("mp", "materialPreview", { lightAngle: Math.PI / 3, lightElevation: Math.PI / 6 })], [])
        const warnings = migrateDocumentNodes(d, registry)
        const mp = d.graph.nodes.find(n => n.id === "mp")!
        const p = mp.params as Record<string, unknown>
        expect(mp.paramsVersion).toBe(2)
        expect(p.lightAngle as number).toBeCloseTo(60, 9)
        expect(p.lightElevation as number).toBeCloseTo(30, 9)
        // It never wrapped; a v2 Preview's Auto would on a tiling material.
        expect([p.edges, p.lightStrength, p.ambient]).toEqual(["clamp", 1, 0.15])
        expect(warnings).toContain('Migrated node "mp" (materialPreview) params from v1 to v2')
        // A second load is v2 already: no second conversion.
        migrateDocumentNodes(d, registry)
        expect((mp.params as Record<string, number>).lightAngle).toBeCloseTo(60, 9)
    })

    test("a Material Preview saved AFTER v2 (degrees) loads as saved", () => {
        const mp = { ...saved("mp", "materialPreview", { lightAngle: 60, lightElevation: 30, lightStrength: 1, ambient: 0.15, edges: "auto" }), paramsVersion: 2 } as DocNode
        const d = doc([mp], [])
        const warnings = migrateDocumentNodes(d, registry)
        const p = d.graph.nodes[0].params as Record<string, unknown>
        expect([p.lightAngle, p.lightElevation, p.edges]).toEqual([60, 30, "auto"])
        expect(warnings.filter(w => w.includes("Migrated"))).toEqual([])
    })

    test("a package brings a Material Light as a Preview and a v1 Preview in degrees", () => {
        const node = (id: string, type: string, params: Record<string, unknown>) =>
            ({ id, type, label: id, x: 0, y: 0, params, paramsVersion: 1 }) as unknown as NodePackage["nodes"][number]
        const pkg = {
            version: 1, kind: "fragment", label: "2 nodes", nodeCount: 2, assets: [],
            nodes: [node("lit", "materialLight", { lightAngle: 120, ambient: 0.25 }), node("mp", "materialPreview", { lightAngle: Math.PI / 2, lightElevation: Math.PI / 4 })],
            connections: [],
        } as unknown as NodePackage
        const got = importPackage(pkg)
        const lit = got.nodes.find(n => n.id === got.idMap.get("lit"))!
        const mp = got.nodes.find(n => n.id === got.idMap.get("mp"))!
        const lp = lit.params as Record<string, number>, mpp = mp.params as Record<string, unknown>
        expect([lit.type, lp.lightAngle, lp.ambient]).toEqual(["materialPreview", 120, 0.25])
        expect([mp.type, Math.round(mpp.lightAngle as number), Math.round(mpp.lightElevation as number), mpp.edges]).toEqual(["materialPreview", 90, 45, "clamp"])
    })
})

// The picture: each old node's own renderLitPreview call (its light in the
// units it stored, its wrap rule), against the Material Preview the board
// opens as. A TILING material, where wrap and clamp differ at the edge, and a
// bumpy normal, so the light's direction shows.
describeIf(isGPUAvailable(), "former node types: a folded Material Light, and a v1 Material Preview, draw what they drew", () => {
    const N = 16
    function tilingMaterial(): Extract<NodeOutput, { type: "material" }> {
        const bytes = new Uint8Array(N * N * 4)
        for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
            const i = (y * N + x) * 4
            bytes[i] = 128 + Math.round(90 * Math.sin((x / N) * 2 * Math.PI))
            bytes[i + 1] = 128 + Math.round(90 * Math.cos((y / N) * 2 * Math.PI))
            bytes[i + 2] = 230
            bytes[i + 3] = 255
        }
        const gpu = magerie.gpu!
        const normal = gpu.createTextureFromRGBA(bytes, N, N) as unknown as string
        const albedo = gpu.createBlankTexture(N, N, 0.8, 0.6, 0.3, 1) as string
        const h = (id: string, textureId: string) => ({ id, width: N, height: N, refCount: 1, textureId, isGPU: true as const, tiles: true as const })
        return { type: "material", albedo: h("alb", albedo), normal: h("nrm", normal) }
    }
    const release = (gpu: GPUContext, m: Extract<NodeOutput, { type: "material" }>) => {
        gpu.releaseTexture(texId(m.albedo))
        gpu.releaseTexture(texId(m.normal!))
    }
    function maxDiff(gpu: GPUContext, a: string, b: string): number {
        const ra = gpu.readbackTexture(a)!.data, rb = gpu.readbackTexture(b)!.data
        let max = ra.length === rb.length ? 0 : 255
        for (let i = 0; i < ra.length && i < rb.length; i++) max = Math.max(max, Math.abs(ra[i] - rb[i]))
        return max
    }
    async function loaded(gpu: GPUContext, node: DocNode, m: NodeOutput): Promise<{ tex: string; tiles: boolean }> {
        const d = doc([node], [])
        migrateDocumentNodes(d, registry)
        const n = d.graph.nodes[0]
        const def = registry.get(n.type as "materialPreview")!
        const out = await def.execute({ ...(def.getDefaultParams() as object), ...(n.params as object) } as never,
            createMockContext({ nodeId: n.id, gpu, getInput: (id: string) => id === "in-material" ? m : null }))
        const o = out[0].output as Extract<NodeOutput, { type: "image" }>
        return { tex: texId(o.handle), tiles: o.handle.tiles === true }
    }

    test("Material Light: its degrees, its strength and ambient, its wrap, and its tiles flag", async () => {
        const gpu = createGPUContext()!
        const m = tilingMaterial()
        const was = renderLitPreview(gpu, m.albedo, m.normal, 125 * RAD, 62 * RAD, undefined, undefined, 1.75, 0.1, { wrap: true })
        if ("error" in was) throw new Error(was.error)
        const now = await loaded(gpu, saved("lit", "materialLight", { lightAngle: 125, lightElevation: 62, lightStrength: 1.75, ambient: 0.1 }), m)
        expect([maxDiff(gpu, was.textureId, now.tex), now.tiles]).toEqual([0, true])
        gpu.releaseTexture(was.textureId)
        gpu.releaseTexture(now.tex)
        release(gpu, m)
    })

    test("v1 Material Preview: its radians, the default strength and ambient, clamped, not tiling", async () => {
        const gpu = createGPUContext()!
        const m = tilingMaterial()
        const was = renderLitPreview(gpu, m.albedo, m.normal, 1.0, 0.5, undefined, undefined, undefined, undefined, {})
        if ("error" in was) throw new Error(was.error)
        const wrapped = renderLitPreview(gpu, m.albedo, m.normal, 1.0, 0.5, undefined, undefined, undefined, undefined, { wrap: true })
        if ("error" in wrapped) throw new Error(wrapped.error)
        // Liveness: on this material wrap and clamp really differ.
        expect(maxDiff(gpu, was.textureId, wrapped.textureId)).toBeGreaterThan(2)
        const now = await loaded(gpu, saved("mp", "materialPreview", { lightAngle: 1.0, lightElevation: 0.5 }), m)
        // Degrees round-trip through radians: within 1.
        expect(maxDiff(gpu, was.textureId, now.tex)).toBeLessThanOrEqual(1)
        expect(now.tiles).toBe(false)
        for (const t of [was.textureId, wrapped.textureId, now.tex]) gpu.releaseTexture(t)
        release(gpu, m)
    })
})
