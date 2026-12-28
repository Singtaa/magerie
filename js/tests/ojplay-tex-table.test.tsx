// The OJPlay emitter against OJPlay tex's own node table (#1196, #1155,
// #1191). Six small texture boards (js/tests/test-helpers/ojplayBoards.ts) are
// emitted as Copy as OJPlay Code does, and the file is run against a stand-in
// tex built from the vendored table (texNodeTable.ts, from
// onejs-play's tex-nodes.json): every call must be a node tex has, with images it
// takes, a kind it reads and options it has keys for, every output read must
// be one it returns, and every option the file leaves out must be one where
// tex's default is what the node draws. The stand-in shares no code with the
// emitter's checks. The pixels themselves are OJPlay's side: tex-parity
// --tex-src draws these files against the boards' PNGs.

import { describe, describeIf, test, expect, skip, diagnostic } from "./framework"
import { noiseScaleY } from "../src/nodes"
import { emitOJPlay, TEX_NODE_TABLE, type EmitOJPlayResult, type TexNodeTable } from "../src/nodes/scriptapi"
import { isGPUAvailable } from "../src/pipeline"
import { ojplayBoards, ojplayRoundTrip, type OJPlayBoard } from "./test-helpers"
import type { DocumentGraph } from "../src/document"

const board = (name: string): OJPlayBoard => ojplayBoards().find(b => b.name === name)!

/** A delivered texture's exporter: not a board's seam check (<name>-3x3.png,
 *  a Resize of the texture tiled three times, for looking at on the board). */
const delivered = (n: { type: string; params: unknown }) =>
    n.type === "export" && !/-3x3.png$/.test(String((n.params as { filePath?: string }).filePath ?? ""))

/** Copy as OJPlay Code on the board's delivered exporters. */
function emitBoard({ graph, name, canvas }: OJPlayBoard, tex?: TexNodeTable): EmitOJPlayResult {
    return emitOJPlay({
        nodes: graph.nodes.map(n => ({ id: n.id, type: n.type, label: n.label, params: n.params as Record<string, unknown> })),
        connections: graph.connections,
        selection: graph.nodes.filter(delivered).map(n => n.id),
        sourceName: `${name}.mage`,
        canvas,
        ...(tex ? { tex } : {}),
    })
}

interface TexCall { name: string; op: string; images: number; kind?: string; options: Record<string, unknown> }

/** The emitted module run against a stand-in tex: every call recorded, every
 *  output read checked against the table. Returns the calls and the problems. */
