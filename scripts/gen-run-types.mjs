#!/usr/bin/env node
// gen-run-types.mjs: the build script's .d.ts (magerie run --types), written
// from the declarations the app itself compiles against.
//
// A build script calls the mesh ops as methods (node.mesh.inset({ ... })).
// Their records are the MeshOp union in js/src/magerie-mesh.d.ts, so this
// copies that union and the types it names into
// assets/terminal/bin/magerie-run.d.ts and derives the methods from it with a
// mapped type: a new op is in the script's types the moment it is in the
// union. Every declaration in the js/src/magerie-*.d.ts siblings that a
// copied one names is copied too, transitively (the rig's types live in
// magerie-rig.d.ts), so the file never names a type it lacks (#1329).
// The rest of the file (board, picture, save, a node) is the header
// below, by hand: it is the runner's own surface (js/src/mcp/scriptPrelude.ts).
//
//   node scripts/gen-run-types.mjs            write the file
//   node scripts/gen-run-types.mjs --check    gate: exit 1 when it is stale,
//                                             or when a script referencing it
//                                             does not compile

import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync, readdirSync } from "node:fs"
import { join, dirname } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const SOURCE = join(ROOT, "js/src/magerie-mesh.d.ts")
const OUT = join(ROOT, "assets/terminal/bin/magerie-run.d.ts")
const COPIED = ["MeshShape", "MeshPrimitiveSettings", "MeshWeights", "MeshOp", "MeshOrigin", "MeshInfo", "MeshElements", "MeshArrays", "MeshPose", "MeshCamera", "MeshSelectKind", "MeshCheck"]

// The mesh file first, then its siblings in name order: the copy's order.
const SIBLINGS = [SOURCE, ...readdirSync(join(ROOT, "js/src"))
    .filter(n => /^magerie-.*\.d\.ts$/.test(n)).sort().map(n => join(ROOT, "js/src", n)).filter(p => p !== SOURCE)]
/** Each top-level exported type or interface in the siblings, by name: its chunk. */
const declared = new Map()
for (const file of SIBLINGS) {
    const chunks = readFileSync(file, "utf8").replace(/\r\n/g, "\n").split(/\n{2,}/)
    for (const c of chunks) {
        for (const m of c.matchAll(/^export (?:type|interface) (\w+)\b/gm)) {
            declared.set(m[1], declared.has(m[1]) ? null : c)
        }
    }
}
const declarationOf = (name) => {
    const found = declared.get(name)
    if (!found) {
        console.error(`gen-run-types: expected one declaration of ${name} in the js/src/magerie-*.d.ts files, found ${found === null ? "more than one" : "none"}.`)
        process.exit(1)
    }
    return found
}
// COPIED, then each name a copied declaration's code uses (comments left
// out), in the order first met.
const order = [...COPIED]
for (let i = 0; i < order.length; i++) {
    const code = declarationOf(order[i]).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")
    for (const m of code.matchAll(/\b[A-Z]\w*\b/g)) {
        if (declared.has(m[0]) && !order.includes(m[0])) order.push(m[0])
    }
}
// A chunk that declares two names is copied once.
const copied = [...new Set(order.map(declarationOf))].map(c => c.replace(/^export (type|interface) /gm, "$1 "))

// The blend modes a layer takes, from the layer stack's own type.
const LAYER_SOURCE = join(ROOT, "js/src/node-types/types/layer.ts")
const blendChunk = readFileSync(LAYER_SOURCE, "utf8").replace(/\r\n/g, "\n").split(/\n{2,}/)
    .filter(c => /^export type BlendMode =/m.test(c))
if (blendChunk.length !== 1) {
    console.error(`gen-run-types: expected one BlendMode in js/src/node-types/types/layer.ts, found ${blendChunk.length}.`)
    process.exit(1)
}
copied.push(blendChunk[0].replace(/^export type BlendMode =/m, "type LayerBlendMode =").replace(/^\/\*\*[\s\S]*?\*\/\n/m, "/** The blend modes an Image's layer takes. */\n"))

