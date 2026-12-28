// Fixtures round-trip schema-drift guard.
//
// For each registered fixture builder: invoke the pure builder, write
// the resulting graph to a temp `.mage`, reopen it, and assert the
// graph survived intact. Catches schema breaks the moment they land:
// if a node type's params interface changes and the migration runner
// can't roll the fixture forward, this test fails.
//
// We assert structural fidelity (node count, connection count, every
// node ID + type, every connection's endpoints + port IDs) plus a
// hand-picked params spot-check per fixture so a silent param-drop
// regression also fires.

import { describeIf, test, expect, beforeEach, afterEach } from "./framework"
import { getFS, hasNativeFS } from "../src/fs"
import {
    createDocument,
    openDocument,
    hasArchive,
    type MagerieDocument,
} from "../src/document"
import { dirtTextureSpec } from "../src/fixtures/dirt-texture"
import { grassTextureSpec } from "../src/fixtures/grass-texture"
import { brickWallSpec } from "../src/fixtures/brick-wall"
import { cobblestonePathSpec } from "../src/fixtures/cobblestone-path"
import { marbleSpec } from "../src/fixtures/marble"
import { paintedMetalRivetsSpec } from "../src/fixtures/painted-metal-rivets"
import { glacialIceSpec } from "../src/fixtures/glacial-ice"
import { paintedImageStressSpec } from "../src/fixtures/painted-image-stress"
import { avatarFrameSpec } from "../src/fixtures/avatar-frame"
import { healthGlobeSpec } from "../src/fixtures/health-globe"
import { textStressSpec } from "../src/fixtures/text-stress"
import { fantasyButtonSpec } from "../src/fixtures/fantasy-button"
import { paintBrushTexturesSpec } from "../src/fixtures/paint-brush-textures"
import { steamShowcaseSpec } from "../src/fixtures/steam-showcase"
import { triangleTimelineSpec } from "../src/fixtures/triangle-timeline"
import { castSceneSpec } from "../src/fixtures/cast-scene"
import { weaponsBoardSpec } from "../src/fixtures/weapons-board"
import type { FixtureSpec } from "../src/fixtures/runner"

// painted-image-stress embeds its blobs in `embedAssets` (handle-only); the
// pure `build()` graph replayed here just carries the `assets/pis-*.png` refs,
// which is exactly the structural payload this drift guard checks.
const REGISTERED: FixtureSpec[] = [dirtTextureSpec, grassTextureSpec, brickWallSpec, cobblestonePathSpec, marbleSpec, paintedMetalRivetsSpec, glacialIceSpec, paintedImageStressSpec, avatarFrameSpec, healthGlobeSpec, textStressSpec, fantasyButtonSpec, paintBrushTexturesSpec, steamShowcaseSpec, triangleTimelineSpec, castSceneSpec, weaponsBoardSpec]

function roundTrip(spec: FixtureSpec, docPath: string, prebuilt?: ReturnType<FixtureSpec["build"]>): MagerieDocument {
    // Round-trip the ACTUAL built graph, not a fresh re-build: a fixture that scripts the
    // subgraph convert flow mints random wrapper/proxy/port ids per build (#436 v3
    // finding), so building twice and comparing ids is a false mismatch. Save->reload of
    // one graph is the real integrity test.
    const graph = prebuilt ?? spec.build()

    const created = createDocument(docPath, spec.name)
    expect(created.ok).toBe(true)
    if (!created.ok) throw new Error("createDocument failed")

    const handle = created.value
    handle.updateGraph(graph)
    const saved = handle.save()
    handle.close()
    expect(saved.ok).toBe(true)

    const reopened = openDocument(docPath)
    expect(reopened.ok).toBe(true)
    if (!reopened.ok) throw new Error("openDocument failed")
    return reopened.value.document
}

