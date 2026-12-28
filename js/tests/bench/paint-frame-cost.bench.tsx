// Live-stroke frame cost against brush size and canvas size (#767 finding 11).
//
// The native stamp is a full read-modify-write of each dab's square, one
// dispatch per dab, with nothing capping dabs per frame, so the GPU work of a
// frame grows with radius² x dabs. The #767 review measured on an M4 Pro that
// it never overruns a 120 Hz frame at any size the UI offers; this bench is
// that measurement, kept, so it runs the same on a weaker GPU and on Windows
// (`.\bench.ps1 -Filter paint-frame`), and so a stamp-kernel change is
// measured before and after.
//
// Method: the real board (NodeGraph, usePainting, the native canvas) with an
// Image node on screen and the brush tool active. Each frame injects one pen
// move, renders (forceRender) and reads one screen pixel under the pen: the
// read cannot return before that frame, the stroke's dabs and the canvas
// composite it draws included, has finished on the GPU, so the time per frame
// is CPU + GPU, not just the time to queue the work. On the Mac that path
// also waits about one refresh, so the median sits at the display interval
// (8 ms at 120 Hz); on Windows (D2D) it does not (medians of 1-5 ms on an
// RTX 3080). So compare the MAX and the frames over 16.7 ms (a dropped frame
// at 60 Hz) across platforms, never the medians; hitches (over 1.5x the
// median) are relative to that platform. Date.now() is the only clock on
// both platforms (1 ms resolution).
//
// Brush: the Simple-mode Paint category recipe (spacing ~0.031 of a diameter),
// the brush with the densest overdraw. Sizes are the UI's own (1-200).
//
// Output: `[info]` lines, per case, frame time median / p90 / max and the
// hitches, plus a liveness count: points along the stroke's path whose pixel
// changed from the empty canvas after the lift. One baseline-able `bench()` entry times the
// heaviest case's whole stroke, for `./bench.sh --compare`.

import React from "react"
import { bench, benchSuite } from "./runner"
import { mountTestHarness, flushAll, advanceFrames } from "../framework/utils"
import { View } from "magerie-react"
import { NodeGraph, createGraphNode, type Graph } from "../../src/node-graph"
import { CommandProvider, CommandRegistry } from "../../src/commands"
import { KeybindingsProvider } from "../../src/keybindings"
import { getBrushCategory } from "../../src/brush-simple"
import { brushDefinitionToSettings } from "../../src/brush-library"
import type { BrushSettings } from "../../src/brush"

const native = typeof magerie !== "undefined" && !!magerie.canvas && !!magerie.gpu
const NODE_ID = "bench-paint"
const NODE_W = 1100
const NODE_H = 700
const FRAMES = 90
const RED = { r: 0.85, g: 0.1, b: 0.1 }
const emptyRegistry = new CommandRegistry<{}>()

function categoryBrush(category: string, size: number): BrushSettings {
    const def = getBrushCategory(category)
    if (!def) throw new Error(`${category} category missing`)
    return brushDefinitionToSettings(def.recipe, size, RED, 1)
}

function board(canvas: number): Graph {
    const node = createGraphNode({ type: "image", x: 40, y: 40, id: NODE_ID })
    return {
        nodes: [{
            ...node, width: NODE_W, height: NODE_H,
            params: { ...node.params, canvasWidth: canvas, canvasHeight: canvas },
        }],
        connections: [],
    }
}

function Board({ canvas, brush }: { canvas: number; brush: BrushSettings }) {
    return (
        <CommandProvider getContext={() => ({})} registry={emptyRegistry}>
            <KeybindingsProvider>
                <View style={{ width: 1280, height: 800 }}>
                    <NodeGraph initialGraph={board(canvas)} onAction={() => {}} toolMode="brush" brushSettings={brush} />
                </View>
            </KeybindingsProvider>
        </CommandProvider>
    )
}

interface FrameCost {
    median: number
    p90: number
    max: number
    hitches: number
    over60: number
    painted: number
    pathPoints: number
}

/** One stroke: FRAMES frames at `speed` screen px per frame, zig-zagging
 *  inside the node so a fast stroke stays on the canvas. `moves` pen events
 *  per frame cover that distance: 1 is a 120 Hz pen sample per frame, 16 a
 *  1 kHz mouse at 60 Hz. Same distance, so the dabs per frame do not change
 *  with `moves`: what grows is the per-event cost (JS, input routing). */
