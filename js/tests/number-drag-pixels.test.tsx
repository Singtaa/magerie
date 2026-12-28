// Pixel baselines for #1418: the six number-drag controls
// and two nodes' rows, at rest, mid-drag and typing, read off the screen.
// No visible change is allowed while they move onto one module, so each step
// compares its frames with the ones taken before it, byte for byte.
//
// A diagnostic: it runs only when MAGERIE_NUMBER_DRAG_PIXELS names a folder.
// An empty folder takes the frames (one JSON per frame, plus manifest.json);
// a folder that holds a manifest compares against it and fails on any pixel
// that moved, naming the frame and the changed area. Frames differ by
// machine (fonts, scale), so a baseline is only compared on the Mac it was
// taken on:
//   MAGERIE_NUMBER_DRAG_PIXELS=<dir> ./test.sh --no-build --filter number-drag-pixels

import React, { useState } from "react"
import {
    describe, test, expect, mountTestHarness, flushAll, advanceFrames, getRect, click, pointerSequence,
    readRegion, diffPixels, Pixels, skip, diagnostic,
} from "./framework"
import { View } from "magerie-react"
import {
    Slider, VerticalSlider, NodeSliderRow, PropertyNumber, PropertyPercent, AppOverlayProvider, registerUiIcons,
} from "../src/components"
import { NumberControl, BrushRangeSlider } from "../src/node-graph/controls"
import { ThemeProvider, carbonTheme } from "../src/theme"
import { KeybindingsProvider } from "../src/keybindings"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { NodeGraphWithProviders } from "./node-graph-utils"
import { createGraphNode } from "../src/node-graph"

const ENV = "MAGERIE_NUMBER_DRAG_PIXELS"
registerUiIcons()
const registry = new CommandRegistry<{}>()

function mount(node: React.ReactNode): void {
    magerie.setWindowSize?.(1280, 800)
    mountTestHarness(
        <CommandProvider getContext={() => ({})} registry={registry}>
            <KeybindingsProvider>
                <ThemeProvider theme={carbonTheme}>
                    <AppOverlayProvider>
                        <View testID="host" style={{ width: 360, padding: 12 }}>{node}</View>
                    </AppOverlayProvider>
                </ThemeProvider>
            </KeybindingsProvider>
        </CommandProvider>,
    )
    settle()
}

const settle = () => { flushAll(); advanceFrames(2); flushAll() }

/** Holds the pointer down mid-drag from a fraction of `id`'s width to
 *  another; `release` lets go. */
function holdDrag(id: string, from: number, to: number): { release: () => void } {
    const r = getRect(id)
    const y = r.y + r.height / 2
    pointerSequence([{ type: "down", x: r.x + r.width * from, y }])
    pointerSequence([{ type: "move", x: r.x + r.width * (from + to) / 2, y }, { type: "move", x: r.x + r.width * to, y }])
    settle()
    return { release: () => { pointerSequence([{ type: "up", x: r.x + r.width * to, y }]); settle() } }
}

function Live<T>({ initial, render }: { initial: T; render: (v: T, set: (v: T) => void) => React.ReactNode }) {
    const [v, set] = useState(initial)
    return <>{render(v, set)}</>
}

const slider = () => <Live initial={37} render={(v, set) => <Slider testID="s" value={v} min={0} max={100} step={1} onChange={x => set(x as number)} />} />
const vslider = () => <Live initial={37} render={(v, set) => <VerticalSlider testID="s" value={v} min={0} max={100} step={1} height={120} onChange={set} />} />
const row = () => <Live initial={37} render={(v, set) => <NodeSliderRow label="Amount" value={v} min={0} max={100} step={1} trackTestID="row" valueTestID="row-value" onChange={x => set(x)} />} />
const bar = () => <Live initial={37} render={(v, set) => <NumberControl label="X" value={v} step={1} valueTestID="bar" onChange={x => set(x)} />} />
const prop = () => <Live initial={1.25} render={(v, set) => <PropertyNumber testID="pn" value={v} step={0.01} min={0} max={4} onChange={x => set(x)} />} />
const percent = () => <Live initial={0.4} render={(v, set) => <PropertyPercent testID="pp" value={v} onChange={x => set(x)} />} />
const range = () => <Live initial={{ min: 0.2, max: 0.8 }} render={(v, set) => (
    <BrushRangeSlider testID="range" label="Size" minValue={v.min} maxValue={v.max}
        onChangeMin={x => set({ ...v, min: x })} onChangeMax={x => set({ ...v, max: x })} />
)} />

