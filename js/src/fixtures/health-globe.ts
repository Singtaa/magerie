// A Diablo-style health globe from shipped nodes: a glossy glass dome over
// glowing red liquid whose level is ONE number, in a gold frame with embossed
// rivets, cut to its silhouette with a drop shadow. A transparent, export-ready
// game-UI asset.

import { FixtureBuilder } from "./helpers"
import type { FixtureSpec } from "./runner"
import type { DocumentGraph } from "../document"
import { createGraphNode, convertSelectionToSubgraph } from "../node-graph"
import type { Graph, GraphNode } from "../graph-model"
import { retargetPortId } from "../graph-model"

const DIM = 1024

// The flat globe grouped into named subgraphs by scripting the convert flow
// (FixtureBuilder can't express subgraph nodes). Finish must be LAST: it wraps
// the compositing nodes that read the other three wrappers' outputs. Exported
// so the dogfood test shares it.
export const SUBGRAPH_GROUPS: Record<string, string[]> = {
    Liquid: ["Health", "Level", "Fill Box", "Liquid Mask", "Wave", "Wavy Surface", "Red Liquid", "Glow Blur", "Glowing Liquid"],
    Frame: ["Frame Ring", "Frame Bevel", "Frame Gold", "Rust Scratches", "Rusted Gold", "Frame Base Normal", "Rivet",
        "Rivet Ring", "Rivet Bevel", "Rivet Normal", "Emboss Rivets", "Rivet Gold", "Gold + Rivets", "Frame Metal", "Frame Lit", "Frame Cut"],
    "Glass Dome": ["Globe Disc", "Dome Bevel", "Glass Tint", "Glass", "Glass Lit", "Glint"],
    Finish: ["Glass Over Liquid", "With Glint", "Shine Large", "Shine Large Blur", "Shine Small", "Shine Small Blur",
        "Shine 1", "Shine 2", "Globe Clip", "Globe Cut", "Glass Depth", "Globe + Frame"],
}

// Overrides the convert flow's centroid placement so the board reads left to
// right: sources, Finish, output.
const TOP_LEVEL_POS: Record<string, { x: number; y: number }> = {
    "sg-glass-dome": { x: 100, y: 120 },
    "sg-liquid":     { x: 560, y: 120 },
    "sg-frame":      { x: 100, y: 560 },
    "sg-finish":     { x: 1020, y: 340 },
}
const OUTPUT_LABEL = "Health Globe"
const OUTPUT_POS = { x: 1480, y: 340 }

/** FixtureBuilder prefixes ports `${nodeId}-${port}` like createGraphNode, so
 *  the flat DocumentGraph maps to a runtime Graph 1:1 and back. */
export function buildHealthGlobeNested(): DocumentGraph {
    const flat = buildHealthGlobe()
    let g: Graph = {
        nodes: flat.nodes.map(n => createGraphNode({ type: n.type, x: n.x, y: n.y, label: n.label, id: n.id, params: n.params as never })),
        connections: flat.connections.map(c => ({ ...c })),
    }
    // The convert flow mints RANDOM wrapper ids, and the fixtures round-trip
    // builds twice and compares ids: rename each wrapper to a stable id.
    // And label it: the convert flow leaves the generic "Subgraph".
    const renameWrapper = (graph: Graph, oldId: string, newId: string, newLabel: string): Graph => ({
        nodes: graph.nodes.map(n => n.id !== oldId ? n : {
            ...n, id: newId, label: newLabel,
            inputs: n.inputs.map(p => ({ ...p, id: retargetPortId(p.id, oldId, newId) })),
            outputs: n.outputs.map(p => ({ ...p, id: retargetPortId(p.id, oldId, newId) })),
        }),
        connections: graph.connections.map(c => ({
            ...c,
            fromNodeId: c.fromNodeId === oldId ? newId : c.fromNodeId,
            toNodeId: c.toNodeId === oldId ? newId : c.toNodeId,
            fromPortId: retargetPortId(c.fromPortId, oldId, newId),
            toPortId: retargetPortId(c.toPortId, oldId, newId),
        })),
    })
    for (const [name, labels] of Object.entries(SUBGRAPH_GROUPS)) {
        const byLabel = new Map(g.nodes.map(n => [n.label, n.id]))
        const ids = new Set<string>()
        for (const l of labels) { const id = byLabel.get(l); if (id) ids.add(id) }
        const res = convertSelectionToSubgraph(g, ids)
        if (res) g = renameWrapper(res.graph, res.wrapperId, "sg-" + name.replace(/\s+/g, "-").toLowerCase(), name)
    }
    const nodes = g.nodes.map((n: GraphNode) => {
        const pos = TOP_LEVEL_POS[n.id] ?? (n.label === OUTPUT_LABEL ? OUTPUT_POS : null)
        const dn: Record<string, unknown> = {
            id: n.id, type: n.type, x: pos?.x ?? n.x, y: pos?.y ?? n.y, label: n.label, params: n.params,
        }
        if (n.subgraph) dn.subgraph = n.subgraph
        return dn
    })
    // Boundary connection ids are random too; the connection ORDER is
    // deterministic.
    const connections = g.connections.map((c, i) => ({ ...c, id: `hg-c-${i}` }))
    return { nodes: nodes as unknown as DocumentGraph["nodes"], connections }
}

