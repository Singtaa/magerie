// Brush picker thumbnail deferral — the picker mirror of #557.
//
// Pre-fix, opening the brush dropdown resolved every tile's stroke thumbnail
// synchronously inside the first render pass (a QuickJS dab-replay + GPU
// render per cold preset), stuttering the whole open. Now tiles peek the
// persistent cache synchronously and stream cold thumbnails in through a
// budgeted queue; MAL presets skip the dab replay entirely by RGB-inverting
// their baked previewThumbnail PNGs (dark-on-white → the picker's
// white-silhouette polarity).

import React, { useState } from "react"
import {
    describe,
    describeIf,
    test,
    expect,
    mountTestHarness,
    expectElement,
    flushAll,
    withMockTimers,
} from "./framework"
import { click, elementExists } from "./framework/utils"
import { isGPUAvailable } from "../src/pipeline"
import { View } from "magerie-react"
import { PaintToolbar } from "../src/panels"
import { ContextMenuProvider } from "../src/components"
import { TooltipProvider } from "../src/tooltip"
import { createDefaultBrushDefinition } from "../src/brush"
import type { BrushSettings } from "../src/brush"
import type { BrushPreset } from "../src/brush-library"
import { createBudgetedTaskQueue } from "../src/node-graph/testing"
import {
    peekPickerBrushThumbnail,
    resolvePickerBrushThumbnail,
    bareBlobId,
    peekLibraryBlobTexture,
    getOrCreateLibraryBlobTexture,
    clearLibraryBlobTextureCache,
} from "../src/node-graph"
import { getMalSingleton, getMalSingletonError } from "../src/mal"
import { getMalBrushPresets } from "../src/brush-library"
import type { LibraryRegistry } from "../src/library"

// Budgeted task queue (shared drain policy — utils/budgetedTaskQueue)

describe("budgeted task queue", () => {
    test("defers work to a timer tick and preserves FIFO order", () => {
        withMockTimers(timers => {
            const ran: string[] = []
            const q = createBudgetedTaskQueue<string, string>(p => { ran.push(p); return p }, 12)
            const got: string[] = []
            q.request("a", "a", r => got.push(r!))
            q.request("b", "b", r => got.push(r!))
            // Nothing runs synchronously — that IS the fix.
            expect(ran.length).toBe(0)
            expect(timers.pending).toBe(1)
            timers.fireNext()
            expect(ran).toEqual(["a", "b"])
            expect(got).toEqual(["a", "b"])
            expect(q.size()).toBe(0)
        })
    })

    test("dedupes by key and fans out to every subscriber", () => {
        withMockTimers(timers => {
            let runs = 0
            const q = createBudgetedTaskQueue<string, number>(() => ++runs, 12)
            const got: number[] = []
            q.request("same", "same", r => got.push(r!))
            q.request("same", "same", r => got.push(r!))
            expect(q.size()).toBe(1)
            timers.fireNext()
            expect(runs).toBe(1)
            expect(got).toEqual([1, 1])
        })
    })

    test("unsubscribed callbacks never fire; fully-cancelled requests skip the work", () => {
        withMockTimers(timers => {
            let runs = 0
            const q = createBudgetedTaskQueue<string, number>(() => ++runs, 12)
            const got: number[] = []
            const unsubA = q.request("a", "a", r => got.push(r!))
            q.request("b", "b", r => got.push(r!))
            unsubA()
            timers.fireNext()
            // "a" had no subscribers left → its run was skipped entirely.
            expect(runs).toBe(1)
            expect(got).toEqual([1])
        })
    })

    // #897: a picker whose tiles all unmount before the pump runs must not
    // leave the pump's timer behind to fire in whatever runs next.
    test("the last subscriber's unsubscribe takes the pump with it", () => {
        withMockTimers(timers => {
            let runs = 0
            const q = createBudgetedTaskQueue<string, number>(() => ++runs, 12)
            const unsubA = q.request("a", "a", () => {})
            const unsubB = q.request("b", "b", () => {})
            // Liveness: the requests scheduled the pump.
            expect(`pumps pending: ${timers.pending}`).toBe("pumps pending: 1")
            unsubA()
            expect(`pumps pending with b still subscribed: ${timers.pending}`).toBe("pumps pending with b still subscribed: 1")
            unsubB()
            expect(`pumps pending with no subscriber: ${timers.pending}, queued: ${q.size()}`).toBe("pumps pending with no subscriber: 0, queued: 0")
            // A later request schedules a fresh pump that runs it.
            q.request("c", "c", () => {})
            timers.fireNext()
            expect(runs).toBe(1)
        })
    })

    test("a throwing task delivers null and does not strand the queue", () => {
        withMockTimers(timers => {
            const got: Array<string | null> = []
            const q = createBudgetedTaskQueue<string, string>(p => {
                if (p === "boom") throw new Error("kernel error")
                return p
            }, 12)
            q.request("boom", "boom", r => got.push(r))
            q.request("ok", "ok", r => got.push(r))
            timers.fireNext()
            // Pre-fix, the throw escaped pump() after pumpScheduled was
            // reset, stranding "ok" until an unrelated request re-armed it.
            expect(got).toEqual([null, "ok"])
            expect(q.size()).toBe(0)
        })
    })

    test("yields once over budget (>=1 per tick) and reschedules the rest", () => {
        withMockTimers(timers => {
            const ran: string[] = []
            // Each task busy-waits past the 5ms budget, so the pump must take
            // exactly one per tick and re-schedule.
            const q = createBudgetedTaskQueue<string, null>(p => {
                const start = Date.now()
                while (Date.now() - start < 6) { /* spin past budget */ }
                ran.push(p)
                return null
            }, 5)
            q.request("a", "a", () => {})
            q.request("b", "b", () => {})
            timers.fireNext()
            expect(ran).toEqual(["a"])
            expect(q.size()).toBe(1)
            expect(timers.pending).toBe(1)   // rescheduled
            timers.fireNext()
            expect(ran).toEqual(["a", "b"])
            expect(timers.pending).toBe(0)
        })
    })
})

