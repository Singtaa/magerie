// Per-node goldens for OJPlay's parity harness (texture-node-spec.md 11.1 and
// 11.2). Each case runs a node's executor on recorded inputs (32 x 32 unless
// a case names its size) and holds the output to its Mac-recorded baseline at
// +-1 a byte, on the Mac and on D3D11. Sets C to E use the params of the
// boards. The harness reads three things from
// js/tests/fixtures/kernel-parity/ojplay/:
//   inputs/<name>.bin       each input, raw RGBA8 (premultiplied as stored;
//                           colour-disc-alpha is semi-transparent), row 0 at
//                           the top;
//   <node>/<case>.bin       the output, in the same form (RGBA32F floats for
//                           a Bit Depth 32 case, format "rgba32f");
//   manifest.json           per case: the node, its resolved params, which
//                           input (or, for in-material, which node) feeds
//                           which port, and the output's tiles flag.
// This suite also checks that the committed manifest matches the cases, so
// the manifest cannot drift from what was recorded. magerieCommit in it is
// the commit the baselines were recorded on, written in by hand.
//
// Both platforms are held to one oracle, the Mac recording:
// @js-twin filters/normalMap @js-twin filters/slopeBlur @js-twin filters/histogramScan
// @js-twin filters/curvature @js-twin filters/ambientOcclusion

import { describe, test, expect, describeIf, repoPath } from "./framework"
import { assertKernelOutput } from "./framework/kernel-parity"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { NodeOutput } from "../src/pipeline"
import { getNodeRegistry } from "../src/nodes"
import { createMockContext } from "./test-helpers"

const W = 32
const H = 32
const DIR = "ojplay"
const MANIFEST_REL = `js/tests/fixtures/kernel-parity/${DIR}/manifest.json`

type RGBA = [number, number, number, number]

const byte = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255)
const greyPixel = (g: number): RGBA => [g, g, g, 255]

/** The waves height in 0..1, unclamped: whole periods across 32 px. */
function wavesHeight(u: number, v: number): number {
    return 0.5
        + 0.22 * Math.sin(2 * Math.PI * (2 * u)) * Math.cos(2 * Math.PI * (3 * v))
        + 0.14 * Math.sin(2 * Math.PI * (u + 2 * v) + 0.7)
        + 0.08 * Math.cos(2 * Math.PI * (5 * u - v))
}

/** The inputs, as RGBA8 bytes from closed-form maths, so they are exact
 *  anywhere; premultiplied, as textures are stored. `tiles` says whether the
 *  image repeats seamlessly. */
type Size = [number, number]
const SIZE_DEFAULT: Size = [W, H]

/** The disc at `s` times the 32 px one's scale (s = 1 is height-disc). */
function discAt(s: number): (x: number, y: number) => RGBA {
    return (x, y) => {
        const r = Math.hypot(x + 0.5 - 13 * s, y + 0.5 - 15 * s) / s
        if (r < 7) return greyPixel(210)
        if (r < 12) return greyPixel(Math.round(160 - (r - 7) * 22))
        return greyPixel(40)
    }
}

