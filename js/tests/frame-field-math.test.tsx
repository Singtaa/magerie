// Number fields take math, as Figma's do: "45*2" and "100+10" evaluate;
// opening a field selects its text, so a typed leading +, * or / steps from
// the current value ("*2" doubles it) while a leading - stays a plain
// negative; on a Mixed field each selected member takes the step from its own
// value ("Mixed+90"). One rule for both number shells (Number mode and slider
// rows), in utils/fieldMath.

import React from "react"
import {
    describe, test, expect, mountTestHarness, elementExists, flushAll, advanceFrames,
    clickAt, click, type, clearInput, pressKey, getRect, getText,
} from "./framework"
import { showFrameContents } from "./node-graph-utils"
import { View } from "magerie-react"
import { AppOverlayProvider, registerUiIcons, registerAppIcons } from "../src/components"
import { ThemeProvider, carbonTheme } from "../src/theme"
import { KeybindingsProvider } from "../src/keybindings"
import { CommandProvider, CommandRegistry } from "../src/commands"
import { NumberControl } from "../src/node-graph/controls"
import { parseFieldMath, resolveTypedNumber } from "../src/utils"
import { NodeGraphTestWrapper } from "./node-graph-test-providers"
import { useGraphActions } from "../src/node-graph"
import type { NodeGraphAction } from "../src/node-graph/types"
import type { Graph, GraphNode, VectorPath } from "../src/graph-model"
import type { FrameKeyframes } from "../src/node-types"

registerUiIcons()
registerAppIcons()

const registry = new CommandRegistry<{}>()
const DEG = Math.PI / 180

describe("field math: the parser", () => {
    const value = (text: string) => {
        const m = parseFieldMath(text)
        return m?.kind === "value" ? m.value : m === null ? null : "relative"
    }
    const step = (text: string, from: number) => {
        const m = parseFieldMath(text)
        return m?.kind === "relative" ? m.apply(from) : "not a step"
    }

    test("an expression evaluates with the usual precedence; units are ignored", () => {
        expect(value("45*2")).toBe(90)
        expect(value("100+10")).toBe(110)
        expect(value("2+3*4")).toBe(14)
        expect(value("(2+3)*4")).toBe(20)
        expect(value("45°*2")).toBe(90)
        expect(value("50% / 2")).toBe(25)
        expect(value("12.5")).toBe(12.5)
        expect(value(".5")).toBe(0.5)
    })

    test("a leading +, * or / steps from the current value; a leading - is a negative", () => {
        expect(step("*2", 30)).toBe(60)
        expect(step("+10", 30)).toBe(40)
        expect(step("/4", 30)).toBe(7.5)
        expect(step("+10*2", 30)).toBe(50)   // 30 + 10*2, as typed after the value
        expect(value("-20")).toBe(-20)
        expect(value("-20+5")).toBe(-15)
    })

    test("Mixed and an operator is a step; Mixed alone is nothing", () => {
        expect(step("Mixed+100", 5)).toBe(105)
        expect(step("mixed*2", 5)).toBe(10)
        expect(step("Mixed-5", 5)).toBe(0)
        expect(parseFieldMath("Mixed")).toBe(null)
    })

    test("what isn't math is rejected", () => {
        for (const bad of ["", "abc", "4+", "*", "(1+2", "1/0", "4 4"]) expect([bad, parseFieldMath(bad)]).toEqual([bad, null])
    })

    test("plain numbers keep the field's own parse; math goes through it as a number", () => {
        const pct = (t: string) => parseFloat(t) / 100   // a field showing 0.5 as "50%"
        expect(resolveTypedNumber("50%", 50, pct)).toEqual({ value: 0.5 })
        expect(resolveTypedNumber("50%*2", 50, pct)).toEqual({ value: 1 })
        expect(resolveTypedNumber("+10", 50, pct)).toEqual({ value: 0.6 })
        expect(resolveTypedNumber("abc", 50, pct)).toBe(null)
        // Attempted math that doesn't parse is rejected, not read as its first number.
        expect(resolveTypedNumber("4+", 50)).toBe(null)
        expect(resolveTypedNumber("4*(2", 50)).toBe(null)
        // The opened text, unchanged, parses as it always did ("50/80%" is a
        // non-uniform Scale, not a division).
        expect(resolveTypedNumber("50/80%", 50, undefined, "50/80%")).toEqual({ value: 50 })
        expect(resolveTypedNumber("0:01.20", 1.2, t => parseFloat(t.split(":")[1]))).toEqual({ value: 1.2 })
        // A field that shows no number (Mixed) hands a step back.
        const r = resolveTypedNumber("+10", NaN)
        expect(r !== null && "step" in r ? r.step(5) : "no step").toBe(15)
    })
})