// Resolver paths (GPU)

/** Fresh preset with a unique id so the content-addressed cache is cold
 *  regardless of what earlier suites generated. */
function freshPreset(id: string, spacing: number, category = "Probe"): BrushPreset {
    return {
        id,
        name: id,
        category,
        isBuiltIn: false,
        isPublic: false,
        sortOrder: 0,
        source: "custom",
        definition: { ...createDefaultBrushDefinition(), spacing },
    }
}

describeIf(isGPUAvailable(), "picker thumbnail resolver", () => {
    test("live path: cold peek misses, resolve renders + caches, second resolve is free", () => {
        const gpu = magerie.gpu
        if (!gpu) throw new Error("GPU unavailable in GPU-gated suite")
        const preset = freshPreset("picker-live-probe", 0.17)

        expect(peekPickerBrushThumbnail(preset)).toBe(null)
        const a = resolvePickerBrushThumbnail(preset)
        expect(a).not.toBe(null)
        // Live path renders at the picker's 128px thumbnail size.
        expect(gpu.getTextureSize(a!)?.width).toBe(128)

        const countAfterA = gpu.getTextureCount()
        expect(peekPickerBrushThumbnail(preset)).toBe(a)
        expect(resolvePickerBrushThumbnail(preset)).toBe(a)
        expect(gpu.getTextureCount()).toBe(countAfterA)
    })

    test("MAL preset resolves via the baked-inverted path, not a dab replay", () => {
        const gpu = magerie.gpu
        if (!gpu) throw new Error("GPU unavailable in GPU-gated suite")
        const mal = getMalSingleton()
        if (!mal) throw new Error(`the shipped MAL library did not load: ${getMalSingletonError()}`)
        const preset = getMalBrushPresets(mal)[0]
        if (!preset) throw new Error("the shipped MAL library has no brush preset")

        clearLibraryBlobTextureCache()
        const count0 = gpu.getTextureCount()
        const texId = resolvePickerBrushThumbnail(preset)
        expect(texId).not.toBe(null)
        // Baked thumbnails bake at 256px (bake-mal-thumbnails THUMB_SIZE);
        // the live dab-replay path renders 128px. Size is the proof of path.
        expect(gpu.getTextureSize(texId!)?.width).toBe(256)
        // The intermediate (non-inverted) load must have been released:
        // exactly one net texture.
        expect(gpu.getTextureCount()).toBe(count0 + 1)

        // Polarity: baked PNGs are a dark stroke on an opaque white canvas;
        // the inverted result must be dark at the corner (was white bg) with
        // a bright stroke somewhere — the luminanceAsAlpha silhouette shape.
        const rb = gpu.readbackTexture(texId!)
        expect(rb).not.toBe(undefined)
        const d = rb!.data
        expect(d[0] < 60 && d[1] < 60 && d[2] < 60).toBe(true)
        let maxLum = 0
        for (let i = 0; i < d.length; i += 4) {
            if (d[i] > maxLum) maxLum = d[i]
        }
        expect(maxLum > 180).toBe(true)

        // Second resolve: cache hit, same texture, no allocations.
        expect(resolvePickerBrushThumbnail(preset)).toBe(texId)
        expect(gpu.getTextureCount()).toBe(count0 + 1)

        clearLibraryBlobTextureCache()
    })
})