const HEADER = `// magerie-run.d.ts: what a build script sees.
//
//   magerie run build.js [-o out.mage] [-i instance] [-- args]
//
// The script is a function body: \`return\` is its result. A script with an
// import or export statement is an ES module instead, its default export the
// result: it imports files beside it or under its folder by a relative path
// (import { tube } from "./kit.js"), nothing absolute, nothing above its
// folder, nothing from the network. Either way it runs to the end
// as one undo step, or not at all: an uncaught error puts the board back.
// Twelve names: board, picture (picture.sheet, .compare, .edges), pixels, stats,
// exportImage, save, readFile, listFolder, writeFile, args, console (log, warn,
// error) and magerie (ops, generators). Nothing else of the app is reachable.
//
// Every call answers before the next line runs: there is no await, and
// nothing here returns a Promise. A call that reads a node's output
// (picture, exportImage, mesh.export) first runs the board up to that node,
// so a script reads top to bottom: wire, model, export. A call that could
// only answer later (a video frame's picture, a node waiting on a download)
// is refused with its reason, naming the node. A refused call throws an Error a script may
// catch. Two limits cannot be caught: 60 s of wall clock and 20000 calls
// into the app (run_script's timeoutSec and maxCalls raise them).

// Generated by scripts/gen-run-types.mjs from js/src/magerie-mesh.d.ts.
// Lengths are metres, angles degrees. Ids, never indices.
`

