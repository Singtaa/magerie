// graph_action layerAction: an agent's layer edit on an Image node, made by
// the board's own LayerAction (GraphCommandBridge.imageLayerAction), so it
// lands in the node's History as the person's edits do, with the layer
// engine's side effects (a delete keeps its pixels for undo, an add gets its
// canvas). The op names are the board's, unchanged. Checked here first: an
// op the board would drop quietly (the only layer, a Merge Down that would
// change the picture) is refused with the reason, and the answer gives the
// undo steps the board really made.

import type { GraphNode } from "../graph-model"
import type { Layer, LayerAction } from "../nodes"
import { LAYER_BLEND_MODE_MAP, mergeDownBlocker } from "../nodes"

/** What layerAction takes, by the board's own names. Select is view state
 *  (no undo step); the rest each make one. Add Picture and Composite Image
 *  carry a texture or a second node and stay the board's. */
const AGENT_LAYER_OPS = [
    "select", "add", "duplicate", "delete", "reorder", "rename", "toggleVisible", "toggleLocked",
    "toggleAlphaLock", "toggleClippingMask", "setOpacity", "setBlendMode", "setFilter", "mergeDown",
] as const

export interface LayerActionDeps {
    node: GraphNode | undefined
    /** The node as the board holds it after the op. */
    nodeNow: () => GraphNode | undefined
    /** Every node on the level, for setFilter's filterNodeId. */
    nodes: readonly GraphNode[]
    isStroking: () => boolean
    undoCount: () => number | null
    run: (nodeId: string, action: LayerAction) => void
}

export type LayerActionResult = { ok: true; undoSteps: number } | { ok: false; error: string }

const NOTHING = "Nothing was changed."

export function runLayerAction(nodeId: string, op: unknown, deps: LayerActionDeps): LayerActionResult {
    const planned = planLayerAction(nodeId, op, deps)
    if ("error" in planned) return { ok: false, error: planned.error }
    if (deps.isStroking()) return { ok: false, error: `A stroke is being painted; the board takes no layer edit during one. Try again when it ends. ${NOTHING}` }
    // The undo count stays flat once a scope is at its cap, so whether the op
    // took is read off the node itself.
    const stack = (n: GraphNode | undefined) => JSON.stringify([n?.params?.layers ?? null, n?.params?.activeLayerId ?? null])
    const was = stack(deps.node)
    const before = deps.undoCount()
    deps.run(nodeId, planned.action)
    const after = deps.undoCount()
    const undoSteps = before === null || after === null ? 0 : Math.max(0, after - before)
    if (stack(deps.nodeNow()) === was && undoSteps === 0) {
        return { ok: false, error: `The layers are as they were: ${planned.action.type} changed nothing. ${NOTHING}` }
    }
    return { ok: true, undoSteps }
}

