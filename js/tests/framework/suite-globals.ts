// Suite globals (#922 M14): process-wide state a test can change and a later
// suite must not inherit. The module that owns a JS global registers it
// beside the state (registerSuiteGlobal, js/src/utils/suiteGlobals.ts); the
// native process-wide knobs have no JS owner, so they register here, grouped
// by native system. The runner captures every one before any suite, restores
// each before every suite, and fails a suite after which a restore does not
// bring a global back (runner.ts checkSuiteGlobals).
//
// What this cannot see: state nobody registered. A new module-level global, or
// a new native knob, is caught by review, and by the next suite that trips
// over it; register it beside the state when you add it.

import { registerSuiteGlobal } from "../../src/utils"
import { _suiteGlobalsForTests } from "../../src/utils/testing"
import { _setRecordModeHiddenForTests } from "../../src/record/testing"

export interface UnrestoredGlobal {
    name: string
    /** Its description before any suite ran. */
    startup: unknown
    /** Its description after the restore. */
    now: unknown
}

export interface SuiteGlobalChange {
    suite: string
    /** The globals the suite left different from their startup state. */
    globals: string[]
}

/** Each global's state before any suite ran, by name. */
export type SuiteGlobalStartup = Map<string, unknown>

// Record Mode runs shown in the suite (record/hidden.ts): while it is hidden,
// it is off on Windows, and its suites run there too, so turning it on is the
// one line. Set before the runner's capture, so each suite starts shown;
// record-hidden.test.tsx pins the hidden app on both platforms.
_setRecordModeHiddenForTests(false)

// Native knobs

/** A native knob with no getter: restored, never checked. */
function resetOnly(name: string, reset: () => void): void {
    registerSuiteGlobal(name, { capture: () => null, restore: reset })
}

// The window: a suite that shrinks it poisons every later suite's right-edge
// layout. The flushLayout matters: before the first layout pass the root's
// rect is stale (0x0 or a pre-resize default), and restoring that would shrink
// the window.
//
// Layout alone is not the window: setWindowSize moves the window and layout at
// once, but a swap chain that refuses the resize (#983) keeps the old buffer,
// and every later suite draws (and culls) at that size (#1074: pointer-buttons'
// 1100x900 dropped text-offscreen-cull's Text at x 1180). So the framebuffer is
// part of the state, read from the renderer. The resize is synchronous on both
// platforms (WM_SIZE inside SetWindowPos, windowDidResize inside setFrame), so
// the read right after the restore is the restored size or a refusal.
registerSuiteGlobal("window size", {
    capture: () => {
        magerie.flushLayout()
        const root = magerie.snapshotElementTree?.()
        if (!root) return null
        const fb = magerie.getFramebufferSize?.()
        return { w: root.rect.w, h: root.rect.h, framebuffer: fb ? { w: Math.round(fb.width), h: Math.round(fb.height) } : null }
    },
    restore: startup => {
        if (startup && startup.w > 0 && startup.h > 0) magerie.setWindowSize(startup.w, startup.h)
    },
})
// The brush ring's image: BrushCursor sets it whenever the ring shows (#912).
resetOnly("custom cursor", () => magerie.clearCustomCursor())
// A zoomed board sets it 500 ms after the zoom stops, and every Text made
// after it is measured at it (suite-globals-text-raster.test.tsx).
registerSuiteGlobal("text raster scale", {
    capture: () => magerie.getTextRasterScale(),
    restore: startup => magerie.setTextRasterScale(startup),
})
// The paint history tiers and timelapse (#766, #920), process-wide: a suite
// that shrinks a budget or holds an encode would leave every later canvas
// demoting, spilling or waiting.
resetOnly("canvas history budgets", () => magerie.canvas?.setHistoryBudgets(null))
resetOnly("canvas history encode delay", () => magerie.canvas?.setHistoryEncodeDelayForTests(0))
resetOnly("timelapse segment bytes", () => magerie.canvas?.setTimelapseSegmentBytes(null))
resetOnly("timelapse async readback", () => magerie.canvas?.setTimelapseAsyncReadback(true))
resetOnly("timelapse readback faults", () => magerie.canvas?.failTimelapseReadbacks(0))
resetOnly("timelapse capture ceiling", () => magerie.canvas?.setTimelapseCaptureCeiling(null))
resetOnly("timelapse masked patches", () => magerie.canvas?.setTimelapseMaskedPatches(true))
resetOnly("timelapse mirror off main", () => magerie.canvas?.setTimelapseMirrorOffMain(true))
resetOnly("readback staging legacy policy", () => magerie.canvas?.setReadbackStagingLegacy(false))
resetOnly("timelapse last frame hash", () => magerie.canvas?.setTimelapseLastFrameHash(true))
// The slow-store delay and the IO counter, process-wide.
resetOnly("blobstore read delay", () => magerie.blobstore?.setReadDelayForTests(null))
resetOnly("blobstore thread IO count", () => magerie.blobstore?.countThreadIoForTests(false))
// The progress registry: an entry stays until something clears it, and the
// app's ProgressToasts goes with the app it was mounted in. A suite that
// ended with an op in it left a toast over the next whole-app mount's bottom
// right corner (suite-globals-progress.test.tsx). Cancel first: clear does
// nothing to a running entry.
registerSuiteGlobal("progress entries", {
    capture: () => magerie.progress.getSnapshot().map(e => e.id),
    restore: startup => {
        for (const e of magerie.progress.getSnapshot()) {
            if (startup.includes(e.id)) continue
            magerie.progress.cancel(e.id)
            magerie.progress.clear(e.id)
        }
    },
})

// The runner's side

function described(name: string, state: unknown): unknown {
    const global = _suiteGlobalsForTests().get(name)
    return global?.describe ? global.describe(state) : state
}

function same(a: unknown, b: unknown): boolean {
    return JSON.stringify(a) === JSON.stringify(b)
}

export function captureSuiteGlobals(): SuiteGlobalStartup {
    const startup: SuiteGlobalStartup = new Map()
    for (const [name, global] of _suiteGlobalsForTests()) startup.set(name, global.capture())
    return startup
}

/** Every global back to its startup state, in registration order. A global
 *  registered after the capture has no startup state and is left alone. */
export function restoreSuiteGlobals(startup: SuiteGlobalStartup): void {
    for (const [name, global] of _suiteGlobalsForTests()) {
        if (startup.has(name)) global.restore(startup.get(name))
    }
}

/** The globals whose state now describes differently from startup. */
export function changedSuiteGlobals(startup: SuiteGlobalStartup): string[] {
    const changed: string[] = []
    for (const [name, global] of _suiteGlobalsForTests()) {
        if (!startup.has(name)) continue
        if (!same(described(name, global.capture()), described(name, startup.get(name)))) changed.push(name)
    }
    return changed
}

/** After a restore: the globals that did not come back, with both views. */
export function unrestoredSuiteGlobals(startup: SuiteGlobalStartup): UnrestoredGlobal[] {
    return changedSuiteGlobals(startup).map(name => ({
        name,
        startup: described(name, startup.get(name)),
        now: described(name, _suiteGlobalsForTests().get(name)!.capture()),
    }))
}

const changes: SuiteGlobalChange[] = []

/** Records what a suite changed (the runner, after each suite). */
export function recordSuiteGlobalChanges(suite: string, globals: string[]): void {
    if (globals.length > 0) changes.push({ suite, globals })
}

/** Every suite so far that changed a global, and which. */
export function suiteGlobalChanges(): readonly SuiteGlobalChange[] {
    return changes
}
