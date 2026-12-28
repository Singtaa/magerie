// The Steam store-page board: one real-looking project holding every scene of
// the 10-shot list, as regions on one board so each capture is a viewport move.
// Shot coordinates, order and per-shot prep: fixtures/steam-showcase-shots.md.
// The painting is real brush dabs through the live StrokeCoordinator with the
// shipped MAL brushes, not a procedural fill.
//
// Regions (world units, top-left origins):
//
//   (0, 0)        Painting + pipeline    shots 1, 2, 3, 5, 10
//   (2500, -80)   Festival Poster frame  shots 1, 6
//   (3700, 0)     On-device AI           shot 9
//   (0, 1500)     Stained glass          shot 4 (feeds the Glass Loop clip)
//   (2800, 1500)  Video + flipbook       shots 7, 8
//
// Action Bar digits 1..9, 0 recall and frame each shot's node group (twice to
// zoom to fit).
//
// What the fixture cannot embed: the video clips (Video Proxy references
// files by path, never bytes: js/src/video/README.md) and the two in-app bakes
// (Glass Loop's and the Flipbook's Render) that turn images into Timeline
// clips. The shots doc covers both, and swapping a dropped animated GIF in for
// the scripted ball.

import { FixtureBuilder } from "./helpers"
import type { FixtureSpec } from "./runner"
import type { DocumentGraph, DocumentHandle } from "../document"
import type { NodeType } from "../node-types"
import type { Layer } from "../node-types"
import type { VectorAnchor, VectorPath, FrameImageElement } from "../graph-model"
import type { TimelineTrack } from "../video"
import type { ActionBarSlot } from "../action-bar"
import { HeadlessPainter, type PaintLayerSpec } from "./headlessPainter"
import { sunsetBalloonLayers, balloonStudyLayers, bouncingBallFrames, BOUNCING_BALL_FRAMES } from "./steam-showcase-art"

const HERO_W = 1536, HERO_H = 1024
const STUDY = 1024
const BALL = 768
const FLIPBOOK_FPS = 8
const GLASS = 1024

/** Where the capture machine keeps the two clips. Absolute so the Video
 *  Proxy nodes resolve on open with no relink step. */
const CLIP_DIR_REL = "Movies/Magerie Steam"
const CLIP_A = "balloon-clip.mp4"
const CLIP_B = "festival-clip.mp4"
const CLIP_SECONDS = 5           // placed on the cut
const CLIP_SOURCE_SECONDS = 8    // minimum length of a supplied clip (see shots doc)

/** Stable clip identities. The bake hooks REUSE a preset sourceGuid
 *  (`params.sourceGuid || generateGuid()`), so clips placed here resolve
 *  the moment Render is pressed on the Glass Loop and Flipbook nodes. */
const GUID_CLIP_A = "steam-showcase-balloon-clip"
const GUID_CLIP_B = "steam-showcase-festival-clip"
const GUID_GLASS = "steam-showcase-glass-loop"
const GUID_BALL = "steam-showcase-bouncing-ball"

function layer(id: string, name: string): Layer {
    return { id, name, visible: true, opacity: 1, blendMode: "normal", locked: false, alphaLock: false, clippingMask: false }
}

function homeDir(): string {
    const fs = typeof magerie !== "undefined" ? magerie.fs : undefined
    return fs?.homeDir ?? "~"
}