interface Frame { name: string; take: () => Pixels }

/** Mount, optionally act, read the host. */
function frame(name: string, node: () => React.ReactNode, act?: () => (() => void) | void): Frame {
    return {
        name,
        take: () => {
            mount(node())
            const undo = act?.()
            const px = readRegion("host", { device: true })
            if (undo) undo()
            return px
        },
    }
}

const FRAMES: Frame[] = [
    frame("slider-rest", slider),
    frame("slider-drag", slider, () => holdDrag("s", 0.2, 0.6).release),
    frame("vslider-rest", vslider),
    frame("row-rest", row),
    frame("row-drag", row, () => holdDrag("row", 0.2, 0.7).release),
    frame("row-typing", row, () => { click("row-value"); settle() }),
    frame("bar-rest", bar),
    frame("bar-drag", bar, () => holdDrag("bar", 0.5, 0.8).release),
    frame("bar-typing", bar, () => { click("bar"); settle() }),
    frame("property-rest", prop),
    frame("property-drag", prop, () => holdDrag("pn", 0.4, 0.7).release),
    frame("percent-rest", percent),
    frame("percent-drag", percent, () => holdDrag("pp", 0.4, 0.7).release),
    frame("range-rest", range),
    frame("range-drag", range, () => holdDrag("range", 0.75, 0.6).release),
    // Two nodes' rows on the board: Blur's and Noise's sliders, as
    // NodeParameters lays them out.
    ...(["blur", "noise"] as const).map(type => ({
        name: `node-${type}`,
        take: () => {
            magerie.setWindowSize?.(1280, 800)
            const node = createGraphNode({ type, id: "n", x: 40, y: 40 })
            mountTestHarness(<NodeGraphWithProviders initialGraph={{ nodes: [node], connections: [] }} initialViewport={{ x: 0, y: 0, scale: 1 }} />)
            settle()
            const r = getRect("node-n")
            return readRegion({ x: r.x, y: r.y, width: r.width, height: r.height }, { device: true })
        },
    })),
]

// A table and one join: a string grown a byte at a time is quadratic here.
const HEX = Array.from({ length: 256 }, (_, i) => (i < 16 ? "0" : "") + i.toString(16))
const hex = (d: Uint8Array) => { const out = new Array<string>(d.length); for (let i = 0; i < d.length; i++) out[i] = HEX[d[i]]; return out.join("") }
const unhex = (s: string) => { const d = new Uint8Array(s.length / 2); for (let i = 0; i < d.length; i++) d[i] = parseInt(s.substr(i * 2, 2), 16); return d }

describe("number drag pixels (diagnostic, MAGERIE_NUMBER_DRAG_PIXELS)", () => {
    test("each frame matches the folder's baseline, or becomes it", () => {
        const dir = magerie.getenv?.(ENV)
        if (!dir) return skip(diagnostic(ENV, "a folder: empty takes, a baseline compares"))
        const fs = magerie.fs!
        const manifest = `${dir}/manifest.json`
        const comparing = fs.exists(manifest)
        const moved: string[] = []
        for (const f of FRAMES) {
            const px = f.take()
            const file = `${dir}/${f.name}.json`
            if (!comparing) {
                const w = fs.writeFile(file, JSON.stringify({ width: px.width, height: px.height, data: hex(px.data) }))
                if (!w.ok) throw new Error(`${file}: ${w.error.message}`)
                continue
            }
            const rd = fs.readFile(file)
            if (!rd.ok) { moved.push(`${f.name}: no baseline`); continue }
            const b = JSON.parse(rd.value) as { width: number; height: number; data: string }
            if (b.width !== px.width || b.height !== px.height) { moved.push(`${f.name}: ${b.width}x${b.height} -> ${px.width}x${px.height}`); continue }
            const d = diffPixels(new Pixels(b.width, b.height, unhex(b.data), `${f.name} baseline`), px)
            if (d.count > 0) moved.push(`${f.name}: ${d.count} px, max ${d.maxDelta}, in ${JSON.stringify(d.bounds)}`)
        }
        if (!comparing) {
            const w = fs.writeFile(manifest, JSON.stringify({ frames: FRAMES.map(f => f.name), taken: new Date().toISOString() }))
            if (!w.ok) throw new Error(`${manifest}: ${w.error.message}`)
            console.log(`[number-drag-pixels] took ${FRAMES.length} frames into ${dir}`)
            return
        }
        console.log(`[number-drag-pixels] compared ${FRAMES.length} frames with ${dir}: ${moved.length} moved`)
        expect(moved).toEqual([])
    })
})
