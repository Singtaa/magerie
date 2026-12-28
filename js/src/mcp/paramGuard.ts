// Param-write guard for an agent's setParams: refuses the writes that report
// success but cannot work, before anything is dispatched, so the agent hears
// why.
//
// - `readOnly` params are materialised by the app (the Video Exporter's file
//   path after its first save dialog, Publish's status and url). Writing one
//   would let a caller aim the next export anywhere, past the export tools'
//   path jail. The one write a user can make is the row's x button on a
//   `clearable` param, so clearing to "" is allowed.
// - The Image Exporter's file path is the exception: an agent may propose
//   it, so a board keeps where its exports go ("these four go to
//   rock_01..04"). It goes through the same policy as export_image
//   (access, write), must end in the node's format, and is stored
//   as the policy resolves it. It stays a proposal: the person's next press
//   opens the save dialog on it, and only their pick there writes straight
//   after (app/exportPathConfirm.ts, #1317), so an agent never decides where
//   a person's export lands.
// - A Flipbook's `frames` entries are identity + timing only. Each id names
//   a native per-frame canvas (and its document asset), which only the
//   Flipbook itself creates, so a list may reorder, re-time or drop the
//   node's own frames and nothing else; a new id would report success and
//   render blank.
//
// Used by both setParams paths in createContext.ts (live level and stored
// subgraph interior), so the two cannot disagree.

import type { GraphNode } from "../graph-model"
import { parseAssetRefString } from "../graph-model"
import { getNodeRegistry, FLIPBOOK_MAX_HOLD, extensionForFormat } from "../nodes"
import { access } from "./pathPolicy"

/** The params an agent's setParams writes (as asked, but an Image
 *  Exporter's file path, a proposal, as the path policy resolves it), or why
 *  the whole write is refused. */
export function agentParamWrite(
    node: GraphNode,
    params: Record<string, unknown>,
): { ok: true; params: Record<string, unknown> } | { ok: false; error: string } {
    if (node.type === "export" && typeof params.filePath === "string" && params.filePath !== "") {
        const path = exporterPath(node, params)
        if (!path.ok) return path
        const { filePath: _, ...rest } = params
        const refusal = paramWriteRefusal(node, rest)
        return refusal ? { ok: false, error: refusal } : { ok: true, params: { ...params, filePath: path.path } }
    }
    const refusal = paramWriteRefusal(node, params)
    if (refusal) return { ok: false, error: refusal }
    if (node.type === "image" && "layers" in params) {
        // Past the refusal it is the node's own array: nothing to write.
        const { layers: _, ...rest } = params
        return { ok: true, params: rest }
    }
    return { ok: true, params }
}

/** An Image Exporter's `filePath` proposed by an agent: the export
 *  policy's canonical path, or why not. An existing file may be proposed: the
 *  person's save dialog asks before replacing it. */
function exporterPath(node: GraphNode, params: Record<string, unknown>): { ok: true; path: string } | { ok: false; error: string } {
    const raw = params.filePath as string
    const own = node.params as { format?: string } | undefined
    const format = typeof params.format === "string" ? params.format : own?.format ?? "png"
    const ext = extensionForFormat(format as never)
    const exts = ext === "jpg" ? ["jpg", "jpeg"] : ext === "tiff" ? ["tiff", "tif"] : [ext]
    const refuse = (why: string) => ({ ok: false as const, error: `"filePath": ${why} Nothing was changed.` })
    const check = access(raw, "write")
    if (!check.ok || !check.path) return refuse(check.error ?? "That path is not allowed.")
    const dot = raw.lastIndexOf(".")
    if (!exts.includes(dot < 0 ? "" : raw.slice(dot + 1).toLowerCase())) {
        return refuse(`a ${format} export must end in .${ext} (set "format" in the same call to change the type).`)
    }
    return { ok: true, path: check.path }
}