// Shared blob-to-texture pipeline (#563)

describeIf(isGPUAvailable(), "library blob textures (#563)", () => {
    test("inverted variant derives GPU-to-GPU from a cached original; polarity is exact", () => {
        const gpu = magerie.gpu
        if (!gpu) throw new Error("GPU unavailable in GPU-gated suite")
        const mal = getMalSingleton()
        if (!mal) throw new Error(`the shipped MAL library did not load: ${getMalSingletonError()}`)
        const brush = mal.list().find(m => m.type === "brush")
        const ref = (mal.getNode(brush?.id ?? "")?.params as { previewThumbnail?: string } | undefined)?.previewThumbnail
        const blobId = bareBlobId(ref)
        if (!blobId) throw new Error(`the shipped MAL library's first brush (${brush?.id}) has no previewThumbnail blob`)

        clearLibraryBlobTextureCache()
        let extracts = 0
        const counting = {
            extractBlobToTemp: (id: string) => { extracts++; return mal.extractBlobToTemp(id) },
        } as unknown as LibraryRegistry

        // Original loads once (the Omni-tab path).
        const original = getOrCreateLibraryBlobTexture(counting, blobId, "original")
        expect(original).not.toBe(null)
        expect(extracts).toBe(1)
        expect(peekLibraryBlobTexture(blobId, "original")).toBe(original)

        // Inverted derives from the cached original: NO second extract /
        // decode, exactly one net texture, and the original stays cached
        // (the Omni tiles are bound to it).
        const count1 = gpu.getTextureCount()
        const inverted = getOrCreateLibraryBlobTexture(counting, blobId, "inverted")
        expect(inverted).not.toBe(null)
        expect(inverted).not.toBe(original)
        expect(extracts).toBe(1)
        expect(gpu.getTextureCount()).toBe(count1 + 1)
        expect(peekLibraryBlobTexture(blobId, "original")).toBe(original)

        // THE polarity pin: inverted = 255 - original, per channel. If the
        // bake populator ever changes what it bakes, this is the test that
        // says so instead of every picker chip silently going near-solid.
        const a = gpu.readbackTexture(original!)
        const b = gpu.readbackTexture(inverted!)
        expect(a).not.toBe(undefined)
        expect(b).not.toBe(undefined)
        for (const offset of [0, 1, 2]) {
            expect(Math.abs((255 - a!.data[offset]) - b!.data[offset]) <= 2).toBe(true)
        }

        clearLibraryBlobTextureCache()
    })
})

// Dropdown e2e — deferral + streaming + warm re-open (GPU)

const E2E_SETTINGS: BrushSettings = {
    size: 24,
    color: { r: 1, g: 0, b: 0 },
    opacity: 0.8,
    spacing: 0.15,
    blendMode: "normal",
}

function PickerHarness({ presets, initialActiveId = "none" }: { presets: BrushPreset[]; initialActiveId?: string }) {
    const [settings, setSettings] = useState<BrushSettings>(E2E_SETTINGS)
    // Default: no matching active preset — the cold-open pin below counts
    // textures, and an active slot resolving its own thumbnail would blur it.
    const [activePresetId, setActivePresetId] = useState(initialActiveId)
    return (
        <ContextMenuProvider>
            <TooltipProvider>
                <View style={{ width: 600, height: 900, position: "relative" }}>
                    <PaintToolbar
                        toolMode="brush"
                        brushSettings={settings}
                        activePresetId={activePresetId}
                        brushPresets={presets}
                        onSettingsChange={p => setSettings(prev => ({ ...prev, ...p }))}
                        onPresetChange={id => setActivePresetId(id)}
                        titlebarHeight={28}
                    />
                </View>
            </TooltipProvider>
        </ContextMenuProvider>
    )
}

/** Synchronously drain setTimeout(0) pump rounds: advance native time and
 *  flush after each step so multi-round queue drains complete in-test. */
function drainPumpRounds(rounds = 24): void {
    for (let i = 0; i < rounds; i++) {
        magerie.advanceTime(1)
        flushAll()
    }
}