function runOnTex(code: string, table: TexNodeTable): { calls: TexCall[]; problems: string[] } {
    const calls: TexCall[] = []
    const problems: string[] = []
    const IMAGE = Symbol("image")
    let at = ""
    const picture = (op: string, outputs: readonly string[]): object => {
        if (outputs.length === 1 && outputs[0] === "image") return { [IMAGE]: op }
        return new Proxy({}, {
            get(_t, key) {
                if (typeof key !== "string") return undefined
                if (!outputs.includes(key)) problems.push(`${at}: tex ${op} returns ${outputs.join(", ")}, not ${key}`)
                return { [IMAGE]: `${op}.${key}` }
            },
        })
    }
    const isPicture = (v: unknown) => v !== null && typeof v === "object" && (IMAGE in (v as object) || "kind" in (v as object))
    const fn = (op: string) => (...args: unknown[]) => {
        const spec = table.nodes[op]
        if (op === "material") {
            // A bundle, not a node: its maps are the table's material.maps.
            const maps = (args[0] ?? {}) as Record<string, unknown>
            for (const [k, v] of Object.entries(maps)) {
                const m = table.material.maps[k]
                if (!m) problems.push(`${at}: tex material has no map "${k}"`)
                else if (typeof v === "number" && !m.takes.includes("number")) problems.push(`${at}: tex material's ${k} takes an image, given ${v}`)
            }
            for (const [k, m] of Object.entries(table.material.maps)) {
                if (!("default" in m) && !(k in maps)) problems.push(`${at}: tex material needs ${k}`)
            }
            calls.push({ name: at, op, images: 0, options: maps })
            return { kind: "material" }
        }
        if (!spec) { problems.push(`${at}: tex has no ${op}`); return { [IMAGE]: op } }
        let i = 0
        if (spec.material) {
            if (!(args[0] && (args[0] as { kind?: string }).kind === "material")) problems.push(`${at}: tex ${op} takes a material first`)
            i = 1
        }
        let images = 0
        while (i < args.length && isPicture(args[i])) { images++; i++ }
        const most = spec.images + (spec.optionalImages ?? 0)
        if (images < spec.images || images > most) problems.push(`${at}: tex ${op} takes ${spec.images}..${most} images, given ${images}`)
        const call: TexCall = { name: at, op, images, options: {} }
        if (typeof args[i] === "string") {
            if (!spec.kind) problems.push(`${at}: tex ${op} reads no leading string (${String(args[i])})`)
            else call.options[spec.kind] = args[i]
            call.kind = args[i] as string
            i++
        }
        let p = 0
        while (i < args.length && (typeof args[i] === "number" || Array.isArray(args[i]))) {
            const key = spec.positional[p++]
            if (!key) problems.push(`${at}: tex ${op} takes ${spec.positional.length} positional values`)
            else call.options[key] = args[i]
            i++
        }
        if (i < args.length) {
            const opts = args[i] as Record<string, unknown>
            if (opts === null || typeof opts !== "object" || isPicture(opts)) problems.push(`${at}: tex ${op}: unexpected argument ${String(opts)}`)
            else for (const [k, v] of Object.entries(opts)) {
                if (!(k in spec.options)) problems.push(`${at}: tex ${op} has no option "${k}"`)
                call.options[k] = isPicture(v) ? "<image>" : v
            }
            i++
        }
        if (i < args.length) problems.push(`${at}: tex ${op}: ${args.length - i} arguments too many`)
        calls.push(call)
        return picture(op, spec.outputs)
    }
    const canvasFns = new Proxy({}, { get: (_t, key) => typeof key === "string" ? fn(key) : undefined })
    const tex = { canvas: () => canvasFns }
    const body = code.split("\n")
        .filter(l => !l.startsWith("import ") && !l.startsWith("export {"))
        .map(l => l.replace(/^export const /, "const "))
        .map(l => l.replace(/^const (\w+) = (.*)$/, (_m, name: string, rhs: string) => `const ${name} = (__at(${JSON.stringify(name)}), ${rhs})`))
        .join("\n")
    new Function("tex", "__at", body)(tex, (name: string) => { at = name })
    return { calls, problems }
}

/** Colours as tex writes its default: evenly spread stops. */
function normalizeColors(v: unknown): unknown {
    if (!Array.isArray(v)) return v
    if (v.every(c => typeof c === "string")) return v.map((c, i) => ({ position: v.length === 1 ? 0 : i / (v.length - 1), color: (c as string).toLowerCase() }))
    return v.map(s => ({ position: (s as { position: number }).position, color: String((s as { color: string }).color).toLowerCase() }))
}

