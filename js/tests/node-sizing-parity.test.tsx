// Pins calculateNodeMinSize (definition `sizing` rules) to the sizes the old
// type-name switch gave every registered type (OLD_SIZES, captured at
// ea90c36ab): params absent, defaults, minimal, and the variants below.
// Since #1470 the sizes are the drawn ones (node-stored-height.test.tsx).
//
// Font metrics differ by platform, so a height is
//
//     base + sliderRows * sliderRow + textOverIcon * textOverIconPx
//          + sectionLabels * sectionLabelCap + bodyHint * bodyHintPx
//
// `sliderRow`: one slider row (getControlRowHeight, capHeight-driven); the
// range, gradient and curve label rows move with it one for one.
// `textOverIconPx`: how far the 13px section label outgrows its 14px chevron
// (0 on macOS). `sectionLabelCap`: a flat group label's 11px cap height.
// `bodyHintPx`: the definition's bodyHint wrapped across the node, as Node.tsx
// draws it. Every row was checked exactly linear in these under stubbed
// metrics (#1470 regenerated the table that way), so it is exact on both
// platforms. No coefficients: font independent.
//
// Addon model nodes skipped: placeholder or real definition depending on what
// is installed.

import { describe, test, beforeEach, expect } from "./framework"
import { calculateNodeMinSize, getControlRowHeight } from "../src/node-graph"
import { getNodeRegistry } from "../src/nodes"
import { _setSharePausedForTests } from "../src/share/testing"
import { nodeSectionHeaderHeight, NODE_SECTION_HEADER_FONT_SIZE } from "../src/components"

/** Params for the named variants; "undef", "defaults" and "minimal" are
 *  derived per type. */
const VARIANT_PARAMS: Record<string, Record<string, unknown>> = {
    "subgraph|empty": { portSlots: [], assetSlots: [] },
    "subgraph|ports2in1out": { portSlots: [{ direction: "input" }, { direction: "input" }, { direction: "output" }] },
    "subgraph|assets2": { assetSlots: [{ nodeId: "a" }, { nodeId: "b" }] },
    "subgraph|ports1assets1": { portSlots: [{ direction: "output" }], assetSlots: [{ nodeId: "a" }] },
    "videoTimeline|tracks0": { tracks: [] },
    "videoTimeline|tracks1v": { tracks: [{ kind: "video" }] },
    "videoTimeline|tracks5mixed": { tracks: [{ kind: "video" }, { kind: "audio" }, { kind: "video" }, { kind: "audio" }, { kind: "video" }] },
    "frameBaker|filters0": { filters: [] },
    "frameBaker|filters2": { filters: ["a", "b"] },
    "vectorFrame|500x300": { width: 500, height: 300 },
    "vectorFrame|10x10": { width: 10, height: 10 },
    "vectorFrame|noSize": {},
    "javascript|manifest3": { portManifest: [{ type: "image" }, { type: "float" }, { type: "color" }] },
    "javascript|manifest20": { portManifest: Array.from({ length: 20 }, () => ({})) },
    "plot|manifest2": { portManifest: [{}, {}] },
    "sl|manifest20": { portManifest: Array.from({ length: 20 }, () => ({})) },
    "brush|simpleNoCat": { uiMode: "simple" },
    "brush|simplePencil": { uiMode: "simple", simpleCategory: "pencil" },
    "brush|simpleInk": { uiMode: "simple", simpleCategory: "ink" },
    "brush|advanced": { uiMode: "advanced" },
}

/** [type, variant, width, base height, sliderRows?, textOverIcon?,
 *  sectionLabels?, bodyHint?] */
type OldSize = readonly [string, string, number, number, number?, number?, number?, number?]

