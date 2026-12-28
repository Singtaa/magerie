// #899: a pen's eraser end. The platform marks each pen event that comes from
// the flipped-over end (PointerEvent.eraser), App reports each flip once
// (magerie.onPenEndChange), and the board switches to the Eraser tool while
// the eraser end is in use and back when the tip returns (usePenEraserEnd),
// as Photoshop and Krita do.
//
// injectPointerEvent stands in for the platform here; win32-pen-eraser and
// mac-tablet-eraser pin the OS-event mapping on each platform.

import { useRef, useState } from "react"
import { View, Text } from "magerie-react"
import type { PointerEvent } from "magerie-react"
import { describe, test, expect, beforeEach, afterEach, mountTestHarness, flushAll, getText, pointerSequence } from "./framework"
import { penEndChanged, usePenEraserEnd, INITIAL_PEN_END_STATE } from "../src/app"
import type { ActiveTool } from "../src/document"

type Seen = { kind: string; type: string; eraser: boolean }
let seen: Seen[] = []

function PointerLog() {
    const log = (kind: string) => (e: PointerEvent) => {
        seen.push({ kind, type: e.pointerType, eraser: e.eraser })
    }
    return (
        <View testID="pen-end-log" style={{ flex: 1 }}
            onPointerDown={log("down")} onPointerMove={log("move")} onPointerUp={log("up")} />
    )
}

/** A hovering pen sample from the given end. */
function hover(eraser: boolean, x = 200, y = 200): void {
    expect(magerie.injectPointerEvent("move", x, y, { pressure: 0, eraser, tiltX: 0 })).toBe(true)
    flushAll()
}

// App remembers the last pen end across tests: leave it on the tip.
function resetPenEnd(): void {
    magerie.onPenEndChange(null)
    pointerSequence([{ type: "move", x: 1, y: 1, pressure: 0, eraser: false, tiltX: 0 }])
}

describe("Pen eraser end: the platform's flag reaches JS (#899)", () => {
    beforeEach(() => {
        resetPenEnd()
        seen = []
        mountTestHarness(<PointerLog />)
        flushAll()
    })
    afterEach(resetPenEnd)

    test("each pen event says which end it came from; a mouse never says eraser", () => {
        hover(true)
        expect(magerie.injectPointerEvent("down", 200, 200, { pressure: 0.5, eraser: true })).toBe(true)
        expect(magerie.injectPointerEvent("up", 200, 200, { pressure: 0, eraser: true })).toBe(true)
        hover(false)
        expect(magerie.injectPointerEvent("move", 210, 200)).toBe(true)
        flushAll()
        expect(seen.map(s => `${s.kind}:${s.type}:${s.eraser}`)).toEqual([
            "move:pen:true", "down:pen:true", "up:pen:true", "move:pen:false", "move:mouse:false",
        ])
    })

    test("onPenEndChange fires once per flip, not on every sample, and never for a mouse", () => {
        const flips: boolean[] = []
        magerie.onPenEndChange(eraser => { flips.push(eraser) })
        hover(false)
        hover(true)
        hover(true, 220, 200)
        expect(magerie.injectPointerEvent("move", 230, 200)).toBe(true)
        hover(false)
        expect(flips).toEqual([true, false])
        // Liveness: the samples themselves arrived.
        expect(seen).toHaveLength(5)
    })

    test("null unregisters", () => {
        const flips: boolean[] = []
        magerie.onPenEndChange(eraser => { flips.push(eraser) })
        hover(true)
        magerie.onPenEndChange(null)
        hover(false)
        expect(flips).toEqual([true])
        expect(seen).toHaveLength(2)
    })
})

