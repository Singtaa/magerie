// Paint history stores only the region a stroke changed (#766 P1-3).
//
// Every stroke's undo entry is the pre-stroke pixels inside the stroke's dab
// bbox (padded), never the whole layer. Wet blur, wet / burnt edges, smudge,
// clone, heal and the wet-mix pull used to keep a FULL-canvas snapshot
// ("spreads"), 64 MB per stroke at 4096^2, which is what collapsed undo depth
// on big canvases. Their effects all write inside the dab footprints, so the
// crop is exact for them too; these tests hold both halves:
//   - undo restores the WHOLE layer byte for byte, and redo brings back the
//     stroke byte for byte, for every mode;
//   - the entry costs what the stroke touched, not the canvas.
// A long diagonal stroke goes further: its bbox is most of the layer but its
// dabs touch a band of it, so the entry keeps only the 128 px TILES the
// stroke touched (an atlas), and still restores byte for byte.

import { describe, test, expect } from "./framework"
import type { CanvasStrokeOpts } from "../src/magerie"

type Handle = NonNullable<ReturnType<NonNullable<typeof magerie.canvas>["create"]>>

const SIZE = 512

function readLayer(handle: Handle, layer: string): Uint8Array {
    const rb = magerie.gpu!.readbackTexture(handle.layerTextureId(layer))!
    return rb.data.slice()
}

function firstDiff(a: Uint8Array, b: Uint8Array): string {
    if (a.length !== b.length) return `length ${a.length} vs ${b.length}`
    let n = 0, first = -1
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { n++; if (first < 0) first = i }
    if (n === 0) return "identical"
    const px = first >> 2
    return `${n} bytes differ, first at (${px % SIZE},${Math.floor(px / SIZE)})`
}

function stroke(handle: Handle, layer: string, opts: CanvasStrokeOpts,
                pts: [number, number][], radius: number) {
    expect(handle.beginStroke(layer, opts)).toBe(true)
    for (const [x, y] of pts) handle.dab(x, y, radius, 1, 0, true)
    handle.commitStroke()
}

const line = (x0: number, y0: number, x1: number, y1: number, n = 40): [number, number][] =>
    Array.from({ length: n + 1 }, (_, i) => [x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n])

const base = (r: number, g: number, b: number): CanvasStrokeOpts => ({
    size: 30, opacity: 1, flow: 1, spacing: 0.1, blendMode: "normal", color: { r, g, b, a: 1 },
})

/** A busy layer: a few broad strokes in different colours, so any mode that
 *  reads a neighbourhood (blur, smudge, clone, heal) has something to read. */
function busyCanvas(): { handle: Handle; layer: string } {
    const handle = magerie.canvas!.create(SIZE, SIZE)!
    const layer = handle.addLayer()
    stroke(handle, layer, base(0.9, 0.2, 0.1), line(20, 60, 490, 120), 40)
    stroke(handle, layer, base(0.1, 0.5, 0.9), line(40, 400, 470, 300), 50)
    stroke(handle, layer, base(0.2, 0.8, 0.3), line(250, 20, 260, 490), 30)
    stroke(handle, layer, base(0.95, 0.9, 0.2), line(60, 250, 450, 260), 20)
    return { handle, layer }
}

const MODES: { name: string; opts: CanvasStrokeOpts }[] = [
    { name: "wet blur", opts: { ...base(0.6, 0.1, 0.6), wetBlur: 0.6 } },
    { name: "wet edges", opts: { ...base(0.6, 0.1, 0.6), opacity: 0.7, wetEdges: 0.8 } },
    { name: "burnt edges", opts: { ...base(0.6, 0.1, 0.6), opacity: 0.7, burntEdges: 0.8 } },
    { name: "smudge", opts: { ...base(0, 0, 0), blendMode: "smudge" } },
    { name: "clone", opts: { ...base(0, 0, 0), blendMode: "clone", cloneOffsetX: 120, cloneOffsetY: -90 } },
    { name: "heal", opts: { ...base(0, 0, 0), blendMode: "heal", cloneOffsetX: 120, cloneOffsetY: -90 } },
    { name: "wet mix pull", opts: { ...base(0.6, 0.1, 0.6), pull: 0.7, wetMixBlur: 0.5 } },
    { name: "seamless heal", opts: { ...base(0, 0, 0), blendMode: "heal", healSeamless: true, cloneOffsetX: 120, cloneOffsetY: -90 } },
]

