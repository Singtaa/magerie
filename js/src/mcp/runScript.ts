// run_script: a whole build script against the board, as one undo step
// (docs/design/3d-pipeline.md section 5). The script runs in a JS context of
// its own (magerie.script.run) and reaches the app only through the host
// below, which answers four kinds of call with JSON: a tool from the short
// list, a resource read, a console line, a place for a new node. So a script
// can do what those tools can, under their path policy, and nothing else.
//
// All or nothing: a script that fails leaves the board as it found it
// (runAsOneStepOrNone). Files it wrote before failing stay on disk and are
// named in the failure.

import { runAsOneStepOrNoneMade } from "../actions"
import { getNodeRegistry, getCodeSource, classifyExportedPrimitive } from "../nodes"
import type { MeshOp, ScriptHostAnswer } from "../magerie"
import type { AccessOptions, ContentBlock, MCPContext, PathCaller, PixelsRequest, ResourceHandler, SandboxOutcome, SandboxSpec, ScriptWhere, ToolCallResult, ToolHandler } from "./types"
import { PRELUDE_NAME, SCRIPT_PARAMS, SCRIPT_PRELUDE } from "./scriptPrelude"
import { resolveWindowId } from "./toolResults"
import { resolveNodeArg } from "./nodeArg"
import { PIXELS_MAX_SIDE } from "./pixelsRead"
import { access, asCaller, endingsOf, extensionOf, whereLeads } from "./pathPolicy"
import { runCodeFor } from "./codeRun"
import { scriptOpCall, scriptOpTable } from "./scriptOps"

/** Every mesh op is a method of `node.mesh`. Keyed by the op union, so a new
 *  op that is not listed here does not compile. `export` is the mesh tool's
 *  own closing op. */
const MESH_OPS: Record<MeshOp["op"] | "export" | "takeInput", true> = {
    primitive: true, bodyPart: true, transform: true, clear: true, select: true,
    uv: true, pack: true, seam: true, unwrap: true, uvTransform: true, shade: true, normals: true, part: true, parts: true, splitAtLoops: true, slots: true, import: true, build: true, loft: true, weights: true, paintWeights: true, attribute: true, skeleton: true, clip: true,
    addJoint: true, moveJoints: true, renameJoint: true, parentJoint: true, jointMotion: true, removeJoints: true, skeletonTemplate: true, controls: true, pose: true, hold: true, newClip: true, key: true, clipSettings: true, conformSkeleton: true, bind: true, bindParts: true, partFrame: true, applyFrame: true, markSocket: true, attachPart: true,
    join: true, shell: true, extrude: true, inset: true, bevel: true, loopCut: true, merge: true, bridge: true, dissolve: true, delete: true, trisToQuads: true, triangulate: true, mirror: true, symmetrize: true, snapSymmetry: true, checkBody: true, uvFlip: true,
    fill: true, flip: true, duplicate: true, subdivide: true, connect: true, knife: true, edgeSlide: true,
    shrinkFatten: true, smooth: true, relax: true, vertexSlide: true,
    subdivideSurface: true, displace: true, damage: true, decimate: true,
    retargetClip: true, retime: true, clipLayer: true, layerKey: true, export: true,
    // The board's, not the engine's: a held node takes its waiting input (#1449).
    takeInput: true,
}
export const SCRIPT_MESH_OPS = Object.keys(MESH_OPS)

/** Why a script's board.add or node.set is refused for a param key the node
 *  type does not have, or null: a key nobody reads would leave the node on
 *  its default with no word (`noiseType` for a noise node's `type`).
 *  A code node is left alone: its code declares params no schema
 *  holds. So is a node the script did not make, whose type is not known here. */
function unknownParams(action: Record<string, unknown> | undefined, made: ReadonlyArray<{ id: string; type: string }>): string | null {
    if (!action || (action.action !== "addNode" && action.action !== "setParams")) return null
    const type = action.action === "addNode" ? String(action.type) : made.find(n => n.id === action.nodeId)?.type
    const params = action.params
    if (!type || !params || typeof params !== "object" || getCodeSource(type) !== undefined) return null
    const def = getNodeRegistry().get(type)
    if (!def) return null
    const known = new Set([...Object.keys(def.parameters), ...Object.keys(def.getDefaultParams() as object), ...Object.keys(def.agentSurface?.params ?? {})])
    const strange = Object.keys(params).filter(k => !known.has(k))
    if (strange.length === 0) return null
    const verb = action.action === "addNode" ? "board.add" : "set"
    return `${verb}: a ${type} node has no param ${strange.map(k => JSON.stringify(k)).join(", ")}. Its params: ${[...known].sort().join(", ")}.`
}

/** The tools a script reaches. Each answers at once; one that answers later
 *  (a video frame's picture) is refused, because a script does not wait. */
export const SCRIPT_TOOLS: readonly string[] = ["graph_action", "mesh", "picture", "picture_sheet", "add_picture", "export_image", "save_document", "working_size"]

/** The script tools that edit the board, whose passes answer in place. */
const EDITS_IN_PLACE = new Set(["graph_action", "mesh"])

const DEFAULT_TIMEOUT_MS = 60_000
const MAX_TIMEOUT_MS = 600_000
const DEFAULT_MAX_CALLS = 20_000
const MAX_MAX_CALLS = 1_000_000
const MAX_CONSOLE_LINES = 500
/** What writeFile writes. */
const SCRIPT_WRITE_MAX_CHARS = 16 * 1024 * 1024
/** Names in name order, as a folder shows them: case aside first, then as written. */
function byName(a: string, b: string): number {
    const x = a.toLowerCase(), y = b.toLowerCase()
    return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0
}

/** What a script's pixels() passes on; maxBytes is the host's own. */
const PIXELS_KEYS = ["portId", "size", "view", "wire", "checker", "oversample", "clip", "time"] as const

/** A picture a check names: a node's output, or a picture file. */
type MeasureSource = { nodeId?: string; portId?: string; file?: unknown }
/** What the prelude's stats, compare and edges send (scriptPrelude.ts measure). */
type MeasureAsk = {
    check?: string
    source?: MeasureSource
    other?: MeasureSource
    read?: Record<string, unknown>
    masks?: MeasureSource[]
    request?: Record<string, unknown>
}

/** The largest file a script's readFile takes. */
const SCRIPT_READ_MAX_BYTES = 16 * 1024 * 1024
/** The tools that write the file their filePath names (save_document aside). */
const FILE_WRITERS: Record<string, string> = { export_image: "exportImage", picture: "picture", picture_sheet: "picture.sheet" }
const NODE_SPACING = 360