interface Change { value: number; phase?: string }

const settle = () => { flushAll(); advanceFrames(2); flushAll() }

function mountField(field: React.ReactElement) {
    mountTestHarness(
        <CommandProvider getContext={() => ({})} registry={registry}>
            <KeybindingsProvider>
                <ThemeProvider theme={carbonTheme}>
                    <AppOverlayProvider>
                        <View testID="math-host" style={{ width: 260, padding: 12 }}>{field}</View>
                    </AppOverlayProvider>
                </ThemeProvider>
            </KeybindingsProvider>
        </CommandProvider>
    )
    advanceFrames(2)
}

/** Opens the edit by its value, types `text` over it, commits with Enter. */
function typeOver(valueTestID: string, editTestID: string, text: string): void {
    const r = getRect(valueTestID)
    clickAt(r.x + r.width / 2, r.y + r.height / 2)
    settle()
    // Liveness: the edit is open.
    expect(elementExists(editTestID)).toBe(true)
    clearInput(editTestID)
    type(editTestID, text)
    pressKey("Enter", "Enter")
    settle()
}

describe("field math: a number field", () => {
    const commits = (changes: Change[]) => changes.filter(c => c.phase === "commit").map(c => c.value)

    for (const [typed, committed] of [["*2", 80], ["+10", 50], ["-20", -20], ["45*2", 90], ["40/3*3", 40]] as const) {
        test(`Number mode: "${typed}" on 40 commits ${committed}`, () => {
            const changes: Change[] = []
            mountField(<NumberControl label="Offset" value={40} step={1} valueTestID="math-number-value" onChange={(v, phase) => changes.push({ value: v, phase })} />)
            typeOver("math-number-value", "number-control-edit", typed)
            expect(commits(changes)).toEqual([committed])
        })
    }

    test("Number mode: text that isn't math commits nothing", () => {
        const changes: Change[] = []
        mountField(<NumberControl label="Offset" value={40} step={1} valueTestID="math-number-value" onChange={(v, phase) => changes.push({ value: v, phase })} />)
        typeOver("math-number-value", "number-control-edit", "4+")
        // Liveness: the edit closed on Enter.
        expect(elementExists("number-control-edit")).toBe(false)
        expect(commits(changes)).toEqual([])
    })

    test("a slider row: \"+10\" on 25 commits 35, \"*3\" clamps to the range", () => {
        const changes: Change[] = []
        mountField(<NumberControl label="Amount" value={25} min={0} max={50} step={1} valueTestID="math-slider-value" onChange={(v, phase) => changes.push({ value: v, phase })} />)
        typeOver("math-slider-value", "node-slider-edit", "+10")
        expect(commits(changes)).toEqual([35])
        typeOver("math-slider-value", "node-slider-edit", "*3")
        expect(commits(changes)).toEqual([35, 50])
    })

    test("a field shown in other units steps in what it shows (50% + 10 is 60%)", () => {
        const changes: Change[] = []
        mountField(
            <NumberControl label="Mix" value={0.5} step={0.01} valueTestID="math-pct-value"
                formatValue={v => `${Math.round(v * 100)}%`} parseValue={t => parseFloat(t) / 100}
                onChange={(v, phase) => changes.push({ value: v, phase })} />
        )
        typeOver("math-pct-value", "number-control-edit", "+10")
        const c = commits(changes)
        expect(c.length).toBe(1)
        expect(Math.abs(c[0] - 0.6)).toBeLessThan(1e-9)
    })
})

function frame(id: string, x: number, y: number, w: number, h: number, extraParams: Record<string, unknown>): GraphNode {
    return {
        id, type: "vectorFrame", x, y, width: w, height: h, label: "Frame",
        inputs: [], outputs: [{ id: `${id}-out-image`, name: "Image", type: "image" }],
        params: { width: w, height: h, clipContents: false, ...extraParams },
    }
}