const INPUTS: Record<string, { tiles: boolean; size?: Size; rgba: (x: number, y: number) => RGBA }> = {
    // Whole periods across 32 px, so it tiles: slopes in every direction.
    "height-waves": {
        tiles: true,
        rgba: (x, y) => greyPixel(byte(wavesHeight((x + 0.5) / W, (y + 0.5) / H))),
    },
    // A plateau with a hard rim and a sloped skirt: flat, cliff and ramp.
    // Set D: the waves at a quarter of the height (0.015..0.235), so a low
    // Threshold (the boards' 0.085) cuts through it.
    "height-low-waves": {
        tiles: true,
        rgba: (x, y) => greyPixel(byte(0.25 * wavesHeight((x + 0.5) / W, (y + 0.5) / H))),
    },
    "height-disc": { tiles: false, rgba: discAt(1) },
    // Set D: the same disc at 128 x 128, so Distance's 140 px reach shows.
    "height-disc-128": { tiles: false, size: [128, 128], rgba: discAt(4) },
    // Opaque colour that tiles: three channels on different whole periods,
    // so hue, saturation and lightness all vary (set C: HSL, Auto Levels,
    // Channel Math, Alpha Merge, Material's albedo).
    "colour-waves": {
        tiles: true,
        rgba: (x, y) => {
            const u = (x + 0.5) / W, v = (y + 0.5) / H
            return [
                byte(0.55 + 0.35 * Math.sin(2 * Math.PI * (u + v))),
                byte(0.45 + 0.30 * Math.cos(2 * Math.PI * (2 * u - v))),
                byte(0.35 + 0.25 * Math.sin(2 * Math.PI * (3 * v) + 1.1)),
                255,
            ]
        },
    },
    // Semi-transparent colour (set C: Curves, whose LUT index reads the
    // premultiplied value): a ramp across x, alpha 255 in a disc, 160 on its
    // skirt and 64 outside, the colour premultiplied by it.
    "colour-disc-alpha": {
        tiles: false,
        rgba: (x, y) => {
            const t = (x + 0.5) / W
            const r = Math.hypot(x + 0.5 - 16, y + 0.5 - 16)
            const a = r < 8 ? 255 : r < 12 ? 160 : 64
            const c = [0.15 + 0.8 * t, 0.9 - 0.6 * t, 0.5]
            return [byte(c[0] * a / 255), byte(c[1] * a / 255), byte(c[2] * a / 255), a]
        },
    },
    // The waves height's normal in closed form (Strength 4 over a 32 px
    // tile), encoded 0..1 as a Normal Map writes it: Material's normal.
    "normal-waves": {
        tiles: true,
        rgba: (x, y) => {
            const u = (x + 0.5) / W, v = (y + 0.5) / H, e = 1e-4
            const dx = (wavesHeight(u + e, v) - wavesHeight(u - e, v)) / (2 * e) / W * 4
            const dy = (wavesHeight(u, v + e) - wavesHeight(u, v - e)) / (2 * e) / H * 4
            const len = Math.hypot(dx, dy, 1)
            return [byte(0.5 - 0.5 * dx / len), byte(0.5 - 0.5 * dy / len), byte(0.5 + 0.5 / len), 255]
        },
    },
    // Set D, Composite's layers: premultiplied, partly transparent. Warm
    // spots fading out (alpha 0..255), and diagonal teal stripes (0..200).
    "spots-alpha": {
        tiles: false,
        rgba: (x, y) => {
            const spot = (cx: number, cy: number, r: number) => Math.exp(-((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2) / (r * r))
            const a = byte(Math.min(1, spot(9, 10, 5) + spot(22, 8, 4) + 0.8 * spot(18, 23, 6)))
            return [byte(1.0 * a / 255), byte(0.85 * a / 255), byte(0.55 * a / 255), a]
        },
    },
    "stripes-alpha": {
        tiles: false,
        rgba: (x, y) => {
            const a = byte((200 / 255) * (0.5 + 0.5 * Math.sin(2 * Math.PI * (x + y) / 11)))
            return [byte(0.2 * a / 255), byte(0.6 * a / 255), byte(0.75 * a / 255), a]
        },
    },
}
const inputSize = (name: string): Size => INPUTS[name].size ?? SIZE_DEFAULT

interface Case {
    node: string
    name: string
    params: Record<string, unknown>
    inputs: Record<string, string>
    tolerance?: number
    /** Material Preview's material (OJPlay's materialLight): a Material node run on these, wired as
     *  a real game's boards wire it. */
    material?: { params: Record<string, unknown>; inputs: Record<string, string> }
    /** Width and height when not 32 x 32: a generator's own, or its inputs'. */
    size?: Size
    /** The output port, when not out-image (Tile Grid's Random and UV). */
    output?: string
}
const caseOutput = (c: Case) => c.output ?? "out-image"
/** Bit Depth 32 writes RGBA32F, held in float, within FLOAT_TOLERANCE: 1/8192,
 *  under half an 8-bit step (0.00196) and a half float's error near 1 (2.4e-4),
 *  so an 8-bit or 16F target fails. */
const caseFormat = (c: Case): "rgba8" | "rgba32f" => c.params.bitDepth === "32" ? "rgba32f" : "rgba8"
const FLOAT_TOLERANCE = 1 / 8192
const caseSize = (c: Case): Size => c.size ?? SIZE_DEFAULT

const SAND_POINTS = [[0, 0.15], [0.2, 0.44], [0.5, 0.5], [0.8, 0.56], [1, 0.88]]
const SIZE32 = { width: W, height: H }
/** The boards' Material: maps from a colour, the normal, AO and roughness. */
const BOARD_MATERIAL = {
    params: { roughness: 0.5, metallic: 0, ao: 1, opacity: 1 },
    inputs: { "in-albedo": "colour-waves", "in-normal": "normal-waves", "in-ao": "height-disc", "in-roughness": "height-waves" },
}
const stops = (a: string, b: string) => [{ position: 0, color: a }, { position: 1, color: b }]
const TILE_GRID_PORTS = { height: "out-image", random: "out-random", uv: "out-uv" } as const
/** One case per Tile Grid output asked for, named <name>-<output>. */
function tileGrid(name: string, params: Record<string, unknown>, outputs: (keyof typeof TILE_GRID_PORTS)[], size: Size = SIZE_DEFAULT): Case[] {
    return outputs.map(o => ({ node: "tileGrid", name: `${name}-${o}`, params: { ...params, width: size[0], height: size[1] }, inputs: {}, output: TILE_GRID_PORTS[o], ...(size !== SIZE_DEFAULT ? { size } : {}) }))
}
/** The four isotropic Shapes' distances at Bit Depth 32 (#1213), named <case>-f32. */
const ISO_DISTANCE_F32: Case[] = [
    ["iso-circle-s08-96x64", { shape: "circle", size: 0.8, width: 96, height: 64 }, [96, 64]],
    ["iso-vesica-broad-96x64", { shape: "vesica", size: 1, vesicaWidth: 0.92, vesicaHeight: 0.52, width: 96, height: 64 }, [96, 64]],
    ["iso-vesica-needle-72x14", { shape: "vesica", size: 1, vesicaWidth: 0.95, vesicaHeight: 0.22, width: 72, height: 14 }, [72, 14]],
    ["iso-ellipse-rot30-64x96", { shape: "ellipse", size: 0.8, shapeWidth: 1, shapeHeight: 0.74, rotation: 30, width: 64, height: 96 }, [64, 96]],
].map(([name, params, size]) => ({ node: "sdfShape", name: `${name}-distance-f32`, params: { ...(params as Record<string, unknown>), bitDepth: "32" }, inputs: {}, size: size as Size, output: "out-distance", tolerance: 1 / 32 }))
const OLD_BOND = { lengthJitter: 0.5, offsetJitter: 0.2, heightJitter: 0.3, bevel: 0.12, seed: 7 }
const PAVERS = { columns: 5, rows: 5, rowOffset: 0.5, round: 0.7, sizeJitter: 0.35, jointWidth: 0.1, bevel: 0.12, heightJitter: 0.2, seed: 3 }

const CASES: Case[] = [
    { node: "normalMap", name: "waves-s4-r0-wrap", params: { strength: 4, smoothRadius: 0, edges: "wrap" }, inputs: { "in-image": "height-waves" } },
    // The pre-smooth writes RGBA8 twice (MatchInput), and Metal and D3D11
    // round a few of those bytes apart; Strength 4 times the Sobel turns one
    // level of height into up to 8 of normal. D3D11 measured max 8.
    { node: "normalMap", name: "waves-s4-r4-wrap", params: { strength: 4, smoothRadius: 4, edges: "wrap" }, inputs: { "in-image": "height-waves" }, tolerance: 8 },
    { node: "normalMap", name: "disc-s2-flipy-clamp", params: { strength: 2, smoothRadius: 0, flipY: true, edges: "clamp" }, inputs: { "in-image": "height-disc" } },
    { node: "slopeBlur", name: "waves-by-disc-blur-wrap", params: { intensity: 12, samples: 16, mode: "blur", edges: "wrap" }, inputs: { "in-image": "height-waves", "in-slope": "height-disc" } },
    // Min keeps the darkest bilinear sample, and on the disc's cliff a
    // sample position a hair apart lands on another side of it. D3D11
    // measured max 4 on 9 bytes.
    { node: "slopeBlur", name: "disc-by-waves-min-clamp", params: { intensity: 8, samples: 8, mode: "min", edges: "clamp" }, inputs: { "in-image": "height-disc", "in-slope": "height-waves" }, tolerance: 4 },
    { node: "histogramScan", name: "waves-p50-c20", params: { position: 0.5, contrast: 0.2 }, inputs: { "in-image": "height-waves" } },
    { node: "histogramScan", name: "waves-p30-c100", params: { position: 0.3, contrast: 1 }, inputs: { "in-image": "height-waves" } },
    { node: "curvature", name: "waves-both-wrap", params: { mode: "both", edges: "wrap" }, inputs: { "in-image": "height-waves" } },
    { node: "curvature", name: "disc-convex-clamp", params: { intensity: 2, mode: "convex", edges: "clamp" }, inputs: { "in-image": "height-disc" } },
    { node: "ambientOcclusion", name: "waves-r6-wrap", params: { radius: 6, samples: 16, edges: "wrap" }, inputs: { "in-image": "height-waves" } },
    { node: "ambientOcclusion", name: "disc-r8-clamp", params: { radius: 8, intensity: 1.5, samples: 16, edges: "clamp" }, inputs: { "in-image": "height-disc" } },
    { node: "autoLevels", name: "disc-luminance", params: { mode: "luminance" }, inputs: { "in-image": "height-disc" } },
    { node: "autoLevels", name: "waves-per-channel", params: { mode: "perChannel" }, inputs: { "in-image": "height-waves" } },
    { node: "channelMath", name: "waves-minus-disc-rgb", params: { operation: "subtract", channels: "rgb" }, inputs: { "in-a": "height-waves", "in-b": "height-disc" } },
    { node: "channelMath", name: "waves-times-waves-rgb", params: { operation: "multiply", channels: "rgb" }, inputs: { "in-a": "height-waves", "in-b": "height-waves" } },
    { node: "directionalWarp", name: "waves-by-disc-a30-wrap", params: { angle: 30, intensity: 6, edges: "wrap" }, inputs: { "in-image": "height-waves", "in-intensity": "height-disc" } },
    { node: "directionalWarp", name: "disc-by-waves-both-clamp", params: { angle: 120, intensity: 4, bothWays: true, edges: "clamp" }, inputs: { "in-image": "height-disc", "in-intensity": "height-waves" } },
    { node: "pixelate", name: "waves-b4", params: { blockSize: 4 }, inputs: { "in-image": "height-waves" } },
    // Set C: the params a real game's 13 boards use, in the order OJPlay
    // builds the nodes, plus a default case each (named "default" where the
    // defaults are not already a board case).
    { node: "curves", name: "waves-sand-points", params: { channel: "rgb", preset: "custom", points: SAND_POINTS }, inputs: { "in-image": "height-waves" } },
    { node: "curves", name: "alpha-sand-points", params: { channel: "rgb", preset: "custom", points: SAND_POINTS }, inputs: { "in-image": "colour-disc-alpha" } },
    { node: "curves", name: "colour-s-curve", params: { preset: "s-curve" }, inputs: { "in-image": "colour-waves" } },
    { node: "curves", name: "colour-red-sand-points", params: { channel: "red", preset: "custom", points: SAND_POINTS }, inputs: { "in-image": "colour-waves" } },
    { node: "curves", name: "waves-sand-board-points", params: { channel: "rgb", preset: "custom", points: [[0, 0], [0.5, 0.1], [0.8, 0.42], [1, 1]] }, inputs: { "in-image": "height-waves" } },
    { node: "curves", name: "colour-default", params: {}, inputs: { "in-image": "colour-waves" } },
    // tex keeps the op; Magerie folded Material Light into Material Preview,
    // so these run as a loaded Material Light does (formerTypes).
    { node: "materialLight", name: "board-a135-e60", params: { lightAngle: 135, lightElevation: 60, lightStrength: 0.9, ambient: 0.38 }, inputs: {}, material: BOARD_MATERIAL },
    { node: "materialLight", name: "board-a270-e48", params: { lightAngle: 270, lightElevation: 48, lightStrength: 0.95, ambient: 0.36 }, inputs: {}, material: BOARD_MATERIAL },
    { node: "materialLight", name: "board-default", params: {}, inputs: {}, material: BOARD_MATERIAL },
    { node: "autoLevels", name: "colour-luminance-default", params: { mode: "luminance" }, inputs: { "in-image": "colour-waves" } },
    { node: "hslAdjust", name: "colour-sat10", params: { saturation: 0.1 }, inputs: { "in-image": "colour-waves" } },
    { node: "hslAdjust", name: "colour-sat25", params: { saturation: 0.25 }, inputs: { "in-image": "colour-waves" } },
    { node: "hslAdjust", name: "colour-sat0-default", params: { saturation: 0 }, inputs: { "in-image": "colour-waves" } },
    { node: "gradient", name: "radial-white-black", params: { type: "radial", colors: stops("#ffffff", "#000000"), ...SIZE32 }, inputs: {} },
    { node: "gradient", name: "linear-white-202020-a90", params: { type: "linear", colors: stops("#ffffff", "#202020"), angle: 90, ...SIZE32 }, inputs: {} },
    { node: "gradient", name: "linear-black-white-a0-default", params: { type: "linear", colors: stops("#000000", "#ffffff"), angle: 0, ...SIZE32 }, inputs: {} },
    { node: "gradient", name: "linear-black-white-a90", params: { type: "linear", colors: stops("#000000", "#ffffff"), angle: 90, ...SIZE32 }, inputs: {} },
    { node: "gradient", name: "radial-white-303030", params: { type: "radial", colors: stops("#ffffff", "#303030"), ...SIZE32 }, inputs: {} },
    { node: "mask", name: "colour-by-disc-default", params: { invert: false }, inputs: { "in-image": "colour-waves", "in-mask": "height-disc" } },
    { node: "channelMath", name: "colour-minus-waves-rgb", params: { operation: "subtract", channels: "rgb" }, inputs: { "in-a": "colour-waves", "in-b": "height-waves" } },
    { node: "channelMath", name: "colour-plus-disc-rgb-default", params: { operation: "add", channels: "rgb" }, inputs: { "in-a": "colour-waves", "in-b": "height-disc" } },
    { node: "directionalWarp", name: "waves-by-waves-a30-i20-wrap", params: { angle: 30, intensity: 20, bothWays: false, edges: "wrap" }, inputs: { "in-image": "height-waves", "in-intensity": "height-waves" } },
    { node: "directionalWarp", name: "waves-by-waves-default", params: {}, inputs: { "in-image": "height-waves", "in-intensity": "height-waves" } },
    { node: "solidColor", name: "c8c8c8", params: { color: "#c8c8c8ff", ...SIZE32 }, inputs: {} },
    { node: "solidColor", name: "1c200c", params: { color: "#1c200cff", ...SIZE32 }, inputs: {} },
    { node: "solidColor", name: "default", params: { ...SIZE32 }, inputs: {} },
    { node: "alphaMerge", name: "colour-by-disc-luma-default", params: { alphaChannel: "luma" }, inputs: { "in-rgb": "colour-waves", "in-alpha": "height-disc" } },
    // Set D (fad7dafe): the SDF group, for the leaves, bark and prop rock.
    // Shape's out-image: fill over background by coverage, premultiplied.
    { node: "sdfShape", name: "circle-broad-s084-off", params: { shape: "circle", size: 0.84, offsetX: -0.25, offsetY: -0.25, ...SIZE32 }, inputs: {} },
    { node: "sdfShape", name: "ellipse-broad-s08-h074-off", params: { shape: "ellipse", size: 0.8, offsetX: -0.25, offsetY: 0.23, shapeWidth: 1, shapeHeight: 0.74, ...SIZE32 }, inputs: {} },
    { node: "sdfShape", name: "ellipse-broad-rot30", params: { shape: "ellipse", size: 0.8, offsetX: -0.25, offsetY: 0.23, shapeWidth: 1, shapeHeight: 0.74, rotation: 30, ...SIZE32 }, inputs: {} },
    // Off square, a Shape saved before #1213 keeps each axis -1..1 across its
    // own side through its hidden stretch flag: these two pin that space, and
    // the manifest carries the flag. The four shapes after them, each with its
    // image and its distance, pin v3's isotropic space (texture-node-spec.md,
    // SDF Shape, "Layout rule").
    { node: "sdfShape", name: "vesica-broad-96x64", params: { shape: "vesica", size: 1, vesicaWidth: 0.92, vesicaHeight: 0.52, width: 96, height: 64, stretch: true }, inputs: {}, size: [96, 64] },
    { node: "sdfShape", name: "vesica-needle-72x14", params: { shape: "vesica", size: 1, vesicaWidth: 0.95, vesicaHeight: 0.22, width: 72, height: 14, stretch: true }, inputs: {}, size: [72, 14] },
    { node: "sdfShape", name: "iso-circle-s08-96x64", params: { shape: "circle", size: 0.8, width: 96, height: 64 }, inputs: {}, size: [96, 64] },
    { node: "sdfShape", name: "iso-circle-s08-96x64-distance", params: { shape: "circle", size: 0.8, width: 96, height: 64 }, inputs: {}, size: [96, 64], output: "out-distance" },
    { node: "sdfShape", name: "iso-vesica-broad-96x64", params: { shape: "vesica", size: 1, vesicaWidth: 0.92, vesicaHeight: 0.52, width: 96, height: 64 }, inputs: {}, size: [96, 64] },
    { node: "sdfShape", name: "iso-vesica-broad-96x64-distance", params: { shape: "vesica", size: 1, vesicaWidth: 0.92, vesicaHeight: 0.52, width: 96, height: 64 }, inputs: {}, size: [96, 64], output: "out-distance" },
    { node: "sdfShape", name: "iso-vesica-needle-72x14", params: { shape: "vesica", size: 1, vesicaWidth: 0.95, vesicaHeight: 0.22, width: 72, height: 14 }, inputs: {}, size: [72, 14] },
    { node: "sdfShape", name: "iso-vesica-needle-72x14-distance", params: { shape: "vesica", size: 1, vesicaWidth: 0.95, vesicaHeight: 0.22, width: 72, height: 14 }, inputs: {}, size: [72, 14], output: "out-distance" },
    { node: "sdfShape", name: "iso-ellipse-rot30-64x96", params: { shape: "ellipse", size: 0.8, shapeWidth: 1, shapeHeight: 0.74, rotation: 30, width: 64, height: 96 }, inputs: {}, size: [64, 96] },
    { node: "sdfShape", name: "iso-ellipse-rot30-64x96-distance", params: { shape: "ellipse", size: 0.8, shapeWidth: 1, shapeHeight: 0.74, rotation: 30, width: 64, height: 96 }, inputs: {}, size: [64, 96], output: "out-distance" },
    // The same four distances at Bit Depth 32, held in float:
    // the 8-bit twins above pin only 0..1 px, these pin the signed
    // distance in px everywhere, so the half-the-long-side scale. The distance
    // is 16F on both platforms, so within one half-float step at 32-64 px.
    ...ISO_DISTANCE_F32,
    { node: "sdfShape", name: "circle-needle-s009-128", params: { shape: "circle", size: 0.09, offsetX: -0.465, offsetY: -0.25, width: 128, height: 128 }, inputs: {}, size: [128, 128] },
    { node: "sdfShape", name: "ellipse-rock-w032-h09-clear", params: { shape: "ellipse", size: 0.8, shapeWidth: 0.32, shapeHeight: 0.9, backgroundColor: "#00000000", transparentBackground: true, ...SIZE32 }, inputs: {} },
    { node: "sdfShape", name: "ellipse-rock-black-h02-clear", params: { shape: "ellipse", size: 0.8, shapeWidth: 1, shapeHeight: 0.2, fillColor: "#000000ff", backgroundColor: "#00000000", transparentBackground: true, ...SIZE32 }, inputs: {} },
    { node: "sdfShape", name: "default", params: { ...SIZE32 }, inputs: {} },
    { node: "channelShuffle", name: "disc-alpha-aaa1", params: { outR: "a", outG: "a", outB: "a", outA: "1" }, inputs: { "in-image": "colour-disc-alpha" } },
    { node: "channelShuffle", name: "disc-alpha-gbra", params: { outR: "g", outG: "b", outB: "r", outA: "a" }, inputs: { "in-image": "colour-disc-alpha" } },
    { node: "channelShuffle", name: "disc-alpha-default", params: {}, inputs: { "in-image": "colour-disc-alpha" } },
    { node: "distance", name: "disc-t05-d140-inside-clamp", params: { threshold: 0.5, maxDistance: 140, mode: "inside", edges: "clamp" }, inputs: { "in-image": "height-disc" } },
    { node: "distance", name: "disc128-t05-d140-inside-clamp", params: { threshold: 0.5, maxDistance: 140, mode: "inside", edges: "clamp" }, inputs: { "in-image": "height-disc-128" }, size: [128, 128] },
    { node: "distance", name: "disc128-t05-d140-outside-clamp", params: { threshold: 0.5, maxDistance: 140, mode: "outside", edges: "clamp" }, inputs: { "in-image": "height-disc-128" }, size: [128, 128] },
    { node: "distance", name: "disc-default", params: {}, inputs: { "in-image": "height-disc" } },
    { node: "threshold", name: "low-waves-t0085", params: { threshold: 0.085, smooth: false }, inputs: { "in-image": "height-low-waves" } },
    { node: "threshold", name: "waves-t05", params: { threshold: 0.5, smooth: false }, inputs: { "in-image": "height-waves" } },
    { node: "threshold", name: "waves-t072", params: { threshold: 0.72, smooth: false }, inputs: { "in-image": "height-waves" } },
    { node: "threshold", name: "waves-t05-smooth002", params: { threshold: 0.5, smooth: true, smoothness: 0.02 }, inputs: { "in-image": "height-waves" } },
    { node: "threshold", name: "colour-disc-alpha-default", params: {}, inputs: { "in-image": "colour-disc-alpha" } },
    // Composite: in-base, then in-layer1..3 over it in order (Porter-Duff over).
    // tex keeps the op; Magerie folded the node into Multi-Blend, so these
    // run as a loaded Composite does (formerTypes) against the same goldens.
    { node: "composite", name: "board-base-3-layers", params: {}, inputs: { "in-base": "colour-waves", "in-layer1": "colour-disc-alpha", "in-layer2": "spots-alpha", "in-layer3": "stripes-alpha" } },
    { node: "composite", name: "base-and-layer2", params: {}, inputs: { "in-base": "colour-waves", "in-layer2": "spots-alpha" } },
    { node: "composite", name: "layers-no-base", params: {}, inputs: { "in-layer1": "colour-disc-alpha", "in-layer3": "stripes-alpha" } },
    // Set E (c15805b7): Tile Grid, the panels of its devlog sheet and the
    // texture recipes. Planks' lengthJitter 1 moves boundaries past pixel
    // centres both ways (967 pixels take the x < bL branch, 351 x >= bR).
    ...tileGrid("bricks-default", {}, ["height", "random", "uv"]),
    ...tileGrid("old-bond", OLD_BOND, ["height", "random", "uv"]),
    ...tileGrid("squares-6x6", { columns: 6, rows: 6, rowOffset: 0, jointWidth: 0.04, bevel: 0.05 }, ["height"]),
    ...tileGrid("pavers-64x48", PAVERS, ["height", "random", "uv"], [64, 48]),
    ...tileGrid("planks-96x64", { columns: 3, rows: 10, rowOffset: 0.5, lengthJitter: 1, bevel: 0, seed: 11 }, ["height", "random", "uv"], [96, 64]),
    ...tileGrid("cobbles-128x96", { columns: 6, rows: 5, round: 0.8, sizeJitter: 0.6, offsetJitter: 0.5, heightJitter: 0.25, seed: 5 }, ["height", "uv"], [128, 96]),
    // Bit Depth 32: RGBA32F, read back in float (tex's float target).
    ...tileGrid("old-bond-f32", { ...OLD_BOND, bitDepth: "32" }, ["height", "random", "uv"]),
    ...tileGrid("pavers-f32-64x48", { ...PAVERS, bitDepth: "32" }, ["height"], [64, 48]),
]

function inputBytes(name: string): Uint8Array {
    const inp = INPUTS[name]
    const [w, h] = inputSize(name)
    const bytes = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const p = inp.rgba(x, y)
            bytes.set(p, (y * w + x) * 4)
        }
    }
    return bytes
}

