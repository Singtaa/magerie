// Turns the spec table into the callable magerie.generators / magerie.ops,
// bound to one node's arena.

import { nodeRegistry } from "../registry"
import { normalizeOpParams } from "./params"
import { scriptAnim } from "./anim"
import { scriptText } from "./text"
import { SCRIPT_OP_SPECS } from "./specs"
import type { ScriptResourceArena } from "./arena"
import type { GPUContext } from "../../pipeline"
import { mixTiles } from "../_edges"
import type { NodeDefinition } from "../types"
import type { OpSpec, ScriptAPI, ScriptImage, ScriptImageLike, ScriptImageRecord, ScriptMaterial, ScriptOpFn, BuildScriptAPIOptions, OpRunExtra } from "./types"

export function buildScriptAPI(build: BuildScriptAPIOptions): ScriptAPI {
    const api: ScriptAPI = { generators: {}, ops: {}, anim: scriptAnim, text: scriptText }
    for (const spec of SCRIPT_OP_SPECS) {
        api[spec.namespace][spec.name] = makeOpFunction(spec, build)
    }
    return api
}

/** The global namespace on the prototype chain, this node's ops layered on
 *  top. Scoping via the injected parameter, not the real global, is what
 *  ties op results to the node's arena lifetime. */
export function makeScopedMagerie(api: ScriptAPI): Record<string, unknown> {
    const base = (globalThis as Record<string, unknown>).magerie
    const proto = base !== null && typeof base === "object" ? base : null
    const scoped = Object.create(proto) as Record<string, unknown>
    scoped.ops = api.ops
    scoped.generators = api.generators
    scoped.anim = api.anim
    scoped.text = api.text
    return scoped
}

function makeOpFunction(spec: OpSpec, build: BuildScriptAPIOptions): ScriptOpFn {
    const label = `magerie.${spec.namespace}.${spec.name}`
    return (...args: unknown[]): ScriptImage | ScriptImageRecord | ScriptMaterial => {
        const gpu = build.gpu
        if (!gpu) throw new Error(`${label}: GPU is not available in this environment`)
        const def = nodeRegistry.get(spec.nodeType)
        if (!def) throw new Error(`${label}: node type "${spec.nodeType}" is not registered`)

        const images: ScriptImageLike[] = []
        let i = 0
        let material: ScriptMaterial | undefined
        if (spec.takesMaterial) {
            const m = args[0] as ScriptMaterial | undefined
            if (!m || typeof m !== "object" || m.kind !== "material") {
                throw new Error(`${label}: argument 1 must be a material (magerie.ops.material({ albedo, ... })), got ${describeArg(m)}`)
            }
            for (const img of materialImages(m)) {
                if ((img as ScriptImage).disposed === true) throw new Error(`${label}: the material holds a disposed image`)
            }
            material = m
            i = 1
        }
        for (const end = i + spec.imageArity; i < end; i++) {
            const a = args[i]
            if (!isImageLike(a)) {
                throw new Error(
                    `${label}: argument ${i + 1} must be an image ` +
                    `({ textureId, width, height }), got ${describeArg(a)}`,
                )
            }
            if ((a as ScriptImage).disposed === true) {
                throw new Error(`${label}: argument ${i + 1} has been disposed`)
            }
            images.push(a)
        }
        for (; spec.restImages && i < args.length && isImageLike(args[i]); i++) {
            if ((args[i] as ScriptImage).disposed === true) throw new Error(`${label}: argument ${i + 1} has been disposed`)
            images.push(args[i] as ScriptImageLike)
        }

        // Tail: kind string, primary scalar, options object.
        let kind: string | undefined
        let scalar: number | undefined
        let opts: Record<string, unknown> | undefined
        for (; i < args.length; i++) {
            const a = args[i]
            if (a === undefined) continue
            if (isImageLike(a)) {
                throw new Error(`${label}: too many image arguments (takes ${spec.imageArity})`)
            }
            if (typeof a === "string" && kind === undefined) kind = a
            else if (typeof a === "number" && scalar === undefined) scalar = a
            else if (isPlainObject(a) && opts === undefined) opts = a as Record<string, unknown>
            else throw new Error(`${label}: unexpected argument ${describeArg(a)}`)
        }

        const named: Record<string, ScriptImageLike> = {}
        if (spec.imageOptions && opts) {
            const rest: Record<string, unknown> = {}
            for (const [key, value] of Object.entries(opts)) {
                if (!spec.imageOptions.includes(key)) { rest[key] = value; continue }
                if (isImageLike(value)) {
                    if ((value as ScriptImage).disposed === true) throw new Error(`${label}: option "${key}" has been disposed`)
                    named[key] = value
                } else if (key in def.parameters) {
                    rest[key] = value
                } else if (value !== undefined) {
                    throw new Error(`${label}: option "${key}" must be an image, got ${describeArg(value)}`)
                }
            }
            opts = rest
        }
        const { params, explicit } = normalizeOpParams(def, spec, label, kind, scalar, opts, spec.imageOptions)
        const extra: OpRunExtra = { named, material }
        if (spec.returnsMaterial) return spec.run({ gpu, defaultSize: build.defaultSize }, images, params, explicit, extra) as ScriptMaterial
        // Edges Auto reads each input's tiles, so the memo does too.
        const inputKey = [...(material ? materialImages(material) : []), ...images, ...Object.values(named)]
            .map(im => im.textureId + (im.tiles === true ? "~" : "")).join(",")
        const materialScalars = material ? stableJson([material.roughness, material.metallic, material.ao, material.opacity, material.emissiveColor].map(v => isImageLike(v) ? null : v ?? null)) : ""
        const memoKey = `${label}|${inputKey}|${materialScalars}|${stableJson(params)}`
        if (spec.outputs) {
            const hit = build.arena.lookupRecord(memoKey)
            if (hit) return spec.imageWithMembers ? withMembers(spec.outputs, hit) : hit
            const raw = spec.run({ gpu, defaultSize: build.defaultSize }, images, params, explicit, extra)
            const record = raw as Record<string, ScriptImageLike>
            const bad = spec.outputs.some(name => {
                const member = record[name]
                return !member || typeof member.textureId !== "string" || member.textureId.length === 0
            })
            if (bad) {
                // Free the members that did come back before failing the call.
                for (const name of spec.outputs) {
                    const id = record[name]?.textureId
                    if (typeof id === "string" && id.length > 0) gpu.releaseTexture(id)
                }
                throw new Error(`${label}: GPU operation failed`)
            }
            // Each member under the node's keepsTiles rule, as the pipeline
            // applies it to every output port (Channel Split's r, g, b, a).
            const kept: Record<string, ScriptImageLike> = {}
            for (const name of spec.outputs) kept[name] = withKeptTiles(def, images, record[name])
            const adopted = build.arena.adoptRecord(memoKey, kept)
            return spec.imageWithMembers ? withMembers(spec.outputs, adopted) : adopted
        }
        const hit = build.arena.lookup(memoKey)
        if (hit) return hit

        const raw = spec.run({ gpu, defaultSize: build.defaultSize }, images, params, explicit, extra) as ScriptImageLike
        if (!raw || typeof raw.textureId !== "string" || raw.textureId.length === 0) {
            throw new Error(`${label}: GPU operation failed`)
        }
        return build.arena.adopt(memoKey, withKeptTiles(def, images, raw))
    }
}