function bar(id: string, x: number, y: number, frameId: string): VectorPath {
    const a = (px: number, py: number) => ({ x: px, y: py, inDx: 0, inDy: 0, outDx: 0, outDy: 0 })
    return { id, anchors: [a(x, y), a(x + 100, y), a(x + 100, y + 40), a(x, y + 40)], closed: true, style: { fill: "#ff0000", stroke: "none", strokeWidth: 0 }, frameId }
}

function RoundTrip({ initial, log }: { initial: Graph; log: NodeGraphAction[] }) {
    const { graph, handleAction, actionLog } = useGraphActions(initial)
    return (
        <NodeGraphTestWrapper initialGraph={graph} actionLog={actionLog} onAction={(a: NodeGraphAction) => { log.push(a); handleAction(a) }}
            activeDesignTool="pointer" initialViewport={{ x: 0, y: 0, scale: 1 }} />
    )
}

/** Bars a and b in a Frame at the playhead 1 s, a turned 90° there, both
 *  selected, Contents open. */
function mountMixed(): NodeGraphAction[] {
    const log: NodeGraphAction[] = []
    const keyframes = { playhead: 1, tracks: { a: { pivot: { x: 100, y: 70 }, rotation: [{ t: 0, v: 0 }, { t: 1, v: 90 * DEG }] } } }
    const graph: Graph = {
        nodes: [frame("vf1", 100, 100, 400, 300, { keyframes })], connections: [],
        annotations: { strokes: [], paths: [bar("a", 150, 150, "vf1"), bar("b", 150, 230, "vf1")] },
    }
    mountTestHarness(<RoundTrip initial={graph} log={log} />)
    flushAll()
    magerie.injectPointerEvent("down", 200, 250)
    magerie.injectPointerEvent("up", 200, 250)
    magerie.injectPointerEvent("down", 200, 170, { modifiers: magerie.Modifier.Shift })
    magerie.injectPointerEvent("up", 200, 170, { modifiers: magerie.Modifier.Shift })
    flushAll()
    showFrameContents()
    flushAll()
    return log
}

function typeMemberField(valueTestID: string, text: string): void {
    click(valueTestID)
    flushAll()
    expect(elementExists("number-control-edit")).toBe(true)
    clearInput("number-control-edit")
    type("number-control-edit", text)
    pressKey("Enter", "Enter")
    flushAll()
}

function lastKeys(log: NodeGraphAction[]): FrameKeyframes["tracks"] {
    const w = log.filter(a => a.type === "paramChange" && !a.interim).pop() as Extract<NodeGraphAction, { type: "paramChange" }>
    expect(w?.paramKey).toBe("keyframes")
    return (w.value as FrameKeyframes).tracks
}

describe("field math: Mixed members", () => {
    test("\"Mixed+90\" turns each member 90° from its own angle, one entry", () => {
        const log = mountMixed()
        expect(getText("frame-member-rotation-vf1")).toBe("Mixed")
        const n = log.length
        typeMemberField("frame-member-rotation-vf1", "Mixed+90")
        const made = log.slice(n).filter(a => a.type === "paramChange" && !a.interim)
        expect(made.length).toBe(1)
        const tracks = lastKeys(log)
        expect(Math.round(tracks.a.rotation!.find(k => k.t === 1)!.v / DEG)).toBe(180)
        expect(Math.round(tracks.b.rotation!.find(k => k.t === 1)!.v / DEG)).toBe(90)
        // The angles still differ.
        expect(getText("frame-member-rotation-vf1")).toBe("Mixed")
    })

    test("\"*2\" over a Mixed field doubles each member's own angle", () => {
        const log = mountMixed()
        typeMemberField("frame-member-rotation-vf1", "*2")
        const tracks = lastKeys(log)
        expect(Math.round(tracks.a.rotation!.find(k => k.t === 1)!.v / DEG)).toBe(180)
        expect(Math.round((tracks.b.rotation?.find(k => k.t === 1)?.v ?? 0) / DEG)).toBe(0)
    })

    test("a plain number on a Mixed field still sets every member", () => {
        const log = mountMixed()
        typeMemberField("frame-member-rotation-vf1", "30")
        const tracks = lastKeys(log)
        expect(Math.round(tracks.a.rotation!.find(k => k.t === 1)!.v / DEG)).toBe(30)
        expect(Math.round(tracks.b.rotation!.find(k => k.t === 1)!.v / DEG)).toBe(30)
        expect(getText("frame-member-rotation-vf1")).toBe("30°")
    })
})
