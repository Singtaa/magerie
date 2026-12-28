// Tweaking an already-picked Brush node's params must take effect on the next
// stroke WITHOUT the user re-picking the brush.
//
// The bug: handlePresetChange snapshotted a brush node's params into the active
// tool's BrushSettings only at *selection* time. Editing the node afterwards
// (spacing, scatter, dynamics, …) left the paint pipeline reading the stale
// snapshot, so changes only landed after the user picked another brush and
// re-picked the original — which re-ran handlePresetChange and re-snapshotted.
//
// The fix is `resyncNodeBoundToolSettings`: an effect keyed on the brush-node
// param fingerprint (`brushNodeKey`) re-hydrates every paint-tool slot bound to
// a brush node from that node's *current* params, preserving the tool's
// transient size / color / opacity and its forced blendMode. This test drives
// the real hydrator (`brushNodeParamsToBrushSettings`) through the real helper,
// so reverting the helper to a no-op fails it.

import { describe, test, expect } from "./framework"
import { createGraphNode } from "../src/node-graph"
import { brushNodeParamsToBrushSettings } from "../src/brush-library"
import {
    makeDefaultPaintToolSettings,
    resyncNodeBoundToolSettings,
    type PaintTool,
} from "../src/paint-tool-contract"
import type { BrushSettings } from "../src/brush"
import type { BrushNodeParams } from "../src/document"

// A mutable node store mirroring managedNodesRef: nodeId -> live params. The
// resolver is exactly MainApp's resolveNodeBrushSettings minus texture lookup
// (irrelevant to the param-sync bug).
function makeStore(initialSpacing: number) {
    const node = createGraphNode({ type: "brush", x: 0, y: 0, id: "brush1" })
    const store = new Map<string, BrushNodeParams>()
    store.set("brush1", { ...(node.params as unknown as BrushNodeParams), spacing: initialSpacing })
    const resolve = (nodeId: string): BrushSettings | null =>
        store.has(nodeId) ? brushNodeParamsToBrushSettings(store.get(nodeId)!) : null
    return { store, resolve }
}

describe("brush-node live param sync", () => {
    test("in-place spacing edit re-syncs into the bound paint-tool slot", () => {
        const { store, resolve } = makeStore(0.15)

        // Selection snapshot: brush + smudge slots bound to the node, hydrated
        // once with spacing 0.15. Stamp transient tool state we expect to keep.
        const presetIds: Record<PaintTool, string> = {
            brush: "node:brush1",
            eraser: "builtin:soft", // non-node — must stay untouched
            smudge: "node:brush1",
            clone: "node:brush1",
            heal: "builtin:soft",
            spot: "builtin:soft",
        }
        const prev = makeDefaultPaintToolSettings()
        prev.brush = { ...prev.brush, spacing: 0.15, size: 99, color: { r: 255, g: 0, b: 0 }, opacity: 0.5 }
        prev.smudge = { ...prev.smudge, spacing: 0.15, size: 42, opacity: 0.1 }
        prev.eraser = { ...prev.eraser, spacing: 0.15 }

        // User tweaks the node's spacing in place — no re-pick.
        store.set("brush1", { ...store.get("brush1")!, spacing: 0.85 })

        const next = resyncNodeBoundToolSettings(prev, presetIds, resolve)

        // Node-bound slots pick up the new spacing.
        expect(next.brush.spacing).toBe(0.85)
        expect(next.smudge.spacing).toBe(0.85)
        expect(next.clone.spacing).toBe(0.85)

        // Transient tool state survives the re-sync (Procreate model).
        expect(next.brush.size).toBe(99)
        expect(next.brush.color).toEqual({ r: 255, g: 0, b: 0 })
        expect(next.brush.opacity).toBe(0.5)
        expect(next.smudge.size).toBe(42)
        expect(next.smudge.opacity).toBe(0.1)

        // Forced per-tool blendMode is never clobbered by the node's blendMode.
        expect(next.eraser.blendMode).toBe("erase")
        expect(next.smudge.blendMode).toBe("smudge")
        expect(next.clone.blendMode).toBe("clone")

        // Non-node slots are left exactly as they were.
        expect(next.eraser.spacing).toBe(0.15)
        expect(next.eraser).toBe(prev.eraser)
    })

    test("no node-bound slots returns the same object (no state write)", () => {
        const { resolve } = makeStore(0.15)
        const presetIds: Record<PaintTool, string> = {
            brush: "builtin:soft",
            eraser: "builtin:soft",
            smudge: "mal:wet",
            clone: "mal:wet",
            heal: "builtin:soft",
            spot: "builtin:soft",
        }
        const prev = makeDefaultPaintToolSettings()
        expect(resyncNodeBoundToolSettings(prev, presetIds, resolve)).toBe(prev)
    })

    test("a deleted bound node leaves its slot intact", () => {
        const { store, resolve } = makeStore(0.15)
        const presetIds: Record<PaintTool, string> = {
            brush: "node:brush1",
            eraser: "node:gone", // node no longer in the store
            smudge: "builtin:soft",
            clone: "builtin:soft",
            heal: "builtin:soft",
            spot: "builtin:soft",
        }
        const prev = makeDefaultPaintToolSettings()
        prev.eraser = { ...prev.eraser, spacing: 0.33 }
        store.set("brush1", { ...store.get("brush1")!, spacing: 0.7 })

        const next = resyncNodeBoundToolSettings(prev, presetIds, resolve)

        expect(next.brush.spacing).toBe(0.7)      // live node re-synced
        expect(next.eraser.spacing).toBe(0.33)    // missing node — untouched
        expect(next.eraser).toBe(prev.eraser)
    })
})