function planLayerAction(nodeId: string, op: unknown, deps: LayerActionDeps): { action: LayerAction } | { error: string } {
    const node = deps.node
    if (!node) return { error: `No node "${nodeId}" on this level. ${NOTHING}` }
    if (node.type !== "image") return { error: `Node "${nodeId}" is a ${node.type} node; layers belong to Image nodes. ${NOTHING}` }
    if (node.instanceOf) return { error: `Node "${nodeId}" is an instance of "${node.instanceOf}"; its layers are its source's. ${NOTHING}` }
    if (!op || typeof op !== "object") return { error: `"op" is an object such as { type: "setBlendMode", layerId, blendMode }. ${NOTHING}` }
    const o = op as Record<string, unknown>
    const type = o.type
    if (typeof type !== "string" || !(AGENT_LAYER_OPS as readonly string[]).includes(type)) {
        return { error: `op type ${JSON.stringify(type)} is not one of ${AGENT_LAYER_OPS.map(t => JSON.stringify(t)).join(", ")}. ${NOTHING}` }
    }
    const layers = ((node.params as { layers?: Layer[] } | undefined)?.layers ?? [])
    const fields = OP_FIELDS[type]
    const stray = Object.keys(o).find(k => k !== "type" && !fields.includes(k))
    if (stray) return { error: `${type} takes ${fields.length ? fields.map(f => `"${f}"`).join(", ") : "nothing besides its type"}, not "${stray}". ${NOTHING}` }

    let layerIdx = -1
    if (fields.includes("layerId")) {
        layerIdx = layers.findIndex(l => l.id === o.layerId)
        if (layerIdx < 0) {
            const ids = layers.map(l => `${JSON.stringify(l.id)} (${l.name})`).join(", ")
            return { error: `layerId ${JSON.stringify(o.layerId)} is not one of this node's layers: ${ids}. ${NOTHING}` }
        }
    }
    const name = layerIdx >= 0 ? `"${layers[layerIdx].name}"` : ""
    switch (type) {
        case "delete":
            if (layers.length <= 1) return { error: `${name} is the node's only layer, and an Image keeps one. ${NOTHING}` }
            break
        case "mergeDown": {
            const blocker = mergeDownBlocker(layers, layerIdx)
            if (blocker) return { error: `${name} cannot merge down: ${MERGE_BLOCKED[blocker]} ${NOTHING}` }
            break
        }
        case "reorder": {
            const fine = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n < layers.length
            if (!fine(o.fromIndex) || !fine(o.toIndex)) return { error: `fromIndex and toIndex are whole numbers from 0 (the bottom layer) to ${layers.length - 1}. ${NOTHING}` }
            if (o.fromIndex === o.toIndex) return { error: `fromIndex and toIndex are the same. ${NOTHING}` }
            break
        }
        case "rename":
            if (typeof o.name !== "string" || o.name.trim() === "") return { error: `name is the layer's new name, as text. ${NOTHING}` }
            break
        case "setOpacity":
            if (typeof o.opacity !== "number" || !(o.opacity >= 0 && o.opacity <= 1)) return { error: `opacity is a number from 0 to 1, not ${JSON.stringify(o.opacity)}. ${NOTHING}` }
            break
        case "setBlendMode":
            if (typeof o.blendMode !== "string" || !(o.blendMode in LAYER_BLEND_MODE_MAP)) {
                return { error: `blendMode ${JSON.stringify(o.blendMode)} is not one a layer takes: ${Object.keys(LAYER_BLEND_MODE_MAP).map(m => JSON.stringify(m)).join(", ")}. ${NOTHING}` }
            }
            break
        case "setFilter":
            if (o.filterNodeId !== undefined && o.filterNodeId !== null && !(typeof o.filterNodeId === "string" && deps.nodes.some(n => n.id === o.filterNodeId))) {
                return { error: `filterNodeId ${JSON.stringify(o.filterNodeId)} is no node on this level; null takes the filter off. ${NOTHING}` }
            }
            return { action: { type: "setFilter", layerId: o.layerId as string, filterNodeId: (o.filterNodeId ?? undefined) as string | undefined } }
    }
    return { action: o as unknown as LayerAction }
}

/** The fields each op takes besides its type (LayerAction). */
const OP_FIELDS: Record<string, readonly string[]> = {
    select: ["layerId"], add: [], duplicate: ["layerId"], delete: ["layerId"], reorder: ["fromIndex", "toIndex"],
    rename: ["layerId", "name"], toggleVisible: ["layerId"], toggleLocked: ["layerId"], toggleAlphaLock: ["layerId"],
    toggleClippingMask: ["layerId"], setOpacity: ["layerId", "opacity"], setBlendMode: ["layerId", "blendMode"],
    setFilter: ["layerId", "filterNodeId"], mergeDown: ["layerId"],
}

const MERGE_BLOCKED: Record<NonNullable<ReturnType<typeof mergeDownBlocker>>, string> = {
    bottom: "it is the bottom layer, with nothing below it.",
    hidden: "it or the layer below is hidden.",
    guide: "it or the layer below is a guide layer.",
    clipped: "a clipping mask is on the pair or just above it.",
    blendModeBelow: "the layer below is not Normal, so one layer could not keep the picture.",
    blendMode: "it is not Normal, so one layer could not keep the picture.",
}