describeIf(isGPUAvailable(), "brush dropdown thumbnail deferral", () => {
    const COLD = [
        freshPreset("picker-cold-a", 0.11),
        freshPreset("picker-cold-b", 0.13),
        freshPreset("picker-cold-c", 0.19),
    ]

    test("opening the dropdown allocates nothing synchronously; thumbnails stream in", () => {
        const gpu = magerie.gpu
        if (!gpu) throw new Error("GPU unavailable in GPU-gated suite")
        mountTestHarness(<PickerHarness presets={COLD} />)

        const countBeforeOpen = gpu.getTextureCount()
        click("brush-slot")
        // The panel deliberately overflows the toolbar container (no clip),
        // so assert existence + size, not toBeVisible (matches
        // paint-toolbar.test.tsx).
        expectElement("brush-dropdown-panel").toHaveNonZeroSize()

        // Liveness gate for the absence pins below: all three tiles rendered.
        for (const p of COLD) {
            expectElement(`dropdown-preset-${p.id}`).toHaveNonZeroSize()
        }
        // The deferral pin: the open itself rendered no thumbnails. Pre-fix
        // this grew by one texture per cold preset inside the render pass.
        expect(gpu.getTextureCount()).toBe(countBeforeOpen)
        // Each tile shows its category-letter fallback, no thumbnail yet.
        for (const p of COLD) {
            expectElement(`dropdown-thumb-fallback-${p.id}`).toHaveNonZeroSize()
            expect(elementExists(`dropdown-thumb-${p.id}`)).toBe(false)
        }

        // Drain the budgeted queue: thumbnails stream in and replace the
        // fallbacks; the cache gains one texture per preset.
        drainPumpRounds()
        for (const p of COLD) {
            expectElement(`dropdown-thumb-${p.id}`).toHaveNonZeroSize()
            expect(elementExists(`dropdown-thumb-fallback-${p.id}`)).toBe(false)
        }
        expect(gpu.getTextureCount() > countBeforeOpen).toBe(true)
    })

    test("warm re-open resolves synchronously from cache - no placeholder, no allocations", () => {
        const gpu = magerie.gpu
        if (!gpu) throw new Error("GPU unavailable in GPU-gated suite")
        mountTestHarness(<PickerHarness presets={COLD} />)

        // Warm the cache through one full open + drain.
        click("brush-slot")
        drainPumpRounds()
        expectElement(`dropdown-thumb-${COLD[0].id}`).toHaveNonZeroSize()

        // Close...
        click("brush-slot")
        flushAll()
        expect(elementExists("brush-dropdown-panel")).toBe(false)

        // ...re-open: every thumbnail is already there in the SAME render
        // pass (no fallback flash), with zero new textures. Pre-#557-style
        // behavior would regenerate here.
        const countBeforeReopen = gpu.getTextureCount()
        click("brush-slot")
        for (const p of COLD) {
            expectElement(`dropdown-thumb-${p.id}`).toHaveNonZeroSize()
            expect(elementExists(`dropdown-thumb-fallback-${p.id}`)).toBe(false)
        }
        expect(gpu.getTextureCount()).toBe(countBeforeReopen)
    })

    test("switching the active slot to a cold brush shows the letter fallback, never the previous brush's thumbnail", () => {
        const gpu = magerie.gpu
        if (!gpu) throw new Error("GPU unavailable in GPU-gated suite")
        const warm = freshPreset("picker-slot-warm", 0.21)
        const cold = freshPreset("picker-slot-cold", 0.23)
        mountTestHarness(<PickerHarness presets={[warm, cold]} initialActiveId={warm.id} />)
        drainPumpRounds()
        // Liveness: the active slot resolved the warm brush's thumbnail.
        expectElement("brush-slot-image").toHaveNonZeroSize()

        // Open the dropdown and pick the cold brush BEFORE the queue drains
        // its tile, so the slot's re-resolve is guaranteed cold.
        click("brush-slot")
        click(`dropdown-preset-${cold.id}`)
        flushAll()
        expect(elementExists("brush-dropdown-panel")).toBe(false)

        // The slot must NOT keep showing the warm brush's stroke (pre-fix it
        // did, and after a recorded-path bump that texture is freed a tick
        // later) — it shows the letter fallback until the queue delivers.
        expect(elementExists("brush-slot-image")).toBe(false)
        drainPumpRounds()
        expectElement("brush-slot-image").toHaveNonZeroSize()
    })

    // #922 H8: white on Dry's old #a07050 was 4.26:1, and neither ink reached
    // 4.5 on it.
    test("each category's letter fallback reads on its colour", () => {
        const LETTERED = [
            freshPreset("picker-category-paint", 0.27, "Paint"),
            freshPreset("picker-category-dry", 0.29, "Dry"),
            freshPreset("picker-category-ink", 0.31, "Ink"),
        ]
        mountTestHarness(<PickerHarness presets={LETTERED} />)
        click("brush-slot")
        // Before the queue drains: every tile shows its letter.
        for (const p of LETTERED) {
            expectElement(`dropdown-thumb-fallback-${p.id}`).toHaveNonZeroSize()
            expectElement(`dropdown-thumb-fallback-${p.id}`).toMeetWCAG("AA")
        }
    })
})