/** Why this params write must be refused, or null to allow it. */
function paramWriteRefusal(node: GraphNode, params: Record<string, unknown>): string | null {
    const def = getNodeRegistry().get(node.type)
    for (const [key, value] of Object.entries(params)) {
        const spec = def?.parameters?.[key] as { readOnly?: boolean; clearable?: boolean } | undefined
        if (spec?.readOnly && !(spec.clearable && value === "")) {
            return `"${key}" is read-only on a ${def?.displayName ?? node.type} node: the app sets it` +
                (spec.clearable ? ` (you may clear it with "")` : "") + ". Nothing was changed."
        }
    }
    const select = selectValueRefusal(node.type, params) ?? imageFileRefusal(node.type, params)
    if (select) return select
    if (node.type === "flipbook" && "frames" in params) return flipbookFramesRefusal(node, params.frames)
    if (node.type === "image" && "layers" in params) return imageLayersRefusal(node, params.layers)
    return null
}

/** Why an addNode's params must be refused, or null: the same select-value
 *  rule as setParams, so a node is never made with a value no option has. */
export function agentAddNodeRefusal(type: string, params: Record<string, unknown> | undefined): string | null {
    return params ? selectValueRefusal(type, params) ?? imageFileRefusal(type, params) : null
}

/** An Image node's file on disk (an assetRef that is a path, not an
 *  embedded or library ref) is opened as whoever asks may open it (access):
 *  the pipeline loads it with no check of its own. */
function imageFileRefusal(type: string, params: Record<string, unknown>): string | null {
    if (type !== "image" || typeof params.assetRef !== "string") return null
    const ref = parseAssetRefString(params.assetRef)
    if (ref?.kind !== "external") return null
    const check = access(ref.path, "read")
    return check.ok ? null : `"assetRef": ${check.error ?? "That path is not allowed."} Nothing was changed.`
}

/** A select param takes one of its options' values. Any other value was
 *  stored as given and drawn as the default, with "success". Options a param
 *  resolves at run time (system fonts, Publish's sources) are a fetched list
 *  the guard cannot see whole, so they are not checked here. */
function selectValueRefusal(type: string, params: Record<string, unknown>): string | null {
    const def = getNodeRegistry().get(type)
    for (const [key, value] of Object.entries(params)) {
        const spec = def?.parameters?.[key] as { type?: string; options?: Array<{ label: string; value: string }>; resolveOptions?: unknown } | undefined
        if (spec?.type !== "select" || !spec.options || spec.resolveOptions) continue
        if (spec.options.some(o => o.value === value)) continue
        const byLabel = typeof value === "string" ? spec.options.find(o => o.label.toLowerCase() === value.toLowerCase()) : undefined
        return `"${key}" on a ${def?.displayName ?? type} node takes one of ${spec.options.map(o => JSON.stringify(o.value)).join(", ")}, ` +
            `not ${JSON.stringify(value)}.` + (byLabel ? ` "${byLabel.label}" is ${JSON.stringify(byLabel.value)}.` : "") + " Nothing was changed."
    }
    return null
}

type OwnLayer = Record<string, unknown> & { id: string; name?: unknown }

function ownLayers(node: GraphNode): OwnLayer[] {
    return ((node.params as { layers?: OwnLayer[] } | undefined)?.layers ?? [])
}

/** The board's own layer action for each field a layer entry holds. */
const LAYER_FIELD_ACTION: Record<string, string> = {
    name: "{ type: \"rename\", layerId, name }",
    visible: "{ type: \"toggleVisible\", layerId }",
    locked: "{ type: \"toggleLocked\", layerId }",
    alphaLock: "{ type: \"toggleAlphaLock\", layerId }",
    clippingMask: "{ type: \"toggleClippingMask\", layerId }",
    opacity: "{ type: \"setOpacity\", layerId, opacity }",
    blendMode: "{ type: \"setBlendMode\", layerId, blendMode }",
    filterNodeId: "{ type: \"setFilter\", layerId, filterNodeId }",
}

/** An Image's `layers` in a params write is taken only as the node has it
 *  (a node.set of node.get()'s params). An edit made by writing the array
 *  lands in the board's graph history, not the node's own History where the
 *  board's layer edits go, and an add or a delete needs the layer engine: so
 *  any change is refused, naming the layer action that makes it. */