/** The first output, carrying every output as a member (itself too), not
 *  enumerable, so a copy or a JSON of it stays a plain image. */
function withMembers(outputs: readonly string[], record: ScriptImageRecord): ScriptImage {
    const head = record[outputs[0]]
    for (const name of outputs) {
        if (!(name in head)) Object.defineProperty(head, name, { value: record[name], enumerable: false })
    }
    return head
}

/** The pipeline's keepsTiles rule (applyKeepsTiles): a per-pixel node's
 *  output tiles when every input does, unless run() said otherwise. */
function withKeptTiles(def: NodeDefinition, images: ScriptImageLike[], raw: ScriptImageLike): ScriptImageLike {
    if (raw.tiles !== undefined || !def.keepsTiles || !mixTiles(images)) return raw
    return { ...raw, tiles: true }
}

function materialImages(m: ScriptMaterial): ScriptImageLike[] {
    return [m.albedo, m.normal, m.roughness, m.metallic, m.height, m.ao, m.emissive, m.opacity]
        .filter((v): v is ScriptImageLike => isImageLike(v))
}

function isImageLike(a: unknown): a is ScriptImageLike {
    if (a === null || typeof a !== "object") return false
    const o = a as Record<string, unknown>
    return typeof o.textureId === "string"
        && typeof o.width === "number"
        && typeof o.height === "number"
}

function isPlainObject(a: unknown): boolean {
    return a !== null && typeof a === "object" && !Array.isArray(a)
}

function describeArg(a: unknown): string {
    if (a === null) return "null"
    const t = typeof a
    if (t !== "object") return `${t} ${String(a)}`
    try {
        const json = JSON.stringify(a)
        return json.length > 60 ? `${json.slice(0, 57)}...` : json
    } catch {
        return "object"
    }
}

/** Sorted keys, for memo keys. */
function stableJson(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`
    if (value !== null && typeof value === "object") {
        const o = value as Record<string, unknown>
        const keys = Object.keys(o).sort()
        return `{${keys.map(k => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(",")}}`
    }
    return JSON.stringify(value) ?? "undefined"
}