export function buildHealthGlobe(): DocumentGraph {
    const g = new FixtureBuilder()

    const globe = g.addNode({
        type: "sdfShape", x: 100, y: 700, label: "Globe Disc",
        params: {
            shape: "circle", size: 0.6, rotation: 0, offsetX: 0, offsetY: 0,
            fillColor: "#ffffff", edgeColor: "#ffffff", backgroundColor: "#000000",
            transparentBackground: false, edgeBand: 0, width: DIM, height: DIM,
        },
    })
    // A sphere profile over the whole disc radius (~153 px): analytic height and
    // normal, so no Sobel apex pinwheel.
    const domeBevel = g.addNode({
        type: "bevel", x: 460, y: 620, label: "Dome Bevel",
        params: { distance: 150, threshold: 0.5, normalIntensity: 3.5 / 150, smoothing: 0, profile: "rounded" },
    })
    const glassTint = g.addNode({
        type: "solidColor", x: 460, y: 820, label: "Glass Tint",
        params: { color: "#20293a", width: DIM, height: DIM },
    })
    const glassMat = g.addNode({
        type: "material", x: 900, y: 700, label: "Glass", params: { metallic: 0, roughness: 0.1 },
    })
    const glassLit = g.addNode({
        type: "materialPreview", x: 1260, y: 700, width: 220, height: 220, label: "Glass Lit",
        params: { lightAngle: 125, lightElevation: 62, lightStrength: 1.75, ambient: 0.1 },
    })

    const health = g.addNode({
        type: "math", x: 100, y: 1180, label: "Health", params: { operation: "add", a: 0.6, b: 0 },
    })
    // health [0, 1] -> box offset [0.65, 0.35]: the box top sweeps the globe
    // band [359, 665], so the filled fraction equals health (measured).
    const levelRemap = g.addNode({
        type: "remap", x: 460, y: 1180, label: "Level",
        params: { inputMin: 0, inputMax: 1, outputMin: 0.65, outputMax: 0.35, clamp: true },
    })
    const liquidBox = g.addNode({
        type: "sdfShape", x: 820, y: 1180, label: "Fill Box",
        params: {
            shape: "box", size: 2.0, rotation: 0, offsetX: 0, offsetY: 0, shapeWidth: 1.0, shapeHeight: 1.0,
            fillColor: "#ffffff", edgeColor: "#ffffff", backgroundColor: "#000000",
            transparentBackground: false, edgeBand: 0, width: DIM, height: DIM,
        },
    })
    const liquidClip = g.addNode({
        type: "blend", x: 1180, y: 1180, label: "Liquid Mask", params: { mode: "multiply", opacity: 1 },
    })
    const waveNoise = g.addNode({
        type: "noise", x: 820, y: 1400, label: "Wave",
        params: { type: "perlin", scale: 6, scaleY: 22, seed: 7, octaves: 2, persistence: 0.5 },
    })
    const liquidWavy = g.addNode({
        type: "warp", x: 1540, y: 1260, label: "Wavy Surface", params: { strength: 18 },
    })
    const liquidRed = g.addNode({
        type: "gradientMap", x: 1900, y: 1180, label: "Red Liquid",
        params: {
            colors: [
                { position: 0.0, color: "#120001" },
                { position: 0.5, color: "#7a060c" },
                { position: 0.85, color: "#d81419" },
                { position: 1.0, color: "#f42a2a" },
            ],
        },
    })
    const glowBlur = g.addNode({
        type: "blur", x: 2260, y: 1320, label: "Glow Blur", params: { radius: 28, quality: "high" },
    })
    const liquidGlow = g.addNode({
        type: "blend", x: 2620, y: 1180, label: "Glowing Liquid", params: { mode: "screen", opacity: 0.7 },
    })

    const glassOverLiquid = g.addNode({
        type: "blend", x: 2980, y: 900, label: "Glass Over Liquid", params: { mode: "screen", opacity: 0.36 },
    })
    const glint = g.addNode({
        type: "curvature", x: 900, y: 500, label: "Glint", params: { mode: "convex", intensity: 2.0 },
    })
    const withGlint = g.addNode({
        type: "blend", x: 3340, y: 900, label: "With Glint", params: { mode: "screen", opacity: 0.6 },
    })
    // A large soft shine and a small bright one on the upper dome: the
    // stylized-orb highlight.
    const shineLarge = g.addNode({
        type: "sdfShape", x: 2980, y: 1180, label: "Shine Large",
        params: {
            shape: "ellipse", size: 0.55, shapeWidth: 0.6, shapeHeight: 0.3, rotation: -0.4,
            offsetX: -0.12, offsetY: -0.14, fillColor: "#ffffff", edgeColor: "#ffffff",
            backgroundColor: "#00000000", transparentBackground: true, edgeBand: 0, width: DIM, height: DIM,
        },
    })
    const shineLargeBlur = g.addNode({
        type: "blur", x: 3340, y: 1180, label: "Shine Large Blur", params: { radius: 42, quality: "high" },
    })
    const shineSmall = g.addNode({
        type: "sdfShape", x: 2980, y: 1360, label: "Shine Small",
        params: {
            shape: "circle", size: 0.1, rotation: 0, offsetX: -0.04, offsetY: -0.22,
            fillColor: "#ffffff", edgeColor: "#ffffff", backgroundColor: "#00000000",
            transparentBackground: true, edgeBand: 0, width: DIM, height: DIM,
        },
    })
    const shineSmallBlur = g.addNode({
        type: "blur", x: 3340, y: 1360, label: "Shine Small Blur", params: { radius: 10, quality: "high" },
    })
    const shine1 = g.addNode({
        type: "blend", x: 3700, y: 1180, label: "Shine 1", params: { mode: "screen", opacity: 0.5 },
    })
    const shine2 = g.addNode({
        type: "blend", x: 4060, y: 1180, label: "Shine 2", params: { mode: "screen", opacity: 0.85 },
    })
    const globeClip = g.addNode({
        type: "blend", x: 4420, y: 900, label: "Globe Clip", params: { mode: "multiply", opacity: 1 },
    })
    const globeCut = g.addNode({
        type: "alphaMerge", x: 4060, y: 900, label: "Globe Cut", params: { alphaChannel: "luma" },
    })
    const innerShadow = g.addNode({
        type: "innerShadow", x: 4420, y: 900, label: "Glass Depth",
        params: { offsetX: 0, offsetY: 0, blur: 60, color: "#04070d", opacity: 0.85, choke: 0.15, shadowOnly: false },
    })

    const frameRing = g.addNode({
        type: "sdfShape", x: 100, y: 100, label: "Frame Ring",
        params: {
            shape: "ring", angle: 360, thickness: 0.17, size: 0.72, rotation: 0,
            offsetX: 0, offsetY: 0, fillColor: "#ffffff", edgeColor: "#ffffff",
            backgroundColor: "#000000", transparentBackground: false, edgeBand: 0, width: DIM, height: DIM,
        },
    })
    const frameBevel = g.addNode({
        type: "bevel", x: 460, y: 100, label: "Frame Bevel",
        params: { distance: 26, threshold: 0.5, normalIntensity: 6 / 26, smoothing: 0 },
    })
    // Rusted, mottled gold (a rustier ramp plus coarse scratches overlaid);
    // per-document taste.
    const frameGold = g.addNode({
        type: "gradientMap", x: 820, y: 100, label: "Frame Gold",
        params: {
            colors: [
                { position: 0.0, color: "#f6e39a" },
                { position: 0.35, color: "#d9af3c" },
                { position: 0.7, color: "#9a6f22" },
                { position: 1.0, color: "#5c3f14" },
            ],
        },
    })
    const frameScratch = g.addNode({
        type: "noise", x: 820, y: 300, label: "Rust Scratches",
        params: { type: "perlin", scale: 90, scaleY: 90, seed: 13, octaves: 3, persistence: 0.5 },
    })
    const frameScratched = g.addNode({
        type: "blend", x: 1180, y: 240, label: "Rusted Gold", params: { mode: "overlay", opacity: 0.15 },
    })
    // Rivet normals are FOLDED onto the ring's normal: embossed, not glowing.
    const rivet = g.addNode({
        type: "sdfShape", x: 100, y: 340, label: "Rivet",
        params: {
            shape: "circle", size: 0.6, rotation: 0, offsetX: 0, offsetY: 0,
            fillColor: "#ffffff", edgeColor: "#ffffff", backgroundColor: "#00000000",
            transparentBackground: true, edgeBand: 0, width: 40, height: 40,
        },
    })
    const rivetRing = g.addNode({
        type: "splatterCircular", x: 460, y: 340, label: "Rivet Ring",
        params: {
            count: 16, radius: 0.38, stampScale: 1.6, blendMode: "max", stampAlpha: "auto",
            rotationMode: "follow-tangent", seed: 5, bgColor: "#00000000", width: DIM, height: DIM,
        },
    })
    const rivetBevel = g.addNode({
        type: "bevel", x: 820, y: 340, label: "Rivet Bevel",
        params: { distance: 10, threshold: 0.5, normalIntensity: 0.8, smoothing: 0, profile: "rounded" },
    })
    const rivetNormal = g.addNode({
        type: "normalMap", x: 1180, y: 420, label: "Rivet Normal", params: { strength: 2.5, flipY: false, smoothRadius: 2 },
    })
    const frameNormalMap = g.addNode({
        type: "normalMap", x: 1180, y: 100, label: "Frame Base Normal", params: { strength: 1.5, flipY: false, smoothRadius: 3 },
    })
    const rivetsCombined = g.addNode({
        type: "normalCombine", x: 1540, y: 200, label: "Emboss Rivets", params: { weight: 0.7 },
    })
    // alphaFromInput keys it to the rivets: no canvas flood, no Alpha Merge.
    const rivetGold = g.addNode({
        type: "gradientMap", x: 1180, y: 620, label: "Rivet Gold",
        params: {
            alphaFromInput: "luma",
            colors: [
                { position: 0.0, color: "#8a6a24" },
                { position: 0.6, color: "#e8c352" },
                { position: 1.0, color: "#fff2c0" },
            ],
        },
    })
    const goldWithRivets = g.addNode({
        type: "blend", x: 1540, y: 500, label: "Gold + Rivets", params: { mode: "normal", opacity: 0.9 },
    })
    const frameMat = g.addNode({
        type: "material", x: 1900, y: 300, label: "Frame Metal", params: { metallic: 1, roughness: 0.26 },
    })
    const frameLit = g.addNode({
        type: "materialPreview", x: 2260, y: 300, width: 220, height: 220, label: "Frame Lit",
        params: { lightAngle: 120, lightElevation: 40, lightStrength: 1.1, ambient: 0.14 },
    })
    const frameCut = g.addNode({
        type: "alphaMerge", x: 2620, y: 300, label: "Frame Cut", params: { alphaChannel: "luma" },
    })

    const frameOverGlobe = g.addNode({
        type: "blend", x: 4780, y: 600, label: "Globe + Frame", params: { mode: "normal", opacity: 1 },
    })
    const shadow = g.addNode({
        type: "dropShadow", x: 5140, y: 600, label: "Health Globe",
        params: { offsetX: 8, offsetY: 12, blur: 16, color: "#000000", opacity: 0.55, shadowOnly: false },
    })

    g.connect(globe, "out-distance", domeBevel, "in-distance")
    g.connect(glassTint, "out-image", glassMat, "in-albedo")
    g.connect(domeBevel, "out-normal", glassMat, "in-normal")
    g.connect(glassMat, "out-material", glassLit, "in-material")

    g.connect(health, "out-result", levelRemap, "in-param-value")
    g.connect(levelRemap, "out-result", liquidBox, "in-param-offsetY")
    g.connect(liquidBox, "out-image", liquidClip, "in-a")
    g.connect(globe, "out-image", liquidClip, "in-b")
    g.connect(liquidClip, "out-image", liquidWavy, "in-image")
    g.connect(waveNoise, "out-image", liquidWavy, "in-displacement")
    g.connect(liquidWavy, "out-image", liquidRed, "in-image")
    g.connect(liquidRed, "out-image", glowBlur, "in-image")
    g.connect(liquidRed, "out-image", liquidGlow, "in-a")
    g.connect(glowBlur, "out-image", liquidGlow, "in-b")

    g.connect(liquidGlow, "out-image", glassOverLiquid, "in-a")
    g.connect(glassLit, "out-image", glassOverLiquid, "in-b")
    g.connect(domeBevel, "out-image", glint, "in-image")
    g.connect(glassOverLiquid, "out-image", withGlint, "in-a")
    g.connect(glint, "out-image", withGlint, "in-b")
    g.connect(shineLarge, "out-image", shineLargeBlur, "in-image")
    g.connect(shineSmall, "out-image", shineSmallBlur, "in-image")
    g.connect(withGlint, "out-image", shine1, "in-a")
    g.connect(shineLargeBlur, "out-image", shine1, "in-b")
    g.connect(shine1, "out-image", shine2, "in-a")
    g.connect(shineSmallBlur, "out-image", shine2, "in-b")
    g.connect(shine2, "out-image", globeClip, "in-a")
    g.connect(globe, "out-image", globeClip, "in-b")
    g.connect(globeClip, "out-image", globeCut, "in-rgb")
    g.connect(globe, "out-image", globeCut, "in-alpha")
    g.connect(globeCut, "out-image", innerShadow, "in-image")

    g.connect(frameRing, "out-distance", frameBevel, "in-distance")
    g.connect(frameBevel, "out-image", frameGold, "in-image")
    g.connect(frameBevel, "out-image", frameNormalMap, "in-image")
    g.connect(rivet, "out-image", rivetRing, "in-image")
    g.connect(rivetRing, "out-image", rivetBevel, "in-image")
    g.connect(rivetBevel, "out-image", rivetNormal, "in-image")
    g.connect(rivetBevel, "out-image", rivetGold, "in-image")
    g.connect(frameNormalMap, "out-image", rivetsCombined, "in-a")
    g.connect(rivetNormal, "out-image", rivetsCombined, "in-b")
    g.connect(frameGold, "out-image", frameScratched, "in-a")
    g.connect(frameScratch, "out-image", frameScratched, "in-b")
    g.connect(frameScratched, "out-image", goldWithRivets, "in-a")
    g.connect(rivetGold, "out-image", goldWithRivets, "in-b")
    g.connect(goldWithRivets, "out-image", frameMat, "in-albedo")
    g.connect(rivetsCombined, "out-image", frameMat, "in-normal")
    g.connect(frameMat, "out-material", frameLit, "in-material")
    g.connect(frameLit, "out-image", frameCut, "in-rgb")
    g.connect(frameRing, "out-image", frameCut, "in-alpha")

    g.connect(innerShadow, "out-image", frameOverGlobe, "in-a")
    g.connect(frameCut, "out-image", frameOverGlobe, "in-b")
    g.connect(frameOverGlobe, "out-image", shadow, "in-image")

    return g.build()
}

export const healthGlobeSpec: FixtureSpec = {
    name: "Health Globe",
    description: "The #436 dogfood (v2): a Diablo-style glossy glass health globe over glowing red liquid whose level is one number, in a burnished-gold frame with embossed rivets. Rounded-bevel dome, one-node Inner Shadow, alphaFromInput rivet gold. Cut to silhouette, drop-shadowed, export-ready. Shipped nodes only.",
    outputPath: "fixtures/health-globe.mage",
    build: buildHealthGlobeNested,
}