function roundTrip(handle: Handle, layer: string, opts: CanvasStrokeOpts, pts: [number, number][], radius: number): number {
    const before = readLayer(handle, layer)
    const bytesBefore = handle.historyByteSize()
    stroke(handle, layer, opts, pts, radius)
    const after = readLayer(handle, layer)
    // Liveness: the stroke changed something.
    expect(firstDiff(before, after) !== "identical").toBe(true)
    const entryBytes = handle.historyByteSize() - bytesBefore
    expect(entryBytes).toBeGreaterThan(0)
    expect(handle.undo()).toBe(true)
    expect(firstDiff(readLayer(handle, layer), before)).toBe("identical")
    expect(handle.redo()).toBe(true)
    expect(firstDiff(readLayer(handle, layer), after)).toBe("identical")
    // A second round trip through the entries undo / redo rebuilt.
    expect(handle.undo()).toBe(true)
    expect(firstDiff(readLayer(handle, layer), before)).toBe("identical")
    expect(handle.redo()).toBe(true)
    expect(firstDiff(readLayer(handle, layer), after)).toBe("identical")
    return entryBytes
}

describe("paint history: every stroke's undo entry is the region it changed (#766)", () => {
    for (const mode of MODES) {
        test(`${mode.name}: undo restores the whole layer exactly, redo the stroke, and the entry is cropped`, () => {
            const { handle, layer } = busyCanvas()
            try {
                const before = readLayer(handle, layer)
                const bytesBefore = handle.historyByteSize()
                // A short stroke in the middle, well inside the canvas.
                stroke(handle, layer, mode.opts, line(200, 220, 300, 250), 18)
                const after = readLayer(handle, layer)
                // Liveness: the stroke changed something.
                expect(firstDiff(before, after) !== "identical").toBe(true)
                const entryBytes = handle.historyByteSize() - bytesBefore
                // The stroke spans ~140x70 px with its radius: far under a
                // quarter of the 512x512 layer (262144 px = 1 MB).
                expect(entryBytes).toBeGreaterThan(0)
                expect(entryBytes).toBeLessThan(SIZE * SIZE)

                expect(handle.undo()).toBe(true)
                expect(firstDiff(readLayer(handle, layer), before)).toBe("identical")
                expect(handle.redo()).toBe(true)
                expect(firstDiff(readLayer(handle, layer), after)).toBe("identical")
            } finally {
                handle.release()
            }
        })

        test(`${mode.name}: a long diagonal keeps only the tiles it touched, and undo / redo stay exact`, () => {
            const { handle, layer } = busyCanvas()
            try {
                // Corner to corner: the bbox is ~the whole 512^2 layer (1 MB),
                // the dabs touch the 4x4 grid's diagonal band.
                const entryBytes = roundTrip(handle, layer, mode.opts, line(40, 40, 470, 470, 120), 10)
                if (mode.name === "seamless heal") {
                    // Its Poisson pass rewrites the whole bbox: no tiles.
                    expect(entryBytes).toBeGreaterThan(SIZE * SIZE * 2)
                } else {
                    // The diagonal band: at most 10 of the 16 tiles, packed.
                    expect(entryBytes).toBeLessThanOrEqual(10 * 128 * 128 * 4)
                }
            } finally {
                handle.release()
            }
        })
    }

    test("tiled entries survive a scrub preview, a seek, and interleaving with cropped ones", () => {
        const { handle, layer } = busyCanvas()
        try {
            const s0 = readLayer(handle, layer)
            stroke(handle, layer, base(0.2, 0.2, 0.9), line(30, 480, 480, 30, 120), 8)   // tiled
            const s1 = readLayer(handle, layer)
            stroke(handle, layer, base(0.9, 0.9, 0.9), line(240, 240, 260, 250), 10)     // small crop
            const s2 = readLayer(handle, layer)
            stroke(handle, layer, { ...base(0.1, 0.9, 0.1), wetEdges: 0.6 }, line(40, 40, 470, 470, 120), 9) // tiled
            const s3 = readLayer(handle, layer)
            const cursor = handle.historyCursor()
            // Read-only frames match the states, without moving the cursor.
            const frameAt = (k: number) => {
                const id = handle.renderHistoryFrame(k)
                expect(id !== "").toBe(true)
                return magerie.gpu!.readbackTexture(id)!.data.slice()
            }
            const composite = (snap: Uint8Array) => snap  // one opaque-normal layer: frame == layer
            expect(firstDiff(frameAt(cursor - 3), composite(s0))).toBe("identical")
            expect(firstDiff(frameAt(cursor - 1), composite(s2))).toBe("identical")
            expect(handle.historyCursor()).toBe(cursor)
            // Seek back over all three and forward again.
            expect(handle.seekHistory(cursor - 3)).toBe(true)
            expect(firstDiff(readLayer(handle, layer), s0)).toBe("identical")
            expect(handle.seekHistory(cursor - 2)).toBe(true)
            expect(firstDiff(readLayer(handle, layer), s1)).toBe("identical")
            expect(handle.seekHistory(cursor)).toBe(true)
            expect(firstDiff(readLayer(handle, layer), s3)).toBe("identical")
        } finally {
            handle.release()
        }
    })
})