/** Every param the node has, the case's overrides on its defaults. A node
 *  folded into another has no defaults of its own left: the survivor's,
 *  as far as the fold carries them (Composite's: none, Material Light's: its
 *  four light keys), and the case's params over them. */
function resolvedParams(c: { node: string; params: Record<string, unknown> }): Record<string, unknown> {
    const def = getNodeRegistry().get(c.node as never)
    const former = def ? undefined : getNodeRegistry().formerType(c.node)
    if (former) {
        const survivor = getNodeRegistry().get(former.type)!.getDefaultParams() as Record<string, unknown>
        return { ...former.fold.params(survivor), ...c.params }
    }
    if (!def) throw new Error(`no node ${c.node}`)
    const params: Record<string, unknown> = { ...(def.getDefaultParams() as Record<string, unknown>), ...c.params }
    for (const k of Object.keys(c.params)) {
        if (!(k in (def.parameters ?? {}))) throw new Error(`${c.node} has no param ${k}`)
    }
    return params
}

/** The params as tex reads them: Shape's hidden stretch (#1213) only where
 *  a case sets it. */
function texParams(c: { node: string; params: Record<string, unknown> }): Record<string, unknown> {
    const params = resolvedParams(c)
    if (c.node === "sdfShape" && params.stretch !== true) delete params.stretch
    return params
}