const WRAP_HEAD = `(function (${SCRIPT_PARAMS.join(", ")}) {"use strict";`
const WRAP_TAIL = "\n})"

/** A script with an import or export statement is an ES module; any other
 *  is a function body. Read off the lines, as a person reads it: a line that
 *  begins with `import` followed by a name, a brace, a star or a quote, or
 *  with `export` and a space. */
export function isModuleScript(source: string): boolean {
    return /^[ \t]*(import[ \t]*[\w{*"'`]|export[ \t])/m.test(source)
}

/** The script's own frame nearest the throw, from a QuickJS stack: lines of
 *  "    at name (file:line:col)" or "    at file:line:col". `file` is the
 *  script; `imported` the files it imported (a frame there is the script's
 *  too); `wrapped`: the script is a function body, whose first line shares
 *  its row with the wrapper's head. */
export function scriptFrame(stack: string, file: string, imported: readonly string[] = [], wrapped = true): ScriptWhere | null {
    for (const raw of stack.split("\n")) {
        const line = raw.trim()
        const inner = line.endsWith(")") ? line.slice(line.lastIndexOf("(") + 1, -1) : line.replace(/^at /, "")
        const m = /^(.*):(\d+):(\d+)$/.exec(inner)
        if (!m || (m[1] !== file && !imported.includes(m[1]))) continue
        const lineNo = Number(m[2])
        const column = wrapped && m[1] === file && lineNo === 1 ? Math.max(1, Number(m[3]) - WRAP_HEAD.length) : Number(m[3])
        return { file: m[1], line: lineNo, column }
    }
    return null
}

function isAbsolute(path: string): boolean {
    return path.startsWith("/") || path.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(path)
}

function fail(message: string, structured: Record<string, unknown>): ToolCallResult {
    return { content: [{ type: "text", text: `${message}\n${JSON.stringify(structured, null, 2)}` }], structuredContent: structured, isError: true }
}

interface Refused { tool: string; args: unknown; error: string }

export function createRunScriptTool(allTools: () => ToolHandler[], allResources: () => ResourceHandler[]): ToolHandler {
    return {
        changesBoard: true,
        definition: {
            name: "run_script",
            title: "Run a Build Script",
            description:
                "Run a whole JS build script against the board: one call, one undo step (\"Run <name>\"), all or nothing. " +
                "The script is a function body; `return` is its result. A script with an import or export statement is " +
                "an ES module instead, whose default export is the result; it imports files beside it or under its folder " +
                "by a relative path (import { tube } from \"./kit.js\"), nothing absolute, nothing above its folder, nothing " +
                "from the network. It sees twelve names and nothing else: " +
                "board.add(type, params?) (a node; params may carry name and position, its place { x, y }), board.node(idOrName, { direction }?) and " +
                "board.nodes({ type?, name?, direction? }) (the nodes already on the board; an exported proxy has direction " +
                "\"in\" or \"out\", and an input and an output proxy may share a name), board.connect(from, to) " +
                "(nodes, or [node, portId]), board.workingSize (\"Full\", \"Half\", \"Quarter\" or \"Eighth\": every picture made at that share " +
                "of its size, to drag a heavy board live; exportImage writes at Full), picture(node, { view, size, file }), pixels(node, { size, port, view }) (the " +
                "node's picture as numbers, { width, height, format: \"rgba8\", colorSpace: \"srgb\", rgba }: straight RGBA, row 0 the " +
                "top, up to 4096 a side; for reading and measuring; pixels({ file }) reads a picture file whole, as it stores it, by readFile's rule, " +
                "colorSpace naming its profile), exportImage(node, file) (or exportImage({ width, height, rgba }, file): the pixels exactly, " +
                ".png .jpg .webp .tif), save(file), " +
                "readFile(path, { bytes }) (the text of a file in the script's own folder or under it, by a relative path, or with " +
                "bytes: true its bytes as a Uint8Array, up to 16 MB; nothing absolute, nothing above the folder, no link that leads out of it), listFolder(folder?) (one level of a folder in the " +
                "script's own folder or under it, or the folder itself with none: [{ name, path, folder }] in name order, hidden " +
                "entries left out, each path one readFile takes back), writeFile(file, text) (a .json, .txt, .csv, .md, .xml, .cube, .gpl, .hex or .pal " +
                "file, replacing one of that name), args, console and magerie (magerie.ops and magerie.generators: the JavaScript node's calls, spelled the same, each making its node on the board, wired to the nodes it takes, and returning it), stats and picture (picture checks, each one call, measured in the app: stats(picture, { box, mask, size, rows, regions }) gives cover, mean colour (hex), rgb, HSV sat, hue and value quantiles; a picture is a node by id or label, read at size (default 256 a side; box is in those pixels), or { file } beside the script; mask is a channel rule such as \"r > 1.25*g and s >= 0.3\" or a picture; picture.compare(a, b, { threshold }) the share changed, meanDiff (the mean step of R, G and B, 0 to 1), channels { r, g, b, a } and maxDiff; picture.edges and picture.sheet). A node has id, set(params), get(), layer(op) (an Image's layer edit, the board's own) and, on a Mesh node, mesh: every op of the mesh " +
                "tool as a method taking the op's record without `op` (node.mesh.inset({ faces: [3], thickness: 0.1 })), " +
                "each returning what the tool returns (made.verts, made.edges, made.faces, mesh), plus mesh.info(), " +
                "mesh.elements() and mesh.check({ symmetry?, hidden? }) (the health, as the mesh resource's ?check). Every call answers at once, so the next line can use the ids. A refused op throws an " +
                "Error with the engine's reason; an uncaught one stops the run, puts the board back as it was, and the " +
                "answer names the script's line. The script runs in its own JS context: no app objects, no files " +
                "or network but through these calls, whose paths follow export_image's rule (relative ones are from " +
                "`dir`). Limits: timeoutSec of wall clock (default 60) and maxCalls (default 20000). " +
                "From a shell: magerie run build.js [-o out.mage] [-- args], on a headless board of its own (the open board does not change); magerie --target <board> run build.js, on that board.",
            inputSchema: {
                type: "object",
                properties: {
                    windowId: { type: "string", description: "Target window ID. Omit to use the active window." },
                    source: { type: "string", description: "The script: a function body in JS, or an ES module (one with an import or export statement)." },
                    name: { type: "string", description: "The script's file name, for error lines and the undo step. Default script.js." },
                    dir: { type: "string", description: "The folder relative paths and imports in the script are from (an absolute path). Without it a relative path or an import is refused." },
                    args: { type: "array", description: "What the script sees as `args`. Default []." },
                    saveTo: { type: "string", description: "Save the board here (a .mage path) when the script has finished." },
                    timeoutSec: { type: "number", description: `Wall-clock limit in seconds, at most ${MAX_TIMEOUT_MS / 1000}. Default ${DEFAULT_TIMEOUT_MS / 1000}.` },
                    maxCalls: { type: "number", description: `The most calls into the app the script may make, at most ${MAX_MAX_CALLS}. Default ${DEFAULT_MAX_CALLS}.` },
                },
                required: ["source"],
            },
            outputSchema: {
                type: "object",
                properties: {
                    success: { type: "boolean" },
                    name: { type: "string" },
                    value: { description: "What the script returned (null for nothing)." },
                    nodes: { type: "array", description: "The nodes it added: id, type, name." },
                    meshes: { type: "array", description: "Each Mesh node it added: counts, bounds in metres, content hash." },
                    files: { type: "array", description: "Every file it wrote, in order." },
                    pictures: { type: "array", description: "Every picture it took: nodeId, width, height, and filePath or inline (the image follows)." },
                    console: { type: "array", description: "Its console lines, each { level, text }." },
                    calls: { type: "number" },
                    undoSteps: { type: "number", description: "1, or 0 when it changed nothing." },
                    ms: { type: "number", description: "How long the run took." },
                    error: { type: "object", description: "On failure: message, where (file, line, column) and the call that was refused." },
                },
                required: ["success"],
            },
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
        },

        handle(args: Record<string, unknown>, ctx: MCPContext): ToolCallResult {
            if (!magerie.script) return fail("Scripts are unavailable here.", { success: false })
            if (typeof args.source !== "string" || args.source.length === 0) return fail("Missing required parameter: source", { success: false })
            const name = typeof args.name === "string" && args.name.length > 0 ? args.name : "script.js"
            const timeoutMs = Math.min(typeof args.timeoutSec === "number" && args.timeoutSec > 0 ? args.timeoutSec * 1000 : DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)
            const outcome = runSandboxed({
                source: args.source,
                name,
                undoLabel: `Run ${name}`,
                dir: typeof args.dir === "string" && args.dir.length > 0 ? args.dir.replace(/[\\/]+$/, "") : null,
                args: Array.isArray(args.args) ? args.args : [],
                saveTo: typeof args.saveTo === "string" && args.saveTo.length > 0 ? args.saveTo : null,
                timeoutMs,
                maxCalls: Math.min(typeof args.maxCalls === "number" && args.maxCalls >= 1 ? Math.floor(args.maxCalls) : DEFAULT_MAX_CALLS, MAX_MAX_CALLS),
                windowId: resolveWindowId(args, ctx),
                pastTime: `The script ran past ${timeoutMs / 1000} s, the limit for this run (timeoutSec, default ${DEFAULT_TIMEOUT_MS / 1000}, at most ${MAX_TIMEOUT_MS / 1000}), and was stopped. A script that needs longer passes a larger timeoutSec to run_script.`,
                pastCalls: (max) => `The script made more than ${max} calls into the app, the limit for this run (maxCalls, default ${DEFAULT_MAX_CALLS}, at most ${MAX_MAX_CALLS}), and was stopped. A script that means to make more passes a larger maxCalls to run_script.`,
            }, ctx, allTools(), allResources())
            const { images, ...structured } = outcome
            if (!outcome.success) {
                const e = outcome.error!
                const head = e.where ? `${e.where.file}:${e.where.line}:${e.where.column}  ${e.message}` : `${name}  ${e.message}`
                const kept = outcome.files.length > 0 ? ` Written before it failed, still on disk: ${outcome.files.join(", ")}.` : ""
                return fail(`${head}\nThe board is as it was before the run.${kept}`, structured)
            }
            return { content: [{ type: "text", text: JSON.stringify(structured, null, 2) }, ...images], structuredContent: structured }
        },
    }
}

/** Runs `spec` against the board of `ctx` as one undo step, all or nothing:
 *  a script that fails leaves the board as it found it (runAsOneStepOrNone).
 *  Files it wrote before failing stay on disk and are named in the failure. */
// Where an extension run's writes wait; tests put it under a hidden folder.
let stageDirOverride: string | null = null

/** Tests: the folder runs stage their writes in (null: the temp folder). */
/** An answer that sends bytes back to the script beside its JSON: host()
 *  answers it as { json, bytes }, and the prelude's askBytes reads both. */
class WithBytes {
    constructor(readonly value: unknown, readonly bytes: ArrayBuffer) {}
}
function withBytes(value: unknown, bytes: ArrayBuffer): WithBytes {
    return new WithBytes(value, bytes)
}

/** A bake's maps, read as base64 text (the resource's form, for an agent),
 *  sent to a script as one buffer: maps[name] is then [byteOffset,
 *  byteLength] in it, each a multiple of 4 (Float32). Anything else as it is. */
function bakeMapsAsBytes(value: unknown): unknown {
    const maps = (value as { maps?: Record<string, unknown> } | null)?.maps
    if (!maps || typeof maps !== "object") return value
    const parts: Array<[string, ArrayBuffer]> = []
    for (const [name, text] of Object.entries(maps)) {
        const bytes = typeof text === "string" ? magerie.crypto.base64Decode(text) : null
        if (!bytes) throw new Error(`The bake's ${name} map could not be read.`)
        parts.push([name, bytes])
    }
    const whole = new Uint8Array(parts.reduce((n, [, b]) => n + b.byteLength, 0))
    const at: Record<string, [number, number]> = {}
    let offset = 0
    for (const [name, bytes] of parts) {
        whole.set(new Uint8Array(bytes), offset)
        at[name] = [offset, bytes.byteLength]
        offset += bytes.byteLength
    }
    return withBytes({ ...(value as object), maps: at }, whole.buffer)
}

export function _setStageDirForTests(dir: string | null): void {
    stageDirOverride = dir
}

export function runSandboxed(spec: SandboxSpec, ctx: MCPContext | null, allTools: ToolHandler[], resources: ResourceHandler[]): SandboxOutcome {
    const runner = magerie.script
    const { source, name, dir, windowId, timeoutMs, maxCalls } = spec
    const scriptArgs = spec.args
    const saveTo = spec.saveTo ?? null
    const reach = spec.tools ?? SCRIPT_TOOLS
    const tools = new Map(allTools.filter(t => reach.includes(t.definition.name)).map(t => [t.definition.name, t]))
    const started = Date.now()
    const nodes: Array<{ id: string; type: string; name?: string }> = []
    // Nodes the script found on the board (board.node, board.nodes):
    // their types check a set's keys, as a made node's do.
    const found = new Map<string, { id: string; type: string }>()
    // JavaScript nodes the script made or changed since they last ran: a
    // read of a node they feed runs them first, as the Run button does.
    const codeTouched = new Set<string>()
    const runCodeBefore = (nodeId: unknown) => {
        if (ctx !== null && typeof nodeId === "string" && nodeId.length > 0) runCodeFor(ctx, windowId, nodeId, codeTouched)
    }
    const files: string[] = []
    /** The files among them that replaced one there. */
    const replaced: string[] = []
    const pictures: Array<Record<string, unknown>> = []
    const images: ContentBlock[] = []
    const lines: Array<{ level: string; text: string }> = []
    let calls = 0
    let placed = 0
    let placeFrom: number | null = null
    // A limit, once hit, fails the run even if the script catches the throw.
    let stopped: string | null = null
    let refused: Refused | null = null
    // The Working Size before the run's first change to it: it is no undo
    // step, so a failed run puts it back here.
    let workingSizeBefore: string | undefined
    const module = spec.module === true || isModuleScript(source)
    const imported: string[] = []
    let heap: { peakBytes?: number; leftBytes?: number } = {}
    // Who asks for each path the run touches (pathPolicy access): the
    // script's own calls and every tool it calls.
    const caller: PathCaller = spec.extension
        ? { kind: "extension", name: spec.extension.name, dir: dir ?? "", staging: null, granted: spec.extension.granted, asked: null }
        : { kind: "run", dir }
    // An extension's writes, made in order when the run succeeds.
    const staged = spec.extension !== undefined
    const pending: Array<{ kind: "file"; staged: string; to: string } | { kind: "save"; to: string; given: boolean }> = []
    let stageRoot: string | null = null

    const facts = () => ({ name, nodes, files, ...(replaced.length > 0 ? { replaced } : {}), pictures, images, console: lines, calls, ms: Date.now() - started, ...heap })
    if (!runner) return { success: false, ...facts(), undoSteps: 0, error: { message: "Scripts are unavailable here." } }

    const board = (): MCPContext => {
        if (ctx === null) throw new Error(spec.noBoard ?? "This run has no board.")
        return ctx
    }

    const read = (path: string): unknown => {
        const ctx = board()
        const uri = `magerie://window/${windowId}/${path}`
        const handler = resources.find(r => r.matches(uri))
        const text = handler?.read(uri, ctx)[0]?.text
        if (text === undefined) throw new Error(`Nothing to read at ${path}.`)
        const value = JSON.parse(text) as { error?: string }
        if (value && typeof value === "object" && typeof value.error === "string") throw new Error(value.error)
        return value
    }

    const resolvePath = (path: unknown): unknown => {
        if (typeof path !== "string" || path.length === 0 || isAbsolute(path)) return path
        if (dir === null) throw new Error(`"${path}" is a relative path, and this run has no folder to take it from: pass dir, or an absolute path.`)
        return `${dir}/${path}`
    }

    /** The real path `to` names, as access() has it for this run's caller.
     *  A write outside an extension's grants stops the run: the person is asked. */
    const checkWrite = (to: string, verb: string, options: AccessOptions, call?: { tool: string; args: unknown }): string => {
        const policy = asCaller(caller, () => access(to, "write", options))
        if (!policy.ok || !policy.path) {
            const refusal = `${verb}: ${policy.error ?? "Path not allowed."}`
            if (call) refused = { tool: call.tool, args: call.args, error: refusal }
            if (policy.askFolder !== undefined) stopped = refusal
            throw new Error(refusal)
        }
        return policy.path
    }

    /** The path a script names, by its shape alone: relative inside the
     *  script's folder, or, with `full` (an extension), a full path too. No
     *  climb. `folder`: none named is the script's folder itself. access()
     *  checks what it leads to. */
    const namedPath = (what: string, given: unknown, full: boolean, example: string, folder = false): string => {
        const inside = full
            ? `${what} takes a path inside the extension's folder, such as "${example}", or a full path in a folder the person allowed`
            : `${what} takes a path inside the script's folder, such as "${example}"`
        if (dir === null) throw new Error(`${what}: this run has no folder to read from: pass dir.`)
        if (folder && (given === undefined || given === null || given === "")) return dir
        if (typeof given !== "string" || given.length === 0) throw new Error(`${inside}.`)
        const absolute = /^[\\/]/.test(given) || /^[A-Za-z]:/.test(given)
        if (given.includes("://") || given.startsWith("~") || (absolute && !full)) throw new Error(`"${given}" is an absolute path: ${inside}.`)
        const steps = given.split(/[\\/]+/).filter(s => s.length > 0 && s !== ".")
        if (steps.length === 0 && !folder) throw new Error(`${inside}.`)
        if (steps.includes("..")) throw new Error(`"${given}" climbs out of ${absolute ? "its folder" : "the script's folder"}: ${inside}.`)
        return absolute ? given : steps.length === 0 ? dir : magerie.fs.join(dir, ...steps)
    }

    /** One level of a folder (listFolder): in name order, hidden entries
     *  left out, each path the form readFile takes back from this caller:
     *  from the script's folder in a build script, full in an extension. */
    const listOf = (given: unknown): Array<{ name: string; path: string; folder: boolean }> => {
        const full = caller.kind === "extension"
        const path = namedPath("listFolder", given, full, "frames", true)
        // Reach first, then whether it is there, as ownFile: a folder past
        // the caller's reach gets the same answer whether or not it exists.
        const policy = asCaller(caller, () => access(path, "list"))
        if (!policy.ok || !policy.path) throw new Error(policy.error ?? "the path is refused.")
        if (!magerie.fs.exists(policy.path)) throw new Error(`there is no folder at ${path}.`)
        const real = policy.path
        const stat = magerie.fs.stat(real)
        if (!stat.ok || !stat.value.isDirectory) throw new Error(`${path} is not a folder.`)
        const listed = magerie.fs.readDir(real)
        if (!listed.ok) throw new Error(listed.error.message)
        const root = (magerie.fs.resolve(dir ?? "") || dir || "").replace(/[\\/]+$/, "")
        const under = real.slice(root.length).replace(/^[\\/]+/, "").split(/[\\/]+/).filter(s => s.length > 0)
        // A link is listed only when it leads to something there that this
        // caller may reach: the Mac's listing leaves out one that leads
        // nowhere (Windows' keeps it), so one that leads past its reach is
        // left out too, and the listing never tells whether a file there
        // exists.
        const reached = (name: string): boolean => {
            const entry = magerie.fs.join(real, name)
            if (!magerie.fs.readLink(entry)) return true
            const leads = asCaller(caller, () => access(entry, "list"))
            return leads.ok && !!leads.path && magerie.fs.exists(leads.path)
        }
        return listed.value
            .filter(e => !e.name.startsWith(".") && (e.isFile || e.isDirectory) && reached(e.name))
            .sort((a, b) => byName(a.name, b.name))
            .map(e => ({ name: e.name, path: full ? magerie.fs.join(real, e.name) : [...under, e.name].join("/"), folder: e.isDirectory }))
    }

    /** pixels(node, options): the node's picture as straight RGBA8, its
     *  bytes beside the answer. Half a capped run's room at most: the copy
     *  into the script and the script's own work take the rest. */
    const pixelsOf = (payload: unknown): WithBytes => {
        const asked = (payload ?? {}) as PixelsRequest & { nodeId?: unknown; file?: unknown }
        const read = asked.file !== undefined ? filePixels("pixels", asked.file) : nodePixels("pixels", asked)
        return withBytes({ width: read.width, height: read.height, format: read.format, colorSpace: read.colorSpace }, read.data)
    }

    type ReadPicture = { width: number; height: number; format: string; colorSpace: string; data: ArrayBuffer }

    /** A node's picture, read as pixels reads it (its size, view and the rest). */
    const nodePixels = (what: string, asked: PixelsRequest & { nodeId?: unknown }): ReadPicture => {
        const ctx = board()
        const node = resolveNodeArg(ctx, windowId, String(asked.nodeId))
        if (!node.ok) throw new Error(`${what}: ${node.error}`)
        runCodeBefore(node.id)
        const request: PixelsRequest = {}
        for (const key of PIXELS_KEYS) if (asked[key] !== undefined) (request as Record<string, unknown>)[key] = asked[key]
        if (spec.memoryLimitBytes) request.maxBytes = Math.floor(spec.memoryLimitBytes / 2)
        const read = ctx.readPixels(windowId, node.id, request)
        if (!read.ok) throw new Error(`${what}: ${read.error}`)
        return { width: read.width, height: read.height, format: read.format, colorSpace: read.colorSpace, data: read.data }
    }

    /** pixels({ file }): a picture file's pixels as it stores them, by
     *  readFile's rule (reach first, then whether it is there, the real path
     *  decoded). Whole, up to PIXELS_MAX_SIDE a side, colour space named. */
    const filePixels = (what: string, file: unknown): ReadPicture => {
        let path: string
        try {
            path = ownFile(what, file, undefined, caller.kind === "extension")
        } catch (e) {
            const said = e instanceof Error ? e.message : String(e)
            throw new Error(`${what}: ${said.startsWith(`${what}: `) ? said.slice(what.length + 2) : said}`)
        }
        const imaging = magerie.imaging
        if (!imaging) throw new Error(`${what}: reading a picture file is unavailable in this build.`)
        const read = imaging.decodeFileStraightRGBA8(path, PIXELS_MAX_SIDE)
        if ("error" in read) throw new Error(`${what}: ${read.error}`)
        const room = spec.memoryLimitBytes ? Math.floor(spec.memoryLimitBytes / 2) : undefined
        if (room !== undefined && read.data.byteLength > room) {
            const mb = (n: number) => `${Math.ceil(n / 1048576)} MB`
            throw new Error(`${what}: ${magerie.fs.basename(path)} is ${read.width}x${read.height}, ${mb(read.data.byteLength)} of pixels, past the ${mb(room)} this run may take at once. ` +
                "A file reads whole: put it on the board as an Image node and read that node with a size.")
        }
        return { width: read.width, height: read.height, format: "rgba8", colorSpace: read.colorSpace, data: read.data }
    }

    /** stats, picture.compare and picture.edges (scriptPrelude.ts): every picture the check
     *  names is read here and measured natively (core/imaging/PictureMeasure.h);
     *  no pixel goes into the script. A mask node reads at the source's
     *  longest side, so it lands on the source's pixels. */
    const measureOf = (payload: unknown): unknown => {
        const asked = (payload ?? {}) as MeasureAsk
        const check = asked.check
        if (check !== "stats" && check !== "compare" && check !== "edges") throw new Error("measure: the check is stats, compare or edges.")
        // The name the script called it by: stats, picture.compare, picture.edges.
        const what = check === "stats" ? "stats" : `picture.${check}`
        const imaging = magerie.imaging
        if (!imaging?.measurePicture) throw new Error(`${what}: measuring pictures is unavailable in this build.`)
        const readOf = (src: MeasureSource | undefined, read: PixelsRequest): ReadPicture => {
            if (!src || typeof src !== "object") throw new Error(`${what}: a picture is missing.`)
            if (src.file !== undefined) return filePixels(what, src.file)
            return nodePixels(what, { ...read, nodeId: src.nodeId, ...(src.portId !== undefined ? { portId: src.portId } : {}) })
        }
        const read = (asked.read ?? {}) as PixelsRequest
        const source = readOf(asked.source, read)
        const other = check === "compare" ? readOf(asked.other, read) : null
        const side = Math.max(source.width, source.height)
        const masks = (asked.masks ?? []).map(m => readOf(m, { ...read, size: side }))
        const pictures = [source, other, ...masks].map(p => p && { rgba: p.data, width: p.width, height: p.height })
        const measured = imaging.measurePicture(check, pictures, JSON.stringify(asked.request ?? {}))
        if ("error" in measured) throw new Error(`${what}: ${measured.error}`)
        return JSON.parse(measured.json)
    }

    /** A file by its relative path in the script's own folder (an import, a
     *  readFile), or, with `full` (an extension's readFile), by its full path
     *  in a folder the person allowed: as access() has it, as whoever runs.
     *  No climb, and the real path checked. */
    const ownFile = (what: string, file: unknown, extensions?: readonly string[], full = false): string => {
        const path = namedPath(what, file, full, "data/rings.json")
        // Any type, checked again on the file it resolves to. Reach first,
        // then whether it is there: a file past the caller's reach gets the
        // same answer whether or not it exists.
        const types = extensions ?? [extensionOf(magerie.fs.basename(path)), extensionOf(magerie.fs.basename(whereLeads(path) || path))]
        const policy = asCaller(caller, () => access(path, "read", { extensions: types }))
        if (!policy.ok || !policy.path) throw new Error(policy.error ?? "the path is refused.")
        if (!magerie.fs.exists(policy.path)) throw new Error(`there is no file at ${path}.`)
        const stat = magerie.fs.stat(policy.path)
        if (!stat.ok || !stat.value.isFile) throw new Error(`${path} is not a file.`)
        return policy.path
    }

    /** Where a write waits until the run succeeds: a folder of its own, so
     *  the file keeps its name. */
    const stagedPath = (to: string): string => {
        if (stageRoot === null) {
            stageRoot = magerie.fs.join(stageDirOverride ?? magerie.fs.tempDir, `magerie-writes-${started}-${Math.random().toString(36).slice(2, 10)}`)
        }
        const folder = magerie.fs.join(stageRoot, String(pending.length))
        const made = magerie.fs.mkdir(folder, true)
        if (!made.ok) throw new Error(`Could not prepare the write of ${to}: ${made.error.message}`)
        if (caller.kind === "extension") caller.staging ??= magerie.fs.resolve(stageRoot)
        // Its real path: a tool answers with the real path of what it wrote.
        return magerie.fs.join(magerie.fs.resolve(folder), magerie.fs.basename(to))
    }

    /** A tool's write, staged: its filePath becomes a staged path. */
    const stageTool = (to: unknown, verb: string, call: { tool: string; args: unknown }): unknown => {
        if (!staged || typeof to !== "string" || to.length === 0) return to
        const real = checkWrite(to, verb, { extensions: [extensionOf(magerie.fs.basename(to))] }, call)
        const into = stagedPath(real)
        pending.push({ kind: "file", staged: into, to: real })
        return into
    }

    /** save(file) in an extension's run: checked now, made when the run has
     *  succeeded, so it holds the board the run leaves. */
    const stageSave = (file: unknown, call: { tool: string; args: unknown }): Record<string, unknown> => {
        const given = typeof file === "string" && file.length > 0
        const current = board().listWindows().find(w => w.id === windowId)?.filePath ?? null
        const to = given ? String(file) : current
        if (!to) throw new Error("save: this board has never been saved, so it has no file yet. Pass one: save(\"/path/to/board.mage\").")
        const real = checkWrite(to, "save", { extensions: ["mage"] }, call)
        if (magerie.fs.exists(real) && !(current && magerie.fs.resolve(current) === real)) {
            throw new Error("save: a file with that name exists and is not this board. Choose a new name.")
        }
        pending.push({ kind: "save", to: real, given })
        return { success: true, filePath: real }
    }

    /** writeFile(file, text): made now in a build script, staged in an
     *  extension's run. */
    const writeText = (payload: unknown): unknown => {
        const { file, text } = (payload ?? {}) as { file?: unknown; text?: unknown }
        if (typeof file !== "string" || file.length === 0) throw new Error("writeFile(file, text): file is a path, such as \"out/atlas.json\".")
        if (typeof text !== "string") throw new Error("writeFile(file, text): text is a string. JSON.stringify an object first.")
        if (text.length > SCRIPT_WRITE_MAX_CHARS) throw new Error(`writeFile: the text passes ${SCRIPT_WRITE_MAX_CHARS / (1024 * 1024)} MB, the limit for a file.`)
        const real = checkWrite(String(resolvePath(file)), "writeFile", { extensions: endingsOf("text"), replaces: "text" })
        const target = staged ? stagedPath(real) : real
        // A plain write, as an export's: the person's file gets what the
        // folder gives (writeFileAtomic is the credentials write, owner-only).
        // A staged file lands in place in one move.
        const written = magerie.fs.writeFile(target, text)
        if (!written.ok) throw new Error(`writeFile: could not write ${real}: ${written.error.message}`)
        if (staged) pending.push({ kind: "file", staged: target, to: real })
        else files.push(real)
        return { filePath: real }
    }

    /** A staged path in a tool's answer, as the file it becomes. */
    const unstage = (path: unknown): unknown => pending.find(p => p.kind === "file" && p.staged === path)?.to ?? path

    /** `bytes`: the script's bytes, under the argument they fill (add_picture's
     *  rgba as an ArrayBuffer). They reach the tool, never `raw`, which a
     *  refusal echoes back as JSON. */
    const callTool = (toolName: string, raw: Record<string, unknown>, bytes?: Record<string, ArrayBuffer>): unknown => {
        board()
        const handler = tools.get(toolName)
        if (!handler) throw new Error(`A script cannot call ${toolName}.`)
        const toolArgs: Record<string, unknown> = { ...raw, ...bytes, windowId }
        if ("filePath" in toolArgs) toolArgs.filePath = resolvePath(toolArgs.filePath)
        if (toolName === "mesh" && Array.isArray(toolArgs.ops)) {
            toolArgs.ops = toolArgs.ops.map(op => op && typeof op === "object" && "filePath" in op
                ? { ...op, filePath: resolvePath((op as { filePath: unknown }).filePath) } : op)
        }
        const opName = toolName === "mesh" ? ((toolArgs.ops as Array<{ op?: string }> | undefined)?.[0]?.op ?? "mesh") : toolName
        const refuse = (reason: string): never => {
            // The mesh tool numbers the op within its call; a script's call holds one.
            const error = toolName === "mesh" ? `${opName}: ${reason.replace(/^Op \d+ \([^)]*\): /, "")}` : reason
            refused = { tool: toolName, args: raw, error }
            throw new Error(error)
        }
        const refusal = spec.refuseCall?.(toolName, toolArgs) ?? null
        if (refusal !== null) return refuse(refusal)
        if (toolName === "picture" || toolName === "export_image") runCodeBefore(toolArgs.nodeId)
        if (toolName === "working_size" && toolArgs.size !== undefined) workingSizeBefore ??= board().workingSize(windowId).size
        const sheetCells = toolArgs.cells
        if (toolName === "picture_sheet" && Array.isArray(sheetCells)) {
            // A picture file's cell names it as pixels({ file }) does: from
            // the script's folder (an extension's, or a full path it may read).
            toolArgs.cells = sheetCells.map((row: unknown) => !Array.isArray(row) ? row : row.map((cell: unknown) => {
                const file = (cell as { file?: unknown } | null)?.file
                if (file === undefined) return cell
                try {
                    return { ...(cell as object), file: ownFile("picture.sheet", file, undefined, caller.kind === "extension") }
                } catch (e) {
                    return refuse(`picture.sheet: ${e instanceof Error ? e.message : String(e)}`)
                }
            }))
            for (const row of sheetCells) if (Array.isArray(row)) for (const cell of row) runCodeBefore((cell as { nodeId?: unknown } | null)?.nodeId)
        }
        if (toolName === "graph_action") {
            const unknown = unknownParams((raw.actions as Array<Record<string, unknown>> | undefined)?.[0], [...nodes, ...found.values()])
            if (unknown) return refuse(unknown)
        }
        if (staged) {
            const call = { tool: toolName, args: raw }
            if (toolName === "save_document") return stageSave(toolArgs.filePath, call)
            const verb = FILE_WRITERS[toolName]
            if (verb && "filePath" in toolArgs) toolArgs.filePath = stageTool(toolArgs.filePath, verb, call)
            if (toolName === "mesh" && Array.isArray(toolArgs.ops)) {
                toolArgs.ops = toolArgs.ops.map(op => op && typeof op === "object" && (op as { op?: unknown }).op === "export"
                    ? { ...op, filePath: stageTool((op as { filePath?: unknown }).filePath, "mesh export", call) } : op)
            }
        }
        // A script's own edits run their passes in place: it never sees the
        // later frame a parked node would answer on.
        const handle = () => handler.handle(toolArgs, board())
        const result = asCaller(caller, () => (EDITS_IN_PLACE.has(toolName) && ctx?.inPlace ? ctx.inPlace(handle) : handle()))
        if (result instanceof Promise) {
            result.catch(() => {})
            return refuse(`${toolName} answers later for this call, and a script does not wait.`)
        }
        const data = (result.structuredContent ?? {}) as Record<string, unknown>
        const text = result.content.find(c => c.type === "text")
        if (result.isError) return refuse(text && "text" in text ? String(text.text) : `${toolName} failed.`)
        if (toolName === "graph_action") {
            const row = (data.results as Array<{ success: boolean; error?: string; id?: string }> | undefined)?.[0]
            if (!row || !row.success) return refuse(row?.error ?? "The board refused the action.")
            const action = (raw.actions as Array<{ action?: string; type?: string; label?: string }> | undefined)?.[0]
            if (action?.action === "addNode" && row.id !== undefined) {
                nodes.push({ id: row.id, type: String(action.type), ...(action.label !== undefined ? { name: action.label } : {}) })
            }
            const set = action as { action?: string; type?: string; nodeId?: string } | undefined
            const setId = set?.action === "setParams" ? set.nodeId : undefined
            if (set?.action === "addNode" && set.type === "javascript" && row.id !== undefined) codeTouched.add(row.id)
            if (setId !== undefined && [...nodes, ...found.values()].some(n => n.id === setId && n.type === "javascript")) codeTouched.add(setId)
        } else if (data.success === false) {
            return refuse(typeof data.error === "string" ? data.error : `${toolName} failed.`)
        }
        if (toolName === "add_picture" && typeof data.nodeId === "string") {
            nodes.push({ id: data.nodeId, type: "image", ...(typeof raw.label === "string" ? { name: raw.label } : {}) })
        }
        if (staged) {
            // The script sees the file it named; it is made when the run succeeds.
            if ("filePath" in data) data.filePath = unstage(data.filePath)
            for (const out of (data.exported as Array<{ filePath?: string }> | undefined) ?? []) out.filePath = unstage(out.filePath) as string | undefined
        } else {
            if (typeof data.filePath === "string") files.push(data.filePath)
            for (const out of (data.exported as Array<{ filePath?: string }> | undefined) ?? []) {
                if (typeof out.filePath === "string") files.push(out.filePath)
            }
        }
        if (toolName === "picture" || toolName === "picture_sheet") {
            const image = result.content.find(c => c.type === "image")
            if (image) images.push(image)
            pictures.push({
                nodeId: data.nodeId, width: data.width, height: data.height,
                ...(typeof data.filePath === "string" ? { filePath: data.filePath } : { inline: images.length - 1 }),
            })
        }
        return data
    }

    /** A run without a visible board keeps its row layout. On a live board
     *  the graph action places the full node once its size is known. */
    const place = (): { x: number; y: number } | null => {
        if (ctx?.getNodePlacementView?.(windowId)) return null
        if (placeFrom === null) {
            const graph = read("graph") as { nodes?: Array<{ position: { x: number }; dimensions: { width: number } }> }
            placeFrom = (graph.nodes ?? []).reduce((right, n) => Math.max(right, n.position.x + n.dimensions.width + 80), 0)
        }
        return { x: placeFrom + NODE_SPACING * placed++, y: 0 }
    }

    /** One bridge call: `bytes` when the script sent some. A WithBytes
     *  answer sends bytes back. */
    const answer = (kind: string, payload: unknown, bytes?: ArrayBuffer): unknown => {
        if (stopped !== null) throw new Error(stopped)
        if (kind === "start") return { meshOps: SCRIPT_MESH_OPS, ops: scriptOpTable(), args: scriptArgs, ...spec.start }
        if (kind === "source") {
            const file = String(payload)
            if (dir === null) throw new Error(`import "./${file}": this run has no folder to read it from: pass dir.`)
            let path: string
            try {
                path = ownFile("import", file, ["js", "mjs"])
            } catch (e) {
                throw new Error(`import "./${file}": ${e instanceof Error ? e.message : String(e)}`)
            }
            const read = magerie.fs.readFile(path)
            if (!read.ok) throw new Error(`import "./${file}": ${read.error.message}`)
            imported.push(file)
            return read.value
        }
        if (kind === "log") {
            const line = payload as { level: string; text: string }
            if (lines.length < MAX_CONSOLE_LINES) lines.push({ level: String(line.level), text: String(line.text) })
            return null
        }
        if (++calls > maxCalls) {
            stopped = spec.pastCalls(maxCalls)
            throw new Error(stopped)
        }
        if (kind === "read") return bakeMapsAsBytes(read(String(payload)))
        if (kind === "pixels") return pixelsOf(payload)
        if (kind === "measure") return measureOf(payload)
        if (kind === "nodes") {
            // The level a script's edits land on: the one the person views.
            const ctx = board()
            const level = ctx.getGraph(windowId, ctx.getUserGraphPath(windowId))
            if (!level) throw new Error("The board cannot be read.")
            return level.nodes.map(n => {
                found.set(n.id, { id: n.id, type: n.type })
                // An exported proxy says which way it faces: an input
                // and an output may share a name, as a node's ports do.
                const facing = classifyExportedPrimitive(n, level.connections)
                const direction = facing === "input" ? "in" : facing === "output" ? "out" : undefined
                return { id: n.id, type: n.type, ...(n.label ? { name: n.label } : {}), ...(direction ? { direction } : {}) }
            })
        }
        if (kind === "file") {
            // { file, bytes: true } is readFile(path, { bytes: true }); a bare path is the text form.
            const asBytes = payload !== null && typeof payload === "object" && (payload as { bytes?: unknown }).bytes === true
            const given = asBytes ? (payload as { file?: unknown }).file : payload
            let path: string
            try {
                path = ownFile("readFile", given, undefined, caller.kind === "extension")
            } catch (e) {
                throw new Error(`readFile: ${(e instanceof Error ? e.message : String(e)).replace(/^readFile: /, "")}`)
            }
            const size = magerie.fs.stat(path)
            if (size.ok && size.value.size > SCRIPT_READ_MAX_BYTES) {
                throw new Error(`readFile: ${path} is ${Math.round(size.value.size / 1048576)} MB; readFile takes up to ${SCRIPT_READ_MAX_BYTES / 1048576} MB.`)
            }
            if (asBytes) {
                const bytes = magerie.fs.readFileBuffer(path)
                if (!bytes.ok) throw new Error(`readFile: ${bytes.error.message}`)
                return withBytes(null, bytes.value)
            }
            const read = magerie.fs.readFile(path)
            if (!read.ok) throw new Error(`readFile: ${read.error.message}`)
            return read.value
        }
        if (kind === "list") {
            try {
                return listOf(payload)
            } catch (e) {
                throw new Error(`listFolder: ${e instanceof Error ? e.message : String(e)}`)
            }
        }
        if (kind === "write") return writeText(payload)
        if (kind === "place") return place()
        if (kind === "op") {
            return scriptOpCall(payload, {
                addNode: (type, params) => {
                    const made = callTool("graph_action", { actions: [{ action: "addNode", type, position: place() ?? undefined, params }] }) as { results: Array<{ id: string }> }
                    return made.results[0].id
                },
                connect: (from, toNode, toPort) => {
                    callTool("graph_action", { actions: [{ action: "addConnection", fromNode: from.$node, fromPort: from.$port, toNode, toPort }] })
                },
            })
        }
        if (kind === "tool") {
            const call = payload as { name: string; args: Record<string, unknown>; bytesArg?: string }
            const sent = bytes !== undefined && typeof call.bytesArg === "string" ? { [call.bytesArg]: bytes } : undefined
            return callTool(String(call.name), call.args ?? {}, sent)
        }
        throw new Error(`Unknown call: ${kind}.`)
    }

    const host = (kind: string, json: string, bytes?: ArrayBuffer): ScriptHostAnswer => {
        try {
            const value = answer(kind, JSON.parse(json), bytes)
            if (value instanceof WithBytes) return { json: JSON.stringify({ ok: true, value: value.value ?? null }), bytes: value.bytes }
            return JSON.stringify({ ok: true, value: value ?? null })
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e)
            // A tool's write outside the grants (a param naming a file) stops
            // the run too, as the run's own writes do.
            if (caller.kind === "extension" && caller.asked !== null) stopped ??= message
            return JSON.stringify({ ok: false, error: message })
        }
    }

    class Failed extends Error {
        constructor(message: string, readonly where: ScriptWhere | null) { super(message) }
    }

    let value: unknown = null
    // Whether the run appended to the history: a call that changed nothing
    // (a setParams to the values held) is no step.
    let made = false
    try {
        made = runAsOneStepOrNoneMade(spec.undoLabel, () => {
            const outcome = runner.run({
                prelude: spec.prelude ?? SCRIPT_PRELUDE, source: module ? source : WRAP_HEAD + source + WRAP_TAIL, module, name, host, timeoutMs,
                ...(spec.memoryLimitBytes ? { memoryLimitBytes: spec.memoryLimitBytes } : {}),
            })
            if (outcome.peakBytes !== undefined) heap = { peakBytes: outcome.peakBytes, leftBytes: outcome.leftBytes }
            if (!outcome.ok) {
                const message = outcome.pastTime
                    ? spec.pastTime
                    : outcome.pastMemory && spec.pastMemory ? spec.pastMemory
                    : outcome.message || "The script failed."
                throw new Failed(message, scriptFrame(outcome.stack, name, imported, !module))
            }
            if (stopped !== null) throw new Failed(stopped, null)
            value = (JSON.parse(outcome.result) as { value: unknown }).value
            // The writes, in the order the run made them. A failure here puts
            // the board back; a file already moved stays, and is named.
            for (const w of pending) {
                let why: string | null = null
                if (w.kind === "file") {
                    // A file there goes to the Trash first, where Put Back
                    // brings it back (design v2): no list of what a run
                    // made, so the person's own file under an old output's
                    // name is never lost.
                    const there = magerie.fs.exists(w.to)
                    if (there) {
                        const trashed = magerie.shell.moveToTrash(w.to)
                        if (!trashed.ok) why = `the file there could not go to the Trash (${trashed.error}), so it is as it was`
                    }
                    if (why === null) {
                        const moved = magerie.fs.rename(w.staged, w.to)
                        if (!moved.ok) {
                            const copied = magerie.fs.copy(w.staged, w.to)
                            if (!copied.ok) why = `${copied.error.message}${there ? " (the old one is in the Trash)" : ""}`
                        }
                    }
                    if (why === null && there) replaced.push(w.to)
                } else {
                    const saved = board().saveDocument(windowId, w.given ? w.to : undefined)
                    if (!saved.success) why = saved.error ?? "Save failed."
                }
                if (why !== null) throw new Failed(`It finished, but ${w.to} could not be written: ${why}${files.length > 0 ? ` (written: ${files.join(", ")})` : ""}`, null)
                files.push(w.to)
            }
            if (saveTo !== null) {
                refused = null
                // The run's own output: a second run of the script
                // writes it again, as a compiler's -o does.
                let why: string | null = null
                try {
                    const saved = board().saveDocument(windowId, String(resolvePath(saveTo)), true)
                    if (saved.success) { if (saved.filePath) files.push(saved.filePath) } else why = saved.error ?? "Save failed."
                } catch (e) {
                    why = e instanceof Error ? e.message : String(e)
                }
                if (why !== null) throw new Failed(`The script finished, but the board could not be saved: ${why}`, null)
            }
        }).made
    } catch (e) {
        if (!(e instanceof Failed)) throw e
        if (workingSizeBefore !== undefined) board().workingSize(windowId, workingSizeBefore)
        const where = e.where
        // The refused call is the cause only when its reason is what stopped the run.
        const cause = refused as Refused | null
        const error = {
            message: e.message,
            ...(where ? { where } : {}),
            ...(cause && cause.error === e.message ? { refused: { tool: cause.tool, args: cause.args } } : {}),
        }
        const asked = caller.kind === "extension" ? caller.asked : null
        return { success: false, error, ...facts(), undoSteps: 0, ...(asked !== null ? { needsFolder: asked } : {}) }
    } finally {
        if (stageRoot !== null) magerie.fs.deleteRecursive(stageRoot)
    }

    const meshes = ctx === null ? [] : nodes.filter(n => n.type === "mesh").flatMap(n => {
        const mesh = ctx.readMesh(windowId, n.id)
        if ("error" in mesh) return []
        return [{ nodeId: n.id, vertices: mesh.vertices, edges: mesh.edges, faces: mesh.faces, triangles: mesh.triangles, bounds: mesh.bounds, hash: mesh.hash }]
    })
    return { success: true, value, ...facts(), meshes, undoSteps: made ? 1 : 0 }
}