describe("Pen eraser end: the board rule (#899)", () => {
    test("flipping to the eraser end switches to the Eraser and remembers the tool", () => {
        const r = penEndChanged(INITIAL_PEN_END_STATE, true, "brush", true)
        expect(r.tool).toBe("eraser")
        expect(r.state.restoreTool).toBe("brush")
    })

    test("flipping back restores the tool the pen had", () => {
        const flipped = penEndChanged(INITIAL_PEN_END_STATE, true, "smudge", true)
        const back = penEndChanged(flipped.state, false, "eraser", true)
        expect(back.tool).toBe("smudge")
        expect(back.state.restoreTool).toBeNull()
    })

    test("a tool picked while flipped stays when the tip returns", () => {
        const flipped = penEndChanged(INITIAL_PEN_END_STATE, true, "brush", true)
        const back = penEndChanged(flipped.state, false, "lasso", true)
        expect(back.tool).toBeNull()
        expect(back.state.restoreTool).toBeNull()
    })

    test("already on the Eraser: nothing switches either way", () => {
        const flipped = penEndChanged(INITIAL_PEN_END_STATE, true, "eraser", true)
        expect(flipped.tool).toBeNull()
        const back = penEndChanged(flipped.state, false, "eraser", true)
        expect(back.tool).toBeNull()
    })

    test("no brush preset: the Eraser cannot be picked, so nothing switches", () => {
        const flipped = penEndChanged(INITIAL_PEN_END_STATE, true, "pointer", false)
        expect(flipped.tool).toBeNull()
        expect(flipped.state.restoreTool).toBeNull()
    })
})

let pickTool: ((t: ActiveTool) => void) | null = null
// The tool each press saw, read from the render its handler came from, as
// the board's paint handlers read the active tool.
let downTools: ActiveTool[] = []

function ToolProbe({ initial, canErase }: { initial: ActiveTool; canErase: boolean }) {
    const [tool, setTool] = useState<ActiveTool>(initial)
    const toolRef = useRef(tool)
    toolRef.current = tool
    const canEraseRef = useRef(canErase)
    canEraseRef.current = canErase
    usePenEraserEnd({ activeToolRef: toolRef, setActiveTool: setTool, canEraseRef })
    pickTool = setTool
    return (
        <View testID="pen-end-surface" style={{ flex: 1 }} onPointerDown={() => { downTools.push(tool) }}>
            <Text testID="pen-end-tool">{tool}</Text>
        </View>
    )
}

describe("Pen eraser end: usePenEraserEnd drives the active tool (#899)", () => {
    beforeEach(() => {
        resetPenEnd()
        downTools = []
    })
    afterEach(() => {
        resetPenEnd()
        pickTool = null
    })

    test("a pen that lands already flipped, with no hover first, presses as the Eraser", () => {
        mountTestHarness(<ToolProbe initial="brush" canErase={true} />)
        flushAll()
        expect(magerie.injectPointerEvent("down", 200, 200, { pressure: 0.5, eraser: true })).toBe(true)
        expect(downTools).toEqual(["eraser"])
        expect(magerie.injectPointerEvent("up", 200, 200, { pressure: 0, eraser: true })).toBe(true)
        flushAll()
        expect(getText("pen-end-tool")).toBe("eraser")
    })

    test("the eraser end selects the Eraser; the tip brings the brush back", () => {
        mountTestHarness(<ToolProbe initial="brush" canErase={true} />)
        flushAll()
        expect(getText("pen-end-tool")).toBe("brush")
        hover(true)
        expect(getText("pen-end-tool")).toBe("eraser")
        hover(false)
        expect(getText("pen-end-tool")).toBe("brush")
    })

    test("a tool picked while flipped is kept when the tip returns", () => {
        mountTestHarness(<ToolProbe initial="brush" canErase={true} />)
        flushAll()
        hover(true)
        expect(getText("pen-end-tool")).toBe("eraser")
        pickTool?.("smudge")
        flushAll()
        expect(getText("pen-end-tool")).toBe("smudge")
        hover(false)
        expect(getText("pen-end-tool")).toBe("smudge")
    })

    test("without a brush preset the tool stays put", () => {
        mountTestHarness(<ToolProbe initial="pointer" canErase={false} />)
        flushAll()
        hover(true)
        expect(getText("pen-end-tool")).toBe("pointer")
        hover(false)
        expect(getText("pen-end-tool")).toBe("pointer")
    })

    test("unmounting unregisters", () => {
        mountTestHarness(<ToolProbe initial="brush" canErase={true} />)
        flushAll()
        hover(true)
        expect(getText("pen-end-tool")).toBe("eraser")
        const flips: boolean[] = []
        mountTestHarness(<View style={{ flex: 1 }} />)
        flushAll()
        // The hook's cleanup cleared the slot, so a new listener is the only one.
        magerie.onPenEndChange(eraser => { flips.push(eraser) })
        hover(false)
        expect(flips).toEqual([false])
    })
})
