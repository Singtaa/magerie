// The Action Bar's slot model: the slot count, key labels, and the helpers
// that build, normalize and filter a bar's slots. Pure, no UI.

import type { ActionBarData, ActionBarSlot, ActionBarView, NodeGroupSlot } from "./types"
import type { DocumentWorkspace } from "../document"

/** Number of slots on the Action Bar. Fixed at 10 (keys 1..9, then 0). */
export const ACTION_BAR_SLOT_COUNT = 10

/** A fresh, all-empty Action Bar (ACTION_BAR_SLOT_COUNT null slots). */
export function createEmptyActionBar(): ActionBarData {
    return { slots: new Array(ACTION_BAR_SLOT_COUNT).fill(null) }
}

/**
 * The key label shown on (and pressed to recall) the slot at `index`.
 * Index 0..8 -> "1".."9", index 9 -> "0". Returns "" for out-of-range.
 */
export function slotKeyLabel(index: number): string {
    if (index < 0 || index >= ACTION_BAR_SLOT_COUNT) return ""
    return index === ACTION_BAR_SLOT_COUNT - 1 ? "0" : String(index + 1)
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)

/** Runtime shape check for a single slot, used on the defensive load path: a
 *  `kind` guard, plus the fields a command or tool slot cannot run without
 *  (they are newer and replay, so a half slot must not reach the replay). */
export function isActionBarSlot(value: unknown): value is ActionBarSlot {
    if (!isRecord(value)) return false
    switch (value.kind) {
        case "nodeGroup": case "color": case "lasso": case "brush":
            return true
        case "command": {
            const c = value.command
            return isRecord(c) && typeof c.view === "string" && typeof c.name === "string" &&
                typeof c.label === "string" && typeof c.title === "string" && isRecord(c.params) && typeof c.needs === "string"
        }
        case "tool":
            return typeof value.tool === "string" && typeof value.label === "string"
        default:
            return false
    }
}

/** A view's bar from the workspace, normalized; empty when it has none. */
export function viewActionBar(workspace: DocumentWorkspace | null | undefined, view: ActionBarView): ActionBarData {
    return normalizeActionBar(workspace?.viewBars?.[view])
}

/** The workspace with one view's bar replaced (an empty bar is dropped, so a
 *  document whose bars are all empty saves no `viewBars`). */
export function withViewActionBar(workspace: DocumentWorkspace, view: ActionBarView, bar: ActionBarData): DocumentWorkspace {
    const bars = { ...(workspace.viewBars ?? {}) }
    if (isActionBarEmpty(bar)) delete bars[view]
    else bars[view] = bar
    const next: DocumentWorkspace = { ...workspace, viewBars: bars }
    if (Object.keys(bars).length === 0) delete next.viewBars
    return next
}

/**
 * Coerce possibly-untrusted Action Bar data (from disk / an older doc) into a
 * well-formed, fixed-length slot array. Malformed slots are dropped to `null`
 * rather than throwing, so a single corrupt slot never blocks document load.
 */
export function normalizeActionBar(data: ActionBarData | null | undefined): ActionBarData {
    const slots = new Array<ActionBarSlot | null>(ACTION_BAR_SLOT_COUNT).fill(null)
    const src = data?.slots
    if (Array.isArray(src)) {
        const n = Math.min(ACTION_BAR_SLOT_COUNT, src.length)
        for (let i = 0; i < n; i++) {
            const s = src[i]
            if (isActionBarSlot(s)) slots[i] = s
        }
    }
    return { slots }
}

/** True if every slot is empty. */
export function isActionBarEmpty(data: ActionBarData | null | undefined): boolean {
    const src = data?.slots
    if (!Array.isArray(src)) return true
    return src.every(s => s == null)
}

/**
 * Filter a node-group slot's stored ids against the live id sets of the
 * current graph. Stale ids (deleted nodes / connections / strokes) are
 * dropped lazily here on recall, so the group survives delete + undo cycles
 * (a recovered entity still recalls into the group).
 */
export function liveNodeGroup(
    slot: NodeGroupSlot,
    liveNodeIds: ReadonlySet<string>,
    liveConnectionIds: ReadonlySet<string>,
    liveStrokeIds: ReadonlySet<string>,
): NodeGroupSlot {
    return {
        kind: "nodeGroup",
        nodeIds: slot.nodeIds.filter(id => liveNodeIds.has(id)),
        connectionIds: slot.connectionIds.filter(id => liveConnectionIds.has(id)),
        strokeIds: slot.strokeIds.filter(id => liveStrokeIds.has(id)),
    }
}

/** True if a node-group slot has no ids at all. */
export function isNodeGroupEmpty(slot: NodeGroupSlot): boolean {
    return slot.nodeIds.length === 0 && slot.connectionIds.length === 0 && slot.strokeIds.length === 0
}