type ManifestInput = { file: string; tiles: boolean }
/** A port fed by another node's output (Material Preview's material). */
type ManifestNodeInput = { node: string; params: Record<string, unknown>; inputs: Record<string, ManifestInput> }

const manifestInputs = (inputs: Record<string, string>): Record<string, ManifestInput> =>
    Object.fromEntries(Object.entries(inputs).map(([port, name]) => [port, { file: `inputs/${name}.bin`, tiles: INPUTS[name].tiles }]))

interface ManifestCase {
    name: string
    node: string
    size: Size
    params: Record<string, unknown>
    inputs: Record<string, ManifestInput | ManifestNodeInput>
    output: { port: string; file: string; format: "rgba8" | "rgba32f"; tiles: boolean }
    tolerance: number
}

/** The manifest entry for a case, the output's tiles flag aside (the
 *  executor decides it; the GPU cases check it). */
function manifestCase(c: Case, outTiles: boolean): ManifestCase {
    return {
        name: `${c.node}/${c.name}`,
        node: c.node,
        size: caseSize(c),
        params: texParams(c),
        inputs: c.material
            ? { ...manifestInputs(c.inputs), "in-material": { node: "material", params: resolvedParams({ node: "material", params: c.material.params }), inputs: manifestInputs(c.material.inputs) } }
            : manifestInputs(c.inputs),
        output: { port: caseOutput(c), file: `${c.node}/${c.name}.bin`, format: caseFormat(c), tiles: outTiles },
        tolerance: c.tolerance ?? (caseFormat(c) === "rgba32f" ? FLOAT_TOLERANCE : 1),
    }
}

