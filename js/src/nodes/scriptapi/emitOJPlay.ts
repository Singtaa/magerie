// "Copy as OJPlay Code": a board (or a selection and everything upstream of
// it) as one TypeScript module for OJPlay's `tex`, the script API's spelling
// (the contract agreed with OJPlay's `tex`):
//
//   // Written by Magerie from grass.mage. Edits here are replaced on the next export.
//   import { tex } from "oj"
//
//   const { blur, noise } = tex.canvas(512)
//
//   const patches = noise("perlin", { scale: 3, seed: 11, tile: true })
//   const soft = blur(patches, { radius: 6, edges: "wrap" })
//   export const grass = soft
//
// One const per node in dependency order (Kahn, ties in board order); a
// param only where it differs from the node's default; Edges Auto written as
// the wrap or clamp it resolved to, when the caller knows the tiles; an Image
// Exporter as an `export const`. A node with no script op (or one the target
// lacks) is a comment naming it, and so is every node that needs it.

//
// Every call is checked against OJPlay tex's own node table (texNodeTable.ts,
// vendored from onejs-play, #1196), not against Magerie's script API: a node
// tex lacks, an option it has no key for, more images than it takes, or an
// output it does not return is a comment with the reason, never a call that
// throws or quietly draws something else. An option is left out only where
// it equals both the node's default and tex's.

import { nodeRegistry } from "../registry"
import { SCRIPT_OP_SPECS } from "./specs"
import { TEX_NODE_TABLE } from "./texNodeTable"
import type { NodeDefinition } from "../types"
import { SEED_INPUT_PORT_ID } from "../types"
import type { EmitOJPlayOptions, EmitOJPlayResult, OJPlayConnection, OJPlayGraphNode, OpSpec, TexNodeSpec, TexNodeTable } from "./types"

/** tex's spec for an op: its node, or material(...)'s maps as one, since a
 *  Material is a bundle and no node. */
function texSpecOf(tex: TexNodeTable, op: string): TexNodeSpec | undefined {
    if (op !== "material") return tex.nodes[op]
    const options: Record<string, unknown> = {}
    for (const [k, m] of Object.entries(tex.material.maps)) options[k] = m.default ?? null
    return { images: 0, positional: [], options, outputs: ["material"] }
}

/** What tex draws for an option the call leaves out. A null default is the
 *  canvas's where the canvas has one (tile, bitDepth: the emitter writes
 *  tex.canvas with a size alone), else none. */
function texDefault(tex: TexNodeTable, t: TexNodeSpec, key: string): unknown {
    const d = t.options[key]
    if (d === null && (key === "tile" || key === "bitDepth")) return tex.canvas[key]
    return d
}

/** The Image Exporter's ports (io/export): what it writes, and the alpha it packs. */
const EXPORT_TYPE = "export"
const EXPORT_IMAGE = "in-image"
const EXPORT_ALPHA = "in-alpha"
const EXPORT_MATERIAL = "in-material"

/** Kinds OJPlay's tex draws so far, where it draws only some (onejs-play
 *  e25516b): any other is a comment until it has goldens. */
const TEX_KINDS: Record<string, { param: string; values: readonly string[] }> = {
    sdfShape: { param: "shape", values: ["circle", "ellipse", "vesica"] },
}

const RESERVED = new Set([
    "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete", "do", "else",
    "enum", "export", "extends", "false", "finally", "for", "function", "if", "import", "in", "instanceof",
    "new", "null", "return", "super", "switch", "this", "throw", "true", "try", "typeof", "var", "void",
    "while", "with", "yield", "let", "static", "implements", "interface", "package", "private",
    "protected", "public", "await", "async", "of", "tex", "undefined", "NaN", "Infinity",
])

/** The generic op per node type (not an alias such as mul). */
function specsByNode(): Map<string, OpSpec> {
    const out = new Map<string, OpSpec>()
    for (const s of SCRIPT_OP_SPECS) if (!s.pinned && !out.has(s.nodeType)) out.set(s.nodeType, s)
    return out
}

/** The image input ports a spec's leading image arguments read, in order.
 *  Rest images (composite) are the wired ones, in port order. */