const OLD_SIZES: readonly OldSize[] = [
    ["noise", "undef", 220, 576, 2, 2],
    ["noise", "defaults", 220, 576, 2, 2],
    ["noise", "minimal", 192, 192],
    // Bit Depth (docs/design/height-precision.md) adds one select row, 34 px.
    ["gradient", "undef", 220, 350, 6, 0],
    ["gradient", "defaults", 220, 350, 6, 0],
    ["gradient", "minimal", 192, 192],
    ["solidColor", "undef", 220, 298, 2, 0],
    ["solidColor", "defaults", 220, 298, 2, 0],
    ["solidColor", "minimal", 192, 192],
    ["textImage", "undef", 220, 452, 3, 0],
    ["textImage", "defaults", 220, 452, 3, 0],
    ["textImage", "minimal", 192, 192],
    ["sdfShape", "undef", 220, 382, 4, 2],
    ["sdfShape", "defaults", 220, 382, 4, 2],
    ["sdfShape", "minimal", 192, 192],
    ["time", "undef", 220, 132],
    ["time", "defaults", 220, 132],
    ["time", "minimal", 220, 132],
    ["curve", "undef", 260, 244],
    ["curve", "defaults", 260, 244],
    ["curve", "minimal", 260, 244],
    ["math", "undef", 220, 166],
    ["math", "defaults", 220, 166],
    ["math", "minimal", 220, 166],
    ["remap", "undef", 220, 286],
    ["remap", "defaults", 220, 286],
    ["remap", "minimal", 220, 286],
    ["smooth", "undef", 220, 124, 1, 0],
    ["smooth", "defaults", 220, 124, 1, 0],
    ["smooth", "minimal", 220, 124, 1, 0],
    ["audioLevel", "undef", 220, 144, 2, 0, 0, 1],
    ["audioLevel", "defaults", 220, 144, 2, 0, 0, 1],
    ["audioLevel", "minimal", 220, 144, 2, 0, 0, 1],
    ["gate", "undef", 220, 102, 3, 0],
    ["gate", "defaults", 220, 102, 3, 0],
    ["gate", "minimal", 220, 102, 3, 0],
    ["sampleSignal", "undef", 220, 124],
    ["sampleSignal", "defaults", 220, 124],
    ["sampleSignal", "minimal", 220, 124],
    ["renderer2d", "undef", 240, 200],
    ["renderer2d", "defaults", 240, 200],
    ["renderer2d", "minimal", 240, 200],
    ["javascript", "undef", 240, 200],
    ["javascript", "defaults", 240, 200],
    ["javascript", "minimal", 240, 200],
    ["sl", "undef", 240, 200],
    ["sl", "defaults", 240, 200],
    ["sl", "minimal", 292, 292],
    ["plot", "undef", 240, 200],
    ["plot", "defaults", 240, 200],
    ["plot", "minimal", 240, 200],
    // Bit Depth adds one select row, as gradient's.
    ["pattern", "undef", 220, 432, 1, 0],
    ["pattern", "defaults", 220, 432, 1, 0],
    ["pattern", "minimal", 192, 192],
    // Scatter: +34 for the Edges select row, +24 for the third port row (Random).
    // +34 for the Rotation select row (#1396); the Angle input is the third
    // input row beside the third output, so it adds none. +30 for the folded
    // Atlas group's header. -34: Edges folded into Output, so Scatter fits
    // the default window again (node-fits-window).
    ["scatter", "undef", 220, 454, 6, 3],
    ["scatter", "defaults", 220, 454, 6, 3],
    ["scatter", "minimal", 192, 192],
    ["particles", "undef", 220, 434, 9, 2],
    ["particles", "defaults", 220, 434, 9, 2],
    ["particles", "minimal", 192, 192],
    // Seed left the Jitter group for the top (the graph Seed), and Scale
    // folded into Stamps so the node fits the default window: as many rows.
    ["splatterCircular", "undef", 220, 480, 5, 4],
    ["splatterCircular", "defaults", 220, 480, 5, 4],
    ["splatterCircular", "minimal", 192, 192],
    // Port review B6: the Inputs dropdown went (the inputs grow as they are wired).
    ["switch", "undef", 220, 288, 1, 0],
    ["switch", "defaults", 220, 288, 1, 0],
    ["switch", "minimal", 192, 192],
    // +24 for the third input row (Mask, an Opacity picture).
    ["blend", "undef", 220, 346, 1, 0],
    ["blend", "defaults", 220, 346, 1, 0],
    ["blend", "minimal", 192, 192],
    ["mask", "undef", 220, 322],
    ["mask", "defaults", 220, 322],
    ["mask", "minimal", 192, 192],
    // Port review B3: its layers left their Mode rows for the ports section.
    // B6: the Layers dropdown went, and a fresh card shows Layers 1-2 (one
    // port row past the output's) with their Mode and Opacity rows.
    // Layer 1's Mode and Opacity rows went with the Composite fold (4fd18ead).
    ["multiBlend", "undef", 220, 328, 1, 0, 1, 0],
    ["multiBlend", "defaults", 220, 328, 1, 0, 1, 0],
    ["multiBlend", "minimal", 192, 192],
    ["image", "undef", 64, 64],
    ["image", "defaults", 64, 64],
    ["image", "minimal", 64, 64],
    ["vectorFrame", "undef", 512, 512],
    ["vectorFrame", "defaults", 512, 512],
    ["vectorFrame", "minimal", 512, 512],
    // +24: the Alpha input's port row; +34: the Code select (Picture |
    // Picture + OJPlay code).
    ["export", "undef", 220, 254, 0, 1],
    ["export", "defaults", 220, 254, 0, 1],
    ["export", "minimal", 220, 254, 0, 1],
    ["brush", "undef", 320, 653, 0, 13],
    ["brush", "defaults", 320, 570, 3, 0],
    ["brush", "minimal", 292, 200],
    ["text", "undef", 280, 240],
    ["text", "defaults", 280, 240],
    ["text", "minimal", 280, 240],
    ["markdown", "undef", 320, 80],
    ["markdown", "defaults", 320, 80],
    ["markdown", "minimal", 320, 80],
    ["terminal", "undef", 240, 140],
    ["terminal", "defaults", 240, 140],
    ["terminal", "minimal", 240, 140],
    // +30 for the folded More group header (Range, Min, Max).
    ["number", "undef", 220, 164, 0, 1],
    ["number", "defaults", 220, 164, 0, 1],
    ["number", "minimal", 220, 164, 0, 1],
    ["color", "undef", 220, 102],
    ["color", "defaults", 220, 102],
    ["color", "minimal", 220, 102],
    ["boolean", "undef", 220, 102],
    ["boolean", "defaults", 220, 102],
    ["boolean", "minimal", 220, 102],
    ["clipMedia", "undef", 200, 62, 0, 0, 0, 1],
    ["clipMedia", "defaults", 200, 62, 0, 0, 0, 1],
    ["clipMedia", "minimal", 200, 62, 0, 0, 0, 1],
    ["signal", "undef", 200, 52],
    ["signal", "defaults", 200, 52],
    ["signal", "minimal", 200, 52],
    ["publish", "undef", 308, 166, 0, 1],
    ["publish", "defaults", 308, 166, 0, 1],
    ["publish", "minimal", 308, 166, 0, 1],
    // Blur, Warp, Slope Blur and Normal Map: +34 for the Edges select row; so
    // are Sharpen, Directional Warp, Non-Uniform Blur, Edge Detect, Curvature,
    // AO, Distance and Bevel (slice 2).
    ["blur", "undef", 220, 298, 1, 0],
    ["blur", "defaults", 220, 298, 1, 0],
    ["blur", "minimal", 192, 192],
    ["colorAdjust", "undef", 220, 294, 2, 1],
    ["colorAdjust", "defaults", 220, 294, 2, 1],
    ["colorAdjust", "minimal", 192, 192],
    ["sharpen", "undef", 220, 298, 2, 0],
    ["sharpen", "defaults", 220, 298, 2, 0],
    ["sharpen", "minimal", 192, 192],
    ["transform", "undef", 220, 396, 2, 0],
    ["transform", "defaults", 220, 396, 2, 0],
    ["transform", "minimal", 192, 192],
    ["levels", "undef", 220, 326, 5, 0],
    ["levels", "defaults", 220, 326, 5, 0],
    ["levels", "minimal", 192, 192],
    ["invert", "undef", 220, 298],
    ["invert", "defaults", 220, 298],
    ["invert", "minimal", 192, 192],
    ["threshold", "undef", 220, 360, 1, 0],
    ["threshold", "defaults", 220, 360, 1, 0],
    ["threshold", "minimal", 192, 192],
    ["crop", "undef", 220, 288, 4, 0],
    ["crop", "defaults", 220, 288, 4, 0],
    ["crop", "minimal", 192, 192],
    ["gradientMap", "undef", 220, 350, 1, 0],
    ["gradientMap", "defaults", 220, 350, 1, 0],
    ["gradientMap", "minimal", 192, 192],
    ["warp", "undef", 220, 322, 1, 0],
    ["warp", "defaults", 220, 322, 1, 0],
    ["warp", "minimal", 192, 192],
    ["directionalWarp", "undef", 220, 356, 2, 0],
    ["directionalWarp", "defaults", 220, 356, 2, 0],
    ["directionalWarp", "minimal", 192, 192],
    ["slopeBlur", "undef", 220, 356, 2, 0],
    ["slopeBlur", "defaults", 220, 356, 2, 0],
    ["slopeBlur", "minimal", 192, 192],
    ["histogramScan", "undef", 220, 326, 2, 0],
    ["histogramScan", "defaults", 220, 326, 2, 0],
    ["histogramScan", "minimal", 192, 192],
    ["histogramRange", "undef", 220, 326, 2, 0],
    ["histogramRange", "defaults", 220, 326, 2, 0],
    ["histogramRange", "minimal", 192, 192],
    ["floodFill", "undef", 220, 298, 2, 0],
    ["floodFill", "defaults", 220, 298, 2, 0],
    ["floodFill", "minimal", 192, 192],
    ["floodFillToRandomGrayscale", "undef", 220, 264, 3, 0],
    ["floodFillToRandomGrayscale", "defaults", 220, 264, 3, 0],
    ["floodFillToRandomGrayscale", "minimal", 192, 192],
    ["floodFillToPosition", "undef", 220, 248],
    ["floodFillToPosition", "defaults", 220, 248],
    ["floodFillToPosition", "minimal", 192, 192],
    ["floodFillToBBoxSize", "undef", 220, 248],
    ["floodFillToBBoxSize", "defaults", 220, 248],
    ["floodFillToBBoxSize", "minimal", 192, 192],
    ["floodFillToRandomColor", "undef", 220, 264, 7, 0],
    ["floodFillToRandomColor", "defaults", 220, 264, 7, 0],
    ["floodFillToRandomColor", "minimal", 192, 192],
    ["floodFillToGradient", "undef", 220, 264, 1, 0],
    ["floodFillToGradient", "defaults", 220, 264, 1, 0],
    ["floodFillToGradient", "minimal", 192, 192],
    ["distance", "undef", 220, 332, 2, 0],
    ["distance", "defaults", 220, 332, 2, 0],
    ["distance", "minimal", 192, 192],
    ["bevel", "undef", 220, 356, 4, 0],
    ["bevel", "defaults", 220, 356, 4, 0],
    ["bevel", "minimal", 192, 192],
    ["nonUniformBlur", "undef", 220, 322, 2, 0],
    ["nonUniformBlur", "defaults", 220, 322, 2, 0],
    ["nonUniformBlur", "minimal", 192, 192],
    ["normalCombine", "undef", 220, 288, 1, 0],
    ["normalCombine", "defaults", 220, 288, 1, 0],
    ["normalCombine", "minimal", 192, 192],
    ["alphaMerge", "undef", 220, 322],
    ["alphaMerge", "defaults", 220, 322],
    ["alphaMerge", "minimal", 192, 192],
    ["colorKey", "undef", 220, 424, 3, 0],
    ["colorKey", "defaults", 220, 424, 3, 0],
    ["colorKey", "minimal", 192, 192],
    ["autoLevels", "undef", 220, 298],
    ["autoLevels", "defaults", 220, 298],
    ["autoLevels", "minimal", 192, 192],
    ["multiDirectionalWarp", "undef", 220, 288, 3, 0],
    ["multiDirectionalWarp", "defaults", 220, 288, 3, 0],
    ["multiDirectionalWarp", "minimal", 192, 192],
    ["tile", "undef", 220, 298, 4, 0],
    ["tile", "defaults", 220, 298, 4, 0],
    ["tile", "minimal", 192, 192],
    ["channelSplit", "undef", 220, 320],
    ["channelSplit", "defaults", 220, 320],
    ["channelSplit", "minimal", 192, 192],
    ["channelMerge", "undef", 220, 320],
    ["channelMerge", "defaults", 220, 320],
    ["channelMerge", "minimal", 192, 192],
    ["channelShuffle", "undef", 220, 400],
    ["channelShuffle", "defaults", 220, 400],
    ["channelShuffle", "minimal", 192, 192],
    ["colorSpaceDecompose", "undef", 220, 370],
    ["colorSpaceDecompose", "defaults", 220, 370],
    ["colorSpaceDecompose", "minimal", 192, 192],
    ["colorSpaceCompose", "undef", 220, 370],
    ["colorSpaceCompose", "defaults", 220, 370],
    ["colorSpaceCompose", "minimal", 192, 192],
    ["premultiplyAlpha", "undef", 220, 298],
    ["premultiplyAlpha", "defaults", 220, 298],
    ["premultiplyAlpha", "minimal", 192, 192],
    ["channelMix", "undef", 220, 346, 9, 0, 3, 0],
    ["channelMix", "defaults", 220, 346, 9, 0, 3, 0],
    ["channelMix", "minimal", 192, 192],
    ["luminance", "undef", 220, 298],
    ["luminance", "defaults", 220, 298],
    ["luminance", "minimal", 192, 192],
    ["channelClamp", "undef", 220, 318, 8, 0, 4, 0],
    ["channelClamp", "defaults", 220, 318, 8, 0, 4, 0],
    ["channelClamp", "minimal", 192, 192],
    ["channelMath", "undef", 220, 356],
    ["channelMath", "defaults", 220, 356],
    ["channelMath", "minimal", 192, 192],
    ["hslAdjust", "undef", 220, 308, 6, 0],
    ["hslAdjust", "defaults", 220, 308, 6, 0],
    ["hslAdjust", "minimal", 192, 192],
    ["dropShadow", "undef", 220, 332, 4, 0],
    ["dropShadow", "defaults", 220, 332, 4, 0],
    ["dropShadow", "minimal", 192, 192],
    ["innerShadow", "undef", 220, 332, 5, 0],
    ["innerShadow", "defaults", 220, 332, 5, 0],
    ["innerShadow", "minimal", 192, 192],
    ["innerGlow", "undef", 220, 332, 5, 0],
    ["innerGlow", "defaults", 220, 332, 5, 0],
    ["innerGlow", "minimal", 192, 192],
    ["colorPalette", "undef", 220, 300, 1, 0],
    ["colorPalette", "defaults", 220, 300, 1, 0],
    ["colorPalette", "minimal", 220, 300, 1, 0],
    ["normalMap", "undef", 220, 332, 2, 0],
    ["normalMap", "defaults", 220, 332, 2, 0],
    ["normalMap", "minimal", 192, 192],
    ["edgeDetect", "undef", 220, 366, 1, 0],
    ["edgeDetect", "defaults", 220, 366, 1, 0],
    ["edgeDetect", "minimal", 192, 192],
    ["curvature", "undef", 220, 332, 1, 0],
    ["curvature", "defaults", 220, 332, 1, 0],
    ["curvature", "minimal", 192, 192],
    ["ambientOcclusion", "undef", 220, 298, 3, 0],
    ["ambientOcclusion", "defaults", 220, 298, 3, 0],
    ["ambientOcclusion", "minimal", 192, 192],
    ["curves", "undef", 220, 332],
    ["curves", "defaults", 220, 332],
    ["curves", "minimal", 192, 192],
    ["resize", "undef", 220, 366, 1, 0],
    ["resize", "defaults", 220, 366, 1, 0],
    ["resize", "minimal", 192, 192],
    ["colorBalance", "undef", 220, 352, 9, 0, 4, 0],
    ["colorBalance", "defaults", 220, 352, 9, 0, 4, 0],
    ["colorBalance", "minimal", 192, 192],
    ["posterize", "undef", 220, 264, 1, 0],
    ["posterize", "defaults", 220, 264, 1, 0],
    ["posterize", "minimal", 192, 192],
    ["pixelate", "undef", 220, 264, 1, 0],
    ["pixelate", "defaults", 220, 264, 1, 0],
    ["pixelate", "minimal", 192, 192],
    ["tonemap", "undef", 220, 332, 1, 0],
    ["tonemap", "defaults", 220, 332, 1, 0],
    ["tonemap", "minimal", 192, 192],
    ["frameGrid", "undef", 220, 264, 2, 0],
    ["frameGrid", "defaults", 220, 264, 2, 0],
    ["frameGrid", "minimal", 192, 192],
    ["frameBaker", "undef", 240, 130],
    ["frameBaker", "defaults", 240, 130],
    ["frameBaker", "minimal", 240, 130],
    ["subgraph", "undef", 200, 56],
    ["subgraph", "defaults", 200, 56],
    ["subgraph", "minimal", 200, 56],
    // +34 for the Emissive colour row (#1483).
    ["material", "undef", 220, 466, 4, 0],
    ["material", "defaults", 220, 466, 4, 0],
    ["material", "minimal", 192, 192],
    ["materialBlend", "undef", 220, 346, 1, 0],
    ["materialBlend", "defaults", 220, 346, 1, 0],
    ["materialBlend", "minimal", 192, 192],
    ["materialPreview", "undef", 192, 192],
    ["materialPreview", "defaults", 192, 192],
    ["materialPreview", "minimal", 192, 192],
    ["videoProxy", "undef", 96, 80],
    ["videoProxy", "defaults", 96, 80],
    ["videoProxy", "minimal", 96, 80],
    ["audioSource", "undef", 120, 80],
    ["audioSource", "defaults", 120, 80],
    ["audioSource", "minimal", 120, 80],
    ["videoMonitor", "undef", 160, 90],
    ["videoMonitor", "defaults", 160, 90],
    ["videoMonitor", "minimal", 160, 90],
    ["videoTimeline", "undef", 320, 166],
    ["videoTimeline", "defaults", 320, 166],
    ["videoTimeline", "minimal", 320, 166],
    ["videoExporter", "undef", 220, 342, 0, 1],
    ["videoExporter", "defaults", 220, 342, 0, 1],
    ["videoExporter", "minimal", 220, 342, 0, 1],
    ["videoRender", "undef", 220, 358],
    ["videoRender", "defaults", 220, 358],
    ["videoRender", "minimal", 220, 358],
    ["videoTimelapse", "undef", 220, 376],
    ["videoTimelapse", "defaults", 220, 376],
    ["videoTimelapse", "minimal", 220, 376],
    ["flipbook", "undef", 220, 308],
    ["flipbook", "defaults", 220, 308],
    ["flipbook", "minimal", 220, 308],
    ["framesToVideo", "undef", 240, 142, 1, 0],
    ["framesToVideo", "defaults", 240, 142, 1, 0],
    ["framesToVideo", "minimal", 240, 142, 1, 0],
    ["subgraph", "empty", 200, 56],
    ["subgraph", "ports2in1out", 200, 64],
    ["subgraph", "assets2", 200, 72],
    ["subgraph", "ports1assets1", 200, 82],
    ["videoTimeline", "tracks0", 320, 118],
    ["videoTimeline", "tracks1v", 320, 118],
    ["videoTimeline", "tracks5mixed", 320, 262],
    ["frameBaker", "filters0", 240, 130],
    ["frameBaker", "filters2", 240, 138],
    ["vectorFrame", "500x300", 500, 300],
    ["vectorFrame", "10x10", 32, 32],
    ["vectorFrame", "noSize", 512, 512],
    ["javascript", "manifest3", 240, 200],
    ["javascript", "manifest20", 240, 494],
    ["plot", "manifest2", 240, 200],
    ["sl", "manifest20", 240, 494],
    ["brush", "simpleNoCat", 320, 552],
    ["brush", "simplePencil", 320, 570, 3, 0],
    ["brush", "simpleInk", 320, 582, 4, 0],
    ["brush", "advanced", 320, 653, 0, 13],
    ["noSuchType", "unknown", 220, 80],
]