const isRecording = () => magerie.fs?.exists(repoPath("js/tests/fixtures/kernel-parity/.record")) ?? false

/** A float output against its RGBA32F baseline; recording writes it. */
function assertFloatOutput(textureId: string, name: string, tolerance: number): void {
    const rb = magerie.gpu!.readbackTextureFloat(textureId)
    if (!rb) throw new Error(`${name}: no float readback (not a float texture?)`)
    const path = repoPath(`js/tests/fixtures/kernel-parity/${name}.bin`)
    if (isRecording()) {
        const mk = magerie.fs!.mkdir(path.slice(0, path.lastIndexOf("/")), true)
        if (!mk.ok) throw new Error(mk.error.message)
        const wr = magerie.fs!.writeFileBuffer(path, rb.data.slice().buffer)
        if (!wr.ok) throw new Error(wr.error.message)
        return
    }
    const rd = magerie.fs!.readFileBuffer(path)
    if (!rd.ok) throw new Error(`${name}: no float baseline (record it: fixtures README)`)
    const want = new Float32Array(rd.value)
    expect(want.length).toBe(rb.data.length)
    // Liveness: what an 8-bit copy of the baseline would hold (clamped to 0..1,
    // then rounded) misses it by more than the tolerance, so the case tells a
    // float target from an 8-bit one. A distance in px is past 1 somewhere.
    let byteGap = 0
    for (const v of want) byteGap = Math.max(byteGap, Math.abs(v - Math.round(Math.min(1, Math.max(0, v)) * 255) / 255))
    expect(byteGap > tolerance ? "tells 8-bit apart" : `${name}: an 8-bit copy would pass (gap ${byteGap})`).toBe("tells 8-bit apart")
    let worst = 0, at = -1
    for (let i = 0; i < want.length; i++) {
        const d = Math.abs(want[i] - rb.data[i])
        if (!(d <= worst)) { worst = d; at = i }
    }
    expect(worst <= tolerance ? "within" : `${name}: max |d| ${worst} at float ${at} (pixel ${Math.floor(at / 4)}), over ${tolerance}`).toBe("within")
}