const BODY = `
/** What mesh.info() answers: the counts, the bounds, the content hash, the selection. */
type MeshSnapshot = Omit<MeshInfo, "revision" | "contentRevision" | "valid"> & { nodeId: string }

/** What an op answers. \`made\` holds the ids it made, so the next line uses
 *  them without reading the mesh again. */
interface MeshResult {
  op: string
  made: { verts: number[]; edges: number[]; faces: number[] }
  /** The mesh after the op. */
  mesh?: MeshSnapshot
  /** After export: the file written. */
  exported?: Array<{ filePath: string; bytes: number; vertices: number; triangles: number; textured: boolean; joints?: number; clips?: number; keys?: number; unweighted?: number }>
}

type MeshRecord<K extends MeshOp["op"]> = Extract<MeshOp, { op: K }> extends infer R ? R extends unknown ? Omit<R, "op"> : never : never

/** Every op of the mesh tool is a method that takes the op's record without \`op\`. */
type MeshOps = {
  [K in MeshOp["op"]]: {} extends MeshRecord<K> ? (record?: MeshRecord<K>) => MeshResult : (record: MeshRecord<K>) => MeshResult
}

interface ScriptMesh extends Omit<MeshOps, "join" | "shell"> {
  /** A second skin (hair, a beard). By attribute: \`by\`. Or by rule:
   *  \`rule\` is a function of a place [x, y, z] in metres; the shell covers
   *  where it is at or over \`at\` (default 0.5), and its edge is found on
   *  the rule itself between two vertices (halved 12 times), so it sits on
   *  the rule's line however coarse the mesh. \`liftRule\`, the same, scales
   *  \`lift\` a vertex. Each rule is also written as an attribute (\`by\`,
   *  default "shell"; \`liftBy\`, default "shell-lift"). */
  shell(record: Omit<MeshRecord<"shell">, "by"> & { by?: string; rule?: (place: [number, number, number]) => number; liftRule?: (place: [number, number, number]) => number }): MeshResult
  /** Another Mesh node's mesh added as its own piece; \`from\` is the node or its id. */
  join(record: Omit<MeshRecord<"join">, "from" | "data"> & { from: ScriptNode | string }): MeshResult
  /** Writes the mesh as binary glTF. A relative path is from the script's folder. */
  export(record: { filePath: string; thin?: number; attributes?: string[] }): MeshResult
  info(): MeshSnapshot
  /** Every vertex, edge and face, with ids. */
  elements(): MeshElements
  /** The mesh's health over the shown parts (\`hidden: true\` counts the
   *  hidden ones too), as held and welded across parts; with \`symmetry\`
   *  the pairing across that plane. */
  check(at?: { symmetry?: "x" | "y" | "z"; hidden?: boolean }): MeshCheck
  /** The vertices in bulk: flat typed arrays, a row a vertex, in one order. */
  arrays(): MeshArrays
  /** The skin at \`time\` seconds of a clip (no clip: at rest): every
   *  vertex's place in arrays()' order, and each joint's world matrix. */
  posed(at?: { clip?: string; time?: number; frame?: number }): MeshPose
  /** The mesh's bake maps as numbers, to paint by rule: each map asked for
   *  (default position and normal) is a Float32Array, 4 numbers a texel,
   *  row 0 the top of the picture (v = 1); texel (x, y) starts at
   *  (y * size + x) * 4. The fourth number is 1 where a face or its bleed
   *  covers the texel, 0 elsewhere. position: metres. normal: the unit
   *  normal. occlusion: 1 open, 0 shut. island: where in its island's box
   *  (first two), which island (third). part: the face's part (first).
   *  \`size\` 16 to 1024 (default 256); the rest as the Bake node's. */
  bake(options?: { maps?: Array<"position" | "normal" | "occlusion" | "island" | "part">; size?: number; bleed?: number; samples?: number; distance?: number }): MeshBake
}

interface MeshBake {
  size: number
  triangles: number
  islands: number
  position?: Float32Array
  normal?: Float32Array
  occlusion?: Float32Array
  island?: Float32Array
  part?: Float32Array
}

interface ScriptNode {
  readonly id: string
  readonly type: string
  /** The node's label, the title the person sees: a node they added has its
   *  kind's name ("Noise") until they rename it. Absent for a node with no
   *  label, such as one this run added without a \`name\`. */
  readonly name?: string
  /** An exported proxy's way: "in" (it feeds the level) or "out". An input
   *  and an output proxy may share a name, as a node's ports do. */
  readonly direction?: "in" | "out"
  /** Sets params by the node's own keys. Returns the node. */
  set(params: Record<string, unknown>): this
  /** The node's params now. */
  get(): Record<string, unknown>
  /** An Image node's layer edit by the board's own layer action: one undo
   *  step in the node's History, as the person's own edit makes. An Image's
   *  \`layers\` are not changed through set(), which takes them only as they
   *  are. Layer ids are in get().layers; index 0 is the bottom layer. A
   *  refused op throws with the reason (the only layer, a Merge Down that
   *  would change the picture). Returns the node. */
  layer(op: LayerOp): this
}

type LayerOp =
  | { type: "select"; layerId: string }
  | { type: "add" }
  | { type: "duplicate"; layerId: string }
  | { type: "delete"; layerId: string }
  | { type: "reorder"; fromIndex: number; toIndex: number }
  | { type: "rename"; layerId: string; name: string }
  | { type: "toggleVisible"; layerId: string }
  | { type: "toggleLocked"; layerId: string }
  | { type: "toggleAlphaLock"; layerId: string }
  | { type: "toggleClippingMask"; layerId: string }
  /** 0 to 1. */
  | { type: "setOpacity"; layerId: string; opacity: number }
  | { type: "setBlendMode"; layerId: string; blendMode: LayerBlendMode }
  /** A Subgraph node on the board, one image in and one out; null takes it off. */
  | { type: "setFilter"; layerId: string; filterNodeId: string | null }
  | { type: "mergeDown"; layerId: string }

interface MeshNode extends ScriptNode {
  readonly mesh: ScriptMesh
}

/** A node, its id, or [node, portId] to name the port. A bare node means its
 *  first output (as \`from\`) or first input (as \`to\`). */
type ScriptEnd = ScriptNode | string | [ScriptNode | string, string]

/** A node's params, by its own keys. Two more ride along: \`name\`, the
 *  node's label, and \`position\` on the board. Without a position, the node
 *  fits the visible board when there is room, or lands to the right. */
/** position { x, y } is the node's place on the board; a number is the
 *  node's own param of that name (Histogram Scan's position). */
type AddParams = Record<string, unknown> & { name?: string; position?: { x: number; y: number } | number }

declare const board: {
  /** A new node of a registered type ("mesh", "noise", "blur", ...). */
  add(type: "mesh", params?: AddParams): MeshNode
  add(type: string, params?: AddParams): ScriptNode
  /** A new Image node holding these pixels: straight (not premultiplied)
   *  RGBA, 4 bytes a pixel, row 0 the top. \`size\` is a square's side, or
   *  give \`width\` and \`height\`. Onto a mesh it goes through a Material node:
   *  const skin = board.add("material"); board.connect(picture, [skin, "in-albedo"]); board.connect(skin, mesh). */
  addPicture(picture: { size?: number; width?: number; height?: number; rgba: Uint8Array | Uint8ClampedArray; name?: string; position?: { x: number; y: number } }): ScriptNode
  /** A wire. Refused with the reason when the ports do not fit. */
  connect(from: ScriptEnd, to: ScriptEnd): void
  /** A node already on the board, by its id or its name (the label the
   *  person sees), at the level the script edits. Throws an Error naming the
   *  nodes there when none matches, or listing the ids when several share
   *  the name; \`direction\` picks between an input and an output proxy of
   *  one name. A Mesh node's has \`mesh\`. */
  node(idOrName: string, options?: { direction?: "in" | "out" }): ScriptNode | MeshNode
  /** Every node at that level, or only those of a type, a name or a way. */
  nodes(filter?: { type?: string; name?: string; direction?: "in" | "out" }): Array<ScriptNode | MeshNode>
}

/** A PNG of what the node makes. With \`file\` it is written there; without,
 *  it comes back with the run's result. A Mesh node, or a Modifier (Bevel, Set
 *  Material, ...), is drawn from \`view\`;
 *  "uv" is its UV layout over the material's picture. */
declare function picture(node: ScriptNode | string | [ScriptNode, string], options?: {
  /** A Mesh node: a named view, or a camera. A camera's \`frame\`, a box
   *  { min, max } in metres, aims it at the box and fits the box's outline as seen
   *  from that yaw and pitch, a twentieth to spare, straight on
   *  (orthographic) unless \`ortho: false\`: a head alone, from any yaw. */
  view?: "iso" | "front" | "back" | "left" | "right" | "top" | "bottom" | "uv" | (Partial<MeshCamera> & { frame?: { min: [number, number, number]; max: [number, number, number] } })
  /** A Mesh node: drawn at this many times the size and averaged down (2,
   *  the default, 4, 8 or 16). A 40 px picture at 8 is 320 px averaged 8 by 8. */
  oversample?: 2 | 4 | 8 | 16
  /** A Mesh node: every edge as a line over the surface. */
  wire?: boolean
  /** A Mesh node: a UV checker in place of the material's picture. */
  checker?: boolean
  /** A Mesh node: drawn posed, at \`time\` seconds (default 0) of this clip of its rig. */
  clip?: string
  /** Longest edge in pixels. Default 1024. */
  size?: number
  file?: string
  /** One output of a multi-output node, such as "out-r"; the node's first
   *  by default. An op's member ([node, port], a split's .r) names it too. */
  port?: string
  time?: number
}): { nodeId: string; width: number; height: number; filePath?: string; camera?: MeshCamera }

/** A node's picture as numbers, for reading and measuring (statistics, a
 *  check by numbers, a LUT lattice): image work belongs in nodes. Straight
 *  RGBA, 4 bytes a pixel, row 0 the top, pixel (x, y) at (y * width + x) * 4,
 *  the layout board.addPicture takes. The values are as Magerie holds them
 *  (8-bit sRGB, the numbers exportImage writes into a PNG); where alpha is
 *  low the colour is rounded, as Magerie keeps colour times alpha, and where
 *  it is 0 the pixel reads 0, 0, 0, 0. The board runs up to the node first.
 *  An image or a drawing is read at its own size, or scaled down so its
 *  longest side is \`size\`; a Mesh node is drawn as picture() draws it, a
 *  square of \`size\` (default 1024). Up to 4096 a side: a bigger picture is
 *  refused, naming the size to give. size: 256 is the cheap read for
 *  statistics. */
declare function pixels(node: ScriptNode | string | [ScriptNode, string], options?: {
  size?: number
  port?: string
  /** A drawing's clock, or a Mesh node's place in \`clip\`, in seconds. */
  time?: number
  /** A Mesh node, as picture() takes them. */
  view?: "iso" | "front" | "back" | "left" | "right" | "top" | "bottom" | "uv" | (Partial<MeshCamera> & { frame?: { min: [number, number, number]; max: [number, number, number] } })
  oversample?: 2 | 4 | 8 | 16
  wire?: boolean
  checker?: boolean
  clip?: string
}): { width: number; height: number; format: "rgba8"; colorSpace: "srgb"; rgba: Uint8Array }
/** A picture file as it stores it, whole: the numbers in the file, no
 *  colour conversion, low alpha keeping its colour, the file's orientation
 *  applied. \`colorSpace\` names the space of those numbers: "srgb" (an sRGB
 *  profile or none), "display-p3" or "other". The path follows readFile's
 *  rule. Up to 4096 a side; a CMYK, Lab or floating-point picture is
 *  refused. pixels({ file: "photo.png" }). */
declare function pixels(picture: { file: string }): { width: number; height: number; format: "rgba8"; colorSpace: "srgb" | "display-p3" | "other"; rgba: Uint8Array }

/** A picture a check reads: a node (or one output, [node, port]), or a
 *  picture file in the script's folder, read whole. */
type CheckPicture = ScriptNode | string | [ScriptNode, string] | { file: string }
/** Where a check reads (stats, compare, edges). \`mask\` is a picture (a
 *  node read at the source's size, or a file of its size: a pixel counts
 *  where its luma x alpha is at least half) or a channel rule: clauses like
 *  "r > 1.25*g and l < 0.8" (channels r g b a, l luma, s saturation, v
 *  value, each 0 to 1, h hue in degrees). \`box\` is in the read picture's
 *  pixels; mask and box together intersect. \`regions\` measure each named
 *  selection inside the mask; \`rows\` / \`columns\` split it into that many
 *  bands. A file reads whole: size, port and the look are for a node (size
 *  256 unless given). Everything is measured in the app, on the CPU: no
 *  pixel comes into the script, and nothing leaves the machine. */
interface CheckWhere {
  mask?: CheckPicture | string
  box?: { x: number; y: number; width: number; height: number }
  regions?: Record<string, { mask?: CheckPicture | string; box?: { x: number; y: number; width: number; height: number } }>
  rows?: number
  columns?: number
  size?: number
  port?: string
  time?: number
  view?: SheetView
  oversample?: 2 | 4 | 8 | 16
  wire?: boolean
  checker?: boolean
  clip?: string
}
interface PictureStats {
  /** The pixels the check read (the mask's, the box's). */
  n: number
  /** The share at least half opaque. */
  cover: number
  /** The mean colour of the pixels that are not clear; rgb the same, 0 to 1. */
  mean: string | null
  rgb: [number, number, number] | null
  /** The mean alpha, 0 to 1. */
  alpha: number
  /** Luma quantiles, 0 to 1, Rec. 601 as the nodes read luma. */
  value: { min: number; p10: number; p50: number; p90: number; max: number } | null
  /** The mean hue in degrees, weighted by chroma; null when grey. */
  hue: number | null
  /** HSV saturation, 0 to 1. */
  sat: { mean: number; p10: number; p50: number; p90: number } | null
}
interface PictureCompare {
  n: number
  /** The share whose largest channel step is over threshold (default 0). */
  changed: number
  /** The mean step of R, G and B, 0 to 1: numpy's
   *  np.abs(a - b)[..., :3].mean() / 255. */
  meanDiff: number
  /** Each channel's mean step, 0 to 1. */
  channels: { r: number; g: number; b: number; a: number }
  /** Per pixel its largest channel step, averaged, 0 to 1. */
  meanMaxStep: number
  /** The largest channel step anywhere, 0 to 1. */
  maxDiff: number
  /** The mean luma of b minus a's. */
  valueShift: number
  /** Round the changed pixels; null when none changed. */
  box: { x: number; y: number; width: number; height: number } | null
}
interface PictureEdges {
  n: number
  /** Sobel magnitude / 4 of the luma, 0 to 1 (numpy's linear percentiles). */
  sobel?: { p50: number; p90: number; p99: number; max: number }
  /** The share over the \`hard\` level asked (a reference's sobel.p99). */
  hard?: number
  /** Over pixels whose 4x4 contrast passes \`contrast\`: the largest one-pixel
   *  step in their 3x3 over a third of the contrast. 1 a ramp, 3 one step. */
  sharp?: number
  /** Bands running along rows (U) or columns (V): high is bars, stair steps. */
  streakU?: number
  streakV?: number
  /** The share whose 5x5 deviation is under \`flatStd\`. */
  flat?: number
  /** Deviation of the luma's band-pass, 1.5 to 5 pixels and 2.5 to 8, 0 to 1. */
  blotch?: number
  blotchLarge?: number
}
type Checked<T> = T & {
  width: number
  height: number
  /** One per band, top to bottom / left to right, with where it starts. */
  rows?: Array<T & { y: number; height: number }>
  columns?: Array<T & { x: number; width: number }>
  regions?: Record<string, T>
}
/** A picture's numbers, to check it without looking, read as pixels() reads
 *  it. seam (the whole picture only): how far opposite edges differ, 0 to 1
 *  (near 0 tiles cleanly).
 *  stats(rock) -> { cover: 1, mean: "#6b6559", value: { min, p10, p50, p90, max }, seam: 0.01, ... }
 *  stats({ file: "ref.png" }, { mask: "r > 1.25*g", rows: 4 }) -> the reddish pixels, and each quarter's */
declare function stats(picture: CheckPicture, options?: CheckWhere): Checked<PictureStats> & { seam?: number }
declare namespace picture {
  /** Where two pictures of one size differ: the share changed, and per region
   *  and band. picture.compare({ file: "run1.png" }, { file: "run2.png" }, { columns: 4, threshold: 2 / 255 }) */
  function compare(a: CheckPicture, b: CheckPicture, options?: CheckWhere & { threshold?: number }): Checked<PictureCompare>
  /** Hard edges, steps, streaks, flat patches and blotches inside a mask: the
   *  game's judge's hfedge measures, number for number. \`erode\` shrinks
   *  each selection that many pixels first; \`stretch\` reads streaks, flat and
   *  blotch on the selection's crop with rows stretched that many times (a UV
   *  island stretched on the model). picture.edges({ file: "skin.png" }, { mask: { file: "palm.png" }, erode: 1, stretch: 2.9, hard: 0.135 }) */
  function edges(picture: CheckPicture, options?: CheckWhere & { erode?: number; stretch?: number; hard?: number; contrast?: number; flatStd?: number }): Checked<PictureEdges>
}

type SheetView = "iso" | "front" | "back" | "left" | "right" | "top" | "bottom" | "uv" | (Partial<MeshCamera> & { frame?: { min: [number, number, number]; max: [number, number, number] } })
/** A cell's label: text (a line break starts a line), or its lines, each
 *  text or { text, colour: "#rrggbb" } (a red line for a failing check). A
 *  line too long for its cell runs on to the next label in its row. */
type SheetLabel = string | Array<string | { text: string; colour?: string }>
/** \`port\` (or a member, [node, port]) pictures that output of a
 *  multi-output node: a split's R cell beside its G. */
/** A part of a picture, in its pixels from the top left. */
interface SheetCrop { x: number; y: number; width: number; height: number }
interface SheetCell { node: ScriptNode | string | [ScriptNode, string]; port?: string; view?: SheetView; label?: SheetLabel; crop?: SheetCrop; zoom?: number; oversample?: 2 | 4 | 8 | 16; wire?: boolean; checker?: boolean; clip?: string; time?: number }
/** A picture file's cell: from the script's folder, as pixels({ file }) reads. */
interface SheetFileCell { file: string; label?: SheetLabel; crop?: SheetCrop; zoom?: number }
declare namespace picture {
  /** A contact sheet: several pictures in one PNG, square cells of
   *  \`size\` pixels (default 256), each drawn as picture() draws it, its
   *  \`label\` under it. A Mesh node takes the view and the look; any other
   *  node (a texture, a drawing) is its picture fitted into the square, and
   *  takes neither: picture.sheet({ nodes: [rock, bark], labels: ["rock", "bark"], size: 256 }).
   *  With no \`views\`, a mesh is drawn from iso. Either \`nodes\` and \`views\` (a row a node, a
   *  column a view, labelled "<labels[row]> <view name>"; oversample, wire
   *  and checker go to every cell), or \`cells\`, the rows spelled out (null
   *  leaves a cell empty). \`background\` is "#rrggbb" (default "#262626");
   *  \`gap\` the pixels between cells (default 8); \`labelAlign\` "left" (the
   *  default) or "centre", every label alike. At most 4096 px a side.
   *  \`cells\` in the answer says where each landed.
   *  A picture file is a cell too ({ file } in \`nodes\` or \`cells\`). A
   *  picture's cell may show \`crop\`, a part of it, and \`zoom\` (1-16),
   *  each pixel a zoom x zoom block, unblurred, centred, not fitted: the cell
   *  must hold it. \`blind: true\` shuffles the cells, labels them A, B, C and
   *  answers \`key\` (each letter's label, else its node or file), which the
   *  sheet does not show; \`seed\` repeats a shuffle. A Text Image node makes
   *  a title cell:
   *  picture.sheet({ nodes: [{ file: "run1.png" }, { file: "run2.png" }], crop: { x: 96, y: 40, width: 64, height: 64 }, zoom: 2, size: 128, blind: true }).key */
  function sheet(sheet: {
    nodes?: Array<ScriptNode | string | [ScriptNode, string] | { file: string }>
    views?: SheetView[]
    labels?: string[]
    cells?: Array<Array<SheetCell | SheetFileCell | null>>
    /** With \`nodes\`: every cell's crop and zoom. */
    crop?: SheetCrop
    zoom?: number
    blind?: boolean
    seed?: number
    size?: number
    gap?: number
    background?: string
    labelAlign?: "left" | "centre"
    oversample?: 2 | 4 | 8 | 16
    wire?: boolean
    checker?: boolean
    file?: string
  }): { width: number; height: number; filePath?: string; key?: Record<string, string>; cells: Array<Array<{ nodeId?: string; file?: string; x: number; y: number; size: number; camera?: MeshCamera } | null>> }
}

/** The node's image at full size (.png .jpg .webp .tif .exr). */
declare function exportImage(node: ScriptNode | string, file: string, options?: { format?: string; quality?: number }): { filePath: string; format: string; width: number; height: number }
/** Pixels as a file (.png .jpg .webp .tif): straight RGBA, 4 bytes a
 *  pixel, row 0 the top, written exactly as given, so pixels({ file })
 *  reads back every byte, the colour under any alpha included. A .jpg
 *  takes opaque pixels only (\`quality\` 1-100, default 90); a .webp is
 *  lossless. \`colorSpace\` "display-p3" tags the file as Display P3. */
declare function exportImage(picture: { width: number; height: number; rgba: Uint8Array }, file: string, options?: { format?: string; quality?: number; colorSpace?: "srgb" | "display-p3" }): { filePath: string; format: string; width: number; height: number }

/** Saves the board: to \`file\` (.mage), or to the file it already has. */
declare function save(file?: string): { filePath?: string }

/** The text (UTF-8) of a file in the script's own folder or under it, by a
 *  relative path: readFile("data/rings.json"). An absolute path, a path that
 *  climbs out (..), a hidden file and a link that leads out of the folder
 *  are refused; so is a file over 16 MB. JSON.parse it for data. In an
 *  extension, a full path in a folder the person allowed is read too; one
 *  outside asks them. With { bytes: true }, the file's bytes as they are
 *  (a picture file, a .cube, a binary format), under the same rules:
 *  readFile("lut.bin", { bytes: true }). */
declare function readFile(path: string, options?: { bytes?: false }): string
declare function readFile(path: string, options: { bytes: true }): Uint8Array

/** One level of a folder: the script's own folder with none given, or one
 *  under it by a relative path: listFolder("frames"). Entries come in name
 *  order (case aside), hidden ones left out, each with the path readFile
 *  takes back: readFile(listFolder("frames")[0].path). Paths follow
 *  readFile's rule. In an extension, a full path in a folder the person
 *  allowed is listed too, with full paths; one outside asks them. */
declare function listFolder(folder?: string): Array<{ name: string; path: string; folder: boolean }>

/** Where an op takes an image: a node (its first output) or [node, port]. */
type ScriptImageArg = ScriptNode | [ScriptNode, string]
/** One of the JavaScript node's calls (magerie://docs/script-api), spelled
 *  the same: leading images, then a kind string, a primary number and an
 *  options object, as there. Here it makes its node on the board, wired,
 *  with the params the call named, and returns the node. A multi-output op
 *  returns { output: [node, port] } (scatter: image, id, random); sdfShape
 *  returns the node with .image and .sdf.
 *  const n = magerie.generators.noise("voronoi", 3, { scale: 5, tile: true })
 *  const b = magerie.ops.blur(n, 4); picture(b, { file: "b.png" }) */
type ScriptOpCall = (...args: Array<ScriptImageArg | string | number | Record<string, unknown> | undefined>) => ScriptNode & Record<string, [ScriptNode, string]>
declare const magerie: { ops: Record<string, ScriptOpCall>; generators: Record<string, ScriptOpCall> }

/** Writes \`text\` (UTF-8) to \`file\`: a .json, .txt, .csv, .md, .xml, .cube, .gpl, .hex or .pal file,
 *  replacing one of that name (in an extension's run, the old one goes to the
 *  Trash first). A relative path is from the script's folder.
 *  Paths follow exportImage's rule: no hidden or system folder, no app data;
 *  so is a text over 16 MB. JSON.stringify data first. */
declare function writeFile(file: string, text: string): { filePath: string }

/** What followed \`--\` on the command line. */
declare const args: string[]
`

