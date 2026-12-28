// A paint step's brush, taken from a Brush node on the board rather than
// authored in the shot.
//
// A clip whose subject is the Brush node - click a category chip, paint, drag
// a macro, paint again - is only honest if the strokes use what the node holds
// when the brush is picked up. An authored per-step `brush` would paint the
// right thing even when a chip click missed, and the take would record a
// cursor clicking a chip that changed nothing, followed by a stroke that
// pretends it did.
//
// So the resolution is the APP's, not a lookalike. A brush picked from a node
// is a `node:<id>` preset, and GraphContentArea keeps it in step with in-place
// node edits through `resyncNodeBoundToolSettings`: the node supplies the
// brush (hydrated with its shape and grain wires), the paint TOOL keeps its
// own size, colour and opacity. Both of those are called here directly.
//
// The expectation is the liveness gate. A step names the category it expects
// the node to hold when the brush is armed; a node holding anything else
// means a click upstream of the stroke did not land, and the take leads with
// BRUSH-MISMATCH. Pinned in ../video-shot-tool.test.tsx.

import type { BrushSettings } from "../../src/brush"
import { hydrateBrushNodeFromConnections } from "../../src/brush-library"
import type { BrushNodeParams } from "../../src/node-types"
import { resyncNodeBoundToolSettings, makeDefaultPaintToolSettings, PAINT_TOOLS } from "../../src/paint-tool-contract"
import type { PaintTool } from "../../src/paint-tool-contract"
import type { FromBrushNode } from "./types"

/** The graph slice resolution reads. Structural so this stays independent of
 *  the recorder's Stage. */
export interface BrushNodeGraph {
    nodes: ReadonlyArray<{ id: string; type: string; params?: unknown }>
    connections: ReadonlyArray<{ fromNodeId: string; toNodeId: string; toPortId: string }>
}

export interface ArmedBrush {
    brush: BrushSettings
    /** `simpleCategory` as the node held it at arm time. */
    category: string | undefined
    /** `simpleMacros` as the node held them at arm time. */
    macros: Record<string, number> | undefined
}

/**
 * The brush a paint tool holds when it is bound to `nodeId` - the app's own
 * `resyncNodeBoundToolSettings` over `hydrateBrushNodeFromConnections`. `tool`
 * is the tool's current settings: its size, colour and opacity survive, as
 * they do in the app. Null when the node is gone or is not a Brush node.
 */
export function resolveNodeBoundBrush(
    graph: BrushNodeGraph,
    nodeId: string,
    tool: BrushSettings,
    textureFor: (fromNodeId: string) => string | undefined,
): ArmedBrush | null {
    const node = graph.nodes.find(n => n.id === nodeId)
    if (!node || node.type !== "brush") return null
    const params = node.params as BrushNodeParams
    const slots = { ...makeDefaultPaintToolSettings(), brush: tool }
    const presetIds = Object.fromEntries(PAINT_TOOLS.map(t => [t, ""])) as Record<PaintTool, string>
    presetIds.brush = `node:${nodeId}`
    const synced = resyncNodeBoundToolSettings(slots, presetIds, id =>
        hydrateBrushNodeFromConnections(id, params, graph.connections, textureFor))
    return {
        brush: synced.brush,
        category: params.simpleCategory,
        macros: params.simpleMacros,
    }
}

/** One arm's line for the take report: `ink@3.4s`, with the macros when the
 *  step's category is the one they belong to. */
export function armedLabel(at: number, armed: ArmedBrush | null): string {
    if (!armed) return `none@${at}s`
    const macros = armed.macros
        ? "(" + Object.entries(armed.macros).map(([k, v]) => `${k}=${v.toFixed(2)}`).join(",") + ")"
        : ""
    return `${armed.category ?? "?"}${macros}@${at}s`
}

/** The mismatch, or null when the node held what the step expected. */
export function armMismatch(at: number, want: FromBrushNode, armed: ArmedBrush | null): string | null {
    if (!armed) return `${want.nodeId}@${at}s: no brush node`
    if (armed.category !== want.category) return `${want.nodeId}@${at}s: want ${want.category} got ${armed.category ?? "none"}`
    return null
}