function readManifest(): { magerieCommit: string; cases: ManifestCase[] } {
    const rd = magerie.fs!.readFile(repoPath(MANIFEST_REL))
    if (!rd.ok) throw new Error(`no ${MANIFEST_REL}: record the baselines (fixtures README) to write it`)
    return JSON.parse(rd.value) as { magerieCommit: string; cases: ManifestCase[] }
}

describe("ojplay goldens - the manifest matches the cases", () => {
    test("every case's node, resolved params, inputs and output file are in manifest.json", () => {
        const manifest = readManifest()
        expect(/^[0-9a-f]{9,40}$/.test(manifest.magerieCommit)).toBe(true)
        expect(manifest.cases.length).toBe(CASES.length)
        const want = CASES.map((c, i) => manifestCase(c, manifest.cases[i]?.output.tiles ?? false))
        expect(manifest.cases).toEqual(want)
        // Liveness: both kinds of output are in the set.
        expect(new Set(manifest.cases.map(m => m.output.tiles)).size).toBe(2)
    })
    test("every input is its case's size", () => {
        const off = CASES.flatMap(c => [...Object.values(c.inputs), ...Object.values(c.material?.inputs ?? {})]
            .filter(n => inputSize(n).join("x") !== caseSize(c).join("x")).map(n => `${c.node}/${c.name} <- ${n}`))
        expect(off).toEqual([])
        // Liveness: a case off 32 x 32 is in the set.
        expect(CASES.some(c => caseSize(c)[0] !== W)).toBe(true)
    })
})