function imageLayersRefusal(node: GraphNode, layers: unknown): string | null {
    const no = "Layers change through layer actions, as on the board, so the node's History holds them. Nothing was changed."
    if (!Array.isArray(layers)) return `"layers" must be the node's array of layers. ${no}`
    if (layers.some(e => !e || typeof e !== "object" || typeof (e as { id?: unknown }).id !== "string")) {
        return `Each layer must be an object with its "id". ${no}`
    }
    const given = layers as Array<Record<string, unknown> & { id: string }>
    const own = ownLayers(node)
    const missing = own.filter(l => !given.some(e => e.id === l.id))
    if (missing.length > 0) {
        const names = missing.map(l => `"${String(l.name ?? l.id)}" (${l.id})`).join(", ")
        const one = missing.length === 1
        return `This write leaves out ${one ? "the layer" : "the layers"} ${names}, which would delete ${one ? "it" : "them"} with ${one ? "its" : "their"} paint. ` +
            `${layerActionHow("delete a layer on purpose", "{ type: \"delete\", layerId }")} ${no}`
    }
    const stranger = given.find(e => !own.some(l => l.id === e.id))
    if (stranger) return `Layer id "${stranger.id}" is not one of this node's layers. ${layerActionHow("add a layer", "{ type: \"add\" }")} ${no}`
    if (given.length !== own.length) return `A layer appears twice. ${no}`
    for (const entry of given) {
        const was = own.find(l => l.id === entry.id)!
        const field = Object.keys(entry).find(k => JSON.stringify(entry[k]) !== JSON.stringify(was[k]))
        if (!field) continue
        const op = LAYER_FIELD_ACTION[field]
        return `Layer "${String(was.name ?? was.id)}" (${was.id}): ` +
            (op ? `this write changes its ${field}. ${layerActionHow(`change it`, op)}` : `its ${field} is not one a write changes.`) + ` ${no}`
    }
    if (given.some((e, i) => e.id !== own[i].id)) {
        return `This write reorders the layers. ${layerActionHow("move a layer", "{ type: \"reorder\", fromIndex, toIndex }")} ${no}`
    }
    return null
}

/** The board's own layer action, the way to do what a layers write may not. */
function layerActionHow(what: string, op: string): string {
    return `To ${what}, use graph_action layerAction { nodeId, op: ${op} } (in a run, node.layer(${op})).`
}

function flipbookFramesRefusal(node: GraphNode, frames: unknown): string | null {
    const how = "A frames list may only reorder, re-time (hold 1-" + FLIPBOOK_MAX_HOLD +
        ") or drop the Flipbook's own frames; new frames and their pixels are made in the app, not through setParams. Nothing was changed."
    if (!Array.isArray(frames) || frames.length === 0) return `"frames" must be a non-empty array of { id, hold }. ${how}`
    const own = new Set(((node.params as { frames?: Array<{ id?: unknown }> } | undefined)?.frames ?? []).map(f => f?.id))
    const seen = new Set<unknown>()
    for (const f of frames) {
        if (!f || typeof f !== "object") return `Each frame must be { id, hold }. ${how}`
        const entry = f as Record<string, unknown>
        const extra = Object.keys(entry).filter(k => k !== "id" && k !== "hold")
        if (extra.length > 0) return `Frame "${String(entry.id)}" has unsupported key(s) [${extra.join(", ")}]: a frame is { id, hold }. ${how}`
        if (!own.has(entry.id)) return `Frame id "${String(entry.id)}" is not one of this Flipbook's frames. ${how}`
        if (seen.has(entry.id)) return `Frame id "${String(entry.id)}" appears twice. ${how}`
        seen.add(entry.id)
        const hold = entry.hold
        if (typeof hold !== "number" || !Number.isInteger(hold) || hold < 1 || hold > FLIPBOOK_MAX_HOLD) {
            return `Frame "${String(entry.id)}" has hold ${JSON.stringify(hold)}. ${how}`
        }
    }
    return null
}