function sectionLabelCap(): number {
    return Math.round(magerie.getFontMetrics({ fontSize: 11, osTextScale: false }).capHeight)
}

/** Node.tsx's bodyHint text: fontSizeXs (11), padded 10 a side. The strip's
 *  own padding is in the base. */
function bodyHintPx(type: string, width: number): number {
    const hint = getNodeRegistry().get(type)?.bodyHint
    if (!hint) return 0
    const m = magerie.measureText(hint, { fontSize: 11, osTextScale: false, maxWidth: width - 20 })
    return m ? Math.ceil(m.height) : 0
}

function textOverIconPx(): number {
    const cap = magerie.getFontMetrics({ fontSize: NODE_SECTION_HEADER_FONT_SIZE, osTextScale: false }).capHeight
    // nodeSectionHeaderHeight(0) is the chevron-driven height.
    return nodeSectionHeaderHeight(cap) - nodeSectionHeaderHeight(0)
}

describe("node sizing parity with the old calculateNodeMinSize switch (M29)", () => {
    // The table holds the Publish node as share shows it. Paused, it hides its
    // buttons and link row (share-paused.test.tsx).
    beforeEach(() => _setSharePausedForTests(false))

    test("every registered type keeps the min size the switch gave it", () => {
        const registry = getNodeRegistry()
        const sliderRow = getControlRowHeight({ type: "slider" })
        const overIcon = textOverIconPx()
        const mismatches: string[] = []
        let checked = 0
        const labelCap = sectionLabelCap()
        for (const [type, variant, width, base, sliderRows = 0, overIconRows = 0, labelRows = 0, hints = 0] of OLD_SIZES) {
            const def = registry.get(type)
            // The unknown type is the no-definition fallback, pinned too.
            if (!def && type !== "noSuchType") continue
            let params: Record<string, unknown> | undefined
            let minimal: boolean | undefined
            if (variant === "defaults") params = def!.getDefaultParams() as Record<string, unknown>
            else if (variant === "minimal") minimal = true
            else if (variant !== "undef" && variant !== "unknown") params = VARIANT_PARAMS[`${type}|${variant}`]
            const height = base + sliderRows * sliderRow + overIconRows * overIcon
                + labelRows * labelCap + hints * bodyHintPx(type, width)
            const got = calculateNodeMinSize(type, params, minimal)
            checked++
            if (got.width !== width || got.height !== height) {
                mismatches.push(`${type} (${variant}): ${got.width}x${got.height}, was ${width}x${height}`)
            }
        }
        expect(mismatches).toEqual([])
        // Liveness: every built-in type ran, not an empty registry.
        expect(checked).toBeGreaterThan(300)
    })

    test("every table variant has its params", () => {
        const missing = OLD_SIZES
            .filter(([, v]) => v !== "undef" && v !== "defaults" && v !== "minimal" && v !== "unknown")
            .filter(([t, v]) => !VARIANT_PARAMS[`${t}|${v}`])
            .map(([t, v]) => `${t}|${v}`)
        expect(missing).toEqual([])
    })
})