describeIf(isGPUAvailable(), "ojplay goldens - texture nodes against the Mac recording", () => {
    const gpu = () => createGPUContext()!
    const recorded = new Map<Case, boolean>()

    function upload(name: string): { textureId: string; out: NodeOutput } {
        const [w, h] = inputSize(name)
        const id = magerie.gpu!.createTextureFromRGBA(inputBytes(name), w, h) as unknown as string
        if (!id) throw new Error(`upload ${name} failed`)
        const handle = { id: `ojplay-${name}`, width: w, height: h, refCount: 1, textureId: id, isGPU: true as const, ...(INPUTS[name].tiles ? { tiles: true } : {}) }
        return { textureId: id, out: { type: "image", handle } as NodeOutput }
    }

    test("the inputs are what the manifest names", () => {
        for (const name of Object.keys(INPUTS)) {
            const { textureId } = upload(name)
            assertKernelOutput(textureId, `${DIR}/inputs/${name}`, { tolerance: 0 })
            gpu().releaseTexture(textureId)
        }
    })

    for (const c of CASES) {
        test(`${c.node}: ${c.name}`, async () => {
            // A node folded into another runs as it loads: the survivor, its
            // ports and params mapped (NodeDefinition.formerTypes).
            const former = getNodeRegistry().get(c.node as never) ? undefined : getNodeRegistry().formerType(c.node)
            const def = getNodeRegistry().get((former?.type ?? c.node) as never)!
            const port = (p: string) => former?.fold.ports?.[p] ?? p
            const ins: Record<string, { textureId: string; out: NodeOutput }> = Object.fromEntries(Object.entries(c.inputs).map(([p, name]) => [port(p), upload(name)]))
            // The material's maps share the uploads' textures, so they are
            // released after Material Preview has read them.
            const matIns: Record<string, { textureId: string; out: NodeOutput }> = {}
            if (c.material) {
                Object.assign(matIns, Object.fromEntries(Object.entries(c.material.inputs).map(([port, name]) => [port, upload(name)])))
                const matCtx = createMockContext({
                    gpu: gpu(),
                    outputSize: { width: W, height: H },
                    getInput: (port: string) => matIns[port]?.out ?? null,
                })
                const matOuts = await getNodeRegistry().get("material" as never)!.execute(resolvedParams({ node: "material", params: c.material.params }) as never, matCtx)
                const m = matOuts.find(p => p.portId === "out-material")?.output
                if (!m || m.type !== "material") throw new Error(`material gave ${m?.type ?? "nothing"}`)
                ins["in-material"] = { textureId: "", out: m }
            }
            const [w, h] = caseSize(c)
            const ctx = createMockContext({
                gpu: gpu(),
                outputSize: { width: w, height: h },
                getInput: (port: string) => ins[port]?.out ?? null,
            })
            const params = former
                ? { ...(def.getDefaultParams() as Record<string, unknown>), ...former.fold.params(resolvedParams(c)) }
                : resolvedParams(c)
            const outs = await def.execute(params as never, ctx)
            const o = outs.find(p => p.portId === caseOutput(c))?.output
            if (!o || o.type !== "image" || !o.handle.isGPU) throw new Error(`${c.node} gave ${o?.type ?? "nothing"}`)
            expect([o.handle.width, o.handle.height]).toEqual([w, h])
            if (caseFormat(c) === "rgba32f") assertFloatOutput(o.handle.textureId, `${DIR}/${c.node}/${c.name}`, c.tolerance ?? FLOAT_TOLERANCE)
            else assertKernelOutput(o.handle.textureId, `${DIR}/${c.node}/${c.name}`, { tolerance: c.tolerance ?? 1 })
            // The pipeline marks a keepsTiles node's output as tiling when its
            // inputs all tile (applyKeepsTiles); this calls execute() alone,
            // so it applies the same rule.
            const inputsTile = Object.values({ ...c.inputs, ...c.material?.inputs }).every(n => INPUTS[n].tiles)
            const tiles = o.handle.tiles ?? (def.keepsTiles === true && inputsTile)
            if (isRecording()) {
                recorded.set(c, tiles)
                if (recorded.size === CASES.length) {
                    const cases = CASES.map(k => manifestCase(k, recorded.get(k)!))
                    // magerieCommit: fill in the main recorded on by hand.
                    const wr = magerie.fs!.writeFile(repoPath(MANIFEST_REL), JSON.stringify({ magerieCommit: "FILL-ME", cases }, null, 2) + "\n")
                    if (!wr.ok) throw new Error(wr.error.message)
                }
            } else {
                expect(tiles).toBe(readManifest().cases.find(m => m.name === `${c.node}/${c.name}`)!.output.tiles)
            }
            // Every output, not only the one held (Shape's Distance, Tile Grid's three).
            for (const p of outs) if (p.output.type === "image" && p.output.handle.isGPU) gpu().releaseTexture(p.output.handle.textureId)
            for (const i of [...Object.values(ins), ...Object.values(matIns)]) if (i.textureId) gpu().releaseTexture(i.textureId)
        })
    }
})
