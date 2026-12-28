// Paint-undo memory on large canvases (PERFORMANCE_AUDIT #6 / #268).
//
// A big canvas's undo used to hold every snapshot on the GPU, trimmed by a
// 512 MB per-canvas byte budget, so 2048^2 full-canvas strokes kept ~32
// steps. Since #766 every canvas shares one budget in tiers (GPU for the
// newest, encoded memory, then the session spill file; HistoryStore.h), so
// these pin the contract at the app's shipped budgets:
//   - a burst of large strokes keeps the GPU tier near its budget (the old
//     snapshots really leave the GPU: textures are freed) and keeps EVERY
//     step, no drops;
//   - at normal sizes nothing moves at all.
// The tier mechanics byte for byte are paint-history-tiers.test.tsx.

import { describe, test, expect } from "./framework"
import type { CanvasStrokeOpts } from "../src/magerie"

function strokeOpts(): CanvasStrokeOpts {
    return { size: 12, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color: { r: 1, g: 0, b: 0, a: 1 } }
}

// Paint canvas-covering strokes (one dab whose radius reaches every tile) so
// each undo snapshot is NOT cropped or tiled (P1a, #766): each entry is
// ~W*H*4, which is what makes the budget bite.
function paintN(handle: NonNullable<ReturnType<NonNullable<typeof magerie.canvas>["create"]>>, layer: string, n: number, dim: number): void {
    for (let i = 0; i < n; i++) {
        handle.beginStroke(layer, strokeOpts())
        handle.dab(dim / 2, dim / 2, dim, 1, 0)  // radius reaches every tile
        handle.commitStroke()
    }
}

describe("Canvas paint-undo memory (#268, #766)", () => {
    test("large canvas: old snapshots leave the GPU, every step is kept", () => {
        if (!magerie.canvas) throw new Error("magerie.canvas not bound")
        const gpu = magerie.gpu
        const c = magerie.canvas.create(2048, 2048)!
        try {
            const layer = c.addLayer()
            const budget = magerie.canvas.historyTiers()!.gpuBudget
            const base = gpu?.getTextureCount() ?? 0
            // 50 x 16 MB = 800 MB of snapshots, over the GPU budget.
            paintN(c, layer, 50, 2048)
            expect(50 * 2048 * 2048 * 4).toBeGreaterThan(2 * budget)
            const t = magerie.canvas.historyTiers()!
            // A burst with no frames between strokes settles inline once
            // the GPU tier passes twice its budget.
            expect(t.gpuBytes).toBeLessThanOrEqual(2 * budget)
            expect(t.memoryBytes + t.diskBytes).toBeGreaterThan(0)
            // Every step is still there.
            expect(c.historySize()).toBe(50)
            expect(c.historyDroppedForMemory()).toBe(0)
            // Moved snapshots are really freed on the GPU, not just
            // counted elsewhere: texture growth tracks what the GPU tier
            // holds, not the 50 strokes painted.
            if (gpu) {
                expect(gpu.getTextureCount() - base).toBeLessThan(45)
            }
        } finally { c.release() }
    })

    test("normal canvas: nothing leaves the GPU and native has no step count (#766)", () => {
        if (!magerie.canvas) throw new Error("magerie.canvas not bound")
        // 512^2 = 1MB/entry, so 105 entries = 105MB, under the GPU budget.
        // Before #766 a native 100-entry count cap also applied.
        const c = magerie.canvas.create(512, 512)!
        try {
            const layer = c.addLayer()
            const before = magerie.canvas.historyTiers()!
            paintN(c, layer, 105, 512)
            expect(c.historySize()).toBe(105)
            expect(c.historyDroppedForMemory()).toBe(0)
            const after = magerie.canvas.historyTiers()!
            expect(after.memoryBytes).toBe(before.memoryBytes)
            expect(after.diskBytes).toBe(before.diskBytes)
        } finally { c.release() }
    })
})