// World space: the Frame's on-board rect is its extent.
const K = 0.5522847498
function anchor(x: number, y: number, inDx = 0, inDy = 0, outDx = 0, outDy = 0): VectorAnchor {
    return { x, y, inDx, inDy, outDx, outDy }
}
function circlePath(id: string, cx: number, cy: number, r: number, style: VectorPath["style"], frameId: string, order: number): VectorPath {
    const k = K * r
    return {
        id, closed: true, style, frameId, order,
        anchors: [
            anchor(cx + r, cy, 0, -k, 0, k),
            anchor(cx, cy + r, k, 0, -k, 0),
            anchor(cx - r, cy, 0, k, 0, -k),
            anchor(cx, cy - r, -k, 0, k, 0),
        ],
    }
}
function polyPath(id: string, pts: Array<[number, number]>, closed: boolean, style: VectorPath["style"], frameId: string, order: number): VectorPath {
    return { id, closed, style, frameId, order, anchors: pts.map(([x, y]) => anchor(x, y)) }
}
function roundedRectPath(id: string, x: number, y: number, w: number, h: number, r: number, style: VectorPath["style"], frameId: string, order: number): VectorPath {
    const k = K * r
    return {
        id, closed: true, style, frameId, order,
        anchors: [
            anchor(x + r, y, -k, 0, 0, 0), anchor(x + w - r, y, 0, 0, k, 0),
            anchor(x + w, y + r, 0, -k, 0, 0), anchor(x + w, y + h - r, 0, 0, 0, k),
            anchor(x + w - r, y + h, k, 0, 0, 0), anchor(x + r, y + h, 0, 0, -k, 0),
            anchor(x, y + h - r, 0, k, 0, 0), anchor(x, y + r, 0, 0, 0, -k),
        ],
    }
}

// Deterministic (n0NN-<type>): the embed step and the shots doc use them.
export interface SteamShowcaseIds {
    hero: string
    study: string
    flipbook: string
    frame: string
    groups: Record<string, string[]>
}