/** Each option a call leaves out, where tex's default is not what the node draws. */
function defaultProblems(graph: DocumentGraph, emitted: EmitOJPlayResult, calls: TexCall[], table: TexNodeTable, canvas: { width: number; height: number }): string[] {
    const problems: string[] = []
    const byName = new Map(emitted.bindings.map(b => [b.name, b.nodeId]))
    const CANVAS_DEFAULTS: Record<string, unknown> = { tile: table.canvas.tile, bitDepth: table.canvas.bitDepth }
    const materialSpec = { options: Object.fromEntries(Object.entries(table.material.maps).map(([k, m]) => [k, m.default ?? null])) }
    for (const call of calls) {
        const nodeId = byName.get(call.name)
        const node = graph.nodes.find(n => n.id === nodeId)
        const spec = call.op === "material" ? materialSpec : table.nodes[call.op]
        if (!node || !spec) continue
        const p = node.params as Record<string, unknown>
        const w = (p.width as number | null | undefined) ?? canvas.width
        const h = (p.height as number | null | undefined) ?? canvas.height
        for (const [key, texDefaultRaw] of Object.entries(spec.options)) {
            if (key in call.options || key === "width" || key === "height") continue
            if (!(key in p)) continue
            let drawn: unknown = p[key]
            let texDraws: unknown = texDefaultRaw === null ? CANVAS_DEFAULTS[key] : texDefaultRaw
            if (call.op === "noise" && key === "scaleY") {
                const scale = (call.options.scale ?? spec.options.scale) as number
                drawn = noiseScaleY(p as never, p.scale as number, w, h)
                texDraws = spec.options.aspect === "square" ? scale * (h / w) : scale
            } else if (call.op === "noise" && (key === "scaleLock" || key === "aspect")) {
                continue // folded into scaleY above
            } else if (texDraws === undefined) {
                continue // null with no canvas default: "none"
            }
            if (key === "edges" && drawn === "auto" && texDraws === "auto") continue
            if (key === "colors") { drawn = normalizeColors(drawn); texDraws = normalizeColors(texDraws) }
            if (JSON.stringify(drawn) !== JSON.stringify(texDraws)) {
                problems.push(`${call.name} (${node.label}): ${call.op} leaves out ${key}; tex draws ${JSON.stringify(texDraws)}, the node ${JSON.stringify(drawn)}`)
            }
        }
    }
    return problems
}

function check(b: OJPlayBoard, tex?: TexNodeTable) {
    const emitted = emitBoard(b, tex)
    const table = tex ?? TEX_NODE_TABLE
    const { calls, problems } = runOnTex(emitted.code, table)
    return { emitted, calls, problems: [...problems, ...defaultProblems(b.graph, emitted, calls, table, b.canvas)] }
}

/** What a texture board is made of: each must be on one of the boards. */
const USED = [
    "alphaMerge", "blend", "blur", "channelMath", "channelShuffle", "curvature", "directionalWarp", "export", "gradient",
    "gradientMap", "hslAdjust", "invert", "levels", "mask", "noise", "normalMap", "scatter", "slopeBlur", "solidColor",
    "tile", "tileGrid", "transform", "warp",
]

describe("OJPlay emitter: texture boards against tex's own table", () => {
    test("the boards use every node a texture needs, on the way to an exporter", () => {
        const used = new Set<string>()
        for (const b of ojplayBoards()) {
            const { bindings, exports } = emitBoard(b)
            expect({ board: b.name, exports: exports.length > 0 }).toEqual({ board: b.name, exports: true })
            const written = new Set(bindings.map(x => x.nodeId))
            for (const n of b.graph.nodes) if (written.has(n.id) || delivered(n)) used.add(n.type)
        }
        expect(USED.filter(t => !used.has(t))).toEqual([])
    })

    test("every call, option, output and left-out default is one tex has", () => {
        const all: string[] = []
        for (const b of ojplayBoards()) {
            const r = check(b)
            expect({ board: b.name, calls: r.calls.length > 0 }).toEqual({ board: b.name, calls: true })
            all.push(...r.problems.map(p => `${b.name}: ${p}`))
        }
        expect(all).toEqual([])
    })

    test("each board emits whole: no node is a comment", () => {
        for (const b of ojplayBoards()) {
            const r = check(b)
            expect({ board: b.name, skipped: r.emitted.skipped.map(s => `${s.label}: ${s.reason}`) }).toEqual({ board: b.name, skipped: [] })
        }
    })
})

const EMIT_ENV = "MAGERIE_OJPLAY_EMIT_DIR"

describe("OJPlay emitter: the boards' code for tex-parity (instrument, MAGERIE_OJPLAY_EMIT_DIR)", () => {
    test("writes each board's emitted <name>.ts to the directory the variable names", () => {
        const dir = magerie.getenv?.(EMIT_ENV)
        if (!dir) return skip(diagnostic(EMIT_ENV, "the OJPlay round trip with tex-parity --tex-src"))
        const mk = magerie.fs!.mkdir(dir, true)
        if (!mk.ok) throw new Error(`mkdir ${dir}: ${mk.error.message}`)
        for (const b of ojplayBoards()) {
            const r = check(b)
            const wr = magerie.fs!.writeFile(`${dir}/${b.name}.ts`, r.emitted.code)
            if (!wr.ok) throw new Error(`${dir}/${b.name}.ts: ${wr.error.message}`)
            console.log(`[ojplay-emit] ${b.name}.ts: exports ${r.emitted.exports.join(", ")}; ${r.emitted.skipped.length} comments`)
            expect({ board: b.name, exports: r.emitted.exports.length > 0 }).toEqual({ board: b.name, exports: true })
        }
    })
})