const out = `${HEADER}\n${copied.join("\n\n")}\n${BODY}`

/** A one-line script referencing the file, compiled strict: the errors, or []. */
async function compileErrors(dts) {
    const ts = (await import(pathToFileURL(join(ROOT, "js/node_modules/typescript/lib/typescript.js")).href)).default
    const dir = mkdtempSync(join(tmpdir(), "run-types-"))
    try {
        writeFileSync(join(dir, "magerie-run.d.ts"), dts)
        writeFileSync(join(dir, "probe.ts"), `/// <reference path="./magerie-run.d.ts" />\nboard.node("Rock")\n`)
        const program = ts.createProgram([join(dir, "probe.ts")], {
            noEmit: true, strict: true, target: ts.ScriptTarget.ES2020, lib: ["lib.es2020.d.ts"], types: [],
        })
        return ts.getPreEmitDiagnostics(program).map(d => {
            const where = d.file && d.start !== undefined ? `magerie-run.d.ts:${d.file.getLineAndCharacterOfPosition(d.start).line + 1}: ` : ""
            return where + ts.flattenDiagnosticMessageText(d.messageText, "\n")
        })
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}

if (process.argv.includes("--check")) {
    const current = existsSync(OUT) ? readFileSync(OUT, "utf8").replace(/\r\n/g, "\n") : ""
    if (current !== out) {
        console.error("assets/terminal/bin/magerie-run.d.ts is stale. Fix: node scripts/gen-run-types.mjs")
        process.exit(1)
    }
    const errors = await compileErrors(out)
    if (errors.length > 0) {
        console.error(`assets/terminal/bin/magerie-run.d.ts does not compile (${errors.length} errors), so a build script that references it fails in our file:`)
        for (const e of errors.slice(0, 10)) console.error("  " + e)
        console.error("Fix: name the missing declaration in js/src/magerie-mesh.d.ts, or add it to COPIED, then node scripts/gen-run-types.mjs")
        process.exit(1)
    }
    console.log("magerie-run.d.ts is current and compiles")
} else {
    writeFileSync(OUT, out)
    console.log(`wrote ${OUT}`)
}