/** Build the graph. Pure (no GPU, no handle): the round-trip guard replays it. */
export function buildSteamShowcase(): DocumentGraph & { ids: SteamShowcaseIds } {
    const g = new FixtureBuilder()
    const clipDir = `${homeDir()}/${CLIP_DIR_REL}`

    const hero = g.addNode({
        type: "image", x: 0, y: 0, width: 720, height: 520, label: "Sunset Balloon",
        params: {
            assetRef: "", canvasWidth: HERO_W, canvasHeight: HERO_H,
            layers: [layer("layer-sky", "Sky"), layer("layer-hills", "Hills"), layer("layer-balloon", "Balloon"), layer("layer-light", "Light")],
            activeLayerId: "layer-balloon",
        },
    })
    const grade = g.addNode({
        type: "hslAdjust", x: 860, y: 40, label: "Golden Hour Grade",
        params: { hue: 8, saturation: 0.22, lightness: 0.02 },
    })
    const bloomBlur = g.addNode({ type: "blur", x: 860, y: 420, label: "Bloom Blur", params: { radius: 42 } })
    const bloom = g.addNode({ type: "blend", x: 1200, y: 220, label: "Bloom", params: { mode: "screen", opacity: 0.45 } })
    const paper = g.addNode({
        type: "noise", x: 1200, y: 580, label: "Paper",
        params: { type: "perlin", scale: 70, scaleY: 70, octaves: 3, persistence: 0.55, seed: 41, width: HERO_W, height: HERO_H },
    })
    const grain = g.addNode({ type: "blend", x: 1540, y: 320, label: "Paper Grain", params: { mode: "softLight", opacity: 0.35 } })
    const posterExport = g.addNode({ type: "export", x: 1880, y: 320, label: "Poster PNG", params: { format: "png", quality: 100 } })
    g.connect(hero, "out-image", grade, "in-image")
    g.connect(hero, "out-image", bloomBlur, "in-image")
    g.connect(grade, "out-image", bloom, "in-a")
    g.connect(bloomBlur, "out-image", bloom, "in-b")
    g.connect(bloom, "out-image", grain, "in-a")
    g.connect(paper, "out-image", grain, "in-b")
    g.connect(grain, "out-image", posterExport, "in-image")

    const FX = 2500, FY = -80, FW = 900, FH = 1180
    const frame = g.addNode({
        type: "vectorFrame", x: FX, y: FY, width: FW, height: FH, label: "Festival Poster",
        params: { width: FW, height: FH, backgroundColor: "#fbf6ec", clipContents: true, sizeMode: "fixed", pixelRatio: 2 },
    })

    const study = g.addNode({
        type: "image", x: 3700, y: 0, width: 400, height: 420, label: "Balloon Study",
        params: {
            assetRef: "", canvasWidth: STUDY, canvasHeight: STUDY,
            layers: [layer("layer-paper", "Paper"), layer("layer-balloon", "Balloon")],
            activeLayerId: "layer-balloon",
        },
    })
    const cutout = g.addNode({ type: "addon:u2net-bgremove" as unknown as NodeType, x: 4200, y: 60, label: "Remove Background" })
    const backdrop = g.addNode({
        type: "gradient", x: 4200, y: 420, label: "Sky Backdrop",
        params: {
            type: "linear", angle: 270,
            colors: [{ position: 0, color: "#ffd98a" }, { position: 0.5, color: "#f07a3a" }, { position: 1, color: "#6b2d6e" }],
            width: STUDY, height: STUDY,
        },
    })
    const overSky = g.addNode({ type: "blend", x: 4560, y: 220, label: "Balloon Over Sky", params: { mode: "normal", opacity: 1 } })
    const shadow = g.addNode({ type: "dropShadow", x: 4900, y: 220, label: "Soft Shadow" })
    g.connect(study, "out-image", cutout, "in-image")
    g.connect(backdrop, "out-image", overSky, "in-a")
    g.connect(cutout, "out-image", overSky, "in-b")
    g.connect(overSky, "out-image", shadow, "in-image")

    const cells = g.addNode({
        type: "noise", x: 0, y: 1500, label: "Cells",
        params: { type: "voronoi", voronoiMode: "f2-f1", scale: 7, scaleY: 7, octaves: 1, persistence: 0.5, seed: 5, width: GLASS, height: GLASS },
    })
    const leadMask = g.addNode({ type: "histogramScan", x: 340, y: 1500, label: "Lead Mask", params: { position: 0.14, contrast: 1 } })
    const paneIds = g.addNode({ type: "floodFill", x: 680, y: 1500, label: "Pane IDs", params: { threshold: 0.5, seed: 11, connectivity: "8" } })
    const paneShades = g.addNode({ type: "floodFillToRandomGrayscale", x: 1020, y: 1500, label: "Pane Shades", params: { seed: 23 } })
    const amber = g.addNode({
        type: "gradientMap", x: 1360, y: 1500, label: "Amber Glass",
        params: {
            colors: [
                { position: 0, color: "#7a1b2e" }, { position: 0.22, color: "#d9452b" }, { position: 0.45, color: "#f6a11c" },
                { position: 0.62, color: "#ffe9a3" }, { position: 0.8, color: "#2f7f8f" }, { position: 1, color: "#1c3a6b" },
            ],
            alphaFromInput: "off",
        },
    })
    const leading = g.addNode({ type: "blend", x: 1700, y: 1500, label: "Leading", params: { mode: "multiply", opacity: 1 } })
    const glowBlur = g.addNode({ type: "blur", x: 1700, y: 1860, label: "Glow Blur", params: { radius: 28 } })
    const litGlass = g.addNode({ type: "blend", x: 2040, y: 1620, label: "Lit Glass", params: { mode: "screen", opacity: 0.35 } })
    const glassLoop = g.addNode({
        type: "videoRender", x: 2380, y: 1620, label: "Glass Loop",
        params: { durationSec: 3, fps: 30, sourceGuid: GUID_GLASS },
    })
    g.connect(cells, "out-image", leadMask, "in-image")
    g.connect(leadMask, "out-image", paneIds, "in-image")
    g.connect(paneIds, "out-image", paneShades, "in-image")
    g.connect(paneShades, "out-image", amber, "in-image")
    g.connect(amber, "out-image", leading, "in-a")
    g.connect(leadMask, "out-image", leading, "in-b")
    g.connect(leading, "out-image", glowBlur, "in-image")
    g.connect(leading, "out-image", litGlass, "in-a")
    g.connect(glowBlur, "out-image", litGlass, "in-b")
    g.connect(litGlass, "out-image", glassLoop, "in-image")

    const clipA = g.addNode({
        type: "videoProxy", x: 2800, y: 1500, width: 320, height: 180, label: "Balloon Clip",
        params: { sourcePath: `${clipDir}/${CLIP_A}`, sourceGuid: GUID_CLIP_A, duration: CLIP_SOURCE_SECONDS, fps: 30, width: 1920, height: 1080, hasAudio: true, codec: "h264" },
    })
    const clipB = g.addNode({
        type: "videoProxy", x: 2800, y: 1740, width: 320, height: 180, label: "Festival Clip",
        params: { sourcePath: `${clipDir}/${CLIP_B}`, sourceGuid: GUID_CLIP_B, duration: CLIP_SOURCE_SECONDS, fps: 30, width: 1920, height: 1080, hasAudio: true, codec: "h264" },
    })
    const flipbook = g.addNode({
        type: "flipbook", x: 2800, y: 2000, width: 480, height: 620, label: "Bouncing Ball",
        params: {
            fps: FLIPBOOK_FPS, width: BALL, height: BALL,
            onionEnabled: true, onionBefore: 2, onionAfter: 1, onionOpacity: 0.35,
            activeFrame: 3, sourceGuid: GUID_BALL,
            frames: Array.from({ length: BOUNCING_BALL_FRAMES }, (_, i) => ({ id: `frame-${String(i + 1).padStart(3, "0")}`, hold: 1 })),
        },
    })
    const tracks: TimelineTrack[] = [
        { clips: [
            { id: "clip-balloon", sourceGuid: GUID_CLIP_A, timelineStart: 0, duration: CLIP_SECONDS, sourceIn: 0, speed: 1, fadeInSec: 0.5 },
            { id: "clip-festival", sourceGuid: GUID_CLIP_B, timelineStart: CLIP_SECONDS, duration: CLIP_SECONDS, sourceIn: 0, speed: 1 },
            { id: "clip-glass", sourceGuid: GUID_GLASS, timelineStart: CLIP_SECONDS * 2, duration: 3, sourceIn: 0, speed: 1 },
            { id: "clip-ball", sourceGuid: GUID_BALL, timelineStart: CLIP_SECONDS * 2 + 3, duration: BOUNCING_BALL_FRAMES / FLIPBOOK_FPS, sourceIn: 0, speed: 1, fadeOutSec: 0.3 },
        ] },
        { clips: [] },
        { clips: [] },
    ]
    const timeline = g.addNode({
        type: "videoTimeline", x: 3300, y: 1560, width: 640, height: 320, label: "Festival Cut",
        params: { tracks, width: 1920, height: 1080, fps: 30, showClipLabels: true },
    })
    const monitor = g.addNode({ type: "videoMonitor", x: 4060, y: 1500, width: 480, height: 270, label: "Preview", params: { loop: true } })
    const exporter = g.addNode({ type: "videoExporter", x: 4060, y: 1860, label: "Deliver MP4", params: { container: "mp4", codec: "h264", quality: "high" } })
    g.connect(clipA, "out-video", timeline, "in-video-1")
    g.connect(clipB, "out-video", timeline, "in-video-2")
    g.connect(glassLoop, "out-video", timeline, "in-video-3")
    g.connect(flipbook, "out-video", timeline, "in-video-4")
    g.connect(timeline, "out-video", monitor, "in-video")
    g.connect(monitor, "out-video", exporter, "in-video")

    // One node-sourced raster member: the pipeline's Paper Grain output, so
    // painting the canvas updates the poster.
    const fid = frame.id
    const style = (fill: string, stroke = "none", strokeWidth = 0): VectorPath["style"] => ({ fill, stroke, strokeWidth, strokeJoin: "round", strokeCap: "round" })
    const paths: VectorPath[] = []
    const images: FrameImageElement[] = []
    let order = 0
    paths.push(roundedRectPath("poster-sky", FX + 60, FY + 60, FW - 120, FH - 120, 28, style("#2b1e5a"), fid, order++))
    const stars: Array<[number, number, number]> = [[150, 640, 12], [260, 590, 8], [470, 620, 10], [820, 600, 9], [760, 700, 7]]
    stars.forEach(([sx, sy, r], i) => {
        paths.push(polyPath(`poster-star-${i}`, [[FX + sx, FY + sy - r], [FX + sx + r * 0.3, FY + sy - r * 0.3], [FX + sx + r, FY + sy], [FX + sx + r * 0.3, FY + sy + r * 0.3], [FX + sx, FY + sy + r], [FX + sx - r * 0.3, FY + sy + r * 0.3], [FX + sx - r, FY + sy], [FX + sx - r * 0.3, FY + sy - r * 0.3]], true, style("#ffe9a3"), fid, order++))
    })
    images.push({ id: "poster-art", frameId: fid, x: FX + 90, y: FY + 90, width: FW - 180, height: (FW - 180) / 1.5, source: { kind: "node", nodeId: grain.id }, order: order++ })
    const sunX = FX + FW / 2 + 120, sunY = FY + 800
    for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2
        paths.push(polyPath(`poster-ray-${i}`, [
            [sunX + Math.cos(a) * 178, sunY + Math.sin(a) * 178], [sunX + Math.cos(a) * 238, sunY + Math.sin(a) * 238],
        ], false, style("none", "#ffd36b", 10), fid, order++))
    }
    paths.push(circlePath("poster-sun", sunX, sunY, 150, style("#ffc457", "#f07a3a", 8), fid, order++))
    paths.push(roundedRectPath("poster-cloud-a", FX + 120, FY + 610, 260, 44, 22, style("#f7a8bd"), fid, order++))
    paths.push(roundedRectPath("poster-cloud-b", FX + 520, FY + 660, 200, 36, 18, style("#ffd1c2"), fid, order++))
    paths.push({
        id: "poster-hill-back", closed: true, style: style("#5b3f86", "#2b1e5a", 4), frameId: fid, order: order++,
        anchors: [
            anchor(FX + 60, FY + 1120), anchor(FX + 60, FY + 960, 0, 0, 120, -70), anchor(FX + 380, FY + 900, -110, 0, 110, 0),
            anchor(FX + 700, FY + 980, -120, -60, 60, 30), anchor(FX + FW - 60, FY + 940, -60, 0, 0, 0), anchor(FX + FW - 60, FY + 1120),
        ],
    })
    paths.push({
        id: "poster-hill-front", closed: true, style: style("#8f3f6a", "#2b1e5a", 4), frameId: fid, order: order++,
        anchors: [
            anchor(FX + 60, FY + 1120), anchor(FX + 60, FY + 1040, 0, 0, 140, -50), anchor(FX + 460, FY + 1010, -140, 0, 140, 0),
            anchor(FX + FW - 60, FY + 1080, -120, -40, 0, 0), anchor(FX + FW - 60, FY + 1120),
        ],
    })
    const bx = FX + 300, byy = FY + 720
    paths.push({
        id: "poster-balloon", closed: true, style: style("#e0392f", "#fff2cf", 5), frameId: fid, order: order++,
        anchors: [
            anchor(bx, byy - 88, -44, 0, 44, 0), anchor(bx + 66, byy - 10, 0, -40, 0, 34),
            anchor(bx + 14, byy + 76, 20, -10, -8, 4), anchor(bx - 14, byy + 76, 8, 4, -20, -10),
            anchor(bx - 66, byy - 10, 0, 34, 0, -40),
        ],
    })
    paths.push(polyPath("poster-balloon-stripe", [[bx, byy - 88], [bx, byy + 76]], false, style("none", "#f9d94b", 8), fid, order++))
    paths.push(polyPath("poster-basket", [[bx - 18, byy + 108], [bx + 18, byy + 108], [bx + 14, byy + 132], [bx - 14, byy + 132]], true, style("#7a4a22", "#3a2416", 3), fid, order++))
    paths.push(polyPath("poster-rope-l", [[bx - 12, byy + 78], [bx - 16, byy + 108]], false, style("none", "#3a2416", 2.5), fid, order++))
    paths.push(polyPath("poster-rope-r", [[bx + 12, byy + 78], [bx + 16, byy + 108]], false, style("none", "#3a2416", 2.5), fid, order++))
    paths.push(roundedRectPath("poster-border", FX + 30, FY + 30, FW - 60, FH - 60, 36, style("none", "#ffe9a3", 6), fid, order++))
    ;(frame.params as { memberOrder?: string[] }).memberOrder = [...paths.map(p => ({ id: p.id, order: p.order! })), ...images.map(i => ({ id: i.id, order: i.order! }))]
        .sort((a, b) => a.order - b.order).map(m => m.id)

    const graph = g.build()
    graph.annotations = { strokes: [], paths, images }

    const ids: SteamShowcaseIds = {
        hero: hero.id, study: study.id, flipbook: flipbook.id, frame: frame.id,
        groups: {
            "1 hero": [hero, grade, bloomBlur, bloom, paper, grain, posterExport, frame].map(n => n.id),
            "2 painting": [hero.id],
            "3 pipeline": [hero, grade, bloomBlur, bloom, paper, grain, posterExport].map(n => n.id),
            "4 procedural": [cells, leadMask, paneIds, paneShades, amber, leading, glowBlur, litGlass].map(n => n.id),
            "5 slider": [grade, bloom, grain, posterExport].map(n => n.id),
            "6 frame": [frame.id],
            "7 video": [clipA, clipB, glassLoop, flipbook, timeline, monitor, exporter].map(n => n.id),
            "8 flipbook": [flipbook.id],
            "9 ai": [study, cutout, backdrop, overSky, shadow].map(n => n.id),
            "0 workspace": graph.nodes.map(n => n.id),
        },
    }
    return { ...graph, ids }
}