describeIf(hasArchive() && hasNativeFS(), "fixtures: round-trip", () => {
    let testDir: string

    beforeEach(() => {
        const fs = getFS()
        const stamp = `${Date.now()}-${Math.floor(Math.random() * 10000)}`
        testDir = fs.join(fs.tempDir, `magerie-fixtures-roundtrip-${stamp}`)
        fs.mkdir(testDir)
    })

    afterEach(async () => {
        const fs = getFS()
        if (testDir) await fs.deleteRecursive(testDir)
    })

    for (const spec of REGISTERED) {
        test(`${spec.name}: structural fidelity (node + connection counts, ids, types)`, () => {
            const fs = getFS()
            const docPath = fs.join(testDir, `${spec.name.replace(/\s+/g, "-").toLowerCase()}.mage`)

            const original = spec.build()
            const reopened = roundTrip(spec, docPath, original)

            expect(reopened.graph.nodes).toHaveLength(original.nodes.length)
            expect(reopened.graph.connections).toHaveLength(original.connections.length)

            const reopenedNodesById = new Map(reopened.graph.nodes.map(n => [n.id, n]))
            for (const orig of original.nodes) {
                const round = reopenedNodesById.get(orig.id)
                expect(round).toBeTruthy()
                expect(round!.type).toBe(orig.type)
                expect(round!.x).toBe(orig.x)
                expect(round!.y).toBe(orig.y)
                expect(round!.label).toBe(orig.label)
            }

            const reopenedConnsById = new Map(reopened.graph.connections.map(c => [c.id, c]))
            for (const orig of original.connections) {
                const round = reopenedConnsById.get(orig.id)
                expect(round).toBeTruthy()
                expect(round!.fromNodeId).toBe(orig.fromNodeId)
                expect(round!.fromPortId).toBe(orig.fromPortId)
                expect(round!.toNodeId).toBe(orig.toNodeId)
                expect(round!.toPortId).toBe(orig.toPortId)
            }
        })
    }

    // Fixture-specific param spot-check. Generic structural assertions
    // above catch most regressions; this one verifies that the params
    // we deliberately overrode round-trip — a useful canary because
    // params live in per-node-type interfaces that drift independently.
    test("dirt-texture: noise params survive (type=perlin, scale, octaves)", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "dirt-texture-params.mage")
        const reopened = roundTrip(dirtTextureSpec, docPath)

        const baseNoise = reopened.graph.nodes.find(n => n.label === "Base")
        expect(baseNoise).toBeTruthy()
        expect(baseNoise!.type).toBe("noise")
        const params = baseNoise!.params as Record<string, unknown>
        expect(params.type).toBe("perlin")
        expect(params.scale).toBe(8)
        expect(params.octaves).toBe(5)
        expect(params.seed).toBe(1)
    })

    test("dirt-texture: gradient ramp stops survive", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "dirt-texture-gradient.mage")
        const reopened = roundTrip(dirtTextureSpec, docPath)

        const ramp = reopened.graph.nodes.find(n => n.label === "Brown Ramp")
        expect(ramp).toBeTruthy()
        const params = ramp!.params as { colors?: Array<{ position: number; color: string }> }
        expect(params.colors).toBeTruthy()
        expect(params.colors).toHaveLength(4)
        expect(params.colors![0].color).toBe("#1a0e08")
        expect(params.colors![3].color).toBe("#a17048")
    })

    test("fantasy-button: the 7-stop gold ramp survives", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "fantasy-button-ramp.mage")
        const reopened = roundTrip(fantasyButtonSpec, docPath)

        const ramp = reopened.graph.nodes.find(n => n.label === "Gold Ramp")
        expect(ramp).toBeTruthy()
        const params = ramp!.params as { colors?: Array<{ position: number; color: string }> }
        // The multi-stop ramp is the whole point of driving albedo through
        // GradientMap rather than a style-prop gradient (2-stop only, #575).
        expect(params.colors).toHaveLength(7)
        expect(params.colors![0].color).toBe("#0b0906")
        expect(params.colors![6].color).toBe("#ffeeb0")
    })

    test("fantasy-button: the bevel pair keeps its dome-wider-than-band invariant", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "fantasy-button-bevel.mage")
        const reopened = roundTrip(fantasyButtonSpec, docPath)

        const frame = reopened.graph.nodes.find(n => n.label === "Frame Dome")
        const face = reopened.graph.nodes.find(n => n.label === "Face Dome")
        expect(frame).toBeTruthy()
        expect(face).toBeTruthy()
        const fp = frame!.params as Record<string, unknown>
        const cp = face!.params as Record<string, unknown>
        expect(fp.profile).toBe("rounded")
        // The outer dome must stay wider than the inner one, or the frame band
        // plateaus at h=1.0 and reads as a flat lip instead of a crest.
        expect(fp.distance as number).toBeGreaterThan(cp.distance as number)
    })

    test("fantasy-button: the material is driven by real maps, not scalar fallbacks", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "fantasy-button-maps.mage")
        const reopened = roundTrip(fantasyButtonSpec, docPath)

        const mat = reopened.graph.nodes.find(n => n.type === "material")
        expect(mat).toBeTruthy()
        const inbound = reopened.graph.connections.filter(c => c.toNodeId === mat!.id)
        const ports = inbound.map(c => c.toPortId.replace(`${mat!.id}-`, "")).sort()
        // Roughness + metallic are what make the gloss a material property
        // rather than a painted highlight; losing either silently flattens it.
        // AO + height arrived with the #586 channel expansion: AO deepens the
        // recessed tray, height rides the bundle for export.
        expect(ports).toEqual([
            "in-albedo", "in-ao", "in-height", "in-metallic", "in-normal", "in-roughness",
        ])
    })

    test("grass-texture: Blades noise is anisotropic (scaleY << scale)", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "grass-texture-blades.mage")
        const reopened = roundTrip(grassTextureSpec, docPath)

        const blades = reopened.graph.nodes.find(n => n.label === "Blades")
        expect(blades).toBeTruthy()
        expect(blades!.type).toBe("noise")
        const params = blades!.params as Record<string, unknown>
        expect(params.type).toBe("perlin")
        expect(params.scale).toBe(40)
        // scaleY << scale = tall narrow vertical features (blades). If a
        // future tweak accidentally equalises them, the texture degenerates
        // to isotropic FBM and this test fires.
        expect(params.scaleY).toBe(3)
        expect((params.scaleY as number) < (params.scale as number)).toBe(true)
    })

    test("grass-texture: green ramp endpoints survive", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "grass-texture-ramp.mage")
        const reopened = roundTrip(grassTextureSpec, docPath)

        const ramp = reopened.graph.nodes.find(n => n.label === "Green Ramp")
        expect(ramp).toBeTruthy()
        const params = ramp!.params as { colors?: Array<{ position: number; color: string }> }
        expect(params.colors).toBeTruthy()
        expect(params.colors).toHaveLength(4)
        expect(params.colors![0].color).toBe("#0a1505")
        expect(params.colors![3].color).toBe("#6e8f3a")
    })

    test("brick-wall: scatter is in grid layout (the whole point of the fixture)", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "brick-wall-scatter.mage")
        const reopened = roundTrip(brickWallSpec, docPath)

        const tile = reopened.graph.nodes.find(n => n.label === "Tile")
        expect(tile).toBeTruthy()
        expect(tile!.type).toBe("scatter")
        const params = tile!.params as Record<string, unknown>
        // If scatter loses layout="grid" through the round-trip, the
        // fixture silently regresses to random placement and stops
        // demonstrating Phase 2's signature feature. Pin it loud.
        expect(params.layout).toBe("grid")
        expect(params.gridX).toBe(4)
        expect(params.gridY).toBe(8)
        // No rotation: brick orientation should survive intact.
        expect(params.rotationRange).toBe(0)
    })

    test("brick-wall: Flood Fill chain is wired (scatter.out-id -> ffRandomGrayscale)", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "brick-wall-floodfill.mage")
        const reopened = roundTrip(brickWallSpec, docPath)

        const tile = reopened.graph.nodes.find(n => n.label === "Tile")
        const variation = reopened.graph.nodes.find(n => n.label === "Per-brick value")
        expect(tile).toBeTruthy()
        expect(variation).toBeTruthy()
        expect(variation!.type).toBe("floodFillToRandomGrayscale")

        // The connection scatter.out-id -> ffRandomGrayscale.in-image is
        // the load-bearing wire of the Phase 2 chain. If it drops in a
        // schema migration, the wall stops varying per brick.
        const expectedFrom = `${tile!.id}-out-id`
        const expectedTo = `${variation!.id}-in-image`
        const wire = reopened.graph.connections.find(
            c => c.fromPortId === expectedFrom && c.toPortId === expectedTo,
        )
        expect(wire).toBeTruthy()
    })

    test("brick-wall: brick ramp endpoints survive (mortar shadow -> warm highlight)", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "brick-wall-ramp.mage")
        const reopened = roundTrip(brickWallSpec, docPath)

        const ramp = reopened.graph.nodes.find(n => n.label === "Brick Ramp")
        expect(ramp).toBeTruthy()
        const params = ramp!.params as { colors?: Array<{ position: number; color: string }> }
        expect(params.colors).toBeTruthy()
        expect(params.colors).toHaveLength(5)
        expect(params.colors![0].color).toBe("#1a0d08")
        expect(params.colors![4].color).toBe("#c08158")
    })

    test("cobblestone-path: voronoi noise is in F2-F1 mode (the whole point of the fixture)", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "cobblestone-voronoi.mage")
        const reopened = roundTrip(cobblestonePathSpec, docPath)

        const stones = reopened.graph.nodes.find(n => n.label === "Stones")
        expect(stones).toBeTruthy()
        expect(stones!.type).toBe("noise")
        const params = stones!.params as Record<string, unknown>
        // F2-F1 is the signature Phase 2 piece this fixture demos; if
        // it silently drops back to F1 the stones get inverted and
        // the recipe stops reading as cobblestone.
        expect(params.type).toBe("voronoi")
        expect(params.voronoiMode).toBe("f2-f1")
    })

    test("cobblestone-path: Flood Fill chain is wired (mask -> FloodFill -> RandomColor)", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "cobblestone-floodfill.mage")
        const reopened = roundTrip(cobblestonePathSpec, docPath)

        const mask = reopened.graph.nodes.find(n => n.label === "Stone Mask")
        const ids = reopened.graph.nodes.find(n => n.label === "Stone IDs")
        const tint = reopened.graph.nodes.find(n => n.label === "Per-stone Tint")
        expect(mask).toBeTruthy()
        expect(ids).toBeTruthy()
        expect(tint).toBeTruthy()
        expect(ids!.type).toBe("floodFill")
        expect(tint!.type).toBe("floodFillToRandomColor")

        // The mask -> ids -> tint wires are the per-stone colour chain.
        const maskToIds = reopened.graph.connections.find(
            c => c.fromPortId === `${mask!.id}-out-image` && c.toPortId === `${ids!.id}-in-image`,
        )
        const idsToTint = reopened.graph.connections.find(
            c => c.fromPortId === `${ids!.id}-out-image` && c.toPortId === `${tint!.id}-in-image`,
        )
        expect(maskToIds).toBeTruthy()
        expect(idsToTint).toBeTruthy()
    })

    test("cobblestone-path: Bevel + NormalMap wired (mask -> Bevel -> NormalMap)", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "cobblestone-bevel.mage")
        const reopened = roundTrip(cobblestonePathSpec, docPath)

        const bevel = reopened.graph.nodes.find(n => n.label === "Stone Height")
        const normal = reopened.graph.nodes.find(n => n.label === "Surface")
        expect(bevel).toBeTruthy()
        expect(normal).toBeTruthy()
        expect(bevel!.type).toBe("bevel")
        expect(normal!.type).toBe("normalMap")

        const bevelToNormal = reopened.graph.connections.find(
            c => c.fromPortId === `${bevel!.id}-out-image` && c.toPortId === `${normal!.id}-in-image`,
        )
        expect(bevelToNormal).toBeTruthy()

        // Pin the bevel inset distance -- 25 px is the visual sweet
        // spot; a regression to a different value would visibly change
        // the stone dome profile.
        const params = bevel!.params as Record<string, unknown>
        expect(params.distance).toBe(25)
    })

    test("marble: MultiDirectionalWarp wired (the Phase 3 hero piece) with count=3", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "marble-mdw.mage")
        const reopened = roundTrip(marbleSpec, docPath)

        const swirl = reopened.graph.nodes.find(n => n.label === "Swirl")
        const bifurcate = reopened.graph.nodes.find(n => n.label === "Bifurcate")
        expect(swirl).toBeTruthy()
        expect(bifurcate).toBeTruthy()
        expect(swirl!.type).toBe("directionalWarp")
        expect(bifurcate!.type).toBe("multiDirectionalWarp")

        // Pin the bifurcation count -- 3 passes is the canonical
        // marble Y-branching tuning; any other value visibly
        // changes the vein topology.
        const params = bifurcate!.params as Record<string, unknown>
        expect(params.count).toBe(3)

        // Swirl -> Bifurcate wire is the load-bearing P3 chain.
        const wire = reopened.graph.connections.find(
            c => c.fromPortId === `${swirl!.id}-out-image` && c.toPortId === `${bifurcate!.id}-in-image`,
        )
        expect(wire).toBeTruthy()
    })

    test("marble: AutoLevels normalises between the warps and the threshold", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "marble-autolevels.mage")
        const reopened = roundTrip(marbleSpec, docPath)

        const normalize = reopened.graph.nodes.find(n => n.label === "Normalize")
        expect(normalize).toBeTruthy()
        expect(normalize!.type).toBe("autoLevels")
        const params = normalize!.params as Record<string, unknown>
        // Luminance mode preserves hue (which doesn't matter for
        // grayscale marble pre-ramp but the param itself is the
        // canonical setting for "stretch back the range without
        // shifting colour").
        expect(params.mode).toBe("luminance")
    })

    test("marble: gradient endpoints survive (dark vein -> warm highlight)", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "marble-ramp.mage")
        const reopened = roundTrip(marbleSpec, docPath)

        const ramp = reopened.graph.nodes.find(n => n.label === "Marble Ramp")
        expect(ramp).toBeTruthy()
        const params = ramp!.params as { colors?: Array<{ position: number; color: string }> }
        expect(params.colors).toBeTruthy()
        expect(params.colors).toHaveLength(4)
        expect(params.colors![0].color).toBe("#1a1612")
        expect(params.colors![3].color).toBe("#f4f0e8")
    })

    test("painted-metal-rivets: NormalCombine wired (base + detail at weight 0.4) -- the P3 hero piece", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "painted-metal-combine.mage")
        const reopened = roundTrip(paintedMetalRivetsSpec, docPath)

        const baseNormal = reopened.graph.nodes.find(n => n.label === "Rivet Normal")
        const detailNormal = reopened.graph.nodes.find(n => n.label === "Grain Normal")
        const combine = reopened.graph.nodes.find(n => n.label === "Combined Normal")
        expect(baseNormal).toBeTruthy()
        expect(detailNormal).toBeTruthy()
        expect(combine).toBeTruthy()
        expect(combine!.type).toBe("normalCombine")

        // Pin the weight -- 0.4 is the chosen "detail visible but
        // not dominant" tuning; visual regression sentinel.
        const params = combine!.params as Record<string, unknown>
        expect(params.weight).toBe(0.4)

        // The two-input wiring is the load-bearing P3 chain.
        const baseToCombine = reopened.graph.connections.find(
            c => c.fromPortId === `${baseNormal!.id}-out-image` && c.toPortId === `${combine!.id}-in-a`,
        )
        const detailToCombine = reopened.graph.connections.find(
            c => c.fromPortId === `${detailNormal!.id}-out-image` && c.toPortId === `${combine!.id}-in-b`,
        )
        expect(baseToCombine).toBeTruthy()
        expect(detailToCombine).toBeTruthy()
    })

    test("painted-metal-rivets: rivet stamp is a disc + scatter in grid layout", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "painted-metal-grid.mage")
        const reopened = roundTrip(paintedMetalRivetsSpec, docPath)

        const rivet = reopened.graph.nodes.find(n => n.label === "Rivet")
        const tile = reopened.graph.nodes.find(n => n.label === "Rivet Grid")
        expect(rivet).toBeTruthy()
        expect(tile).toBeTruthy()
        expect(rivet!.type).toBe("sdfShape")
        expect(tile!.type).toBe("scatter")

        // The Phase 2 scatter grid + Phase 2 sdfShape disc are the
        // structural foundation; the recipe inverts if either drops.
        const rivetParams = rivet!.params as Record<string, unknown>
        expect(rivetParams.shape).toBe("circle")
        const tileParams = tile!.params as Record<string, unknown>
        expect(tileParams.layout).toBe("grid")
        expect(tileParams.gridX).toBe(6)
        expect(tileParams.gridY).toBe(4)
    })

    test("painted-metal-rivets: panel ramp endpoints survive (steel blue -> metallic)", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "painted-metal-ramp.mage")
        const reopened = roundTrip(paintedMetalRivetsSpec, docPath)

        const ramp = reopened.graph.nodes.find(n => n.label === "Panel Ramp")
        expect(ramp).toBeTruthy()
        const params = ramp!.params as { colors?: Array<{ position: number; color: string }> }
        expect(params.colors).toBeTruthy()
        expect(params.colors).toHaveLength(4)
        expect(params.colors![0].color).toBe("#1e3855")
        expect(params.colors![3].color).toBe("#b8c4d0")
    })

    test("glacial-ice: NonUniformBlur wired with separate radius map (the P3 hero piece)", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "glacial-ice-nub.mage")
        const reopened = roundTrip(glacialIceSpec, docPath)

        const cracks = reopened.graph.nodes.find(n => n.label === "Cracks")
        const radius = reopened.graph.nodes.find(n => n.label === "Softness Map")
        const nub = reopened.graph.nodes.find(n => n.label === "Mixed-age Cracks")
        expect(cracks).toBeTruthy()
        expect(radius).toBeTruthy()
        expect(nub).toBeTruthy()
        expect(nub!.type).toBe("nonUniformBlur")

        // Pin the maxRadius -- 10 px is the visual sweet spot;
        // higher saturates cracks, lower loses the variable-softness
        // effect.
        const params = nub!.params as Record<string, unknown>
        expect(params.maxRadius).toBe(10)

        // Two distinct input wires are the load-bearing P3 chain.
        const cracksToNub = reopened.graph.connections.find(
            c => c.fromPortId === `${cracks!.id}-out-image` && c.toPortId === `${nub!.id}-in-image`,
        )
        const radiusToNub = reopened.graph.connections.find(
            c => c.fromPortId === `${radius!.id}-out-image` && c.toPortId === `${nub!.id}-in-map`,
        )
        expect(cracksToNub).toBeTruthy()
        expect(radiusToNub).toBeTruthy()
    })

    test("glacial-ice: source voronoi is in F2-F1 mode (the crack pattern this recipe depends on)", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "glacial-ice-voronoi.mage")
        const reopened = roundTrip(glacialIceSpec, docPath)

        const cracks = reopened.graph.nodes.find(n => n.label === "Cracks")
        expect(cracks).toBeTruthy()
        const params = cracks!.params as Record<string, unknown>
        expect(params.type).toBe("voronoi")
        expect(params.voronoiMode).toBe("f2-f1")
    })

    test("glacial-ice: ice ramp endpoints survive (deep teal crack -> highlight)", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "glacial-ice-ramp.mage")
        const reopened = roundTrip(glacialIceSpec, docPath)

        const ramp = reopened.graph.nodes.find(n => n.label === "Ice Ramp")
        expect(ramp).toBeTruthy()
        const params = ramp!.params as { colors?: Array<{ position: number; color: string }> }
        expect(params.colors).toBeTruthy()
        expect(params.colors).toHaveLength(4)
        expect(params.colors![0].color).toBe("#0a2030")
        expect(params.colors![3].color).toBe("#e8f0f4")
    })

    test("painted-image-stress: 12 Image nodes carry distinct 2048² asset refs", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "painted-image-stress-params.mage")
        const reopened = roundTrip(paintedImageStressSpec, docPath)

        const images = reopened.graph.nodes.filter(n => n.type === "image")
        expect(images).toHaveLength(12)
        const refs = new Set<string>()
        for (const node of images) {
            const params = node.params as { assetRef?: string; canvasWidth?: number; canvasHeight?: number }
            expect(params.assetRef?.startsWith("assets/pis-")).toBe(true)
            expect(params.canvasWidth).toBe(2048)
            expect(params.canvasHeight).toBe(2048)
            refs.add(params.assetRef!)
        }
        // Distinct refs are the whole point — same ref would coalesce to one decode.
        expect(refs.size).toBe(12)
    })

    test("text-stress: 30 distinct nodes chained head-to-tail (the W1 measurement board)", () => {
        const fs = getFS()
        const docPath = fs.join(testDir, "text-stress-params.mage")
        const reopened = roundTrip(textStressSpec, docPath)

        // The board size IS the measurement premise (#561 W1 quotes "~30 nodes").
        // If a node type is renamed away the builder would silently shrink, and
        // every recorded number would stop being comparable.
        expect(reopened.graph.nodes).toHaveLength(30)
        const types = new Set(reopened.graph.nodes.map(n => n.type))
        expect(types.size).toBe(30)
        // Head-to-tail chain: every node type used here has >= 1 image port each
        // way, so no link should have been skipped.
        expect(reopened.graph.connections).toHaveLength(29)
    })

    test("triangle-timeline: six Frames, their members and the loose spine with its arrowhead", () => {
        const fs = getFS()
        const reopened = roundTrip(triangleTimelineSpec, fs.join(testDir, "triangle-timeline-params.mage"))
        // The glide's stops: five cards and the diagram.
        expect(reopened.graph.nodes.filter(n => n.type === "vectorFrame")).toHaveLength(6)
        const paths = reopened.graph.annotations?.paths ?? []
        const spine = paths.find(p => p.id === "spine")
        expect(spine?.frameId).toBeUndefined()
        expect(spine?.style.endMarker).toBe("arrow")
        // Every card keeps its year, title and line.
        expect((reopened.graph.annotations?.texts ?? []).filter(t => t.id.endsWith("-year"))).toHaveLength(5)
    })
})