function stroke(canvas: number, size: number, speed: number, moves = 1, category = "paint"): FrameCost {
    const brush = categoryBrush(category, size)
    mountTestHarness(<Board canvas={canvas} brush={brush} />)
    flushAll()
    advanceFrames(3)
    flushAll()
    const el = magerie.findElementByTestId(`node-${NODE_ID}`)
    if (!el) throw new Error("image node not on screen")
    const r = el.getScreenRect()
    const left = r.x + r.width * 0.15, right = r.x + r.width * 0.85
    const top = r.y + r.height * 0.3, bottom = r.y + r.height * 0.7
    let x = left, y = top, dir = 1
    // The board under the stroke before it: liveness is "this pixel changed",
    // which a soft, low-flow brush (Airbrush) satisfies where a colour
    // threshold would not.
    magerie.forceRender()
    const before = magerie.readPixel(Math.round((left + right) / 2), Math.round((top + bottom) / 2))
    magerie.injectPointerEvent("down", x, y, { pressure: 1 })
    flushAll()
    magerie.forceRender()
    const times: number[] = []
    const path: [number, number][] = []
    for (let i = 0; i < FRAMES; i++) {
        const fromX = x
        x += dir * speed
        if (x > right || x < left) { dir = -dir; x += 2 * dir * speed; y = Math.min(bottom, y + size * 0.5) }
        const t0 = Date.now()
        for (let k = 1; k <= moves; k++) {
            magerie.injectPointerEvent("move", fromX + (x - fromX) * (k / moves), y, { pressure: 1 })
        }
        flushAll()
        magerie.forceRender()
        magerie.readPixel(Math.round(x), Math.round(y))
        times.push(Date.now() - t0)
        path.push([x, y])
    }
    magerie.injectPointerEvent("up", x, y, { pressure: 1 })
    flushAll()
    advanceFrames(4)
    magerie.forceRender()
    // Liveness: the stroke landed where the pen went (all but the last few
    // samples, which a smoothed stroke may still be catching up to).
    const checked = path.slice(0, -5)
    let painted = 0
    for (const [px, py] of checked) {
        const p = magerie.readPixel(Math.round(px), Math.round(py))
        if (p && before && Math.abs(p.r - before.r) + Math.abs(p.g - before.g) + Math.abs(p.b - before.b) > 6) painted++
    }
    mountTestHarness(<View />)
    flushAll()
    const sorted = [...times].sort((a, b) => a - b)
    const median = sorted[Math.floor(sorted.length / 2)]
    return {
        median,
        p90: sorted[Math.floor(sorted.length * 0.9)],
        max: sorted[sorted.length - 1],
        hitches: times.filter(t => t > Math.max(1.5 * median, median + 4)).length,
        over60: times.filter(t => t > 16.7).length,
        painted,
        pathPoints: checked.length,
    }
}

function info(msg: string): void {
    console.log("  [info] " + msg)
}

benchSuite("paint-frame-cost", () => {
    bench("frame time x size x canvas (info)", () => {
        if (!native) { info("native canvas unavailable - skipped"); return }
        // [canvas, size, speed px/frame, pen events per frame]
        const cases: [number, number, number, number][] = [
            [1024, 10, 6, 1], [1024, 200, 6, 1],
            [4096, 10, 6, 1], [4096, 100, 6, 1], [4096, 200, 6, 1],
            [4096, 200, 22, 1], [4096, 200, 44, 1],
            // A 1 kHz mouse. Spacing scales with the diameter, so over the
            // same distance size 10 lays ~20x the dabs of size 200: many
            // cheap dispatches against a few large squares.
            [4096, 10, 44, 16], [4096, 200, 44, 16],
        ]
        for (const [canvas, size, speed, moves] of cases) report("paint", canvas, size, speed, moves)
        // Small brushes lay dabs every ~0.6 canvas px, and nothing caps the
        // dabs a frame stamps: a fast stroke over a big canvas is hundreds
        // to thousands of dabs a frame, each its own dispatch (finding 11).
        // Windows live, Airbrush size 10 at a 1 kHz mouse: 138-147 ms frames.
        for (const [size, speed] of [[10, 44], [10, 176], [50, 176], [200, 176]] as const) report("airbrush", 4096, size, speed, 16)
        // The hard-edged Paint brush on the same fast stroke, across the sizes
        // the fused batch bins differently (DabTileBins.h FusedBinTile).
        for (const size of [10, 50, 200]) report("paint", 4096, size, 176, 16)
    }, { warmup: 0, iterations: 1 })

    function report(category: string, canvas: number, size: number, speed: number, moves: number): void {
        const c = stroke(canvas, size, speed, moves, category)
        info(
            `${category.padEnd(8)} canvas=${canvas} size=${String(size).padStart(3)} speed=${String(speed).padStart(3)}px/frame ` +
            `events=${String(moves).padStart(2)}/frame ` +
            `frame ms median/p90/max=${c.median}/${c.p90}/${c.max} ` +
            `hitches=${c.hitches}/${FRAMES} over16.7ms=${c.over60}/${FRAMES} painted=${c.painted}/${c.pathPoints}`,
        )
    }

    // Baseline-able: the heaviest case's whole stroke (90 frames).
    bench("stroke 4096 size=200 speed=44", () => {
        if (!native) return
        stroke(4096, 200, 44)
    }, { warmup: 1, iterations: 3 })
})