/** The Action Bar: one node-group slot per shot, keys 1..9 then 0. */
function actionBarSlots(ids: SteamShowcaseIds): (ActionBarSlot | null)[] {
    const keys = ["1 hero", "2 painting", "3 pipeline", "4 procedural", "5 slider", "6 frame", "7 video", "8 flipbook", "9 ai", "0 workspace"]
    return keys.map(k => ({ kind: "nodeGroup", nodeIds: ids.groups[k], connectionIds: [], strokeIds: [] }))
}

export const steamShowcaseSpec: FixtureSpec = {
    name: "Balloon Festival",
    description: "Steam store-page showcase: one board with a hand-painted illustration + pipeline, a poster Frame, a from-nothing stained glass, an on-device Remove Background cutout, a Timeline cut and a pencil Flipbook (#555).",
    outputPath: "fixtures/steam-showcase.mage",

    build(): DocumentGraph {
        const { ids: _ids, ...graph } = buildSteamShowcase()
        return graph
    },

    embedAssets(handle: DocumentHandle): void {
        const { ids } = buildSteamShowcase()
        const painter = new HeadlessPainter()

        for (const l of painter.paintLayers(HERO_W, HERO_H, sunsetBalloonLayers(HERO_W, HERO_H))) {
            handle.writeAsset(`canvas-${ids.hero}-${l.id}.png`, "canvasData", l.png)
        }
        for (const l of painter.paintLayers(STUDY, STUDY, balloonStudyLayers(STUDY, STUDY))) {
            handle.writeAsset(`canvas-${ids.study}-${l.id}.png`, "canvasData", l.png)
        }
        const frames = bouncingBallFrames(BALL, BALL)
        const specs: PaintLayerSpec[] = frames.map((strokes, i) => ({ id: `layer-frame-${i + 1}`, name: `Frame ${i + 1}`, strokes }))
        const painted = painter.paintLayers(BALL, BALL, specs)
        painted.forEach((l, i) => {
            handle.writeAsset(`flipbook-${ids.flipbook}-frame-${String(i + 1).padStart(3, "0")}.png`, "canvasData", l.png)
        })

        handle.updateWorkspace({ ...(handle.document.workspace ?? {}), actionBar: { slots: actionBarSlots(ids) } })
    },
}

/** Exposed for the shots doc + tests: node ids per shot group. */
export function steamShowcaseIds(): SteamShowcaseIds {
    return buildSteamShowcase().ids
}