describe("OJPlay emitter: the table decides, and says why (#1196)", () => {
    const withNode = (op: string, change: (n: TexNodeTable["nodes"][string]) => TexNodeTable["nodes"][string] | undefined): TexNodeTable => {
        const nodes = { ...TEX_NODE_TABLE.nodes }
        const next = change(nodes[op])
        if (next) nodes[op] = next
        else delete nodes[op]
        return { ...TEX_NODE_TABLE, nodes }
    }

    test("a node tex lacks is a comment naming it, and so is everything that needs it", () => {
        const b = board("petals")
        const r = emitBoard(b, withNode("warp", () => undefined))
        expect(r.skipped.some(s => s.type === "warp" && s.reason === "not in OJPlay's tex yet (warp)")).toBe(true)
        expect(r.code.includes("= warp(")).toBe(false)
        expect(runOnTex(r.code, withNode("warp", () => undefined)).problems).toEqual([])
    })

    test("an option tex has no key for is a comment with the value, never written or dropped", () => {
        const b = board("petals")
        const strip = (n: TexNodeTable["nodes"][string]) => {
            const { persistence: _gone, ...options } = n.options
            return { ...n, options }
        }
        const table = withNode("noise", strip)
        const r = emitBoard(b, table)
        const lobe = r.skipped.find(s => s.label === "Broad Petal Lobe Noise")
        expect(lobe?.reason).toBe(`OJPlay's tex has no option "persistence" (0.4)`)
        expect(runOnTex(r.code, table).problems).toEqual([])
    })

    test("an option is left out only where tex's default and the node's agree", () => {
        const b = board("petals")
        // tex's default octaves moved off the node's: every noise now writes it.
        const table = withNode("noise", n => ({ ...n, options: { ...n.options, octaves: 7 } }))
        const r = emitBoard(b, table)
        const noiseLines = r.code.split("\n").filter(l => / = noise\(/.test(l))
        expect(noiseLines.length > 0).toBe(true)
        expect(noiseLines.every(l => /octaves: \d/.test(l))).toBe(true)
        expect(check(b, table).problems).toEqual([])
    })

    test("Noise off a square picture writes its scaleY: tex squares a lock Y the script draws at X", () => {
        // wood-board is 256 x 512: a noise at the canvas with scaleY = scale.
        const r = check(board("wood-board"))
        const noises = r.calls.filter(c => c.op === "noise")
        expect(noises.length > 0).toBe(true)
        expect(r.problems).toEqual([])
    })

    test("more images than tex takes is a comment (composite takes a base and three layers)", () => {
        const b = board("petals")
        const r = emitBoard(b, withNode("blend", n => ({ ...n, images: 3 })))
        expect(r.skipped.some(s => s.type === "blend" && s.reason === "OJPlay's tex blend takes 3 images, this one 2")).toBe(true)
    })
})

describeIf(isGPUAvailable(), "OJPlay emitter: the boards' code through Magerie's script API gives the board (#1191, #1155)", () => {
    for (const { name, graph, canvas } of ojplayBoards()) {
        test(`${name}: every node the code writes gives the board's pixels and tiles`, async () => {
            const rt = await ojplayRoundTrip(graph, `${name}.mage`, canvas)
            expect(rt.compared.length).toBeGreaterThan(10)
            const off = rt.compared.filter(c => c.diff !== 0 || c.tiles !== c.boardTiles)
                .map(c => `${c.label}: diff ${c.diff}, tiles ${c.tiles} vs board ${c.boardTiles}`)
            expect({ board: name, off }).toEqual({ board: name, off: [] })
        })
    }
})