function opImagePorts(def: NodeDefinition, spec: OpSpec, wired: (port: string) => boolean): string[] {
    if (spec.takesMaterial) return def.ports.inputs.filter(p => p.type === "material").map(p => p.id).slice(0, 1)
    const images = def.ports.inputs.filter(p => p.type === "image").map(p => p.id)
    if (spec.restImages) {
        const on = images.filter(wired)
        return on.length > 0 ? on : images.slice(0, spec.imageArity)
    }
    return images.slice(0, spec.imageArity)
}

function sameValue(a: unknown, b: unknown): boolean {
    return JSON.stringify(a) === JSON.stringify(b)
}

/** A value as a TypeScript literal: numbers as their shortest exact form. */
function literal(v: unknown): string {
    if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "undefined"
    if (Array.isArray(v)) return `[${v.map(literal).join(", ")}]`
    const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined)
    return `{ ${entries.map(([k, x]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${literal(x)}`).join(", ")} }`
}

function camel(label: string): string {
    const words = label.replace(/[^A-Za-z0-9]+/g, " ").trim().split(" ").filter(Boolean)
    if (words.length === 0) return ""
    const s = words.map((w, i) => i === 0 ? w.charAt(0).toLowerCase() + w.slice(1) : w.charAt(0).toUpperCase() + w.slice(1)).join("")
    return /^[0-9]/.test(s) ? `_${s}` : s
}

function fileStem(path: unknown): string {
    if (typeof path !== "string" || path.length === 0) return ""
    const base = path.split(/[\\/]/).pop() ?? ""
    return base.replace(/\.[^.]*$/, "")
}

/** Kahn over the scope's connections, ties in board order. */
function runOrder(ids: string[], connections: readonly OJPlayConnection[]): string[] {
    const inScope = new Set(ids)
    const indeg = new Map(ids.map(id => [id, 0]))
    const edges = connections.filter(c => inScope.has(c.fromNodeId) && inScope.has(c.toNodeId))
    for (const c of edges) indeg.set(c.toNodeId, indeg.get(c.toNodeId)! + 1)
    const order: string[] = []
    const ready = ids.filter(id => indeg.get(id) === 0)
    while (ready.length > 0) {
        const id = ready.shift()!
        order.push(id)
        for (const c of edges) {
            if (c.fromNodeId !== id) continue
            const d = indeg.get(c.toNodeId)! - 1
            indeg.set(c.toNodeId, d)
            if (d === 0) {
                // Keep board order among the newly ready.
                const at = ready.findIndex(r => ids.indexOf(r) > ids.indexOf(c.toNodeId))
                if (at < 0) ready.push(c.toNodeId)
                else ready.splice(at, 0, c.toNodeId)
            }
        }
    }
    return order
}

/** The selection and everything upstream of it, in board order. */
function scopeOf(nodes: readonly OJPlayGraphNode[], connections: readonly OJPlayConnection[], selection?: readonly string[]): string[] {
    if (!selection) return nodes.map(n => n.id)
    const want = new Set(selection)
    const stack = [...selection]
    while (stack.length > 0) {
        const id = stack.pop()!
        for (const c of connections) {
            if (c.toNodeId === id && !want.has(c.fromNodeId)) {
                want.add(c.fromNodeId)
                stack.push(c.fromNodeId)
            }
        }
    }
    return nodes.filter(n => want.has(n.id)).map(n => n.id)
}

/** A board wire's ports as short ids: documents prefix them with the node id. */
function shortWire(c: OJPlayConnection): OJPlayConnection {
    const strip = (node: string, port: string) => port.startsWith(`${node}-`) ? port.slice(node.length + 1) : port
    return { fromNodeId: c.fromNodeId, fromPortId: strip(c.fromNodeId, c.fromPortId), toNodeId: c.toNodeId, toPortId: strip(c.toNodeId, c.toPortId) }
}

export function emitOJPlay(input: EmitOJPlayOptions): EmitOJPlayResult {
    const opts = { ...input, connections: input.connections.map(shortWire) }
    const tex = opts.tex ?? TEX_NODE_TABLE
    const byId = new Map(opts.nodes.map(n => [n.id, n]))
    const specs = specsByNode()
    const scope = scopeOf(opts.nodes, opts.connections, opts.selection)
    const order = runOrder(scope, opts.connections)
    const inputOf = (id: string, port: string) => opts.connections.find(c => c.toNodeId === id && c.toPortId === port)

    const opNames = new Set([...specs.values()].map(s => s.name))
    const taken = new Set<string>([...RESERVED, ...opNames, "alpha"])
    const unique = (base: string, fallback: string): string => {
        let name = base || fallback
        if (!/^[A-Za-z_$]/.test(name)) name = `_${name}`
        let n = 2
        const root = name
        while (taken.has(name)) name = `${root}${n++}`
        taken.add(name)
        return name
    }

    const varOf = new Map<string, string>()          // node id -> its const
    const multi = new Map<string, Map<string, string>>() // node id -> port id -> member name ("": the call itself), for a record
    const missing = new Map<string, string>()        // node id -> why it has no code
    const lines: string[] = []
    const used = new Set<string>()
    const exportsOut: string[] = []
    const skipped: EmitOJPlayResult["skipped"] = []
    const describe = (n: OJPlayGraphNode) => {
        const def = nodeRegistry.get(n.type as never)
        return `${def?.displayName ?? n.type} "${n.label}"`
    }

    /** The expression for a connection's source, or why there is none. */
    const refOf = (c: OJPlayConnection): { expr: string } | { needs: string } => {
        const src = byId.get(c.fromNodeId)
        if (!src) return { needs: `node ${c.fromNodeId}` }
        if (missing.has(src.id)) return { needs: describe(src) }
        const v = varOf.get(src.id)
        if (!v) return { needs: describe(src) }
        const outs = multi.get(src.id)
        if (!outs) {
            // A single-image op stands for the node's first output only.
            const first = nodeRegistry.get(src.type as never)?.ports.outputs[0]?.id
            if (first && c.fromPortId !== first) return { needs: `${describe(src)}'s ${c.fromPortId.replace(/^out-/, "")} output` }
            return { expr: v }
        }
        const out = outs.get(c.fromPortId)
        // An image-first op's own image: the call itself.
        if (out === "") return { expr: v }
        if (out === undefined) return { needs: `${describe(src)}'s ${c.fromPortId.replace(/^out-/, "")} output` }
        return { expr: `${v}.${out}` }
    }

    const skip = (n: OJPlayGraphNode, reason: string) => {
        missing.set(n.id, reason)
        skipped.push({ nodeId: n.id, type: n.type, label: n.label, reason })
        lines.push(`// ${describe(n)}: ${reason}`)
    }

    for (const id of order) {
        const n = byId.get(id)!
        const def = nodeRegistry.get(n.type as never)
        if (!def) { skip(n, "an unknown node type"); continue }

        if (n.type === EXPORT_TYPE) {
            const port = inputOf(n.id, EXPORT_MATERIAL) ?? inputOf(n.id, EXPORT_IMAGE)
            if (!port) { skip(n, "nothing wired in"); continue }
            const src = refOf(port)
            if ("needs" in src) { skip(n, `needs ${src.needs}`); continue }
            let expr = src.expr
            const alphaPort = port.toPortId === EXPORT_IMAGE ? inputOf(n.id, EXPORT_ALPHA) : undefined
            if (alphaPort) {
                if (!tex.nodes.alpha) { skip(n, "OJPlay's tex has no alpha"); continue }
                const a = refOf(alphaPort)
                if ("needs" in a) { skip(n, `needs ${a.needs}`); continue }
                expr = `alpha(${expr}, ${a.expr})`
                used.add("alpha")
            }
            const name = unique(camel(fileStem(n.params?.filePath)) || camel(n.label), "texture")
            lines.push(`export const ${name} = ${expr}`)
            exportsOut.push(name)
            continue
        }

        const spec = specs.get(n.type)
        if (!spec) { skip(n, "no OJPlay code for this node yet"); continue }
        const t = texSpecOf(tex, spec.name)
        if (!t) { skip(n, `not in OJPlay's tex yet (${spec.name})`); continue }
        const texKinds = TEX_KINDS[n.type]
        const kindValue = texKinds ? (n.params?.[texKinds.param] ?? (def.getDefaultParams() as Record<string, unknown>)[texKinds.param]) : undefined
        if (texKinds && !texKinds.values.includes(kindValue as string)) {
            skip(n, `OJPlay's tex draws ${texKinds.values.join(", ")} so far (${String(kindValue)})`)
            continue
        }

        const defaults = def.getDefaultParams() as Record<string, unknown>
        const params = { ...defaults, ...(n.params ?? {}) }
        const args: string[] = []
        let blocked: string | null = null

        // Leading images, then a material for materialLight.
        const imagePorts = opImagePorts(def, spec, port => inputOf(n.id, port) !== undefined)
        for (const port of imagePorts) {
            const c = inputOf(n.id, port)
            if (!c) { blocked = `its ${def.ports.inputs.find(p => p.id === port)?.name ?? port} input is not wired`; break }
            const r = refOf(c)
            if ("needs" in r) { blocked = `needs ${r.needs}`; break }
            args.push(r.expr)
        }
        if (blocked) { skip(n, blocked); continue }

        // Wired params (alignWithParam ports and in-param-<key>) take their
        // value from the caller's run, where it has one.
        const wiredKeys = new Map<string, string>()
        for (const p of def.ports.inputs) {
            const key = p.alignWithParam ?? (p.id.startsWith("in-param-") ? p.id.slice("in-param-".length) : undefined)
            if (key && inputOf(n.id, p.id)) wiredKeys.set(key, p.id)
        }
        for (const [key, port] of wiredKeys) {
            const v = opts.wiredValue?.(n.id, port)
            if (v === undefined) { blocked = `its ${key} is wired to a value Magerie did not pass`; break }
            // The graph Seed adds to the node's own Seed; any other wire replaces.
            params[key] = port === SEED_INPUT_PORT_ID ? Number(params[key] ?? 0) + Number(v) : v
        }
        if (blocked) { skip(n, blocked); continue }

        const size = spec.namespace === "generators"
            ? { width: (params.width as number | null) ?? opts.canvas.width, height: (params.height as number | null) ?? opts.canvas.height }
            : opts.canvas
        const drawn = spec.emitResolve ? spec.emitResolve(params, size, t?.options) : params
        const blockedWhy = spec.emitBlocked?.(params, size, t?.options)
        if (blockedWhy) { skip(n, blockedWhy); continue }
        const derived = spec.derived ?? {}
        // Any other wired input has no place in the call: the code would draw
        // without it, so the node is a comment.
        const consumed = new Set([...imagePorts, ...wiredKeys.values(), ...(spec.imageOptions ?? []).map(k => `in-${k}`)])
        const dropped = def.ports.inputs.find(p => !consumed.has(p.id) && inputOf(n.id, p.id))
        if (dropped) { skip(n, `its ${dropped.name} input has no OJPlay code yet`); continue }
        const options: Record<string, unknown> = {}
        // Material's channels: a wired map is an image option.
        for (const key of spec.imageOptions ?? []) {
            const c = inputOf(n.id, `in-${key}`)
            if (!c) continue
            const r = refOf(c)
            if ("needs" in r) { blocked = `needs ${r.needs}`; break }
            options[key] = { __expr: r.expr }
        }
        if (blocked) { skip(n, blocked); continue }

        for (const [key, schema] of Object.entries(def.parameters)) {
            if (schema.type === "button" || (schema as { readOnly?: boolean }).readOnly) continue
            if (key in options || !(key in drawn) || key in derived) continue
            let v = drawn[key]
            const edgesPort = spec.edgesFrom ?? imagePorts[0]
            if (key === "edges" && v === "auto" && edgesPort && opts.outputTiles) {
                // The source decides Auto, as every executor; written out so
                // a reader need not know the tiles rule. Nothing wired: clamp.
                const c = inputOf(n.id, edgesPort)
                const tiles = c ? opts.outputTiles(c.fromNodeId, c.fromPortId) : false
                if (tiles !== undefined) v = tiles ? "wrap" : "clamp"
            }
            if (spec.namespace === "generators" && (key === "width" || key === "height")) {
                const size = key === "width" ? opts.canvas.width : opts.canvas.height
                if (v === null || v === size) continue
            }
            // Left out only where neither side would draw it otherwise. A key
            // tex has no option for, at the node's default: an option the node
            // gained after tex's table, whose default draws as before it.
            if (sameValue(v, defaults[key]) && (!t || v === null || v === undefined || !(key in t.options) || sameValue(v, texDefault(tex, t, key)))) continue
            options[key] = v
        }
        // A derived option is written only where the node draws another
        // value than the call would without it (both sides draw it alike).
        for (const [key, implied] of Object.entries(derived)) {
            if (!(key in options) && key in drawn && !sameValue(drawn[key], implied(drawn, size))) options[key] = drawn[key]
        }
        // Every option must be one tex has a key for: any other would throw,
        // or be dropped and draw something else.
        const unknown = t ? Object.keys(options).find(k => !(k in t.options)) : undefined
        if (unknown) {
            const v = options[unknown]
            skip(n, `OJPlay's tex has no option "${unknown}" (${v && typeof v === "object" && "__expr" in (v as object) ? (v as { __expr: string }).__expr : literal(v)})`)
            continue
        }
        if (t) {
            const most = t.images + (t.optionalImages ?? 0)
            const count = spec.takesMaterial ? args.length - 1 : args.length
            if (count < t.images || count > most) {
                skip(n, `OJPlay's tex ${spec.name} takes ${t.optionalImages ? `${t.images} to ${most}` : t.images} images, this one ${count}`)
                continue
            }
        }
        let kind = ""
        // A kind only where tex reads a leading string as the same param.
        if (spec.kindParam && spec.kindParam in options && (!t || t.kind === spec.kindParam)) {
            kind = literal(options[spec.kindParam])
            delete options[spec.kindParam]
        }
        if (kind) args.push(kind)
        const optEntries = Object.entries(options)
        if (optEntries.length > 0) {
            args.push(`{ ${optEntries.map(([k, v]) => `${k}: ${v && typeof v === "object" && "__expr" in (v as object) ? (v as { __expr: string }).__expr : literal(v)}`).join(", ")} }`)
        } else if (spec.returnsMaterial) {
            args.push("{}")
        }

        const name = unique(camel(n.label), camel(def.displayName) || n.type)
        varOf.set(n.id, name)
        // A record where tex returns one (more than one output), and only the
        // outputs tex returns: a wire from another is a comment.
        if (spec.outputs && (!t || t.outputs.length > 1)) {
            const ports = new Map<string, string>()
            for (const o of spec.outputs) {
                const port = spec.outputPorts?.[o] ?? `out-${o}`
                // tex returns it, and calls the same port by it.
                const own = spec.imageWithMembers && o === spec.outputs[0] && (!t || t.imageFirst === true)
                if (!t || (t.outputs.includes(o) && (t.ports?.[o] ?? `out-${o}`) === port)) ports.set(port, own ? "" : o)
            }
            multi.set(n.id, ports)
        }
        used.add(spec.name)
        lines.push(`const ${name} = ${spec.name}(${args.join(", ")})`)
    }

    // No exporter in scope: export what nothing in scope reads.
    if (exportsOut.length === 0) {
        const read = new Set(opts.connections.filter(c => scope.includes(c.toNodeId)).map(c => c.fromNodeId))
        const sinks = order.filter(id => varOf.has(id) && !read.has(id)).map(id => varOf.get(id)!)
        if (sinks.length > 0) {
            lines.push(`export { ${sinks.join(", ")} }`)
            exportsOut.push(...sinks)
        }
    }

    const { width, height } = opts.canvas
    const imports = [...used].sort()
    const head = [
        `// Written by Magerie from ${opts.sourceName}. Edits here are replaced on the next export.`,
        `import { tex } from "oj"`,
        "",
    ]
    if (imports.length > 0) {
        head.push(`const { ${imports.join(", ")} } = tex.canvas(${width}${height !== width ? `, { height: ${height} }` : ""})`, "")
    }
    const bindings = order.filter(id => varOf.has(id)).map(id => ({ nodeId: id, name: varOf.get(id)! }))
    return { code: [...head, ...lines].join("\n") + "\n", exports: exportsOut, bindings, skipped }
}
