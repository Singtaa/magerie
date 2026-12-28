// A node slider takes a press in two places, and they do different things:
//   - the bar: a click jumps the value to where it landed, a drag follows the
//     pointer, like every other slider in the app;
//   - the number above it: a click opens it for typing and writes nothing.
//
// For a while a click on the bar wrote nothing (be08f53e0), so a click meant
// to type could not jump the value. It left node sliders unlike the toolbar's
// and the shared Slider, and it was a bug: a click on an empty part of a
// slider did nothing.

import { describe, test, expect, mountTestHarness, getElement, pointerSequence } from "./framework"
import { NodeParameters } from "../src/node-graph"
import { noiseNode } from "../src/nodes"

interface Write { key: string; value: unknown; interim?: boolean }

const TRACK = "param-track-n1-scale"
const VALUE = "driven-value-n1-scale"

function mount(): Write[] {
    const writes: Write[] = []
    const params = { ...noiseNode.getDefaultParams(), scale: 24 } as unknown as Record<string, unknown>
    mountTestHarness(
        <NodeParameters
            nodeId="n1"
            nodeType="noise"
            params={params}
            onChange={(key, value, phase) => writes.push({ key, value, interim: phase === undefined ? undefined : phase === "live" })}
        />,
    )
    return writes
}

function trackPoint(fraction: number): { x: number; y: number } {
    const r = getElement(TRACK)!.getScreenRect()
    return { x: r.x + r.width * fraction, y: r.y + r.height / 2 }
}

/** Down at the first point, through the rest, up at the last. */
function gesture(points: ReadonlyArray<{ x: number; y: number }>): void {
    pointerSequence([{ type: "down", x: points[0].x, y: points[0].y }])
    for (const p of points.slice(1)) {
        pointerSequence([{ type: "move", x: p.x, y: p.y }])
    }
    const last = points[points.length - 1]
    pointerSequence([{ type: "up", x: last.x, y: last.y }])
}

const scaleWrites = (writes: Write[]) => writes.filter(w => w.key === "scale")

describe("a node slider: a click on the bar jumps the value, a click on the number types", () => {
    test("a click on the bar writes the value there, the same value a drag ending there writes", () => {
        const writes = mount()
        const p = trackPoint(0.75)
        // Liveness: the press lands on the track.
        expect(magerie.hitTestPath(Math.round(p.x), Math.round(p.y))).toContain(TRACK)

        gesture([p])
        const click = scaleWrites(writes)
        expect(click.length).toBeGreaterThan(0)
        const clicked = click[click.length - 1]
        expect(clicked.interim).toBeFalsy()
        expect(clicked.value as number).toBeGreaterThan(24)
        expect(magerie.findElementByTestId("node-slider-edit")).toBeUndefined()

        writes.length = 0
        gesture([trackPoint(0.3), p])
        const drag = scaleWrites(writes)
        expect(drag[drag.length - 1].value).toBe(clicked.value)
    })

    test("a click on the number opens it for typing and writes nothing", () => {
        const writes = mount()
        const r = getElement(VALUE)!.getScreenRect()
        const p = { x: r.x + r.width / 2, y: r.y + r.height / 2 }
        // Liveness: the press lands on the number, not the bar.
        const path = magerie.hitTestPath(Math.round(p.x), Math.round(p.y))
        expect(path).toContain(VALUE)
        expect(path).not.toContain(TRACK)

        gesture([p])
        expect(magerie.findElementByTestId("node-slider-edit")).toBeTruthy()
        expect(scaleWrites(writes)).toHaveLength(0)
    })

    test("a drag streams interim values and ends with one final write", () => {
        const writes = mount()
        const a = trackPoint(0.3)
        const b = trackPoint(0.6)
        gesture([a, { x: (a.x + b.x) / 2, y: a.y }, b])
        const all = scaleWrites(writes)
        expect(all.length).toBeGreaterThan(1)
        expect(all.slice(0, -1).every(w => w.interim === true)).toBe(true)
        expect(all[all.length - 1].interim).toBeFalsy()
    })
})
